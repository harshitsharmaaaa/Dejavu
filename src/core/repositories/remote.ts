/** Repository identity helpers shared by collectors and persistence. */

/**
 * Only GitHub hosts produce a GitHub `owner/repo` identity. Other hosts keep
 * their raw remote identity so unrelated clones are never merged with PRs.
 * `GH_HOST` supports GitHub Enterprise hosts configured for the gh CLI.
 */
function isGitHubHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^www\./, '');
  if (normalized === 'github.com' || normalized === 'ghe.com' || normalized.endsWith('.ghe.com')) return true;
  const configured = (process.env.GH_HOST || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
  return configured.length > 0 && (normalized === configured || normalized === `${configured}.ghe.com`);
}

/**
 * Extract the `owner/repo` identity from common GitHub Git remote URL forms.
 * Returns null when the value is not a recognizable GitHub repository URL.
 */
export function gitHubSlugFromRemoteUrl(remoteUrl: string | null | undefined): string | null {
  if (!remoteUrl) return null;
  const value = remoteUrl.trim();
  if (!value) return null;

  const patterns = [
    /^(?:https?|ssh|git):\/\/(?:[^/@\s]+@)?([^/\s]+)\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
    /^[^@\s]+@([^:\s]+):([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(value);
    if (!match) continue;
    if (!isGitHubHost(match[1])) return null;
    try {
      const owner = decodeURIComponent(match[2]);
      const repo = decodeURIComponent(match[3]);
      if (!owner || !repo || owner === '.' || owner === '..' || repo === '.' || repo === '..') return null;
      return `${owner}/${repo}`;
    } catch {
      return null;
    }
  }
  return null;
}
