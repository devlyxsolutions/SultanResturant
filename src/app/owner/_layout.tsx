import { Ionicons } from '@expo/vector-icons';
import * as Updates from 'expo-updates';
import { Href, Slot, usePathname, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useOwnerLiveSync } from '../../services/ownerLiveSync';
import { useAuthStore } from '../../store/authStore';

export default function OwnerLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const user = useAuthStore((s) => s.user);
  const hasHydrated = useAuthStore((s) => s.hasHydrated);
  const logout = useAuthStore((s) => s.logout);
  const { summary, status, connectionMode, lastSyncedAt, quotaExceeded, refreshNow } = useOwnerLiveSync();
  const [otaAvailable, setOtaAvailable] = useState(false);

  // Strict Owner-only auth gate + live revocation when Master pauses/changes Owner App ID or Password
  useEffect(() => {
    if (!hasHydrated) return;
    if (!user || String(user.role || '').toLowerCase() !== 'admin' || user.staffId !== 'owner-app-account') {
      if (user) logout();
      router.replace('/' as Href);
      return;
    }
    const remoteAuth = summary?.ownerAuth;
    if (remoteAuth) {
      const revokedByDisable = remoteAuth.enabled === false;
      const revokedByCredChange =
        remoteAuth.configured &&
        user.ownerAuthUpdatedAt !== undefined &&
        Number(remoteAuth.updatedAt || 0) > Number(user.ownerAuthUpdatedAt || 0);
      if (revokedByDisable || revokedByCredChange) {
        logout();
        router.replace('/' as Href);
      }
    }
  }, [hasHydrated, user, summary?.ownerAuth, logout, router]);

  // Silent background OTA update check on launch (Expo Updates)
  useEffect(() => {
    if (Platform.OS === 'web' || __DEV__) return;
    Updates.checkForUpdateAsync()
      .then((res) => {
        if (res.isAvailable) {
          setOtaAvailable(true);
        }
      })
      .catch(() => { });
  }, []);

  if (!hasHydrated || !user) return null;

  const isInsideLan = connectionMode === 'lan';
  const showMaintenanceBanner = Boolean(quotaExceeded && !isInsideLan);
  const locationLabel = isInsideLan
    ? 'Inside Restaurant'
    : connectionMode === 'cloud'
      ? 'Outside Restaurant'
      : 'Connecting...';

  const agoSec = lastSyncedAt > 0 ? Math.max(0, Math.floor((Date.now() - lastSyncedAt) / 1000)) : null;
  const statusLabel = showMaintenanceBanner
    ? 'Updating...'
    : status === 'live'
      ? agoSec !== null && agoSec < 5
        ? 'LIVE • Just now'
        : agoSec !== null && agoSec < 60
          ? `LIVE • ${agoSec}s ago`
          : 'LIVE'
      : status === 'syncing'
        ? 'SYNCING...'
        : 'OFFLINE';

  const dotColor = showMaintenanceBanner
    ? '#F59E0B'
    : status === 'live'
      ? '#22C55E'
      : status === 'syncing'
        ? '#F59E0B'
        : '#EF4444';

  const lastUpdateTimeText =
    summary?.updatedAt
      ? new Date(summary.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : lastSyncedAt > 0
        ? new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : null;

  const tabs = [
    { label: 'Live Dash', route: '/owner/dashboard', icon: 'pulse-outline', activeIcon: 'pulse' },
    { label: 'Reports', route: '/owner/reports', icon: 'bar-chart-outline', activeIcon: 'bar-chart' },
    { label: 'Updates', route: '/owner/updates', icon: 'cloud-download-outline', activeIcon: 'cloud-download', badge: otaAvailable },
  ];

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      {/* Top Executive Bar */}
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <View style={styles.crest}>
            <Ionicons name="shield-checkmark" size={18} color="#24050A" />
          </View>
          <View>
            <View style={styles.brandTitleRow}>
              <Text style={styles.brandTitle}>SULTAN OWNER</Text>
              <View
                style={[
                  styles.locationPill,
                  isInsideLan ? styles.locationPillInside : styles.locationPillOutside,
                ]}
              >
                <Ionicons
                  name={isInsideLan ? 'wifi' : 'cloud-outline'}
                  size={10}
                  color={isInsideLan ? '#86EFAC' : '#FDE68A'}
                />
                <Text
                  style={[
                    styles.locationPillText,
                    { color: isInsideLan ? '#86EFAC' : '#FDE68A' },
                  ]}
                >
                  {locationLabel}
                </Text>
              </View>
            </View>
            <View style={styles.statusRow}>
              <View style={[styles.dot, { backgroundColor: dotColor }]} />
              <Text style={styles.statusText}>{statusLabel}</Text>
              {summary?.activeShift ? (
                <Text style={styles.shiftPill}> • {summary.activeShift.shiftType}</Text>
              ) : null}
            </View>
          </View>
        </View>

        <View style={styles.headerActions}>
          <TouchableOpacity
            onPress={() => {
              void refreshNow();
            }}
            style={styles.iconBtn}
            accessibilityLabel="Refresh live sales"
          >
            <Ionicons name="refresh" size={18} color="#F3D179" />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              logout();
              router.replace('/' as Href);
            }}
            style={styles.logoutBtn}
            accessibilityLabel="Logout"
          >
            <Ionicons name="log-out-outline" size={17} color="#FCA5A5" />
          </TouchableOpacity>
        </View>
      </View>

      {/* Pure English Backend Maintenance Banner (Cloud Quota Only — Hidden Inside Restaurant LAN) */}
      {showMaintenanceBanner ? (
        <View style={styles.maintenanceBanner}>
          <View style={styles.maintenanceIconWrap}>
            <Ionicons name="construct-outline" size={18} color="#92400E" />
          </View>
          <View style={styles.maintenanceTextWrap}>
            <Text style={styles.maintenanceTitle}>Backend Update in Progress</Text>
            <Text style={styles.maintenanceBody}>
              We are currently performing a backend update. Live data will refresh automatically shortly.
              {lastUpdateTimeText ? ` (Last synced: ${lastUpdateTimeText})` : ''}
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => {
              void refreshNow();
            }}
            style={styles.maintenanceRetryBtn}
            accessibilityLabel="Retry sync"
          >
            <Ionicons name="refresh" size={14} color="#92400E" />
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Main Content */}
      <View style={styles.body}>
        <Slot />
      </View>

      {/* Focused 3-Tab Bottom Bar */}
      <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {tabs.map((tab) => {
          const isActive = pathname === tab.route;
          return (
            <TouchableOpacity
              key={tab.route}
              onPress={() => router.replace(tab.route as Href)}
              style={[styles.tabBtn, isActive && styles.tabBtnActive]}
            >
              <View style={styles.tabIconWrap}>
                <Ionicons
                  name={(isActive ? tab.activeIcon : tab.icon) as any}
                  size={20}
                  color={isActive ? '#F3D179' : 'rgba(255,255,255,0.62)'}
                />
                {tab.badge ? <View style={styles.badgeDot} /> : null}
              </View>
              <Text style={[styles.tabLabel, isActive && styles.tabLabelActive]}>{tab.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#24050A',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 11,
    backgroundColor: '#2E080F',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(212, 175, 55, 0.25)',
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  crest: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#F3D179',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexWrap: 'wrap',
  },
  brandTitle: {
    color: '#F3D179',
    fontSize: 14.5,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
  locationPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  locationPillInside: {
    backgroundColor: 'rgba(34, 197, 94, 0.16)',
    borderColor: 'rgba(134, 239, 172, 0.45)',
  },
  locationPillOutside: {
    backgroundColor: 'rgba(243, 209, 121, 0.14)',
    borderColor: 'rgba(253, 230, 138, 0.4)',
  },
  locationPillText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginRight: 5,
  },
  statusText: {
    color: '#E5E7EB',
    fontSize: 11,
    fontWeight: '700',
  },
  shiftPill: {
    color: '#F3D179',
    fontSize: 11,
    fontWeight: '600',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(243, 209, 121, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(243, 209, 121, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoutBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    backgroundColor: '#F7F4EE',
  },
  maintenanceBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#FEF3C7',
    borderBottomWidth: 1,
    borderBottomColor: '#F59E0B',
  },
  maintenanceIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(245, 158, 11, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  maintenanceTextWrap: {
    flex: 1,
  },
  maintenanceTitle: {
    color: '#78350F',
    fontSize: 12.5,
    fontWeight: '800',
  },
  maintenanceBody: {
    color: '#92400E',
    fontSize: 11.5,
    fontWeight: '500',
    marginTop: 2,
    lineHeight: 16,
  },
  maintenanceRetryBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(146, 64, 14, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomBar: {
    flexDirection: 'row',
    backgroundColor: '#24050A',
    borderTopWidth: 1,
    borderTopColor: 'rgba(212, 175, 55, 0.25)',
    paddingTop: 8,
    paddingHorizontal: 10,
    gap: 8,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    borderRadius: 12,
  },
  tabBtnActive: {
    backgroundColor: 'rgba(212, 175, 55, 0.16)',
  },
  tabIconWrap: {
    position: 'relative',
  },
  badgeDot: {
    position: 'absolute',
    top: -2,
    right: -5,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#22C55E',
  },
  tabLabel: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: 11,
    fontWeight: '700',
    marginTop: 3,
  },
  tabLabelActive: {
    color: '#F3D179',
  },
});
