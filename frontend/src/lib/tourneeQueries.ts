import type { QueryClient } from '@tanstack/react-query';

// Un retrait et une nouvelle affectation peuvent modifier deux journées.
// Invalider toutes les dates de ces vues, y compris celles déjà consultées.
export function invalidateTournees(client: QueryClient, action: 'affectation' | 'remise' | 'retour') {
  const keys = new Set([
    'stock-tournees', 'stock-tournees-today', 'stock-tournee-detail', 'stock-unreturned-alerts',
    'stock-stats', 'stock-analysis-local', 'daily-point', 'delivery-lists',
    'livreur-deliveries', 'livreur-today-orders',
  ]);
  if (action === 'affectation') {
    for (const key of [
      'validated-orders', 'validated-orders-count', 'admin-orders', 'recent-orders',
      'gestionnaire-overview', 'overview-stats',
    ]) keys.add(key);
  } else if (action === 'retour') {
    for (const key of ['returned-orders', 'admin-orders', 'livreur-history']) keys.add(key);
  }
  return client.invalidateQueries({ predicate: query => keys.has(String(query.queryKey[0])) });
}
