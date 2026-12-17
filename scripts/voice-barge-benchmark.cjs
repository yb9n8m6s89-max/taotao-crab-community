'use strict';
// Fixed public speech replay; no microphone, playback, network or user recording.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function benchmark({corpus,barge=require('../src/renderer/voice-barge')}={}){
  const manifest=JSON.parse(fs.readFileSync(path.join(corpus,'manifest.json'),'utf8'));
  const wanted=['Tingting','Meijia'],rows=[];
  for(const voice of wanted){
    const c=manifest.cases.find(c=>c.voice===voice&&c.label==='long-positive'&&c.condition==='normal/lead0.3');
    if(!c)throw Error('fixed public voice missing: '+voice);
    const raw=fs.readFileSync(path.join(corpus,c.file)),sha=crypto.createHash('sha256').update(raw).digest('hex');
    if(sha!==c.sha256)throw Error('public audio hash changed');
    const samples=Float32Array.from({length:raw.length/4},(_,i)=>raw.readFloatLE(i*4));
    // Drop only the manifest's declared leading silence, then loop real speech for echo.
    const speech=samples.slice(Math.round(c.onsetSec*16000));
    const rms=Math.sqrt(speech.reduce((n,x)=>n+x*x,0)/speech.length);
    for(const echoRms of [.003,.008])for(const humanRms of [0,.025,.05,.1]){
      const positive=humanRms>0,events=[];let time=0,oldStart=null,oldHit=false;
      const detector=barge.create({now:()=>time,onAction:(type)=>events.push({type,time})});detector.start();
      for(time=0;time<6500;time+=20){
        const input=new Float32Array(1024);let playSquares=0;
        for(let i=0;i<1024;i++){
          const n=Math.round(time*16)+i,played=speech[n%speech.length]/rms*.12;
          const human=n>=19200&&n<19200+speech.length?speech[n-19200]/rms*humanRms:0;
          input[i]=speech[(n+3200)%speech.length]/rms*echoRms+human;playSquares+=played*played;
        }
        const features=barge.features(input,16000),played=Math.sqrt(playSquares/1024);
        // Legacy requirement compared unrelated playback and mic levels for 300ms.
        if(features.rms>Math.max(.035,played*1.6)){oldStart??=time;if(time-oldStart>=300)oldHit=true;}else oldStart=null;
        detector.observe({...features,t:time});
      }
      rows.push({voice,sha256:sha,echoRms,humanRms,positive,oldHit,newHit:events.some(e=>e.type==='interrupt'),events});
    }
  }
  const pos=rows.filter(r=>r.positive),neg=rows.filter(r=>!r.positive);
  return {fixture:'public TTS PCM, deterministic delayed residual echo; not an acoustic room simulation',rows,counts:{positive:pos.length,oldHits:pos.filter(r=>r.oldHit).length,newHits:pos.filter(r=>r.newHit).length,negative:neg.length,oldFalse:neg.filter(r=>r.oldHit).length,newFalse:neg.filter(r=>r.newHit).length}};
}
if(require.main===module){const corpus=process.argv[2];if(!corpus||!path.isAbsolute(corpus))throw Error('provide frozen public corpus absolute path');console.log(JSON.stringify(benchmark({corpus}),null,2));}
module.exports={benchmark};
