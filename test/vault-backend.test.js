import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretBackend } from '../src/vault-backend.js';

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'marlin-vault-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test('macOS retains the Marlin Keychain service and account commands', async (t) => {
  const calls = [];
  const vault = createSecretBackend({ platform: 'darwin', home: await fixture(t), run: async (...args) => {
    calls.push(args);
    return { stdout: 'test password\n' };
  } });
  await vault.set('wallet', 'test password');
  assert.equal(await vault.get('wallet'), 'test password');
  await vault.remove('wallet');
  assert.deepEqual(calls.map(([file, args]) => [file, args]), [
    ['security', ['add-generic-password', '-U', '-s', 'Marlin', '-a', 'wallet', '-w', 'test password']],
    ['security', ['find-generic-password', '-s', 'Marlin', '-a', 'wallet', '-w']],
    ['security', ['delete-generic-password', '-s', 'Marlin', '-a', 'wallet']],
  ]);
});

for (const platform of ['darwin']) {
  test(`${platform} validates names for set/get/remove and rejects empty or non-string secrets`, async (t) => {
    let calls = 0;
    const home = await fixture(t);
    const vault = createSecretBackend({ platform, home, run: async () => { calls++; return { stdout: '' }; } });
    for (const name of [undefined, null, 12, {}, [], '', 'a/b', 'a\\b', 'has space', 'a'.repeat(65)]) {
      await assert.rejects(vault.set(name, 'value'), /Secret names/);
      await assert.rejects(vault.get(name), /Secret names/);
      await assert.rejects(vault.remove(name), /Secret names/);
    }
    for (const value of ['', null, undefined, false, 12, {}, [], Buffer.from('bytes')]) {
      await assert.rejects(vault.set('wallet', value), /non-empty string/);
    }
    assert.equal(calls, 0);
    assert.deepEqual(await readdir(home), []);
  });
}

test('unsupported operating systems fail explicitly without executing commands', async (t) => {
  const vault = createSecretBackend({ platform: 'linux', home: await fixture(t), run: () => assert.fail('Unexpected command') });
  assert.throws(vault.assertSupported, /not supported on linux/);
  await assert.rejects(vault.set('wallet', 'password'), /not supported on linux/);
  await assert.rejects(vault.get('wallet'), /not supported on linux/);
  await assert.rejects(vault.remove('wallet'), /not supported on linux/);
});
