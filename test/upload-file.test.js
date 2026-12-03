import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
mock.module('../src/paths.js', { namedExports: {
  paths: { profile: '/data/profile', shots: '/data/shots' }, chromiumPath() {}, readJson: () => [], writeJson() {},
} });
mock.module('../src/vault.js', { namedExports: {
  listSecrets: () => [], revealSecret: async () => '', redact: (text) => text,
} });
const { buildTools, localFile } = await import('../src/tools.js');
const { fileInputFor } = await import('../src/snapshot.js');

const dir = mkdtempSync(join(tmpdir(), 'marlin-upload-'));
const video = join(dir, 'clip one.mp4');
writeFileSync(video, 'video');
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('localFile accepts an existing absolute file', () => {
  assert.equal(localFile(video), video);
  assert.equal(localFile(`  ${video}  `), video);
});

test('localFile expands ~ to the home directory', () => {
  assert.throws(() => localFile('~/marlin-missing-upload.mp4'), new RegExp(`No file at ${join(homedir(), 'marlin-missing-upload.mp4').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

test('localFile rejects relative paths, missing files and directories', () => {
  assert.throws(() => localFile('clip.mp4'), /absolute path/);
  assert.throws(() => localFile(join(dir, 'missing.mp4')), /No file at/);
  assert.throws(() => localFile(dir), /is not a file/);
});

// A minimal DOM for the in-page lookup.
function element(tagName, props = {}) {
  const el = { tagName, isConnected: true, children: [], shadowRoot: null, disabled: false, ...props };
  el.querySelectorAll = () => {
    const all = [];
    const visit = (node) => { for (const child of node.children) { all.push(child); visit(child); } };
    visit(el);
    return all;
  };
  el.querySelector = () => el.querySelectorAll().find((x) => x.tagName === 'INPUT' && x.type === 'file') || null;
  return el;
}
function withDom(body, refs, run) {
  const saved = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { __marlinRefs: new Map(Object.entries(refs)) };
  globalThis.document = body;
  try { return run(); } finally { globalThis.window = saved.window; globalThis.document = saved.document; }
}

test('fileInputFor resolves a ref that is, wraps or labels a file input', () => {
  const input = element('INPUT', { type: 'file' });
  const zone = element('DIV', { children: [input] });
  const label = element('LABEL', { control: input });
  const button = element('BUTTON');
  withDom(element('BODY', { children: [zone, label, button] }), { e1: input, e2: zone, e3: label, e4: button }, () => {
    assert.equal(fileInputFor('e1'), input);
    assert.equal(fileInputFor('e2'), input);
    assert.equal(fileInputFor('e3'), input);
    assert.equal(fileInputFor('e4'), null);
    assert.equal(fileInputFor('e9'), null);
  });
});

test('fileInputFor ignores a stale ref', () => {
  const input = element('INPUT', { type: 'file', isConnected: false });
  withDom(element('BODY'), { e1: input }, () => assert.equal(fileInputFor('e1'), null));
});

test('fileInputFor without a ref finds a usable input, shadow roots included', () => {
  const disabled = element('INPUT', { type: 'file', disabled: true });
  const text = element('INPUT', { type: 'text' });
  const inShadow = element('INPUT', { type: 'file' });
  const host = element('DIV', { shadowRoot: element('ROOT', { children: [inShadow] }) });
  withDom(element('BODY', { children: [text, host, disabled] }), {}, () => assert.equal(fileInputFor(null), inShadow));
  withDom(element('BODY', { children: [text] }), {}, () => assert.equal(fileInputFor(null), null));
});

// The tool against a fake page: which path it takes and what it sends.
function fakePage({ input, chooser } = {}) {
  const calls = { uploaded: null, accepted: null, intercept: [], clicks: 0 };
  const handle = (value) => ({ asElement: () => value });
  const inputHandle = input && { evaluate: async () => input.multiple, uploadFile: async (...files) => { calls.uploaded = files; } };
  const realm = {
    evaluateHandle: async (fn) => handle(fn === fileInputFor ? inputHandle || null : null),
    evaluate: async (fn) => (fn.name === 'locateRef' ? { x: 5, y: 5, label: 'Select files' } : fn.name === 'snapshotInPage'
      ? { title: 'Upload', url: 'https://studio.youtube.com/', viewport: '1x1', scroll: '0/0', focused: null, elements: [], total: 0, text: '' } : ''),
  };
  const page = {
    target: () => ({ _targetId: 'ABCDEF0123456789' }),
    url: () => 'https://studio.youtube.com/',
    mainFrame: () => ({ isolatedRealm: () => realm }),
    mouse: { click: async () => { calls.clicks++; } },
    waitForNetworkIdle: async () => {},
    waitForFileChooser: async () => { if (!chooser) throw new Error('timeout'); return { accept: async (files) => { calls.accepted = files; } }; },
    _client: () => ({ send: async (method, params) => { calls.intercept.push([method, params]); } }),
  };
  return { page, calls };
}
function toolsFor(page) {
  const mb = { config: { signPolicy: 'smart' }, dialogs: new Map(), browser: { targets: () => [] }, pageFor: async () => page,
    extensionForUrl: () => null, drainEvents: () => [], builtinId: 'builtin' };
  return buildTools(mb);
}

test('upload_file sets files straight on the page file input', async () => {
  const { page, calls } = fakePage({ input: { multiple: false } });
  const out = await toolsFor(page).upload_file.run({ paths: [video] });
  assert.deepEqual(calls.uploaded, [video]);
  assert.equal(calls.clicks, 0);
  assert.match(out.text, /Attached 1 file through the file input: clip one\.mp4/);
});

test('upload_file refuses several files for a single-file input', async () => {
  const { page, calls } = fakePage({ input: { multiple: false } });
  await assert.rejects(toolsFor(page).upload_file.run({ paths: [video, video] }), /one file at a time/);
  assert.equal(calls.uploaded, null);
});

test('upload_file clicks a button ref, answers the picker and re-enables it', async () => {
  const { page, calls } = fakePage({ chooser: true });
  const out = await toolsFor(page).upload_file.run({ paths: [video], ref: 'e4' });
  assert.equal(calls.clicks, 1);
  assert.deepEqual(calls.accepted, [video]);
  assert.deepEqual(calls.intercept, [['Page.setInterceptFileChooserDialog', { enabled: false }]]);
  assert.match(out.text, /through the file picker/);
});

test('upload_file explains when nothing on the page takes files', async () => {
  const none = fakePage();
  await assert.rejects(toolsFor(none.page).upload_file.run({ paths: [video] }), /No file input on this page/);
  const button = fakePage();
  await assert.rejects(toolsFor(button.page).upload_file.run({ paths: [video], ref: 'e4' }), /did not open a file picker/);
  assert.deepEqual(button.calls.intercept, [['Page.setInterceptFileChooserDialog', { enabled: false }]]);
});

test('upload_file checks the files before touching the page', async () => {
  const { page, calls } = fakePage({ input: { multiple: true } });
  await assert.rejects(toolsFor(page).upload_file.run({ paths: [join(dir, 'missing.mp4')] }), /No file at/);
  assert.equal(calls.uploaded, null);
});

// Text entry: short text is key presses, long text goes in line by line.
const { enterText } = await import('../src/tools.js');
function keyboard() {
  const calls = [];
  return { calls, type: async (text, opts) => calls.push(['type', text, opts]), press: async (key) => calls.push(['press', key]), sendCharacter: async (text) => calls.push(['insert', text]) };
}

test('short text is typed key by key', async () => {
  const kb = keyboard();
  await enterText(kb, 'hello world');
  assert.deepEqual(kb.calls, [['type', 'hello world', { delay: 8 }]]);
});

test('long text is inserted a line at a time with real Enter presses', async () => {
  const kb = keyboard();
  const line = 'x'.repeat(100);
  await enterText(kb, `${line}\n\n${line}\r\nend`);
  assert.deepEqual(kb.calls, [['insert', line], ['press', 'Enter'], ['press', 'Enter'], ['insert', line], ['press', 'Enter'], ['insert', 'end']]);
});

test('byKey forces key presses for long secrets', async () => {
  const kb = keyboard();
  const phrase = 'word '.repeat(40);
  await enterText(kb, phrase, { byKey: true });
  assert.deepEqual(kb.calls, [['type', phrase, { delay: 8 }]]);
});
