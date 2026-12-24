import { useState } from 'react';
import { X, Package, User, Phone, MapPin, ShoppingCart } from 'lucide-react';
import { useMutation, useQueryClient, useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { ordersApi, productsApi } from '@/lib/api';
import { calculatePriceByQuantity } from '@/utils/priceByQuantity';
import { OrderOptions } from '@/components/ProductOptions';
import { options, productLabel, type Selection } from '@/utils/productOptions';
import type { Product } from '@/types';

interface CreateOrderModalProps {
  onClose: () => void;
}

interface OrderFormData {
  clientNom: string;
  clientTelephone: string;
  clientVille: string;
  productId: number | null;
  quantite: number;
  sourcePage?: string;
}

export default function CreateOrderModal({ onClose }: CreateOrderModalProps) {
  const [formData, setFormData] = useState<OrderFormData>({
    clientNom: '',
    clientTelephone: '',
    clientVille: '',
    productId: null,
    quantite: 1,
    sourcePage: 'CREATION_MANUELLE',
  });

  const queryClient = useQueryClient();

  // Récupérer la liste des produits
  const { data: productsData } = useQuery({
    queryKey: ['products'],
    queryFn: () => productsApi.getAll({ actif: true }),
  });

  const products: Product[] = productsData?.products || [];
  const product = products.find(item => item.id === formData.productId);
  const [selection, setSelection] = useState<Selection>({});
  const selected: Selection = {};
  const missing: string[] = [];
  for (const { list, field, label } of options) {
    const values = product?.[list];
    if (!values?.length) continue;
    const value = selection[field];
    if (value && values.includes(value)) selected[field] = value;
    else missing.push(label.toLowerCase());
  }
  const montant = product ? calculatePriceByQuantity(product, formData.quantite) : 0;

  const mutation = useMutation({
    mutationFn: () => ordersApi.create({
      ...formData,
      ...selected,
      produitNom: product?.nom,
      montant,
      status: 'A_APPELER', // Statut par défaut pour création manuelle
    }),
    onSuccess: () => {
      toast.success('Commande créée avec succès');
      // Invalider tous les caches de commandes pour rafraîchir toutes les listes
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      queryClient.invalidateQueries({ queryKey: ['admin-orders'] });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['overview-stats'] });
      onClose();
    },
    onError: (error: any) => {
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
    if (!product) {
      toast.error('Veuillez sélectionner un produit');
      return;
    }
    if (formData.quantite < 1) {
      toast.error('La quantité doit être au moins 1');
      return;
    }
    if (missing.length) {
      toast.error('Choix à compléter · ' + missing.join(', '));
      return;
    }
    if (montant <= 0) {
      toast.error('Erreur de calcul du prix. Veuillez vérifier le produit sélectionné.');
      return;
    }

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
            aria-label="Fermer"
            className="ml-auto grid h-10 w-10 shrink-0 place-items-center rounded-xl hover:bg-white/20 focus-visible:outline-white disabled:opacity-50"
          >
            <X size={21} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="min-h-0 space-y-5 overflow-y-auto overscroll-contain p-4 sm:p-6">
          {/* Section Client */}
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

          {/* Section Produit */}
          <section className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
            <h3 className="col-span-full flex items-center gap-2 text-base font-bold">
              <span className="grid h-8 w-8 place-items-center rounded-xl bg-[#d9d1ff]">
                <ShoppingCart size={17} aria-hidden="true" />
              </span>
              Informations produit
            </h3>

            {/* Sélection du produit */}
            <div className="min-w-0">
              <label htmlFor="create-order-product" className="mb-1.5 block text-sm font-semibold">
                Produit <span className="text-rose-700">*</span>
              </label>
              <select
                id="create-order-product"
                aria-required="true"
                value={formData.productId || ''}
                onChange={e => {
                  setSelection({});
                  setFormData(prev => ({ ...prev, productId: Number(e.target.value) || null }));
                }}
                className="input"
              >
                <option value="">Sélectionner un produit</option>
                {products.map(product => (
                  <option key={product.id} value={product.id}>
                    {product.nom} - {product.code}
                  </option>
                ))}
              </select>
            </div>

            {/* Quantité */}
            <div>
              <label htmlFor="create-order-quantity" className="mb-1.5 block text-sm font-semibold">
                Quantité <span className="text-rose-700">*</span>
              </label>
              <input
                id="create-order-quantity"
                aria-required="true"
                type="number"
                min="1"
                value={formData.quantite}
                onChange={(e) => setFormData({ ...formData, quantite: parseInt(e.target.value) || 1 })}
                className="input"
              />
            </div>

            {product && <OrderOptions product={product} selection={selected} change={setSelection}/>}
            {missing.length > 0 && <p role="status" className="col-span-full text-sm font-semibold text-amber-800">
              Choix à compléter · {missing.join(', ')}
            </p>}
            {/* Prix calculé */}
            {product && formData.quantite > 0 && montant > 0 && (
              <div className="col-span-full rounded-2xl bg-[#e3f0ff] p-4" aria-live="polite">
                {!!Object.keys(selected).length && <p className="mb-2 break-words font-semibold">
                  {productLabel({...selected, produitNom: product.nom})}
                </p>}
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <span className="text-sm font-semibold">Montant Total</span>
                  <strong className="text-xl font-extrabold tabular-nums tracking-tight sm:text-2xl">
                    {montant.toLocaleString()}
                    <span className="ml-1 text-sm">FCFA</span>
                  </strong>
                </div>
                <p className="mt-1 text-xs text-[#374b60]">
                  Prix calculé automatiquement pour <strong>{formData.quantite}</strong> unité(s)
                </p>
              </div>
            )}
          </section>

          {/* Actions */}
          <div className="flex flex-col gap-2 border-t border-[#e0e8e6] pt-4 sm:flex-row sm:justify-end sm:gap-3">
            <button
              type="button"
              onClick={onClose}
              className="btn btn-secondary order-2 sm:order-1 sm:min-w-28"
              disabled={mutation.isPending}
            >
              Annuler
            </button>
            <button
              type="submit"
              className="btn btn-primary order-1 sm:order-2"
              disabled={mutation.isPending || missing.length > 0}
            >
              {mutation.isPending ? 'Création...' : 'Créer la commande'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

