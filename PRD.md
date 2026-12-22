# Roadmap

- [TrackDidia piloté avec un assistant](specs/todo/assistant-driven.md) — plan pour que l’assistant
  prépare la journée, la soirée et la semaine, avec journal des actions, annulation et droits par
  client. Le code est livré ([docs/assistant.md](docs/assistant.md)) ; restent M0 et les
  vérifications dans l’application installée.
- [Changer de fournisseur IA](specs/todo/ai-provider-switching.md) — plan pour passer en un clic de
  Claude à ChatGPT ou OpenRouter, avec les abonnements existants. Rien n’est encore livré.
- [Audit UX pour la refonte 2027](specs/todo/ux-audit-2027.md) — constats, priorités et direction
  proposée. À valider; rien n’est encore livré.
- [Project Planned Tasks](specs/done/project-planned-tasks.md) — file d’actions planifiées
  par projet, avec promotion contrôlée vers la prochaine action. Implémenté.
- [Triage d’emails multi-comptes](specs/done/email-triage.md) — collecte locale, tri IA et
  création contrôlée de tâches GTD pour Gmail, Microsoft 365 et Yahoo. Implémenté puis retiré
  (2026-10-12) au profit du pont MCP: un client LLM lit les courriels et ajoute les tâches dans
  l’Inbox via `add_tasks`.

Voici le plan que je te recommande pour la suite, dans un ordre qui garde l’app utilisable très vite tout en collant à ton process réel.

Prochaine étape: solidifier le quotidien

Finaliser le flow Aujourd’hui pour qu’il soit ton vrai point d’entrée chaque matin et chaque soir.
Ajouter des indicateurs plus concrets: progression du jour, champs obligatoires manquants, rappel visuel matin/soir, statut clair à faire / en cours / clôturé.
Ajouter un petit module de notes structurées pour le matin et le soir: intention, top priorités, leçon du jour, focus de demain.
Ajouter export local simple de secours (JSON ou CSV) avant toute sync cloud.
Étape 2: revue hebdomadaire

Construire le module Semaine à partir des données quotidiennes.
Reprendre les agrégations de ton Excel: sommeil, TRC, temps d’écran, pomodoris, discipline, tâches, score hebdo.
Permettre les valeurs mixtes: certaines calculées automatiquement, d’autres saisies à la main.
Ajouter le rituel du dimanche: clôturer la semaine passée, noter apprentissages, préparer la suivante.
Étape 3: revue mensuelle + objectifs annuels

Ajouter le module Mois pour la clôture du premier samedi du mois.
Ajouter le module Objectifs annuels avec structure par dimension de vie, métrique cible, état actuel, progression mensuelle.
Permettre l’évaluation mensuelle de chaque objectif avec notes, score, tendance, blocages.
Lier objectifs annuels <-> stats hebdo <-> habitudes quotidiennes pour que tu voies ce qui nourrit vraiment tes objectifs.
Étape 4: import de l’Excel

Créer un import guidé du fichier Excel pour récupérer l’historique 2025.
Importer au minimum les feuilles Daily, Principes de vie - Journalier, Tracking Hebdomadaire, Objectifs personnels.
Ajouter un écran de mapping/validation pour vérifier les colonnes avant import.
Gérer l’import en mode “aperçu puis confirmation”, pour éviter de polluer la base si une colonne est mal interprétée.
Étape 5: IA utile au process

Faire passer l’IA d’un simple coach à un vrai assistant de rituel.
Matin: proposer intention, priorités et points de vigilance selon la tendance récente.
Soir: résumer la journée, détecter les écarts, proposer un ajustement concret pour demain.
Hebdo/mensuel: générer une synthèse, pointer les signaux faibles, relier comportement quotidien et objectifs annuels.
Étape 6: sync et fiabilité

Ajouter sauvegarde/restauration locale d’abord.
Puis ajouter option Supabase: sync multi-device, historique, backup distant.
Prévoir un mode clair local only vs local + sync.
Gérer les conflits simplement, par date et dernière modification, avant d’aller vers quelque chose de plus complexe.
Ordre conseillé de livraison

Finir et fiabiliser le quotidien
Ajouter la semaine
Ajouter le mois + les objectifs annuels
Ajouter l’import Excel
Ajouter l’IA avancée
Ajouter la sync Supabase
