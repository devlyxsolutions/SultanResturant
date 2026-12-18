import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useOwnerLiveSync, type OwnerShiftRow } from '../../services/ownerLiveSync';

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

function toPktDateKey(tsMs: number): string {
  return new Date(tsMs + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

function getShiftDateKey(sh: OwnerShiftRow): string {
  if (sh.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(sh.dateKey)) {
    return sh.dateKey;
  }
  if (Number(sh.openedAt || 0) > 0) {
    return toPktDateKey(Number(sh.openedAt));
  }
  const m = String(sh.id || '').match(/SH-(\d{4})(\d{2})(\d{2})-/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return '';
}

function addDaysToDateKey(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return dateKey;
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function fmtDateDisplay(dateKey: string, todayKey: string): { title: string; tag?: string } {
  const [y, m, d] = dateKey.split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return { title: dateKey };
  const title = `${String(d).padStart(2, '0')} ${MONTH_SHORT[m - 1] || ''} ${y}`;
  if (dateKey === todayKey) return { title, tag: 'Today' };
  if (dateKey === addDaysToDateKey(todayKey, -1)) return { title, tag: 'Yesterday' };
  return { title };
}

function getCalendarCells(year: number, monthIndex: number): Array<{ dateKey: string; day: number } | null> {
  const firstDow = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: Array<{ dateKey: string; day: number } | null> = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    const mm = String(monthIndex + 1).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    cells.push({ dateKey: `${year}-${mm}-${dd}`, day });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export default function OwnerReportsScreen() {
  const { summary, refreshNow } = useOwnerLiveSync();
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null);
  const [dateMode, setDateMode] = useState<'single' | 'range'>('single');
  const [fromDateKey, setFromDateKey] = useState<string | null>(null);
  const [toDateKey, setToDateKey] = useState<string | null>(null);
  const [calendarTarget, setCalendarTarget] = useState<'single' | 'from' | 'to'>('single');
  const [selectedShiftIdForDate, setSelectedShiftIdForDate] = useState<string | null>(null);
  const [calendarVisible, setCalendarVisible] = useState(false);
  const [calMonth, setCalMonth] = useState<{ year: number; month: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = async () => {
    setRefreshing(true);
    await refreshNow();
    setRefreshing(false);
  };

  const referenceNowMs = Number(summary?.serverTime || summary?.updatedAt || 0);
  const todayKey = useMemo(
    () => (referenceNowMs > 0 ? toPktDateKey(referenceNowMs) : ''),
    [referenceNowMs]
  );

  const shiftsByDate = useMemo(() => {
    const raw = Array.isArray(summary?.allShiftsSummary) ? summary.allShiftsSummary : [];
    const map = new Map<string, OwnerShiftRow[]>();
    for (const sh of raw) {
      if (!sh || !sh.id) continue;
      const dk = getShiftDateKey(sh);
      if (!dk) continue;
      const list = map.get(dk) || [];
      list.push(sh);
      map.set(dk, list);
    }
    for (const [k, list] of map.entries()) {
      list.sort((a, b) => {
        if (a.status === 'open' && b.status !== 'open') return -1;
        if (b.status === 'open' && a.status !== 'open') return 1;
        return Number(b.openedAt || 0) - Number(a.openedAt || 0);
      });
      map.set(k, list);
    }
    return map;
  }, [summary]);

  const latestShiftDateKey = useMemo(() => {
    const openKey = summary?.activeShift?.openedAt ? toPktDateKey(summary.activeShift.openedAt) : '';
    if (openKey) return openKey;
    const keys = Array.from(shiftsByDate.keys()).sort((a, b) => b.localeCompare(a));
    return keys[0] || todayKey;
  }, [summary, shiftsByDate, todayKey]);

  const activeDateKey = selectedDateKey || latestShiftDateKey || todayKey;
  const effectiveFromKey = fromDateKey || (activeDateKey ? addDaysToDateKey(activeDateKey, -6) : '');
  const effectiveToKey = toDateKey || activeDateKey || todayKey;
  const maxSelectableDateKey = todayKey && latestShiftDateKey
    ? (todayKey > latestShiftDateKey ? todayKey : latestShiftDateKey)
    : (todayKey || latestShiftDateKey);

  const dateShifts = useMemo(() => {
    if (dateMode === 'range') {
      const raw = Array.isArray(summary?.allShiftsSummary) ? summary.allShiftsSummary : [];
      const lo = effectiveFromKey <= effectiveToKey ? effectiveFromKey : effectiveToKey;
      const hi = effectiveFromKey <= effectiveToKey ? effectiveToKey : effectiveFromKey;
      return raw
        .filter((sh) => {
          if (!sh || !sh.id) return false;
          const dk = getShiftDateKey(sh);
          return Boolean(dk && (!lo || dk >= lo) && (!hi || dk <= hi));
        })
        .sort((a, b) => Number(b.openedAt || 0) - Number(a.openedAt || 0));
    }
    return activeDateKey ? shiftsByDate.get(activeDateKey) || [] : [];
  }, [dateMode, summary, effectiveFromKey, effectiveToKey, shiftsByDate, activeDateKey]);

  // Selected shift inside the selected date (null when viewing "All" combined on multi-shift dates or date range)
  const effectiveShiftMode = useMemo<'all' | string>(() => {
    if (dateMode === 'range') return 'all';
    if (dateShifts.length === 0) return 'all';
    if (dateShifts.length === 1) return dateShifts[0].id;
    if (selectedShiftIdForDate === 'all') return 'all';
    if (selectedShiftIdForDate && dateShifts.some((s) => s.id === selectedShiftIdForDate)) {
      return selectedShiftIdForDate;
    }
    return dateShifts[0].id;
  }, [dateMode, dateShifts, selectedShiftIdForDate]);

  const selectedShift = useMemo(
    () => (effectiveShiftMode === 'all' ? null : dateShifts.find((s) => s.id === effectiveShiftMode) || null),
    [effectiveShiftMode, dateShifts]
  );

  const shiftStats = useMemo(() => {
    const rows = selectedShift ? [selectedShift] : dateShifts;
    return rows.reduce(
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
  }, [selectedShift, dateShifts]);

  const floorBreakdownRows = useMemo(() => {
    const rows = selectedShift ? [selectedShift] : dateShifts;
    const agg = new Map<string, { floor: string; orders: number; revenue: number }>();
    for (const sh of rows) {
      if (Array.isArray(sh.floorBreakdown) && sh.floorBreakdown.length > 0) {
        for (const fb of sh.floorBreakdown) {
          if (!fb || !fb.floor) continue;
          const cur = agg.get(fb.floor) || { floor: fb.floor, orders: 0, revenue: 0 };
          cur.orders += Number(fb.orders || 0);
          cur.revenue += Number(fb.revenue || 0);
          agg.set(fb.floor, cur);
        }
      }
    }
    return Array.from(agg.values()).sort((a, b) => b.revenue - a.revenue);
  }, [selectedShift, dateShifts]);

  const filteredAlerts = useMemo(() => {
    const alerts = Array.isArray(summary?.recentAlerts) ? summary.recentAlerts : [];
    const targetRows = selectedShift ? [selectedShift] : dateShifts;
    if (targetRows.length === 0) return [];
    return alerts.filter((a) => {
      const ts = Number(a?.timestamp || 0);
      return targetRows.some((sh) => {
        const startMs = Number(sh.openedAt || 0);
        const endMs = sh.status === 'open' ? referenceNowMs + 3600000 : Number(sh.closedAt || referenceNowMs);
        return ts >= startMs && ts <= endMs;
      });
    });
  }, [summary, selectedShift, dateShifts, referenceNowMs]);

  const activeCalMonth = useMemo(() => {
    if (calMonth) return calMonth;
    const base = activeDateKey || todayKey || '2026-12-01';
    const [y, m] = base.split('-').map((n) => parseInt(n, 10));
    return { year: y || 2026, month: (m || 12) - 1 };
  }, [calMonth, activeDateKey, todayKey]);

  const calendarCells = useMemo(
    () => getCalendarCells(activeCalMonth.year, activeCalMonth.month),
    [activeCalMonth]
  );

  if (!summary) {
    return (
      <View style={styles.loadingWrap}>
        <ActivityIndicator size="large" color="#52141C" />
        <Text style={styles.loadingText}>Loading Shift Reports...</Text>
      </View>
    );
  }

  const handleSelectDate = (dk: string) => {
    if (calendarTarget === 'from') {
      setFromDateKey(dk);
      if (toDateKey && dk > toDateKey) setToDateKey(dk);
    } else if (calendarTarget === 'to') {
      setToDateKey(dk);
      if (fromDateKey && dk < fromDateKey) setFromDateKey(dk);
    } else {
      setSelectedDateKey(dk);
      setSelectedShiftIdForDate(null);
    }
    setCalendarVisible(false);
  };

  const handleOpenCalendar = (target: 'single' | 'from' | 'to' = 'single') => {
    setCalendarTarget(target);
    const seed = target === 'from' ? effectiveFromKey : target === 'to' ? effectiveToKey : activeDateKey;
    if (seed) {
      const [y, m] = seed.split('-').map((n) => parseInt(n, 10));
      if (y && m) setCalMonth({ year: y, month: m - 1 });
    }
    setCalendarVisible(true);
  };

  const shiftCalMonth = (delta: number) => {
    setCalMonth((prev) => {
      const curr = prev || activeCalMonth;
      const d = new Date(Date.UTC(curr.year, curr.month + delta, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() };
    });
  };

  const canGoNextDate = Boolean(activeDateKey && maxSelectableDateKey && activeDateKey < maxSelectableDateKey);
  const dateDisplay =
    dateMode === 'range'
      ? {
          title: `${fmtDateDisplay(effectiveFromKey, todayKey).title} → ${fmtDateDisplay(effectiveToKey, todayKey).title}`,
          tag: 'Range',
        }
      : fmtDateDisplay(activeDateKey, todayKey);
  const totalFloorSales = Math.max(
    1,
    floorBreakdownRows.reduce((s, r) => s + r.revenue, 0)
  );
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
      {/* Single Date vs From-To Range Selector */}
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        {(
          [
            { k: 'single' as const, l: 'Single Date' },
            { k: 'range' as const, l: 'From – To Date' },
          ]
        ).map((m) => {
          const act = dateMode === m.k;
          return (
            <TouchableOpacity
              key={m.k}
              onPress={() => {
                setDateMode(m.k);
                setSelectedShiftIdForDate(null);
              }}
              style={[styles.chip, act && styles.chipActive, { flex: 1, alignItems: 'center' }]}
            >
              <Text style={[styles.chipText, act && styles.chipTextActive]}>{m.l}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {dateMode === 'single' ? (
        <View style={styles.dateBarCard}>
          <TouchableOpacity
            onPress={() => activeDateKey && handleSelectDate(addDaysToDateKey(activeDateKey, -1))}
            style={styles.dateNavBtn}
            accessibilityLabel="Previous date"
          >
            <Ionicons name="chevron-back" size={20} color="#52141C" />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => handleOpenCalendar('single')}
            activeOpacity={0.8}
            style={styles.dateCenterBtn}
          >
            <Ionicons name="calendar-outline" size={18} color="#52141C" />
            <Text style={styles.dateTitle}>{dateDisplay.title}</Text>
            {dateDisplay.tag ? (
              <View style={styles.dateTagPill}>
                <Text style={styles.dateTagText}>{dateDisplay.tag}</Text>
              </View>
            ) : null}
            <Ionicons name="caret-down" size={13} color="#6B7280" />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => canGoNextDate && activeDateKey && handleSelectDate(addDaysToDateKey(activeDateKey, 1))}
            disabled={!canGoNextDate}
            style={[styles.dateNavBtn, !canGoNextDate && { opacity: 0.35 }]}
            accessibilityLabel="Next date"
          >
            <Ionicons name="chevron-forward" size={20} color="#52141C" />
          </TouchableOpacity>
        </View>
      ) : (
        <View style={[styles.dateBarCard, { flexDirection: 'column', alignItems: 'stretch', gap: 8, padding: 10 }]}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity
              onPress={() => handleOpenCalendar('from')}
              style={{ flex: 1, backgroundColor: '#F9FAFB', borderWidth: 1, borderColor: '#D1D5DB', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 }}
            >
              <Text style={{ fontSize: 10, fontWeight: '800', color: '#6B7280' }}>FROM DATE</Text>
              <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#52141C', marginTop: 2 }}>
                {fmtDateDisplay(effectiveFromKey, todayKey).title}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => handleOpenCalendar('to')}
              style={{ flex: 1, backgroundColor: '#F9FAFB', borderWidth: 1, borderColor: '#D1D5DB', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 }}
            >
              <Text style={{ fontSize: 10, fontWeight: '800', color: '#6B7280' }}>TO DATE</Text>
              <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#52141C', marginTop: 2 }}>
                {fmtDateDisplay(effectiveToKey, todayKey).title}
              </Text>
            </TouchableOpacity>
          </View>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {[
              { label: 'Last 7 Days', days: 6 },
              { label: 'Last 15 Days', days: 14 },
              { label: 'Last 30 Days', days: 29 },
            ].map((pr) => (
              <TouchableOpacity
                key={pr.label}
                onPress={() => {
                  const baseEnd = maxSelectableDateKey || todayKey;
                  if (!baseEnd) return;
                  setFromDateKey(addDaysToDateKey(baseEnd, -pr.days));
                  setToDateKey(baseEnd);
                }}
                style={{ flex: 1, backgroundColor: '#FDF8F3', borderWidth: 1, borderColor: '#E2D6C8', borderRadius: 8, paddingVertical: 6, alignItems: 'center' }}
              >
                <Text style={{ fontSize: 11, fontWeight: '800', color: '#52141C' }}>{pr.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      )}

      {/* Only shown if a single date has 2+ shifts (so single-shift dates show data directly with zero extra filters) */}
      {dateMode === 'single' && dateShifts.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.multiShiftRow}>
          {dateShifts.map((sh) => {
            const active = effectiveShiftMode === sh.id;
            return (
              <TouchableOpacity
                key={sh.id}
                onPress={() => setSelectedShiftIdForDate(sh.id)}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                  {sh.status === 'open' ? 'LIVE • ' : ''}
                  {sh.shiftType} ({sh.id.split('-').pop()})
                </Text>
              </TouchableOpacity>
            );
          })}
          <TouchableOpacity
            onPress={() => setSelectedShiftIdForDate('all')}
            style={[styles.chip, effectiveShiftMode === 'all' && styles.chipActive]}
          >
            <Text style={[styles.chipText, effectiveShiftMode === 'all' && styles.chipTextActive]}>
              Combined ({dateShifts.length} Shifts)
            </Text>
          </TouchableOpacity>
        </ScrollView>
      )}

      {dateShifts.length === 0 ? (
        <View style={styles.emptyDateCard}>
          <Ionicons name="calendar-clear-outline" size={34} color="#9CA3AF" />
          <Text style={styles.emptyDateTitle}>Is Date Ki Koi Shift Nahi Mili</Text>
          <Text style={styles.emptyDateSub}>
            {dateDisplay.title} par koi shift record nahi hai. Calendar se koi aur date select karein.
          </Text>
          <View style={styles.emptyDateActions}>
            <TouchableOpacity onPress={() => handleOpenCalendar(dateMode === 'range' ? 'from' : 'single')} style={styles.emptyBtnPrimary}>
              <Ionicons name="calendar-outline" size={15} color="#F3D179" />
              <Text style={styles.emptyBtnPrimaryText}>Select Date</Text>
            </TouchableOpacity>
            {latestShiftDateKey && latestShiftDateKey !== activeDateKey && (
              <TouchableOpacity
                onPress={() => handleSelectDate(latestShiftDateKey)}
                style={styles.emptyBtnSecondary}
              >
                <Text style={styles.emptyBtnSecondaryText}>Latest Shift</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      ) : (
        <>
          {/* Selected Shift Summary Card */}
          {selectedShift ? (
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
                  <Text style={styles.statVal}>
                    {fmtRs(Number(selectedShift.totalSales || 0) + Number(selectedShift.playlandRevenue || 0))}
                  </Text>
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
          ) : (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Ionicons name="layers-outline" size={18} color="#52141C" />
                <Text style={styles.cardTitle}>
                  Combined {dateShifts.length} Shifts ({dateDisplay.title})
                </Text>
              </View>
              {dateShifts.map((sh) => (
                <TouchableOpacity
                  key={sh.id}
                  onPress={() => setSelectedShiftIdForDate(sh.id)}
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
                    <Text style={[styles.statVal, { color: '#0F766E' }]}>
                      {fmtRs(Number(sh.totalSales || 0) + Number(sh.playlandRevenue || 0))}
                    </Text>
                  </View>
                </TouchableOpacity>
              ))}
            </View>
          )}

          {/* Profit & Loss Waterfall */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Ionicons name="stats-chart-outline" size={18} color="#52141C" />
              <Text style={styles.cardTitle}>
                Shift Profit & Loss ({dateDisplay.title})
              </Text>
            </View>
            <View style={styles.pnlRow}>
              <Text style={styles.pnlLabel}>
                Gross Food Sales ({Math.max(0, shiftStats.ordersCount - shiftStats.playlandCount)} bills)
              </Text>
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
          {/* Floor-Wise Sales Breakdown */}
          {floorBreakdownRows.length > 0 && (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Ionicons name="business-outline" size={18} color="#52141C" />
                <Text style={styles.cardTitle}>Floor-Wise &amp; Channel Sales</Text>
              </View>
              {floorBreakdownRows.map((fl) => {
                const pct = Math.round((fl.revenue / totalFloorSales) * 100);
                const barColor =
                  fl.floor === 'Playland'
                    ? '#7C3AED'
                    : fl.floor === 'Takeaway'
                      ? '#D97706'
                      : fl.floor === 'Delivery'
                        ? '#2563EB'
                        : '#0F766E';
                return (
                  <View key={fl.floor} style={styles.barWrap}>
                    <View style={styles.barTop}>
                      <Text style={styles.barLabel}>
                        {fl.floor} ({fl.orders} bills)
                      </Text>
                      <Text style={styles.barVal}>
                        {fmtRs(fl.revenue)} ({pct}%)
                      </Text>
                    </View>
                    <View style={styles.barTrack}>
                      <View
                        style={[
                          styles.barFill,
                          { width: `${Math.min(100, Math.max(0, pct))}%`, backgroundColor: barColor },
                        ]}
                      />
                    </View>
                  </View>
                );
              })}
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

      {/* Monthly Calendar Date Picker Modal */}
      <Modal
        visible={calendarVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setCalendarVisible(false)}
      >
        <View style={styles.calBackdrop}>
          <View style={styles.calModal}>
            <View style={styles.calTopBar}>
              <TouchableOpacity onPress={() => shiftCalMonth(-1)} style={styles.calArrowBtn}>
                <Ionicons name="chevron-back" size={19} color="#F3D179" />
              </TouchableOpacity>
              <Text style={styles.calMonthTitle}>
                {MONTH_NAMES[activeCalMonth.month]} {activeCalMonth.year}
              </Text>
              <TouchableOpacity onPress={() => shiftCalMonth(1)} style={styles.calArrowBtn}>
                <Ionicons name="chevron-forward" size={19} color="#F3D179" />
              </TouchableOpacity>
            </View>

            <View style={styles.calWeekRow}>
              {WEEKDAYS.map((wd) => (
                <Text key={wd} style={styles.calWeekdayTxt}>
                  {wd}
                </Text>
              ))}
            </View>

            <View style={styles.calGrid}>
              {calendarCells.map((cell, idx) => {
                if (!cell) {
                  return <View key={`blank-${idx}`} style={styles.calCell} />;
                }
                const hasShift = shiftsByDate.has(cell.dateKey);
                const hasLive = (shiftsByDate.get(cell.dateKey) || []).some((s) => s.status === 'open');
                const isSelected = cell.dateKey === activeDateKey;
                const isFuture = Boolean(maxSelectableDateKey && cell.dateKey > maxSelectableDateKey);
                return (
                  <TouchableOpacity
                    key={cell.dateKey}
                    disabled={isFuture}
                    onPress={() => handleSelectDate(cell.dateKey)}
                    style={[
                      styles.calCell,
                      hasShift && !isSelected && styles.calCellHasShift,
                      isSelected && styles.calCellSelected,
                      isFuture && { opacity: 0.3 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.calDayTxt,
                        hasShift && !isSelected && { color: '#52141C', fontWeight: '800' },
                        isSelected && { color: '#F3D179', fontWeight: '900' },
                      ]}
                    >
                      {cell.day}
                    </Text>
                    {hasShift && (
                      <View
                        style={[
                          styles.calDot,
                          { backgroundColor: isSelected ? '#F3D179' : hasLive ? '#16A34A' : '#B45309' },
                        ]}
                      />
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.calFooter}>
              <View style={styles.calLegend}>
                <View style={[styles.calDot, { backgroundColor: '#16A34A' }]} />
                <Text style={styles.calLegendTxt}>Live</Text>
                <View style={[styles.calDot, { backgroundColor: '#B45309', marginLeft: 8 }]} />
                <Text style={styles.calLegendTxt}>Shift Recorded</Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {todayKey ? (
                  <TouchableOpacity onPress={() => handleSelectDate(todayKey)} style={styles.calTodayBtn}>
                    <Text style={styles.calTodayBtnTxt}>Today</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity onPress={() => setCalendarVisible(false)} style={styles.calCloseBtn}>
                  <Text style={styles.calCloseBtnTxt}>Close</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  container: { padding: 14, gap: 12, paddingBottom: 28 },
  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  loadingText: { marginTop: 12, fontSize: 14, fontWeight: '700', color: '#52141C' },
  dateBarCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderWidth: 1.5,
    borderColor: '#D4AF37',
  },
  dateNavBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dateCenterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  dateTitle: { fontSize: 15, fontWeight: '900', color: '#24050A' },
  dateTagPill: {
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  dateTagText: { fontSize: 10.5, fontWeight: '800', color: '#92400E' },
  multiShiftRow: { gap: 8, paddingVertical: 2 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  chipActive: { backgroundColor: '#52141C', borderColor: '#52141C' },
  chipText: { fontSize: 12, fontWeight: '700', color: '#374151' },
  chipTextActive: { color: '#F3D179' },
  emptyDateCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 24,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    alignItems: 'center',
    gap: 8,
  },
  emptyDateTitle: { fontSize: 15, fontWeight: '800', color: '#1F2937', marginTop: 4 },
  emptyDateSub: { fontSize: 12.5, color: '#6B7280', textAlign: 'center', lineHeight: 18 },
  emptyDateActions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  emptyBtnPrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#52141C',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
  },
  emptyBtnPrimaryText: { fontSize: 12.5, fontWeight: '800', color: '#F3D179' },
  emptyBtnSecondary: {
    backgroundColor: '#F3F4F6',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
  },
  emptyBtnSecondaryText: { fontSize: 12.5, fontWeight: '800', color: '#374151' },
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
  shiftGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  shiftStat: { width: '48%', backgroundColor: '#F9FAFB', borderRadius: 8, padding: 8 },
  statLbl: { fontSize: 10, fontWeight: '700', color: '#6B7280' },
  statVal: { fontSize: 13, fontWeight: '800', color: '#111827', marginTop: 2 },
  alertRow: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#FEE2E2' },
  alertMsg: { fontSize: 12, fontWeight: '600', color: '#991B1B' },
  alertTime: { fontSize: 10, color: '#6B7280', marginTop: 2 },
  calBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  calModal: {
    width: '100%',
    maxWidth: 370,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#D4AF37',
  },
  calTopBar: {
    backgroundColor: '#52141C',
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  calArrowBtn: { padding: 6, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.1)' },
  calMonthTitle: { fontSize: 15, fontWeight: '900', color: '#FFFFFF' },
  calWeekRow: { flexDirection: 'row', paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 },
  calWeekdayTxt: { flex: 1, textAlign: 'center', fontSize: 11, fontWeight: '800', color: '#6B7280' },
  calGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 10, paddingBottom: 10 },
  calCell: {
    width: '14.2857%',
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  calCellHasShift: { backgroundColor: '#FFFBEB' },
  calCellSelected: { backgroundColor: '#52141C' },
  calDayTxt: { fontSize: 13, fontWeight: '600', color: '#374151' },
  calDot: { width: 5, height: 5, borderRadius: 3, marginTop: 2 },
  calFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
    backgroundColor: '#F9FAFB',
  },
  calLegend: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  calLegendTxt: { fontSize: 10.5, fontWeight: '700', color: '#6B7280' },
  calTodayBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  calTodayBtnTxt: { fontSize: 11.5, fontWeight: '800', color: '#92400E' },
  calCloseBtn: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 8, backgroundColor: '#E5E7EB' },
  calCloseBtnTxt: { fontSize: 11.5, fontWeight: '800', color: '#374151' },
});
