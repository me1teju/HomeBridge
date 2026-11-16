// Expo config plugin: lets Android use the kiosk app as the home screen
// (adds the HOME intent filter to the main screen). The lockdown code then
// makes it the permanent home screen on a Device Owner phone.
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withKioskHome(config) {
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    const main = app?.activity?.find((a) => a.$['android:name'] === '.MainActivity');
    if (!main) throw new Error('kiosk-lock: MainActivity not found in AndroidManifest');
    main['intent-filter'] = main['intent-filter'] ?? [];
    const hasHome = main['intent-filter'].some((f) =>
      (f.category ?? []).some((c) => c.$['android:name'] === 'android.intent.category.HOME'),
    );
    if (!hasHome) {
      main['intent-filter'].push({
        action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
        category: [
          { $: { 'android:name': 'android.intent.category.HOME' } },
          { $: { 'android:name': 'android.intent.category.DEFAULT' } },
        ],
      });
    }
    return cfg;
  });
};
