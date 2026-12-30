import { productLabel } from '@/utils/productOptions';
import { Calendar, Clock, Edit2, MapPin, MessageCircle, Package, Phone, Pin, Plus, StickyNote, Tag } from 'lucide-react';
import { formatCurrency, formatDateTime, getStatusLabel, isRetargetingOrder } from '@/utils/statusHelpers';
import type { Order } from '@/types';

export type CallOrder = Order & { renvoyeAAppelerAt?: string | null; rdvProgramme?: boolean };

type OrderActionsProps = {
  edit?: () => void;
  additional: () => void;
  disabled?: boolean;
};

export function OrderActions({ edit, additional, disabled }: OrderActionsProps) {
  return <div className="call-order-actions">
    {edit && <button type="button" onClick={edit} disabled={disabled} title="Modifier la commande">
      <Edit2 size={14} aria-hidden="true" />Modifier
    </button>}
    <button type="button" onClick={additional} disabled={disabled} title="Créer une autre commande pour ce client">
      <Plus size={16} aria-hidden="true" />Autre commande
    </button>
  </div>;
}

type CallCardProps = OrderActionsProps & {
  order: CallOrder;
  selected: boolean;
  toggle?: () => void;
  process: () => void;
  schedule: () => void;
};

export function CallCard({ order, selected, toggle, edit, additional, process, schedule }: CallCardProps) {
  const initials = order.clientNom?.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
  const location = [order.clientVille, order.clientCommune, order.clientAdresse].filter(Boolean).join(' · ');
  return (
    <article className="call-card" aria-label={order.clientNom + ' · ' + order.orderReference}
      data-selected={selected} data-payment-pending={order.enAttentePaiement}>
      <div className="call-tags">
        {toggle && <input type="checkbox" checked={selected} onChange={toggle}
          aria-label={'Sélectionner la commande ' + order.orderReference + ' de ' + order.clientNom} />}
        <span className={order.status === 'NOUVELLE' ? 'is-new' : 'is-call'}>{getStatusLabel(order.status)}</span>
        {order.renvoyeAAppelerAt && <span className="is-priority"><Pin size={12} />Prioritaire</span>}
        {order.sourcePage === 'WhatsApp' && <span className="is-wa"><MessageCircle size={12} />WhatsApp</span>}
        {order.enAttentePaiement && <span className="is-waiting"><Clock size={12} />Paiement en attente</span>}
        {isRetargetingOrder(order) && <span className="is-ret" title="Remise Retargeting automatique de 1 000 F"><Tag size={12} />RET −1 000 F</span>}
      </div>
      <div className="call-client">
        <span className="call-initials" aria-hidden="true">{initials || <Phone size={17} />}</span>
        <div>
          <h2 title={order.clientNom}>{order.clientNom || 'Client sans nom'}</h2>
          {location && <p title={location}><MapPin size={13} /><span>{location}</span></p>}
        </div>
      </div>
      <a className="call-tel" href={'tel:' + order.clientTelephone}>
        <Phone size={15} /><span>{order.clientTelephone}</span>
      </a>
      <div className="call-product">
        <Package size={16} />
        <span title={productLabel(order)}>{productLabel(order)}</span>
      </div>
      {order.noteGestionnaire && <div className="call-note" title={order.noteGestionnaire}>
        <StickyNote size={14} /><span>{order.noteGestionnaire}</span>
      </div>}
      <div className="call-price">
        <div>Qté <b>{order.quantite}</b></div>
        <strong>{formatCurrency(order.montant)}</strong>
      </div>
      <OrderActions edit={edit} additional={additional} />
      <div className="call-next">
        <button type="button" className="btn btn-primary" onClick={process}><Phone size={15} />Traiter</button>
        <button type="button" className="btn btn-secondary" onClick={schedule}><Calendar size={15} />RDV</button>
      </div>
      <footer><span title={order.orderReference}>{order.orderReference}</span>
        <time dateTime={order.createdAt}>{formatDateTime(order.createdAt)}</time>
      </footer>
    </article>
  );
}
