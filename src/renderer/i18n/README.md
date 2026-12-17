# Interface language

`zh.js` and `en.js` contain fixed interface copy. The default is `zh`, independent of OS/browser language. `index.js` updates explicitly bound DOM properties without reloading the page. Text is written with `textContent`/text nodes; interpolated values are never parsed as HTML.

Use `text: () => tr('固定文案')` with the existing element helpers, or `UII18n.bind(node, 'textContent', () => UII18n.t('固定文案'))`. Keep user messages, assistant replies, filenames, handoff plans, and user titles out of translation lookup. Element suppliers may return a DOM node; the node's own text bindings update in place. Do not replace input values or rebuild open forms on a language change.

The desktop persists `config.language`. Phones keep `tt.language` (`follow`, `zh`, or `en`) locally and remember the last desktop language for an offline refresh. The language setting is separate from chat data. The desktop state packet's optional `language` field defaults to Chinese on older peers. Native menus and the voice surface use the same dictionary.

After editing these files, run `node scripts/sync-ui-i18n.cjs`, then update the phone's resource versions and SHA256 values in `remote/web/release-versions.json` and matching `index.html` query strings. `tests/interface-language*.test.cjs` check table coverage, interpolation, persistence fixtures, unchanged conversation text, and Chromium layout.
