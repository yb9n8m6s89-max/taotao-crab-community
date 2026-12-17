'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../remote/web/sw.js'),'utf8');
function fixture(values=new Map()){
  const listeners={},notifications=[];
  const indexedDB={open(){const req={};queueMicrotask(()=>{const db={objectStoreNames:{contains:()=>true},close(){},transaction(){const tx={objectStore(){return {get(key){const read={};queueMicrotask(()=>{read.result=values.get(key);read.onsuccess?.();tx.oncomplete?.();});return read;},put(value,key){values.set(key,value);queueMicrotask(()=>tx.oncomplete?.());}};}};return tx;}};req.result=db;req.onsuccess?.();});return req;}};
  vm.runInNewContext(source,{indexedDB,URL,console,self:{addEventListener:(type,fn)=>listeners[type]=fn,registration:{scope:'https://fixture.invalid/tt/',showNotification:async(title,options)=>notifications.push({title,options})},clients:{claim:async()=>{}},skipWaiting(){}}});
  async function dispatch(type,data){let done;listeners[type]({data:type==='push'?{json:()=>data}:data,waitUntil:p=>done=p});await done;}
  return {values,notifications,dispatch};
}
test('D1 service worker persists only mute preference and silences future notifications after restart',async()=>{
  const first=fixture();await first.dispatch('message',{t:'notification_preferences',muted:true});assert.deepEqual([...first.values],[['muted',true]]);
  const restarted=fixture(first.values);await restarted.dispatch('push',{title:'任务完成',body:'内容不会持久保存'});assert.equal(restarted.notifications[0].options.silent,true);assert.deepEqual([...first.values],[['muted',true]]);
  await restarted.dispatch('message',{t:'notification_preferences',muted:false});await restarted.dispatch('push',{title:'第二次'});assert.equal(restarted.notifications.at(-1).options.silent,false);
});
