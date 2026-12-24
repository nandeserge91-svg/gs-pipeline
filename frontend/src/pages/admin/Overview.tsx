import { productLabel } from '@/utils/productOptions';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight, CalendarDays, BarChart3, Download, Headphones,
  PackageCheck, PackagePlus, ShoppingBag, Truck, UserRoundPlus, Users, Wallet,
} from 'lucide-react';
import { statsApi, ordersApi, usersApi } from '@/lib/api';
import type { Order, User } from '@/types';
import { formatCurrency, getStatusLabel } from '@/utils/statusHelpers';
import './Overview.css';

const periods = [
  ['today', 'Aujourd’hui'], ['week', 'Depuis 7 j.'], ['month', 'Depuis 1 mois'], ['all', 'Tout'],
] as const;
type Period = typeof periods[number][0];
type Ranking = 'products' | 'cities';
type RankedItem = { produitNom?: string; clientVille?: string; _count: number };

const roles = [
  ['APPELANT', 'Appelants', Headphones],
  ['LIVREUR', 'Livreurs', Truck],
  ['GESTIONNAIRE', 'Gestionnaires', Users],
] as const;

const actions = [
  ['/admin/users', 'Créer un compte', UserRoundPlus],
  ['/admin/database', 'Exporter les données clients', Download],
  ['/admin/stats', 'Rapports détaillés', BarChart3],
] as const;

const number = new Intl.NumberFormat('fr-FR');
const dates = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Abidjan',
});

function getDateRange(period: Period) {
  const end = new Date();
  const start = new Date(end);
  switch (period) {
    case 'today': start.setHours(0, 0, 0, 0); break;
    case 'week': start.setDate(start.getDate() - 7); break;
    case 'month': start.setMonth(start.getMonth() - 1); break;
    case 'all': return {};
  }
  return { startDate: start.toISOString().split('T')[0], endDate: end.toISOString().split('T')[0] };
}

function DeliveryRanking({ products, cities, loading, error }: {
  products: RankedItem[]; cities: RankedItem[]; loading: boolean; error: boolean;
}) {
  const [ranking, setRanking] = useState<Ranking>('products');
  const items = (ranking === 'products' ? products : cities).slice(0, 5);
  const maximum = Math.max(1, ...items.map(item => item._count));
  return (
    <section className="ag-ov-panel ag-ov-ranking">
      <header>
        <h2>Commandes livrées</h2>
        <div className="ag-ov-tabs" role="group" aria-label="Classer les livraisons par">
          <button type="button" aria-pressed={ranking === 'products'} onClick={() => setRanking('products')}>Produits</button>
          <button type="button" aria-pressed={ranking === 'cities'} onClick={() => setRanking('cities')}>Villes</button>
        </div>
      </header>
      {items.length ? (
        <ol className="ag-ov-bars">
          {items.map(({ produitNom, clientVille, _count }, index) => {
            const name = (ranking === 'products' ? produitNom : clientVille) || 'Non renseigné';
            return (
              <li key={name + index}>
                <span title={name}>{name}</span>
                <div aria-hidden="true"><i style={{ width: (_count / maximum) * 100 + '%' }} /></div>
                <strong>{number.format(_count)}</strong>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="ag-ov-empty">{loading ? 'Chargement…' : error ? 'Classement indisponible' : 'Aucune livraison sur cette période'}</p>
      )}
    </section>
  );
}

function RecentOrders({ orders, loading, error }: { orders: Order[]; loading: boolean; error: boolean }) {
  return (
    <section className="ag-ov-panel ag-ov-orders">
      <header>
        <h2>Commandes récentes</h2>
        <Link to="/admin/orders">Voir tout <ArrowUpRight size={16} aria-hidden="true" /></Link>
      </header>
      {orders.length ? (
        <table aria-label="Les cinq dernières commandes, toutes périodes confondues">
          <thead>
            <tr><th>Client et ville</th><th>Produit et référence</th><th>Montant</th><th>Statut</th></tr>
          </thead>
          <tbody>
            {orders.slice(0, 5).map(order => (
              <tr key={order.id}>
                <td><strong>{order.clientNom}</strong><small>{order.clientVille}</small></td>
                <td>{productLabel(order)}<small title={order.orderReference}>{order.orderReference}</small></td>
                <td><strong>{formatCurrency(order.montant)}</strong></td>
                <td><span className="ag-ov-status" data-status={order.status}>{getStatusLabel(order.status)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="ag-ov-empty">{loading ? 'Chargement…' : error ? 'Commandes indisponibles' : 'Aucune commande récente'}</p>
      )}
    </section>
  );
}

export default function Overview() {
  const [period, setPeriod] = useState<Period>('month');
  const range = getDateRange(period);
  const { data: statsData, isPending, isError } = useQuery({
    queryKey: ['overview-stats', period],
    queryFn: () => statsApi.getOverview(range),
    staleTime: 2 * 60 * 1000,
  });
  const recent = useQuery({
    queryKey: ['recent-orders'],
    queryFn: () => ordersApi.getAll({ page: 1, limit: 5 }),
    staleTime: 60 * 1000,
  });
  const team = useQuery({
    queryKey: ['users-count'],
    queryFn: () => usersApi.getAll(),
    staleTime: 5 * 60 * 1000,
  });

  const stats = statsData?.overview;
  const users: User[] | undefined = team.data?.users;
  const count = (value?: number) => value == null ? '—' : number.format(value);
  const revenue = stats ? number.format(stats.totalRevenue) : '—';
  const rate = Number(stats?.conversionRate ?? 0);
  const metrics = [
    ['Commandes', stats?.totalOrders, ShoppingBag, 'lilac'],
    ['Livrées', stats?.deliveredOrders, PackageCheck, 'mint'],
    ['Nouvelles', stats?.newOrders, PackagePlus, 'sky'],
  ] as const;
  return (
    <div className="ag-overview">
      <div className="ag-ov-heading">
        <div>
          <h1>Vue d’ensemble</h1>
          <p>
            <CalendarDays size={15} aria-hidden="true" />
            {range.startDate && range.endDate
              ? (range.startDate === range.endDate ? '' : dates.format(new Date(range.startDate)) + ' – ') + dates.format(new Date(range.endDate))
              : 'Depuis le début de l’activité'}
          </p>
        </div>
        <div className="ag-ov-tabs" role="group" aria-label="Période des indicateurs">
          {periods.map(([key, label]) => (
            <button key={key} type="button" onClick={() => setPeriod(key)} aria-pressed={period === key}>{label}</button>
          ))}
        </div>
      </div>

      {isError && <p role="alert">Les statistiques de cette période sont indisponibles.</p>}
      <div className="ag-ov-grid">
        <div className="ag-ov-metrics" aria-busy={isPending}>
          {metrics.map(([label, value, Icon, color]) => (
            <div key={label} className="ag-ov-tile" style={{ backgroundColor: 'var(--ag-' + color + ')' }}>
              <h2><span><Icon size={19} aria-hidden="true" /></span>{label}</h2>
              <strong>{count(value)}</strong>
            </div>
          ))}
        </div>
        <div className="ag-ov-tile ag-ov-revenue">
          <svg className="ag-ov-waves" aria-hidden="true" viewBox="0 0 170 170" fill="none">
            {Array.from({ length: 18 }, (_, i) => (
              <path key={i} d="M 8 182 C 26 103, 115 162, 116 76 S 171 13, 196 -12" transform={'translate(' + (i * 4) + ' ' + (i * 2) + ')'} />
            ))}
          </svg>
          <h2><span><Wallet size={19} aria-hidden="true" /></span>Chiffre d’affaires</h2>
          <strong className={revenue.length > 11 ? 'ag-ov-large' : undefined}>
            {revenue} {stats && <small>FCFA</small>}
          </strong>
        </div>

        <DeliveryRanking products={statsData?.topProducts ?? []} cities={statsData?.topCities ?? []} loading={isPending} error={isError} />
        <section className="ag-ov-panel ag-ov-conversion">
          <h2>Taux de conversion</h2>
          <div className="ag-ov-gauge">
            <svg viewBox="0 0 200 105" fill="none" aria-hidden="true">
              <path d="M 10 95 A 90 85 0 0 1 190 95" stroke="#edf1f1" />
              {rate > 0 && <path d="M 10 95 A 90 85 0 0 1 190 95" stroke="var(--ag-teal)" pathLength="100" strokeDasharray={rate + ' 100'} />}
            </svg>
            <strong>{stats ? number.format(rate) + ' %' : '—'}</strong>
            <span>Livrées sur le total</span>
          </div>
          <dl>
            <div><dt>Validées</dt><dd>{count(stats?.validatedOrders)}</dd></div>
            <div><dt>Annulées ou refusées</dt><dd>{count(stats?.cancelledOrders)}</dd></div>
          </dl>
        </section>

        <RecentOrders orders={recent.data?.orders ?? []} loading={recent.isPending} error={recent.isError} />
        <div className="ag-ov-extras">
          <section className="ag-ov-panel">
            <h2>Équipe active</h2>
            <dl>
              {roles.map(([key, label, Icon]) => (
                <div key={key}>
                  <dt><Icon size={17} aria-hidden="true" />{label}</dt>
                  <dd>{count(users?.filter(user => user.role === key && user.actif).length)}</dd>
                </div>
              ))}
            </dl>
            {team.isError && <p role="alert">Effectif indisponible</p>}
          </section>
          <nav className="ag-ov-panel" aria-label="Actions rapides">
            <h2>Actions rapides</h2>
            {actions.map(([to, label, Icon]) => (
              <Link key={to} to={to}>
                <Icon size={17} aria-hidden="true" />{label}<ArrowUpRight size={15} aria-hidden="true" />
              </Link>
            ))}
          </nav>
        </div>
      </div>
    </div>
  );
}

