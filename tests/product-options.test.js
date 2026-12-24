import test from 'node:test';
import assert from 'node:assert/strict';
import { manualProduct, orderOptions, productOptions, ProductOptionError } from '../utils/product-options.js';

const volant = { nom:'Habillage', actif:true, couleurs:['Noir', 'Bleu nuit'], tailles:['38', '42'] };
const reveil = { nom:'Réveil', actif:true, codesModele:Array.from({length:12}, (_,i) => 'R'+String(i+1).padStart(2,'0')) };

test('Options produit, normalisation, mises à jour partielles et retour au produit simple', () => {
  assert.deepEqual(productOptions({nom:'Seul'}),{});
  assert.deepEqual(productOptions({marketingEnabled:true}),{});
  assert.deepEqual(productOptions({couleurs:[' Bleu   nuit ', ' Noir']}),{couleurs:['Bleu nuit','Noir']});
  assert.deepEqual(productOptions({codesModele:[]}),{codesModele:[]});
  for (const couleurs of ['rouge',null, [null],[' '],['Bleu',' bleu  '],['abc,def'],['a'.repeat(51)],Array(101).fill('gris')]) {
    assert.throws(()=>productOptions({couleurs}),ProductOptionError);
  }
});

test('Commandes simples et caractérisées, sans mélange entre produits', () => {
  assert.deepEqual(orderOptions({},{}),{couleur:null,codeModele:null,taille:null});
  assert.deepEqual(orderOptions(volant,{couleur:' bleu NUIT ',taille:'42'}),{couleur:'Bleu nuit',taille:'42',codeModele:null});
  assert.deepEqual(orderOptions(reveil,{codeModele:'r07'}),{couleur:null,taille:null,codeModele:'R07'});
  assert.equal(orderOptions({...volant,...reveil},{codeModele:'R12',couleur:'Noir',taille:'38'}).codeModele,'R12');
  assert.throws(()=>orderOptions(volant,{couleur:'Noir'}),/taille/);
  assert.throws(()=>orderOptions(volant,{couleur:'Rouge',taille:'38'}),/couleur/);
  assert.throws(()=>orderOptions(reveil,{}),/modèle/);
  assert.throws(()=>orderOptions(reveil,{codeModele:'R13'}),/modèle/);
  assert.throws(()=>orderOptions(reveil,{codeModele:'R02',couleur:'Noir'}),/couleur/);
  assert.throws(()=>orderOptions({},{taille:'38'}),/taille/);
});

test('Commande manuelle, nom du catalogue, produit actif et choix figé dans la commande', async () => {
  const catalog = {1:{...reveil},2:{...volant,actif:false}};
  const db = {product:{findUnique:async ({where})=>catalog[where.id]}};
  const chosen = await manualProduct(db,'1',{produitNom:'Inexact',codeModele:'R07'});
  assert.deepEqual(chosen,{productId:1,produitNom:'Réveil',codeModele:'R07',couleur:null,taille:null});
  catalog[1].codesModele=['R02'];
  assert.equal(chosen.codeModele,'R07');
  await assert.rejects(manualProduct(db,1,{codeModele:'R07'}),ProductOptionError);
  for (const id of [2,3,'1a',0]) await assert.rejects(manualProduct(db,id,{}),ProductOptionError);
});
