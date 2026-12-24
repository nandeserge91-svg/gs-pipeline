const fields = [
  ['codesModele', 'codeModele', 'le code du modèle'],
  ['couleurs', 'couleur', 'la couleur'],
  ['tailles', 'taille', 'la taille']
];

export class ProductOptionError extends Error {}

const clean = value => value.normalize('NFC').trim().replace(/\s+/gu, ' ');
const key = value => clean(value).toLocaleLowerCase('fr');

// Une liste vide désactive la caractéristique. Une liste absente reste intacte en modification.
export function productOptions(input) {
  const result = {};
  for (const [list, , label] of fields) {
    if (input[list] === undefined) continue;
    if (!Array.isArray(input[list]) || input[list].length > 100) {
      throw new ProductOptionError('Indiquez une liste de 100 valeurs maximum pour ' + label + '.');
    }
    const seen = new Set();
    result[list] = input[list].map(value => {
      if (typeof value !== 'string' || !clean(value) || clean(value).length > 50 || /[\0,;\r\n]/u.test(value)) {
        throw new ProductOptionError('Valeur invalide pour ' + label + ' (1 à 50 caractères).');
      }
      const id = key(value);
      if (seen.has(id)) throw new ProductOptionError('Valeur en double pour ' + label + ' « ' + clean(value) + ' ».');
      seen.add(id);
      return clean(value);
    });
  }
  return result;
}

export function orderOptions(product, input) {
  const choice = {};
  for (const [list, field, label] of fields) {
    const allowed = product?.[list] ?? [];
    const value = input[field];
    if (value == null || value === '') {
      if (allowed.length) throw new ProductOptionError('Choisissez ' + label + ' pour ce produit.');
      choice[field] = null;
      continue;
    }
    const match = typeof value === 'string' && allowed.find(item => key(item) === key(value));
    if (!match) throw new ProductOptionError('Choix indisponible pour ' + label + '. Vérifiez la fiche du produit.');
    choice[field] = match;
  }
  return choice;
}

export async function manualProduct(db, productId, input) {
  const id = Number(productId);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
    throw new ProductOptionError('Sélectionnez un produit.');
  }
  const product = await db.product.findUnique({
    where: { id },
    select: { nom: true, actif: true, couleurs: true, codesModele: true, tailles: true }
  });
  if (!product?.actif) throw new ProductOptionError('Ce produit n’est plus disponible.');
  return { productId: id, produitNom: product.nom, ...orderOptions(product, input) };
}
