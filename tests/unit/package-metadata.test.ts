import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../..');
const tempDirectories: string[] = [];

function readTarEntry(tarball: Buffer, requestedName: string): Buffer | undefined {
  let offset = 0;
  while (offset + 512 <= tarball.length) {
    const header = tarball.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) return undefined;

    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullName = prefix ? `${prefix}/${name}` : name;
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = Number.parseInt(sizeText || '0', 8);
    const contentStart = offset + 512;
    if (fullName === requestedName) return tarball.subarray(contentStart, contentStart + size);
    offset = contentStart + Math.ceil(size / 512) * 512;
  }
  return undefined;
}

afterAll(() => {
  for (const directory of tempDirectories) rmSync(directory, { recursive: true, force: true });
});

describe('npm CLI package metadata', () => {
  it('keeps the dejavu executable in the packed manifest and includes its Node entry point', () => {
    const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      bin?: Record<string, string>;
    };
    expect(packageJson.bin).toEqual({ dejavu: 'dist/index.js' });

    const entryPath = join(repoRoot, 'dist/index.js');
    const entry = readFileSync(entryPath, 'utf8');
    expect(entry.startsWith('#!/usr/bin/env node')).toBe(true);

    const destination = mkdtempSync(join(tmpdir(), 'dejavu-npm-pack-'));
    tempDirectories.push(destination);
    const packResult = JSON.parse(
      execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', [
        'pack',
        '--ignore-scripts',
        '--json',
        '--pack-destination',
        destination,
      ], {
        cwd: repoRoot,
        encoding: 'utf8',
        shell: process.platform === 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    ) as Array<{ filename: string; files: Array<{ path: string }> }>;

    expect(packResult).toHaveLength(1);
    expect(packResult[0].files.map((file) => file.path)).toContain('dist/index.js');

    const tarball = gunzipSync(readFileSync(join(destination, packResult[0].filename)));
    const packedManifest = readTarEntry(tarball, 'package/package.json');
    expect(packedManifest).toBeDefined();
    expect(JSON.parse(packedManifest!.toString('utf8')).bin).toEqual({ dejavu: 'dist/index.js' });
    expect(readTarEntry(tarball, 'package/dist/index.js')?.toString('utf8')).toMatch(/^#!\/usr\/bin\/env node/);
  });
});
