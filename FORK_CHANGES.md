# What this fork changes

This is a fork of [swrdfish/Narro](https://github.com/swrdfish/Narro), the Chrome extension that
reads web pages aloud. It starts from the original's 1.3.1 release (commit `037cca7`) and brings the
cloud voices up to date: by late 2026, every model they offered was deprecated, and some had already
been shut down. The original project is unchanged by any of this. Problems with these changes belong
in [this fork's issues](https://github.com/jayjay181818/Narro/issues); everything else belongs
upstream.

Everything here was checked against OpenAI's and Google's documentation on 1 December 2026 and is
covered by unit tests, 142 in all. No request was made to either provider while writing it, because
that needs an API key. [Not verified](#not-verified) lists what that leaves open.

## Summary

| Change | Why |
|---|---|
| Current OpenAI and Google speech models | The models the original shipped with are being retired. |
| OpenAI Realtime support | OpenAI's replacement speech models use a different API from the speech endpoint. |
| OpenAI GPT-Live, experimental | The newest OpenAI voice models, which read a passage aloud when asked. |
| Cost per minute in the model picker | The models differ in price by a factor of eight. |
| Models retire and prices rise on schedule | So the picker stays right without a new release. |
| Windows build fix | The build wrote broken paths on Windows. |
| Wider `.gitignore` | Keeps credentials and local files out of commits. |
| Local server: your own voice names | For servers that don't list their voices ([issue #1](https://github.com/swrdfish/Narro/issues/1)). See [Local server](#local-server). |
| No store button or badge | This fork isn't on the Chrome Web Store. The README's "Add to Chrome" button and store badge are removed, and [Install](README.md#install) explains how to load the built `dist` folder as an unpacked extension. They return if a version is published. |

## The models

| Engine | Model | Status on 1 December 2026 |
|---|---|---|
| OpenAI | `gpt-realtime-2.1-mini`, `gpt-realtime-2.1` | Released 6 July 2026. Realtime API only. The new default is the mini. |
| OpenAI | `gpt-live-1.1`, `gpt-live-1` | Released 19 November and 10 September 2026. Conversational voice models; experimental here. |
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

These models have ten voices, where the speech endpoint has thirteen: `fable`, `nova` and `onyx` are
not available, so the voice list follows the chosen model and an unavailable voice becomes `marin`.
The model reads by request rather than by design: OpenAI says instructions "are not guaranteed to be
followed", so a passage may occasionally be reworded.

## OpenAI GPT-Live (experimental)

`gpt-live-1.1` and `gpt-live-1` are built for two-way conversation. OpenAI documents how to ask one
to read a passage, so each passage gets a WebRTC session: the connection offer goes to
`POST /v1/live/sessions` with the API key, a data channel carries the request, and the reply arrives
as a media track. The session expects a caller, so the extension sends it a track that carries
silence.

GPT-Live has no event for "finished speaking", so the extension listens for the model to go quiet:
one second after its transcript reaches the end of the passage, or two and a half seconds otherwise.
The quiet ends are then cut from the recording and the session is closed, which stops the billing.

Chrome passes a remote WebRTC track to Web Audio as silence unless a media element is also playing
it, so a muted `<audio>` element plays the model's track while the extension records it. Without it
the model's speech was never heard, and every reading ended in "no response for 40 seconds". If a
reading still times out, the player's error details say how far the session got. The track also
keeps sending silence after the model stops, so only sound restarts the wait for quiet; otherwise
the silence kept the reading open until the safety limit ended it as "kept speaking".

GPT-Live bills by session time, at $0.05 a minute, so it is the dearest model here and it may not read
exactly. For exact reading, prefer `gpt-realtime-2.1-mini`.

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
| `gpt-live-1.1`, `gpt-live-1` | $0.05, by session time | $3.00 |
| `gpt-realtime-2.1` | $0.0768 | $4.61 |

Both Gemini prices double on 1 January 2027. OpenAI publishes no per-minute rate for
`gpt-4o-mini-tts`, so its figure applies the Realtime rate of 20 audio tokens a second, and says so.
Google lists both Gemini models as free of charge on its free tier, within that tier's limits.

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

This is the first of three steps from the design reviewed for issue #1. Network access to other
computers with a Test button, and saved server profiles, are still to come.

## Build fix

`build.mjs` rewrites three library paths so the extension loads its WebAssembly and OCR files
locally. The patterns only matched forward slashes, so on Windows the rewrite was skipped. They now
match either separator.

## Tests

`npm test` covers the new request and session flows against stand-ins for the network, the socket
and the browser's audio, plus the settings migration, the cost text and the date logic. The dummy
keys in the tests (`sk-test`, `sk-or-test`) are not real.

## Not verified

- **GPT-Live end to end.** Whether the service accepts a silent track in place of a caller, whether
  Chrome starts the audio it needs in an extension's background page, and how reliably the model
  reads a passage exactly. The silent-audio fix was confirmed in Chrome 158 with two local WebRTC
  peers, not yet against OpenAI.
- **The OpenAI Realtime connection from an extension page.** The documented browser flow is followed,
  but it was not run against the live service.
- **The local server changes against a real server.** They were checked with unit tests, and by
  running the built settings page in Chrome (outside the extension, with stand-ins for its APIs)
  against a mock server. The popup and the extension's permission prompt weren't exercised. What Kokoro-FastAPI's `/v1/audio/voices` returns, and the status
  and text it gives for an unknown voice, are assumed, not observed.
- **Detecting the end of a GPT-Live reading** is a judgement based on silence. A long pause inside a
  passage could end it early, or extra words could be kept.

## Adding a model or changing a price

- Add the model to its engine in `src/models.json`, and a cost entry under `cost` in the same file.
  A price that starts later gets a `from` date.
- If the model needs a voice the others lack, add it in `src/settings.js`; `openaiVoicesFor` decides
  which voices a model has.
- If the provider gives a shutdown date, add it to `SHUTS_DOWN`.
- Check the providers' pricing pages when you touch the `cost` section.

## Sources

- [OpenAI: deprecations](https://developers.openai.com/api/docs/deprecations)
- [OpenAI: text-to-speech guide](https://developers.openai.com/api/docs/guides/text-to-speech)
- [OpenAI: Realtime over WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets)
- [OpenAI: connecting a browser to GPT-Live](https://developers.openai.com/api/docs/guides/voice-webrtc)
- [OpenAI: managing GPT-Live sessions](https://developers.openai.com/api/docs/guides/live-conversations)
- [OpenAI: pricing](https://developers.openai.com/api/docs/pricing)
- [Gemini API: deprecations](https://ai.google.dev/gemini-api/docs/deprecations)
- [Gemini API: speech generation](https://ai.google.dev/gemini-api/docs/speech-generation)
- [Gemini API: pricing](https://ai.google.dev/gemini-api/docs/pricing)
