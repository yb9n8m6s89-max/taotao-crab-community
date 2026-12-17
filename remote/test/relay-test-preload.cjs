'use strict';

// Only loaded by isolated test child processes; production has no test switches.
if (process.env.TT_TEST_FAST_HEARTBEAT === '1') {
  const interval = global.setInterval;
  global.setInterval = (fn, ms, ...args) => interval(fn, ms === 25000 ? 50 : ms, ...args);
}

if (process.env.TT_TEST_ASYNC_SCRYPT === '1') {
  const crypto = require('node:crypto');
  const scrypt = crypto.scrypt;
  crypto.scryptSync = () => { throw new Error('同步密码校验会阻塞服务'); };
  crypto.scrypt = (...args) => {
    const callback = args.pop();
    scrypt(...args, (err, key) => setTimeout(() => callback(err, key), 250));
  };
}

if (process.env.TT_TEST_PUSH_PORT) {
  const https = require('node:https');
  const request = https.request;
  https.request = (url, options, callback) => {
    const target = new URL(url);
    if (target.origin !== 'https://fcm.googleapis.com') throw new Error('测试禁止访问非合成推送目标');
    return request({ ...options, hostname: '127.0.0.1', port: Number(process.env.TT_TEST_PUSH_PORT),
      path: target.pathname + target.search, servername: 'fcm.googleapis.com' }, callback);
  };
}
