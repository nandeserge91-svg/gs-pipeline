import express from 'express';
import multer from 'multer';
import { Prisma } from '@prisma/client';
import { authenticate, authorize } from '../middlewares/auth.middleware.js';
import prisma from '../config/prisma.js';
import { WebInbox, greetingAuthor, latestEntry, maxPhotoSize, publicEntry, validPhoto } from '../services/web-inbox.service.js';
import { templateRoutes } from './web-inbox-templates.routes.js';
import { catalogRoutes, customerOrders, prepareProduct } from './web-inbox-commerce.routes.js';

export const inbox = new WebInbox(prisma);
const admin = authorize('ADMIN');
const entryFields = { id: true, outgoing: true, agentName: true, text: true, sentAt: true, photoId: true };
const positive = n => Number.isSafeInteger(n) && n > 0 && n < 2147483648;
const uploadPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: maxPhotoSize, fields: 2, fieldSize: 16384, parts: 3, fieldNameSize: 32 }
}).single('photo');

function readPhoto(req, res, next) {
  if (!positive(Number(req.params.id))) return res.status(400).json({ error: 'Conversation invalide.' });
  if (!req.is('multipart/form-data')) return res.status(415).json({ error: 'Photo manquante.' });
  uploadPhoto(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'La photo dépasse 8 Mo.' });
    if (error || !req.file) return res.status(400).json({ error: 'Choisissez une seule photo.' });
    if (!validPhoto(req.file.mimetype, req.file.buffer)) {
      return res.status(415).json({ error: 'Choisissez une image JPEG, PNG ou WebP valide.' });
    }
    next();
  });
}

export function webInboxRoutes(box = inbox, auth = authenticate) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  }, auth, authorize('ADMIN', 'APPELANT'));

  router.use('/templates', templateRoutes(box));
  router.use('/catalog', catalogRoutes(box));
  router.get('/status', (req, res) => res.json(box.status(req.user.role === 'ADMIN')));
  router.get('/changes', (req, res) => {
    const since = typeof req.query.since === 'string' ? req.query.since.slice(0, 80) : '';
    box.updates.watch(res, since, req.user.id);
  });
  router.get('/unread', async (req, res) => {
    const account = box.account;
    const result = { total: 0, byThread: {} };
    if (!account || box.state !== 'ready') return res.json(result);
    try {
      // La lecture est personnelle. La dernière réponse de l'équipe clôt
      // tous les messages précédents, même si certains n'ont pas été lus.
      const counts = await box.db.$queryRaw`
        SELECT t.id, COUNT(*)::int AS count
        FROM web_inbox_threads t
        JOIN web_inbox_entries e ON e."threadId" = t.id
        WHERE t.account = ${account} AND t.waiting AND NOT e.outgoing
          AND NOT EXISTS (
            SELECT 1 FROM web_inbox_entries r
            WHERE r."threadId" = t.id AND r.outgoing
              AND (r."agentId" IS NOT NULL OR r."agentName" IS DISTINCT FROM ${greetingAuthor})
              AND (r."sentAt",r.id) > (e."sentAt",e.id)
          )
          AND NOT EXISTS (
            SELECT 1 FROM web_inbox_seen s WHERE s."entryId" = e.id AND s."userId" = ${req.user.id}
          )
        GROUP BY t.id`;
      for (const { id, count } of counts) {
        result.byThread[id] = count;
        result.total += count;
      }
      res.json(result);
    } catch { res.status(500).json({ error: 'Compteur indisponible.' }); }
  });
  router.post('/connect', admin, (req, res) => {
    try {
      box.connect();
      res.json(box.status(true));
    } catch {
      res.status(503).json({ error: 'Impossible de démarrer WhatsApp Web.' });
    }
  });
  router.post('/cancel', admin, async (req, res) => {
    if (box.state === 'ready') return res.status(409).json({error: 'Le téléphone est déjà connecté.'});
    await box.stop();
    res.json(box.status(true));
  });
  router.post('/disconnect', admin, async (req, res) => {
    await box.stop(true);
    res.json(box.status(true));
  });

  router.use((req, res, next) => {
    if (!box.account || box.state !== 'ready') return res.status(503).json({ error: 'WhatsApp déconnecté.' });
    req.account = box.account;
    next();
  });
  router.post('/sync', admin, (req, res) => {
    if (!box.synchronize()) return res.status(503).json({error: 'La synchronisation est indisponible.'});
    res.status(202).json(box.status(true).history);
  });
  router.get('/threads', async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const limit = Math.max(1, Math.min(500, Number.parseInt(req.query.limit, 10) || 50));
    const where = { account: req.account };
    if (req.query.waiting === 'true') where.waiting = true;
    if (q) {
      const digits = q.replace(/\D/g, '');
      where.OR = [{ name: { contains: q, mode: 'insensitive' } }];
      if (digits) where.OR.push({ chat: { contains: digits } });
    }
    try {
      const rows = await box.db.webInboxThread.findMany({
        where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: limit + 1,
        select: { id: true, name: true, chat: true, waiting: true,
          entries: { select: entryFields, orderBy: latestEntry, take: 1 } }
      });
      const threads = rows.slice(0, limit).map(({ chat, entries, ...thread }) => ({
        ...thread, phone: chat.endsWith('@c.us') ? '+' + chat.split('@')[0] : null,
        last: publicEntry({ ...entries[0], text: entries[0]?.text.slice(0, 100) })
      }));
      res.json({ threads, more: rows.length > limit });
    } catch { res.status(500).json({ error: 'Conversations indisponibles.' }); }
  });
  router.get('/threads/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!positive(id)) return res.sendStatus(400);
    const limit = Math.max(1, Math.min(500, Number.parseInt(req.query.limit, 10) || 60));
    try {
      const thread = await box.db.webInboxThread.findFirst({
        where: { id, account: req.account },
        select: { entries: { select: entryFields, orderBy: latestEntry, take: limit + 1 } }
      });
      if (!thread) return res.sendStatus(404);
      res.json({ messages: thread.entries.slice(0, limit).reverse().map(publicEntry), more: thread.entries.length > limit });
    } catch { res.status(500).json({ error: 'Historique indisponible.' }); }
  });
  router.get('/threads/:id/messages/:entryId/:kind(photo|voice)', async (req, res) => {
    const threadId = Number(req.params.id);
    const id = Number(req.params.entryId);
    if (!positive(threadId) || !positive(id)) return res.sendStatus(400);
    try {
      const file = await box.attachment(req.account, threadId, id, req.params.kind, () => res.destroyed);
      if (!file || box.account !== req.account || box.state !== 'ready') return res.sendStatus(404);
      res.set('X-Content-Type-Options', 'nosniff').type(file.type).send(file.bytes);
    } catch { res.sendStatus(502); }
  });
  router.post('/threads/:id/seen', async (req, res) => {
    const threadId = Number(req.params.id);
    const ids = req.body?.ids;
    if (!positive(threadId) || !Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(positive)) {
      return res.sendStatus(400);
    }
    try {
      const marked = await box.db.$executeRaw`
        INSERT INTO web_inbox_seen ("entryId", "userId")
        SELECT e.id, ${req.user.id}::int FROM web_inbox_entries e
        JOIN web_inbox_threads t ON t.id = e."threadId"
        WHERE t.account = ${req.account} AND t.id = ${threadId}
          AND NOT e.outgoing AND e.id IN (${Prisma.join(ids)})
        ON CONFLICT DO NOTHING`;
      if (marked && box.account === req.account) box.updates.changed({ userId: req.user.id });
      res.sendStatus(204);
    } catch { res.status(500).json({ error: 'Lecture non enregistrée.' }); }
  });
  async function reply(req, res) {
    const id = Number(req.params.id);
    const photo = req.file && { type: req.file.mimetype, bytes: req.file.buffer };
    const { text: raw = '', lastId: ref } = req.body || {};
    // FormData transforme les sauts de ligne du brouillon en CRLF.
    const text = photo && typeof raw === 'string' ? raw.replaceAll('\r\n', '\n') : raw;
    const lastId = photo && typeof ref === 'string' ? Number(ref) : ref;
    if (!positive(id) || !positive(lastId) || typeof text !== 'string' || (!photo && !text.trim())
      || text.length > 4000 || text.includes('\0')) return res.status(400).json({ error: 'Message invalide.' });
    if (text.includes('{{') || text.includes('}}')) {
      return res.status(400).json({ error: 'Complétez les champs de la réponse avant l’envoi.' });
    }
    try {
      const { code, entryId } = await box.reply(req.account, id, lastId, text.trim(), req.user, photo);
      if (code === 200) return res.json({ ok: true, entryId });
      res.status(code).json({ error: code === 409
        ? 'La conversation a changé. Relisez les derniers messages avant de répondre.'
        : 'Conversation indisponible.' });
    } catch {
      res.status(502).json({ error: 'Envoi non confirmé. Vérifiez sur le téléphone avant de réessayer.' });
    }
  }
  router.post('/threads/:id/reply', reply);
  router.post('/threads/:id/reply/photo', readPhoto, reply);
  router.post('/threads/:id/reply/product', prepareProduct(box), reply);
  router.get('/threads/:id/orders', customerOrders(box));
  return router;
}
