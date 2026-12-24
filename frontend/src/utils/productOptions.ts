import type { Order, Product } from '@/types';

export const options = [
  {list: 'codesModele', field: 'codeModele', title: 'Modèles', label: 'Code du modèle', example: 'R01, R02, R03, R04'},
  {list: 'couleurs', field: 'couleur', title: 'Couleurs', label: 'Couleur', example: 'Noir, Rouge, Bleu nuit'},
  {list: 'tailles', field: 'taille', title: 'Tailles', label: 'Taille', example: '38, 42'}
] as const;
type List = typeof options[number]['list'];
export type Selection = Pick<Order, 'codeModele' | 'couleur' | 'taille'>;
export type OptionsDraft = { multiple: boolean } & Partial<Record<List, string>>;

export function editOptions(product?: Product): OptionsDraft {
  const draft: OptionsDraft = {multiple: false};
  for (const {list} of options) {
    if (product?.[list]?.length) {
      draft.multiple = true;
      draft[list] = product[list]?.join(', ');
    }
  }
  return draft;
}

export function splitOptions(raw = '') {
  return raw.split(/[,;\n]/).map(v => v.normalize('NFC').trim().replace(/\s+/g, ' ')).filter(Boolean);
}

export function prepareOptions(draft: OptionsDraft) {
  const lists = { codesModele: [] as string[], couleurs: [] as string[], tailles: [] as string[] };
  if (!draft.multiple) return { lists };
  for (const {list,title} of options) {
    if (draft[list] === undefined) continue;
    const values = splitOptions(draft[list]);
    if (!values.length) return {error: 'Ajoutez des valeurs dans « ' + title + ' ».'};
    if (values.length > 100) return {error: 'Limitez « ' + title + ' » à 100 valeurs.'};
    if (values.some(v => v.length > 50)) return {error: 'Limitez chaque valeur à 50 caractères.'};
    const seen = new Set<string>();
    for (const value of values) {
      const id = value.toLocaleLowerCase('fr');
      if (seen.has(id)) return {error: 'La valeur « ' + value + ' » est indiquée deux fois.'};
      seen.add(id);
    }
    lists[list] = values;
  }
  if (!options.some(({list}) => lists[list].length)) return {error: 'Choisissez au moins une caractéristique.'};
  return {lists};
}

export function productWithQuantity(order: Pick<Order, 'quantite' | 'produitNom' | 'articles'> & Selection, name = order.produitNom) {
  const label = productLabel(order, name);
  return order.articles?.length ? label : label + ' × ' + order.quantite;
}

export function productLabel(order: Selection & {produitNom?: string | null}, name = order.produitNom) {
  return [name, order.codeModele && 'Modèle ' + order.codeModele, order.couleur,
    order.taille && 'Taille ' + order.taille].filter(Boolean).join(' · ');
}
