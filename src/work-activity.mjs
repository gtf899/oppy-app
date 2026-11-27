// L'activité de travail jour par jour, pour les carrés de l'accueil du mode Travailler (public/code-home.js) :
// tes messages et les actions du modèle dans les sessions de travail, plus tes commits dans les dépôts de ces
// sessions (auteur = git config user.email du dépôt, toutes branches, chaque commit compté une fois).
// Aucun contenu n'est renvoyé : des nombres par jour et les identifiants des sessions actives ce jour-là.
import { gitCommits as defaultCommits } from './system.mjs';

const pad = n => String(n).padStart(2, '0');
export const isoDay = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const midnight = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Plus longue suite de jours actifs, et celle en cours (aujourd'hui vide ne la casse pas encore). */
export function streaks(days) {
  let longest = 0; let run = 0;
  for (const d of days) { run = d.total ? run + 1 : 0; longest = Math.max(longest, run); }
  let current = 0; const last = days.length - 1;
  for (let i = days[last]?.total ? last : last - 1; i >= 0 && days[i].total; i--) current++;
  return { current, longest };
}

export function createWorkActivity(store, { commits = defaultCommits, now = () => Date.now(), ttl = 60_000, maxRepos = 16, span = 365 } = {}) {
  let cache = null; let pending = null;
  async function compute() {
    const today = midnight(now());
    // Du même jour de la semaine il y a un an jusqu'à aujourd'hui (changement d'heure compris).
    const dates = []; for (let i = span - 1; i >= 0; i--) { const d = new Date(today); d.setDate(d.getDate() - i); dates.push(isoDay(d)); }
    const start = new Date(`${dates[0]}T00:00:00`).getTime();
    const byDay = new Map(dates.map(date => [date, { date, messages: 0, actions: 0, commits: 0, sessions: new Set() }]));
    const work = store.state.sessions.filter(s => s.mode === 'work');
    for (const s of work) {
      for (const m of s.messages || []) {
        if (!Number.isFinite(m.at) || m.at < start) continue;
        const day = byDay.get(isoDay(m.at)); if (!day) continue;
        if (m.role === 'user' && !m.synthetic && !m.quiet && !m.local) { day.messages++; day.sessions.add(s.id); }
        if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
          const n = m.tool_calls.filter(c => c?.function?.name !== 'update_plan').length;
          if (n) { day.actions += n; day.sessions.add(s.id); }
        }
      }
    }
    // Les dépôts : ceux des sessions les plus récentes d'abord, puis les dossiers retenus.
    const folders = [...new Set([...work.sort((a, b) => (b.updated || 0) - (a.updated || 0)).map(s => s.folder), ...(store.state.folders || [])].filter(Boolean))].slice(0, maxRepos);
    const seen = new Set(); let repos = 0;
    const lists = await Promise.all(folders.map(f => commits(f, start).catch(() => null)));
    for (const list of lists) {
      if (!list) continue;
      // Deux dossiers du même dépôt (sous-dossier, worktree) partagent leurs commits : compté une fois.
      if (list.length && list.every(c => seen.has(c.hash))) continue;
      if (list.length) repos++;
      for (const c of list) {
        if (seen.has(c.hash)) continue; seen.add(c.hash);
        const day = byDay.get(isoDay(c.at)); if (day) day.commits++;
      }
    }
    const days = [...byDay.values()].map(d => ({ date: d.date, messages: d.messages, actions: d.actions, commits: d.commits,
      total: d.messages + d.actions + d.commits, sessions: [...d.sessions].slice(0, 8) }));
    const sum = k => days.reduce((n, d) => n + d[k], 0);
    return { today: dates.at(-1), days, repos,
      totals: { messages: sum('messages'), actions: sum('actions'), commits: sum('commits'), total: sum('total'), activeDays: days.filter(d => d.total).length, ...streaks(days) } };
  }
  return async function activity({ fresh = false } = {}) {
    if (!fresh && cache && now() - cache.at < ttl) return cache.value;
    pending ||= compute().then(value => { cache = { at: now(), value }; return value; }).finally(() => { pending = null; });
    return pending;
  };
}
