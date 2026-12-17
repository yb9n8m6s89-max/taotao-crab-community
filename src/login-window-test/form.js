'use strict';

const byId = id => document.getElementById(id);
const sample = byId('sample');
const submit = byId('submit');
const retry = byId('retry');
const statusText = byId('status');
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const languages = Array.from(navigator.languages);
let ip = '';

byId('timezone').textContent = timezone || '未知';
byId('languages').textContent = languages.join('、') || '未知';

function setStatus(state, message) {
  statusText.dataset.state = state;
  statusText.textContent = message;
  sample.disabled = state !== 'ready';
  submit.disabled = sample.disabled || sample.value !== 'TEST';
  retry.hidden = state !== 'error';
}

async function requestJSON(url, options = {}) {
  const response = await fetch(url, {
    ...options, mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('服务返回 HTTP ' + response.status);
  return response.json();
}

function canonicalAddress(address) {
  if (typeof address !== 'string' || !address || address.length > 45) return '';
  if (address.includes(':') && /^[\da-f:.]+$/i.test(address)) {
    try { return new URL('http://[' + address + ']/').hostname.slice(1, -1); }
    catch { return ''; }
  }
  return /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(address) &&
    address.split('.').every(octet => Number(octet) <= 255) ? address : '';
}

async function checkIP() {
  ip = '';
  sample.value = '';
  byId('ip').textContent = '检测中';
  setStatus('checking', '正在通过网络闸门检查出口 IP…');
  try {
    const data = await requestJSON('https://httpbingo.org/ip');
    ip = canonicalAddress(data?.origin);
    if (!ip) throw new Error('服务未返回有效 IP');
    byId('ip').textContent = ip;
    setStatus('ready', '已读取出口 IP，请输入 TEST 后提交。');
    sample.focus();
  } catch (error) {
    byId('ip').textContent = '检测失败';
    setStatus('error', '出口 IP 检测失败。' + error.message);
  }
}

sample.addEventListener('input', () => {
  submit.disabled = sample.disabled || sample.value !== 'TEST';
});
byId('cancel').addEventListener('click', () => { document.title = 'diagnostic-cancel'; });
retry.addEventListener('click', checkIP);
byId('test-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (statusText.dataset.state !== 'ready' || !ip || sample.value !== 'TEST') return;
  setStatus('submitting', '正在等待服务回传测试值…');
  try {
    const echo = await requestJSON('https://httpbingo.org/post', {
      method: 'POST', body: new URLSearchParams({ sample: 'TEST' }),
    });
    const postIP = canonicalAddress(echo?.origin);
    if (!postIP) throw new Error('提交回执缺少有效出口 IP');
    if (postIP !== ip) throw new Error('提交时的出口 IP 与检测时不同，请重新检测');
    const value = echo?.form?.sample;
    if (Object.keys(echo?.form || {}).length !== 1 ||
        !(value === 'TEST' || (Array.isArray(value) && value.length === 1 && value[0] === 'TEST'))) {
      throw new Error('服务回传的内容与测试值不符');
    }
    window.diagnosticResult = { ip, timezone, languages };
    setStatus('complete', '服务已回传 TEST，测试完成。');
    document.title = 'diagnostic-complete';
  } catch (error) {
    if (error.name === 'TypeError' || error.name === 'TimeoutError' || error.name === 'AbortError') {
      document.title = 'diagnostic-submit-failed';
      return;
    }
    setStatus('error', '提交测试失败。' + error.message);
  }
});
void checkIP();
