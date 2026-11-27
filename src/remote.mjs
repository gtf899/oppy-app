import fs from 'node:fs';

// Remote access (phone…) through a private network such as Tailscale: the
// server still listens on 127.0.0.1 only, `tailscale serve` relays HTTPS to it.
// A page is accepted only from these private names, over HTTPS:
//   remote.hosts : names written in the profile;
//   remote.file  : a JSON { actif, hote } kept by another tool (the suite's
//                  acces-mobile.ps1), re-read when it changes.
const PRIVATE_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/;
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/;

export class Remote {
  constructor({ hosts = [], file = null } = {}) {
    this.hosts = hosts.map(h => String(h).trim().toLowerCase()).filter(h => PRIVATE_NAME.test(h));
    this.file = file; this.cache = null;
  }
  fromFile() {
    if (!this.file) return [];
    let stamp;
    try { stamp = fs.statSync(this.file).mtimeMs; } catch { this.cache = null; return []; }
    if (this.cache?.stamp === stamp) return this.cache.hosts;
    let hosts = [];
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^﻿/, ''));
      const name = String(data.hote || '').trim().toLowerCase().replace(/\.$/, '');
      if (data.actif !== false && PRIVATE_NAME.test(name)) hosts = [name];
    } catch { hosts = []; }
    this.cache = { stamp, hosts };
    return hosts;
  }
  names() { return [...new Set([...this.hosts, ...this.fromFile()])]; }
  /** 'local', 'remote' or null for a Host header. */
  kind(host) {
    if (LOCAL_HOST.test(host)) return 'local';
    const name = host.toLowerCase().replace(/:\d+$/, '');
    return this.names().includes(name) ? 'remote' : null;
  }
  /** The only browser origin accepted for that host. */
  origin(host) { return this.kind(host) === 'remote' ? `https://${host.toLowerCase()}` : `http://${host}`; }
}
