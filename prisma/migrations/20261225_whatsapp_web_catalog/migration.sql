CREATE TABLE "web_inbox_cards" (
    "productId" INTEGER PRIMARY KEY REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "published" BOOLEAN NOT NULL DEFAULT FALSE,
    "description" VARCHAR(800) NOT NULL DEFAULT '',
    "photo" BYTEA,
    "mime" VARCHAR(20),
    "version" INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE "web_inbox_orders" (
    "orderId" INTEGER PRIMARY KEY REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "threadId" INTEGER NOT NULL REFERENCES "web_inbox_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "requestId" UUID NOT NULL
);
CREATE UNIQUE INDEX "web_inbox_orders_requestId_key" ON "web_inbox_orders"("requestId");
CREATE INDEX "web_inbox_orders_threadId_idx" ON "web_inbox_orders"("threadId");
