// Commands that never end on their own (a development server, a watcher). Sent to run_command they hold the
// whole turn until the time limit: on the real bench of 30/10 a one-file game was written, then « served » in
// the foreground until the 180 s limit, and the work never finished. They belong to start_background.
//
// The test is on each piece of a command line (split on ; && || | and new lines). A piece already sent to the
// background (Start-Process, Start-Job, nohup, a trailing &) or bounded by `timeout` is left alone. A false
// alarm costs one step: start_background runs the same command and read_background reads its output.

const SERVERS = [
  /^(?:py|python3?)(?:\s+-\w+)*\s+-m\s+(?:http\.server|SimpleHTTPServer)\b/,
  /^php\s+-S\b/,
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|watch|preview)(?:\s|$)/,
  /^(?:npx\s+(?:-y\s+|--yes\s+)?)?(?:serve|http-server|live-server|nodemon|browser-sync)(?:\s|$)/,
  /^(?:npx\s+(?:-y\s+|--yes\s+)?)?vite(?:\s+(?:dev|serve|preview))?(?:\s+-{1,2}[\w-]+(?:[ =]\S+)?)*\s*$/,
  /^(?:npx\s+)?(?:next|nuxt|astro)\s+(?:dev|start)\b/,
  /^(?:npx\s+)?(?:webpack|webpack-dev-server)\s+(?:serve|--watch)\b/,
  /^(?:npx\s+)?ng\s+serve\b/,
  /^flask\s+run\b/, /^(?:python3?\s+-m\s+)?(?:uvicorn|gunicorn|hypercorn)\s/, /^streamlit\s+run\b/,
  /\bmanage\.py\s+runserver\b/,
  /^(?:npx\s+)?(?:tsc|jest|webpack|rollup|esbuild|sass|tailwindcss|nodemon)\b.*\s(?:--watch|-w)(?:\s|$)/,
  /^node\s+(?:--\S+\s+)*(?:\S*[\\/])?(?:server|app)\.[cm]?js(?:\s|$)/,
  /^(?:dotnet\s+watch|cargo\s+watch|air|deno\s+task\s+dev)\b/,
].map(re => new RegExp(re.source, 'i'));
const DETACHED = /^(?:start-process|start-job|start\s|nohup\s|setsid\s|timeout\s|gtimeout\s)/i;

/** The piece of `command` that starts a server or watcher, or null. */
export function longRunning(command) {
  const pieces = String(command || '').split(/\r?\n|;|&&|\|\||\|/).map(p => p.trim().replace(/^&\s*/, '')).filter(Boolean);
  for (const raw of pieces) {
    const piece = raw.replace(/^(?:cd|set-location|sl|pushd)\s+\S+\s*$/i, '');
    // A lone & left in a piece (« npm run dev & sleep 2 ») sends it to the background in a POSIX shell.
    if (!piece || DETACHED.test(piece) || /&/.test(piece)) continue;
    const plain = piece.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ');
    // node --check / --test / -e … reads or tests a file and ends (banc du 06/11 : « node --check server.js » pris pour un serveur).
    if (/^node\s(?:.*\s)?(?:--check|-c|--test|-e|--eval|-p|--print|--version|-v)(?:\s|$)/i.test(plain)) continue;
    if (SERVERS.some(re => re.test(plain))) return raw;
  }
  return null;
}

export const LONG_RUNNING_NOTE = piece => `« ${piece.slice(0, 120)} » lance un serveur ou un programme qui ne s’arrête pas tout seul : ` +
  `avec run_command, tu attendrais jusqu’au délai sans rien voir. Lance-le avec start_background, attends qu’il soit prêt avec read_background, ` +
  `vérifie-le (par exemple une requête sur son adresse), puis arrête-le avec stop_background quand tu as fini. Rien n’a été lancé.`;

// A command that reached its time limit: say what usually causes it, so the next try is different.
export const TIMEOUT_NOTE = 'La commande a dépassé le délai et a été arrêtée. Si c’est un serveur, un jeu ou une fenêtre qui reste ouverte, ' +
  'lance-la avec start_background. Si elle attendait une saisie (question, confirmation, mot de passe), rends-la non interactive ' +
  '(option --yes, -y, -Force, entrée fournie par un fichier). Si elle est seulement longue, augmente timeout_s ou découpe-la.';
