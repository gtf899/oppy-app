import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { youtubeId, startSeconds, clock, parseJson3, parseVtt, paragraphs, pickTrack, extractObject, youtubeRead, youtubeOptions } from '../src/youtube.mjs';
import { Harness } from '../src/harness.mjs';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';

const ID = 'jNQXAC9IVRw';

test('youtubeId reconnaît les formes de lien d’une vidéo, et rien d’autre', () => {
  for (const url of [`https://www.youtube.com/watch?v=${ID}`, `https://youtube.com/watch?v=${ID}&list=PL1&index=2`, `https://m.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}?t=42`, `https://www.youtube.com/shorts/${ID}`, `https://www.youtube.com/live/${ID}?si=x`, `https://www.youtube.com/embed/${ID}`,
    `https://music.youtube.com/watch?v=${ID}`, `http://www.youtube-nocookie.com/embed/${ID}`]) assert.equal(youtubeId(url), ID, url);
  for (const url of ['https://www.youtube.com/', 'https://www.youtube.com/@chaine', 'https://www.youtube.com/watch?v=court', `https://evil.example/watch?v=${ID}`,
    `https://youtube.com.evil.example/watch?v=${ID}`, `ftp://youtu.be/${ID}`, 'pas une adresse', `https://www.youtube.com/playlist?list=${ID}`]) assert.equal(youtubeId(url), null, url);
});

test('startSeconds lit le moment de départ du lien', () => {
  assert.equal(startSeconds(`https://youtu.be/${ID}?t=90`), 90);
  assert.equal(startSeconds(`https://youtu.be/${ID}?t=90s`), 90);
  assert.equal(startSeconds(`https://www.youtube.com/watch?v=${ID}&t=1h2m3s`), 3723);
  assert.equal(startSeconds(`https://www.youtube.com/embed/${ID}?start=15`), 15);
  assert.equal(startSeconds(`https://www.youtube.com/watch?v=${ID}`), null);
  assert.equal(startSeconds(`https://www.youtube.com/watch?v=${ID}&t=abc`), null);
  assert.equal(clock(75), '01:15'); assert.equal(clock(3723), '1:02:03'); assert.equal(clock(75, true), '0:01:15');
});

test('sous-titres json3 et VTT → paragraphes datés, sans les répétitions des sous-titres automatiques', () => {
  const json3 = JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: 'Bonjour' }, { utf8: ' à tous' }] }, { tStartMs: 1500, segs: [{ utf8: '\n' }] },
    { tStartMs: 4000, segs: [{ utf8: 'aujourd’hui' }] }, { tStartMs: 40_000, segs: [{ utf8: 'les trous noirs' }] }, { tStartMs: 41_000 }] });
  const cues = parseJson3(json3);
  assert.deepEqual(cues.map(c => c.text), ['Bonjour à tous', 'aujourd’hui', 'les trous noirs']);
  assert.equal(paragraphs(cues), '[00:00] Bonjour à tous aujourd’hui\n[00:40] les trous noirs');
  const vtt = 'WEBVTT\nKind: captions\n\n00:00:01.000 --> 00:00:03.000\nBonjour &amp; <c>bienvenue</c>\n\n00:00:03.000 --> 00:00:05.000\nBonjour &amp; bienvenue\nsur la chaîne\n\n01:02:03.500 --> 01:02:05.000\nfin';
  assert.deepEqual(parseVtt(vtt), [{ start: 1, text: 'Bonjour & bienvenue' }, { start: 3, text: 'sur la chaîne' }, { start: 3723.5, text: 'fin' }]);
});

test('pickTrack prend la piste de la langue parlée, jamais une traduction automatique', () => {
  const f = lang => [{ ext: 'vtt', url: `https://www.youtube.com/api/timedtext?l=${lang}&fmt=vtt` }, { ext: 'json3', url: `https://www.youtube.com/api/timedtext?l=${lang}` }];
  // Vidéo française : les sous-titres anglais écrits à la main passent après l'automatique française d'origine.
  const fr = pickTrack({ language: 'fr', subtitles: { en: f('en') }, automatic_captions: { 'fr-orig': f('fr-orig'), fr: f('fr'), de: f('de') } });
  assert.deepEqual(fr, { lang: 'fr', auto: true, url: 'https://www.youtube.com/api/timedtext?l=fr-orig', ext: 'json3' });
  assert.equal(pickTrack({ language: 'fr', subtitles: { 'fr-FR': f('fr-FR') }, automatic_captions: { 'fr-orig': f('fr-orig') } }).auto, false);
  // Langue inconnue : manuelle dans une langue préférée, puis l'automatique d'origine, jamais « de » traduit.
  assert.equal(pickTrack({ subtitles: { de: f('de'), en: f('en') } }).lang, 'en');
  assert.equal(pickTrack({ subtitles: { live_chat: f('x') }, automatic_captions: { 'es-orig': f('es-orig'), de: f('de'), fr: f('fr') } }).lang, 'es');
  assert.equal(pickTrack({ subtitles: { live_chat: f('x') }, automatic_captions: {} }), null);
});

test('extractObject lit l’objet JSON d’une page sans se tromper sur les accolades dans les chaînes', () => {
  const html = '<script>var ytInitialPlayerResponse = {"a":"}{\\"","b":{"c":[1,2]}};var autre = {};</script>';
  assert.deepEqual(extractObject(html, 'ytInitialPlayerResponse'), { a: '}{"', b: { c: [1, 2] } });
  assert.equal(extractObject('rien', 'ytInitialPlayerResponse'), null);
});

// Faux yt-dlp : execFile(file, args, options, callback).
const fakeExec = (info, calls = []) => (file, args, options, done) => {
  calls.push([file, ...args]);
  if (args.includes('-J')) return done(null, JSON.stringify(info), '');
  done(Object.assign(new Error('échec'), { code: 1 }), '', 'ERROR: inattendu');
};
const INFO = {
  id: ID, title: 'Me at the zoo', channel: 'jawed', duration: 19, upload_date: '20050424', view_count: 1234567, tags: ['zoo'],
  description: 'Une visite.', chapters: [{ start_time: 0, title: 'Intro' }, { start_time: 5, title: 'Les éléphants' }], language: 'en',
  subtitles: { en: [{ ext: 'json3', url: 'https://www.youtube.com/api/timedtext?v=x&lang=en' }] }, automatic_captions: {},
};

test('youtubeRead rend infos, chapitres et transcription datée (yt-dlp)', async () => {
  const fetched = [];
  const fetchImpl = async url => { fetched.push(String(url)); return new Response(JSON.stringify({ events: [{ tStartMs: 1200, segs: [{ utf8: 'All right, so here we are' }] }] })); };
  const calls = [];
  const r = await youtubeRead(`https://youtu.be/${ID}?t=5`, { exec: fakeExec(INFO, calls), fetchImpl });
  assert.equal(r.url, `https://www.youtube.com/watch?v=${ID}`); assert.equal(r.title, 'Me at the zoo'); assert.equal(r.transcript, 'sous-titres (en)');
  assert.match(r.content, /^Vidéo YouTube : Me at the zoo\nChaîne : jawed · Durée : 00:19 · Publiée le 24\/04\/2005 · 1 234 567 vues/);
  assert.match(r.content, /le lien démarre à 00:05/); assert.match(r.content, /Chapitres :\n00:00 Intro\n00:05 Les éléphants/);
  assert.match(r.content, /Transcription — sous-titres \(en\) :\n\[00:01\] All right, so here we are/);
  assert.deepEqual(calls[0], ['yt-dlp', '-J', '--skip-download', '--no-warnings', '--no-playlist', '--', `https://www.youtube.com/watch?v=${ID}`]);
  assert.deepEqual(fetched, ['https://www.youtube.com/api/timedtext?v=x&lang=en']);
});

test('youtubeRead refuse une adresse de sous-titres hors de YouTube et le dit sans inventer', async () => {
  const info = { ...INFO, subtitles: { en: [{ ext: 'json3', url: 'http://127.0.0.1:4097/secret' }] } };
  let fetched = 0;
  const r = await youtubeRead(`https://youtu.be/${ID}`, { exec: fakeExec(info), fetchImpl: async () => { fetched++; return new Response('{}'); } });
  assert.equal(fetched, 0); assert.equal(r.transcript, null);
  assert.match(r.content, /Transcription : aucune \(sous-titres illisibles \(adresse inattendue\) ; écoute de l’audio non configurée\)\. Tu n’as que le titre/);
});

test('sans yt-dlp, la page de la vidéo donne au moins ses infos', async () => {
  const exec = (file, args, options, done) => done(Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' }), '', '');
  const player = { videoDetails: { title: 'Titre « page »', author: 'Chaîne', lengthSeconds: '3700', viewCount: '12', shortDescription: 'Desc', keywords: ['a'] },
    microformat: { playerMicroformatRenderer: { publishDate: '2024-01-31' } },
    captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: '/api/timedtext?v=x&lang=fr', languageCode: 'fr', kind: 'asr' }] } } };
  const fetched = [];
  const fetchImpl = async url => {
    fetched.push(String(url));
    if (String(url).includes('/watch')) return new Response(`<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>`);
    return new Response(JSON.stringify({ events: [{ tStartMs: 3_605_000, segs: [{ utf8: 'à la fin' }] }] }));
  };
  const r = await youtubeRead(`https://www.youtube.com/watch?v=${ID}`, { exec, fetchImpl, voice: { url: 'http://127.0.0.1:1' } });
  assert.match(r.content, /Vidéo YouTube : Titre « page »\nChaîne : Chaîne · Durée : 1:01:40 · Publiée le 31\/01\/2024 · 12 vues/);
  assert.match(r.content, /Transcription — sous-titres automatiques \(fr\) :\n\[1:00:05\] à la fin/);
  assert.deepEqual(fetched, [`https://www.youtube.com/watch?v=${ID}&hl=fr`, 'https://www.youtube.com/api/timedtext?v=x&lang=fr&fmt=json3']);
});

test('sans sous-titres, l’audio est écouté morceau par morceau par le service de voix', async () => {
  const info = { ...INFO, subtitles: {}, language: 'fr' };
  const calls = [];
  const exec = (file, args, options, done) => {
    calls.push([file, ...args]);
    if (args.includes('-J')) return done(null, JSON.stringify(info), '');
    const out = args[args.indexOf('-o') + 1];
    if (file === 'yt-dlp') {
      // Le client par défaut reçoit un 403, comme en vrai : on passe au suivant.
      if (!args.includes('--extractor-args')) return done(Object.assign(new Error('x'), { code: 1 }), '', 'ERROR: unable to download video data: HTTP Error 403: Forbidden');
      return fs.writeFile(out.replace('%(ext)s', 'm4a'), 'audio').then(() => done(null, '', ''));
    }
    const dir = path.dirname(args.at(-1));
    Promise.all(['part000.ogg', 'part001.ogg'].map(f => fs.writeFile(path.join(dir, f), f))).then(() => done(null, '', ''));
  };
  const posted = [];
  const fetchImpl = async (url, options) => {
    const form = options.body; posted.push([String(url), form.get('language'), form.get('file').name]);
    return Response.json({ text: form.get('file').name === 'part000.ogg' ? ' Bonjour à tous ' : 'la suite' });
  };
  const r = await youtubeRead(`https://youtu.be/${ID}`, { exec, fetchImpl, voice: { url: 'http://127.0.0.1:4097', language: 'en' } });
  assert.equal(r.transcript, 'écoute de l’audio (transcription locale)');
  assert.match(r.content, /\n\[00:00\] Bonjour à tous\n\[03:00\] la suite$/);
  assert.deepEqual(posted, [['http://127.0.0.1:4097/v1/audio/transcriptions', 'fr', 'part000.ogg'], ['http://127.0.0.1:4097/v1/audio/transcriptions', 'fr', 'part001.ogg']]);
  const downloads = calls.filter(c => c[0] === 'yt-dlp' && !c.includes('-J'));
  assert.equal(downloads.length, 2); assert.ok(downloads[1].includes('youtube:player_client=android'));
  // Le dossier temporaire est effacé.
  await assert.rejects(fs.access(path.dirname(downloads[0][downloads[0].indexOf('-o') + 1])));
});

test('une vidéo trop longue n’est pas écoutée ; une vidéo introuvable donne une erreur claire', async () => {
  const long = { ...INFO, subtitles: {}, duration: 4 * 3600 };
  const r = await youtubeRead(`https://youtu.be/${ID}`, { exec: fakeExec(long), voice: { url: 'http://127.0.0.1:4097' }, fetchImpl: async () => assert.fail('aucune requête') });
  assert.match(r.content, /trop longue pour écouter l’audio \(plus de 90 min\)/);
  const exec = (file, args, options, done) => done(Object.assign(new Error('x'), { code: 1 }), '', 'WARNING: a\nERROR: [youtube] jNQXAC9IVRw: Video unavailable');
  await assert.rejects(youtubeRead(`https://youtu.be/${ID}`, { exec, fetchImpl: async () => new Response('<html></html>') }), /Vidéo YouTube illisible : Video unavailable\./);
});

test('youtubeOptions : réglages de la configuration, nettoyés', () => {
  const voice = { url: 'http://127.0.0.1:4097', language: 'fr' };
  assert.deepEqual(youtubeOptions(undefined, voice), { ytDlp: 'yt-dlp', ffmpeg: 'ffmpeg', listen: true, voice, maxListenMinutes: 90, clients: [null, 'android'] });
  assert.equal(youtubeOptions({ enabled: false }), false);
  const o = youtubeOptions({ ytDlp: 'C:\\outils\\yt-dlp.exe', ffmpeg: false, listen: false, maxListenMinutes: 9999, clients: ['tv', 'a b', null, 3] }, voice);
  assert.deepEqual(o, { ytDlp: 'C:\\outils\\yt-dlp.exe', ffmpeg: null, listen: false, voice: null, maxListenMinutes: 600, clients: ['tv', null] });
});

test('web_fetch passe les liens YouTube à youtubeRead, le reste à webFetch', async t => {
  const base = path.resolve('output/tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'youtube-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const seen = [];
  const system = { webFetch: async url => (seen.push(['page', url]), { content: 'page' }), youtubeRead: async (url, o) => (seen.push(['video', url, o.ytDlp]), { content: 'vidéo' }) };
  const connections = { name: 'OPPY', persona: () => 'Profil.', memory: () => [] };
  const store = new Store(path.join(root, 'data')); const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const signal = new AbortController().signal;
  const harness = new Harness({ store, workspace, connections, dataDir: path.join(root, 'data'), system, youtube: { ytDlp: 'mon-yt-dlp' }, finishGate: false });
  t.after(() => harness.close());
  const session = store.create('chat');
  const call = { function: { name: 'web_fetch' } };
  await harness.execute(session, call, { url: `https://youtu.be/${ID}` }, { ws: workspace, signal, emit() {} });
  await harness.execute(session, call, { url: 'https://example.com/' }, { ws: workspace, signal, emit() {} });
  const off = new Harness({ store, workspace, connections, dataDir: path.join(root, 'data'), system, youtube: false, finishGate: false });
  t.after(() => off.close());
  await off.execute(session, call, { url: `https://youtu.be/${ID}` }, { ws: workspace, signal, emit() {} });
  assert.deepEqual(seen, [['video', `https://youtu.be/${ID}`, 'mon-yt-dlp'], ['page', 'https://example.com/'], ['page', `https://youtu.be/${ID}`]]);
  const def = (await harness.tools(session)).find(d => d.function.name === 'web_fetch');
  assert.match(def.function.description, /YouTube/);
});
