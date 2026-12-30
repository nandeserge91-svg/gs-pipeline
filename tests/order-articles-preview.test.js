import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { manualArticles, orderLines } from '../utils/order-articles.js';

// Node a besoin des extensions que Vite résout pour les imports TypeScript.
const moduleUrl = new URL('../frontend/src/utils/orderArticles.ts', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === moduleUrl && specifier.startsWith('./')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { priceArticles } = await import(moduleUrl).finally(() => hooks.deregister());

const products = [
  { id: 1, nom: 'Volant', prixUnitaire: 5000, prix2: 9500, couleurs: ['Noir', 'Rouge'] },
  { id: 2, nom: 'Support', prixUnitaire: 400 },
  { id: 3, nom: 'Réveil', prixUnitaire: 2500 },
];
const db = { product: { findMany: async () => products } };
const red = { productId: 1, quantite: 1, couleur: 'Rouge' };
const black = { ...red, couleur: 'Noir' };
const support = { productId: 2, quantite: 1 };
const clock = { productId: 3, quantite: 1 };
const promo = { ...black, montant: 3650, sourceCampagne: 'Facebook Retargeting' };

async function preview(draft, previousOrder) {
  const result = priceArticles(products, draft, previousOrder);
  const saved = await manualArticles(db, draft, { previousOrder });
  assert.equal(result.complete, true);
  assert.equal(result.units, saved.quantite);
  assert.equal(result.total, saved.montant);
  assert.deepEqual(result.lines.map(line => line.amount), orderLines(saved).map(line => line.montant));
  return result;
}

test('Création manuelle sans remise et tarif groupé pour les variantes', async () => {
  const result = await preview([red, support, black]);
  assert.equal(result.grouped, true);
  assert.equal(result.preservedPrice, false);
  assert.equal(result.discount, 0);
  assert.equal(result.total, 9900);
});

test('La correction de couleur conserve le montant du tunnel, remise déjà incluse', async () => {
  const result = await preview([red], promo);
  assert.equal(result.preservedPrice, true);
  assert.equal(result.discount, 0);
  assert.equal(result.total, 3650);
});

test('Une option retirée ou propre à WhatsApp reste sur son produit après ajout d’un article', async () => {
  const previous = { ...promo, couleur: 'Indigo', taille: 'XL' };
  const result = await preview([previous, clock], previous);
  assert.equal(result.lines[0].article.couleur, 'Indigo');
  assert.equal(result.lines[0].article.taille, 'XL');
  assert.equal(result.lines[1].article.couleur, undefined);
});

test('La redistribution des variantes conserve les montants par produit avec arrondi cumulatif', async () => {
  const previous = { montant: 10001, articles: [
    { ...red, montant: 3333 }, { ...clock, montant: 1 }, { ...black, quantite: 2, montant: 6667 },
  ] };
  const result = await preview([red, black, clock, red], previous);
  assert.equal(result.preservedPrice, true);
  assert.deepEqual(result.lines.map(line => line.amount), [3333, 3334, 1, 3333]);
});

test('Tout changement de quantité ou de fiche réévalue le panier et soustrait une seule remise', async () => {
  const result = await preview([support, support, red, clock], promo);
  assert.equal(result.preservedPrice, false);
  assert.equal(result.discount, 1000);
  assert.deepEqual(result.lines.map(line => line.amount), [0, 0, 4800, 2500]);
  assert.equal((await preview([black, red], promo)).total, 8500);
  assert.equal((await preview([clock], promo)).total, 1500);
});

test('Une remise historique peut couvrir un produit entier', async () => {
  const previous = { sourceCampagne: promo.sourceCampagne, montant: 4400,
    articles: [{ ...support, montant: 0 }, { ...red, montant: 4400 }] };
  const result = await preview([black, support], previous);
  assert.equal(result.discount, 0);
  assert.deepEqual(result.lines.map(line => line.amount), [4400, 0]);
});

test('Pas de validation si total nul, montants incohérents ou choix incomplets', () => {
  const inconsistent = { montant: 4000, articles: [{ ...red, montant: 3850 }] };
  assert.equal(priceArticles(products, [support], promo).complete, false);
  assert.equal(priceArticles(products, [red], inconsistent).complete, false);
  assert.equal(priceArticles(products, [{ ...red, couleur: '' }], promo).complete, false);
  assert.equal(priceArticles(products, [{ ...red, quantite: 1.5 }], promo).complete, false);
  assert.equal(priceArticles(products, [], promo).complete, false);
});
