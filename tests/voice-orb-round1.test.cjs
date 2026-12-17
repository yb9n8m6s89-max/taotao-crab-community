'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function fixture(width=300){
  const frames=new Map(),draws=[],gradients=[],gradientArgs=[];let clock=0,id=0;
  const gradient=(...args)=>{gradientArgs.push(args);const stops=[];gradients.push(stops);return {addColorStop:(at,color)=>stops.push([at,color])};};
  const ctx=new Proxy({createRadialGradient:gradient,createLinearGradient:gradient,createConicGradient:gradient},{get:(o,k)=>k in o?o[k]:(...args)=>draws.push([k,...args])});
  const canvas={width:0,height:0,getContext:type=>{assert.equal(type,'2d');return ctx;},getBoundingClientRect:()=>({width})};
  const env={window:{},document:{hidden:false},devicePixelRatio:2,matchMedia:()=>({matches:false}),performance:{now:()=>clock},requestAnimationFrame:fn=>{frames.set(++id,fn);return id;},cancelAnimationFrame:i=>frames.delete(i),Float32Array,Math,Array,Object,Number};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/renderer/voice-orb.js'),'utf8'),env);
  const orb=env.window.VoiceOrb.create(canvas);
  return {orb,frames,draws,gradients,gradientArgs,canvas,env,tick(ms=40){clock+=ms;const run=[...frames.values()];frames.clear();for(const fn of run)fn(clock);}};
}
test('approved liquid orb does not schedule invisible work and releases its loop',()=>{
  const h=fixture();assert.equal(h.frames.size,0);h.orb.set({visible:true});assert.equal(h.frames.size,1);h.tick();assert.equal(h.canvas.width,600);assert.ok(h.draws.length>0);
  h.orb.set({visible:false});assert.equal(h.frames.size,0);const n=h.draws.length;h.tick();assert.equal(h.draws.length,n);
  h.orb.set({visible:true});h.orb.dispose();assert.equal(h.frames.size,0);h.orb.set({visible:true});assert.equal(h.frames.size,0);
});
test('four states draw distinct palettes with finite geometry and real signal inputs',()=>{
  const palettes=[];
  for(const phase of ['idle','listening','thinking','speaking']){
    const h=fixture();h.orb.set({visible:true,phase,level:.09,bins:[.1,.3,.8,.6],hud:true});for(let i=0;i<25;i++)h.tick();
    const last=h.gradients.slice(-8).map(v=>JSON.stringify(v)).join('');palettes.push(last);
    for(const call of h.draws)for(const v of call.slice(1))if(typeof v==='number')assert.ok(Number.isFinite(v));
    h.orb.dispose();
  }
  assert.equal(new Set(palettes).size,4);
});
test('reduced motion and mini mode retain drawing, hidden surface stops it',()=>{
  const h=fixture();h.orb.set({visible:true,collapsed:true,reducedMotion:true,phase:'speaking',level:Infinity,bins:[NaN,-1,100]});h.tick(200);assert.ok(h.draws.length>0);
  h.orb.set({visible:false});assert.equal(h.frames.size,0);h.orb.dispose();
});
test('compact floating orb has a 140–160 CSS pixel core and tighter rings inside its canvas',()=>{
  const h=fixture(220);h.orb.set({visible:true,compact:true,reducedMotion:true});h.tick(200);
  const diameter=h.gradientArgs[0][2]/.55*2;assert.ok(diameter>=140&&diameter<=160,diameter);
  const rings=h.draws.filter(c=>c[0]==='arc'&&c[1]===0&&c[2]===0&&c[3]>diameter/2);
  assert.equal(rings.length,3);assert.ok(rings.every(c=>c[3]<90));h.orb.dispose();
});
