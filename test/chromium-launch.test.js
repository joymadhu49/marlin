import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
mock.module('../src/paths.js', { namedExports: {
  paths: { profile: '/data/profile' }, chromiumPath() {}, readJson: () => [], writeJson() {},
} });
const { chromiumEnv, chromiumArgs } = await import('../src/browser.js');

// A configured OAuth client, even a fake one, turns on Chromium's Google
// account consistency (DICE). Its token exchange then fails and Chromium signs
// the user out of every Google site at the next start or 12 hours after login.
test('Chromium never receives a fake Google OAuth client', () => {
  const env = chromiumEnv({ PATH: '/usr/bin' });
  assert.equal(env.GOOGLE_DEFAULT_CLIENT_ID, undefined);
  assert.equal(env.GOOGLE_DEFAULT_CLIENT_SECRET, undefined);
  assert.equal(env.PATH, '/usr/bin');
});

test('an OAuth client inherited from the shell does not reach Chromium', () => {
  const env = chromiumEnv({ GOOGLE_DEFAULT_CLIENT_ID: 'no', GOOGLE_DEFAULT_CLIENT_SECRET: 'no' });
  assert.equal('GOOGLE_DEFAULT_CLIENT_ID' in env, false);
  assert.equal('GOOGLE_DEFAULT_CLIENT_SECRET' in env, false);
});

test('the API key placeholder still hides the missing API keys bar', () => {
  assert.equal(chromiumEnv({}).GOOGLE_API_KEY, 'no');
});

test('the caller environment is not modified', () => {
  const source = { GOOGLE_DEFAULT_CLIENT_ID: 'real' };
  chromiumEnv(source);
  assert.deepEqual(source, { GOOGLE_DEFAULT_CLIENT_ID: 'real' });
});

const config = { cdpPort: 47616, lowMemory: true, chromiumFlags: ['--custom-flag'] };

test('browser sign-in stays off and occluded windows keep rendering', () => {
  const args = chromiumArgs(config);
  assert.ok(args.includes('--allow-browser-signin=false'));
  assert.ok(args.includes('--disable-backgrounding-occluded-windows'));
  assert.ok(args.includes('--user-data-dir=/data/profile'));
  assert.ok(args.includes('--custom-flag'));
});

test('a normal start opens a window, a background start opens none itself', () => {
  assert.equal(chromiumArgs(config).at(-1), 'about:blank');
  const background = chromiumArgs(config, { background: true });
  assert.equal(background.at(-1), '--no-startup-window');
  assert.equal(background.includes('about:blank'), false);
});

test('headless wins over a background start', () => {
  const args = chromiumArgs({ ...config, headless: true }, { background: true });
  assert.equal(args.at(-1), '--headless=new');
  assert.equal(args.includes('--no-startup-window'), false);
});

test('user flags come after the defaults so they can override them', () => {
  const args = chromiumArgs({ ...config, chromiumFlags: ['--allow-browser-signin=true'] });
  assert.ok(args.indexOf('--allow-browser-signin=true') > args.indexOf('--allow-browser-signin=false'));
});
