'use strict';
// Loaded only by the synthetic child fixture. IPC reports numbers, never messages or credentials.
const serverPath=require.resolve('../server/server');
setInterval(()=>{
 const module=require.cache[serverPath];
 if(process.send)process.send({at:Date.now(),memory:process.memoryUsage(),maxRSS:process.resourceUsage().maxRSS,
   budget:module?.exports.transportStats?.() || null});
},20).unref();
