'use strict';
// Update the manifest only after reviewing the provenance and visible contents.
const {createHash} = require('node:crypto');
const expected = require('./community-artwork.json');
const inScope = file => file.startsWith('docs/screenshots/') ||
  /\.(png|jpe?g|gif|webp|avif|svg|icns|ico|bmp|tiff?|heic|mov|mp4|webm)$/i.test(file);

module.exports = function checkArtwork(files, read, fail) {
  for (const file of files) {
    if (!inScope(file)) continue;
    if (!Object.hasOwn(expected, file)) {
      fail(file, 'unreviewed artwork or screenshot');
    } else if (createHash('sha256').update(read(file)).digest('hex') !== expected[file]) {
      fail(file, 'artwork changed since review');
    }
  }
  for (const file of Object.keys(expected)) {
    if (!files.has(file)) fail(file, 'reviewed artwork missing');
  }
};
