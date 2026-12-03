// Where the settings page finds the key vault: the one place to connect a vault to the key
// controls (key-storage.js). It returns an object with the KeyVaultAdapter methods documented in
// key-storage.js, or null when there is no vault.
//
// With null, the "Keep API keys" section stays hidden and keys are kept as they always have been,
// which is the Remember mode. Connect the vault here and nowhere else, so options.js need not change.

/** @returns {Promise<import('./key-storage.js').KeyVaultAdapter | null>} */
export async function keyVaultAdapter() {
  return null;
}
