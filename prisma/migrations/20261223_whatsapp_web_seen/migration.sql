-- CreateTable
CREATE TABLE "web_inbox_seen" (
    "entryId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,

    CONSTRAINT "web_inbox_seen_pkey" PRIMARY KEY ("entryId","userId")
);

-- CreateIndex
CREATE INDEX "web_inbox_seen_userId_idx" ON "web_inbox_seen"("userId");

-- AddForeignKey
ALTER TABLE "web_inbox_seen" ADD CONSTRAINT "web_inbox_seen_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "web_inbox_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_inbox_seen" ADD CONSTRAINT "web_inbox_seen_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
