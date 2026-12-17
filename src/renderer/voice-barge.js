(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.VoiceBarge=factory();
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  // 7.1 声音打断状态机：播放前 0.5 秒用麦克风回声测基线；之后语音频段能量持续约 300ms
  // 高于动态基线 → duck（音量减半）；语音段延续到 1 秒 → interrupt，段内静默超过 gap
  // 或段没有延续 → restore。duck 状态最多存在 confirmMs，之后必然 interrupt 或 restore。
  // 只用语音频段能量与时间/响度约束，不比较播放 RMS 与麦克风 RMS；短噪声与纯回声不触发。
  const DEFAULTS={baselineMs:500,duckMs:300,confirmMs:1000,gapMs:250,holdoffMs:600,ratio:2.5,absRms:0.01,absSpeech:0.018};
  const FFT_SIZE=1024,HANN_GAIN=0.5;
  function finite(value){return typeof value==='number'&&Number.isFinite(value);}
  // 与生产完全同口径的语音频段响度：对 250–3400Hz 频段内全部 FFT bin 的功率求和开方，
  // 再按窗函数相干增益归一到"频段幅值"。不是少量探频点的均值，也没有按 bin 数稀释。
  function bandSpectrum(frame){
    const N=FFT_SIZE,re=new Float64Array(N),im=new Float64Array(N);
    for(let i=0;i<N;i++)re[i]=(i<frame.length?frame[i]:0)*(0.5-0.5*Math.cos(2*Math.PI*i/N));
    for(let i=1,j=0;i<N;i++){let bit=N>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;
      if(i<j){const r=re[i];re[i]=re[j];re[j]=r;const m=im[i];im[i]=im[j];im[j]=m;}}
    for(let len=2;len<=N;len<<=1){
      const ang=-2*Math.PI/len,wr=Math.cos(ang),wi=Math.sin(ang),half=len>>1;
      for(let i=0;i<N;i+=len){
        let cr=1,ci=0;
        for(let k=0;k<half;k++){
          const a=i+k,b=a+half,vr=re[b]*cr-im[b]*ci,vi=re[b]*ci+im[b]*cr;
          re[b]=re[a]-vr;im[b]=im[a]-vi;re[a]+=vr;im[a]+=vi;
          const next=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=next;
        }
      }
    }
    return {re,im};
  }
  function features(samples,sampleRate=16000){
    // Test/regression path: identical formula to voice-media.speechFromBins, from real PCM.
    if(!(samples instanceof Float32Array)||!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000)throw new TypeError('samples must be Float32Array');
    if(!samples.length)return {rms:0,speech:0};
    const N=FFT_SIZE;let squares=0;
    const count=Math.min(samples.length,N);
    for(let i=0;i<count;i++){const value=samples[i];squares+=value*value;}
    const {re,im}=bandSpectrum(samples);
    const kmin=Math.max(1,Math.ceil(250*N/sampleRate)),kmax=Math.min(N/2-1,Math.floor(3400*N/sampleRate));
    let power=0;
    for(let k=kmin;k<=kmax;k++)power+=re[k]*re[k]+im[k]*im[k];
    const speech=Math.sqrt(power)*2/(HANN_GAIN*N);
    return {rms:Math.sqrt(squares/count),speech};
  }
  function create({now=rootNow,onAction=noop,config={}}={}){
    if(typeof now!=='function'||typeof onAction!=='function')throw new TypeError('now and onAction must be functions');
    const settings={...DEFAULTS,...config};
    for(const key of ['baselineMs','duckMs','confirmMs','gapMs','holdoffMs'])if(!Number.isSafeInteger(settings[key])||settings[key]<50||settings[key]>5000)throw new TypeError('config '+key+' out of range');
    if(settings.gapMs>=settings.duckMs)throw new TypeError('config gapMs must be shorter than duckMs');
    for(const key of ['ratio','absRms','absSpeech'])if(!finite(settings[key])||settings[key]<=0)throw new TypeError('config '+key+' out of range');
    let phase='idle',lastT=0,startedAt=0,baselineFrames=0,baselineRms=0,baselineSpeech=0,floorRms=0,floorSpeech=0;
    let segmentStart=null,lastActive=0,holdoffUntil=0;
    const emit=(action,info)=>{try{onAction(action,info);}catch{}};
    function startBaseline(t){
      // A new baseline also forgets the previous run's frame clock, so dt never mixes runs.
      phase='baseline';startedAt=t;lastT=0;baselineFrames=0;baselineRms=0;baselineSpeech=0;
      segmentStart=null;lastActive=0;holdoffUntil=0;
    }
    function isActive(rms,speech,t){
      const multiplier=t<holdoffUntil?settings.ratio*2:settings.ratio;
      // The measured floor only feeds the relative ratio; absolute minima gate the threshold
      // once (never multiplied), so a silent room cannot raise the bar to ratio×abs.
      return speech>=Math.max(floorSpeech*multiplier,settings.absSpeech)&&rms>=Math.max(floorRms*multiplier,settings.absRms);
    }
    function adaptFloor(rms,speech,active){
      // Track echo drift (volume ramps) mostly while no speech is suspected; a tiny rate
      // still applies during speech so a long confirmation can never poison the floor.
      const alpha=active?0.002:0.05;
      floorRms+=(rms-floorRms)*alpha;floorSpeech+=(speech-floorSpeech)*alpha;
      if(floorRms<0)floorRms=0;if(floorSpeech<0)floorSpeech=0;
    }
    function observe(frame){
      if(phase!=='baseline'&&phase!=='armed'&&phase!=='ducked')return;
      if(!frame||typeof frame!=='object')return;
      const rms=frame.rms,speech=frame.speech;
      if(!finite(rms)||!finite(speech)||rms<0||speech<0)return;
      const t=finite(frame.t)?frame.t:now();
      lastT=t;
      if(phase==='baseline'){
        baselineFrames++;baselineRms+=rms;baselineSpeech+=speech;
        if(t-startedAt>=settings.baselineMs){
          floorRms=baselineRms/baselineFrames;floorSpeech=baselineSpeech/baselineFrames;
          phase='armed';
        }
        return;
      }
      const active=isActive(rms,speech,t);
      adaptFloor(rms,speech,active);
      if(phase==='armed'){
        if(active){
          if(segmentStart===null)segmentStart=t;
          lastActive=t;
          if(t-segmentStart>=settings.duckMs){phase='ducked';emit('duck',{reason:'voice',rms,speech});}
        }else if(segmentStart!==null&&t-lastActive>settings.gapMs)segmentStart=null;
      }else if(phase==='ducked'){
        // The segment must reach confirmMs or die: a gap longer than gapMs restores, and the
        // span crossing confirmMs interrupts. Intermittent noise can never hold the duck forever.
        if(active){
          lastActive=t;
          if(t-segmentStart>=settings.confirmMs){phase='done';segmentStart=null;emit('interrupt',{reason:'voice',rms,speech});}
        }else if(t-lastActive>settings.gapMs){
          phase='armed';segmentStart=null;holdoffUntil=t+settings.holdoffMs;emit('restore',{reason:'voice'});
        }
      }
    }
    function interrupt(info={}){
      // A trusted keyword stops playback immediately at any active phase — including while
      // the echo baseline is still measuring (idle/done have nothing to stop).
      if(phase==='idle'||phase==='done')return false;
      phase='done';segmentStart=null;emit('interrupt',{reason:'keyword',word:typeof info.word==='string'?info.word:''});
      return true;
    }
    function noteVolumeChange(){
      // External volume steps change the echo level; re-measure the echo-only baseline.
      if(phase==='armed'||phase==='ducked')startBaseline(now());
    }
    function stop(){phase='idle';baselineFrames=0;baselineRms=0;baselineSpeech=0;floorRms=0;floorSpeech=0;segmentStart=null;lastActive=0;holdoffUntil=0;lastT=0;}
    return {start(){startBaseline(now());},observe,interrupt,noteVolumeChange,stop,
      getPhase:()=>phase};
  }
  function rootNow(){return typeof performance!=='undefined'?performance.now():Date.now();}
  function noop(){}
  return {create,features,DEFAULTS,FFT_SIZE};
});
