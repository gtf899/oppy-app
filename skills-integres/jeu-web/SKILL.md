---
name: jeu-web
description: Comment faire un jeu dans le navigateur (canvas, HTML/JS) vraiment jouable et agréable : boucle, contrôles, difficulté, feedback, test avec un bot. À charger pour tout jeu (Snake, Flappy Bird, Pong, Tetris…).
---

# Faire un jeu web jouable

Charge aussi « developpeur-expert » pour la méthode générale. Ici : ce qui rend un jeu bon.

## Structure (un fichier .html)
- `<canvas>` centré, taille fixe logique (ex. 480×640) mise à l'échelle par CSS ; fond sombre propre.
- États : `menu` → `jeu` → `perdu` (→ `menu`). Le jeu attend la première entrée, il ne démarre jamais seul.
- Boucle : `requestAnimationFrame`, mise à jour à pas fixe (accumulateur de 1/60 s) ou delta-time borné à 50 ms. Jamais de vitesse liée au taux de rafraîchissement.
- Entrées : clavier (flèches ET WASD / espace), clic ou toucher. Ignore les répétitions de touche.
- Score, meilleur score (localStorage dans un try/catch), bouton Rejouer, touche R.

## Réglage du « game feel » (valeurs de départ, à ajuster en jouant)
- **Snake** : grille 20×20, une case = 24 px, 8 déplacements par seconde au départ, +0,3 par pomme jusqu'à 16 ; interdire le demi-tour ; mémoriser la direction demandée entre deux pas (file de 2) ; pomme jamais sur le serpent ; collision murs et corps ; petit effet à la pomme.
- **Flappy Bird** : oiseau 34 px ; gravité ~1500 px/s², impulsion de saut ~ -420 px/s (monte d'environ 2 hauteurs) ; ouverture entre tuyaux ~3,5 hauteurs d'oiseau ; défilement ~160 px/s ; écart horizontal ~220 px ; premier tuyau à plus de 1,2 s ; hitbox un peu plus petite que le dessin.
- **Pong** : balle qui accélère de 3 % à chaque rebond, angle selon l'endroit touché sur la raquette ; IA qui rate parfois.
- **Tetris** : chute 1 ligne par 0,8 s qui accélère par niveau ; rotation avec « wall kick » simple ; aperçu de la pièce suivante ; lignes complètes qui clignotent.
- Difficulté progressive : jamais de mur de difficulté avant 30 secondes de jeu.

## Plaisir de jeu
- Chaque action a un retour : léger tremblement, particules, flash, petit son (WebAudio, quelques lignes, volume bas, pas obligatoire).
- Texte lisible (≥ 18 px), contraste fort, instructions affichées à l'écran de départ.
- Pas de dépendances externes, pas d'image à télécharger : tout dessiné au canvas.

## Test obligatoire (c'est ce qui sépare un vrai jeu d'une démo cassée)
1. Serveur local (« python -m http.server 8765 » en arrière-plan), ouvrir http://localhost:8765/jeu.html.
2. Capture de l'écran de départ ; appuyer sur la touche de départ ; 3 captures espacées de 400 ms pendant le jeu.
3. Console du navigateur : aucune erreur.
4. Expose l'état utile dans `window.__jeu` (position, score, état) et lis-le avec browser_evaluate.
5. Écris un petit bot de test (dans la page ou en JS évalué) qui joue seul pendant 30 secondes :
   - Snake : se dirige vers la pomme sans se mordre ; doit manger au moins 5 pommes.
   - Flappy : saute quand l'oiseau passe sous le milieu de l'ouverture ; doit passer au moins 10 tuyaux.
   Si le bot échoue, le jeu est injouable : règle les constantes et recommence.
6. Teste aussi : perdre exprès, rejouer 3 fois de suite, redimensionner la fenêtre.
7. Dans ton rapport final : valeurs réglées, résultat du bot (ex. « 12 tuyaux passés en 30 s »), ce qui reste à améliorer.
