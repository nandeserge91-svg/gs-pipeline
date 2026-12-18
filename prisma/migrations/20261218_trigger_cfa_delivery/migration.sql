-- Files dédiées au seul pilote. Aucune reprise automatique des ventes historiques.
CREATE TABLE "cfa_notice_keys" (
    "id" INTEGER NOT NULL,
    "privateKey" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cfa_notice_keys_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cfa_notice_keys_singleton" CHECK ("id" = 1)
);

CREATE TABLE "cfa_delivery_notices" (
    "uid" UUID NOT NULL,
    "pixelId" VARCHAR(25) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "claimId" UUID,
    "lastHttp" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "cfa_delivery_notices_pkey" PRIMARY KEY ("uid"),
    CONSTRAINT "cfa_delivery_notices_uid_fkey" FOREIGN KEY ("uid")
        REFERENCES "order_attributions"("uid") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "cfa_delivery_notices_nextAttemptAt_idx" ON "cfa_delivery_notices"("nextAttemptAt");
