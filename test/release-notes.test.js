import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { releaseNotes } from '../scripts/release-notes.mjs';

const changelog = `# Changelog

Intro text.

## 1.5.0 (1 January 2027)

### Added

- **A thing.** See [Install](README.md#install) and [FORK_CHANGES.md](FORK_CHANGES.md#gpt-live-not-offered).

## 1.4.0 (1 December 2026)

- Older.
`;

test("release notes are the version's changelog section, with links made absolute, then how to install", () => {
  const notes = releaseNotes(changelog, '1.5.0', { repository: 'someone/Narro' });
  assert.ok(notes.startsWith('### Added\n\n- **A thing.**'), 'the heading line with the date is left out');
  assert.ok(!notes.includes('Older.'), "the next version's section is left out");
  assert.ok(notes.includes('[Install](https://github.com/someone/Narro#install)'));
  assert.ok(notes.includes('[FORK_CHANGES.md](https://github.com/someone/Narro/blob/v1.5.0/FORK_CHANGES.md#gpt-live-not-offered)'));
  assert.ok(notes.includes('Download `narro-1.5.0.zip`'));
  assert.ok(notes.includes('gh attestation verify narro-1.5.0.zip --repo someone/Narro'));
});

test('the last section runs to the end of the file', () => {
  assert.ok(releaseNotes(changelog, '1.4.0', { repository: 'someone/Narro' }).startsWith('- Older.'));
});

test('a version without a changelog section stops the release', () => {
  assert.throws(() => releaseNotes(changelog, '9.9.9', { repository: 'someone/Narro' }), /CHANGELOG\.md has no section for 9\.9\.9/);
  assert.throws(() => releaseNotes(changelog, '1.5', { repository: 'someone/Narro' }), /no section for 1\.5\b/, 'a prefix of a version is not a match');
});

test("the project's own changelog has a section for its current version", () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.doesNotThrow(() => releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), version, { repository: 'jayjay181818/Narro' }));
});
