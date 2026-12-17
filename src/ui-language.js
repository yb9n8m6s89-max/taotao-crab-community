'use strict';
const english=require('./renderer/i18n/en');
function text(key,language='zh',params={}){
  const template=language==='en'&&Object.hasOwn(english,key)?english[key]:key;
  return template.replace(/\{(\w+)\}/g,(match,name)=>Object.hasOwn(params,name)?String(params[name]):match);
}
function localizeMenu(template,language){
  for(const item of template){
    if(typeof item.label==='string')item.label=text(item.label,language);
    if(Array.isArray(item.submenu))localizeMenu(item.submenu,language);
  }
  return template;
}
module.exports={text,localizeMenu};
