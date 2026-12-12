import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const productPaths = [
  'server', 'src', 'ar_v2/web', 'ar_v2/*.py', 'video_ar_backend/*.py',
  'vite.config.ts', 'index.html', 'ar-v2.html', 'package.json', 'pnpm-lock.yaml',
  'tools/desktop-build-identity.mjs',
];

export function verifySource(repo, git, commit) {
  const run = (...args) => execFileSync(git, ['-c', 'safe.directory=' + repo, '-C', repo, ...args],
    { windowsHide: true, encoding: 'utf8' }).trim();
  if (!/^[a-f0-9]{40}$/.test(commit) || run('rev-parse', 'HEAD') !== commit) throw new Error('Unexpected desktop revision');
  if (run('--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', ...productPaths)) {
    throw new Error('Unpublished application changes detected. Rebuild and verify the candidate before publishing.');
  }
}

// Only a newly built stage may create the list. The installed directory can
// contain private local assets and prior hashed chunks, which stay untouched.
export function describeStage(repo, stage, git, commit) {
  verifySource(repo, git, commit);
  const files = {};
  function visit(folder, prefix) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path, relative + '/');
      else if (entry.isFile()) files[relative] = digest(readFileSync(path));
      else throw new Error('Unexpected link in staged build');
    }
  }
  visit(stage, '');
  if (!files['index.html'] || !files['ar-v2.html'] || !Object.keys(files).some(file => /^assets\/main-.*\.js$/.test(file))) {
    throw new Error('Both application entry points and the main bundle are required');
  }
  return { version: 1, commit, files };
}

export function verifyDesktop(repo, git, commit, manifestPath, expectedHash) {
  verifySource(repo, git, commit);
  const bytes = readFileSync(manifestPath);
  if (digest(bytes) !== expectedHash) throw new Error('Desktop manifest changed');
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.version !== 1 || manifest.commit !== commit || !manifest.files['index.html']) throw new Error('Inconsistent build');
  for (const [file, hash] of Object.entries(manifest.files)) {
    if (file.split('/').some(segment => !segment || segment === '.' || segment === '..' || /[\\:]/.test(segment))) {
      throw new Error('Invalid artifact name');
    }
    const path = join(repo, 'dist', file);
    if (!lstatSync(path).isFile() || digest(readFileSync(path)) !== hash) throw new Error('Desktop artifact changed: ' + file);
  }
  return Object.keys(manifest.files).length;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [repo, git, commit, manifestPath, expectedHash] = process.argv.slice(2);
  verifyDesktop(repo, git, commit, manifestPath, expectedHash);
}
