import express from 'express';
import multer from 'multer';
import { authorize } from '../middlewares/auth.middleware.js';
import { privateChat, validPhoto } from '../services/web-inbox.service.js';
import { calculatePriceByQuantity } from '../utils/price-by-quantity.util.js';

const positive = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const productFields = {
  id: true, code: true, nom: true, prixUnitaire: true, prix1: true, prix2: true, prix3: true,
  inboxCard: { select: { description: true, version: true, mime: true } }
};

// Seul le texte explicitement destiné au client est public. La description
// interne, la référence, les niveaux de stock et les scripts restent privés.
function card(p) {
  const price = calculatePriceByQuantity(p, 1);
  const description = p.inboxCard?.description || '';
  return {
    id: p.id, name: p.nom, code: p.code, price, description,
    message: [p.nom, description, price.toLocaleString('fr-FR') + ' F CFA'].filter(Boolean).join('\n'),
    version: p.inboxCard?.version ?? 0, hasPhoto: !!p.inboxCard?.mime
  };
}
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fields: 3, fileSize: 1024 * 1024, fieldSize: 4096, parts: 4 }
}).single('photo');
const changed = res => res.status(409).json({ error: 'Fiche modifiée ou retirée. Actualisez le catalogue avant de continuer.' });

export function catalogRoutes(box) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    const candidates = req.query.add === 'true';
    if (candidates && req.user.role !== 'ADMIN') return res.sendStatus(403);
    try {
      const items = await box.db.product.findMany({
        where: { actif: true, ...(candidates
          ? { OR: [{ inboxCard: null }, { inboxCard: { published: false } }] }
          : { inboxCard: { published: true } }) },
        orderBy: [{ nom: 'asc' }, { code: 'asc' }], select: productFields
      });
      res.json({ products: items.map(card) });
    } catch { res.status(500).json({ error: 'Catalogue indisponible.' }); }
  });

  router.get('/:id/photo', async (req, res) => {
    const productId = Number(req.params.id), version = Number(req.query.v);
    if (!positive(productId) || !positive(version)) return res.sendStatus(400);
    try {
      const file = await box.db.webInboxCard.findFirst({
        where: { productId, version, product: { actif: true }, ...(req.user.role !== 'ADMIN' && { published: true }) },
        select: { photo: true, mime: true }
      });
      if (!file?.photo || !validPhoto(file.mime, file.photo)) return res.sendStatus(404);
      res.set('X-Content-Type-Options', 'nosniff').type(file.mime).send(file.photo);
    } catch { res.sendStatus(500); }
  });

  router.delete('/:id', authorize('ADMIN'), async (req, res) => {
    const productId = Number(req.params.id), version = req.body?.version;
    if (!positive(productId) || !positive(version)) return res.sendStatus(400);
    try {
      const result = await box.db.webInboxCard.updateMany({
        where: { productId, version, published: true },
        data: { published: false, version: { increment: 1 } }
      });
      if (!result.count) return changed(res);
      res.json({ ok: true });
    } catch { res.status(500).json({ error: 'Retrait de la fiche impossible.' }); }
  });

  const receive = (req, res, next) => {
    upload(req, res, error => {
      if (error?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'La photo préparée dépasse 1 Mo.' });
      if (error || !req.is('multipart/form-data')) return res.sendStatus(400);
      next();
    });
  };
  const save = async (req, res) => {
    const adding = req.method === 'POST';
    const productId = Number(req.params.id), version = Number(req.body.version);
    const description = req.body.description;
    const photo = req.file;
    if (!positive(productId) || !(version === 0 || positive(version)) || typeof description !== 'string'
      || description.length > 800 || /\0|\{\{|\}\}/.test(description) || (photo && req.body.remove === 'true')) {
      return res.status(400).json({ error: 'Vérifiez la fiche et complétez le texte (800 caractères maximum).' });
    }
    if (photo && !validPhoto(photo.mimetype, photo.buffer)) {
      return res.status(415).json({ error: 'Choisissez une photo JPEG, PNG ou WebP valide.' });
    }
    if (!adding && !version) return changed(res);
    const data = { published: true, description: description.trim(),
      ...(photo ? { photo: photo.buffer, mime: photo.mimetype } : req.body.remove === 'true' ? { photo: null, mime: null } : {}) };
    try {
      if (!await box.db.product.findFirst({ where: { id: productId, actif: true }, select: { id: true } })) return changed(res);
      if (!version) {
        await box.db.webInboxCard.create({ data: { productId, ...data }, select: { productId: true } });
      } else {
        const result = await box.db.webInboxCard.updateMany({
          where: { productId, version, published: !adding }, data: { ...data, version: { increment: 1 } }
        });
        if (!result.count) return changed(res);
      }
      res.json({ ok: true });
    } catch (error) {
      if (['P2002', 'P2003'].includes(error.code)) return changed(res);
      res.status(500).json({ error: 'Enregistrement de la fiche impossible.' });
    }
  };
  router.post('/:id', authorize('ADMIN'), receive, save);
  router.put('/:id', authorize('ADMIN'), receive, save);
  return router;
}

// Recomposer le message et sa pièce jointe depuis la fiche en base. La route
// de réponse commune vérifie ensuite le compte, le fil et le dernier message.
export function prepareProduct(box) {
  return async (req, res, next) => {
    const { productId, name, price, version, lastId } = req.body || {};
    if (!positive(productId) || !positive(lastId)) return res.sendStatus(400);
    try {
      const p = await box.db.product.findFirst({
        where: { id: productId, actif: true, inboxCard: { published: true } },
        select: { ...productFields, inboxCard: { select: { ...productFields.inboxCard.select, photo: true } } }
      });
      if (!p) return changed(res);
      const current = card(p);
      if (current.price <= 0 || current.price !== price || current.name !== name || current.version !== version) return changed(res);
      if (current.hasPhoto) {
        const { mime, photo } = p.inboxCard;
        if (!photo || !validPhoto(mime, photo)) return changed(res);
        req.file = { mimetype: mime, buffer: photo };
      }
      req.body = { text: current.message, lastId };
      next();
    } catch { res.status(500).json({ error: 'Impossible de vérifier la fiche.' }); }
  };
}

async function contactPhone(client, chat) {
  if (chat.endsWith('@c.us')) return '+' + chat.split('@')[0];
  // Un LID n’est jamais un numéro de livraison. Ne retenir que la correspondance
  // fournie par WhatsApp pour ce contact, sinon proposer la saisie manuelle.
  if (!client?.getContactLidAndPhone) return null;
  let timeout;
  try {
    const [result] = await Promise.race([
      client.getContactLidAndPhone([chat]),
      new Promise(resolve => { timeout = setTimeout(() => resolve([]), 3000); })
    ]);
    if (result?.lid === chat && /^\d{5,15}@c\.us$/.test(result.pn)) return '+' + result.pn.split('@')[0];
  } catch { /* Numéro non communiqué */ }
  finally { clearTimeout(timeout); }
  return null;
}

export function customerOrders(box) {
  return async (req, res) => {
    const threadId = Number(req.params.id);
    if (!positive(threadId)) return res.sendStatus(400);
    try {
      const thread = await box.db.webInboxThread.findFirst({
        where: { id: threadId, account: req.account }, select: { chat: true }
      });
      if (!thread || !privateChat.test(thread.chat)) return res.sendStatus(404);
      const phone = await contactPhone(box.client, thread.chat);
      const numbers = phone ? [phone, phone.slice(1)] : [];
      if (/^\+2250\d{9}$/.test(phone)) numbers.push(phone.slice(4));
      // Même périmètre que la liste de commandes des appelants.
      const access = req.user.role === 'ADMIN' ? {} : {
        OR: [{ status: { in: ['NOUVELLE', 'A_APPELER'] } },
          { sourcePage: 'CREATION_MANUELLE', callerId: req.user.id },
          { deliveryType: { in: ['EXPEDITION', 'EXPRESS'] } }]
      };
      const orders = await box.db.order.findMany({
        where: { AND: [access, { OR: [
          { inboxLink: { threadId } },
          ...(numbers.length ? [{ clientTelephone: { in: numbers }, inboxLink: null }] : [])
        ] }] },
        orderBy: { createdAt: 'desc' }, take: 51,
        select: { orderReference: true, clientNom: true, clientVille: true, produitNom: true,
          codeModele: true, couleur: true, taille: true, quantite: true, articles: true,
          montant: true, status: true, createdAt: true }
      });
      if (box.state !== 'ready' || box.account !== req.account) return res.sendStatus(503);
      res.json({ phone, orders: orders.slice(0, 50), more: orders.length > 50 });
    } catch { res.status(500).json({ error: 'Commandes du client indisponibles.' }); }
  };
}
