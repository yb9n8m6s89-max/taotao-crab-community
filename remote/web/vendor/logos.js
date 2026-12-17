// Local typographic badges. No vendor artwork or remote image requests.
(() => {
  const labels = {antigravity:'AG',openai:'OA',codex:'CX',codebuddy:'CB',zhipu:'ZP',
    cursor:'CU',gemini:'GE',grok:'GR',deepseek:'DS',kimi:'KI',claude:'CL',
    minimax:'MM',hunyuan:'HY',stepfun:'SF',xiaomimimo:'MI',agnes:'AN'};
  const palette = ['#7454b9','#185c77','#166a5f','#94502d','#465aac','#a14266'];
  window.LOGOS = Object.fromEntries(Object.entries(labels).map(([name,label],i) => {
    const color=palette[i % palette.length];
    const svg='<svg viewBox="0 0 32 32" width="100%" height="100%" aria-hidden="true">'+
      '<defs><linearGradient id="badge-'+name+'" x2="1" y2="1"><stop stop-color="'+color+'"/>'+
      '<stop offset="1" stop-color="#252941"/></linearGradient></defs>'+
      '<rect width="32" height="32" rx="10" fill="url(#badge-'+name+')"/>'+
      '<text x="16" y="21" fill="white" text-anchor="middle" font-family="system-ui" font-size="13" font-weight="700">'+label+'</text></svg>';
    return [name,svg];
  }));
})();
