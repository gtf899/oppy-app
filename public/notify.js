// Desktop notifications and a short beep. Browser APIs are injected for tests.

const BURST_MS = 5000;   // at most one notification per tag in this window
const BEEP_MS = 180;
const BEEP_HZ = 880;
const BEEP_GAIN = 0.05;

export function createNotifier({ Notification, AudioContext, isHidden, prefs, now = Date.now }) {
  const supported = typeof Notification === 'function';
  const lastByTag = new Map();

  function permission() {
    if (!supported) return 'unsupported';
    try { return Notification.permission; } catch { return 'unsupported'; }
  }

  async function request() {
    if (!supported) return 'unsupported';
    try {
      if (Notification.permission === 'default') await Notification.requestPermission();
    } catch { /* ignore: the user may have dismissed or the API may be blocked */ }
    return permission();
  }

  function beep() {
    try {
      const p = prefs() || {};
      if (!p.sound || typeof AudioContext !== 'function') return;
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = BEEP_HZ;
      gain.gain.value = BEEP_GAIN;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + BEEP_MS / 1000);
      setTimeout(() => {
        try { Promise.resolve(ctx.close()).catch(() => {}); } catch { /* ignore */ }
      }, BEEP_MS + 50);
    } catch { /* ignore: audio is optional */ }
  }

  async function notify(title, body, { tag = 'atelier', force = false } = {}) {
    try {
      const p = prefs() || {};
      if (!p.notify) return false;
      if (permission() !== 'granted') return false;
      if (!force && !isHidden()) return false;
      const t = now();
      const last = lastByTag.get(tag);
      if (last !== undefined && t - last < BURST_MS) return false;
      lastByTag.set(tag, t);
      new Notification(title, { body, tag, silent: true });
      if (p.sound) beep();
      return true;
    } catch {
      return false;
    }
  }

  return { supported, permission, request, notify, beep };
}
