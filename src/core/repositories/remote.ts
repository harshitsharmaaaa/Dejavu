/** Repository identity helpers shared by collectors and persistence. */

/**
 * Extract the `owner/repo` identity from common Git remote URL forms.
 * Returns null when the value is not a recognizable repository URL.
 */
export function gitHubSlugFromRemoteUrl(remoteUrl: string | null | undefined): string | null {
  if (!remoteUrl) return null;
  const value = remoteUrl.trim();
  if (!value) return null;

  const patterns = [
    /^(?:https?|ssh|git):\/\/(?:[^/@\s]+@)?[^/\s]+\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
    /^[^@\s]+@[^:\s]+:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(value);
    if (!match) continue;
    try {
      const owner = decodeURIComponent(match[1]);
      const repo = decodeURIComponent(match[2]);
      if (!owner || !repo || owner === '.' || owner === '..' || repo === '.' || repo === '..') return null;
      return `${owner}/${repo}`;
    } catch {
      return null;
    }
  }
  return null;
}
