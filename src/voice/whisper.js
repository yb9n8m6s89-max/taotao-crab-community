'use strict';
const fs=require('node:fs');
const path=require('node:path');

const MAX_AUDIO_BYTES=10*1024*1024,MAX_RESULT_BYTES=1024*1024;
function error(message,code='VOICE_RECOGNITION_ERROR') {return Object.assign(new Error(message),{code});}
// Whisper 在安静或只有底噪时，常把训练字幕里的片尾字幕当成说话内容输出
// （如「字幕志愿者 李宗盛」「请不吝点赞订阅」）。这些整句去掉，当作没听到。
const HALLUCINATIONS=[/字幕志愿者[\s:：]*\S{0,8}/gu,/(?:本|中文)?字幕(?:由|提供|制作)[^。！!]{0,20}/gu,/请不吝点赞[^。！!]{0,20}/gu,/(?:点赞|订阅|转发|打赏)(?:支持)?(?:明镜与点点栏目|本频道|我的频道)[^。！!]{0,10}/gu,/明镜与点点栏目/gu,/优优独播剧场[^。！!]{0,40}/gu,/YoYo Television Series Exclusive/giu,/^(?:谢谢(?:大家)?(?:收看|观看)|感谢(?:收看|观看))[。！!]?$/u];
function dropHallucination(text){
  let out=text;for(const pattern of HALLUCINATIONS)out=out.replace(pattern,' ');
  out=out.replace(/\s+/gu,' ').trim();
  return /^[\p{P}\s]*$/u.test(out)?'':out;
}
function validateRecording(audio) {
  if(!(audio instanceof Uint8Array) || audio.byteLength<44 || audio.byteLength>MAX_AUDIO_BYTES) throw error('录音格式或大小无效');
  const b=Buffer.from(audio.buffer,audio.byteOffset,audio.byteLength);
  if(b.toString('ascii',0,4)!=='RIFF' || b.readUInt32LE(4)!==b.length-8 || b.toString('ascii',8,12)!=='WAVE') throw error('录音需要使用WAV格式');
  let fmt=false,samples=null,offset=12,chunks=0;
  while(offset<b.length) {
    if(++chunks>128 || offset+8>b.length) throw error('录音数据块无效');
    const type=b.toString('ascii',offset,offset+4),size=b.readUInt32LE(offset+4),start=offset+8,end=start+size;
    if(end>b.length) throw error('录音数据不完整');
    if(type==='fmt ') {
      if(fmt || size<16 || b.readUInt16LE(start)!==1 || b.readUInt16LE(start+2)!==1 || b.readUInt32LE(start+4)!==16000 ||
        b.readUInt32LE(start+8)!==32000 || b.readUInt16LE(start+12)!==2 || b.readUInt16LE(start+14)!==16) throw error('录音需要16kHz单声道PCM16格式');
      fmt=true;
    }
    if(type==='data') {if(samples!==null || size%2) throw error('录音数据块无效');samples=size/2;}
    offset=end+(size%2);
  }
  if(offset!==b.length || !fmt || samples===null || samples<1600 || samples>16000*300) throw error('录音长度需在0.1秒到5分钟之间');
  return {durationMs:samples/16,samples};
}
function createWhisper({directory,bin,download,run=(...args)=>require('./child-runner').runVoiceCommand(...args),timeoutMs=180000}) {
  if(!path.isAbsolute(directory || '') || !path.isAbsolute(bin || '') || !download?.inspect || !path.isAbsolute(download.modelPath || '')) throw error('本机识别配置无效');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  if(!fs.lstatSync(directory).isDirectory()) throw error('录音临时目录不能是链接');
  directory=fs.realpathSync(directory);fs.chmodSync(directory,0o700);
  const root=fs.statSync(directory);let busy=false;
  function checkDirectory() {const st=fs.lstatSync(directory);if(!st.isDirectory() || st.ino!==root.ino || st.dev!==root.dev) throw error('录音临时目录已变化');}
  async function transcribe({audio,signal}={}) {
    if(signal?.aborted) throw error('已取消识别','VOICE_CANCELLED');
    if(busy) throw error('已有一段录音正在转写，请稍候','VOICE_BUSY');
    validateRecording(audio);
    const recording=Buffer.from(audio); // Own the bytes before the first await.
    busy=true;let job,jobStat;
    function checkJob() {
      checkDirectory();const st=fs.lstatSync(job);
      if(!st.isDirectory() || !jobStat || st.dev!==jobStat.dev || st.ino!==jobStat.ino) throw error('录音临时目录已变化');
    }
    try {
      const model=await download.inspect();
      if(signal?.aborted) throw error('已取消识别','VOICE_CANCELLED');
      if(model.phase!=='ready') throw error('请先下载并校验本机识别模型','VOICE_MODEL_REQUIRED');
      checkDirectory();job=fs.mkdtempSync(path.join(directory,'whisper-'));jobStat=fs.lstatSync(job);fs.chmodSync(job,0o700);
      const input=path.join(job,'recording.wav'),output=path.join(job,'result'),resultFile=output+'.json';
      fs.writeFileSync(input,recording,{flag:'wx',mode:0o600});
      // The native CLI truncates this existing file, retaining its private permissions.
      fs.writeFileSync(resultFile,'',{flag:'wx',mode:0o600});
      await run(bin,['-m',download.modelPath,'-l','zh','-f',input,'-oj','-of',output,'-np','-t','4'],{signal,timeoutMs,maxOutputBytes:MAX_RESULT_BYTES});
      if(signal?.aborted) throw error('已取消识别','VOICE_CANCELLED');
      checkJob();
      const fd=fs.openSync(resultFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      try {
        const st=fs.fstatSync(fd);
        if(!st.isFile() || st.nlink!==1 || st.size>MAX_RESULT_BYTES) throw error('识别结果无效');
        const buffer=Buffer.alloc(st.size+1);let used=0,count;
        while(used<buffer.length && (count=fs.readSync(fd,buffer,used,buffer.length-used,null)))used+=count;
        if(used!==st.size) throw error('识别结果正在变化');
        const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,used)));
        // whisper.cpp v1.9.5 examples/cli/cli.cpp output_json: transcription[].text.
        if(!Array.isArray(result.transcription) || result.transcription.length>2000 || result.transcription.some(s=>typeof s?.text!=='string')) throw error('识别结果格式无效');
        const text=dropHallucination(result.transcription.map(s=>s.text).join('').trim());
        if(text.length>32768) throw error('识别文字过长');
        return text;
      } finally {fs.closeSync(fd);}
    } catch(e) {
      if(signal?.aborted || e.code==='VOICE_CANCELLED' || e.name==='AbortError') throw error('已取消识别','VOICE_CANCELLED');
      if(e.code==='VOICE_MODEL_REQUIRED') throw e;
      throw error(e.code==='VOICE_TIMEOUT'?'本机识别超时，请缩短录音重试':'本机识别失败，请检查模型和录音后重试');
    } finally {
      try {if(job){checkJob();fs.rmSync(job,{recursive:true,force:true});}}
      catch {throw error('录音临时文件清理失败，请检查缓存盘权限','VOICE_CLEANUP_FAILED');}
      finally {recording.fill(0);busy=false;}
    }
  }
  return {transcribe,get busy(){return busy;}};
}
module.exports={createWhisper,validateRecording,dropHallucination};
