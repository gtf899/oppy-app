import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { checkAddon } from '../src/modules.mjs';
import { checkFolder } from '../scripts/check-module.mjs';

const REAL_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');

// A throwaway install: root with its own addons/ and profiles/, isolated from the real ones.
function install(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-mod-'));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}
const env = root => ({ ATELIER_DATA: path.join(root, 'data'), HOME: root, USERPROFILE: root });
const addon = (extra = {}) => ({ label: 'Test', description: 'Un add-on de test.', mcp: { command: 'node', args: ['./s.mjs', '${settings.dir}'] }, settings: { dir: { default: '${DATA}/x' } }, ...extra });

test('un add-on activé devient un serveur MCP, ses réglages et ${DATA} sont remplis', () => {
  const root = install({ 'addons/outil/addon.json': addon(), 'atelier.config.json': { addons: { outil: {} } } });
  const config = loadConfig(root, env(root));
  const server = config.mcpServers.outil;
  assert.equal(server.command, 'node');
  assert.equal(server.args[0], path.join(root, 'addons', 'outil', 's.mjs'));
  assert.equal(path.normalize(server.args[1]), path.join(root, 'data', 'x'));
  assert.deepEqual(config.modules.addons, [{ id: 'outil', status: 'actif', servers: ['outil'] }]);
});

test('un add-on non listé dans le profil n\'est pas chargé', () => {
  const root = install({ 'addons/outil/addon.json': addon(), 'atelier.config.json': { addons: {} } });
  assert.deepEqual(loadConfig(root, env(root)).mcpServers, {});
});

test('enabled: false retire l\'add-on sans le supprimer', () => {
  const root = install({ 'addons/outil/addon.json': addon(), 'atelier.config.json': { addons: { outil: { enabled: false } } } });
  const config = loadConfig(root, env(root));
  assert.deepEqual(config.mcpServers, {});
  assert.equal(config.modules.addons[0].status, 'désactivé');
});

test('un add-on introuvable, invalide ou incomplet est signalé sans empêcher le démarrage', () => {
  const root = install({
    'addons/casse/addon.json': '{ pas du json',
    'addons/sans-mcp/addon.json': { label: 'x', description: 'y' },
    'addons/exige/addon.json': addon({ settings: { cle: {} }, mcp: { command: 'node', args: ['${settings.cle}'] } }),
    'atelier.config.json': { addons: { absent: {}, casse: {}, 'sans-mcp': {}, exige: {} } },
  });
  const byId = Object.fromEntries(loadConfig(root, env(root)).modules.addons.map(a => [a.id, a]));
  assert.equal(byId.absent.status, 'introuvable');
  assert.equal(byId.casse.status, 'invalide');
  assert.equal(byId['sans-mcp'].status, 'invalide');
  assert.equal(byId.exige.status, 'incomplet');
  assert.match(byId.exige.reason, /settings\.cle/);
});

test('needs et platforms : un add-on dont la condition n\'est pas remplie est ignoré', () => {
  const root = install({
    'addons/a/addon.json': addon({ needs: ['b'] }),
    'addons/b/addon.json': addon(),
    'addons/c/addon.json': addon({ platforms: ['plan9'] }),
    'atelier.config.json': { addons: { a: {}, c: {} } },
  });
  const byId = Object.fromEntries(loadConfig(root, env(root)).modules.addons.map(a => [a.id, a]));
  assert.equal(byId.a.status, 'ignoré');
  assert.match(byId.a.reason, /dépend de : b/);
  assert.equal(byId.c.status, 'ignoré');
});

test('plusieurs instances d\'un même add-on, avec leurs propres réglages et surcharges', () => {
  const root = install({
    'addons/pc/addon.json': addon({ settings: { set: { default: 'ia' } }, mcp: { command: 'node', args: ['s', '${settings.set}'], approval: false } }),
    'atelier.config.json': { addons: { pc: { instances: { 'son-pc': { settings: { set: 'ia' } }, 'ton-pc': { settings: { set: 'moi' }, server: { approval: true, label: 'Ton PC' } } } } } },
  });
  const { mcpServers } = loadConfig(root, env(root));
  assert.deepEqual(mcpServers['son-pc'].args, ['s', 'ia']);
  assert.deepEqual(mcpServers['ton-pc'].args, ['s', 'moi']);
  assert.equal(mcpServers['ton-pc'].approval, true);
  assert.equal(mcpServers['son-pc'].approval, false);
  assert.equal(mcpServers['ton-pc'].label, 'Ton PC');
});

test('un profil apporte persona et add-ons ; la config locale a le dernier mot', () => {
  const root = install({
    'addons/outil/addon.json': addon(),
    'profiles/leo/profile.json': { assistant: { name: 'Léo', personaFile: 'persona.md' }, model: { url: 'http://127.0.0.1:9000' }, addons: { outil: {} } },
    'profiles/leo/persona.md': 'Je suis Léo.',
    'atelier.config.json': { profile: 'leo', model: { url: 'http://127.0.0.1:9100' } },
  });
  const config = loadConfig(root, env(root));
  assert.equal(config.assistant.name, 'Léo');
  assert.equal(config.assistant.personaFile, path.join(root, 'profiles', 'leo', 'persona.md'));
  assert.equal(config.model.url, 'http://127.0.0.1:9100');
  assert.ok(config.mcpServers.outil);
  assert.equal(config.modules.profile.id, 'leo');
  // Untouched defaults survive both layers.
  assert.equal(config.port, 4318);
});

test('un profil introuvable donne une erreur claire', () => {
  const root = install({ 'atelier.config.json': { profile: 'fantome' } });
  assert.throws(() => loadConfig(root, env(root)), /Profil « fantome » introuvable/);
});

test('des dossiers externes (addonDirs, ATELIER_ADDONS) complètent ceux du dépôt', () => {
  const outside = install({ 'autre/addon.json': addon() });
  const outside2 = install({ 'encore/addon.json': addon() });
  const root = install({ 'atelier.config.json': { addonDirs: [outside], addons: { autre: {}, encore: {} } } });
  const config = loadConfig(root, { ...env(root), ATELIER_ADDONS: outside2 });
  assert.ok(config.mcpServers.autre && config.mcpServers.encore);
});

test('les serveurs écrits à la main dans le profil gagnent sur ceux d\'un add-on', () => {
  const root = install({
    'addons/outil/addon.json': addon(),
    'atelier.config.json': { addons: { outil: {} }, mcpServers: { outil: { command: 'autre' } } },
  });
  assert.equal(loadConfig(root, env(root)).mcpServers.outil.command, 'autre');
});

test('sans aucun fichier, OPPY démarre avec ses valeurs par défaut', () => {
  const root = install({});
  const config = loadConfig(root, env(root));
  assert.equal(config.assistant.name, 'OPPY');
  assert.deepEqual(config.mcpServers, {});
  assert.deepEqual(config.modules.addons, []);
});

test('checkAddon relève les manques', () => {
  assert.deepEqual(checkAddon(addon(), 'ok'), []);
  assert.ok(checkAddon({}, 'ok').length >= 3);
  assert.ok(checkAddon(addon(), 'Mauvais Nom').some(p => /invalide/.test(p)));
});

test('check-module refuse un chemin propre à une machine et un secret', () => {
  const dir = install({ 'a/addon.json': addon({ mcp: { command: 'C:\\Users\\moi\\outil.exe' } }) });
  assert.ok(checkFolder(path.join(dir, 'a')).problems.some(p => /propre à une machine/.test(p)));
  const dir2 = install({ 'b/addon.json': addon({ mcp: { command: 'node', env: { X: 'api_key=abcdef1234567890abcd' } } }) });
  assert.ok(checkFolder(path.join(dir2, 'b')).problems.some(p => /secret/.test(p)));
});

test('tout ce qui est livré avec OPPY passe check-module', () => {
  for (const kind of ['addons', 'profiles']) {
    if (!fs.existsSync(path.join(REAL_ROOT, kind))) continue;
    for (const entry of fs.readdirSync(path.join(REAL_ROOT, kind), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const { problems } = checkFolder(path.join(REAL_ROOT, kind, entry.name));
      assert.deepEqual(problems, [], `${kind}/${entry.name}`);
    }
  }
});

test('un profil privé donne les mêmes serveurs d\'outils que l\'ancien fichier unique', { skip: !fs.existsSync(path.join(REAL_ROOT, 'profiles', 'mia')) && 'profil personnel absent de la livraison' }, () => {
  const config = loadConfig(REAL_ROOT, { ...process.env, ATELIER_CONFIG: path.join(REAL_ROOT, 'config', 'suite-mia.json') });
  // Only on the installation that has a private profile: it loads, names its assistant, declares its tool servers,
  // and every add-on it uses is active. Nothing of its content is written here (this file is public).
  assert.ok(typeof config.assistant.name === 'string' && config.assistant.name.trim());
  assert.ok(Object.keys(config.mcpServers).length > 0);
  assert.ok(Object.values(config.mcpServers).every(server => server && (server.command || server.url)));
  assert.ok(config.modules.addons.every(a => a.status === 'actif'));
});

test('longTools : vide par défaut, repris du profil quand il en déclare', () => {
  const bare = install({});
  assert.deepEqual(loadConfig(bare, env(bare)).longTools, []);
  const withTools = install({ 'profiles/p/profile.json': { longTools: ['faire_video'] }, 'atelier.config.json': { profile: 'p' } });
  assert.deepEqual(loadConfig(withTools, env(withTools)).longTools, ['faire_video']);
});
