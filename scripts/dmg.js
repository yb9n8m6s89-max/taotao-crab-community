// 生成本地社区版测试镜像和 SHA-256 校验文件
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const APP_NAME = '桃桃的螃蟹社区版';
const app = path.join(root, `dist/${APP_NAME}.app`);
if (!fs.existsSync(app)) throw new Error('请先运行 npm run pack');

const stage = path.join(root, 'dist/dmg-stage');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
execFileSync('ditto', [app, path.join(stage, `${APP_NAME}.app`)]);
fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
fs.writeFileSync(
  path.join(stage, '安装说明.txt'),
  [
    APP_NAME+' '+pkg.version,
    '本地测试构建，未通过 Apple 公证。请勿从不明来源安装或关闭系统保护。',
    '仅在信任源码并验证来源后使用，保留原有私人版。请先在临时工作区测试。',
    '使用说明和对应源码：'+pkg.homepage,
  ].join('\n')
);
const out = path.join(root, `dist/${APP_NAME}-${pkg.version}.dmg`);
fs.rmSync(out, { force: true });
execFileSync('hdiutil', ['create', '-volname', APP_NAME, '-srcfolder', stage, '-ov', '-format', 'UDZO', out], { stdio: 'inherit' });
fs.rmSync(stage, { recursive: true, force: true });
const hash = require('node:crypto').createHash('sha256');
const input=fs.createReadStream(out);
input.on('data', data=>hash.update(data));
input.on('end', ()=>{
  fs.writeFileSync(path.join(root,'dist','SHA256SUMS.txt'), hash.digest('hex')+'  '+path.basename(out)+'\n');
  console.log('安装包已生成：',out);
});
