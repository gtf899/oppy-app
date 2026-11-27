// Banc gratuit : rien ne doit pouvoir atteindre un fournisseur payant (Anthropic, OpenRouter,
// OpenAI…) ni utiliser la connexion de l'utilisateur à Claude Code ou à OpenCode.
// Trois verrous, appliqués par chaque lanceur avant tout appel au modèle :
//   1. assertLocalUrl : le routeur doit être en HTTP sur 127.0.0.1, localhost ou ::1 ;
//   2. freeEnv : les clés d'API, jetons et réglages de fournisseurs hérités sont retirés de l'environnement ;
//   3. localGate : un relais sur 127.0.0.1 qui ne parle qu'au routeur local, refuse les requêtes
//      en forme de proxy (« GET http://ailleurs/… ») et compte ce qui passe.
import fs from 'node:fs';
import http from 'node:http';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function assertLocalUrl(value, what = 'Le routeur') {
  let url;
  try { url = new URL(value); } catch { throw new Error(`Banc gratuit : ${what} a une adresse invalide (${value}).`); }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password)
    throw new Error(`Banc gratuit : ${what} doit être local (http://127.0.0.1:…). Adresse refusée : ${value}.`);
  return url;
}

// Variables qui peuvent ouvrir l'accès à un service payant ou à un compte de l'utilisateur.
const SENSITIVE = [
  /API_KEY/i, /AUTH_TOKEN/i, /ACCESS_TOKEN/i, /SECRET/i, /^ANTHROPIC_/i, /^CLAUDE_CODE_/i, /^CLAUDE_CONFIG_DIR$/i,
  /^OPENAI_/i, /^OPENROUTER_/i, /^AZURE_/i, /^AWS_/i, /^GOOGLE_/i, /^GEMINI_/i, /^VERTEX/i, /^GROQ_/i,
  /^MISTRAL_/i, /^DEEPSEEK_/i, /^XAI_/i, /^TOGETHER_/i, /^FIREWORKS_/i, /^CEREBRAS_/i, /^HF_TOKEN$/i,
  /^GITHUB_TOKEN$/i, /^GH_TOKEN$/i, /^COPILOT_/i, /^OPENCODE_/i, /^(OPPY|NOEUD|ATELIER)_(API_KEY|ROUTER)$/i,
];

export function freeEnv(extra = {}, env = process.env) {
  const clean = {};
  for (const [key, value] of Object.entries(env)) if (!SENSITIVE.some(re => re.test(key))) clean[key] = value;
  return { ...clean, ...extra };
}

// Le banc OPPY tourne dans ce processus : on retire aussi les clés de process.env.
export function scrubProcessEnv(env = process.env) {
  for (const key of Object.keys(env)) if (SENSITIVE.some(re => re.test(key))) delete env[key];
}

// Configuration OpenCode : seuls des fournisseurs dont l'adresse est locale, et le modèle
// (ainsi que small_model) doit venir de l'un d'eux.
export function assertOpenCodeConfigLocal(config) {
  const providers = config.provider || {};
  const enabled = config.enabled_providers;
  if (!Array.isArray(enabled) || !enabled.length) throw new Error('Banc gratuit : la configuration OpenCode doit limiter enabled_providers aux fournisseurs locaux.');
  for (const id of enabled) {
    const baseURL = providers[id]?.options?.baseURL;
    if (!baseURL) throw new Error(`Banc gratuit : le fournisseur OpenCode « ${id} » n'a pas d'adresse locale explicite.`);
    assertLocalUrl(baseURL, `Le fournisseur OpenCode « ${id} »`);
  }
  for (const field of ['model', 'small_model']) {
    if (!config[field]) continue;
    const provider = String(config[field]).split('/')[0];
    if (!enabled.includes(provider)) throw new Error(`Banc gratuit : ${field} (${config[field]}) ne vient pas d'un fournisseur local.`);
  }
  if (config.share && config.share !== 'disabled') throw new Error('Banc gratuit : le partage OpenCode doit être désactivé.');
  return config;
}

export function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

// Relais local vers le routeur. Les en-têtes d'authentification ne sont pas transmis
// (le routeur n'en a pas besoin) et tout ce qui n'est pas un chemin relatif est refusé.
export async function localGate(target) {
  const to = assertLocalUrl(target);
  const stats = { requests: 0, refused: 0, paths: {} };
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith('/')) { stats.refused++; res.writeHead(403).end('Banc gratuit : requête refusée.'); return; }
    stats.requests++; const key = req.url.split('?')[0]; stats.paths[key] = (stats.paths[key] || 0) + 1;
    const headers = { ...req.headers, host: to.host };
    for (const h of ['authorization', 'x-api-key', 'anthropic-api-key', 'cookie']) delete headers[h];
    const out = http.request({ hostname: to.hostname.replace(/^\[|\]$/g, ''), port: to.port || 80, path: req.url, method: req.method, headers }, upstream => {
      res.writeHead(upstream.statusCode || 502, upstream.headers); upstream.pipe(res);
    });
    out.on('error', error => { if (!res.headersSent) res.writeHead(502); res.end(`Routeur local injoignable : ${error.message}`); });
    req.pipe(out);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`, stats,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }),
  };
}

// Fichier d'événements pour la vue en direct (pont AURORE) : une ligne JSON par événement.
export function liveWriter(tool) {
  const file = process.env.OPPY_BANC_LIVE || process.env.NOEUD_BANC_LIVE || '';
  if (!file) return async () => {};
  return (kind, data = {}) => fs.promises.appendFile(file, JSON.stringify({ kind, tool, ...data }) + '\n').catch(() => {});
}
