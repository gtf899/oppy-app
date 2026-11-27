// Validate before starting a server or contacting a model: a typo must not launch
// the whole benchmark or produce a misleading green 0/0 report.
export function benchmarkOptions(argv, scenarios, { openCode = false } = {}) {
  // openCode = any external agent CLI (OpenCode, Claude Code): same model and router, no OPPY-only options.
  const allowed = new Set(openCode ? ['only', 'repeat', 'timeout', 'router', 'model'] : ['only', 'repeat', 'timeout', 'router', 'model', 'permission', 'mode']);
  const values = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, ''); const value = argv[i + 1];
    if (!argv[i].startsWith('--') || !allowed.has(key)) throw new Error(`Option inconnue : ${argv[i]}.`);
    if (!value || value.startsWith('--')) throw new Error(`Valeur manquante : --${key}.`);
    if (values.has(key)) throw new Error(`Option répétée : --${key}.`);
    values.set(key, value);
  }
  const repeat = Number(values.get('repeat') ?? 1);
  const timeoutS = Number(values.get('timeout') ?? (openCode ? 360 : 480));
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 100) throw new Error('--repeat doit être un entier entre 1 et 100.');
  if (!Number.isFinite(timeoutS) || timeoutS < 1 || timeoutS > 3600) throw new Error('--timeout doit être compris entre 1 et 3600 secondes.');
  const permission = values.get('permission') ?? 'auto';
  if (!['auto', 'ask', 'plan'].includes(permission)) throw new Error('--permission doit être auto, ask ou plan.');
  const mode = values.get('mode') ?? 'work';
  if (!['work', 'chat'].includes(mode)) throw new Error('--mode doit être work ou chat.');
  const only = values.has('only') ? values.get('only').split(',').map(id => id.trim()) : null;
  if (only) for (const id of only) if (!scenarios.some(sc => sc.id === id)) throw new Error(`Scénario inconnu : ${id || '(vide)'}.`);
  const selected = scenarios.filter(sc => !only || only.includes(sc.id));
  if (!selected.length) throw new Error('Aucun scénario sélectionné.');
  return {
    repeat, timeoutS, permission, mode,
    router: values.get('router') ?? 'http://127.0.0.1:8085', wanted: values.get('model'),
    trials: selected.flatMap(sc => Array.from({ length: repeat }, (_, i) => ({ ...sc, run: i + 1 }))),
  };
}
