/** Colis encore rattachés à la tournée après les annulations et réaffectations. */
export function ordersPourComptageTournee(orders) {
  return orders.filter(order => !['VALIDEE', 'ANNULEE'].includes(order.status));
}

/** Compteurs de Gestion des tournées, appliqués à chaque liste avant regroupement. */
export function tourneeCounts(list) {
  const orders = ordersPourComptageTournee(list.orders);
  // Une remise absente ou à zéro reprend le nombre de commandes de la tournée.
  const given = Math.min(list.tourneeStock?.colisRemis || orders.length, orders.length);
  const delivered = orders.filter(order => order.status === 'LIVREE').length;
  const returned = orders.filter(order => order.status === 'RETOURNE').length;
  const remaining = list.tourneeStock?.colisRetourConfirme
    ? 0
    : Math.max(0, given - delivered - returned);
  return { orders, given, delivered, remaining };
}
