'use strict';

const { GATE_PROXY_URL, isClaudeUrl } = require('./netguard-browser');

function english(headers){
  const out={...headers};
  for(const k of Object.keys(out))if(k.toLowerCase()==='accept-language')delete out[k];
  out['Accept-Language']='en-US,en;q=0.9';
  return out;
}
async function localize(wc,zone=require('./netguard-browser').readNetguardTz()){
  const dev=wc.debugger;
  if(!dev)return; // headless unit fixtures
  // Chromium needs a committed renderer before accepting emulation commands.
  await wc.loadURL('data:text/html,ready');
  if(!dev.isAttached())dev.attach('1.3');
  if(zone)await dev.sendCommand('Emulation.setTimezoneOverride',{timezoneId:zone});
  await dev.sendCommand('Emulation.setLocaleOverride',{locale:'en-US'});
  await dev.sendCommand('Emulation.setUserAgentOverride',{userAgent:wc.getUserAgent(),acceptLanguage:'en-US,en'});
}
const prepared = new WeakMap();

function prepareGuardedSession(session, isBlockedUrl = isClaudeUrl) {
  if (prepared.has(session)) return prepared.get(session);
  session.webRequest.onBeforeSendHeaders?.((details,done)=>done({requestHeaders:english(details.requestHeaders)}));
  let ready = false;
  session.webRequest.onBeforeRequest(({url}, respond) => {
    const target = url.replace(/^ws(s?):/i, 'http$1:');
    respond({cancel: !ready || (target!=='data:text/html,ready' && isBlockedUrl(target))});
  });
  const preparation = (async () => {
    await session.setProxy({
      mode: 'fixed_servers',
      proxyRules: GATE_PROXY_URL,
      proxyBypassRules: '<-loopback>',
    });
    // A persistent partition may still have pooled connections under its old policy.
    await session.closeAllConnections();
    ready = true;
    return session;
  })().catch(error => {
    prepared.delete(session);
    throw error;
  });
  prepared.set(session, preparation);
  return preparation;
}

module.exports = { localize, english, prepareGuardedSession };
