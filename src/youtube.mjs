// Vidéos YouTube lues par web_fetch : la page HTML d'une vidéo ne contient presque rien de lisible sans JavaScript,
// alors on rend à la place ce qui permet d'en parler : titre, chaîne, durée, description, chapitres et surtout ce qui
// s'y dit (sous-titres, ou écoute de l'audio par le service de voix local quand la vidéo n'en a pas).
//
// Sources, dans l'ordre : yt-dlp s'il est installé (le plus fiable, YouTube change souvent), sinon la page de la vidéo
// (ytInitialPlayerResponse). L'écoute de l'audio demande yt-dlp et un service de voix compatible OpenAI
// (/v1/audio/transcriptions) ; ffmpeg, s'il est là, découpe l'audio en morceaux pour dater la transcription.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readWebText } from './system.mjs';

const VIDEO_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com']);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const withTimeout = (signal, ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

/** Identifiant (11 caractères) d'un lien de vidéo YouTube, ou null pour toute autre adresse. */
export function youtubeId(target) {
  let url; try { url = new URL(String(target)); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let id = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1];
  else if (VIDEO_HOSTS.has(host)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else id = /^\/(?:shorts|live|embed|v)\/([^/?#]+)/.exec(url.pathname)?.[1];
  }
  return /^[\w-]{11}$/.test(id || '') ? id : null;
}

/** Moment où le lien démarre (t=90, t=1m30s, start=90), en secondes ; null sans indication. */
export function startSeconds(target) {
  let url; try { url = new URL(String(target)); } catch { return null; }
  const raw = url.searchParams.get('t') || url.searchParams.get('start') || /(?:^|&)t=([^&]+)/.exec(url.hash.slice(1))?.[1];
  if (!raw) return null;
  if (/^\d+s?$/.test(raw)) return Number(raw.replace('s', '')) || null;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw);
  return m && raw ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) || null : null;
}

/** 75 → « 01:15 » ; avec long (vidéo d'une heure ou plus) → « 0:01:15 ». */
export function clock(seconds, long = false) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const two = n => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s % 60;
  return long || h ? `${h}:${two(m)}:${two(r)}` : `${two(m)}:${two(r)}`;
}

// ---------------------------------------------------------------- sous-titres
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const unescape = text => text.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, k) => ENTITIES[k]);

/** Format json3 de YouTube → [{ start (s), text }]. */
export function parseJson3(text) {
  const data = JSON.parse(text);
  const cues = [];
  for (const event of data?.events || []) {
    if (!Array.isArray(event.segs)) continue;
    const line = event.segs.map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
    if (line) cues.push({ start: (Number(event.tStartMs) || 0) / 1000, text: line });
  }
  return cues;
}

/** WebVTT → [{ start, text }]. Les sous-titres automatiques en VTT répètent chaque ligne d'un bloc à l'autre
 *  (texte qui défile) : une ligne déjà vue juste avant n'est pas reprise. */
export function parseVtt(text) {
  const cues = []; const recent = [];
  for (const block of String(text).replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const at = lines.findIndex(l => l.includes('-->'));
    if (at < 0) continue;
    const m = /(?:(\d+):)?(\d+):(\d+)[.,](\d+)/.exec(lines[at]);
    if (!m) continue;
    const start = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4]}`);
    for (const raw of lines.slice(at + 1)) {
      const line = unescape(raw.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
      if (!line || recent.includes(line)) continue;
      recent.push(line); if (recent.length > 3) recent.shift();
      cues.push({ start, text: line });
    }
  }
  return cues;
}

/** Regroupe les répliques en paragraphes datés (toutes les ~30 s) : « [01:30] … ». */
export function paragraphs(cues, { every = 30, maxLength = 600, long = false } = {}) {
  const out = []; let current = null;
  for (const cue of cues) {
    if (!current || cue.start - current.start >= every || current.text.length >= maxLength) out.push(current = { start: cue.start, text: cue.text });
    else current.text += ' ' + cue.text;
  }
  return out.map(p => `[${clock(p.start, long)}] ${p.text}`).join('\n');
}

/** La piste de sous-titres la plus fidèle à ce qui se dit : celle de la langue de la vidéo (écrite à la main, puis
 *  automatique d'origine), puis une piste manuelle dans une langue préférée, puis l'automatique d'origine. Les pistes
 *  automatiques « traduites » (toutes les langues, générées) ne sont jamais prises. */
export function pickTrack(info, prefer = ['fr', 'en']) {
  const usable = set => Object.fromEntries(Object.entries(set || {}).filter(([k, v]) => k !== 'live_chat' && Array.isArray(v) && v.length));
  const manual = usable(info?.subtitles), auto = usable(info?.automatic_captions);
  const base = k => k.toLowerCase().split(/[-_]/)[0];
  const lang = info?.language ? base(info.language) : null;
  const tries = [];
  if (lang) tries.push([manual, k => base(k) === lang && !/-orig$/i.test(k)], [auto, k => k.toLowerCase() === `${lang}-orig`], [auto, k => k.toLowerCase() === lang]);
  for (const p of prefer) tries.push([manual, k => base(k) === p]);
  tries.push([auto, k => /-orig$/i.test(k)], [manual, () => true]);
  if (Object.keys(auto).length === 1) tries.push([auto, () => true]);
  for (const [set, test] of tries) {
    const key = Object.keys(set).find(test);
    if (!key) continue;
    const formats = set[key];
    const format = formats.find(f => f.ext === 'json3') || formats.find(f => f.ext === 'vtt') || formats[0];
    if (!format?.url) continue;
    return { lang: key.replace(/-orig$/i, ''), auto: set === auto, url: format.url, ext: format.ext || null };
  }
  return null;
}

// ---------------------------------------------------------------- lecture
function runTool(file, args, { signal, timeout = 60_000, exec = execFile } = {}) {
  return new Promise((resolve, reject) => exec(file, args, {
    windowsHide: true, timeout, signal, maxBuffer: 64 << 20, encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  }, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr: String(stderr || '') })) : resolve(String(stdout)))));
}
// « ERROR: [youtube] abc: Video unavailable » → « Video unavailable ».
const toolError = e => (String(e?.stderr || '').split(/\r?\n/).reverse().find(l => /ERROR/.test(l)) || e?.message || String(e))
  .replace(/^.*?ERROR:\s*(\[[^\]]*\]\s*[\w-]+:\s*)?/, '').trim().slice(0, 300);

async function fetchText(target, { fetchImpl, signal, limit = 8_000_000, timeout = 30_000 }) {
  const url = new URL(target);
  if (url.protocol !== 'https:' || !/(^|\.)(youtube\.com|googlevideo\.com)$/i.test(url.hostname)) throw new Error('adresse inattendue');
  const reading = withTimeout(signal, timeout);
  const response = await fetchImpl(url, { signal: reading, redirect: 'error', headers: { 'User-Agent': UA, 'Accept-Language': 'fr,en;q=0.8' } });
  if (!response.ok) { try { await response.body?.cancel(); } catch { /* rien à lire */ } throw new Error(`HTTP ${response.status}`); }
  return (await readWebText(response, reading, limit)).text;
}

async function infoFromYtDlp(url, { ytDlp, signal, exec }) {
  return JSON.parse(await runTool(ytDlp, ['-J', '--skip-download', '--no-warnings', '--no-playlist', '--', url], { signal, exec, timeout: 90_000 }));
}

// Objet JSON affecté à `name` dans une page (var ytInitialPlayerResponse = {...};), lu en un seul passage.
export function extractObject(text, name) {
  const at = text.search(new RegExp(`${name}\\s*=\\s*\\{`));
  if (at < 0) return null;
  const start = text.indexOf('{', at); let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; } }
  }
  return null;
}

async function infoFromPage(id, { fetchImpl, signal }) {
  const html = await fetchText(`https://www.youtube.com/watch?v=${id}&hl=fr`, { fetchImpl, signal, limit: 6_000_000 });
  const player = extractObject(html, 'ytInitialPlayerResponse');
  if (!player?.videoDetails) throw new Error(player?.playabilityStatus?.reason || 'page de la vidéo illisible');
  const d = player.videoDetails; const micro = player.microformat?.playerMicroformatRenderer || {};
  const subtitles = {}, automatic_captions = {};
  for (const t of player.captions?.playerCaptionsTracklistRenderer?.captionTracks || []) {
    if (!t?.baseUrl || !t.languageCode) continue;
    const [set, key] = t.kind === 'asr' ? [automatic_captions, `${t.languageCode}-orig`] : [subtitles, t.languageCode];
    (set[key] ||= []).push({ ext: 'json3', url: new URL(t.baseUrl + '&fmt=json3', 'https://www.youtube.com').href });
  }
  return {
    id, title: d.title, channel: d.author, duration: Number(d.lengthSeconds) || null, view_count: Number(d.viewCount) || null,
    description: d.shortDescription || '', tags: d.keywords || [], is_live: Boolean(d.isLive), language: null,
    upload_date: (micro.publishDate || micro.uploadDate || '').slice(0, 10).replace(/-/g, '') || null,
    subtitles, automatic_captions,
  };
}

async function readTrack(track, { fetchImpl, signal }) {
  const raw = await fetchText(track.url, { fetchImpl, signal });
  if (!raw.trim()) throw new Error('piste vide');
  let cues;
  if (track.ext === 'vtt' || /^WEBVTT/.test(raw.trimStart())) cues = parseVtt(raw);
  else { try { cues = parseJson3(raw); } catch { cues = parseVtt(raw); } }
  if (!cues.length) throw new Error('piste vide');
  return cues;
}

/** Télécharge l'audio, le découpe (ffmpeg) et le fait transcrire morceau par morceau par le service de voix. */
// Mesuré le 25/11/2026 (déjà vu le 25/10) : le client par défaut de yt-dlp reçoit un 403 au téléchargement,
// le client « android » passe. YouTube change souvent : la liste se règle dans youtube.clients.
export const AUDIO_CLIENTS = [null, 'android'];

export async function listenAudio(url, info, { ytDlp, ffmpeg, voice, signal, exec, fetchImpl, chunkSeconds = 180, long, clients = AUDIO_CLIENTS }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oppy-youtube-'));
  try {
    let failure = null;
    for (const client of clients.length ? clients : [null]) {
      signal?.throwIfAborted();
      try {
        await runTool(ytDlp, ['-f', 'bestaudio[abr<=160]/bestaudio/best', '--no-playlist', '--no-part', '--no-warnings', '--no-progress',
          ...(client ? ['--extractor-args', `youtube:player_client=${client}`] : []),
          '-o', path.join(dir, 'audio.%(ext)s'), '--', url], { signal, exec, timeout: 20 * 60_000 });
        failure = null; break;
      } catch (e) {
        signal?.throwIfAborted(); failure = toolError(e);
        for (const f of await fs.readdir(dir)) await fs.rm(path.join(dir, f), { force: true }).catch(() => {});
      }
    }
    if (failure) throw new Error(`audio non téléchargé (${failure})`);
    const audio = (await fs.readdir(dir)).find(f => f.startsWith('audio.'));
    if (!audio) throw new Error('audio non téléchargé');
    let parts = [{ file: path.join(dir, audio), start: 0 }];
    if (ffmpeg) {
      try {
        await runTool(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', path.join(dir, audio), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '24k',
          '-f', 'segment', '-segment_time', String(chunkSeconds), '-reset_timestamps', '1', path.join(dir, 'part%03d.ogg')], { signal, exec, timeout: 15 * 60_000 });
        const cut = (await fs.readdir(dir)).filter(f => /^part\d+\.ogg$/.test(f)).sort();
        if (cut.length) parts = cut.map((f, i) => ({ file: path.join(dir, f), start: i * chunkSeconds }));
      } catch (e) { signal?.throwIfAborted(); /* sans ffmpeg utilisable : le fichier entier, en un seul morceau */ }
    }
    const language = info.language ? String(info.language).split(/[-_]/)[0] : voice.language || null;
    const lines = [];
    for (const part of parts) {
      signal?.throwIfAborted();
      const form = new FormData();
      form.append('file', new Blob([await fs.readFile(part.file)]), path.basename(part.file));
      form.append('model', 'whisper-1'); form.append('response_format', 'json');
      if (language) form.append('language', language);
      let response;
      try { response = await fetchImpl(voice.url + '/v1/audio/transcriptions', { method: 'POST', body: form, redirect: 'error', signal: withTimeout(signal, 15 * 60_000) }); }
      catch (e) { signal?.throwIfAborted(); throw new Error('le service de voix ne répond pas'); }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`transcription refusée (${data.detail || data.error || `HTTP ${response.status}`})`);
      const text = String(data.text || '').replace(/\s+/g, ' ').trim();
      if (text) lines.push(`[${clock(part.start, long)}] ${text}`);
    }
    if (!lines.length) throw new Error('rien d’audible');
    return lines.join('\n');
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

const frenchDate = d => (/^\d{8}$/.test(d || '') ? `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}` : null);
const count = n => (Number.isFinite(n) && n >= 0 ? Math.round(n).toLocaleString('fr-FR').replace(/ | /g, ' ') : null);

/**
 * Lit une vidéo YouTube : { url, title, channel, duration, transcript (source ou null), content, truncated }.
 * Options : ytDlp (chemin ou nom, false pour s'en passer), ffmpeg, voice ({ url, language } du service de voix, ou null),
 * listen (false : jamais d’écoute de l’audio), clients (clients yt-dlp essayés pour l’audio), maxListenMinutes, prefer (langues des sous-titres manuels), maxChars.
 */
export async function youtubeRead(target, {
  ytDlp = 'yt-dlp', ffmpeg = 'ffmpeg', voice = null, listen: canListen = true, maxListenMinutes = 90, prefer = ['fr', 'en'], clients = AUDIO_CLIENTS,
  maxChars = 150_000, signal, exec = execFile, fetchImpl = fetch,
} = {}) {
  const id = youtubeId(target);
  if (!id) throw new Error('Lien de vidéo YouTube invalide.');
  const url = `https://www.youtube.com/watch?v=${id}`;
  const notes = [];
  let info = null, ytError = null;
  if (ytDlp) {
    try { info = await infoFromYtDlp(url, { ytDlp, signal, exec }); }
    catch (e) {
      signal?.throwIfAborted();
      if (e?.code === 'ENOENT') ytDlp = null; else ytError = toolError(e);
    }
  }
  if (!info) {
    try { info = await infoFromPage(id, { fetchImpl, signal }); }
    catch (e) { signal?.throwIfAborted(); throw new Error(`Vidéo YouTube illisible : ${ytError || e.message}.`); }
  }
  const long = (info.duration || 0) >= 3600;

  let transcript = '', source = null;
  if (info.is_live) notes.push('vidéo en direct : pas de transcription');
  else {
    const track = pickTrack(info, prefer);
    if (track) {
      try { transcript = paragraphs(await readTrack(track, { fetchImpl, signal }), { long }); source = `${track.auto ? 'sous-titres automatiques' : 'sous-titres'} (${track.lang})`; }
      catch (e) { signal?.throwIfAborted(); notes.push(`sous-titres illisibles (${e.message})`); }
    } else notes.push('la vidéo n’a pas de sous-titres');
    if (!transcript) {
      if (!canListen || !voice?.url) notes.push('écoute de l’audio non configurée');
      else if (!ytDlp) notes.push('écoute de l’audio impossible sans yt-dlp');
      else if (info.duration && info.duration > maxListenMinutes * 60) notes.push(`vidéo trop longue pour écouter l’audio (plus de ${maxListenMinutes} min)`);
      else {
        try { transcript = await listenAudio(url, info, { ytDlp, ffmpeg, voice, signal, exec, fetchImpl, long, clients }); source = 'écoute de l’audio (transcription locale)'; }
        catch (e) { signal?.throwIfAborted(); notes.push(`écoute de l’audio impossible : ${e.message}`); }
      }
    }
  }

  const facts = [
    info.channel || info.uploader ? `Chaîne : ${info.channel || info.uploader}` : null,
    info.duration ? `Durée : ${clock(info.duration)}` : null,
    frenchDate(info.upload_date) ? `Publiée le ${frenchDate(info.upload_date)}` : null,
    count(info.view_count) ? `${count(info.view_count)} vues` : null,
    count(info.like_count) ? `${count(info.like_count)} j’aime` : null,
  ].filter(Boolean);
  const start = startSeconds(target);
  const chapters = (info.chapters || []).filter(c => c && c.title).map(c => `${clock(c.start_time, long)} ${c.title}`);
  const tags = (info.tags || []).slice(0, 15);
  const description = String(info.description || '').trim();
  const sections = [
    `Vidéo YouTube : ${info.title || id}`,
    facts.join(' · '),
    `Adresse : ${url}${start ? ` (le lien démarre à ${clock(start, long)})` : ''}`,
    tags.length ? `Mots-clés : ${tags.join(', ')}` : null,
    description ? `\nDescription :\n${description.length > 5000 ? description.slice(0, 5000) + '…' : description}` : null,
    chapters.length ? `\nChapitres :\n${chapters.join('\n')}` : null,
    transcript
      ? `\nTranscription — ${source} :\n${transcript}`
      : `\nTranscription : aucune (${notes.join(' ; ') || 'indisponible'}). Tu n’as que le titre, la description et les chapitres : dis-le si tu parles du contenu de la vidéo.`,
  ].filter(Boolean);
  const content = sections.join('\n');
  return {
    url, title: info.title || null, channel: info.channel || info.uploader || null, duration: info.duration || null,
    transcript: source,
    note: transcript ? 'Ce qui se dit dans la vidéo est dans « Transcription » ; une transcription automatique peut se tromper sur les noms propres. Pour une longue vidéo, read_tool_result donne la suite.' : undefined,
    content: content.slice(0, maxChars), truncated: content.length > maxChars || undefined,
  };
}

/** Réglage « youtube » de la configuration → options de youtubeRead ; false quand il est coupé (enabled: false).
 *  voice : le service de voix déjà vérifié par le serveur (adresse locale), ou null. */
export function youtubeOptions(config, voice = null) {
  const c = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  if (c.enabled === false) return false;
  const tool = (value, fallback) => (value === false || value === null ? null : typeof value === 'string' && value.trim() ? value.trim() : fallback);
  const minutes = Number(c.maxListenMinutes);
  return {
    ytDlp: tool(c.ytDlp, 'yt-dlp'), ffmpeg: tool(c.ffmpeg, 'ffmpeg'), listen: c.listen !== false, voice: c.listen === false ? null : voice,
    maxListenMinutes: Number.isFinite(minutes) && minutes > 0 ? Math.min(600, minutes) : 90,
    clients: Array.isArray(c.clients) ? c.clients.filter(x => x === null || (typeof x === 'string' && /^[\w-]{1,30}$/.test(x))) : AUDIO_CLIENTS,
  };
}
