# Usage, spending, backups and sync: the API for Narro's pages

This is the contract for the parts of Narro that keep data about how it's used and move preferences
between computers. The settings page shows them in two sections of their own, Usage & spend
(`#usage`, `src/usage-section.js`) and Backups & sync (`#backups`, `src/backup-section.js`). Each
is mounted into a panel the page makes for it (`src/settings-sections.js`), and `src/options.js`
registers both (`EXTRA_SECTIONS.push(usageSection, backupsSection)`), so they're on the full
settings page only: the popup reads `settings-sections.js` too and never loads them. Every module
named here is in `src/`, runs in any of Narro's extension pages and in the service worker, and is
covered by tests that use fake storage (`test/helpers/fake-storage.js`), so nothing in the tests
touches a browser.

What is kept, and where:

| Data | Where | Leaves this computer? |
|---|---|---|
| Daily usage counts, with their estimated cost | `chrome.storage.local`, item `usage` | Never |
| Spending limit | `settings.budget` in `chrome.storage.local` | In backups (loosened by a restore only with a yes); never synced |
| Preferences (voices, speed, reading options) | `settings` in `chrome.storage.local` | In backups; in Chrome sync only when turned on |
| Backup voices | `settings.fallbacks` | In backups (one on a saved server only with the servers); never synced |
| Agreements to spend: previews of paid and unknown-cost voices by themselves, paid backups without a question | `settings.previews.autoPaid`, `.autoUnknown`, `settings.fallbackPrefs.askPaid` | In backups (loosened by a restore only with a yes); never synced |
| Saved local servers, without keys | `settings.localServerProfiles` | In backups and Chrome sync, each only when chosen |
| Whether a saved server costs money | `cost` on a saved server (`'free'` or `'paid'`) | Never |
| Sync state (on or off, last agreed values) | `chrome.storage.local`, item `prefSync` | Never |
| API keys | the key vault (`src/secrets.js`), never in `settings` | Never in backups, sync or usage; only in a keys file encrypted with a passphrase, when asked for |
| Reading positions (the pages read) | `chrome.storage.local`, item `positions` | Never, by any of these features |
| Where the player sits on each site | `chrome.storage.local`, items `playerPlacements` (by site) and `playerPosition` (before 1.7) | Never: the sites are browsing history |
| How long passphrase-protected keys stay unlocked | `chrome.storage.local`, item `secretPolicy` | Never: it's part of how this computer keeps its keys |
| What the reader, the key vault and engine choice keep while Chrome runs | `chrome.storage.session` | Never |

Every setting in `settings` is either on the list in `src/preferences.js` (which says whether it
syncs), a saved server's (only when chosen, without keys), or never a key; a test fails for a
setting added without that choice (`test/backup.test.js`).

## Concurrency

Every change to stored data here is a read and then a write, so each runs under a named Web Lock
(`src/locks.js`, `withLock(name, fn)`). Web Locks are shared by all of an extension's contexts, so
the service worker and any number of settings tabs take turns. The lock names are:

| Lock | Guards |
|---|---|
| `narro-usage` | the `usage` item |
| `narro-secrets` | the settings and the API keys (`src/secrets.js`): every settings write |
| `narro-sync` | the synced copy and the `prefSync` state (taken before `narro-secrets`, never inside it) |

Settings are written only through `settings.js`: `updateSettings(change)` and
`updateSettingsAndKeys(change, { bindServerKeys })` read the settings as stored, apply `change`,
and write, all under `narro-secrets`; a settings page saves only what it edited
(`saveSettingsChanges`, `src/settings-patch.js`). So a restore never needs to check that a page
undid it: a page that loaded the settings before the restore and saves after it writes only its
own edits, and the restore's stay.

The settings page keeps its copy with `settingsCopy(initial)`: `save(edited, keys?)` writes only the
fields edited since the page last took the settings, and every `chrome.storage.onChanged` change of
`settings` (its own saves included, in order) goes through `take(newValue, edited)`, which keeps the
edits not yet saved. The engine is never one of a page's edits: only choosing an engine saves it
(`src/engine-choice.js`). A key typed on the page for a saved server is bound to the endpoint it was
typed for: a restore or Chrome sync that moves the server first drops the typed key, and the page
stores it with `updateSettingsAndKeys`, only if the stored settings still put the server there. `change` runs inside the hold and must not wait: anything that
needs asking first (Chrome's permissions, say) is asked before, and checked again inside.

Every function that takes a lock accepts `{ locks }` (an object with `request(name, callback)`),
and every function that reads the clock accepts `{ now }`, so tests can run them without a browser.

## Usage (`src/usage.js`)

### What is counted

One record per clip synthesized, made in the offscreen document at the `synthesize()` call:

- A clip played again from the clip cache, or shared by two requests while it was being made, is
  not counted again: nothing was synthesized.
- A clip made ahead of time (prefetched) is counted even if it's never played: it was made.
- A clip evicted from the cache before it played was still made, and is counted.
- Each failed try is counted in `attempts`. A clip given up on after its tries counts in `failed`.
- Audio a provider made on a try that was thrown away is counted as `lostMs`:
  - measured, for a Realtime session that dropped after sending audio (`billedMs` on the error);
  - estimated from the characters (15 a second), for an answer that stopped partway after it had
    started (`responseStarted` on the error), since the provider made the whole clip. That try's
    characters also count as `lostChars`, for a provider that bills the text sent (ElevenLabs).
- A system voice sentence is counted when it starts, by the service worker, with no length (Chrome
  doesn't report one).
- A voice preview a voice makes (not a sample recording, and not one made before and kept) is
  counted as made, like any clip. Its playback isn't counted as heard.
- A clip the reader stops (pause, stop, a jump) is not a failure. With nothing tried before the stop
  it leaves no record; after a failed try or audio thrown away, it is recorded with `cancelled: true`
  so that cost counts, and isn't added to `failed`.

### Made and heard

Time **made** (`ms`) is audio synthesized; time **heard** (`heardMs`) is audio that actually played.
They differ: a prefetched clip can be made and never heard (reading stopped first), and a clip can
be heard several times (going back replays it from the cache). Heard time:

- is measured in the offscreen document from the audio element's position at each `timeupdate`:
  only forward steps of up to 2 seconds count, so pauses add nothing and a jump (a seek, or starting
  partway into a clip) isn't time heard (`heardTracker()`);
- is in the clip's own seconds, so 10 seconds of speech heard at double speed is 10 seconds;
- is reported when the clip ends or gives way to another (a new sentence, stop), on the day heard;
- for system voices, is the time between `start`/`resume` and `pause`/`end`, times the speed.

A heard record is `{ kind: 'heard', id, engine, model, startedAt, heardMs }`, sent and applied the
same way as a made record; a made record has `kind: 'made'` (or none).
- Not counted: the settings page's **Test server** button, voice lists, and anything a provider
  charged for that Narro never heard about (an answer whose request reached the provider but whose
  connection failed before any response arrived). Usage can therefore read low, never high.

### What a record holds

```js
{
  id: 'a1b2…',           // random, 8–64 of [A-Za-z0-9_-]; never derived from the reading
  engine: 'openai',      // a key of ENGINES
  model: 'gpt-realtime-2.1-mini', // cloud engines only; '' for in-browser, system and local server
  startedAt: 1796300000000,       // when the request was sent; decides the day (local time)
  ok: true,              // false: given up on
  chars: 120,            // characters of text sent
  ms: 8000,              // audio received (0 for system voices, and when ok is false)
  lostMs: 0,             // audio made on tries that were thrown away
  lostChars: 0,          // characters of tries cut off after the answer began (billed as text)
  attempts: 1,           // tries, retries included
  msEstimated: false,    // some of ms or lostMs was estimated, not measured
  cancelled: false,      // stopped by the reader after a failed try or lost audio; never `failed`
}
```

No text, page address, title, tab, voice or setting is kept. A local server's model name is the
user's own, so it isn't kept either. `normaliseRecord(raw, now)` enforces this on every record,
whatever the sender put in it, and refuses records from more than a day ahead or older than the
counts are kept.

### Recording path

1. Offscreen: `synthesizeCounted(synthesize, settings, text, { onStatus, measure, report })` wraps
   each synthesis. The clip is returned at once; its length is measured afterwards (WAV header,
   else the decoded audio, else estimated), so counting never delays playback or fails a clip.
2. Offscreen → service worker: `chrome.runtime.sendMessage({ target: 'background', type:
   'usage-record', record })`. Unanswered records are sent again after 1, 4, 15 and 60 seconds.
3. Service worker: accepts the message only from `chrome-extension://<id>/offscreen.html` (no tab),
   and answers only after the write:
   - `{ ok: true }` saved;
   - `{ duplicate: true }` the id was applied before (a resend);
   - `{ rejected: 'invalid' }` not a record; `{ rejected: 'read-only' }` see below.

### Stored shape

`chrome.storage.local.usage`:

```js
{
  format: 1,
  days: { '2026-12-03': { 'openai|gpt-realtime-2.1-mini': Bucket, 'kokoro|': Bucket } },
  recent: ['a1b2…'],     // the last 512 record ids applied, for resends
}
// Bucket: { clips, failed, attempts, chars, ms, lostMs, estimatedMs, heardMs,
//          micros, unpricedMs, estimatedPriceMs } (whole numbers; the last three: spending.js)
```

- The id check and the counts are one item, so a record is applied exactly once.
- Days older than 400 (13 months) are dropped on the next write.
- A store with a higher `format` (written by a newer Narro) is read, but never written:
  `recordUsage` answers `{ rejected: 'read-only' }`.
- Everything read from storage is checked: unknown days, engines, models and fields are skipped.

### Functions

| Function | Does |
|---|---|
| `loadUsage(storage)` | The stored counts, checked. |
| `summarise(store, { from, to })` | `{ from, to, total, byVoice: { 'engine\|model': Bucket }, byDay }`, inclusive day range. |
| `monthOf(time)` | `{ from, to, month }` for the local month holding `time`. |
| `dayKey(time)`, `dayBefore(time, n)` | Local days as `'YYYY-MM-DD'`. |
| `recordUsage(storage, record, { now, locks, extra })` | Saves one record under `narro-usage`. |
| `clearUsage(storage, { locks })` | Forgets every count, under the same lock. |
| `wavDurationMs(bytes)` | A WAV file's length from its header, or `null`. |

## Spending and the monthly limit (`src/spending.js`)

### Prices

Prices come from `models.json` `"cost"` (the figures the model picker shows), read by the service
worker once per run. Each clip is priced **when it is recorded**, at the price in force when its
request was sent (prices take effect at local midnight on their `from` date; see `cost.js`), and
the cost is added to the day's bucket as `micros` (millionths of a dollar). Editing `models.json`
later never reprices what was counted.

A price is read with `priceEntryInForce` (`cost.js`, shared with the model picker) and used as
written:

- with `per1kCharacters` (ElevenLabs, which bills the text sent, not the audio): the characters
  billed, `chars` if the clip was made plus `lostChars`, at that rate. The count is exact, so this
  isn't marked as an estimate (the price's `estimated` flag is about its approximate `perMinute`).
  An ElevenLabs model without a price (the retired `eleven_turbo_v2_5`) is unpriced.
- otherwise, `perMinute`: the billed audio, `ms` (received) plus `lostMs` (made on tries thrown
  away), at the price per minute.

A clip given up on with nothing billed costs nothing.

| `costClass(engine, model, prices, at)` | Voices | Counted as |
|---|---|---|
| `'free'` | Kokoro, Supertonic, Piper, Kitten, system voices | nothing |
| `'priced'` | OpenAI, Gemini and ElevenLabs models with a price in `models.json` | `micros` (and `estimatedPriceMs` when a per-minute price is marked `estimated`) |
| `'unpriced'` | OpenRouter, a cloud model without a price | `unpricedMs`: never $0 |
| `'unpriced'` | a local server: anyone's server, free or not | `unpricedMs`, listed apart as `servers` |

`priceAt(prices, engine, model, at)` gives `{ perMinute, per1kCharacters }` in force at a time.

If `models.json` can't be read, paid clips are counted as unpriced rather than lost.

### Totals

`spending(store, { from, to })` → `{ micros, usd, complete, estimated, unpriced, unpricedMs, servers, serversMs }`:
`complete` is false when some cloud audio has no price, and `unpriced` lists those voices
(`'engine|model'`) with `unpricedMs` their audio. Local servers are listed apart in `servers`
(with `serversMs`): their cost isn't known, and they don't make the total incomplete. A page shows
this as "about $X", says which cloud voices aren't counted, and lists the servers separately.
`budgetStatus` passes `complete`, `unpriced` and `servers` through.

### The limit

`settings.budget` (in `DEFAULT_SETTINGS`), saved with the other settings:

```js
budget: {
  monthlyLimit: 0,      // US dollars per local calendar month; 0 = no limit (the default)
  warnAt: 0.8,          // tell the reader at this share of the limit (0.1–1)
  whenReached: 'warn',  // 'warn': keep reading and say so; 'stop': no new speech from paid voices;
                        // 'fallback': as 'stop', and a free backup voice reads on (fallback.js)
}
```

`budgetSettings(settings)` checks it (anything odd becomes the default; the limit is capped at
$100,000). With no limit, nothing about reading changes: the offscreen document asks nothing.
`stopsAtLimit(whenReached)` is true for `'stop'` and `'fallback'`.

`paidVoice(settings)` says what the limit holds back: any cloud voice, priced or not, and a saved
server marked paid (`cost: 'paid'` on it, `local-profiles.js serverCost`). A server of unknown cost
and the voices on this computer never are; as a backup or a preview a server of unknown cost is
still asked about, or needs its own opt-in, as before. Nothing in the settings page sets a server's
`cost` yet, so every server is of unknown cost unless marked in storage.

`budgetStatus(store, settings, now)` → `null` with no limit, else
`{ month, limitMicros, spentMicros, fraction, level, whenReached, warnAt, complete, unpriced }`,
where `level` is `'under'`, `'warning'` (at `warnAt` or more) or `'reached'` (at the limit or more).

### Enforcement

Before each new clip from a paid voice (`paidVoice`; a cache miss: replays are already paid for),
when a limit is set, the offscreen document asks the service worker. That is every way a paid voice
makes speech: reading, prefetching, a backup voice (its settings are the reader's, limit included:
`voice-targets.js targetSettings`), and a preview a voice makes:

```js
chrome.runtime.sendMessage({ target: 'background', type: 'budget-check', engine, paid: true, quiet })
// → { allow: true } | { allow: false, message } | { unavailable: true }
// A decision may also carry notice for the player.
```

- The worker answers only the offscreen document, under the usage lock, so records that arrived
  first are counted first.
- `paid: true` says the voice is paid when the worker couldn't tell (a server marked paid); a cloud
  voice is paid whatever `paid` says, so the message can only make the check stricter.
- `quiet: true` (a preview's check) gives the decision only: the month's notice stays untold, for the
  next reading's player.
- When the monthly limit is reached and set to stop paid voices (`'stop'` or `'fallback'`), a new
  paid clip raises `budget-reached`. This applies to both priced and unpriced cloud voices, and to
  servers marked paid. In-browser voices, system voices and servers of unknown cost can continue.
- With `'fallback'`, the offscreen document gives that failure the reason `'budget'` (and a failed
  check `'budget-unchecked'`; `fallback.js failureReason(…, { whenReached })`), and the service
  worker's `planFallback` reads on with the reader's next **free** backup (`costTier`) only: one that
  may cost money is skipped with the code `'budget'`, never asked about. With `'stop'` or `'warn'`
  those failures have no reason, so no backup reads.
- Whatever the main voice's failure, while the limit holds paid voices back the service worker skips
  a backup that costs money (`code: 'budget'`) instead of asking about it, since the offscreen
  document would refuse it.
- The player shows `budget-reached` and `budget-unavailable` with their own cards
  (`diagnostics.js`): a free voice, Usage & spend (`usage-settings`, which opens `#usage`), and for an
  unchecked limit, try again. The voice picker says the same for a preview.
- A notice is sent once per level per month (remembered in `chrome.storage.session`, so after a
  browser restart it may be told once more), and shown as the player's status line.
- A failed check or a 3-second timeout, when the limit stops paid voices, raises
  `budget-unavailable` before synthesis: only `allow === true` lets a paid clip through. Warning mode
  allows reading to continue. Failure to record a notice preserves the worker's decision.
- The limit can be passed by the clips already in flight when it is reached: the clip being made,
  one being prefetched, and records still being measured or delivered. That is usually a paragraph
  or two.

## Preferences (`src/preferences.js`)

The one list of what may leave this computer. Preferences travel flat, as
`{ 'path.to.setting': value }`, and every path is looked up in `PREFERENCES`, each with a check:

| Paths | Check | Backup | Sync |
|---|---|---|---|
| `rate` | number 0.5–3, to a tenth | yes | yes |
| `skipIncompleteLast`, `autoScroll`, `autoTurnPages`, `earlyPageTurn` | boolean | yes | yes |
| `openai.model`, `openai.voice`, `elevenlabs.model`, `elevenlabs.voiceId`, `gemini.model`, `gemini.voice`, `openrouter.model`, `openrouter.voice`, `kokoro.voice`, `supertonic.voice`, `piper.voice`, `kitten.voice` | one line, 1–200 characters | yes | yes |
| `openai.instructions`, `openrouter.instructions` | text up to 4,000 characters | yes | yes |
| `supertonic.language` | one of `SUPERTONIC_LANGUAGES` | yes | yes |
| `kitten.model` | `nano-0.8`, `kitten-2-nano` or `kitten-2-mini` | yes | yes |
| `kitten.language` | a 2–3 letter code; one the model can't speak reads as English when used | yes | yes |
| `kitten.weights` | `int8` or `int4` | yes | no: a download size, per computer |
| `previews.autoFree` | boolean | yes | yes |
| `previews.autoPaid`, `previews.autoUnknown` | boolean | yes; turned on by a restore only with a yes | no: an agreement to spend |
| `fallbackPrefs.goBack` | `paragraph`, `page` or `manual` | yes | yes |
| `fallbackPrefs.notify` | boolean | yes | yes |
| `fallbackPrefs.askPaid` | boolean | yes; turned off by a restore only with a yes | no: an agreement to spend |
| `fallbacks` | up to three voices (`voice-targets.js normaliseTarget`), each option checked as that engine's own preference; a server named by a saved server's id, its model and voice as a saved server's | yes; one on a server only with the saved servers | no: it may name a saved server |
| `engine` | a key of `ENGINES` | yes | no: depends on this computer's keys and access |
| `kokoro.device`, `supertonic.device` | `auto`, `webgpu` or `wasm` | yes | no: hardware |
| `modelIdleMinutes` | whole minutes, 0–240 | yes | no: this computer's memory |
| `system.voiceName` | text up to 200 characters | yes | no: the system's voices |
| `budget.monthlyLimit`, `budget.warnAt`, `budget.whenReached` | as in spending.js (`whenReached`: `warn`, `stop` or `fallback`) | yes; loosened by a restore only with a yes | no: usage is per computer |

Never listed, so never in a backup or in sync: any `apiKey`, `localServer`, `kitten.remembered`
(each Kitten model's last voice, kept on this computer), a saved server's `cost`, reading positions,
usage, and any setting added later until it is added here.

A voice id is kept as the engine names it, so Gemini's extended library voices and ElevenLabs's
library voices travel like built-in ones. A Gemini voice an account made (`gemini-voices.js`) is
kept by its id too; with another account's key Google won't find it, and reading with it fails.

**Agreements to spend.** A preference with a `looser(now, value)` test is one a restore may change
only towards spending less, unless the person agrees on this computer: turning `previews.autoPaid` or
`previews.autoUnknown` on, turning `fallbackPrefs.askPaid` off, removing or raising the spending
limit, or going from a limit that stops paid voices to `warn`. Backup voices count too: new ones
that may cost money (every server counts, as a server's cost is never restored) while backups would
read them without asking (askPaid off here, or turned off by the restore with a yes). Sync never
carries these. Each device keeps its vault mode and
idle-lock interval through a restore or sync. Changing either requires using that device's key settings.

| Function | Does |
|---|---|
| `readPreferences(settings, scope)` | The listed preferences of a settings object, flat (`scope`: `'backup'` or `'sync'`). |
| `checkPreferences(raw, scope)` | Untrusted preferences, checked: `{ values, skipped }`. |
| `applyPreferences(settings, values)` | Writes checked values into a settings object; returns the paths that changed. A list (`fallbacks`) is compared and written whole. |
| `looserPreferences(settings, values, { agreed })` | The paths in `values` that would spend more than `settings` agreed to (see above). `agreed`: the paths the person said yes to, or `true` for all; with `true` it lists everything a yes would allow. |
| `readServers(settings)`, `checkServers(raw)`, `applyServers(settings, servers, { replace })` | Saved local servers without keys; see Backups. |

Server addresses (`src/local-profiles.js`):

| Function | Does |
|---|---|
| `serverAddress(url)` | The address fit to leave this computer: http(s) only, as the URL parser writes it, without user name, password, query or fragment; `undefined` otherwise. |
| `serverEndpoint(url)` | `'http://host:8880/v1'`: what a key is bound to (that address without a closing slash); null if not http(s). |

## Backups (`src/backup.js`)

### The file

```json
{
  "format": "narro-backup",
  "version": 1,
  "createdAt": "2026-12-03T12:00:00.000Z",
  "narro": "1.9.0",
  "preferences": { "rate": 1.2, "openai.voice": "marin", "kitten.model": "kitten-2-mini", "kitten.language": "ja",
                   "fallbacks": [{ "engine": "kokoro", "options": { "voice": "af_heart", "device": "auto" } }] },
  "servers": { "profiles": [{ "id": "default", "name": "Home", "baseUrl": "http://192.168.1.20:8880/v1",
               "model": "kokoro", "voice": "af_heart", "voices": "" }], "active": "default" }
}
```

`servers` is there only when chosen (off by default: addresses describe a network). There is no
`apiKey` anywhere, and no reading positions or usage.

### Making one

```js
const { backup, notes } = createBackup(await getSettings(), { servers: false, version: chrome.runtime.getManifest().version });
// notes: e.g. ['A saved server address had a user name, password, query or fragment, which were left out.']
download(backupText(backup), backupFileName());
```

Without the saved servers, a backup voice on a saved server is left out too, with a note: it names
the server by id, and the id alone could name another server on the computer it's restored to.

### Restoring one

1. `parseBackup(textOrBytes)` reads the file and checks all of it, changing nothing. It throws a
   `BackupError` with `code` `'too-large'` (over 512 KB), `'not-json'`, `'not-narro'` or
   `'newer-version'`, and a message fit to show. Otherwise it returns a preview:
   `{ createdAt, narro, preferences, servers, skipped, counts: { preferences, servers } }`.
   Values that fail their check, settings not on the list, and any key are left out (`skipped`).
2. The page shows what the file holds, and lets the person choose preferences and/or servers.
   `looserInBackup(preview, settings, { preferences, servers })` lists what the restore would let
   Narro spend without asking here (preferences.js `looserPreferences`); the page shows those, if
   any, behind an unticked box, lists them anew when the settings change meanwhile, and unticks it
   when the list changes.
3. `restoreBackup(preview, { preferences, servers, hasAccess, chooseEngine, allowLooser })`, with
   `hasAccess = (origins) => chrome.permissions.contains({ origins })`, is one
   `updateSettingsAndKeys(change, { bindServerKeys: true })`:
   - only listed paths are written, on the settings as stored at that moment; every other setting,
     and every key, is untouched;
   - restored servers replace saved servers with the same id, new ones are added, and saved
     servers not in the file stay; the file's active server becomes `settings.localServer`. A saved
     address whose `serverAddress` is the restored one is kept as written here (user name and all),
     so restoring a backup of these very servers writes nothing;
   - a key stays with the endpoint it was entered for: in the same hold, the vault forgets the key
     of every saved server the restore moves to another `serverEndpoint` (another host, port,
     scheme or path), and of every server new to this computer (a key left under its id is stale);
   - while passphrase-protected keys are locked this still works: the vault lists the forgotten
     names under `drop` (names only), never gives those keys out, and removes them at the next
     unlock. The passphrase box itself also says which endpoint each saved server's key is for, so
     an unlock never gives a key out for another address, whatever happened to the drop list or to
     the stored settings meanwhile (an address edited while locked loses its key the same way).
     When the keys can't be read at all, a restore that would move servers throws
     `BackupError` code `'keys-unreadable'` and changes nothing; preferences alone still restore;
   - the voice engine is chosen after the rest, the way an engine card chooses it:
     `chooseEngine(engine, settings)` is `createEngineAccess(...).choose` (`src/engine-choice.js`),
     over the same locks and `chrome.storage.session.pendingEngine` record as the cards and the
     service worker, and is called only if Chrome already has the access the voice needs. Otherwise
     the voice in use stays and `needsAccess: { engine, origins, choose: true }` says what to ask
     for; the page then calls that same `choose` from a click, so the latest choice made anywhere
     wins. A server moved under the voice in use gives `needsAccess` with `choose: false`: only
     access to ask for (`ensure`), never an engine change. Without `chooseEngine` the engine isn't
     restored;
   - a server in use that was never saved (no profiles yet) is first kept as the saved server
     `default`, as the settings page does when it opens, so a restore can't drop it or its key;
   - whether a saved server costs money stays as it is here: kept while its address does, `'paid'`
     kept whatever the address, `'free'` dropped when the address changes;
   - a backup voice on a saved server is restored only with that server from the same file
     (`left` counts those that weren't);
   - what would spend more than this computer agreed to, judged on the settings at that moment, is
     restored only when `allowLooser` names it (the paths the person was shown and agreed to) or is
     `true`; otherwise it stays as it is here and `held` lists it. The rest restores;
   - resolves with `{ restored: { preferences, servers }, needsAccess, written, forgotten, held, left }`.

## Chrome sync (`src/pref-sync.js`)

Off by default, and per computer. While off, nothing reads or writes `chrome.storage.sync`.

### What is synced

The preferences listed with `sync: true` (see Preferences): voices, models (Kitten TTS 2's model and
language among them), speed, reading options, whether free voices preview by themselves, and when
and how a backup voice hands back. Not the voice in use (it depends on each computer's keys and
access), hardware choices and Kitten's weights, how long a model stays loaded, the system voice (each
computer has its own), the spending limit, the backup voices, or any agreement to spend (previews of
paid and unknown-cost voices by themselves, paid backups without a question): those are made on each
computer.
Saved local servers only when chosen on that computer (`servers: true`), without keys and with
addresses as `serverAddress` gives them (no user name, password, query or fragment); which server is
in use stays per computer. Never keys, usage or reading positions.

The synced copy is one item in `chrome.storage.sync`:

```js
narroPrefs = { v: 1, rev: 12, at: 1796300000000,
  prefs: { 'rate': 1.2, 'openai.voice': 'cedar', … },
  servers: { profiles: [{ id, name, baseUrl, model, voice, voices }] } } // only from computers that chose it
```

and each computer keeps `prefSync` in `chrome.storage.local`:
`{ enabled, servers, base, baseServers, syncedAt, error, left, held, needsAccess }`.

### Merging

Each reconcile compares this computer's values and the synced ones with `base`, the values both
last agreed on, setting by setting (the server list is one setting): changed here only → sent;
changed elsewhere only → taken; changed in both → the synced value wins, so all computers settle on
it. A value missing from the synced copy keeps this computer's. Synced values are checked like a
backup's; one that fails is never taken. Fields and preferences a newer Narro added, and values this
version can't read (for settings not changed here), are written back as they were. A copy with a
newer `v` is never written (`error: 'newer-version'`).

What is taken goes into the settings with one `updateSettingsAndKeys`, compare-and-set: a setting
(or the server list) is taken only if it still holds the value the merge was worked out from. One
edited on a settings page while the reconcile ran keeps the edit; the synced value counts as agreed
for it, so the next reconcile (the edit itself starts one) sends the edit.

Writes are bounded: nothing is written when nothing differs, taking a value is not a change to send
back, and the server list travels in the synced order (so two computers can't swap orders forever).
An empty server list never travels, so a computer with no servers can't empty another's. Synced
servers replace this computer's list: one deleted elsewhere goes here too. Keys stay with their
endpoints, as in a restore: in the same hold, the vault forgets the key of every saved server the
synced list moves to another `serverEndpoint`, adds or removes. While passphrase-protected keys are
locked the vault notes them as gone (removed at the next unlock); while the keys can't be read at
all, servers wait (`held: 'unreadable'`, the agreed list doesn't move on, nothing is sent back over
the synced list) and preferences still sync.

If the copy would be larger than `QUOTA_BYTES_PER_ITEM` (8 KB), the servers are left out first, then
the longest text preferences; `left` names them and they stay as they are on each computer. If
Chrome refuses a write (quota, rate limit), `error: 'quota'` (or `'unavailable'`) is kept and the
agreed values don't move on. If the synced values can't be saved on this computer, `error:
'settings'` is kept, nothing is sent and nothing taken. Either way the state counts the failures in a
row (`failures`), and the service worker tries again with the alarm `SYNC_RETRY_ALARM` after
`retryAfter(state)` minutes: 1, 2, 5, 15, 30, then every 60, so a change made here doesn't wait for
the next one. A copy from a newer Narro isn't retried; it waits for an update here.

### Functions

| Function | |
|---|---|
| `enableSync({ local, sync, prefer?, servers?, hasAccess? })` | Turns sync on, or changes `servers`; pass the current `servers` choice each time. Throws `SyncError` `'choose'` (with `synced: { count, servers, at }`) when other synced values differ and `prefer` (`'this-computer'` or `'synced'`) isn't given; `'newer-version'`. Resolves `{ enabled, servers, error, left, held, needsAccess }`. |
| `disableSync({ local, sync, forget? })` | Off here; `forget` also removes the synced copy. |
| `reconcile({ local, sync, hasAccess? })` | One reconcile; `{ off: true }` when off. Else `{ taken, sent, error }`. |
| `syncStatus(local)` | `{ enabled, servers, syncedAt, error, left, held, needsAccess }`. `held: 'unreadable'`: servers wait for the keys to be readable. `needsAccess: { engine, origins }`: the server in use moved to a host Chrome hasn't given access to; ask with `chrome.permissions.request` from a click. |
| `reconciler(run, { delay })` | Debounced, one at a time. |

The service worker reconciles a second after `settings` or the synced item changes, and once when it
starts.

## API keys in a file (`src/key-export.js`)

Only when asked for, apart from backups, and encrypted with a passphrase the person chooses (at
least `PASSPHRASE_MIN_LENGTH`, 8, characters). Never synced.

```json
{ "format": "narro-keys", "version": 1, "createdAt": "2026-12-03T12:00:00.000Z",
  "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": "base64, 16 bytes" },
  "cipher": { "name": "AES-GCM", "iv": "base64, 12 bytes" }, "data": "base64" }
```

The key is PBKDF2-SHA-256 of the passphrase (600,000 rounds, a fresh salt), the cipher AES-256-GCM
(a fresh IV), and every header field is authenticated with it, so a changed header, like a changed
body or a wrong passphrase, fails as `'wrong-passphrase'`. Inside, encrypted:

```js
{ keys: { openai: '…', elevenlabs: '…' },                            // ENGINE_SECRET_IDS only
  servers: [{ endpoint: 'http://192.168.1.20:8880/v1', key: '…' }] }  // serverEndpoint: no user, password or query
```

| Function | |
|---|---|
| `exportKeys(passphrase, { servers = true })` | Reads the settings and the keys they name in one hold (`secrets.readSettingsAndKeys`), so each server key goes with the address it was saved for; encrypts after. `{ file, counts }`. Throws `KeyFileError` `'weak-passphrase'`, `'no-keys'`, `'locked'` or `'unreadable'`. Save with `keysFileName()`. |
| `readKeys(textOrBytes, passphrase)` | Decrypts and checks, changing nothing: `{ createdAt, keys, servers, counts }`. Throws `'not-keys'`, `'newer-version'` or `'wrong-passphrase'`. |
| `importKeys(read)` | One `updateSettingsAndKeys` hold: cloud keys go under their engine; a server key goes to every saved server here at the same endpoint, whatever its id, and nowhere else (the server in use only where its saved copy agrees). The settings don't change. `{ keys, servers, unmatched, stored }`. |

Keys go into the vault and are kept as it keeps keys: on this device, until the browser closes (never
written to disk), or behind its passphrase. While passphrase-protected keys are locked, both export
and import are refused (`'locked'`) and nothing changes: unlock first. When the vault can't read its
keys (`'unreadable'`), the same.
