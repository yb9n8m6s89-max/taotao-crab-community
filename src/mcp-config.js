'use strict';
const crypto = require('node:crypto');
const {atomicWriteJson} = require('./atomic-file');

function writePrivateMcp(file, servers, childEnv) {
  // Claude expands ${VAR} in headers and env. Keep literal values in the child only.
  const safe=structuredClone(servers);
  for(const server of Object.values(safe)) {
    for(const field of ['headers','env']) {
      for(const [key,value] of Object.entries(server[field] || {})) {
        if(typeof value!=='string' || value.includes('${')) continue;
        const name='CD_MCP_SECRET_'+crypto.randomBytes(12).toString('hex').toUpperCase();
        childEnv[name]=value;
        server[field][key]='${'+name+'}';
      }
    }
  }
  atomicWriteJson(file,{mcpServers:safe},{backup:false});
}
module.exports={writePrivateMcp};
