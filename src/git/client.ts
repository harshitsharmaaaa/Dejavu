import { execFile } from 'child_process';
import { promisify } from 'util';
import { GitError } from '../core/errors.js';

const execFileAsync = promisify(execFile);

export interface GitBranchInfo {
  name: string;
  isRemote: boolean;
  commit: string;
}

export interface GitCommitInfo {
  hash: string;
  message: string;
  author: string;
  authorAt: string;
  committedAt: string;
}

export class GitCliClient {
  async run(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = (await execFileAsync('git', args, {
        ...(cwd ? { cwd } : {}),
        timeout: 10_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      })) as {
        stdout: string;
        stderr: string;
      };
      return { stdout, stderr };
    } catch (error) {
      throw new GitError('Git command failed: git ' + args.join(' ') + ' - ' + String(error));
    }
  }

  isAvailable(): Promise<boolean> {
    return this.run(['--version']).then(() => true).catch(() => false);
  }

  async getCurrentBranch(repoPath: string): Promise<string | null> {
    const { stdout } = await this.run(['rev-parse', '--abbrev-ref', 'HEAD'], repoPath);
    return stdout.trim() || null;
  }

  async getBranches(repoPath: string): Promise<GitBranchInfo[]> {
    const { stdout } = await this.run(['branch', '--format', '%(refname:short) %(objectname) %(*objectname)'], repoPath);
    const branches: GitBranchInfo[] = [];
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      const name = parts[0];
      const commit = parts[1] || '';
      const remoteCommit = parts[2];
      branches.push({ name, isRemote: name.startsWith('remotes/'), commit: remoteCommit || commit });
    }
    return branches;
  }

  async getCommits(repoPath: string, limit: number): Promise<GitCommitInfo[]> {
    const { stdout } = await this.run(['log', '--format=%H%x09%an%x09%aI%x09%cI%x09%s', '-n', String(limit)], repoPath);
    const commits: GitCommitInfo[] = [];
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [hash, author, authorAt, committedAt, ...messageParts] = trimmed.split('\t');
      commits.push({ hash, author, authorAt, committedAt: committedAt || authorAt, message: messageParts.join('\t') });
    }
    return commits;
  }

  async getRemoteUrl(repoPath: string): Promise<string | null> {
    const { stdout } = await this.run(['remote', 'get-url', 'origin'], repoPath);
    return stdout.trim() || null;
  }

  /** Read-only worktree metadata in stable porcelain format. */
  async listWorktrees(repoPath: string): Promise<string> {
    const { stdout } = await this.run(['worktree', 'list', '--porcelain'], repoPath);
    return stdout;
  }
}
