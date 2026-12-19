import { Command, Option } from 'commander';
import { withStore } from './storeHelper.js';
import { withServices } from '../../services/context.js';
import { buildSyncStatus, formatSyncStatus } from '../../services/syncStatus.js';
import { detectEnvironment } from '../../core/env/detect.js';
import { gitHubSlugFromRemoteUrl } from '../../core/repositories/remote.js';
import { loadConfig } from '../../core/config/config.js';
import { discoverGitRepos } from '../../core/discovery.js';
import { GitCliClient } from '../../git/client.js';
import { readGitRepositoryHistory } from '../../git/history.js';
import { GhCliGitHubClient } from '../../github/client.js';
import { syncGitHub } from '../../github/sync.js';
import { syncPrConversations } from '../../github/conversationSync.js';
import { JsonlEventIngestion } from '../../sources/ingestion.js';
import { isSuppressed } from '../../services/privacyControl.js';

export interface SyncOptions {
  github?: boolean;
  git?: boolean;
  ingest?: boolean;
  all?: boolean;
  status?: boolean;
  /** Internal: run initiated by the LaunchAgent schedule rather than a user shell. */
  scheduled?: boolean;
}

export function registerSyncCommand(program: Command): void {
  program
    .command('sync')
    .description('Synchronize data across Git, GitHub, and terminal spools.')
    .option('--github', 'Synchronize GitHub pull requests, reviews, and CI checks.')
    .option('--git', 'Re-index local Git repositories for new branches and commits.')
    .option('--ingest', 'Ingest pending terminal events from the shell spool.')
    .option('--all', 'Run full synchronization across all sources (default).')
    .option('--status', 'Show synchronization health without running a synchronization.')
    .addOption(new Option('--scheduled', 'Internal: scheduled background run (honours github.autoSync).').hideHelp())
    .action(async (options: SyncOptions) => {
      if (options.status) {
        await withServices(async (context) => {
          console.log(formatSyncStatus(buildSyncStatus(context)));
        });
        return;
      }
      const syncAll = options.all || (!options.github && !options.git && !options.ingest);
      const doIngest = syncAll || options.ingest;
      const doGit = syncAll || options.git;
      // Scheduled (LaunchAgent) authority must honor the saved autoSync
      // preference before remote GitHub discovery. An explicit user request
      // (`sync --github`, or manual `sync`) keeps its existing behaviour.
      const githubRequested = syncAll || options.github;
      const autoSyncAllowed = !options.scheduled || loadConfig().github.autoSync !== false;
      const doGithub = githubRequested && autoSyncAllowed;
      if (githubRequested && !doGithub) {
        console.log('\nGitHub synchronization skipped by scheduled-run control (github.autoSync=false).');
      }

      console.log('Synchronizing DEJAVU intelligence...\n');

      let gitRepositoriesWithErrors = 0;
      await withStore(async (store) => {
        // 1. Ingest pending shell spool events
        if (doIngest) {
          console.log('[1] Ingesting terminal events from spool...');
          const ingestion = new JsonlEventIngestion();
          const res = ingestion.ingest(store);
          console.log(`    Lines processed:    ${res.linesProcessed}`);
          console.log(`    Commands ingested:  ${res.commandsIngested}`);
          console.log(`    Prompts ingested:   ${res.promptsIngested}`);
          if (res.errors > 0) console.log(`    Warning: ${res.errors} malformed spool record(s) skipped.`);
        }

        // 2. Git repositories
        if (doGit) {
          console.log('\n[2] Synchronizing Git repositories...');
          const env = detectEnvironment();
          if (env.gitAvailable) {
            const config = loadConfig();
            const git = new GitCliClient();
            let newCommits = 0;
            let newBranches = 0;
            let repositoriesSynced = 0;

            const projects = store.listProjects();
            for (const proj of projects) {
              // Excluded and opted-out projects are never collected, including
              // Git reads in this synchronization path.
              if (isSuppressed(store, proj.path, config.exclusions)) continue;
              let repositoryHadErrors = false;
              try {
                const history = await readGitRepositoryHistory(git, proj.path, 30);
                for (const failure of history.failures) {
                  repositoryHadErrors = true;
                  console.log(`    Warning: could not read ${failure.operation} for ${proj.name}: ${failure.message}`);
                }
                const now = new Date().toISOString();
                const repo = store.findRepositoryForPath(proj.path);
                const remoteUrl = await git.getRemoteUrl(proj.path).catch(() => null);
                const slug = gitHubSlugFromRemoteUrl(remoteUrl);
                const repoId = repo
                  ? repo.id
                  : store.upsertRepository(proj.path, slug || remoteUrl || 'local/' + proj.name, remoteUrl);
                if (repo && remoteUrl) {
                  store.updateRepositoryIdentity(proj.path, slug || remoteUrl, remoteUrl);
                }

                for (const b of history.branches) {
                  store.upsertBranchObservation(repoId, b.name, now);
                  if (!store.hasBranchObservedEvent(repoId, b.name)) {
                    store.insertEvent({
                      type: 'branch_observed',
                      occurredAt: now,
                      projectId: proj.id,
                      repositoryId: repoId,
                      branch: b.name,
                      commitId: b.commit || null,
                      prId: null,
                      sessionId: null,
                      source: 'git',
                      association: 'verified',
                      confidence: 1.0,
                    });
                    newBranches++;
                  }
                }

                for (const c of history.commits) {
                  store.upsertCommit(repoId, c.hash, c.message, c.author, c.authorAt, c.committedAt);
                  newCommits++;
                }
              } catch (error) {
                repositoryHadErrors = true;
                console.log(`    Warning: could not synchronize ${proj.name}: ${String(error)}`);
              }
              if (repositoryHadErrors) gitRepositoriesWithErrors++;
              else repositoriesSynced++;
            }
            console.log(`    Projects attempted:  ${projects.length}`);
            console.log(`    Repositories synced: ${repositoriesSynced}`);
            console.log(`    Commits refreshed:  ${newCommits}`);
            console.log(`    New branches seen:  ${newBranches}`);
            if (gitRepositoriesWithErrors > 0) {
              console.log(`    Git repositories with errors: ${gitRepositoriesWithErrors}`);
            }
          } else {
            console.log('    Git is not installed; skipping Git synchronization.');
          }
        }

        // 3. GitHub PRs, reviews, checks
        if (doGithub) {
          console.log('\n[3] Synchronizing GitHub PRs, reviews, and checks...');
          const env = detectEnvironment();
          if (env.ghAvailable && env.ghAuthenticated) {
            try {
              const ghClient = new GhCliGitHubClient();
              const res = await syncGitHub(ghClient, store, { state: 'all', limit: 100 });
              console.log(`    PRs discovered:     ${res.prsDiscovered}`);
              if (res.skipped > 0) console.log(`    PRs skipped by privacy controls: ${res.skipped}`);
              console.log(`    Reviews synced:     ${res.reviewsSynced}`);
              console.log(`    CI checks synced:   ${res.checksSynced}`);
              if (res.errors.length > 0) {
                console.log(`    Encountered ${res.errors.length} warnings during sync.`);
              }
              // Phase 4: PR conversations (my comments, replies, threads).
              // Scheduled runs reach this same path, honoring autoSync above.
              try {
                const conversationLimit = loadConfig().github.conversationLimit;
                const conversations = await syncPrConversations(ghClient, store, {
                  login: env.ghUser,
                  limit: conversationLimit > 0 ? conversationLimit : undefined,
                });
                console.log(`    Conversation PRs:   ${conversations.prsSynced} synced (${conversations.commentsSynced} comments, ${conversations.threadsSynced} threads${conversations.full ? ', full fetch' : ', incremental'})`);
                if (conversations.skipped > 0) console.log(`    Conversation PRs skipped by privacy controls: ${conversations.skipped}`);
                if (conversations.errors.length > 0) {
                  console.log(`    Encountered ${conversations.errors.length} conversation sync warning(s); previous conversation data preserved.`);
                }
              } catch (err) {
                console.log('    PR conversation sync error: ' + String(err));
              }
            } catch (err) {
              console.log('    GitHub sync error: ' + String(err));
            }
          } else {
            console.log('    GitHub CLI not authenticated. Run `gh auth login` to enable GitHub sync.');
          }
        }

      });
      if (gitRepositoriesWithErrors > 0) {
        console.log(`\nSynchronization completed with errors in ${gitRepositoriesWithErrors} Git repository(s).`);
        process.exitCode = 1;
      } else {
        console.log('\nSynchronization complete.');
      }
    });
}
