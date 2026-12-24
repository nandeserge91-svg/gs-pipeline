import { productWithQuantity } from '@/utils/productOptions';
import { useMemo, useState, useEffect, useRef, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Phone, Search, RefreshCw, Truck, Zap, Clock, Calendar, Trash2, ArrowUpCircle, ArrowDownCircle, Plus,
  Pin, PackagePlus, Package, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, PhoneOff, CheckCircle, X, StickyNote,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { ordersApi, rdvApi } from '@/lib/api';
import { formatCurrency } from '@/utils/statusHelpers';
import { CallCard, type CallOrder as Order } from './CallCard';
import './CallQueue.css';
import ExpeditionModal from '@/components/modals/ExpeditionModal';
import ExpressModal from '@/components/modals/ExpressModal';
import CreateOrderModal from '@/components/modals/CreateOrderModal';
import { ArticleQuantities } from '@/components/ArticleQuantities';
import ApercuMontantQuantite from '@/components/ApercuMontantQuantite';
import { useAuthStore } from '@/store/authStore';

// 🚀 PAGINATION SERVEUR
const ITEMS_PER_PAGE = 150; // Charge 150 commandes par requête serveur

// Le compteur se rafraîchit sans redessiner les 150 fiches à chaque seconde.
function LastRefresh({ fetching, updated }: { fetching: boolean; updated: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - updated) / 1000));
  return <span className="call-updated">
    {fetching || !updated ? 'Actualisation…' : 'Actualisé il y a ' + seconds + ' s'}
  </span>;
}

function CallDialog({ title, icon, close, busy, children }: {
  title: string; icon: ReactNode; close: () => void; busy: boolean; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLInputElement>('input')?.focus();
    return () => element.close();
  }, []);
  return (
    <dialog ref={dialog} className="call-modal" aria-label={title}
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
      <header><span>{icon}</span><h2>{title}</h2>
        <button type="button" onClick={close} disabled={busy} aria-label="Fermer la fenêtre"><X size={19} /></button>
      </header>
      <div className="call-modal-body">{children}</div>
    </dialog>
  );
}

export default function Orders() {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [note, setNote] = useState('');
  const [showExpeditionModal, setShowExpeditionModal] = useState(false);
  const [showExpressModal, setShowExpressModal] = useState(false);
  const [showCreateOrderModal, setShowCreateOrderModal] = useState(false);
  const [showRdvModal, setShowRdvModal] = useState(false);
  const [rdvDate, setRdvDate] = useState('');
  const [rdvNote, setRdvNote] = useState('');
  const [showQuantiteModal, setShowQuantiteModal] = useState(false);
  const [newQuantite, setNewQuantite] = useState(1);
  const [quantities, setQuantities] = useState<number[]>([]);
  const unchanged = selectedOrder?.articles?.length
    ? quantities.some(n => n < 1 || !Number.isInteger(n)) || quantities.every((n, i) => n === selectedOrder.articles?.[i].quantite)
    : newQuantite === selectedOrder?.quantite;
  const [selectedOrderIds, setSelectedOrderIds] = useState<number[]>([]);
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState(false);
  const [currentPage, setCurrentPage] = useState(1); // 🆕 Pagination
  const queryClient = useQueryClient();
  const { user } = useAuthStore();

  // Vérifier si l'utilisateur peut modifier la quantité (Admin ou Gestionnaire)
  const canEditQuantite = user?.role === 'ADMIN' || user?.role === 'GESTIONNAIRE';
  
  // Vérifier si l'utilisateur peut supprimer des commandes (Admin uniquement)
  const canDeleteOrders = user?.role === 'ADMIN';

  // Vérifier si l'utilisateur peut prioriser des commandes (Admin ou Gestionnaire)
  const canPrioritize = user?.role === 'ADMIN' || user?.role === 'GESTIONNAIRE';

  const { data: ordersData, isLoading, isFetching, isError, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['appelant-orders', currentPage, searchTerm, statusFilter],
    queryFn: () =>
      ordersApi.getAll({
        page: currentPage,
        limit: ITEMS_PER_PAGE,
        lightweight: true,
        toCallOnly: true,
        search: searchTerm || undefined,
        status: statusFilter || undefined
      }),
    staleTime: 60000, // 🚀 OPTIMISATION : Considérer les données fraîches pendant 1 minute
    gcTime: 300000, // 🚀 OPTIMISATION : Garder en cache 5 minutes (anciennement cacheTime)
    refetchInterval: 60000, // 🚀 OPTIMISATION : Refetch toutes les 60s au lieu de 30s
    refetchIntervalInBackground: true, // Continue même si l'onglet n'est pas actif
  });

  const previousCount = useRef<number | null>(null);

  const updateStatusMutation = useMutation({
    mutationFn: ({ id, status, note }: { id: number; status: string; note?: string }) =>
      ordersApi.updateStatus(id, status, note),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      queryClient.invalidateQueries({ queryKey: ['appelant-my-stats'] });
      queryClient.invalidateQueries({ queryKey: ['caller-stats'] }); // ✅ AJOUTÉ : Invalider aussi les stats de Performance des Appelants
      setSelectedOrder(null);
      setNote('');
      toast.success('Commande mise à jour avec succès');
    },
    onError: (error: any) => {
      toast.error(error.response?.data?.error || 'Erreur lors de la mise à jour');
    },
  });

  const attentePaiementMutation = useMutation({
    mutationFn: ({ id, note }: { id: number; note?: string }) =>
      ordersApi.marquerAttentePaiement(id, note),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      queryClient.invalidateQueries({ queryKey: ['appelant-my-stats'] });
      queryClient.invalidateQueries({ queryKey: ['caller-stats'] }); // ✅ AJOUTÉ : Invalider aussi les stats de Performance des Appelants
      setSelectedOrder(null);
      setNote('');
      toast.success('✅ Commande marquée en attente de paiement');
    },
    onError: (error: any) => {
      toast.error(error.response?.data?.error || 'Erreur lors de la mise en attente');
    },
  });

  const programmerRdvMutation = useMutation({
    mutationFn: ({ id, rdvDate, rdvNote }: { id: number; rdvDate: string; rdvNote?: string }) =>
      rdvApi.programmer(id, rdvDate, rdvNote),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      queryClient.invalidateQueries({ queryKey: ['rdv'] });
      setShowRdvModal(false);
      setSelectedOrder(null);
      setRdvDate('');
      setRdvNote('');
      toast.success('✅ RDV programmé avec succès');
    },
    onError: (error: any) => {
      toast.error(error.response?.data?.error || 'Erreur lors de la programmation du RDV');
    },
  });

  const updateQuantiteMutation = useMutation({
    mutationFn: ({ orderId, quantite }: { orderId: number; quantite: number }) => 
      ordersApi.updateQuantite(orderId, quantite, quantities.length ? quantities : undefined),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      setShowQuantiteModal(false);
      setSelectedOrder(null);
      toast.success('✅ Quantité modifiée avec succès');
    },
    onError: (error: any) => {
      toast.error(error.response?.data?.error || 'Erreur lors de la modification');
    },
  });

  const deleteOrdersMutation = useMutation({
    mutationFn: (orderIds: number[]) => ordersApi.deleteMultiple(orderIds),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      setSelectedOrderIds([]);
      setShowDeleteConfirmModal(false);
      toast.success(`✅ ${data.deletedCount} commande(s) supprimée(s) avec succès`);
    },
    onError: (error: any) => {
      toast.error(error.response?.data?.error || 'Erreur lors de la suppression');
    },
  });

  const handleUpdateStatus = (status: string) => {
    if (!selectedOrder) return;
    updateStatusMutation.mutate({
      id: selectedOrder.id,
      status,
      note: note || undefined,
    });
  };

  const handleAttentePaiement = () => {
    if (!selectedOrder) return;
    attentePaiementMutation.mutate({
      id: selectedOrder.id,
      note: note || undefined,
    });
  };

  const handleProgrammerRdv = (order: Order) => {
    setSelectedOrder(order);
    // Définir la date/heure par défaut à demain à 9h
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    setRdvDate(tomorrow.toISOString().slice(0, 16));
    setRdvNote('');
    setShowRdvModal(true);
  };

  const confirmRdv = () => {
    if (!selectedOrder || !rdvDate) {
      toast.error('Veuillez sélectionner une date et heure pour le RDV');
      return;
    }
    programmerRdvMutation.mutate({
      id: selectedOrder.id,
      rdvDate,
      rdvNote: rdvNote || undefined,
    });
  };

  const handleEditQuantite = (order: Order) => {
    setSelectedOrder(order);
    setNewQuantite(order.quantite);
    setQuantities(order.articles?.map(line => line.quantite) || []);
    setShowQuantiteModal(true);
  };

  const handleUpdateQuantite = () => {
    if (!selectedOrder) return;
    if (newQuantite < 1) {
      toast.error('La quantité doit être au minimum 1');
      return;
    }
    updateQuantiteMutation.mutate({
      orderId: selectedOrder.id,
      quantite: quantities.length ? quantities.reduce((sum, n) => sum + n, 0) : newQuantite,
    });
  };

  const handleToggleOrder = (orderId: number) => {
    setSelectedOrderIds(prev => 
      prev.includes(orderId) 
        ? prev.filter(id => id !== orderId)
        : [...prev, orderId]
    );
  };

  const orders = useMemo<Order[]>(() => {
    const rawOrders = (ordersData?.orders || []) as Order[];

    // Garde-fou métier: la page "À appeler" ne doit montrer
    // que les commandes réellement à traiter côté appelant.
    return rawOrders.filter((order) => {
      const isToCall = order.status === 'NOUVELLE' || order.status === 'A_APPELER';
      const hasRdv = order.rdvProgramme;
      return isToCall && !hasRdv;
    });
  }, [ordersData?.orders]);

  const pagination = ordersData?.pagination;
  const totalOrders = pagination?.total || 0;
  const totalPages = pagination?.totalPages || 1;
  const startIndex = totalOrders === 0 ? 0 : (currentPage - 1) * ITEMS_PER_PAGE;
  const endIndex = Math.min(startIndex + orders.length, totalOrders);

  const handleToggleAll = () => {
    if (orders.every(order => selectedOrderIds.includes(order.id))) {
      setSelectedOrderIds([]);
    } else {
      setSelectedOrderIds(orders.map((o: Order) => o.id));
    }
  };

  const handleDeleteSelected = () => {
    if (selectedOrderIds.length === 0) {
      toast.error('Aucune commande sélectionnée');
      return;
    }
    setShowDeleteConfirmModal(true);
  };

  const confirmDelete = () => {
    deleteOrdersMutation.mutate(selectedOrderIds);
  };

  const handlePrioritizeSelected = async () => {
    if (selectedOrderIds.length === 0) {
      toast.error('Aucune commande sélectionnée');
      return;
    }
    
    try {
      // Prioriser toutes les commandes sélectionnées en parallèle
      await Promise.all(
        selectedOrderIds.map(orderId => ordersApi.prioritize(orderId))
      );
      
      // Les commandes remontées passent en tête de liste: revenir page 1 pour les afficher tout de suite.
      setCurrentPage(1);
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      setSelectedOrderIds([]);
      toast.success(`✅ ${selectedOrderIds.length} commande(s) remontée(s) en haut`);
    } catch (error: any) {
      toast.error(error.response?.data?.error || 'Erreur lors de la priorisation');
    }
  };

  const handleUnprioritizeSelected = async () => {
    if (selectedOrderIds.length === 0) {
      toast.error('Aucune commande sélectionnée');
      return;
    }
    
    try {
      // Retirer la priorité de toutes les commandes sélectionnées
      await Promise.all(
        selectedOrderIds.map(orderId => ordersApi.unprioritize(orderId))
      );
      
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      setSelectedOrderIds([]);
      toast.success(`✅ Priorité retirée pour ${selectedOrderIds.length} commande(s)`);
    } catch (error: any) {
      toast.error(error.response?.data?.error || 'Erreur lors de la dépriorisation');
    }
  };

  // Réinitialiser la page à 1 quand les filtres changent
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter]);

  // Une recherche, un changement de page ou de filtre définit une nouvelle base de comparaison.
  useEffect(() => {
    previousCount.current = null;
  }, [searchTerm, statusFilter, currentPage]);

  useEffect(() => {
    if (!pagination) return;
    const before = previousCount.current;
    previousCount.current = totalOrders;
    if (before !== null && totalOrders > before) {
      const count = totalOrders - before;
      toast.success(count === 1 ? '1 nouvelle commande' : count + ' nouvelles commandes', { duration: 5000 });
    }
  }, [pagination, totalOrders, searchTerm, statusFilter, currentPage]);

  const canSelect = canPrioritize || canDeleteOrders;
  const hiddenSelection = selectedOrderIds.filter(id => !orders.some(o => o.id === id)).length;
  const metrics = [
    ['Nouvelles', orders.filter(order => order.status === 'NOUVELLE').length, PackagePlus],
    ['À appeler', orders.filter(order => order.status === 'A_APPELER').length, Phone],
    ['Prioritaires', orders.filter(order => order.renvoyeAAppelerAt).length, Pin],
    ['Paiement en attente', orders.filter(order => order.enAttentePaiement).length, Clock],
  ] as const;
  const closeTreatment = () => {
    setSelectedOrder(null);
    setNote('');
  };
  const closeAppointment = () => {
    setShowRdvModal(false);
    setRdvDate('');
    setRdvNote('');
    setSelectedOrder(null);
  };
  const closeQuantity = () => {
    setShowQuantiteModal(false);
    setSelectedOrder(null);
  };
  const changePage = (page: number) => {
    setCurrentPage(page);
    window.scrollTo(0, 0);
  };
  const processing = updateStatusMutation.isPending || attentePaiementMutation.isPending;
  return (
    <div className="ag-calls">
      <header className="call-heading">
        <div>
          <h1>À appeler</h1>
          <p>{ordersData
            ? <>{totalOrders.toLocaleString('fr-FR')} commande{totalOrders > 1 && 's'}{totalPages > 1 && ' · Indicateurs de la page ' + currentPage + ' sur ' + totalPages}</>
            : isError ? 'Actualisation impossible' : 'Chargement des commandes…'}</p>
        </div>
        <div className="call-heading-actions">
          {isError ? <span className="call-updated">Actualisation impossible</span> : <LastRefresh fetching={isFetching} updated={dataUpdatedAt} />}
          <button type="button" className="btn btn-secondary call-refresh" title="Actualiser" aria-label="Actualiser"
            onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw size={17} className={isFetching ? 'animate-spin' : ''} />
          </button>
          <button type="button" className="btn btn-accent" onClick={() => setShowCreateOrderModal(true)}>
            <Plus size={18} />Nouvelle commande
          </button>
        </div>
      </header>

      <section className="call-metrics" aria-label="Indicateurs des commandes de cette page">
        {metrics.map(([label, count, Icon]) => (
          <div key={label}>
            <span><Icon size={16} />{label}</span>
            <strong>{ordersData ? count : '—'}</strong>
          </div>
        ))}
      </section>

      <section aria-label="Recherche et filtres" className="call-filters">
        <div className="call-toolbar">
          <label className="call-search">
            <Search size={17} />
            <input type="search" value={searchTerm} onChange={e => setSearchTerm(e.target.value)}
              aria-label="Rechercher une commande" placeholder="Nom, téléphone ou référence" />
          </label>
          <div className="call-switch" role="group" aria-label="Statut des commandes">
            {([['', 'Toutes'], ['NOUVELLE', 'Nouvelles'], ['A_APPELER', 'À appeler']] as const).map(([value, label]) =>
              <button key={value} type="button" aria-pressed={statusFilter === value}
                onClick={() => setStatusFilter(value)}>{label}</button>
            )}
          </div>
          {canSelect && orders.length > 0 && <label className="call-select-all">
            <input type="checkbox" checked={orders.every(order => selectedOrderIds.includes(order.id))}
              onChange={handleToggleAll} />Toute la page
          </label>}
        </div>
        {canSelect && selectedOrderIds.length > 0 && <div className="call-bulk">
          <strong>{selectedOrderIds.length} sélectionnée{selectedOrderIds.length > 1 && 's'}
            {hiddenSelection > 0 && ' · ' + hiddenSelection + ' hors page'}</strong>
          <button type="button" className="call-unselect" onClick={() => setSelectedOrderIds([])}>Désélectionner</button>
          {canPrioritize && <>
            <button type="button" onClick={handlePrioritizeSelected}><ArrowUpCircle size={16} />Remonter</button>
            <button type="button" onClick={handleUnprioritizeSelected}><ArrowDownCircle size={16} />Retirer la priorité</button>
          </>}
          {canDeleteOrders && <button type="button" className="call-remove" onClick={handleDeleteSelected}
            disabled={deleteOrdersMutation.isPending}><Trash2 size={15} />Supprimer</button>}
        </div>}
      </section>

      {isLoading ? (
        <div className="call-empty" role="status"><RefreshCw className="animate-spin" size={22} />Chargement des commandes…</div>
      ) : isError && !ordersData ? (
        <div className="call-empty" role="alert">Impossible de charger les commandes.
          <button className="btn btn-secondary" onClick={() => refetch()}>Réessayer</button>
        </div>
      ) : orders.length === 0 ? (
        <div className="call-empty" role="status">
          <Phone size={24} />
          <strong>{searchTerm || statusFilter ? 'Aucune commande trouvée' : 'Aucune commande à appeler'}</strong>
          {(searchTerm || statusFilter) && <button type="button" className="btn btn-secondary"
            onClick={() => { setSearchTerm(''); setStatusFilter(''); }}>Effacer les filtres</button>}
        </div>
      ) : (
        <section className="call-grid" aria-label="Commandes à traiter">
          {orders.map(order =>
            <CallCard key={order.id} order={order} selected={selectedOrderIds.includes(order.id)}
              toggle={canSelect ? () => handleToggleOrder(order.id) : undefined}
              edit={canEditQuantite ? () => handleEditQuantite(order) : undefined}
              process={() => setSelectedOrder(order)} schedule={() => handleProgrammerRdv(order)} />
          )}
        </section>
      )}

      {totalOrders > 0 && <nav className="call-paging" aria-label="Pagination des commandes">
        <span>{startIndex + 1} à {endIndex} sur {totalOrders}</span>
        <div>
          <button onClick={() => changePage(1)} disabled={currentPage === 1} aria-label="Première page"><ChevronsLeft size={17} /></button>
          <button onClick={() => changePage(currentPage - 1)} disabled={currentPage === 1} aria-label="Page précédente"><ChevronLeft size={17} /></button>
          <strong>Page {currentPage} sur {totalPages}</strong>
          <button onClick={() => changePage(currentPage + 1)} disabled={currentPage >= totalPages} aria-label="Page suivante"><ChevronRight size={17} /></button>
          <button onClick={() => changePage(totalPages)} disabled={currentPage >= totalPages} aria-label="Dernière page"><ChevronsRight size={17} /></button>
        </div>
      </nav>}

      {selectedOrder && !showRdvModal && !showQuantiteModal && !showExpeditionModal && !showExpressModal && (
        <CallDialog title="Traiter l’appel" icon={<Phone size={19} />} close={closeTreatment} busy={processing}>
          <div className="call-overview">
            <h3>{selectedOrder.clientNom}</h3>
            <p>{[selectedOrder.clientVille, selectedOrder.clientAdresse].filter(Boolean).join(' · ')}</p>
            <a href={'tel:' + selectedOrder.clientTelephone}>{selectedOrder.clientTelephone}</a>
            <div><span>{productWithQuantity(selectedOrder)}</span><strong>{formatCurrency(selectedOrder.montant)}</strong></div>
            {selectedOrder.noteGestionnaire && <p className="call-note"><StickyNote size={15} />{selectedOrder.noteGestionnaire}</p>}
          </div>
          <label className="call-field">Note facultative
            <textarea value={note} onChange={event => setNote(event.target.value)} className="input" rows={2}
              placeholder="Ajouter une note…" />
          </label>
          <div className="call-decisions">
            <button className="btn btn-primary" onClick={() => handleUpdateStatus('VALIDEE')} disabled={processing}>
              <CheckCircle size={17} />Valider la commande locale
            </button>
            <h3>Pour les villes éloignées</h3>
            <button className="btn call-ship" onClick={() => setShowExpeditionModal(true)} disabled={processing}>
              <Truck size={17} />Expédition · Paiement à 100 %
            </button>
            <button className="btn call-hold" onClick={handleAttentePaiement} disabled={processing}>
              <Clock size={17} />Expédition · En attente de paiement
            </button>
            <button className="btn call-express" onClick={() => setShowExpressModal(true)} disabled={processing}>
              <Zap size={17} />Express · Paiement de 10 %
            </button>
            <div className="call-alt">
              <button className="btn btn-secondary" onClick={() => handleUpdateStatus('INJOIGNABLE')} disabled={processing}>
                <PhoneOff size={16} />Client injoignable
              </button>
              <button className="btn call-remove" onClick={() => handleUpdateStatus('ANNULEE')} disabled={processing}>
                <X size={16} />Commande annulée
              </button>
            </div>
            <button type="button" className="btn btn-secondary" onClick={closeTreatment} disabled={processing}>Fermer</button>
          </div>
        </CallDialog>
      )}

      {showExpeditionModal && selectedOrder && (
        <ExpeditionModal order={selectedOrder} onClose={() => { setShowExpeditionModal(false); closeTreatment(); }} />
      )}

      {showExpressModal && selectedOrder && (
        <ExpressModal order={selectedOrder} onClose={() => { setShowExpressModal(false); closeTreatment(); }} />
      )}

      {showRdvModal && selectedOrder && (
        <CallDialog title="Programmer un RDV" icon={<Calendar size={19} />} close={closeAppointment} busy={programmerRdvMutation.isPending}>
          <div className="call-overview">
            <h3>{selectedOrder.clientNom}</h3>
            <p>{selectedOrder.clientTelephone} · {selectedOrder.clientVille}</p>
          </div>
          <label className="call-field">Date et heure du RDV
            <input type="datetime-local" value={rdvDate} onChange={e => setRdvDate(e.target.value)}
              className="input" required min={new Date().toISOString().slice(0, 16)} />
          </label>
          <label className="call-field">Motif du rendez-vous
            <textarea value={rdvNote} onChange={e => setRdvNote(e.target.value)} className="input" rows={3}
              placeholder="Client occupé, en voyage, souhaite être rappelé…" />
          </label>
          <p className="call-hint">La commande quittera « À appeler » et apparaîtra dans « RDV Programmés ».</p>
          <div className="call-modal-actions">
            <button type="button" className="btn btn-secondary" onClick={closeAppointment} disabled={programmerRdvMutation.isPending}>Annuler</button>
            <button className="btn btn-primary" onClick={confirmRdv} disabled={!rdvDate || programmerRdvMutation.isPending}>
              {programmerRdvMutation.isPending ? 'Programmation…' : 'Programmer le RDV'}
            </button>
          </div>
        </CallDialog>
      )}

      {showQuantiteModal && selectedOrder && (
        <CallDialog title="Modifier la quantité" icon={<Package size={19} />} close={closeQuantity} busy={updateQuantiteMutation.isPending}>
          <div className="call-overview">
            <h3>{selectedOrder.clientNom}</h3>
            <p>{selectedOrder.orderReference}</p>
            <div><span>{productWithQuantity(selectedOrder)}</span><strong>{formatCurrency(selectedOrder.montant)}</strong></div>
          </div>
          {selectedOrder.articles?.length ? <ArticleQuantities order={selectedOrder} quantities={quantities} onChange={setQuantities}/> : <>
          <label className="call-field">Nouvelle quantité
            <input type="number" min="1" value={newQuantite} required
              onChange={e => setNewQuantite(parseInt(e.target.value) || 1)} className="input" />
          </label>
          <ApercuMontantQuantite order={selectedOrder} quantite={newQuantite} />
          </>}
          <div className="call-modal-actions">
            <button type="button" onClick={closeQuantity} className="btn btn-secondary" disabled={updateQuantiteMutation.isPending}>Annuler</button>
            <button onClick={handleUpdateQuantite} disabled={unchanged || updateQuantiteMutation.isPending}
              className="btn btn-primary">{updateQuantiteMutation.isPending ? 'Modification…' : 'Confirmer'}</button>
          </div>
        </CallDialog>
      )}

      {showDeleteConfirmModal && (
        <CallDialog title="Confirmer la suppression" icon={<Trash2 size={19} />}
          close={() => setShowDeleteConfirmModal(false)} busy={deleteOrdersMutation.isPending}>
          <p>Supprimer définitivement {selectedOrderIds.length} commande{selectedOrderIds.length > 1 && 's'} ?</p>
          <div className="call-danger">
            {hiddenSelection > 0 && <p><strong>{hiddenSelection} hors de la page actuelle.</strong></p>}
            Cette opération est irréversible. Les données supprimées ne pourront pas être récupérées.
          </div>
          <div className="call-modal-actions">
            <button onClick={() => setShowDeleteConfirmModal(false)} disabled={deleteOrdersMutation.isPending} className="btn btn-secondary">Annuler</button>
            <button onClick={confirmDelete} disabled={deleteOrdersMutation.isPending} className="btn btn-danger">
              {deleteOrdersMutation.isPending ? 'Suppression…' : 'Confirmer la suppression'}
            </button>
          </div>
        </CallDialog>
      )}

      {showCreateOrderModal && <CreateOrderModal onClose={() => setShowCreateOrderModal(false)} />}
    </div>
  );
}

