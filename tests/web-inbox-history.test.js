import test from 'node:test';
import assert from 'node:assert/strict';
import { WebInbox, greetingAuthor, greetingText } from '../services/web-inbox.service.js';
import { syncHistory } from '../services/web-inbox-history.js';

const account = '2250100000000@c.us';
const customer = '2250700000000@c.us';
const now = Math.floor(Date.now() / 1000) - 10;
const active = () => true;
const message = (chat, id, timestamp, outgoing = false, body = 'Bonjour') => ({
  type: 'chat', timestamp, body, id: {id}, fromMe: outgoing,
  from: outgoing ? account : chat, to: outgoing ? chat : account
});
const thread = (id, messages) => ({
  id: {_serialized: id}, timestamp: now, lastMessage: messages.at(-1),
  async fetchMessages({limit}) { return messages.slice(-limit); }
});

test('Reprise limitée aux discussions privées, lectures bornées et erreurs isolées', async () => {
  const skipped = [account, '123456@g.us', 'status@broadcast', '123456@newsletter']
    .map(id => thread(id, []));
  skipped.push({...thread(customer, []), isLocked: true}, {...thread(customer, []), isGroup: true},
    {...thread(customer, []), timestamp: now - 8 * 86400});
  for (const item of skipped) item.fetchMessages = async () => assert.fail('Fil exclu');
  let running = 0, peak = 0;
  const chats = Array.from({length:17}, (_, i) => ({
    ...thread((200000 + i) + '@lid', []),
    async fetchMessages({limit, fromMe}) {
      assert.equal(fromMe, undefined);
      assert.ok(limit > 0 && Number.isFinite(limit));
      peak = Math.max(peak, ++running);
      await new Promise(resolve => setImmediate(resolve));
      running--;
      if (i === 3) throw Error('Fil inaccessible');
      return [];
    }
  }));
  const progress = [];
  const stats = await syncHistory({}, {getChats: async () => [...skipped, ...chats, chats[0]]},
    account, active, value => progress.push(value));
  assert.deepEqual(stats, {threads:17, messages:0, failed:1});
  assert.deepEqual(progress.at(-1), stats);
  assert.equal(progress[0].threads, 1);
  assert.ok(peak > 0 && peak <= 2);
});

test('Une déconnexion pendant la lecture interrompt la reprise avant toute écriture', async () => {
  let connected = true;
  const chat = thread(customer, [message(customer, 'a', now)]);
  chat.fetchMessages = async () => { connected = false; return [chat.lastMessage]; };
  const stats = await syncHistory({}, {getChats:async () => [chat]}, account, () => connected);
  assert.deepEqual(stats, {threads:0,messages:0,failed:0});
});

const temporary = process.env.TEST_LOCAL_INBOX === 'true' &&
  process.env.DATABASE_URL?.includes('@127.0.0.1:55483/postgres?schema=test_commerce_');

test('Sept jours des deux côtés, sans accueil, perte de lecture ni doublon en base', {
  skip: !temporary
}, async t => {
  const { PrismaClient } = await import('@prisma/client');
  const db = new PrismaClient();
  t.after(() => db.$disconnect());
  const box = new WebInbox(db);
  box.record = box.welcome = () => assert.fail('Aucun message en direct');
  const agent = await db.user.create({data:{
    email:'history@test.example', password:'unused', prenom:'Agent', nom:'Test', role:'APPELANT'
  }});
  const existing = await db.webInboxThread.create({data:{
    account, chat:customer, name:'Nom récent', waiting:true,
    entries: {create:[
      {remoteId:'agent', outgoing:true, text:'Réponse humaine', sentAt:new Date((now-120)*1000),
        agentName:'Agent Test',agentId:agent.id},
      {remoteId:'read', outgoing:false, text:'Déjà lu', sentAt:new Date((now-60)*1000),
        seenBy:{create:{userId:agent.id}}}
    ]}
  }});
  const read = id => db.webInboxThread.findUnique({
    where:{account_chat:{account, chat:id}},
    include:{entries:{orderBy:[{sentAt:'asc'},{id:'asc'}], include:{seenBy:true}}}
  });
  const phone = '2250200000000@c.us';
  const lid = '12345678@lid';
  const welcome = thread(lid, [
    {...message(lid,'client',now-12),rawData:{notifyName:'Nom du client'}},
    message(lid,'automatic',now-10,true,greetingText)
  ]);
  const photo = {...message(customer,'photo',now-200,true),type:'image',hasMedia:true};
  const messages = [
    message(customer,'too-old',now-8*86400), message(customer,'future',now+3600),
    {...message(customer,'ephemeral',now-400),isEphemeral:true},
    {...message(customer,'private',now-400),rawData:{isViewOnce:true}},
    message(phone,'wrong',now-400), {...message(customer,'broadcast',now-400),broadcast:true},
    {...message(customer,'voice',now-240),type:'ptt'}, photo, photo,
    message(customer,'agent',now-120,true,'Ne pas écraser'), message(customer,'read',now-60)
  ];
  const chats = [thread(customer,messages), thread(phone,[message(phone,'outgoing',now-6*86400,true)]), welcome];
  const client = {getChats:async () => chats};
  const initial = await syncHistory(box, client, account, active);
  assert.deepEqual(initial, {threads:3,messages:5,failed:0});
  const first = await read(customer);
  assert.equal(first.id,existing.id);
  assert.equal(first.name,'Nom récent');
  assert.equal(first.waiting,true);
  assert.deepEqual(first.entries.map(e=>e.remoteId), ['voice','photo','agent','read']);
  assert.equal(+first.updatedAt, (now-60)*1000);
  assert.ok(first.entries[1].photoId);
  assert.equal(first.entries[2].text,'Réponse humaine');
  assert.equal(first.entries[2].agentId,agent.id);
  assert.equal(first.entries[3].seenBy[0].userId,agent.id);
  const other = await read(phone);
  assert.equal(other.waiting,false);
  assert.equal(other.entries[0].agentName,null);
  const greeted = await read(lid);
  assert.equal(greeted.waiting,true);
  assert.equal(greeted.entries[1].agentName,greetingAuthor);
  assert.equal(greeted.name,'Nom du client');
  assert.equal((await syncHistory(box,client,account,active)).messages,0);
  messages.push(message(customer,'new',now,true));
  assert.equal((await syncHistory(box,client,account,active)).messages,1);
  assert.equal((await read(customer)).waiting,false);
  assert.equal((await read(customer)).entries.at(-1).remoteId,'new');
});

test('Liste différée, transfert tardif depuis le téléphone et repli sur le cache', {
  skip: !temporary
}, async t => {
  const { PrismaClient } = await import('@prisma/client');
  const db = new PrismaClient();
  t.after(() => db.$disconnect());
  const box = new WebInbox(db);
  const first = '2250400000000@c.us', second = '2250500000000@c.us';
  const last = message(first,'recent',now,true);
  let lists = 0, requests = 0;
  const chats = [{
    ...thread(first,[last]),
    async fetchMessages() { return requests ? [message(first,'previous',now-200),last] : [last]; },
    async syncHistory() { requests++; return true; }
  }, {
    ...thread(second,[]),
    async fetchMessages(options) {
      if (options) throw Error('Chargement des messages précédents indisponible');
      return [message(second,'cache',now-120)];
    }
  }];
  const client = {getChats:async () => ++lists === 1 ? [] : chats};
  assert.deepEqual(await syncHistory(box,client,account,active), {threads:2,messages:3,failed:1});
  assert.equal(requests,1);
  assert.equal((await db.webInboxThread.findUnique({where:{account_chat:{account,chat:first}}})).waiting,false);
});

test('Reprise progressive, plafond par fil et signalement des historiques incomplets', {
  skip: !temporary
}, async t => {
  const { PrismaClient } = await import('@prisma/client');
  const db = new PrismaClient();
  t.after(() => db.$disconnect());
  const id = '2250300000000@c.us';
  const rows = Array.from({length:1030}, (_,i) => message(id,'m'+i,now-1030+i));
  const box = new WebInbox(db);
  const client = { getChats:async () => [thread(id,rows)] };
  assert.deepEqual(await syncHistory(box,client,account,active),{threads:1,messages:1024,failed:1});
  assert.equal(await db.webInboxEntry.count({where:{thread:{account,chat:id}}}),1024);
});
