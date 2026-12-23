-- CreateTable
CREATE TABLE "web_inbox_threads" (
    "id" SERIAL NOT NULL,
    "account" TEXT NOT NULL,
    "chat" TEXT NOT NULL,
    "name" TEXT,
    "waiting" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "web_inbox_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "web_inbox_entries" (
    "id" SERIAL NOT NULL,
    "threadId" INTEGER NOT NULL,
    "remoteId" TEXT NOT NULL,
    "outgoing" BOOLEAN NOT NULL,
    "text" TEXT NOT NULL,
    "agentId" INTEGER,
    "agentName" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "web_inbox_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "web_inbox_threads_account_updatedAt_idx" ON "web_inbox_threads"("account", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "web_inbox_threads_account_chat_key" ON "web_inbox_threads"("account", "chat");

-- CreateIndex
CREATE INDEX "web_inbox_entries_threadId_id_idx" ON "web_inbox_entries"("threadId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "web_inbox_entries_threadId_remoteId_key" ON "web_inbox_entries"("threadId", "remoteId");

-- AddForeignKey
ALTER TABLE "web_inbox_entries" ADD CONSTRAINT "web_inbox_entries_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "web_inbox_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "web_inbox_sessions" (
    "id" TEXT NOT NULL,
    "encrypted" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "web_inbox_sessions_pkey" PRIMARY KEY ("id")
);
