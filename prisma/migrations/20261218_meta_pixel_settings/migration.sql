CREATE TABLE "meta_pixels" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "pixelId" VARCHAR(25) NOT NULL,
    "observe" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meta_pixels_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "meta_pixels_pixelId_key" ON "meta_pixels"("pixelId");

CREATE TABLE "meta_pixel_products" (
    "productId" INTEGER NOT NULL,
    "metaPixelId" INTEGER NOT NULL,

    CONSTRAINT "meta_pixel_products_pkey" PRIMARY KEY ("productId"),
    CONSTRAINT "meta_pixel_products_productId_fkey" FOREIGN KEY ("productId")
        REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "meta_pixel_products_metaPixelId_fkey" FOREIGN KEY ("metaPixelId")
        REFERENCES "meta_pixels"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "meta_pixel_products_metaPixelId_idx" ON "meta_pixel_products"("metaPixelId");
