'use strict';
// The extracted-function tests use object nodes rather than a browser DOM.
const read=value=>{while(typeof value==='function')value=value();return value??'';};
function withUiText(context){
  context.cfg??=()=>({language:'zh'});
  context.tr=(key,params={})=>String(read(key)).replace(/\{(\w+)\}/g,(match,name)=>Object.hasOwn(params,name)?String(params[name]):match);
  context.bindUI=(node,property,value)=>node[property]=read(value);
  context.document??={};context.document.documentElement??={lang:'zh-CN'};
  context.document.querySelector??=()=>null;
  if(context.h){const create=context.h;context.h=(tag,attrs,...children)=>{
    const values={...attrs};for(const key of ['text','title','placeholder','aria-label','alt'])if(typeof values[key]==='function')values[key]=read(values[key]);
    return create(tag,values,...children.map(read));
  };}
  if(context.toast){const toast=context.toast;context.toast=value=>toast(read(value));}
  if(context.window?.api?.remoteOut)withRemoteOut(context);
  return context;
}
// Extracted renderer tests must retain the real clone-safe publication boundary.
function withRemoteOut(context){
  const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/renderer/app.js'),'utf8');
  const start=source.indexOf('  const remoteSafe = '),end=source.indexOf('  const listen = ',start);
  if(start<0||end<start)throw Error('Renderer remote publication boundary missing');
  context.readUI??=read;
  require('node:vm').runInNewContext(source.slice(start,end)+';this.remoteOut=remoteOut;',context);
  return context;
}
module.exports={withUiText,withRemoteOut,readUiText:read};
