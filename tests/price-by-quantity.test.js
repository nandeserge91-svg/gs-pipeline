import test from 'node:test';
import assert from 'node:assert/strict';

import { calculatePriceByQuantity } from '../utils/price-by-quantity.util.js';

const lampeA = { prixUnitaire: 5000, prix1: 5000, prix2: 9500, prix3: 14000 };
const lampeB = { prixUnitaire: 6900, prix1: 6900, prix2: 13110, prix3: 19320 };

test('1, 2 et 3 unités : prix1, prix2, prix3 (inchangé)', () => {
  assert.equal(calculatePriceByQuantity(lampeA, 1), 5000);
  assert.equal(calculatePriceByQuantity(lampeA, 2), 9500);
  assert.equal(calculatePriceByQuantity(lampeA, 3), 14000);
});

test('au-delà de 3 : chaque unité en plus coûte prix3 − prix2 (lampe A, 1 à 10)', () => {
  const attendus = [5000, 9500, 14000, 18500, 23000, 27500, 32000, 36500, 41000, 45500];
  attendus.forEach((total, i) => assert.equal(calculatePriceByQuantity(lampeA, i + 1), total, `${i + 1} lampes`));
});

test('lampe B : 4 = 25 530, 5 = 31 740, 10 = 62 790', () => {
  assert.equal(calculatePriceByQuantity(lampeB, 4), 25530);
  assert.equal(calculatePriceByQuantity(lampeB, 5), 31740);
  assert.equal(calculatePriceByQuantity(lampeB, 10), 62790);
});

test('pack 9 900 / 16 900 / 23 900 : 4 unités = 30 900 (avant : 23 900)', () => {
  assert.equal(calculatePriceByQuantity({ prixUnitaire: 9900, prix1: 9900, prix2: 16900, prix3: 23900 }, 4), 30900);
});

test('quantité reçue en texte (Sheet) : "5" = 5 unités', () => {
  assert.equal(calculatePriceByQuantity(lampeA, '5'), 23000);
});

test('quantité absente ou illisible : 1 unité', () => {
  assert.equal(calculatePriceByQuantity(lampeA, undefined), 5000);
  assert.equal(calculatePriceByQuantity(lampeA, 'abc'), 5000);
  assert.equal(calculatePriceByQuantity(lampeA, 0), 5000);
});

test('prix3 sans prix2 : prix3 reste le montant pour 3 et plus (comme avant)', () => {
  const p = { prixUnitaire: 5000, prix1: 5000, prix2: null, prix3: 12000 };
  assert.equal(calculatePriceByQuantity(p, 3), 12000);
  assert.equal(calculatePriceByQuantity(p, 6), 12000);
});

test('prix3 pas plus cher que prix2 : prix3 reste le montant pour 3 et plus (comme avant)', () => {
  const p = { prixUnitaire: 5000, prix1: 5000, prix2: 10000, prix3: 10000 };
  assert.equal(calculatePriceByQuantity(p, 5), 10000);
});

test('sans prix par quantité : prix unitaire × quantité', () => {
  const p = { prixUnitaire: 5000, prix1: null, prix2: null, prix3: null };
  assert.equal(calculatePriceByQuantity(p, 1), 5000);
  assert.equal(calculatePriceByQuantity(p, 4), 20000);
});

test('seul prix1 défini : 2 unités et plus = prix unitaire × quantité (inchangé)', () => {
  const p = { prixUnitaire: 5000, prix1: 4500, prix2: null, prix3: null };
  assert.equal(calculatePriceByQuantity(p, 1), 4500);
  assert.equal(calculatePriceByQuantity(p, 3), 15000);
});
