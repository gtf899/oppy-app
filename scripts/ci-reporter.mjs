// Test reporter for GitHub Actions (node --test --test-reporter=./scripts/ci-reporter.mjs).
//
// Each failing test becomes an « error » annotation: its name, file, line and the first lines of its error, shown on
// the run's page and readable through the API without signing in (the full logs are not). Used next to the usual
// « spec » reporter by .github/workflows/verify.yml; it writes nothing when every test passes.

import path from 'node:path';

const data = text => String(text ?? '').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const prop = text => data(text).replace(/:/g, '%3A').replace(/,/g, '%2C');

function message(error) {
  const cause = error?.cause && typeof error.cause === 'object' ? error.cause : error;
  const text = [cause?.code === 'ERR_TEST_FAILURE' ? '' : cause?.message, cause?.actual !== undefined ? `obtenu : ${JSON.stringify(cause.actual)?.slice(0, 200)}` : '',
    cause?.expected !== undefined ? `attendu : ${JSON.stringify(cause.expected)?.slice(0, 200)}` : '']
    .filter(Boolean).join('\n') || String(error?.message ?? 'échec');
  const where = String(cause?.stack ?? '').split('\n').find(l => /\bat\b.*\.(?:mjs|js):\d+/.test(l) && !/node:/.test(l));
  return `${text.split('\n').slice(0, 8).join('\n').slice(0, 1500)}${where ? `\n${where.trim()}` : ''}`;
}

export default async function* githubAnnotations(source) {
  let failures = 0;
  for await (const event of source) {
    if (event.type !== 'test:fail') continue;
    const { name, file, line, details } = event.data;
    // A failing file or suite is reported through its failing tests; its own entry only when nothing else says why.
    if (details?.type === 'suite' && details?.error?.failureType === 'subtestsFailed') continue;
    failures++;
    if (failures > 40) continue;
    const where = file ? `file=${prop(path.relative(process.cwd(), file).replaceAll('\\', '/'))}${line ? `,line=${line}` : ''},` : '';
    yield `::error ${where}title=${prop(String(name).slice(0, 120))}::${data(message(details?.error))}\n`;
  }
  if (failures > 40) yield `::error title=Tests::${failures} tests en échec, les 40 premiers sont annotés.\n`;
}
