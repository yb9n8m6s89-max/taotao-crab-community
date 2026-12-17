'use strict';
// 13A 覆盖检查（真扫描版）：用 Acorn 解析全部 src/**/*.js，静态发现
//   1) 所有 ipcMain.handle/.on 注册（含 handle/panelHandle/voiceCommandHandle/
//      route/wrap 等包装注册器、声明式 routes 表、循环展开的通道前缀），
//      解析不出来的注册构造直接判失败（fail closed）；
//   2) 所有菜单项（Menu.buildFromTemplate，含 role / 无 id 项，逐项枚举）；
//   3) 主界面静态按钮（src/renderer/*.html 的 button/input/select/textarea，
//      无 id 也给独立签名）；
//   4) 主界面全部动态入口（h/element/createElement 及其同文件包装、
//      listen/addEventListener 的激活事件、.onclick= 赋值），稳定签名 =
//      文件 + 最近命名函数 + 源码短哈希，不用行号，重复控件也能区分。
// 每一项必须映射到 src/app-actions/catalog.js 的真实动作，或在清单里写精确
// 禁止原因；不允许整文件/通配/前缀/「内部协议」豁免。新入口未登记即失败。
// 用法：node scripts/check-app-actions.cjs [--manifest scripts/app-action-coverage.json] [--dump]

const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
let acorn;try{acorn=require('acorn');}catch{console.error('覆盖检查需要 acorn 开发依赖');process.exit(2);}
const root=path.resolve(__dirname,'..');
const SRC=path.join(root,'src');

// ---------- 基础 ----------
const hash8=s=>crypto.createHash('sha256').update(s).digest('hex').slice(0,8);
const rel=file=>path.relative(root,file).split(path.sep).join('/');
function listSourceFiles(dir,out=[]){
  for(const name of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)){
    const full=path.join(dir,name.name);
    if(name.isDirectory())listSourceFiles(full,out);
    else if(/\.(js|html)$/.test(name.name))out.push(full);
  }
  return out;
}
function parseFile(file,source){
  let last;
  for(const opts of [{ecmaVersion:'latest',sourceType:'script',allowReturnOutsideFunction:true},
    {ecmaVersion:'latest',sourceType:'module',allowReturnOutsideFunction:true}]){
    try{return acorn.parse(source,opts);}catch(error){last=error;}
  }
  throw new Error('无法解析 '+rel(file)+'：'+last.message);
}
class Unresolvable extends Error{}
function childEntries(node){
  const out=[];
  for(const key of Object.keys(node)){
    if(key==='type'||key==='start'||key==='end'||key==='loc'||key==='range')continue;
    const value=node[key];
    if(Array.isArray(value)){for(const item of value)if(item&&typeof item==='object'&&typeof item.type==='string')out.push(item);}
    else if(value&&typeof value==='object'&&typeof value.type==='string')out.push(value);
  }
  return out;
}

// ---------- 作用域 ----------
function buildScopes(ast){
  const scopes=new Map(),parents=new Map();
  const newScope=parent=>({parent,bindings:new Map()});
  const bind=(scope,name,info)=>{if(name)scope.bindings.set(name,info);};
  function patternNames(pattern,cb){
    if(!pattern)return;
    if(pattern.type==='Identifier')cb(pattern.name);
    else if(pattern.type==='ObjectPattern')for(const p of pattern.properties)patternNames(p.type==='RestElement'?p.argument:p.value,cb);
    else if(pattern.type==='ArrayPattern')for(const el of pattern.elements)patternNames(el,cb);
    else if(pattern.type==='AssignmentPattern')patternNames(pattern.left,cb);
    else if(pattern.type==='RestElement')patternNames(pattern.argument,cb);
  }
  const rootScope=newScope(null);
  scopes.set(ast,rootScope);
  (function visit(node,parent,scope,fn){
    if(!node||typeof node!=='object'||typeof node.type!=='string')return;
    parents.set(node,parent);
    let cur=scope,curFn=fn;
    if(node.type==='FunctionDeclaration'||node.type==='FunctionExpression'||node.type==='ArrowFunctionExpression'){
      cur=newScope(scope);scopes.set(node,cur);curFn=node;
      if(node.type==='FunctionDeclaration'&&node.id)bind(scope,node.id.name,{kind:'func',node});
      if(node.type==='FunctionExpression'&&node.id)bind(cur,node.id.name,{kind:'func',node});
      for(const param of node.params)patternNames(param,name=>bind(cur,name,{kind:'param',fn:node}));
    }else if(node.type==='BlockStatement'||node.type==='CatchClause'||node.type==='ForOfStatement'||node.type==='ForInStatement'||node.type==='ForStatement'||node.type==='SwitchStatement'){
      cur=newScope(scope);scopes.set(node,cur);
      if(node.type==='CatchClause'&&node.param)patternNames(node.param,name=>bind(cur,name,{kind:'param',fn}));
    }else if(node.type==='ClassDeclaration'&&node.id){
      bind(scope,node.id.name,{kind:'class',node});
    }
    for(const child of childEntries(node))visit(child,node,cur,curFn);
    if(node.type==='VariableDeclarator'){
      if(node.id.type==='Identifier')bind(scope,node.id.name,{kind:'var',init:node.init,fn:curFn,declarator:node});
      else if(node.id.type==='ObjectPattern'){
        for(const prop of node.id.properties){
          if(prop.type!=='Property')continue;
          const key=prop.key.type==='Identifier'?prop.key.name:prop.key.type==='Literal'&&typeof prop.key.value==='string'?prop.key.value:null;
          if(key)bind(scope,key,{kind:'destructure',fn:curFn,key,declarator:node});
          patternNames(prop.value,name=>bind(scope,name,{kind:'destructure',fn:curFn,key,declarator:node}));
        }
      }else patternNames(node.id,name=>bind(scope,name,{kind:'var',init:null,fn:curFn}));
    }
  })(ast,null,rootScope,null);
  return {scopes,parents,rootScope:scopes.get(ast)};
}
function makeResolver(model){
  function scopeOf(node){
    let cur=node;
    while(cur){if(model.scopes.has(cur))return model.scopes.get(cur);cur=model.parents.get(cur);}
    return null;
  }
  function lookup(name,from){
    let scope=scopeOf(from);
    while(scope){const b=scope.bindings.get(name);if(b)return b;scope=scope.parent;}
    return null;
  }
  // 最近命名函数：函数声明名 / 赋值目标变量名 / 对象属性键。
  function ctxNameOf(node){
    let cur=model.parents.get(node);
    while(cur){
      if(cur.type==='FunctionDeclaration'&&cur.id)return cur.id.name;
      if(cur.type==='FunctionExpression'||cur.type==='ArrowFunctionExpression'){
        const p=model.parents.get(cur);
        if(p&&p.type==='VariableDeclarator'&&p.id.type==='Identifier')return p.id.name;
        if(p&&p.type==='Property'){
          if(p.key.type==='Identifier')return p.key.name;
          if(p.key.type==='Literal'&&typeof p.key.value==='string')return p.key.value;
        }
        if(p&&p.type==='MethodDefinition'&&p.key)return String(p.key.name||p.key.value||'');
      }
      cur=model.parents.get(cur);
    }
    return '';
  }
  return {lookup,ctxNameOf};
}

// ---------- 字符串集合求值 ----------
function makeEvaluator({resolver,loopBindings}){
  const unwrap=n=>{while(n&&(n.type==='ChainExpression'||n.type==='ParenthesizedExpression'))n=n.expression;return n;};
  function objectValueNode(node,depth=0){
    node=unwrap(node);
    if(depth>20)throw new Unresolvable('对象取值过深');
    if(node.type==='Identifier'){
      const b=resolver.lookup(node.name,node);
      if(!b)throw new Unresolvable('标识符无法解析：'+node.name);
      if(b.kind==='var'&&b.init)return objectValueNode(b.init,depth+1);
      throw new Unresolvable('标识符不是可解析常量：'+node.name);
    }
    if(node.type==='CallExpression'&&node.callee.type==='MemberExpression'&&node.callee.object.type==='Identifier'&&node.callee.object.name==='Object'&&node.callee.property.name==='freeze'){
      return objectValueNode(node.arguments[0],depth+1);
    }
    return node;
  }
  function objectPairs(node){
    const obj=objectValueNode(node);
    if(obj.type!=='ObjectExpression')throw new Unresolvable('不是对象字面量，无法枚举');
    const pairs=[];
    for(const prop of obj.properties){
      if(prop.type==='SpreadElement')throw new Unresolvable('对象展开无法静态枚举');
      if(prop.computed)throw new Unresolvable('计算属性键无法静态枚举');
      const key=prop.key.type==='Identifier'?prop.key.name:prop.key.type==='Literal'&&typeof prop.key.value==='string'?prop.key.value:null;
      if(!key)throw new Unresolvable('属性键类型不支持');
      pairs.push([key,prop.value]);
    }
    return pairs;
  }
  function objectProp(node,name){for(const [key,value] of objectPairs(node))if(key===name)return value;throw new Unresolvable('对象没有属性 '+name);}
  function cross(a,b){
    if(a.size*b.size>64)throw new Unresolvable('拼接组合过大');
    const out=new Set();
    for(const x of a)for(const y of b)out.add(x+y);
    return out;
  }
  function strings(node,depth=0){
    node=unwrap(node);
    if(depth>40)throw new Unresolvable('表达式过深');
    if(!node)throw new Unresolvable('空表达式');
    switch(node.type){
      case 'Literal':
        if(typeof node.value==='string')return new Set([node.value]);
        throw new Unresolvable('非字符串字面量');
      case 'TemplateLiteral':{
        let sets=[new Set([''])];
        node.quasis.forEach((quasi,i)=>{
          sets=sets.map(s=>new Set([...s].map(v=>v+quasi.value.cooked)));
          if(i<node.expressions.length){
            const values=[...strings(node.expressions[i],depth+1)];
            if(sets[0].size*values.length>64)throw new Unresolvable('模板取值组合过大');
            sets=sets.flatMap(s=>values.map(v=>new Set([...s].map(base=>base+v))));
          }
        });
        return new Set(sets.flatMap(s=>[...s]));
      }
      case 'BinaryExpression':
        if(node.operator!=='+')throw new Unresolvable('不支持运算符 '+node.operator);
        return cross(strings(node.left,depth+1),strings(node.right,depth+1));
      case 'ConditionalExpression':
        return new Set([...strings(node.consequent,depth+1),...strings(node.alternate,depth+1)]);
      case 'Identifier':{
        for(let i=loopBindings.length-1;i>=0;i--){
          if(loopBindings[i].has(node.name)){
            const bound=loopBindings[i].get(node.name);
            if(!bound)throw new Unresolvable('循环变量无法静态取值：'+node.name);
            return new Set(bound);
          }
        }
        const b=resolver.lookup(node.name,node);
        if(!b)throw new Unresolvable('标识符无法解析：'+node.name);
        if(b.kind==='var'&&b.init)return strings(b.init,depth+1);
        if(b.kind==='param')throw new Unresolvable('注册通道在调用点之外无法取值：'+node.name);
        throw new Unresolvable('标识符不是可枚举字符串：'+node.name);
      }
      case 'MemberExpression':{
        if(node.computed){
          const key=unwrap(node.property);
          if(key.type!=='Literal'||typeof key.value!=='string')throw new Unresolvable('动态成员访问');
          return strings(objectProp(node.object,key.value),depth+1);
        }
        if(node.property.type!=='Identifier')throw new Unresolvable('成员访问不支持');
        return strings(objectProp(node.object,node.property.name),depth+1);
      }
      default:throw new Unresolvable('不支持的表达式类型 '+node.type);
    }
  }
  const bindingName=pattern=>{
    if(pattern.type==='Identifier')return pattern.name;
    if(pattern.type==='AssignmentPattern'&&pattern.left.type==='Identifier')return pattern.left.name;
    throw new Unresolvable('循环变量模式不支持');
  };
  // for-of/for-in 循环变量绑定；返回 false 表示无法静态枚举（循环体保持关闭）。
  function bindLoop(node){
    const bindings=new Map();
    const right=unwrap(node.right),left=node.left;
    if(left.type!=='VariableDeclaration'&&left.type!=='Identifier')return false;
    const pattern=left.type==='VariableDeclaration'?left.declarations[0].id:left;
    let entriesKind=null,arrayNode=null;
    if(right.type==='CallExpression'&&right.callee.type==='MemberExpression'&&right.callee.object.type==='Identifier'&&right.callee.object.name==='Object'&&['entries','keys','values'].includes(right.callee.property.name)){
      entriesKind=right.callee.property.name;
    }else{
      try{
        const candidate=objectValueNode(right);
        if(candidate.type==='ArrayExpression')arrayNode=candidate;
        else if(candidate.type==='ObjectExpression')entriesKind='keys';
        else return false;
      }catch{return false;}
    }
    try{
      if(entriesKind){
        if(entriesKind==='values'){
          const values=[];
          let broken=false;
          for(const [,valueNode] of objectPairs(right.arguments[0])){
            try{values.push(...strings(valueNode));}catch{broken=true;}
          }
          bindings.set(bindingName(pattern),broken?null:values);
        }else{
          const keys=objectPairs(right.arguments[0]).map(([key])=>key);
          if(pattern.type==='ArrayPattern'){
            if(pattern.elements[0])bindings.set(bindingName(pattern.elements[0]),keys);
          }else bindings.set(bindingName(pattern),keys);
        }
      }else if(pattern.type==='ArrayPattern'){
        for(let i=0;i<pattern.elements.length;i++){
          const el=pattern.elements[i];if(!el)continue;
          const values=[];
          let broken=false;
          for(const item of arrayNode.elements){
            if(!item||item.type!=='ArrayExpression')return false;
            const src=item.elements[i];
            if(!src)continue; // 该元组没有这一位：绑定集合留空
            try{values.push(...strings(src));}catch{broken=true;}
          }
          bindings.set(bindingName(el),broken?null:values);
        }
      }else{
        const values=[];
        let broken=false;
        for(const item of arrayNode.elements){
          try{values.push(...strings(item));}catch{broken=true;}
        }
        bindings.set(bindingName(pattern),broken?null:values);
      }
    }catch{return false;}
    loopBindings.push(bindings);
    return true;
  }
  return {strings,objectValueNode,objectPairs,objectProp,bindLoop,unwrap};
}

// ---------- 注册器发现 ----------
// 注册器：把「自己的参数」直接或经其他注册器传给 ipcMain.handle/.on 通道位的
// 函数（main.js 的 handle/panelHandle、voiceCommandHandle、command/wake 的
// route、surface 的 wrap 等）。注册器的每个调用点都必须枚举通道。
// ipcMain 可能被 require 别名（const {ipcMain:lateIpc}=require('electron')）
// 或整体 electron 别名（const electron=require('electron'); electron.ipcMain.handle）。
function isIpcRegister(callee,f){
  if(!callee||callee.type!=='MemberExpression'||callee.computed||callee.property.type!=='Identifier'||!['handle','on'].includes(callee.property.name))return false;
  const obj=callee.object;
  if(obj.type==='Identifier')return f.ipcNames.has(obj.name);
  if(obj.type==='MemberExpression'&&!obj.computed&&obj.object.type==='Identifier'&&obj.property.type==='Identifier'&&obj.property.name==='ipcMain')return f.electronNames.has(obj.object.name);
  return false;
}
function paramIndexRef(expr,fn){
  // 表达式是否（仅）引用了 fn 的某一个参数；返回参数下标 / -2 多参 / null 无。
  if(!fn||!expr)return null;
  const names=new Map();
  fn.params.forEach((p,i)=>{
    (function collect(p){
      if(!p)return;
      if(p.type==='Identifier')names.set(p.name,i);
      else if(p.type==='ObjectPattern')for(const prop of p.properties)collect(prop.type==='RestElement'?prop.argument:prop.value);
      else if(p.type==='ArrayPattern')for(const el of p.elements)collect(el);
      else if(p.type==='AssignmentPattern')collect(p.left);
    })(p);
  });
  const found=new Set();
  (function scan(n){
    if(!n||typeof n!=='object')return;
    if(n.type==='Identifier'&&names.has(n.name))found.add(names.get(n.name));
    for(const child of childEntries(n))scan(child);
  })(expr);
  if(found.size===1)return [...found][0];
  if(found.size>1)return -2;
  return null;
}
function findRegistrars(f,aliases,funcMeta,propAliases){
  const {ast,model}=f;
  const registrars=new Map(); // FunctionNode -> {idx, channelExpr}
  const containingFn=new Map(); // CallExpression -> nearest FunctionNode
  (function index(node,fn){
    if(!node||typeof node!=='object'||typeof node.type!=='string')return;
    if(node.type==='FunctionDeclaration'||node.type==='FunctionExpression'||node.type==='ArrowFunctionExpression'){fn=node;containingFn.set(node,node);}
    if(node.type==='CallExpression')containingFn.set(node,fn);
    for(const child of childEntries(node))index(child,fn);
  })(ast,null);
  function knownRegistrar(callee,fromNode){
    // 标识符调用（handle(...)）与成员调用（deps.handle(...)）都解析到注册器。
    if(callee.type==='MemberExpression'){
      if(callee.computed||callee.object.type!=='Identifier'||callee.property.type!=='Identifier')return null;
      const ob=model.lookup(callee.object.name,fromNode);
      if(!ob||ob.kind!=='param'&&ob.kind!=='destructure')return null;
      const base=ob.kind==='param'?callee.object.name:ob.key;
      const value=followPropAlias(aliases,propAliases,ob.fn,base,callee.property.name);
      if(value&&value.kind==='registrar'&&funcMeta.has(value.fn))return funcMeta.get(value.fn);
      return null;
    }
    if(callee.type==='Identifier'&&f.boundIpc.has(callee.name))return {idx:0,bound:true};
    if(callee.type!=='Identifier')return null;
    const b=model.lookup(callee.name,fromNode);
    if(!b)return null;
    if(b.kind==='func'||b.kind==='var'){
      const node=b.kind==='func'?b.node:(b.init&&(b.init.type==='FunctionExpression'||b.init.type==='ArrowFunctionExpression')?b.init:null);
      if(node&&registrars.has(node))return registrars.get(node);
      return null;
    }
    // param（含解构而来的 handle）→ 别名解析；解析到 broken 视为不可判定。
    if((b.kind==='param'&&b.fn)||(b.kind==='destructure'&&b.fn)){
      const name=b.kind==='param'?callee.name:b.key;
      const alias=followAliasChain(aliases,b.fn,name);
      if(alias&&alias.kind==='registrar'&&funcMeta.has(alias.fn))return funcMeta.get(alias.fn);
    }
    return null;
  }
  let changed=true,rounds=0;
  while(changed&&rounds<20){
    changed=false;rounds++;
    for(const [call,fn] of containingFn){
      if(!fn||registrars.has(fn)||call.type!=='CallExpression')continue;
      const callee=call.callee;
      let channelIdx=null;
      if(isIpcRegister(callee,f))channelIdx=0;
      else if(callee.type==='Identifier'||callee.type==='MemberExpression'){
        const reg=knownRegistrar(callee,call);
        if(reg)channelIdx=reg.idx;
      }
      if(channelIdx===null)continue;
      // 注册器记录「通道构造表达式」：调用点参数经它还原成完整通道
      //（main.js handle 是 channel 本身；command/wake 的 route 是 'voice-wake:'+name）。
      const ref=paramIndexRef(call.arguments[channelIdx],fn);
      if(ref!==null&&ref!==-2){
        const record={idx:ref,channelExpr:call.arguments[channelIdx]};
        registrars.set(fn,record);
        funcMeta.set(fn,record);
        changed=true;
      }
    }
  }
  return registrars;
}

// ---------- 跨文件别名（handle 参数跨模块传递） ----------
// 别名链求值：param→param 一路追到 registrar / plainFn / object / broken。
function followAliasChain(aliases,startFn,startName){
  let value=aliases.get(startFn)?.get(startName),guard=0;
  while(value&&value.kind==='param'&&guard<10){value=aliases.get(value.fn)?.get(value.paramName);guard++;}
  return value||null;
}
function followPropAlias(aliases,propAliases,startFn,startName,propName){
  let fn=startFn,name=startName,guard=0;
  while(guard<10){
    const direct=propAliases.get(fn+'\u0000'+name+'\u0000'+propName);
    if(direct){
      if(direct.kind==='param'){const r=followAliasChain(aliases,direct.fn,direct.paramName);if(r)return r;}
      else return direct;
    }
    const value=aliases.get(fn)?.get(name);
    if(!value)return null;
    if(value.kind==='param'){fn=value.fn;name=value.paramName;guard++;continue;}
    if(value.kind==='object')return propAliases.get(fn+'\u0000'+name+'\u0000'+propName)||null;
    return null;
  }
  return null;
}
function buildAliases(files,funcMeta){
  const byFile=new Map(files.map(f=>[f.file,f]));
  const requireDeclarators=[]; // {file, declarator, targetFile, exportName|null, localName}
  const exportsByFile=new Map(); // file -> Map(exportName -> local var name)
  for(const f of files){
    const exp=new Map();
    (function walk(node){
      if(!node||typeof node!=='object'||typeof node.type!=='string')return;
      if(node.type==='AssignmentExpression'&&node.left.type==='MemberExpression'&&node.left.object.type==='Identifier'&&node.left.object.name==='module'&&node.left.property.type==='Identifier'&&node.left.property.name==='exports'&&node.right.type==='ObjectExpression'){
        for(const prop of node.right.properties){
          if(prop.type==='Property'&&!prop.computed&&prop.key.type==='Identifier'&&prop.value.type==='Identifier')exp.set(prop.key.name,prop.value.name);
        }
      }
      for(const child of childEntries(node))walk(child);
    })(f.ast);
    exportsByFile.set(f.file,exp);
    (function walk(node){
      if(!node||typeof node!=='object'||typeof node.type!=='string')return;
      if(node.type==='VariableDeclarator'&&node.init&&node.init.type==='CallExpression'&&node.init.callee.type==='Identifier'&&node.init.callee.name==='require'&&node.init.arguments[0]&&node.init.arguments[0].type==='Literal'&&typeof node.init.arguments[0].value==='string'){
        const target=path.resolve(path.dirname(f.file),node.init.arguments[0].value);
        const cand=byFile.has(target)?target:byFile.has(target+'.js')?target+'.js':null;
        if(cand){
          if(node.id.type==='Identifier')requireDeclarators.push({file:f.file,declarator:node,targetFile:cand,exportName:null,localName:node.id.name});
          else if(node.id.type==='ObjectPattern'){
            for(const prop of node.id.properties){
              if(prop.type==='Property'&&prop.value.type==='Identifier'){
                requireDeclarators.push({file:f.file,declarator:node,targetFile:cand,
                  exportName:prop.key.type==='Identifier'?prop.key.name:String(prop.key.value),localName:prop.value.name});
              }
            }
          }
        }
      }
      for(const child of childEntries(node))walk(child);
    })(f.ast);
  }
  const aliases=new Map(); // FunctionNode -> Map(paramName -> alias value)
  const propAliases=new Map(); // `fn\u0000param\u0000prop` -> alias value（整包对象的属性别名）
  const setAlias=(fn,paramName,value)=>{
    let m=aliases.get(fn);
    if(!m){m=new Map();aliases.set(fn,m);}
    if(!m.has(paramName)){m.set(paramName,value);return true;}
    return false;
  };
  function resolveValue(f,valueNode){
    valueNode=f.evaluator.unwrap(valueNode);
    if(valueNode.type==='ConditionalExpression'){
      const a=resolveValue(f,valueNode.consequent),b=resolveValue(f,valueNode.alternate);
      if(a&&b){
        if(a.kind==='registrar'&&b.kind==='registrar'&&funcMeta.get(a.fn).idx===funcMeta.get(b.fn).idx)return a;
        return {kind:'broken'};
      }
      if(a&&(a.kind==='registrar'||a.kind==='param'))return {kind:'broken'};
      if(b&&(b.kind==='registrar'||b.kind==='param'))return {kind:'broken'};
      return null;
    }
    if(valueNode.type!=='Identifier')return null;
    const b=f.model.lookup(valueNode.name,valueNode);
    if(!b)return null;
    if(b.kind==='param'&&b.fn)return {kind:'param',fn:b.fn,paramName:valueNode.name};
    if((b.kind==='var'||b.kind==='destructure')&&b.declarator&&f.boundIpc.has(valueNode.name)){
      // 绑定别名（lateHandle = ipcMain.handle.bind(...)）按 bound 注册器传播
      return {kind:'registrar',fn:b.declarator,bound:true};
    }
    if(b.kind==='func'||b.kind==='var'){
      const node=b.kind==='func'?b.node:(b.init&&(b.init.type==='FunctionExpression'||b.init.type==='ArrowFunctionExpression')?b.init:null);
      if(!node)return null;
      if(funcMeta.has(node))return {kind:'registrar',fn:node};
      return {kind:'plainFn',fn:node};
    }
    return null;
  }
  function funcNodeOfBinding(tf,binding){
    if(!binding)return null;
    if(binding.kind==='func')return binding.node;
    if(binding.kind==='var'&&binding.init&&(binding.init.type==='FunctionExpression'||binding.init.type==='ArrowFunctionExpression'))return binding.init;
    return null;
  }
  let changed=true,rounds=0;
  while(changed&&rounds<20){
    changed=false;rounds++;
    for(const f of files){
      (function walk(node,fromFn){
        if(!node||typeof node!=='object'||typeof node.type!=='string')return;
        if(node.type==='FunctionDeclaration'||node.type==='FunctionExpression'||node.type==='ArrowFunctionExpression')fromFn=node;
        if(node.type==='CallExpression'&&node.callee.type==='Identifier'){
          let calleeFn=null;
          // require 解构：const {X}=require('...') / const M=require('...')
          for(const rec of requireDeclarators){
            if(rec.localName!==node.callee.name)continue;
            const exp=exportsByFile.get(rec.targetFile);
            const tf=byFile.get(rec.targetFile);
            if(!tf)continue;
            const localName=rec.exportName===null?node.callee.name:(exp?exp.get(rec.exportName):null);
            if(!localName)continue;
            const tb=tf.model.rootScope.bindings.get(localName);
            const fnNode=funcNodeOfBinding(tf,tb);
            if(fnNode){calleeFn=fnNode;break;}
          }
          if(!calleeFn){
            const b=f.model.lookup(node.callee.name,node.callee);
            calleeFn=funcNodeOfBinding(f,b);
          }
          if(calleeFn){
            const params=calleeFn.params;
            node.arguments.forEach((arg,i)=>{
              if(!arg||arg.type==='SpreadElement')return;
              let param=params[i];
              if(param&&param.type==='AssignmentPattern')param=param.left; // 形参默认值({...}={})
              if(!param)return;
              if(param.type==='ObjectPattern'&&arg.type==='ObjectExpression'){
                for(const prop of param.properties){
                  if(prop.type!=='Property')continue;
                  const paramName=prop.key.type==='Identifier'?prop.key.name:String(prop.key.value);
                  const supplied=arg.properties.find(p=>p.type==='Property'&&!p.computed&&(p.key.type==='Identifier'?p.key.name===paramName:p.key.value===paramName));
                  if(!supplied)continue;
                  const resolved=resolveValue(f,supplied.value);
                  if(resolved&&setAlias(calleeFn,paramName,resolved))changed=true;
                }
              }
              if(param.type==='Identifier'){
                if(arg.type==='ObjectExpression'){
                  // 整包依赖对象（function wiring(deps){...}）：记对象别名供
                  // const {handle}=deps 解构传播；同时逐属性预解析（deps.handle
                  // 成员访问也要能解析成注册器）。
                  if(setAlias(calleeFn,param.name,{kind:'object',file:f,objectNode:arg})){
                    changed=true;
                    for(const p of arg.properties){
                      if(p.type!=='Property'||p.computed)continue;
                      const propName=p.key.type==='Identifier'?p.key.name:p.key.type==='Literal'&&typeof p.key.value==='string'?p.key.value:null;
                      if(!propName)continue;
                      const resolved=resolveValue(f,p.value);
                      if(resolved)propAliases.set(calleeFn+'\u0000'+param.name+'\u0000'+propName,resolved);
                    }
                  }
                }else{
                  const resolved=resolveValue(f,arg);
                  if(resolved&&setAlias(calleeFn,param.name,resolved))changed=true;
                }
              }
            });
          }
        }
        // const {handle,...}=deps：deps 是别名进来的整包依赖对象 → 逐属性传播别名
        if(node.type==='VariableDeclarator'&&node.id.type==='ObjectPattern'&&node.init&&node.init.type==='Identifier'){
          const pb=f.model.lookup(node.init.name,node.init);
          if(pb&&pb.kind==='param'&&pb.fn){
            const obj=aliases.get(pb.fn)?.get(node.init.name);
            if(obj&&obj.kind==='object'){
              for(const prop of node.id.properties){
                if(prop.type!=='Property')continue;
                const localName=prop.key.type==='Identifier'?prop.key.name:prop.key.type==='Literal'&&typeof prop.key.value==='string'?prop.key.value:null;
                if(!localName)continue;
                const supplied=obj.objectNode.properties.find(p=>p.type==='Property'&&!p.computed&&(p.key.type==='Identifier'?p.key.name===localName:p.key.value===localName));
                if(!supplied)continue;
                const resolved=resolveValue(obj.file,supplied.value);
                if(resolved&&fromFn&&setAlias(fromFn,localName,resolved))changed=true;
              }
            }
          }
        }
        let nf=fromFn;
        if(node.type==='FunctionDeclaration'||node.type==='FunctionExpression'||node.type==='ArrowFunctionExpression')nf=node;
        for(const child of childEntries(node))walk(child,nf);
      })(f.ast,null);
    }
  }
  return {aliases,propAliases};
}

// ---------- 每文件 ipc 上下文 ----------
// 识别 electron 的 ipcMain 及其别名与 .bind() 绑定别名，供 isIpcRegister /
// registrarInfo / 跨模块别名传播使用；识别不出的注册构造走 fail closed。
function attachIpcContext(f){
  const ipcNames=new Set(['ipcMain']);
  const electronNames=new Set();
  const boundIpc=new Map(); // name -> declarator node（funcMeta 键）
  const isRequireElectron=node=>node&&node.type==='CallExpression'&&node.callee.type==='Identifier'&&node.callee.name==='require'&&node.arguments[0]&&node.arguments[0].type==='Literal'&&node.arguments[0].value==='electron';
  const scopes=[...f.model.scopes.values()];
  for(const scope of scopes){
    for(const [name,b] of scope.bindings){
      const declInit=b.declarator&&b.declarator.init?b.declarator.init:(b.init||null);
      if(isRequireElectron(declInit))electronNames.add(name);
    }
  }
  const lookupBinding=name=>{
    for(const scope of scopes){const b=scope.bindings.get(name);if(b)return b;}
    return null;
  };
  function refersIpc(node,guard=0){
    if(!node||node.type!=='Identifier'||guard>10)return false;
    if(ipcNames.has(node.name))return true;
    const b=lookupBinding(node.name);
    if(!b)return false;
    if(b.kind==='destructure'&&b.key==='ipcMain'&&b.declarator&&isRequireElectron(b.declarator.init)){ipcNames.add(node.name);return true;}
    if(b.kind==='var'&&b.init&&b.init.type==='Identifier')return refersIpc(b.init,guard+1);
    return false;
  }
  for(const scope of scopes){
    for(const [name,b] of scope.bindings){
      if(b.kind!=='var'&&b.kind!=='destructure')continue;
      if(!b.declarator)continue;
      let inner=b.declarator.init;
      if(inner&&inner.type==='CallExpression'&&inner.callee.type==='MemberExpression'&&!inner.callee.computed&&inner.callee.property.type==='Identifier'&&inner.callee.property.name==='bind')inner=inner.callee.object;
      if(inner&&inner.type==='MemberExpression'&&!inner.computed&&inner.property.type==='Identifier'&&['handle','on'].includes(inner.property.name)&&refersIpc(inner.object))boundIpc.set(name,b.declarator);
    }
  }
  f.ipcNames=ipcNames;f.electronNames=electronNames;f.boundIpc=boundIpc;
}

// ---------- 采集 ----------
const ACTIVATION_PROPS=new Set(['onclick','onmousedown','onmouseup','ondblclick','oncontextmenu']);
const RENDERER_EVENTS=new Set(['click','dblclick','mousedown','mouseup','contextmenu','pointerdown','pointerup']);
const INTERACTIVE_TAGS=new Set(['button']);
const CREATOR_NAMES=new Set(['h','element','createElement']);
const DISPLAY_PROPS=new Set(['text','title','placeholder','aria-label','alt']);
const displayGetter=node=>node?.type==='ArrowFunctionExpression'&&node.params.length===0&&node.expression===true;

function collect(){
  const entries=new Map();
  const failures=[];
  // 节点感知登记：同一键的不同源节点（ipc 同通道多次注册、菜单相同 id、
  // html 重复 id/相同无 id 标签）不得静默折叠——按出现序加 @N 分别登记；
  // 同一节点（start/end 相同）只登记一次。
  const nodesByKey=new Map();
  const add=(key,snippet,file,nodeKey)=>{
    // 18.2：前缀拼接的键不再静默跳过——直接报错，逼着逐项显式枚举。
    if(key.endsWith(':')){
      fail(file,'入口键以前缀结尾，必须逐项显式枚举：'+key);
      return;
    }
    if(nodeKey===undefined){
      if(!entries.has(key))entries.set(key,{snippet:(snippet||'').replace(/\s+/g,' ').slice(0,500),file:rel(file)});
      return;
    }
    let registry=nodesByKey.get(key);
    if(!registry){registry=new Map();nodesByKey.set(key,registry);}
    if(registry.has(nodeKey))return;
    const ordinal=registry.size;
    registry.set(nodeKey,ordinal);
    entries.set(ordinal===0?key:key+'@'+(ordinal+1),{snippet:(snippet||'').replace(/\s+/g,' ').slice(0,500),file:rel(file)});
  };
  const fail=(file,message)=>failures.push({file:rel(file),message});

  const jsFiles=listSourceFiles(SRC).filter(f=>f.endsWith('.js'));
  const htmlFiles=listSourceFiles(SRC).filter(f=>f.endsWith('.html'));
  const files=jsFiles.map(file=>{
    const source=fs.readFileSync(file,'utf8');
    const ast=parseFile(file,source);
    const model=buildScopes(ast);
    const resolver=makeResolver(model);
    const loopBindings=[];
    const evaluator=makeEvaluator({resolver,loopBindings});
    model.lookup=resolver.lookup;
    model.ctxNameOf=resolver.ctxNameOf;
    const f={file,source,ast,model,resolver,evaluator,loopBindings,registrars:new Map()};
    attachIpcContext(f);
    return f;
  });
  // 绑定别名（lateHandle = ipcMain.handle.bind(...)）作为 idx0 注册器进入 funcMeta，
  // 供跨模块转发（{handle:lateHandle}）解析；调用点按 direct 通道处理。
  // 别名与注册器互相依赖（handle → voiceCommandHandle → route 链），迭代收敛。
  const funcMeta=new Map();
  let aliases=new Map(),propAliases=new Map();
  for(const f of files)for(const declNode of f.boundIpc.values())funcMeta.set(declNode,{idx:0,bound:true});
  for(let round=0;round<5;round++){
    for(const f of files)f.registrars=findRegistrars(f,aliases,funcMeta,propAliases);
    const built=buildAliases(files,funcMeta);
    aliases=built.aliases;propAliases=built.propAliases;
  }

  for(const f of files){
    const {file,source,model,evaluator}=f;
    const isRenderer=path.dirname(file)===path.join(SRC,'renderer');
    const wrapperTarget=call=>{
      if(call.callee.type!=='Identifier')return null;
      const b=model.lookup(call.callee.name,call);
      if(!b)return null;
      if(b.kind==='func')return b.node;
      if(b.kind==='var'&&b.init&&(b.init.type==='FunctionExpression'||b.init.type==='ArrowFunctionExpression'))return b.init;
      return null;
    };
    // 18.2：包装函数的第 index 个参数是否被当作 UI 处理函数使用——被赋给
    // onclick/oncontextmenu 等激活属性（含 {onclick:fn} 与 node.onclick=fn），
    // 或作为 addEventListener('<事件>', fn) 的回调。纯被调用的回调（如 valid()
    // 校验闭包、runAppAction 的 fallback）不算，避免把普通包装函数误报成入口。
    const usesParamAsHandler=(fnNode,paramIndex)=>{
      if(!fnNode||!['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(fnNode.type))return false;
      const p=(fnNode.params||[])[paramIndex];
      if(!p)return false;
      let name=null;
      if(p.type==='Identifier')name=p.name;
      else if(p.type==='AssignmentPattern'&&p.left&&p.left.type==='Identifier')name=p.left.name;
      if(!name)return false;
      let used=false;
      const scan=n=>{
        if(used||!n||typeof n!=='object'||typeof n.type!=='string')return;
        if(n.type==='Property'&&n.value&&n.value.type==='Identifier'&&n.value.name===name&&n.key){
          const key=n.key.type==='Identifier'?n.key.name:n.key.type==='Literal'?String(n.key.value):null;
          if(key&&(ACTIVATION_PROPS.has(key)||key==='data-action')){used=true;return;}
        }
        if(n.type==='AssignmentExpression'&&n.right&&n.right.type==='Identifier'&&n.right.name===name&&
          n.left&&n.left.type==='MemberExpression'&&n.left.property.type==='Identifier'&&ACTIVATION_PROPS.has(n.left.property.name)){used=true;return;}
        if(n.type==='CallExpression'&&n.callee.type==='MemberExpression'&&n.callee.property.type==='Identifier'&&
          n.callee.property.name==='addEventListener'&&Array.isArray(n.arguments)){
          const at=n.arguments.findIndex(a=>a&&a.type==='Identifier'&&a.name===name);
          if(at>0&&n.arguments[at-1]&&n.arguments[at-1].type==='Literal'&&RENDERER_EVENTS.has(n.arguments[at-1].value)){used=true;return;}
        }
        for(const key of Object.keys(n)){
          if(key==='loc'||key==='start'||key==='end')continue;
          const v=n[key];
          if(Array.isArray(v))v.forEach(scan);
          else if(v&&typeof v==='object'&&typeof v.type==='string')scan(v);
        }
      };
      scan(fnNode.body);
      return used;
    };

    // renderer 同文件创建器包装（button()/mutationButton() 这类内部调 h/element 的函数）
    const creatorWrappers=new Set();
    if(isRenderer){
      const calls=[];
      (function walk(node,fn){
        if(!node||typeof node!=='object'||typeof node.type!=='string')return;
        if(node.type==='CallExpression')calls.push([node,fn]);
        let nf=fn;
        if(node.type==='FunctionDeclaration'||node.type==='FunctionExpression'||node.type==='ArrowFunctionExpression')nf=node;
        for(const child of childEntries(node))walk(child,nf);
      })(f.ast,null);
      const isDirectCreator=call=>{
        const c=call.callee;
        if(c.type==='Identifier'&&CREATOR_NAMES.has(c.name))return true;
        if(c.type==='MemberExpression'&&c.object.type==='Identifier'&&c.object.name==='document'&&c.property.type==='Identifier'&&c.property.name==='createElement')return true;
        return false;
      };
      let changed=true,rounds=0;
      while(changed&&rounds<20){
        changed=false;rounds++;
        for(const [call,fn] of calls){
          if(!fn||creatorWrappers.has(fn))continue;
          const target=wrapperTarget(call);
          const hit=isDirectCreator(call)||(target&&creatorWrappers.has(target));
          if(hit){creatorWrappers.add(fn);changed=true;}
        }
      }
    }

    function registrarInfo(call){
      const callee=call.callee;
      if(isIpcRegister(callee,f))return {direct:true};
      if(callee.type==='Identifier'&&f.boundIpc.has(callee.name))return {direct:true}; // 绑定别名注册器：通道即调用点实参
      if(callee.type==='MemberExpression'){
        if(callee.computed||callee.object.type!=='Identifier'||callee.property.type!=='Identifier')return null;
        const ob=model.lookup(callee.object.name,callee);
        if(!ob||ob.kind!=='param'&&ob.kind!=='destructure')return null;
        const base=ob.kind==='param'?callee.object.name:ob.key;
        const value=followPropAlias(aliases,propAliases,ob.fn,base,callee.property.name);
        if(value&&value.kind==='broken'){
          const arg=call.arguments[0];
          if(arg&&arg.type==='Literal'&&typeof arg.value==='string'){fail(file,'无法静态判定的注册参数别名（疑似注册）：'+callee.object.name+'.'+callee.property.name);return null;}
          return null;
        }
        if(value&&value.kind==='registrar'){
          const record=funcMeta.get(value.fn);
          if(record&&record.bound)return {direct:true};
          if(record)return {fn:value.fn,...record};
        }
        return null;
      }
      if(callee.type!=='Identifier')return null;
      const b=model.lookup(callee.name,callee);
      if(!b)return null;
      if(b.kind==='func'||b.kind==='var'){
        const node=b.kind==='func'?b.node:(b.init&&(b.init.type==='FunctionExpression'||b.init.type==='ArrowFunctionExpression')?b.init:null);
        if(node&&f.registrars.has(node))return {fn:node,...f.registrars.get(node)};
        return null;
      }
      // param（含解构而来的 handle）→ 别名解析；解析到 broken 报采集失败。
      if((b.kind==='param'&&b.fn)||(b.kind==='destructure'&&b.fn)){
        const name=b.kind==='param'?callee.name:b.key;
        const alias=followAliasChain(aliases,b.fn,name);
        if(alias&&alias.kind==='registrar'&&funcMeta.has(alias.fn)&&funcMeta.get(alias.fn).bound)return {direct:true};
        if(alias&&alias.kind==='broken'){
          // 别名不可判定：只有当调用形如「传字符串通道」时才视为注册并失败；
          // 普通回调（write({...}) 等）不算注册。
          const arg=call.arguments[0];
          if(arg&&arg.type==='Literal'&&typeof arg.value==='string'){
            fail(file,'无法静态判定的注册参数别名（疑似注册）：'+callee.name);return null;
          }
          return null;
        }
        if(alias&&alias.kind==='registrar'&&funcMeta.has(alias.fn))return {fn:alias.fn,...funcMeta.get(alias.fn)};
      }
      return null;
    }

    // renderer 入口身份：稳定签名 = 文件 + 最近命名函数 + 源码短哈希；
    // 同一 AST 节点用 start/end 去重（由通用 add 保证），不同节点即使源码
    // 完全相同也按出现序 @N 分别登记——插入与现有按钮完全相同的节点同样
    // 会被检测为未登记新入口。
    function addUiEntry(node){
      const ctx=model.ctxNameOf(node);
      const h=hash8(source.slice(node.start,node.end));
      add('ui:'+rel(file)+'#'+ctx+'#'+h,source.slice(node.start,node.end),file,node.start+':'+node.end);
    }

    function collectMenu(templateNode,callNode){
      if(templateNode===undefined){fail(file,'Menu.buildFromTemplate 缺少模板参数');return;}
      const items=[];
      try{menuItems(templateNode,0,items);}catch(error){fail(file,'无法静态枚举菜单模板：'+error.message);return;}
      const ctx=model.ctxNameOf(callNode);
      for(const item of items){
        const enabledNode=item.props.get('enabled');
        if(enabledNode&&enabledNode.type==='Literal'&&enabledNode.value===false)continue; // 纯展示项，不可激活
        const hasClick=item.props.has('click');
        const roleNode=item.props.get('role');
        if(!hasClick&&!roleNode)continue;
        const idNode=item.props.get('id'),labelNode=item.props.get('label');
        const snippet=source.slice(item.node.start,item.node.end);
        try{
          if(idNode){
            for(const v of evaluator.strings(idNode))add('menu:'+v,snippet,file,item.node.start+':'+item.node.end);
          }else if(roleNode){
            for(const v of evaluator.strings(roleNode))add('menu:role:'+v,snippet,file,item.node.start+':'+item.node.end);
          }else if(labelNode){
            const labels=evaluator.strings(labelNode);
            if(!labels.size)throw new Unresolvable('菜单项无可枚举 label');
            for(const v of labels)add('menu:'+path.basename(file)+'#'+(ctx||'')+'#'+v,snippet,file,item.node.start+':'+item.node.end);
          }else throw new Unresolvable('菜单项没有 id/role/label，无法生成稳定签名');
        }catch(error){fail(file,'菜单项无法生成稳定签名：'+error.message);}
      }
    }
    function menuItems(node,depth,out){
      node=evaluator.unwrap(node);
      if(depth>20)throw new Unresolvable('菜单模板过深');
      if(node.type==='Identifier'){
        const b=model.lookup(node.name,node);
        if(b&&b.kind==='var'&&b.init)return menuItems(b.init,depth+1,out);
        throw new Unresolvable('菜单模板标识符无法解析：'+node.name);
      }
      if(node.type==='ConditionalExpression'){
        menuItems(node.consequent,depth+1,out);menuItems(node.alternate,depth+1,out);return;
      }
      if(node.type==='ArrayExpression'){
        for(const el of node.elements)menuItems(el,depth+1,out);
        return;
      }
      if(node.type==='ObjectExpression'){
        const props=new Map();
        for(const prop of node.properties){
          if(prop.type==='SpreadElement')throw new Unresolvable('菜单项展开无法静态枚举');
          if(prop.computed)throw new Unresolvable('菜单项计算属性无法静态枚举');
          const key=prop.key.type==='Identifier'?prop.key.name:prop.key.type==='Literal'?String(prop.key.value):null;
          if(key)props.set(key,prop.value);
        }
        out.push({node,props});
        if(props.has('submenu'))menuItems(props.get('submenu'),depth+1,out);
        return;
      }
      throw new Unresolvable('菜单模板节点类型不支持：'+node.type);
    }

    function collectRegistration(call,enclosingFn){
      const info=registrarInfo(call);
      if(info===null)return;
      // 注册器定义体内把自身参数转交给 ipcMain 的那一次调用不是注册点，
      // 真正的注册点在该注册器的各调用点（已单独枚举）。
      const skipIdx=info.direct?0:info.idx;
      if(enclosingFn&&f.registrars.has(enclosingFn)&&paramIndexRef(call.arguments[skipIdx],enclosingFn)!==null)return;
      let values;
      if(info.direct){
        const arg=call.arguments[0];
        if(!arg){fail(file,'注册调用缺少通道参数');return;}
        try{values=evaluator.strings(arg);}
        catch(error){fail(file,'无法静态解析注册通道：'+error.message);return;}
      }else{
        // 通道 = 注册器体内构造表达式；把调用点实参绑定为形参取值后求值。
        const channelExpr=info.channelExpr;
        let paramName=null;
        let p=info.fn.params[info.idx];
        if(p&&p.type==='AssignmentPattern')p=p.left;
        if(p&&p.type==='Identifier')paramName=p.name;
        if(!paramName){fail(file,'注册器通道参数不是简单标识符');return;}
        const arg=call.arguments[info.idx];
        if(!arg){fail(file,'注册器调用缺少通道参数');return;}
        let argValues;
        try{argValues=[...evaluator.strings(arg)];}
        catch(error){fail(file,'无法静态解析注册器通道参数：'+error.message);return;}
        f.loopBindings.push(new Map([[paramName,argValues]]));
        try{values=evaluator.strings(channelExpr);}
        catch(error){fail(file,'无法静态解析注册通道：'+error.message);return;}
        finally{f.loopBindings.pop();}
      }
      for(const value of values)add('ipc:'+value,source.slice(call.start,call.end),file,call.start+':'+call.end);
    }

    (function walk(node,fn){
      if(!node||typeof node!=='object'||typeof node.type!=='string')return;
      if(node.type==='FunctionDeclaration'||node.type==='FunctionExpression'||node.type==='ArrowFunctionExpression')fn=node;
      if(node.type==='CallExpression'){
        const callee=node.callee;
        collectRegistration(node,fn);
        if(callee.type==='MemberExpression'&&callee.object.type==='Identifier'&&callee.object.name==='Menu'&&callee.property.type==='Identifier'&&callee.property.name==='buildFromTemplate'){
          collectMenu(node.arguments[0],node);
        }
        if(isRenderer){
          let creator=null;
          const c=callee;
          if(c.type==='Identifier'&&CREATOR_NAMES.has(c.name))creator='direct';
          else if(c.type==='MemberExpression'&&c.object.type==='Identifier'&&c.object.name==='document'&&c.property.type==='Identifier'&&c.property.name==='createElement')creator='direct';
          else if(c.type==='Identifier'){
            const b=model.lookup(c.name,c);
            const target=b&&b.kind==='func'?b.node:(b&&b.kind==='var'&&b.init&&(b.init.type==='FunctionExpression'||b.init.type==='ArrowFunctionExpression')?b.init:null);
            if(target&&creatorWrappers.has(target))creator='wrapper';
          }
          if(creator){
            let interactive=false,actProp=false,fnArg=false,dataAction=false;
            const wrapperHandlerArg=(arg,i)=>{
              // 18.2：包装器按钮的处理函数传变量（如 button('确定交接',confirmCommand)、
              // web 导航 button(action,label,onClick)）也算入口。为不把 menu(a,b)、
              // runAppAction(id,params,fallback) 这类普通包装函数误报进来，只有当
              // 包装函数声明的第 i 个参数在函数体内真的被赋给激活属性或用作
              // addEventListener 回调时才算（任意参数位）。
              if(creator!=='wrapper')return false;
              if(!(arg.type==='Identifier'||arg.type==='MemberExpression'))return false;
              const target=wrapperTarget(node);
              return usesParamAsHandler(target,i);
            };
            node.arguments.forEach((arg,i)=>{
              if(!arg)return;
              // Zero-argument expression children are live text getters in h().
              // Wrapper callback parameters still count when wired to an activation handler.
              if(arg.type==='ArrowFunctionExpression'||arg.type==='FunctionExpression'){
                const displayArgs={row:[0,1],field:[0,2],hint:[0],note:[0],toast:[0],openModal:[0],confirmDialog:[0,1,2],button:rel(file).endsWith('/web-chat-nav.js')?[1]:[0]};
                const displayChild=(creator==='direct'||c.type==='Identifier'&&c.name==='el')&&i>=2;
                const displayLabel=creator==='wrapper'&&c.type==='Identifier'&&displayArgs[c.name]?.includes(i);
                if(!displayGetter(arg)||(!displayChild&&!displayLabel))fnArg=true;
              }
              if(wrapperHandlerArg(arg,i))fnArg=true;
              if(arg.type==='ObjectExpression'){
                for(const prop of arg.properties){
                  if(prop.type!=='Property')continue;
                  const key=prop.key.type==='Identifier'?prop.key.name:prop.key.type==='Literal'?String(prop.key.value):null;
                  if(key&&ACTIVATION_PROPS.has(key))actProp=true;
                  if(key==='data-action')dataAction=true;
                  if((prop.value.type==='ArrowFunctionExpression'||prop.value.type==='FunctionExpression')&&!(DISPLAY_PROPS.has(key)&&displayGetter(prop.value)))fnArg=true;
                }
              }
              if(i===0&&creator==='direct'){
                try{for(const t of evaluator.strings(arg))if(INTERACTIVE_TAGS.has(t))interactive=true;}catch{/* 标签动态时用其余判据 */}
              }
            });
            const isEntry=creator==='wrapper'?(fnArg||dataAction):(interactive||actProp||dataAction||fnArg);
            if(isEntry)addUiEntry(node);
          }
          const isListen=(callee.type==='Identifier'&&callee.name==='listen')||(callee.type==='MemberExpression'&&callee.property.type==='Identifier'&&callee.property.name==='addEventListener');
          if(isListen&&node.arguments[1]&&node.arguments[1].type==='Literal'&&RENDERER_EVENTS.has(node.arguments[1].value)){
            addUiEntry(node);
          }
        }
      }
      if(isRenderer&&node.type==='AssignmentExpression'&&node.left.type==='MemberExpression'&&!node.left.computed&&node.left.property.type==='Identifier'&&ACTIVATION_PROPS.has(node.left.property.name)){
        addUiEntry(node);
      }
      // for-of/for-in：为循环体建立静态绑定（routes 表 / 循环展开通道），
      // 无法静态枚举的循环保持不绑定——其内的注册求值会失败（fail closed）。
      if((node.type==='ForOfStatement'||node.type==='ForInStatement')){
        const saved=f.loopBindings.length;
        evaluator.bindLoop(node);
        for(const child of childEntries(node))walk(child,fn);
        f.loopBindings.length=saved;
        return;
      }
      for(const child of childEntries(node))walk(child,fn);
    })(f.ast,null);
  }

  // HTML 静态入口
  for(const file of htmlFiles){
    const source=fs.readFileSync(file,'utf8');
    const re=/<(button|input|select|textarea)\b[^>]*>/gi;
    let match;
    while((match=re.exec(source))){
      const tag=match[0];
      if(/type\s*=\s*["']?hidden/i.test(tag))continue;
      const idMatch=/\bid\s*=\s*["']([^"']+)["']/i.exec(tag);
      if(idMatch)add('html:'+rel(file)+'#'+idMatch[1],tag,file,String(match.index));
      else add('html:'+rel(file)+'#anon#'+hash8(tag),tag,file,String(match.index));
    }
  }

  if(failures.length){
    const error=new Error('覆盖检查采集失败：'+failures.length+' 处入口构造无法静态解析（fail closed）');
    error.failures=failures;
    throw error;
  }
  return entries;
}

// ---------- 判定 ----------
function loadCatalog(){
  const catalogPath=path.join(SRC,'app-actions','catalog.js');
  try{
    delete require.cache[require.resolve(catalogPath)];
    const catalog=require(catalogPath);
    const ids=new Set(catalog.ids());
    if(!ids.size)throw new Error('动作目录为空');
    return ids;
  }catch(error){throw new Error('无法加载真实动作目录 src/app-actions/catalog.js：'+error.message);}
}
function check({manifest,entries,catalogIds}){
  if(!manifest||typeof manifest!=='object'||typeof manifest.map!=='object'||typeof manifest.denied!=='object'){
    return ['清单格式无效：需要对象形式的 map 与 denied'];
  }
  const problems=[];
  const {map,denied}=manifest;
  const generic=/^(?:内部|内部协议|暂时不支持|暂不支持|其它|其他|other|n\/a|todo|待定|后续再说)$/i;
  // 占位说辞：动作表没补齐/已上报待办等不能冒充精确禁止理由——出现即失败，
  // 缺口必须保持红灯直到映射到真实动作或给出真实不可语音的理由。
  const placeholder=/暂缺|待补|待补齐|待映射|未实现|已上报|待主工人|待Root|待更新|待后续|后续补充|需要补充|先不|以后再/;
  const seen=new Set();
  for(const [entry] of entries){
    seen.add(entry);
    const inMap=Object.prototype.hasOwnProperty.call(map,entry);
    const inDenied=Object.prototype.hasOwnProperty.call(denied,entry);
    if(inMap&&inDenied){problems.push('条目同时出现在映射与禁止清单：'+entry);continue;}
    if(inMap){
      const target=map[entry];
      const actionId=typeof target==='string'?target:target&&target.action;
      if(!actionId)problems.push('映射缺少动作 ID：'+entry);
      else if(!catalogIds.has(actionId))problems.push('映射引用了动作目录中不存在的动作：'+entry+' → '+actionId);
      continue;
    }
    if(inDenied){
      const value=denied[entry];
      const reason=typeof value==='string'?value:value&&value.reason;
      if(typeof reason!=='string'||reason.trim().length<12||generic.test(reason.trim())||placeholder.test(reason)){
        problems.push('禁止原因不精确或使用了占位说辞（暂缺/待补/未实现/已上报等不算精确禁止，须映射到真实动作或给出真实不可语音的理由）：'+entry);
      }
      continue;
    }
    problems.push('未登记的入口（既不映射到动作也没有精确禁止原因）：'+entry+(entries.get(entry)?'\n    片段：'+entries.get(entry).snippet.slice(0,160):''));
  }
  for(const key of Object.keys(map))if(!seen.has(key))problems.push('映射条目已漂移（入口在源码中不存在）：'+key);
  for(const key of Object.keys(denied))if(!seen.has(key))problems.push('禁止条目已漂移（入口在源码中不存在）：'+key);
  return problems;
}

// ---------- 清单原文的重复 JSON 键检测 ----------
// JSON.parse 对重复键取后者并静默丢弃前者：重复登记会被吞掉。这里用轻量
// 递归扫描器在解析前发现同一对象内的重复键（fail closed）。
function scanDuplicateJsonKeys(text){
  const dups=[];let i=0;const n=text.length;
  const ws=()=>{while(i<n&&/\s/.test(text[i]))i++;};
  function str(){
    i++; // 开引号
    while(i<n){if(text[i]==='\\'){i+=2;continue;}if(text[i]==='"'){i++;return;}i++;}
    throw new Error('JSON 字符串未闭合');
  }
  function value(){
    ws();
    const c=text[i];
    if(c==='{')return obj();
    if(c==='[')return arr();
    if(c==='"')return str();
    while(i<n&&!/[,\}\]]/.test(text[i]))i++; // 原始值
  }
  function arr(){
    i++;ws();
    if(text[i]===']'){i++;return;}
    for(;;){value();ws();if(text[i]===','){i++;continue;}if(text[i]===']'){i++;return;}throw new Error('JSON 数组结构无效');}
  }
  function obj(){
    i++;ws();
    const keys=new Set();
    if(text[i]==='}'){i++;return;}
    for(;;){
      ws();
      if(text[i]!=='"')throw new Error('JSON 对象键无效');
      const start=i;str();
      const key=text.slice(start+1,i-1);
      ws();if(text[i]!==':')throw new Error('JSON 缺少冒号');i++;
      if(keys.has(key))dups.push(key);
      keys.add(key);
      value();ws();
      if(text[i]===','){i++;continue;}
      if(text[i]==='}'){i++;return;}
      throw new Error('JSON 对象结构无效');
    }
  }
  ws();
  obj();
  return dups;
}

function main(){
  const argv=process.argv.slice(2);
  const dump=argv.includes('--dump');
  const manifestIdx=argv.indexOf('--manifest');
  const manifestPath=path.resolve(root,manifestIdx>=0?argv[manifestIdx+1]:path.join('scripts','app-action-coverage.json'));
  let entries;
  try{entries=collect();}
  catch(error){
    console.error(error.message);
    for(const f of error.failures||[])console.error('  - ['+f.file+'] '+f.message);
    process.exit(2);
  }
  if(dump)for(const [key,value] of [...entries].sort((a,b)=>a[0]<b[0]?-1:1))console.log(key+'\n    '+value.snippet);
  const manifestRaw=fs.readFileSync(manifestPath,'utf8');
  let duplicateKeys=[];
  try{duplicateKeys=scanDuplicateJsonKeys(manifestRaw);}
  catch(error){console.error('清单 JSON 结构无效 '+rel(manifestPath)+'：'+error.message);process.exit(2);}
  if(duplicateKeys.length){
    console.error('清单存在重复 JSON 键（JSON.parse 会静默吞掉重复登记，视为无效清单）：'+[...new Set(duplicateKeys)].join('、'));
    process.exit(2);
  }
  let manifest;
  try{manifest=JSON.parse(manifestRaw);}
  catch(error){console.error('无法读取清单 '+rel(manifestPath)+'：'+error.message);process.exit(2);}
  let catalogIds;
  try{catalogIds=loadCatalog();}
  catch(error){console.error(error.message);process.exit(2);}
  const problems=check({manifest,entries,catalogIds});
  if(problems.length){
    console.error('覆盖检查未通过（'+problems.length+' 项）：');
    for(const problem of problems)console.error('  - '+problem);
    process.exit(1);
  }
  const kinds={};
  for(const [key] of entries){const kind=key.split(':')[0];kinds[kind]=(kinds[kind]||0)+1;}
  console.log('覆盖检查通过：'+entries.size+' 个入口全部登记（'+Object.entries(kinds).map(([k,v])=>k+' '+v).join('、')+'；动作映射 '+Object.keys(manifest.map).length+'、精确禁止 '+Object.keys(manifest.denied).length+'）。');
}
if(require.main===module)main();
module.exports={collect,check};
