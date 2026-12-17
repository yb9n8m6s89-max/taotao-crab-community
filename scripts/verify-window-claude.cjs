// Pass an absolute native Claude Code executable (not a launcher that resets
// HOME). Uses only fake API credentials and the project's loopback model proxy.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const {spawn, execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const {startProxy} = require('../src/helpers/proxy');
const {createChatGPTAccount,PLAN_ID} = require('../src/chatgpt-account');

async function verify(cli) {
  assert.ok(cli && path.isAbsolute(cli), 'Pass the absolute path of the native Claude CLI');
  assert.match(execFileSync('file', ['-b',cli], {encoding:'utf8'}), /Mach-O/);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crab-claude-mac-')));
  const bundle = 'local.crab.test.claude' + process.pid;
  const app = path.join(dir, 'Fixture.app/Contents'), bin = path.join(app, 'MacOS/fixture');
  const native = path.join(dir, 'crab-window-mcp');
  const source = path.join(dir, 'main.swift');
  const model = 'gpt-fixture', marker = 'FIXTURE_GUI_VERIFIED';
  const restartPath = '/restart/' + randomUUID();
  let fixture, proxy, api, cliChild, error, step = 0, target, field, button, imageBytes, expiredWindow;
  const version = execFileSync(cli, ['--version'], {encoding:'utf8', env:{PATH:'/usr/bin:/bin',HOME:dir,CLAUDE_CONFIG_DIR:dir}}).trim();
  const launch = async () => {
    fixture = spawn(bin, [], {stdio:['ignore','pipe','pipe']});
    assert.match(String((await once(fixture.stdout, 'data'))[0]), /READY/);
  };
  const stopFixture = async () => {
    if (!fixture || fixture.exitCode !== null || fixture.signalCode) return;
    const exited = once(fixture, 'exit');
    fixture.kill('SIGKILL');
    await exited;
  };
  const named = (name, args) => ({name:'mcp__window__' + name, args});
  const state = output => {
    try {return JSON.parse(output);}
    catch {throw Error('Invalid tool result at turn ' + step + ': ' + String(output).slice(0,300));}
  };
  function next(body, port) {
    const latest = body.input.filter(i => i.type === 'function_call_output').at(-1);
    const out = latest?.output;
    const read = () => named('read_window', {window:target});
    const list = () => named('list_windows', {bundle_id:bundle});
    const parseWindows = () => {
      const windows = state(out);
      assert.equal(windows.length, 2);
      target = windows.find(w => w.title === 'Crab Fixture 0').window;
    };
    const parseControls = () => {
      const rows = state(out).elements;
      field = rows.find(e => e.editable).element;
      button = rows.find(e => e.pressable && e.title === 'Save').element;
    };
    switch (++step) {
      case 1: return list();
      case 2: parseWindows(); expiredWindow = target; return read();
      case 3: parseControls(); return named('set_text', {window:target,element:field,text:'GUI test'});
      case 4: assert.match(out, /action accepted/); return named('press', {window:target,element:button});
      case 5: assert.match(out, /action accepted/); return read();
      case 6:
        assert.ok(state(out).elements.some(e => e.value === 'Broken: GUI test'), 'Bug must be visible in the real window');
        return {name:'Read', args:{file_path:source}};
      case 7: assert.match(out, /Broken: /); return {name:'Edit', args:{file_path:source, old_string:'"Broken: "', new_string:'"Saved: "'}};
      case 8:
        assert.ok(fs.readFileSync(source,'utf8').includes('"Saved: "'), 'Claude Edit must change the source');
        return {name:'Bash',args:{command:'xcrun swiftc main.swift -o next-fixture && /usr/bin/curl -fsS -X POST http://127.0.0.1:' + port + restartPath, description:'Rebuild and restart only the fixture app'}};
      case 9: assert.match(out, /fixture restarted/); return list();
      case 10: parseWindows(); assert.notEqual(target, expiredWindow); return read();
      case 11: parseControls(); return named('set_text', {window:target,element:field,text:'GUI test'});
      case 12: assert.match(out, /action accepted/); return named('press', {window:target,element:button});
      case 13: assert.match(out, /action accepted/); return read();
      case 14:
        assert.ok(state(out).elements.some(e => e.value === 'Saved: GUI test'), 'Fix must be visible after restart');
        return named('screenshot',{window:target});
      case 15: {
        const image = Array.isArray(out) && out.find(i => i.type === 'input_image');
        assert.ok(image, 'Screenshot must reach the Responses API fixture as image content');
        const bytes = Buffer.from(image.image_url.split(',')[1], 'base64');
        assert.equal(bytes.readUInt16BE(0),0xffd8);
        imageBytes = bytes.length;
        return {text:marker};
      }
      default: throw Error('Unexpected extra model turn ' + step);
    }
  }
  try {
    fs.mkdirSync(path.join(app,'MacOS'),{recursive:true});
    fs.writeFileSync(path.join(app,'Info.plist'), `<plist version="1.0"><dict><key>CFBundleExecutable</key><string>fixture</string><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
    const original = fs.readFileSync(path.join(__dirname,'../tests/fixtures/window-control/main.swift'),'utf8');
    fs.writeFileSync(source, original.replace('"Saved: "', '"Broken: "'));
    execFileSync('xcrun', ['swiftc',source,'-o',bin]);
    execFileSync('xcrun', ['swiftc','-swift-version','5','-O',path.join(__dirname,'../src/window-control/main.swift'),'-o',native]);
    fs.writeFileSync(path.join(dir,'mcp.json'), JSON.stringify({mcpServers:{window:{type:'stdio',command:native,args:[]}}}));
    await launch();
    api = http.createServer(async (req,res) => {
      try {
        if (req.url === restartPath && req.method === 'POST') {
          await stopFixture();
          fs.renameSync(path.join(dir,'next-fixture'),bin);
          await launch();
          return res.end('fixture restarted');
        }
        assert.equal(req.url, '/v1/responses');
        let raw=''; for await (const buf of req) raw += buf;
        const body = JSON.parse(raw);
        assert.equal(body.stream,true);
        assert.equal(body.store,false);
        assert.equal(body.tools[0].type,'namespace');
        assert.equal(body.tools[0].name,'crab');
        const action = next(body,api.address().port);
        const callId = 'call_test_' + step;
        const item = action.name
          ? {type:'function_call', id:'fc_'+step, call_id:callId,namespace:'crab',name:action.name,arguments:JSON.stringify(action.args)}
          : {type:'message',role:'assistant',content:[{type:'output_text',text:action.text}]};
        if(action.name) assert.ok(body.tools[0].tools.some(t=>t.name===action.name), 'CLI did not advertise ' + action.name);
        const response = {id:'resp_'+step,status:'completed',output:[item],usage:{input_tokens:20,output_tokens:10}};
        if(!body.stream){res.setHeader('content-type','application/json');return res.end(JSON.stringify(response));}
        const events = action.name
          ? [{type:'response.output_item.added',output_index:0,item:{...item,arguments:''}},{type:'response.function_call_arguments.delta',output_index:0,delta:item.arguments}]
          : [{type:'response.output_text.delta',delta:action.text}];
        events.push({type:'response.completed',response});
        res.setHeader('content-type','text/event-stream');
        res.end(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
      } catch(e) {error ||= e;res.writeHead(400);res.end('fixture failure');}
    });
    api.listen(0,'127.0.0.1');await once(api,'listening');
    const profile='fixture-account';
    const account=createChatGPTAccount({
      client:{
        async getSession(){return {status:'connected',sharing:true,profileId:profile};},
        async listModels(){return [{slug:model,displayName:'Fixture',supportsVision:true}];},
        async withSession(fn,signal){return fn('fixture-only',signal,profile);}
      },
      fetchImpl(url,options){
        assert.equal(url,'https://api.openai.com/v1/responses');
        return fetch('http://127.0.0.1:'+api.address().port+'/v1/responses',options);
      }
    });
    proxy = await startProxy(id=>id===PLAN_ID ? account.provider() : null);
    const env = {PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:dir,TMPDIR:dir,CLAUDE_CONFIG_DIR:path.join(dir,'config'),
      ANTHROPIC_API_KEY:'fixture-only',ANTHROPIC_BASE_URL:'http://127.0.0.1:'+proxy.port+'/p/'+proxy.token+'/'+PLAN_ID+'/profile/'+profile,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1'};
    const args = ['--bare','--setting-sources','','--strict-mcp-config','--mcp-config','mcp.json','--no-session-persistence','--model',model,'--tools','Read,Edit,Bash','--allowedTools','Read,Edit,Bash,mcp__window','--permission-mode','acceptEdits','--output-format','json','-p','Fix the save label in the provided fixture and verify it through its window.'];
    cliChild = spawn(cli,args,{cwd:dir,env,timeout:85000,stdio:['ignore','pipe','pipe']});
    let output='', stderr='';
    cliChild.stdout.on('data',b=>output+=b);cliChild.stderr.on('data',b=>stderr+=b);
    const [code] = await once(cliChild,'exit');
    if (error) throw error;
    assert.equal(code,0,'Claude exited at turn '+step+' '+stderr.slice(-250)+' '+output.slice(-450));
    assert.equal(JSON.parse(output).result,marker);
    assert.equal(step,15);
    console.log('PASS '+version+' → ChatGPT account transport → simulated GPT Responses: reproduced Broken: GUI test, Claude Read/Edit/Bash rebuilt and restarted fixture, observed Saved: GUI test, single-window JPEG delivered ('+imageBytes+' bytes); '+step+' model turns.');
  } finally {
    cliChild?.kill();await stopFixture();
    for(const server of [proxy?.server,api])if(server){server.closeAllConnections();server.close();}
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
verify(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1;});
