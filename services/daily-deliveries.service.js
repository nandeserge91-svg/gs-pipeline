import { startOfAppDay, startOfNextAppDay } from '../utils/appDayBounds.js';

const driverFields = { select: { id: true, nom: true, prenom: true, role: true } };

function deliveryLine(order, warnings) {
  const ref = order.orderReference;
  function francs(value, label) {
    if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value))) {
      warnings.push(`${ref} — ${label} invalide, compté à zéro.`);
      return 0;
    }
    if (!Number.isInteger(value)) warnings.push(`${ref} — ${label} arrondi au franc.`);
    return Math.round(value);
  }
  // montant est déjà le total de la commande, y compris les éventuelles remises.
  const amount = francs(order.montant, 'montant');
  if (order.montant === 0) warnings.push(`${ref} — montant nul à vérifier.`);
  // Le parcours LOCAL ne saisit normalement pas d'avance. Ne jamais en déduire
  // une seconde à partir du solde, des notes ou d'un pourcentage théorique.
  const paid = francs(order.montantPaye ?? 0, 'acompte');
  const prepaid = Math.min(paid, amount);
  if (paid > amount) warnings.push(`${ref} — acompte supérieur au montant, déduction plafonnée.`);
  else if (paid) warnings.push(`${ref} — acompte local de ${paid} F déduit, à vérifier.`);
  if (order.montantRestant != null && Math.round(order.montantRestant) !== amount - prepaid) {
    warnings.push(`${ref} — solde enregistré incohérent avec le montant et l’acompte.`);
  }
  return { id: order.id, ref, product: order.produitNom, amount, prepaid };
}

function addHandover(stock, driver, end) {
  const { orders } = stock.deliveryList;
  const label = `Tournée ${stock.deliveryListId}`;
  const warn = message => driver.warnings.push(`${label} — ${message}`);
  if (!orders.length || orders.some(order => order.deliveryType !== 'LOCAL')) {
    // Lors d'une réaffectation, la tournée d'origine peut perdre ses commandes.
    // Garder la quantité du magasin visible sans la compter comme livraison locale.
    if (stock.colisRemis > 0) {
      driver.unmatched = (driver.unmatched || 0) + stock.colisRemis;
      const reason = orders.length ? 'types de livraison mélangés' : 'aucune commande rattachée';
      warn(`${stock.colisRemis} colis hors total, ${reason}.`);
    }
    return;
  }
  const given = stock.colisRemis;
  if (given !== orders.length) warn(`${given} colis confirmés pour ${orders.length} commandes rattachées.`);

  let delivered = 0;
  let receipts = 0;
  let declared = 0;
  let automaticClosure = false;
  for (const order of orders) {
    if (order.delivererId !== driver.id) {
      warn(`livreur différent pour la commande ${order.id}.`);
      continue;
    }
    if (order.status === 'LIVREE') {
      if (!order.deliveredAt) warn(`commande ${order.id} livrée sans date.`);
      else if (order.deliveredAt >= stock.colisRemisAt && order.deliveredAt < end) delivered++;
    }
    if (order.status === 'RETOURNE' && order.retourneAt >= stock.colisRemisAt && order.retourneAt < end) {
      declared++;
      // Le livreur peut déclarer RETOURNE lui-même. Seule la réception
      // physique enregistrée par le magasin vaut preuve d'un retour partiel.
      if (order.statusHistory.some(event =>
        event.changedBy !== driver.id && event.createdAt >= stock.colisRemisAt
      )) {
        receipts++;
        // /return-to-store réutilise le même instant pour le dernier colis et
        // la clôture automatique. Son total inclut aussi les simples déclarations.
        if (+order.retourneAt === +stock.colisRetourAt) automaticClosure = true;
      }
    }
  }

  // La confirmation manuelle porte le total, retours partiels compris.
  const closed = stock.colisRetourConfirme && stock.colisRetourAt >= stock.colisRemisAt && stock.colisRetourAt < end;
  const returned = closed && !automaticClosure ? stock.colisRetour : receipts;
  if (stock.colisRetourConfirme && !stock.colisRetourAt) warn('retour confirmé sans date.');
  if (stock.colisRetourAt && stock.colisRetourAt < stock.colisRemisAt) warn('retour antérieur à la remise.');
  if (declared > returned) warn('retour déclaré sans réception confirmée au magasin.');
  const open = given - delivered - returned;
  if (open < 0 || (closed && open !== 0)) warn('écart entre colis remis, livrés et retournés.');
  driver.given += given;
  driver.returned += returned;
  driver.open += Math.max(0, open);
}

// Deux horloges distinctes. Les colis restants concernent uniquement les remises
// du jour. Les encaissements comprennent aussi les tournées des jours précédents.
export async function loadDailyDrivers(tx, day) {
  const start = startOfAppDay(day);
  if (!start || start.toISOString().slice(0, 10) !== day) throw new RangeError('Jour invalide.');
  const period = { gte: start, lt: startOfNextAppDay(day) };
  const stocks = await tx.tourneeStock.findMany({
    where: { colisRemisConfirme: true, colisRemisAt: period },
    select: {
      deliveryListId: true, colisRemis: true, colisRemisAt: true,
      colisRetour: true, colisRetourConfirme: true, colisRetourAt: true,
      deliveryList: { select: {
        deliverer: driverFields,
        orders: { select: {
          id: true, deliveryType: true, delivererId: true, status: true,
          deliveredAt: true, retourneAt: true,
          statusHistory: {
            where: {
              newStatus: 'RETOURNE', createdAt: period,
              // Marqueur du traitement partiel /stock/orders/return-to-store.
              comment: 'Colis refusé/non livré réceptionné physiquement et retourné en magasin'
            },
            select: { changedBy: true, createdAt: true }
          }
        } }
      } }
    }
  });
  const orders = await tx.order.findMany({
    where: { deliveryType: 'LOCAL', status: 'LIVREE', deliveredAt: period },
    select: {
      id: true, orderReference: true, produitNom: true, montant: true,
      montantPaye: true, montantRestant: true, deliveredAt: true, deliverer: driverFields,
      deliveryList: { select: {
        deliverer: driverFields,
        tourneeStock: { select: { colisRemisConfirme: true, colisRemisAt: true, colisRemis: true } }
      } }
    }
  });

  const drivers = new Map();
  function driverFor(user) {
    if (user?.role !== 'LIVREUR') return null;
    if (!drivers.has(user.id)) drivers.set(user.id, {
      id: user.id, name: `${user.prenom} ${user.nom}`.trim(),
      given: 0, returned: 0, open: 0, deliveries: [], warnings: []
    });
    return drivers.get(user.id);
  }

  for (const stock of new Map(stocks.map(row => [row.deliveryListId, row])).values()) {
    const attached = stock.deliveryList.orders;
    if (!attached.length && !stock.colisRemis) continue;
    if (attached.length && !attached.some(o => o.deliveryType === 'LOCAL')) continue;
    const driver = driverFor(stock.deliveryList.deliverer);
    if (driver) addHandover(stock, driver, period.lt);
  }
  // Une seule ligne par commande. Aucun cumul avec les compteurs de tournée
  // ou l'historique des changements de statut.
  for (const order of new Map(orders.map(row => [row.id, row])).values()) {
    const driver = driverFor(order.deliverer);
    const assigned = order.deliveryList?.deliverer;
    if (!driver) {
      driverFor(assigned)?.warnings.push(`${order.orderReference} — livraison sans livreur identifié, montant exclu.`);
      continue;
    }
    const stock = order.deliveryList?.tourneeStock;
    if (!stock?.colisRemisConfirme || !stock.colisRemisAt || !stock.colisRemis) {
      driver.warnings.push(`${order.orderReference} — livraison sans remise confirmée.`);
    } else if (stock.colisRemisAt > order.deliveredAt) {
      driver.warnings.push(`${order.orderReference} — livraison antérieure à la remise.`);
    }
    if (assigned && assigned.id !== driver.id) {
      driver.warnings.push(`${order.orderReference} — livreur différent de celui de la tournée.`);
    }
    driver.deliveries.push(deliveryLine(order, driver.warnings));
  }

  return [...drivers.values()].sort((a, b) => a.id - b.id).map(driver => {
    driver.deliveries.sort((a, b) => a.id - b.id);
    driver.warnings.sort();
    return driver;
  });
}
