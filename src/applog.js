// 运行日志：console 输出同时写到 数据目录/logs/app-日期.log，出问题时能查。
// 只保留最近 7 天，每天最多 5MB（超了就不再写，避免把盘写满）。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');

const KEEP_DAYS = 7;
const MAX_BYTES_PER_DAY = 5 * 1024 * 1024;

function setupLogging(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return () => {}; }
  let day = '';
  let file = '';
  let size = 0;
  let full = false;

  const pad = (n) => String(n).padStart(2, '0');
  function rotate(now) {
    const d = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    if (d === day) return;
    day = d;
    file = path.join(dir, `app-${d}.log`);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    full = size >= MAX_BYTES_PER_DAY;
    // 删掉 7 天前的日志
    try {
      const cutoff = now.getTime() - KEEP_DAYS * 86400000;
      for (const f of fs.readdirSync(dir)) {
        const m = /^app-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
        if (m && new Date(m[1] + 'T00:00:00').getTime() < cutoff) fs.rmSync(path.join(dir, f), { force: true });
      }
    } catch {}
  }

  function write(level, args) {
    const now = new Date();
    rotate(now);
    if (full) return;
    const text = args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 4, breakLength: 160 }))).join(' ');
    let line = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${level} ${text}\n`;
    if (size + line.length > MAX_BYTES_PER_DAY) { line = `${line.slice(0, 9)}今天的日志已到 5MB 上限，之后不再记录\n`; full = true; }
    size += Buffer.byteLength(line);
    fs.appendFile(file, line, () => {});
  }

  for (const [method, level] of [['log', 'INFO'], ['info', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR']]) {
    const orig = console[method].bind(console);
    console[method] = (...args) => {
      write(level, args);
      orig(...args);
    };
  }
  // 只记录，不改变原来的出错处理方式
  process.on('uncaughtExceptionMonitor', (err) => write('FATAL', [err && err.stack || err]));
  return write;
}

module.exports = { setupLogging };
