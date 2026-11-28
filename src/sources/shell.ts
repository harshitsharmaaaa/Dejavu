import { RawCommandEvent, SessionContext, ShellCollector } from './types.js';

export class InMemoryShellCollector implements ShellCollector {
  private sessionId: string | null = null;
  private startedAt = new Date().toISOString();

  startSession(ctx: SessionContext): void {
    this.sessionId = 'session_' + Date.now();
    this.startedAt = ctx.startedAt;
  }

  recordCommand(ev: RawCommandEvent): void {
    if (!this.sessionId) return;
    ev.sessionId = this.sessionId;
  }

  stopSession(_sessionId: string): void {
    this.sessionId = null;
  }
}