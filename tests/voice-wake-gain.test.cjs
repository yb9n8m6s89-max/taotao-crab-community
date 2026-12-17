'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBoundedGain}=require('../scripts/voice-wake-worker.cjs');
function run(input,cuts=[input.length]){const out=[],refs=[],gain=createBoundedGain(samples=>{out.push(...samples);refs.push(samples);});for(let at=0,i=0;at<input.length;i++){const n=Math.min(input.length-at,cuts[i%cuts.length]);gain.accept(input.subarray(at,at+n));at+=n;}gain.stop();return {out,refs};}
test('fixed 1600-sample gain windows only raise eligible weak input with a sixteen-fold ceiling',()=>{
 const a=run(new Float32Array(1600).fill(.015));assert.ok(a.out.every(x=>Math.abs(x-.06)<1e-7));assert.equal(a.refs[0].byteLength,6400);assert.ok(a.refs[0].every(x=>x===0));
 const b=run(new Float32Array(1600).fill(.002));assert.ok(b.out.every(x=>Math.abs(x-.032)<1e-7));
});
test('silence, below-floor noise and strong input are not amplified or attenuated',()=>{
 for(const level of [0,.0005,.12,-.25]){const input=new Float32Array(1600).fill(level);assert.deepEqual(run(input).out,Array.from(input));}
});
test('peak protection never boosts past .95 and finite headroom remains clipped without lowering its whole window',()=>{
 const input=new Float32Array(1600);input[0]=.5;const out=run(input).out;assert.ok(Math.abs(out[0]-.95)<1e-7);assert.ok(out.slice(1).every(x=>x===0));
 input[0]=2;input[1]=-2;input[2]=.25;const high=run(input).out;assert.deepEqual(high.slice(0,3),[1,-1,.25]);
});
test('arbitrary sample boundaries produce the exact same fixed-window result and reuse only one PCM window',()=>{
 const input=Float32Array.from({length:1600*11},(_,i)=>Math.sin(i*.07)*(.002+(Math.floor(i/1600)%4)*.02)),whole=run(input),split=run(input,[1,1598,17,2001,3,641]);assert.deepEqual(split.out,whole.out);assert.equal(new Set(split.refs).size,1);assert.ok(split.refs.every(a=>a.byteLength===6400&&a.every(x=>x===0)));
});
test('a partial window is never emitted and stop zeros it and rejects all late audio',()=>{
 let ref,calls=0;const gain=createBoundedGain(a=>{ref=a;calls++;});gain.accept(new Float32Array(1600));gain.accept(new Float32Array(1599).fill(.02));assert.equal(calls,1);assert.ok(ref.some(x=>x!==0));gain.stop();assert.ok(ref.every(x=>x===0));assert.equal(gain.accept(new Float32Array(1600).fill(.02)),false);assert.equal(calls,1);
});
test('a matching callback zeros the active window and drops the remaining same-call samples',()=>{
 let ref,calls=0;const gain=createBoundedGain(a=>{ref=a;calls++;return true;});assert.equal(gain.accept(new Float32Array(4800).fill(.02)),true);assert.equal(calls,1);assert.ok(ref.every(x=>x===0));assert.equal(gain.accept(new Float32Array(1600)),false);
});
test('nonfinite input and callback failures clear buffered PCM and cannot leave a live processor',()=>{
 for(const value of [NaN,Infinity,-Infinity]){let ref,calls=0;const gain=createBoundedGain(a=>{ref=a;calls++;});gain.accept(new Float32Array(1600));gain.accept(new Float32Array(100).fill(.02));const invalid=new Float32Array(3200).fill(.02);invalid[3199]=value;assert.throws(()=>gain.accept(invalid),e=>e.code==='VOICE_WAKE_FAILED');assert.equal(calls,1);assert.ok(ref.every(x=>x===0));assert.equal(gain.accept(new Float32Array(1600)),false);}
 let ref;const gain=createBoundedGain(a=>{ref=a;throw Error('callback');});assert.throws(()=>gain.accept(new Float32Array(1600).fill(.02)),/callback/);assert.ok(ref.every(x=>x===0));assert.equal(gain.accept(new Float32Array(1600)),false);
});
test('one large impulse cannot influence the gain applied to the following window',()=>{
 const input=new Float32Array(3200).fill(.015);input[800]=4.2;const out=run(input).out,isolated=run(input.subarray(1600)).out;assert.deepEqual(out.slice(1600),isolated);assert.ok(isolated.every(x=>Math.abs(x-.06)<1e-7));
});
