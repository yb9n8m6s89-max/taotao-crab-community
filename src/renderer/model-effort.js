// Shared by the composer and the request process. Keep real levels only: an
// accepted alias can select the same amount of work as another level.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ModelEffort = factory();
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';
  const levels = ['none','minimal','low','medium','high','xhigh','max'];
  const standard = ['low','medium','high'];
  const extended = [...standard,'xhigh'];
  const full = [...extended,'max'];
  const clean = list => levels.filter(level => Array.isArray(list) && list.some(item => (item?.effort ?? item) === level));

  // https://platform.claude.com/docs/en/build-with-claude/effort
  function claude(id) {
    if (['','sonnet','opus','fable','haiku'].includes(id) || /^claude-(?:opus-4-[78]|(?:opus|sonnet|mythos|fable)-5(?:-[125])?|haiku-5-5)$/.test(id)) return full;
    if (/^claude-(?:sonnet|opus)-4-6$/.test(id) || id === 'claude-mythos-preview') return [...standard,'max'];
    return id === 'claude-opus-4-5' ? standard : [];
  }

  // https://developers.openai.com/api/docs/guides/reasoning
  // https://developers.openai.com/api/docs/guides/latest-model?model=gpt-5.6
  function gpt(id) {
    if (/^gpt-(?:6-astra|6\.1-sol)$/.test(id)) return full;
    if (/^gpt-(?:6-(?:sol|luna)|6\.1-terra|5\.6(?:-(?:sol|terra|luna))?)$/.test(id)) return ['none',...full];
    if (/^gpt-5\.(?:2|4|5)$/.test(id)) return ['none',...extended];
    if (id === 'gpt-5.4-pro') return ['medium','high','xhigh'];
    if (id === 'gpt-5.1') return ['none',...standard];
    if (/^gpt-5(?:-mini|-nano)?$/.test(id)) return ['minimal',...standard];
    return /^(?:o1|o3|o3-mini|o4-mini)$/.test(id) ? standard : [];
  }

  // https://ai.google.dev/gemini-api/docs/generate-content/thinking
  function gemini(id) {
    if (id === 'gemini-3-pro-preview') return ['low','high'];
    if (/^gemini-(?:3\.1-pro-preview|3\.[78]-flash)$/.test(id)) return standard;
    if (/^gemini-(?:3-flash-preview|3\.[56]-flash|3\.(?:1|5)-flash-lite(?:-preview)?)$/.test(id)) return ['minimal',...standard];
    return [];
  }

  function supported(provider, model) {
    const raw = typeof model === 'string' ? model : model?.id || '';
    const id = raw.toLowerCase().replace(/\[1m\]$/, '').replace(/-\d{4}-?\d{2}-?\d{2}$/, '');
    if (!provider) return claude(id);
    // The CLI removes its own [1m] context selector before sending a request.
    const entry = typeof model === 'object' ? model : provider.models?.find(m => m.id === raw)
      || provider.models?.find(m => m.id === raw+'[1m]');
    if (provider.chatgptPlan && Array.isArray(entry?.supported_reasoning_levels)) return clean(entry.supported_reasoning_levels);
    if (!provider.chatgptPlan && Array.isArray(entry?.effortLevels)) return clean(entry.effortLevels);
    let host; try { host = new URL(provider.baseUrl).hostname; } catch {}
    // https://api-docs.deepseek.com/guides/thinking_mode/
    if (host === 'api.deepseek.com' && /^deepseek-(?:flash|v4-pro|v4-flash)$/.test(id)) return ['none','low','high','max'];
    // https://docs.bigmodel.cn/cn/coding-plan/latest-model
    if (['open.bigmodel.cn','api.z.ai'].includes(host) && /^glm-5\.3(?:-flash)?$/.test(id)) return ['low','high','max'];
    // https://platform.kimi.com/docs/guide/use-reasoning-effort
    if (['api.moonshot.cn','api.moonshot.ai'].includes(host) && /^kimi-k3(?:\.1-pro(?:-highspeed)?)?$/.test(id)) return ['low','high','max'];
    if (provider.chatgptPlan || host === 'api.openai.com' || provider.protocol === 'azure-openai') return gpt(id);
    if (host === 'api.anthropic.com' && provider.protocol === 'anthropic') return claude(id);
    if (provider.protocol === 'gemini' && host === 'generativelanguage.googleapis.com') return gemini(id.replace(/^models\//,''));
    return [];
  }

  function current(config, model = config.model || '') {
    const saved = config.effortByModel;
    if (saved && Object.hasOwn(saved,model)) return saved[model];
    // Before per-model settings existed only the native CLI consumed effort.
    return model === (config.model || '') && !model.startsWith('ext:') ? config.effort || '' : '';
  }

  function update(config, patch, allowed) {
    const model = patch.model ?? config.model ?? '';
    const changed = Object.hasOwn(patch,'effort');
    if (changed && patch.effort !== '' && !allowed.includes(patch.effort)) throw Error('当前模型不支持这个思考档位');
    const old = config.model || '';
    const effortByModel = {...config.effortByModel,[old]:current(config,old)};
    const saved = changed ? patch.effort : current(config,model);
    const effort = allowed.includes(saved) ? saved : '';
    return {...config,...patch,effort,effortByModel:{...effortByModel,[model]:effort}};
  }

  function apply(provider, model, level, body) {
    if (!level) return body;
    if (!supported(provider,model).includes(level)) throw Error('当前模型不支持这个思考档位');
    if (provider.protocol === 'anthropic') {
      if (level === 'none') body.thinking = {type:'disabled'};
      else {
        if (new URL(provider.baseUrl).hostname === 'api.deepseek.com') body.thinking = {type:'enabled'};
        body.output_config = {...body.output_config,effort:level};
      }
    } else if (provider.protocol === 'gemini') {
      body.generationConfig = {...body.generationConfig,thinkingConfig:{thinkingLevel:level.toUpperCase()}};
    } else if (provider.protocol === 'openai-responses') {
      body.reasoning = {...body.reasoning,effort:level};
    } else if ((!provider.protocol || provider.protocol === 'openai') && new URL(provider.baseUrl).hostname === 'api.deepseek.com') {
      body.thinking = {type:level === 'none' ? 'disabled' : 'enabled'};
      if (level === 'none') delete body.reasoning_effort;
      else body.reasoning_effort = level;
    } else {
      body.reasoning_effort = level;
    }
    // OpenAI rejects CLI sampling parameters on reasoning requests. Its chat
    // endpoint also uses max_completion_tokens for reasoning models.
    const openaiModel = /^(?:gpt-5|gpt-6|o[134](?:-|$))/.test(model);
    if (openaiModel && (provider.protocol === 'azure-openai' || provider.chatgptPlan || new URL(provider.baseUrl).hostname === 'api.openai.com')) {
      if (level !== 'none') { delete body.temperature; delete body.top_p; }
      if (body.max_tokens && provider.protocol !== 'openai-responses') {
        body.max_completion_tokens = body.max_tokens;
        delete body.max_tokens;
      }
    }
    return body;
  }
  return {levels,supported,current,update,apply};
});
