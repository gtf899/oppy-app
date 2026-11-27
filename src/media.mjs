// Read-only access to the media files that tools produce (videos, images), for the player in the
// conversation. Only files under the folders listed in `mediaDirs` (profile), only media types,
// symlinks and junctions resolved before checking, HTTP Range supported so a video can seek.
import fs from 'node:fs';
import path from 'node:path';
import { isWithin } from './containment.mjs';

const TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/** Resolves a requested path to a real media file under one of the roots, or returns { error, status }. */
export function resolveMedia(roots, requested) {
  if (typeof requested !== 'string' || !requested || requested.length > 600 || requested.includes('\0')) return { error: 'Chemin invalide.', status: 400 };
  const type = TYPES[path.extname(requested).toLowerCase()];
  if (!type) return { error: 'Type de fichier non servi.', status: 415 };
  if (!path.isAbsolute(requested)) return { error: 'Chemin absolu requis.', status: 400 };
  let real;
  try { real = fs.realpathSync(requested); } catch { return { error: 'Fichier introuvable.', status: 404 }; }
  for (const root of roots) {
    let realRoot;
    try { realRoot = fs.realpathSync(root); } catch { continue; }
    if (isWithin(realRoot, real, { self: false })) {
      const stat = fs.statSync(real);
      if (!stat.isFile()) return { error: 'Fichier introuvable.', status: 404 };
      return { file: real, size: stat.size, type };
    }
  }
  return { error: 'Dossier non autorisé.', status: 403 };
}

/** HTTP handler: GET /api/media?path=... Writes the response itself. */
export function serveMedia(roots, request, response, url) {
  const r = resolveMedia(roots, url.searchParams.get('path'));
  const fail = (status, message) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify({ error: message })); };
  if (r.error) return fail(r.status, r.error);
  const headers = { 'Content-Type': r.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range || ''));
  let start = 0; let end = r.size - 1; let status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), r.size - 1); }
    else { start = Math.max(0, r.size - Number(range[2])); }
    if (!(start <= end) || start >= r.size) { response.writeHead(416, { 'Content-Range': `bytes */${r.size}` }); return response.end(); }
    status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${r.size}`;
  }
  headers['Content-Length'] = r.size ? end - start + 1 : 0;
  response.writeHead(status, headers);
  if (request.method === 'HEAD' || !r.size) return response.end();
  fs.createReadStream(r.file, { start, end }).on('error', () => response.destroy()).pipe(response);
}
