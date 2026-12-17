'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { signAliyun, signVolcengine, signTencent, buildBillingRequest } = require('../src/helpers/billing');
const credentials = {accessKeyId:'example-id', secretAccessKey:'example-secret'};
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

test('额度：Aliyun ACS3 matches the official published signature vector', () => {
  // https://help.aliyun.com/en/sdk/product-overview/v3-request-structure-and-signature
  // These literal YourAccessKey* values are the official non-secret example.
  const result = signAliyun({host:'ecs.cn-shanghai.aliyuncs.com', method:'POST', action:'RunInstances', version:'2014-05-26',
    query:{ImageId:'win2019_1809_x64_dtc_zh-cn_40G_alibase_20230811.vhd',RegionId:'cn-shanghai'},
    now:Date.parse('2023-10-26T10:22:32Z'), nonce:'3156853299f313e23d1673dc12e1703d',
    credentials:{accessKeyId:'YourAccessKeyId',secretAccessKey:'YourAccessKeySecret'}});
  assert.equal(hash(result.canonical), '7ea06492da5221eba5297e897ce16e55f964061054b7695beedaac1145b1e259');
  assert.match(result.init.headers.Authorization, /Signature=06563a9e1b43f5dfe96b81484da74bceab24a1d853912eee15083a6f0f3283c0$/);
});

test('额度：Volcengine canonical request matches the official GET balance vector', () => {
  // https://docs.volcengine.com/docs/VideoLIVE/Signaturemethod?lang=en
  const r=signVolcengine({credentials,now:Date.parse('2025-03-29T18:09:37Z')});
  assert.equal(hash(r.canonical),'43171c1658c64b5db55c58d54988a4598d2d09a5613136beaa5eef40eae6e2c1');
  assert.match(r.init.headers.Authorization,/20250329\/cn-beijing\/billing\/request, SignedHeaders=host;x-date, Signature=[a-f0-9]{64}$/);
});

test('额度：Tencent canonical request matches official escaped-Unicode example and uses UTC', () => {
  // https://cloud.tencent.com/document/product/1547/72816 (secret is redacted; verify its published canonical hash).
  const body='{"Limit": 1, "Filters": [{"Values": ["\\u672a\\u547d\\u540d"], "Name": "instance-name"}]}';
  const r=signTencent({credentials,now:1551113065000,host:'cvm.tencentcloudapi.com',service:'cvm',action:'DescribeInstances',version:'2017-03-12',body});
  assert.equal(hash(r.canonical),'7019a55be8395899b900fb5564e4200d984910f34794a27cb3fb7d10ff6a1e84');
  assert.match(r.init.headers.Authorization,/2019-02-25\/cvm\/tc3_request/);
  assert.equal(r.init.headers['X-TC-Timestamp'],'1551113065');
});

test('额度：balance builders fix the official endpoint, action and version without putting secrets in URLs', () => {
  const expected={'aliyun-cn':'business.aliyuncs.com','aliyun-intl':'business.ap-southeast-1.aliyuncs.com','volcengine-cn':'billing.volcengineapi.com','tencent-cn':'billing.tencentcloudapi.com','tencent-intl':'billing.intl.tencentcloudapi.com'};
  for(const [adapter,host] of Object.entries(expected)) {
    const r=buildBillingRequest(adapter,{baseUrl:'https://attacker.invalid',balanceAuth:credentials},0);
    assert.equal(new URL(r.url).hostname,host);
    assert.equal(new URL(r.url).protocol,'https:');
    assert.ok(!r.url.includes(credentials.accessKeyId));
    assert.ok(!JSON.stringify(r).includes(credentials.secretAccessKey));
    if(adapter.startsWith('aliyun')){assert.equal(r.init.headers['x-acs-action'],'QueryAccountBalance');assert.equal(r.init.headers['x-acs-version'],'2017-12-14');}
    if(adapter.startsWith('tencent')){assert.equal(r.init.headers['X-TC-Action'],'DescribeAccountBalance');assert.equal(r.init.headers['X-TC-Version'],'2018-07-09');assert.equal(r.init.body,'{}');}
  }
  assert.throws(()=>buildBillingRequest('custom',{balanceAuth:credentials}),/不支持/);
  assert.throws(()=>buildBillingRequest('aliyun-cn',{}),/余额查询密钥/);
});
