/**
 * Build-time App Edition switch:
 * - Default ('pos'): Waiter / POS Tablet APK (100% LAN-only, zero Firebase) & Web/EXE POS
 * - 'master' (EXPO_PUBLIC_APP_EDITION=master): Dedicated Master Admin Anywhere APK
 *   (Master/Admin login only, full Cloud Firebase + LAN bidirectional sync, responsive mobile Admin UI,
 *    isolated from Waiter APK auto-updates).
 */
export const APP_EDITION: 'pos' | 'master' =
  process.env.EXPO_PUBLIC_APP_EDITION === 'master' ? 'master' : 'pos';

export const IS_MASTER_ADMIN_APP = APP_EDITION === 'master';
export const MASTER_APP_VERSION = '1.0';
export const MASTER_APP_VERSION_LABEL = `Master v${MASTER_APP_VERSION}`;
