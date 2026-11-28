export class DejavuError extends Error {
  readonly code: string;

  constructor(message: string, code: string = 'DEJAVU_ERROR') {
    super(message);
    this.name = 'DejavuError';
    this.code = code;
  }
}

export class ConfigError extends DejavuError {
  constructor(message: string) { super(message, 'DEJAVU_CONFIG'); this.name = 'ConfigError'; }
}

export class DatabaseError extends DejavuError {
  constructor(message: string) { super(message, 'DEJAVU_DATABASE'); this.name = 'DatabaseError'; }
}

export class GitError extends DejavuError {
  constructor(message: string) { super(message, 'DEJAVU_GIT'); this.name = 'GitError'; }
}

export class GitHubError extends DejavuError {
  constructor(message: string) { super(message, 'DEJAVU_GITHUB'); this.name = 'GitHubError'; }
}

export class TrackingError extends DejavuError {
  constructor(message: string) { super(message, 'DEJAVU_TRACKING'); this.name = 'TrackingError'; }
}