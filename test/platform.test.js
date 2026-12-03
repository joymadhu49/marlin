import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dataHome, chromiumTarget } from '../src/platform.js';

test('macOS data lives in Application Support', () => {
  assert.match(dataHome('darwin', {}, '/Users/test'), /Library[\\/]Application Support[\\/]Marlin$/);
});
test('MARLIN_HOME overrides the data directory, including paths with spaces', () => {
  assert.equal(dataHome('darwin', { MARLIN_HOME: '/Volumes/Data/Marlin test' }, '/Users/test'), '/Volumes/Data/Marlin test');
});
test('Chromium downloads cover both Mac architectures and nothing else', () => {
  assert.equal(chromiumTarget('darwin', 'arm64').bucket, 'Mac_Arm');
  assert.equal(chromiumTarget('darwin', 'x64').bucket, 'Mac');
  assert.deepEqual(chromiumTarget('darwin', 'arm64').executable, ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium']);
  assert.throws(() => chromiumTarget('linux', 'x64'), /MARLIN_CHROMIUM/);
  assert.throws(() => chromiumTarget('win32', 'x64'), /not supported/);
});
