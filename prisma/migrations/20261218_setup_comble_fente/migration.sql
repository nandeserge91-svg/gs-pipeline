-- Le pixel public de Comble-Fente Auto. Le pixel général du site mesure les visites.
-- Une configuration préalable ne doit jamais être remplacée par la migration.
DO $$
DECLARE
    target_id INTEGER;
    product_id INTEGER;
    public_pixel CONSTANT TEXT := '2612242149232968';
    tunnel CONSTANT TEXT := 'https://africastoresh.site/comble-fente-auto/';
BEGIN
    IF EXISTS (SELECT 1 FROM "meta_pixels" WHERE "pixelId" = public_pixel)
       OR EXISTS (SELECT 1 FROM "meta_pixel_tunnels" WHERE "url" = tunnel) THEN
        RETURN;
    END IF;

    -- Même code que la balise Comble_fente du formulaire. Si absent ou ambigu,
    -- garder le brouillon pour que l'administrateur choisisse le produit.
    SELECT MIN(id) INTO product_id FROM "products"
    WHERE upper(trim(code)) = 'COMBLE_FENTE'
    HAVING COUNT(*) = 1 AND bool_and(actif);

    IF EXISTS (SELECT 1 FROM "meta_pixel_products" WHERE "productId" = product_id) THEN
        product_id := NULL;
    END IF;

    INSERT INTO "meta_pixels" ("name", "pixelId", "observe", "updatedAt")
    VALUES ('Comble-Fente Auto', public_pixel, product_id IS NOT NULL, CURRENT_TIMESTAMP)
    RETURNING id INTO target_id;

    INSERT INTO "meta_pixel_tunnels" ("url", "metaPixelId") VALUES (tunnel, target_id);
    IF product_id IS NOT NULL THEN
        INSERT INTO "meta_pixel_products" ("productId", "metaPixelId") VALUES (product_id, target_id);
    END IF;
END $$;
