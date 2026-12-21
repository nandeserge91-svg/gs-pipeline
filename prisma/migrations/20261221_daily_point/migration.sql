BEGIN;

-- CreateTable
CREATE TABLE "daily_entries" (
    "id" SERIAL NOT NULL,
    "requestId" UUID NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "booked" VARCHAR(10) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "driverId" INTEGER,
    "driverName" TEXT NOT NULL DEFAULT '',
    "value" INTEGER NOT NULL,
    "receiver" VARCHAR(80) NOT NULL DEFAULT '',
    "mode" VARCHAR(32) NOT NULL DEFAULT '',
    "note" VARCHAR(250) NOT NULL DEFAULT '',
    "actorId" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "daily_entries_value_check" CHECK ("value" > 0),
    CONSTRAINT "daily_entries_kind_check" CHECK (
      ("kind" IN ('RECEIPT','DIRECT','DEDUCTION') AND "driverId" IS NOT NULL)
      OR ("kind" IN ('NANDE','SHIPPING','EXPENSE','INCOME','UTB') AND "driverId" IS NULL)
    ),
    CONSTRAINT "daily_entries_dates_check" CHECK (
      "booked" = "day" OR ("kind" = 'RECEIPT' AND "booked" > "day")
    )
);

-- CreateTable
CREATE TABLE "daily_closures" (
    "day" VARCHAR(10) NOT NULL,
    "verified" BIGINT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "note" VARCHAR(250) NOT NULL,
    "actorId" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_closures_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE "daily_debts" (
    "day" VARCHAR(10) NOT NULL,
    "driverId" INTEGER NOT NULL,
    "driverName" TEXT NOT NULL,
    "initial" BIGINT NOT NULL,

    CONSTRAINT "daily_debts_pkey" PRIMARY KEY ("day","driverId"),
    CONSTRAINT "daily_debts_initial_check" CHECK ("initial" > 0)
);

-- CreateTable
CREATE TABLE "closed_deliveries" (
    "orderId" INTEGER NOT NULL,
    "day" VARCHAR(10) NOT NULL,

    CONSTRAINT "closed_deliveries_pkey" PRIMARY KEY ("orderId")
);

-- CreateIndex
CREATE UNIQUE INDEX "daily_entries_requestId_key" ON "daily_entries"("requestId");

-- CreateIndex
CREATE INDEX "daily_entries_day_driverId_idx" ON "daily_entries"("day", "driverId");

-- CreateIndex
CREATE INDEX "daily_entries_booked_idx" ON "daily_entries"("booked");

-- CreateIndex
CREATE INDEX "closed_deliveries_day_idx" ON "closed_deliveries"("day");

-- AddForeignKey
ALTER TABLE "daily_debts" ADD CONSTRAINT "daily_debts_day_fkey" FOREIGN KEY ("day") REFERENCES "daily_closures"("day") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "closed_deliveries" ADD CONSTRAINT "closed_deliveries_day_fkey" FOREIGN KEY ("day") REFERENCES "daily_closures"("day") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
