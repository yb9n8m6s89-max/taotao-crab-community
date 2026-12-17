/* 20.3：模型服务是否可用的统一判断（主进程与渲染层共用一份逻辑）。
 * 规则：
 *  - 配了密钥：可用（与原来一致）。
 *  - 没配密钥：地址是本机或局域网（localhost、127/8、::1、10/8、172.16/12、
 *    192.168/16、*.local）时可用——本地模型（Ollama、LM Studio、vLLM 等）不用填密钥。
 *  - http:// 只允许本机或局域网；公网 http 一律拒绝（密钥会明文传输）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ProviderUsable = factory();
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';
  function isLocalAddress(url) {
    try {
      const u = new URL(String(url || ''));
      const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (host === 'localhost' || host.endsWith('.local')) return true;
      if (host === '::1' || host === '*') return true;
      const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
      if (m) {
        const a = Number(m[1]), b = Number(m[2]);
        if ([a, b].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
        if (a === 127 || a === 10 || a === 192 && b === 168) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 169 && b === 254) return true;
        return false;
      }
      return false;
    } catch { return false; }
  }
  function httpAllowed(url) {
    try {
      const u = new URL(String(url || ''));
      if (u.protocol !== 'http:') return true;
      return isLocalAddress(url);
    } catch { return false; }
  }
  function providerUsable(p) {
    if (!p || typeof p !== 'object' || p.enabled === false) return false;
    if (p.apiKey) return true;
    return isLocalAddress(p.baseUrl || '');
  }
  const PROTOCOL_LABELS=Object.freeze({openai:'OpenAI 兼容协议',anthropic:'Claude 协议',gemini:'Gemini 原生协议','openai-responses':'OpenAI Responses 协议','azure-openai':'Azure OpenAI 协议'});
  const protocolLabel=protocol=>PROTOCOL_LABELS[protocol||'openai']||'未知协议';
  return { isLocalAddress, httpAllowed, providerUsable, PROTOCOL_LABELS, protocolLabel };
});
