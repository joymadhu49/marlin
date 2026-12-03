import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Extract into an empty staging directory; callers own cleanup and promotion. */
export async function extractZip(archive, destination) {
  await mkdir(destination, { recursive: true });
  try { await run('unzip', ['-q', '-o', archive, '-d', destination]); }
  catch (e) { if (e.code !== 1) throw e; }
}
