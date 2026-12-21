import { startOfAppDay, startOfNextAppDay } from '../utils/appDayBounds.js';
import { tourneeCounts } from './tournee-counts.service.js';

const driverFields = { select: { id: true, nom: true, prenom: true, role: true } };

export function deliveryLine(order, warnings) {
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
  return {
    id: order.id, ref, product: order.produitNom, amount, prepaid,
    deliveryDay: order.deliveredAt?.toISOString().slice(0, 10) ?? null,
    tourDay: order.deliveryList?.date?.toISOString().slice(0, 10) ?? null,
  };
}

function countTour(list, driver, { orders, given, delivered, remaining }) {
  driver.tour ??= { given: 0, delivered: 0, remaining: 0 };
  driver.tour.given += given;
  driver.tour.delivered += delivered;
  driver.tour.remaining += remaining;
  driver.given = driver.tour.given;
  driver.open = driver.tour.remaining;

  // Le suivi des retours physiques reste distinct du statut RETOURNE.
  const stock = list.tourneeStock;
  const warn = message => driver.warnings.push(`Tournée ${list.id} — ${message}`);
  if (!stock?.colisRemisConfirme) {
    if (given) warn(`${given} colis affectés sans remise confirmée par le stock.`);
    return;
  }
  // La remise initiale peut dépasser l'effectif actuel après un retrait.
  if (stock.colisRemis < orders.length) {
    warn(`${stock.colisRemis} colis confirmés pour ${orders.length} commandes rattachées.`);
  }
  let declared = 0, received = 0, automaticClosure = false;
  for (const order of orders) {
    if (order.delivererId !== driver.id && !(order.status === 'LIVREE' && order.deliveryType === 'LOCAL')) {
      warn(`livreur différent pour la commande ${order.id}.`);
    }
    if (order.status !== 'RETOURNE') continue;
    declared++;
    if (order.statusHistory.some(event =>
      event.changedBy !== driver.id && (!stock.colisRemisAt || event.createdAt >= stock.colisRemisAt)
    )) {
      received++;
      // Le dernier scan peut déclencher une clôture incluant des retours simplement déclarés.
      if (order.retourneAt && +order.retourneAt === +stock.colisRetourAt) automaticClosure = true;
    }
  }
  const manual = stock.colisRetourConfirme && stock.colisRetourAt && !automaticClosure &&
    (!stock.colisRemisAt || stock.colisRetourAt >= stock.colisRemisAt);
  const returned = manual ? stock.colisRetour : received;
  if (stock.colisRetourConfirme && !stock.colisRetourAt) warn('retour confirmé sans date.');
  if (stock.colisRetourAt && stock.colisRemisAt && stock.colisRetourAt < stock.colisRemisAt) warn('retour antérieur à la remise.');
  if (declared > returned) warn('retour déclaré sans réception confirmée au magasin.');
  if (given < delivered + returned || (stock.colisRetourConfirme && given !== delivered + returned)) {
    warn('écart entre colis remis, livrés et retournés.');
  }
  driver.returned += returned;
}

// Une livraison locale relève de sa tournée, même si elle a été validée
// plusieurs jours plus tard. La date de livraison reste informative.
export async function loadDailyDrivers(tx, day) {
  const start = startOfAppDay(day);
  if (!start || start.toISOString().slice(0, 10) !== day) throw new RangeError('Jour invalide.');
  const period = { gte: start, lt: startOfNextAppDay(day) };
  const lists = await tx.deliveryList.findMany({
    where: { date: period },
    select: {
      id: true, date: true, deliverer: driverFields,
      tourneeStock: { select: {
        colisRemisConfirme: true, colisRemis: true, colisRemisAt: true,
        colisRetour: true, colisRetourConfirme: true, colisRetourAt: true,
      } },
      orders: { select: {
        id: true, delivererId: true, deliveryType: true, status: true, deliveredAt: true, retourneAt: true,
        orderReference: true, produitNom: true, montant: true, montantPaye: true, montantRestant: true,
        statusHistory: {
          where: {
            newStatus: 'RETOURNE',
            comment: 'Colis refusé/non livré réceptionné physiquement et retourné en magasin',
          },
          select: { changedBy: true, createdAt: true }
        }
      } }
    }
  });
  const drivers = new Map();
  const counted = new Set();
  for (const list of new Map(lists.map(row => [row.id, row])).values()) {
    const user = list.deliverer;
    if (!user) continue;
    // Une commande n'appartient qu'à sa liste actuelle. La fiche de stock
    // d'une liste vidée ne crée ni ligne livreur ni alerte de remise.
    const counts = tourneeCounts(list);
    if (!counts.orders.length) continue;
    if (!drivers.has(user.id)) drivers.set(user.id, {
      id: user.id, name: `${user.prenom} ${user.nom}`.trim(),
      given: 0, returned: 0, open: 0, deliveries: [], warnings: []
    });
    const driver = drivers.get(user.id);
    countTour(list, driver, counts);
    const stock = list.tourneeStock;
    for (const order of counts.orders) {
      if (order.deliveryType !== 'LOCAL' || order.status !== 'LIVREE') continue;
      if (user.role !== 'LIVREUR' || order.delivererId !== driver.id) {
        driver.warnings.push(`${order.orderReference} — livreur absent ou incompatible avec la tournée, montant exclu.`);
        continue;
      }
      if (counted.has(order.id)) continue;
      counted.add(order.id);
      if (!order.deliveredAt) driver.warnings.push(`${order.orderReference} — commande livrée sans date de livraison.`);
      if (!stock?.colisRemisConfirme || !stock.colisRemisAt || !stock.colisRemis) {
        driver.warnings.push(`${order.orderReference} — livraison sans remise confirmée.`);
      } else if (order.deliveredAt && stock.colisRemisAt > order.deliveredAt) {
        driver.warnings.push(`${order.orderReference} — livraison antérieure à la remise.`);
      }
      driver.deliveries.push(deliveryLine({ ...order, deliveryList: list }, driver.warnings));
    }
  }

  return [...drivers.values()].sort((a, b) => a.id - b.id).map(driver => {
    driver.deliveries.sort((a, b) => a.id - b.id);
    driver.warnings.sort();
    return driver;
  });
}
