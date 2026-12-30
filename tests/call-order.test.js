import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';
import { updateCallOrder, CallOrderConflict } from '../utils/call-order.js';
import { ProductOptionError } from '../utils/product-options.js';

const products = [
  { id: 1, nom: 'Volant', prixUnitaire: 5000, prix2: 9500, couleurs: ['Noir', 'Rouge'], tailles: ['38', '42'] },
  { id: 2, nom: 'Réveil', prixUnitaire: 7000, codesModele: ['R07', 'R12'] },
  { id: 3, nom: 'Support', prixUnitaire: 500 }
];
const red = { productId: 1, quantite: 1, couleur: 'Rouge', taille: '42' };
const black = { productId: 1, quantite: 1, couleur: 'Noir', taille: '38' };
const alarm = { productId: 2, quantite: 1, codeModele: 'R07' };
const support = { productId: 3, quantite: 1 };
const contact = { clientNom: 'Test', clientTelephone: 'ancien format', clientVille: 'Ville' };
const input = { ...contact, updatedAt: '2026-12-28T10:00:00.123Z' };
const original = {
  ...contact, id: 4, updatedAt: new Date(input.updatedAt), status: 'A_APPELER', rdvProgramme: false,
  deliveryType: 'LOCAL', clientCommune: 'Centre', clientAdresse: 'Rue test', sourceCampagne: 'Facebook Retargeting',
  ...red, produitNom: 'Volant', product: products[0], montant: 3999
};

function edit(body, previous = {}) {
  const order = { ...original, ...previous };
  const db = {
    product: { findMany: async ({ where }) => {
      assert.equal(where.actif, true);
      return products.filter(p => where.id.in.includes(p.id));
    } },
    order: {
      findUnique: async () => order,
      update: async ({ where, data }) => {
        assert.deepEqual(where, { id: 4, updatedAt: original.updatedAt, status: order.status, rdvProgramme: false });
        const { statusHistory, ...changes } = data;
        const { comment, ...event } = statusHistory.create;
        assert.ok(comment);
        assert.deepEqual(event, { oldStatus: order.status, newStatus: order.status, changedBy: 31 });
        return changes;
      }
    }
  };
  return updateCallOrder(db, 4, { ...input, ...body }, 31);
}

test('Coordonnées seules, téléphone historique intact, aucun champ métier accepté par erreur', async () => {
  const result = await edit({
    clientNom: '  Client corrigé ', clientCommune: '', clientVille: '', montant: 1, productId: 999,
    status: 'VALIDEE', delivererId: 2, montantPaye: 1, statusHistory: { deleteMany: {} }
  }, { clientVille: '', status: 'NOUVELLE' });
  assert.deepEqual(result, { clientNom: 'Client corrigé', clientCommune: null });
  assert.deepEqual(await edit({ clientTelephone: '07 12 34 56 78' }), { clientTelephone: '+2250712345678' });
});

test('Options et répartition des variantes préservent le prix du tunnel, même en retargeting', async () => {
  const simple = await edit({ articles: [black], montant: 3999 });
  assert.equal(simple.couleur, 'Noir');
  assert.equal(simple.montant, 3999);
  const multi = await edit({ articles: [black, red], montant: 7999 }, { quantite: 2, montant: 7999 });
  assert.equal(multi.productId, null);
  for (const field of ['couleur', 'codeModele', 'taille']) assert.equal(multi[field], null);
  assert.deepEqual(multi.articles.map(l => l.montant), [4000, 3999]);
  const merged = await edit({ articles: [{ ...red, quantite: 2 }], montant: 7999 }, multi);
  assert.equal(merged.articles, Prisma.DbNull);
  assert.equal(merged.productId, 1);
  assert.equal(merged.montant, 7999);
});

test('Une option historique reste valide uniquement pour sa fiche et sa valeur exacte', async () => {
  const prior = { ...red, couleur: 'Sable', codeModele: 'V01', taille: '39' };
  const result = await edit({ articles: [{ ...prior, taille: '42' }], montant: 3999 }, prior);
  assert.deepEqual([result.couleur, result.codeModele, result.taille], ['Sable', 'V01', '42']);
  const choices = await edit({ articles: [{ ...prior, couleur: 'Noir' }], montant: 3999 }, prior);
  assert.equal(choices.taille, '39');
  for (const change of [{ couleur: 'sable' }, { codeModele: 'V02' }, { taille: '41' }]) {
    await assert.rejects(edit({ articles: [{ ...prior, ...change }], montant: 3999 }, prior), ProductOptionError);
  }
  await assert.rejects(edit({ articles: [{ ...alarm, couleur: prior.couleur }], montant: 6000 }, prior), /couleur/);
  const replacement = await edit({ articles: [alarm], montant: 6000 }, prior);
  assert.deepEqual([replacement.couleur, replacement.taille, replacement.codeModele], [null, null, 'R07']);
});

test('Une couleur WhatsApp reste rattachée à sa ligne après ajout et réorganisation du panier', async () => {
  const special = { ...support, couleur: 'Beige' };
  const first = await edit({ articles: [alarm, special], montant: 6500 }, special);
  assert.equal(first.articles[1].couleur, 'Beige');
  const reordered = await edit({ articles: [special, { ...alarm, codeModele: 'R12' }], montant: 6500 }, first);
  assert.equal(reordered.articles[0].couleur, 'Beige');
  await assert.rejects(edit({ articles: [{ ...special, couleur: 'Bleu' }, alarm], montant: 6500 }, first), /couleur/);
  await assert.rejects(edit({ articles: [special, { ...alarm, couleur: 'Beige' }], montant: 6500 }, first), /couleur/);
});

test('Panier modifié, tarif catalogue pour tout le panier, remise unique répartie dans l’ordre', async () => {
  const next = await edit({ articles: [support, { ...black, montant: 2 }, alarm], montant: 11500 });
  assert.deepEqual(next.articles.map(l => l.montant), [0, 4500, 7000]);
  assert.equal(next.quantite, 3);
  const reordered = await edit({ articles: [{ ...alarm, codeModele: 'R12' }, red, support], montant: 11500 }, next);
  assert.deepEqual(reordered.articles.map(l => l.montant), [7000, 4500, 0]);
  const replacement = await edit({ articles: [alarm], montant: 6000 }, next);
  assert.equal(replacement.montant, 6000);
  assert.equal(replacement.codeModele, 'R07');
  assert.equal(replacement.articles, Prisma.DbNull);
  const standard = await edit({ articles: [red, black], montant: 9500 }, { sourceCampagne: 'Facebook Ads' });
  assert.deepEqual(standard.articles.map(l => l.montant), [4750, 4750]);
});

test('Quantité seule, tarification historique avec et sans produit lié', async () => {
  assert.deepEqual(await edit({ quantite: 2, montant: 8500 }), { quantite: 2, montant: 8500 });
  assert.deepEqual(await edit({ quantite: 2, montant: 7998 }, { productId: null, product: null }),
    { quantite: 2, montant: 7998 });
  await assert.rejects(edit({ quantite: 2, montant: 8500 }, { articles: [red, alarm] }), ProductOptionError);
});

test('Référence périmée, commande traitée, RDV ou paiement engagé ne doivent pas être écrasés', async () => {
  for (const previous of [{ updatedAt: new Date(0) }, { status: 'VALIDEE' }, { rdvProgramme: true },
    { deliveryType: 'EXPRESS' }, { montantPaye: 2000 }, { montantRestant: 5000 }]) {
    await assert.rejects(edit({ articles: [black], montant: 3999 }, previous), CallOrderConflict);
  }
});

test('Choix, prix affiché, quantités et coordonnées invalides sont refusés', async () => {
  for (const body of [
    { updatedAt: null }, { updatedAt: 'hier' }, { clientNom: ' ' }, { clientVille: [] },
    { clientTelephone: '+225ABC' }, { clientAdresse: {} }, { quantite: 0, montant: 1 }, { quantite: 2 },
    { quantite: 2, montant: 1 }, { articles: [black], quantite: 2, montant: 3999 },
    { articles: [] }, { articles: [black] }, { articles: [black], montant: 4000 },
    { articles: [support], montant: 0 }, { articles: [{ ...black, couleur: 'Inconnue' }], montant: 3999 },
    { articles: [{ productId: 999, quantite: 1 }], montant: 1000 }
  ]) await assert.rejects(edit(body), ProductOptionError);
});

test('PUT /orders/:id/appel contrôle les droits et signale une écriture concurrente, sans accès réseau', async t => {
  const { default: db } = await import('../config/prisma.js');
  const { default: router } = await import('../routes/order.routes.js');
  const secret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomUUID();
  t.after(() => {
    if (secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secret;
  });
  const roles = ['ADMIN', 'GESTIONNAIRE', 'APPELANT', 'LIVREUR', 'GESTIONNAIRE_STOCK'];
  let conflict = false;
  const mock = (target, name, fn) => {
    const original = target[name];
    target[name] = fn;
    t.after(() => { target[name] = original; });
  };
  mock(db.user, 'findUnique', async ({ where }) => ({ id: where.id, actif: true, role: roles[where.id - 1] }));
  mock(db.order, 'findUnique', async ({ where }) => where.id === 4 ? original : null);
  mock(db.order, 'update', async () => {
    if (conflict) throw Object.assign(new Error('Écriture concurrente'), { code: 'P2025' });
    return { id: 4 };
  });
  function call(userId, id = 4) {
    return new Promise((resolve, reject) => {
      const token = jwt.sign({ userId }, process.env.JWT_SECRET);
      router.handle({
        method: 'PUT', url: '/' + id + '/appel', headers: { authorization: 'Bearer ' + token },
        body: { ...input, clientNom: 'Autre nom' }
      }, {
        code: 200, status(code) { this.code = code; return this; },
        json(body) { resolve({ code: this.code, body }); }
      }, error => reject(error || new Error('Route introuvable')));
    });
  }
  for (const userId of [1, 2]) assert.deepEqual(await call(userId), { code: 200, body: { order: { id: 4 } } });
  for (const userId of [3, 4, 5]) assert.equal((await call(userId)).code, 403);
  assert.equal((await call(1, 'abc')).code, 400);
  assert.equal((await call(1, 5)).code, 404);
  conflict = true;
  assert.equal((await call(1)).code, 409);
});
