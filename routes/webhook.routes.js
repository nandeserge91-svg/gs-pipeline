import express from 'express';

import { body, validationResult } from 'express-validator';
import { cleanPhoneNumber } from '../utils/phone.util.js';
import {
  applyRetargetingDiscount,
  classifyOrderTrafficSource,
  parseTaggedProductSource,
  RETARGETING_DISCOUNT_AMOUNT,
} from '../utils/campaign-source.util.js';
import { sendSMS, smsTemplates } from '../services/sms.service.js';
import { verifyCfaOrigin, verifyCfaDelivery } from '../services/cfa-signature.service.js';
import { getCfaNoticePublicKey } from '../services/cfa-notice-signature.service.js';
import { readCfaPurchase } from '../services/meta-paid-delivery.service.js';
// 💰 Prix total selon la quantité (prix1 / prix2 / prix3, puis prix3 − prix2 par unité au-delà de 3)
import { calculatePriceByQuantity } from '../utils/price-by-quantity.util.js';
// 💰 Montant envoyé par un tunnel de vente (« montant_total ») : il fait foi sur la fiche produit
import { lireMontantTunnel } from '../utils/montant-tunnel.util.js';
import { splitVolantTag, volantFields } from '../utils/habillage-volant.js';

const router = express.Router();
import prisma from '../config/prisma.js';

// Middleware pour vérifier l'API Key (sécurité webhook Make)
const verifyApiKey = (req, res, next) => {
  const apiKey = req.headers['x-api-key'];
  
  if (!apiKey) {
    return res.status(401).json({ 
      success: false,
      error: 'API Key manquante. Veuillez fournir X-API-KEY dans les headers.' 
    });
  }
  
  if (apiKey !== process.env.MAKE_WEBHOOK_API_KEY) {
    console.error('❌ Tentative d\'accès avec API Key invalide:', apiKey);
    return res.status(401).json({ 
      success: false,
      error: 'API Key invalide.' 
    });
  }
  
  next();
};

// POST /api/webhook/make - Réception des commandes depuis Make
router.post('/make', verifyApiKey, [
  body('product_key').notEmpty().withMessage('product_key requis'),
  body('customer_phone').notEmpty().withMessage('customer_phone requis'),
], async (req, res) => {
  try {
    // Validation des données
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        success: false,
        error: 'Données invalides',
        details: errors.array() 
      });
    }

    const {
      product_key,
      customer_name,
      customer_phone,
      customer_city,
      customer_commune,
      customer_address,
      quantity,
      source,
      make_scenario_name,
      campaign_source,
      campaign_name,
      page_url,
      raw_payload
    } = req.body;

    console.log('📥 Commande reçue depuis Make:', {
      product_key,
      customer_name,
      customer_phone,
      customer_city,
      quantity: quantity || 1,
      source
    });

    // 1. Retirer une éventuelle balise publicitaire avant la recherche produit.
    const normalizedProductKey = String(product_key).replace(/^\d+_/, '').trim();
    const sourceAttribution = parseTaggedProductSource(normalizedProductKey);
    const hasTaggedProductSource = sourceAttribution.productKey !== sourceAttribution.originalTag;
    const trafficSource = classifyOrderTrafficSource({
      campaignSource: [
        hasTaggedProductSource ? sourceAttribution.campaignSource : null,
        campaign_source,
        campaign_name,
        make_scenario_name,
      ].filter(Boolean).join(' '),
      sourcePage: [product_key, source, page_url].filter(Boolean).join(' '),
    });
    const resolvedCampaignSource = trafficSource === 'retargeting'
      ? 'Facebook Retargeting'
      : hasTaggedProductSource
        ? sourceAttribution.campaignSource
        : campaign_source || campaign_name || make_scenario_name || 'Make';

    const product = await prisma.product.findFirst({
      where: {
        code: {
          equals: sourceAttribution.productKey,
          mode: 'insensitive'
        }
      }
    });

    if (!product) {
      console.error(`❌ Produit introuvable pour product_key: ${product_key}`);
      return res.status(400).json({ 
        success: false,
        error: `Produit inconnu avec product_key: ${product_key}`,
        hint: 'Vérifiez que le produit existe dans l\'app avec ce code.'
      });
    }

    // 2. Calculer les montants avec prix variantes
    const orderQuantity = parseInt(quantity) || 1;
    const baseTotalAmount = calculatePriceByQuantity(product, orderQuantity);
    const totalAmount = applyRetargetingDiscount(baseTotalAmount, resolvedCampaignSource);
    
    console.log('💰 Calcul prix:', {
      quantité: orderQuantity,
      prix1: product.prix1,
      prix2: product.prix2,
      prix3: product.prix3,
      prixUnitaire: product.prixUnitaire,
      remiseRetargeting: resolvedCampaignSource === 'Facebook Retargeting' ? RETARGETING_DISCOUNT_AMOUNT : 0,
      montantTotal: totalAmount
    });

    // 3. Nettoyer le numéro de téléphone (ajouter +, enlever espaces)
    const cleanedPhone = cleanPhoneNumber(customer_phone);
    console.log(`📞 Numéro nettoyé: ${customer_phone} → ${cleanedPhone}`);

    // 4. Créer la commande dans la base de données
    const order = await prisma.order.create({
      data: {
        // Informations client (seul le contact est obligatoire)
        clientNom: (customer_name && customer_name.trim()) ? customer_name.trim() : 'À renseigner',
        clientTelephone: cleanedPhone,
        clientVille: (customer_city && customer_city.trim()) ? customer_city.trim() : 'À renseigner',
        clientCommune: customer_commune || null,
        clientAdresse: customer_address || null,
        
        // Informations produit
        produitNom: product.nom,
        produitPage: page_url || source || null,
        productId: product.id,
        quantite: orderQuantity,
        montant: totalAmount,
        
        // Informations marketing
        sourceCampagne: resolvedCampaignSource,
        sourcePage: source || page_url || (hasTaggedProductSource ? sourceAttribution.originalTag : make_scenario_name) || null,
        
        // Statut initial
        status: 'NOUVELLE'
      },
      include: {
        product: true
      }
    });

    // 4. Envoi SMS de confirmation (non bloquant)
    const smsEnabled = process.env.SMS_ENABLED === 'true';
    const smsOrderCreatedEnabled = process.env.SMS_ORDER_CREATED !== 'false';
    
    if (smsEnabled && smsOrderCreatedEnabled) {
      try {
        const message = await smsTemplates.orderCreated(order.clientNom, order.orderReference, order.produitNom);
        const smsResult = await sendSMS(order.clientTelephone, message, {
          orderId: order.id,
          type: 'ORDER_CREATED'
        });
        if (smsResult.success) {
          console.log(`✅ SMS ORDER_CREATED envoyé pour commande ${order.orderReference} (Make webhook)`);
        } else {
          console.error(`⚠️ Échec SMS ORDER_CREATED pour commande ${order.orderReference} (Make webhook): ${smsResult.error}`);
        }
      } catch (smsError) {
        console.error('⚠️ Erreur envoi SMS Make webhook (non bloquante):', smsError.message);
      }
    }

    // 5. Log pour traçabilité
    console.log('✅ Commande créée depuis Make:', {
      orderId: order.id,
      orderReference: order.orderReference,
      product: product.nom,
      customer: customer_name,
      amount: totalAmount
    });

    // 5. Optionnel : Enregistrer le payload brut pour debug si fourni
    if (raw_payload) {
      // Vous pouvez stocker raw_payload dans une table de logs si nécessaire
      console.log('📋 Raw payload Make:', raw_payload);
    }

    // 6. Retourner une réponse de succès
    res.json({
      success: true,
      order_id: order.id,
      order_reference: order.orderReference,
      product: {
        id: product.id,
        name: product.nom,
        code: product.code
      },
      amount: totalAmount,
      message: 'Commande créée avec succès'
    });

  } catch (error) {
    console.error('❌ Erreur création commande depuis Make:', error);
    res.status(500).json({ 
      success: false,
      error: 'Erreur serveur lors de la création de la commande',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// GET /api/webhook/test - Endpoint de test (protégé par API Key)
router.get('/test', verifyApiKey, (req, res) => {
  res.json({
    success: true,
    message: 'Webhook Make fonctionnel !',
    timestamp: new Date().toISOString()
  });
});

// GET /api/webhook/products - Liste des produits disponibles (pour configuration Make)
router.get('/products', verifyApiKey, async (req, res) => {
  try {
    const products = await prisma.product.findMany({
      select: {
        id: true,
        code: true,
        nom: true,
        prixUnitaire: true,
        stockActuel: true
      },
      orderBy: {
        nom: 'asc'
      }
    });

    res.json({
      success: true,
      products: products.map(p => ({
        product_key: p.code,
        name: p.nom,
        price: p.prixUnitaire,
        stock: p.stockActuel
      })),
      count: products.length
    });
  } catch (error) {
    console.error('❌ Erreur récupération produits:', error);
    res.status(500).json({ 
      success: false,
      error: 'Erreur serveur' 
    });
  }
});

// La commande et le marqueur unique sont créés dans la même transaction Prisma.
// Si deux requêtes se croisent, la perdante est annulée avant toute notification.
async function createSheetOrder(db, data, origin) {
  const args = { data, include: { product: true } };
  if (!origin) return db.order.create(args);

  const marker = { where: { uid: origin.uid }, select: { uid: true } };
  if (await db.orderAttribution.findUnique(marker)) return null;
  try {
    return await db.order.create({
      data: { ...data, attribution: { create: origin } },
      select: { id: true, orderReference: true, clientNom: true, clientTelephone: true, produitNom: true }
    });
  } catch (error) {
    if (error.code === 'P2002' && await db.orderAttribution.findUnique(marker)) return null;
    throw error;
  }
}

// Les dépendances sont fixées au montage du routeur, jamais par l'appelant HTTP.
export function googleSheetHandlers({
  verifyOrigin = verifyCfaOrigin, db = prisma, sendMessage = sendSMS, templates = smsTemplates
} = {}) {
  return [
    body('telephone').notEmpty().withMessage('telephone requis'),
    (req, res) => receiveSheetOrder(req, res, { verifyOrigin, db, sendMessage, templates })
  ];
}

// POST /api/webhook/google-sheet - Réception depuis Google Apps Script
async function receiveSheetOrder(req, res, { verifyOrigin, db, sendMessage, templates }) {
  const pilot = Object.hasOwn(req.body ?? {}, 'cfa_origin');
  const log = pilot ? () => {} : console.log;
  let origin = null;
  try {
    const errors = validationResult(req);
    if (pilot) {
      const invalid = () => res.status(400).json({ success: false, error: 'Données invalides' });
      if (!errors.isEmpty() || typeof req.body.cfa_origin !== 'string') {
        return invalid();
      }
      try {
        origin = verifyOrigin(req.body);
      } catch {
        return invalid();
      }
      if (!origin || origin.ref !== req.body.order_id) return invalid();
    }
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        success: false,
        error: 'Données invalides',
        details: errors.array() 
      });
    }

    const {
      nom,           // Nom du client
      telephone,     // Téléphone
      ville,         // Ville
      offre,         // Nom de l'offre/produit
      tag,           // Tag optionnel
      quantite,      // Quantité du produit
      notes,         // 🆕 Notes (taille, code, etc.)
      montant_total  // 🆕 Total de la commande en FCFA, envoyé par le tunnel de vente (optionnel)
    } = req.body;

    log('📥 Commande reçue depuis Google Sheet:', {
      nom,
      telephone,
      ville,
      offre: offre || tag,
      quantite: quantite || 1,
      montant_total
    });

    // 🆕 NETTOYAGE DU TAG : Enlever le préfixe de quantité (1_, 2_, 3_)
    let searchTerm = tag || offre;
    let cleanedSearchTerm = searchTerm;
    let sourceAttribution = parseTaggedProductSource('');
    let volantTag = null;
    let photoModel = null;
    
    if (searchTerm) {
      // Supprimer le préfixe numérique (1_, 2_, 3_) si présent
      cleanedSearchTerm = searchTerm.replace(/^\d+_/, '');
      
      // Supprimer les espaces en trop au début et à la fin
      cleanedSearchTerm = cleanedSearchTerm.trim();
      
      // Supprimer les underscores multiples
      cleanedSearchTerm = cleanedSearchTerm.replace(/_+/g, '_');

      // Retirer uniquement la balise publicitaire avant la recherche produit.
      // SCARGEL-TIK trouve donc le produit SCARGEL, sans produit ni stock séparé.
      sourceAttribution = parseTaggedProductSource(cleanedSearchTerm);
      if (!origin) volantTag = splitVolantTag(sourceAttribution.productKey);
      // En v2, le serveur vient de vérifier le tag complet signé par la boutique.
      // Ne séparer le modèle du code catalogue que pour les deux pages concernées.
      if (origin?.tunnelUrl === 'https://africastoresh.site/habillage-volant/' && origin.originProductCode) {
        volantTag = splitVolantTag(origin.originProductCode);
        if (volantTag) origin = { ...origin, originProductCode: volantTag.productKey };
      }
      if (origin?.tunnelUrl === 'https://africastoresh.site/photogray4455/') {
        photoModel = /^PHOTOGRAY_([A-Z0-9-]{1,32})$/.exec(origin.originProductCode)?.[1];
        if (photoModel) origin = { ...origin, originProductCode: 'PHOTOGRAY' };
      }
      cleanedSearchTerm = origin?.originProductCode ?? volantTag?.productKey ?? sourceAttribution.productKey;
      
      log('📥 Tag reçu:', searchTerm);
      log('🧹 Tag nettoyé:', cleanedSearchTerm);
    }

    // Chercher un produit correspondant à l'offre
    // On cherche d'abord par code, sinon par nom (recherche partielle)
    let product = null;
    
    if (cleanedSearchTerm) {
      log('🔍 Recherche produit avec terme:', cleanedSearchTerm);
      
      // 🆕 Essayer de trouver par code (case-insensitive pour plus de flexibilité)
      product = await db.product.findFirst({
        where: { 
          code: {
            equals: cleanedSearchTerm,
            mode: 'insensitive'
          }
        }
      });
      
      if (product) {
        log('✅ Produit trouvé par code:', product.code, '|', product.nom, '| ID:', product.id);
      }
      
      // Si pas trouvé, chercher par nom (contient)
      if (!product && !origin?.originProductCode) {
        log('⚠️ Pas trouvé par code, recherche par nom...');
        product = await db.product.findFirst({
          where: { 
            nom: {
              contains: cleanedSearchTerm,
              mode: 'insensitive'
            }
          }
        });
        
        if (product) {
          log('✅ Produit trouvé par nom:', product.code, '|', product.nom, '| ID:', product.id);
        } else {
          log('❌ PRODUIT NON TROUVÉ pour:', cleanedSearchTerm);
          log('💡 Vérifiez que le produit existe dans la base de données');
          log('   Tag original:', searchTerm);
          log('   Tag nettoyé:', cleanedSearchTerm);
        }
      }
    } else {
      log('⚠️ Aucun tag ou offre fourni');
    }
    
    // Quantité (par défaut 1 si non spécifiée)
    const orderQuantity = parseInt(quantite) || 1;
    
    // Si aucun produit trouvé, utiliser un produit par défaut ou créer sans produit
    const baseAmount = product ? calculatePriceByQuantity(product, orderQuantity) : 0;
    const discountedAmount = applyRetargetingDiscount(baseAmount, sourceAttribution.campaignSource);

    // 💰 Le montant envoyé par le tunnel fait foi (règle du client, 14/12/2026), même si la fiche
    // produit donne un autre prix. Il est déjà final : aucune remise n'y est ajoutée.
    // Sans montant utilisable, la fiche produit décide, comme avant.
    const montantTunnel = lireMontantTunnel(montant_total);
    if (montantTunnel === null && montant_total !== undefined && montant_total !== null && String(montant_total).trim() !== '') {
      log('⚠️ montant_total inutilisable, prix de la fiche produit utilisé:', montant_total);
    }
    const montantCommande = montantTunnel !== null ? montantTunnel : (product ? discountedAmount : 0);

    const productData = product ? {
      produitNom: product.nom,
      productId: product.id,
      montant: montantCommande,
      quantite: orderQuantity
    } : {
      produitNom: offre || tag || 'Produit non spécifié',
      productId: null,
      montant: montantCommande,
      quantite: orderQuantity
    };

    if (product) {
      log('💰 Calcul prix Google Sheet:', {
        quantité: orderQuantity,
        prix1: product.prix1,
        prix2: product.prix2,
        prix3: product.prix3,
        prixUnitaire: product.prixUnitaire,
        remiseRetargeting: sourceAttribution.campaignSource === 'Facebook Retargeting' ? RETARGETING_DISCOUNT_AMOUNT : 0,
        montantFicheProduit: discountedAmount,
        montantTunnel,
        montantTotal: productData.montant
      });
    } else if (montantTunnel !== null) {
      log('💰 Produit introuvable, montant du tunnel utilisé:', montantTunnel);
    }

    // Nettoyer le numéro de téléphone (ajouter +, enlever espaces)
    const cleanedPhone = cleanPhoneNumber(telephone);
    log(`📞 Numéro nettoyé Google Sheet: ${telephone} → ${cleanedPhone}`);

    const modelFields = volantFields(product, req.body, volantTag?.model);
    // Conserver la source historique pour le suivi du produit. Si le catalogue
    // ne connaît plus le modèle, garder le tag complet pour retrouver le choix.
    const sourcePage = volantTag && modelFields.codeModele
      ? searchTerm.replace(/_R[1-5](?=-|$)/i, '')
      : tag || offre || null;

    // Créer la commande avec statut NOUVELLE (apparaîtra dans "À appeler")
    const order = await createSheetOrder(db, {
      clientNom: (nom && nom.trim()) ? nom.trim() : 'À renseigner',
      clientTelephone: cleanedPhone,
      clientVille: (ville && ville.trim()) ? ville.trim() : 'À renseigner',
      clientCommune: null,
      clientAdresse: null,
      ...productData,
      ...modelFields,
      sourceCampagne: sourceAttribution.campaignSource || 'Google Sheet - Bee Venom',
      sourcePage,
      noteGestionnaire: photoModel ? 'Variante: ' + photoModel : notes || null,
      status: 'NOUVELLE'
    }, origin);
    if (!order) return res.json({ success: true, cfa_uid: origin.uid, duplicate: true });

    // Envoi SMS de confirmation (non bloquant)
    const smsEnabled = process.env.SMS_ENABLED === 'true';
    const smsOrderCreatedEnabled = process.env.SMS_ORDER_CREATED !== 'false';
    
    if (smsEnabled && smsOrderCreatedEnabled) {
      try {
        const message = await templates.orderCreated(order.clientNom, order.orderReference, order.produitNom);
        const smsResult = await sendMessage(order.clientTelephone, message, {
          orderId: order.id,
          type: 'ORDER_CREATED'
        });
        if (smsResult.success) {
          log(`✅ SMS ORDER_CREATED envoyé pour commande ${order.orderReference} (Google Sheet webhook)`);
        } else if (!pilot) {
          console.error(`⚠️ Échec SMS ORDER_CREATED pour commande ${order.orderReference} (Google Sheet webhook): ${smsResult.error}`);
        }
      } catch (smsError) {
        if (!pilot) console.error('⚠️ Erreur envoi SMS Google Sheet webhook (non bloquante):', smsError.message);
      }
    }

    if (pilot) return res.json({ success: true, cfa_uid: origin.uid, duplicate: false });

    console.log('✅ Commande créée depuis Google Sheet:', {
      orderId: order.id,
      orderReference: order.orderReference,
      customer: nom,
      product: productData.produitNom
    });

    // Réponse pour Google Apps Script
    res.json({
      success: true,
      order_id: order.id,
      order_reference: order.orderReference,
      message: 'Commande ajoutée dans "À appeler"'
    });

  } catch (error) {
    if (pilot) return res.status(500).json({ success: false, error: 'Erreur serveur' });
    console.error('❌ Erreur création commande depuis Google Sheet:', error);
    res.status(500).json({ 
      success: false,
      error: 'Erreur serveur',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
}

router.post('/google-sheet', googleSheetHandlers());

// Consultation signée de WordPress. AFGestion ne contacte pas Meta.
export function cfaDeliveryHandler({ db = prisma, publicKey, clock = () => new Date() } = {}) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const now = clock();
    let request;
    try {
      request = verifyCfaDelivery(req.body, publicKey, now);
    } catch {
      return res.status(401).json({ error: 'Requête non autorisée.' });
    }
    try {
      return res.json(await readCfaPurchase(db, request, now));
    } catch {
      return res.status(500).json({ error: 'Vérification de livraison indisponible.' });
    }
  };
}

router.post('/cfa-delivery', cfaDeliveryHandler());

export function cfaNoticeKeyHandler(db = prisma) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const publicKey = await getCfaNoticePublicKey(db);
      return res.json({ publicKey });
    } catch {
      return res.status(500).json({ error: 'Clé publique indisponible.' });
    }
  };
}

router.get('/cfa-notice-key', cfaNoticeKeyHandler());

export default router;



