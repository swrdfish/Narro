// The on-page player's voice line asks for the voice picker; the extension's settings page shows it.
// The page the player is on sends only that request ('open-voice-picker'): it never sees the voice
// lists, the libraries or keys. The background notes the request in chrome.storage.session (which
// content scripts can't read) and opens the settings page, which takes the request, whether it was
// open already or opens now, and shows the picker on the voice saved as the main one.

export const PICKER_REQUEST_KEY = 'openVoicePicker'; // chrome.storage.session: { at: ms }
// A request older than this isn't acted on: the settings page opened later, for something else.
export const PICKER_REQUEST_MAX_AGE = 60_000;

/** Notes a request for the picker (the background, before it opens the settings page). */
export async function requestVoicePicker(storage, now = Date.now()) {
  await storage.set({ [PICKER_REQUEST_KEY]: { at: now } });
}

/** Whether `value` (the stored request) asks for the picker now. */
export function freshRequest(value, now = Date.now()) {
  const at = value?.at;
  return Number.isFinite(at) && now >= at && now - at < PICKER_REQUEST_MAX_AGE;
}

/**
 * Takes a waiting request, if any: removes it and resolves whether it's fresh. The settings page
 * calls this when it loads and when the key changes (see followVoicePickerRequests).
 */
export async function takeVoicePickerRequest(storage, now = Date.now()) {
  const value = (await storage.get(PICKER_REQUEST_KEY).catch(() => ({})))?.[PICKER_REQUEST_KEY];
  if (value === undefined) return false;
  await storage.remove(PICKER_REQUEST_KEY).catch(() => {});
  return freshRequest(value, now);
}

/**
 * Calls `open()` for each request: one waiting when the page loads, and each made while it's open.
 * `storage` is chrome.storage.session and `onChanged` chrome.storage.onChanged.
 */
export function followVoicePickerRequests(storage, onChanged, open, now = () => Date.now()) {
  const take = async () => { if (await takeVoicePickerRequest(storage, now())) open(); };
  onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[PICKER_REQUEST_KEY]?.newValue) take();
  });
  return take();
}
