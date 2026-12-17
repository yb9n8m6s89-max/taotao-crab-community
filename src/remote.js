// 远程控制：电脑主动连到服务器上的中转服务（remote/server），手机通过它来控制这台电脑上的小螃蟹。
// 协议见 remote/PROTOCOL.md。这里只负责连接、重连和收发，具体命令交给界面（renderer）执行。
'use strict';

const MAX_BACKOFF = 30000;
const CONNECT_TIMEOUT = 20000; // 握手超过 20 秒还没连上就当失败
const WATCHDOG_MS = 30000; // 兜底：每 30 秒检查一次，该连却没在连就重连
const TEXT_MAX = 30000;
const IMG_MAX = 400000;
const {decodeFrame,encodeFrame}=require('../remote/web/transport');

// 发给手机前瘦身：超长文字截短、大图换成提示（和 renderer/app.js 的 remoteSlim 一致）
function slim(v) {
  if (typeof v === 'string') return v.length > TEXT_MAX ? v.slice(0, TEXT_MAX) + `\n…（内容太长，手机上只显示前 ${TEXT_MAX} 字，共 ${v.length} 字）` : v;
  if (Array.isArray(v)) return v.map(slim);
  if (!v || typeof v !== 'object') return v;
  if (v.type === 'image' && v.source && typeof v.source.data === 'string' && v.source.data.length > IMG_MAX) return { type: 'text', text: '［图片较大，没有发到手机，请在电脑上查看］' };
  const out = {};
  for (const k in v) out[k] = k === 'source' ? v[k] : slim(v[k]);
  return out;
}

function createRemote({ getConfig, onCommand, onStatus, log = () => {}, WebSocketImpl=WebSocket }) {
  let ws = null;
  let timer = null;
  let backoff = 1000;
  let status = { state: 'off', error: '' }; // off | connecting | online | error
  let wantedSig = '';
  let watchdog = null;

  const setStatus = (s) => {
    status = { ...status, ...s };
    onStatus(status);
  };

  const sigOf = (c) => (c && c.enabled && c.url && c.token ? c.url + '|' + c.token : '');

  function connect() {
    clearTimeout(timer);
    const c = getConfig();
    wantedSig = sigOf(c);
    if (!wantedSig) {
      if(!c?.enabled)return setStatus({state:'off',error:''});
      return setStatus({state:'incomplete',error:!c.url&&!c.token?'请填写服务器地址和电脑令牌':!c.url?'请填写服务器地址':'请填写电脑令牌'});
    }
    setStatus({ state: 'connecting', error: '' });
    let sock;
    try {
      // Electron 自带的 WebSocket（undici）支持自定义请求头
      sock = new WebSocketImpl(c.url, { headers: { Authorization: 'Bearer ' + c.token } });
      sock.binaryType='arraybuffer';
    } catch (e) {
      return fail('连接地址无效或无法建立连接');
    }
    ws = sock;
    let opened = false;
    let closed = false;
    // 握手失败（比如服务器重启时 nginx 回 502）时 Electron 只触发 error、不触发 close，
    // 所以 error / close / 超时都走这里，并且只处理一次，否则就再也不会重连。
    const down = (why) => {
      if (closed) return;
      closed = true;
      clearTimeout(openTimer);
      try { sock.close(); } catch {}
      if (ws !== sock) return; // 已被新的连接替换
      ws = null;
      if (sigOf(getConfig()) !== wantedSig) return connect();
      fail(why);
    };
    const openTimer = setTimeout(() => down('连接超时'), CONNECT_TIMEOUT);
    openTimer.unref?.();
    sock.onopen = () => {
      if (closed || ws!==sock) return;
      clearTimeout(openTimer);
      opened = true;
      backoff = 1000;
      setStatus({ state: 'online', error: '' });
      const versionWait=setTimeout(()=>{if(ws===sock&&!closed&&!sock.relaySeen)setStatus({relayUpdate:true});},4000);
      versionWait.unref?.();
      dispatch({ t: '_online' });
    };
    function dispatch(m,payload){
      try{Promise.resolve(onCommand(m,payload)).catch(()=>commandFailed(m));}
      catch{commandFailed(m);}
    }
    function commandFailed(m){
      log('remote: 命令处理失败');
      if(typeof m?.from==='string'&&typeof m?.reqId==='string')send({t:'ack',to:m.from,reqId:m.reqId,ok:false,error:'电脑未能处理此请求，请核对后重试'});
    }
    sock.onmessage = (ev) => {
      if(closed||ws!==sock)return;
      let m,payload;
      try {
        if(typeof ev.data==='string'){
          if(Buffer.byteLength(ev.data)>20*1024*1024)return;
          m=JSON.parse(ev.data);
        }else({header:m,payload}=decodeFrame(ev.data));
      } catch {
        return;
      }
      if(m?.t==='relay'){sock.relaySeen=true;setStatus({relayUpdate:typeof m.version!=='string'||m.version.localeCompare(require('../package.json').version,undefined,{numeric:true})<0});}
      if (m && typeof m.t === 'string') dispatch(m,payload);
    };
    sock.onerror = () => down(opened ? '连接断开' : '连不上服务器，或令牌不对');
    sock.onclose = (ev) => down(opened ? '连接断开' : ev.code === 1006 ? '连不上服务器，或令牌不对' : '连接被关闭（' + ev.code + '）');
  }

  function fail(msg) {
    ws = null;
    setStatus({ state: 'error', error: msg });
    log('remote: ' + msg + '，' + Math.round(backoff / 1000) + ' 秒后重连');
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; connect(); }, backoff);
    backoff = Math.min(backoff * 2, MAX_BACKOFF);
  }

  function send(obj) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      // t、to 放在最前面：服务器转发大消息时只看开头就能知道发给谁，不用整条解析
      const { t, to, ...rest } = obj;
      ws.send(JSON.stringify(to === undefined ? { t, ...rest } : { t, to, ...rest }));
      return true;
    } catch {
      return false;
    }
  }

  function sendBinary(header,payload) {
    if (!ws || ws.readyState !== 1 || !(header?.t === 'voice_audio' && header.kind === 'tts' || header?.t === 'download_chunk')) return false;
    try {
      const frame=encodeFrame(header,payload);
      if (!Number.isFinite(ws.bufferedAmount) || ws.bufferedAmount+frame.byteLength>(header.t==='download_chunk'?600*1024:256*1024)) return false;
      ws.send(frame);return true;
    } catch { return false; }
  }

  // 配置变了就重连（或断开）
  function refresh() {
    if (sigOf(getConfig()) === wantedSig && (ws || timer)) return;
    stop();
    backoff = 1000;
    connect();
    if (!watchdog) {
      watchdog = setInterval(() => {
        if (wantedSig && !ws && !timer) {
          log('remote: 发现没在连接，重新连接');
          backoff = 1000;
          connect();
        }
      }, WATCHDOG_MS);
      if (watchdog.unref) watchdog.unref();
    }
  }

  function stop() {
    clearTimeout(timer);
    clearInterval(watchdog);watchdog=null;
    timer = null;
    wantedSig = '';
    if (ws) {
      const s = ws;
      ws = null;
      try { s.close(); } catch {}
    }
    setStatus({ state: 'off', error: '' });
  }

  return { refresh, stop, send, sendBinary, online: () => !!ws && ws.readyState === 1, status: () => status };
}

module.exports = { createRemote, slim };
