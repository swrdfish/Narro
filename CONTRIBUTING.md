# Contributing to Narro

Thanks for helping! Bug reports, fixes and new voice engines are all welcome.

## Getting started

```sh
npm install
npm run build      # builds the extension into dist/ (or: npm run watch)
npm test           # runs the test suite (Node's test runner + jsdom)
```

Load `dist/` at `chrome://extensions` with **Developer mode** on, then **Load unpacked**. After a
rebuild, click the reload icon on Narro's card, then reload the tab you're testing on.

## Making changes

- Keep changes focused, and include tests for behaviour changes (`test/*.test.js`). Pure logic
  lives in small modules (for example `src/chunks.js`, `src/positions.js`, `src/progress.js`) so it
  can be tested without a browser.
- Match the existing code style: plain ES modules, no framework, comments explaining *why*.
- Use synthetic credentials for tests. The extension manages real keys through the key vault
  in `src/secrets.js`. Preferences, logs and fixtures must stay free of real credentials.
- Model and voice lists live in `src/models.json`. Adding a model there needs no code change;
  `test/models.test.js` checks the format. In-browser voices download only files pinned in
  `src/model-pins.json` (an upstream commit and a SHA-256 per file), so after adding a Piper voice,
  or to move a model to a newer upstream commit, run `node scripts/pin-models.mjs` and commit the
  result; `test/model-integrity.test.js` fails until every voice is pinned.
- Run `npm test` and `npm run build` before opening a pull request. CI runs both.

## Reporting bugs

[Open an issue](https://github.com/swrdfish/Narro/issues) with your Chrome version, the voice engine, what you expected and what happened. If
the player showed an error, click it and use **Copy** to include the details. Please don't paste API
keys, and don't paste text from paid or copyrighted books.
