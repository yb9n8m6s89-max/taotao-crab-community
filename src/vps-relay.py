import json,hashlib,base64,gzip,tempfile,time,urllib.request,urllib.parse,shlex,pwd,fcntl
root=P('/opt/taotao-crab')
data=root/'data'
unit=P('/etc/systemd/system/taotao-crab.service')
service='taotao-crab'
sites=P('/etc/nginx/sites-enabled')
def read(p):
    return p.read_text() if p.is_file() else ''
def digest(b):return hashlib.sha256(b).hexdigest()
def blocks(text):
    # Only one unambiguous TLS server can receive an include.
    for m in re.finditer(r'(?m)^\s*server\s*\{',text):
        depth=1
        for token in re.finditer(r'#[^\n]*|"(?:\\.|[^"])*"|\x27[^\x27]*\x27|[{}]',text[m.end():]):
            if token[0]=='{':depth+=1
            if token[0]=='}':depth-=1
            if not depth:
                end=m.end()+token.start()
                yield text[m.start():end],end
                break
def matching(text,port,domain):
    out=[]
    for block,end in blocks(text):
        if not re.search(r'\blisten\s+(?:[^;\s]+:)?'+str(port)+r'\s+[^;]*\bssl\b',block):continue
        if domain and not any(domain in row.split() for row in re.findall(r'\bserver_name\s+([^;]+);',block)):continue
        out.append((block,end))
    return out
def merge(text,port,domain):
    matches=matching(text,port,domain)
    if len(matches)!=1 or '/tt' in matches[0][0] or 'TAOTAO-CRAB-RELAY' in matches[0][0]:raise ValueError()
    i=matches[0][1]
    return text[:i]+'\n    # BEGIN TAOTAO-CRAB-RELAY\n    include /etc/nginx/snippets/taotao-crab-tt.conf;\n    # END TAOTAO-CRAB-RELAY\n'+text[i:]
def replace(p,text):
    fd,temp=tempfile.mkstemp(dir=p.parent)
    try:
        with os.fdopen(fd,'w') as f:f.write(text)
        shutil.copystat(p,temp);os.chown(temp,p.stat().st_uid,p.stat().st_gid)
        os.replace(temp,p)
    finally:P(temp).unlink(missing_ok=True)
def activate(a,b):
    # Linux renameat2 swaps entire directories without a missing path interval.
    import ctypes
    libc=ctypes.CDLL(None,use_errno=True)
    if libc.renameat2(-100,os.fsencode(a),-100,os.fsencode(b),2):raise OSError(ctypes.get_errno())
def health(backend,version):
    until=time.monotonic()+15
    while time.monotonic()<until:
        try:
            with urllib.request.build_opener(urllib.request.ProxyHandler({})).open('http://127.0.0.1:'+str(backend)+'/tt/healthz',timeout=min(1,max(.01,until-time.monotonic()))) as r:
                if json.load(r).get('version')==version:return
        except Exception:pass
        time.sleep(.25)
    raise TimeoutError()
def prepare_bundle(stage):
    for name in ('server','web'):
        tree=stage/name
        if not tree.is_dir() or tree.is_symlink():raise ValueError()
        for p in [tree,*tree.rglob('*')]:
            if p.is_symlink() or not (p.is_dir() or p.is_file()):raise ValueError()
            shutil.chown(p,user='taotao',group='taotao')
            p.chmod(0o755 if p.is_dir() else 0o644)
def prune_backups(current):
    # Keep this rollback and the most recent previous one. Never remove a
    # partial stage, a symlink or the original Nginx site backup.
    names={'server','web','backup-server','backup-web'}
    previous=[]
    for p in root.glob('.upgrade-*'):
        if p==current or p.is_symlink() or not p.is_dir():continue
        entries={child.name for child in p.iterdir()}
        if not entries:
            p.rmdir()
            continue
        if entries!=names:continue
        if all((p/n).is_dir() and not (p/n).is_symlink() for n in names):
            previous.append((p.stat().st_mtime_ns,p))
    for _,p in sorted(previous,reverse=True)[1:]:
        shutil.rmtree(p)
def switch(bundle,existing,backend,version):
    changed=[]
    try:
        for name in ['server','web']:
            dest=root/name
            if existing:activate(bundle/name,dest)
            else:(bundle/name).rename(dest)
            changed.append(name)
        if not existing:call('systemctl','daemon-reload')
        call('systemctl','restart',service)
        health(backend,version)
    except Exception:
        for name in reversed(changed):
            if existing:activate(bundle/name,root/name)
            else:(root/name).rename(bundle/name)
        if existing:call('systemctl','restart',service)
        raise
def configure_nginx(stage,shared,hits,port,domain,backend):
    edited=None;added=[]
    def new(p,text):
        p.parent.mkdir(parents=True,exist_ok=True)
        with p.open('x') as f:
            added.append(p);f.write(text)
    try:
        fragment='''location = /tt {return 301 /tt/;}
    location /tt/ {
        proxy_pass http://127.0.0.1:BACKEND;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_read_timeout 3600s;
        proxy_buffering off;
    }
    '''.replace('BACKEND',str(backend))
        active=call('nginx','-T')
        if not re.search(r'\bmap\s+\$http_upgrade\s+\$connection_upgrade\b',active):
            new(P('/etc/nginx/conf.d/taotao-crab-map.conf'),'map $http_upgrade $connection_upgrade { default upgrade; "" close; }\n')
        if shared:
            edited=hits[0];original=read(edited)
            shutil.copy2(edited,stage/'site.backup')
            new(P('/etc/nginx/snippets/taotao-crab-tt.conf'),fragment)
            replace(edited,merge(original,port,domain))
        else:
            cert=P('/etc/letsencrypt/live')/domain
            if not (cert/'fullchain.pem').is_file():
                if 80 in ports:raise ValueError()
                call('certbot','certonly','--non-interactive','--standalone','--agree-tos','--register-unsafely-without-email','-d',domain,timeout=100)
            site=P('/etc/nginx/sites-available/taotao-crab-relay.conf')
            new(site,f'server {{\n listen {port} ssl;\n server_name {domain};\n ssl_certificate {cert}/fullchain.pem;\n ssl_certificate_key {cert}/privkey.pem;\n'+fragment+'}\n')
            link=sites/site.name;link.symlink_to(site);added.append(link)
        call('nginx','-t');call('systemctl','reload','nginx')
    except Exception:
        if edited and (stage/'site.backup').exists() and read(edited)!=original:replace(edited,original)
        for p in reversed(added):p.unlink()
        raise
# inspection
existing=(root/'server/server.js').is_file()
if root.is_symlink() or any((root/k).is_symlink() for k in ['data','server','web']):stop()
node=shutil.which('node')
major=int(call(node,'--version').strip().lstrip('v').split('.')[0]) if node else 0
env={}
if existing:
    for pair in shlex.split(call('systemctl','show',service,'-p','Environment','--value')):
        k,_,v=pair.partition('=')
        if k in ('TT_PORT','TT_BASE','TT_ALLOWED_ORIGINS','TT_DATA_DIR','TT_HOST'):env[k]=v
    if env.get('TT_BASE','/tt').rstrip('/')!='/tt' or env.get('TT_DATA_DIR',str(data))!=str(data):stop()
    if env.get('TT_HOST','127.0.0.1')!='127.0.0.1':stop()
    backend=int(env.get('TT_PORT',18766))
else:
    if root.exists() or unit.exists() or call('systemctl','list-unit-files','taotao-crab.service','--no-legend',strict=False).strip():stop()
    backend=next(p for p in range(18766,19766) if p not in ports and p!=port)
paths=sorted(set(p.resolve() for p in [*sites.glob('*'),*P('/etc/nginx/conf.d').glob('*.conf')] if p.is_file()))
domain=d['domain']
if not existing and not domain:domain=d.get('defaultDomain','')
candidates=[]
for p in paths:
    for block,end in blocks(read(p)):
        if existing and ('/tt' in block or 'taotao-crab-tt.conf' in block):
            listen=re.search(r'\blisten\s+(?:[^;\s]+:)?(\d+)\s+[^;]*ssl',block)
            names=re.search(r'server_name\s+([^;]+);',block)
            if listen and names and (not domain or domain in names[1].split()):
                candidates.append((int(listen[1]),domain or names[1].split()[0]))
if existing and len(set(candidates))==1:port,domain=candidates[0]
if existing and not candidates and env.get('TT_ALLOWED_ORIGINS'):
    u=urllib.parse.urlsplit(env['TT_ALLOWED_ORIGINS'].split(',')[0]);port=u.port or 443;domain=u.hostname
if domain and not re.fullmatch(r'[a-zA-Z0-9.-]+',domain):stop()
shared=ports.get(port)=='nginx'
hits=[p for p in paths if matching(read(p),port,domain)]
conflict=not existing and (not shutil.which('nginx') or (port in ports and not shared) or (shared and len(hits)!=1) or (not shared and bool(hits)))
if existing and (not domain or len(set(candidates))>1 or not candidates and not env.get('TT_ALLOWED_ORIGINS')):conflict=True
if not existing and shared and not conflict:
    try:merge(read(hits[0]),port,domain)
    except ValueError:conflict=True
plan=dict(existing=existing,port=port,backend=backend,node=major,xray=xray,ports=ports,sites=len(paths),conflict=conflict,stamp=digest(''.join(read(p) for p in paths).encode()))
if d['action']=='inspect':reply(**plan)
if conflict or major<18 or json.loads(json.dumps(plan))!={k:v for k,v in d['before'].items() if k!='ok'}:stop()
lock=open('/run/lock/taotao-crab.deploy','w');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
blob=base64.b64decode(d['archive'],validate=True)
if digest(blob)!=d['digest']:stop()
contents=json.loads(gzip.decompress(blob))
if not existing:
    root.mkdir(mode=0o755)
    root.chmod(0o755)
stage=P(tempfile.mkdtemp(prefix='.upgrade-',dir=root))
for name,expected in contents['manifest']['files'].items():
    if not name.startswith(('server/','web/')) or '..' in P(name).parts:stop()
    b=base64.b64decode(contents['files'][name])
    if digest(b)!=expected:stop()
    dest=stage/name
    dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(b)
origin='https://'+domain+(':'+str(port) if port!=443 else '')
(stage/'server/relay-origin.json').write_text(json.dumps(origin))
if existing:
    for name in ['server','web']:
        shutil.copytree(root/name,stage/('backup-'+name),symlinks=True)
else:
    if not d['password']:stop()
    try:pwd.getpwnam('taotao')
    except KeyError:call('useradd','--system','--user-group','--no-create-home','--shell','/usr/sbin/nologin','taotao')
    data.mkdir(mode=0o700);shutil.chown(data,user='taotao',group='taotao')
    serviceText=read(stage/'server/taotao-crab.service').replace('/usr/local/bin/node',node).replace('TT_PORT=18766','TT_PORT='+str(backend)).replace('[Service]','[Service]\nEnvironment=TT_ALLOWED_ORIGINS='+origin)
    with unit.open('x') as f:f.write(serviceText)
def password():
    if d['password']:
        call('runuser','-u','taotao','--','env','TT_DATA_DIR='+str(data),node,str(root/'server/server.js'),'set-password','--stdin',stdin=d['password'].encode())
try:
    prepare_bundle(stage)
    switch(stage,existing,backend,d['version'])
    password()
    if not existing:
        call('systemctl','enable',service)
        firewall(port);firewall(80)
        configure_nginx(stage,shared,hits,port,domain,backend)
except Exception:
    if not existing:
        call('systemctl','disable','--now',service,strict=False)
        unit.unlink(missing_ok=True);call('systemctl','daemon-reload')
        root.rename(root.with_name('taotao-crab-failed-'+stage.name))
    raise
if existing:
    try:prune_backups(stage)
    except OSError:pass  # Cleanup must not invalidate a healthy deployment.
reply(version=d['version'],url='wss://'+origin[8:]+'/tt/ws/agent',token=read(data/'agent-token').strip())
