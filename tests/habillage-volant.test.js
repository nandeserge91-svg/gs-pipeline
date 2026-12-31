import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { googleSheetHandlers } from '../routes/webhook.routes.js';

const models = { R1: 'Rouge Pop', R2: 'Noir Grip', R3: 'Flora', R4: 'Léopard Doré', R5: 'Damier Sport' };
const volant = {
  id: 31, code: 'HABILLAGE-VOLANT', nom: 'Habillage de volant', actif: true,
  codesModele: Object.keys(models), tailles: ['38', '42'], couleurs: [],
  prixUnitaire: 9500, prix3: 25000,
};
const other = { ...volant, id: 32, code: 'AUTRE', nom: 'Autre produit' };

// La recherche dépend du code reçu pour détecter le cas où le suffixe
// du modèle serait pris pour une partie du code produit.
function sheet(t, product = volant) {
  t.mock.method(console, 'log', () => {});
  for (const key of ['SMS_ENABLED', 'SMS_ORDER_CREATED']) {
    const previous = process.env[key];
    process.env[key] = 'true';
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const orders = [];
  const messages = [];
  const db = {
    product: { findFirst: async ({ where }) => [product, other].find(p =>
      where.code ? p.code === where.code.equals.toUpperCase() :
        p.nom.toLowerCase().includes(where.nom.contains.toLowerCase())) ?? null },
    order: { create: async ({ data }) => {
      orders.push(data);
      return { ...data, id: orders.length, orderReference: 'VOLTA-TEST-' + orders.length };
    } },
  };
  const router = express.Router();
  router.post('/google-sheet', googleSheetHandlers({
    db,
    templates: { orderCreated: async () => 'Confirmation test' },
    sendMessage: async (_phone, _text, metadata) => {
      messages.push(metadata);
      return { success: true };
    },
  }));
  return async (tag, fields = {}) => {
    const body = {
      nom: 'Test VOLTA', telephone: '0700000000', ville: 'Abidjan', offre: tag, tag,
      quantite: 1, montant_total: '9500', ...fields,
    };
    const before = orders.length;
    const response = await new Promise((resolve, reject) => {
      router.handle({ method: 'POST', url: '/google-sheet', body, headers: {} }, {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { resolve({ status: this.statusCode, data }); },
      }, err => reject(err ?? new Error('Route Google Sheet absente')));
    });
    assert.equal(response.status, 200);
    assert.equal(response.data.success, true);
    assert.equal(orders.length, before + 1);
    assert.equal(messages.length, orders.length);
    assert.deepEqual(messages.at(-1), { orderId: orders.length, type: 'ORDER_CREATED' });
    const order = orders.at(-1);
    assert.equal(order.status, 'NOUVELLE');
    assert.equal(order.quantite, body.quantite);
    assert.equal(order.montant, Number(body.montant_total));
    assert.equal(order.taille ?? null, null);
    assert.equal(order.couleur ?? null, null);
    return order;
  };
}

test('VOLTA, les cinq modèles partagent la fiche produit et la taille reste à confirmer', async t => {
  const post = sheet(t);
  for (const code of Object.keys(models)) {
    const order = await post('1_HABILLAGE-VOLANT_' + code);
    assert.equal(order.productId, volant.id);
    assert.equal(order.produitNom, volant.nom);
    assert.equal(order.sourcePage, '1_HABILLAGE-VOLANT');
    assert.equal(order.clientVille, 'Abidjan');
    assert.equal(order.codeModele, code);
  }
});

test('VOLTA, la campagne est conservée sans remise supplémentaire sur le prix du tunnel', async t => {
  const post = sheet(t);
  for (const [suffix, campaign] of [['RET', 'Facebook Retargeting'], ['TIK', 'TikTok Ads']]) {
    const order = await post('3_HABILLAGE-VOLANT_R2-' + suffix, { quantite: 3, montant_total: '28500' });
    assert.equal(order.productId, volant.id);
    assert.equal(order.codeModele, 'R2');
    assert.equal(order.sourceCampagne, campaign);
    assert.equal(order.sourcePage, '3_HABILLAGE-VOLANT-' + suffix);
  }
});

test('VOLTA, ancienne ville avec suffixe connu, seul le motif final est retiré', async t => {
  const post = sheet(t);
  for (const [code, name] of Object.entries(models)) {
    const ville = code === 'R2' ? 'Abidjan' : 'Abidjan x Cocody';
    const order = await post('1_HABILLAGE-VOLANT', { ville: ville + ' x ' + code + ' ' + name });
    assert.equal(order.clientVille, ville);
    assert.equal(order.codeModele, code);
    assert.equal(order.productId, volant.id);
  }
});

test('VOLTA, le modèle explicite est enregistré dans la casse du catalogue', async t => {
  const post = sheet(t);
  for (const fields of [{ modele: 'R3' }, { codeModele: 'r3' }]) {
    const order = await post('1_HABILLAGE-VOLANT', fields);
    assert.equal(order.clientVille, 'Abidjan');
    assert.equal(order.codeModele, 'R3');
  }
});

test('VOLTA, les adresses ordinaires et les anciens motifs incohérents restent intacts', async t => {
  const post = sheet(t);
  for (const ville of ['Abidjan', 'Cocody x Riviera', 'Cocody x R9 Inconnu', 'Cocody x R2 Flora',
    'Abidjan x R2 Noir Grip près du marché']) {
    const order = await post('1_HABILLAGE-VOLANT', { ville });
    assert.equal(order.clientVille, ville);
    assert.equal(order.codeModele ?? null, null);
  }
});

test('VOLTA, aucun modèle inventé si R2 a été retiré du catalogue', async t => {
  const post = sheet(t, { ...volant, codesModele: ['R1', 'R3', 'R4', 'R5'] });
  const ville = 'Abidjan x R2 Noir Grip';
  const order = await post('1_HABILLAGE-VOLANT', { ville });
  assert.equal(order.clientVille, ville);
  assert.equal(order.codeModele ?? null, null);
});

test('Un autre tunnel possédant aussi le modèle R2 ne subit aucune transformation VOLTA', async t => {
  const post = sheet(t);
  const ville = 'Abidjan x R2 Noir Grip';
  const order = await post('1_AUTRE', { ville, modele: 'R2' });
  assert.equal(order.productId, other.id);
  assert.equal(order.clientVille, ville);
  assert.equal(order.sourcePage, '1_AUTRE');
  assert.equal(order.codeModele ?? null, null);
});
