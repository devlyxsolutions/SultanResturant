const { withAndroidManifest, createRunOncePlugin } = require('@expo/config-plugins');

/**
 * Lightweight Expo Config Plugin for Sultan Owner APK.
 * Enables local LAN HTTP access (http://192.168.1.10:5050) on Android 9+
 * without adding any phone-call, SMS, or overlay permissions.
 */
function withOwnerCleartextLan(config) {
  return withAndroidManifest(config, async (modConfig) => {
    const androidManifest = modConfig.modResults;
    const application = androidManifest?.manifest?.application?.[0];
    if (application) {
      if (!application.$) application.$ = {};
      application.$['android:usesCleartextTraffic'] = 'true';
    }
    return modConfig;
  });
}

module.exports = createRunOncePlugin(withOwnerCleartextLan, 'with-owner-cleartext-lan', '1.0.0');
