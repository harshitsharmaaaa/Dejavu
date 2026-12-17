export interface RawCommandEvent {
  command: string;
  cwd: string | null;
  executedAt: string;
  exitStatus: number | null;
  sessionId: string | null;
  source: 'historical' | 'prospective';
  /** Inferred timestamps (for example PSReadLine file mtime) are labelled. */
  timestampKind?: 'observed' | 'inferred';
  /** Optional shell name (zsh, bash, fish, powershell, pwsh). */
  shell?: string;
}

export interface SessionContext {
  shell: string;
  startedAt: string;
}

export interface HistoryImportResult {
  commands: RawCommandEvent[];
  source: string;
}

export interface HistoryCollector {
  import(): Promise<HistoryImportResult>;
}

export interface ShellCollector {
  startSession?(ctx: SessionContext): void;
  recordCommand(ev: RawCommandEvent): void | Promise<void>;
  stopSession?(sessionId: string): void;
}

export interface GitRepoSnapshot {
  repositoryFullName: string;
  localPath: string;
  branches: Array<{ name: string; isRemote: boolean; commit: string }>;
  commits: Array<{ hash: string; message: string; author: string; authorAt: string; committedAt?: string }>;
}

export interface GitCollector {
  index(repoPath: string): Promise<GitRepoSnapshot>;
}