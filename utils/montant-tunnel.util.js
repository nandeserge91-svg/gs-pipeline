// 💰 Montant envoyé par un tunnel de vente (africastoresh.site), transmis par le Google Sheet.
//
// Règle du client (14/12/2026) : le prix du tunnel fait foi dans AFGestion, même si le produit existe
// déjà avec un autre prix. Le module WordPress du tunnel envoie « montant_total » : le total de la
// commande en FCFA, tel qu'il l'a enregistré au prix du tunnel. Tout montant positif est accepté, sans borne.
// Sans montant utilisable (absent, vide, pas un nombre, 0), AFGestion calcule comme avant avec la fiche
// produit (calculatePriceByQuantity).
//
// Acceptés : 4900, "4900", "4 900", "4900 F", "4900 FCFA". Refusés : "4,900" (virgule ambiguë), "0", "-5", "abc".
export function lireMontantTunnel(valeur) {
  if (valeur === null || valeur === undefined || typeof valeur === 'boolean') {
    return null;
  }

  const texte = String(valeur)
    .replace(/[\s  ]+/g, '') // espaces, y compris insécables, entre les milliers
    .replace(/(?:F|FCFA|CFA|XOF)$/i, ''); // devise éventuelle en fin de texte

  if (!/^\d+(?:\.\d+)?$/.test(texte)) {
    return null;
  }

  const montant = Math.round(Number(texte));
  return Number.isFinite(montant) && montant > 0 ? montant : null;
}
