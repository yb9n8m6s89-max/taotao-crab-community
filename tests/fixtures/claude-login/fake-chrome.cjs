'use strict';

// Stand-in for the isolated Chrome launch during packaged-app UI acceptance.
// The state parameter decides whether the test "user" approves, declines, or
// simply closes the window without submitting anything.
const args = process.argv.slice(2);
const target = new URL(args[args.length - 1]);
const state = target.searchParams.get('state');
if (!/^https:$/.test(target.protocol)) process.exit(5);
if (state === 'cancel') process.exit(0);
const callback = target.searchParams.get('redirect_uri');
fetch(callback + '?code=fake&state=' + encodeURIComponent(state))
  .then(reply => process.exit(reply.ok ? 0 : 3))
  .catch(() => process.exit(4));
