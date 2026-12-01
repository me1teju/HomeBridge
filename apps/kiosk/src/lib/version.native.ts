// "v1.0.0 (1) · f9e01d60": which code this phone runs. The installed build (version name +
// build number, from the APK / iPhone app) and, if one has been loaded, the EAS Update
// (first 8 letters of its ID, as in the EAS dashboard). No words, so no translations needed.
// Shown small at the bottom of the first screen. Copied in all 4 apps; browser version: version.ts.
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';

export function versionText(): string {
  const version = Constants.nativeAppVersion ?? Constants.expoConfig?.version ?? '?';
  const build = Constants.nativeBuildVersion;
  let text = `v${version}${build ? ` (${build})` : ''}`;
  if (!Updates.isEnabled) text += ' · dev'; // test build: code comes from the laptop
  else if (!Updates.isEmbeddedLaunch && Updates.updateId) text += ` · ${Updates.updateId.slice(0, 8)}`;
  return text;
}
