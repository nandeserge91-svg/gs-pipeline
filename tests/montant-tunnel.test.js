import test from 'node:test';
import assert from 'node:assert/strict';

import { lireMontantTunnel } from '../utils/montant-tunnel.util.js';
import { montantApresChangementQuantite } from '../utils/price-by-quantity.util.js';

test('montant du tunnel : nombre ou texte de chiffres = montant en FCFA', () => {
  assert.equal(lireMontantTunnel(4900), 4900);
  assert.equal(lireMontantTunnel('4900'), 4900);
  assert.equal(lireMontantTunnel(' 16900 '), 16900);
  assert.equal(lireMontantTunnel('4 900'), 4900);
  assert.equal(lireMontantTunnel('4 900'), 4900); // espace insécable
  assert.equal(lireMontantTunnel('4 900'), 4900); // espace fine insécable
  assert.equal(lireMontantTunnel('4900 F'), 4900);
  assert.equal(lireMontantTunnel('7 900 FCFA'), 7900);
  assert.equal(lireMontantTunnel('4900.4'), 4900);
});

test('montant du tunnel : tout montant positif fait foi, sans borne', () => {
  assert.equal(lireMontantTunnel('1'), 1);
  assert.equal(lireMontantTunnel('2500000'), 2500000);
});

test('montant du tunnel inutilisable : la fiche produit décidera', () => {
  for (const valeur of [undefined, null, '', '   ', '0', 0, '-5', -5, 'abc', '4,900', '12a', true, {}, [], 'NaN', 'Infinity']) {
    assert.equal(lireMontantTunnel(valeur), null, `valeur ${JSON.stringify(valeur)}`);
  }
});

const vicora = { prixUnitaire: 7500, prix1: 7500, prix2: 13900, prix3: 19900 };

test('changement de quantité : la fiche produit fait foi, même pour une commande de tunnel', () => {
  // Commande de tunnel arrivée à 4 900 F pour 1 (fiche produit : 7 500 F pour 1)
  const commande = { montant: 4900, quantite: 1, sourceCampagne: 'Facebook Ads' };
  assert.equal(montantApresChangementQuantite(commande, vicora, 2), 13900);
  assert.equal(montantApresChangementQuantite(commande, vicora, 1), 7500);
  assert.equal(montantApresChangementQuantite(commande, vicora, 4), 25900); // 19 900 + (19 900 − 13 900)
  assert.equal(montantApresChangementQuantite(commande, vicora, '3'), 19900);
});

test('changement de quantité : remise Retargeting retirée une fois, comme à la création', () => {
  const commande = { montant: 6500, quantite: 1, sourceCampagne: 'Facebook Retargeting' };
  assert.equal(montantApresChangementQuantite(commande, vicora, 2), 12900);
});

test('changement de quantité sans produit lié : au prorata, comme avant', () => {
  const commande = { montant: 14000, quantite: 3, sourceCampagne: 'Facebook Ads' };
  assert.equal(montantApresChangementQuantite(commande, null, 5), (14000 / 3) * 5);
  assert.equal(montantApresChangementQuantite(commande, undefined, 1), 14000 / 3);
});

test('changement de quantité : fiche produit sans prix (0) = au prorata', () => {
  const commande = { montant: 9800, quantite: 2, sourceCampagne: null };
  assert.equal(montantApresChangementQuantite(commande, { prixUnitaire: 0 }, 3), 14700);
});
