import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { Href, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { MASTER_APP_VERSION_LABEL } from '../../constants/appEdition';
import { useOwnerLiveSync } from '../../services/ownerLiveSync';
import { useAuthStore } from '../../store/authStore';

export default function OwnerUpdatesScreen() {
  const router = useRouter();
  const logout = useAuthStore((s) => s.logout);
  const user = useAuthStore((s) => s.user);
  const { summary, status, lastSyncedAt, error, refreshNow } = useOwnerLiveSync();

  const [checking, setChecking] = useState(false);
  const [otaMessage, setOtaMessage] = useState<string>('Ready to check for Over-The-Air updates.');
  const [otaTone, setOtaTone] = useState<'neutral' | 'success' | 'warn'>('neutral');

  const handleCheckAndApplyOta = async () => {
    if (Platform.OS === 'web' || __DEV__) {
      setOtaTone('warn');
      setOtaMessage('OTA updates work inside the installed production/preview Android APK (EAS Update).');
      return;
    }
    setChecking(true);
    setOtaTone('neutral');
    setOtaMessage('Checking EAS Update channel for latest UI & report updates...');
    try {
      const check = await Updates.checkForUpdateAsync();
      if (!check.isAvailable) {
        setOtaTone('success');
        setOtaMessage('App is already running the latest version.');
        return;
      }
      setOtaMessage('New update found! Downloading bundle over internet...');
      await Updates.fetchUpdateAsync();
      setOtaTone('success');
      setOtaMessage('Update downloaded! Restarting app now...');
      setTimeout(() => {
        Updates.reloadAsync().catch(() => { });
      }, 600);
    } catch (err: any) {
      setOtaTone('warn');
      setOtaMessage(`Update check error: ${err?.message || 'Unable to reach EAS Update server'}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      {/* Remote OTA Update Card */}
      <View style={styles.card}>
        <View style={styles.header}>
          <Ionicons name="cloud-download-outline" size={20} color="#52141C" />
          <Text style={styles.title}>Remote App Updates (OTA)</Text>
        </View>
        <Text style={styles.desc}>
          Duniya mein kisi bhi jagah internet se bina nayi APK install kiye app ke naye UI, charts aur report features seedha phone par update karein.
        </Text>

        <View
          style={[
            styles.banner,
            otaTone === 'success'
              ? { backgroundColor: '#DCFCE7', borderColor: '#86EFAC' }
              : otaTone === 'warn'
                ? { backgroundColor: '#FEF3C7', borderColor: '#FDE68A' }
                : { backgroundColor: '#F3F4F6', borderColor: '#E5E7EB' },
          ]}
        >
          <Text style={styles.bannerText}>{otaMessage}</Text>
        </View>

        <TouchableOpacity
          onPress={handleCheckAndApplyOta}
          disabled={checking}
          style={[styles.primaryBtn, checking && { opacity: 0.6 }]}
        >
          {checking ? (
            <ActivityIndicator color="#F3D179" size="small" />
          ) : (
            <Ionicons name="sparkles-outline" size={18} color="#F3D179" />
          )}
          <Text style={styles.primaryBtnText}>
            {checking ? 'Checking / Downloading...' : 'Check & Install Remote Update'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Live Diagnostics Card */}
      <View style={styles.card}>
        <View style={styles.header}>
          <Ionicons name="pulse-outline" size={20} color="#52141C" />
          <Text style={styles.title}>Real-Time Cloud Connection</Text>
        </View>
        {[
          { k: 'Signed In Account', v: `${user?.name || 'Owner'} (${user?.role || 'admin'})` },
          { k: 'App Edition', v: MASTER_APP_VERSION_LABEL },
          { k: 'EAS Channel', v: Updates.channel || 'owner' },
          { k: 'Runtime Version', v: Updates.runtimeVersion || String(Constants.expoConfig?.sdkVersion || '58.0.0') },
          { k: 'Stream Status', v: status.toUpperCase() },
          { k: 'Last Synced', v: lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString() : '--' },
          { k: 'Restaurant Server Ver', v: summary ? `v${summary.webVersion}` : '--' },
          { k: 'Kitchen Printer', v: summary?.printers.kitchenOnline ? 'ONLINE' : 'OFFLINE' },
          { k: 'Juice Bar Printer', v: summary?.printers.juiceOnline ? 'ONLINE' : 'OFFLINE' },
        ].map((row) => (
          <View key={row.k} style={styles.infoRow}>
            <Text style={styles.infoKey}>{row.k}</Text>
            <Text style={styles.infoVal}>{row.v}</Text>
          </View>
        ))}
        {error ? <Text style={styles.errTxt}>Note: {error}</Text> : null}

        <TouchableOpacity onPress={() => void refreshNow()} style={styles.secondaryBtn}>
          <Ionicons name="refresh" size={16} color="#52141C" />
          <Text style={styles.secondaryBtnText}>Force Cloud Refresh Now</Text>
        </TouchableOpacity>
      </View>

      {/* Sign Out Card */}
      <TouchableOpacity
        onPress={() => {
          logout();
          router.replace('/' as Href);
        }}
        style={styles.logoutBtn}
      >
        <Ionicons name="log-out-outline" size={18} color="#B91C1C" />
        <Text style={styles.logoutText}>Sign Out of Sultan Owner</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  container: { padding: 14, gap: 12, paddingBottom: 28 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  title: { fontSize: 15, fontWeight: '800', color: '#1F2937' },
  desc: { fontSize: 12, color: '#4B5563', lineHeight: 18, marginBottom: 12 },
  banner: { padding: 11, borderRadius: 10, borderWidth: 1, marginBottom: 12 },
  bannerText: { fontSize: 12, fontWeight: '700', color: '#1F2937' },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#52141C',
    paddingVertical: 12,
    borderRadius: 12,
  },
  primaryBtnText: { color: '#F3D179', fontSize: 13, fontWeight: '800' },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  infoKey: { fontSize: 12, fontWeight: '600', color: '#6B7280' },
  infoVal: { fontSize: 12, fontWeight: '800', color: '#111827' },
  errTxt: { marginTop: 8, fontSize: 11, color: '#B45309', fontWeight: '600' },
  secondaryBtn: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#FAF5EB',
    borderWidth: 1,
    borderColor: '#E5D3A3',
  },
  secondaryBtnText: { color: '#52141C', fontSize: 12, fontWeight: '800' },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: 14,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  logoutText: { color: '#B91C1C', fontSize: 13, fontWeight: '800' },
});
