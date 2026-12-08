import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAuthStore } from '../../store/authStore';
import { useRestaurantStore } from '../../store/restaurantStore';
import { useShiftStore } from '../../store/shiftStore';
import { findActiveStaffMember } from '../../utils/orderTakerScope';
import {
  buildCashierIdentityKeys,
  computeCashierWiseShiftReport,
  doesCashierRowMatchIdentity,
  doesInvoiceBelongToCashier,
  doesInvoiceBelongToShift,
  getEffectiveBusinessDayStart,
} from '../../utils/shiftReportHelpers';

type ScopePreset = 'today' | 'yesterday' | 'week' | 'all';

/**
 * Strictly cashier-scoped sales report showing only the logged-in cashier's
 * own settled bills, payment channel split, top dishes, and shift drawers.
 */
export default function CashierOwnSalesReport() {
  const user = useAuthStore((s) => s.user);
  const invoices = useRestaurantStore((s) => s.invoices) || [];
  const staff = useRestaurantStore((s) => s.staff) || [];
  const operationalDayStartAt = useRestaurantStore((s) => s.operationalDayStartAt) || 0;
  const shifts = useShiftStore((s) => s.shifts) || [];
  const activeShiftId = useShiftStore((s) => s.activeShiftId);

  const [scope, setScope] = useState<ScopePreset>('today');

  const activeStaffRecord = useMemo(() => findActiveStaffMember(user, staff), [user, staff]);
  const myCashierKeys = useMemo(
    () => buildCashierIdentityKeys(user, activeStaffRecord),
    [user, activeStaffRecord]
  );

  const activeShift = useMemo(
    () =>
      (activeShiftId ? shifts.find((s) => s.id === activeShiftId && s.status === 'open') : null) ||
      shifts.find((s) => s.status === 'open') ||
      null,
    [shifts, activeShiftId]
  );

  const effectiveTodayStart = useMemo(
    () => getEffectiveBusinessDayStart({ activeShift, shifts, operationalDayStartAt }),
    [activeShift, shifts, operationalDayStartAt]
  );

  const myAllInvoices = useMemo(
    () =>
      invoices.filter(
        (inv) =>
          inv &&
          inv.status !== 'voided' &&
          inv.status !== 'refunded' &&
          !inv.isUnpaidBill &&
          inv.status !== 'unpaid' &&
          doesInvoiceBelongToCashier(inv, myCashierKeys, activeShift?.cashierName)
      ),
    [invoices, myCashierKeys, activeShift?.cashierName]
  );

  const scopedInvoices = useMemo(() => {
    const now = Date.now();
    const calToday = new Date(now);
    calToday.setHours(0, 0, 0, 0);
    const yesterdayEnd = effectiveTodayStart - 1;
    const yesterdayStart = effectiveTodayStart - 24 * 60 * 60 * 1000;
    const weekStart = calToday.getTime() - 6 * 24 * 60 * 60 * 1000;

    return myAllInvoices.filter((inv) => {
      if (scope === 'all') return true;
      if (scope === 'today') {
        if (activeShift) return doesInvoiceBelongToShift(inv, activeShift);
        return Number(inv.timeSettled || inv.timePlaced || 0) >= effectiveTodayStart;
      }
      const ts = Number(inv.timeSettled || inv.timePlaced || 0);
      if (scope === 'yesterday') return ts >= yesterdayStart && ts <= yesterdayEnd;
      return ts >= weekStart;
    });
  }, [myAllInvoices, scope, activeShift, effectiveTodayStart]);

  const summary = useMemo(() => {
    let totalSales = 0;
    let cashSales = 0;
    let cardSales = 0;
    let onlineSales = 0;
    let referenceSales = 0;
    let discounts = 0;

    const dishMap = new Map<string, { name: string; qty: number; revenue: number }>();

    for (const inv of scopedInvoices) {
      const tot = Number(inv.total || 0);
      totalSales += tot;
      discounts += Number(inv.discount || 0);

      if (Array.isArray(inv.payments) && inv.payments.length > 0) {
        for (const p of inv.payments) {
          const amt = Number(p?.amount || 0);
          if (p.type === 'card') cardSales += amt;
          else if (p.type === 'online') onlineSales += amt;
          else if (p.type === 'reference' || p.type === 'staff_khata') referenceSales += amt;
          else cashSales += amt;
        }
      } else if (inv.referenceHeadId || inv.staffAccountId) {
        referenceSales += tot;
      } else {
        cashSales += tot;
      }

      for (const it of inv.items || []) {
        if (!it?.name) continue;
        const prev = dishMap.get(it.name) || { name: it.name, qty: 0, revenue: 0 };
        const qty = Number(it.qty || 1);
        prev.qty += qty;
        prev.revenue += Number(it.price || 0) * qty;
        dishMap.set(it.name, prev);
      }
    }

    const topItems = Array.from(dishMap.values())
      .sort((a, b) => b.revenue - a.revenue || b.qty - a.qty)
      .slice(0, 8);

    const aov = scopedInvoices.length > 0 ? Math.round(totalSales / scopedInvoices.length) : 0;

    return {
      totalSales: Math.round(totalSales),
      cashSales: Math.round(cashSales),
      cardSales: Math.round(cardSales),
      onlineSales: Math.round(onlineSales),
      referenceSales: Math.round(referenceSales),
      discounts: Math.round(discounts),
      ordersCount: scopedInvoices.length,
      aov,
      topItems,
    };
  }, [scopedInvoices]);

  const myShiftHistory = useMemo(() => {
    return shifts
      .slice(0, 15)
      .map((sh) => {
        const rep = computeCashierWiseShiftReport(sh, invoices, staff);
        const row = rep.rows.find((r) => doesCashierRowMatchIdentity(r, myCashierKeys));
        return row ? { shift: sh, row } : null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [shifts, invoices, staff, myCashierKeys]);

  const presets: { key: ScopePreset; label: string }[] = [
    { key: 'today', label: activeShift ? 'Active Shift' : 'Today' },
    { key: 'yesterday', label: 'Yesterday' },
    { key: 'week', label: 'Last 7 Days' },
    { key: 'all', label: 'All My Bills' },
  ];

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={styles.heroCard}>
        <View style={styles.heroBadgeRow}>
          <View style={styles.pill}>
            <Ionicons name="person-circle" size={14} color="#F3D179" />
            <Text style={styles.pillText}>MY SALES ONLY • PRIVACY SCOPED</Text>
          </View>
        </View>
        <Text style={styles.heroTitle}>{myCashierKeys.displayName} — Counter Sales Report</Text>
        <Text style={styles.heroSub}>
          Sirf aapki apni settle ki hui bills aur drawer ki tafseel (doosre cashiers ya restaurant P&amp;L hidden hain).
        </Text>

        <View style={styles.filterRow}>
          {presets.map((p) => {
            const active = scope === p.key;
            return (
              <TouchableOpacity
                key={p.key}
                onPress={() => setScope(p.key)}
                style={[styles.filterChip, active && styles.filterChipActive]}
                activeOpacity={0.8}
              >
                <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                  {p.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View style={styles.kpiRow}>
        <View style={[styles.kpiCard, { borderColor: '#A7F3D0', backgroundColor: '#ECFDF5' }]}>
          <Text style={styles.kpiLbl}>MY NET SALES</Text>
          <Text style={[styles.kpiVal, { color: '#065F46' }]}>Rs. {summary.totalSales.toLocaleString()}</Text>
          <Text style={styles.kpiMeta}>{summary.ordersCount} settled bills</Text>
        </View>
        <View style={styles.kpiCard}>
          <Text style={styles.kpiLbl}>AVG BILL VALUE</Text>
          <Text style={styles.kpiVal}>Rs. {summary.aov.toLocaleString()}</Text>
          <Text style={styles.kpiMeta}>Discounts: Rs. {summary.discounts.toLocaleString()}</Text>
        </View>
      </View>

      <View style={styles.sectionCard}>
        <Text style={styles.sectionTitle}>My Payment Channels</Text>
        <View style={styles.channelsGrid}>
          <View style={styles.channelBox}>
            <Text style={styles.channelLbl}>Cash</Text>
            <Text style={[styles.channelVal, { color: '#047857' }]}>Rs. {summary.cashSales.toLocaleString()}</Text>
          </View>
          <View style={styles.channelBox}>
            <Text style={styles.channelLbl}>Card</Text>
            <Text style={[styles.channelVal, { color: '#1D4ED8' }]}>Rs. {summary.cardSales.toLocaleString()}</Text>
          </View>
          <View style={styles.channelBox}>
            <Text style={styles.channelLbl}>Online</Text>
            <Text style={[styles.channelVal, { color: '#7C3AED' }]}>Rs. {summary.onlineSales.toLocaleString()}</Text>
          </View>
          <View style={styles.channelBox}>
            <Text style={styles.channelLbl}>Reference</Text>
            <Text style={[styles.channelVal, { color: '#B45309' }]}>Rs. {summary.referenceSales.toLocaleString()}</Text>
          </View>
        </View>
      </View>

      <View style={styles.sectionCard}>
        <Text style={styles.sectionTitle}>Top Sold Dishes (My Bills Only)</Text>
        {summary.topItems.length === 0 ? (
          <Text style={styles.emptyText}>No settled bills in this period yet.</Text>
        ) : (
          summary.topItems.map((it) => (
            <View key={it.name} style={styles.listRow}>
              <Text style={styles.itemName} numberOfLines={1}>{it.name}</Text>
              <Text style={styles.itemQty}>{it.qty}x</Text>
              <Text style={styles.itemRev}>Rs. {Math.round(it.revenue).toLocaleString()}</Text>
            </View>
          ))
        )}
      </View>

      <View style={styles.sectionCard}>
        <Text style={styles.sectionTitle}>My Shift Counters History</Text>
        {myShiftHistory.length === 0 ? (
          <Text style={styles.emptyText}>No shift counter records found for your account.</Text>
        ) : (
          myShiftHistory.map(({ shift, row }) => (
            <View key={shift.id} style={styles.shiftRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.shiftId}>{shift.id}</Text>
                <Text style={styles.shiftDate}>
                  {new Date(shift.openedAt).toLocaleDateString('en-PK', { day: '2-digit', month: 'short' })} • {shift.shiftType} • {row.ordersCount} bills
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={styles.shiftTotal}>Rs. {Math.round(row.totalSales).toLocaleString()}</Text>
                <Text style={styles.shiftFloat}>Float: Rs. {Math.round(row.openingFloat).toLocaleString()}</Text>
              </View>
            </View>
          ))
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F4F6F9' },
  content: { padding: 16, gap: 14, paddingBottom: 40 },
  heroCard: {
    backgroundColor: '#52171B',
    borderRadius: 18,
    padding: 18,
    gap: 8,
  },
  heroBadgeRow: { flexDirection: 'row', alignItems: 'center' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(212, 175, 55, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.45)',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  pillText: { color: '#F3D179', fontSize: 10, fontWeight: '900', letterSpacing: 0.6 },
  heroTitle: { color: '#FFFFFF', fontSize: 19, fontWeight: '900' },
  heroSub: { color: 'rgba(255,255,255,0.78)', fontSize: 12, lineHeight: 17 },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  filterChipActive: { backgroundColor: '#D4AF37', borderColor: '#F3D179' },
  filterChipText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  filterChipTextActive: { color: '#24050A', fontWeight: '900' },
  kpiRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  kpiCard: {
    flex: 1,
    minWidth: 150,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 4,
  },
  kpiLbl: { fontSize: 10.5, fontWeight: '900', color: '#64748B', letterSpacing: 0.5 },
  kpiVal: { fontSize: 21, fontWeight: '900', color: '#0F172A' },
  kpiMeta: { fontSize: 11.5, color: '#475569', fontWeight: '600' },
  sectionCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  sectionTitle: { fontSize: 15, fontWeight: '900', color: '#0F172A' },
  channelsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  channelBox: {
    flex: 1,
    minWidth: 120,
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 3,
  },
  channelLbl: { fontSize: 11, fontWeight: '700', color: '#64748B' },
  channelVal: { fontSize: 15, fontWeight: '900' },
  emptyText: { fontSize: 12.5, color: '#94A3B8', fontStyle: 'italic' },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    gap: 8,
  },
  itemName: { flex: 1, fontSize: 13, fontWeight: '700', color: '#0F172A' },
  itemQty: { fontSize: 12.5, fontWeight: '800', color: '#52171B', width: 42, textAlign: 'center' },
  itemRev: { fontSize: 13, fontWeight: '800', color: '#047857', minWidth: 85, textAlign: 'right' },
  shiftRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    gap: 10,
  },
  shiftId: { fontSize: 13, fontWeight: '900', color: '#0F172A' },
  shiftDate: { fontSize: 11.5, color: '#64748B', marginTop: 2 },
  shiftTotal: { fontSize: 14, fontWeight: '900', color: '#047857' },
  shiftFloat: { fontSize: 11, color: '#64748B', marginTop: 2 },
});
