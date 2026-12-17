'use strict';

// The desktop login and model requests must follow the same macOS network settings.
module.exports = function chatgptFetch(url, init) {
  if (process.type === 'browser' && process.versions.electron) {
    const { net } = require('electron');
    // Bearer-token requests must never attach Electron session cookies.
    return net.fetch(url, { ...init, credentials: 'omit' });
  }
  return fetch(url, init);
};
