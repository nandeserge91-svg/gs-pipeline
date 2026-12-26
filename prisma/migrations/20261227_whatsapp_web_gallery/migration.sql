CREATE TABLE "web_inbox_card_photos" (
    "productId" INTEGER NOT NULL REFERENCES "web_inbox_cards"("productId") ON DELETE CASCADE ON UPDATE CASCADE,
    "position" INTEGER NOT NULL CHECK ("position" BETWEEN 1 AND 4),
    "photo" BYTEA NOT NULL,
    "mime" VARCHAR(20) NOT NULL,
    PRIMARY KEY ("productId", "position")
);
