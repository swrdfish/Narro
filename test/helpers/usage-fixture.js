// Synthetic usage counts for the usage view and section tests: two months, with a priced cloud
// voice, an unpriced one, a local server and a free in-browser voice. Nothing real.
import { emptyBucket } from '../../src/usage.js';

/** 15 December 2026, noon, local time. */
export const NOW = new Date(2026, 11, 15, 12).getTime();
const bucket = (fields) => ({ ...emptyBucket(), ...fields });

export const STORE = {
  format: 1,
  recent: [],
  days: {
    '2026-11-20': {
      'elevenlabs|eleven_v3': bucket({ clips: 4, attempts: 4, chars: 2000, ms: 120_000, heardMs: 90_000, micros: 160_000 }),
    },
    '2026-12-03': {
      'openai|gpt-realtime-2.1-mini': bucket({ clips: 10, attempts: 11, chars: 3000, ms: 200_000, lostMs: 5000, heardMs: 150_000, micros: 120_000 }),
      'localServer|': bucket({ clips: 3, attempts: 3, chars: 900, ms: 60_000, heardMs: 60_000, unpricedMs: 60_000 }),
    },
    '2026-12-10': {
      'openrouter|google/gemini-3.8-flash-tts': bucket({ clips: 2, failed: 1, attempts: 4, chars: 600, ms: 30_000, unpricedMs: 30_000 }),
      'kokoro|': bucket({ clips: 5, attempts: 5, chars: 1500, ms: 100_000, heardMs: 120_000 }),
    },
  },
};
