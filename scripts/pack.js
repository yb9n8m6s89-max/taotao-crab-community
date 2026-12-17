// 组装 macOS 应用：复制 Electron.app → dist/桃桃的螃蟹社区版.app，放入应用代码、图标并改写 Info.plist
// 注意：不能叫 Claude.app，会和官方 Claude 桌面版冲突
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {copyLibraryResources}=require('../src/expert-library');
const {copyVoiceEngine} = require('./pack-voice');
const {copyWakeEngine,refreshWakeManifest} = require('./pack-wake');

async function main(){
const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
require('./check-web-versions.cjs').check(root);
const candidate=process.argv.includes('--gpt-workbench');
const APP_NAME = candidate ? '小螃蟹' : '桃桃的螃蟹社区版';
const EXEC_NAME = 'TaotaoCrab';
const appDir = path.join(dist, APP_NAME + '.app');
const pkg = require(path.join(root, 'package.json'));

fs.rmSync(appDir, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
// ditto 能完整保留符号链接和权限
execFileSync('ditto', [path.join(root, 'node_modules/electron/dist/Electron.app'), appDir]);

const contents = path.join(appDir, 'Contents');
const resources = path.join(contents, 'Resources');
fs.rmSync(path.join(resources, 'default_app.asar'), { force: true });

// 应用代码 + 运行时依赖
const target = path.join(resources, 'app');
fs.mkdirSync(target, { recursive: true });
fs.cpSync(path.join(root, 'src'), path.join(target, 'src'), {
  recursive:true,filter:file=>!['login-window-test','login-window-test.js'].includes(path.basename(file))
});
require('./relay-bundle.cjs').build(root,path.join(target,'remote-bundle'));
copyLibraryResources(target);
for(const file of ['fresh/system.js','fresh/import.js','netguard-templates.js']){
 const dest=path.join(target,'installer',file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(root,'installer',file),dest);
}
fs.mkdirSync(path.join(target,'installer'),{recursive:true});
fs.copyFileSync(path.join(root,'installer','node-parser.js'),path.join(target,'installer','node-parser.js'));
// The public binary codec is shared with the phone and relay. Copy no server configuration.
fs.mkdirSync(path.join(target,'remote','web'),{recursive:true});
for(const shared of ['transport.js','speech-text.js'])fs.copyFileSync(path.join(root,'remote','web',shared),path.join(target,'remote','web',shared));
fs.mkdirSync(path.join(target, 'build'), { recursive: true });
for(const file of ['LICENSE','NOTICE'])fs.copyFileSync(path.join(root,file),path.join(target,file));
fs.copyFileSync(path.join(root,'node_modules/electron/LICENSE'),path.join(target,'LICENSE.electron'));
fs.copyFileSync(path.join(root,'node_modules/electron/dist/LICENSES.chromium.html'),path.join(target,'LICENSES.chromium.html'));
fs.mkdirSync(path.join(target,'build/native-sources'));
for(const file of ['speech-helper.swift','SpeechSessionState.swift','wake-capture.swift','voice-interrupt-mac-asr.swift'])fs.copyFileSync(path.join(root,'scripts',file),path.join(target,'build/native-sources',file));
for (const f of ['icon.png', 'logo-small.png', 'trayTemplate.png', 'trayTemplate@2x.png', 'speech-helper']) {
  fs.copyFileSync(path.join(root, 'build', f), path.join(target, 'build', f));
}
fs.chmodSync(path.join(target, 'build/speech-helper'), 0o755);
// Bundle the background window MCP so end users do not need Xcode or Homebrew.
execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-O', path.join(root, 'src/window-control/main.swift'), '-o', path.join(target, 'build/crab-window-mcp')], {
  env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: '13.0' }, stdio: 'inherit',
});
// Phone-initiated file previews use descriptor-relative openat rather than path re-resolution.
execFileSync('cc',['-std=c11','-D_DARWIN_C_SOURCE','-O2','-Wall','-Wextra','-Werror',path.join(root,'scripts','phone-file-helper.c'),'-o',path.join(target,'build','phone-file-helper')]);
// Models stay on the external cache disk. Only a previously built native CLI is bundled.
const localWhisper=path.join(root,'build','whisper-cli');
const whisperSource=process.env.CD_WHISPER_BIN || (fs.existsSync(localWhisper)?localWhisper:null);
const voiceBuild=copyVoiceEngine({source:whisperSource,license:process.env.CD_WHISPER_LICENSE || path.join(root,'build','whisper-LICENSE.txt'),target:path.join(target,'build')});
if(!voiceBuild.included) console.log('未提供Whisper引擎，本包的准确识别模式不可用；可另行配置语音引擎');
if(process.env.CD_WAKE_RUNTIME&&process.env.CD_WAKE_CAPTURE){
  await copyWakeEngine({runtimeDirectory:process.env.CD_WAKE_RUNTIME,captureBin:process.env.CD_WAKE_CAPTURE,
    workerPath:path.join(root,'scripts','voice-wake-worker.cjs'),interruptWorkerPath:path.join(root,'scripts','voice-interrupt-worker.cjs'),
    target:path.join(target,'build')});
}else {
  for(const file of ['voice-wake-worker.cjs','voice-interrupt-worker.cjs'])fs.copyFileSync(path.join(root,'scripts',file),path.join(target,'build',file));
  console.log('未附唤醒运行库，可在环境与登录中下载安装。');
}
// Interrupt whole-utterance Mac helper: same permission strings as speech-helper (no new plist keys).
const interruptAsr=path.join(root,'build','voice-interrupt-mac-asr');
if(fs.existsSync(interruptAsr)){fs.copyFileSync(interruptAsr,path.join(target,'build','voice-interrupt-mac-asr'));fs.chmodSync(path.join(target,'build','voice-interrupt-mac-asr'),0o755);}
else console.log('未找到本机转写 helper（先运行 zsh scripts/build-voice-interrupt.sh），Mac 声音打断后的开头保留不可用');
fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: pkg.name, productName: APP_NAME, ...(candidate?{crabWorkbench:true}:{}), version: pkg.version, main: pkg.main }, null, 2));
// The runtime is copied directly, so include proper-lockfile's runtime dependencies.
const lockDependencies = Object.keys(require('proper-lockfile/package.json').dependencies);
for (const dep of new Set([...Object.keys(pkg.dependencies), ...lockDependencies])) {
  fs.cpSync(path.join(root, 'node_modules', dep), path.join(target, 'node_modules', dep), { recursive: true, filter: (p) => !p.endsWith('.map') });
}

// 图标
fs.copyFileSync(path.join(root, 'build/icon.icns'), path.join(resources, 'electron.icns'));

// 重命名可执行文件与 Info.plist
fs.renameSync(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS', EXEC_NAME));
const plist = path.join(contents, 'Info.plist');
const set = (key, type, value) => {
  try { execFileSync('plutil', ['-remove', key, plist], { stdio: 'ignore' }); } catch {}
  execFileSync('plutil', ['-insert', key, type, value, plist]);
};
set('CFBundleExecutable', '-string', EXEC_NAME);
set('CFBundleName', '-string', APP_NAME);
set('CFBundleDisplayName', '-string', APP_NAME);
set('CFBundleIdentifier', '-string', candidate?'local.taotao.crab.gpt':'org.taotao.crab.community');
set('CFBundleShortVersionString', '-string', pkg.version.split('-')[0]);
set('CFBundleVersion', '-string', pkg.version.split('-')[0]);
set('LSApplicationCategoryType', '-string', 'public.app-category.developer-tools');
set('NSHumanReadableCopyright', '-string', 'Taotao Crab Community · Independent desktop workbench');
// 系统权限说明（语音输入、电脑控制、控制其他 App 时 macOS 会显示这些文字）
set('NSMicrophoneUsageDescription', '-string', '语音输入、聊天与可选唤醒需要麦克风。启用在线识别时，音频会发送至所选服务商。');
set('NSSpeechRecognitionUsageDescription', '-string', '桃桃的螃蟹需要语音识别来把你说的话转成文字。');
set('NSAppleEventsUsageDescription', '-string', '桃桃的螃蟹需要控制其他 App 来帮你完成任务（Mac 自动化）。');

// Local community builds are ad-hoc signed. Release signing and notarization are separate.
const identity='-';
execFileSync('codesign', ['--force', '--deep', '--sign', identity, appDir], { stdio: 'inherit' });
if(process.env.CD_WAKE_RUNTIME&&process.env.CD_WAKE_CAPTURE){
  // Signing changes native-addon bytes. Seal those final bytes, then only reseal
  // the outer application so its resources include the updated manifest.
  await refreshWakeManifest(path.join(target,'build','wake-runtime'));
  execFileSync('codesign',['--force','--sign',identity,appDir],{stdio:'inherit'});
}
console.log('打包完成：', appDir);
}
main().catch(error=>{console.error('打包失败：',error.message);process.exitCode=1;});
