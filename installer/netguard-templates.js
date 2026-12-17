'use strict';

const fs = require('node:fs');
const path = require('node:path');

function buildNetguardEnv({ proxyServer, proxyPort, expectedExitIp, expectedLoc = 'US', nodeTz = 'America/Los_Angeles', probeTimeout = 8 }) {
  return [
    `PROXY_SERVER="${String(proxyServer || '').trim()}"`,
    `PROXY_PORT="${Number(proxyPort) || 443}"`,
    `EXPECTED_EXIT_IP="${String(expectedExitIp || '').trim()}"`,
    `EXPECTED_LOC="${String(expectedLoc || 'US').trim().toUpperCase()}"`,
    `NODE_TZ="${String(nodeTz || 'America/Los_Angeles').trim()}"`,
    `PROBE_TIMEOUT="${Number(probeTimeout) || 8}"`,
    '',
  ].join('\n');
}

function buildGatePy() {
  return `#!/usr/bin/env python3
"""Fail-closed verifying proxy gate for Claude Code/CLI (portable per-machine edition)."""
from __future__ import annotations

import asyncio
import json
import os
import re
import signal
import socket
import ssl
import time
from datetime import datetime, timezone

BASE_DIR = os.path.expanduser("~/.config/claude-netguard")
ENV_FILE = os.path.join(BASE_DIR, "netguard.env")
XRAY_FILE = os.path.join(BASE_DIR, "xray.json")
SSLOCAL_FILE = os.path.join(BASE_DIR, "sslocal.json")
LISTEN_HOST = "127.0.0.1"
LISTEN_PORT = 17890
UPSTREAM_HOST = "127.0.0.1"
UPSTREAM_PORT = 17891
LOG_DIR = os.path.join(BASE_DIR, "logs")
LOG_FILE = os.path.join(LOG_DIR, "gate.log")
STATE_FILE = os.path.join(LOG_DIR, "state.json")
REQUIRED_PASSES = 2


def load_target() -> tuple[str, str, int, float]:
    expected_ip = ""
    expected_loc = "US"
    proxy_port = 443
    probe_timeout = 8.0
    if os.path.isfile(XRAY_FILE):
        try:
            with open(XRAY_FILE, "r", encoding="utf-8") as f:
                xr = json.load(f)
            for ob in xr.get("outbounds", []):
                vnext = ob.get("settings", {}).get("vnext", [])
                if vnext:
                    expected_ip = str(vnext[0].get("address", "")).strip()
                    proxy_port = int(vnext[0].get("port", 443))
                    break
                srvs = ob.get("settings", {}).get("servers", [])
                if srvs:
                    expected_ip = str(srvs[0].get("address", "")).strip()
                    proxy_port = int(srvs[0].get("port", 443))
                    break
        except Exception:
            pass
    elif os.path.isfile(SSLOCAL_FILE):
        try:
            with open(SSLOCAL_FILE, "r", encoding="utf-8") as f:
                ss = json.load(f)
            expected_ip = str(ss.get("server", "")).strip()
            proxy_port = int(ss.get("server_port", 30001))
        except Exception:
            pass
    if os.path.isfile(ENV_FILE):
        try:
            with open(ENV_FILE, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    k, v = line.split("=", 1)
                    k = k.strip()
                    v = v.strip().strip('"').strip("'")
                    if k == "EXPECTED_EXIT_IP" and v:
                        expected_ip = v
                    elif k == "EXPECTED_LOC" and v:
                        expected_loc = v.upper()
                    elif k == "PROXY_PORT" and v.isdigit():
                        proxy_port = int(v)
                    elif k == "PROBE_TIMEOUT":
                        try:
                            val = float(v)
                            if 3.0 <= val <= 30.0:
                                probe_timeout = val
                        except ValueError:
                            pass
        except Exception:
            pass
    return expected_ip, expected_loc, proxy_port, probe_timeout


EXPECTED_EXIT_IP, EXPECTED_LOC, PROXY_PORT, PROBE_TIMEOUT = load_target()


def config_ready() -> bool:
    if not EXPECTED_EXIT_IP or "<YOUR_" in EXPECTED_EXIT_IP:
        return False
    return bool(re.match(r"^[0-9a-fA-F:.]+$", EXPECTED_EXIT_IP))


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def log_event(event: str, **fields) -> None:
    os.makedirs(LOG_DIR, exist_ok=True)
    record = {"ts": now_iso(), "event": event, **fields}
    line = json.dumps(record, ensure_ascii=False)
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line + "\\n")


def write_state(state: dict) -> None:
    os.makedirs(LOG_DIR, exist_ok=True)
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    os.replace(tmp, STATE_FILE)


def sync_verify_exit() -> tuple[bool, dict]:
    if not config_ready():
        return False, {"reason": "unconfigured_placeholder"}
    t0 = time.monotonic()
    ctx = ssl.create_default_context()
    raw = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    raw.settimeout(PROBE_TIMEOUT)
    tls_sock = None
    try:
        raw.connect((UPSTREAM_HOST, UPSTREAM_PORT))
        raw.sendall(b"CONNECT 1.1.1.1:443 HTTP/1.1\\r\\nHost: 1.1.1.1:443\\r\\n\\r\\n")
        buf = b""
        while b"\\r\\n\\r\\n" not in buf:
            chunk = raw.recv(1024)
            if not chunk:
                raise RuntimeError("EOF during HTTP CONNECT")
            buf += chunk
            if len(buf) > 8192:
                raise RuntimeError("CONNECT header too large")
        status_line = buf.split(b"\\r\\n", 1)[0].decode("latin1", errors="replace")
        if " 200 " not in status_line:
            raise RuntimeError(f"CONNECT failed: {status_line}")

        tls_sock = ctx.wrap_socket(raw, server_hostname="1.1.1.1")
        tls_sock.settimeout(PROBE_TIMEOUT)
        tls_sock.sendall(b"GET /cdn-cgi/trace HTTP/1.1\\r\\nHost: 1.1.1.1\\r\\nConnection: close\\r\\n\\r\\n")

        chunks = []
        while True:
            data = tls_sock.recv(4096)
            if not data:
                break
            chunks.append(data)
        resp = b"".join(chunks).decode("utf-8", errors="replace")
        if "\\r\\n\\r\\n" not in resp:
            raise RuntimeError("Malformed HTTP response from 1.1.1.1")
        body = resp.split("\\r\\n\\r\\n", 1)[1]
        kv = {}
        for line in body.splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                kv[k.strip()] = v.strip()

        exit_ip = kv.get("ip", "")
        loc = kv.get("loc", "")
        colo = kv.get("colo", "")
        latency_ms = round((time.monotonic() - t0) * 1000, 1)
        if exit_ip != EXPECTED_EXIT_IP or loc != EXPECTED_LOC:
            return False, {
                "reason": f"exit_mismatch:ip={exit_ip},loc={loc}",
                "exit_ip": exit_ip,
                "loc": loc,
                "colo": colo,
                "latency_ms": latency_ms,
            }
        return True, {"exit_ip": exit_ip, "loc": loc, "colo": colo, "latency_ms": latency_ms}
    except Exception as exc:
        latency_ms = round((time.monotonic() - t0) * 1000, 1)
        return False, {"reason": f"{type(exc).__name__}:{exc}", "latency_ms": latency_ms}
    finally:
        for s in (tls_sock, raw):
            if s is not None:
                try:
                    s.close()
                except OSError:
                    pass


class ProxyGate:
    def __init__(self) -> None:
        self.server: asyncio.AbstractServer | None = None
        self.is_open = False
        self.consecutive_passes = 0
        self.active_writers: set[asyncio.StreamWriter] = set()
        self.lock = asyncio.Lock()
        self.last_info: dict = {}

    async def close_gate(self, reason: str) -> None:
        async with self.lock:
            was_open = self.is_open
            self.is_open = False
            self.consecutive_passes = 0
            server, self.server = self.server, None
            if server is not None:
                try:
                    server.close()
                except Exception:
                    pass

            writers = list(self.active_writers)
            self.active_writers.clear()
            for w in writers:
                try:
                    w.transport.abort()
                except Exception:
                    pass

            # Drain only after aborting clients, including the handler that closed the gate.
            if server is not None:
                try:
                    await asyncio.wait_for(server.wait_closed(), timeout=1)
                except Exception:
                    pass
            write_state({
                "ts": now_iso(),
                "status": "CLOSED",
                "expected_exit_ip": EXPECTED_EXIT_IP,
                "reason": reason,
                "consecutive_passes": 0,
            })
            if was_open:
                log_event("GATE_CLOSED", reason=reason, aborted_conns=len(writers))

    async def open_gate(self, info: dict) -> None:
        async with self.lock:
            if self.is_open:
                return
            self.server = await asyncio.start_server(
                self.handle_client,
                host=LISTEN_HOST,
                port=LISTEN_PORT,
                reuse_address=True,
            )
            self.is_open = True
            self.last_info = info
            write_state({
                "ts": now_iso(),
                "status": "OPEN",
                "expected_exit_ip": EXPECTED_EXIT_IP,
                "listen": f"{LISTEN_HOST}:{LISTEN_PORT}",
                "upstream": f"{UPSTREAM_HOST}:{UPSTREAM_PORT}",
                **info,
            })
            log_event("GATE_OPEN", **info)

    async def _pipe(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            while True:
                data = await reader.read(65536)
                if not data:
                    break
                writer.write(data)
                await writer.drain()
        except Exception:
            pass
        finally:
            try:
                if not writer.is_closing():
                    writer.close()
            except Exception:
                pass

    async def handle_client(
        self, client_reader: asyncio.StreamReader, client_writer: asyncio.StreamWriter
    ) -> None:
        if not self.is_open:
            client_writer.transport.abort()
            return

        up_writer: asyncio.StreamWriter | None = None
        self.active_writers.add(client_writer)
        try:
            first_line = await asyncio.wait_for(client_reader.readline(), timeout=10.0)
            if not first_line:
                return
            req_line = first_line.decode("latin1", errors="replace").strip()

            try:
                up_reader, up_writer = await asyncio.wait_for(
                    asyncio.open_connection(UPSTREAM_HOST, UPSTREAM_PORT),
                    timeout=3.0,
                )
            except Exception as exc:
                await self.close_gate(f"upstream_connect_failed:{type(exc).__name__}:{exc}")
                client_writer.transport.abort()
                return

            if not self.is_open:
                up_writer.transport.abort()
                client_writer.transport.abort()
                return

            self.active_writers.add(up_writer)
            log_event(
                "FORWARD",
                request_line=req_line,
                upstream=f"{UPSTREAM_HOST}:{UPSTREAM_PORT}->{EXPECTED_EXIT_IP}:{PROXY_PORT}",
            )
            up_writer.write(first_line)
            await up_writer.drain()

            t1 = asyncio.create_task(self._pipe(client_reader, up_writer))
            t2 = asyncio.create_task(self._pipe(up_reader, client_writer))
            await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
            for t in (t1, t2):
                if not t.done():
                    t.cancel()
        except Exception:
            pass
        finally:
            for w in (client_writer, up_writer):
                if w is not None:
                    self.active_writers.discard(w)
                    try:
                        w.transport.abort()
                    except Exception:
                        pass

    async def health_loop(self) -> None:
        global EXPECTED_EXIT_IP, EXPECTED_LOC, PROXY_PORT, PROBE_TIMEOUT
        write_state({
            "ts": now_iso(),
            "status": "CLOSED",
            "expected_exit_ip": EXPECTED_EXIT_IP,
            "reason": "startup_fail_closed",
            "consecutive_passes": 0,
        })
        log_event("GATE_STARTUP_CLOSED", expected_exit_ip=EXPECTED_EXIT_IP)

        while True:
            try:
                EXPECTED_EXIT_IP, EXPECTED_LOC, PROXY_PORT, PROBE_TIMEOUT = load_target()
                ok, info = await asyncio.to_thread(sync_verify_exit)
                if ok:
                    self.consecutive_passes += 1
                    if not self.is_open:
                        log_event("PROBE_PASS", consecutive_passes=self.consecutive_passes, **info)
                    if not self.is_open and self.consecutive_passes >= REQUIRED_PASSES:
                        await self.open_gate(info)
                    elif self.is_open:
                        write_state({
                            "ts": now_iso(),
                            "status": "OPEN",
                            "expected_exit_ip": EXPECTED_EXIT_IP,
                            "listen": f"{LISTEN_HOST}:{LISTEN_PORT}",
                            "upstream": f"{UPSTREAM_HOST}:{UPSTREAM_PORT}",
                            **info,
                        })
                else:
                    reason = info.get("reason", "probe_failed")
                    if self.is_open:
                        await self.close_gate(reason)
                    else:
                        self.consecutive_passes = 0
                        write_state({
                            "ts": now_iso(),
                            "status": "CLOSED",
                            "expected_exit_ip": EXPECTED_EXIT_IP,
                            "reason": reason,
                            "consecutive_passes": 0,
                        })
                        log_event("PROBE_FAIL_CLOSED", **info)

            except Exception as exc:
                await self.close_gate("health_check_error:" + type(exc).__name__)
            await asyncio.sleep(3.0 if self.is_open else 2.0)


async def main() -> None:
    gate = ProxyGate()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, lambda s=sig: asyncio.create_task(shutdown(gate, s)))
    await gate.health_loop()


async def shutdown(gate: ProxyGate, sig: signal.Signals) -> None:
    await gate.close_gate(f"signal_{sig.name}")
    os._exit(0)


if __name__ == "__main__":
    asyncio.run(main())
`;
}

function buildClaudeSb() {
  return `(version 1)
(allow default)
(deny process-exec (literal "/usr/bin/open"))
(deny network-outbound (remote ip "*:*"))
(deny network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))
(deny mach-lookup
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.mDNSResponder.Helper")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration"))
(allow network-outbound (remote ip "localhost:17890"))
`;
}

function buildClaudeTaotaoSb() {
  return `(version 1)
(allow default)
(deny process-exec (literal "/usr/bin/open"))
(deny network-outbound (remote ip "*:*"))
(deny network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))
(deny mach-lookup
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.mDNSResponder.Helper")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration"))
(allow network-outbound (remote ip "localhost:17890"))
(allow network-outbound (remote ip (string-append "localhost:" (param "BRIDGE_PORT"))))
`;
}

// Keep the same private handoff roots for the CLI and its open shim.
function loginHandoffCheck() {
  return `valid_login_handoff() {
  case "$1" in
    "$HOME/Library/Application Support/TaotaoCrab-Login/login-"??????/browser.sh|"$HOME/Library/Application Support/TaotaoCrab-GPT/login-"??????/browser.sh|"$HOME/Library/Application Support/Claude-CLI-Desktop/login-"??????/browser.sh) ;;
    *) return 1 ;;
  esac
  local dir parent
  dir="\${1%/*}"
  parent="\${dir%/*}"
  [ -d "$dir" ] && [ ! -L "$dir" ] && [ ! -L "$parent" ] &&
    [ -f "$1" ] && [ -x "$1" ] && [ ! -L "$1" ] && [ -O "$1" ] && [ -O "$dir" ] &&
    { [ "$parent" = "$HOME/Library/Application Support/TaotaoCrab-Login" ] || [ "$parent" = "$HOME/Library/Application Support/TaotaoCrab-GPT" ] || [ "$parent" = "$HOME/Library/Application Support/Claude-CLI-Desktop" ]; }
}`;
}

function buildOpenShim({ candidateLogin = false } = {}) {
  const handoff = candidateLogin ? `${loginHandoffCheck()}
if [ -n "\${BROWSER:-}" ] && [ "$BROWSER" != "$CHROME_CLAUDE" ]; then
  valid_login_handoff "$BROWSER" || exit 78
  CHROME_CLAUDE="$BROWSER"
fi` : '';
  return `#!/bin/sh
set -eu
CHROME_CLAUDE="$HOME/.local/bin/chrome-claude"
${handoff}
for arg in "$@"; do
  case "$arg" in
    http://*|https://*)
      if /usr/bin/python3 -I -c '
import sys, urllib.parse
u = urllib.parse.urlsplit(sys.argv[1])
h = u.hostname or ""
ok = (u.scheme == "https" and u.username is None and u.password is None
      and u.port in (None,443) and u.netloc.lower() in (h,h+":443")
      and not any(ord(c)<=32 or ord(c)==127 or ord(c)==92 for c in sys.argv[1])
      and any(h == d or h.endswith("."+d) for d in ("claude.ai","claude.com","anthropic.com")))
sys.exit(0 if ok else 1)
' "$arg" 2>/dev/null; then
        if [ -x "$CHROME_CLAUDE" ]; then
          exec "$CHROME_CLAUDE" "$arg"
        fi
      fi
      ;;
  esac
done
echo "claude-netguard: blocked /usr/bin/open inside Claude sandbox ($*)" >&2
exit 1
`;
}

function buildChromeClaude() {
  return `#!/bin/sh
set -eu
NETGUARD_DIR="$HOME/.config/claude-netguard"
ENV_FILE="$NETGUARD_DIR/netguard.env"
if [ -f "$ENV_FILE" ]; then
  NODE_TZ="$(/usr/bin/awk -F= '/^NODE_TZ=/{gsub(/["'"'"'\\r]/,"",$2); print $2; exit}' "$ENV_FILE" 2>/dev/null || true)"
  if [ -n "$NODE_TZ" ]; then
    export TZ="$NODE_TZ" LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
  fi
fi

CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [ ! -x "$CHROME_BIN" ] && [ -x "$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  CHROME_BIN="$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
fi
if [ ! -x "$CHROME_BIN" ]; then
  echo "chrome-claude: Google Chrome.app not found" >&2
  exit 1
fi

PROFILE_DIR="$HOME/Library/Application Support/Google/Chrome-Claude-Isolated"
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
/usr/bin/python3 -I - "$PROFILE_DIR" <<'PYTHON'
import json,os,sys,tempfile,zoneinfo,pathlib
zoneinfo.ZoneInfo(os.environ['TZ'])
root=pathlib.Path(sys.argv[1])
folder=root/'Default'
prefs=folder/'Preferences'
if any(p.is_symlink() for p in [root,folder,prefs]):raise SystemExit(1)
folder.mkdir(mode=0o700,parents=True,exist_ok=True)
data=json.loads(prefs.read_text()) if prefs.exists() else {}
data.setdefault('intl',{}).update(accept_languages='en-US,en',selected_languages='en-US,en')
with tempfile.NamedTemporaryFile(dir=folder,mode='w',delete=False) as f:json.dump(data,f)
os.replace(f.name,prefs)
PYTHON

exec "$CHROME_BIN" \\
  --user-data-dir="$PROFILE_DIR" \\
  --proxy-server="http://127.0.0.1:17890" \\
  --proxy-bypass-list="127.0.0.1;localhost" \\
  --host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost" \\
  --lang=en-US --accept-lang=en-US,en \\
  --force-webrtc-ip-handling-policy=disable_non_proxied_udp \\
  --no-first-run \\
  "$@"
`;
}

function buildClaudeGuarded() {
  return `#!/bin/sh
set -eu
REAL_BIN="$1"
shift

NETGUARD_DIR="$HOME/.config/claude-netguard"
ENV_FILE="$NETGUARD_DIR/netguard.env"
if [ -f "$ENV_FILE" ]; then
  NODE_TZ="$(/usr/bin/awk -F= '/^NODE_TZ=/{gsub(/["'"'"'\\r]/,"",$2); print $2; exit}' "$ENV_FILE" 2>/dev/null || true)"
  if [ -n "$NODE_TZ" ]; then
    export TZ="$NODE_TZ" LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
  fi
fi

export PATH="$NETGUARD_DIR/shim-bin:$PATH"
export BROWSER="$HOME/.local/bin/chrome-claude"
export LANG="en_US.UTF-8"
export HTTP_PROXY="http://127.0.0.1:17890"
export HTTPS_PROXY="http://127.0.0.1:17890"
export http_proxy="http://127.0.0.1:17890"
export https_proxy="http://127.0.0.1:17890"
export ALL_PROXY="http://127.0.0.1:17890"
export NO_PROXY="127.0.0.1,localhost"
export no_proxy="127.0.0.1,localhost"
export NODE_USE_ENV_PROXY="1"
export DISABLE_AUTOUPDATER="1"
export DISABLE_UPDATES="1"

exec /usr/bin/sandbox-exec -f "$NETGUARD_DIR/claude.sb" "$REAL_BIN" "$@"
`;
}

function buildClaudeTaotao({ candidateLogin = false } = {}) {
  // Only fresh installs know the App's per-attempt link handoff. Keep the
  // original sandbox for both login and normal work, including auth status.
  const browser = candidateLogin ? `${loginHandoffCheck()}
if [ "\${1:-}" = auth ] && [ "\${2:-}" = login ]; then
  valid_login_handoff "\${BROWSER:-}" || exit 78
else
  export BROWSER="$HOME/.local/bin/chrome-claude"
fi` : 'export BROWSER="$HOME/.local/bin/chrome-claude"';
  return `#!/bin/sh
set -eu

NETGUARD_DIR="$HOME/.config/claude-netguard"
LOG_DIR="$NETGUARD_DIR/logs"
LOG_FILE="$LOG_DIR/taotao-wrapper.log"
ENV_FILE="$NETGUARD_DIR/netguard.env"

resolve_real_bin() {
  for vdir in \\
    "$HOME/Library/Application Support/Claude-CLI-Desktop/claude/versions" \\
    "$HOME/.local/share/claude/versions"
  do
    if [ -d "$vdir" ]; then
      newest="$(/usr/bin/python3 -c '
import os, re, sys
d = sys.argv[1]
best = None
for name in os.listdir(d):
    if not re.match(r"^\\d+(?:\\.\\d+)*$", name):
        continue
    p = os.path.join(d, name)
    if os.path.isfile(p) and not os.path.islink(p) and os.access(p, os.X_OK):
        key = tuple(int(x) for x in name.split("."))
        if best is None or key > best[0]:
            best = (key, p)
if best:
    print(best[1])
' "$vdir" 2>/dev/null || true)"
      if [ -n "$newest" ] && [ -x "$newest" ]; then
        printf '%s' "$newest"
        return 0
      fi
    fi
  done

  for cand in \\
    "$HOME/.local/bin/claude-real" \\
    "$HOME/Library/Application Support/Claude-CLI-Desktop/tools/npm/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe" \\
    "$HOME/Library/Application Support/Claude-CLI-Desktop/tools/npm/bin/claude" \\
    "/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js" \\
    "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js" \\
    "/opt/homebrew/bin/claude"
  do
    if [ -x "$cand" ]; then
      if /usr/bin/grep -q "claude-netguard" "$cand" 2>/dev/null; then
        continue
      fi
      printf '%s' "$cand"
      return 0
    fi
  done
  return 1
}

REAL_BIN="$(resolve_real_bin || true)"
if [ -z "$REAL_BIN" ] || [ ! -x "$REAL_BIN" ]; then
  echo "claude-taotao: no executable Claude CLI binary found (install Claude CLI first)" >&2
  exit 127
fi

mkdir -p "$LOG_DIR"
TS="$(/bin/date -Iseconds 2>/dev/null || /bin/date '+%Y-%m-%dT%H:%M:%S%z')"

BASE_URL="\${ANTHROPIC_BASE_URL:-}"
IS_EXTERNAL=0
SCHEME_HOST_PORT=""

if [ -n "$BASE_URL" ]; then
  EVAL_EXT="$(/usr/bin/python3 -c '
import os, sys
from urllib.parse import urlparse
u = os.environ.get("ANTHROPIC_BASE_URL", "").strip()
if not u:
    print("0\\t")
    sys.exit(0)
low = u.lower()
import ipaddress
official = ("anthropic.com", "claude.ai", "claude.com", "2607:6bc0:")
try:
    addr = ipaddress.ip_address(urlparse(u).hostname or "")
    addr = getattr(addr, "ipv4_mapped", None) or addr
except ValueError:
    addr = None
if any(m in low for m in official) or (addr and any(addr in ipaddress.ip_network(net) for net in ("160.79.104.0/23","153.61.224.0/22","2607:6bc0::/32"))):
    print("0\\t")
    sys.exit(0)
p = urlparse(u)
if p.scheme and p.netloc:
    shp = f"{p.scheme}://{p.netloc}"
else:
    shp = u.split("/", 3)[0]
print(f"1\\t{shp}")
')"
  IS_EXTERNAL="$(printf '%s' "$EVAL_EXT" | /usr/bin/cut -f1)"
  SCHEME_HOST_PORT="$(printf '%s' "$EVAL_EXT" | /usr/bin/cut -f2)"
fi

if [ "$IS_EXTERNAL" = "1" ]; then
  unset CLAUDE_CODE_OAUTH_TOKEN || true
  export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"
  export DISABLE_TELEMETRY="1"
  export DISABLE_ERROR_REPORTING="1"
  export DISABLE_AUTOUPDATER="1"
  export DISABLE_UPDATES="1"
  printf '{"ts":"%s","mode":"external","base_url":"%s"}\\n' "$TS" "$SCHEME_HOST_PORT" >> "$LOG_FILE"
  exec "$REAL_BIN" "$@"
fi

MCP_FILE=""
EXPECT_MCP=0
for arg in "$@"; do
  if [ "$EXPECT_MCP" = "1" ]; then
    MCP_FILE="$arg"
    EXPECT_MCP=0
    continue
  fi
  case "$arg" in
    --mcp-config)
      EXPECT_MCP=1
      ;;
    --mcp-config=*)
      MCP_FILE="\${arg#--mcp-config=}"
      ;;
  esac
done

BRIDGE_PORT=""
if [ -n "$MCP_FILE" ] && [ -r "$MCP_FILE" ]; then
  BRIDGE_PORT="$(/usr/bin/python3 -c '
import json, os, re, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        data = json.load(f)
    url = str(data.get("mcpServers", {}).get("helpers", {}).get("env", {}).get("CD_CLAUDE_WINDOW_URL", ""))
    m_env = re.match(r"^\\$\\{([A-Za-z0-9_]+)\\}$", url)
    if m_env:
        url = str(os.environ.get(m_env.group(1), ""))
    m = re.match(r"^http://127\\.0\\.0\\.1:([0-9]+)/", url)
    if m:
        port = int(m.group(1))
        if 1024 <= port <= 65535 and port not in (1082, 17891):
            print(port)
except Exception:
    pass
' "$MCP_FILE" 2>/dev/null || true)"
fi

if [ -f "$ENV_FILE" ]; then
  NODE_TZ="$(/usr/bin/awk -F= '/^NODE_TZ=/{gsub(/["'"'"'\\r]/,"",$2); print $2; exit}' "$ENV_FILE" 2>/dev/null || true)"
  if [ -n "$NODE_TZ" ]; then
    export TZ="$NODE_TZ" LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
  fi
fi

export PATH="$NETGUARD_DIR/shim-bin:$PATH"
${browser}
export LANG="en_US.UTF-8"
export HTTP_PROXY="http://127.0.0.1:17890"
export HTTPS_PROXY="http://127.0.0.1:17890"
export http_proxy="http://127.0.0.1:17890"
export https_proxy="http://127.0.0.1:17890"
export ALL_PROXY="http://127.0.0.1:17890"
export NODE_USE_ENV_PROXY="1"
export DISABLE_AUTOUPDATER="1"
export DISABLE_UPDATES="1"
export NO_PROXY="127.0.0.1,localhost"
export no_proxy="127.0.0.1,localhost"

if [ -n "$BRIDGE_PORT" ]; then
  printf '{"ts":"%s","mode":"guarded","bridge_port":%s}\\n' "$TS" "$BRIDGE_PORT" >> "$LOG_FILE"
  exec /usr/bin/sandbox-exec -D "BRIDGE_PORT=$BRIDGE_PORT" -f "$NETGUARD_DIR/claude-taotao.sb" "$REAL_BIN" "$@"
else
  printf '{"ts":"%s","mode":"guarded","bridge_port":"none"}\\n' "$TS" >> "$LOG_FILE"
  exec /usr/bin/sandbox-exec -f "$NETGUARD_DIR/claude.sb" "$REAL_BIN" "$@"
fi
`;
}

function buildClaudeCliWrapper() {
  return `#!/bin/sh
set -eu
VERSIONS_DIR="$HOME/.local/share/claude/versions"
REAL_BIN=""
if [ -d "$VERSIONS_DIR" ]; then
  REAL_BIN="$(/usr/bin/python3 -c '
import os, re, sys
d = sys.argv[1]
best = None
for name in os.listdir(d):
    if not re.match(r"^\\d+(?:\\.\\d+)*$", name):
        continue
    p = os.path.join(d, name)
    if os.path.isfile(p) and not os.path.islink(p) and os.access(p, os.X_OK):
        key = tuple(int(x) for x in name.split("."))
        if best is None or key > best[0]:
            best = (key, p)
if best:
    print(best[1])
' "$VERSIONS_DIR" 2>/dev/null || true)"
fi
if [ -z "$REAL_BIN" ] || [ ! -x "$REAL_BIN" ]; then
  echo "claude wrapper: no executable Claude binary found in $VERSIONS_DIR" >&2
  exit 127
fi
exec "$HOME/.config/claude-netguard/claude-guarded" "$REAL_BIN" "$@"
`;
}

function buildInstallPfSh(defaultUser = 'mac') {
  return `#!/bin/sh
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo: sudo $0" >&2
  exit 1
fi

TARGET_USER="\${SUDO_USER:-${defaultUser}}"
TARGET_HOME="$(eval echo "~$TARGET_USER")"
NETGUARD_DIR="$TARGET_HOME/.config/claude-netguard"
ENV_FILE="$NETGUARD_DIR/netguard.env"
XRAY_JSON="$NETGUARD_DIR/xray.json"
SSLOCAL_JSON="$NETGUARD_DIR/sslocal.json"
SRC_PF="$NETGUARD_DIR/com.claude.guard.pf"
DST_PF="/etc/pf.anchors/com.claude.guard"
PF_CONF="/etc/pf.conf"
PLIST="/Library/LaunchDaemons/com.claude.netguard.pf.plist"

PARSE_OUT="$(/usr/bin/python3 - "$ENV_FILE" "$XRAY_JSON" "$SSLOCAL_JSON" <<'PY'
import json, os, re, sys

env_file, xray_file, ss_file = sys.argv[1:4]
srv = ""
port = 0

if os.path.isfile(env_file):
    env = {}
    with open(env_file, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    srv = env.get("PROXY_SERVER") or env.get("EXPECTED_EXIT_IP") or ""
    p = env.get("PROXY_PORT") or ""
    if p.isdigit():
        port = int(p)

if (not srv or not port) and os.path.isfile(xray_file):
    d = json.load(open(xray_file, "r", encoding="utf-8"))
    for ob in d.get("outbounds", []):
        vnext = ob.get("settings", {}).get("vnext", [])
        if vnext:
            srv = srv or str(vnext[0].get("address", "")).strip()
            port = port or int(vnext[0].get("port", 0))
            break
        srvs = ob.get("settings", {}).get("servers", [])
        if srvs:
            srv = srv or str(srvs[0].get("address", "")).strip()
            port = port or int(srvs[0].get("port", 0))
            break

if (not srv or not port) and os.path.isfile(ss_file):
    d = json.load(open(ss_file, "r", encoding="utf-8"))
    srv = srv or str(d.get("server", "")).strip()
    port = port or int(d.get("server_port", 0))

if not srv or "<YOUR_" in srv or not re.match(r"^[0-9a-fA-F:.]+$", srv):
    sys.exit("Invalid server IP: " + srv)
if not (1 <= port <= 65535):
    sys.exit("Invalid proxy port")
print(f"{srv}\\t{port}")
PY
)"
EXIT_IP="$(printf "%s" "$PARSE_OUT" | cut -f1)"
EXIT_PORT="$(printf "%s" "$PARSE_OUT" | cut -f2)"

cat > "$SRC_PF" <<PF_EOF
# Layer-2 kernel packet filter: block direct IPv4/IPv6 bypass to Anthropic/Claude on non-loopback interfaces
table <anthropic_v4> const { 160.79.104.0/23, 153.61.224.0/22 }
table <anthropic_v6> const { 2607:6bc0::/48 }
pass quick on lo0 all
pass out quick proto tcp to $EXIT_IP port $EXIT_PORT keep state
block drop out log quick on !lo0 inet from any to <anthropic_v4>
block drop out log quick on !lo0 inet6 from any to <anthropic_v6>
PF_EOF
chown "$TARGET_USER:staff" "$SRC_PF" 2>/dev/null || true
chmod 644 "$SRC_PF"

if [ ! -f "\${PF_CONF}.bak.claude-netguard" ]; then
  cp -p "$PF_CONF" "\${PF_CONF}.bak.claude-netguard"
fi

cp -f "$SRC_PF" "$DST_PF"
chmod 644 "$DST_PF"

if ! grep -q "com\\.claude\\.guard" "$PF_CONF"; then
  cat >> "$PF_CONF" <<'PFCONF_EOF'

# claude-netguard Layer-2 enforcement
anchor "com.claude.guard"
load anchor "com.claude.guard" from "/etc/pf.anchors/com.claude.guard"
PFCONF_EOF
fi

pfctl -nf "$PF_CONF"
pfctl -f "$PF_CONF"
pfctl -E 2>/dev/null || true

cat > "$PLIST" <<'PLIST_EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.claude.netguard.pf</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>/sbin/pfctl -f /etc/pf.conf &amp;&amp; /sbin/pfctl -E</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
PLIST_EOF
chmod 644 "$PLIST"
launchctl bootout system "$PLIST" 2>/dev/null || true
launchctl bootstrap system "$PLIST"

echo "=== PF ANCHOR ACTIVE ==="
pfctl -a com.claude.guard -sr
`;
}

function buildActivateNetguardSh({ defaultUser = 'mac', xrayBin = '/usr/local/bin/xray' } = {}) {
  return `#!/bin/sh
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo: sudo $0" >&2
  exit 1
fi

TARGET_USER="\${SUDO_USER:-${defaultUser}}"
TARGET_UID="$(id -u "$TARGET_USER")"
TARGET_HOME="$(eval echo "~$TARGET_USER")"
NETGUARD_DIR="$TARGET_HOME/.config/claude-netguard"
LAUNCH_AGENTS="$TARGET_HOME/Library/LaunchAgents"
XRAY_BIN="${xrayBin}"

if [ ! -x "$XRAY_BIN" ] && [ -x /opt/homebrew/bin/xray ]; then
  XRAY_BIN="/opt/homebrew/bin/xray"
fi
if [ ! -x "$XRAY_BIN" ]; then
  echo "ERROR: $XRAY_BIN not found." >&2
  exit 1
fi
if [ ! -f "$NETGUARD_DIR/xray.json" ]; then
  echo "ERROR: $NETGUARD_DIR/xray.json not found." >&2
  exit 1
fi

mkdir -p "$NETGUARD_DIR/logs" "$LAUNCH_AGENTS"
chown -R "$TARGET_USER:staff" "$NETGUARD_DIR"
chmod 600 "$NETGUARD_DIR/xray.json"
[ -f "$NETGUARD_DIR/netguard.env" ] && chmod 600 "$NETGUARD_DIR/netguard.env" || true

if [ -f "$LAUNCH_AGENTS/com.claude.netguard.sslocal.plist" ]; then
  launchctl bootout "gui/$TARGET_UID" "$LAUNCH_AGENTS/com.claude.netguard.sslocal.plist" 2>/dev/null || true
  rm -f "$LAUNCH_AGENTS/com.claude.netguard.sslocal.plist"
fi

cat > "$LAUNCH_AGENTS/com.claude.netguard.xray.plist" <<PLIST_XRAY
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.claude.netguard.xray</string>
  <key>ProgramArguments</key>
  <array>
    <string>$XRAY_BIN</string>
    <string>run</string>
    <string>-c</string>
    <string>$NETGUARD_DIR/xray.json</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$NETGUARD_DIR/logs/xray.log</string>
  <key>StandardErrorPath</key>
  <string>$NETGUARD_DIR/logs/xray.log</string>
</dict>
</plist>
PLIST_XRAY

PY_BIN="/usr/bin/python3"
cat > "$LAUNCH_AGENTS/com.claude.netguard.gate.plist" <<PLIST_GATE
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.claude.netguard.gate</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PY_BIN</string>
    <string>-u</string>
    <string>$NETGUARD_DIR/gate.py</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$NETGUARD_DIR/logs/gate-stdout.log</string>
  <key>StandardErrorPath</key>
  <string>$NETGUARD_DIR/logs/gate-stderr.log</string>
</dict>
</plist>
PLIST_GATE

chown "$TARGET_USER:staff" "$LAUNCH_AGENTS/com.claude.netguard.xray.plist" "$LAUNCH_AGENTS/com.claude.netguard.gate.plist"
chmod 644 "$LAUNCH_AGENTS/com.claude.netguard.xray.plist" "$LAUNCH_AGENTS/com.claude.netguard.gate.plist"

for p in com.claude.netguard.xray.plist com.claude.netguard.gate.plist; do
  launchctl bootout "gui/$TARGET_UID" "$LAUNCH_AGENTS/$p" 2>/dev/null || true
  launchctl bootstrap "gui/$TARGET_UID" "$LAUNCH_AGENTS/$p"
done

"$NETGUARD_DIR/install-pf.sh"

echo "Waiting for gate to probe exit IP (up to 35s)..."
for i in $(seq 1 35); do
  if [ -f "$NETGUARD_DIR/logs/state.json" ] && grep -q '"status": "OPEN"' "$NETGUARD_DIR/logs/state.json"; then
    cat "$NETGUARD_DIR/logs/state.json"
    echo ""
    echo "NETGUARD_ACTIVATED_OPEN"
    exit 0
  fi
  sleep 1
done

echo "WARNING: Gate did not reach OPEN within 35s." >&2
cat "$NETGUARD_DIR/logs/state.json" 2>/dev/null || true
exit 1
`;
}

function buildVerifyTcpdumpSh(defaultUser = 'mac') {
  return `#!/bin/sh
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo: sudo $0 [iface]" >&2
  exit 1
fi

TARGET_USER="\${SUDO_USER:-${defaultUser}}"
TARGET_HOME="$(eval echo "~$TARGET_USER")"
NETGUARD_DIR="$TARGET_HOME/.config/claude-netguard"
ENV_FILE="$NETGUARD_DIR/netguard.env"
XRAY_JSON="$NETGUARD_DIR/xray.json"
SSLOCAL_JSON="$NETGUARD_DIR/sslocal.json"

if [ -n "\${1:-}" ]; then
  IFACE="$1"
else
  IFACE="$(route -n get 1.1.1.1 2>/dev/null | awk '/interface:/{print $2}' || true)"
  case "$IFACE" in
    en*) ;;
    *)
      PHYS_IFACE="$(ifconfig | awk '/^en[0-9]+:/{dev=substr($1,1,length($1)-1)} /status: active/{if(dev!=""){print dev; exit}}' || true)"
      IFACE="\${PHYS_IFACE:-\${IFACE:-en0}}"
      ;;
  esac
fi

PCAP="/tmp/claude-netguard-verify.pcap"
rm -f "$PCAP"

PARSE_OUT="$(/usr/bin/python3 - "$ENV_FILE" "$XRAY_JSON" "$SSLOCAL_JSON" <<'PY'
import json, os, sys

env_file, xray_file, ss_file = sys.argv[1:4]
srv = ""
port = 0

if os.path.isfile(env_file):
    env = {}
    with open(env_file, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    srv = env.get("PROXY_SERVER") or env.get("EXPECTED_EXIT_IP") or ""
    p = env.get("PROXY_PORT") or ""
    if p.isdigit():
        port = int(p)

if (not srv or not port) and os.path.isfile(xray_file):
    d = json.load(open(xray_file, "r", encoding="utf-8"))
    for ob in d.get("outbounds", []):
        vnext = ob.get("settings", {}).get("vnext", [])
        if vnext:
            srv = srv or str(vnext[0].get("address", "")).strip()
            port = port or int(vnext[0].get("port", 0))
            break
        srvs = ob.get("settings", {}).get("servers", [])
        if srvs:
            srv = srv or str(srvs[0].get("address", "")).strip()
            port = port or int(srvs[0].get("port", 0))
            break

if (not srv or not port) and os.path.isfile(ss_file):
    d = json.load(open(ss_file, "r", encoding="utf-8"))
    srv = srv or str(d.get("server", "")).strip()
    port = port or int(d.get("server_port", 0))

if not srv or not port:
    sys.exit("Unable to determine proxy server IP and port")
print(f"{srv}\\t{port}")
PY
)"
EXIT_IP="$(printf "%s" "$PARSE_OUT" | cut -f1)"
EXIT_PORT="$(printf "%s" "$PARSE_OUT" | cut -f2)"

echo "=== ACTIVE PF ANCHOR RULES ($IFACE -> $EXIT_IP:$EXIT_PORT) ==="
pfctl -a com.claude.guard -sr || true

echo "=== STARTING TCPDUMP ON $IFACE ==="
tcpdump -i "$IFACE" -n -w "$PCAP" "host $EXIT_IP or port 53 or net 160.79.104.0/23 or net 153.61.224.0/22 or host 2607:6bc0::10" >/dev/null 2>&1 &
TPID=$!
sleep 1

echo "=== 1) GUARDED REQUEST THROUGH 127.0.0.1:17890 ==="
sudo -u "$TARGET_USER" sandbox-exec -f "$NETGUARD_DIR/claude.sb" \\
  /usr/bin/curl -sS --max-time 12 -x http://127.0.0.1:17890 https://claude.ai/cdn-cgi/trace | grep -E "ip=|loc=|colo=" || true

echo "=== 2) DIRECT IPv4/IPv6 BYPASS ATTEMPT (PF + SANDBOX) ==="
/usr/bin/python3 -c '
import socket
for lbl, fam, addr in [
    ("raw IPv4 160.79.104.10:443", socket.AF_INET, ("160.79.104.10", 443)),
    ("raw IPv6 [2607:6bc0::10]:443", socket.AF_INET6, ("2607:6bc0::10", 443)),
]:
    s = socket.socket(fam, socket.SOCK_STREAM)
    s.settimeout(2)
    try:
        s.connect(addr)
        print("UNEXPECTED_ALLOW:", lbl)
    except Exception as e:
        print("PF_BLOCKED:", lbl, "=>", e)
    finally:
        s.close()
'

sleep 1
kill "$TPID" 2>/dev/null || true
wait "$TPID" 2>/dev/null || true

echo "=== PACKET COUNTS ==="
echo "To $EXIT_IP:$EXIT_PORT:" "$(tcpdump -r "$PCAP" -n "host $EXIT_IP and port $EXIT_PORT" 2>/dev/null | wc -l)"
echo "Direct to Anthropic CIDRs (must be 0):" "$(tcpdump -r "$PCAP" -n "net 160.79.104.0/23 or net 153.61.224.0/22 or host 2607:6bc0::10" 2>/dev/null | wc -l)"
rm -f "$PCAP"
`;
}

function createIsolatedBrowserApp(targetAppPath, chromeClaudeBin, iconPath = '') {
  const contents = path.join(targetAppPath, 'Contents');
  const macOsDir = path.join(contents, 'MacOS');
  const resDir = path.join(contents, 'Resources');
  fs.rmSync(targetAppPath, { recursive: true, force: true });
  fs.mkdirSync(macOsDir, { recursive: true });
  fs.mkdirSync(resDir, { recursive: true });

  const execFile = path.join(macOsDir, 'ClaudeIsolatedBrowser');
  fs.writeFileSync(
    execFile,
    `#!/bin/sh\nexec "${chromeClaudeBin}" "https://1.1.1.1/cdn-cgi/trace" "https://claude.ai" "$@"\n`,
    { mode: 0o755 }
  );

  let iconEntry = '';
  if (iconPath && fs.existsSync(iconPath)) {
    fs.copyFileSync(iconPath, path.join(resDir, 'browser.icns'));
    iconEntry = '  <key>CFBundleIconFile</key>\n  <string>browser.icns</string>\n';
  }

  fs.writeFileSync(
    path.join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>ClaudeIsolatedBrowser</string>
  <key>CFBundleIdentifier</key>
  <string>local.taotao.claude-isolated-browser</string>
  <key>CFBundleName</key>
  <string>Claude 隔离浏览器</string>
  <key>CFBundleDisplayName</key>
  <string>Claude 隔离浏览器</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
${iconEntry}</dict>
</plist>
`,
    { mode: 0o644 }
  );
  return targetAppPath;
}

function writeNetguardSuite({
  homeDir,
  targetUser,
  xrayBin = '/usr/local/bin/xray',
  xrayConfig,
  proxyServer,
  proxyPort,
  expectedExitIp,
  expectedLoc = 'US',
  nodeTz = 'America/Los_Angeles',
  probeTimeout = 8,
  isolatedBrowserAppPath = '',
  iconPath = '',
}) {
  const ngDir = path.join(homeDir, '.config/claude-netguard');
  const shimDir = path.join(ngDir, 'shim-bin');
  const logsDir = path.join(ngDir, 'logs');
  const localBinDir = path.join(homeDir, '.local/bin');

  fs.mkdirSync(shimDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(localBinDir, { recursive: true });
  fs.chmodSync(ngDir, 0o700);

  fs.writeFileSync(path.join(ngDir, 'xray.json'), JSON.stringify(xrayConfig, null, 2) + '\n', { mode: 0o600 });
  fs.writeFileSync(
    path.join(ngDir, 'netguard.env'),
    buildNetguardEnv({ proxyServer, proxyPort, expectedExitIp, expectedLoc, nodeTz, probeTimeout }),
    { mode: 0o600 }
  );
  fs.writeFileSync(path.join(ngDir, 'gate.py'), buildGatePy(), { mode: 0o755 });
  fs.writeFileSync(path.join(ngDir, 'claude.sb'), buildClaudeSb(), { mode: 0o644 });
  fs.writeFileSync(path.join(ngDir, 'claude-taotao.sb'), buildClaudeTaotaoSb(), { mode: 0o644 });
  fs.writeFileSync(path.join(shimDir, 'open'), buildOpenShim(), { mode: 0o755 });
  fs.writeFileSync(path.join(ngDir, 'claude-guarded'), buildClaudeGuarded(), { mode: 0o755 });
  fs.writeFileSync(path.join(ngDir, 'claude-taotao'), buildClaudeTaotao(), { mode: 0o755 });
  fs.writeFileSync(path.join(ngDir, 'install-pf.sh'), buildInstallPfSh(targetUser), { mode: 0o755 });
  fs.writeFileSync(path.join(ngDir, 'activate-netguard.sh'), buildActivateNetguardSh({ defaultUser: targetUser, xrayBin }), { mode: 0o755 });
  fs.writeFileSync(path.join(ngDir, 'verify-tcpdump.sh'), buildVerifyTcpdumpSh(targetUser), { mode: 0o755 });

  const chromeClaudeBin = path.join(localBinDir, 'chrome-claude');
  fs.writeFileSync(chromeClaudeBin, buildChromeClaude(), { mode: 0o755 });
  const claudeWrapperBin = path.join(localBinDir, 'claude');
  fs.writeFileSync(claudeWrapperBin, buildClaudeCliWrapper(), { mode: 0o755 });

  if (isolatedBrowserAppPath) {
    createIsolatedBrowserApp(isolatedBrowserAppPath, chromeClaudeBin, iconPath);
  }

  return {
    ngDir,
    chromeClaudeBin,
    claudeWrapperBin,
    claudeTaotaoBin: path.join(ngDir, 'claude-taotao'),
    activateScript: path.join(ngDir, 'activate-netguard.sh'),
    verifyScript: path.join(ngDir, 'verify-tcpdump.sh'),
  };
}

module.exports = {
  buildNetguardEnv,
  buildGatePy,
  buildClaudeSb,
  buildClaudeTaotaoSb,
  buildOpenShim,
  buildChromeClaude,
  buildClaudeGuarded,
  buildClaudeTaotao,
  buildClaudeCliWrapper,
  buildInstallPfSh,
  buildActivateNetguardSh,
  buildVerifyTcpdumpSh,
  createIsolatedBrowserApp,
  writeNetguardSuite,
};
