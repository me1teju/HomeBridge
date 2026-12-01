// Browser version of version.native.ts (no installed build, no EAS Updates).
import Constants from 'expo-constants';

export function versionText(): string {
  return `v${Constants.expoConfig?.version ?? '?'} · web`;
}
