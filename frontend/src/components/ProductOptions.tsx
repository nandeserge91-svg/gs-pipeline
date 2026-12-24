import { Check, X } from 'lucide-react';
import { options, splitOptions, type OptionsDraft, type Selection } from '@/utils/productOptions';
import type { Product } from '@/types';

const button = 'inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold min-h-10 break-all';
const style = (active: boolean) => button + (active
  ? ' bg-[#e3f5ef] text-[#075f54] border-[#087876] ring-1 ring-inset ring-[#087876]'
  : ' bg-white border-gray-300 text-gray-700 hover:border-[#087876]');

export function ProductOptionsEditor({ draft, change }: {
  draft: OptionsDraft; change: (value: OptionsDraft) => void;
}) {
  return <fieldset className="space-y-3 rounded-2xl border border-gray-200 bg-gray-50 p-3">
    <legend className="px-1 font-semibold text-gray-800">Type de produit</legend>
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {['Produit simple', 'Plusieurs caractéristiques'].map((label, index) => {
        const active = draft.multiple === !!index;
        return <button type="button" key={label} aria-pressed={active}
          className={style(active) + ' !break-normal'} onClick={() => change({...draft, multiple: !!index})}>
          {active && <Check size={16} className="shrink-0" aria-hidden="true"/>}{label}
        </button>;
      })}
    </div>
    {draft.multiple && <>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map(({list,title}) => <label key={list} className="flex items-center gap-2 py-1 font-medium text-sm">
          <input type="checkbox" checked={draft[list] !== undefined} className="h-4 w-4 accent-[#087876]"
            onChange={e => change({...draft, [list]: e.target.checked ? '' : undefined})}/>
          {title}
        </label>)}
      </div>
      <p className="text-xs text-gray-600">Cochez les choix à demander lors de la commande. Séparez les valeurs par des virgules ou des retours à la ligne.</p>
      {options.map(({list,title,example}) => draft[list] !== undefined && <div key={list}>
        <label className="block text-sm font-semibold" htmlFor={'options-' + list}>{list === 'codesModele' ? 'Codes des modèles' : title}</label>
        <textarea className="input mt-1 !h-auto" rows={2} id={'options-' + list} placeholder={example}
          value={draft[list]} onChange={e => change({...draft, [list]: e.target.value})}/>
        <div className="mt-1 flex flex-wrap gap-1">
          {splitOptions(draft[list]).slice(0,100).map((name,i) =>
            <button key={i} type="button" aria-label={'Retirer ' + name} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-[#e3f5ef] px-2 py-1 text-xs text-[#075f54]"
              onClick={() => change({...draft, [list]: splitOptions(draft[list]).filter((_,n) => n !== i).join(', ')})}>
              <span className="break-all">{name}</span><X size={13} className="shrink-0"/>
            </button>)}
        </div>
      </div>)}
      <p className="text-xs text-gray-600">Toutes les combinaisons utilisent le stock et les prix du produit.</p>
    </>}
  </fieldset>;
}

export function OrderOptions({ product, selection, change }: {
  product: Product; selection: Selection; change: (value: Selection) => void;
}) {
  const groups = options.filter(({list}) => product[list]?.length);
  if (!groups.length) return null;
  return <div className="col-span-full min-w-0 space-y-3 rounded-2xl border border-[#c6e3da] bg-[#f6fbf9] p-3">
    {groups.map(({list,field,label}) =>
      <fieldset key={field} className="min-w-0">
        <legend className="mb-2 text-sm font-semibold">{label} <span className="text-rose-700">*</span></legend>
        <div className="flex flex-wrap gap-2">
          {product[list]?.map(value => <button type="button" key={value} aria-pressed={selection[field] === value}
            className={style(selection[field] === value)} onClick={() => change({...selection, [field]: value})}>
            {selection[field] === value && <Check size={16} aria-hidden="true"/>}{value}
          </button>)}
        </div>
      </fieldset>)}
  </div>;
}
