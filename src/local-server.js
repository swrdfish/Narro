// The local server's voice list: the names typed in its Voices field, and what the server reports.
// Kept free of the page so it can be tested on its own.

/** Voice names from text such as "af_heart, af_bella+af_sky": trimmed, without blanks or repeats, in order. */
export function parseVoiceList(text) {
  const names = String(text ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  return [...new Set(names)];
}

/**
 * The Voice dropdown's entries, in order: the saved voice when neither list has it (so it's never
 * lost), then the names typed in Voices, then the server's names that weren't typed.
 */
export function voiceChoices(saved, mine = [], server = []) {
  const choices = [];
  const seen = new Set();
  const add = (name) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    choices.push(name);
  };
  if (saved && !mine.includes(saved) && !server.includes(saved)) add(saved);
  mine.forEach(add);
  server.forEach(add);
  return choices;
}

const nameOf = (entry) => (typeof entry === 'string' ? entry : entry?.id ?? entry?.voice_id ?? entry?.name);

function namesIn(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(nameOf).filter((name) => typeof name === 'string' && name.trim()).map((name) => name.trim()))];
}

/**
 * Voice names from a server's /audio/voices answer. Kokoro-FastAPI sends { voices: ["af_heart", …] };
 * others send objects with an id or name, or the list under `data`, or a bare list.
 */
export function voiceNamesFrom(json) {
  if (Array.isArray(json)) return namesIn(json);
  return namesIn(json?.voices ?? json?.data);
}

/** Model ids from a server's /models answer ({ data: [{ id }, …] }, as OpenAI sends it). */
export function modelIdsFrom(json) {
  return namesIn(Array.isArray(json) ? json : json?.data);
}
