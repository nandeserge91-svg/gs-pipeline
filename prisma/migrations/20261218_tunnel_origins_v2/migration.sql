-- Aucune ancienne commande ne devient éligible à la suite de cette migration.
ALTER TABLE "order_attributions"
    ADD COLUMN "originPixelId" VARCHAR(25),
    ADD COLUMN "originProductCode" VARCHAR(80);
