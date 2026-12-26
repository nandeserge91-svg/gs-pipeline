import { ProductOptionError } from '../utils/product-options.js';
import { validPhoto } from './web-inbox.service.js';

export const galleryLimit = 5;
export const validPosition = value => Number.isInteger(value) && value >= 0 && value < galleryLimit;

// Une position désigne une photo de la version consultée. Une entrée nulle
// consomme un nouveau fichier. Aucune référence d'une autre fiche n'est acceptée.
export function readGallery(raw, files) {
  if (raw === undefined && !files.length) return;
  let order;
  try { order = JSON.parse(raw); } catch { /* message explicite ci-dessous */ }
  if (!Array.isArray(order) || order.length > galleryLimit) {
    throw new ProductOptionError('La galerie accepte jusqu’à 5 photos.');
  }
  let next = 0;
  const seen = new Set();
  const result = order.map(position => {
    if (position === null) {
      const file = files[next++];
      if (!file || !validPhoto(file.mimetype, file.buffer)) throw new ProductOptionError('Photo absente ou invalide.');
      return {mime: file.mimetype, photo: file.buffer};
    }
    if (!validPosition(position) || seen.has(position)) throw new ProductOptionError('Ordre des photos invalide.');
    seen.add(position);
    return position;
  });
  if (next !== files.length) throw new ProductOptionError('Vérifiez la sélection de photos.');
  return result;
}

const fields = { photo: true, mime: true };

export function galleryPhoto(db, card, position) {
  return db.webInboxCardPhoto.findFirst({where: {card, position}, select: fields});
}

// Appelé dans la transaction qui vient de vérifier et incrémenter la version.
// Lire seulement les fichiers déplacés avant de remplacer leurs positions.
export async function saveGallery(db, productId, gallery) {
  const owner = { productId };
  const edits = [];
  for (const [position, source] of gallery.entries()) {
    if (typeof source !== 'number') {
      edits.push({position, data: source});
      continue;
    }
    const select = source === position ? {mime: true} : fields;
    const data = source === 0
      ? await db.webInboxCard.findUnique({ where: owner, select })
      : await db.webInboxCardPhoto.findFirst({ where: {...owner, position: source}, select });
    if (!data?.mime) throw new ProductOptionError('Une photo a changé. Rouvrez la fiche.');
    if (source !== position) edits.push({position, data});
  }
  if (!gallery.length) edits.push({position: 0, data: {photo: null, mime: null}});
  for (const {position, data} of edits) {
    if (!position) {
      await db.webInboxCard.update({where: owner, data, select: {productId: true}});
    } else {
      const key = {...owner, position};
      await db.webInboxCardPhoto.upsert({where: {productId_position: key},
        create: {...key, ...data}, update: data, select: {position: true}});
    }
  }
  await db.webInboxCardPhoto.deleteMany({where: {...owner, position: {gte: gallery.length}}});
}
