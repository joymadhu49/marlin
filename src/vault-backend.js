import { execFile } from 'node:child_process';

const SERVICE = 'Marlin';
export const validSecretName = (name) => typeof name === 'string' && /^[\w.\-]{1,64}$/.test(name);
export function validateSecretName(name) {
  if (!validSecretName(name)) throw new Error('Secret names use 1–64 letters, digits, dot, dash or underscore');
}

function runCommand(file, args) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout: 15000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve({ stdout });
    });
    child.stdin.on('error', reject);
    child.stdin.end();
  });
}

function missingSecret() {
  return Object.assign(new Error('Secret not found'), { code: 'ENOENT' });
}

/** Internal Keychain adapter. Never return its secret values through tools. */
export function createSecretBackend({ platform = process.platform, run = runCommand } = {}) {
  const assertSupported = () => {
    if (platform !== 'darwin') throw new Error(`Secret storage is not supported on ${platform}; Marlin keeps secrets in the macOS Keychain`);
  };
  const checkName = (name) => { validateSecretName(name); assertSupported(); };
  return {
    assertSupported,
    async set(name, value) {
      checkName(name);
      if (typeof value !== 'string' || value.length === 0) throw new Error('Secret must be a non-empty string');
      await run('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', name, '-w', value]);
    },
    async get(name) {
      checkName(name);
      try {
        const { stdout } = await run('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w']);
        return stdout.replace(/\n$/, '');
      } catch { throw missingSecret(); }
    },
    async remove(name) {
      checkName(name);
      await run('security', ['delete-generic-password', '-s', SERVICE, '-a', name]).catch(() => {});
    },
  };
}
