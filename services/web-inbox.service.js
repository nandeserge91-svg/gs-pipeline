import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import web from 'whatsapp-web.js';
import { InboxAuth, InboxStore } from './web-inbox-store.js';
import { InboxUpdates } from './inbox-updates.js';
import { syncHistory } from './web-inbox-history.js';

export const privateChat = /^\d{5,22}@(c\.us|lid)$/;
export const latestEntry = [{sentAt: 'desc'}, {id: 'desc'}];
// Les réponses humaines ont un agentId ou proviennent du téléphone (nom nul).
// Conserver ce libellé pour identifier aussi les accueils déjà enregistrés.
export const greetingAuthor = 'Accueil automatique';
export const greetingText = `Bonjour et bienvenue ! 😊

Pour passer votre commande rapidement, envoyez-nous ces 4 éléments 👇

📸 Une capture d’écran du produit souhaité
👤 Votre nom
📞 Votre numéro de téléphone
📍 Votre lieu de livraison (ville, commune et quartier)

Merci ! Notre équipe vous recontactera pour confirmer votre commande.`;
const automatic = Symbol('greeting');
const media = {
  image: 'Photo', video: 'Vidéo', audio: 'Audio', ptt: 'Message vocal',
  document: 'Document', location: 'Localisation', sticker: 'Sticker',
  vcard: 'Contact', multi_vcard: 'Contacts'
};

const oldPhoto = /^\[Photo · voir sur le téléphone\](?: |$)/;
// Les notes déjà reçues ont le même libellé que les nouvelles. Le type réel
// est toujours contrôlé sur WhatsApp avant de charger le fichier.
const voiceLabel = /^\[(?:Message vocal|Audio) · voir sur le téléphone\](?: |$)/;
export const maxPhotoSize = 8 * 1024 * 1024;
const maxVoiceSize = 16 * 1024 * 1024;

// Les anciennes entrées ne contiennent que le libellé et l'identifiant court.
// Les références WhatsApp restent internes, même dans la liste des conversations.
export function publicEntry({ photoId, remoteId, ...entry }) {
  if (photoId) return { ...entry, photo: true };
  if (oldPhoto.test(entry.text)) return { ...entry, photo: true, text: entry.text.replace(oldPhoto, '') };
  if (voiceLabel.test(entry.text)) return { ...entry, voice: true, text: entry.text.replace(voiceLabel, '') };
  return entry;
}

function voiceType(mimetype, bytes) {
  if (bytes.length < 12) return;
  const type = mimetype?.split(';')[0].trim().toLowerCase();
  const header = bytes.toString('latin1', 0, 4);
  if (type === 'audio/ogg' && header === 'OggS') return type;
  if (type === 'audio/webm' && bytes.readUInt32BE() === 0x1a45dfa3) return type;
  if (['audio/mp4', 'audio/m4a', 'audio/x-m4a'].includes(type) && bytes.toString('latin1', 4, 8) === 'ftyp') return 'audio/mp4';
  if (type === 'audio/mpeg' && (header.startsWith('ID3') || (bytes.readUInt16BE() & 0xffe0) === 0xffe0)) return type;
  if (type === 'audio/aac' && (bytes.readUInt16BE() & 0xfff6) === 0xfff0) return type;
  if (type === 'audio/wav' && header === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WAVE') return type;
}

export function validPhoto(type, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.length > maxPhotoSize) return false;
  if (type === 'image/jpeg') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (type === 'image/png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  return type === 'image/webp' && bytes.toString('latin1', 0, 4) === 'RIFF'
    && bytes.toString('latin1', 8, 12) === 'WEBP';
}

export function parseEvent(msg) {
  const chat = msg.fromMe ? msg.to : msg.from;
  if (!privateChat.test(chat) || msg.isStatus || msg.broadcast || !msg.id?.id
    || msg.isViewOnce || msg.rawData?.isViewOnce || msg.isEphemeral || msg.rawData?.isEphemeral) return;
  const kind = Object.hasOwn(media, msg.type) && media[msg.type];
  if (!kind && msg.type !== 'chat') return;
  const photo = msg.type === 'image';
  const voice = msg.type === 'ptt' || msg.type === 'audio';
  const body = voice ? msg.rawData?.caption : photo ? msg.rawData?.caption ?? (msg.hasMedia ? msg.body : '') : msg.body;
  const caption = typeof body === 'string' ? body.trim() : '';
  const text = kind && !photo ? '[' + kind + ' · voir sur le téléphone]' + (caption ? ' ' + caption : '') : caption;
  if (!text && !photo) return;
  return {
    chat,
    name: !msg.fromMe && typeof msg.rawData?.notifyName === 'string'
      ? msg.rawData.notifyName.replaceAll('\0', '').trim().slice(0, 100) || undefined : undefined,
    entry: {
      remoteId: msg.id.id, outgoing: Boolean(msg.fromMe),
      ...(photo && { photoId: msg.id._serialized || [Boolean(msg.fromMe), chat, msg.id.id].join('_') }),
      text: text.replaceAll('\0', '').slice(0, 16000),
      sentAt: new Date((msg.timestamp || Math.floor(Date.now() / 1000)) * 1000)
    }
  };
}

// Une seule instance. L'écho WhatsApp et la réponse de sendMessage
// peuvent arriver dans n'importe quel ordre. Ne pas rouvrir un fil sur un doublon.
export async function saveEvent(db, account, event, agent, onChange) {
  const { chat, name, entry } = event;
  const attribution = agent === automatic ? {agentId: null, agentName: greetingAuthor} :
    agent ? { agentId: agent.id, agentName: [agent.prenom, agent.nom].join(' ') } : {};
  const result = await db.$transaction(async tx => {
    const where = { account_chat: { account, chat } };
    let thread = await tx.webInboxThread.findUnique({ where });
    if (!thread && entry.outgoing && agent) return;
    const first = !thread;
    if (!thread) thread = await tx.webInboxThread.create({ data: { account, chat, name } });
    const threadId = thread.id;
    const key = { threadId_remoteId: { threadId, remoteId: entry.remoteId } };
    const previous = await tx.webInboxEntry.findUnique({ where: key });
    if (previous) {
      const attribute = agent && agent !== automatic;
      if (attribute) await tx.webInboxEntry.update({ where: key, data: attribution });
      return { id: previous.id, threadId, changed: Boolean(attribute) };
    }
    const saved = await tx.webInboxEntry.create({ data: { threadId, ...entry, ...attribution }, select: { id: true } });
    // Une arrivée tardive ne doit pas rouvrir ou clôturer une demande plus récente.
    if (first || entry.sentAt >= thread.updatedAt) {
      await tx.webInboxThread.update({ where, data: {
        name, updatedAt: entry.sentAt, ...(agent !== automatic && {waiting: !entry.outgoing})
      } });
    }
    return { id: saved.id, threadId, changed: true, first };
  });
  // Prévenir les écrans seulement après validation de la transaction.
  if (result?.changed) onChange?.(result.threadId, result.first);
  return result?.id;
}

// whatsapp-web.js 1.34.8 réinjecte la page après LOGOUT même si le client
// vient d'être détruit. Ici une déconnexion termine la session de la boîte.
export class InboxClient extends web.Client {
  _registerFramenavigatedHandler() {
    if (this._framenavigatedRegistered) return;
    this._framenavigatedRegistered = true;
    const page = this.pupPage;
    page.on('framenavigated', async frame => {
      try {
        if (page.isClosed() || frame.parentFrame() !== null) return;
        if (this.lastLoggedOut || frame.url().includes('post_logout=1')) {
          this.emit('disconnected', 'LOGOUT');
          return;
        }
        const loaded = await page.evaluate(() => typeof window.WWebJS !== 'undefined');
        if (!loaded && !page.isClosed()) await this.inject();
      } catch {
        if (!page.isClosed()) this.emit('inbox_navigation_error');
      }
    });
  }
}

function createClient(store) {
  const chrome = [process.env.WA_CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium'
  ].find(file => file && existsSync(file));
  const authStrategy = store
    ? new InboxAuth({ store, dataPath: store.directory, backupSyncIntervalMs: 600000 })
    : new web.LocalAuth({ dataPath: join(process.cwd(), '.af-local', 'whatsapp') });
  const puppeteer = { headless: true, ...(chrome && { executablePath: chrome }) };
  if (store) {
    // Le navigateur du conteneur ne reçoit pas les variables privées du serveur.
    puppeteer.env = { HOME: process.env.HOME, PATH: process.env.PATH, LANG: 'C.UTF-8' };
    puppeteer.args = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'];
  }
  return new InboxClient({
    authStrategy, puppeteer,
    webVersionCache: { type: 'none' }, qrMaxRetries: 6, authTimeoutMs: 90000, takeoverOnConflict: false
  });
}

async function alternateChat(client, chat) {
  if (!client.getContactLidAndPhone) return;
  let timer;
  try {
    const [pair] = await Promise.race([
      client.getContactLidAndPhone([chat]),
      new Promise(resolve => { timer = setTimeout(() => resolve([]), 1500); })
    ]);
    if (pair?.pn === chat && /^\d{5,22}@lid$/.test(pair.lid)) return pair.lid;
    if (pair?.lid === chat && /^\d{5,15}@c\.us$/.test(pair.pn)) return pair.pn;
  } catch { /* Certains comptes ne communiquent pas leur numéro. */ }
  finally { clearTimeout(timer); }
}

export class WebInbox {
  updates = new InboxUpdates();

  get state() { return this.connectionState; }
  set state(value) {
    if (this.connectionState === value) return;
    this.connectionState = value;
    this.updates.reset();
  }

  async record(account, event, agent, welcomeClient) {
    let newThreadId;
    const id = await saveEvent(this.db, account, event, agent, (threadId, first) => {
      if (first) newThreadId = threadId;
      if (this.account === account && this.state === 'ready') this.updates.changed({ threadId });
    });
    // Seule la transaction qui a créé le fil peut déclencher l'accueil.
    // Attendre la validation du premier message et rester dans la file du client.
    if (welcomeClient && newThreadId) await this.welcome(welcomeClient, account, event.chat, newThreadId);
    return id;
  }

  async welcome(client, account, chat, threadId) {
    const active = () => this.client === client && this.account === account && this.state === 'ready';
    if (!active() || chat === account || !privateChat.test(chat)) return;
    // Un même contact peut apparaître avec son numéro et un identifiant privé.
    // L'autre identifiant ne sert qu'à rechercher un éventuel fil antérieur.
    const alias = await alternateChat(client, chat);
    if (alias === account) return;
    if (alias) {
      const previous = await this.db.webInboxThread.findUnique({
        where: {account_chat: {account, chat: alias}}, select: {id: true}
      });
      if (previous && previous.id < threadId) return;
    }
    if (!active()) return;
    const key = account + '/' + chat;
    this.greetings.add(key);
    let timeout;
    try {
      // Une confirmation absente ne doit pas bloquer les prochains messages
      // du client. Ne jamais relancer automatiquement un envoi incertain.
      const sent = await Promise.race([
        client.sendMessage(chat, greetingText, {sendSeen: false, waitUntilMsgSent: true}),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error('Accueil non confirmé')), 15000);
        })
      ]);
      if (!sent?.id?.id) throw Error('Accueil non confirmé');
      const echo = parseEvent({fromMe: true, to: chat, type: 'chat', body: greetingText,
        id: sent.id, timestamp: sent.timestamp});
      await this.record(account, echo, automatic);
      this.greetings.delete(key);
    } finally {
      clearTimeout(timeout);
      // Un écho tardif reste identifié comme automatique après un délai dépassé.
      if (this.greetings.has(key)) setTimeout(() => this.greetings.delete(key), 120000).unref();
    }
  }

  constructor(db, factory = createClient) {
    this.db = db;
    this.factory = factory;
    this.state = 'offline';
    this.tasks = new Map();
    this.greetings = new Set();
  }

  enableCloud() {
    const directory = join(process.cwd(), '.wwebjs_auth');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.store = new InboxStore(this.db, directory, process.env.WA_BACKUP_KEY || process.env.JWT_SECRET);
    // Laisser l'ancienne instance se fermer lors d'un remplacement Railway.
    this.restore = setTimeout(async () => {
      if (this.state !== 'offline') return;
      try {
        if (await this.store.sessionExists() && this.state === 'offline') this.connect();
      } catch {
        if (this.state === 'offline') { this.reason = 'backup'; this.state = 'error'; }
      }
    }, 30000);
    this.restore.unref();
  }

  // Sérialiser les envois des appelants et les événements pour le même client.
  run(chat, fn) {
    const task = (this.tasks.get(chat) || Promise.resolve()).then(fn);
    const tail = task.catch(() => {}).finally(() => {
      if (this.tasks.get(chat) === tail) this.tasks.delete(chat);
    });
    this.tasks.set(chat, tail);
    return task;
  }

  status(admin) {
    return {
      state: this.state, warning: this.warning || false,
      ...(admin && this.reason && {reason: this.reason}),
      ...(admin && this.history && {history: this.history}),
      ...(admin && this.backupError && { backupError: true }),
      number: this.account?.endsWith('@c.us') ? '+' + this.account.split('@')[0] : null,
      ...(admin && this.state === 'qr' && { qr: this.qr })
    };
  }

  synchronize() {
    const {client, account} = this;
    if (this.state !== 'ready' || !account || !client?.getChats) return false;
    if (this.history?.state === 'running') return true;
    const history = {state: 'running', threads: 0, messages: 0, failed: 0};
    this.history = history;
    const active = () => this.client === client && this.account === account &&
      this.state === 'ready' && this.history === history;
    const progress = counts => { if (active()) Object.assign(history, counts); };
    this.updates.reset();
    this.syncTask = syncHistory(this, client, account, active, progress).then(counts => {
      if (!active()) return;
      progress(counts);
      history.state = !counts.threads && counts.failed ? 'error' : 'done';
    }).catch(() => {
      if (active()) history.state = 'error';
    }).finally(() => {
      if (active()) this.updates.reset();
    });
    return true;
  }

  connect() {
    if (this.client || this.state === 'closing') return;
    clearTimeout(this.restore);
    const client = this.factory(this.store);
    this.client = client;
    this.reason = undefined;
    this.state = 'starting';
    this.warning = false;
    this.backupError = false;
    const current = () => this.client === client;
    const fail = (reason = 'browser') => {
      if (!current()) return;
      this.reason = reason;
      void this.stop(false, 'error');
    };
    const watch = (ms, reason) => {
      clearTimeout(this.watchdog);
      this.watchdog = setTimeout(() => fail(reason), ms);
      this.watchdog.unref();
    };
    watch(120000, 'timeout');
    client.on('qr', async code => {
      if (!current() || this.state === 'ready') return;
      const revision = ++this.qrRevision;
      try {
        const image = await QRCode.toDataURL(code, { width: 300, margin: 4 });
        if (!current() || this.qrRevision !== revision) return;
        this.qr = image;
        watch(90000, 'expired');
        if (this.state === 'qr') this.updates.reset();
        else this.state = 'qr';
      } catch { fail(); }
    });
    client.on('authenticated', () => {
      if (!current()) return;
      ++this.qrRevision;
      watch(180000, 'timeout');
      this.qr = null;
      this.state = 'syncing';
    });
    let readyAt;
    client.on('ready', () => {
      if (!current()) return;
      clearTimeout(this.watchdog);
      ++this.qrRevision;
      this.qr = null;
      const account = client.info?.wid?._serialized;
      if (!privateChat.test(account)) return fail();
      this.account = account;
      this.reason = undefined;
      readyAt = Math.floor(Date.now() / 1000);
      this.state = 'ready';
      this.synchronize();
    });
    client.on('message_create', msg => {
      if (!current() || this.state !== 'ready') return;
      const event = parseEvent(msg);
      if (!event || event.chat === this.account) return;
      const account = this.account;
      // Réserver l'accueil aux nouveaux messages entrants reçus en direct.
      const incoming = !event.entry.outgoing && Number.isFinite(msg.timestamp) && msg.timestamp >= readyAt;
      const echo = event.entry.outgoing && event.entry.text === greetingText && this.greetings.has(account + '/' + event.chat);
      this.run(event.chat, () => this.record(account, event, echo ? automatic : undefined, incoming ? client : undefined))
        .catch(() => {
          if (!current() || this.warning) return;
          this.warning = true;
          this.updates.reset();
        });
    });
    client.on('inbox_backup_error', () => {
      if (!current() || this.backupError) return;
      this.backupError = true;
      this.updates.reset();
    });
    client.on('inbox_restore_error', () => {
      if (current()) { this.reason = 'backup'; this.updates.reset(); }
    });
    client.on('auth_failure', () => fail('auth'));
    client.on('inbox_navigation_error', () => fail());
    client.on('disconnected', reason => {
      if (!current()) return;
      if (reason === 'LOGOUT') return void this.stop(false, 'offline', true);
      if (reason === 'CONFLICT') return fail('conflict');
      if (reason === 'DEPRECATED_VERSION') return fail('version');
      if (reason === 'Max qrcode retries reached') return fail('expired');
      fail('disconnected');
    });
    this.qrRevision = 0;
    // Le lancement de Chrome peut se terminer après une annulation immédiate.
    let attached = false;
    const attachBrowser = () => {
      if (!client.pupBrowser || attached) return;
      attached = true;
      clearInterval(watchBrowser);
      if (!current()) void client.destroy().catch(() => {});
      else client.pupBrowser.once('disconnected', () => fail());
    };
    const watchBrowser = setInterval(attachBrowser, 300);
    watchBrowser.unref();
    client.initialize().catch(() => fail()).finally(() => {
      clearInterval(watchBrowser);
      attachBrowser();
    });
  }

  async stop(logout = false, next = 'offline', revoked = false) {
    clearTimeout(this.restore);
    const client = this.client;
    if (!client) return;
    const ready = this.state === 'ready';
    this.state = 'closing';
    this.history = this.syncTask = undefined;
    if (next === 'offline') this.reason = undefined;
    this.client = this.qr = this.account = null;
    clearTimeout(this.watchdog);
    try {
      if (logout && ready) await client.logout();
      else await client.destroy();
      if (revoked) await client.authStrategy.logout();
    } catch {
      await client.destroy().catch(() => {});
      next = 'error';
    }
    if (((logout && ready) || revoked) && this.store) {
      try { await this.store.delete(); } catch { next = 'error'; }
    }
    this.state = next;
  }

  async attachment(account, threadId, id, kind, cancelled) {
    const voice = kind === 'voice';
    const maxSize = voice ? maxVoiceSize : maxPhotoSize;
    const client = this.client;
    const current = () => client && this.client === client && this.account === account
      && this.state === 'ready' && !cancelled();
    const entry = await this.db.webInboxEntry.findFirst({
      where: { id, threadId, thread: { account } },
      select: { remoteId: true, photoId: true, text: true, outgoing: true, thread: { select: { chat: true } } }
    });
    if (!entry || !privateChat.test(entry.thread.chat)) return;
    if (voice ? entry.photoId || !voiceLabel.test(entry.text) : !entry.photoId && !oldPhoto.test(entry.text)) return;
    const key = entry.photoId || [entry.outgoing, entry.thread.chat, entry.remoteId].join('_');
    // Limiter les transferts simultanés depuis Chrome sans bloquer les réponses.
    return this.run('media-' + id % 3, async () => {
      if (!current()) return;
      const msg = await client.getMessageById(key);
      const matches = voice ? ['ptt', 'audio'].includes(msg?.type) : msg?.type === 'image';
      if (!current() || !matches || !msg.hasMedia || msg.id?.id !== entry.remoteId
        || Boolean(msg.fromMe) !== entry.outgoing || parseEvent(msg)?.chat !== entry.thread.chat
        || msg.rawData?.size > maxSize) return;
      const media = await msg.downloadMediaStream({ chunkSize: 512 * 1024 });
      if (!media) return;
      let size = 0;
      const chunks = [];
      for await (const chunk of media.stream) {
        size += chunk.length;
        if (!current() || size > maxSize) return;
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks, size);
      const mime = media.mimetype || msg.rawData?.mimetype;
      const type = voice ? voiceType(mime, bytes) : validPhoto(mime, bytes) && mime;
      if (current() && type) return { type, bytes };
    });
  }

  async reply(account, threadId, lastId, text, user, photo) {
    const thread = await this.db.webInboxThread.findFirst({ where: { id: threadId, account } });
    if (!thread || !privateChat.test(thread.chat)) return { code: 404 };
    const client = this.client;
    return this.run(thread.chat, async () => {
      const latest = await this.db.webInboxEntry.findFirst({ where: { threadId }, orderBy: latestEntry });
      if (!latest || latest.id !== lastId) return { code: 409 };
      if (!client || this.client !== client || this.account !== account || this.state !== 'ready') return { code: 503 };
      const content = photo
        ? new web.MessageMedia(photo.type, photo.bytes.toString('base64'),
          'photo.' + (photo.type === 'image/jpeg' ? 'jpg' : photo.type.split('/')[1]), photo.bytes.length)
        : text;
      const sent = await client.sendMessage(thread.chat, content, {
        sendSeen: false, ...(photo && { caption: text, waitUntilMsgSent: true })
      });
      if (!sent?.id?.id) throw new Error('unconfirmed');
      const event = parseEvent({
        fromMe: true, to: thread.chat, id: sent.id, type: photo ? 'image' : 'chat',
        hasMedia: Boolean(photo), body: text, timestamp: sent.timestamp
      });
      const entryId = await this.record(account, event, user);
      if (!entryId) throw new Error('unconfirmed');
      return { code: 200, entryId };
    });
  }
}
