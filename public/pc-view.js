// A normal link opens this tab first, so a slow startup cannot trigger popup blocking.
const title = document.getElementById('pc-title');
const message = document.getElementById('pc-message');
const retry = document.getElementById('pc-retry');
let busy = false;

async function openPc() {
  if (busy) return;
  busy = true; retry.hidden = true;
  title.textContent = 'Ouverture de son PC';
  message.textContent = 'Son PC démarre s’il est éteint. L’écran s’affichera dès qu’il sera prêt.';
  try {
    const bootstrap = await fetch('/api/bootstrap', { signal: AbortSignal.timeout(10_000) });
    if (!bootstrap.ok) throw new Error('OPPY ne répond pas. Réessaie dans un instant.');
    const { token } = await bootstrap.json();
    const response = await fetch('/api/pc-view/start', { method: 'POST', headers: { 'X-Atelier-Token': token }, signal: AbortSignal.timeout(165_000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Son PC n’a pas pu démarrer. Réessaie.');
    location.replace(result.url);
  } catch (error) {
    title.textContent = 'Son PC ne s’est pas ouvert';
    message.textContent = ['TimeoutError', 'AbortError'].includes(error.name)
      ? 'Le démarrage prend plus de temps que prévu. Réessaie dans un instant.'
      : error.message === 'Failed to fetch' ? 'La connexion à OPPY a été interrompue. Réessaie dans un instant.' : error.message;
    retry.hidden = false;
    retry.focus();
  } finally { busy = false; }
}

retry.addEventListener('click', openPc);
openPc();
