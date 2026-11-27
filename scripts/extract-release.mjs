// Extract OPPY's deterministic, uncompressed ZIP format without OS dependencies.
// Validate every entry before writing any file; never interpret archive paths as host paths.
import fs from 'node:fs/promises';
import path from 'node:path';

export async function extractRelease(archive, destination) {
  const bytes = await fs.readFile(archive);
  const entries = [], seen = new Set();
  let offset = 0;
  while (offset + 4 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
    if (offset + 30 > bytes.length) throw new Error('Archive ZIP tronquée.');
    const flags = bytes.readUInt16LE(offset + 6), method = bytes.readUInt16LE(offset + 8);
    const size = bytes.readUInt32LE(offset + 18), unpacked = bytes.readUInt32LE(offset + 22);
    const nameLength = bytes.readUInt16LE(offset + 26), extraLength = bytes.readUInt16LE(offset + 28);
    const start = offset + 30 + nameLength + extraLength, end = start + size;
    if (method !== 0 || (flags & ~0x800) || size !== unpacked || end > bytes.length) throw new Error('Format ZIP inattendu ou tronqué.');
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const parts = name.split('/');
    if (!name || /[\\:\x00-\x1f]/.test(name) || parts.some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) throw new Error(`Chemin ZIP interdit : ${name}`);
    const normalized = name.toLowerCase();
    if (seen.has(normalized)) throw new Error(`Entrée ZIP dupliquée : ${name}`);
    seen.add(normalized); entries.push([parts, bytes.subarray(start, end)]); offset = end;
  }
  if (!entries.length || offset + 4 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('Archive ZIP invalide.');
  // Destination must be new: existing files or symlinks must never be overwritten.
  await fs.mkdir(destination);
  for (const [parts, content] of entries) {
    const target = path.join(destination, ...parts);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, { flag: 'wx' });
  }
  return entries.length;
}
