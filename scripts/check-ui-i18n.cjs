'use strict';
const fs=require('node:fs'),path=require('node:path'),acorn=require('acorn');
const root=path.resolve(__dirname,'..');
const english=require('../src/renderer/i18n/en');
const exemptions=require('./ui-i18n-exemptions.json');
const chinese=/[\u3400-\u9fff]/u;
// Third-party libraries contain their own messages; first-party vendor copies are scanned.
const thirdParty=new Set(['marked.umd.js','highlight.min.js','purify.min.js']);
function literals(source,file){
  const found=[];
  const add=(text,line)=>{if(chinese.test(text))found.push({file,line,text});};
  if(file.endsWith('.html')){
    const html=source.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'');
    for(const match of html.matchAll(/>([^<>]+)<|(?:title|placeholder|aria-label|alt|content)="([^"]+)"/g))add((match[1]||match[2]).trim(),0);
  }else{
    const ast=acorn.parse(source,{ecmaVersion:'latest',locations:true});
    (function walk(node){
      if(node.type==='Literal'&&typeof node.value==='string'&&!node.regex)add(node.value,node.loc.start.line);
      if(node.type==='TemplateLiteral')add(node.quasis.map((q,i)=>q.value.cooked+(i<node.expressions.length?'{'+i+'}':'')).join(''),node.loc.start.line);
      for(const value of Object.values(node))for(const child of Array.isArray(value)?value:[value])if(child?.type)walk(child);
    })(ast);
  }
  return found;
}
function inspectSource(source,file,seen=new Set()){
  return literals(source,file).filter(item=>{
    seen.add(file+'\0'+item.text);
    return !Object.hasOwn(english,item.text)&&!exemptions.some(e=>e.file===file&&e.text===item.text&&e.reason?.trim());
  });
}
function check(directory=root){
  const seen=new Set(),issues=[];
  for(const base of ['src/renderer','remote/web'])for(const name of fs.readdirSync(path.join(directory,base),{recursive:true})){
    if(!/\.(js|html)$/.test(name)||name.startsWith('i18n/')||thirdParty.has(path.basename(name)))continue;
    const file=base+'/'+name;issues.push(...inspectSource(fs.readFileSync(path.join(directory,file),'utf8'),file,seen));
  }
  const unique=new Set();
  for(const item of exemptions){
    const id=item.file+'\0'+item.text;
    if(!item.reason?.trim()||unique.has(id)||!seen.has(id))issues.push({...item,error:'Empty reason, duplicate or stale exemption'});
    unique.add(id);
  }
  return issues;
}
module.exports={check,inspectSource,literals};
if(require.main===module){const issues=check();for(const item of issues)console.error(`${item.file}:${item.line||0} ${item.error||'Missing translation'}: ${JSON.stringify(item.text)}`);console.log(`Interface copy scan: ${issues.length} issues`);process.exitCode=issues.length?1:0;}
