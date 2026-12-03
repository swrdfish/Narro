# Changelog

What changed in each version of this fork of [Narro](https://github.com/swrdfish/Narro). Versions up
to 1.3.1 are the original project's; see its releases for those. [FORK_CHANGES.md](FORK_CHANGES.md)
explains the fork's changes in more depth.

## 1.6.0 (3 December 2026)

- Pin the downloads for Kokoro, Supertonic, Piper and Kitten to specific revisions. Narro checks
  each file against its bundled SHA-256 before loading it, including previously cached files.
- Release the in-browser model after five idle minutes. The full settings page lets you change
  the delay or keep the model loaded. The next passage uses the cached model files.
- Add Eleven v4 and Eleven v4 Turbo. The picker shows their rates of $0.08 and $0.04 per
  1,000 characters alongside estimates per minute based on 1,000 characters of narration.
  Prices and scheduled changes wrap in the picker. Existing Turbo v2.5 selections move to Flash v2.5.
- The picker updates prices and removes retired models at local midnight or when settings reopen
  after sleep. It keeps the dropdown open and preserves edits in progress.
- Move provider and saved-server keys out of speech preferences. Keys can be remembered on this
  device, kept for one browser session, or encrypted with a passphrase.
- The project website directs readers to the fork's release ZIP and explains unpacked installation.
  The site no longer loads the original project's analytics.

## 1.5.0 (1 December 2026)

### Added

- **Local server: saved servers.** Save several servers, or the same server with different models,
  each with its own name, voice list and chosen voice, and switch between them from the popup's
  **Server** list. Set them up on the settings page with **Add server** and **Delete**.
- **Local server: servers on other computers.** The server can be on another computer on your
  network, or at an https:// address. Chrome asks once for access to its address.
- **Local server: Test server**, on the settings page. It checks the server answers, has it speak a
  sentence and plays it, or shows the server's own error, such as an unknown voice.

### Fixed

- Saved settings can no longer reach the built-in object prototypes (found by CodeQL), and a retry
  never waits more than 10 seconds, whatever a server asks for.
- Dependencies with security alerts updated: `puppeteer-core` 25, and `sharp` and `tar` overridden to
  fixed versions. None of them is part of the built extension.

### Changed

- Releases are built by GitHub from the repository's code, with a checksum file and a provenance
  attestation, and their notes come from this changelog.

## 1.4.0 (1 December 2026)

The first release of this fork.

### Added

- **Read just the selection.** Select text, then press **Read selection** in the toolbar popup (the
  main button changes when text is selected) or right-click → **Read selection aloud**. Narro reads
  exactly what's highlighted, even outside the main article, stops at its end, and leaves the
  page's saved position alone.
- **The 2026 speech models.** OpenAI's `gpt-realtime-2.1-mini` (the new default) and
  `gpt-realtime-2.1`, and Google's Gemini 3.8 Flash TTS and Flash-Lite TTS.
- **Cost per minute in the model picker**, with the date each later price starts.
- **Models retire on schedule.** A model past its shutdown date leaves the picker, and a saved choice
  moves to its replacement. `tts-1` and `tts-1-hd` move to `gpt-realtime-2.1-mini`, and
  `gpt-4o-mini-tts` goes on 6 January 2027.
- **Local server: your own voice names.** A Voices field takes the names your server accepts,
  separated by commas (a blend such as `af_bella+af_sky` counts as one), and Voice is now a dropdown
  of those and any the server reports. Model is a text box, so any model name can be entered.

### Changed

- **The Realtime models read a whole paragraph per request,** up to 1,000 characters, so a paragraph
  is spoken as one thought. Longer paragraphs are split at sentence ends into parts of about equal
  length. Other voices keep requests of up to four sentences or 400 characters.
- **New default voices:** Leda for Gemini 3.8 Flash TTS (the Gemini engine and OpenRouter), and marin
  for the OpenAI Realtime models. A voice you've already chosen is kept.
- **Local server:**
  - Voice and model lookups send the API key when one is set, and give up after 5 seconds.
  - Error messages show the server's own text, such as an unknown voice.
  - Editing the voice list or an API key no longer restarts the sentence being read.
- **Install from an unpacked build.** This fork isn't on the Chrome Web Store. See
  [Install](README.md#install).

### Fixed

- **OpenAI Realtime stopped after the first passage** with "Ephemeral token already used". Each
  session now gets its own temporary key, as OpenAI requires.
- **The popup's settings were off-centre and cut off on the right** when a long model name was
  chosen.
- **The build wrote broken paths on Windows.**

### Removed

- **OpenAI's GPT-Live models.** For reading aloud they were slower, dearer and less exact than the
  Realtime models. A saved GPT-Live choice moves to `gpt-realtime-2.1-mini`. See
  [FORK_CHANGES.md](FORK_CHANGES.md#gpt-live-not-offered).
