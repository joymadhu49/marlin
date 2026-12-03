// Marlin's own passkeys.
//
// The Chromium binary Marlin ships cannot reach iCloud Keychain passkeys (Apple
// grants that entitlement per browser) and cannot keep its own Touch ID passkeys
// (its keychain group is compiled for another signer). So Marlin gives every tab
// a software authenticator through the DevTools protocol and keeps the passkeys
// itself: encrypted on disk, with the encryption key in the macOS Keychain.
//
// There is no fingerprint prompt. Whoever can drive this Marlin profile can use
// its passkeys, exactly as they can use its cookies. A passkey still only works
// on the site that created it.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const AUTHENTICATOR = {
  protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal',
  hasResidentKey: true, hasUserVerification: true, isUserVerified: true,
  automaticPresenceSimulation: true,
};
const FIELDS = ['credentialId', 'isResidentCredential', 'rpId', 'privateKey', 'userHandle', 'signCount',
  'backupEligibility', 'backupState', 'userName', 'userDisplayName', 'largeBlob'];

/** The Keychain account that holds the encryption key for one Marlin data directory. */
export const keyNameFor = (home) => `passkeys.${createHash('sha256').update(home).digest('hex').slice(0, 16)}`;

/** Passkeys at rest: one AES-256-GCM file, its key held by the secret backend. */
export class PasskeyStore {
  constructor({ file, secrets, keyName }) {
    this.file = file;
    this.secrets = secrets;
    this.keyName = keyName;
    this.items = new Map(); // credentialId -> record
    this.key = null;
    this.problem = null;
  }

  /** Reads the stored passkeys. Without a file there is nothing to do and the Keychain is not touched. */
  async load() {
    this.items.clear();
    this.problem = null;
    if (!existsSync(this.file)) return this;
    try {
      this.key = Buffer.from(await this.secrets.get(this.keyName), 'base64');
      const { iv, tag, data } = JSON.parse(readFileSync(this.file, 'utf8'));
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
      for (const record of JSON.parse(plain).passkeys) this.items.set(record.credential.credentialId, record);
    } catch {
      // Wrong Mac, a reset Keychain or a damaged file. Keep the file for recovery and start empty.
      this.key = null;
      this.problem = 'Stored passkeys could not be unlocked with this Mac\'s Keychain. They were set aside, not deleted.';
      try { renameSync(this.file, `${this.file}.locked-${Date.now()}`); } catch {}
    }
    return this;
  }

  list() { return [...this.items.values()]; }
  get(id) { return this.items.get(id); }

  /** Saves a new or changed passkey. Returns its record. */
  async put(credential) {
    const previous = this.items.get(credential.credentialId);
    const record = {
      credential: Object.fromEntries(FIELDS.filter((f) => credential[f] !== undefined).map((f) => [f, credential[f]])),
      created: previous?.created ?? new Date().toISOString(),
      used: previous ? new Date().toISOString() : null,
    };
    this.items.set(credential.credentialId, record);
    await this.#save();
    return record;
  }

  async remove(id) {
    if (!this.items.delete(id)) return false;
    await this.#save();
    return true;
  }

  async #save() {
    if (!this.key) {
      this.key = randomBytes(32);
      await this.secrets.set(this.keyName, this.key.toString('base64'));
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify({ passkeys: this.list() }), 'utf8'), cipher.final()]);
    const pending = `${this.file}.tmp`;
    writeFileSync(pending, JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }));
    chmodSync(pending, 0o600);
    renameSync(pending, this.file);
  }
}

const shortId = (id) => createHash('sha256').update(id).digest('hex').slice(0, 8);
const who = (c) => c.userName || c.userDisplayName || 'unnamed account';

/** Gives each tab a software authenticator and keeps all of them in step with the store. */
export class Passkeys {
  constructor({ store, note = () => {} }) {
    this.store = store;
    this.note = note;
    this.tabs = new Map(); // CDP session -> authenticatorId
    this.own = new Map(); // "authenticatorId add|del credentialId" -> expiry, for changes Marlin made itself
    this.queue = Promise.resolve();
    this.ready = store.load().then(() => { if (store.problem) note(store.problem); });
  }

  /** Call for every new page. Safe to call twice; failures leave the page with Chromium's own behaviour. */
  async attach(page) {
    if (page.__marlinPasskeys) return;
    page.__marlinPasskeys = true;
    await this.ready;
    const session = await page.createCDPSession();
    await session.send('WebAuthn.enable', { enableUI: false });
    const { authenticatorId } = await session.send('WebAuthn.addVirtualAuthenticator', { options: AUTHENTICATOR });
    this.tabs.set(session, authenticatorId);
    for (const { credential } of this.store.list()) await this.#add(session, credential).catch(() => {});
    const forget = () => this.tabs.delete(session);
    page.once?.('close', forget);
    session.once?.('disconnected', forget);
    // One change at a time, and never Marlin's own: Chromium reports those as events too.
    const on = (name, kind, fn) => session.on(`WebAuthn.${name}`, (event) => {
      if (kind && this.#mine(session, kind, event.credential?.credentialId ?? event.credentialId)) return;
      this.queue = this.queue.then(() => fn(event)).catch(() => {});
    });
    on('credentialAdded', 'add', (e) => this.#changed(e.credential, session, 'created'));
    on('credentialAsserted', null, (e) => this.#changed(e.credential, session, 'used'));
    on('credentialUpdated', null, (e) => this.#changed(e.credential, session, 'updated'));
    on('credentialDeleted', 'del', (e) => this.#deleted(e.credentialId, session));
  }

  list() {
    return this.store.list().map(({ credential: c, created, used }) => ({
      id: shortId(c.credentialId), site: c.rpId, account: who(c), created, used, signIns: Math.max(0, (c.signCount || 0) - 1),
    }));
  }

  /** Deletes a passkey by the short id that list() shows. */
  async remove(id) {
    const hit = this.store.list().find(({ credential }) => shortId(credential.credentialId) === id);
    if (!hit) return null;
    const { credential } = hit;
    await this.store.remove(credential.credentialId);
    await this.#each(null, (session) => this.#drop(session, credential.credentialId));
    return { site: credential.rpId, account: who(credential) };
  }

  // A site created, used or renamed a passkey in one tab: save it and bring the other tabs up to date.
  async #changed(credential, from, what) {
    const known = this.store.get(credential.credentialId)?.credential;
    // A tab that was behind reports an old counter; never move a passkey backwards.
    if (known && (credential.signCount || 0) < (known.signCount || 0)) return;
    if (known && FIELDS.every((f) => (known[f] ?? null) === (credential[f] ?? null))) return;
    await this.store.put(credential);
    // The protocol cannot edit a passkey in place: other tabs get it removed and added again.
    await this.#each(from, async (session) => {
      if (known) await this.#drop(session, credential.credentialId).catch(() => {});
      await this.#add(session, credential);
    });
    if (what === 'created' && !known) this.note(`Passkey created for ${credential.rpId} (${who(credential)}). Marlin keeps it and signs in with it from now on.`);
    else if (what === 'used') this.note(`Signed in to ${credential.rpId} with the passkey for ${who(credential)}.`);
  }

  // A site told the browser that a passkey no longer exists.
  async #deleted(credentialId, from) {
    const known = this.store.get(credentialId)?.credential;
    if (!known) return;
    await this.store.remove(credentialId);
    await this.#each(from, (session) => this.#drop(session, credentialId));
    this.note(`${known.rpId} removed the passkey for ${who(known)}.`);
  }

  #add(session, credential) {
    const authenticatorId = this.tabs.get(session);
    this.own.set(`${authenticatorId} add ${credential.credentialId}`, Date.now() + 10_000);
    return session.send('WebAuthn.addCredential', { authenticatorId, credential });
  }

  #drop(session, credentialId) {
    const authenticatorId = this.tabs.get(session);
    this.own.set(`${authenticatorId} del ${credentialId}`, Date.now() + 10_000);
    return session.send('WebAuthn.removeCredential', { authenticatorId, credentialId });
  }

  /** True once for each event that only repeats what #add or #drop just did. */
  #mine(session, kind, credentialId) {
    const key = `${this.tabs.get(session)} ${kind} ${credentialId}`;
    const until = this.own.get(key);
    if (!until) return false;
    this.own.delete(key);
    return Date.now() < until;
  }

  async #each(except, fn) {
    for (const session of [...this.tabs.keys()]) {
      if (session === except) continue;
      await fn(session).catch(() => {});
    }
  }
}
