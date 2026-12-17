'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_STATE_FILE = path.join(os.homedir(), '.config', 'claude-netguard', 'logs', 'state.json');
const STALE_MS = 25000;

function readNetguardStatus(filePath = DEFAULT_STATE_FILE, now) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return statusFromData(JSON.parse(raw), now);
  } catch { return null; }
}

function statusFromData(data, now) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const rawStatus = typeof data.status === 'string' ? data.status.toUpperCase() : 'CLOSED';
    const ts = typeof data.ts === 'string' ? data.ts : '';
    const ageMs = (now ?? Date.now()) - Date.parse(ts);
    const fresh = ageMs >= -5000 && ageMs <= STALE_MS;
    const status = rawStatus === 'OPEN' ? (fresh ? 'OPEN' : 'STALE') : 'CLOSED';
    return {
      status,
      exitIp: String(data.exit_ip || data.expected_exit_ip || ''),
      loc: String(data.loc || ''),
      colo: String(data.colo || ''),
      latencyMs: Number.isFinite(data.latency_ms) ? data.latency_ms : null,
      reason: String(data.reason || ''),
      ts,
    };
}

module.exports = { DEFAULT_STATE_FILE, STALE_MS, readNetguardStatus, statusFromData };
