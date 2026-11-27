# OPPY

<!-- impeccable:product-schema 1 -->

## Platform
web

## Users
Les personnes qui souhaitent discuter ou travailler sur leurs projets depuis
une interface locale, avec un modèle local ou une API distante, un historique
et des permissions visibles.

Le parcours courant s’adresse aussi aux débutants : obtenir une première réponse
avec les boutons visibles, sans connaître de commande, de nom de fichier de
configuration ou l’installation du créateur. La personnalisation reste facultative.

## Product Purpose
Fournir une application autonome de discussion et de travail sur des dossiers
choisis, sans dépendance à OpenCode, Open WebUI ou à la suite d'origine.

## Capabilities and Constraints
- Distribution 1.0.0, Node.js 22.13+ ; Windows vérifié localement, tests de portabilité prévus pour Linux et macOS.
- Deux modes : Discuter et Travailler ; modèle réglé depuis les Réglages.
- Serveur de modèle externe requis ; aucun poids ni runtime Node embarqué.
- Historique local, sauvegarde/restauration, export, modifications annulables.
- Modes de permission plan, accord et auto ; une commande autorisée possède
  les droits du compte Windows, sans isolation système.
- Voix, SearXNG, MCP, service de présence et compagnon sont optionnels. Le produit démarre sans eux.
- Profil privé d’une installation exclu de l'archive publique ; configuration
  neutre par défaut, réglages privés et données exclus de toute livraison.
- L'authentification multi-utilisateur et la parité avec un agent cloud ne sont pas garanties.
- Code OPPY sous licence Apache 2.0 ; les composants tiers conservent leurs licences.

## Product Principles
Installation autonome vérifiée, périmètre explicite, données locales privées,
erreurs visibles, actions compréhensibles, aucun service facultatif lancé implicitement.
