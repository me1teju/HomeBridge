// Lets the parent app's main screen shrink into a small floating window during a
// video call (picture-in-picture, 2026-12-01; the code is in
// android/.../CallRingActivityListener.kt). Listed in app.json "plugins".
const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

module.exports = function withCallRingPictureInPicture(config) {
  return withAndroidManifest(config, (cfg) => {
    const main = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    main.$['android:supportsPictureInPicture'] = 'true';
    // Without these the screen would restart when it shrinks (and drop the call).
    const changes = new Set((main.$['android:configChanges'] || '').split('|').filter(Boolean));
    for (const c of ['screenSize', 'smallestScreenSize', 'screenLayout', 'orientation']) changes.add(c);
    main.$['android:configChanges'] = [...changes].join('|');
    return cfg;
  });
};
