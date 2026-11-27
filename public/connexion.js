// Page de retour de la connexion OpenRouter (server.mjs, /connexion/openrouter) : dit ce qui s'est passé, puis se
// ferme si elle a été ouverte par OPPY ; sinon elle ramène à OPPY, qui reprend l'aide au démarrage.
const q = new URLSearchParams(location.search);
const ok = q.get('etat') === 'ok';
const title = document.getElementById('connexion-titre');
const text = document.getElementById('connexion-texte');
const back = document.getElementById('connexion-retour');
title.textContent = ok ? 'Connecté à OpenRouter' : 'Connexion non aboutie';
text.textContent = ok ? 'La clé est enregistrée sur ce PC. Il reste à choisir le modèle dans OPPY.' : (q.get('message') || 'La connexion a échoué. Recommence depuis OPPY.').slice(0, 300);
if (ok) back.href = '/#connexion=openrouter';
// Ouverte par OPPY : la fenêtre principale suit déjà la connexion, celle-ci peut partir.
if (window.opener && ok) { text.textContent += ' Cette fenêtre va se fermer.'; setTimeout(() => window.close(), 1500); }
