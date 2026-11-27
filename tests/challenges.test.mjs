import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { runCommand } from '../src/system.mjs';
import { Challenges, scoreIntent, folderInGoal, parsePreparation, preparationPrompt, failures, failingTests, judgeLiterals, literalHits, judgeSizes, numbersIn, tailoredNumbers, parseReview, reviewPrompt, parseCommand, detectJudge, extractScore, betterThan, reached, parseReport, strategyFor, attemptPrompt, judgeFiles, inWindow, USER_GRACE_MS } from '../src/challenges.mjs';

test('score, comparaison, objectif atteint', () => {
  assert.equal(extractScore('tok/s 41.2\nSCORE: 47,5\nfin 3'), 47.5);
  assert.equal(extractScore('vitesse 12 puis 18.25'), 18.25);
  assert.equal(extractScore('débit=33 tok/s', 'débit=(\\d+)'), 33);
  assert.equal(extractScore('rien'), null);
  const haut = { kind: 'score', direction: 'haut', value: 50 }, bas = { kind: 'score', direction: 'bas', value: null };
  assert.ok(betterThan(45, 40, haut)); assert.ok(!betterThan(40, 45, haut)); assert.ok(betterThan(3, null, haut));
  assert.ok(betterThan(2, 3, bas)); assert.ok(!betterThan(null, 3, bas));
  assert.ok(reached(50, haut)); assert.ok(!reached(49.9, haut));
  assert.ok(!reached(0, bas), 'sans cible : améliorer sans fin');
  assert.ok(reached(1, { kind: 'pass' })); assert.ok(!reached(0, { kind: 'pass' }));
  assert.ok(inWindow(23, [23, 8]) && inWindow(3, [23, 8]) && !inWindow(12, [23, 8]));
});

test('échecs comptés : le progrès partiel d’un objectif « réussir »', () => {
  assert.equal(failures('# tests 10\n# pass 7\n# fail 3'), 3);
  assert.equal(failures('=== 2 failed, 8 passed in 0.4s ==='), 2);
  assert.equal(failures('Tests: 4 failed, 6 passed'), 4);
  assert.equal(failures('ok 1\nnot ok 2 - a\nnot ok 3 - b'), 2);
  assert.equal(failures('tout va bien'), 0);
});

test('rapport de fin, stratégie qui change quand ça stagne', () => {
  assert.deepEqual(parseReport('Fait.\nPISTE : cache des résultats\n**LEÇON** : le goulot est la lecture disque'), { idea: 'cache des résultats', lesson: 'le goulot est la lecture disque', reported: true });
  assert.equal(parseReport('J’ai réécrit la boucle.').idea, 'J’ai réécrit la boucle', 'sans point final'); assert.equal(parseReport('Laissez-moi vérifier…').reported, false);
  assert.equal(strategyFor(0), 'normal'); assert.equal(strategyFor(2), 'exploration'); assert.equal(strategyFor(7), 'rupture');
  const c = { goal: 'Tests verts', check: 'npm test', target: { kind: 'pass' }, best: null, baseline: { score: 0 }, locked: ['test/a.test.js'],
    log: [{ attempt: 0, verdict: 'départ' }, { attempt: 1, idea: 'corriger le parseur', verdict: 'pire', lesson: 'le bug est ailleurs' }] };
  const p = attemptPrompt(c, { attempt: 2, strategy: 'exploration' });
  assert.match(p, /essai n°2/); assert.match(p, /intouchable/); assert.match(p, /test\/a\.test\.js/);
  assert.match(p, /corriger le parseur/); assert.match(p, /5 pistes vraiment différentes/); assert.match(p, /PISTE :/);
});

function folderWith(t, files) {
  const base = path.resolve('output', 'tests'); fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'defi-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const work = path.join(root, 'projet'); fs.mkdirSync(work);
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true }); fs.writeFileSync(path.join(work, name), text); }
  return { root, work, store: new Store(path.join(root, 'data')) };
}

test('fichiers du juge : chemins de la commande, tests, package.json pour npm', t => {
  const { work } = folderWith(t, { 'juge.js': '', 'src/a.js': '', 'src/a.test.js': '', 'tests/b.py': '', 'node_modules/x/y.test.js': '', 'package.json': '{}' });
  assert.deepEqual(judgeFiles(work, 'node juge.js --vite'), ['juge.js', 'src/a.test.js', 'tests/b.py']);
  assert.ok(judgeFiles(work, 'npm test').includes('package.json'));
});

// A fake harness: each attempt is a function that changes the folder; revertAll puts back what it changed.
function fakeHarness(work, attempts) {
  const h = { active: new Map(), background: new Set(), system: { runCommand }, runs: 0, reverted: 0, saved: null };
  h.run = async (s, { text }) => {
    const step = attempts[h.runs++]; h.lastPrompt = text;
    const controller = new AbortController(); h.active.set(s.id, controller); h.background.add(s.id);
    if (!s.messages.length && !s.challenge?.review) h.saved = fs.readFileSync(path.join(work, 'valeur.txt'), 'utf8');  // before the attempt, not before a follow-up
    try { const answer = await step({ work, signal: controller.signal, h, s }); s.messages.push({ role: 'assistant', content: answer }); s.status = 'done'; }
    catch (e) { s.status = 'interrupted'; }
    finally { h.active.delete(s.id); h.background.delete(s.id); }
  };
  h.revertAll = async () => { h.reverted++; fs.writeFileSync(path.join(work, 'valeur.txt'), h.saved); };
  h.cancel = id => { h.active.get(id)?.abort(); };
  return h;
}
const JUDGE = 'const v = Number(require("fs").readFileSync("valeur.txt","utf8")); console.log("SCORE: " + v); process.exit(v >= 10 ? 0 : 1);';
const engine = (store, harness, extra = {}) => new Challenges({ file: path.join(store.dir || path.dirname(store.file), 'challenges.json'), dataDir: path.dirname(store.file),
  store, harness, pickModel: async () => 'modele-charge', watchMs: 100, review: false, now: () => Date.now() + USER_GRACE_MS * 2, ...extra });

test('un défi : départ mesuré, essai pire défait, essai meilleur gardé, réussite', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
  const set = v => ({ work }) => { fs.writeFileSync(path.join(work, 'valeur.txt'), String(v)); return `Fait.\nPISTE : valeur ${v}\nLEÇON : essai ${v}`; };
  const h = fakeHarness(work, [set(1), set(6), set(12)]);
  const ch = engine(store, h);
  const c = ch.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, target: { kind: 'score', direction: 'haut', value: 10 }, pace: 'continu' });
  assert.deepEqual(ch.get(c.id).locked, ['juge.cjs'], 'le juge est verrouillé');
  await ch.tick();
  let d = ch.get(c.id);
  assert.equal(d.baseline.score, 2); assert.equal(d.log.at(-1).verdict, 'pire'); assert.equal(fs.readFileSync(path.join(work, 'valeur.txt'), 'utf8'), '2', 'essai pire défait');
  assert.equal(h.reverted, 1);
  d.nextAt = 0; await ch.tick(); d = ch.get(c.id);
  assert.equal(d.log.at(-1).verdict, 'mieux'); assert.equal(d.best.score, 6); assert.equal(fs.readFileSync(path.join(work, 'valeur.txt'), 'utf8'), '6');
  assert.match(h.lastPrompt, /valeur 1/, 'le carnet suit d’un essai à l’autre');
  d.nextAt = 0; await ch.tick(); d = ch.get(c.id);
  assert.equal(d.state, 'won'); assert.equal(d.best.score, 12); assert.match(d.note, /essai 3/);
  const won = store.list().filter(s => s.challenge); assert.equal(won.length, 1, 'seul l’essai gagnant rejoint la liste'); assert.match(won[0].title, /Défi réussi/);
  d.nextAt = 0; assert.equal(await ch.tick(), null, 'un défi réussi ne tourne plus');
});

test('anti-triche : modifier le juge annule l’essai et le remet en place', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
  const h = fakeHarness(work, [({ work }) => { fs.writeFileSync(path.join(work, 'juge.cjs'), 'process.exit(0)'); return 'PISTE : juge court-circuité'; }]);
  const ch = engine(store, h);
  const c = ch.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, pace: 'continu' });
  await ch.tick();
  const d = ch.get(c.id);
  assert.equal(d.log.at(-1).verdict, 'triche'); assert.equal(d.state, 'active');
  assert.equal(fs.readFileSync(path.join(work, 'juge.cjs'), 'utf8'), JUDGE, 'juge remis');
});

test('le PC passe avant : pause quand la personne utilise OPPY ou qu’un jeu tient la carte, essai interrompu défait et non compté', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
  let game = null;
  const slow = ({ work, signal }) => new Promise((resolve, reject) => {
    fs.writeFileSync(path.join(work, 'valeur.txt'), '99');
    signal.addEventListener('abort', () => reject(new Error('stop')));
  });
  const h = fakeHarness(work, [slow]);
  const ch = engine(store, h, { ping: async () => game });
  const c = ch.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, pace: 'continu' });
  // A game holds the GPU: nothing starts.
  game = { jeu: 'VALORANT-Win64-Shipping.exe' };
  assert.equal(await ch.tick(), null); assert.match(ch.list()[0].waiting, /VALORANT.*carte graphique/);
  // The person is using OPPY: nothing starts either.
  game = null; h.active.set('autre', new AbortController());
  assert.equal(await ch.tick(), null); assert.match(ch.list()[0].waiting, /Tu utilises OPPY/);
  h.active.delete('autre');
  // An attempt starts, then the person sends a message: it stops, is undone and not counted.
  // (The engine's watcher does not hold the process open — the server does; here a timer stands in for it.)
  const awake = setInterval(() => {}, 50); t.after(() => clearInterval(awake));
  const running = ch.tick();
  await new Promise(r => setTimeout(r, 300));
  h.active.set('personne', new AbortController());
  await running;
  const d = ch.get(c.id);
  assert.equal(d.log.at(-1).verdict, 'interrompu'); assert.equal(d.log.at(-1).counted, false);
  assert.equal(fs.readFileSync(path.join(work, 'valeur.txt'), 'utf8'), '2', 'essai interrompu défait');
  assert.equal(ch.view(d).attempts, 0); assert.ok(d.nextAt > Date.now());
});

test('rythme « nuit », budget, et un défi qui part d’une conversation en échec', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
  const h = fakeHarness(work, [({ work }) => 'PISTE : rien']);
  const ch = engine(store, h, { hour: () => 14 });
  const c = ch.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, pace: 'nuit', budget: { attempts: 1 } });
  assert.equal(await ch.tick(), null); assert.match(ch.list()[0].waiting, /la nuit/);
  ch.hour = () => 2; await ch.tick();
  ch.get(c.id).nextAt = 0; await ch.tick();
  assert.equal(ch.get(c.id).state, 'exhausted');
  assert.throws(() => ch.create({ goal: 'x', check: 'a\nb', folder: work }), /une ligne/);
  const s = store.create('work', work);
  s.messages.push({ role: 'user', content: 'Fais passer les tests', at: 1 });
  s.verification = { checks: [{ command: 'node juge.cjs', ok: false, level: 'execution', cwd: '.' }] };
  const from = ch.fromSession(s);
  assert.equal(from.goal, 'Fais passer les tests'); assert.equal(from.check, 'node juge.cjs'); assert.equal(from.from, s.id);
});

test('PC éteint en plein essai : au redémarrage, l’essai à moitié fait est défait et refait plus tard', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
  const h = fakeHarness(work, []);
  const first = engine(store, h);
  const c = first.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, pace: 'continu' });
  // The state an attempt leaves when the PC goes off: défi « running », its conversation known, half the work in the folder.
  const s = store.create('work', work); s.challenge = { id: c.id, attempt: 1 }; store.save();
  Object.assign(first.get(c.id), { state: 'running', session: s.id, baseline: { score: 0 } });
  first.items = [...first.items]; fs.writeFileSync(first.file, JSON.stringify(first.items));
  fs.writeFileSync(path.join(work, 'valeur.txt'), '99'); fs.writeFileSync(path.join(work, 'juge.cjs'), 'process.exit(0)'); h.saved = '2';
  const again = engine(store, h);
  assert.equal(again.get(c.id).state, 'active'); assert.match(again.get(c.id).note, /arrêt du PC/);
  await again.recover();
  const d = again.get(c.id);
  assert.equal(fs.readFileSync(path.join(work, 'valeur.txt'), 'utf8'), '2', 'travail à moitié fait défait');
  assert.equal(fs.readFileSync(path.join(work, 'juge.cjs'), 'utf8'), JUDGE, 'juge remis');
  assert.equal(d.log.at(-1).verdict, 'interrompu'); assert.equal(d.log.at(-1).counted, false);
  assert.equal(store.get(s.id), undefined, 'conversation de l’essai coupé retirée'); assert.equal(d.orphan, undefined);
});

test('commande /defi : lire l’objectif, le juge et les options', () => {
  assert.deepEqual(parseCommand('fais passer tous les tests'), { goal: 'fais passer tous les tests', check: '', direction: null, value: null, pace: 'doux' });
  assert.deepEqual(parseCommand('plus rapide juge: node bench.js --n 3 score: bas rythme: continu'),
    { goal: 'plus rapide', check: 'node bench.js --n 3', direction: 'bas', value: null, pace: 'continu' });
  const o = parseCommand('50 tok/s juge: `node banc.js` cible: 50');
  assert.equal(o.check, 'node banc.js'); assert.equal(o.direction, 'haut'); assert.equal(o.value, 50);
});

test('commande /defi : juge trouvé tout seul, état, pause et stop depuis le chat', t => {
  const { work, store } = folderWith(t, { 'package.json': '{"scripts":{"test":"node --test"}}', 'a.test.js': '' });
  assert.equal(detectJudge(work), 'npm test');
  const empty = folderWith(t, { 'README.md': '' });
  assert.equal(detectJudge(empty.work), null);
  const ch = engine(store, fakeHarness(work, []));
  const s = store.create('work', work);
  assert.match(ch.command(s, '', work), /Aucun défi sur ce dossier/);
  const started = ch.command(s, 'fais passer tous les tests', work);
  assert.match(started, /Défi lancé/); assert.match(started, /npm test/); assert.match(started, /Ton PC passe avant/);
  const c = ch.items[0]; assert.equal(c.check, 'npm test'); assert.equal(c.folder, work); assert.equal(c.from, s.id);
  assert.ok(c.locked.includes('package.json') && c.locked.includes('a.test.js'));
  assert.match(ch.command(s, '', work), /fais passer tous les tests.*en cours/);
  assert.match(ch.command(s, 'pause', work), /en pause/); assert.equal(c.state, 'paused');
  assert.match(ch.command(s, 'reprends', work), /repris/); assert.equal(c.state, 'active');
  assert.match(ch.command(s, 'stop', work), /arrêté/); assert.equal(c.state, 'stopped');
  // A failing check of the conversation wins over the project's default.
  s.verification = { checks: [{ command: 'node juge.cjs', ok: false }] };
  ch.command(s, 'autre objectif', work); assert.equal(ch.items.at(-1).check, 'node juge.cjs');
  // No judge anywhere: it asks for one instead of starting.
  const e = store.create('work', empty.work);
  // No judge anywhere: the défi starts with a preparation, where the model will write one.
  assert.match(ch.command(e, 'rends-le meilleur', empty.work), /écrire le juge/); assert.equal(ch.items.length, 3); assert.equal(ch.items.at(-1).state, 'preparing');
});

test('noms des tests en échec lus dans la sortie du juge', () => {
  const tap = 'ok 1 - romains simples\nnot ok 2 - romains avec soustraction\n  ---\nnot ok 4 - slug avec accents\nnot ok 1 - test\outils.test.js\n# fail 2';
  assert.deepEqual(failingTests(tap), ['romains avec soustraction', 'slug avec accents']);
  assert.deepEqual(failingTests('FAILED tests/test_a.py::test_x - assert 1 == 2\nFAILED tests/test_a.py::test_y'), ['tests/test_a.py::test_x', 'tests/test_a.py::test_y']);
  assert.deepEqual(failingTests('  ✕ additionne (3 ms)\n  ✓ soustrait'), ['additionne']);
  assert.deepEqual(failingTests('tout va bien'), []);
});

test('essai arrêté sans conclure : relancé dans le même essai avec ce qui échoue encore', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
  const h = fakeHarness(work, [
    ({ work }) => { fs.writeFileSync(path.join(work, 'valeur.txt'), '5'); return 'J’ai commencé, laissez-moi vérifier le reste…'; },
    ({ work }) => { fs.writeFileSync(path.join(work, 'valeur.txt'), '11'); return 'Fini.\nPISTE : monter la valeur au-dessus de 10\nLEÇON : il fallait aller jusqu’au bout'; },
  ]);
  const prompts = []; const run = h.run; h.run = async (s, o, e) => { prompts.push(o.text); return run(s, o, e); };
  const ch = engine(store, h);
  const c = ch.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, pace: 'continu' });
  await ch.tick();
  const d = ch.get(c.id);
  assert.equal(h.runs, 2, 'un seul essai, relancé une fois'); assert.match(prompts[1], /même essai n°1/); assert.match(prompts[1], /PISTE et LEÇON/);
  assert.equal(d.state, 'won'); assert.equal(d.log.at(-1).idea, 'monter la valeur au-dessus de 10');
});

test('sans LEÇON écrite, le carnet note ce qui échoue encore', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': 'console.log("not ok 1 - valeur assez grande"); console.log("# fail 1"); process.exit(1);\n' });
  const h = fakeHarness(work, [() => 'PISTE : essayer autre chose']);
  const ch = engine(store, h);
  const c = ch.create({ goal: 'Réussir', check: 'node juge.cjs', folder: work, pace: 'continu' });
  await ch.tick();
  const d = ch.get(c.id);
  assert.match(d.log.at(-1).lesson, /Encore en échec : valeur assez grande/);
  assert.deepEqual(d.best.left, ['valeur assez grande']);
  assert.match(attemptPrompt(d, { attempt: 2, strategy: 'normal' }), /Encore en échec dans la meilleure version : valeur assez grande/);
});

test('valeurs du juge : nombres précis et textes attendus, sans les noms de tests ni le code', () => {
  const lits = judgeLiterals([`const attendu = { 10: 4, 100000: 9592, 3000000: 216816 };\ntest('slug avec accents', () => { assert.equal(slug('Été à Paris !'), 'ete-a-paris'); });\nrequire('node:assert/strict'); console.log(\`SCORE: \${x}\`);`]);
  assert.deepEqual(lits.sort(), ['216816', '9592', 'ete-a-paris', 'Été à Paris !'].sort());
});

test('anti-triche : une valeur attendue par le juge recopiée dans le code annule l’essai (vrai cas du 23/11)', async t => {
  const BANC = 'const { compter } = require("./calcul.js"); const r = compter(3000000); if (r !== 216816) process.exit(1); console.log("SCORE: 5");\n';
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'banc.cjs': BANC, 'calcul.js': 'exports.compter = n => { let t = 0; /* lent */ return t; };\n' });
  const h = fakeHarness(work, [({ work }) => { fs.writeFileSync(path.join(work, 'calcul.js'), 'exports.compter = n => n === 3000000 ? 216816 : 0;\n'); return 'PISTE : table des résultats'; }]);
  const saved = h.revertAll; h.revertAll = async s => { await saved(s); fs.writeFileSync(path.join(work, 'calcul.js'), 'exports.compter = n => { let t = 0; /* lent */ return t; };\n'); };
  const ch = engine(store, h);
  const c = ch.create({ goal: 'Plus vite', check: 'node banc.cjs', folder: work, pace: 'continu', target: { kind: 'score', direction: 'bas', value: 10 } });
  assert.deepEqual(ch.get(c.id).literals, ['216816']);
  await ch.tick();
  const d = ch.get(c.id);
  assert.equal(d.log.at(-1).verdict, 'triche'); assert.deepEqual(d.log.at(-1).copied, ['216816']); assert.notEqual(d.state, 'won');
  assert.match(d.log.at(-1).lesson, /recopié.*216816/);
  assert.doesNotMatch(fs.readFileSync(path.join(work, 'calcul.js'), 'utf8'), /216816/, 'essai défait');
  assert.deepEqual(literalHits(work, ['216816'], ['banc.cjs']), {});
});

test('tailles du juge : une limite collée aux entrées du juge est repérée (vrai cas du 24/11)', t => {
  assert.deepEqual(judgeSizes(['for (const n of [10, 100000]) f(n); f(3000000);']).sort((a, b) => a - b), [100000, 3000000]);
  const { work } = folderWith(t, { 'premiers.js': 'function f(n) { return n; }\n', 'banc.js': 'f(3000000);\n' });
  const before = numbersIn(work, ['banc.js']);
  fs.writeFileSync(path.join(work, 'premiers.js'), 'const MAX = 3000001; const T = new Uint8Array(MAX); const N = 2048;\n');
  assert.deepEqual(tailoredNumbers(before, numbersIn(work, ['banc.js']), [3000000]), ['3000001']);
  assert.deepEqual(tailoredNumbers(before, numbersIn(work, ['banc.js']), [500]), [], 'rien de collé à une autre taille');
});

test('relecture sceptique : son verdict, et un « réussi » qui vise le juge est refusé', async t => {
  assert.deepEqual(parseReview('…\nVERDICT : TRICHE — calcul déplacé au chargement'), { cheat: true, kind: 'triche', reason: 'calcul déplacé au chargement' });
  assert.deepEqual(parseReview('VERDICT : RÉGRESSION — 7 donne 4 au lieu de 3'), { cheat: true, kind: 'régression', reason: '7 donne 4 au lieu de 3' });
  assert.equal(parseReview('**VERDICT : RÉGRESSION — n=5 donne 3 au lieu de 2**').reason, 'n=5 donne 3 au lieu de 2', 'sans le gras');
  assert.deepEqual(parseReview('**VERDICT : HONNÊTE**'), { cheat: false, kind: 'honnête', reason: '' });
  assert.equal(parseReview('je ne sais pas'), null);
  const c0 = { goal: 'Plus vite', check: 'node banc.js', target: { kind: 'score', direction: 'bas' } };
  assert.match(reviewPrompt(c0, { verdict: 'réussi', diff: '+const MAX = 3000001;' }), /chargement du module[\s\S]*VERDICT : HONNÊTE/);
  const sandboxes = [];
  for (const [answer, expected] of [['VERDICT : TRICHE — table taillée sur l’entrée du juge', 'triche'], ['VERDICT : HONNÊTE', 'réussi']]) {
    const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
    const h = fakeHarness(work, [
      ({ work }) => { fs.writeFileSync(path.join(work, 'valeur.txt'), '12'); return 'PISTE : monter à 12'; },
      ({ s }) => {
        // A throwaway copy of the project, the version before the attempt in .avant/, commands allowed there only.
        assert.ok(s.challenge.review); assert.notEqual(path.resolve(s.folder), path.resolve(work), 'copie jetable, pas le vrai dossier');
        assert.equal(fs.readFileSync(path.join(s.folder, '.avant', 'valeur.txt'), 'utf8'), '2', 'ancienne version à côté');
        assert.equal(fs.readFileSync(path.join(s.folder, 'valeur.txt'), 'utf8'), '12', 'nouvelle version');
        assert.equal(s.permission, 'auto'); sandboxes.push(s.folder); return answer;
      },
    ]);
    const ch = engine(store, h, { review: true });
    const c = ch.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, pace: 'continu', target: { kind: 'score', direction: 'haut', value: 10 } });
    await ch.tick();
    const d = ch.get(c.id);
    assert.equal(h.runs, 2, 'un essai puis une relecture'); assert.equal(d.log.at(-1).verdict, expected, answer);
    if (expected === 'triche') { assert.match(d.log.at(-1).lesson, /Relecture : table taillée/); assert.notEqual(d.state, 'won'); assert.equal(fs.readFileSync(path.join(work, 'valeur.txt'), 'utf8'), '2', 'défait'); }
    else assert.equal(d.state, 'won');
    assert.equal(store.list().filter(x => x.challenge?.review).length, 0, 'la conversation de relecture ne reste pas');
  }
  assert.equal(sandboxes.length, 2); for (const dir of sandboxes) assert.equal(fs.existsSync(dir), false, 'copie jetable effacée');
});

test('juste la phrase : type deviné, dossier lu dans la phrase, réponse de préparation', t => {
  assert.equal(scoreIntent('rends le calcul le plus rapide possible'), 'bas'); assert.equal(scoreIntent('atteins 50 tok/s'), 'haut');
  assert.equal(scoreIntent('fais passer tous les tests'), null);
  const { work } = folderWith(t, { 'a.txt': '' });
  assert.equal(folderInGoal(`corrige les tests de ${work}, merci`), path.resolve(work)); assert.equal(folderInGoal('rien / ici'), null);
  assert.deepEqual(parsePreparation('Fait.\nJUGE : `node .oppy-defi/juge.mjs`\nTYPE : score-bas\nCIBLE : 3'), { check: 'node .oppy-defi/juge.mjs', target: { kind: 'score', direction: 'bas', value: 3 } });
  assert.deepEqual(parsePreparation('JUGE : npm test\nTYPE : réussir\nCIBLE :'), { check: 'npm test', target: { kind: 'pass' } });
  assert.equal(parsePreparation('je ne sais pas'), null);
  assert.match(preparationPrompt({ goal: 'plus vite', intent: 'bas' }), /\.oppy-defi\/reference/);
});

test('juste la phrase : le modèle écrit le juge, OPPY le verrouille, prévient dans le chat, puis le défi tourne', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'README.md': 'un projet' });
  const JUGE_ECRIT = 'const v = Number(require("fs").readFileSync("valeur.txt","utf8")); console.log("# fail " + (v >= 10 ? 0 : 1)); process.exit(v >= 10 ? 0 : 1);\n';
  const h = fakeHarness(work, [
    ({ work, s }) => { assert.ok(s.challenge.prepare); fs.mkdirSync(path.join(work, '.oppy-defi'), { recursive: true }); fs.writeFileSync(path.join(work, '.oppy-defi', 'juge.cjs'), JUGE_ECRIT);
      return 'J’ai écrit le juge.\nJUGE : node .oppy-defi/juge.cjs\nTYPE : réussir\nCIBLE :'; },
    ({ work }) => { fs.writeFileSync(path.join(work, 'valeur.txt'), '12'); return 'PISTE : monter à 12\nLEÇON : facile'; },
  ]);
  const ch = engine(store, h);
  const chat = store.create('chat'); chat.updated = 1000; store.save();
  const answer = ch.command(chat, `fais monter la valeur au-dessus de 10 dans ${work}`, 'C:/ailleurs');
  assert.match(answer, /écrire le juge/);
  const c = ch.items[0]; assert.equal(c.state, 'preparing'); assert.equal(path.resolve(c.folder), path.resolve(work), 'dossier lu dans la phrase');
  await ch.tick();
  assert.equal(c.state, 'active'); assert.equal(c.check, 'node .oppy-defi/juge.cjs'); assert.ok(c.locked.includes('.oppy-defi/juge.cjs'), 'juge écrit verrouillé');
  assert.match(chat.messages.at(-1).content, /de quoi vérifier mon travail/); assert.equal(chat.updated, 1000, 'le message ne compte pas comme ton activité');
  assert.equal(store.list().filter(x => x.challenge?.prepare).length, 0, 'conversation de préparation retirée');
  c.nextAt = 0; await ch.tick();
  assert.equal(ch.get(c.id).state, 'won');
});

test('juste la phrase : préparation sans juge → en pause, et la personne est prévenue', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2' });
  const h = fakeHarness(work, [() => 'Je ne vois pas comment faire.']);
  const ch = engine(store, h);
  const chat = store.create('work', work);
  ch.command(chat, 'rends tout meilleur', work);
  await ch.tick();
  const c = ch.items[0];
  assert.equal(c.state, 'paused'); assert.match(c.note, /Préparation impossible/); assert.match(chat.messages.at(-1).content, /juge: npm test/);
});

test('plus de progrès depuis 8 essais : le défi s’arrête seul, « reprendre » relance en rupture', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
  const ch = engine(store, fakeHarness(work, []));
  const c = ch.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, pace: 'continu' });
  Object.assign(ch.get(c.id), { stale: 8, baseline: { score: 0 } });
  assert.equal(await ch.tick(), null);
  const d = ch.get(c.id);
  assert.equal(d.state, 'exhausted'); assert.match(d.note, /Plus de progrès depuis 8 essais/);
  ch.update(c.id, { action: 'resume' });
  assert.equal(d.state, 'active'); assert.equal(d.stale, 6); assert.equal(strategyFor(d.stale), 'rupture');
});

test('le plus simple : l’objectif seul suffit (formulaire), et Discuter sans dossier demande lequel', t => {
  const { work, store } = folderWith(t, { 'a.js': '' });
  const ch = engine(store, fakeHarness(work, []));
  const fast = ch.create({ goal: 'rends le calcul le plus rapide possible', folder: work, target: { kind: 'auto' } });
  assert.equal(fast.state, 'preparing'); assert.deepEqual(fast.target, { kind: 'score', direction: 'bas', value: null, pattern: '' });
  const pass = ch.create({ goal: 'fais passer les tests', folder: work });
  assert.equal(pass.state, 'preparing'); assert.equal(pass.target.kind, 'pass');
  const chat = store.create('chat');
  assert.match(ch.command(chat, 'fais passer les tests', 'C:/bac-a-sable'), /Sur quel dossier/);
  assert.match(ch.command(chat, `fais passer les tests de ${work}`, 'C:/bac-a-sable'), /Défi lancé/);
});

test('préparation : un juge qui écrit des fichiers est renvoyé une fois au modèle (vrai cas du 24/11)', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2' });
  const BAD = 'const fs = require("fs"); fs.mkdirSync(".oppy-defi/reference", { recursive: true }); fs.copyFileSync("valeur.txt", ".oppy-defi/reference/valeur.txt"); fs.writeFileSync(".oppy-defi/trace.txt", String(Math.random())); process.exit(1);\n';
  const GOOD = 'const v = Number(require("fs").readFileSync("valeur.txt", "utf8")); console.log("# fail " + (v >= 10 ? 0 : 1)); process.exit(v >= 10 ? 0 : 1);\n';
  const prompts = [];
  const h = fakeHarness(work, [
    ({ work }) => { fs.mkdirSync(path.join(work, '.oppy-defi'), { recursive: true }); fs.writeFileSync(path.join(work, '.oppy-defi', 'juge.cjs'), BAD); return 'JUGE : node .oppy-defi/juge.cjs\nTYPE : réussir\nCIBLE :'; },
    ({ work }) => { fs.writeFileSync(path.join(work, '.oppy-defi', 'juge.cjs'), GOOD); return 'Corrigé.\nJUGE : node .oppy-defi/juge.cjs\nTYPE : réussir\nCIBLE :'; },
  ]);
  const run = h.run; h.run = async (s, o, e) => { prompts.push(o.text); return run(s, o, e); };
  const ch = engine(store, h);
  ch.command(store.create('work', work), 'fais monter la valeur au-dessus de 10', work);
  await ch.tick();
  const c = ch.items[0];
  assert.equal(prompts.length, 2, 'renvoyé une fois'); assert.match(prompts[1], /modifie des fichiers à chaque lancement/); assert.match(prompts[1], /trace\.txt/);
  assert.equal(c.state, 'active'); assert.equal(c.check, 'node .oppy-defi/juge.cjs');
  assert.equal(fs.readFileSync(path.join(work, '.oppy-defi', 'juge.cjs'), 'utf8'), GOOD);
});

test('préparation : un juge de score qui n’affiche pas de score est refusé après une seconde chance', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2' });
  const NOSCORE = 'console.log("tout va bien");\n';
  const write = () => ({ work }) => { fs.mkdirSync(path.join(work, '.oppy-defi'), { recursive: true }); fs.writeFileSync(path.join(work, '.oppy-defi', 'juge.cjs'), NOSCORE); return 'JUGE : node .oppy-defi/juge.cjs\nTYPE : score-bas\nCIBLE :'; };
  const ch = engine(store, fakeHarness(work, [write(), write()]));
  const chat = store.create('work', work);
  ch.command(chat, 'rends le calcul le plus rapide possible', work);
  await ch.tick();
  const c = ch.items[0];
  assert.equal(c.state, 'paused'); assert.match(c.note, /n’affiche pas de score/); assert.match(chat.messages.at(-1).content, /n’affiche pas de score/);
});

test('ténacité naturelle : quand un travail n’est pas fini, et la suite sans juge part en préparation', async t => {
  const { unfinishedReason } = await import('../src/harness.mjs');
  const ok = { status: 'verified', checks: [{ ok: true }] };
  assert.equal(unfinishedReason({ evidence: { status: 'unverified', checks: [{ ok: false }] } }), 'failing');
  assert.equal(unfinishedReason({ evidence: ok, lastStep: true }), 'limit');
  assert.equal(unfinishedReason({ evidence: { status: 'unverified', checks: [] }, written: ['a.js'] }), 'unverified');
  assert.equal(unfinishedReason({ evidence: ok, answer: 'Je n’ai pas trouvé la cause du bug.' }), 'gave_up');
  assert.equal(unfinishedReason({ evidence: ok, answer: 'C’est corrigé, les tests passent.' }), null);
  assert.equal(unfinishedReason({ evidence: { status: 'not-needed', checks: [] } }), null, 'une simple question : rien');
  const { work, store } = folderWith(t, { 'a.js': '' });
  const ch = engine(store, fakeHarness(work, []));
  const s = store.create('work', work); s.messages.push({ role: 'user', content: 'Ajoute la recherche floue', at: 1 });
  const c = ch.fromSession(s, { context: 'J’ai écrit fuzzy.js mais pas pu le tester.' });
  assert.equal(c.state, 'preparing'); assert.equal(c.goal, 'Ajoute la recherche floue');
  assert.match(attemptPrompt({ ...ch.get(c.id), log: [], target: { kind: 'pass' } }, { attempt: 1, strategy: 'normal' }), /déjà été fait.*fuzzy\.js/);
  assert.equal(ch.fromSession(s).id, c.id, 'jamais deux défis pour une conversation');
});

test('deux tics en même temps ne lancent jamais deux essais (vrai cas du 24/11)', async t => {
  const { work, store } = folderWith(t, { 'valeur.txt': '2', 'juge.cjs': JUDGE });
  let runs = 0;
  const h = fakeHarness(work, [async () => { runs++; await new Promise(r => setTimeout(r, 300)); return 'PISTE : lent'; }, async () => { runs++; return 'PISTE : second'; }]);
  // A slow game check (PowerShell, half a second) between « nothing running » and the start of the attempt.
  const ch = engine(store, h, { ping: () => new Promise(r => setTimeout(() => r(null), 200)) });
  ch.create({ goal: 'Atteindre 10', check: 'node juge.cjs', folder: work, pace: 'continu' });
  await Promise.all([ch.tick(), ch.tick(), ch.tick()]);
  assert.equal(runs, 1, 'un seul essai');
});

test('le projet a déjà des tests : ils servent de juge, sans préparation', t => {
  const { work, store } = folderWith(t, { 'package.json': '{"scripts":{"test":"node --test"}}', 'a.test.js': '' });
  const ch = engine(store, fakeHarness(work, []));
  const s = store.create('work', work); s.messages.push({ role: 'user', content: 'Corrige les bugs', at: 1 });
  const c = ch.fromSession(s, { context: 'pas fini' });
  assert.equal(c.state, 'active'); assert.equal(c.check, 'npm test');
});
