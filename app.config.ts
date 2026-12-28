import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const edition = process.env.EXPO_PUBLIC_APP_EDITION || 'pos';
  const isOwner = edition === 'owner';
  const isMaster = edition === 'master';

  const plugins = (config.plugins || []).filter((p) => {
    const pluginName = Array.isArray(p) ? p[0] : p;
    // Strip heavy phone-call/overlay native plugin from the financial-only Owner APK
    if (isOwner && String(pluginName).includes('withCallDetector')) {
      return false;
    }
    return true;
  });
  plugins.push('./plugins/withShortCxxPath');
  if (isOwner) {
    plugins.push('./plugins/withOwnerCleartextLan');
  }

  const projectId = config.extra?.eas?.projectId;

  return {
    ...config,
    name: isOwner ? 'Sultan Owner' : isMaster ? 'Sultan Master' : config.name || 'Sultan POS',
    slug: config.slug || 'sultan-pos',
    runtimeVersion: {
      policy: 'sdkVersion',
    },
    ...(projectId
      ? {
          updates: {
            url: `https://u.expo.dev/${projectId}`,
            checkAutomatically: 'ON_LOAD',
            fallbackToCacheTimeout: 0,
            ...(isOwner
              ? {
                  requestHeaders: {
                    'expo-channel-name': 'owner',
                  },
                }
              : {}),
          },
        }
      : {}),
    android: {
      ...config.android,
      package: isOwner ? 'com.sultan.owner' : config.android?.package || 'com.sultan.pos',
      ...(isOwner
        ? {
            permissions: ['android.permission.INTERNET', 'android.permission.ACCESS_NETWORK_STATE'],
          }
        : {}),
    },
    plugins,
  };
};
