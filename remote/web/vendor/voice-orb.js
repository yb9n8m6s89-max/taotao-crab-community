/* Canvas2D liquid glass orb, adapted from the approved design/orb-prototype.html.
 * Only actual input/output levels drive the waveform. No demo timers or microphone ownership. */
(() => {
'use strict';
const TAU=Math.PI*2;
const hex=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));
const mix=(a,b,k)=>a.map((v,i)=>v+(b[i]-v)*k);
const rgba=(c,a)=>`rgba(${c[0]|0},${c[1]|0},${c[2]|0},${Math.max(0,Math.min(1,a)).toFixed(3)})`;
const clamp=v=>Math.max(0,Math.min(1,v));
const PALETTES={
  idle:{deep:'#070b26',base:'#16246a',glow:'#4a62ff',blobs:['#3b6cff','#7c5cff','#00b8ff','#4f46e5']},
  listening:{deep:'#021a22',base:'#05505e',glow:'#00d9ff',blobs:['#00e5ff','#00ffb2','#38bdf8','#22d3ee']},
  thinking:{deep:'#14072a',base:'#3a1870',glow:'#a855f7',blobs:['#a855f7','#ec4899','#6366f1','#c084fc']},
  speaking:{deep:'#240c04',base:'#6e2a10',glow:'#ff7a45',blobs:['#ff8a3d','#ff4d8d','#ffd166','#ff6b4a']},
};
const toRGB=p=>({deep:hex(p.deep),base:hex(p.base),glow:hex(p.glow),blobs:p.blobs.map(hex)});
const RGB=Object.fromEntries(Object.entries(PALETTES).map(([k,v])=>[k,toRGB(v)]));
const mixPal=(a,b,k)=>({deep:mix(a.deep,b.deep,k),base:mix(a.base,b.base,k),glow:mix(a.glow,b.glow,k),blobs:a.blobs.map((c,i)=>mix(c,b.blobs[i],k))});

function create(canvas,{halo}={}) {
  const ctx=canvas.getContext('2d'),motion=matchMedia('(prefers-reduced-motion: reduce)');
  const S={phase:'idle',from:RGB.idle,to:RGB.idle,palK:1,pal:RGB.idle,level:0,target:0,burst:0,bars:0,think:0,speed:0,spectrum:new Float32Array(64),ripples:[],hud:true};
  let state={phase:'idle',visible:false,collapsed:false,level:0,spectrum:0,bins:[],reducedMotion:false},raf=0,last=0,disposed=false,reduced=false;
  if(halo)halo.hidden=true;
  const clean=v=>Number.isFinite(v)?clamp(v):0;
  const phaseFor=p=>p==='listening'?'listening':p==='speaking'?'speaking':['thinking','transcribing'].includes(p)?'thinking':'idle';
  function setPhase(p){if(p===S.phase)return;if(S.phase==='idle'&&p==='listening')pulse();S.from=S.pal;S.to=RGB[p];S.palK=0;S.phase=p;}
function draw(ctx,W,t,mini){
  ctx.clearRect(0,0,W,W);
  const compact=state.compact===true&&!mini;
  const c=W/2,R=W*(mini||compact?.34:.25),L=S.level,P=S.pal,m=reduced?.35:1;
  const breath=Math.sin(t*1.3)*.02*(S.phase==='idle'?1:.4)*m;
  const r=Math.min(R*(1+.13*L*m+breath+S.burst*.16),compact?W*.37:W*.49);

  // 外圈光晕
  let g=ctx.createRadialGradient(c,c,r*.55,c,c,Math.min(r*(mini?1.45:2.05),W*.495)); // 光晕不能超出画布，否则会看到方形边
  g.addColorStop(0,rgba(P.glow,.32+.38*L+.35*S.burst));g.addColorStop(.5,rgba(P.glow,.10+.12*L));g.addColorStop(1,rgba(P.glow,0));
  ctx.fillStyle=g;ctx.fillRect(0,0,W,W);

  if(!mini){
    // 波纹（在听、刚唤醒）
    for(const rp of S.ripples){if(rp.age<0)continue;ctx.beginPath();ctx.arc(c,c,r*(1.02+.75*rp.age),0,TAU);
      ctx.strokeStyle=rgba(P.glow,.5*(1-rp.age));ctx.lineWidth=1.6*(1-rp.age)+.4;ctx.stroke();}
    // 贾维斯环
    if(S.hud){
      ctx.save();ctx.translate(c,c);ctx.lineCap='round';
      ctx.rotate(t*.35*m);ctx.strokeStyle=rgba(P.glow,.38);ctx.lineWidth=1.4;
      for(let i=0;i<3;i++){ctx.beginPath();ctx.arc(0,0,r*(compact?1.12:1.36),i*TAU/3,i*TAU/3+TAU/5);ctx.stroke();}
      ctx.rotate(-t*.55*m);ctx.strokeStyle=rgba(P.glow,.2);ctx.lineWidth=1;
      for(let i=0;i<90;i++){const a=i/90*TAU,long=i%15===0,r1=r*(compact?1.24:1.5),r2=r1+(compact?(long?4:2):(long?7:3));
        ctx.beginPath();ctx.moveTo(Math.cos(a)*r1,Math.sin(a)*r1);ctx.lineTo(Math.cos(a)*r2,Math.sin(a)*r2);ctx.stroke();}
      ctx.restore();
    }
    // 在想：一道转动的流光
    if(S.think>.01&&ctx.createConicGradient){
      const cg=ctx.createConicGradient(t*2.4*m,c,c);
      cg.addColorStop(0,rgba(P.glow,0));cg.addColorStop(.72,rgba(P.glow,0));cg.addColorStop(.97,rgba(P.blobs[1],.95*S.think));cg.addColorStop(1,rgba(P.glow,0));
      ctx.beginPath();ctx.arc(c,c,r*1.2,0,TAU);ctx.strokeStyle=cg;ctx.lineWidth=2.6;ctx.stroke();
    }
    // 在说：外圈声波条
    if(S.bars>.01){
      ctx.save();ctx.lineCap='round';
      for(let i=0;i<64;i++){
        const a=i/64*TAU-Math.PI/2+t*.12*m,v=S.spectrum[i],len=r*(.03+.3*v)*S.bars,r1=r*1.1;
        ctx.beginPath();ctx.moveTo(c+Math.cos(a)*r1,c+Math.sin(a)*r1);ctx.lineTo(c+Math.cos(a)*(r1+len),c+Math.sin(a)*(r1+len));
        ctx.strokeStyle=rgba(mix(P.blobs[0],P.blobs[2],(Math.sin(i/64*TAU)+1)/2),.8*S.bars);ctx.lineWidth=2.2;ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 球体轮廓：随音量起伏的液态边缘
  const N=128,amp=(.008+.06*L+.015*S.think)*m,pts=[];
  for(let i=0;i<N;i++){const th=i/N*TAU;
    const d=1+amp*(Math.sin(3*th+t*1.7)*.5+Math.sin(5*th-t*2.3)*.32+Math.sin(8*th+t*3.4)*.18*(.4+L));
    pts.push([c+Math.cos(th)*r*d,c+Math.sin(th)*r*d]);}
  const trace=()=>{ctx.beginPath();ctx.moveTo((pts[N-1][0]+pts[0][0])/2,(pts[N-1][1]+pts[0][1])/2);for(let i=0;i<N;i++){const p=pts[i],q=pts[(i+1)%N];ctx.quadraticCurveTo(p[0],p[1],(p[0]+q[0])/2,(p[1]+q[1])/2);}ctx.closePath();};
  ctx.save();trace();
  g=ctx.createRadialGradient(c-r*.25,c-r*.3,r*.1,c,c,r*1.05);g.addColorStop(0,rgba(P.base,1));g.addColorStop(1,rgba(P.deep,1));
  ctx.fillStyle=g;ctx.fill();ctx.clip();

  // 球里流动的色块
  ctx.globalCompositeOperation='lighter';
  const sp=(.22+S.speed*.9)*m;
  for(let k=0;k<4;k++){
    const a=t*sp*(.8+.25*k)*(k%2?-1:1)+k*1.7,orbit=r*(.34+.14*Math.sin(t*.6+k*2.1));
    const bx=c+Math.cos(a)*orbit,by=c+Math.sin(a*1.25)*orbit*.85,br=r*(.72+.18*L+.06*Math.sin(t+k));
    const bg=ctx.createRadialGradient(bx,by,0,bx,by,br);
    bg.addColorStop(0,rgba(P.blobs[k],.62+.3*L));bg.addColorStop(.55,rgba(P.blobs[k],.22));bg.addColorStop(1,rgba(P.blobs[k],0));
    ctx.fillStyle=bg;ctx.fillRect(c-r*1.2,c-r*1.2,r*2.4,r*2.4);
  }
  g=ctx.createRadialGradient(c,c,0,c,c,r*.62);g.addColorStop(0,rgba([255,255,255],.07+.38*L+.25*S.burst));g.addColorStop(1,rgba([255,255,255],0));
  ctx.fillStyle=g;ctx.fillRect(0,0,W,W);
  ctx.globalCompositeOperation='source-over';
  // 底部暗边，让球有体积
  g=ctx.createRadialGradient(c,c-r*.25,r*.55,c,c,r*1.08);g.addColorStop(0,'rgba(0,0,0,0)');g.addColorStop(1,'rgba(0,0,0,.42)');
  ctx.fillStyle=g;ctx.fillRect(0,0,W,W);
  ctx.restore();

  // 玻璃高光 + 边缘细光
  ctx.save();ctx.translate(c-r*.3,c-r*.44);ctx.scale(1,.6);
  g=ctx.createRadialGradient(0,0,0,0,0,r*.5);g.addColorStop(0,'rgba(255,255,255,.34)');g.addColorStop(1,'rgba(255,255,255,0)');
  ctx.fillStyle=g;ctx.beginPath();ctx.arc(0,0,r*.5,0,TAU);ctx.fill();ctx.restore();
  trace();g=ctx.createLinearGradient(0,c-r,0,c+r);g.addColorStop(0,'rgba(255,255,255,.42)');g.addColorStop(.5,'rgba(255,255,255,.05)');g.addColorStop(1,rgba(P.glow,.35));
  ctx.strokeStyle=g;ctx.lineWidth=1.1;ctx.stroke();
}


  function frame(ms){
    raf=0;if(disposed||!state.visible||!ctx)return;
    raf=requestAnimationFrame(frame);
    reduced=motion.matches||state.reducedMotion;
    const fps=document.hidden?2:reduced?8:state.collapsed?20:S.phase==='idle'?30:60;
    if(ms-last<1000/fps)return;
    const dt=Math.min(.1,Math.max(0,(ms-last)/1000));last=ms;const t=reduced?0:ms/1000;
    const width=Math.max(1,canvas.getBoundingClientRect().width||300),dpr=Math.min(2,devicePixelRatio||1),resolution=Math.round(width*dpr);
    if(canvas.width!==resolution||canvas.height!==resolution){canvas.width=canvas.height=resolution;ctx.setTransform(dpr,0,0,dpr,0,0);}
    S.palK=Math.min(1,S.palK+dt/.7);const e=S.palK<.5?2*S.palK*S.palK:1-Math.pow(-2*S.palK+2,2)/2;S.pal=mixPal(S.from,S.to,e);
    const prev=S.level;S.target=['listening','speaking'].includes(S.phase)?clean(state.level*5):0;
    S.level+=(S.target-S.level)*(S.target>S.level?.35:.12);
    const ease=(v,to,k)=>v+(to-v)*Math.min(1,dt*k);
    S.bars=ease(S.bars,S.phase==='speaking'?1:S.phase==='listening'?.3:0,4);
    S.think=ease(S.think,S.phase==='thinking'?1:0,5);
    S.speed=ease(S.speed,{idle:0,listening:.8,thinking:.55,speaking:1}[S.phase],3);
    S.burst*=Math.pow(.12,dt);
    if(!reduced&&S.phase==='listening'&&S.level-prev>.07&&S.ripples.length<4)S.ripples.push({age:0});
    for(const r of S.ripples)r.age+=dt/1.3;S.ripples=S.ripples.filter(r=>r.age<1);
    for(let i=0;i<64;i++){
      // Bin magnitudes come from the real analyser. A scalar fallback has no invented oscillation.
      const v=['listening','speaking'].includes(S.phase)?(state.bins.length?clean(state.bins[Math.min(state.bins.length-1,Math.floor(i*state.bins.length/64))]):S.level):0;
      S.spectrum[i]+=(v-S.spectrum[i])*.3;
    }
    draw(ctx,width,t,state.collapsed);
  }
  function set(next={}){
    if(disposed)return;
    state={...state,...next,level:next.level===undefined?state.level:clean(next.level),bins:next.bins===undefined?state.bins:Array.from(next.bins||[]).slice(0,128).map(clean)};
    S.hud=state.hud!==false;setPhase(phaseFor(state.phase));
    if(state.visible&&!raf){last=performance.now();raf=requestAnimationFrame(frame);}
    if(!state.visible){cancelAnimationFrame(raf);raf=0;S.level=0;S.spectrum.fill(0);}
  }
  function pulse(){if(!motion.matches&&!state.reducedMotion){S.burst=1;S.ripples.push({age:0},{age:-.18});}}
  return {set,pulse,dispose(){disposed=true;cancelAnimationFrame(raf);raf=0;S.spectrum.fill(0);if(ctx)ctx.clearRect(0,0,canvas.width,canvas.height);}};
}
window.VoiceOrb={create};
})();
