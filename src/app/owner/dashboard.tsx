import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useOwnerLiveSync } from '../../services/ownerLiveSync';

const fmtRs = (n?: number | null) => `Rs. ${Math.round(Number(n || 0)).toLocaleString()}`;
const fmtTime = (ts?: number | null) =>
  ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--';

export default function OwnerDashboardScreen() {
  const { summary, status, refreshNow } = useOwnerLiveSync();
  const [refreshing, setRefreshing] = useState(false);
  const [showAllRunning, setShowAllRunning] = useState(false);
  const [topDishesModalOpen, setTopDishesModalOpen] = useState(false);
  const [topDishesSearch, setTopDishesSearch] = useState('');

  const onRefresh = async () => {
    setRefreshing(true);
    await refreshNow();
    setRefreshing(false);
  };

  if (!summary) {
    return (
      <View style={styles.loadingWrap}>
        <ActivityIndicator size="large" color="#52141C" />
        <Text style={styles.loadingTitle}>Connecting Real-Time Financial Stream...</Text>
        <Text style={styles.loadingSub}>
          {status === 'offline' ? 'Internet check karein aur Retry dabayein' : 'Loading live sales from Cloud (~6 KB)'}
        </Text>
        <TouchableOpacity onPress={onRefresh} style={styles.retryBtn}>
          <Text style={styles.retryBtnText}>Retry Sync</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const today = summary.todayMetrics;
  const shift = summary.activeShift;
  const running = summary.runningTables;
  const todayTotalPlusPlay = today.netSales + today.playlandRevenue;
  const visibleRunning = showAllRunning ? running.items : running.items.slice(0, 5);

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#52141C" />}
    >
      {/* Hero Live Revenue Card */}
      <View style={styles.heroCard}>
        <View style={styles.heroTop}>
          <View>
            <Text style={styles.heroOverline}>TODAY&apos;S LIVE NET REVENUE</Text>
            <Text style={styles.heroAmount}>{fmtRs(todayTotalPlusPlay)}</Text>
            <Text style={styles.heroMeta}>
              {today.ordersCount} Paid Bills • Discounts {fmtRs(today.discounts)}
              {today.playlandRevenue > 0 ? ` • Playland ${fmtRs(today.playlandRevenue)}` : ''}
            </Text>
          </View>
          <View style={styles.profitBadge}>
            <Text style={styles.profitBadgeLabel}>NET OPERATING PROFIT</Text>
            <Text style={styles.profitBadgeVal}>{fmtRs(today.netOperatingProfit)}</Text>
          </View>
        </View>

        {/* Printers & Running Status Strip */}
        <View style={styles.stripRow}>
          <View style={styles.stripItem}>
            <View style={[styles.smallDot, { backgroundColor: summary.printers.kitchenOnline ? '#22C55E' : '#EF4444' }]} />
            <Text style={styles.stripText}>Kitchen Printer</Text>
          </View>
          <View style={styles.stripItem}>
            <View style={[styles.smallDot, { backgroundColor: summary.printers.juiceOnline ? '#22C55E' : '#EF4444' }]} />
            <Text style={styles.stripText}>Juice Printer</Text>
          </View>
          <View style={styles.stripItem}>
            <Ionicons name="restaurant" size={12} color="#F3D179" />
            <Text style={styles.stripText}>{running.count} Active Tables</Text>
          </View>
        </View>
      </View>

      {/* 4 Payment Channel Tiles */}
      <View style={styles.grid2}>
        <View style={[styles.kpiCard, { borderLeftColor: '#0F766E' }]}>
          <Text style={styles.kpiLabel}>CASH SALES</Text>
          <Text style={[styles.kpiValue, { color: '#0F766E' }]}>{fmtRs(today.cashSales)}</Text>
          <Text style={styles.kpiSub}>
            Expected Drawer: {fmtRs(shift?.expectedCash)}
          </Text>
        </View>
        <View style={[styles.kpiCard, { borderLeftColor: '#1D4ED8' }]}>
          <Text style={styles.kpiLabel}>CARD POS</Text>
          <Text style={[styles.kpiValue, { color: '#1D4ED8' }]}>{fmtRs(today.cardSales)}</Text>
          <Text style={styles.kpiSub}>Bank Card Settlements</Text>
        </View>
        <View style={[styles.kpiCard, { borderLeftColor: '#7C3AED' }]}>
          <Text style={styles.kpiLabel}>ONLINE / BANK</Text>
          <Text style={[styles.kpiValue, { color: '#7C3AED' }]}>{fmtRs(today.onlineSales)}</Text>
          <Text style={styles.kpiSub}>Transfers / JazzCash / EP</Text>
        </View>
        <View style={[styles.kpiCard, { borderLeftColor: '#B45309' }]}>
          <Text style={styles.kpiLabel}>RUNNING FLOOR BILLS</Text>
          <Text style={[styles.kpiValue, { color: '#B45309' }]}>{fmtRs(running.pendingTotal)}</Text>
          <Text style={styles.kpiSub}>{running.count} Open / Billed Tables</Text>
        </View>
      </View>

      {/* Active Shift Cashiers Breakdown */}
      {shift && shift.drawers.length > 0 ? (
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeader}>
            <View style={styles.sectionTitleRow}>
              <Ionicons name="people-outline" size={18} color="#52141C" />
              <Text style={styles.sectionTitle}>Active Shift Cashiers ({shift.id})</Text>
            </View>
            <Text style={styles.sectionSub}>{shift.ordersCount} Orders • Expenses {fmtRs(shift.cashExpenses)}</Text>
          </View>
          {shift.drawers.map((dr, idx) => (
            <View key={`${dr.name}_${idx}`} style={styles.rowItem}>
              <View style={styles.rowLeft}>
                <View style={styles.rowTitleWrap}>
                  <Text style={styles.rowTitle}>{dr.name}</Text>
                  <View style={[styles.tagPill, { backgroundColor: dr.status === 'open' ? '#DCFCE7' : '#F3F4F6' }]}>
                    <Text style={[styles.tagText, { color: dr.status === 'open' ? '#166534' : '#4B5563' }]}>
                      {dr.status === 'open' ? 'OPEN' : 'CLOSED'}
                    </Text>
                  </View>
                </View>
                <Text style={styles.rowSub}>
                  Float {fmtRs(dr.openingFloat)} • Cash {fmtRs(dr.cashSales)} • Card {fmtRs(dr.cardSales)} • Online {fmtRs(dr.onlineSales)}
                </Text>
              </View>
              <View style={styles.rowRight}>
                <Text style={styles.rowAmount}>{fmtRs(dr.totalSales)}</Text>
                <Text style={styles.rowSubRight}>{dr.ordersCount} bills</Text>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {/* Live Running Tables */}
      <View style={styles.sectionCard}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleRow}>
            <Ionicons name="time-outline" size={18} color="#52141C" />
            <Text style={styles.sectionTitle}>Live Running Tables ({running.count})</Text>
          </View>
          <Text style={[styles.sectionTotal, { color: '#B45309' }]}>{fmtRs(running.pendingTotal)}</Text>
        </View>
        {visibleRunning.length === 0 ? (
          <Text style={styles.emptyText}>No open tables right now.</Text>
        ) : (
          visibleRunning.map((t, i) => (
            <View key={`${t.name}_${i}`} style={styles.rowItem}>
              <View style={styles.rowLeft}>
                <View style={styles.rowTitleWrap}>
                  <Text style={styles.rowTitle}>{t.name}</Text>
                  <View style={[styles.tagPill, { backgroundColor: t.status === 'billed' ? '#FEF3C7' : '#FEE2E2' }]}>
                    <Text style={[styles.tagText, { color: t.status === 'billed' ? '#92400E' : '#991B1B' }]}>
                      {t.status === 'billed' ? 'BILL PRINTED' : 'OCCUPIED'}
                    </Text>
                  </View>
                </View>
                <Text style={styles.rowSub}>
                  {t.floor || 'Floor'} • Waiter: {t.server || 'Staff'} • Since {fmtTime(t.occupiedSince)}
                </Text>
              </View>
              <Text style={styles.rowAmount}>{fmtRs(t.billTotal)}</Text>
            </View>
          ))
        )}
        {running.items.length > 5 ? (
          <TouchableOpacity onPress={() => setShowAllRunning((v) => !v)} style={styles.moreBtn}>
            <Text style={styles.moreBtnText}>
              {showAllRunning ? 'Show Less' : `View All ${running.items.length} Running Tables`}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Top Selling Dishes Today */}
      {summary.topItemsToday.length > 0 ? (
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeader}>
            <View style={styles.sectionTitleRow}>
              <Ionicons name="flame-outline" size={18} color="#52141C" />
              <Text style={styles.sectionTitle}>Top Selling Today</Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                setTopDishesSearch('');
                setTopDishesModalOpen(true);
              }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                backgroundColor: '#FDF8F3',
                borderWidth: 1,
                borderColor: '#E2D6C8',
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 999,
              }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#52141C' }}>
                View All ({summary.topItemsToday.length})
              </Text>
              <Ionicons name="chevron-forward" size={13} color="#52141C" />
            </TouchableOpacity>
          </View>
          {summary.topItemsToday.slice(0, 8).map((item, idx) => (
            <View key={`${item.name}_${idx}`} style={styles.rowItem}>
              <View style={styles.rowLeft}>
                <Text style={styles.rowTitle}>
                  #{idx + 1} {item.name}
                </Text>
                <Text style={styles.rowSub}>{item.qty} sold today</Text>
              </View>
              <Text style={[styles.rowAmount, { color: '#0F766E' }]}>{fmtRs(item.revenue)}</Text>
            </View>
          ))}
          {summary.topItemsToday.length > 8 && (
            <TouchableOpacity
              onPress={() => {
                setTopDishesSearch('');
                setTopDishesModalOpen(true);
              }}
              style={styles.moreBtn}
            >
              <Text style={styles.moreBtnText}>
                View All {summary.topItemsToday.length} Dishes (Sequence Wise) →
              </Text>
            </TouchableOpacity>
          )}
        </View>
      ) : null}

      {/* Modal: All Top Selling Dishes Sequence Wise */}
      <Modal
        visible={topDishesModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setTopDishesModalOpen(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.55)', justifyContent: 'flex-end' }}>
          <View
            style={{
              backgroundColor: '#FFFFFF',
              borderTopLeftRadius: 22,
              borderTopRightRadius: 22,
              maxHeight: '88%',
              paddingBottom: 18,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: 18,
                paddingVertical: 14,
                borderBottomWidth: 1,
                borderBottomColor: '#E5E7EB',
              }}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#52141C' }}>
                  Top Dishes Today ({summary.topItemsToday.length})
                </Text>
                <Text style={{ fontSize: 11.5, color: '#6B7280', marginTop: 2 }}>
                  Complete sequence-wise item ranking (#1 to #{summary.topItemsToday.length})
                </Text>
              </View>
              <TouchableOpacity onPress={() => setTopDishesModalOpen(false)} style={{ padding: 6 }}>
                <Ionicons name="close" size={22} color="#6B7280" />
              </TouchableOpacity>
            </View>

            <View style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
              <TextInput
                style={{
                  borderWidth: 1,
                  borderColor: '#D1D5DB',
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  fontSize: 13.5,
                  color: '#111827',
                  backgroundColor: '#F9FAFB',
                }}
                value={topDishesSearch}
                onChangeText={setTopDishesSearch}
                placeholder="Search dish name..."
                placeholderTextColor="#9CA3AF"
              />
            </View>

            <ScrollView style={{ paddingHorizontal: 16 }}>
              {summary.topItemsToday
                .map((item, idx) => ({ item, rank: idx + 1 }))
                .filter(({ item }) =>
                  !topDishesSearch.trim()
                    ? true
                    : item.name.toLowerCase().includes(topDishesSearch.trim().toLowerCase())
                )
                .map(({ item, rank }) => (
                  <View key={`${item.name}_${rank}`} style={styles.rowItem}>
                    <View style={styles.rowLeft}>
                      <Text style={styles.rowTitle}>
                        #{rank} {item.name}
                      </Text>
                      <Text style={styles.rowSub}>{item.qty} sold today</Text>
                    </View>
                    <Text style={[styles.rowAmount, { color: '#0F766E' }]}>{fmtRs(item.revenue)}</Text>
                  </View>
                ))}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Latest Settled Bills Live Ticker */}
      <View style={styles.sectionCard}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleRow}>
            <Ionicons name="receipt-outline" size={18} color="#52141C" />
            <Text style={styles.sectionTitle}>Recent Settled Bills (Live)</Text>
          </View>
          <Text style={styles.sectionSub}>Last {summary.recentBills.length}</Text>
        </View>
        {summary.recentBills.slice(0, 12).map((b) => (
          <View key={b.id} style={styles.rowItem}>
            <View style={styles.rowLeft}>
              <View style={styles.rowTitleWrap}>
                <Text style={styles.rowTitle}>
                  {b.dailyInvoiceNumber} • {b.tableName}
                </Text>
                <View style={[styles.tagPill, { backgroundColor: '#F3F4F6' }]}>
                  <Text style={[styles.tagText, { color: '#374151' }]}>{b.paymentMethod}</Text>
                </View>
                {b.hasFraudFlag ? (
                  <View style={[styles.tagPill, { backgroundColor: '#FEE2E2' }]}>
                    <Text style={[styles.tagText, { color: '#991B1B' }]}>ALERT</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.rowSub}>
                {fmtTime(b.timeSettled)} • Cashier: {b.cashier || 'POS'} • {b.itemsCount} items
                {b.discount > 0 ? ` • Disc ${fmtRs(b.discount)}` : ''}
              </Text>
            </View>
            <Text style={styles.rowAmount}>{fmtRs(b.total)}</Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  container: { padding: 14, gap: 12, paddingBottom: 28 },
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  loadingTitle: {
    marginTop: 14,
    fontSize: 16,
    fontWeight: '800',
    color: '#24050A',
    textAlign: 'center',
  },
  loadingSub: {
    marginTop: 6,
    fontSize: 13,
    color: '#6B7280',
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: 16,
    backgroundColor: '#52141C',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 10,
  },
  retryBtnText: {
    color: '#F3D179',
    fontWeight: '700',
    fontSize: 13,
  },
  heroCard: {
    backgroundColor: '#24050A',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.35)',
  },
  heroTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    flexWrap: 'wrap',
    gap: 10,
  },
  heroOverline: {
    color: '#F3D179',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
  },
  heroAmount: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '900',
    marginTop: 4,
  },
  heroMeta: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 12,
    marginTop: 4,
  },
  profitBadge: {
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.45)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  profitBadgeLabel: {
    color: '#A7F3D0',
    fontSize: 10,
    fontWeight: '800',
  },
  profitBadgeVal: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
    marginTop: 2,
  },
  stripRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 14,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.12)',
  },
  stripItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  smallDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  stripText: {
    color: '#E5E7EB',
    fontSize: 11,
    fontWeight: '600',
  },
  grid2: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  kpiCard: {
    width: '48.5%',
    flexGrow: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 13,
    borderLeftWidth: 4,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  kpiLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#6B7280',
    letterSpacing: 0.5,
  },
  kpiValue: {
    fontSize: 18,
    fontWeight: '900',
    marginTop: 4,
  },
  kpiSub: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 3,
  },
  sectionCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#1F2937',
  },
  sectionSub: {
    fontSize: 11,
    color: '#6B7280',
    fontWeight: '600',
  },
  sectionTotal: {
    fontSize: 14,
    fontWeight: '800',
  },
  rowItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
    gap: 10,
  },
  rowLeft: {
    flex: 1,
  },
  rowTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  rowTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#111827',
  },
  tagPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  tagText: {
    fontSize: 10,
    fontWeight: '800',
  },
  rowSub: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 2,
  },
  rowRight: {
    alignItems: 'flex-end',
  },
  rowAmount: {
    fontSize: 14,
    fontWeight: '800',
    color: '#111827',
  },
  rowSubRight: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 1,
  },
  emptyText: {
    fontSize: 12,
    color: '#9CA3AF',
    paddingVertical: 10,
  },
  moreBtn: {
    marginTop: 8,
    alignItems: 'center',
    paddingVertical: 8,
    backgroundColor: '#F9FAFB',
    borderRadius: 10,
  },
  moreBtnText: {
    color: '#52141C',
    fontSize: 12,
    fontWeight: '700',
  },
});
