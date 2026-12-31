-- Le relais VOLTA ajoutait le motif à la ville. Seules les anciennes lignes
-- simples encore à appeler et portant un suffixe exact sont récupérables.
-- Aucun changement de statut : status_history exige un utilisateur réel.
WITH modeles(code, suffixe) AS (
  VALUES ('R1', ' x R1 Rouge Pop'),
         ('R2', ' x R2 Noir Grip'),
         ('R3', ' x R3 Flora'),
         ('R4', ' x R4 Léopard Doré'),
         ('R5', ' x R5 Damier Sport')
)
UPDATE "orders" AS o
SET "clientVille" = left(o."clientVille", -char_length(m.suffixe)),
    "codeModele" = m.code,
    "updatedAt" = statement_timestamp() AT TIME ZONE 'UTC'
FROM "products" AS p CROSS JOIN modeles AS m
WHERE o."productId" = p.id
  AND p.code = 'HABILLAGE-VOLANT'
  AND m.code = ANY(p."codesModele")
  AND o.status IN ('NOUVELLE', 'A_APPELER')
  AND o."rdvProgramme" IS FALSE
  AND (o.articles IS NULL OR o.articles IN ('null'::jsonb, '[]'::jsonb))
  AND (o."codeModele" IS NULL OR o."codeModele" IN ('', m.code))
  AND right(o."clientVille", char_length(m.suffixe)) = m.suffixe
  AND left(o."clientVille", -char_length(m.suffixe)) ~ '[^[:space:]]'
  -- Ne pas interpréter deux motifs successifs comme une adresse certaine.
  AND NOT EXISTS (
    SELECT 1 FROM modeles AS autre
    WHERE right(left(o."clientVille", -char_length(m.suffixe)), char_length(autre.suffixe)) = autre.suffixe
  );
