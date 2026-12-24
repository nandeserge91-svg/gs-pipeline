import { productLabel } from '@/utils/productOptions';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ordersApi } from '@/lib/api';
import { toast } from 'react-hot-toast';
import { Truck, X } from 'lucide-react';
import type { Order, ExpeditionData } from '@/types';

interface ExpeditionModalProps {
  order: Order;
  onClose: () => void;
}

export default function ExpeditionModal({ order, onClose }: ExpeditionModalProps) {
  const [formData, setFormData] = useState<ExpeditionData>({
    montantPaye: order.montant,
    modePaiement: '',
    referencePayment: '',
    note: '',
  });
  
  const queryClient = useQueryClient();
  
  const mutation = useMutation({
    mutationFn: () => ordersApi.createExpedition(order.id, formData),
    onSuccess: () => {
      toast.success('Commande transférée en EXPÉDITION');
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      onClose();
    },
    onError: (error: any) => {
      toast.error(error.response?.data?.error || 'Erreur lors de la création de l\'expédition');
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.modePaiement) {
      toast.error('Veuillez sélectionner un mode de paiement');
      return;
    }
    mutation.mutate();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#112824]/50 p-2 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="expedition-title"
        className="flex max-h-[calc(100dvh-1rem)] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white text-[#182423] sm:max-h-[92dvh]"
      >
        <div className="flex shrink-0 items-center gap-3 bg-[#087876] px-4 py-3 text-white sm:px-6 sm:py-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#bad8ff] text-[#182423]">
            <Truck size={21} aria-hidden="true" />
          </span>
          <h2 id="expedition-title" className="text-base font-bold sm:text-xl">EXPÉDITION - Paiement complet</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="ml-auto grid h-10 w-10 shrink-0 place-items-center rounded-xl hover:bg-white/20 focus-visible:outline-white disabled:opacity-50"
            disabled={mutation.isPending}
          >
            <X size={21} aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
        
          <div className="mb-4 break-words rounded-2xl bg-[#e3f0ff] p-4 text-sm">
            <p className="mb-1">
              <strong>Client :</strong> {order.clientNom}
            </p>
            <p className="mb-1">
              <strong>Ville :</strong> {order.clientVille}
            </p>
            <p>
              <strong>Produit :</strong> {productLabel(order)} (x{order.quantite})
            </p>
            <div className="mt-3 border-t border-black/10 pt-3 tabular-nums">
              <p className="text-sm font-medium">
                Le client a payé la totalité :
              </p>
              <p className="text-2xl font-extrabold tracking-tight sm:text-3xl">
                {order.montant.toLocaleString()} FCFA
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4">
            <div>
              <label htmlFor="expedition-method" className="mb-1.5 block text-sm font-semibold">
                Mode de paiement <span className="text-rose-700">*</span>
              </label>
              <select
                id="expedition-method"
                value={formData.modePaiement}
                onChange={(e) => setFormData({...formData, modePaiement: e.target.value})}
                className="input"
                required
              >
                <option value="">Sélectionnez...</option>
                <option value="Orange Money">Orange Money</option>
                <option value="MTN Money">MTN Money</option>
                <option value="Moov Money">Moov Money</option>
                <option value="Wave">Wave</option>
                <option value="Autre">Autre</option>
              </select>
            </div>

            <div>
              <label htmlFor="expedition-reference" className="mb-1.5 block text-sm font-semibold">
                Référence de transaction
              </label>
              <input
                id="expedition-reference"
                type="text"
                value={formData.referencePayment}
                onChange={(e) => setFormData({...formData, referencePayment: e.target.value})}
                className="input"
                placeholder="Ex: TRX123456789"
              />
            </div>

            <div>
              <label htmlFor="expedition-note" className="mb-1.5 block text-sm font-semibold">
                Note (optionnel)
              </label>
              <textarea
                id="expedition-note"
                value={formData.note}
                onChange={(e) => setFormData({...formData, note: e.target.value})}
                className="input"
                rows={3}
                placeholder="Informations complémentaires..."
              />
            </div>

            <div className="col-span-full flex flex-col gap-2 border-t border-[#e0e8e6] pt-4 sm:flex-row sm:justify-end sm:gap-3">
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
                disabled={!formData.modePaiement || mutation.isPending}
              >
                {mutation.isPending ? 'Traitement...' : 'Confirmer EXPÉDITION'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}







