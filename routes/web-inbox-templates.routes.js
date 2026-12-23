import express from 'express';
import { authorize } from '../middlewares/auth.middleware.js';

function positive(n) {
  return Number.isSafeInteger(n) && n > 0 && n < 2147483648;
}

function clean(value, limit) {
  if (typeof value !== 'string' || value.includes('\0')) return '';
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : '';
}

// Monté après authentification et contrôle des rôles de la messagerie.
// Les réponses sont communes à l'équipe, même si le téléphone est hors ligne.
export function templateRoutes(box) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    try {
      const templates = await box.db.webInboxTemplate.findMany({ orderBy: { id: 'asc' } });
      res.json({ templates });
    } catch {
      res.status(500).json({ error: 'Chargement des réponses impossible.' });
    }
  });

  router.use(authorize('ADMIN'));
  router.post('/', save);
  router.put('/:id', save);
  router.delete('/:id', save);

  async function save(req, res) {
    const create = req.method === 'POST';
    const remove = req.method === 'DELETE';
    const where = { id: Number(req.params.id), version: req.body?.version };
    if (!create && (!positive(where.id) || !positive(where.version))) return res.sendStatus(400);
    const title = clean(req.body?.title, 80);
    const text = clean(req.body?.text, 4000);
    if (!remove && (!title || !text || /[\r\n]/.test(title))) {
      return res.status(400).json({ error: 'Indiquez un titre de 80 caractères maximum et un message de 4 000 caractères maximum.' });
    }
    try {
      const table = box.db.webInboxTemplate;
      if (create) return res.status(201).json(await table.create({ data: { title, text } }));
      const result = remove ? await table.deleteMany({ where })
        : await table.updateMany({ where, data: { title, text, version: { increment: 1 } } });
      if (!result.count) return res.status(409).json({ error: 'Cette réponse a changé. Revenez à la liste pour consulter la dernière version.' });
      res.sendStatus(204);
    } catch {
      res.status(500).json({ error: 'Impossible d’enregistrer la modification.' });
    }
  }

  return router;
}
