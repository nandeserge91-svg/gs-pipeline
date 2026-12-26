CREATE TABLE "web_inbox_colors" (
    "id" SERIAL PRIMARY KEY,
    "productId" INTEGER NOT NULL REFERENCES "web_inbox_cards"("productId") ON DELETE CASCADE ON UPDATE CASCADE,
    "label" VARCHAR(50) NOT NULL,
    "photo" BYTEA NOT NULL,
    "mime" VARCHAR(20) NOT NULL
);
CREATE INDEX "web_inbox_colors_productId_id_idx" ON "web_inbox_colors"("productId", "id");
