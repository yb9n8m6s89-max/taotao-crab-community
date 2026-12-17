// Build the macOS icon from the reviewed community artwork, never from a vendor mark.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const out=path.join(__dirname,'../build');
const png=path.join(out,'icon.png');
  const set = path.join(out, 'icon.iconset');
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set);
  for (const s of [16, 32, 128, 256, 512]) {
    execFileSync('sips', ['-z', String(s), String(s), png, '--out', path.join(set, `icon_${s}x${s}.png`)]);
    execFileSync('sips', ['-z', String(s * 2), String(s * 2), png, '--out', path.join(set, `icon_${s}x${s}@2x.png`)]);
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(out, 'icon.icns')]);

  fs.rmSync(set, {recursive:true,force:true});
