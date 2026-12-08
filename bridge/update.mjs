import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { projectDirectory } from './protocol.mjs';

const repository = 'https://github.com/GANTERMIST/terminal-hub-browser.git';
const run = promisify(execFile);
const gitPath = join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe');
const maxBytes = 4 * 1024 * 1024;
const git = async (args, cwd, encoding = 'utf8') => {
  try {
    return (await run(gitPath, args, {
      cwd, encoding, windowsHide: true, timeout: 45000, maxBuffer: maxBytes + 65536,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
    })).stdout;
  } catch {
    throw new Error('GitHub update unavailable. Check network access to the GitHub repository.');
  }
};

function versionParts(v) {
  if (typeof v !== 'string' || !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(v)) throw Error('Invalid extension version');
  const p = v.split('.').map(Number);
  if (p.some(x => x > 65535)) throw Error('Invalid extension version');
  return [...p, 0, 0, 0, 0].slice(0, 4);
}
function newer(a, b) {
  const x = versionParts(a), y = versionParts(b);
  for (let i=0; i<4; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
function manifestPolicy(m) {
  // Any permissions or other manifest behavior changes need separate local review.
  const allowedChanges = new Set(['version', 'version_name', 'name', 'short_name', 'description']);
  const sort = x => Array.isArray(x) ? x.map(sort) :
    x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, sort(x[k])])) : x;
  return JSON.stringify(sort(Object.fromEntries(Object.entries(m).filter(([k]) => !allowedChanges.has(k)))));
}

export async function prepareUpdate() {
  const settings = JSON.parse(await readFile(join(projectDirectory, 'browser.json'), 'utf8'));
  if (!isAbsolute(settings.extensionDirectory) || !/^[a-z]:\\/i.test(settings.extensionDirectory)) throw Error('Invalid local extension path');
  const target = await realpath(settings.extensionDirectory);
  const local = JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'));
  const temp = await mkdtemp(join(dirname(target), '.terminal-hub-update-'));
  const cleanup = () => rm(temp, { recursive: true, force: true });
  try {
    const repo = join(temp, 'source.git'), staged = join(temp, 'extension');
    await git(['clone', '--bare', '--depth=1', '--single-branch', '--branch=main', '--', repository, repo], temp);
    const commit = String(await git(['rev-parse', 'HEAD'], repo)).trim();
    if (!/^[0-9a-f]{40,64}$/.test(commit)) throw Error('Invalid Git revision');
    const listing = String(await git(['ls-tree', '-r', '-z', commit, '--', 'extension/'], repo));
    let total = 0, count = 0;
    for (const entry of listing.split('\0').filter(Boolean)) {
      const match = /^(100644|100755) blob [0-9a-f]{40,64}\textension\/([A-Za-z0-9_.\/-]+)$/.exec(entry);
      if (!match) throw Error('Unsupported file in update');
      const path = match[2], parts = path.split('/');
      if (parts.some(p => !p || p === '.' || p === '..' || p.startsWith('.')) || ++count > 100) throw Error('Invalid update path');
      const dest = resolve(staged, ...parts);
      if (relative(staged, dest).startsWith('..')) throw Error('Invalid update path');
      const data = await git(['show', commit + ':extension/' + path], repo, 'buffer');
      total += data.length;
      if (total > maxBytes) throw Error('Update exceeds size limit');
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, data, { flag: 'wx' });
    }
    const candidate = JSON.parse(await readFile(join(staged, 'manifest.json'), 'utf8'));
    if (!newer(candidate.version, local.version)) {
      await cleanup();
      return { changed: false, currentVersion: local.version, latestVersion: candidate.version, commit };
    }
    if (manifestPolicy(candidate) !== manifestPolicy(local)) throw Error('Manifest changes require manual review');
    for (const name of ['rules.mjs','extra-rules.mjs']) {
      const oldRules = await readFile(join(projectDirectory, 'extension', name));
      const newRules = await readFile(join(staged, name));
      if (!oldRules.equals(newRules)) throw Error('Native bridge protocol changed; manual update required');
    }
    const expiry = Date.now() + 300000;
    return {
      changed: true, currentVersion: local.version, latestVersion: candidate.version, commit, cleanup,
      async apply() {
        if (Date.now() > expiry) throw Error('Update preview expired; check again');
        const current = JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'));
        if (current.version !== local.version || manifestPolicy(current) !== manifestPolicy(local)) throw Error('Local extension changed; check again');
        const backup = target + '.backup-' + Date.now();
        await rename(target, backup);
        try { await rename(staged, target); }
        catch (error) { await rename(backup, target); throw error; }
        await cleanup();
        return { version: candidate.version, commit };
      }
    };
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
}
