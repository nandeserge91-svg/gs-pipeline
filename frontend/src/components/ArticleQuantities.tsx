import { useQuery } from '@tanstack/react-query';
import { productsApi } from '@/lib/api';
import { priceArticles } from '@/utils/orderArticles';
import { productLabel } from '@/utils/productOptions';
import { formatCurrency } from '@/utils/statusHelpers';
import type { Order } from '@/types';

type Props = { order: Order; quantities: number[]; onChange: (values: number[]) => void };

export function ArticleQuantities({order, quantities, onChange}: Props) {
  const { data } = useQuery({
    queryKey: ['products', 'manual-order'],
    queryFn: () => productsApi.getAll({ actif: true }),
  });
  const lines = (order.articles || []).map((line, i) => ({ ...line, quantite: quantities[i] }));
  const { total, complete } = priceArticles(data?.products || [], lines, order);
  return <div className="space-y-3">
    {lines.map((line, i) => <label key={i} className="flex items-center justify-between gap-3 text-sm">
      <span className="min-w-0 break-words">{productLabel(line)}</span>
      <input aria-label={'Quantité article ' + (i + 1)} type="number" min={1} step={1} required
        className="input max-w-24" value={line.quantite || ''}
        onChange={e => onChange(quantities.map((n, j) => i === j ? Number(e.target.value) : n))}/>
    </label>)}
    <p className="text-sm font-bold text-[#08675d]" aria-live="polite">
      {complete ? 'Nouveau total · ' + formatCurrency(total) : 'Vérifiez les quantités et les fiches produits.'}
    </p>
  </div>;
}
