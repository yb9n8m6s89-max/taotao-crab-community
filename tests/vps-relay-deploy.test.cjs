'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),os=require('node:os'),path=require('node:path'),fs=require('node:fs');
const {createRelay,bundle}=require('../src/vps-relay-deploy');
const read=name=>fs.readFileSync(path.join(__dirname,'../src/vps-'+name+'.py'),'utf8');
test('bundled offline ws, checksums, no credentials in inspection, empty password on upgrade',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-bundle-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 require('../scripts/relay-bundle.cjs').build(path.resolve(__dirname,'..'),dir);
 assert.equal(require(path.join(dir,'server/node_modules/ws/package.json')).version,'8.23.2');
 const calls=[];
 let plan={ok:true,existing:true,node:20,port:8443,backend:18766,ports:{443:'xray'},sites:1};
 const run=createRelay({dir,connect:async(o,s,d)=>{calls.push(d);return plan;}});
 const go=(action,webPassword='')=>run({host:'192.0.2.1',domain:'relay.example.org',confirmed:'ok',action,webPassword});
 await assert.rejects(go('apply'));
 await go('inspect');await go('apply');assert.equal(calls[1].password,'');assert(!('password'in calls[0]));
 plan.existing=false;await go('inspect');await assert.rejects(go('apply','bad'));
 plan.conflict=true;await assert.rejects(go('inspect'),/冲突/);
 fs.appendFileSync(path.join(dir,'server/server.js'),' ');assert.throws(()=>bundle(dir),/校验/);
});
test('local fixture: preserve /h/, reject conflicting /tt/, restore both trees on failed health',()=>{
 const rel=read('relay');
 const input=read('inspect')+rel;
 const program=`import ast,sys
ast.parse(sys.stdin.read())
import pathlib,os,subprocess,re,shutil
P=pathlib.Path
`+rel.split('# inspection')[0]+String.raw`
s='server { listen 8443 ssl; server_name test.example.org; location /h/ { proxy_pass http://127.0.0.1:5000; } }'
out=merge(s,8443,'test.example.org')
assert '/h/' in out and out.count('include ')==1
for bad in [out,s.replace('/h/','/tt/'),s+'\n'+s]:
    try:merge(bad,8443,'test.example.org')
    except ValueError:continue
    raise AssertionError()
with tempfile.TemporaryDirectory() as t:
    service='mock'
    root=P(t);stage=root/'stage';stage.mkdir()
    for n in ['server','web']:
        (stage/n).write_text('new');(root/n).write_text('old')
    (root/'data').write_text('untouched')
    def activate(a,b):
        x,y=a.read_text(),b.read_text()
        a.write_text(y);b.write_text(x)
    calls=[]
    def call(*a):calls.append(a)
    def health(*a):raise TimeoutError()
    try:switch(stage,True,18766,'1')
    except TimeoutError:pass
    assert len(calls)==2 and (root/'data').read_text()=='untouched'
    assert all((root/n).read_text()=='old' for n in ['server','web'])
    site=root/'other.conf';site.write_text(s)
    def P(name):
        return root/name.lstrip('/') if str(name).startswith('/etc/') else pathlib.Path(name)
    calls=[]
    def call(*a):
        calls.append(a)
        if a==('nginx','-t'):raise RuntimeError()
        return s
    try:configure_nginx(stage,True,[site],8443,'test.example.org',18766)
    except RuntimeError:pass
    else:raise AssertionError()
    assert calls==[('nginx','-T'),('nginx','-t')]
    assert site.read_text()==s and (stage/'site.backup').read_text()==s
    assert not list((root/'etc').rglob('*.conf'))
`;
 require('child_process').execFileSync('/usr/bin/python3',['-I','-c',program],{input});
});

test('IPv4 sslip.io default is inspected before applying and never overrides an upgrade or custom domain',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-domain-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'bundle-manifest.json'),JSON.stringify({version:'test',files:{}}));
 let existing=false;
 const calls=[];
 const run=createRelay({dir,connect:async(_,script,payload)=>{
  calls.push(payload);
  return {existing,node:20,port:8443,backend:18766,ports:{},sites:0};
 }});
 const go=(action,domain='',host='192.0.2.35')=>run({host,confirmed:'fixture',action,domain,webPassword:action==='apply'&&!existing?'fixture-only':''});
 const generated='192-0-2-35.sslip.io';
 assert.ok((await go('inspect')).summary.includes(generated));
 assert.equal(calls.at(-1).defaultDomain,generated);
 await assert.rejects(go('apply','changed.example.org'),/只读检查/);
 await go('apply');assert.equal(calls.at(-1).domain,generated);
 await assert.rejects(go('inspect','','2001:db8::1'),/IPv6/);
 await go('inspect','Custom.example.org');await go('apply','Custom.example.org');
 assert.equal(calls.at(-1).domain,'custom.example.org');
 existing=true;
 assert.ok(!(await go('inspect')).summary.includes('sslip.io'));
 await go('apply');assert.equal(calls.at(-1).domain,'');
});

test('relay deployment under umask 0077, existing origin detection and success-only backup rotation',()=>{
 const fixture=String.raw`
import sys,os,pathlib,re,shutil,subprocess,tempfile,json,base64,gzip,hashlib
from unittest.mock import patch
setup,deploy=sys.stdin.read().split('# inspection')
class Done(Exception):pass
def reply(**values):raise Done(values)
def stop():raise AssertionError('unexpected stop')
def call(*args,**kwargs):
    if args[1]=='--version':return 'v20.0.0'
    if args[:2]==('systemctl','show'):return 'TT_ALLOWED_ORIGINS=https://custom.example.org:8443'
    return ''
def swap(a,b):
    tmp=a.with_name('swap')
    a.rename(tmp);b.rename(a);tmp.rename(b)
def fail(*args):raise TimeoutError()
with tempfile.TemporaryDirectory() as tmp:
    box=pathlib.Path(tmp)
    def P(name):
        return box/str(name).lstrip('/') if str(name).startswith(('/opt/','/etc/')) else pathlib.Path(name)
    exec(setup)
    root.parent.mkdir()
    unit.parent.mkdir(parents=True)
    activate=swap
    configure_nginx=lambda *args:None
    firewall=lambda *args:None
    health=lambda *args:None
    ports={};port=8443;xray=False
    owned={}
    def owner(p,*,user,group):
        assert (user,group)==('taotao','taotao')
        owned[p.stat().st_ino]=(user,group)
    def open(name,mode):
        assert name=='/run/lock/taotao-crab.deploy'
        return lockfile
    def run(action,before=None):
        global d,lockfile
        d=dict(action=action,domain='',defaultDomain='192-0-2-35.sslip.io')
        if action=='apply':
            files={'server/server.js':b'fixture','server/node_modules/ws/index.js':b'ws','web/i18n/zh.json':b'{}','server/taotao-crab.service':b'[Service]'}
            archive=gzip.compress(json.dumps(dict(manifest=dict(files={k:digest(v) for k,v in files.items()}),files={k:base64.b64encode(v).decode() for k,v in files.items()})).encode())
            d.update(archive=base64.b64encode(archive).decode(),digest=digest(archive),before=before,password='' if before['existing'] else 'fixture-only',version='test')
        with (box/'lock').open('w') as lockfile,patch.object(shutil,'which',lambda n:'/mock/'+n),patch.object(shutil,'chown',owner),patch.object(pwd,'getpwnam',side_effect=KeyError),patch.object(subprocess,'run',side_effect=AssertionError):
            try:exec(deploy,globals())
            except Done as e:return e.args[0]
    def check_tree():
        for name in ['server','web']:
            tree=root/name
            for p in [tree,*tree.rglob('*')]:
                assert p.stat().st_mode&0o777==(0o755 if p.is_dir() else 0o644),p
                assert p.stat().st_ino in owned,p
    os.umask(0o077)
    plan=run('inspect')
    assert not plan['existing'] and domain=='192-0-2-35.sslip.io'
    assert run('apply',plan)['url']=='wss://192-0-2-35.sslip.io:8443/tt/ws/agent'
    assert root.stat().st_mode&0o777==0o755
    assert data.stat().st_mode&0o777==0o700 and data.stat().st_ino in owned
    check_tree()
    (data/'sentinel').write_text('preserve')
    original_site=stage/'site.backup';original_site.write_text('site')
    empty=root/'.upgrade-empty';empty.mkdir()
    previous=[]
    for i in range(3):
        p=root/('.upgrade-old'+str(i))
        for name in ['backup-server','backup-web','server','web']:(p/name).mkdir(parents=True)
        os.utime(p,(i+1,i+1));previous.append(p)
    link=root/'.upgrade-link';link.symlink_to(previous[-1])
    plan=run('inspect')
    assert plan['existing'] and domain=='custom.example.org'
    health=fail
    try:run('apply',plan)
    except TimeoutError:pass
    else:raise AssertionError('expected failed health check')
    assert empty.is_dir() and all(p.is_dir() for p in previous)
    assert json.loads(read(root/'server/relay-origin.json'))=='https://192-0-2-35.sslip.io:8443'
    health=lambda *a:None
    failed=stage
    os.utime(failed,(4,4))
    assert run('apply',run('inspect'))['url']=='wss://custom.example.org:8443/tt/ws/agent'
    check_tree()
    assert not empty.exists() and all(not p.exists() for p in previous)
    assert (stage/'backup-server').is_dir() and (failed/'backup-web').is_dir()
    assert link.is_symlink() and original_site.read_text()=='site' and (data/'sentinel').read_text()=='preserve'
`;
 require('node:child_process').execFileSync('/usr/bin/python3',['-I','-c',fixture],{input:read('relay')});
});
