CREATE TABLE "meta_pixel_tunnels" (
    "url" VARCHAR(500) NOT NULL,
    "metaPixelId" INTEGER NOT NULL,

    CONSTRAINT "meta_pixel_tunnels_pkey" PRIMARY KEY ("url"),
    CONSTRAINT "meta_pixel_tunnels_metaPixelId_fkey" FOREIGN KEY ("metaPixelId")
        REFERENCES "meta_pixels"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "meta_pixel_tunnels_metaPixelId_idx" ON "meta_pixel_tunnels"("metaPixelId");
