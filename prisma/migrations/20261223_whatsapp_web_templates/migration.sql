CREATE TABLE "web_inbox_templates" (
    "id" SERIAL PRIMARY KEY,
    "title" VARCHAR(80) NOT NULL,
    "text" VARCHAR(4000) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1
);

-- Exemples modifiables. Ne pas les recréer si l'équipe les supprime.
INSERT INTO "web_inbox_templates" ("title", "text") VALUES
('Accueil', 'Bonjour et bienvenue ! Quel produit vous intéresse ?'),
('Prix du produit', 'Le prix de {{produit}} est de {{prix}} F CFA. Souhaitez-vous passer commande ?'),
('Livraison', 'Dans quelle ville et quel quartier souhaitez-vous être livré ? Je vous confirmerai les frais et le délai de livraison.'),
('Prise de commande', 'Pour enregistrer votre commande, pouvez-vous me préciser le produit, la quantité souhaitée et votre lieu de livraison ?'),
('Suivi de commande', 'Bonjour ! Pouvez-vous m’indiquer votre numéro de commande pour que je vérifie où en est votre livraison ?');
