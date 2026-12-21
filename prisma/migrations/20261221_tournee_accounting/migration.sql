BEGIN;

-- Les anciennes écritures de date différente sont toutes des remboursements.
ALTER TABLE "daily_entries" ADD COLUMN "beforeClose" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "closed_deliveries" ADD COLUMN "supplement" JSONB;

-- Un client peut également régler au bureau après le départ de sa tournée.
ALTER TABLE "daily_entries"
  DROP CONSTRAINT "daily_entries_dates_check",
  ADD CONSTRAINT "daily_entries_dates_check" CHECK (
    "booked" = "day" OR ("kind" IN ('RECEIPT', 'DIRECT') AND "booked" > "day")
  );

COMMIT;
