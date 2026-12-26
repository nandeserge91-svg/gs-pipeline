import test from 'node:test';
import assert from 'node:assert/strict';
import { manualArticles, orderProducts } from '../utils/order-articles.js';
import { ProductOptionError } from '../utils/product-options.js';
import { validatedOrdersPayload } from '../services/validated-products.service.js';
import { moveOrderStock } from '../services/order-stock.service.js';

const products = [
  { id: 1, nom: 'Volant', prixUnitaire: 5000, prix2: 9500, prix3: 14000, couleurs: ['Noir', 'Rouge'], tailles: ['38', '42'] },
  { id: 2, nom: 'Réveil', prixUnitaire: 7000, codesModele: ['R07', 'R12'] },
  { id: 3, nom: 'Support', prixUnitaire: 2500 }
];
const db = { product: { findMany: async ({ where }) => {
  assert.equal(where.actif, true);
  return products.filter(p => where.id.in.includes(p.id));
} } };
const red = { productId: 1, quantite: 1, couleur: 'rouge', taille: '42' };
const black = { productId: 1, quantite: 1, couleur: 'Noir', taille: '38' };
const alarm = { productId: 2, quantite: 2, codeModele: 'R07' };

test('Le panier applique le tarif de la fiche aux variantes et ne reprend aucun tarif ou libellé client', async () => {
  const order = await manualArticles(db, [{ ...red, montant: 1, produitNom: 'Faux' }, alarm, black]);
  assert.equal(order.productId, null);
  assert.equal(order.quantite, 4);
  assert.equal(order.montant, 23500);
  assert.deepEqual(order.articles.map(row => row.montant), [4750, 14000, 4750]);
  assert.equal(order.produitNom, '1 × Volant · Rouge · Taille 42 + 2 × Réveil · Modèle R07 + 1 × Volant · Noir · Taille 38');
  assert.deepEqual(orderProducts(order).map(p => [p.productId, p.quantite, p.montant]), [[1, 2, 9500], [2, 2, 14000]]);
  assert.equal(order.articles[0].quantite, 1);
});

test('Une seule ligne garde la relation produit et les champs historiques', async () => {
  const order = await manualArticles(db, [alarm]);
  assert.equal(order.articles, undefined);
  assert.equal(order.productId, 2);
  assert.equal(order.produitNom, 'Réveil');
  assert.equal(order.codeModele, 'R07');
  assert.equal(order.montant, 14000);
  assert.deepEqual(orderProducts(order), [order]);
});

test('Toute ligne incomplète, inexacte ou indisponible invalide la commande entière', async () => {
  for (const lines of [null, [], [red, null], [red, { ...alarm, codeModele: 'R99' }], [red, { ...black, taille: '' }],
    [red, { productId: 999, quantite: 1 }], [red, { ...alarm, quantite: 0 }], [red, { ...alarm, quantite: 1.5 }],
    [red, { ...alarm, quantite: 2147483647 }], [red, { productId: 3, couleur: 'Noir', quantite: 1 }]]) {
    await assert.rejects(manualArticles(db, lines), ProductOptionError);
  }
});

test('Les couleurs WhatsApp enrichissent la commande sans convertir le produit simple ni créer de stocks', async () => {
  const source = {id: 11, nom: 'Comble Fente', prixUnitaire: 5900, prix2: 9900, couleurs: [],
    inboxCard: {published: true, colors: ['Noir','Marron','Beige'].map(label => ({label}))}};
  const local = {product: {findMany: async () => [source]}};
  const article = {productId: 11, quantite: 1};
  const wa = {whatsapp:true};
  const beige = {...article, couleur:'beige'};
  assert.equal((await manualArticles(local,[article])).couleur,null);
  await assert.rejects(manualArticles(local,[beige]),ProductOptionError);
  await assert.rejects(manualArticles(local,[article],wa),ProductOptionError);
  await assert.rejects(manualArticles(local,[{...article,couleur:'Rouge'}],wa),ProductOptionError);
  const order = await manualArticles(local,[beige,{...article,couleur:'Noir'}],wa);
  assert.deepEqual(order.articles.map(a => a.couleur),['Beige','Noir']);
  assert.equal(order.montant,9900);
  assert.equal(orderProducts(order).length,1);
  assert.deepEqual(source.couleurs,[]);
  source.inboxCard.published = false;
  await assert.rejects(manualArticles(local,[beige],wa),ProductOptionError);
  assert.equal((await manualArticles(local,[article],wa)).couleur,null);
  source.inboxCard.published = true;
  source.couleurs = ['Bleu'];
  await assert.rejects(manualArticles(local,[beige],wa),ProductOptionError);
  assert.equal((await manualArticles(local,[{...article,couleur:'Bleu'}],wa)).couleur,'Bleu');
});

test('Le bilan additionne les unités sans recompter une commande pour une variante répétée', async () => {
  const multi = await manualArticles(db, [red, black, red, alarm]);
  const single = await manualArticles(db, [red]);
  assert.equal(multi.articles.reduce((total, item) => total + item.montant, 0), 28000);
  const { preparation } = validatedOrdersPayload([multi, single], 'ADMIN');
  assert.equal(preparation.orders, 2);
  assert.equal(preparation.units, 6);
  const [wheel, clock] = preparation.items;
  assert.deepEqual([wheel.name, wheel.orders, wheel.units], ['Volant', 2, 4]);
  assert.deepEqual(wheel.details[0], {name: 'Rouge · Taille 42', orders: 2, units: 3});
  assert.deepEqual([clock.orders, clock.units], [1, 2]);
  assert.equal(validatedOrdersPayload([multi], 'GESTIONNAIRE').preparation, undefined);
});

test('Livraison, retour et transfert express groupent les mouvements par produit, même à stock négatif', async () => {
  const order = { id: 42, ...await manualArticles(db, [alarm, red, red, black]) };
  const stocks = { 1: {stockActuel: -5, stockExpress: 0}, 2: {stockActuel: 7, stockExpress: 0} };
  const movements = [];
  const tx = {
    product: { update: async ({where, data}) => {
      const stock = stocks[where.id];
      for (const [key, change] of Object.entries(data)) stock[key] += change.increment;
      return stock;
    } },
    stockMovement: { create: async ({data}) => movements.push(data) }
  };
  await moveOrderStock(tx, order, 6, 'LIVRAISON', 'Livraison');
  assert.deepEqual(movements.map(m => [m.productId, m.stockAvant, m.stockApres, m.orderId]), [[1, -5, -8, 42], [2, 7, 5, 42]]);
  await moveOrderStock(tx, order, 6, 'RETOUR', 'Retour');
  assert.deepEqual([stocks[1].stockActuel, stocks[2].stockActuel], [-5, 7]);
  await moveOrderStock(tx, order, 6, 'RESERVATION_EXPRESS', 'Départ');
  assert.deepEqual(stocks[1], {stockActuel: -8, stockExpress: 3});
  await moveOrderStock(tx, order, 6, 'RETRAIT_EXPRESS', 'Retrait', { field: 'stockExpress' });
  assert.deepEqual(stocks[2], {stockActuel: 5, stockExpress: 0});
});
