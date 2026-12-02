import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync, writeSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import {
  addExclusion, auditStoredRecords, buildPrivacyPreview, forgetProject, formatPrivacyFindings,
  formatPrivacyPreview, isExcludedPath, isOptedOut, isSuppressed, normalizeExclusionPattern,
  removeExclusion, setProjectOptOut,
} from '../../src/services/privacyControl.js';
import { buildHandoff } from '../../src/services/handoff.js';
import { classifyProject } from '../../src/services/lifecycle.js';
import { discoverWorktrees } from '../../src/services/worktrees.js';
import { JsonlEventIngestion } from '../../src/sources/ingestion.js';
import { getShellPaths } from '../../src/shell/powershell.js';
import { buildProgram } from '../../src/cli/program.js';
import type { ProjectMatch } from '../../src/services/projects.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');

describe('v0.4 privacy control center', () => {
  let h: TestHarness;
  let originalAppData: string | undefined;
  beforeEach(() => {
    h = createHarness(NOW);
    originalAppData = process.env.APPDATA;
    process.env.APPDATA = h.dir;
  });
  afterEach(() => {
    h.cleanup();
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
  });

  function project(): ProjectMatch {
    const id = h.store.upsertProject(h.dir, 'alpha', 'scan');
    return { id, name: 'alpha', path: h.dir, lastActivityAt: NOW.toISOString(), matchType: 'exact-name' };
  }

  it('normalizes exclusions and rejects broad or malformed patterns', () => {
    expect(normalizeExclusionPattern(' C:\\Dev\\Secrets\\ ')).toBe('c:/dev/secrets');
    expect(normalizeExclusionPattern('*')).toBeNull();
    expect(normalizeExclusionPattern('C:\\')).toBeNull();
    expect(normalizeExclusionPattern('')).toBeNull();
    expect(normalizeExclusionPattern('a\n')).toBeNull();
  });

  it('adds and removes exclusions from configuration', () => {
    const path = join(h.dir, 'config.json');
    const added = addExclusion('secrets', h.store, path);
    expect(added.ok).toBe(true);
    expect(added.exclusions).toContain('secrets');
    expect(addExclusion('SECRETS', h.store, path).exclusions.filter((item) => item === 'secrets')).toHaveLength(1);
    expect(removeExclusion('secrets', path).exclusions).not.toContain('secrets');
    expect(removeExclusion('missing-pattern', path).ok).toBe(false);
  });

  it('retries spool scrubbing when an exclusion is already configured', () => {
    const spool = getShellPaths().logPath;
    mkdirSync(join(h.dir, 'dejavu', 'shell'), { recursive: true });
    const excludedLine = JSON.stringify({
      kind: 'command', at: NOW.toISOString(), session: 'retry-scrub', command: 'secret activity', cwd: 'C:/dev/excluded',
    });

    addExclusion('excluded', h.store);
    writeFileSync(spool, `${excludedLine}\n`, 'utf-8');
    expect(addExclusion('EXCLUDED', h.store).ok).toBe(true);
    expect(readFileSync(spool, 'utf-8')).toBe('');
  });

  it('matches excluded paths case-insensitively by segment and path prefix', () => {
    expect(isExcludedPath('C:\\Dev\\Node_Modules\\pkg', ['node_modules'])).toBe(true);
    expect(isExcludedPath('c:/dev/SECRETS/file.txt', ['c:\\dev\\secrets'])).toBe(true);
    expect(isExcludedPath('C:/dev/alpha/src/main.ts', ['node_modules'])).toBe(false);
    expect(isExcludedPath('C:/development/alpha', ['dev'])).toBe(false);
  });

  it('enforces per-project opt-out across v0.4 services', async () => {
    const p = project();
    expect(isOptedOut(h.store, p.path)).toBe(false);
    expect(setProjectOptOut(h.store, p.path, true).optedOut).toBe(true);
    expect(isSuppressed(h.store, p.path)).toBe(true);
    const handoff = await buildHandoff(h.context, 'alpha', { now: NOW, collectFresh: false });
    expect(handoff.snapshot).toBeNull();
    expect(handoff.resolution.reason).toContain('opted out');
    const state = classifyProject(h.context, p, { now: NOW });
    expect(state.state).toBe('unknown');
    expect(state.missingSources.join(' ')).toContain('suppressed');
    const worktrees = await discoverWorktrees(h.context, p.path, { now: NOW });
    expect(worktrees.availability).toBe('unavailable');
    expect(worktrees.reason).toContain('opted out');
    expect(setProjectOptOut(h.store, p.path, false).optedOut).toBe(false);
  });

  it('applies exclusions before terminal command persistence', () => {
    const spool = join(h.dir, 'captured.jsonl');
    const lines = [
      JSON.stringify({ kind: 'command', at: NOW.toISOString(), session: 's1', command: 'normal command', cwd: h.dir }),
      JSON.stringify({ kind: 'command', at: NOW.toISOString(), session: 's1', command: 'secret work', cwd: 'C:/dev/node_modules/pkg' }),
    ].join('\n') + '\n';
    writeFileSync(spool, lines, 'utf-8');
    const result = new JsonlEventIngestion('test_privacy_jsonl').ingest(h.store, spool);
    expect(result.commandsIngested).toBe(1);
    expect(h.store.listCommands().map((row) => String(row.command))).toEqual(['normal command']);
  });

  it.each(['exclusion', 'project opt-out'] as const)('restarts spool ingestion at a valid boundary after %s scrubs the file', (control) => {
    const spool = getShellPaths().logPath;
    mkdirSync(join(h.dir, 'dejavu', 'shell'), { recursive: true });
    const record = (cwd: string, command: string): string => JSON.stringify({
      kind: 'command', at: NOW.toISOString(), session: 'scrub-session', command, cwd,
    });
    const excludedLine = record('C:/dev/excluded', 'before') + '\n';
    const allowedLine = record('C:/dev/allowed', 'existing') + '\n';
    const laterCommand = 'later-' + 'x'.repeat(300);
    writeFileSync(spool, excludedLine + allowedLine, 'utf-8');

    const ingestion = new JsonlEventIngestion('powershell_jsonl');
    expect(ingestion.ingest(h.store, spool).commandsIngested).toBe(2);
    const oldOffset = h.store.getIngestionCheckpoint('powershell_jsonl')?.lastByteOffset;
    expect(oldOffset).toBe(Buffer.byteLength(excludedLine + allowedLine));

    appendFileSync(spool, record('C:/dev/allowed', laterCommand) + '\n', 'utf-8');
    if (control === 'exclusion') addExclusion('excluded', h.store);
    else setProjectOptOut(h.store, 'C:/dev/excluded', true);
    expect(h.store.getIngestionCheckpoint('powershell_jsonl')?.lastByteOffset).toBe(0);
    expect(statSync(spool).size).toBeGreaterThan(oldOffset || 0);

    const result = ingestion.ingest(h.store, spool);
    expect(result.errors).toBe(0);
    expect(h.store.listCommands('scrub-session').some((row) => row.command === laterCommand)).toBe(true);
  });

  it('scrubs excluded records from spool files larger than 64 MiB', () => {
    const spool = getShellPaths().logPath;
    mkdirSync(join(h.dir, 'dejavu', 'shell'), { recursive: true });
    const record = (cwd: string, command: string): string => JSON.stringify({
      kind: 'command', at: NOW.toISOString(), session: 'large-spool-session', command, cwd,
    });
    const excludedLine = record('C:/dev/excluded', 'secret activity');
    const allowedLine = record('C:/dev/allowed', 'safe activity');
    const malformedLine = '{"kind":"command","cwd":"C:/dev/allowed"';
    const descriptor = openSync(spool, 'w');
    const blankChunk = Buffer.alloc(1024 * 1024, 0x20);
    const writeAll = (data: Buffer): void => {
      let offset = 0;
      while (offset < data.length) offset += writeSync(descriptor, data, offset, data.length - offset);
    };
    try {
      writeAll(Buffer.from(`${excludedLine}\n`, 'utf-8'));
      for (let index = 0; index < 65; index++) writeAll(blankChunk);
      writeAll(Buffer.from(`\n${malformedLine}\n${allowedLine}\n`, 'utf-8'));
    } finally {
      closeSync(descriptor);
    }

    expect(statSync(spool).size).toBeGreaterThan(64 * 1024 * 1024);
    expect(addExclusion('excluded', h.store).ok).toBe(true);
    expect(readFileSync(spool, 'utf-8')).toBe(`${malformedLine}\n${allowedLine}\n`);
  });

  it('builds a preview from actual configuration, collectors and counts', () => {
    project();
    h.store.upsertRepository(h.dir, 'acme/alpha', 'https://github.com/acme/alpha');
    const preview = buildPrivacyPreview(h.context, undefined, {
      environment: {
        ghAvailable: true, ghAuthenticated: false, gitAvailable: true,
        powershell: { pwshAvailable: true, powershell5Available: true },
      } as never,
      shellStatus: { moduleExists: false, enabledProfiles: [] } as never,
    });
    const text = formatPrivacyPreview(preview);
    expect(text).toContain('DEJAVU PRIVACY PREVIEW');
    expect(text).toContain('NEVER COLLECTED');
    expect(text).toContain('Source-code contents');
    expect(preview.categories.some((item) => item.name.includes('Handoff'))).toBe(true);
    expect(preview.collectors.githubAuthenticated).toBe(false);
    expect(preview.counts.projects).toBe(1);
    expect(preview.exclusions.length).toBeGreaterThan(0);
  });

  it('audits stored records without disclosing secret material', () => {
    h.store.insertCommand({
      command: 'token ghp_abcdefghijklmnopqrstuvwxyz1234567890', cwd: h.dir,
      executedAt: NOW.toISOString(), exitStatus: 0, sessionId: 's1', source: 'prospective',
    }, 'cmd-secret');
    // Bypass redaction deliberately to simulate legacy/corrupted records.
    h.db.prepare('UPDATE terminal_commands SET command = ? WHERE id = ?').run('ghp_abcdefghijklmnopqrstuvwxyz1234567890', 'cmd-secret');
    const findings = auditStoredRecords(h.context);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0].recordType).toBe('terminal_commands');
    const serialized = JSON.stringify(findings) + formatPrivacyFindings(findings);
    expect(serialized).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
    expect(h.store.listCommands().length).toBe(1);
  });

  it('previews project deletion without deleting, then deletes only on explicit confirmation', () => {
    const p = project();
    const repoId = h.store.upsertRepository(h.dir, 'acme/alpha', 'https://github.com/acme/alpha');
    h.store.upsertCommit(repoId, 'hash1', 'Local work', 'dev', NOW.toISOString(), NOW.toISOString());
    h.store.insertFileEvent({ projectId: p.id, path: join(h.dir, 'src', 'a.ts'), eventType: 'file_modified', occurredAt: NOW.toISOString() });
    h.store.insertCommand({ command: 'git status', cwd: h.dir, executedAt: NOW.toISOString(), exitStatus: 0, sessionId: 's1', source: 'prospective' }, 'cmd1');
    const preview = forgetProject(h.context, p, false);
    expect(preview.applied).toBe(false);
    expect(preview.preview.file_events).toBe(1);
    expect(h.store.count('file_events')).toBe(1);
    const applied = forgetProject(h.context, p, true);
    expect(applied.applied).toBe(true);
    expect(h.store.count('file_events')).toBe(0);
    expect(h.store.count('terminal_commands')).toBe(0);
    expect(h.store.count('commits')).toBe(0);
    expect(h.store.count('repositories')).toBe(1);
    expect(applied.preserved.join(' ')).toContain('repositories');
  });

  it('registers the privacy control subcommands', () => {
    const privacy = buildProgram().commands.find((item) => item.name() === 'privacy');
    expect(privacy).toBeDefined();
    const names = privacy!.commands.map((item) => item.name());
    expect(names).toEqual(expect.arrayContaining(['preview', 'audit', 'exclude', 'opt-out', 'forget']));
    expect(privacy!.commands.find((item) => item.name() === 'exclude')!.commands.map((item) => item.name()))
      .toEqual(expect.arrayContaining(['list', 'add', 'remove']));
  });
});
