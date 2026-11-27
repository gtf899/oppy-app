// Is a game running on this PC? OPPY's own answer, for when the suite's proxy does not say (its « mode jeu » off: 24/11,
// Rocket League was running and the proxy answered « jeu : aucun »). A game is a process installed in a game library
// (Steam, Epic, Riot, EA, Ubisoft, GOG) or one of a few well-known game executables — minus launchers and tools that live
// there too (Wallpaper Engine is in steamapps\common and runs all day; Riot Client stays open without a game).
// Windows only; elsewhere: null. The answer is kept 20 s (the défis ask often).
import { execFile } from 'node:child_process';

const LIBRARIES = /\\steamapps\\common\\|\\Epic Games\\|\\Riot Games\\|\\EA Games\\|\\Origin Games\\|Ubisoft Game Launcher\\games\\|\\GOG Galaxy\\Games\\|\\Battle\.net\\|\\XboxGames\\/i;
const NOT_GAMES = /wallpaper_engine|\\Riot Client\\|\\Launcher\\|Steamworks Shared|\\SteamVR\\|CrashHandler|CrashReport|EasyAntiCheat|BattlEye|BEService|UnrealCEFSubProcess|Overlay|\\Battle\.net\\Battle\.net|Agent\.exe$|\\redist\\|\\_CommonRedist\\|Soundpad|DisplayFusion|lossless ?scaling/i;
const KNOWN = /^(?:VALORANT-Win64-Shipping|RocketLeague|League of Legends|FortniteClient-Win64-Shipping|cs2|csgo|RobloxPlayerBeta|Minecraft\.Windows|GTA5|r5apex|Overwatch|eldenring|Cyberpunk2077|bg3|RDR2|destiny2|Warframe\.x64|dota2|PUBG|TslGame|FC2[4-9]|eafc2[4-9])$/i;

/** The game among these processes ({ name, path }), or null. */
export function pickGame(processes) {
  for (const p of processes || []) {
    const name = String(p?.name || ''); const where = String(p?.path || '');
    if (!name || NOT_GAMES.test(where) || NOT_GAMES.test(name)) continue;
    if (KNOWN.test(name) || LIBRARIES.test(where)) return name;
  }
  return null;
}

let cache = { at: -Infinity, value: null };
/** The running game's name, or null (also null when it cannot tell). */
export async function detectGame({ now = Date.now(), list = listProcesses } = {}) {
  if (now - cache.at < 20_000) return cache.value;
  let value = null;
  try { value = pickGame(await list()); } catch { value = null; }
  cache = { at: now, value };
  return value;
}
export function resetGameCache() { cache = { at: -Infinity, value: null }; }

function listProcesses() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-Process | Where-Object { $_.Path } | ForEach-Object { $_.ProcessName + '|' + $_.Path }"],
    { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve([]);
      resolve(String(stdout).split(/\r?\n/).filter(Boolean).map(line => { const i = line.indexOf('|'); return { name: line.slice(0, i), path: line.slice(i + 1) }; }));
    });
  });
}
