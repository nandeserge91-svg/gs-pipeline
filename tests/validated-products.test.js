import test from 'node:test';
import assert from 'node:assert/strict';
import { validatedOrdersPayload } from '../services/validated-products.service.js';

const base = { productId: 1, produitNom: 'Volant', quantite: 2, clientNom: 'Client privé', clientTelephone: 'numéro privé' };
const summary = rows => validatedOrdersPayload(rows, 'ADMIN').preparation;

test('Le gestionnaire garde la liste, le bilan est réservé au rôle ADMIN', () => {
  const rows = [base];
  for (const role of ['GESTIONNAIRE', 'GESTIONNAIRE_STOCK', 'APPELANT', 'LIVREUR', undefined]) {
    assert.deepEqual(validatedOrdersPayload(rows, role), { orders: rows });
  }
  assert.deepEqual(summary([]), {orders:0,units:0,items:[]});
  assert.doesNotMatch(JSON.stringify(summary(rows)), /privé/);
});

test('Le bilan additionne les unités par produit et par choix, sans retrait du stock', () => {
  const wheel = {...base, couleur:'Rouge', taille:'42',product:{stockActuel:-19}};
  const alarm = {...base, productId:2, produitNom:'Réveil',codeModele:'R07',quantite:3};
  const rows = [wheel,{...wheel,couleur:' rouge ',quantite:3},{...wheel,taille:'38'},base,alarm,
    {...alarm,codeModele:'R12',quantite:1}];
  const result = summary(rows);
  assert.equal(result.orders,6);
  assert.equal(result.units,13);
  assert.equal(result.items.length,2);
  assert.deepEqual(result.items[0],{name:'Volant',productId:1,orders:4,units:9,details:[
    {name:'Rouge · Taille 42',orders:2,units:5},
    {name:'Caractéristiques non précisées',orders:1,units:2},
    {name:'Rouge · Taille 38',orders:1,units:2}
  ]});
  assert.deepEqual(result.items[1].details,[
    {name:'Modèle R07',orders:1,units:3},{name:'Modèle R12',orders:1,units:1}
  ]);
  for (const item of result.items) assert.equal(item.units,item.details.reduce((sum,row)=>sum+row.units,0));
});

test('Les commandes sans fiche restent comptées et des fiches homonymes restent distinctes', () => {
  const rows = [base,{...base,productId:2},{...base,productId:null,produitNom:'Ancien  produit'},
    {...base,productId:null,produitNom:' ancien produit '}];
  const result = summary(rows);
  assert.equal(result.items.length,3);
  assert.equal(result.units,8);
  assert.deepEqual(result.items[0],{name:'Ancien produit',productId:null,orders:2,units:4,details:[]});
});
