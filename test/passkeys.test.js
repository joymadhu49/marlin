import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Passkeys, PasskeyStore, keyNameFor } from '../src/passkeys.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'marlin-passkeys-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keychain = new Map();
  const calls = [];
  const secrets = {
    get: async (name) => { calls.push(['get', name]); if (!keychain.has(name)) throw new Error('Secret not found'); return keychain.get(name); },
    set: async (name, value) => { calls.push(['set', name]); keychain.set(name, value); },
  };
  const store = () => new PasskeyStore({ file: join(dir, 'passkeys.enc'), secrets, keyName: 'passkeys.test' });
  return { dir, keychain, calls, store };
}
const credential = (id, extra = {}) => ({ credentialId: id, isResidentCredential: true, rpId: 'example.test', privateKey: `PRIVATE-${id}`, userHandle: 'dQ==', signCount: 1, userName: 'ada@example.test', userDisplayName: 'Ada', ...extra });

// A tab as Passkeys sees it: a page that hands out one DevTools session. Like
// Chromium, the session reports every change as an event, including the changes
// Marlin itself asked for.
let tabs = 0;
function tab() {
  const session = new EventEmitter();
  const authenticatorId = `auth-${++tabs}`;
  session.sent = [];
  session.held = new Map();
  session.send = async (method, params = {}) => {
    session.sent.push([method, params]);
    if (method === 'WebAuthn.addVirtualAuthenticator') return { authenticatorId };
    if (method === 'WebAuthn.addCredential') {
      session.held.set(params.credential.credentialId, params.credential);
      session.emit('WebAuthn.credentialAdded', { authenticatorId, credential: params.credential });
    }
    if (method === 'WebAuthn.removeCredential' && session.held.delete(params.credentialId)) {
      session.emit('WebAuthn.credentialDeleted', { authenticatorId, credentialId: params.credentialId });
    }
    return {};
  };
  const page = new EventEmitter();
  page.createCDPSession = async () => session;
  return { page, session };
}
const settled = async (passkeys) => { for (let i = 0; i < 4; i++) { await new Promise((r) => setImmediate(r)); await passkeys.queue; } };

test('an empty store never touches the Keychain', async (t) => {
  const { calls, store } = fixture(t);
  const s = await store().load();
  assert.deepEqual(s.list(), []);
  assert.deepEqual(calls, []);
});

test('passkeys survive a restart, encrypted on disk with a Keychain-held key', async (t) => {
  const { dir, keychain, store } = fixture(t);
  const first = await store().load();
  await first.put(credential('one'));
  await first.put(credential('two', { rpId: 'other.test' }));
  const file = join(dir, 'passkeys.enc');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /PRIVATE|example\.test|ada@/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(Buffer.from(keychain.get('passkeys.test'), 'base64').length, 32);
  const again = await store().load();
  assert.deepEqual(again.list().map((r) => r.credential.privateKey).sort(), ['PRIVATE-one', 'PRIVATE-two']);
  assert.equal(again.problem, null);
});

test('a file this Keychain cannot unlock is set aside, not overwritten', async (t) => {
  const { dir, keychain, store } = fixture(t);
  await (await store().load()).put(credential('one'));
  keychain.clear(); // another Mac, or a reset Keychain
  const locked = await store().load();
  assert.deepEqual(locked.list(), []);
  assert.match(locked.problem, /could not be unlocked/);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('passkeys.enc.locked-')).length, 1);
  await locked.put(credential('fresh'));
  assert.deepEqual((await store().load()).list().map((r) => r.credential.credentialId), ['fresh']);
});

test('a tampered file is rejected', async (t) => {
  const { dir, store } = fixture(t);
  await (await store().load()).put(credential('one'));
  const file = join(dir, 'passkeys.enc');
  const body = JSON.parse(readFileSync(file, 'utf8'));
  body.data = Buffer.from('tampered').toString('base64');
  writeFileSync(file, JSON.stringify(body));
  assert.match((await store().load()).problem, /could not be unlocked/);
});

test('each data directory gets its own Keychain key name', () => {
  assert.match(keyNameFor('/Users/a/Library/Application Support/Marlin'), /^passkeys\.[a-f0-9]{16}$/);
  assert.notEqual(keyNameFor('/a'), keyNameFor('/b'));
});

test('a new tab gets a software authenticator loaded with every stored passkey', async (t) => {
  const { store } = fixture(t);
  await (await store().load()).put(credential('one'));
  const passkeys = new Passkeys({ store: store() });
  const { page, session } = tab();
  await passkeys.attach(page);
  await passkeys.attach(page); // second call is a no-op
  assert.deepEqual(session.sent.map(([m]) => m), ['WebAuthn.enable', 'WebAuthn.addVirtualAuthenticator', 'WebAuthn.addCredential']);
  assert.deepEqual(session.sent[0][1], { enableUI: false });
  const { options } = session.sent[1][1];
  assert.equal(options.transport, 'internal');
  assert.equal(options.hasResidentKey && options.hasUserVerification && options.isUserVerified, true);
  assert.equal(session.held.get('one').privateKey, 'PRIVATE-one');
});

test('a passkey created in one tab is saved and reaches the other tabs', async (t) => {
  const { store } = fixture(t);
  const notes = [];
  const passkeys = new Passkeys({ store: store(), note: (text) => notes.push(text) });
  const a = tab(), b = tab();
  await passkeys.attach(a.page); await passkeys.attach(b.page);
  a.session.emit('WebAuthn.credentialAdded', { credential: credential('new') });
  await settled(passkeys);
  assert.equal(b.session.held.get('new').privateKey, 'PRIVATE-new');
  assert.equal(a.session.sent.some(([m]) => m === 'WebAuthn.addCredential'), false, 'the creating tab already holds it');
  assert.deepEqual((await store().load()).list().map((r) => r.credential.credentialId), ['new']);
  assert.match(notes[0], /Passkey created for example\.test \(ada@example\.test\)/);
  assert.deepEqual(passkeys.list().map((p) => [p.site, p.account, p.signIns]), [['example.test', 'ada@example.test', 0]]);
});

test('a sign-in in one tab moves the counter forward everywhere', async (t) => {
  const { store } = fixture(t);
  const notes = [];
  const passkeys = new Passkeys({ store: store(), note: (text) => notes.push(text) });
  const a = tab(), b = tab();
  await passkeys.attach(a.page); await passkeys.attach(b.page);
  a.session.emit('WebAuthn.credentialAdded', { credential: credential('k') });
  a.session.emit('WebAuthn.credentialAsserted', { credential: credential('k', { signCount: 2 }) });
  await settled(passkeys);
  assert.equal(b.session.held.get('k').signCount, 2, 'the other tab holds the passkey with the new counter');
  assert.equal(a.session.held.size, 0, 'the fake tab that signed in is not rewritten');
  assert.equal((await store().load()).get('k').credential.signCount, 2, 'refreshing another tab must not read as a deletion');
  assert.match(notes.at(-1), /Signed in to example\.test with the passkey for ada@example\.test/);
  // The echo of our own update, and a stale counter from a tab that was behind, change nothing.
  const before = b.session.sent.length;
  b.session.emit('WebAuthn.credentialAdded', { credential: credential('k', { signCount: 2 }) });
  b.session.emit('WebAuthn.credentialAsserted', { credential: credential('k', { signCount: 1 }) });
  await settled(passkeys);
  assert.equal(a.session.sent.filter(([m]) => m === 'WebAuthn.addCredential').length, 0);
  assert.equal(b.session.sent.length, before);
  assert.equal(passkeys.list()[0].signIns, 1);
});

test('deleting a passkey removes it from the store and from every tab', async (t) => {
  const { store } = fixture(t);
  const passkeys = new Passkeys({ store: store() });
  const a = tab(), b = tab();
  await passkeys.attach(a.page); await passkeys.attach(b.page);
  a.session.emit('WebAuthn.credentialAdded', { credential: credential('k') });
  await settled(passkeys);
  const [{ id }] = passkeys.list();
  assert.equal(await passkeys.remove('nope'), null);
  assert.deepEqual(await passkeys.remove(id), { site: 'example.test', account: 'ada@example.test' });
  assert.equal(b.session.held.size, 0);
  assert.ok(a.session.sent.some(([m, p]) => m === 'WebAuthn.removeCredential' && p.credentialId === 'k'));
  assert.deepEqual((await store().load()).list(), []);
});

test('a site that signals a passkey as deleted removes it here too', async (t) => {
  const { store } = fixture(t);
  const notes = [];
  const passkeys = new Passkeys({ store: store(), note: (text) => notes.push(text) });
  const a = tab(), b = tab();
  await passkeys.attach(a.page); await passkeys.attach(b.page);
  a.session.emit('WebAuthn.credentialAdded', { credential: credential('k') });
  a.session.emit('WebAuthn.credentialDeleted', { credentialId: 'k' });
  await settled(passkeys);
  assert.equal(b.session.held.size, 0);
  assert.deepEqual(passkeys.list(), []);
  assert.match(notes.at(-1), /example\.test removed the passkey/);
});

test('a closed tab is no longer updated', async (t) => {
  const { store } = fixture(t);
  const passkeys = new Passkeys({ store: store() });
  const a = tab(), b = tab();
  await passkeys.attach(a.page); await passkeys.attach(b.page);
  b.page.emit('close');
  a.session.emit('WebAuthn.credentialAdded', { credential: credential('k') });
  await settled(passkeys);
  assert.equal(b.session.held.size, 0);
});
