'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Media=require('../src/renderer/voice-media');
function fixture(){
  const contexts=[],sources=[];let gesture=false,decode;
  class Context{
    constructor(){this.state='suspended';this.destination={};contexts.push(this);}
    resume(){if(gesture)this.state='running';return Promise.resolve();}
    close(){this.state='closed';return Promise.resolve();}
    createBuffer(){return {getChannelData:()=>new Float32Array(1)};}
    createBufferSource(){const source={connect(){},disconnect(){},start(){sources.push(this);},stop(){this.onended?.();},buffer:null,onended:null};return source;}
    createGain(){return {gain:{value:1},connect(){},disconnect(){}};}
    createAnalyser(){return {fftSize:1024,frequencyBinCount:512,connect(){},disconnect(){},getFloatTimeDomainData(a){a.fill(0);},getFloatFrequencyData(a){a.fill(-Infinity);}};}
    decodeAudioData(){return decode?decode:new Promise(resolve=>resolve({duration:.1,numberOfChannels:1,getChannelData:()=>new Float32Array(10)}));}
  }
  const media=Media.create({webAudioPlayback:true,AudioContext:Context,Audio:()=>{throw Error('HTML audio forbidden');},requestAnimationFrame:()=>0,cancelAnimationFrame(){}});
  return {media,contexts,sources,gesture:fn=>{gesture=true;const result=fn();gesture=false;return result;},blockDecode:()=>{let resolve;decode=new Promise(r=>resolve=r);return resolve;},tick:()=>new Promise(r=>setImmediate(r))};
}
test('phone Web Audio unlock is synchronous in the gesture and survives sequential replies',async()=>{
  const h=fixture();await h.gesture(()=>h.media.unlock());assert.equal(h.contexts.length,1);assert.equal(h.contexts[0].state,'running');
  for(let i=0;i<2;i++){let started=0;const playing=h.media.play({bytes:Uint8Array.from([1,2,3]),mime:'audio/mpeg',onStart:()=>started++});await h.tick();assert.equal(started,1);h.sources.at(-1).onended();await playing;assert.equal(h.contexts[0].state,'running');}
  assert.equal(h.contexts.length,1);assert.equal(h.media.supportsStream(),false);h.media.dispose();assert.equal(h.contexts[0].state,'closed');
});
test('phone playback reports a suspended context without hanging or starting another output',async()=>{
  const h=fixture();await assert.rejects(h.media.play({bytes:Uint8Array.from([1,2,3]),mime:'audio/mpeg'}),{code:'VOICE_PLAYBACK_LOCKED'});assert.equal(h.sources.length,0);h.media.dispose();
});
test('cancel during phone decode prevents a late source from starting',async()=>{
  const h=fixture();await h.gesture(()=>h.media.unlock());const resolve=h.blockDecode(),count=h.sources.length;
  const pending=h.media.play({bytes:Uint8Array.from([1,2,3]),mime:'audio/mpeg'}),rejected=assert.rejects(pending,{code:'VOICE_MEDIA_CANCELLED'});await h.tick();h.media.stopPlayback();resolve({duration:.1,numberOfChannels:1,getChannelData:()=>new Float32Array(10)});await rejected;await h.tick();assert.equal(h.sources.length,count);h.media.dispose();
});
