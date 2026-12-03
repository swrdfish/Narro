<div align="center">

<img src="icons/narro.svg" width="88" height="88" alt="">

# Narro

**Read any web page aloud with on device AI voices. Supports Kindle online reader.**

[Install](#install) · [Features](#features) · [Privacy](#privacy) · [Report an issue](https://github.com/jayjay181818/Narro/issues) · [Changelog](CHANGELOG.md) · [What this fork changes](FORK_CHANGES.md)

[![Tests](https://github.com/jayjay181818/Narro/actions/workflows/test.yml/badge.svg)](https://github.com/jayjay181818/Narro/actions/workflows/test.yml) · [Licences and third-party notices](THIRD_PARTY_NOTICES.md)

</div>

> **This is a fork of [swrdfish/Narro](https://github.com/swrdfish/Narro).** It adds the speech models OpenAI and Google released in 2026, shows what each model costs, retires models on schedule and can read just the text you select. It is not on the Chrome Web Store: download it from [Releases](https://github.com/jayjay181818/Narro/releases) or build it, then load it as an unpacked extension, see [Install](#install). [What's different, and why](FORK_CHANGES.md)

Narro is a Chrome extension that reads the page you're on and highlights each sentence as it's
spoken. Use a cloud voice with your own API key, or a voice that runs entirely in your browser,
with no account and no server. It also supports Kindle Online Reader.

<p align="center">
  <a href="https://swrdfish.github.io/Narro/"><img src="docs/demo-readme.jpg" width="720" alt="Watch the demo: Narro reads a short story aloud and highlights each sentence"></a>
  <br>
  <sub>Watch a demo</sub>
</p>

<table>
  <tr>
    <td width="68%"><img src="docs/player.png" alt="Narro reading an article: the current sentence is highlighted and a floating player sits at the bottom of the page"></td>
    <td width="32%"><img src="docs/popup.png" alt="Narro's popup: what's being read, with pause, stop and a bar of paragraphs to jump between, then the read button, the voice and the speed"></td>
  </tr>
  <tr>
    <td align="center"><sub>Sentence highlighting and the floating player</sub></td>
    <td align="center"><sub>Reading controls in the toolbar popup</sub></td>
  </tr>
</table>

## Features

### Voices

| | Engine | Notes |
|---|---|---|
| **Cloud** | OpenAI | `gpt-realtime-2.1-mini` and `gpt-realtime-2.1` (the current models, with style instructions); `gpt-4o-mini-tts` until OpenAI retires it on 6 January 2027 |
| | ElevenLabs | Eleven v4, v4 Turbo, v3, Multilingual v2 and Flash v2.5. The picker lists the voices available to your account. |
| | Google Gemini | The 30 built-in voices appear first. Use your Gemini key to browse Google's extended voice library. |
| | [OpenRouter](https://openrouter.ai) | One key for speech models from many providers |
| **In your browser** | Kokoro-82M | 8 voices in English |
| | Supertonic 2 | 10 voices in English, Spanish, French, Portuguese and Korean |
| | Piper | Popular [piper-voices](https://huggingface.co/rhasspy/piper-voices) in several languages |
| | Kitten TTS | Nano 0.8 has eight English voices. Kitten TTS 2 Nano supports eight languages and Mini supports 16, including Japanese. Set the model, language and weights in the voice chooser. |
| **Other** | Local server | Any OpenAI-compatible `/v1/audio/speech` server, e.g. [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI), on this computer or another on your network; save several servers or models and switch between them |
| | System voices | Your computer's built-in voices |

Open the chooser from the toolbar popup, the player's voice button or **Settings → Voices**.
Search by name, language or accent. Available filters follow the voices listed for the engine.
Free previews can play automatically. Automatic previews for paid voices and servers with unknown
costs each have their own opt-in. A manual **Preview** on a paid voice can incur a charge.

In **Settings → Fallbacks**, add up to three backup voices in the order you want to try them.
If a voice fails, reading can continue at the same sentence. By default the player asks before it
sends that sentence to a paid or unknown-cost backup.

### What the in-browser voices need

Models work offline once Chrome has cached their files. If Chrome cannot write its cache, a voice
can finish reading online and need another download later. This can happen on Windows with a long
Chrome profile path. The memory figures below are peak measurements from Chrome's Task Manager.

Narro unloads the model after five idle minutes. To change the delay, choose an in-browser voice
in the full settings page and use **Unload the voice model**. The downloaded files stay cached,
so the next passage can load the model again offline.

| Model | Download | Memory while reading |
|---|---|---|
| Kokoro-82M on CPU | 92.4 MB | about 700 MB |
| Kokoro-82M on WebGPU | 325.5 MB | about 1050 MB |
| Supertonic 2 on CPU | 262.9 MB | about 950 MB |
| Supertonic 2 on WebGPU | 262.9 MB | about 800 MB |
| Piper, medium-quality voice | 63.2–63.5 MB | about 800 MB |
| Piper, high-quality voice | 113.9–120.8 MB | about 800 MB |
| Kitten TTS Nano 0.8, CPU | 27.7 MB, all 8 voices | about 500 MB |
| Kitten TTS 2 Nano, CPU | 10.4–17.5 MB at 4-bit, 18.9–26.0 MB at 8-bit | Varies by language and device |
| Kitten TTS 2 Mini, CPU | 48.5–56.6 MB at 4-bit, 83.8–91.9 MB at 8-bit | Varies by language and device |

For Kitten TTS 2, each download covers the selected language and weights. The Mini's Japanese
dictionary comes with the extension. Existing Nano 0.8 selections keep their voice after upgrading.

Download sizes are the model files on Hugging Face. Memory was measured in Chromium on an M1 Pro,
reading a 12-paragraph article with the model already downloaded, and rounded to 50 MB; expect some
variation between machines. Most of it is the speech runtime the three engines share, which is why
a small Piper voice needs about as much as Kokoro. Kokoro and Supertonic use WebGPU when **Device** is
**Auto** and the browser supports it. Open **Settings → Voices** for the figures for your setup.

### Reading

- **Sentence highlighting**, without changing the page. The page scrolls to follow along.
- **Natural speech:** consecutive sentences are sent as one request, so the voice keeps its intonation. The first sentence is sent on its own, so speech starts quickly.
- **Play/pause, previous/next sentence**, and speed from 0.5× to 3× with pitch preserved.
- **Start anywhere:** Point and select capability. Select text and right-click → *Read aloud from here*.
- **Read just a selection:** Select text, then press *Read selection* in the toolbar popup or right-click → *Read selection aloud*. Narro reads exactly what's highlighted, even outside the main article, and stops at its end.
- **Resumes where you left off** on each page.
- **Jump to a paragraph** from the player's position bar or from the toolbar popup, even when another tab is in front. Previous and next still move by a sentence.
- **Move or minimise the player.** Click the move handle, or focus it and press Enter or Space, to choose the bottom centre or a corner. You can also drag the handle or move it with the arrow keys. Press Home or double-click the handle to forget this site's position. The player returns to your shared position from earlier versions, or to the bottom centre if you have none. The popup can also pause, resume and stop reading.
- **Kindle Cloud Reader:** reads book pages with on-device OCR and turns pages automatically ([details](#kindle-cloud-reader)).

### Usage, spending and backups

- **Usage & spend** in the settings counts the speech each voice made and how much of it you heard,
  by day and voice, with a cost estimated from the prices Narro ships. Previews a voice makes count
  too. Download the counts as CSV, or delete them.
- **A monthly spending limit**, off until you set one. When it's reached, Narro can just warn you,
  stop paid voices, or switch to a free fallback voice. Reading, prefetching, paid backup voices and
  previews made by a paid voice all count towards it and stop with it. Set to stop or switch, it
  also holds back saved servers you haven't marked Free, as Narro can't price them. If Narro can't
  check the limit, it sends nothing to a paid voice. The figures are estimates from the prices in
  the extension; they can read low, never high.
- **What a saved server costs.** Narro can't tell whether a server runs free on your own computer or
  is a paid service, so each saved server's **Cost** is yours to set in **Settings → Voices**:
  Unknown (the default), Free or Paid. Free holds only for the address it was set for. Change the
  address, here, in another tab, by a restore or through Chrome sync, and the server is Unknown
  again. A server you add starts Unknown, even as a copy of a free one.
- **Backups & sync**: download your preferences to a file and restore them on another computer, or
  keep them in step with Chrome sync, which is off until you turn it on. Saved servers go only when
  you choose. A restore never turns on paid previews, stops asking before a paid backup voice, or
  loosens your spending limit unless you tick the box that lists those changes. API keys go only in
  a separate file, encrypted with a passphrase you choose.


## Install

This fork is not published on the Chrome Web Store. The original project's listing installs the
original version, without this fork's changes, so install this fork by loading it as an unpacked
extension. Either download a release, which needs nothing else, or build it yourself. The voices
that run in your browser are downloaded by the extension itself, the first time you use them.

### 1a. Download a release

1. Download `narro-<version>.zip` from the latest release on the
   [Releases page](https://github.com/jayjay181818/Narro/releases).
2. Unzip it into a folder you'll keep, for example `Documents/Narro`. That folder is the extension:
   the browser keeps reading from it.

Releases from 1.5.0 on are built by GitHub from this repository's code. To check a download, run
`gh attestation verify narro-<version>.zip --repo jayjay181818/Narro` with the
[GitHub CLI](https://cli.github.com), or compare its SHA-256 checksum with the release's
`SHA256SUMS.txt`.

Then load that folder, as in step 2.

### 1b. Or build the extension

You need [Node.js](https://nodejs.org) 24 or later and Git. Building takes about a minute, and most
of that is the first `npm ci` downloading the packages it builds from.

```sh
git clone https://github.com/jayjay181818/Narro.git
cd Narro
npm ci
npm run build
```

The first build also retrieves about 51 MB of pinned dictionary source archives from PyPI and
checks their hashes. Subsequent builds reuse the checked cache. The installed extension reads the
Japanese dictionary from its own files.

This creates a `dist` folder inside the `Narro` folder. That folder is the extension. Load it where
it is: the browser keeps reading from that folder, and every rebuild replaces its contents.

### 2. Load it in the browser

1. Open the extensions page: `chrome://extensions` in Chrome, `edge://extensions` in Edge or
   `brave://extensions` in Brave.
2. Turn on **Developer mode** with the switch at the top right.
3. Choose **Load unpacked** and select the unzipped folder, or the `dist` folder if you built it.
4. Pin Narro with the puzzle-piece icon, so it stays on the toolbar.
5. Open a page with text, click the Narro icon, choose a voice engine, then **Read this page**.

Open **Settings → Shortcuts & help** to see the keyboard controls. Change Chrome shortcuts at `chrome://extensions/shortcuts`.

### Updating

An unpacked extension doesn't update itself. See the [changelog](CHANGELOG.md) for what each
version changes.

- **From a release:** download the new zip and unzip it over the same folder, replacing its files.
- **From a build:** pull the changes and build again:

```sh
cd Narro
git pull
npm ci
npm run build
```

Then open `chrome://extensions` and click the circular reload icon on Narro's card. Settings
and remembered or passphrase-protected keys stay in your Chrome profile. Reloading clears keys
kept in session memory and locks passphrase-protected keys.
Keep the folder where it is, though. An unpacked extension is identified by its path, so moving or
renaming the folder makes the browser treat it as a different extension, without your settings.

Chrome may show a "Disable developer mode extensions" prompt when it starts. Choose **Cancel**
to keep Narro loaded: it only works while developer mode is on.

## Privacy

- **Text you have read aloud**: with a cloud voice, the text is sent to that provider (OpenAI, ElevenLabs or Google) under your account and their terms. With OpenRouter, it goes to OpenRouter and the model's provider. With local models like Kokoro, Supertonic, Piper, Kitten TTS or system voices, nothing leaves your computer. A local server receives the text at the address you configure, which can be another computer on your network.
- **API keys.** In Settings, **Keep API keys** lets you remember keys on this device, keep them for the browser session, or protect them with a passphrase. Remember mode encrypts the keys with a device key held by the extension. Anyone using the same unlocked Chrome profile can use a remembered voice. Passphrase mode requires the passphrase after a browser restart. For a forgotten passphrase, reset the vault and re-enter your provider and saved-server keys.
- **Model downloads.** The four in-browser engines fetch files at specific Hugging Face revisions. Narro checks each file's size and SHA-256 against the values shipped with the extension before use, including files read from older caches.
- **Reading positions**: Narro stores a short fingerprint of the last sentence you heard on each page, plus its position, for up to 200 pages. These stay on your computer and don't include the text itself.
- **Player placement.** Moving the player saves its position for that host name in local extension storage. Narro keeps up to 100 such positions.
- **Usage counts** stay on this computer: for each day and voice, how much speech was made and
  heard and its estimated cost. They never include the text, the page or your voice settings, and
  they're never in a backup or in Chrome sync.
- **Backups and Chrome sync** carry your preferences only. Never API keys, usage, reading or player
  positions, or how your keys are protected. Saved server addresses go only when you choose, without
  user names, passwords or tokens. Sync also leaves out the voice in use, hardware choices, the
  spending limit, your backup voices and anything that agrees to spend money; each computer keeps
  its own. What a saved server costs stays on this computer too: it's never in a backup or in Chrome
  sync, and neither can mark a server free. The [data API](docs/data-api.md) lists every setting and
  where it may go.
- **API keys file.** Only when you ask for one, encrypted with your passphrase (PBKDF2 and AES-GCM).
  A saved server's key is imported only for a server at the address it was entered for.
- **Error reports.** **Copy details** copies the report shown in the player. It includes the extension and browser versions, platform, engine and error category. Custom voice names, page content, URLs, keys and the server's response stay out of the copied report.
- **Narro has no analytics, accounts or servers of its own**.

## Kindle Cloud Reader

Kindle Cloud Reader shows book pages as images rather than text, so on `read.amazon.com`, `.co.uk`, `.in`, `.de`, etc. Narro runs
**OCR (text recognition) on the page you can see**, entirely on your computer, using Tesseract. It then reads the recognized text with your chosen voice.

- At the end of a page, Narro presses Kindle's **Next page** button and keeps reading. It can turn the page slightly early, while the page's last sentence is still playing, so there's no pause. Both behaviours can be switched off in the settings.
- A sentence split across a page turn or a column break is spoken once, in full.
- Reading continues if the Kindle tab is hidden behind another window. If Kindle doesn't draw the next page while hidden, Narro waits until the tab is visible again.
- OCR currently supports English only. Decorative fonts, very small text and illustrations reduce accuracy.

> Narro is an independent project. It isn't affiliated with or endorsed by Amazon. Kindle is a
> trademark of Amazon.com, Inc. Narro only reads pages you have open yourself, but automated use of
> Kindle Cloud Reader may be restricted by Amazon's terms. Check that your use complies with them.

## Model and voice lists

The **Model** dropdowns for OpenAI, ElevenLabs and Gemini, and the **Piper** voice list, come from
`src/models.json`. Each list maps an ID to the label shown in the dropdown:

```json
{ "openai": { "gpt-realtime-2.1-mini": "gpt-realtime-2.1-mini · newest, fast, lower cost" }, "piper": { "en_US-lessac-medium": "Lessac · US English, female" } }
```

The `local` section holds the download size and memory of each in-browser model, shown in voice settings:
per device (`wasm` for CPU, `webgpu`) for Kokoro and Supertonic, and per voice for Piper. A Piper
voice added to the list needs an entry there too.

```json
{ "local": { "piper": { "en_US-lessac-medium": { "downloadMB": 63.2, "memoryMB": 800 } } } }
```

The `cost` section holds what each cloud model costs for a minute of speech, shown under the model in
the picker: the current price, then any later price with the date it starts. ElevenLabs bills the text
rather than the audio, so its prices also give `per1kCharacters`, the rate it bills per 1,000
characters. Its per-minute figure is ElevenLabs' own estimate, about 1,000 characters a minute, and
the picker shows the rate and that pace under it. Check the section against the providers' pricing
pages when you update the model lists.

```json
{ "cost": { "openai": { "gpt-realtime-2.1-mini": { "prices": [{ "perMinute": 0.024 }] } }, "elevenlabs": { "eleven_v4": { "prices": [{ "perMinute": 0.08, "per1kCharacters": 0.08 }], "estimated": true } } } }
```

A model that will shut down has its date in `SHUTS_DOWN` in `src/settings.js`. From that day the
picker leaves it out and a saved choice moves to the engine's default model.

- To make a permanent change, edit `src/models.json` and run `npm run build`.
- To make a quick change without rebuilding, edit `dist/models.json` and reload the extension. The next build overwrites this copy.

A saved model that's missing from a list stays selectable. The local server's Model field takes any
name and suggests those from the server's `/v1/models`. Its Voice list has the names you type under
Voices, separated by commas, then any the server's `/v1/audio/voices` reports. Several servers, or
the same server with different models, can be saved and switched between with the **Server** list:
**Add server** copies the current one. **Test server**, on
the settings page, checks the server and plays a sample. To try the settings without a real server,
run `node scripts/mock-speech-server.mjs` and use `http://127.0.0.1:8880/v1`.

## Development

```sh
npm run watch          # rebuild the extension on changes
npm test               # test suite (Node's test runner + jsdom)
npm run site:preview   # preview the landing page (site/) at http://localhost:8000
```

After a rebuild, reload Narro at `chrome://extensions`, then reload the tab you're testing on. See
[CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

### Releasing

1. Add a section for the new version to [CHANGELOG.md](CHANGELOG.md), headed `## <version> (<date>)`.
2. Run `npm version <version>`. It updates `package.json` and `manifest.json`, commits, and tags
   `v<version>`.
3. Push the commit and the tag: `git push --follow-tags`.

The tag starts the Release workflow. It tests and packages the extension, then publishes the release
with the extension ZIP and a separate `narro-espeak-source-<version>.tar.gz` containing the source
and build scripts for the engine under `dist/espeak/` (Narro's only eSpeak NG, for English and the
other languages). The workflow rebuilds the engine and compares
both shipped files byte for byte. Each archive has a checksum in `SHA256SUMS.txt` and a provenance
attestation. Release notes come from the changelog. It stops if the tag, `package.json` and `manifest.json` disagree, or the changelog has no
section for the version. To check a release without publishing one, run the workflow by hand from
the Actions tab.

Found a bug or have an idea? Use **Settings → Shortcuts & help → Send feedback or report an issue**, or [open an issue on this fork](https://github.com/jayjay181818/Narro/issues).

### Architecture

Narro is a Manifest V3 extension with no framework and no build-time code generation: plain ES
modules bundled by esbuild.

```mermaid
flowchart LR
  UI["Toolbar and settings<br/>(popup.html, options.html)"] -->|start, seek, pause, stop| BG
  KEYS["Shortcuts and<br/>context menu"] --> BG
  BG["background.js<br/>service worker"] <-->|sentences, playback events| CS
  subgraph TAB["The tab being read"]
    CS["content.js<br/>text, highlighting, player"]
  end
  BG <-->|speech requests, audio events| OFF["offscreen.js<br/>synthesizes and plays audio"]
  OFF --> LW["local-worker.js<br/>Kokoro, Supertonic, Piper, Kitten"]
  OFF --> CLOUD[("Cloud speech APIs<br/>OpenAI, ElevenLabs, Gemini, OpenRouter")]
  OFF --> OCR["Tesseract OCR<br/>Kindle pages"]
```


**Design notes**

- Audio plays in an offscreen document, so a page's security policy can't block it, and cloud APIs are called from the extension's own origin.
- Each speech request carries a sequence number, so the page ignores events from requests it has already replaced.
- While reading, the page holds a connection to the background. Refreshing or closing the page stops playback.

## Licence

Narro's own source files are released under the [MIT License](LICENSE), except
`src/phonemizer-port.js`, a port of GPL code, which is under the GPL, version 3 or later.

The built extension also includes third-party components under their own licences, including
**eSpeak NG (GPL-3.0-or-later)**, used for phonemes by Kokoro, Piper and Kitten TTS. Because
`dist/local-worker.js` combines GPL code with Narro's, a built copy is redistributed under the GPL's
terms for those parts. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for details, including the licences of models that
are downloaded at runtime.
