import { useQuery } from '@tanstack/react-query';
import { productsApi } from '@/lib/api';
import { formatCurrency } from '@/utils/statusHelpers';
import { montantApresChangementQuantite } from '@/utils/priceByQuantity';
import type { Order } from '@/types';

// Aperçu du nouveau montant dans la fenêtre « Modifier la quantité ».
// Même règle que le serveur (PUT /api/orders/:id/quantite) : la fiche produit fait foi,
// même pour une commande de tunnel arrivée avec son propre prix ; sans produit lié, au prorata.
export default function ApercuMontantQuantite({ order, quantite }: { order: Order; quantite: number }) {
  const productId = order.productId ?? null;
  const { data, isLoading, isError } = useQuery({
    queryKey: ['produit-fiche-quantite', productId],
    queryFn: () => productsApi.getById(productId as number),
    enabled: !!productId,
    staleTime: 60_000,
  });
  const produit = data?.product ?? null;
  const quantiteChange = quantite !== order.quantite;

  if (productId && (isLoading || isError || !produit)) {
    return (
      <p className="text-xs text-gray-500 mt-1">
        {isLoading
          ? 'Calcul du montant avec la fiche produit…'
          : 'Le montant sera recalculé avec les prix de la fiche produit.'}
      </p>
    );
  }

  return (
    <>
      <p className="text-xs text-gray-500 mt-1">
        {produit
          ? 'Montant calculé avec les prix de la fiche produit'
          : `Prix unitaire: ${formatCurrency(order.montant / order.quantite)}`}
      </p>
      {quantiteChange && (
        <p className="text-sm text-primary-600 mt-2 font-semibold">
          → Nouveau montant: {formatCurrency(montantApresChangementQuantite(order, produit, quantite))}
        </p>
      )}
    </>
  );
}
