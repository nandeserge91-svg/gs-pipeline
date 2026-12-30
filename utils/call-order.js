import { Prisma } from '@prisma/client';
import { manualArticles } from './order-articles.js';
import { cleanPhoneNumber } from './phone.util.js';
import { montantApresChangementQuantite } from './price-by-quantity.util.js';
import { ProductOptionError } from './product-options.js';

export class CallOrderConflict extends Error {}

function contactChanges(order, input) {
  const updates = {};
  for (const field of ['clientNom', 'clientTelephone', 'clientVille', 'clientCommune', 'clientAdresse']) {
    const optional = field === 'clientCommune' || field === 'clientAdresse';
    const raw = input[field];
    if (optional && raw === undefined) continue;
    if (typeof raw !== 'string' && !(optional && raw === null)) {
      throw new ProductOptionError('Vérifiez les coordonnées du client.');
    }
    let value = raw?.trim() || '';
    // Ne pas reformater ni revalider les anciennes coordonnées restées intactes.
    if (value === (order[field]?.trim() || '')) continue;
    if ((!optional && !value) || value.includes('\0')) {
      throw new ProductOptionError('Vérifiez le nom, le téléphone et la ville du client.');
    }
    if (field === 'clientTelephone') {
      value = cleanPhoneNumber(value);
      if (!/^\+?\d{8,15}$/.test(value)) throw new ProductOptionError('Vérifiez le numéro de téléphone.');
    }
    if (value !== order[field]) updates[field] = value || null;
  }
  return updates;
}

async function itemChanges(db, order, input) {
  const { articles, quantite } = input;
  if (articles === undefined && quantite === undefined) return {};
  if (order.deliveryType !== 'LOCAL' || order.montantPaye || order.montantRestant) {
    throw new CallOrderConflict('Cette commande est déjà engagée en livraison ou en paiement.');
  }
  let changes;
  if (articles !== undefined) {
    if (quantite !== undefined) throw new ProductOptionError('Indiquez la quantité sur chaque article uniquement.');
    const result = await manualArticles(db, articles, { previousOrder: order });
    // Effacer l'ancienne représentation lors du passage simple ↔ multiarticle.
    changes = result.articles
      ? { ...result, codeModele: null, couleur: null, taille: null }
      : { ...result, articles: Prisma.DbNull };
  } else {
    if (order.articles?.length || !Number.isInteger(quantite) || quantite < 1 || quantite > 2147483647) {
      throw new ProductOptionError('Vérifiez la quantité de chaque article.');
    }
    const montant = quantite === order.quantite
      ? order.montant
      : montantApresChangementQuantite(order, order.product, quantite);
    changes = { quantite, montant };
  }
  if (!Number.isFinite(input.montant) || input.montant <= 0 || changes.montant !== input.montant) {
    throw new ProductOptionError('Le tarif a changé. Vérifiez le nouveau total avant de confirmer.');
  }
  return changes;
}

export async function updateCallOrder(db, id, input, userId) {
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw new ProductOptionError('Commande invalide.');
  if (typeof input?.updatedAt !== 'string' || !Number.isFinite(Date.parse(input.updatedAt))) {
    throw new ProductOptionError('Version de la commande manquante ou invalide. Actualisez la liste.');
  }
  const order = await db.order.findUnique({
    where: { id },
    ...(input.quantite !== undefined && { include: { product: true } })
  });
  if (!order) return null;
  if (!['NOUVELLE', 'A_APPELER'].includes(order.status) || order.rdvProgramme ||
      order.updatedAt.getTime() !== Date.parse(input.updatedAt)) {
    throw new CallOrderConflict('Commande modifiée ou déjà traitée. Actualisez la liste.');
  }
  const contact = contactChanges(order, input);
  const items = await itemChanges(db, order, input);
  const changes = [];
  if (Object.keys(contact).length) changes.push('coordonnées du client');
  if (items.quantite) {
    const item = items.produitNom ? items : order;
    changes.push(...[
      item.produitNom, item.codeModele && 'Modèle ' + item.codeModele, item.couleur, item.taille && 'Taille ' + item.taille,
      items.quantite + (items.quantite > 1 ? ' unités' : ' unité'), items.montant + ' FCFA'
    ].filter(Boolean));
  }
  if (!changes.length) throw new ProductOptionError('Aucune modification à enregistrer.');

  // Même si la fiche a changé pendant la lecture du catalogue, l'écriture
  // conditionnelle et son historique réussissent ou échouent ensemble.
  return db.order.update({
    where: { id, updatedAt: order.updatedAt, status: order.status, rdvProgramme: false },
    data: {
      ...contact,
      ...items,
      statusHistory: { create: {
        oldStatus: order.status, newStatus: order.status, changedBy: userId,
        comment: 'Modification depuis « À appeler » · ' + changes.join(' · ')
      } }
    }
  });
}
