BEGIN;

-- Une correction est une nouvelle version du montant du jour, jamais une
-- deuxième recette. Les noms restent disponibles après désactivation.
CREATE TABLE "daily_caller_totals" (
    "id" SERIAL PRIMARY KEY,
    "requestId" UUID NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "callerId" INTEGER NOT NULL,
    "callerName" TEXT NOT NULL,
    "amount" INTEGER NOT NULL CHECK ("amount" BETWEEN 0 AND 999999999),
    "previousId" INTEGER,
    "actorId" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "daily_caller_totals_requestId_key" ON "daily_caller_totals" ("requestId");
CREATE UNIQUE INDEX "daily_caller_totals_previousId_key" ON "daily_caller_totals" ("previousId");
CREATE UNIQUE INDEX "daily_caller_first_version" ON "daily_caller_totals" ("day", "callerId") WHERE "previousId" IS NULL;
CREATE INDEX "daily_caller_totals_day_callerId_id_idx" ON "daily_caller_totals" ("day", "callerId", "id");

COMMIT;
