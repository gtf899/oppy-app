import test from 'node:test';
import assert from 'node:assert/strict';
import { pickGame, detectGame, resetGameCache } from '../src/game-detect.mjs';

const r = String.raw;

test('jeux : bibliothèques et noms connus, sans les lanceurs ni Wallpaper Engine (cas observés le 24/11)', () => {
  assert.equal(pickGame([
    { name: 'wallpaper64', path: r`D:\SteamLibrary\steamapps\common\wallpaper_engine\wallpaper64.exe` },
    { name: 'RiotClientServices', path: r`C:\Riot Games\Riot Client\RiotClientServices.exe` },
    { name: 'RiotClientCrashHandler', path: r`C:\Riot Games\Riot Client\RiotClientCrashHandler.exe` },
    { name: 'EpicGamesLauncher', path: r`C:\Program Files (x86)\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe` },
    { name: 'steam', path: r`C:\Program Files (x86)\Steam\steam.exe` },
  ]), null);
  assert.equal(pickGame([{ name: 'RocketLeague', path: r`C:\Program Files\Epic Games\rocketleague\Binaries\Win64\RocketLeague.exe` }]), 'RocketLeague');
  assert.equal(pickGame([{ name: 'VALORANT-Win64-Shipping', path: r`C:\Riot Games\VALORANT\live\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe` }]), 'VALORANT-Win64-Shipping');
  assert.equal(pickGame([{ name: 'Hades', path: r`D:\SteamLibrary\steamapps\common\Hades\x64\Hades.exe` }]), 'Hades');
  assert.equal(pickGame([{ name: 'cs2', path: r`E:\Jeux\cs2.exe` }]), 'cs2', 'nom connu hors bibliothèque');
});

test('jeux : réponse gardée 20 s, et « on ne sait pas » = pas de jeu', async () => {
  resetGameCache(); let calls = 0;
  const list = async () => { calls++; return [{ name: 'RocketLeague', path: r`X:\Epic Games\rl\RocketLeague.exe` }]; };
  assert.equal(await detectGame({ now: 1000, list }), 'RocketLeague');
  assert.equal(await detectGame({ now: 15_000, list }), 'RocketLeague'); assert.equal(calls, 1);
  assert.equal(await detectGame({ now: 40_000, list: async () => { throw new Error('powershell absent'); } }), null);
  resetGameCache();
});
