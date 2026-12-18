CREATE TABLE "order_attributions" (
    "uid" UUID NOT NULL,
    "orderId" INTEGER,
    "ref" TEXT NOT NULL,
    "tunnelUrl" TEXT NOT NULL,
    "source" TEXT,
    "medium" TEXT,
    "metaClick" BOOLEAN NOT NULL,
    "campaignId" TEXT,
    "adsetId" TEXT,
    "adId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_attributions_pkey" PRIMARY KEY ("uid"),
    CONSTRAINT "order_attributions_orderId_fkey" FOREIGN KEY ("orderId")
        REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "order_attributions_orderId_key" ON "order_attributions"("orderId");
CREATE INDEX "order_attributions_tunnelUrl_createdAt_idx" ON "order_attributions"("tunnelUrl", "createdAt");
