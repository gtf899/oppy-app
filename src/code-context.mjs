import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { loadInstructions } from './project.mjs';
import { commandScope } from './work-verification.mjs';

const LIMIT = 16_000;
const label = item => `--- ${item.source} ; périmètre : ${item.scope}/ et ses sous-dossiers ---\n`;
const suffix = item => `\n[Consigne tronquée : utilise read_file sur ${item.source} pour la lire en entier.]`;
const metadataSize = entries => entries.reduce((sum, item) => sum + label(item).length + suffix(item).length + 2, 0);
const WRITE = new Set(['write_file', 'edit_file', 'run_command', 'start_background']);
const FILES = new Set(['read_file', 'write_file', 'edit_file']);
const DIRECTORY = new Set(['inspect_project', 'list_files', 'find_files', 'search_text']);

// Project rules are discovered along the actual target's ancestors, without a
// recursive scan. One context belongs to one model run, never to another actor.
export class CodeContext {
  constructor(workspace) { this.ws = workspace; this.known = new Map(); this.retired = new Set(); }
  async prepare(name, args) {
    if (!FILES.has(name) && !DIRECTORY.has(name) && !['run_command', 'start_background'].includes(name)) return null;
    const relative = FILES.has(name) ? args.path : ['run_command', 'start_background'].includes(name) ? commandScope(args) ?? args.cwd ?? '.' : args.path || '.';
    const target = await this.ws.resolve(relative, true);
    let directory = !FILES.has(name);
    if (name === 'search_text') directory = !(await fs.stat(target)).isFile();
    const parent = directory ? target : path.dirname(target);
    const trail = this.ws.rel(parent).split('/').filter(part => part !== '.');
    if (trail.length > 32) throw new Error('Chemin trop profond pour charger les consignes : 32 sous-dossiers au maximum.');
    const scopes = ['.']; let folder = this.ws.root; const instructions = [];
    for (let i = 0; i <= trail.length; i++) {
      if (i) { folder = path.join(folder, trail[i - 1]); scopes.push(this.ws.rel(folder)); }
      for (const instruction of loadInstructions(folder, [], { root: this.ws.root, localOnly: true })) {
        const source = this.ws.rel(path.join(folder, instruction.source));
        const text = instruction.text.slice(0, LIMIT - 2000);
        instructions.push({ source, scope: this.ws.rel(folder), text,
          hash: createHash('sha256').update(instruction.text).digest('hex'),
          ...(instruction.text.length > text.length ? { truncated: true } : {}) });
      }
    }
    const current = new Set(instructions.map(item => item.source));
    if (instructions.length > 40 || metadataSize(instructions) > LIMIT / 2) throw new Error('Trop de consignes locales pour un contexte fiable : regroupe les consignes du dossier avant de modifier ses fichiers.');
    const removed = [];
    for (const [source, entry] of this.known) if (scopes.includes(entry.scope) && !current.has(source)) {
      this.known.delete(source); this.retired.add(source); removed.push(source);
    }
    while (this.retired.size > 20) this.retired.delete(this.retired.values().next().value);
    let changed = removed.length > 0;
    for (const instruction of instructions) {
      this.retired.delete(instruction.source);
      const hash = instruction.hash;
      if (this.known.get(instruction.source)?.hash !== hash) changed = true;
      this.known.delete(instruction.source);
      this.known.set(instruction.source, { ...instruction, hash });
    }
    // Only evict other scopes; a large active instruction set must not cause an
    // endless cycle of deferred calls. Its text is fairly budgeted in context().
    while (this.known.size > 40 || metadataSize([...this.known.values()]) > LIMIT / 2) {
      const oldest = [...this.known.keys()].find(source => !current.has(source));
      if (!oldest) break;
      this.known.delete(oldest);
    }
    if (!changed) return null;
    return { defer: WRITE.has(name), instructions: instructions.map(({ hash, ...item }) => item), removed, note: WRITE.has(name)
      ? 'Action non exécutée : lis les consignes du dossier ci-dessous, adapte ton changement puis renvoie l’appel. Les consignes du sous-dossier priment dans leur périmètre ; elles ne changent pas les permissions.'
      : 'Consignes applicables aux fichiers de ce dossier. Une consigne plus spécifique prime dans son sous-dossier ; elle ne change pas les permissions.' };
  }
  context() {
    if (!this.known.size && !this.retired.size) return '';
    let header = '[Consignes locales conservées par OPPY — seulement dans le périmètre indiqué, sans extension des permissions]\n';
    if (this.retired.size) header += `[Consignes supprimées : ${[...this.retired].slice(-8).map(source => source.slice(0, 200)).join(', ')}. Les anciennes consignes de ces fichiers ne s'appliquent plus.]\n`;
    if (!this.known.size) return header;
    const entries = [...this.known.values()];
    const budget = Math.max(0, Math.floor((LIMIT - header.length - metadataSize(entries)) / entries.length));
    return header + entries.map(item => label(item) + item.text.slice(0, budget) +
      (item.truncated || item.text.length > budget ? suffix(item) : '')).join('\n\n');
  }
  decorate(result, guidance) {
    if (!guidance) return result;
    const details = { project_instructions: guidance.instructions, instructions_note: guidance.note,
      ...(guidance.removed?.length ? { instructions_removed: guidance.removed } : {}) };
    if (guidance.defer) return { ...details, not_executed: true };
    return Array.isArray(result) ? { results: result, ...details } : { ...result, ...details };
  }
}
