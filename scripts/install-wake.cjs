'use strict';
const installer=require('../src/voice/install-wake');
if(require.main===module){const [destination,modelDirectory]=process.argv.slice(2);installer.installWake({destination,modelDirectory}).then(v=>console.log(JSON.stringify(v)),e=>{console.error(e.message);process.exitCode=1;});}
module.exports=installer;
