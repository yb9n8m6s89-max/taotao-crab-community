import os,subprocess,re,shutil,pathlib,sys,json
P=pathlib.Path
def call(*args,stdin=None,timeout=25,strict=True):
    r=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,input=stdin or b'',timeout=timeout,check=strict)
    return r.stdout.decode()
def stop():
    print(json.dumps(dict(ok=False)));sys.exit(0)
def reply(**kw):
    print(json.dumps(dict(ok=True,**kw)));sys.exit(0)
if not P('/run/systemd/system').is_dir() or not re.search(r'^ID="?((debian)|(ubuntu))"?$',P('/etc/os-release').read_text(),re.M):stop()
def listeners():
    ports={}
    for line in call('ss','-H','-tlnp').splitlines():
        fields=line.split()
        if len(fields)<4:continue
        name=re.search(r'\("([\w.-]+)"',line)
        ports[int(fields[3].rsplit(':',1)[1])]=name[1] if name else '占用'
    return ports
ports=listeners()
def firewall(port):
    if shutil.which('ufw') and 'Status: active' in call('ufw','status'):
        call('ufw','allow',str(port)+'/tcp')
    if shutil.which('firewall-cmd') and 'running' in call('firewall-cmd','--state',strict=False):
        for opt in [[],['--permanent']]:call('firewall-cmd',*opt,'--add-port='+str(port)+'/tcp')
xray=bool(call('systemctl','list-unit-files','xray*.service','crab-xray.service','--no-legend',strict=False).strip() or 'xray' in ports.values())
port=int(d['port'])
