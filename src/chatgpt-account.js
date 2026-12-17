'use strict';

const path = require('node:path');
const {requestPlan, LIMIT_MESSAGES, ChatGPTRequestError} = require('./chatgpt-transport');
const {quotaWindows,eventWindows} = require('./chatgpt-quota');
const PLAN_ID = 'chatgpt-plan';
const USAGE_URL = 'https://chatgpt.com/settings/usage';

const QUOTA_CHECK_MS = 60000;
const QUOTA_MAX_AGE_MS = 300000;
const NO_QUOTA = '当前授权接口未返回套餐百分比，可在 ChatGPT 用量页查看。';

const UNSUPPORTED_DEVKIT_MSG = 'ChatGPT 套餐直连组件受 OpenAI 非商业许可限制，未包含在开源版中；请在协作中心改用 OpenAI API Key 或 Codex CLI。';
function createStubClient() {
  return {
    getSession: async () => ({ status: 'disconnected', sharing: false, signedIn: false, profileId: null }),
    listProfiles: async () => [],
    listModels: async () => [],
    disconnect: async () => {},
    cancelSignIn: () => {},
    selectProfile: async () => { throw new Error(UNSUPPORTED_DEVKIT_MSG); },
    signIn: async () => { throw new Error(UNSUPPORTED_DEVKIT_MSG); },
    withSession: async () => { throw new Error(UNSUPPORTED_DEVKIT_MSG); },
  };
}
function createChatGPTAccount({dataDir,safeStorage,shell,appName,client:injected,fetchImpl}) {
  let instance;
  const client = () => instance ||= Promise.resolve(injected || createStubClient());
  let lifetime = new AbortController(), catalog, loading, lastQuotaCheck, profileEpoch = 0;
  const snapshots = new Map();
  function stopRequests() {
    lifetime.abort();
    lifetime = new AbortController();
    catalog = loading = lastQuotaCheck = undefined;
    snapshots.clear();
  }
  // Only a real change of the active profile cancels requests made for the previous one.
  async function settle(c,before) {
    const after = await c.getSession();
    if (!before || after.profileId !== before.profileId || after.sharing !== before.sharing) { profileEpoch++; stopRequests(); }
  }
  function receivedWindows(id,windows,source) {
    if (windows.length) snapshots.set(id,{source,kind:'window',windows,updatedAt:Date.now()});
  }
  function receivedFailure(id,code,windows = []) {
    if (!Object.hasOwn(LIMIT_MESSAGES,code)) return;
    // A 429 may also carry actual windows. Only attach numbers from this same response.
    const sample = windows.length ? {kind:'window',windows} : {kind:'unsupported'};
    snapshots.set(id,{...sample,source:'limit',notice:LIMIT_MESSAGES[code],updatedAt:Date.now()});
  }
  function quotaFor(session) {
    const base = {providerId:PLAN_ID,providerName:'ChatGPT',title:'ChatGPT 套餐额度',consoleUrl:USAGE_URL};
    if (!session.sharing) return {...base,kind:'unsupported',notice:'连接并授权 ChatGPT 套餐后可查看用量。',...(session.error ? {error:session.error.message} : {})};
    const sample = snapshots.get(session.profileId);
    const now = Date.now();
    if (sample && now - sample.updatedAt < QUOTA_MAX_AGE_MS) {
      const {updatedAt,kind} = sample;
      const windows = sample.windows?.filter(w => !w.resetsAt || w.resetsAt * 1000 > now);
      if (windows?.length) return {...base,kind,updatedAt,windows,...(sample.notice ? {notice:sample.notice} : {})};
      if (sample.error) return {...base,kind:'unsupported',updatedAt,error:sample.error};
      if (sample.notice) return {...base,kind:'unsupported',updatedAt,notice:sample.notice};
    }
    return {...base,kind:'unsupported',notice:NO_QUOTA};
  }
  async function models(c,session,force) {
    if (!session.sharing) return [];
    const id = session.profileId;
    if (!force && catalog?.id === id && Date.now()-catalog.at < 300000) return catalog.models;
    if (loading?.id === id) return loading.task;
    const signal = lifetime.signal;
    let windows = [], snapshotAtHeaders;
    const task = (async () => {
      const list = await c.listModels({signal,onHeaders:(actualId,headers) => {
        if (actualId === id) {
          snapshotAtHeaders = snapshots.get(id);
          windows = quotaWindows(headers);
        }
      }});
      signal.throwIfAborted();
      const latest = await c.getSession();
      signal.throwIfAborted();
      if (!latest.sharing || latest.profileId !== id) throw new ChatGPTRequestError('account_changed',409);
      const choices = list.map(({slug,displayName,supported_reasoning_levels,supportsVision}) => ({
        id:slug,name:displayName,kind:'chat',enabled:true,
        ...(typeof supportsVision==='boolean'?{supportsVision}:{}),
        ...(Array.isArray(supported_reasoning_levels)?{supported_reasoning_levels}:{})
      }));
      lastQuotaCheck = {id,at:Date.now()};
      // A slower catalog body must not replace a more recent inference event.
      if (windows.length && snapshots.get(id) === snapshotAtHeaders) receivedWindows(id,windows,'models');
      else if (!windows.length && ['models','refreshError'].includes(snapshots.get(id)?.source)) snapshots.delete(id);
      catalog = {id,models:choices,at:Date.now()};
      return choices;
    })();
    loading = {id,task};
    try { return await task; }
    catch (e) {
      if (!signal.aborted && e.code !== 'account_changed') {
        lastQuotaCheck = {id,at:Date.now()};
        if (Object.hasOwn(LIMIT_MESSAGES,e.code)) receivedFailure(id,e.code,windows);
        else {
          // Catalog errors come from the DevKit. Expose only its HTTP status and machine code.
          const details = [Number.isInteger(e.status) ? 'HTTP ' + e.status : '', /^[a-z0-9_]{1,100}$/.test(e.code || '') ? e.code : ''].filter(Boolean);
          const error = 'ChatGPT 额度查询失败' + (details.length ? '（' + details.join(' · ') + '）' : '');
          snapshots.set(id,{source:'refreshError',kind:'unsupported',error,updatedAt:Date.now()});
        }
      }
      throw e;
    } finally { if (loading?.task === task) loading = undefined; }
  }
  async function status(force = false) {
    const c = await client();
    const observed = lifetime.signal;
    const session = await c.getSession();
    let list = [], error = session.error?.message;
    try { list = await models(c,session,force); if (list.length) error = undefined; }
    catch (e) { error = e.message; }
    let profiles = [];
    try { profiles = await c.listProfiles(); } catch (e) { error ||= e.message; }
    const latest = await c.getSession();
    if (observed.aborted || latest.profileId !== session.profileId || latest.sharing !== session.sharing) return status();
    return {...latest,error,models:list,quota:quotaFor(latest),profiles};
  }
  return {
    async action(action,arg) {
      if (action === 'status' || action === 'refresh') return status(action === 'refresh');
      if (action === 'usage') { await shell.openExternal(USAGE_URL); return true; }
      const c = await client();
      if (action === 'cancel') { c.cancelSignIn(); return true; }
      if (!['login','add','consent','select','disconnect'].includes(action)) throw Error('未知的账户操作');
      const expected = arg?.expectedProfileId;
      const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
      if (expected !== null && !validId(expected)) throw Error('请重新打开账户面板后重试。');
      if (['disconnect','consent'].includes(action) && !expected) throw Error('请选择已保存的 ChatGPT 账户');
      if ((action === 'select' || arg?.profileId !== undefined) && !validId(arg?.profileId)) throw Error('请选择已保存的 ChatGPT 账户');
      const before = await c.getSession().catch(() => null);
      try {
        if (action === 'select') await c.selectProfile(arg.profileId,expected);
        else if (action === 'disconnect') {
          await c.disconnect(expected);
          snapshots.delete(expected);
        } else {
          await c.signIn({newProfile:action === 'add',reconsent:action === 'consent',expectedProfileId:expected,
            ...(action === 'login' || action === 'consent' ? {profileId:arg.profileId || expected || undefined}: {})});
        }
      } catch (e) {
        await settle(c,before);
        // SDK errors contain sanitized messages only. A failed model refresh is returned in status.
        const result = await status();
        return {...result,error:e.message};
      }
      await settle(c,before);
      return status();
    },
    profileEpoch: () => profileEpoch,
    async activeProfile() {
      const session = await (await client()).getSession();
      return session.sharing ? session.profileId : null;
    },
    async quota(force = false) {
      const c = await client();
      for (;;) {
        const observed = lifetime.signal;
        const session = await c.getSession();
        if (!session.sharing) return quotaFor(session);
        if (force || lastQuotaCheck?.id !== session.profileId || Date.now()-lastQuotaCheck.at >= QUOTA_CHECK_MS) {
          // The SIWC DevKit exposes a read-only model catalog; no separate quota read is documented.
          try { await models(c,session,true); } catch { /* models recorded the scoped error */ }
        }
        const latest = await c.getSession();
        if (!observed.aborted && latest.profileId === session.profileId && latest.sharing === session.sharing) return quotaFor(latest);
        force = false;
      }
    },
    async provider() {
      const c = await client(), session = await c.getSession();
      if (!session.sharing) return null;
      const list = await models(c,session,false);
      if (!list.length) return null;
      const profileId = session.profileId, accountSignal = lifetime.signal;
      return {id:PLAN_ID,name:'ChatGPT',baseUrl:'https://api.openai.com/v1',protocol:'openai-responses',chatgptPlan:true,chatgptProfileId:profileId,
        enabled:true,models:list,consoleUrl:USAGE_URL,
        async chatgptRequest(body,signal,streaming,onProgress) {
          if (!list.some(model => model.id === body.model)) throw new ChatGPTRequestError('model_unavailable',400);
          const bound = AbortSignal.any([signal,accountSignal]);
          let transportError;
          try {
            return await c.withSession(async (token,authSignal,actualProfile) => {
              try {
                if (actualProfile !== profileId) throw new ChatGPTRequestError('account_changed',409);
                const beforeRequest = snapshots.get(profileId);
                let requestWindows = [];
                const observe = windows => {
                  if (!windows.length || authSignal.aborted) return;
                  requestWindows = windows;
                  receivedWindows(profileId,windows,'responses');
                };
                return await requestPlan({body,token,signal:authSignal,streaming,onProgress,fetchImpl,
                  onHeaders:h=>observe(quotaWindows(h)),onRateLimits:e=>observe(eventWindows(e)),
                  onFailure:code=>{ if (!authSignal.aborted) receivedFailure(profileId,code,requestWindows); },
                  onComplete:()=>{
                    if (!authSignal.aborted && beforeRequest?.source === 'limit' && snapshots.get(profileId) === beforeRequest) snapshots.delete(profileId);
                  }});
              } catch (e) { if (e instanceof ChatGPTRequestError) transportError=e; throw e; }
            },bound);
          } catch (e) {
            if (transportError) throw transportError;
            throw new ChatGPTRequestError(/^[a-z0-9_]{1,64}$/.test(e.code)?e.code:'request_failed',e.status);
          }
        }};
    },
    async dispose() { stopRequests(); if (instance) (await instance).cancelSignIn(); }
  };
}
module.exports = {createChatGPTAccount,PLAN_ID,quotaWindows};
