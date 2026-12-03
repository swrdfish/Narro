# What this fork changes

This is a fork of [swrdfish/Narro](https://github.com/swrdfish/Narro), the Chrome extension that
reads web pages aloud. It starts from the original's 1.3.1 release (commit `037cca7`) and brings the
cloud voices up to date: by late 2026, every model they offered was deprecated, and some had already
been shut down. The original project is unchanged by any of this. Problems with these changes belong
in [this fork's issues](https://github.com/jayjay181818/Narro/issues); everything else belongs
upstream.

The OpenAI and Gemini changes were checked against the providers' documentation on 1 December
2026. The automated tests use synthetic data. [Cloud verification limits](#not-verified)
describes which behaviours still need a real account.

## Summary

### Usage, spending, backups and sync in 1.9

Two new settings sections. **Usage & spend** counts each voice's speech by day, both what was made
and what was heard, and estimates its cost from the prices the model picker shows. A monthly limit
can warn, stop paid voices, or switch to a free fallback voice. Reading, prefetching, paid backup
voices and previews made by a paid voice are all checked against it, and if the check fails, nothing
goes to a paid voice. Narro can't price a saved server, so one the reader hasn't marked Free is held
back by a limit set to stop or switch, like a paid voice.

**Backups & sync** saves preferences to a file, or keeps them in step through Chrome sync. Neither
carries API keys, usage, reading positions or how the key vault is set up; keys go only in a
separate file encrypted with a passphrase. Agreements to spend money stay with each computer: sync
never carries them, and a restore applies one that would spend more only when the reader ticks a
box listing it. [docs/data-api.md](docs/data-api.md) describes what is kept, where, and what may
leave the computer.

### Voice choices and backups in 1.8

The popup and full settings share a searchable voice chooser. Gemini's 30 built-in voices come
first, followed by Google's extended library when available. Readers can hear a sample before
choosing. Paid and unknown-cost automatic previews each require opting in.

The Fallbacks section saves up to three ordered voices. By default, switching to a paid or
unknown-cost backup requires approval before Narro sends the passage. Kitten TTS 2 adds eight
languages with Nano and 16 with Mini, including Japanese. Its Japanese dictionary ships with
the extension, and the existing Nano 0.8 model and saved voice remain available.

### Reading controls in 1.7

The toolbar popup shows the current reading, voice and speed. With text selected, it offers to
read that selection. Both the popup and the on-page player can jump to a paragraph. Use the
player's previous and next buttons to move by sentence. Move the player using its handle, or
minimise it to leave more of the page visible. The full settings page groups the engine choices,
reading preferences, saved keys and keyboard controls.

An error card offers actions for the reported problem, such as unlocking a key in settings.
**Copy details** uses a fixed set of diagnostic fields so a reader can share the report without
including their text, address, custom voice or the provider's response.

### Changes across releases

| Change | Why |
|---|---|
| Current OpenAI and Google speech models | The models the original shipped with are being retired. |
| OpenAI Realtime support | OpenAI's replacement speech models use a different API from the speech endpoint. |
| OpenAI GPT-Live, tried and removed | It records each passage in real time before playing it, costs more and reads less exactly. See [GPT-Live](#gpt-live-not-offered). |
| Cost per minute in the model picker | The models differ in price by a factor of eight. |
| Models retire and prices rise on schedule | So the picker stays right without a new release. |
| Whole paragraphs for the Realtime models | One request per paragraph, up to 1,000 characters, instead of four sentences or 400 characters: better intonation and fewer sessions. |
| Read just the selection | A toolbar button and a right-click item read only the highlighted text, then stop. |
| Hardened workflows | Releases are built without a write token, verifiable, and noted from the changelog. See [Workflows](#workflows). |
| Windows build fix | The build wrote broken paths on Windows. |
| Wider `.gitignore` | Keeps credentials and local files out of commits. |
| Local server: your own voice names | For servers that don't list their voices ([issue #1](https://github.com/swrdfish/Narro/issues/1)). See [Local server](#local-server). |
| No store button or badge | This fork isn't on the Chrome Web Store. The README's "Add to Chrome" button and store badge are removed, and [Install](README.md#install) explains how to load the built `dist` folder as an unpacked extension. They return if a version is published. |

## The models

The ElevenLabs picker includes Eleven v4 and v4 Turbo. A saved Turbo v2.5 selection moves to Flash v2.5.
ElevenLabs lists both v4 model IDs for Text to Speech in its [November 23 release notes](https://elevenlabs.io/docs/changelog/2026/11/23).
ElevenLabs bills by character. Its published approximations are about $0.08 per minute for v4
and $0.04 per minute for v4 Turbo. [ElevenLabs speech models and pricing](https://elevenlabs.io/text-to-speech-api)

The four in-browser engines use a file manifest with pinned upstream revisions, byte sizes and
SHA-256 checksums. An idle worker releases the loaded model while preserving the download cache.
Cloud and saved-server credentials have their own encrypted or session-only storage. During an
upgrade, Narro migrates existing credentials and continues to use the selected engine and voice.

| Engine | Model | Status on 1 December 2026 |
|---|---|---|
| OpenAI | `gpt-realtime-2.1-mini`, `gpt-realtime-2.1` | Released 6 July 2026. Realtime API only. The new default is the mini. |
| OpenAI | `gpt-4o-mini-tts` | Deprecated; shuts down 6 January 2027, when it leaves the picker. |
| OpenAI | `tts-1`, `tts-1-hd` | Removed: deprecated, same shutdown date. |
| Google Gemini | `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts` | Released 22 September 2026. |
| Google Gemini | `gemini-2.5-flash-preview-tts`, `gemini-2.5-pro-preview-tts` | Removed: shut down on 18 December 2026. |

Saved settings follow: a choice of a removed model moves to its replacement, and the choice of
`gpt-4o-mini-tts` moves to the default on the day it shuts down.

## Google Gemini

The request is the one the original made (`generateContent` with a prebuilt voice); only the model
IDs changed. The 3.8 models answer with a complete WAV file where the earlier ones sent bare samples,
so the code now keeps a WAV as it is and only wraps samples that arrive without a header.

## OpenAI Realtime

`gpt-realtime-2.1-mini` and `gpt-realtime-2.1` don't use the speech endpoint. Each passage is read
in a short session of its own over a WebSocket:

1. The API key buys a temporary key from `POST /v1/realtime/client_secrets`, because a browser can't
   send headers with a WebSocket. The temporary key travels in the socket's subprotocols, as OpenAI's
   browser example does.
2. The session is configured for audio output only, with no listening and no turn taking.
3. The passage is added as the user's message, a response is requested, and the audio chunks that
   arrive are joined into one WAV file.

OpenAI accepts each temporary key only once, so every session buys its own. A key that OpenAI
reports as used or invalid is replaced on the retry.

Each request is a whole paragraph, up to 1,000 characters, so the voice carries a paragraph as one
thought. A longer paragraph is split at sentence ends into parts of about equal length; paragraphs
are never joined. Other voices keep requests of up to four sentences or 400 characters. Starting
or jumping still begins with two single sentences, so speech starts quickly.

These models have ten voices, where the speech endpoint has thirteen: `fable`, `nova` and `onyx` are
not available, so the voice list follows the chosen model and an unavailable voice becomes `marin`.
The model reads by request rather than by design: OpenAI says instructions "are not guaranteed to be
followed", so a passage may occasionally be reworded.

## GPT-Live (not offered)

OpenAI's `gpt-live-1.1` and `gpt-live-1` are voice models built for conversation, with 18 regional
voices the Realtime models lack. An earlier version of this fork offered them, asking the model to
read each passage in a WebRTC session of its own. They were removed because, for reading aloud:

- **They're slow.** The model speaks each passage in real time, and the extension can only play it
  once the model has finished and gone quiet, so reading kept falling behind and pausing to buffer.
- **They cost more.** GPT-Live bills by session time ($0.05 a minute, at least 15 seconds a
  session), including connecting and waiting for quiet: roughly $0.06–0.08 a minute of listening,
  against $0.024 for `gpt-realtime-2.1-mini`.
- **They read less exactly.** A conversational model asked to read may reword or add words.

A saved GPT-Live choice moves to `gpt-realtime-2.1-mini`, and a voice only GPT-Live had moves to
`marin`. The code is in the history before this change, with two fixes it needed in Chrome: a muted
`<audio>` element so Web Audio hears the remote track, and only sound, not silence, restarting the
wait for the end of a reading.

## Costs in the picker

Each cloud model shows what a minute of speech costs under its name, on the provider's standard paid
tier. The figures are in the `cost` section of `src/models.json`, with the date each later price
starts, and the picker shows the one in force:

| Model | Per minute | Per hour |
|---|---|---|
| Gemini 3.8 Flash-Lite TTS | $0.009 | $0.54 |
| Gemini 3.8 Flash TTS | $0.0135 | $0.81 |
| `gpt-4o-mini-tts` | about $0.0144, an estimate | about $0.86 |
| `gpt-realtime-2.1-mini` | $0.024 | $1.44 |
| ElevenLabs v4 Turbo, Flash v2.5 | about $0.04, an estimate | about $2.40 |
| `gpt-realtime-2.1` | $0.0768 | $4.61 |
| ElevenLabs v4, v3, Multilingual v2 | about $0.08, an estimate | about $4.80 |

Both Gemini prices double on 1 January 2027. OpenAI publishes no per-minute rate for
`gpt-4o-mini-tts`, so its figure applies the Realtime rate of 20 audio tokens a second, and says so.
Google lists both Gemini models as free of charge on its free tier, within that tier's limits.

ElevenLabs bills the text sent, not the audio: $0.08 per 1,000 characters for v4, v3 and
Multilingual v2, and $0.04 for v4 Turbo and Flash v2.5. Its own pages put 1,000 characters at about
a minute of speech, so the picker shows that figure as an estimate, with the rate and the pace on a
second line:

> About $0.08 a minute ($4.80 an hour), an estimate<br>
> $0.08 per 1,000 characters, at about 1,000 a minute

Each ElevenLabs price in `models.json` keeps both figures: `perMinute`, the estimate shown, and
`per1kCharacters`, the rate billed, which is the one to use for working out what was spent. A price
with only `per1kCharacters` shows just the rate; the picker never works out a figure a minute that
the file doesn't give, and a price with neither shows nothing.

## Retirement dates

`SHUTS_DOWN` in `src/settings.js` holds the date a model stops working. From that day the picker
leaves it out, and a saved choice of it becomes the engine's default model. `RETIRED_MODELS`, in the
same file, maps models that are already gone to their replacements.

## Local server

The Local server engine had a free-text Voice box with suggestions only from servers that offer
`/v1/audio/voices`, and a Model dropdown filled from `/v1/models`. A misspelt voice showed up only
as an error after reading started, and a model the server didn't list couldn't be chosen.

- **Voices**: a new field for the server's voice names, separated by commas. A blend such as
  `af_bella+af_sky` is one name.
- **Voice** is now a dropdown: the saved voice (if neither list has it, so it's never changed
  unasked), then your names, then any the server reports that you didn't type.
- **Model** is a text box that suggests the server's models, so any name can be entered.
- **Lookups** send the API key when one is set, give up after 5 seconds, and an older lookup's answer
  is dropped when the address or key changes. An address that doesn't answer clears the old server's
  names.
- **Error text**: FastAPI servers' plain-text `detail` and validation lists now appear in the
  player's message, not just the status code.
- **Editing the voice list** doesn't restart the sentence being read or empty the clip cache; for
  the local server only the address, model and voice count. For every engine, changing the API key
  mid-reading no longer restarts the sentence either.

### Servers on other computers, and Test

- **Any address.** The server can be on another computer on your network, or behind an https://
  address, not just this computer. Chrome asks once for access to the server's host, any port,
  when you choose the engine, read with it or test it. That's possible because the extension can
  now ask for access to any `http://` or `https://` host. It only ever asks for the one in the
  server's address. Being optional, it shouldn't add a warning when the extension is installed or
  updated (not yet checked).
- **Test server** (on the settings page, not in the popup): it saves, asks for access if needed,
  checks the server answers within 5 seconds, then has it speak one sentence, allowing up to two
  minutes for a model that is still loading, and plays it. It makes one attempt, so a wrong voice
  or model shows the server's own message at once. A timer shows while it waits, and pressing the
  button again cancels it.
- `scripts/mock-speech-server.mjs` is a stand-in server for the tests and for trying the settings
  without a real one.

### Saved servers

- **Several servers, or models, saved and switched between.** Each saved server has a name, address,
  API key, model, voice list and its own chosen voice. The settings page has a **Server** list with
  **Add server** (a copy of the current one, so the same server with another model is one change)
  and **Delete**.
- **In the popup**, the Server list appears once there's more than one, next to Voice, with a
  **Manage servers** link to the settings page. Setting servers up happens on the settings page.
- **How it's stored:** `settings.localServer` is still the server in use, so reading works as before.
  The saved servers sit beside it in `settings.localServerProfiles`, with `activeLocalProfile`.
  The first time the settings page opens, the server in use becomes the first saved server. If a
  version of Narro without saved servers changed the server in use meanwhile, that change wins.
- **An open settings tab follows changes made elsewhere**, such as a switch in the popup, so it
  can't later save the old server back over it.
- **What each costs, said by the reader.** The settings page's **Cost** is Unknown, Free or Paid.
  It's stored on the saved server as `cost: 'paid'`, or `cost: 'free'` with `costAt`, the address
  it was said for (`serverEndpoint`); Unknown stores neither. Free counts only while the saved server
  in use is still at that address and `settings.localServer` points there too (`serverCost` in
  `src/local-profiles.js`); otherwise the server is Unknown. Paid stays whatever the address. A
  changed address takes Free away wherever it's made: on the page, in another tab, by a restore,
  through Chrome sync, or by a version of Narro without saved servers. Backups and sync never carry
  the cost, and a server added (a copy included) starts Unknown. The Cost is on the full settings
  page only; the popup's **Manage servers** link goes there.

This completes the design reviewed for issue #1.

## Workflows

- **Test** runs on pull requests and on pushes to `master`, once per change, with a read-only token.
- **Release** builds and tests in a job that can only read, with no token kept in its checkout, and
  a separate job with no install step publishes. Each release gets the zip, `SHA256SUMS.txt` and a build provenance attestation, and
  its notes are the version's section of `CHANGELOG.md`; it stops if that section is missing. Run
  by hand, it's a dry run that publishes nothing.
- **Landing page** runs only in the original repository, whose site it publishes.
- **Dependencies install without running their install scripts** (`npm ci --ignore-scripts`). The
  tests and build don't need them, the output is identical, and one of them, onnxruntime-node's,
  failed on GitHub's Linux machines trying to download GPU files the extension never uses.
- **Every action is pinned to an exact commit,** with its version in a comment, and Dependabot
  proposes updates monthly.

## Dependencies

`package.json` overrides two packages that the in-browser voices' library pins to versions with
known security flaws, which Dependabot can't update past the pin:

- `sharp` to 0.35.6 or later (pinned to 0.34). The library only uses it when running in Node.js.
- `tar` to 8.0.4 or later (pinned to 7 through `onnxruntime-node`). Only `onnxruntime-node`'s install
  script uses it, and that still works with `tar` 8.

The extension never loads either, and the built extension is unchanged with the overrides.

## Build fix

`build.mjs` rewrites three library paths so the extension loads its WebAssembly and OCR files
locally. The patterns only matched forward slashes, so on Windows the rewrite was skipped. They now
match either separator.

## Tests

`npm test` covers the new request and session flows against stand-ins for the network and the
socket, plus the settings migration, the cost text and the date logic. The dummy
keys in the tests (`sk-test`, `sk-or-test`) are not real.

## Not verified

- **The OpenAI Realtime connection over a whole page.** `gpt-realtime-2.1` read a passage in Chrome,
  then failed on the next over a reused temporary key. Buying a key per session fixes that in the
  tests, but a full page hasn't been read against OpenAI since.
- **The local server changes against a real server.** They were checked with unit tests, and by
  running the built settings page in Chrome (outside the extension, with stand-ins for its APIs)
  against a mock server. The popup and the extension's permission prompt weren't exercised. What
  Kokoro-FastAPI's `/v1/audio/voices` returns, and the status and text it gives for an unknown
  voice, are assumed, not observed.

## Adding a model or changing a price

- Add the model to its engine in `src/models.json`, and a cost entry under `cost` in the same file.
  A price that starts later gets a `from` date. A provider that bills per character, like
  ElevenLabs, gets `per1kCharacters` beside its `perMinute` estimate.
- If the model needs a voice the others lack, add it in `src/settings.js`; `openaiVoicesFor` decides
  which voices a model has.
- If the provider gives a shutdown date, add it to `SHUTS_DOWN`.
- Check the providers' pricing pages when you touch the `cost` section.

## Sources

- [OpenAI: deprecations](https://developers.openai.com/api/docs/deprecations)
- [OpenAI: text-to-speech guide](https://developers.openai.com/api/docs/guides/text-to-speech)
- [OpenAI: Realtime over WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets)
- [OpenAI: pricing](https://developers.openai.com/api/docs/pricing)
- [Gemini API: deprecations](https://ai.google.dev/gemini-api/docs/deprecations)
- [Gemini API: speech generation](https://ai.google.dev/gemini-api/docs/speech-generation)
- [Gemini API: pricing](https://ai.google.dev/gemini-api/docs/pricing)
- [ElevenLabs: API pricing](https://elevenlabs.io/pricing/api)
- [ElevenLabs: Text to Speech API](https://elevenlabs.io/text-to-speech-api), for its approximation a minute
- [ElevenLabs: models](https://elevenlabs.io/docs/overview/models)
