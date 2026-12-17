/**
 * Cross-platform contract.
 *
 * DEJAVU supports Windows (x64) and macOS (Apple Silicon arm64 + Intel x64).
 * Unsupported platforms and architectures must fail before onboarding,
 * database or profile work begins.
 */

export const SUPPORTED_PLATFORMS = ['win32', 'darwin'] as const;
export type SupportedPlatform = (typeof SUPPORTED_PLATFORMS)[number];

export const SUPPORTED_ARCHITECTURES: Record<SupportedPlatform, readonly string[]> = {
  win32: ['x64'],
  darwin: ['arm64', 'x64'],
};

/** Legacy export retained for existing imports. */
export const SUPPORTED_PLATFORM = 'win32' as const;

export type SupportedArchitecture = 'x64' | 'arm64';

export interface PlatformGuardResult {
  supported: boolean;
  platform: string;
  architecture: string;
  reason?: string;
}

export function isSupportedPlatform(platform: string): platform is SupportedPlatform {
  return (SUPPORTED_PLATFORMS as readonly string[]).includes(platform);
}

export function checkPlatform(
  platform: string = process.platform,
  architecture: string = process.arch,
): PlatformGuardResult {
  if (!isSupportedPlatform(platform)) {
    return {
      supported: false,
      platform,
      architecture,
      reason: `DEJAVU supports Windows x64 and macOS (arm64/x64). Detected platform: ${platform} ${architecture}.`,
    };
  }
  const architectures = SUPPORTED_ARCHITECTURES[platform];
  if (!architectures.includes(architecture)) {
    const supported = platform === 'win32' ? 'Windows x64' : 'macOS arm64/x64';
    return {
      supported: false,
      platform,
      architecture,
      reason: `This release supports ${supported}. Detected: ${platform} ${architecture}.`,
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
      `${result.reason} Install DEJAVU on Windows 10/11 (x64) or macOS (Apple Silicon or Intel). Linux is not supported.`,
    );
  }
}
