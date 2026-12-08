import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useOwnerLiveSync, type OwnerShiftRow } from '../../services/ownerLiveSync';

const fmtRs = (n?: number | null) => `Rs. ${Math.round(Number(n || 0)).toLocaleString()}`;
const fmtDt = (ts?: number | null) =>
  ts
    ? new Date(ts).toLocaleString([], {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Live';

const fmtShiftChipLabel = (sh: OwnerShiftRow) => {
  // Turn "SH-20261208-12" into "SH-12" + shiftType, or short suffix + date
  const parts = String(sh.id || '').split('-');
  const shortNum = parts.length >= 3 ? `SH-${parts[parts.length - 1]}` : sh.id;
  if (sh.status === 'open') {
    return `LIVE • ${shortNum} (${sh.shiftType})`;
  }
  const d = sh.openedAt ? new Date(sh.openedAt) : null;
  const dateTag = d
    ? d.toLocaleDateString([], { day: '2-digit', month: 'short' })
    : '';
  return `${shortNum} • ${sh.shiftType}${dateTag ? ` (${dateTag})` : ''}`;
};

export default function OwnerReportsScreen() {
  const { summary, refreshNow } = useOwnerLiveSync();
  // null = auto-select active open shift (or latest shift), 'all' = All Shifts combined, string = specific shift ID
  const [selectedShiftKey, setSelectedShiftKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = async () => {
    setRefreshing(true);
    await refreshNow();
    setRefreshing(false);
  };

  const shiftsList = useMemo(() => {
    const raw = Array.isArray(summary?.allShiftsSummary) ? [...summary.allShiftsSummary] : [];
    return raw.sort((a, b) => {
      if (a.status === 'open' && b.status !== 'open') return -1;
      if (b.status === 'open' && a.status !== 'open') return 1;
      return Number(b.openedAt || 0) - Number(a.openedAt || 0);
    });
  }, [summary?.allShiftsSummary]);

  const effectiveFilter = useMemo<string>(() => {
    if (selectedShiftKey === 'all') return 'all';
    if (selectedShiftKey && shiftsList.some((s) => s.id === selectedShiftKey)) {
      return selectedShiftKey;
    }
    const openShift = shiftsList.find((s) => s.status === 'open');
    return openShift?.id || shiftsList[0]?.id || 'all';
  }, [selectedShiftKey, shiftsList]);

  const selectedShift = useMemo(
    () => (effectiveFilter === 'all' ? null : shiftsList.find((s) => s.id === effectiveFilter) || null),
    [effectiveFilter, shiftsList]
  );

  const shiftStats = useMemo(() => {
    const targetRows = selectedShift ? [selectedShift] : shiftsList;
    const agg = targetRows.reduce(
      (acc, sh) => {
        const net = Number(sh.totalSales || 0);
        const disc = Number(sh.discounts || 0);
        const gross = typeof sh.grossSales === 'number' ? sh.grossSales : net + disc;
        const playRev = Number(sh.playlandRevenue || 0);
        const expTotal = Number(sh.totalExpenses || 0);
        acc.grossSales += gross;
        acc.discounts += disc;
        acc.netSales += net;
        acc.cashSales += Number(sh.cashSales || 0);
        acc.cardSales += Number(sh.cardSales || 0);
        acc.onlineSales += Number(sh.onlineSales || 0);
        acc.staffKhataSales += Number(sh.referenceSales || 0);
        acc.dineInSales += Number(sh.dineInSales || 0);
        acc.dineInOrders += Number(sh.dineInOrders || 0);
        acc.takeawaySales += Number(sh.takeawaySales || 0);
        acc.takeawayOrders += Number(sh.takeawayOrders || 0);
        acc.deliverySales += Number(sh.deliverySales || 0);
        acc.deliveryOrders += Number(sh.deliveryOrders || 0);
        acc.playlandRevenue += playRev;
        acc.playlandCount += Number(sh.playlandCount || 0);
        acc.cashExpenses += Number(sh.cashExpenses || 0);
        acc.totalExpenses += expTotal;
        acc.openingFloat += Number(sh.openingFloat || 0);
        acc.expectedCash += Number(sh.expectedCash || 0);
        acc.ordersCount += Number(sh.ordersCount || 0);
        acc.netOperatingProfit += net + playRev - expTotal;
        return acc;
      },
      {
        grossSales: 0,
        discounts: 0,
        netSales: 0,
        cashSales: 0,
        cardSales: 0,
        onlineSales: 0,
        staffKhataSales: 0,
        dineInSales: 0,
        dineInOrders: 0,
        takeawaySales: 0,
        takeawayOrders: 0,
        deliverySales: 0,
        deliveryOrders: 0,
        playlandRevenue: 0,
        playlandCount: 0,
        cashExpenses: 0,
        totalExpenses: 0,
        openingFloat: 0,
        expectedCash: 0,
        ordersCount: 0,
        netOperatingProfit: 0,
      }
    );
    return agg;
  }, [selectedShift, shiftsList]);

  const filteredAlerts = useMemo(() => {
    const alerts = Array.isArray(summary?.recentAlerts) ? summary.recentAlerts : [];
    if (!selectedShift) return alerts;
    const startMs = Number(selectedShift.openedAt || 0);
    const endMs = selectedShift.status === 'open' ? Date.now() + 60000 : Number(selectedShift.closedAt || Date.now());
    return alerts.filter((a) => {
      const ts = Number(a?.timestamp || 0);
      return ts >= startMs && ts <= endMs;
    });
  }, [summary?.recentAlerts, selectedShift]);

  if (!summary) {
    return (
      <View style={styles.loadingWrap}>
        <ActivityIndicator size="large" color="#52141C" />
        <Text style={styles.loadingText}>Loading Shift Reports...</Text>
      </View>
    );
  }

  const totalChannels = Math.max(
    1,
    shiftStats.dineInSales + shiftStats.takeawaySales + shiftStats.deliverySales
  );
  const totalPay = Math.max(
    1,
    shiftStats.cashSales + shiftStats.cardSales + shiftStats.onlineSales + shiftStats.staffKhataSales
  );

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#52141C" />}
    >
      {/* Shift-Only Filter Pills */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
        {shiftsList.map((sh) => {
          const active = effectiveFilter === sh.id;
          const isOpen = sh.status === 'open';
          return (
            <TouchableOpacity
              key={sh.id}
              onPress={() => setSelectedShiftKey(sh.id)}
              style={[
                styles.chip,
                isOpen && !active && styles.chipLiveIdle,
                active && styles.chipActive,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  isOpen && !active && { color: '#166534' },
                  active && styles.chipTextActive,
                ]}
              >
                {fmtShiftChipLabel(sh)}
              </Text>
            </TouchableOpacity>
          );
        })}

        <TouchableOpacity
          onPress={() => setSelectedShiftKey('all')}
          style={[styles.chip, effectiveFilter === 'all' && styles.chipActive]}
        >
          <Text style={[styles.chipText, effectiveFilter === 'all' && styles.chipTextActive]}>
            All Shifts ({shiftsList.length})
          </Text>
        </TouchableOpacity>
      </ScrollView>

      {shiftsList.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.emptyTxt}>Abhi koi shift record maujood nahi hai.</Text>
        </View>
      ) : (
        <>
          {/* Selected Shift Summary Banner */}
          {selectedShift && (
            <View style={styles.card}>
              <View style={styles.shiftTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.shiftId}>
                    {selectedShift.id} • {selectedShift.shiftType} Shift
                  </Text>
                  <Text style={styles.shiftDates}>
                    {fmtDt(selectedShift.openedAt)} →{' '}
                    {selectedShift.closedAt ? fmtDt(selectedShift.closedAt) : 'Active Live'}
                    {selectedShift.cashierName ? ` • Lead: ${selectedShift.cashierName}` : ''}
                  </Text>
                </View>
                <View
                  style={[
                    styles.badge,
                    { backgroundColor: selectedShift.status === 'open' ? '#DCFCE7' : '#F3F4F6' },
                  ]}
                >
                  <Text
                    style={[
                      styles.badgeText,
                      { color: selectedShift.status === 'open' ? '#166534' : '#374151' },
                    ]}
                  >
                    {selectedShift.status === 'open' ? 'OPEN LIVE' : 'CLOSED'}
                  </Text>
                </View>
              </View>

              <View style={styles.shiftGrid}>
                <View style={styles.shiftStat}>
                  <Text style={styles.statLbl}>Net Shift Sale</Text>
                  <Text style={styles.statVal}>{fmtRs(selectedShift.totalSales)}</Text>
                </View>
                <View style={styles.shiftStat}>
                  <Text style={styles.statLbl}>Expected Drawer Cash</Text>
                  <Text style={[styles.statVal, { color: '#0F766E' }]}>
                    {fmtRs(selectedShift.expectedCash)}
                  </Text>
                </View>
                <View style={styles.shiftStat}>
                  <Text style={styles.statLbl}>Opening Float</Text>
                  <Text style={styles.statVal}>{fmtRs(selectedShift.openingFloat)}</Text>
                </View>
                <View style={styles.shiftStat}>
                  <Text style={styles.statLbl}>
                    {typeof selectedShift.countedCash === 'number' ? 'Counted Cash' : 'Total Bills'}
                  </Text>
                  <Text style={[styles.statVal, { color: '#1D4ED8' }]}>
                    {typeof selectedShift.countedCash === 'number'
                      ? fmtRs(selectedShift.countedCash)
                      : `${selectedShift.ordersCount} Orders`}
                  </Text>
                </View>
              </View>
            </View>
          )}

          {/* Shift Profit & Loss Waterfall */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="stats-chart-outline" size={18} color="#52141C" />
              <Text style={styles.cardTitle}>
                Profit & Loss ({selectedShift ? selectedShift.id : `All ${shiftsList.length} Shifts`})
              </Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>Gross Food Sales ({shiftStats.ordersCount} bills)</Text>
              <Text style={styles.pnlVal}>{fmtRs(shiftStats.grossSales)}</Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>Discounts Given</Text>
              <Text style={[styles.pnlVal, { color: '#B45309' }]}>-{fmtRs(shiftStats.discounts)}</Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>Playland Revenue ({shiftStats.playlandCount})</Text>
              <Text style={[styles.pnlVal, { color: '#0F766E' }]}>
                +{fmtRs(shiftStats.playlandRevenue)}
              </Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>Shift Operating Expenses</Text>
              <Text style={[styles.pnlVal, { color: '#B91C1C' }]}>-{fmtRs(shiftStats.totalExpenses)}</Text>
            </View>
            <View style={styles.pnlTotalRow}>
              <Text style={styles.pnlTotalLabel}>Net Shift Profit</Text>
              <Text style={styles.pnlTotalVal}>{fmtRs(shiftStats.netOperatingProfit)}</Text>
            </View>
          </View>

          {/* Payment Split Bars */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="card-outline" size={18} color="#52141C" />
              <Text style={styles.cardTitle}>Payment Modes Breakdown</Text>
            </View>
            {[
              { label: 'Cash', val: shiftStats.cashSales, color: '#0F766E' },
              { label: 'Card POS', val: shiftStats.cardSales, color: '#1D4ED8' },
              { label: 'Online / Bank', val: shiftStats.onlineSales, color: '#7C3AED' },
              { label: 'Staff Khata', val: shiftStats.staffKhataSales, color: '#B45309' },
            ].map((bar) => {
              const pct = Math.round((bar.val / totalPay) * 100);
              return (
                <View key={bar.label} style={styles.barWrap}>
                  <View style={styles.barTop}>
                    <Text style={styles.barLabel}>{bar.label}</Text>
                    <Text style={styles.barVal}>
                      {fmtRs(bar.val)} ({pct}%)
                    </Text>
                  </View>
                  <View style={styles.barTrack}>
                    <View
                      style={[
                        styles.barFill,
                        { width: `${Math.min(100, Math.max(0, pct))}%`, backgroundColor: bar.color },
                      ]}
                    />
                  </View>
                </View>
              );
            })}
          </View>

          {/* Channel Split */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="pie-chart-outline" size={18} color="#52141C" />
              <Text style={styles.cardTitle}>Order Channels</Text>
            </View>
            {[
              { label: `Dine-In (${shiftStats.dineInOrders})`, val: shiftStats.dineInSales, color: '#52141C' },
              { label: `Takeaway (${shiftStats.takeawayOrders})`, val: shiftStats.takeawaySales, color: '#D97706' },
              { label: `Delivery (${shiftStats.deliveryOrders})`, val: shiftStats.deliverySales, color: '#2563EB' },
            ].map((ch) => {
              const pct = Math.round((ch.val / totalChannels) * 100);
              return (
                <View key={ch.label} style={styles.barWrap}>
                  <View style={styles.barTop}>
                    <Text style={styles.barLabel}>{ch.label}</Text>
                    <Text style={styles.barVal}>
                      {fmtRs(ch.val)} ({pct}%)
                    </Text>
                  </View>
                  <View style={styles.barTrack}>
                    <View
                      style={[
                        styles.barFill,
                        { width: `${Math.min(100, Math.max(0, pct))}%`, backgroundColor: ch.color },
                      ]}
                    />
                  </View>
                </View>
              );
            })}
          </View>

          {/* All Shifts Audit Comparison when All Shifts filter is selected */}
          {effectiveFilter === 'all' && (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Ionicons name="time-outline" size={18} color="#52141C" />
                <Text style={styles.cardTitle}>
                  Shift-by-Shift Audit ({shiftsList.length}) — Tap to Filter
                </Text>
              </View>
              {shiftsList.map((sh) => (
                <TouchableOpacity
                  key={sh.id}
                  onPress={() => setSelectedShiftKey(sh.id)}
                  activeOpacity={0.75}
                  style={styles.shiftCard}
                >
                  <View style={styles.shiftTop}>
                    <View>
                      <Text style={styles.shiftId}>
                        {sh.id} • {sh.shiftType}
                      </Text>
                      <Text style={styles.shiftDates}>
                        {fmtDt(sh.openedAt)} → {sh.closedAt ? fmtDt(sh.closedAt) : 'Active Live'}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.badge,
                        { backgroundColor: sh.status === 'open' ? '#DCFCE7' : '#F3F4F6' },
                      ]}
                    >
                      <Text
                        style={[
                          styles.badgeText,
                          { color: sh.status === 'open' ? '#166534' : '#374151' },
                        ]}
                      >
                        {sh.status.toUpperCase()}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.shiftGrid}>
                    <View style={styles.shiftStat}>
                      <Text style={styles.statLbl}>Total Sale</Text>
                      <Text style={styles.statVal}>{fmtRs(sh.totalSales)}</Text>
                    </View>
                    <View style={styles.shiftStat}>
                      <Text style={styles.statLbl}>Cash</Text>
                      <Text style={[styles.statVal, { color: '#0F766E' }]}>{fmtRs(sh.cashSales)}</Text>
                    </View>
                    <View style={styles.shiftStat}>
                      <Text style={styles.statLbl}>Card + Online</Text>
                      <Text style={[styles.statVal, { color: '#1D4ED8' }]}>
                        {fmtRs(sh.cardSales + sh.onlineSales)}
                      </Text>
                    </View>
                    <View style={styles.shiftStat}>
                      <Text style={styles.statLbl}>Expenses</Text>
                      <Text style={[styles.statVal, { color: '#B91C1C' }]}>
                        -{fmtRs(sh.totalExpenses)}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.shiftFoot}>
                    Float {fmtRs(sh.openingFloat)} • Expected Cash {fmtRs(sh.expectedCash)} •{' '}
                    {sh.ordersCount} Orders
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </>
      )}

      {/* Security / Fraud Alerts Audit */}
      {filteredAlerts.length > 0 ? (
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="alert-circle-outline" size={18} color="#B91C1C" />
            <Text style={styles.cardTitle}>Security & Audit Alerts</Text>
          </View>
          {filteredAlerts.map((a) => (
            <View key={a.id} style={styles.alertRow}>
              <Text style={styles.alertMsg}>{a.message}</Text>
              <Text style={styles.alertTime}>{fmtDt(a.timestamp)}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  container: { padding: 14, gap: 12, paddingBottom: 28 },
  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  loadingText: { marginTop: 12, fontSize: 14, fontWeight: '700', color: '#52141C' },
  chipsRow: { gap: 8, paddingVertical: 2 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  chipLiveIdle: {
    backgroundColor: '#F0FDF4',
    borderColor: '#86EFAC',
  },
  chipActive: {
    backgroundColor: '#52141C',
    borderColor: '#52141C',
  },
  chipText: { fontSize: 12, fontWeight: '700', color: '#374151' },
  chipTextActive: { color: '#F3D179' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: 10,
    marginBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  cardTitle: { fontSize: 14, fontWeight: '800', color: '#1F2937' },
  pnlRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
    gap: 10,
  },
  pnlLabel: { fontSize: 13, color: '#374151', fontWeight: '600', flex: 1 },
  pnlVal: { fontSize: 13, fontWeight: '800', color: '#111827' },
  pnlTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 8,
    paddingTop: 10,
    borderTopWidth: 2,
    borderTopColor: '#E5E7EB',
  },
  pnlTotalLabel: { fontSize: 14, fontWeight: '900', color: '#24050A' },
  pnlTotalVal: { fontSize: 17, fontWeight: '900', color: '#0F766E' },
  barWrap: { marginBottom: 10 },
  barTop: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  barLabel: { fontSize: 12, fontWeight: '700', color: '#374151' },
  barVal: { fontSize: 12, fontWeight: '800', color: '#111827' },
  barTrack: { height: 8, backgroundColor: '#F3F4F6', borderRadius: 4, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 4 },
  shiftCard: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F3F4F6' },
  shiftTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  shiftId: { fontSize: 13, fontWeight: '800', color: '#111827' },
  shiftDates: { fontSize: 11, color: '#6B7280', marginTop: 2 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  badgeText: { fontSize: 10, fontWeight: '800' },
  shiftGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  shiftStat: { width: '48%', backgroundColor: '#F9FAFB', borderRadius: 8, padding: 8 },
  statLbl: { fontSize: 10, fontWeight: '700', color: '#6B7280' },
  statVal: { fontSize: 13, fontWeight: '800', color: '#111827', marginTop: 2 },
  shiftFoot: { fontSize: 11, color: '#4B5563', marginTop: 6, fontWeight: '600' },
  emptyTxt: { fontSize: 12, color: '#9CA3AF', paddingVertical: 8 },
  alertRow: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#FEE2E2' },
  alertMsg: { fontSize: 12, fontWeight: '600', color: '#991B1B' },
  alertTime: { fontSize: 10, color: '#6B7280', marginTop: 2 },
});
