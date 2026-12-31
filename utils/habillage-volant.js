const CODE = 'HABILLAGE-VOLANT';
const models = {
  R1: 'Rouge Pop',
  R2: 'Noir Grip',
  R3: 'Flora',
  R4: 'Léopard Doré',
  R5: 'Damier Sport',
};

// Le relais Google conserve le tag, mais ne relaie pas le champ modele.
// Appeler après avoir séparé la quantité et la campagne du code produit.
export function splitVolantTag(productKey) {
  const match = /^HABILLAGE-VOLANT_(R[1-5])$/i.exec(productKey);
  return match ? { productKey: CODE, model: match[1].toUpperCase() } : null;
}

export function volantFields(product, body, modelFromTag) {
  if (product?.code?.toUpperCase() !== CODE) return {};

  const city = typeof body.ville === 'string' ? body.ville.trim() : '';
  const explicit = [modelFromTag, body.codeModele, body.modele]
    .find(value => typeof value === 'string' && value.trim())?.trim().toUpperCase();
  // Ancien formulaire : retirer uniquement le couple code + libellé exact,
  // et uniquement si on peut effectivement enregistrer ce modèle.
  const legacy = !modelFromTag && Object.entries(models).find(([code, name]) =>
    city.endsWith(' x ' + code + ' ' + name));
  const model = explicit || (legacy && legacy[0]);
  if (!model || !Object.hasOwn(models, model)) return {};
  const codeModele = product.codesModele?.find(value => value.toUpperCase() === model);
  if (!codeModele) return {};

  const fields = { codeModele };
  if (legacy && legacy[0] === model) {
    const suffix = ' x ' + model + ' ' + legacy[1];
    const ville = city.slice(0, -suffix.length).trim();
    if (ville) fields.clientVille = ville;
  }
  // Le formulaire ne demande pas le diamètre. Il reste à confirmer lors de l'appel.
  return fields;
}
