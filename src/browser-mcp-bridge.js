'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function canConnect(port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const finish = (ok) => {
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    sock.setTimeout(500);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

function cleanDaemonEnv(raw) {
  const env = require('./third-party-env').thirdPartyEnv(raw);
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_BASE_URL;
  delete env.NODE_USE_ENV_PROXY;
  delete env.ELECTRON_RUN_AS_NODE;
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    if (String(env[k] || '').includes('127.0.0.1:17890')) delete env[k];
  }
  return env;
}

/**
 * Lazily runs @playwright/mcp in HTTP mode outside claude-taotao.sb and proxies
 * authenticated /mcp/browser requests from guarded Claude sessions.
 */
function createBrowserMcpBridge({ getLaunchSpec, getEnv, log = () => {} } = {}) {
  let child = null;
  let activePort = 0;
  let starting = null;
  let disposed = false;

  function clearProc(proc) {
    if (child === proc) {
      child = null;
      activePort = 0;
    }
  }

  async function ensureStarted() {
    if (disposed) throw new Error('BROWSER_MCP_DISPOSED');
    if (child && activePort > 0) return activePort;
    if (starting) return starting;

    starting = (async () => {
      const spec = typeof getLaunchSpec === 'function' ? await getLaunchSpec() : null;
      if (!spec || !spec.command || !spec.entry || !fs.existsSync(spec.entry)) {
        throw new Error('Playwright MCP 未就绪，请检查内置扩展与 Node 环境');
      }
      const env = cleanDaemonEnv(typeof getEnv === 'function' ? await getEnv() : process.env);
      const port = await pickFreePort();
      const args = [
        spec.entry,
        '--port', String(port),
        '--host', '127.0.0.1',
        '--allowed-hosts', '*',
        '--shared-browser-context',
        ...(Array.isArray(spec.args) ? spec.args : []),
      ];

      let proc;
      try {
        proc = spawn(spec.command, args, {
          cwd: spec.cwd || path.dirname(spec.entry),
          env,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        throw new Error('无法启动浏览器 MCP 服务：' + e.message);
      }

      child = proc;
      activePort = port;
      let exited = false;
      let exitInfo = '';
      let stderrTail = '';

      proc.stdout?.on('data', () => {});
      proc.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-1000);
      });
      proc.once('exit', (code, sig) => {
        exited = true;
        exitInfo = sig ? `signal ${sig}` : `code ${code}`;
        clearProc(proc);
      });
      proc.once('error', (err) => {
        exited = true;
        exitInfo = err.message;
        clearProc(proc);
      });

      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (disposed) {
          killProc(proc);
          throw new Error('BROWSER_MCP_DISPOSED');
        }
        if (exited) {
          throw new Error(`浏览器 MCP 服务提前退出 (${exitInfo})${stderrTail ? ': ' + stderrTail.trim() : ''}`);
        }
        if (await canConnect(port)) {
          log('BROWSER_MCP_BRIDGE_READY', { port });
          return port;
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      killProc(proc);
      clearProc(proc);
      throw new Error('浏览器 MCP 服务启动超时');
    })();

    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  function killProc(proc) {
    if (!proc || !proc.pid) return;
    const pid = proc.pid;
    try {
      if (process.platform !== 'win32') process.kill(-pid, 'SIGTERM');
      else proc.kill('SIGTERM');
    } catch {
      try { proc.kill('SIGTERM'); } catch {}
    }
    const timer = setTimeout(() => {
      try {
        if (process.platform !== 'win32') process.kill(-pid, 'SIGKILL');
        else proc.kill('SIGKILL');
      } catch {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }, 500);
    timer.unref?.();
  }

  async function proxy(req, res) {
    req.setTimeout?.(0);
    res.setTimeout?.(0);

    let port;
    try {
      port = await ensureStarted();
    } catch (e) {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'BROWSER_MCP_UNAVAILABLE', message: String(e?.message || e) }));
      }
      req.resume();
      return;
    }

    const qIdx = req.url.indexOf('?');
    const suffix = qIdx >= 0 ? req.url.slice(qIdx) : '';
    const headers = {};
    for (const [k, v] of Object.entries(req.headers || {})) {
      const low = k.toLowerCase();
      if (low === 'authorization' || low === 'host' || low === 'origin' || low === 'connection') continue;
      if (v !== undefined) headers[k] = v;
    }
    headers.host = `127.0.0.1:${port}`;

    let upstream = null;
    const abortUpstream = () => {
      if (upstream && !upstream.destroyed) upstream.destroy();
    };
    res.on('close', () => {
      if (!res.writableEnded) abortUpstream();
    });

    upstream = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp' + suffix,
        method: req.method,
        headers,
      },
      (upRes) => {
        if (res.destroyed) {
          upRes.resume();
          return;
        }
        const outHeaders = { ...upRes.headers };
        delete outHeaders['transfer-encoding'];
        res.writeHead(upRes.statusCode || 502, outHeaders);
        upRes.pipe(res);
      }
    );

    upstream.setTimeout?.(0);
    upstream.once('error', (err) => {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'BROWSER_MCP_PROXY_ERROR', message: err.message }));
      } else if (!res.destroyed) {
        res.destroy();
      }
    });

    req.once('aborted', abortUpstream);
    req.pipe(upstream);
  }

  async function dispose() {
    disposed = true;
    const proc = child;
    child = null;
    activePort = 0;
    if (proc) killProc(proc);
  }

  return { proxy, dispose, _ensureStarted: ensureStarted };
}

module.exports = { createBrowserMcpBridge, cleanDaemonEnv };
