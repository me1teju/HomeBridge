// Android manifest entries for the card reader (NFC cards, 2026-12-02).
// - VIBRATE: a short buzz on each card read (Expo's template has it today; listed here so it can't vanish).
// - android.hardware.nfc NOT required: phones without NFC can still install the app
//   (they will use a plug-in USB card reader). react-native-nfc-manager's own manifest says the
//   same; declaring it here keeps it true even if that library changes.
// The NFC permission itself comes from the react-native-nfc-manager plugin.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

module.exports = function withCardReaderManifest(config) {
  config = AndroidConfig.Permissions.withPermissions(config, ['android.permission.VIBRATE']);
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    const features = (manifest['uses-feature'] = manifest['uses-feature'] ?? []);
    const nfc = features.find((f) => f.$['android:name'] === 'android.hardware.nfc');
    if (nfc) nfc.$['android:required'] = 'false';
    else features.push({ $: { 'android:name': 'android.hardware.nfc', 'android:required': 'false' } });
    return cfg;
  });
};
