/**
 * Build-time App Edition switch:
 * - Default ('pos'): Waiter / POS Tablet APK (100% LAN-only, zero Firebase) & Web/EXE POS
 * - 'master' (EXPO_PUBLIC_APP_EDITION=master): Dedicated Master Admin Anywhere APK
 * - 'owner' (EXPO_PUBLIC_APP_EDITION=owner): Lightweight Real-Time Financial-Only Owner Android APK
 *   (Dashboard + Reports only, <6 KB Firestore real-time stream, read-only cloud, EAS OTA updates).
 */
export type SultanAppEdition = 'pos' | 'master' | 'owner';

export const APP_EDITION: SultanAppEdition =
  process.env.EXPO_PUBLIC_APP_EDITION === 'owner'
    ? 'owner'
    : process.env.EXPO_PUBLIC_APP_EDITION === 'master'
      ? 'master'
      : 'pos';

export const IS_OWNER_APP = APP_EDITION === 'owner';
export const IS_MASTER_ADMIN_APP = APP_EDITION === 'master' || APP_EDITION === 'owner';
export const MASTER_APP_VERSION = '1.0';
export const MASTER_APP_VERSION_LABEL = IS_OWNER_APP
  ? 'Owner v1.0'
  : `Master v${MASTER_APP_VERSION}`;

