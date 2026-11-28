import { GitCliClient } from '../git/client.js';
import { GitRepoSnapshot } from './types.js';

export class GitCliCollector {
  constructor(private git: GitCliClient = new GitCliClient()) {}

  async index(repoPath: string): Promise<GitRepoSnapshot> {
    const fullName = 'local/' + repoPath.replace(/[/\\]/g, '_');
    const branches = await this.git.getBranches(repoPath);
    const commits = await this.git.getCommits(repoPath, 50);
    return {
      repositoryFullName: fullName,
      localPath: repoPath,
      branches,
      commits,
    };
  }
}