import express from 'express';

import { body, validationResult } from 'express-validator';
import { authenticate, authorize } from '../middlewares/auth.middleware.js';
import { sendSMS, smsTemplates } from '../services/sms.service.js';
import { notifyClientOfDeliveryAssignment } from '../services/delivery-assignment-sms.service.js';
import {
  cancelPendingMarketingReminders,
  scheduleMarketingReminders
} from '../services/marketing-relaunch.service.js';
import {
  cancelPendingExpressReminders,
  scheduleExpressReminders
} from '../services/express-reminder.service.js';
import { cleanPhoneNumber } from '../utils/phone.util.js';
import { manualProduct, orderOptions, ProductOptionError } from '../utils/product-options.js';
import { startOfAppDay, endOfAppDay, startOfTodayAppDay } from '../utils/appDayBounds.js';
import { montantApresChangementQuantite } from '../utils/price-by-quantity.util.js';
import { enqueueCfaDelivery } from '../services/cfa-delivery-notice.service.js';
import { cfaNoticeDispatcher } from '../jobs/cfaDeliveryNotices.js';

const router = express.Router();
import prisma from '../config/prisma.js';

/** Commandes à inclure dans les totaux d’une tournée (exclut les repassées en validées / hors circuit). */
function detachTourneeIfValidated(updateData, order, status) {
  if (status !== 'VALIDEE') return;
  if (order.deliveryListId == null && order.delivererId == null) return;
  updateData.delivererId = null;
  updateData.deliveryListId = null;
  updateData.deliveryDate = null;
}

// ⏰ Basculer automatiquement les RDV échus vers "À appeler"
async function autoReturnExpiredRdvToCallList(userId) {
  const BATCH_SIZE = 200;
  const now = new Date();

  const expiredRdvOrders = await prisma.order.findMany({
    where: {
      rdvProgramme: true,
      rdvDate: { lte: now },
      status: { in: ['NOUVELLE', 'A_APPELER'] }
    },
    select: {
      id: true,
      status: true
    },
    orderBy: {
      rdvDate: 'asc'
    },
    take: BATCH_SIZE
  });

  if (expiredRdvOrders.length === 0) return 0;

  const expiredIds = expiredRdvOrders.map((order) => order.id);

  await prisma.$transaction([
    prisma.order.updateMany({
      where: {
        id: { in: expiredIds },
        rdvProgramme: true,
        status: { in: ['NOUVELLE', 'A_APPELER'] }
      },
      data: {
        status: 'A_APPELER',
        rdvProgramme: false,
        rdvDate: null,
        rdvNote: null,
        rdvRappele: false,
        rdvProgrammePar: null,
        renvoyeAAppelerAt: now
      }
    }),
    prisma.statusHistory.createMany({
      data: expiredRdvOrders.map((order) => ({
        orderId: order.id,
        oldStatus: order.status,
        newStatus: 'A_APPELER',
        changedBy: userId,
        comment: '⏰ RDV arrivé à échéance: retour automatique dans "À appeler" (position prioritaire).'
      }))
    })
  ]);

  return expiredRdvOrders.length;
}

// Toutes les routes nécessitent authentification
router.use(authenticate);

// GET /api/orders - Liste des commandes (avec filtres selon rôle)
router.get('/', async (req, res) => {
  try {
    const {
      status,
      ville,
      produit,
      startDate,
      endDate,
      callerId,
      delivererId,
      deliveryType,
      search,
      page = 1,
      limit = 1000,
      lightweight = 'false',
      toCallOnly = 'false'
    } = req.query;
    const user = req.user;

    // Avant de charger les commandes, renvoyer automatiquement les RDV échus.
    await autoReturnExpiredRdvToCallList(user.id);

    const where = {};
    const andConditions = [];

    const shouldUseToCallOnly = toCallOnly === 'true';

    // Filtres selon le rôle
    if (user.role === 'APPELANT') {

      if (shouldUseToCallOnly) {
        // Mode optimisé pour la page "À appeler" : uniquement les commandes à traiter.
        andConditions.push({
          status: { in: ['NOUVELLE', 'A_APPELER'] }
        });
        andConditions.push({
          rdvProgramme: false
        });
      } else {
        // Mode complet APPELANT (autres écrans) :
        // 1. Commandes NOUVELLE et A_APPELER
        // 2. TOUTES les EXPÉDITIONS et EXPRESS
        andConditions.push({
          OR: [
            { status: { in: ['NOUVELLE', 'A_APPELER'] } },
            { deliveryType: 'EXPEDITION' },
            { deliveryType: 'EXPRESS' }
          ]
        });
      }
    } else if (user.role === 'LIVREUR') {
      // Le livreur voit uniquement ses commandes assignées
      where.delivererId = user.id;
    } else if (user.role === 'GESTIONNAIRE' || user.role === 'GESTIONNAIRE_STOCK') {
      // Le gestionnaire et gestionnaire de stock voient toutes les commandes,
      // sauf si mode "À appeler" demandé.
      if (shouldUseToCallOnly) {
        andConditions.push({
          status: { in: ['NOUVELLE', 'A_APPELER'] }
        });
        andConditions.push({
          rdvProgramme: false
        });
      }
    } else if (user.role === 'ADMIN') {
      // L'admin voit tout, sauf si mode "À appeler" demandé.
      if (shouldUseToCallOnly) {
        andConditions.push({
          status: { in: ['NOUVELLE', 'A_APPELER'] }
        });
        andConditions.push({
          rdvProgramme: false
        });
      }
    }

    // ✅ NOUVEAU : Recherche globale (nom, téléphone, référence)
    if (search) {
      andConditions.push({
        OR: [
          { clientNom: { contains: search, mode: 'insensitive' } },
          { clientTelephone: { contains: search } },
          { orderReference: { contains: search, mode: 'insensitive' } }
        ]
      });
    }

    // Filtres supplémentaires
    if (status) where.status = status;
    if (ville) where.clientVille = { contains: ville, mode: 'insensitive' };
    if (produit) where.produitNom = { contains: produit, mode: 'insensitive' };
    if (callerId) where.callerId = parseInt(callerId);
    if (delivererId) where.delivererId = parseInt(delivererId);
    if (deliveryType) where.deliveryType = deliveryType; // ✅ Appliquer le filtre deliveryType
    
    // Combiner les conditions AND
    if (andConditions.length > 0) {
      where.AND = andConditions;
    }
    
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) {
        const start = startOfAppDay(startDate);
        if (start) where.createdAt.gte = start;
      }
      if (endDate) {
        const end = endOfAppDay(endDate);
        if (end) where.createdAt.lte = end;
      }
    }

    const parsedPage = parseInt(page);
    const parsedLimit = parseInt(limit);
    const skip = (parsedPage - 1) * parsedLimit;
    const shouldUseLightweightQuery = lightweight === 'true';
    const isToCallOnlyMode = toCallOnly === 'true';

    if (isToCallOnlyMode) {
      const CANDIDATE_WINDOW = 1000;
      const recentOrders = await prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: CANDIDATE_WINDOW,
        ...(shouldUseLightweightQuery
          ? {}
          : {
              include: {
                caller: {
                  select: { id: true, nom: true, prenom: true }
                },
                deliverer: {
                  select: { id: true, nom: true, prenom: true }
                }
              }
            })
      });

      // Comportement historique: tri intelligent sur un lot récent.
      const sortedOrders = recentOrders.sort((a, b) => {
        const aCreatedAt = new Date(a.createdAt).getTime();
        const bCreatedAt = new Date(b.createdAt).getTime();
        const aRenvoyeAt = a.renvoyeAAppelerAt ? new Date(a.renvoyeAAppelerAt).getTime() : null;
        const bRenvoyeAt = b.renvoyeAAppelerAt ? new Date(b.renvoyeAAppelerAt).getTime() : null;

        if (aRenvoyeAt && !bRenvoyeAt) {
          if (bCreatedAt > aRenvoyeAt) return 1;
          return -1;
        }
        if (!aRenvoyeAt && bRenvoyeAt) {
          if (aCreatedAt > bRenvoyeAt) return -1;
          return 1;
        }
        if (aRenvoyeAt && bRenvoyeAt) {
          return bRenvoyeAt - aRenvoyeAt;
        }
        return bCreatedAt - aCreatedAt;
      });

      const total = sortedOrders.length;
      const paginatedOrders = sortedOrders.slice(skip, skip + parsedLimit);

      return res.json({
        orders: paginatedOrders,
        pagination: {
          total,
          page: parsedPage,
          limit: parsedLimit,
          totalPages: Math.ceil(total / parsedLimit)
        }
      });
    }

    // ✅ Tri intelligent pour "À appeler" :
    // 1. Les commandes renvoyées (renvoyeAAppelerAt rempli) en HAUT
    // 2. Puis les autres commandes par date de création (plus récentes en premier)
    const orderQuery = {
      where,
      orderBy: [
        ...(isToCallOnlyMode
          ? [
              { renvoyeAAppelerAt: { sort: 'desc', nulls: 'last' } },
              { createdAt: 'desc' }
            ]
          : [{ createdAt: 'desc' }])  // Tri par défaut
      ],
      skip,
      take: parsedLimit
    };

    if (!shouldUseLightweightQuery) {
      orderQuery.include = {
        caller: {
          select: { id: true, nom: true, prenom: true }
        },
        deliverer: {
          select: { id: true, nom: true, prenom: true }
        }
      };
    }

    const [orders, total] = await Promise.all([
      prisma.order.findMany(orderQuery),
      prisma.order.count({ where })
    ]);

    res.json({
      orders,
      pagination: {
        total,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.ceil(total / parsedLimit)
      }
    });
  } catch (error) {
    console.error('Erreur récupération commandes:', error);
    res.status(500).json({ error: 'Erreur lors de la récupération des commandes.' });
  }
});

// GET /api/orders/:id - Détails d'une commande
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) },
      include: {
        caller: {
          select: { id: true, nom: true, prenom: true, telephone: true }
        },
        deliverer: {
          select: { id: true, nom: true, prenom: true, telephone: true }
        },
        statusHistory: {
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Vérifier les permissions selon le rôle
    if (user.role === 'APPELANT' && order.callerId !== user.id && order.callerId !== null) {
      return res.status(403).json({ error: 'Accès refusé à cette commande.' });
    }
    if (user.role === 'LIVREUR' && order.delivererId !== user.id) {
      return res.status(403).json({ error: 'Accès refusé à cette commande.' });
    }

    res.json({ order });
  } catch (error) {
    console.error('Erreur récupération commande:', error);
    res.status(500).json({ error: 'Erreur lors de la récupération de la commande.' });
  }
});

// POST /api/orders - Créer une commande manuellement (Admin/Gestionnaire/Appelant)
router.post('/', authorize('ADMIN', 'GESTIONNAIRE', 'APPELANT'), [
  body('clientNom').notEmpty().withMessage('Nom du client requis'),
  body('clientTelephone').notEmpty().withMessage('Téléphone requis'),
  body('clientVille').notEmpty().withMessage('Ville requise'),
  body('produitNom').notEmpty().withMessage('Nom du produit requis'),
  body('quantite').isInt({ min: 1 }).withMessage('Quantité invalide'),
  body('montant').isFloat({ min: 0 }).withMessage('Montant invalide')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Nettoyer le numéro de téléphone (ajouter +, enlever espaces)
    const cleanedPhone = cleanPhoneNumber(req.body.clientTelephone);
    console.log(`📞 Numéro nettoyé: ${req.body.clientTelephone} → ${cleanedPhone}`);

    // Déterminer le statut initial (A_APPELER par défaut pour les commandes manuelles)
    const initialStatus = req.body.status || 'A_APPELER';

    // Les anciens clients sans fiche produit peuvent toujours transmettre un libellé libre.
    const product = req.body.productId != null || req.body.sourcePage === 'CREATION_MANUELLE'
      ? await manualProduct(prisma, req.body.productId, req.body)
      : { productId: null, produitNom: req.body.produitNom, ...orderOptions(null, req.body) };
    const orderData = {
      clientNom: req.body.clientNom,
      clientTelephone: cleanedPhone,
      clientVille: req.body.clientVille,
      clientCommune: req.body.clientCommune,
      clientAdresse: req.body.clientAdresse,
      ...product,
      produitPage: req.body.produitPage,
      quantite: req.body.quantite,
      montant: req.body.montant,
      sourceCampagne: req.body.sourceCampagne,
      sourcePage: req.body.sourcePage,
      status: initialStatus
    };

    const order = await prisma.order.create({
      data: orderData
    });

    // Créer l'historique initial
    await prisma.statusHistory.create({
      data: {
        orderId: order.id,
        newStatus: initialStatus,
        changedBy: req.user.id,
        comment: 'Commande créée manuellement'
      }
    });

    // 📱 Envoi SMS de confirmation (non bloquant)
    const smsEnabled = process.env.SMS_ENABLED === 'true';
    const smsOrderCreatedEnabled = process.env.SMS_ORDER_CREATED !== 'false';
    
    if (smsEnabled && smsOrderCreatedEnabled) {
      try {
        const message = await smsTemplates.orderCreated(order.clientNom, order.orderReference, order.produitNom);
        const smsResult = await sendSMS(order.clientTelephone, message, {
          orderId: order.id,
          type: 'ORDER_CREATED',
          userId: req.user.id
        });
        if (smsResult.success) {
          console.log(`✅ SMS envoyé pour commande ${order.orderReference}`);
        } else {
          console.error(`⚠️ Échec SMS pour commande ${order.orderReference}: ${smsResult.error}`);
        }
      } catch (smsError) {
        console.error('⚠️ Erreur envoi SMS (non bloquante):', smsError.message);
        // Ne pas bloquer la création de commande si l'envoi SMS échoue
      }
    }

    res.status(201).json({ order, message: 'Commande créée avec succès.' });
  } catch (error) {
    if (error instanceof ProductOptionError) return res.status(400).json({ error: error.message });
    console.error('Erreur création commande:', error);
    res.status(500).json({ error: 'Erreur lors de la création de la commande.' });
  }
});

// PUT /api/orders/:id/status - Changer le statut d'une commande
router.put('/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, note, raisonRetour } = req.body;
    const user = req.user;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    const statusChangedAt = new Date();
    const shouldScheduleMarketing = user.role === 'APPELANT'
      && status === 'ANNULEE'
      && order.status !== 'ANNULEE';

    // Vérifications selon le rôle
    if (user.role === 'APPELANT') {
      // L'appelant peut changer : A_APPELER -> VALIDEE/ANNULEE/INJOIGNABLE
      if (!['VALIDEE', 'ANNULEE', 'INJOIGNABLE'].includes(status)) {
        return res.status(400).json({ error: 'Statut invalide pour un appelant.' });
      }
      if (!['NOUVELLE', 'A_APPELER'].includes(order.status)) {
        return res.status(400).json({
          error: 'Seules les commandes en file d\'appel (nouvelle / à appeler) peuvent être traitées par un appelant.'
        });
      }
      // ✅ callerId / calledAt : assignés dans la transaction (toujours l'appelant qui clôture l'appel)
    } else if (user.role === 'LIVREUR') {
      // Le livreur peut changer : ASSIGNEE -> LIVREE/REFUSEE/ANNULEE_LIVRAISON/RETOURNE
      if (!['LIVREE', 'REFUSEE', 'ANNULEE_LIVRAISON', 'RETOURNE'].includes(status)) {
        return res.status(400).json({ error: 'Statut invalide pour un livreur.' });
      }
      if (order.delivererId !== user.id) {
        return res.status(403).json({ error: 'Cette commande ne vous est pas assignée.' });
      }
      // Un refus doit toujours être expliqué par le livreur
      if (status === 'REFUSEE' && (typeof note !== 'string' || !note.trim())) {
        return res.status(400).json({ error: 'Indiquez la cause du refus dans la note avant de valider.' });
      }
    }

    const newLocalDelivery = status === 'LIVREE' && order.status !== 'LIVREE' && order.deliveryType === 'LOCAL';
    let notifyCfa = false;
    // Transaction pour gérer le statut + stock de manière cohérente
    const updatedOrder = await prisma.$transaction(async (tx) => {
      // 🆕 AMÉLIORATION: Préparer les données de mise à jour
      const updateData = {
        status,
        noteAppelant: user.role === 'APPELANT' && note ? note : order.noteAppelant,
        noteLivreur: user.role === 'LIVREUR' && note ? note : order.noteLivreur,
        noteGestionnaire: (user.role === 'GESTIONNAIRE' || user.role === 'ADMIN') && note ? note : order.noteGestionnaire,
        validatedAt:
          status === 'VALIDEE'
            ? (order.validatedAt || new Date())
            : user.role === 'APPELANT' && ['ANNULEE', 'INJOIGNABLE'].includes(status)
              ? (order.validatedAt || new Date())
              : order.validatedAt,
        deliveredAt: status === 'LIVREE' && order.status !== 'LIVREE' ? statusChangedAt : order.deliveredAt,
        marketingCancelledAt: shouldScheduleMarketing
          ? statusChangedAt
          : status !== 'ANNULEE'
            ? null
            : order.marketingCancelledAt,
        raisonRetour: status === 'RETOURNE' && raisonRetour ? raisonRetour : order.raisonRetour,
        retourneAt: status === 'RETOURNE' ? new Date() : order.retourneAt,
        // ✅ NOUVEAU: Si la commande avait un RDV programmé, marquer comme traité
        rdvProgramme: order.rdvProgramme ? false : order.rdvProgramme,
        rdvRappele: order.rdvProgramme ? true : order.rdvRappele,
        // ✅ NOUVEAU: Réinitialiser renvoyeAAppelerAt quand la commande change de statut (sauf si A_APPELER)
        renvoyeAAppelerAt: status === 'A_APPELER' ? order.renvoyeAAppelerAt : null
      };

      // Stats appelants : l'appelant qui valide / annule / injoignable depuis « À appeler » est toujours crédité
      if (user.role === 'APPELANT' && ['NOUVELLE', 'A_APPELER'].includes(order.status)) {
        updateData.callerId = user.id;
        updateData.calledAt = new Date();
        console.log('📞 Attribution appelant (clôture file d\'appel):', user.id, 'commande', order.orderReference);
      }

      // Retour « commandes validées » : détacher la tournée pour que les compteurs tournée se mettent à jour
      detachTourneeIfValidated(updateData, order, status);

      // Mettre à jour le statut de la commande
      const updated = await tx.order.update({
        // Deux validations simultanées ne doivent pas consommer deux fois le stock.
        where: {
          id: parseInt(id),
          ...(newLocalDelivery && {
            status: order.status, deliveryType: 'LOCAL',
            ...(user.role === 'LIVREUR' && { delivererId: user.id })
          })
        },
        data: updateData,
        include: {
          caller: {
            select: { id: true, nom: true, prenom: true }
          },
          deliverer: {
            select: { id: true, nom: true, prenom: true }
          },
          product: true
        }
      });

      if (shouldScheduleMarketing) {
        await scheduleMarketingReminders(tx, order.id, statusChangedAt);
      } else if (order.status === 'ANNULEE' && status !== 'ANNULEE') {
        await cancelPendingMarketingReminders(tx, order.id);
      }

      // RÈGLE MÉTIER 1 : Décrémenter le stock uniquement si la commande passe à LIVRÉE
      console.log('🔍 Vérification stock - Statut:', status, '| Ancien statut:', order.status, '| ProductID:', order.productId);
      
      if (status === 'LIVREE' && order.status !== 'LIVREE' && order.productId) {
        console.log('✅ Conditions remplies pour décrémenter le stock');
        
        const product = await tx.product.findUnique({
          where: { id: order.productId }
        });

        if (product) {
          const stockAvant = product.stockActuel;
          const stockApres = stockAvant - order.quantite;
          
          console.log(`📦 STOCK UPDATE: ${product.nom} | Avant: ${stockAvant} | Après: ${stockApres} | Quantité: -${order.quantite}`);

          // Mettre à jour le stock du produit
          await tx.product.update({
            where: { id: order.productId },
            data: { stockActuel: stockApres }
          });

          // Créer le mouvement de stock
          await tx.stockMovement.create({
            data: {
              productId: order.productId,
              type: 'LIVRAISON',
              quantite: -order.quantite,
              stockAvant,
              stockApres,
              orderId: order.id,
              effectuePar: user.id,
              motif: `Livraison commande ${order.orderReference} - ${order.clientNom}`
            }
          });
          
          console.log('✅ Stock mis à jour et mouvement créé');
        } else {
          console.log('❌ Produit non trouvé avec ID:', order.productId);
        }
      } else {
        if (status !== 'LIVREE') console.log('⚠️ Statut n\'est pas LIVREE');
        if (order.status === 'LIVREE') console.log('⚠️ Commande déjà LIVREE');
        if (!order.productId) console.log('❌ PROBLÈME: Commande sans productId - Stock ne sera pas mis à jour');
      }

      // RÈGLE MÉTIER 2 : Réincrémenter le stock si la commande était LIVRÉE et change vers un autre statut
      // (Le livreur corrige son erreur : la livraison n'a pas été effectuée)
      if (order.status === 'LIVREE' && status !== 'LIVREE' && order.productId) {
        const product = await tx.product.findUnique({
          where: { id: order.productId }
        });

        if (product) {
          const stockAvant = product.stockActuel;
          const stockApres = stockAvant + order.quantite; // RÉINCRÉMENTER

          // Mettre à jour le stock du produit
          await tx.product.update({
            where: { id: order.productId },
            data: { stockActuel: stockApres }
          });

          // Créer le mouvement de stock (RETOUR)
          await tx.stockMovement.create({
            data: {
              productId: order.productId,
              type: 'RETOUR',
              quantite: order.quantite, // Positif car on rajoute
              stockAvant,
              stockApres,
              orderId: order.id,
              effectuePar: user.id,
              motif: `Correction statut ${order.orderReference} - ${order.status} → ${status} - ${order.clientNom}`
            }
          });
        }
      }

      if (newLocalDelivery && ['LIVREUR', 'ADMIN', 'GESTIONNAIRE'].includes(user.role)) {
        notifyCfa = await enqueueCfaDelivery(tx, updated);
      }
      return updated;
    });

    // Aucun appel réseau dans la transaction ou sur le chemin de réponse du livreur.
    if (notifyCfa) cfaNoticeDispatcher.wake();

    // Créer l'historique
    await prisma.statusHistory.create({
      data: {
        orderId: order.id,
        oldStatus: order.status,
        newStatus: status,
        changedBy: user.id,
        comment: note
      }
    });

    // Mettre à jour les statistiques
    await updateStatistics(user.id, user.role, order.status, status, order.montant);

    // 📱 Envoi SMS selon le nouveau statut (non bloquant)
    const smsEnabled = process.env.SMS_ENABLED === 'true';
    
    if (smsEnabled) {
      try {
        let smsMessage = null;
        let smsType = null;
        let smsTypeEnabled = true;

        // Déterminer le message SMS selon le nouveau statut
        switch (status) {
          case 'VALIDEE':
            smsTypeEnabled = process.env.SMS_ORDER_VALIDATED !== 'false';
            if (smsTypeEnabled) {
              smsMessage = await smsTemplates.orderValidated(
                updatedOrder.clientNom,
                updatedOrder.produitNom,
                updatedOrder.montant
              );
              smsType = 'ORDER_VALIDATED';
            }
            break;

          case 'LIVREE':
            smsTypeEnabled = process.env.SMS_ORDER_DELIVERED !== 'false';
            if (smsTypeEnabled) {
              smsMessage = await smsTemplates.orderDelivered(
                updatedOrder.clientNom,
                updatedOrder.orderReference
              );
              smsType = 'ORDER_DELIVERED';
            }
            break;

          case 'ANNULEE':
            smsMessage = await smsTemplates.orderCancelled(
              updatedOrder.clientNom,
              updatedOrder.orderReference
            );
            smsType = 'NOTIFICATION';
            break;

          // Pas de SMS automatique pour : ASSIGNEE, REFUSEE, RETOURNE, INJOIGNABLE
          // (Géré manuellement ou dans d'autres routes)
        }

        // Envoyer le SMS si un message a été déterminé
        if (smsMessage) {
          const smsResult = await sendSMS(updatedOrder.clientTelephone, smsMessage, {
            orderId: updatedOrder.id,
            type: smsType,
            userId: user.id
          });
          if (smsResult.success) {
            console.log(`✅ SMS ${smsType} envoyé pour commande ${updatedOrder.orderReference}`);
          } else {
            console.error(`⚠️ Échec SMS ${smsType} pour commande ${updatedOrder.orderReference}: ${smsResult.error}`);
          }
        }

      } catch (smsError) {
        console.error('⚠️ Erreur envoi SMS (non bloquante):', smsError.message);
        // Ne pas bloquer la mise à jour du statut si l'envoi SMS échoue
      }
    }

    res.json({ order: updatedOrder, message: 'Statut mis à jour avec succès.' });
  } catch (error) {
    if (error.code === 'P2025') {
      return res.status(409).json({ error: 'La commande a changé. Actualisez la liste des livraisons.' });
    }
    console.error('Erreur mise à jour statut:', error);
    res.status(500).json({ error: 'Erreur lors de la mise à jour du statut.' });
  }
});

// Fonction helper pour mettre à jour les statistiques
async function updateStatistics(userId, role, oldStatus, newStatus, montant) {
  const today = startOfTodayAppDay();

  if (role === 'APPELANT') {
    // Statistiques des appelants
    const stat = await prisma.callStatistic.findFirst({
      where: {
        userId,
        date: { gte: today }
      }
    });

    const updateData = {
      totalAppels: { increment: 1 }
    };

    if (newStatus === 'VALIDEE') updateData.totalValides = { increment: 1 };
    if (newStatus === 'ANNULEE') updateData.totalAnnules = { increment: 1 };
    if (newStatus === 'INJOIGNABLE') updateData.totalInjoignables = { increment: 1 };

    if (stat) {
      await prisma.callStatistic.update({
        where: { id: stat.id },
        data: updateData
      });
    } else {
      await prisma.callStatistic.create({
        data: {
          userId,
          date: today,
          totalAppels: 1,
          totalValides: newStatus === 'VALIDEE' ? 1 : 0,
          totalAnnules: newStatus === 'ANNULEE' ? 1 : 0,
          totalInjoignables: newStatus === 'INJOIGNABLE' ? 1 : 0
        }
      });
    }
  } else if (role === 'LIVREUR') {
    // Statistiques des livreurs
    const stat = await prisma.deliveryStatistic.findFirst({
      where: {
        userId,
        date: { gte: today }
      }
    });

    const updateData = {};
    if (newStatus === 'LIVREE') {
      updateData.totalLivraisons = { increment: 1 };
      updateData.montantLivre = { increment: montant };
    }
    if (newStatus === 'REFUSEE') updateData.totalRefusees = { increment: 1 };
    if (newStatus === 'ANNULEE_LIVRAISON') updateData.totalAnnulees = { increment: 1 };

    if (stat) {
      await prisma.deliveryStatistic.update({
        where: { id: stat.id },
        data: updateData
      });
    } else {
      await prisma.deliveryStatistic.create({
        data: {
          userId,
          date: today,
          totalLivraisons: newStatus === 'LIVREE' ? 1 : 0,
          totalRefusees: newStatus === 'REFUSEE' ? 1 : 0,
          totalAnnulees: newStatus === 'ANNULEE_LIVRAISON' ? 1 : 0,
          montantLivre: newStatus === 'LIVREE' ? montant : 0
        }
      });
    }
  }
}

// POST /api/orders/:id/renvoyer-appel - Renvoyer une commande vers "À appeler"
// Accessible uniquement par ADMIN et GESTIONNAIRE
router.post('/:id/renvoyer-appel', authorize('ADMIN', 'GESTIONNAIRE'), async (req, res) => {
  try {
    const { id } = req.params;
    const { motif } = req.body;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // ✅ Empêcher UNIQUEMENT de renvoyer des commandes EXPEDITION/EXPRESS en cours ou livrées
    // Les commandes ASSIGNEE peuvent maintenant être renvoyées pour réassignation
    if (['LIVREE', 'EXPEDITION', 'EXPRESS', 'EXPRESS_ARRIVE', 'EXPRESS_LIVRE'].includes(order.status)) {
      return res.status(400).json({ 
        error: 'Impossible de renvoyer une commande EXPEDITION/EXPRESS en cours ou déjà livrée.' 
      });
    }

    // Construire la note en préservant l'existante
    let noteComplete = order.noteAppelant || '';
    const wasAssigned = order.status === 'ASSIGNEE' && order.delivererId;
    
    if (motif && !noteComplete.includes('[RENVOYÉE]')) {
      noteComplete = noteComplete 
        ? `${noteComplete}\n\n--- [RENVOYÉE] ${motif}` 
        : `[RENVOYÉE] ${motif}`;
    }
    
    // Ajouter info sur l'ancien livreur si la commande était assignée
    if (wasAssigned) {
      const oldDeliverer = await prisma.user.findUnique({
        where: { id: order.delivererId },
        select: { prenom: true, nom: true }
      });
      if (oldDeliverer) {
        noteComplete += `\n[Anciennement assignée à: ${oldDeliverer.prenom} ${oldDeliverer.nom}]`;
      }
    }

    // ✅ RÉINITIALISATION COMPLÈTE de la commande comme si elle était nouvelle
    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(id) },
      data: {
        status: 'A_APPELER',
        // Réinitialiser l'appelant
        callerId: null,
        calledAt: null,
        validatedAt: null,
        // ✅ NOUVEAU : Réinitialiser le livreur et la livraison
        delivererId: null,
        deliveryDate: null,
        deliveryListId: null,
        // ✅ NOUVEAU : Réinitialiser les RDV programmés
        rdvProgramme: false,
        rdvDate: null,
        rdvNote: null,
        rdvRappele: false,
        rdvProgrammePar: null,
        // Conserver la note avec l'historique
        noteAppelant: noteComplete,
        // ✅ NOUVEAU : Marquer comme renvoyée pour affichage prioritaire
        renvoyeAAppelerAt: new Date(),
      },
      include: {
        caller: { select: { id: true, nom: true, prenom: true } },
        deliverer: { select: { id: true, nom: true, prenom: true } }
      }
    });

    // Enregistrer l'historique
    const historyComment = wasAssigned 
      ? `Commande RÉINITIALISÉE et renvoyée vers "À appeler" par ${req.user.prenom} ${req.user.nom}${motif ? ' - Motif: ' + motif : ''} (Livreur précédent retiré)`
      : `Commande renvoyée vers "À appeler" par ${req.user.prenom} ${req.user.nom}${motif ? ' - Motif: ' + motif : ''}`;
    
    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: order.status,
        newStatus: 'A_APPELER',
        changedBy: req.user.id,
        comment: historyComment
      }
    });

    res.json({ 
      order: updatedOrder, 
      message: 'Commande renvoyée vers "À appeler" avec succès.' 
    });
  } catch (error) {
    console.error('Erreur renvoi commande:', error);
    res.status(500).json({ error: 'Erreur lors du renvoi de la commande.' });
  }
});

// POST /api/orders/:id/return-to-validated - Retourner une commande assignée vers "Commandes validées"
// Accessible uniquement par ADMIN et GESTIONNAIRE
router.post('/:id/return-to-validated', authorize('ADMIN', 'GESTIONNAIRE'), async (req, res) => {
  try {
    const { id } = req.params;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) },
      include: {
        deliverer: { select: { id: true, prenom: true, nom: true } }
      }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Autoriser uniquement les commandes ASSIGNEE (locales) pour réassignation
    if (order.status !== 'ASSIGNEE' || order.deliveryType !== 'LOCAL') {
      return res.status(400).json({ 
        error: 'Seules les commandes ASSIGNEES (locales) peuvent être renvoyées vers "Commandes validées".' 
      });
    }

    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(id) },
      data: {
        status: 'VALIDEE',
        delivererId: null,
        deliveryDate: null,
        deliveryListId: null,
        validatedAt: order.validatedAt || new Date(),
      }
    });

    const delivererLabel = order.deliverer ? `${order.deliverer.prenom} ${order.deliverer.nom}` : 'inconnu';
    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: order.status,
        newStatus: 'VALIDEE',
        changedBy: req.user.id,
        comment: `Commande renvoyée vers "Commandes validées" pour réassignation (ancien livreur: ${delivererLabel}).`
      }
    });

    res.json({ 
      order: updatedOrder, 
      message: 'Commande retournée dans "Commandes validées".' 
    });
  } catch (error) {
    console.error('Erreur retour commande vers validées:', error);
    res.status(500).json({ error: 'Erreur lors du retour de la commande.' });
  }
});

// POST /api/orders/:id/attente-paiement - Marquer une commande en attente de paiement
// Accessible par APPELANT, ADMIN et GESTIONNAIRE
router.post('/:id/attente-paiement', authorize('APPELANT', 'ADMIN', 'GESTIONNAIRE'), async (req, res) => {
  try {
    const { id } = req.params;
    const { note } = req.body;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Vérifier que la commande n'est pas déjà traitée
    if (!['A_APPELER', 'NOUVELLE'].includes(order.status)) {
      return res.status(400).json({ 
        error: 'Cette commande a déjà été traitée.' 
      });
    }

    // Construire la note en préservant l'existante
    let noteComplete = '';
    if (order.noteAppelant) {
      // Préserver la note existante
      noteComplete = order.noteAppelant;
    }
    
    // Ajouter le message d'attente de paiement (seulement si pas déjà présent)
    const messageAttente = note 
      ? `[EN ATTENTE PAIEMENT] ${note}` 
      : '[EN ATTENTE PAIEMENT] Client prêt à payer';
    
    if (!noteComplete.includes('[EN ATTENTE PAIEMENT]')) {
      noteComplete = noteComplete 
        ? `${noteComplete}\n\n--- ${messageAttente}` 
        : messageAttente;
    }

    // Marquer en attente de paiement
    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(id) },
      data: {
        enAttentePaiement: true,
        attentePaiementAt: new Date(),
        callerId: req.user.id, // Assigner l'appelant
        calledAt: new Date(),
        noteAppelant: noteComplete,
        // ✅ NOUVEAU: Si la commande avait un RDV programmé, marquer comme traité
        rdvProgramme: order.rdvProgramme ? false : order.rdvProgramme,
        rdvRappele: order.rdvProgramme ? true : order.rdvRappele
      },
      include: {
        caller: { select: { id: true, nom: true, prenom: true } }
      }
    });

    // Enregistrer l'historique
    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: order.status,
        newStatus: order.status, // Le statut ne change pas
        changedBy: req.user.id,
        comment: `Marquée "En attente de paiement" par ${req.user.prenom} ${req.user.nom}${note ? ' - Note: ' + note : ''}`
      }
    });

    res.json({ 
      order: updatedOrder, 
      message: 'Commande marquée en attente de paiement.' 
    });
  } catch (error) {
    console.error('Erreur attente paiement:', error);
    res.status(500).json({ error: 'Erreur lors de la mise en attente de paiement.' });
  }
});

// PUT /api/orders/:id/quantite - Modifier la quantité d'une commande (NOUVELLE, A_APPELER, VALIDEE)
// Accessible uniquement par ADMIN et GESTIONNAIRE
router.put('/:id/quantite', authorize('ADMIN', 'GESTIONNAIRE'), [
  body('quantite').isInt({ min: 1 }).withMessage('La quantité doit être au minimum 1'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { quantite } = req.body;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) },
      include: { product: true }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Vérifier que la commande est NOUVELLE, A_APPELER ou VALIDEE
    if (!['NOUVELLE', 'A_APPELER', 'VALIDEE'].includes(order.status)) {
      return res.status(400).json({ 
        error: 'Seules les commandes NOUVELLE, A_APPELER ou VALIDEES peuvent être modifiées.' 
      });
    }

    // Nouveau montant : la fiche produit fait foi (prix pour 1 / 2 / 3, remise Retargeting comprise),
    // y compris pour une commande de tunnel arrivée avec son propre prix (règle du client, 14/12/2026).
    // Sans produit lié : au prorata de l'ancien montant, comme avant.
    const nouveauMontant = montantApresChangementQuantite(order, order.product, quantite);

    // Pas de vérification de stock - on autorise les modifications même avec stock insuffisant
    // Le stock sera renouvelé plus tard

    // Transaction pour mettre à jour la commande et le stock
    const result = await prisma.$transaction(async (tx) => {
      // Ajuster le stock si nécessaire
      if (order.product && order.status === 'VALIDEE') {
        const differenceQuantite = quantite - order.quantite;
        
        if (order.deliveryType === 'EXPEDITION') {
          // Pour EXPEDITION, le stock a déjà été réduit lors de la création
          // Récupérer le stock actuel avant modification
          const stockAvant = order.product.stockActuel;
          const stockApres = differenceQuantite > 0 
            ? stockAvant - differenceQuantite 
            : stockAvant + Math.abs(differenceQuantite);
          
          // Ajuster selon la différence
          await tx.product.update({
            where: { id: order.product.id },
            data: {
              stockActuel: stockApres
            }
          });

          // Enregistrer le mouvement de stock
          if (differenceQuantite !== 0) {
            await tx.stockMovement.create({
              data: {
                productId: order.product.id,
                quantite: Math.abs(differenceQuantite),
                type: differenceQuantite > 0 ? 'RESERVATION' : 'RETOUR',
                stockAvant: stockAvant,
                stockApres: stockApres,
                effectuePar: req.user.id,
                motif: `Modification quantité commande ${order.orderReference}: ${order.quantite} → ${quantite}`,
                orderId: order.id
              }
            });
          }
        } else if (order.deliveryType === 'EXPRESS') {
          // Pour EXPRESS, ajuster le stockExpress
          const stockAvant = order.product.stockExpress;
          const stockApres = differenceQuantite > 0 
            ? stockAvant - differenceQuantite 
            : stockAvant + Math.abs(differenceQuantite);
          
          await tx.product.update({
            where: { id: order.product.id },
            data: {
              stockExpress: stockApres
            }
          });

          // Enregistrer le mouvement de stock
          if (differenceQuantite !== 0) {
            await tx.stockMovement.create({
              data: {
                productId: order.product.id,
                quantite: Math.abs(differenceQuantite),
                type: differenceQuantite > 0 ? 'RESERVATION_EXPRESS' : 'ANNULATION_EXPRESS',
                stockAvant: stockAvant,
                stockApres: stockApres,
                effectuePar: req.user.id,
                motif: `Modification quantité commande ${order.orderReference}: ${order.quantite} → ${quantite}`,
                orderId: order.id
              }
            });
          }
        }
      }

      // Mettre à jour la commande
      const updatedOrder = await tx.order.update({
        where: { id: parseInt(id) },
        data: {
          quantite: quantite,
          montant: nouveauMontant,
          montantRestant: order.montantRestant 
            ? (nouveauMontant - (order.montantPaye || 0)) 
            : null,
        },
        include: {
          product: true,
          caller: { select: { id: true, nom: true, prenom: true } },
          deliverer: { select: { id: true, nom: true, prenom: true } }
        }
      });

      // Enregistrer l'historique
      await tx.statusHistory.create({
        data: {
          orderId: parseInt(id),
          oldStatus: order.status,
          newStatus: order.status,
          changedBy: req.user.id,
          comment: `Quantité modifiée: ${order.quantite} → ${quantite} | Montant: ${order.montant} FCFA → ${nouveauMontant} FCFA`
        }
      });

      return updatedOrder;
    });

    res.json({ 
      order: result, 
      message: `Quantité modifiée avec succès: ${order.quantite} → ${quantite}` 
    });
  } catch (error) {
    console.error('Erreur modification quantité:', error);
    res.status(500).json({ error: 'Erreur lors de la modification de la quantité.' });
  }
});

// PUT /api/orders/:id/adresse - Modifier l'adresse de livraison d'une commande VALIDEE
// Accessible uniquement par ADMIN et GESTIONNAIRE
router.put('/:id/adresse', authorize('ADMIN', 'GESTIONNAIRE'), [
  body('clientVille').notEmpty().withMessage('La ville est requise'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { clientVille, clientCommune, clientAdresse } = req.body;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Vérifier que la commande est VALIDEE (pas encore assignée)
    if (order.status !== 'VALIDEE') {
      return res.status(400).json({ 
        error: 'Seules les commandes VALIDEES (non assignées) peuvent avoir leur adresse modifiée.' 
      });
    }

    // Mettre à jour l'adresse
    const updatedOrder = await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: parseInt(id) },
        data: {
          clientVille,
          clientCommune: clientCommune || order.clientCommune,
          clientAdresse: clientAdresse || order.clientAdresse,
        }
      });

      // Créer l'historique
      await tx.statusHistory.create({
        data: {
          orderId: parseInt(id),
          oldStatus: order.status,
          newStatus: order.status,
          changedBy: req.user.id,
          comment: `Adresse modifiée: ${order.clientVille} → ${clientVille}${clientCommune ? ' | ' + clientCommune : ''}${clientAdresse ? ' | ' + clientAdresse : ''}`
        }
      });

      return updated;
    });

    res.json({ 
      order: updatedOrder, 
      message: 'Adresse de livraison modifiée avec succès.' 
    });
  } catch (error) {
    console.error('Erreur modification adresse:', error);
    res.status(500).json({ error: 'Erreur lors de la modification de l\'adresse.' });
  }
});

// PUT /api/orders/:id - Modifier une commande (Admin/Gestionnaire)
router.put('/:id', authorize('ADMIN', 'GESTIONNAIRE'), async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = { ...req.body };
    
    // Ne pas permettre la modification du statut par cette route
    delete updateData.status;
    delete updateData.attribution;
    delete updateData.deliveredAt;

    if (['productId', 'codeModele', 'couleur', 'taille'].some(field => Object.hasOwn(updateData, field))) {
      const current = await prisma.order.findUnique({ where: { id: parseInt(id) } });
      if (!current) return res.status(404).json({ error: 'Commande non trouvée.' });
      const target = updateData.productId === undefined ? current.productId : updateData.productId;
      const choices = Number(target) === current.productId ? { ...current, ...updateData } : updateData;
      Object.assign(updateData, await manualProduct(prisma, target, choices));
    }

    const order = await prisma.order.update({
      where: { id: parseInt(id) },
      data: updateData,
      include: {
        caller: {
          select: { id: true, nom: true, prenom: true }
        },
        deliverer: {
          select: { id: true, nom: true, prenom: true }
        }
      }
    });

    res.json({ order, message: 'Commande modifiée avec succès.' });
  } catch (error) {
    if (error instanceof ProductOptionError) return res.status(400).json({ error: error.message });
    console.error('Erreur modification commande:', error);
    res.status(500).json({ error: 'Erreur lors de la modification de la commande.' });
  }
});

// POST /api/orders/:id/expedition - Créer une EXPÉDITION (paiement 100%)
router.post('/:id/expedition', authorize('APPELANT', 'ADMIN', 'GESTIONNAIRE'), [
  body('montantPaye').isFloat({ min: 0 }).withMessage('Montant invalide'),
  body('modePaiement').notEmpty().withMessage('Mode de paiement requis'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { montantPaye, modePaiement, referencePayment, note } = req.body;

    const order = await prisma.order.findUnique({ 
      where: { id: parseInt(id) },
      include: { product: true }
    });
    
    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Vérifier que la commande a un produit lié
    if (!order.productId) {
      return res.status(400).json({ error: 'Cette commande n\'a pas de produit associé.' });
    }

    if (!order.product) {
      return res.status(400).json({ error: 'Produit non trouvé pour cette commande.' });
    }

    if (parseFloat(montantPaye) < order.montant) {
      return res.status(400).json({ 
        error: 'Le montant payé doit être égal au montant total pour une EXPÉDITION.' 
      });
    }

    // Transaction pour mettre à jour la commande ET réduire le stock immédiatement
    const result = await prisma.$transaction(async (tx) => {
      // Récupérer le stock actuel dans la transaction pour éviter les problèmes de concurrence
      const product = await tx.product.findUnique({
        where: { id: order.productId }
      });

      if (!product) {
        throw new Error('Produit introuvable');
      }

      // Pas de blocage si stock insuffisant - on autorise le stock négatif pour EXPEDITION
      // Le stock sera renouvelé plus tard
      
      // Réduire le stock immédiatement (peut devenir négatif)
      const stockAvant = product.stockActuel;
      const stockApres = stockAvant - order.quantite;

      await tx.product.update({
        where: { id: order.productId },
        data: { stockActuel: stockApres },
      });

      // Créer un mouvement de stock
      await tx.stockMovement.create({
        data: {
          productId: order.productId,
          type: 'RESERVATION',
          quantite: -order.quantite,
          stockAvant,
          stockApres,
          orderId: order.id,
          effectuePar: req.user.id,
          motif: `Réservation stock pour EXPÉDITION ${order.orderReference} - ${order.clientNom}`
        }
      });

      // 🆕 CORRECTION STATS: Préparer les données de mise à jour
      const updateData = {
        status: 'EXPEDITION',
        deliveryType: 'EXPEDITION',
        montantPaye: parseFloat(montantPaye),
        montantRestant: 0,
        modePaiement,
        referencePayment,
        noteAppelant: note || order.noteAppelant,
        validatedAt: new Date(),
        expedieAt: new Date(), // ✅ Date de paiement EXPEDITION pour comptabilité
        // ✅ NOUVEAU: Si la commande avait un RDV programmé, marquer comme traité
        rdvProgramme: order.rdvProgramme ? false : order.rdvProgramme,
        rdvRappele: order.rdvProgramme ? true : order.rdvRappele
      };

      if (req.user.role === 'APPELANT' && ['NOUVELLE', 'A_APPELER'].includes(order.status)) {
        updateData.callerId = req.user.id;
        updateData.calledAt = new Date();
        console.log('📞 EXPEDITION: Attribution appelant:', req.user.id, 'commande', order.orderReference);
      }

      // Mettre à jour la commande
      const updatedOrder = await tx.order.update({
        where: { id: parseInt(id) },
        data: updateData,
      });

      // Créer l'historique
      await tx.statusHistory.create({
        data: {
          orderId: parseInt(id),
          oldStatus: order.status,
          newStatus: 'EXPEDITION',
          changedBy: req.user.id,
          comment: `EXPÉDITION - Paiement total: ${montantPaye} FCFA via ${modePaiement}${referencePayment ? ' - Réf: ' + referencePayment : ''} | Stock réduit: ${order.quantite}`,
        },
      });

      return updatedOrder;
    });

    res.json({ 
      order: result, 
      message: 'Commande transférée en EXPÉDITION avec succès. Stock réduit immédiatement.' 
    });
  } catch (error) {
    console.error('Erreur création EXPÉDITION:', error);
    // Si l'erreur vient de la transaction (throw new Error), renvoyer le message
    if (error.message) {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: 'Erreur lors de la création de l\'expédition.' });
  }
});

// POST /api/orders/:id/express - Créer un EXPRESS (paiement 10%)
router.post('/:id/express', authorize('APPELANT', 'ADMIN', 'GESTIONNAIRE'), [
  body('montantPaye').isFloat({ min: 0 }).withMessage('Montant invalide'),
  body('modePaiement').notEmpty().withMessage('Mode de paiement requis'),
  body('agenceRetrait').notEmpty().withMessage('Agence de retrait requise'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { montantPaye, modePaiement, referencePayment, agenceRetrait, note } = req.body;

    const order = await prisma.order.findUnique({ 
      where: { id: parseInt(id) },
      include: { product: true }
    });
    
    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    const dixPourcent = order.montant * 0.10;
    const montantRestant = order.montant - parseFloat(montantPaye);

    if (parseFloat(montantPaye) < dixPourcent * 0.8) {
      return res.status(400).json({ 
        error: `Le montant payé doit être au moins 10% du total (${Math.round(dixPourcent)} FCFA).` 
      });
    }

    // Transaction pour gérer le stock EXPRESS
    const updatedOrder = await prisma.$transaction(async (tx) => {
      // 🆕 CORRECTION STATS: Préparer les données de mise à jour
      const updateData = {
        status: 'EXPRESS',
        deliveryType: 'EXPRESS',
        montantPaye: parseFloat(montantPaye),
        montantRestant,
        modePaiement,
        referencePayment,
        agenceRetrait,
        noteAppelant: note || order.noteAppelant,
        validatedAt: new Date(),
        expedieAt: new Date(), // ✅ Date de paiement avance EXPRESS (10%) pour comptabilité
        // ✅ NOUVEAU: Si la commande avait un RDV programmé, marquer comme traité
        rdvProgramme: order.rdvProgramme ? false : order.rdvProgramme,
        rdvRappele: order.rdvProgramme ? true : order.rdvRappele
      };

      if (req.user.role === 'APPELANT' && ['NOUVELLE', 'A_APPELER'].includes(order.status)) {
        updateData.callerId = req.user.id;
        updateData.calledAt = new Date();
        console.log('📞 EXPRESS: Attribution appelant:', req.user.id, 'commande', order.orderReference);
      }

      const updated = await tx.order.update({
        where: { id: parseInt(id) },
        data: updateData,
      });

      // Déplacer le stock vers stock EXPRESS (réservé)
      if (order.productId && order.product) {
        const product = order.product;
        const stockNormalAvant = product.stockActuel;
        const stockExpressAvant = product.stockExpress || 0;
        const stockNormalApres = stockNormalAvant - order.quantite;
        const stockExpressApres = stockExpressAvant + order.quantite;

        // Pas de blocage si stock insuffisant - on autorise le stock négatif pour EXPRESS
        await tx.product.update({
          where: { id: order.productId },
          data: { 
            stockActuel: stockNormalApres,
            stockExpress: stockExpressApres,
          },
        });

        // Créer mouvement de réservation EXPRESS
        await tx.stockMovement.create({
          data: {
            productId: order.productId,
            type: 'RESERVATION_EXPRESS',
            quantite: order.quantite,
            stockAvant: stockNormalAvant,
            stockApres: stockNormalApres,
            effectuePar: req.user.id,
            motif: `Réservation EXPRESS - ${order.orderReference} - Acompte payé, en attente retrait agence ${agenceRetrait}`,
          },
        });
      }

      return updated;
    });

    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: order.status,
        newStatus: 'EXPRESS',
        changedBy: req.user.id,
        comment: `EXPRESS - Acompte: ${montantPaye} FCFA via ${modePaiement} | Restant: ${Math.round(montantRestant)} FCFA | Agence: ${agenceRetrait}${referencePayment ? ' - Réf: ' + referencePayment : ''}`,
      },
    });

    res.json({ 
      order: updatedOrder, 
      message: 'Commande transférée en EXPRESS avec succès. Stock réservé.' 
    });
  } catch (error) {
    console.error('Erreur création EXPRESS:', error);
    res.status(500).json({ error: 'Erreur lors de la création de l\'express.' });
  }
});

// PUT /api/orders/:id/express/arrive - Marquer un EXPRESS comme arrivé en agence (avec code + photo optionnels)
router.put('/:id/express/arrive', authorize('ADMIN', 'GESTIONNAIRE', 'APPELANT', 'LIVREUR'), async (req, res) => {
  try {
    const { id } = req.params;
    const { codeExpedition, photoRecuExpedition, note } = req.body;

    const order = await prisma.order.findUnique({ where: { id: parseInt(id) } });
    
    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    if (order.status !== 'EXPRESS' && order.status !== 'ASSIGNEE') {
      return res.status(400).json({ error: 'Cette commande n\'est pas un EXPRESS en attente.' });
    }

    // Vérifier que le livreur est bien assigné (si c'est un livreur qui fait la requête)
    if (req.user.role === 'LIVREUR' && order.delivererId !== req.user.id) {
      return res.status(403).json({ error: 'Cet EXPRESS ne vous est pas assigné.' });
    }

    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(id) },
      data: {
        status: 'EXPRESS_ARRIVE',
        arriveAt: new Date(),
        codeExpedition: codeExpedition ? codeExpedition.trim() : order.codeExpedition,
        photoRecuExpedition: photoRecuExpedition ? photoRecuExpedition.trim() : order.photoRecuExpedition,
        photoRecuExpeditionUploadedAt: photoRecuExpedition ? new Date() : order.photoRecuExpeditionUploadedAt,
        noteLivreur: note || order.noteLivreur,
      },
    });

    try {
      await scheduleExpressReminders(prisma, updatedOrder.id, updatedOrder.arriveAt);
    } catch (scheduleError) {
      // Le cron répare également les échéanciers manquants.
      console.error('Erreur planification relances EXPRESS:', scheduleError.message);
    }

    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: order.status,
        newStatus: 'EXPRESS_ARRIVE',
        changedBy: req.user.id,
        comment: `Colis arrivé en agence: ${order.agenceRetrait}${codeExpedition ? ' - Code: ' + codeExpedition : ''}${note ? ' - ' + note : ''}`,
      },
    });

    // 📱 Envoi SMS automatique pour notifier le client (non bloquant)
    const smsEnabled = process.env.SMS_ENABLED === 'true';
    const smsExpressArrivedEnabled = process.env.SMS_EXPRESS_ARRIVED !== 'false';
    
    if (smsEnabled && smsExpressArrivedEnabled && updatedOrder.codeExpedition) {
      try {
        const message = await smsTemplates.expressArrived(
          updatedOrder.clientNom,
          updatedOrder.agenceRetrait || 'notre agence',
          updatedOrder.codeExpedition,
          Math.round(updatedOrder.montantRestant || (updatedOrder.montant * 0.90))
        );
        
        const smsResult = await sendSMS(updatedOrder.clientTelephone, message, {
          orderId: updatedOrder.id,
          type: 'EXPRESS_ARRIVED',
          userId: req.user.id
        });

        if (smsResult.success) {
          console.log(`✅ SMS EXPRESS arrivé envoyé pour commande ${updatedOrder.orderReference}`);
        } else {
          console.error(`⚠️ Échec SMS EXPRESS pour commande ${updatedOrder.orderReference}: ${smsResult.error}`);
        }
      } catch (smsError) {
        console.error('⚠️ Erreur envoi SMS EXPRESS (non bloquante):', smsError.message);
      }
    }

    res.json({ 
      order: updatedOrder, 
      message: 'Colis marqué comme arrivé en agence.' 
    });
  } catch (error) {
    console.error('Erreur:', error);
    res.status(500).json({ error: 'Erreur lors de la mise à jour.' });
  }
});

// POST /api/orders/:id/express/notifier - Notifier le client (EXPRESS arrivé)
router.post('/:id/express/notifier', authorize('ADMIN', 'GESTIONNAIRE', 'APPELANT'), async (req, res) => {
  try {
    const { id } = req.params;

    const order = await prisma.order.findUnique({ where: { id: parseInt(id) } });
    
    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    if (order.status !== 'EXPRESS_ARRIVE') {
      return res.status(400).json({ error: 'Cette commande n\'est pas arrivée en agence.' });
    }

    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(id) },
      data: {
        clientNotifie: true,
        notifieAt: new Date(),
        notifiePar: req.user.id,
      },
    });

    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: 'EXPRESS_ARRIVE',
        newStatus: 'EXPRESS_ARRIVE',
        changedBy: req.user.id,
        comment: `Client ${order.clientNom} notifié de l'arrivée du colis à l'agence ${order.agenceRetrait}`,
      },
    });

    res.json({ 
      order: updatedOrder, 
      message: 'Client notifié avec succès.' 
    });
  } catch (error) {
    console.error('Erreur:', error);
    res.status(500).json({ error: 'Erreur lors de la notification.' });
  }
});

// POST /api/orders/:id/expedition/livrer - Livreur confirme livraison EXPÉDITION
router.post('/:id/expedition/livrer', authorize('LIVREUR', 'ADMIN'), async (req, res) => {
  try {
    const { id } = req.params;
    const { codeExpedition, note, photoRecuExpedition } = req.body;

    // Validation : Code d'expédition obligatoire
    if (!codeExpedition || !codeExpedition.trim()) {
      return res.status(400).json({ error: 'Le code d\'expédition est obligatoire.' });
    }

    const order = await prisma.order.findUnique({ 
      where: { id: parseInt(id) },
      include: { product: true }
    });
    
    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    if (order.status !== 'EXPEDITION' && order.status !== 'ASSIGNEE') {
      return res.status(400).json({ error: 'Cette commande n\'est pas une EXPÉDITION ou n\'est pas assignée.' });
    }
    
    // Vérifier que le livreur est bien assigné à cette commande
    if (req.user.role === 'LIVREUR' && order.delivererId !== req.user.id) {
      return res.status(403).json({ error: 'Cette expédition ne vous est pas assignée.' });
    }

    // Mettre à jour la commande (PAS de réduction de stock car déjà réduit lors de la création EXPÉDITION)
    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(id) },
      data: {
        status: 'LIVREE',
        deliveredAt: new Date(),
        delivererId: req.user.id || order.delivererId,
        noteLivreur: note || order.noteLivreur,
        codeExpedition: codeExpedition.trim(),
        photoRecuExpedition: photoRecuExpedition ? photoRecuExpedition.trim() : null, // ✅ Photo facultative
        photoRecuExpeditionUploadedAt: photoRecuExpedition ? new Date() : null, // ✅ Date si photo présente
        expedieAt: new Date(),
      },
    });

    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: order.status,
        newStatus: 'LIVREE',
        changedBy: req.user.id,
        comment: `EXPÉDITION confirmée comme livrée/expédiée par ${req.user.prenom} ${req.user.nom}${note ? ' - ' + note : ''}`,
      },
    });

    res.json({ 
      order: updatedOrder, 
      message: 'EXPÉDITION confirmée comme expédiée/livrée.' 
    });
  } catch (error) {
    console.error('Erreur:', error);
    res.status(500).json({ error: 'Erreur lors de la confirmation de livraison.' });
  }
});

// POST /api/orders/:id/express/finaliser - Finaliser EXPRESS (paiement des 90% restants)
router.post('/:id/express/finaliser', authorize('ADMIN', 'GESTIONNAIRE', 'APPELANT'), [
  body('montantPaye').isFloat({ min: 0 }).withMessage('Montant invalide'),
  body('modePaiement').notEmpty().withMessage('Mode de paiement requis'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { montantPaye, modePaiement, referencePayment } = req.body;

    const order = await prisma.order.findUnique({ 
      where: { id: parseInt(id) },
      include: { product: true }
    });
    
    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    if (order.status !== 'EXPRESS_ARRIVE') {
      return res.status(400).json({ error: 'Cette commande n\'est pas arrivée en agence.' });
    }

    const montantTotal = (order.montantPaye || 0) + parseFloat(montantPaye);
    
    if (montantTotal < order.montant * 0.95) {
      return res.status(400).json({ 
        error: `Le montant total payé (${Math.round(montantTotal)} FCFA) est insuffisant. Attendu: ${Math.round(order.montant)} FCFA.` 
      });
    }

    // Transaction pour gérer le stock
    const updatedOrder = await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: parseInt(id) },
        data: {
          status: 'EXPRESS_LIVRE',
          montantPaye: montantTotal,
          montantRestant: 0,
          deliveredAt: new Date(),
        },
      });

      // Réduire le stock EXPRESS (pas le stock normal, déjà déplacé lors de la création)
      if (order.productId && order.product) {
        const product = order.product;
        const stockExpressAvant = product.stockExpress || 0;
        const stockExpressApres = stockExpressAvant - order.quantite;

        await tx.product.update({
          where: { id: order.productId },
          data: { stockExpress: stockExpressApres },
        });

        await tx.stockMovement.create({
          data: {
            productId: order.productId,
            type: 'RETRAIT_EXPRESS',
            quantite: -order.quantite,
            stockAvant: stockExpressAvant,
            stockApres: stockExpressApres,
            effectuePar: req.user.id,
            motif: `EXPRESS retiré par client - ${order.orderReference} - Agence: ${order.agenceRetrait}`,
          },
        });
      }

      await cancelPendingExpressReminders(tx, order.id);

      return updated;
    });

    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: 'EXPRESS_ARRIVE',
        newStatus: 'EXPRESS_LIVRE',
        changedBy: req.user.id,
        comment: `Paiement final: ${montantPaye} FCFA via ${modePaiement} | Total payé: ${Math.round(montantTotal)} FCFA${referencePayment ? ' - Réf: ' + referencePayment : ''}`,
      },
    });

    res.json({ 
      order: updatedOrder, 
      message: 'EXPRESS finalisé avec succès.' 
    });
  } catch (error) {
    console.error('Erreur:', error);
    res.status(500).json({ error: 'Erreur lors de la finalisation.' });
  }
});

// POST /api/orders/:id/expedition/assign - Assigner un livreur à une EXPÉDITION ou EXPRESS
router.post('/:id/expedition/assign', authorize('ADMIN', 'GESTIONNAIRE'), [
  body('delivererId').isInt().withMessage('Livreur invalide'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { delivererId } = req.body;
    const orderId = parseInt(id);

    const order = await prisma.order.findUnique({
      where: { id: orderId }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }
    
    // ✅ Accepter EXPEDITION et EXPRESS
    if (order.status !== 'EXPEDITION' && order.status !== 'EXPRESS') {
      return res.status(400).json({ error: 'Seules les commandes EXPÉDITION et EXPRESS peuvent être assignées à un livreur.' });
    }

    // Vérifier que le livreur existe
    const deliverer = await prisma.user.findUnique({
      where: { id: parseInt(delivererId) }
    });

    if (!deliverer || deliverer.role !== 'LIVREUR') {
      return res.status(400).json({ error: 'Livreur invalide.' });
    }

    // ✅ Adapter le nom selon le type
    const typeName = order.status === 'EXPRESS' ? 'EXPRESS' : 'EXPÉDITION';
    const deliveryDate = new Date();
    const deliveryList = await prisma.deliveryList.create({
      data: {
        nom: `${typeName} ${order.orderReference} - ${order.agenceRetrait || order.clientVille}`,
        date: deliveryDate,
        delivererId: parseInt(delivererId),
        zone: order.agenceRetrait || order.clientVille
      }
    });

    // ✅ Assigner le livreur sans changer le statut pour EXPRESS (reste EXPRESS)
    // Pour EXPEDITION, passe en ASSIGNEE
    const newStatus = order.status === 'EXPRESS' ? 'EXPRESS' : 'ASSIGNEE';

    const updatedOrder = await prisma.order.update({
      where: { id: orderId },
      data: {
        delivererId: parseInt(delivererId),
        deliveryListId: deliveryList.id,
        deliveryDate: deliveryDate,
        ...(order.status === 'EXPEDITION' && { status: 'ASSIGNEE' })
      },
    });

    await prisma.statusHistory.create({
      data: {
        orderId: order.id,
        oldStatus: order.status,
        newStatus: newStatus,
        changedBy: req.user.id,
        comment: `${typeName} assignée au livreur ${deliverer.prenom} ${deliverer.nom} pour livraison vers ${order.agenceRetrait || order.clientVille}.`
      }
    });

    // Notification client avec le nom et le numéro du livreur.
    // La fonction ignore une réassignation au même livreur pour éviter les doublons.
    const smsResult = await notifyClientOfDeliveryAssignment({
      order,
      deliverer,
      userId: req.user.id
    });

    res.json({ 
      order: updatedOrder,
      deliveryList,
      message: `${typeName} assignée au livreur avec succès.${order.status === 'EXPEDITION' ? ' Le gestionnaire de stock doit confirmer la remise du colis.' : ''}`,
      sms: {
        sent: smsResult.success ? 1 : 0,
        failed: !smsResult.success && !smsResult.skipped ? 1 : 0,
        skipped: smsResult.skipped ? 1 : 0
      }
    });
  } catch (error) {
    console.error('Erreur lors de l\'assignation du livreur:', error);
    res.status(500).json({ error: error.message || 'Erreur lors de l\'assignation du livreur.' });
  }
});

// DELETE /api/orders/:id - Supprimer une commande (Admin uniquement)
router.delete('/:id', authorize('ADMIN'), async (req, res) => {
  try {
    const { id } = req.params;

    // Récupérer la commande avec ses informations de produit
    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) },
      include: {
        product: true
      }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Transaction pour gérer la suppression et la restauration du stock
    await prisma.$transaction(async (tx) => {
      // Restaurer le stock si nécessaire selon le type et statut
      if (order.productId && order.product) {
        let needsStockRestoration = false;
        let stockField = 'stockActuel';

        // EXPÉDITION : stock réduit dès la création, restaurer si pas encore livrée
        if (order.deliveryType === 'EXPEDITION' && ['EXPEDITION', 'ASSIGNEE'].includes(order.status)) {
          needsStockRestoration = true;
          stockField = 'stockActuel';
        }
        
        // EXPRESS : stock EXPRESS réduit, restaurer si statuts EXPRESS ou EXPRESS_ARRIVE
        else if (order.deliveryType === 'EXPRESS' && ['EXPRESS', 'EXPRESS_ARRIVE'].includes(order.status)) {
          needsStockRestoration = true;
          stockField = 'stockExpress';
        }

        // Commandes livrées : stock déjà réduit, restaurer
        else if (order.status === 'LIVREE' || order.status === 'EXPRESS_LIVRE') {
          needsStockRestoration = true;
          stockField = order.deliveryType === 'EXPRESS' ? 'stockExpress' : 'stockActuel';
        }

        if (needsStockRestoration) {
          const currentStock = order.product[stockField];
          const newStock = currentStock + order.quantite;

          // Restaurer le stock
          await tx.product.update({
            where: { id: order.productId },
            data: { [stockField]: newStock }
          });

          // Créer un mouvement de stock pour la restauration
          await tx.stockMovement.create({
            data: {
              productId: order.productId,
              type: 'CORRECTION',
              quantite: order.quantite,
              stockAvant: currentStock,
              stockApres: newStock,
              effectuePar: req.user.id,
              motif: `Restauration ${stockField} suite à suppression de la commande ${order.orderReference} (${order.deliveryType || 'LOCALE'})`
            }
          });
        }
      }

      // Supprimer les mouvements de stock liés à cette commande
      await tx.stockMovement.deleteMany({
        where: { orderId: parseInt(id) }
      });

      // Supprimer l'historique des statuts
      await tx.statusHistory.deleteMany({
        where: { orderId: parseInt(id) }
      });

      // Supprimer la commande
      await tx.order.delete({
        where: { id: parseInt(id) }
      });
    });

    res.json({ message: 'Commande supprimée avec succès.' });
  } catch (error) {
    console.error('Erreur suppression commande:', error);
    res.status(500).json({ error: 'Erreur lors de la suppression de la commande.' });
  }
});

// POST /api/orders/:id/prioritize - Faire remonter une commande en haut de la liste (Admin/Gestionnaire)
router.post('/:id/prioritize', authorize('ADMIN', 'GESTIONNAIRE'), async (req, res) => {
  try {
    const { id } = req.params;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Vérifier que la commande est bien "À appeler"
    if (!['NOUVELLE', 'A_APPELER', 'INJOIGNABLE', 'RETOURNE'].includes(order.status)) {
      return res.status(400).json({ 
        error: 'Seules les commandes "À appeler" peuvent être priorisées.' 
      });
    }

    const newStatus = ['INJOIGNABLE', 'RETOURNE'].includes(order.status)
      ? 'A_APPELER'
      : order.status;

    // Mettre à jour renvoyeAAppelerAt pour faire remonter en haut
    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(id) },
      data: {
        renvoyeAAppelerAt: new Date(), // Date actuelle pour tri en haut
        status: newStatus
      }
    });

    // Créer un historique
    await prisma.statusHistory.create({
      data: {
        orderId: parseInt(id),
        oldStatus: order.status,
        newStatus: newStatus,
        changedBy: req.user.id,
        comment: `📌 Commande priorisée par ${req.user.prenom} ${req.user.nom} - Remontée en haut de la liste`
      }
    });

    res.json({ 
      order: updatedOrder,
      message: 'Commande priorisée avec succès. Elle apparaîtra en haut de la liste "À appeler".' 
    });
  } catch (error) {
    console.error('Erreur priorisation commande:', error);
    res.status(500).json({ error: 'Erreur lors de la priorisation de la commande.' });
  }
});

// POST /api/orders/:id/unprioritize - Retirer la priorité d'une commande (Admin/Gestionnaire)
router.post('/:id/unprioritize', authorize('ADMIN', 'GESTIONNAIRE'), async (req, res) => {
  try {
    const { id } = req.params;

    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) }
    });

    if (!order) {
      return res.status(404).json({ error: 'Commande non trouvée.' });
    }

    // Retirer la priorité
    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(id) },
      data: {
        renvoyeAAppelerAt: null // Retirer la date de priorisation
      }
    });

    res.json({ 
      order: updatedOrder,
      message: 'Priorité retirée avec succès.' 
    });
  } catch (error) {
    console.error('Erreur dé-priorisation commande:', error);
    res.status(500).json({ error: 'Erreur lors de la dé-priorisation de la commande.' });
  }
});

export default router;




