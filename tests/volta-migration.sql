-- psql -f tests/volta-migration.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_temp, pg_catalog;
SET LOCAL TIME ZONE 'Pacific/Auckland';

CREATE TEMP TABLE products (
  id integer PRIMARY KEY, code text UNIQUE NOT NULL, "codesModele" text[] NOT NULL
);
CREATE TYPE pg_temp."OrderStatus" AS ENUM ('NOUVELLE', 'A_APPELER', 'VALIDEE', 'ANNULEE', 'LIVREE');
CREATE TEMP TABLE orders (
  id integer PRIMARY KEY, "productId" integer REFERENCES products,
  "clientVille" text NOT NULL, "codeModele" text, status pg_temp."OrderStatus" NOT NULL,
  "rdvProgramme" boolean NOT NULL DEFAULT false, articles jsonb,
  "updatedAt" timestamp(3) NOT NULL DEFAULT '2026-01-01 00:00:00',
  "clientAdresse" text DEFAULT 'Rue test', "noteAppelant" text DEFAULT 'Rappeler',
  "sourcePage" text DEFAULT '3_HABILLAGE-VOLANT', "renvoyeAAppelerAt" timestamp DEFAULT '2026-01-02',
  taille text DEFAULT '38', couleur text DEFAULT 'Noir',
  quantite integer DEFAULT 3, montant double precision DEFAULT 28500
);
INSERT INTO products VALUES
  (1, 'HABILLAGE-VOLANT', ARRAY['R1','R2','R3','R4','R5']),
  (2, 'AUTRE', ARRAY['R1','R2','R3','R4','R5']);

INSERT INTO orders (id, "productId", "clientVille", "codeModele", status, "rdvProgramme", articles) VALUES
  (1, 1, 'Bouaké x R1 Rouge Pop', NULL, 'NOUVELLE', false, NULL),
  (2, 1, 'Abidjan x R2 Noir Grip', NULL, 'A_APPELER', false, NULL),
  (3, 1, 'Abidjan x Cocody x R3 Flora', 'R3', 'NOUVELLE', false, '[]'),
  (4, 1, 'Yopougon x R4 Léopard Doré', '', 'A_APPELER', false, 'null'),
  (5, 1, 'Grand-Bassam x R5 Damier Sport', NULL, 'NOUVELLE', false, NULL),
  (6, 2, 'Abidjan x R2 Noir Grip', NULL, 'NOUVELLE', false, NULL),
  (7, NULL, 'Abidjan x R2 Noir Grip', NULL, 'NOUVELLE', false, NULL),
  (8, 1, 'Abidjan x R2 Noir Grip', 'R5', 'A_APPELER', false, NULL),
  (9, 1, 'Abidjan x R2 Noir Grip', NULL, 'NOUVELLE', true, NULL),
  (10, 1, 'Abidjan x R2 Noir Grip', NULL, 'VALIDEE', false, NULL),
  (11, 1, 'Abidjan x R2 Noir Grip', NULL, 'LIVREE', false, NULL),
  (12, 1, 'Abidjan x R2 Noir Grip', NULL, 'ANNULEE', false, NULL),
  (13, 1, 'Abidjan x R2 Noir Grip', NULL, 'NOUVELLE', false, '[{"productId":1},{"productId":2}]'),
  (14, 1, 'Abidjan x R2 Flora', NULL, 'NOUVELLE', false, NULL),
  (15, 1, 'Abidjan x R9 Noir Grip', NULL, 'NOUVELLE', false, NULL),
  (16, 1, 'Abidjan x R2 Noir Grip près de la mairie', NULL, 'A_APPELER', false, NULL),
  (17, 1, ' x R2 Noir Grip', NULL, 'NOUVELLE', false, NULL),
  (18, 1, E' \t x R2 Noir Grip', NULL, 'NOUVELLE', false, NULL),
  (19, 1, 'Abidjan', 'R2', 'A_APPELER', false, NULL),
  (20, 1, 'Abidjan x R3 Flora x R2 Noir Grip', NULL, 'NOUVELLE', false, NULL);

CREATE TEMP TABLE attendu AS SELECT * FROM orders;
UPDATE attendu AS o SET "clientVille" = v.ville, "codeModele" = v.modele
FROM (VALUES (1, 'Bouaké', 'R1'), (2, 'Abidjan', 'R2'), (3, 'Abidjan x Cocody', 'R3'),
             (4, 'Yopougon', 'R4'), (5, 'Grand-Bassam', 'R5')) AS v(id, ville, modele)
WHERE v.id = o.id;

\ir ../prisma/migrations/20261231_volta_modeles_a_appeler/migration.sql

DO $test$
BEGIN
  IF EXISTS (
    SELECT 1 FROM orders o FULL JOIN attendu a USING (id)
    WHERE (to_jsonb(o) - 'updatedAt') IS DISTINCT FROM (to_jsonb(a) - 'updatedAt')
       OR (o.id <= 5 AND o."updatedAt" NOT BETWEEN
           (transaction_timestamp() AT TIME ZONE 'UTC')::timestamp(3) AND
           (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3))
       OR (o.id > 5 AND o."updatedAt" IS DISTINCT FROM a."updatedAt")
  ) THEN
    RAISE EXCEPTION 'Résultat inattendu ou modification hors périmètre';
  END IF;
END;
$test$;

-- Relance de la migration et nouveau cas dont le modèle a disparu du catalogue.
UPDATE products SET "codesModele" = ARRAY['R1','R3','R4','R5'] WHERE id = 1;
INSERT INTO orders (id, "productId", "clientVille", status)
VALUES (21, 1, 'Abidjan x R2 Noir Grip', 'NOUVELLE');
CREATE TEMP TABLE avant_relance AS SELECT * FROM orders;

\ir ../prisma/migrations/20261231_volta_modeles_a_appeler/migration.sql

DO $test$
BEGIN
  IF EXISTS (
    SELECT 1 FROM orders o FULL JOIN avant_relance a USING (id)
    WHERE to_jsonb(o) IS DISTINCT FROM to_jsonb(a)
  ) THEN
    RAISE EXCEPTION 'Relance non idempotente ou code absent du catalogue enregistré';
  END IF;
END;
$test$;
ROLLBACK;
