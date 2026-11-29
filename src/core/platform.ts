/**
 * Windows-only platform contract.
 *
 * DEJAVU is deliberately a Windows application. Unsupported platforms must
 * fail before any onboarding, database or profile work begins.
 */

export const SUPPORTED_PLATFORM = 'win32' as const;
export const SUPPORTED_ARCHITECTURES = ['x64'] as const;

export type SupportedArchitecture = (typeof SUPPORTED_ARCHITECTURES)[number];

export interface PlatformGuardResult {
  supported: boolean;
  platform: string;
  architecture: string;
  reason?: string;
}

export function checkPlatform(
  platform: string = process.platform,
  architecture: string = process.arch,
): PlatformGuardResult {
  if (platform !== SUPPORTED_PLATFORM) {
    return {
      supported: false,
      platform,
      architecture,
      reason: `DEJAVU is a Windows-only application. Detected platform: ${platform}.`,
    };
  }
  // Windows on ARM64 is not tested or claimed; npm also restricts `cpu` to x64.
  if (!(SUPPORTED_ARCHITECTURES as readonly string[]).includes(architecture)) {
    return {
      supported: false,
      platform,
      architecture,
      reason: `This release supports Windows x64 only. Detected architecture: ${architecture}.`,
    };
  }
  return { supported: true, platform, architecture };
}

export function assertSupportedPlatform(
  platform: string = process.platform,
  architecture: string = process.arch,
): void {
  const result = checkPlatform(platform, architecture);
  if (!result.supported) {
    throw new Error(
      `${result.reason} Install DEJAVU on Windows 10/11 (x64). No Linux, macOS, Bash, Zsh or ARM support is provided.`,
    );
  }
}
