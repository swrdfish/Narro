// Prints the release notes for a version: its section of CHANGELOG.md, then how to install it.
// The release workflow publishes them, and fails if the version has no section.
//   node scripts/release-notes.mjs 1.4.0
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * The notes for `version` from the changelog's text. Links to the repository's files become full
 * URLs at `tag`, since release notes aren't shown next to the files.
 */
export function releaseNotes(changelog, version, { repository, tag = `v${version}` }) {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => line.startsWith(`## ${version} `) || line === `## ${version}`);
  if (start < 0) throw new Error(`CHANGELOG.md has no section for ${version}. Add one before releasing.`);
  let end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  if (end < 0) end = lines.length;
  const base = `https://github.com/${repository}`;
  const body = lines.slice(start + 1, end).join('\n').trim()
    .replace(/\]\(README\.md(#[^)]*)?\)/g, (_, anchor = '') => `](${base}${anchor || ''})`)
    .replace(/\]\(([A-Z_]+\.md)(#[^)]*)?\)/g, (_, file, anchor = '') => `](${base}/blob/${tag}/${file}${anchor})`);
  if (!body) throw new Error(`CHANGELOG.md's section for ${version} is empty.`);
  return `${body}

## Install

1. Download \`narro-${version}.zip\` below and unzip it into a folder you'll keep.
2. Open \`chrome://extensions\` (or \`edge://extensions\`, \`brave://extensions\`) and turn on **Developer mode**.
3. Choose **Load unpacked** and select that folder.

To update, unzip over the same folder and click the reload icon on Narro's card. Your preferences and saved keys carry over. Reloading clears session-only keys and locks passphrase-protected keys. Full instructions are in the [README](${base}#install).

To check the download was built by GitHub from this repository's code: \`gh attestation verify narro-${version}.zip --repo ${repository}\`. \`SHA256SUMS.txt\` has its checksum.
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const version = process.argv[2];
  if (!version) {
    console.error('Usage: node scripts/release-notes.mjs <version>');
    process.exit(1);
  }
  const repository = process.env.GITHUB_REPOSITORY || 'jayjay181818/Narro';
  try {
    process.stdout.write(releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), version, { repository }));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
