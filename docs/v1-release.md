# OPPY V1 : configuration, connexions et périmètre

Cette note décrit le contrat de la version 1.0.0 préparée le 7 novembre 2026. Elle distingue les fonctions livrées des validations à réaliser avec les services réels. Le code autonome est sous licence Apache 2.0.

## Connexions aux modèles

Les serveurs locaux proposés sont Ollama, LM Studio, llama.cpp, Jan, vLLM et KoboldCpp. Les API compatibles OpenAI se configurent aussi par une adresse personnalisée.

| Fournisseur | Connexion | Protocole |
|---|---|---|
| OpenRouter | Clé API ou connexion par navigateur existante | Compatible OpenAI |
| OpenAI, Mistral, Groq, DeepSeek, xAI | Clé API | Compatible OpenAI |
| Google Gemini | Clé API | Route de compatibilité OpenAI de Gemini |
| Anthropic Claude | Clé API | Messages natif, streaming, appels/résultats d’outils et images |

Les connexions enregistrées ont un nom et un modèle par défaut. On peut les tester, les modifier, les supprimer et en activer une sans redémarrer ; la connexion active est reprise au démarrage suivant. Elles sont conservées séparément du profil d’origine dans `data/connections.json`. La page reçoit l’état de présence des clés, jamais leur valeur.

Les clés restent en clair dans les données locales ; les permissions du compte système protègent ces fichiers. Un abonnement de chat n’accorde pas automatiquement un accès API. Seule la connexion par navigateur OpenRouter est proposée ; aucun accès aux abonnements ChatGPT ou Claude n’est promis. Les intégrations sont testées avec des réponses simulées, sans appel payant aux fournisseurs réels.

OpenAI est utilisé avec Chat Completions : certains modèles et outils qui demandent l’API Responses ne sont pas pris en charge. Pour Claude, les blocs de raisonnement signés nécessaires à une suite d’appels d’outils sont gardés en mémoire pendant l’exécution, sans être enregistrés dans l’historique ; ils ne survivent donc pas au redémarrage. Les comportements et capacités effectives varient selon le modèle choisi.

## Instructions de l’assistant

Les réglages permettent de nommer l’assistant, d’écrire son prompt système, de compléter ou remplacer la base de personnalité et d’ajouter des instructions distinctes pour Discuter et Travailler. Les règles de fonctionnement, consignes de projet et limites de permissions restent appliquées. Les changements prennent effet au prochain tour, sans réécrire les messages de l’historique.

Le fichier `data/customization.json` conserve les choix et ne modifie pas le profil source, notamment les profils privés propres à la suite. Pour sauvegarder l’installation, conserver ce fichier avec tout le dossier `data/`.

## Outils et MCP

Les outils intégrés présentent leur description et leur schéma d’entrée. On peut adapter la description, activer ou désactiver un outil et choisir ses modes d’utilisation. Le schéma de l’outil intégré reste lié à son implémentation ; pour ajouter une nouvelle capacité exécutable, connecter un serveur MCP.

Un serveur MCP peut être ajouté, modifié, désactivé ou supprimé depuis les réglages : commande, arguments, dossier et variables d’environnement pour stdio ; adresse et en-têtes pour HTTP/SSE. Les réglages de modes, délai et demande d’autorisation accompagnent chaque serveur. Les en-têtes et variables sont masqués lors de la consultation ; un champ masqué laissé vide conserve sa valeur, sa suppression explicite l’efface.

L’import accepte les enveloppes `mcpServers`, `servers` et `mcp`, y compris les commandes locales sous forme de tableau et les adresses distantes des configurations OpenCode. La validation du lot précède son enregistrement. Un serveur provenant d’un profil peut être retiré par une surcharge locale ; le fichier source est conservé.

MCP étend les droits disponibles : choisir des serveurs de confiance et examiner les demandes d’accord. La découverte de toute une place de marché, la connexion OAuth automatique aux serveurs MCP et la compatibilité avec tous les transports tiers ne sont pas promises.

## Inspirations consultées

| Projet | Observation issue de sa documentation | Choix retenu pour OPPY |
|---|---|---|
| OpenCode | Sépare configuration, fournisseurs, instructions et serveurs MCP ; les réglages de différents emplacements ont une priorité explicite. | Une interface de réglages par sujet et des surcharges personnelles préservant le profil source. |
| Continue | Expose les instructions par mode et les politiques d’outils : accord préalable, automatique ou exclusion. | Des instructions pour Discuter et Travailler ; activation des outils distincte des permissions d’exécution. |
| OpenCode MCP | Permet des serveurs locaux ou distants, variables, délais et désactivation. | Des formulaires stdio/HTTP, état de connexion et désactivation sans effacer les paramètres. |

Sources primaires consultées le 7 novembre 2026 : [configuration OpenCode](https://opencode.ai/docs/config/), [serveurs MCP OpenCode](https://opencode.ai/docs/mcp-servers/), [personnalisation de l’agent Continue](https://docs.continue.dev/ide-extensions/agent/how-to-customize), [configuration Continue](https://docs.continue.dev/cli/configuration). Les choix de la troisième colonne sont notre interprétation pour OPPY, pas une revendication de parité.

## Validation et limites

`npm run check`, `npm test`, les parcours navigateur et `npm run verify:dist` vérifient le produit avec des données jetables et des modèles simulés. Le rapport d’installation nomme la plateforme réellement exercée. Les jobs CI Windows, Linux et macOS sont fournis ; ils doivent réussir à distance avant d’être présentés comme une validation GitHub.

La qualité d’une réponse, le raisonnement et l’efficacité des outils dépendent du modèle choisi. Un modèle réel et ses capacités exactes doivent être essayés sur les projets de l’utilisateur. Cette version reste une application personnelle, sans isolation système, authentification multi-utilisateur ou modèle embarqué.
