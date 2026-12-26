import { useRef, useState } from 'react';
import { X, Package, User, Phone, MapPin, ShoppingCart, Plus, Trash2 } from 'lucide-react';
import { useMutation, useQueryClient, useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { api, ordersApi, productsApi } from '@/lib/api';
import { priceArticles, type DraftLine } from '@/utils/orderArticles';
import { formatCurrency } from '@/utils/statusHelpers';
import { OrderOptions } from '@/components/ProductOptions';
import { productLabel } from '@/utils/productOptions';
import type { Product } from '@/types';

interface CreateOrderModalProps {
  onClose: () => void;
  conversation?: { threadId: number; name?: string | null; phone?: string | null; productId?: number; couleur?: string };
}

interface OrderFormData {
  clientNom: string;
  clientTelephone: string;
  clientVille: string;
  sourcePage?: string;
}

export default function CreateOrderModal({ onClose, conversation }: CreateOrderModalProps) {
  const [requestId] = useState(() => conversation ? crypto.randomUUID() : undefined);
  const [formData, setFormData] = useState<OrderFormData>({
    clientNom: conversation?.name || '',
    clientTelephone: conversation?.phone || '',
    clientVille: '',
    sourcePage: 'CREATION_MANUELLE',
  });

  const queryClient = useQueryClient();

  // Récupérer la liste des produits
  const { data: productsData, isLoading, isError, refetch } = useQuery({
    queryKey: ['products', conversation ? 'whatsapp-order' : 'manual-order'],
    queryFn: async () => conversation
      ? (await api.get('/whatsapp/web/catalog/order-products')).data
      : productsApi.getAll({ actif: true }),
  });

  const products: Product[] = productsData?.products || [];
  const nextKey = useRef(1);
  const [draft, setDraft] = useState<(DraftLine & { key: number })[]>([{
    key: 0, productId: conversation?.productId || 0, quantite: 1, couleur: conversation?.couleur
  }]);
  const { lines, total, units, grouped, complete } = priceArticles(products, draft);

  const change = (key: number, fields: DraftLine) => {
    setDraft(prev => prev.map(line => line.key === key ? { ...fields, key } : line));
  };

  const add = () => {
    const key = nextKey.current++;
    setDraft(prev => [...prev, { key, productId: 0, quantite: 1 }]);
    requestAnimationFrame(() => {
      const select = document.getElementById('create-order-product-' + key);
      select?.focus({preventScroll: true});
      select?.scrollIntoView({block: 'center'});
    });
  };

  const mutation = useMutation({
    retry: false,
    mutationFn: () => ordersApi.create({
      ...formData,
      ...(conversation && { inboxLink: { threadId: conversation.threadId, requestId } }),
      // Les anciennes versions de l’API savent encore créer une commande simple.
      ...(lines.length === 1 && { ...lines[0].article, produitNom: lines[0].product?.nom }),
      articles: lines.map(line => line.article),
      montant: total,
      status: 'VALIDEE',
    }),
    onSuccess: ({ order }) => {
      toast.success(order.status === 'VALIDEE' ? 'Commande créée et validée' : 'Commande créée');
      if (conversation) queryClient.invalidateQueries({ queryKey: ['wa-orders', conversation.threadId] });
      for (const key of [
        'validated-orders', 'validated-orders-count', 'admin-orders', 'orders', 'recent-orders',
        'overview-stats', 'gestionnaire-overview', 'my-processed-orders', 'appelant-orders',
        'appelant-my-stats', 'appelant-stats', 'caller-stats',
      ]) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
      onClose();
    },
    onError: (error: any) => {
      if (conversation) queryClient.invalidateQueries({ queryKey: ['wa-orders', conversation.threadId] });
      if (error.response?.status === 400) queryClient.invalidateQueries({queryKey: ['products']});
      toast.error(error.response?.data?.error || 'Erreur lors de la création de la commande');
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    // Validation
    if (!formData.clientNom.trim()) {
      toast.error('Veuillez saisir le nom du client');
      return;
    }
    if (!formData.clientTelephone.trim()) {
      toast.error('Veuillez saisir le téléphone du client');
      return;
    }
    if (!formData.clientVille.trim()) {
      toast.error('Veuillez saisir la ville');
      return;
    }
    if (!complete) {
      toast.error('Vérifiez le produit, la quantité et les choix de chaque article.');
      return;
    }
    if (mutation.isPending) return;
    mutation.mutate();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#112824]/50 p-2 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-order-title"
        className="flex max-h-[calc(100dvh-1rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white text-[#182423] sm:max-h-[92dvh]"
      >
        <div className="flex shrink-0 items-center gap-3 bg-[#087876] px-4 py-3 text-white sm:px-6 sm:py-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#a6e9cb] text-[#182423]">
            <Package size={21} aria-hidden="true" />
          </span>
          <h2 id="create-order-title" className="text-base font-bold sm:text-xl">Créer une commande</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer" disabled={mutation.isPending}
            className="ml-auto grid h-10 w-10 shrink-0 place-items-center rounded-xl hover:bg-white/20 focus-visible:outline-white disabled:opacity-50"
          >
            <X size={21} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-col">
          <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain p-4 sm:px-6">
            {/* Section Client */}
            {conversation && <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              WhatsApp · {conversation.phone ? 'Vérifiez les coordonnées de livraison.' : 'Numéro non communiqué. Saisissez le téléphone du client.'}
            </p>}
            <section className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <h3 className="col-span-full flex items-center gap-2 text-base font-bold">
                <span className="grid h-8 w-8 place-items-center rounded-xl bg-[#a6e9cb]">
                  <User size={17} aria-hidden="true" />
                </span>
                Informations client
              </h3>

              {/* Nom du client */}
              <div>
                <label htmlFor="create-order-name" className="mb-1.5 block text-sm font-semibold">
                  Nom complet <span className="text-rose-700">*</span>
                </label>
                <input
                  id="create-order-name"
                  aria-required="true"
                  type="text"
                  value={formData.clientNom}
                  onChange={(e) => setFormData({ ...formData, clientNom: e.target.value })}
                  className="input"
                  placeholder="Ex: Kouassi Jean"
                />
              </div>

              {/* Téléphone */}
              <div>
                <label htmlFor="create-order-phone" className="mb-1.5 block text-sm font-semibold">
                  Téléphone <span className="text-rose-700">*</span>
                </label>
                <div className="relative">
                  <Phone size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#596967]" />
                  <input
                    id="create-order-phone"
                    aria-required="true"
                    type="tel"
                    value={formData.clientTelephone}
                    onChange={(e) => setFormData({ ...formData, clientTelephone: e.target.value })}
                    className="input pl-10"
                    placeholder="Ex: 0712345678"
                  />
                </div>
              </div>

              {/* Ville/Commune */}
              <div className="col-span-full">
                <label htmlFor="create-order-city" className="mb-1.5 block text-sm font-semibold">
                  Ville/Commune <span className="text-rose-700">*</span>
                </label>
                <div className="relative">
                  <MapPin size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#596967]" />
                  <input
                    id="create-order-city"
                    aria-required="true"
                    aria-describedby="create-order-city-help"
                    type="text"
                    value={formData.clientVille}
                    onChange={(e) => setFormData({ ...formData, clientVille: e.target.value })}
                    className="input pl-10"
                    placeholder="Ex: Abidjan - Yopougon"
                  />
                </div>
                <p id="create-order-city-help" className="mt-1 text-xs text-[#596967]">Saisissez la ville et la commune (ex: Abidjan - Yopougon)</p>
              </div>
            </section>

            <section className="min-w-0 space-y-3" aria-label="Articles de la commande">
              <h3 className="flex items-center gap-2 text-base font-bold">
                <span className="grid h-8 w-8 place-items-center rounded-xl bg-[#d9d1ff]">
                  <ShoppingCart size={17} aria-hidden="true" />
                </span>
                Articles de la commande
              </h3>
              {isError ? <div role="alert" className="text-sm text-rose-700">
                Catalogue indisponible. <button type="button" className="font-semibold underline" onClick={() => void refetch()}>Réessayer</button>
              </div> : !isLoading && !products.length && <p className="text-sm">Aucun produit actif dans le catalogue.</p>}
              {lines.map(({ article, product, missing, selection, amount, validQty }, index) => {
                const { key } = draft[index];
                const suffix = key ? '-' + key : '';
                const label = 'Article ' + (index + 1);
                return <div key={key} role="group" aria-label={label}
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)_5rem] gap-3 rounded-2xl border border-[#d7e3df] p-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
                  <div className="col-span-full flex items-center justify-between">
                    <span className="text-sm font-bold text-[#08675d]">{label}</span>
                    {draft.length > 1 && <button type="button" aria-label={'Retirer l’article ' + (index + 1)}
                      onClick={() => setDraft(prev => prev.filter(line => line.key !== key))}
                      className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50">
                      <Trash2 size={15} aria-hidden="true"/> Retirer
                    </button>}
                  </div>
                  <label className="min-w-0 text-sm font-semibold">Produit <span className="text-rose-700">*</span>
                    <select id={'create-order-product' + suffix} aria-required="true" value={article.productId || ''}
                      onChange={e => change(key, {productId: Number(e.target.value), quantite: article.quantite})}
                      className="input mt-1.5 w-full min-w-0">
                      <option value="">{isLoading ? 'Chargement…' : 'Choisir un produit'}</option>
                      {products.map(p => <option key={p.id} value={p.id}>{p.nom} - {p.code}</option>)}
                    </select>
                  </label>
                  <label className="min-w-0 text-sm font-semibold">Quantité <span className="text-rose-700">*</span>
                    <input id={'create-order-quantity' + suffix} type="number" inputMode="numeric" min="1" step="1" required
                      value={article.quantite || ''} onChange={e => change(key, {...article, quantite: Number(e.target.value)})}
                      className="input mt-1.5 w-full"/>
                  </label>
                  {!isLoading && !isError && !!article.productId && !product && <p role="alert" className="col-span-full text-sm text-rose-700">
                    Produit indisponible. Choisissez une autre fiche.
                  </p>}
                  {product && <OrderOptions product={product} selection={selection} change={value => change(key, {...article, ...value})}/>}
                  {missing.length > 0 && <p role="status" className="col-span-full text-sm font-semibold text-amber-800">
                    Choix à compléter · {missing.join(', ')}
                  </p>}
                  {product && validQty && amount <= 0 && !grouped && <p role="alert" className="col-span-full text-sm text-rose-700">
                    Vérifiez le prix sur la fiche produit.
                  </p>}
                  {product && validQty && <div className="col-span-full flex flex-wrap justify-between gap-2 text-sm">
                    <span className="min-w-0 break-words text-[#455b59]">{article.quantite} × {productLabel(selection, product.nom)}</span>
                    <strong className="tabular-nums">{formatCurrency(amount)}</strong>
                  </div>}
                </div>;
              })}
              <button type="button" onClick={add} disabled={mutation.isPending || draft.length >= 100}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-[#087876] bg-[#f4fbf9] py-3 text-sm font-bold text-[#07675f] hover:bg-[#e1f5ed] disabled:opacity-50">
                <Plus size={18} aria-hidden="true"/>Ajouter un article
              </button>
              {grouped && <p className="text-xs text-[#455b59]">Le tarif par quantité regroupe les variantes d’un même produit.</p>}
            </section>
          </div>

          <div className="shrink-0 border-t border-[#d7e3df] bg-[#f6fbf9] px-4 py-3 sm:px-6">
            {conversation && mutation.isError && <p role="alert" className="mb-2 text-sm text-rose-700">
              {mutation.error.response?.data?.error || 'Création non confirmée. Vérifiez les commandes liées.'}
            </p>}
            <div aria-live="polite" className="mb-3 flex flex-wrap items-center justify-between gap-1 text-sm font-semibold">
              <span>{complete ? 'Total' : 'Sous-total'} · {units} unité{units > 1 ? 's' : ''}</span>
              <strong className="text-xl font-extrabold tabular-nums text-[#08675d]">{formatCurrency(total)}</strong>
            </div>
            <div className="flex flex-wrap justify-end gap-2 sm:gap-3">
              <button
                type="button"
                onClick={onClose}
                className="btn btn-secondary sm:min-w-28"
                disabled={mutation.isPending}
              >
                Annuler
              </button>
              <button
                type="submit"
                className="btn btn-primary grow sm:grow-0"
                disabled={mutation.isPending || !complete}
              >
                {mutation.isPending ? 'Validation…' : 'Créer et valider'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

