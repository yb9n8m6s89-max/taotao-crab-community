'use strict';
const net = require('node:net');
const { parseShadowrocketJson, parseProxyInput } = require('../node-parser');

class Notice extends Error {}
function need(ok, message) { if (!ok) throw new Notice(message); }
function checkOptions(entries) {
  for (const [key,value] of entries) {
    if (/^(plugin.*|chain.*|proxy.*|dialerproxy|mux|allowinsecure|skipcertverify|skipcertverification|insecure)$/i.test(key.replace(/[-_]/g,'')))
      need([false,0,'0','false','',null].includes(value),'不支持插件、串联或跳过证书检查');
  }
}
function share(line) {
  need(/^(vless|trojan|ss):\/\//i.test(line),'仅支持 JSON、VLESS、SS 或 Trojan 分享链接');
  const q=new URLSearchParams(line.split('#')[0].split('?').slice(1).join('?'));
  checkOptions(q);
  if (/^trojan:/i.test(line)) {
    const u=new URL(line);
    need(!u.password && ['tls',null].includes(q.get('security')),'Trojan 需要 TLS');
    return parseOne({type:'trojan',host:u.hostname.replace(/^\[|\]$/g,''),port:u.port||443,
      password:decodeURIComponent(u.username),peer:q.get('sni')||q.get('peer'),network:q.get('type')||'tcp'});
  }
  const node=parseProxyInput(line.replace(/\/(?=[?#]|$)/,''));
  need(net.isIP(node.host)&&!node.host.includes('%'),'需要固定 IP，目前不支持域名节点');
  if(node.protocol==='vless'){
    const s=node.outbound.streamSettings;
    need(new URL(line).port!=='0' && ['tcp','ws'].includes(s.network) && ['tls','none','reality'].includes(s.security),'端口、传输或安全类型错误');
    if(s.security==='reality')need(s.realitySettings.publicKey&&s.realitySettings.serverName,'缺少服务器公钥或名称');
  } else need(node.outbound.settings.servers[0].password,'缺少节点密码');
  return node;
}
function parseOne(obj) {
  if(typeof obj==='string')return share(obj);
  if(obj)checkOptions(Object.entries(obj));
  need(obj && !Array.isArray(obj) && typeof obj === 'object', '节点格式错误');
  const type = String(obj.type || obj.proto || '').trim().toLowerCase();
  need(['vless','shadowsocks','ss','trojan',''].includes(type), '不支持该节点类型');
  need(!obj.plugin && !obj.plugin_opts && !obj.chain && !obj.proxy && !obj.mux &&
    !obj.allowInsecure && !obj.skipCertVerify && !obj.insecure, '不支持插件、串联或跳过证书检查');
  const transport = String(obj.obfs || obj.network || 'tcp').toLowerCase();
  need(['tcp','none','0'].includes(transport) || (type === 'vless' && transport === 'ws'), '暂不支持该传输方式');
  need(typeof (obj.host || obj.server) === 'string' && /^\d{1,5}$/.test(String(obj.port ?? obj.server_port)), '主机或端口错误');
  let node;
  try { node = parseShadowrocketJson(obj); } catch { throw new Notice('缺少节点字段或格式不支持'); }
  need(net.isIP(node.host) && !node.host.includes('%'), '需要固定 IP，目前不支持域名节点');
  need(!type || node.protocol === (type === 'ss' ? 'shadowsocks' : type), '节点类型不一致');
  const stream = node.outbound.streamSettings;
  if (node.protocol === 'vless') {
    need(typeof (obj.password || obj.id || obj.uuid) === 'string', '缺少节点 ID');
    if (stream.security === 'reality') need(stream.realitySettings.publicKey && stream.realitySettings.serverName, '缺少服务器公钥或名称');
  } else need(typeof obj.password === 'string', '缺少节点密码');
  return node;
}
function readNodes(text) {
  need(typeof text==='string','请粘贴文本');
  need(Buffer.byteLength(text) <= 1024*1024, '配置文件请小于 1 MB');
  let json;
  try { json = JSON.parse(text.replace(/^\uFEFF/,'')); } catch { json=text.trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean); }
  if(json && !Array.isArray(json))checkOptions(Object.entries(json));
  const list = Array.isArray(json) ? json : [json?.servers,json?.nodes,json?.proxies,json?.configs].find(Array.isArray) || [json];
  need(list.length && list.length <= 300, '请选择包含 1 到 300 个节点的文件');
  const rows = list.map((item,i)=>{
    try {
      const node = parseOne(item);
      // Keep aliases, credentials and the original file in the main process.
      return {node,label:`第 ${i+1} 项 · ${node.protocol.toUpperCase()} · ${node.host} · ${node.port}`};
    } catch(e) {
      return {label:`第 ${i+1} 项 · ${e instanceof Notice ? e.message : '格式不支持'}`};
    }
  });
  need(rows.some(x=>x.node), rows[0].label + '。没有可用节点，未做更改。');
  return rows;
}
module.exports={Notice,need,readNodes};
