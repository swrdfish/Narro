# Changelog

What changed in each version of this fork of [Narro](https://github.com/swrdfish/Narro). Versions up
to 1.3.1 are the original project's; see its releases for those. [FORK_CHANGES.md](FORK_CHANGES.md)
explains the fork's changes in more depth.

## 1.9.0 (3 December 2026)

- The player names the fallback voice that is reading, including when fallback notices are turned off.
- **Usage & spend** in the settings counts the speech each voice made and how much you heard, by
  day and voice, with an estimated cost. Download the counts as CSV, or delete them. Previews a
  voice makes count too.
- Set a monthly spending limit. When it's reached, Narro can warn you, stop paid voices, or switch
  to a free fallback voice. Paid previews, prefetching and paid backup voices are held to the limit
  too, and a paid backup the limit would refuse is skipped rather than offered. Set to stop or
  switch, the limit holds back saved servers you haven't marked Free as well. If the limit can't
  be checked, nothing is sent to a paid voice, and the player says so with a way to retry.
- Set what a saved server costs: **Cost** in **Settings → Voices** is Unknown until you choose Free
  or Paid. Free holds only for the address it was set for; a changed address, whether edited, restored
  or synced, makes the server Unknown again. A server you add starts Unknown. The cost stays on this
  computer: backups and Chrome sync never carry it, and can't mark a server free.
- **Backups & sync**: download your preferences to a file and restore them, or keep them in step
  with Chrome sync. Saved servers go only when you choose. A restore leaves paid previews, asking
  before paid backups and your spending limit as they are unless you tick the box that lists those
  changes. Backup voices and anything that agrees to spend never sync.
- Export API keys to a file encrypted with a passphrase, and import them on another computer. A
  server's key goes only to a server at the address it was entered for.

## 1.8.0 (3 December 2026)

- Search voices from the popup, player or settings. Gemini's 30 built-in voices appear first,
  with Google's extended voice library available using your key. Filter by language and accent
  where the catalog provides them.
- Preview voices before choosing one. Free voices can preview automatically. Paid voices and
  local servers with unknown costs have separate opt-ins for automatic previews.
- Choose up to three fallback voices. When a voice fails, the player can continue at the same
  sentence and asks before using a paid or unknown-cost backup by default.
- Choose Kitten TTS 2 Nano in eight languages or Mini in 16. Both offer 4-bit and 8-bit weights.
  Mini reads Japanese using a dictionary bundled with the extension. Existing Nano 0.8 voices
  stay available. Non-English Piper voices use the multilingual phonemizer too.
- English in-browser voices now get their pronunciations from the same eSpeak NG as the other
  languages, whose exact source ships with each release. British English is unchanged. US English
  says the vowel in words like "four", "more" and "board" as in "horse", as current eSpeak NG does.
- English playback with Kokoro, Piper and Kitten Nano 0.8 works on Chrome 116 again. The old
  pronunciation library could leave these voices waiting for audio. Kitten TTS 2 also benefits
  when it encounters a word outside its dictionary.
- Pausing as audio starts or resumes keeps your place. Resuming uses the existing clip.
  Opening the popup during a seek shows the latest reading position.
- Pressing **Lock now** while a vault setting is being saved locks the keys when that save finishes.
- Supertonic and Piper preview the chosen language. The chooser names the Kitten model alongside
  its voice.

The extension is the `narro-1.8.0.zip` download. The separate
`narro-espeak-source-1.8.0.tar.gz` archive contains the source and build scripts for the bundled
pronunciation engine. Both downloads have SHA-256 checksums and GitHub build attestations.

## 1.7.0 (3 December 2026)

- If you change voices or switch saved servers while Chrome is asking for access, granting the
  earlier request no longer switches you back.
- The on-page player can be dragged or moved with the arrow keys from its handle. Pressing the
  handle opens **Position**, to put it at the bottom centre or in a corner, where it stays when the
  window changes size. Its place is saved immediately for each host name, including when you leave
  the page straight after a move. Double-click or Home forgets it for that site. It can be minimised to a play
  button that shows how much has been read.
- A position bar under the player is split into the page's paragraphs, for web pages, selections
  and Kindle. Clicking a part, or moving along it with the arrow keys and pressing Enter, reads from
  the start of that paragraph. Previous and next still step one sentence. The popup can jump to a
  paragraph too.
- When a voice fails, a card says what happened and offers what can be done: try again, open the
  settings, or switch to a free voice that runs on this computer. **Copy details** copies a short
  bug report of known facts only (Narro and Chrome versions, the engine, a listed model or voice,
  the kind of problem and HTTP status). It never includes keys, addresses, server messages, saved
  names or what you're reading.
- A new popup for reading: read the page or just the selection (with its word count and reading
  time), pause, stop, jump to the start of any paragraph, and change the voice, its model, the
  saved server and the speed. When something stops a voice (no key, locked keys, access Chrome
  hasn't given), the popup says so and offers the way out.
- A full settings page in a tab, with sections for Voices, Reading, API keys and Shortcuts & help.
  Voice engines are cards that say what each costs (from the chosen model's price, and for
  ElevenLabs its rate per 1,000 characters), whether it works offline and what it downloads; a
  local server's cost is shown as unknown. The arrow keys move between the cards and Space or Enter
  chooses one, so looking never asks Chrome for access. API keys lists every saved key, without
  showing it, with Delete. Feedback now goes to the fork's issues.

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
