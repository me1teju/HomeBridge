// app.json, plus one switch for test builds: HB_ALLOW_HTTP=1 (set only by the
// "laptop-test" profile in eas.json) lets the app talk to a test server over
// plain http. Real builds never set it, so Android keeps refusing http there.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

module.exports = ({ config }) => {
  if (process.env.HB_ALLOW_HTTP !== '1') return config;
  return withAndroidManifest(config, (manifest) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(manifest.modResults).$['android:usesCleartextTraffic'] = 'true';
    return manifest;
  });
};
