import express from 'express';
import prisma from '../config/prisma.js';
import { authenticate, authorize } from '../middlewares/auth.middleware.js';
import { getMetaObservation } from '../services/meta-observation.service.js';
import { PAID_EVENT_NAME } from '../services/meta-paid-delivery.service.js';
import { manageTunnel, TunnelError } from '../services/meta-tunnel.service.js';

const router = express.Router();
router.use(authenticate, authorize('ADMIN'));

const pixelSelect = {
  id: true,
  name: true,
  pixelId: true,
  observe: true,
  products: { select: { productId: true }, orderBy: { productId: 'asc' } },
  tunnels: { select: { url: true }, orderBy: { url: 'asc' } }
};

function publicPixel({ id, name, pixelId, observe, products, tunnels }) {
  return {
    id, name, pixelId, observe,
    productIds: products.map(link => link.productId),
    tunnelUrls: tunnels.map(link => link.url)
  };
}

class InvalidSetting extends Error {}

function validId(id) {
  return Number.isInteger(id) && id > 0 && id <= 2147483647;
}

function settingId(value) {
  if (!/^[1-9]\d*$/.test(value) || !validId(Number(value))) {
    throw new InvalidSetting('Référence du réglage invalide.');
  }
  return Number(value);
}

// Vérification syntaxique sans résolution DNS, visite de page ni journalisation de l'URL.
function normalizeTunnel(value) {
  const invalid = new InvalidSetting('Indiquez une adresse HTTPS publique de 500 caractères maximum, sans identifiants, paramètres, espaces ni fragment.');
  if (typeof value !== 'string' || value.length > 500 || !/^https:\/\/[^/]/i.test(value) ||
      /[\s\x00-\x1f\x7f\\@?#]|%2f/i.test(value)) throw invalid;

  let url, path;
  try {
    url = new URL(value);
    path = decodeURIComponent(url.pathname).normalize('NFC');
  } catch {
    throw invalid;
  }

  // Exiger un nom de domaine complet et écarter les IP, noms locaux et domaines réservés.
  const { hostname } = url;
  if (hostname.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(hostname) ||
      /\.(?:localhost|local|lan|internal|localdomain|home|arpa|onion|invalid|test|example)$/.test(hostname)) {
    throw invalid;
  }
  // Un chemin de page ne doit pas contenir de jetons ou de paramètres encodés.
  if (!/^\/[\p{L}\p{M}\p{N}._~/-]*$/u.test(path) ||
      /\/(?:access[-_]?token|token|api[-_]?key|secret|password|auth)(?:[._/-]|$)/i.test(path) ||
      /(?:[a-z0-9]{40,}|EAA[\w-]{20,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/i.test(path)) {
    throw invalid;
  }

  url.pathname = path.replace(/\/+$/, '') + '/';
  if (url.href.length > 500) throw invalid;
  return url.href;
}

function parsePixel(body) {
  const fields = ['name', 'pixelId', 'observe', 'productIds', 'tunnelUrls'];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== fields.length || !fields.every(key => Object.hasOwn(body, key))) {
    throw new InvalidSetting('Renseignez le nom, l’identifiant du pixel, les tunnels, les produits et le mode d’observation, sans autre champ.');
  }
  const { name, pixelId, observe, productIds } = body;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100 || /[\x00-\x1f]/.test(name)) {
    throw new InvalidSetting('Le nom du pixel doit contenir entre 1 et 100 caractères sur une ligne.');
  }
  if (typeof pixelId !== 'string' || !/^[1-9]\d{4,24}$/.test(pixelId.trim())) {
    throw new InvalidSetting('L’identifiant du pixel doit contenir de 5 à 25 chiffres, sans zéro initial.');
  }
  if (typeof observe !== 'boolean') {
    throw new InvalidSetting('Mode d’observation invalide.');
  }
  if (!Array.isArray(productIds) || !productIds.every(validId) || new Set(productIds).size !== productIds.length) {
    throw new InvalidSetting('Sélection de produits invalide ou en double.');
  }
  if (observe && productIds.length === 0) {
    throw new InvalidSetting('Sélectionnez au moins un produit pour activer l’observation locale.');
  }
  if (!Array.isArray(body.tunnelUrls) || body.tunnelUrls.length === 0) {
    throw new InvalidSetting('Ajoutez au moins une adresse de tunnel.');
  }
  const tunnelUrls = body.tunnelUrls.map(normalizeTunnel);
  if (new Set(tunnelUrls).size !== tunnelUrls.length) {
    throw new InvalidSetting('Un même tunnel figure plusieurs fois dans la sélection.');
  }
  return { name: name.trim(), pixelId: pixelId.trim(), observe, productIds, tunnelUrls };
}

function settingsRoute(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof TunnelError) return res.status(error.status).json({ error: error.message });
      if (error instanceof InvalidSetting) return res.status(400).json({ error: error.message });
      switch (error.code) {
        case 'P2002':
          if (error.meta?.target?.includes('url')) {
            return res.status(409).json({ error: 'Au moins un tunnel est déjà associé à un autre pixel.' });
          }
          return res.status(409).json({
            error: error.meta?.target?.includes('pixelId')
              ? 'Cet identifiant de pixel est déjà enregistré.'
              : 'Au moins un produit est déjà associé à un autre pixel.'
          });
        case 'P2003':
          return res.status(400).json({ error: 'Un produit sélectionné est introuvable.' });
        case 'P2025':
          return res.status(404).json({ error: 'Pixel introuvable.' });
        case 'P2034':
          return res.status(409).json({ error: 'Modification simultanée. Actualisez les réglages et réessayez.' });
        default:
          return res.status(500).json({ error: 'Impossible de traiter les réglages Meta.' });
      }
    }
  };
}

router.get('/', settingsRoute(async (req, res) => {
  const [rows, products] = await prisma.$transaction([
    prisma.metaPixel.findMany({ select: pixelSelect, orderBy: { id: 'asc' } }),
    prisma.product.findMany({
      select: { id: true, code: true, nom: true, actif: true },
      orderBy: [{ nom: 'asc' }, { id: 'asc' }]
    })
  ], { isolationLevel: 'RepeatableRead' });

  const pixels = rows.map(publicPixel);
  res.json({
    pixels,
    products,
    observation: await getMetaObservation(prisma, pixels),
    eventName: PAID_EVENT_NAME,
    transmission: false,
    includeValue: true
  });
}));

// Les deux relations sont mises à jour atomiquement. Les clés primaires sur
// productId et url empêchent de prendre les liens d'un autre pixel.
async function savePixel(req, res) {
  const id = req.params.id === undefined ? null : settingId(req.params.id);
  const { productIds, tunnelUrls, ...data } = parsePixel(req.body);
  const products = {};
  const tunnels = {};
  if (id !== null) {
    products.deleteMany = {};
    tunnels.deleteMany = {};
  }
  if (productIds.length) products.createMany = { data: productIds.map(productId => ({ productId })) };
  tunnels.createMany = { data: tunnelUrls.map(url => ({ url })) };
  const args = { data: { ...data, products, tunnels }, select: pixelSelect };
  const pixel = id === null
    ? await prisma.metaPixel.create(args)
    : await prisma.metaPixel.update({ where: { id }, ...args });
  res.status(id === null ? 201 : 200).json(publicPixel(pixel));
}

router.post('/pixels', settingsRoute(savePixel));
router.post('/pixels/:id/delivery', settingsRoute(async (req, res) => {
  const state = await manageTunnel(prisma, settingId(req.params.id), req.body);
  res.json(state);
}));
router.put('/pixels/:id', settingsRoute(savePixel));
router.delete('/pixels/:id', settingsRoute(async (req, res) => {
  await prisma.metaPixel.delete({ where: { id: settingId(req.params.id) } });
  res.status(204).end();
}));

export default router;
