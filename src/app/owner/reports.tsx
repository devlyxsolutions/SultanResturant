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
import { useOwnerLiveSync, type OwnerPeriodStats } from '../../services/ownerLiveSync';

type PeriodKey = 'today' | 'yesterday' | 'month' | 'shifts' | 'accounts';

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

export default function OwnerReportsScreen() {
  const { summary, refreshNow } = useOwnerLiveSync();
  const [period, setPeriod] = useState<PeriodKey>('today');
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = async () => {
    setRefreshing(true);
    await refreshNow();
    setRefreshing(false);
  };

  const activeStats: OwnerPeriodStats | null = useMemo(() => {
    if (!summary) return null;
    if (period === 'yesterday') return summary.yesterdayMetrics;
    if (period === 'month') return summary.monthToDate;
    return summary.todayMetrics;
  }, [summary, period]);

  if (!summary) {
    return (
      <View style={styles.loadingWrap}>
        <ActivityIndicator size="large" color="#52141C" />
        <Text style={styles.loadingText}>Loading Financial Reports...</Text>
      </View>
    );
  }

  const maxTrendRev = Math.max(1, ...summary.dailyTrend7d.map((d) => d.revenue));
  const totalChannels = activeStats
    ? Math.max(1, activeStats.dineInSales + activeStats.takeawaySales + activeStats.deliverySales)
    : 1;
  const totalPay = activeStats
    ? Math.max(
        1,
        activeStats.cashSales + activeStats.cardSales + activeStats.onlineSales + activeStats.referenceSales
      )
    : 1;

  const chips: Array<{ key: PeriodKey; label: string }> = [
    { key: 'today', label: 'Today' },
    { key: 'yesterday', label: 'Yesterday' },
    { key: 'month', label: 'This Month' },
    { key: 'shifts', label: 'Shifts' },
    { key: 'accounts', label: 'Accounts & P&L' },
  ];

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#52141C" />}
    >
      {/* Period Selector Pills */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
        {chips.map((c) => {
          const active = period === c.key;
          return (
            <TouchableOpacity
              key={c.key}
              onPress={() => setPeriod(c.key)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{c.label}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {period === 'shifts' ? (
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="time-outline" size={18} color="#52141C" />
            <Text style={styles.cardTitle}>Shift-by-Shift Audit ({summary.allShiftsSummary.length})</Text>
          </View>
          {summary.allShiftsSummary.map((sh) => (
            <View key={sh.id} style={styles.shiftCard}>
              <View style={styles.shiftTop}>
                <View>
                  <Text style={styles.shiftId}>{sh.id} • {sh.shiftType}</Text>
                  <Text style={styles.shiftDates}>
                    {fmtDt(sh.openedAt)} → {sh.closedAt ? fmtDt(sh.closedAt) : 'Active Live'}
                  </Text>
                </View>
                <View style={[styles.badge, { backgroundColor: sh.status === 'open' ? '#DCFCE7' : '#F3F4F6' }]}>
                  <Text style={[styles.badgeText, { color: sh.status === 'open' ? '#166534' : '#374151' }]}>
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
                  <Text style={[styles.statVal, { color: '#1D4ED8' }]}>{fmtRs(sh.cardSales + sh.onlineSales)}</Text>
                </View>
                <View style={styles.shiftStat}>
                  <Text style={styles.statLbl}>Expenses</Text>
                  <Text style={[styles.statVal, { color: '#B91C1C' }]}>-{fmtRs(sh.totalExpenses)}</Text>
                </View>
              </View>
              <Text style={styles.shiftFoot}>
                Float {fmtRs(sh.openingFloat)} • Expected Cash {fmtRs(sh.expectedCash)} • {sh.ordersCount} Orders
              </Text>
            </View>
          ))}
        </View>
      ) : period === 'accounts' ? (
        <>
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="wallet-outline" size={18} color="#52141C" />
              <Text style={styles.cardTitle}>Executive Accounts Summary (All-Time)</Text>
            </View>
            {[
              { lbl: 'Food & Dining Net Sales', val: fmtRs(summary.accountsSummary.foodRevenue), col: '#0F766E' },
              { lbl: 'Playland & Massage Revenue', val: fmtRs(summary.accountsSummary.playlandRevenue), col: '#0F766E' },
              { lbl: 'Sales Returns / Refunds', val: `-${fmtRs(summary.accountsSummary.returnsTotal)}`, col: '#B91C1C' },
              { lbl: 'Operating Expenses (OpEx)', val: `-${fmtRs(summary.accountsSummary.opexTotal)}`, col: '#B91C1C' },
              { lbl: 'Reference Bills Receivable', val: fmtRs(summary.accountsSummary.accountsReceivableRef), col: '#B45309' },
              { lbl: 'Staff Advances Receivable', val: fmtRs(summary.accountsSummary.staffAdvancesReceivable), col: '#B45309' },
              { lbl: 'Supplier Payables (Khata)', val: fmtRs(summary.accountsSummary.supplierPayables), col: '#9A3412' },
            ].map((row) => (
              <View key={row.lbl} style={styles.pnlRow}>
                <Text style={styles.pnlLabel}>{row.lbl}</Text>
                <Text style={[styles.pnlVal, { color: row.col }]}>{row.val}</Text>
              </View>
            ))}
            <View style={styles.pnlTotalRow}>
              <Text style={styles.pnlTotalLabel}>Net Operating Profit</Text>
              <Text style={styles.pnlTotalVal}>{fmtRs(summary.accountsSummary.netOperatingProfit)}</Text>
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="receipt-outline" size={18} color="#B91C1C" />
              <Text style={styles.cardTitle}>Recent Expenses ({summary.recentExpenses.length})</Text>
            </View>
            {summary.recentExpenses.length === 0 ? (
              <Text style={styles.emptyTxt}>No recorded operating expenses.</Text>
            ) : (
              summary.recentExpenses.map((ex) => (
                <View key={ex.id} style={styles.pnlRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.expTitle}>{ex.category}</Text>
                    <Text style={styles.expSub}>
                      {fmtDt(ex.at)} • {ex.paidBy} ({String(ex.method).toUpperCase()})
                      {ex.note ? ` • ${ex.note}` : ''}
                    </Text>
                  </View>
                  <Text style={[styles.pnlVal, { color: '#B91C1C' }]}>-{fmtRs(ex.amount)}</Text>
                </View>
              ))
            )}
          </View>
        </>
      ) : activeStats ? (
        <>
          {/* Period P&L Waterfall */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="stats-chart-outline" size={18} color="#52141C" />
              <Text style={styles.cardTitle}>
                Profit & Loss ({period === 'today' ? 'Today' : period === 'yesterday' ? 'Yesterday' : 'This Month'})
              </Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>Gross Food Revenue ({activeStats.ordersCount} bills)</Text>
              <Text style={styles.pnlVal}>{fmtRs(activeStats.grossSales)}</Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>Discounts Given</Text>
              <Text style={[styles.pnlVal, { color: '#B45309' }]}>-{fmtRs(activeStats.discounts)}</Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>Playland Revenue ({activeStats.playlandCount})</Text>
              <Text style={[styles.pnlVal, { color: '#0F766E' }]}>+{fmtRs(activeStats.playlandRevenue)}</Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>Operating Expenses</Text>
              <Text style={[styles.pnlVal, { color: '#B91C1C' }]}>-{fmtRs(activeStats.expensesTotal)}</Text>
            </View>
            <View style={styles.pnlTotalRow}>
              <Text style={styles.pnlTotalLabel}>Net Operating Profit</Text>
              <Text style={styles.pnlTotalVal}>{fmtRs(activeStats.netOperatingProfit)}</Text>
            </View>
          </View>

          {/* Payment Split Bars */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="card-outline" size={18} color="#52141C" />
              <Text style={styles.cardTitle}>Payment Modes Breakdown</Text>
            </View>
            {[
              { label: 'Cash', val: activeStats.cashSales, color: '#0F766E' },
              { label: 'Card POS', val: activeStats.cardSales, color: '#1D4ED8' },
              { label: 'Online / Bank', val: activeStats.onlineSales, color: '#7C3AED' },
              { label: 'Reference Accounts', val: activeStats.referenceSales, color: '#B45309' },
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
                    <View style={[styles.barFill, { width: `${Math.min(100, Math.max(0, pct))}%`, backgroundColor: bar.color }]} />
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
              { label: `Dine-In (${activeStats.dineInOrders})`, val: activeStats.dineInSales, color: '#52141C' },
              { label: `Takeaway (${activeStats.takeawayOrders})`, val: activeStats.takeawaySales, color: '#D97706' },
              { label: `Delivery (${activeStats.deliveryOrders})`, val: activeStats.deliverySales, color: '#2563EB' },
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
                    <View style={[styles.barFill, { width: `${Math.min(100, Math.max(0, pct))}%`, backgroundColor: ch.color }]} />
                  </View>
                </View>
              );
            })}
          </View>

          {/* 7-Day Revenue Trend */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="trending-up-outline" size={18} color="#52141C" />
              <Text style={styles.cardTitle}>Last 7 Days Revenue Trend</Text>
            </View>
            <View style={styles.chartRow}>
              {summary.dailyTrend7d.map((d) => {
                const hPct = Math.max(6, Math.round((d.revenue / maxTrendRev) * 100));
                return (
                  <View key={d.dateKey} style={styles.chartCol}>
                    <Text style={styles.chartAmt}>
                      {d.revenue >= 1000 ? `${Math.round(d.revenue / 1000)}k` : d.revenue}
                    </Text>
                    <View style={styles.chartBarTrack}>
                      <View style={[styles.chartBarFill, { height: `${hPct}%` }]} />
                    </View>
                    <Text style={styles.chartLbl}>{d.label.split(' ')[0]}</Text>
                  </View>
                );
              })}
            </View>
          </View>
        </>
      ) : null}

      {/* Security / Fraud Alerts Audit */}
      {summary.recentAlerts.length > 0 ? (
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="alert-circle-outline" size={18} color="#B91C1C" />
            <Text style={styles.cardTitle}>Security & Audit Alerts</Text>
          </View>
          {summary.recentAlerts.map((a) => (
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
  chartRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', height: 140, paddingTop: 14 },
  chartCol: { flex: 1, alignItems: 'center', height: '100%', justifyContent: 'flex-end', gap: 4 },
  chartAmt: { fontSize: 10, fontWeight: '700', color: '#4B5563' },
  chartBarTrack: { width: 18, flex: 1, justifyContent: 'flex-end', backgroundColor: '#F3F4F6', borderRadius: 6, overflow: 'hidden' },
  chartBarFill: { width: '100%', backgroundColor: '#52141C', borderRadius: 6 },
  chartLbl: { fontSize: 10, fontWeight: '700', color: '#6B7280' },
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
  expTitle: { fontSize: 13, fontWeight: '700', color: '#111827' },
  expSub: { fontSize: 11, color: '#6B7280', marginTop: 2 },
  emptyTxt: { fontSize: 12, color: '#9CA3AF', paddingVertical: 8 },
  alertRow: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#FEE2E2' },
  alertMsg: { fontSize: 12, fontWeight: '600', color: '#991B1B' },
  alertTime: { fontSize: 10, color: '#6B7280', marginTop: 2 },
});
