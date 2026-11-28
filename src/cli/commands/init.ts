import { Command } from 'commander';
import { openDatabase } from '../../core/db/database.js';
import { runMigrations } from '../../core/db/migrations.js';
import { Store } from '../../core/db/store.js';
import { detectEnvironment } from '../../core/env/detect.js';
import { redactSecrets } from '../../core/secrets/redaction.js';
import { getDefaultScanRoots, loadConfig } from '../../core/config/config.js';
import { discoverGitRepos } from '../../core/discovery.js';
import { PowerShellHistoryCollector } from '../../sources/history.js';
import { GitCliClient } from '../../git/client.js';
import { GhCliGitHubClient } from '../../github/client.js';

export async function runInit(): Promise<void> {
  const env = detectEnvironment();
  const config = loadConfig();
  const roots = config.scanRoots.length > 0 ? config.scanRoots : getDefaultScanRoots();

  console.log('Welcome to DEJAVU.');
  console.log('Let us reconstruct your developer history.');
  console.log('');

  console.log('[1/7] Detecting Windows environment');
  console.log('  OS: ' + env.os + ' | Shell: ' + env.shell + ' | Terminal: ' + env.terminal);

  const db = openDatabase();
  runMigrations(db);
  const store = new Store(db);

  console.log('[2/7] Discovering terminal history');
  const history = await new PowerShellHistoryCollector().import();
  for (const command of history.commands) {
    command.command = redactSecrets(command.command);
    store.insertCommand(command);
  }
  console.log('  PSReadLine history entries imported: ' + history.commands.length);

  console.log('[3/7] Discovering projects');
  const projects = new Map<string, { path: string; name: string }>();
  for (const root of roots) {
    for (const repo of discoverGitRepos(root, config.exclusions)) {
      if (!projects.has(repo.path)) projects.set(repo.path, { path: repo.path, name: repo.name });
    }
  }
  console.log('  Projects discovered: ' + projects.size);

  console.log('[4/7] Indexing Git repositories');
  const git = new GitCliClient();
  let commitsIndexed = 0;
  let branchesIndexed = 0;
  for (const project of projects.values()) {
    try {
      const projectId = store.upsertProject(project.path, project.name, 'scan');
      const fullName = await git.getRemoteUrl(project.path).catch(() => null) || 'local/' + project.name;
      const repositoryId = store.upsertRepository(project.path, fullName);
      const [branches, commits] = await Promise.all([
        git.getBranches(project.path),
        git.getCommits(project.path, 50),
      ]);
      const now = new Date().toISOString();
      for (const branch of branches) {
        store.upsertBranchObservation(repositoryId, branch.name, now);
        if (!store.hasBranchObservedEvent(repositoryId, branch.name)) {
          store.insertEvent({
            type: 'branch_observed', occurredAt: now, projectId, repositoryId,
            branch: branch.name, commitId: null, prId: null, sessionId: null,
            source: 'git', association: 'verified', confidence: 1.0,
          });
        }
      }
      for (const commit of commits) {
        store.upsertCommit(repositoryId, commit.hash, commit.message, commit.author, commit.authorAt);
        commitsIndexed += 1;
      }
      branchesIndexed += branches.length;
    } catch (error) {
      console.log('  Warning: could not index ' + project.name + ': ' + String(error));
    }
  }
  console.log('  Repositories indexed: ' + projects.size);
  console.log('  Commits indexed: ' + commitsIndexed);
  console.log('  Branches discovered: ' + branchesIndexed);

  console.log('[5/7] Checking GitHub authentication');
  let githubAvailable = false;
  try {
    const { execFile } = await import('child_process');
    const { promisify } = await import('util');
    await promisify(execFile)('gh', ['auth', 'status']);
    githubAvailable = true;
    console.log('  GitHub CLI authenticated.');
  } catch {
    console.log('  GitHub CLI authentication is unavailable. Local discovery continues.');
    console.log('  Install GitHub CLI and authenticate with: gh auth login');
  }

  console.log('[6/7] Discovering pull requests');
  let prsIndexed = 0;
  if (githubAvailable) {
    try {
      const prs = await new GhCliGitHubClient().listPRsAcrossRepositories('all', 100);
      for (const pr of prs) {
        store.upsertPullRequest(pr);
        prsIndexed += 1;
      }
    } catch {
      console.log('  Pull request synchronization failed; previously stored data was preserved.');
    }
  }
  console.log('  Pull requests discovered: ' + prsIndexed);

  console.log('[7/7] Initializing local database');
  console.log('  Database ready with activity index.');

  console.log('');
  console.log('INITIALIZATION COMPLETE');
  console.log('Projects discovered:       ' + store.count('projects'));
  console.log('Repositories indexed:      ' + store.count('repositories'));
  console.log('Commits indexed:           ' + store.count('commits'));
  console.log('Branches discovered:       ' + store.count('branch_observations'));
  console.log('Pull requests discovered:  ' + store.count('pull_requests'));

  console.log('');
  console.log('Run `dejavu` to open your dashboard.');
  db.close();
}

export function registerInitCommand(program: Command): void {
  program.command('init').description('Run onboarding and historical discovery.').action(async () => {
    await runInit();
  });
}
