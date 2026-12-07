import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import React, { useEffect } from 'react';
import { LogBox, Platform, Text, TouchableOpacity, View } from 'react-native';
import CentralUpdateHost from '../components/CentralUpdateHost';
import CashierOpsNotificationHost from '../components/CashierOpsNotificationHost';
import { FloorManagerNotificationHost } from '../components/FloorManagerNotificationHost';
import IncomingCallHost from '../components/IncomingCallHost';
import SessionSecurityHost from '../components/SessionSecurityHost';
import StockAlarmHost from '../components/StockAlarmHost';
import SystemLogHost from '../components/SystemLogHost';
import WaiterNotificationHost from '../components/WaiterNotificationHost';
import { initCallListener } from '../services/headlessCallService';
import { initSyncService } from '../services/syncService';
import { useAuthStore } from '../store/authStore';
import { useSettingsStore } from '../store/settingsStore';
import { IS_MASTER_ADMIN_APP, IS_OWNER_APP } from '../constants/appEdition';

// Ignore benign web font loading timeouts and offline firestore notices in Expo LogBox
LogBox.ignoreLogs([
  'Fetching the font family',
  'font family "ionicons"',
  'font family',
  'fontfaceobserver',
  'ERR_DOWNLOAD',
  'Could not reach Cloud Firestore backend',
  '@firebase/firestore',
  'Firestore (12.19.0)',
  'Backend didn\'t respond within 10 seconds',
  'The client will operate in offline mode',
  'Unknown event handler property',
  'onResponderTerminate',
  'onResponderGrant',
  'onResponderRelease',
  'onResponderMove',
  'onStartShouldSetResponder',
]);

SplashScreen.preventAutoHideAsync().catch(() => { });

// Global Web Font Patch & Error Guard against external browser extension crashes, font timeouts & network stalls
if (Platform.OS === 'web') {
  // Suppress benign Firestore offline timeout warnings & react-native-svg responder warnings from popping up Expo LogBox overlay on web
  if (typeof console !== 'undefined' && console.error) {
    try {
      const originalConsoleError = console.error.bind(console);
      console.error = function (...args: any[]) {
        const msg = args.map(a => String(a?.message || a || '')).join(' ');
        if (
          msg.includes('Could not reach Cloud Firestore backend') ||
          msg.includes('@firebase/firestore') ||
          (msg.includes('Firestore') && msg.includes('offline mode')) ||
          msg.includes('Unknown event handler property') ||
          msg.includes('onResponder') ||
          msg.includes('onStartShouldSetResponder') ||
          msg.includes('onMoveShouldSetResponder')
        ) {
          // Benign offline fallback or react-native-svg web prop notice — do not pop up dev overlay
          return;
        }
        return originalConsoleError(...args);
      };
    } catch (_) { }
  }

  // 1. Intercept document.fonts.load so vector icon queries resolve immediately without hitting 12000ms timeout
  if (typeof document !== 'undefined' && (document as any).fonts && typeof (document as any).fonts.load === 'function') {
    try {
      const originalFontsLoad = (document as any).fonts.load.bind((document as any).fonts);
      (document as any).fonts.load = function (font: string, text?: string) {
        const f = String(font || '').toLowerCase();
        if (f.includes('ionicons') || f.includes('material') || f.includes('vector')) {
          return Promise.resolve([]);
        }
        return originalFontsLoad(font, text);
      };
    } catch (_) { }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener(
      'error',
      (event) => {
        const filename = String(event?.filename || '');
        const message = String(event?.message || '');
        const stack = String(event?.error?.stack || '');
        if (
          filename.includes('chrome-extension://') ||
          stack.includes('chrome-extension://') ||
          stack.includes('@firebase/firestore') ||
          message.includes('M_ID') ||
          message.includes('font family') ||
          message.includes('timed out after') ||
          message.includes('ionicons') ||
          message.includes('ERR_DOWNLOAD') ||
          message.includes('Could not reach Cloud Firestore backend') ||
          message.includes('Firestore')
        ) {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          return true;
        }
      },
      true
    );

    window.addEventListener('unhandledrejection', (event) => {
      const reasonStr = String(event?.reason?.message || event?.reason?.stack || event?.reason || '');
      if (
        reasonStr.includes('timeout exceeded') ||
        reasonStr.includes('fontfaceobserver') ||
        reasonStr.includes('font family') ||
        reasonStr.includes('timed out after') ||
        reasonStr.includes('ionicons') ||
        reasonStr.includes('ERR_DOWNLOAD') ||
        reasonStr.includes('chrome-extension://') ||
        reasonStr.includes('M_ID') ||
        reasonStr.includes('Could not reach Cloud Firestore backend') ||
        reasonStr.includes('Firestore')
      ) {
        event.preventDefault();
        event.stopImmediatePropagation?.();
      }
    });
  }
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; errorMsg: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMsg: '' };
  }

  static getDerivedStateFromError(error: any) {
    return { hasError: true, errorMsg: String(error?.message || error || 'Unexpected UI error') };
  }

  componentDidCatch(error: any) {
    console.error('[Sultan ErrorBoundary]', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <View style={{ flex: 1, backgroundColor: '#24050A', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <Text style={{ color: '#F3D179', fontSize: 20, fontWeight: '900', marginBottom: 8 }}>
            Sultan POS Recovery
          </Text>
          <Text style={{ color: '#E2E8F0', fontSize: 13, textAlign: 'center', maxWidth: 440, marginBottom: 18 }}>
            {this.state.errorMsg}
          </Text>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <TouchableOpacity
              style={{ backgroundColor: '#D4AF37', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10 }}
              onPress={() => {
                this.setState({ hasError: false, errorMsg: '' });
                if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.reload();
              }}
            >
              <Text style={{ color: '#24050A', fontWeight: '900' }}>Reload App</Text>
            </TouchableOpacity>
          </View>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function RootLayout() {
  const enableSystemNotifications = useSettingsStore((s) => s.settings?.enableSystemNotifications === true);
  const authRole = useAuthStore((s) => s.user?.role);
  const isNativeWaiterTablet =
    Platform.OS !== 'web' &&
    String(authRole || '').toLowerCase() === 'waiter';

  useEffect(() => {
    // Safely warm-up vector icons on web without throwing unhandled rejections
    if (Platform.OS === 'web') {
      try {
        if (typeof window !== 'undefined' && (window as any).FontFace) {
          const fontIonicons = new (window as any).FontFace(
            'ionicons',
            "url('/fonts/Ionicons.ttf') format('truetype')"
          );
          fontIonicons.load().then((loaded: any) => {
            (document as any).fonts?.add(loaded);
          }).catch(() => { });

          const fontMCI = new (window as any).FontFace(
            'material-community',
            "url('/fonts/MaterialCommunityIcons.ttf') format('truetype')"
          );
          fontMCI.load().then((loaded: any) => {
            (document as any).fonts?.add(loaded);
          }).catch(() => { });
        }
      } catch (_) { }
    }

    // Hide splash screen immediately once layout mounts
    SplashScreen.hideAsync().catch(() => { });

    // Defer sync and background services slightly so first UI frame paints instantaneously
    const syncTimer = setTimeout(() => {
      initSyncService();
    }, 120);

    // Initialize native Android incoming call detection listener (skip on Owner Master Admin phone)
    const cleanupCallListener = IS_MASTER_ADMIN_APP ? () => {} : initCallListener();

    return () => {
      clearTimeout(syncTimer);
      cleanupCallListener();
    };
  }, []);

  return (
    <>
      {Platform.OS === 'web' && (
        <style>{`
          /* Instant Local Font Faces for Vector Icons (Zero CDN Latency) */
          @font-face {
            font-family: 'ionicons';
            src: local('Ionicons'), local('ionicons'), url('/fonts/Ionicons.ttf') format('truetype');
            font-display: swap;
          }
          @font-face {
            font-family: 'Ionicons';
            src: local('Ionicons'), local('ionicons'), url('/fonts/Ionicons.ttf') format('truetype');
            font-display: swap;
          }
          @font-face {
            font-family: 'material-community';
            src: local('Material Design Icons'), local('MaterialCommunityIcons'), url('/fonts/MaterialCommunityIcons.ttf') format('truetype');
            font-display: swap;
          }
          @font-face {
            font-family: 'Material Community Icons';
            src: local('Material Design Icons'), local('MaterialCommunityIcons'), url('/fonts/MaterialCommunityIcons.ttf') format('truetype');
            font-display: swap;
          }

          /* ========================================================
             SULTAN RESTAURANT UNIVERSAL ANIMATION & HOVER ENGINE
             ======================================================== */

          /* 1. Page Landing Entrance Animation */
          @keyframes sultanPageLanding {
            0% {
              opacity: 0;
              transform: translateY(14px);
            }
            100% {
              opacity: 1;
              transform: translateY(0);
            }
          }

          @keyframes pulseBeacon {
            0%, 100% {
              transform: scale(1);
              opacity: 1;
              box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.6);
            }
            50% {
              transform: scale(1.15);
              opacity: 0.85;
              box-shadow: 0 0 0 6px rgba(16, 185, 129, 0);
            }
          }

          @keyframes pulseGlowGold {
            0%, 100% {
              box-shadow: 0 0 12px rgba(212, 175, 55, 0.28);
            }
            50% {
              box-shadow: 0 0 26px rgba(212, 175, 55, 0.65);
            }
          }

          @keyframes shieldGlow {
            0%, 100% {
              box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.4), 0 8px 24px rgba(220, 38, 38, 0.15);
              transform: scale(1);
            }
            50% {
              box-shadow: 0 0 0 12px rgba(220, 38, 38, 0), 0 14px 32px rgba(220, 38, 38, 0.28);
              transform: scale(1.04);
            }
          }

          /* Every screen entry / page landing */
          .sultan-page-enter,
          [data-page-enter="true"],
          [data-page-landing="true"],
          #sultan-screen-wrapper {
            animation: sultanPageLanding 0.35s cubic-bezier(0.16, 1, 0.3, 1) both !important;
          }

          /* 2. UNIVERSAL HOVER: Scoped to Desktop Hover Devices Only (Zero Touch/Scroll Lag) */
          @media (hover: hover) and (pointer: fine) {
            [data-card],
            [data-hover],
            [data-interactive],
            [data-tile],
            [data-box],
            [data-pill],
            [data-row],
            [data-stagger],
            .interactive-card,
            .kpi-jewel-card,
            .stat-card,
            .info-box {
              transition: transform 0.16s ease,
                          box-shadow 0.16s ease,
                          border-color 0.16s ease;
            }

            [data-card]:hover,
            [data-hover]:hover,
            [data-interactive]:hover,
            [data-tile]:hover,
            [data-box]:hover,
            [data-pill]:hover,
            [data-row]:hover,
            [data-stagger]:hover,
            .interactive-card:hover,
            .kpi-jewel-card:hover,
            .stat-card:hover,
            .info-box:hover {
              transform: translateY(-2px);
              box-shadow: 0 10px 24px rgba(82, 20, 28, 0.12), 0 0 0 1.5px rgba(212, 175, 55, 0.45);
              z-index: 5;
            }
          }

          /* Micro-scale feedback on click / tap */
          [data-card]:active,
          [data-hover]:active,
          [data-interactive]:active,
          [data-tile]:active,
          [data-box]:active,
          [data-pill]:active,
          [data-row]:active,
          .interactive-card:active {
            transform: scale(0.985);
          }

          /* Sidebar item slide effect */
          [data-nav="item"]:hover {
            transform: translateX(4px) scale(1.01) !important;
            background: rgba(212, 175, 55, 0.14) !important;
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25), 0 0 0 1px rgba(212, 175, 55, 0.4) !important;
          }

          /* Clean Inputs: No default browser outlines or inner box-shadows */
          *:focus,
          input, textarea, select,
          input:focus, textarea:focus, select:focus {
            outline: none !important;
            box-shadow: none !important;
            -webkit-tap-highlight-color: transparent !important;
          }

          /* Search Bars Pop-Out Engine */
          .search-bar-pop,
          [data-search-box="true"],
          .search-pill-box,
          .modal-search-bar,
          .quick-find-box {
            transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1),
                        box-shadow 0.22s cubic-bezier(0.16, 1, 0.3, 1),
                        border-color 0.22s ease,
                        background-color 0.22s ease !important;
          }

          /* When any input inside is focused: whole search bar pops out with luxury gold halo */
          .search-bar-pop:focus-within,
          [data-search-box="true"]:focus-within,
          .search-pill-box:focus-within,
          .modal-search-bar:focus-within,
          .quick-find-box:focus-within {
            transform: scale(1.025) translateY(-2px) !important;
            border-color: #D4AF37 !important;
            background-color: #FFFFFF !important;
            box-shadow: 0 10px 28px rgba(212, 175, 55, 0.32), 0 0 0 2.5px rgba(212, 175, 55, 0.55) !important;
            z-index: 20 !important;
          }

          /* Ensure all search inputs have dark, crystal-clear readable font and high-contrast placeholder */
          .search-bar-pop input,
          [data-search-box="true"] input,
          .search-pill-box input,
          .modal-search-bar input,
          .quick-find-box input {
            color: #1E293B !important;
            font-size: 12.5px !important;
            font-weight: 600 !important;
          }
          .search-bar-pop input::placeholder,
          [data-search-box="true"] input::placeholder,
          .search-pill-box input::placeholder,
          .modal-search-bar input::placeholder,
          .quick-find-box input::placeholder {
            color: #64748B !important;
            opacity: 1 !important;
          }

          /* Beacons and shields */
          [data-pulse="beacon"],
          .pulse-beacon {
            animation: pulseBeacon 2s cubic-bezier(0.4, 0, 0.6, 1) infinite !important;
          }

          [data-shield-ring="true"],
          .animated-shield-ring {
            animation: shieldGlow 2.8s infinite ease-in-out !important;
          }

          @media print {
            #sultan-global-version-badge {
              display: none !important;
            }
          }
        `}</style>
      )}

      {/* Screen container */}
      <AppErrorBoundary>
        <View
          id="sultan-screen-wrapper"
          style={{ flex: 1 }}
          {...(Platform.OS === 'web' ? ({ dataSet: { pageLanding: 'true', pageEnter: 'true' } } as any) : {})}
        >
          <Stack screenOptions={{ headerShown: false }} />
        </View>
      </AppErrorBoundary>

      {/* Non-waiter background hosts skipped on Android Order Taker tablets and Owner Financial APK */}
      {!isNativeWaiterTablet && !IS_OWNER_APP && enableSystemNotifications && <StockAlarmHost />}
      {!isNativeWaiterTablet && !IS_MASTER_ADMIN_APP && <IncomingCallHost />}
      {/* Universal Food Ready Notification Host for Order Takers */}
      {!IS_MASTER_ADMIN_APP && <WaiterNotificationHost />}
      {!isNativeWaiterTablet && !IS_MASTER_ADMIN_APP && <CashierOpsNotificationHost />}
      {!isNativeWaiterTablet && !IS_MASTER_ADMIN_APP && <FloorManagerNotificationHost />}
      {/* Multi-Device Security & Concurrent Session Kick Host */}
      {!IS_OWNER_APP && <SessionSecurityHost />}
      {/* Central Auto-Updater for Android Tablets & Windows PCs */}
      {!IS_OWNER_APP && <CentralUpdateHost />}
      {!isNativeWaiterTablet && !IS_OWNER_APP && <SystemLogHost />}
    </>
  );
}
