// Runs a regular expression from search_text on other threads, so that a pattern that backtracks for ever cannot
// freeze the whole server: the caller stops this thread when a file takes too long (see workspace.mjs).
import { parentPort, workerData } from 'node:worker_threads';

const re = new RegExp(workerData.source, 'i');
parentPort.on('message', ({ id, lines }) => {
  const hits = [];
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
  parentPort.postMessage({ id, hits });
});
