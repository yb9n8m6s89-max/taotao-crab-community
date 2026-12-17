'use strict';
const fs=require('node:fs'), path=require('node:path'), net=require('node:net');
const dns=require('node:dns').promises,https=require('node:https');
const {sensitiveName}=require('../voice/safety');
const MAX=16*1024*1024;
const denied=new net.BlockList();
for(const range of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']){
 const [ip,bits]=range.split('/');denied.addSubnet(ip,+bits);
}
function valid(ok,message='无法安全保存图片，请选择工作区内未占用的图片路径。'){if(!ok)throw Error(message);}
function target(cwd,relative){
 const root=fs.realpathSync(cwd);
 valid(typeof relative==='string'&&relative.length<=240&&!path.isAbsolute(relative)&&!/[\\:\0-\x1f]/.test(relative));
 const parts=relative.split('/');
 valid(parts.every(n=>n&&!n.startsWith('.')&&n===n.trim()) && /\.(png|jpe?g|webp)$/i.test(relative));
 const out=path.join(root,relative);
 valid(!sensitiveName(out));
 function check(create){
  let parent=root;
  for(const name of parts.slice(0,-1)){
   parent=path.join(parent,name);
   if(!fs.lstatSync(parent,{throwIfNoEntry:false})){
    if(!create)return;
    fs.mkdirSync(parent,{mode:0o700});
   }
   valid(fs.lstatSync(parent).isDirectory()&&fs.realpathSync(parent)===parent);
  }
  valid(!fs.lstatSync(out,{throwIfNoEntry:false}));
 }
 check(false);
 return {out,save(bytes){
  verifyImage(bytes);
  check(true);
  const fd=fs.openSync(out,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW|fs.constants.O_WRONLY,0o600);
  const st=fs.fstatSync(fd);
  const unchanged=()=>{
   const dest=fs.lstatSync(out);
   return dest.isFile()&&dest.nlink===1&&dest.dev===st.dev&&dest.ino===st.ino&&fs.realpathSync(out)===out;
  };
  try{valid(unchanged());fs.writeFileSync(fd,bytes);valid(unchanged());}
  catch(e){try{if(unchanged())fs.unlinkSync(out);}catch{}throw e;}
  finally{fs.closeSync(fd);}
 }};
}
function verifyImage(buf){
 valid(buf.length>=16&&buf.length<=MAX&&(
  buf.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&buf.toString('ascii',12,16)==='IHDR' ||
  buf[0]===255&&buf[1]===216&&buf[2]===255&&buf.at(-2)===255&&buf.at(-1)===217 ||
  buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP'
 ),'图片内容无效或超过 16 MB');
}
async function limited(stream,limit){
 const chunks=[];let size=0;
 for await(const chunk of stream){
  size+=chunk.length;valid(size<=limit,'图片响应过大');chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}
async function download(url,signal,lookup=dns.lookup){
 const u=new URL(url);
 valid(u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&/^[a-z0-9.-]+$/i.test(u.hostname)&&!net.isIP(u.hostname),'图片下载地址不允许');
 // Pin a validated public A record to this request. No redirect, credentials or shared connection.
 const ips=await lookup(u.hostname,{all:true,family:4});
 valid(ips.length&&ips.every(i=>net.isIPv4(i.address)&&!denied.check(i.address)),'图片地址不可用');
 signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const req=https.get(u,{agent:false,signal,family:4,lookup:(_name,_opts,cb)=>cb(null,ips[0].address,4)},res=>{
   if(res.statusCode!==200||Number(res.headers['content-length'])>MAX){
    res.destroy();return reject(Error('拒绝图片跳转或异常响应'));
   }
   limited(res,MAX).then(resolve,reject);
  });
  req.on('error',reject);
 });
}
async function responseImage(response,signal){
 const data=JSON.parse((await limited(response.body,24*1024*1024)).toString('utf8'));
 const item=data?.data?.[0];
 if(typeof item?.b64_json==='string')return Buffer.from(item.b64_json,'base64');
 if(typeof item?.url==='string')return download(item.url,signal);
 throw Error('没有可用的图片');
}
function readGenerated(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const stat=fs.fstatSync(fd);
  valid(stat.isFile()&&stat.nlink===1&&stat.size<=MAX);
  const bytes=Buffer.alloc(stat.size);
  valid(fs.readSync(fd,bytes,0,bytes.length,0)===bytes.length);
  return bytes;
 }finally{fs.closeSync(fd);}
}
module.exports={target,download,limited,readGenerated,responseImage};
