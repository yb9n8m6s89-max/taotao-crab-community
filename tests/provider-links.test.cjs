'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {allowedProviderLink}=require('../src/provider-links');
test('额度：navigation accepts only exact catalog or configured HTTPS console links',()=>{
  const presets=[{consoleUrl:'https://vendor.example/console',navigationLinks:[{url:'https://vendor.example/docs'}]}];
  const configured=[{consoleUrl:'https://custom.example/usage',apiKey:'example-only-private'}];
  for(const url of ['https://vendor.example/console','https://vendor.example/docs','https://custom.example/usage'])assert.ok(allowedProviderLink(url,presets,configured));
  for(const url of ['http://vendor.example/docs','file:///tmp/a','javascript:alert(1)','https://evil.example','https://vendor.example/docs?invite=a','https://vendor.example@evil.example/docs','https://name:password@vendor.example/docs'])assert.equal(allowedProviderLink(url,presets,configured),false);
  assert.equal(allowedProviderLink('https://custom.example/?key=example-only-private',[],[{...configured[0],consoleUrl:'https://custom.example/?key=example-only-private'}]),false);
  assert.equal(allowedProviderLink('https://custom.example/%',[],configured),false);
});
