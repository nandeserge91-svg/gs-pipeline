-- Seule la référence du message est conservée. Les fichiers restent sur WhatsApp.
ALTER TABLE "web_inbox_entries" ADD COLUMN "photoId" TEXT;
