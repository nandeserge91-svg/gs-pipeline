import { useState } from 'react';
import { ChevronDown, ClipboardList, Copy, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';

type Line = { name: string; orders: number; units: number };
type Item = Line & { productId: number | null; details: Line[] };
type Report = { orders: number; units: number; items: Item[] };
type Props = {
  report?: Report;
  city: string;
  busy: boolean;
  failed: boolean;
  refresh: () => void;
};

const number = (n: number) => n.toLocaleString('fr-FR');
const count = (n: number, noun: string) => number(n) + ' ' + noun + (n > 1 ? 's' : '');

function preparationList(items: Item[], scope: string, totals: string) {
  const lines = ['Produits à préparer · ' + scope, totals, ''];
  for (const product of items) {
    lines.push('• ' + product.name + ' — ' + count(product.units, 'unité'));
    for (const choice of product.details) lines.push('    ' + choice.name + ' × ' + number(choice.units));
  }
  return lines.join('\n');
}

export default function ValidatedProducts({ report, city, busy, failed, refresh }: Props) {
  const [open, setOpen] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const scope = city ? 'Filtre ville « ' + city + ' »' : 'Toutes les villes';
  const totals = report ? [count(report.items.length, 'produit'), count(report.orders, 'commande'),
    count(report.units, 'unité')].join(' · ') : '';

  // Si deux fiches portent le même nom, conserver leur distinction sur la liste copiée.
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const item of report?.items || []) {
    const key = item.name.toLocaleLowerCase('fr');
    if (names.has(key)) duplicates.add(key);
    names.add(key);
  }
  const items = (report?.items || []).map(item => duplicates.has(item.name.toLocaleLowerCase('fr'))
    ? { ...item, name: item.name + (item.productId ? ' · Fiche ' + item.productId : ' · Sans fiche') }
    : item);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(preparationList(items, scope, totals));
      setManualCopy(false);
      toast.success('Liste des produits copiée');
    } catch {
      setManualCopy(true);
      setOpen(true);
    }
  };

  return <section aria-label="Bilan des produits à préparer" className="mb-5 min-w-0 overflow-hidden rounded-2xl border border-[#cce3dd]">
    <div className="flex flex-wrap items-center justify-between gap-3 bg-[#eef9f5] p-3 sm:px-5 sm:py-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className="hidden h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#c9f0e0] text-[#086654] sm:grid">
          <ClipboardList size={23} aria-hidden="true"/>
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-extrabold text-[#104b43]">Bilan des produits à préparer</h2>
          <p className="mt-1 break-words text-xs text-[#44645e]">{scope} · Sans livreur</p>
        </div>
      </div>
      <div role="status" className="text-sm font-bold tabular-nums text-[#184e45]">
        {failed ? 'Bilan indisponible' : !report ? 'Chargement…' : !items.length ? 'Aucune commande à préparer' : totals}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={refresh} disabled={busy} aria-label="Actualiser les commandes et le bilan"
          title="Actualiser les commandes et le bilan" className="btn btn-secondary grid w-10 place-items-center p-0">
          <RefreshCw size={16} className={busy ? 'animate-spin' : ''}/>
        </button>
        {!failed && items.length > 0 && <>
          <button type="button" aria-expanded={open} aria-controls="validated-products-detail"
            className="btn btn-primary flex items-center gap-1.5 px-3" onClick={() => setOpen(value => !value)}>
            {open ? 'Réduire' : 'Voir le bilan'}
            <ChevronDown size={17} className={open ? 'rotate-180' : ''} aria-hidden="true"/>
          </button>
          <button type="button" onClick={copy} disabled={busy} className="btn btn-secondary flex items-center gap-1.5 px-3">
            <Copy size={16} aria-hidden="true"/>Copier la liste
          </button>
        </>}
      </div>
    </div>
    <div hidden={!open || failed || !items.length} id="validated-products-detail">
      {manualCopy && <label className="block p-3 text-sm font-semibold">Sélectionnez le texte à copier
        <textarea readOnly className="input mt-2 block font-normal" rows={6} onFocus={e => e.target.select()}
          value={preparationList(items, scope, totals)}/>
      </label>}
      <table className="w-full table-fixed text-left text-sm">
        <thead className="border-y border-[#d9e9e4] bg-[#f8faf9] text-xs text-[#506662]">
          <tr>
            <th className="px-3 py-2 sm:px-5">Produit et caractéristiques</th>
            <th className="w-20 py-2 text-center sm:w-28"><span className="hidden sm:inline">Commandes</span><span className="sm:hidden">Cmdes</span></th>
            <th className="w-16 py-2 pr-3 text-right sm:w-28 sm:pr-5">Unités</th>
          </tr>
        </thead>
        {items.map(item => <tbody key={item.productId ?? item.name} className="border-b border-[#e2ede9]">
          <tr className="align-top">
            <th scope="row" className="break-words px-3 py-3 font-bold sm:px-5">{item.name}</th>
            <td className="py-3 text-center">{number(item.orders)}</td>
            <td className="py-3 pr-3 text-right font-extrabold text-[#076555] sm:pr-5">{number(item.units)}</td>
          </tr>
          {item.details.map((choice, index) => <tr key={index} className="align-top text-xs text-[#45605b] sm:text-sm">
            <th scope="row" className="break-words pb-2.5 pl-4 pr-2 font-medium sm:pl-8">
              <span className="block border-l-2 border-[#b6ddd1] pl-2">{choice.name}</span>
            </th>
            <td className="text-center">{number(choice.orders)}</td>
            <td className="pr-3 text-right font-semibold sm:pr-5">{number(choice.units)}</td>
          </tr>)}
        </tbody>)}
        <tfoot className="bg-[#f5f9f8] font-bold">
          <tr><th scope="row" className="px-3 py-3 sm:px-5">Total</th>
            <td className="text-center">{number(report?.orders ?? 0)}</td>
            <td className="pr-3 text-right sm:pr-5">{number(report?.units ?? 0)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  </section>;
}
