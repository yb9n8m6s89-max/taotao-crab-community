'use strict';
// TTS 回声防护：记录主进程观察到的可信朗读（成功 synthesize 的 spokenText 与
// 实际 WAV 时长），在打断来源或朗读刚结束时与最近朗读高度重合的动作 ASR 不执行。
// 有界队列、按到期清理；只存规范化短语，不存原文路径/参数。

const MAX_RECORDS=8,MIN_ECHO_CHARS=6;
// 18.6 + A6：短确认词（「确定」「好」）兜底——只有「开麦时朗读还没结束」
//（micOpenAt < endAt，播放与收音有重叠）才把刚念内容里的短确认词当回声；
// 正常确认流程本来就是念完「……确定吗？」后立刻开麦，念完以后再开的麦，
// 短确认词一律放行，绝不把真人说的「确定」吞掉。
const normalize=text=>String(text||'').toLowerCase().replace(/\s+/gu,'').replace(/[。！!？?，,、；;：:.]+$/u,'');

// Mac say在data前放约4KiB的FLLR；填充和尾块不能计入回声时长。
function wavSeconds(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.byteLength<44||String.fromCharCode(...bytes.subarray(0,4))!=='RIFF'||String.fromCharCode(...bytes.subarray(8,12))!=='WAVE')return null;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let byteRate=0,offset=12;
  for(let count=0;count<64&&offset+8<=bytes.byteLength;count++){
    const type=String.fromCharCode(...bytes.subarray(offset,offset+4)),size=view.getUint32(offset+4,true),start=offset+8;
    if(size>bytes.byteLength-start)return null;
    if(type==='fmt '){if(size<16)return null;byteRate=view.getUint32(start+8,true);}
    if(type==='data')return byteRate>0?size/byteRate:null;
    offset=start+size+(size%2);
  }
  return null;
}
function overlap(a,b){
  if(!a||!b)return 0;
  if(a.includes(b)||b.includes(a))return 1;
  const grams=s=>{const out=new Set();for(let i=0;i<s.length-1;i++)out.add(s.slice(i,i+2));return out;};
  const ga=grams(a),gb=grams(b);
  let shared=0;for(const g of ga)if(gb.has(g))shared++;
  return shared/Math.max(1,Math.min(ga.size,gb.size));
}
function createEchoGuard({now=Date.now}={}){
  const records=[]; // {text,until,endAt}
  // 朗读结束时刻记 起；echo 窗口=时长+6 秒缓冲，至少 8 秒，最多 45 秒。
  function noteSpoken({text,bytes,spokenText}={}){
    const value=normalize(spokenText||text);
    if(!value)return false;
    const seconds=wavSeconds(bytes);
    const estimate=Array.from(value).length/4; // 约 4 字/秒兜底
    const duration=Number.isFinite(seconds)&&seconds>0?seconds:estimate;
    const ms=Math.min(45000,Math.max(8000,Math.round(duration*1000)+6000));
    if(records.length>=MAX_RECORDS)records.shift();
    // 18.6：短朗读也记录（只用于短确认词比对，不参与长输入的 overlap 判断）。
    records.push({text:value,until:now()+ms,endAt:now()+Math.round(duration*1000)});
    return true;
  }
  function isEcho(text,{micOpenAt=0}={}){
    const value=normalize(text);
    if(!records.length)return false;
    const time=now();
    for(let i=records.length-1;i>=0;i--)if(records[i].until<=time)records.splice(i,1);
    if(!records.length)return false;
    // A6：少于 6 个字的输入——只在「麦克风在朗读还没结束时就已经打开」
    //（收音与播放重叠，录到的很可能是 TTS 尾音）才与刚念的内容做包含比对；
    // 念完以后才开的麦（micOpenAt >= endAt）一律放行。
    if(Array.from(value).length<MIN_ECHO_CHARS){
      const last=records[records.length-1];
      if(!micOpenAt||micOpenAt>=last.endAt)return false;
      return last.text.includes(value);
    }
    for(let i=records.length-1;i>=0;i--){
      const record=records[i];
      if(Array.from(record.text).length<MIN_ECHO_CHARS)continue; // 短记录不参与长输入比对
      if(overlap(record.text,value)>=0.7)return true;
    }
    return false;
  }
  function dispose(){records.length=0;}
  return {noteSpoken,isEcho,dispose,overlap};
}
module.exports={createEchoGuard,wavSeconds,overlap};
