'use strict';
// The phone serves its own static tree; keep its copy identical to the desktop source.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),target=path.join(root,'remote/web/i18n');
fs.mkdirSync(target,{recursive:true});
for(const file of ['zh.js','en.js','index.js'])fs.copyFileSync(path.join(root,'src/renderer/i18n',file),path.join(target,file));
console.log('Synced desktop and phone interface dictionaries. Update web release versions after changing them.');
