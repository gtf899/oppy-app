#!/bin/sh
# Lance OPPY (Linux, macOS). Usage : sh Lancer-OPPY.sh
# Aucune installation globale ni droit administrateur. Premier essai : sh Installer-OPPY.sh
set -eu
ici=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ici"

# Meme ordre que le lanceur Windows : Node de cette installation, Node de la suite, Node du systeme.
node=""
for c in "$ici/data/node/bin/node" "$ici/../runtime/node/bin/node"; do
  if [ -x "$c" ]; then node=$c; break; fi
done
if [ -z "$node" ] && command -v node >/dev/null 2>&1; then node=$(command -v node); fi

if [ -z "$node" ]; then
  printf '%s\n' "OPPY a besoin de Node.js 22.13 ou plus récent, absent de cet ordinateur." >&2
  printf '%s\n' "Pour l'installer sans droits administrateur, dans ce dossier : sh Installer-OPPY.sh" >&2
  printf '%s\n' "Ou classiquement : https://nodejs.org (OPPY needs Node.js 22.13+)." >&2
  exit 1
fi
if ! "$node" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' 2>/dev/null; then
  printf '%s\n' "Node.js 22.13 ou plus récent est requis (trouvé : $("$node" -v)). Lance : sh Installer-OPPY.sh" >&2
  exit 1
fi

"$node" scripts/preflight.mjs
exec "$node" server.mjs
