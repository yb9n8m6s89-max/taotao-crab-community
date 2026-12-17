'use strict';
function decodeSafe(text){try{return decodeURIComponent(text);}catch{return text;}}

const COLO_TZ_MAP = Object.freeze({
  LAX: 'America/Los_Angeles',
  SJC: 'America/Los_Angeles',
  SEA: 'America/Los_Angeles',
  PDX: 'America/Los_Angeles',
  LAS: 'America/Los_Angeles',
  SAN: 'America/Los_Angeles',
  PHX: 'America/Phoenix',
  DEN: 'America/Denver',
  SLC: 'America/Denver',
  ORD: 'America/Chicago',
  DFW: 'America/Chicago',
  IAH: 'America/Chicago',
  MSP: 'America/Chicago',
  MCI: 'America/Chicago',
  STL: 'America/Chicago',
  IAD: 'America/New_York',
  EWR: 'America/New_York',
  JFK: 'America/New_York',
  BOS: 'America/New_York',
  MIA: 'America/New_York',
  ATL: 'America/New_York',
  DTW: 'America/New_York',
  CLT: 'America/New_York',
  YYZ: 'America/Toronto',
  YUL: 'America/Toronto',
  YVR: 'America/Vancouver',
  LHR: 'Europe/London',
  MAN: 'Europe/London',
  FRA: 'Europe/Berlin',
  DUS: 'Europe/Berlin',
  MUC: 'Europe/Berlin',
  AMS: 'Europe/Amsterdam',
  CDG: 'Europe/Paris',
  MAD: 'Europe/Madrid',
  MXP: 'Europe/Rome',
  ZRH: 'Europe/Zurich',
  WAW: 'Europe/Warsaw',
  ARN: 'Europe/Stockholm',
  NRT: 'Asia/Tokyo',
  KIX: 'Asia/Tokyo',
  ICN: 'Asia/Seoul',
  SIN: 'Asia/Singapore',
  TPE: 'Asia/Taipei',
  KHH: 'Asia/Taipei',
  SYD: 'Australia/Sydney',
  MEL: 'Australia/Melbourne',
  BNE: 'Australia/Brisbane',
  AKL: 'Pacific/Auckland',
});

const LOC_TZ_FALLBACK = Object.freeze({
  US: 'America/Los_Angeles',
  CA: 'America/Toronto',
  GB: 'Europe/London',
  UK: 'Europe/London',
  DE: 'Europe/Berlin',
  NL: 'Europe/Amsterdam',
  FR: 'Europe/Paris',
  JP: 'Asia/Tokyo',
  KR: 'Asia/Seoul',
  SG: 'Asia/Singapore',
  TW: 'Asia/Taipei',
  AU: 'Australia/Sydney',
  NZ: 'Pacific/Auckland',
});

const BLOCKED_REGIONS = Object.freeze({
  CN: '中国大陆节点不支持访问 Claude，请更换美国/日本/新加坡等支持地区独享节点。',
  HK: '香港节点不在 Anthropic 支持列表中，极易触发秒封，请更换美国/日本/新加坡等节点。',
  MO: '澳门节点不在 Anthropic 支持列表中，请更换美国/日本/新加坡等节点。',
  RU: '俄罗斯节点不在 Anthropic 支持列表中。',
  BY: '白俄罗斯节点不在 Anthropic 支持列表中。',
  KP: '该地区不支持访问 Anthropic。',
  IR: '该地区不支持访问 Anthropic。',
  SY: '该地区不支持访问 Anthropic。',
  CU: '该地区不支持访问 Anthropic。',
});

function coloToTimezone(colo, loc = 'US') {
  const c = String(colo || '').trim().toUpperCase();
  if (c && COLO_TZ_MAP[c]) return COLO_TZ_MAP[c];
  const l = String(loc || 'US').trim().toUpperCase();
  return LOC_TZ_FALLBACK[l] || 'America/Los_Angeles';
}

function checkAnthropicRegion(loc) {
  const code = String(loc || '').trim().toUpperCase();
  if (!code) return { supported: false, loc: '', reason: '未能识别节点所在国家/地区' };
  if (BLOCKED_REGIONS[code]) return { supported: false, loc: code, reason: BLOCKED_REGIONS[code] };
  return { supported: true, loc: code, reason: '' };
}

function recommendProbeTimeout(latencyMs) {
  const ms = Number(latencyMs);
  if (!Number.isFinite(ms) || ms <= 0) return 8;
  const secs = Math.ceil((ms * 2.2) / 1000);
  return Math.max(6, Math.min(15, secs));
}

function parsePort(raw, fallback = 443) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return fallback;
  return n;
}

function decodeBase64Flexible(str) {
  const clean = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  return Buffer.from(clean + pad, 'base64').toString('utf8');
}

function parseShadowrocketJson(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('小火箭配置 JSON 格式无效');
  }
  const type = String(obj.type || obj.proto || '').trim().toUpperCase();
  const host = String(obj.host || obj.server || '').trim();
  const port = parsePort(obj.port ?? obj.server_port, 0);
  if (!host || !port) throw new Error('节点配置缺少服务器地址或端口');

  if (type === 'VLESS' || (!type && obj.publicKey && obj.peer && (obj.password || obj.id))) {
    // Shadowrocket stores VLESS UUID in `password` while `uuid` is its local item UUID.
    const vlessId = String(obj.password || obj.id || obj.uuid || '').trim();
    if (!vlessId) throw new Error('VLESS 节点缺少 UUID (password)');
    const flow = obj.xtls === 2 || String(obj.flow || '').includes('vision')
      ? 'xtls-rprx-vision'
      : String(obj.flow || '').trim();
    const isReality = Boolean(obj.publicKey || obj.shortId !== undefined && obj.shortId !== '');
    const sni = String(obj.peer || obj.sni || obj.serverName || '').trim();
    const fingerprint = String(obj.tlsProfile || obj.fp || 'chrome').trim() || 'chrome';
    const network = String(obj.obfs || obj.network || 'tcp').toLowerCase() === 'ws' ? 'ws' : 'tcp';
    return {
      protocol: 'vless',
      title: String(obj.title || `${host}:${port}`),
      host,
      port,
      expectedLoc: String(obj.flag || 'US').toUpperCase(),
      outbound: {
        tag: 'proxy',
        protocol: 'vless',
        settings: {
          vnext: [{
            address: host,
            port,
            users: [{
              id: vlessId,
              encryption: String(obj.method || 'none') || 'none',
              ...(flow ? { flow } : {}),
            }],
          }],
        },
        streamSettings: {
          network,
          ...(network === 'ws' ? { wsSettings: { path: String(obj.path || '/') } } : {}),
          security: isReality ? 'reality' : (obj.tls ? 'tls' : 'none'),
          ...(isReality ? {
            realitySettings: {
              show: false,
              fingerprint,
              serverName: sni,
              publicKey: String(obj.publicKey || '').trim(),
              shortId: String(obj.shortId || '').trim(),
              spiderX: '',
            },
          } : obj.tls ? {
            tlsSettings: {
              ...(sni ? { serverName: sni } : {}),
              fingerprint,
            },
          } : {}),
        },
      },
    };
  }

  if (type === 'SHADOWSOCKS' || type === 'SS' || (!type && obj.method && obj.password && !obj.tls)) {
    const method = String(obj.method || '').trim();
    const password = String(obj.password || '');
    if (!method || !password) throw new Error('Shadowsocks 节点缺少加密方式或密码');
    return {
      protocol: 'shadowsocks',
      title: String(obj.title || `${host}:${port}`),
      host,
      port,
      expectedLoc: String(obj.flag || 'US').toUpperCase(),
      outbound: {
        tag: 'proxy',
        protocol: 'shadowsocks',
        settings: {
          servers: [{
            address: host,
            port,
            method,
            password,
          }],
        },
      },
    };
  }

  if (type === 'TROJAN') {
    const password = String(obj.password || '');
    if (!password) throw new Error('Trojan 节点缺少密码');
    const sni = String(obj.peer || obj.sni || host).trim();
    return {
      protocol: 'trojan',
      title: String(obj.title || `${host}:${port}`),
      host,
      port,
      expectedLoc: String(obj.flag || 'US').toUpperCase(),
      outbound: {
        tag: 'proxy',
        protocol: 'trojan',
        settings: {
          servers: [{ address: host, port, password }],
        },
        streamSettings: {
          network: 'tcp',
          security: 'tls',
          tlsSettings: {
            serverName: sni,
            fingerprint: String(obj.tlsProfile || 'chrome'),
          },
        },
      },
    };
  }

  throw new Error(`暂不支持的节点类型：${type || '未知'}（目前支持 VLESS / Shadowsocks / Trojan）`);
}

function parseVlessUri(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('VLESS 链接格式无效'); }
  const id = decodeSafe(u.username || '').trim();
  const host = u.hostname.replace(/^\[|\]$/g, '').trim();
  const port = parsePort(u.port, 443);
  if (!id || !host) throw new Error('VLESS 链接缺少 UUID 或服务器地址');
  const q = u.searchParams;
  const security = (q.get('security') || 'none').toLowerCase();
  const network = (q.get('type') || 'tcp').toLowerCase();
  const flow = q.get('flow') || '';
  const sni = q.get('sni') || '';
  const fp = q.get('fp') || 'chrome';
  const pbk = q.get('pbk') || '';
  const sid = q.get('sid') || '';
  const spx = q.get('spx') || '';
  const title = u.hash ? decodeSafe(u.hash.slice(1)) : `${host}:${port}`;

  return {
    protocol: 'vless',
    title,
    host,
    port,
    expectedLoc: 'US',
    outbound: {
      tag: 'proxy',
      protocol: 'vless',
      settings: {
        vnext: [{
          address: host,
          port,
          users: [{
            id,
            encryption: q.get('encryption') || 'none',
            ...(flow ? { flow } : {}),
          }],
        }],
      },
      streamSettings: {
        network,
        ...(network === 'ws' ? { wsSettings: { path: q.get('path') || '/' } } : {}),
        ...(network === 'grpc' && q.get('serviceName') ? { grpcSettings: { serviceName: q.get('serviceName') } } : {}),
        security,
        ...(security === 'reality' ? {
          realitySettings: {
            show: false,
            fingerprint: fp,
            serverName: sni,
            publicKey: pbk,
            shortId: sid,
            spiderX: spx,
          },
        } : security === 'tls' ? {
          tlsSettings: {
            ...(sni ? { serverName: sni } : {}),
            fingerprint: fp,
          },
        } : {}),
      },
    },
  };
}

function parseSsUri(raw) {
  const withoutScheme = raw.slice('ss://'.length);
  const hashIdx = withoutScheme.indexOf('#');
  const title = hashIdx >= 0 ? decodeSafe(withoutScheme.slice(hashIdx + 1)) : '';
  const mainPart = (hashIdx >= 0 ? withoutScheme.slice(0, hashIdx) : withoutScheme).split('?')[0];
  let userInfo = '';
  let hostPort = '';

  const atIdx = mainPart.lastIndexOf('@');
  if (atIdx >= 0) {
    const rawUser = decodeSafe(mainPart.slice(0, atIdx));
    userInfo = rawUser.includes(':') ? rawUser : decodeBase64Flexible(rawUser);
    hostPort = mainPart.slice(atIdx + 1);
  } else {
    const decoded = decodeBase64Flexible(mainPart);
    const dAt = decoded.lastIndexOf('@');
    if (dAt < 0) throw new Error('SS 链接格式无效');
    userInfo = decoded.slice(0, dAt);
    hostPort = decoded.slice(dAt + 1);
  }

  const colonIdx = userInfo.indexOf(':');
  if (colonIdx <= 0) throw new Error('SS 链接缺少加密方式或密码');
  const method = userInfo.slice(0, colonIdx).trim();
  const password = userInfo.slice(colonIdx + 1);

  const hpMatch = hostPort.match(/^(\[[^\]]+\]|[^:]+):(\d+)$/);
  if (!hpMatch) throw new Error('SS 链接缺少端口');
  const host = hpMatch[1].replace(/^\[|\]$/g, '').trim();
  const port = parsePort(hpMatch[2], 0);
  if (!host || !port) throw new Error('SS 链接地址或端口无效');

  return {
    protocol: 'shadowsocks',
    title: title || `${host}:${port}`,
    host,
    port,
    expectedLoc: 'US',
    outbound: {
      tag: 'proxy',
      protocol: 'shadowsocks',
      settings: {
        servers: [{ address: host, port, method, password }],
      },
    },
  };
}

function parseServerXrayConfig(serverConfig, { host, publicKey } = {}) {
  const obj = typeof serverConfig === 'string' ? JSON.parse(serverConfig) : serverConfig;
  const inbounds = Array.isArray(obj?.inbounds) ? obj.inbounds : [];
  const vlessIn = inbounds.find((i) => String(i?.protocol || '').toLowerCase() === 'vless');
  if (!vlessIn) throw new Error('服务器上未找到 VLESS inbound 配置');
  const client = vlessIn.settings?.clients?.[0];
  if (!client?.id) throw new Error('服务器 VLESS inbound 中未找到可用用户 UUID');
  const addr = String(host || '').trim();
  if (!addr) throw new Error('缺少服务器公网 IP');
  const port = parsePort(vlessIn.port, 443);
  const reality = vlessIn.streamSettings?.realitySettings || {};
  const security = String(vlessIn.streamSettings?.security || 'reality').toLowerCase();
  const serverName = Array.isArray(reality.serverNames) ? String(reality.serverNames[0] || '') : '';
  const shortId = Array.isArray(reality.shortIds) ? String(reality.shortIds[0] || '') : '';
  if (security === 'reality' && !publicKey) throw new Error('缺少 REALITY 公钥');

  return {
    protocol: 'vless',
    title: `${addr}:${port}`,
    host: addr,
    port,
    expectedLoc: 'US',
    outbound: {
      tag: 'proxy',
      protocol: 'vless',
      settings: {
        vnext: [{
          address: addr,
          port,
          users: [{
            id: String(client.id).trim(),
            encryption: 'none',
            ...(client.flow ? { flow: String(client.flow).trim() } : {}),
          }],
        }],
      },
      streamSettings: {
        network: String(vlessIn.streamSettings?.network || 'tcp'),
        security,
        ...(security === 'reality' ? {
          realitySettings: {
            show: false,
            fingerprint: 'chrome',
            serverName,
            publicKey: String(publicKey).trim(),
            shortId,
            spiderX: '',
          },
        } : {}),
      },
    },
  };
}

function parseProxyInput(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('请粘贴代理节点配置（小火箭 JSON、vless:// 或 ss:// 链接）');
  if (text.startsWith('{')) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error('JSON 格式解析失败，请确认粘贴完整'); }
    if (Array.isArray(parsed?.outbounds)) {
      const ob = parsed.outbounds.find((o) => ['vless', 'shadowsocks', 'trojan'].includes(o?.protocol));
      if (!ob) throw new Error('Xray 配置中未找到可用代理 outbound');
      const addr = ob.settings?.vnext?.[0]?.address || ob.settings?.servers?.[0]?.address;
      const port = parsePort(ob.settings?.vnext?.[0]?.port || ob.settings?.servers?.[0]?.port, 443);
      return { protocol: ob.protocol, title: `${addr}:${port}`, host: addr, port, expectedLoc: 'US', outbound: ob };
    }
    return parseShadowrocketJson(parsed);
  }
  if (/^vless:\/\//i.test(text)) return parseVlessUri(text);
  if (/^ss:\/\//i.test(text)) return parseSsUri(text);
  throw new Error('未识别的节点格式，请粘贴小火箭导出的 JSON、vless:// 或 ss:// 链接');
}

function buildXrayClientConfig(parsed, { localPort = 17891 } = {}) {
  if (!parsed || !parsed.outbound) throw new Error('缺少有效的节点配置');
  return {
    log: { loglevel: 'warning' },
    inbounds: [{
      tag: 'local-http',
      listen: '127.0.0.1',
      port: parsePort(localPort, 17891),
      protocol: 'http',
      settings: { allowTransparent: false },
    }],
    outbounds: [parsed.outbound],
  };
}

module.exports = {
  parseProxyInput,
  parseShadowrocketJson,
  parseVlessUri,
  parseSsUri,
  parseServerXrayConfig,
  buildXrayClientConfig,
  coloToTimezone,
  checkAnthropicRegion,
  recommendProbeTimeout,
};
