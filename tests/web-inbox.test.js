import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import express from 'express';
import web from 'whatsapp-web.js';
import { InboxClient, WebInbox, greetingAuthor, greetingText, parseEvent, publicEntry } from '../services/web-inbox.service.js';
import { webInboxRoutes } from '../routes/web-inbox.routes.js';
import { InboxUpdates } from '../services/inbox-updates.js';
import { readColors } from '../routes/web-inbox-commerce.routes.js';

const customer = '2250100000000@c.us';
const account = '2250700000000@c.us';
const sample = { from: customer, type: 'chat', body: 'Bonjour', id: { id: 'client-1' }, timestamp: 1780000000 };
const user = { id: 1, prenom: 'Awa', nom: 'Test', role: 'APPELANT' };

test('Pas de réouverture après déconnexion ni de rejet non géré sur fermeture de Chrome', async () => {
  const client = new InboxClient();
  const page = new EventEmitter();
  client.pupPage = page;
  page.isClosed = () => false;
  let reads = 0;
  page.evaluate = async () => { reads++; throw new Error('detached Frame'); };
  client._registerFramenavigatedHandler();
  const navigate = page.listeners('framenavigated')[0];
  const logout = once(client, 'disconnected');
  await navigate({parentFrame: () => null, url: () => '?post_logout=1'});
  assert.deepEqual(await logout, ['LOGOUT']);
  assert.equal(reads, 0);
  const failure = once(client, 'inbox_navigation_error');
  await navigate({parentFrame: () => null, url: () => '/'});
  await failure;
  assert.equal(reads, 1);
});

class FakeClient extends EventEmitter {
  info = { wid: { _serialized: account } };
  sent = [];
  async initialize() {}
  async destroy() { this.closed = true; }
  async logout() { this.loggedOut = true; }
  async sendMessage(to, body, options) {
    this.sent.push({to, body});
    const photo = body instanceof web.MessageMedia;
    const msg = { to, body: photo ? options.caption : body, fromMe: true, type: photo ? 'image' : 'chat',
      hasMedia: photo, id: { id: 'agent-' + this.sent.length } };
    this.emit('message_create', msg);
    return msg;
  }
}

test('Seuls les messages privés sont reçus, sans enregistrer les fichiers', () => {
  assert.equal(parseEvent(sample).entry.text, 'Bonjour');
  for (const from of ['123456789@g.us', 'status@broadcast', '123456@newsletter', 'nobody', undefined]) {
    assert.equal(parseEvent({...sample, from}), undefined);
  }
  assert.equal(parseEvent({...sample, broadcast:true}), undefined);
  assert.equal(parseEvent({...sample, rawData:{isViewOnce:true}}), undefined);
  assert.equal(parseEvent({...sample, isEphemeral:true}), undefined);
  assert.equal(parseEvent({...sample, type:'image', body:'miniature encodée',hasMedia:false}).entry.text, '');
  assert.equal(parseEvent({...sample, type:'notification_template'}), undefined);
  assert.equal(parseEvent({...sample, from:'123456@lid'}).chat, '123456@lid');
  assert.match(parseEvent({...sample, type:'ptt', body:''}).entry.text, /Message vocal/);
});

async function serve(t, box) {
  const app = express();
  app.use(express.json(), webInboxRoutes(box, (req,res,next) => {
    req.user = {...user, id: req.get('Role') === 'ADMIN' ? 1 : 2, role: req.get('Role') || user.role};
    next();
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); await box.stop(); });
  return (path, role, data, method) => fetch('http://127.0.0.1:' + server.address().port + path, {
    method: method || (data ? 'POST' : 'GET'),
    headers: { Role: role || user.role, ...(!(data instanceof FormData) && { 'Content-Type': 'application/json' }) },
    body: data instanceof FormData ? data : JSON.stringify(data)
  });
}

test('Attente des changements sans données client, lectures individuelles et nettoyage', () => {
  const updates = new InboxUpdates();
  const initial = updates.snapshot('', 1);
  assert.ok(initial.reset);
  const res = new EventEmitter();
  const replies = [];
  res.json = data => replies.push(data);
  updates.watch(res, initial.cursor, 1);
  assert.equal(updates.listeners.size, 1);
  updates.changed({ userId: 2 });
  assert.equal(updates.snapshot(initial.cursor, 1).seen, false);
  assert.equal(updates.snapshot(initial.cursor, 2).seen, true);
  updates.changed({ threadId: 4 });
  updates.changed({ threadId: 4 });
  updates.changed({ threadId: 9 });
  assert.deepEqual(updates.snapshot(initial.cursor, 1).threads, [4, 9]);
  res.emit('close');
  assert.equal(updates.listeners.size, 0);
  assert.equal(replies.length, 0);
  for (let i = 0; i < 130; i++) updates.changed({ threadId: i + 1 });
  assert.ok(updates.snapshot(initial.cursor, 1).reset);
  const old = updates.snapshot('', 1).cursor;
  updates.reset();
  assert.ok(updates.snapshot(old, 1).reset);
});

test('Seuls les rôles WhatsApp peuvent attendre les changements et les rafales sont groupées', async t => {
  const box = new WebInbox(null, () => new FakeClient());
  const request = await serve(t, box);
  assert.equal((await request('/changes','LIVREUR')).status,403);
  const { cursor } = await (await request('/changes')).json();
  const path = '/changes?since=' + encodeURIComponent(cursor);
  const pending = request(path);
  await new Promise(resolve => setTimeout(resolve, 60));
  box.updates.changed({ threadId: 8 });
  box.updates.changed({ threadId: 8 });
  const response = await pending;
  assert.match(response.headers.get('cache-control'),/no-store/);
  const data = await response.json();
  assert.deepEqual(data, { cursor: box.updates.snapshot('', 2).cursor, threads:[8], seen:false });
  assert.equal(box.updates.listeners.size, 0);
  box.state = 'ready';
  assert.ok((await (await request(path)).json()).reset);
});

test('QR réservé à l’admin, non mis en cache, retiré après la connexion', async t => {
  const client = new FakeClient();
  const box = new WebInbox(null, () => client);
  const request = await serve(t, box);
  assert.equal((await request('/status','LIVREUR')).status, 403);
  assert.equal((await request('/unread','LIVREUR')).status, 403);
  assert.deepEqual(await (await request('/unread')).json(), {total:0,byThread:{}});
  assert.equal((await request('/connect','APPELANT',{})).status, 403);
  assert.equal((await request('/threads')).status, 503);
  await request('/connect','ADMIN',{});
  await client.listeners('qr')[0]('faux-code');
  const response = await request('/status','ADMIN');
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.match((await response.json()).qr, /^data:image\/png/);
  assert.equal((await (await request('/status')).json()).qr, undefined);
  client.emit('ready');
  assert.equal(box.status(true).qr, undefined);
  assert.equal((await request('/threads/1/reply', null, {lastId:1,text:'  '})).status, 400);
  assert.equal((await request('/disconnect','APPELANT',{})).status, 403);
  await request('/disconnect','ADMIN',{});
  assert.ok(client.loggedOut);
  client.emit('ready');
  assert.equal(box.state, 'offline');
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function photoForm(lastId, text, bytes = png, type = 'image/png') {
  const data = new FormData();
  data.append('lastId', String(lastId));
  if (text !== undefined) data.append('text', text);
  data.append('photo', new Blob([bytes], {type}), 'photo-client.png');
  return data;
}

test('Conflit, expiration et annulation du QR préservent la sauvegarde et permettent de recommencer', async t => {
  const box = new WebInbox(null, () => new FakeClient());
  const request = await serve(t, box);
  let deleted = 0;
  box.store = {delete: async () => deleted++};
  for (const [cause,reason] of [['CONFLICT','conflict'],['Max qrcode retries reached','expired']]) {
    box.connect();
    const client = box.client;
    await client.listeners('qr')[0]('faux-code');
    client.emit('disconnected',cause);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(box.state,'error');
    assert.equal(box.status(true).reason,reason);
    assert.equal(box.status(false).reason,undefined);
    assert.equal(box.status(true).qr,undefined);
    assert.ok(client.closed && !client.loggedOut);
  }
  await request('/connect','ADMIN',{});
  const client = box.client;
  const stale = client.listeners('qr')[0]('ancien-code');
  client.emit('authenticated');
  await stale;
  assert.equal(box.state,'syncing');
  assert.equal(box.qr,null);
  assert.equal((await request('/cancel','APPELANT',{})).status,403);
  assert.equal((await request('/cancel','ADMIN',{})).status,200);
  assert.ok(client.closed && !client.loggedOut);
  assert.equal(deleted,0);
  assert.equal(box.state,'offline');
});

test('Reprise unique à la connexion, relance et suivi réservés aux administrateurs', async t => {
  const box = new WebInbox(null, () => new FakeClient());
  const request = await serve(t, box);
  assert.equal((await request('/sync','ADMIN',{})).status,503);
  box.connect();
  let release, calls = 0;
  box.client.getChats = () => new Promise(resolve => { calls++; release = resolve; });
  box.client.emit('ready');
  assert.equal((await request('/cancel','ADMIN',{})).status,409);
  assert.equal((await request('/sync','APPELANT',{})).status,403);
  assert.equal((await request('/sync','ADMIN',{})).status,202);
  assert.equal((await (await request('/status')).json()).history,undefined);
  assert.equal(box.status(true).history.state,'running');
  assert.equal(calls,1);
  release([{id:{_serialized:'123456@g.us'}}]);
  await box.syncTask;
  assert.deepEqual(box.status(true).history,{state:'done',threads:0,messages:0,failed:0});
  assert.equal((await request('/sync','ADMIN',{})).status,202);
  assert.equal(calls,2);
  const pending = box.syncTask;
  await box.stop();
  release([]);
  await pending;
  assert.equal(box.status(true).history,undefined);
});

test('Une photo par couleur, références conservées et choix valides uniquement', () => {
  const file = { mimetype:'image/png', buffer:png };
  const parse = (rows, files = [], couleurs = []) => readColors(JSON.stringify(rows),files,{couleurs});
  assert.equal(readColors(undefined,[],{}),undefined);
  const colors = parse([{label:' Noir ',id:3},{label:'Beige',upload:true}],[file]);
  assert.deepEqual(colors[0],{id:3,data:{label:'Noir'}});
  assert.equal(colors[1].data.photo,png);
  assert.throws(() => parse([{label:'Noir'}]));
  assert.throws(() => parse([{label:'Noir',id:1},{label:'NOIR ',id:2}]));
  assert.throws(() => parse([{label:'Noir',id:1},{label:'Marron',id:1}]));
  assert.throws(() => parse([{label:'Beige',upload:true}],[],['Beige']));
  assert.throws(() => parse([{label:'Marron',upload:true}],[file],['Noir']));
  assert.throws(() => parse([{label:'Noir',upload:true}],[{...file,buffer:Buffer.from('faux PNG')}]));
  assert.throws(() => parse([],[file]));
});

test('Catalogue sur inscription volontaire, sans stock, envoi contrôlé et retrait par l’administrateur', async t => {
  const product = { id: 7, code: 'REVEIL-1', nom: 'Réveil', prixUnitaire: 7900, prix1: 5000,
    stockActuel: -20, description: 'Note interne', inboxCard: null };
  const box = new WebInbox({
    product: {
      findMany: async ({where}) => {
        assert.equal(where.actif, true);
        if (where.inboxCard?.published) return product.inboxCard?.published ? [product] : [];
        return [product];
      },
      findFirst: async ({where}) => {
        if (where.inboxCard?.published && !product.inboxCard?.published) return null;
        return product;
      }
    },
    webInboxCard: {
      create: async ({data}) => { product.inboxCard = {...data,version:1}; },
      updateMany: async ({where,data}) => {
        const card = product.inboxCard;
        if (where.version !== card.version || where.published !== card.published) return {count:0};
        product.inboxCard = {...card,...data,version:card.version+1};
        return {count:1};
      }
    }
  });
  const request = await serve(t, box);
  const sent = [];
  box.reply = async (...args) => { sent.push(args); return {code:200,entryId:34}; };
  const form = (version, photo) => {
    const data = new FormData();
    data.append('version', String(version));
    data.append('description', 'Modèle compact');
    if (photo) data.append('photo',new Blob([photo], {type:'image/png'}), 'test.png');
    return data;
  };
  const list = async () => (await (await request('/catalog')).json()).products;
  assert.deepEqual(await list(), []);
  assert.equal((await request('/catalog?add=true')).status,403);
  assert.equal((await request('/catalog','LIVREUR')).status,403);
  assert.equal((await request('/catalog/7','APPELANT',form(0))).status,403);
  assert.equal((await request('/catalog/7','ADMIN',form(0,Buffer.from('invalide')))).status,415);
  assert.equal((await request('/catalog/7','ADMIN',form(0,png))).status,200);
  const [card] = await list();
  assert.equal(card.price,5000);
  assert.equal(card.hasPhoto,true);
  assert.doesNotMatch(JSON.stringify(card),/stock|interne|base64/i);
  assert.doesNotMatch(card.message,/REVEIL-1/);
  box.state = 'ready';
  box.account = account;
  const send = (extra = {}) => request('/threads/9/reply/product','APPELANT',{
    productId:7, lastId:33, version:card.version, name:card.name, price:card.price, text:'prix falsifié', ...extra
  });
  assert.equal((await send({price:10})).status,409);
  assert.equal((await send({version:2})).status,409);
  assert.equal((await send()).status,200);
  assert.deepEqual(sent[0].slice(0,4), [account,9,33,card.message]);
  assert.deepEqual(sent[0][5].bytes,png);
  assert.equal((await request('/catalog/7','APPELANT',{version:1},'DELETE')).status,403);
  assert.equal((await request('/catalog/7','ADMIN',{version:1},'DELETE')).status,200);
  assert.deepEqual(await list(), []);
  assert.equal((await send()).status,409);
  assert.equal((await request('/catalog/7','ADMIN',form(2),'PUT')).status,409);
  assert.equal(sent.length,1);
});

test('Galerie privée et couleur, limites et vérification de la fiche à chaque envoi', async t => {
  const cover = {mime:'image/png', photo:png};
  const extra = {...cover, photo:Buffer.concat([png, Buffer.from('extra')])};
  const color = {...cover, photo:Buffer.concat([png, Buffer.from('color')])};
  const product = {id:8, code:'A8', nom:'Accessoire', prixUnitaire:4000,
    inboxCard: {...cover, description:'Compact', version:2, _count:{gallery:1}, colors:[{id:12,label:'Noir'}]}};
  const visible = where => where.productId === 8 && where.version === 2 && where.product.actif && where.published;
  const box = new WebInbox({
    product: {findMany: async () => [product], findFirst: async () => product},
    webInboxCardPhoto: {findFirst: async ({where}) => visible(where.card) && where.position === 1 ? extra : null},
    webInboxColor: {findFirst: async ({where}) => visible(where.card) && where.id === 12 ? color : null}
  });
  const request = await serve(t, box);
  const [card] = (await (await request('/catalog')).json()).products;
  assert.equal(card.photoCount, 2);
  const url = '/catalog/8/photo?v=2&position=1';
  assert.deepEqual(Buffer.from(await (await request(url)).arrayBuffer()), extra.photo);
  assert.equal((await request(url, 'LIVREUR')).status, 403);
  assert.equal((await request(url + '&color=12')).status, 400);
  assert.equal((await request('/catalog/8/photo?v=1&position=1')).status, 404);
  assert.equal((await request('/catalog/8/photo?v=2&position=5')).status, 400);
  const sent = [];
  box.state = 'ready';
  box.account = account;
  box.reply = async (...args) => { sent.push(args); return {code:200,entryId:35 + sent.length}; };
  const send = payload => request('/threads/9/reply/product','APPELANT',{
    productId:8, lastId:35, version:card.version, name:card.name, price:card.price, colorId:12, ...payload
  });
  assert.equal((await send({position:1, colorId:undefined})).status,409);
  assert.equal((await send({position:1, version:1})).status,409);
  assert.equal((await send({position:2})).status,409);
  assert.equal((await send({position:-1})).status,400);
  assert.equal((await send({position:0, continuation:'true'})).status,400);
  assert.equal((await send({})).status,200);
  assert.equal((await send({position:1, lastId:36, continuation:true})).status,200);
  assert.equal((await send({position:0, lastId:37, continuation:true})).status,200);
  assert.deepEqual(sent.map(args => args[5].bytes), [color.photo, extra.photo, cover.photo]);
  assert.deepEqual(sent.map(args => args[3]), [card.message + '\nCouleur — Noir', '', '']);
});

test('Un identifiant WhatsApp privé ne sert jamais de téléphone au client', async t => {
  const thread = {chat:'12345678900@lid'};
  const db = {
    webInboxThread:{findFirst: async ({where}) => where.account === account && where.id===5 ? thread : null},
    order:{findMany: async ({where}) => {
      assert.equal(where.AND[0].OR[1].callerId,2);
      assert.deepEqual(where.AND[1].OR[0],{inboxLink:{threadId:5}});
      return [];
    }}
  };
  const box = new WebInbox(db);
  const request = await serve(t,box);
  box.account = account;
  box.state = 'ready';
  const get = async () => (await (await request('/threads/5/orders')).json()).phone;
  assert.equal(await get(),null);
  box.client = {getContactLidAndPhone: async () => [{lid:'autre',pn:customer}]};
  assert.equal(await get(),null);
  box.client.getContactLidAndPhone = async () => [{lid:thread.chat,pn:customer}];
  assert.equal(await get(),'+' + customer.split('@')[0]);
  box.client = null;
  assert.equal((await request('/threads/6/orders')).status,404);
});

test('Envoi de photo réservé aux conseillers, fichier unique et légende facultative', async t => {
  const client = new FakeClient();
  const box = new WebInbox(null, () => client);
  const request = await serve(t,box);
  const url = '/threads/4/reply/photo';
  const calls = [];
  box.reply = async (...args) => { calls.push(args); return {code: 200, entryId: 9}; };
  assert.equal((await request(url,null,photoForm(7))).status,503);
  box.connect();
  client.emit('ready');
  assert.equal((await request(url,'LIVREUR',photoForm(7))).status,403);
  assert.equal((await request(url,null,{lastId:7,text:'Test'})).status,415);
  const missing = photoForm(7,'texte seul');
  missing.delete('photo');
  assert.equal((await request(url,null,missing)).status,400);
  const duplicate = photoForm(7);
  duplicate.append('photo',new Blob([png],{type:'image/png'}),'autre.png');
  assert.equal((await request(url,null,duplicate)).status,400);
  assert.equal((await request(url,null,photoForm(7,'',png,'image/jpeg'))).status,415);
  assert.equal((await request(url,null,photoForm(7,'',Buffer.from('contenu invalide')))).status,415);
  assert.equal((await request(url,null,photoForm(7,'',Buffer.alloc(8 * 1024 * 1024 + 1)))).status,413);
  assert.equal((await request(url,null,photoForm(7,'{{prix}}'))).status,400);
  assert.equal((await request(url,null,photoForm(7,'a'.repeat(4001)))).status,400);
  assert.equal((await request(url,null,photoForm(0))).status,400);
  assert.equal(calls.length,0);
  assert.equal((await request(url,null,photoForm(7))).status,200);
  assert.equal((await request(url,'ADMIN',photoForm(8,' Tarif 😊\nLivraison '))).status,200);
  assert.deepEqual(calls[0].slice(0,4),[account,4,7,'']);
  assert.equal(calls[0][4].role,'APPELANT');
  assert.deepEqual(calls[0][5],{type:'image/png',bytes:png});
  assert.equal(calls[1][3],'Tarif 😊\nLivraison');
  assert.equal(calls[1][4].role,'ADMIN');
});

test('Photos privées entrantes et sortantes, contrôle du fichier et de la session', async t => {
  const client = new FakeClient();
  let download = 0;
  let bytes = png;
  let mimetype = 'image/png';
  let msg = {
    ...sample, type:'image', hasMedia:true, id:{id:'photo1',_serialized:'false_' + customer + '_photo1'},
    async downloadMediaStream() { download++; return {mimetype, stream:[bytes.subarray(0,4),bytes.subarray(4)]}; }
  };
  let entry = { ...parseEvent(msg).entry, thread:{chat:customer} };
  let key;
  client.getMessageById = async value => { key = value; return msg; };
  const db = { webInboxEntry: {findFirst: async ({where}) =>
    where.id === 7 && where.threadId === 4 && where.thread.account === account ? entry : null } };
  const box = new WebInbox(db, () => client);
  const request = await serve(t,box);
  const url = '/threads/4/messages/7/photo';
  assert.equal((await request(url)).status,503);
  box.connect();
  client.emit('ready');
  assert.equal((await request(url,'LIVREUR')).status,403);
  assert.equal((await request('/threads/0/messages/7/photo')).status,400);
  assert.equal((await request('/threads/5/messages/7/photo')).status,404);
  assert.equal((await request('/threads/4/messages/8/photo')).status,404);
  assert.equal(download,0);
  const res = await request(url);
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control'),/no-store/);
  assert.equal(res.headers.get('x-content-type-options'),'nosniff');
  assert.equal(res.headers.get('content-type'),'image/png');
  assert.equal(key,msg.id._serialized);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),png);
  const original = msg;
  for (const change of [{rawData:{isViewOnce:true}}, {isEphemeral:true}, {type:'chat'}, {hasMedia:false},
    {from:'123456@lid'}, {id:{id:'other'}}, {rawData:{size:9*1024*1024}}]) {
    msg = {...original,...change};
    assert.equal((await request(url)).status,404);
  }
  assert.equal(download,1);
  msg = {...original,fromMe:true,to:customer,id:{id:'photo2'}};
  entry = { ...parseEvent(msg).entry, thread:{chat:customer}, photoId:null, text:'[Photo · voir sur le téléphone]' };
  assert.equal((await request(url,'ADMIN')).status,200);
  assert.equal(key,'true_' + customer + '_photo2');
  mimetype = 'image/svg+xml';
  assert.equal((await request(url)).status,404);
  mimetype = 'image/png';
  bytes = Buffer.from('autre format');
  assert.equal((await request(url)).status,404);
  bytes = png;
  msg.downloadMediaStream = async () => { await box.stop(); return { mimetype, stream:[png] }; };
  assert.equal((await request(url)).status,404);
  assert.deepEqual(client.sent,[]);
});

test('Lecture privée des notes vocales, sans référence publique ni audio dans le texte', async t => {
  const client = new FakeClient();
  // Entête de test uniquement. Aucune voix ni conversation réelle.
  const bytes = Buffer.from('OggS' + 'x'.repeat(16));
  let mime = 'audio/ogg; codecs=opus';
  let downloads = 0;
  const original = {
    ...sample, type: 'ptt', hasMedia: true, body: 'contenu non textuel',
    async downloadMediaStream() {
      downloads++;
      return { mimetype: mime, stream: [bytes.subarray(0, 3), bytes.subarray(3)] };
    }
  };
  let msg = original;
  const entry = parseEvent(msg).entry;
  const safe = publicEntry(entry);
  assert.equal(safe.voice, true);
  assert.equal(safe.text, '');
  assert.equal(safe.remoteId, undefined);
  assert.equal(publicEntry({text: '[Audio · voir sur le téléphone]'}).voice, true);
  client.getMessageById = async key => key === 'false_' + customer + '_client-1' ? msg : null;
  const db = { webInboxEntry: {findFirst: async ({where}) =>
    where.id === 8 && where.threadId === 4 && where.thread.account === account
      ? { ...entry, thread: { chat: customer } } : null } };
  const box = new WebInbox(db, () => client);
  const request = await serve(t, box);
  const url = '/threads/4/messages/8/voice';
  assert.equal((await request(url)).status, 503);
  box.connect();
  client.emit('ready');
  assert.equal((await request(url,'GESTIONNAIRE')).status, 403);
  assert.equal((await request('/threads/5/messages/8/voice')).status, 404);
  assert.equal((await request('/threads/4/messages/8/photo')).status, 404);
  box.account = 'another';
  assert.equal((await request(url)).status, 404);
  box.account = account;
  for (const change of [{type:'image'}, {hasMedia:false}, {from:'999999@lid'}, {isViewOnce:true},
    {rawData:{isEphemeral:true}}, {rawData:{size:17*1024*1024}}, {id:{id:'other'}}]) {
    msg = { ...original, ...change };
    assert.equal((await request(url)).status, 404);
  }
  assert.equal(downloads, 0);
  msg = original;
  const res = await request(url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.equal(res.headers.get('content-type'), 'audio/ogg');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
  msg = { ...original, type: 'audio' };
  assert.equal((await request(url, 'ADMIN')).status, 200);
  mime = 'text/html';
  assert.equal((await request(url)).status, 404);
  mime = 'audio/mp4';
  assert.equal((await request(url)).status, 404);
  msg = { ...original, async downloadMediaStream() {
    await box.stop();
    return {mimetype:'audio/ogg', stream:[bytes]};
  } };
  assert.equal((await request(url)).status, 404);
  assert.equal(client.sent.length, 0);
});

test('Accueil privé uniquement, aucune reprise de l’historique ni envoi sur une autre session', async t => {
  const client = new FakeClient();
  const box = new WebInbox(null, () => client);
  t.after(() => box.stop());
  const received = [];
  box.record = async (owner, event, agent, source) => {
    if (source) received.push([owner, event.chat]);
  };
  box.connect();
  client.emit('ready');
  const timestamp = Math.floor(Date.now()/1000);
  for (const extra of [
    {from:'123456789@g.us'}, {from:'status@broadcast'}, {from:account}, {fromMe:true,to:customer},
    {broadcast:true}, {isStatus:true}, {isViewOnce:true}, {timestamp:1}, {timestamp:undefined},
    {type:'notification_template'}, {type:'ptt',body:''}
  ]) client.emit('message_create', {...sample, timestamp, ...extra});
  await Promise.all(box.tasks.values());
  assert.deepEqual(received, [[account, customer]]);
  client.getContactLidAndPhone = async () => {
    await box.stop();
    return [];
  };
  await box.welcome(client, account, customer, 1);
  assert.equal(client.sent.length, 0);
});

test('Un seul accueil au premier message, compteur et attente conservés jusqu’à une réponse humaine', {
  skip: !process.env.TEST_LOCAL_INBOX
}, async t => {
  const { PrismaClient } = await import('@prisma/client');
  const { readFileSync } = await import('node:fs');
  const password = readFileSync('.af-local/pg-password','utf8').trim();
  const db = new PrismaClient({datasources: {db:{url:'postgresql://aflocal:' + password + '@127.0.0.1:55483/postgres'}}});
  const fixture = Date.now() + '@c.us';
  const client = new FakeClient();
  client.info = {wid:{_serialized:fixture}};
  const box = new WebInbox(db, () => client);
  t.after(async () => {
    await db.webInboxThread.deleteMany({where:{account:fixture}});
    await db.$disconnect();
  });
  const request = await serve(t, box);
  const alias = '222222222222@lid';
  client.getContactLidAndPhone = async ([id]) =>
    [customer,alias].includes(id) ? [{pn:customer,lid:alias}] : [];
  const send = client.sendMessage.bind(client);
  let seen;
  client.sendMessage = async (to, body, options) => {
    seen = options.sendSeen;
    return send(to, body, options);
  };
  const receive = (id, fields = {}) => client.emit('message_create',
    {...sample, timestamp:Math.floor(Date.now()/1000), id:{id}, ...fields});
  const drain = async () => { while (box.tasks.size) await Promise.all(box.tasks.values()); };
  box.connect();
  client.emit('ready');
  receive('one', {type:'image',hasMedia:true,body:''});
  receive('one', {type:'image',hasMedia:true,body:''});
  receive('two');
  await drain();
  assert.deepEqual(client.sent, [{to:customer,body:greetingText}]);
  assert.equal(seen,false);
  assert.match(greetingText,/capture d’écran.*produit.*nom.*numéro de téléphone.*lieu de livraison/s);
  const [thread] = (await (await request('/threads?waiting=true')).json()).threads;
  const path = '/threads/' + thread.id;
  const history = async () => (await (await request(path)).json()).messages;
  const entries = await history();
  assert.equal(entries.length,3);
  const greeting = entries.find(row => row.outgoing);
  assert.equal(greeting.agentName, greetingAuthor);
  assert.equal(greeting.text, greetingText);
  const unread = async () => (await (await request('/unread')).json()).total;
  assert.equal(await unread(),2);
  assert.equal((await request(path+'/reply',null,{text:'Bonjour !',lastId:entries[2].id})).status,200);
  await drain();
  assert.equal(await unread(),0);
  assert.equal((await (await request('/threads?waiting=true')).json()).threads.length,0);
  client.emit('ready');
  receive('three');
  receive('four',{from:alias});
  receive('archived',{from:'22334455@c.us',timestamp:1});
  await drain();
  assert.equal(client.sent.length,2);
  assert.equal((await history()).filter(m=>m.agentName===greetingAuthor).length,1);
  const stranger = '1234567@c.us';
  receive('other',{from:stranger});
  await drain();
  assert.deepEqual(client.sent.at(-1),{to:stranger,body:greetingText});
  const other = (await (await request('/threads?waiting=true')).json()).threads.find(s=>s.phone==='+1234567');
  assert.equal(other.last.agentName,greetingAuthor);
  assert.equal((await (await request('/unread')).json()).byThread[other.id],1);
  receive('manual',{fromMe:true,to:stranger,body:'Bonjour depuis le téléphone'});
  await drain();
  assert.equal((await (await request('/unread')).json()).byThread[other.id],undefined);
  assert.equal(box.warning,false);
  let attempts = 0;
  client.sendMessage = async () => { attempts++; throw Error('Hors ligne'); };
  receive('failed',{from:'99887766@c.us'});
  receive('after-failure',{from:'99887766@c.us'});
  await drain();
  assert.equal(attempts,1);
  const failed = (await (await request('/threads?waiting=true')).json()).threads.find(s=>s.phone==='+99887766');
  assert.equal((await (await request('/unread')).json()).byThread[failed.id],2);
  receive('late',{fromMe:true,to:'99887766@c.us',body:greetingText});
  await drain();
  assert.equal((await (await request('/unread')).json()).byThread[failed.id],2);
  assert.equal(attempts,1);
});

test('Deux agents, une seule réponse, destinataire imposé et historique isolé', {
  skip: !process.env.TEST_LOCAL_INBOX
}, async t => {
  const { PrismaClient } = await import('@prisma/client');
  const { readFileSync } = await import('node:fs');
  const password = readFileSync('.af-local/pg-password','utf8').trim();
  const db = new PrismaClient({datasources: {db:{url:'postgresql://aflocal:' + password + '@127.0.0.1:55483/postgres'}}});
  const client = new FakeClient();
  const box = new WebInbox(db, () => client);
  const fixture = 'test-' + Date.now();
  t.after(async () => {
    await db.webInboxThread.deleteMany({where:{account:fixture}});
    await db.$disconnect();
  });
  const request = await serve(t, box);
  box.connect();
  client.emit('ready');
  box.account = fixture;
  const start = box.updates.snapshot('', 2).cursor;
  client.emit('message_create', sample);
  client.emit('message_create', sample);
  await box.tasks.get(customer);
  const list = await (await request('/threads?waiting=true')).json();
  assert.equal(list.threads.length, 1);
  const thread = list.threads[0];
  const change = box.updates.snapshot(start, 2);
  assert.deepEqual(change.threads, [thread.id]);
  assert.equal(box.updates.revision, 1);
  const path = '/threads/' + thread.id;
  const unread = async role => (await request('/unread',role)).json();
  assert.deepEqual(await unread(), {total:1,byThread:{[thread.id]:1}});
  assert.equal((await request(path + '/seen',null,{ids:[]})).status,400);
  assert.equal((await request(path + '/seen',null,{ids:[thread.last.id]})).status,204);
  assert.ok(box.updates.snapshot(change.cursor, 2).seen);
  assert.equal(box.updates.snapshot(change.cursor, 1).seen, false);
  assert.equal((await unread()).total,0);
  assert.equal((await unread('ADMIN')).total,1);
  const send = () => request(path + '/reply', 'APPELANT', {text:'Oui', lastId:thread.last.id, to:'999999@c.us'});
  assert.deepEqual((await Promise.all([send(),send()])).map(r=>r.status).sort(), [200,409]);
  await box.tasks.get(customer);
  assert.deepEqual(client.sent,[{to:customer,body:'Oui'}]);
  assert.deepEqual(box.updates.snapshot(change.cursor, 1).threads, [thread.id]);
  const history = await (await request(path)).json();
  assert.equal(history.messages.length,2);
  assert.equal(history.messages[1].agentName, 'Awa Test');
  assert.equal((await (await request('/threads?waiting=true')).json()).threads.length,0);
  assert.equal((await unread('ADMIN')).total,0);
  for (const id of ['client-2','client-3']) client.emit('message_create', {...sample,timestamp:Math.floor(Date.now()/1000),id:{id}});
  await box.tasks.get(customer);
  assert.deepEqual(await unread('ADMIN'), {total:2,byThread:{[thread.id]:2}});
  const entries = (await (await request(path)).json()).messages;
  assert.equal((await unread()).total,2);
  await request(path + '/seen',null,{ids:[entries[3].id,entries[3].id]});
  assert.equal((await unread()).total,1);
  assert.equal((await unread('ADMIN')).total,2);
  box.account = 'another-test';
  assert.equal((await unread()).total,0);
  await request(path + '/seen',null,{ids:[entries[2].id]});
  assert.equal((await request(path)).status,404);
  assert.equal((await send()).status,404);
  box.account = fixture;
  assert.equal((await unread()).total,1);
  const photo = {...sample,timestamp:Math.floor(Date.now()/1000),type:'image',hasMedia:true,body:'Mon colis',id:{id:'photo',_serialized:'false_' + customer + '_photo'},
    async downloadMediaStream() { return {mimetype:'image/png',stream:[png]}; }};
  client.getMessageById = async key => key === photo.id._serialized ? photo : null;
  client.emit('message_create',photo);
  await box.tasks.get(customer);
  const card = (await (await request('/threads')).json()).threads[0].last;
  const last = (await (await request(path)).json()).messages.at(-1);
  assert.deepEqual(card,last);
  assert.equal(last.photo,true);
  assert.equal(last.text,'Mon colis');
  assert.equal(last.photoId,undefined);
  assert.equal(last.remoteId,undefined);
  const photoUrl = path + '/messages/' + last.id + '/photo';
  assert.equal((await request(photoUrl)).status,200);
  box.account = 'another-test';
  assert.equal((await request(photoUrl)).status,404);
  const sendPhoto = () => request(path + '/reply/photo',null,photoForm(last.id,'Votre colis'));
  assert.equal((await sendPhoto()).status,404);
  box.account = fixture;
  assert.deepEqual((await Promise.all([sendPhoto(),sendPhoto()])).map(r=>r.status).sort(),[200,409]);
  await box.tasks.get(customer);
  assert.equal(client.sent.length,2);
  assert.equal(client.sent[1].to,customer);
  const media = client.sent[1].body;
  assert.ok(media instanceof web.MessageMedia);
  assert.equal(media.mimetype,'image/png');
  assert.equal(media.filename,'photo.png');
  assert.deepEqual(Buffer.from(media.data,'base64'),png);
  const updated = (await (await request(path)).json()).messages;
  assert.equal(updated.filter(m=>m.outgoing && m.photo).length,1);
  assert.equal(updated.at(-1).agentName,'Awa Test');
  assert.equal(updated.at(-1).text,'Votre colis');
  assert.equal((await unread()).total,0);
  assert.equal((await request(path + '/reply/photo',null,photoForm(updated.at(-1).id))).status,200);
  const plain = (await (await request(path)).json()).messages.at(-1);
  assert.equal(plain.photo,true);
  assert.equal(plain.text,'');
  let lastId = plain.id;
  const before = client.sent.length;
  for (let i = 0; i < 5; i++) {
    const response = await request(path + '/reply/photo', null, photoForm(lastId, i ? '' : 'Collection'));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.ok(result.entryId > lastId);
    lastId = result.entryId;
  }
  assert.equal(client.sent.length, before + 5);
  const queue = (await (await request(path)).json()).messages.slice(-5);
  assert.deepEqual(queue.map(m => m.text), ['Collection', '', '', '', '']);
  assert.equal(queue.at(-1).id, lastId);
  client.emit('message_create', {...sample, timestamp:Math.floor(Date.now()/1000), id: {id:'incoming-after-photos'}});
  await box.tasks.get(customer);
  assert.equal((await request(path + '/reply/photo', null, photoForm(lastId))).status, 409);
  assert.equal(client.sent.length, before + 5);
});

test('Stockage cloud chiffré et dissociation sur une archive fictive', async t => {
  const { InboxStore, InboxAuth } = await import('../services/web-inbox-store.js');
  const fs = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const directory = await fs.mkdtemp(join(tmpdir(), 'af-inbox-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let row;
  const db = {webInboxSession:{
    findUnique: async () => row,
    findUniqueOrThrow: async () => row,
    upsert: async ({create}) => { row = create; },
    deleteMany: async () => { row = null; }
  }};
  const store = new InboxStore(db, directory, 'test-only');
  const factory = () => new InboxAuth({store,dataPath:directory,backupSyncIntervalMs:60000});
  const initial = factory();
  initial.setup({options:{puppeteer:{}}});
  await initial.beforeBrowserInitialized();
  const file = join(initial.userDataDir, 'Default', 'IndexedDB','example.txt');
  await fs.mkdir(join(initial.userDataDir, 'Default', 'IndexedDB'), {recursive:true});
  await fs.writeFile(file, 'sample-fixture');
  await initial.storeRemoteSession();
  assert.ok(await store.sessionExists());
  assert.ok(Buffer.isBuffer(row.encrypted) && row.encrypted.length > 28);
  const restored = factory();
  restored.setup({options:{puppeteer:{}}});
  await restored.beforeBrowserInitialized();
  assert.equal(await fs.readFile(file, 'utf8'),'sample-fixture');
  const wrongKey = new InboxStore(db, directory, 'different-test-key');
  await assert.rejects(wrongKey.extract({path:join(directory, 'unused.zip')}));
  await restored.disconnect();
  const fallback = new InboxAuth({store:wrongKey,dataPath:directory,backupSyncIntervalMs:60000});
  const client = new EventEmitter();
  client.options = {puppeteer:{}};
  let error = false;
  client.on('inbox_restore_error', () => { error = true; });
  fallback.setup(client);
  await fallback.beforeBrowserInitialized();
  assert.equal(error,true);
  assert.equal(fallback.store,wrongKey);
  assert.deepEqual(await fs.readdir(fallback.userDataDir),[]);
  await fallback.destroy();
  assert.equal(await store.sessionExists(),true);
  await restored.logout();
  assert.equal(await store.sessionExists(),false);
});

test('Réponses rapides communes, administration hors connexion et champs obligatoires', async t => {
  const entries = [];
  const table = {
    findMany: async () => entries,
    create: async ({data}) => {
      const template = { ...data, version:1, id:1 };
      entries.push(template);
      return template;
    },
    updateMany: async ({where,data}) => {
      if (entries[0]?.version !== where.version) return { count:0 };
      Object.assign(entries[0], {title:data.title,text:data.text,version:where.version+1});
      return { count:1 };
    },
    deleteMany: async ({where}) => {
      if (entries[0]?.version !== where.version) return { count:0 };
      entries.pop();
      return { count:1 };
    }
  };
  const client = new FakeClient();
  const box = new WebInbox({webInboxTemplate:table}, () => client);
  const request = await serve(t, box);
  const path = '/templates';
  const data = {title:'Prix',text:'Le prix est de {{prix}} F CFA.'};
  assert.equal((await request(path, 'LIVREUR')).status,403);
  assert.equal((await request(path, 'APPELANT',data)).status,403);
  assert.equal((await request(path, 'ADMIN',{...data,title:'  '})).status,400);
  assert.equal((await request(path, 'ADMIN',{...data,text:'a'.repeat(4001)})).status,400);
  assert.equal((await request(path, 'ADMIN',data)).status,201);
  const list = async () => (await (await request(path, 'APPELANT')).json()).templates;
  assert.equal((await list())[0].text,data.text);
  const update = {...data,text:'Prix mis à jour',version:1};
  for (const method of ['PUT','DELETE']) {
    assert.equal((await request(path+'/1', 'APPELANT',update,method)).status,403);
  }
  assert.equal((await request(path+'/1', 'ADMIN',update,'PUT')).status,204);
  assert.equal((await list())[0].text,update.text);
  assert.equal((await request(path+'/1', 'ADMIN',update,'PUT')).status,409);
  assert.equal((await request(path+'/1', 'ADMIN',update,'DELETE')).status,409);
  assert.equal((await request(path+'/1', 'ADMIN',{version:2},'DELETE')).status,204);
  assert.deepEqual(await list(),[]);
  box.connect();
  client.emit('ready');
  assert.equal((await request('/threads/1/reply','APPELANT',{lastId:1,text:data.text})).status,400);
  assert.equal(client.sent.length,0);
});
