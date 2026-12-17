'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
test('G4 changed web bytes require a new version even if the manifest hash was updated',()=>{
 const {validate}=require('../scripts/check-web-versions.cjs');const old={'app.js':{version:'v1',sha256:digest('old')}};
 assert.throws(()=>validate('<script src="./app.js?v=v1"></script>',{'app.js':Buffer.from('new')},{'app.js':{version:'v1',sha256:digest('new')}},old),/版本号/);
 assert.doesNotThrow(()=>validate('<script src="./app.js?v=v2"></script>',{'app.js':Buffer.from('new')},{'app.js':{version:'v2',sha256:digest('new')}},old));
 assert.throws(()=>validate('<script src="./app.js?v=v2"></script>',{'app.js':Buffer.from('new')},{'app.js':{version:'v2',sha256:digest('old')}},old),/内容/);
 assert.throws(()=>validate('<script src="./app.js"></script>',{'app.js':Buffer.from('old')},old),/版本号/);
});
test('G4 checked-in web release manifest covers every local JS and CSS reference',()=>{require('../scripts/check-web-versions.cjs').check(path.resolve(__dirname,'..'));});
