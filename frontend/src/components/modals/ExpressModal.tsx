import { productLabel } from '@/utils/productOptions';
import { useState, useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ordersApi } from '@/lib/api';
import { toast } from 'react-hot-toast';
import { Info, Zap, X } from 'lucide-react';
import type { Order, ExpressData } from '@/types';
import { VILLES_AGENCES_EXPRESS } from '@/constants/cities';

interface ExpressModalProps {
  order: Order;
  onClose: () => void;
}

export default function ExpressModal({ order, onClose }: ExpressModalProps) {
  const dixPourcent = Math.round(order.montant * 0.10);
  
  const [formData, setFormData] = useState<ExpressData>({
    montantPaye: dixPourcent,
    modePaiement: '',
    referencePayment: '',
    agenceRetrait: '',
    note: '',
  });
  
  const [montantRestant, setMontantRestant] = useState(order.montant - dixPourcent);
  
  useEffect(() => {
    setMontantRestant(order.montant - formData.montantPaye);
  }, [formData.montantPaye, order.montant]);
  
  const queryClient = useQueryClient();
  
  const mutation = useMutation({
    mutationFn: () => ordersApi.createExpress(order.id, formData),
    onSuccess: () => {
      toast.success('Commande transférée en EXPRESS');
      queryClient.invalidateQueries({ queryKey: ['appelant-orders'] });
      onClose();
    },
    onError: (error: any) => {
      toast.error(error.response?.data?.error || 'Erreur lors de la création de l\'express');
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.modePaiement) {
      toast.error('Veuillez sélectionner un mode de paiement');
      return;
    }
    if (!formData.agenceRetrait) {
      toast.error('Veuillez sélectionner une agence de retrait');
      return;
    }
    if (formData.montantPaye < dixPourcent * 0.8) {
      toast.error(`Le montant payé doit être au moins ${dixPourcent} FCFA (10% du total)`);
      return;
    }
    mutation.mutate();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#112824]/50 p-2 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="express-title"
        className="flex max-h-[calc(100dvh-1rem)] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white text-[#182423] sm:max-h-[92dvh]"
      >
        <div className="flex shrink-0 items-center gap-3 bg-[#087876] px-4 py-3 text-white sm:px-6 sm:py-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#d9d1ff] text-[#182423]">
            <Zap size={21} aria-hidden="true" />
          </span>
          <h2 id="express-title" className="text-base font-bold sm:text-xl">EXPRESS - Paiement partiel</h2>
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
        
          <div className="mb-4 break-words rounded-2xl bg-[#efebff] p-4 text-sm">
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
              <div className="mb-3 grid grid-cols-2 gap-2">
                <div>
                  <p className="text-xs text-[#544f65]">Montant total</p>
                  <p className="text-base font-bold">
                    {order.montant.toLocaleString()} F
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#544f65]">Acompte (10%)</p>
                  <p className="text-base font-bold">
                    {dixPourcent.toLocaleString()} F
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-[#a6e9cb] px-3 py-2">
                <p className="text-sm font-semibold">À payer au retrait (90%)</p>
                <p className="text-xl font-extrabold tracking-tight" aria-live="polite">
                  {montantRestant.toLocaleString()} FCFA
                </p>
              </div>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor="express-amount" className="mb-1.5 block text-sm font-semibold">
                Montant payé (acompte) <span className="text-rose-700">*</span>
              </label>
              <input
                id="express-amount"
                aria-describedby="express-amount-help"
                type="number"
                value={formData.montantPaye}
                onChange={(e) => setFormData({...formData, montantPaye: parseFloat(e.target.value) || 0})}
                className="input"
                min={dixPourcent * 0.8}
                max={order.montant}
                required
              />
              <p id="express-amount-help" className="mt-1 text-xs text-[#596967]">
                Minimum : {dixPourcent.toLocaleString()} FCFA (10%)
              </p>
            </div>

            <div className="min-w-0">
              <label htmlFor="express-method" className="mb-1.5 block text-sm font-semibold">
                Mode de paiement <span className="text-rose-700">*</span>
              </label>
              <select
                id="express-method"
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

            <div className="min-w-0">
              <label htmlFor="express-reference" className="mb-1.5 block text-sm font-semibold">
                Référence de transaction
              </label>
              <input
                id="express-reference"
                type="text"
                value={formData.referencePayment}
                onChange={(e) => setFormData({...formData, referencePayment: e.target.value})}
                className="input"
                placeholder="Ex: TRX123456789"
              />
            </div>

            <div className="min-w-0">
              <label htmlFor="express-agency" className="mb-1.5 block text-sm font-semibold">
                Agence de retrait <span className="text-rose-700">*</span>
              </label>
              <select
                id="express-agency"
                value={formData.agenceRetrait}
                onChange={(e) => setFormData({...formData, agenceRetrait: e.target.value})}
                className="input"
                required
              >
                <option value="">Sélectionnez...</option>
                {VILLES_AGENCES_EXPRESS.map((ville) => (
                  <option key={ville} value={ville}>{ville}</option>
                ))}
              </select>
            </div>

            <div className="col-span-full">
              <label htmlFor="express-note" className="mb-1.5 block text-sm font-semibold">
                Note (optionnel)
              </label>
              <textarea
                id="express-note"
                value={formData.note}
                onChange={(e) => setFormData({...formData, note: e.target.value})}
                className="input"
                rows={3}
                placeholder="Informations complémentaires..."
              />
            </div>

            <div className="col-span-full break-words rounded-xl bg-[#e3f0ff] p-3 text-sm">
              <p className="mb-1 flex items-center gap-2 font-bold">
                <Info size={16} aria-hidden="true" />
                Important :
              </p>
              <p>Le client devra payer <strong>{montantRestant.toLocaleString()} FCFA</strong> lors du retrait du colis à l'agence <strong>{formData.agenceRetrait || '...'}</strong>.</p>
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
                disabled={!formData.modePaiement || !formData.agenceRetrait || mutation.isPending}
              >
                {mutation.isPending ? 'Traitement...' : 'Confirmer EXPRESS'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

