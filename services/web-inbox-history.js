import { setTimeout as delay } from 'node:timers/promises';
import { privateChat, parseEvent, greetingAuthor, greetingText, latestEntry } from './web-inbox.service.js';

const week = 7 * 24 * 60 * 60;
const maxMessages = 1024;
const timedOut = Symbol('history-timeout');

async function bounded(request, milliseconds) {
  let timeout;
  try {
    return await Promise.race([
      request,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(timedOut), milliseconds);
      })
    ]);
  } finally { clearTimeout(timeout); }
}

// Un chargement des messages antérieurs peut échouer alors que le cache Web
// reste lisible. Garder chaque lot et dédupliquer au moment de l'import.
async function recentMessages(chat, since, active, requestTransfer) {
  const messages = [];
  let failure;
  let retry = false;
  try {
    for (const limit of [40, 160, 640, maxMessages + 1]) {
      if (!active()) break;
      const batch = await bounded(chat.fetchMessages({limit}), 15000);
      messages.push(...batch);
      const covered = batch.some(m => Number.isFinite(m?.timestamp) && m.timestamp <= since);
      if (batch.length < limit || covered) {
        // WhatsApp n'accepte la demande que si le transfert est incomplet.
        // Une réponse positive ne garantit pas que les données soient déjà là.
        if (requestTransfer && active() && chat.syncHistory &&
            (!covered || batch.at(-1)?.timestamp < chat.lastMessage?.timestamp)) {
          retry = await bounded(chat.syncHistory(), 5000);
        }
        break;
      }
    }
  } catch (err) {
    failure = err || true;
    if (active() && !messages.length && err !== timedOut) {
      try {
        const cached = await bounded(chat.fetchMessages(), 5000);
        messages.push(...cached.slice(-maxMessages - 1));
      } catch (e) { if (e === timedOut) failure = e; }
    }
  }
  if (chat.lastMessage) messages.push(chat.lastMessage);
  return {messages, failure, retry};
}

function collect(messages, chat, since, until) {
  const unique = new Map();
  for (const msg of messages) {
    if (!Number.isFinite(msg?.timestamp) || msg.timestamp < since || msg.timestamp > until) continue;
    const event = parseEvent(msg);
    if (!event || event.chat !== chat || unique.has(event.entry.remoteId)) continue;
    if (event.entry.outgoing && event.entry.text === greetingText) event.entry.agentName = greetingAuthor;
    unique.set(event.entry.remoteId, event);
  }
  return [...unique.values()].sort((a,b) => a.entry.sentAt - b.entry.sentAt);
}

// Même verrou par client que les événements en direct, sans conserver le verrou
// pendant les échanges avec le téléphone. Aucun appel à record, welcome ou sendSeen.
async function merge(box, account, chat, events, active) {
  if (!events.length || !active()) return 0;
  return box.run(chat, async () => {
    if (!active()) return 0;
    return box.db.$transaction(async tx => {
      const where = {account_chat: {account, chat}};
      let thread = await tx.webInboxThread.findUnique({where, select: {id: true, name: true}});
      const name = events.findLast(event => event.name)?.name;
      const known = thread ? await tx.webInboxEntry.findMany({
        where: {threadId: thread.id, remoteId: {in: events.map(event => event.entry.remoteId)}},
        select: {remoteId: true}
      }) : [];
      if (!thread) {
        // Un échange démarré sur le téléphone peut ne contenir que des sorties.
        thread = await tx.webInboxThread.create({data: {account, chat, name}, select: {id: true, name: true}});
      }
      const threadId = thread.id;
      const ids = new Set(known.map(e => e.remoteId));
      const data = events.filter(e => !ids.has(e.entry.remoteId)).map(e => ({threadId, ...e.entry}));
      if (!active()) throw Error('Synchronisation interrompue');
      if (!data.length) return 0;
      const {count} = await tx.webInboxEntry.createMany({data, skipDuplicates: true});
      if (!count) return 0;
      // Inclure les messages déjà en base, même s'ils manquent sur le téléphone.
      const last = await tx.webInboxEntry.findFirst({
        where: {threadId}, orderBy: latestEntry,
        select: {sentAt: true, outgoing: true, agentId: true, agentName: true}
      });
      const automatic = last.outgoing && last.agentId == null && last.agentName === greetingAuthor;
      const human = automatic ? await tx.webInboxEntry.findFirst({
        where: {threadId, OR: [
          {outgoing:false}, {agentId:{not:null}}, {agentName:null}, {agentName:{not:greetingAuthor}}
        ]}, orderBy: latestEntry, select: {outgoing:true}
      }) : last;
      await tx.webInboxThread.update({where, data: {
        name: thread.name || name, waiting: human?.outgoing === false, updatedAt: last.sentAt
      }});
      if (!active()) throw Error('Synchronisation interrompue');
      return count;
    });
  });
}

export async function syncHistory(box, client, account, active, progress = () => {}) {
  const result = {threads: 0, messages: 0, failed: 0};
  if (!active()) return result;
  const until = Math.floor(Date.now() / 1000);
  const since = until - week;
  const candidates = new Map();
  try {
    let chats;
    try { chats = await bounded(client.getChats(), 45000); }
    catch (error) { if (error === timedOut) throw error; }
    if (!chats?.length && active()) {
      // Au premier appairage, la liste peut apparaître après l'événement ready.
      await delay(2000);
      if (active()) chats = await bounded(client.getChats(), 45000);
    }
    if (!active()) return result;
    for (const chat of chats) {
      const id = chat?.id?._serialized;
      if (!privateChat.test(id) || id === account || chat.isGroup || chat.isLocked || chat.isChannel) continue;
      const timestamp = Math.max(chat.timestamp || 0, chat.lastMessage?.timestamp || 0);
      if (timestamp && timestamp < since) continue;
      candidates.set(id, {id, chat, timestamp});
    }
  } catch {
    if (active()) {
      result.failed++;
      progress({...result});
    }
    return result;
  }
  // Deux lectures simultanées au plus, sans créer une promesse par discussion.
  const queue = [...candidates.values()].sort((a, b) => b.timestamp - a.timestamp);
  let cursor = 0;
  async function worker() {
    while (active() && cursor < queue.length) {
      const {id, chat, retryAt, previousCount} = queue[cursor++];
      let stop = false;
      try {
        if (retryAt > Date.now()) await delay(retryAt - Date.now());
        if (!active()) return;
        const {messages, failure, retry} = await recentMessages(chat, since, active, !retryAt);
        stop = failure === timedOut;
        if (!active()) return;
        const events = collect(messages, id, since, until);
        const added = await merge(box, account, id, events.slice(-maxMessages), active);
        if (!active()) return;
        result.messages += added;
        if (retry && !failure) {
          // Continuer les autres discussions pendant le transfert du téléphone.
          queue.push({id, chat, retryAt: Date.now() + 3500, previousCount: events.length});
          continue;
        }
        if (failure || events.length > maxMessages || (retryAt && events.length <= previousCount)) result.failed++;
      } catch {
        if (!active()) return;
        result.failed++;
      }
      result.threads++;
      progress({...result});
      // Un appel Puppeteer expiré peut rester actif dans Chrome. Retirer le
      // lecteur concerné pour ne pas accumuler les requêtes en arrière-plan.
      if (stop) return;
    }
  }
  await Promise.all([worker(), worker()]);
  if (active() && result.threads < candidates.size) {
    result.failed += candidates.size - result.threads;
    progress({...result});
  }
  return result;
}
