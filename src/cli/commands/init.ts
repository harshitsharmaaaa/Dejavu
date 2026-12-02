import { Command } from 'commander';
import { createInterface } from 'readline';
import { openDatabase } from '../../core/db/database.js';
import { runMigrations } from '../../core/db/migrations.js';
import { Store } from '../../core/db/store.js';
import { detectEnvironment } from '../../core/env/detect.js';
import { redactSecrets } from '../../core/secrets/redaction.js';
import { getDefaultScanRoots, loadConfig, saveConfig } from '../../core/config/config.js';
import { gitHubSlugFromRemoteUrl } from '../../core/repositories/remote.js';
import { discoverGitRepos } from '../../core/discovery.js';
import { historyCommandId, PowerShellHistoryCollector } from '../../sources/history.js';
import { GitCliClient } from '../../git/client.js';
import { readGitRepositoryHistory } from '../../git/history.js';
import { GhCliGitHubClient } from '../../github/client.js';
import { syncGitHub } from '../../github/sync.js';
import { enableShellIntegration, getShellStatus } from '../../shell/powershell.js';
import { JsonlEventIngestion } from '../../sources/ingestion.js';
import { startDashboard } from '../../tui/app.js';
import { isSuppressed } from '../../services/privacyControl.js';

export interface InitOptions {
  nonInteractive?: boolean;
  scanRoot?: string[];
  skipGithub?: boolean;
  skipShell?: boolean;
  skipHistory?: boolean;
  enableShell?: boolean;
}

async function promptUser(question: string, defaultAnswer = 'y'): Promise<string> {
  if (!process.stdin.isTTY) return defaultAnswer;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim() || defaultAnswer);
    });
  });
}

export async function runInit(options: InitOptions = {}): Promise<{ gitRepositoriesWithErrors: number }> {
  const isInteractive = !options.nonInteractive && process.stdin.isTTY;
  const config = loadConfig();

  console.log('======================================================');
  console.log('  DEJAVU — Developer Activity Intelligence for Windows');
  console.log('======================================================\n');

  // STEP 1 — Environment detection
  console.log('[STEP 1/10] Detecting environment...');
  const env = detectEnvironment();
  console.log(`  OS:               ${env.os} (${env.osRelease})`);
  console.log(`  Node.js:          ${env.nodeVersion}`);
  console.log(`  PowerShell:       ${env.powershell.version || 'unavailable'} (${env.powershell.edition || 'standard'})`);
  console.log(`  Git:              ${env.gitAvailable ? 'installed (' + env.gitVersion + ')' : 'NOT FOUND'}`);
  console.log(`  GitHub CLI:       ${env.ghAvailable ? (env.ghAuthenticated ? (env.ghUser ? 'authenticated as @' + env.ghUser : 'authenticated') : 'installed (unauthenticated)') : 'NOT FOUND'}`);
  console.log(`  App Data:         ${env.appDataDir}`);

  const shellAvailable = env.powershell.pwshAvailable || env.powershell.powershell5Available;
  console.log('\n  FEATURE AVAILABILITY');
  console.log('    Core (database, briefing, search, recall, sessions): ready');
  console.log(`    Git indexing:              ${env.gitAvailable ? 'ready' : 'unavailable — install Git for Windows to enable'}`);
  console.log(`    GitHub synchronization:    ${env.ghAvailable ? (env.ghAuthenticated ? 'ready' : 'gh installed but not authenticated') : 'unavailable — install gh only if you want PR data'}`);
  console.log(`    PowerShell tracking:       ${shellAvailable ? 'ready (opt-in)' : 'unavailable — uses built-in Windows PowerShell or PowerShell 7'}`);

  // STEP 2 — Explain and obtain permissions
  let enableShell = options.enableShell || false;
  let scanRoots = options.scanRoot && options.scanRoot.length > 0 ? options.scanRoot : config.scanRoots;
  if (scanRoots.length === 0) {
    scanRoots = getDefaultScanRoots();
  }

  if (isInteractive) {
    console.log('\n[STEP 2/10] Configuration & Permissions:');
    console.log('  DEJAVU operates strictly local-first. No activity or code leaves your machine.');
    console.log('  Before any continuous tracking is enabled, here is what it collects:');
    console.log('    - Shell command text (redacted), working directory and session identifiers');
    console.log('    - Read-only Git branch, commit, remote and working-tree observations');
    console.log('    - File paths and change types when file monitoring is enabled (never file contents)');
    console.log('    - GitHub PR, review and CI check metadata through the authenticated gh CLI');
    console.log('  It never collects terminal output, stores tokens, or executes imported commands.');
    console.log('  Shell profile edits are marker-guarded, backed up and reversible with `dejavu shell disable`.');
    console.log('  File monitoring is off by default; enable it explicitly with `dejavu config --set tracking.fileMonitoring true --yes`.');

    // Never offer a feature whose host executable is absent.
    if (shellAvailable && !options.enableShell && !options.skipShell) {
      const answer = await promptUser('  Enable continuous PowerShell terminal tracking? [y/N]: ', 'n');
      enableShell = answer.toLowerCase() === 'y';
    } else if (!shellAvailable) {
      console.log('  PowerShell tracking is not offered because no PowerShell host was detected.');
    }
  } else {
    console.log('\n[STEP 2/10] Permissions: Running in non-interactive mode with standard defaults.');
  }

  // STEP 3 — Initialize local storage
  console.log('\n[STEP 3/10] Initializing local database...');
  const db = openDatabase();
  runMigrations(db);

  // Validate integrity
  try {
    const check = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string };
    if (check.integrity_check !== 'ok') {
      console.log('  Warning: SQLite integrity check reported: ' + check.integrity_check);
    } else {
      console.log('  Database integrity check: OK.');
    }
  } catch {
    // Continue
  }

  const store = new Store(db);
  config.scanRoots = scanRoots;
  saveConfig(config);

  // STEP 4 — Import historical terminal history
  let historyCount = 0;
  if (!options.skipHistory && shellAvailable) {
    console.log('\n[STEP 4/10] Discovering historical PowerShell history...');
    try {
      const history = await new PowerShellHistoryCollector().import();
      for (const cmd of history.commands) {
        cmd.command = redactSecrets(cmd.command);
        const cmdId = historyCommandId(cmd.command);
        store.insertCommand(cmd, cmdId);
        historyCount++;
      }
      console.log(`  PSReadLine history entries indexed: ${historyCount}`);
    } catch (err) {
      console.log('  History import skipped: ' + String(err));
    }
  } else {
    console.log('\n[STEP 4/10] Historical terminal history import skipped.');
    if (!shellAvailable) console.log('  No PowerShell host available to own PSReadLine history.');
  }

  // STEP 5 — Discover development projects
  console.log('\n[STEP 5/10] Discovering development projects...');
  const projects = new Map<string, { path: string; name: string }>();
  if (env.gitAvailable) {
    for (const root of scanRoots) {
      console.log(`  Scanning root: ${root}`);
      for (const repo of discoverGitRepos(root, config.exclusions, 4, (path) => isSuppressed(store, path, config.exclusions))) {
        if (!projects.has(repo.path)) {
          projects.set(repo.path, { path: repo.path, name: repo.name });
        }
      }
    }
  } else {
    console.log('  Project discovery uses Git; install Git for Windows to enable it later.');
  }
  console.log(`  Projects discovered: ${projects.size}`);

  // STEP 6 — Index Git repositories
  console.log('\n[STEP 6/10] Indexing Git repositories...');
  const git = new GitCliClient();
  let commitsIndexed = 0;
  let branchesIndexed = 0;
  let repositoriesIndexed = 0;
  let gitRepositoriesWithErrors = 0;

  if (env.gitAvailable) {
    for (const project of projects.values()) {
      if (isSuppressed(store, project.path, config.exclusions)) continue;
      let repositoryHadErrors = false;
      try {
        const projectId = store.upsertProject(project.path, project.name, 'scan');
        const remoteUrl = await git.getRemoteUrl(project.path).catch(() => null);
        const fullName = gitHubSlugFromRemoteUrl(remoteUrl) || remoteUrl || 'local/' + project.name;
        const currentBranch = await git.getCurrentBranch(project.path).catch(() => null);
        const repositoryId = store.upsertRepository(project.path, fullName, remoteUrl, currentBranch);

        const history = await readGitRepositoryHistory(git, project.path, 50);
        for (const failure of history.failures) {
          repositoryHadErrors = true;
          console.log(`  Warning: could not read ${failure.operation} for ${project.name}: ${failure.message}`);
        }

        const now = new Date().toISOString();
        for (const branch of history.branches) {
          store.upsertBranchObservation(repositoryId, branch.name, now);
          if (!store.hasBranchObservedEvent(repositoryId, branch.name)) {
            store.insertEvent({
              type: 'branch_observed',
              occurredAt: now,
              projectId,
              repositoryId,
              branch: branch.name,
              commitId: branch.commit || null,
              prId: null,
              sessionId: null,
              source: 'git',
              association: 'verified',
              confidence: 1.0,
            });
          }
          branchesIndexed++;
        }

        for (const commit of history.commits) {
          store.upsertCommit(repositoryId, commit.hash, commit.message, commit.author, commit.authorAt, commit.committedAt);
          commitsIndexed++;
        }
      } catch (err) {
        repositoryHadErrors = true;
        console.log(`  Warning: could not index ${project.name}: ${String(err)}`);
      }
      if (repositoryHadErrors) gitRepositoriesWithErrors++;
      else repositoriesIndexed++;
    }
    console.log(`  Repositories indexed: ${repositoriesIndexed}`);
    console.log(`  Commits indexed:      ${commitsIndexed}`);
    console.log(`  Branches discovered:  ${branchesIndexed}`);
    if (gitRepositoriesWithErrors > 0) {
      console.log(`  Git repositories with errors: ${gitRepositoriesWithErrors}`);
    }
  } else {
    console.log('  Git is not installed or not in PATH. Skipping Git indexing.');
  }

  // STEP 7 — Connect GitHub
  console.log('\n[STEP 7/10] Connecting GitHub...');
  let prsDiscovered = 0;
  let reviewsSynced = 0;
  let checksSynced = 0;

  if (!options.skipGithub && env.ghAvailable && env.ghAuthenticated) {
    try {
      const ghClient = new GhCliGitHubClient();
      const syncRes = await syncGitHub(ghClient, store, { state: 'all', limit: 100 });
      prsDiscovered = syncRes.prsDiscovered;
      reviewsSynced = syncRes.reviewsSynced;
      checksSynced = syncRes.checksSynced;
      console.log(`  GitHub account:           @${env.ghUser}`);
      console.log(`  Pull requests discovered: ${prsDiscovered}`);
      if (syncRes.skipped > 0) console.log(`  PRs skipped by privacy controls: ${syncRes.skipped}`);
      console.log(`  Reviews synchronized:     ${reviewsSynced}`);
      console.log(`  CI checks synchronized:   ${checksSynced}`);
    } catch (err) {
      console.log('  Warning: GitHub synchronization encountered errors: ' + String(err));
    }
  } else if (!env.ghAvailable) {
    console.log('  GitHub CLI (gh) is not installed. PR synchronization skipped.');
    console.log('  To connect GitHub later, install gh from https://cli.github.com and run `gh auth login`.');
  } else if (!env.ghAuthenticated) {
    console.log('  GitHub CLI is not authenticated. PR synchronization skipped.');
    console.log('  Authenticate with `gh auth login`, then run `dejavu sync --github`.');
  } else {
    console.log('  GitHub synchronization skipped by request.');
  }

  // STEP 8 — Configure ongoing tracking
  console.log('\n[STEP 8/10] Configuring continuous tracking...');
  let trackingStatus = 'DISABLED';
  if (enableShell && !shellAvailable) {
    console.log('  PowerShell tracking requested but no PowerShell host is available; nothing was configured.');
    enableShell = false;
  }
  if (enableShell) {
    try {
      const res = enableShellIntegration();
      console.log(`  PowerShell tracking module installed at: ${res.modulePath}`);
      console.log(`  Profiles configured: ${res.changed.length > 0 ? res.changed.join(', ') : 'none needed'}`);
      trackingStatus = 'ENABLED';
    } catch (err) {
      console.log('  Failed to enable shell integration: ' + String(err));
    }
  } else {
    const current = getShellStatus();
    trackingStatus = current.isEnabled ? (current.isPaused ? 'PAUSED' : 'ENABLED') : 'DISABLED';
    console.log(`  PowerShell tracking is currently: ${trackingStatus}`);
    if (shellAvailable) console.log('  You can enable continuous tracking anytime with `dejavu shell enable`.');
    else console.log('  Install Windows PowerShell 5.1 or PowerShell 7 to enable continuous tracking.');
  }

  // STEP 9 — Build the initial developer activity index
  console.log('\n[STEP 9/10] Building developer activity index...');
  try {
    const ingestion = new JsonlEventIngestion();
    const ingestRes = ingestion.ingest(store);
    if (ingestRes.commandsIngested > 0) {
      console.log(`  Ingested ${ingestRes.commandsIngested} prospective commands from current spool.`);
    }
  } catch {
    // Continue
  }
  console.log('  Activity index synchronized.');

  // STEP 10 — Final initialization report
  console.log('\n======================================================');
  console.log(gitRepositoriesWithErrors > 0
    ? 'DEJAVU INITIALIZATION COMPLETE WITH WARNINGS'
    : 'DEJAVU INITIALIZATION COMPLETE');
  console.log('======================================================');
  console.log('\nSYSTEM');
  console.log(`  Platform:                  ${env.os} (${env.osRelease})`);
  console.log(`  PowerShell:                ${shellAvailable ? env.powershell.version : 'unavailable'}`);
  console.log(`  Database:                  Initialized`);

  console.log('\nDEVELOPER HISTORY');
  console.log(`  Projects discovered:       ${store.count('projects')}`);
  console.log(`  Git repositories discovered: ${store.count('repositories')}`);
  console.log(`  Commits indexed:           ${store.count('commits')}`);
  console.log(`  Branches discovered:       ${store.count('branch_observations')}`);
  console.log(`  Terminal history entries:  ${store.count('terminal_commands')}`);

  console.log('\nGITHUB');
  console.log(`  Account:                   ${env.ghUser ? '@' + env.ghUser : 'Not connected'}`);
  console.log(`  Pull requests discovered:  ${store.count('pull_requests')}`);
  console.log(`  Reviews synchronized:      ${store.count('reviews')}`);
  console.log(`  Checks synchronized:       ${store.count('check_runs')}`);

  console.log('\nCONTINUOUS TRACKING');
  console.log(`  PowerShell integration:    ${trackingStatus}`);
  console.log(`  File monitoring:           ${config.tracking.fileMonitoring ? 'ENABLED' : 'OFF (enable explicitly with dejavu config)'}`);

  console.log('\nDATABASE');
  console.log(`  Location:                  ${env.databasePath}`);
  if (gitRepositoriesWithErrors > 0) {
    console.log(`\nGit history is incomplete for ${gitRepositoriesWithErrors} repository(s); review the warnings and rerun \`dejavu sync --git\`.\n`);
  } else {
    console.log('\nEverything is ready.');
    console.log('Run `dejavu` to open your dashboard.\n');
  }

  db.close();

  if (isInteractive) {
    const openNow = await promptUser('Launch interactive dashboard now? [Y/n]: ', 'y');
    if (openNow.toLowerCase() !== 'n') {
      startDashboard();
    }
  }
  return { gitRepositoriesWithErrors };
}

export function registerInitCommand(program: Command): void {
  program
    .command('init')
    .description('Run complete onboarding, historical discovery, and continuous tracking setup.')
    .option('--non-interactive', 'Run without interactive prompts using safe defaults.')
    .option('--scan-root <paths...>', 'Specify development roots to scan for projects.')
    .option('--skip-github', 'Skip GitHub pull request and check synchronization.')
    .option('--skip-shell', 'Do not install PowerShell continuous tracking module.')
    .option('--skip-history', 'Skip importing historical PSReadLine command history.')
    .option('--enable-shell', 'Explicitly enable PowerShell continuous tracking.')
    .action(async (options: InitOptions) => {
      const result = await runInit(options);
      if (result.gitRepositoriesWithErrors > 0) process.exitCode = 1;
    });
}
