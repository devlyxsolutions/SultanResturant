import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import FullscreenButton from '../../components/FullscreenButton';
import PermissionDeniedScreen from '../../components/PermissionDeniedScreen';
import { useKitchenStore } from '../../store/kitchenStore';
import { useOpsStore } from '../../store/opsStore';
import { useRestaurantStore } from '../../store/restaurantStore';
import { useRolePermissions } from '../../store/roleStore';
import { useShiftStore } from '../../store/shiftStore';
import {
  buildKitchenAnalyticsReport,
  buildKitchenReportPrintHtml,
  downloadHtmlAsPdf,
  printHtmlDocument,
} from '../../utils/shiftReportHelpers';

type PeriodKey = 'active_shift' | 'today' | 'yesterday' | 'week' | 'month' | 'all' | 'shift';
type ReportSectionTab = 'dishes' | 'consumption' | 'handovers' | 'wastage';
type StationFilter = 'all' | 'main' | 'juice';

function startOfDayMs(d: Date): number {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.getTime();
}

export default function KitchenReportsScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isMobile = width < 768;
  const { can } = useRolePermissions();

  // Read-only store subscriptions
  const tickets = useRestaurantStore((s) => s.tickets) || [];
  const cancelledOrderLogs = useRestaurantStore((s) => s.cancelledOrderLogs) || [];
  const inventory = useOpsStore((s) => s.inventory) || [];
  const chillerHandovers = useOpsStore((s) => s.chillerHandovers) || [];
  const damageRecords = useOpsStore((s) => s.damageRecords) || [];
  const kitchenConsumption = useKitchenStore((s) => s.kitchenConsumption) || [];
  const kitchenManualUsage = useKitchenStore((s) => s.kitchenManualUsage) || [];
  const kitchenCash = useKitchenStore((s) => s.kitchenCash) || [];
  const kitchenSessions = useKitchenStore((s) => s.kitchenSessions) || [];
  const shifts = useShiftStore((s) => s.shifts) || [];
  const activeShiftId = useShiftStore((s) => s.activeShiftId);

  const activeShift = useMemo(
    () => shifts.find((s) => s.id === activeShiftId && s.status === 'open') || null,
    [shifts, activeShiftId]
  );

  const [period, setPeriod] = useState<PeriodKey>(activeShift ? 'active_shift' : 'today');
  const [selectedShiftId, setSelectedShiftId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<ReportSectionTab>('dishes');
  const [stationFilter, setStationFilter] = useState<StationFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isSavingPdf, setIsSavingPdf] = useState(false);
  const [pdfToast, setPdfToast] = useState<string | null>(null);

  const timeWindow = useMemo(() => {
    const now = Date.now();
    const todayStart = startOfDayMs(new Date(now));

    if (period === 'shift' && selectedShiftId) {
      const sh = shifts.find((s) => s.id === selectedShiftId);
      if (sh) {
        return {
          label: `Shift ${sh.id} (${sh.shiftType})`,
          startAt: Number(sh.openedAt || 0),
          endAt: Number(sh.closedAt || now),
        };
      }
    }
    if (period === 'active_shift' && activeShift) {
      return {
        label: `Active Shift ${activeShift.id} (${activeShift.shiftType})`,
        startAt: Number(activeShift.openedAt || 0),
        endAt: now,
      };
    }
    if (period === 'yesterday') {
      const yStart = todayStart - 86400000;
      return { label: 'Yesterday', startAt: yStart, endAt: todayStart - 1 };
    }
    if (period === 'week') {
      return { label: 'Last 7 Days', startAt: todayStart - 6 * 86400000, endAt: now };
    }
    if (period === 'month') {
      return { label: 'Last 30 Days', startAt: todayStart - 29 * 86400000, endAt: now };
    }
    if (period === 'all') {
      return { label: 'All Time', startAt: 0, endAt: now };
    }
    return { label: 'Today', startAt: todayStart, endAt: now };
  }, [period, selectedShiftId, shifts, activeShift]);

  const report = useMemo(
    () =>
      buildKitchenAnalyticsReport({
        windowLabel: timeWindow.label,
        startAt: timeWindow.startAt,
        endAt: timeWindow.endAt,
        tickets,
        kitchenConsumption,
        kitchenManualUsage,
        kitchenCash,
        kitchenSessions,
        chillerHandovers,
        damageRecords,
        cancelledOrderLogs,
        inventory,
      }),
    [
      timeWindow,
      tickets,
      kitchenConsumption,
      kitchenManualUsage,
      kitchenCash,
      kitchenSessions,
      chillerHandovers,
      damageRecords,
      cancelledOrderLogs,
      inventory,
    ]
  );

  const filteredDishes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return report.dishes.filter((d) => {
      if (stationFilter !== 'all' && d.station !== stationFilter) return false;
      if (q && !d.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [report.dishes, stationFilter, searchQuery]);

  const filteredIngredients = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return report.ingredients;
    return report.ingredients.filter((ing) => ing.name.toLowerCase().includes(q));
  }, [report.ingredients, searchQuery]);

  const recentShifts = useMemo(() => shifts.slice(0, 12), [shifts]);

  if (!can('canAccessReports') && !can('canAccessKitchenHandover')) {
    return (
      <PermissionDeniedScreen
        moduleName="Kitchen Reports"
        urduModuleName="کچن رپورٹس"
        requiredPermission="Reports or Kitchen Handover Access"
      />
    );
  }

  const handlePrintKitchenReport = () => {
    const html = buildKitchenReportPrintHtml(report);
    const res = printHtmlDocument(html, 'kitchen-report-print-frame');
    if (!res.ok) {
      Alert.alert('Print Kitchen Report', res.message);
    }
  };

  const handleSaveKitchenPdf = async () => {
    if (isSavingPdf) return;
    setIsSavingPdf(true);
    try {
      const html = buildKitchenReportPrintHtml(report);
      const cleanLabel = report.windowLabel.replace(/[^a-zA-Z0-9_-]+/g, '_');
      const fname = `Sultan_Kitchen_Report_${cleanLabel}_${new Date().toISOString().slice(0, 10)}`;
      const res = await downloadHtmlAsPdf(html, fname);
      setPdfToast(res.message);
      setTimeout(() => setPdfToast((prev) => (prev === res.message ? null : prev)), 4500);
    } finally {
      setIsSavingPdf(false);
    }
  };

  return (
    <View style={styles.container}>
      {/* HEADER */}
      <View style={[styles.header, isMobile && styles.headerMobile]}>
        <View style={styles.headerLeft}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/admin/dashboard'))}
            activeOpacity={0.75}
          >
            <Ionicons name="arrow-back" size={20} color="#52171B" />
          </TouchableOpacity>
          <View>
            <Text style={styles.headerTitle}>Kitchen Operations Reports • کچن رپورٹس</Text>
            <Text style={styles.headerSub}>
              Showing: {report.windowLabel} • Main Kitchen & Juice Bar Intelligence
            </Text>
          </View>
        </View>

        <View style={styles.headerRight}>
          <TouchableOpacity
            style={[styles.printBtn, { backgroundColor: '#10B981', opacity: isSavingPdf ? 0.65 : 1 }]}
            onPress={() => void handleSaveKitchenPdf()}
            disabled={isSavingPdf}
            activeOpacity={0.85}
          >
            <Ionicons name="download" size={16} color="#FFFFFF" />
            <Text style={[styles.printBtnText, { color: '#FFFFFF' }]}>
              {isSavingPdf ? 'Saving PDF...' : 'Save PDF'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.printBtn}
            onPress={handlePrintKitchenReport}
            activeOpacity={0.85}
          >
            <Ionicons name="print" size={16} color="#24050A" />
            <Text style={styles.printBtnText}>Print A4</Text>
          </TouchableOpacity>
          <FullscreenButton />
        </View>
      </View>

      {pdfToast && (
        <View
          style={{
            backgroundColor: '#ECFDF5',
            borderBottomWidth: 1,
            borderBottomColor: '#A7F3D0',
            paddingHorizontal: 18,
            paddingVertical: 8,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Ionicons name="checkmark-circle" size={16} color="#059669" />
          <Text style={{ color: '#065F46', fontSize: 12, fontWeight: '800', flex: 1 }}>
            {pdfToast}
          </Text>
        </View>
      )}

      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.content}>
        {/* PERIOD FILTER CHIPS */}
        <View style={styles.filterCard}>
          <Text style={styles.filterLabel}>Report Window • رپورٹ کا دورانیہ</Text>
          <View style={styles.chipsRow}>
            {(
              [
                ...(activeShift ? [{ key: 'active_shift' as const, label: `Live Shift (${activeShift.shiftType})` }] : []),
                { key: 'today' as const, label: 'Today' },
                { key: 'yesterday' as const, label: 'Yesterday' },
                { key: 'week' as const, label: 'Last 7 Days' },
                { key: 'month' as const, label: 'Last 30 Days' },
                { key: 'all' as const, label: 'All Time' },
              ] as const
            ).map((opt) => {
              const active = period === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  onPress={() => {
                    setPeriod(opt.key);
                    setSelectedShiftId('');
                  }}
                  style={[styles.periodChip, active && styles.periodChipActive]}
                >
                  <Text style={[styles.periodChipText, active && styles.periodChipTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* SPECIFIC SHIFT PICKER */}
          {recentShifts.length > 0 && (
            <View style={{ marginTop: 8, gap: 5 }}>
              <Text style={styles.shiftPickerLabel}>Or filter by specific Shift:</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {recentShifts.map((sh) => {
                  const active = period === 'shift' && selectedShiftId === sh.id;
                  return (
                    <TouchableOpacity
                      key={sh.id}
                      onPress={() => {
                        setSelectedShiftId(sh.id);
                        setPeriod('shift');
                      }}
                      style={[styles.shiftChip, active && styles.shiftChipActive]}
                    >
                      <Text style={[styles.shiftChipText, active && styles.shiftChipTextActive]}>
                        {sh.id} • {sh.cashierName} ({sh.status === 'open' ? 'LIVE' : sh.shiftType})
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          )}
        </View>

        {/* 8 SUMMARY KPI CARDS */}
        <View style={styles.kpiGrid}>
          {[
            {
              title: 'Total KOTs Sent',
              val: String(report.totalKots),
              sub: `Main: ${report.mainKots} • Juice: ${report.juiceKots} • Add-On: ${report.addOnKots}`,
              color: '#52171B',
              bg: '#FDF2F4',
              border: '#FBCFE8',
            },
            {
              title: 'Items Prepared',
              val: String(report.totalItemsPrepared),
              sub: `Main: ${report.mainItemsPrepared} • Juice: ${report.juiceItemsPrepared}`,
              color: '#047857',
              bg: '#ECFDF5',
              border: '#A7F3D0',
            },
            {
              title: 'Avg Prep Time',
              val: `${report.avgPrepMins} min`,
              sub: `${report.prepSampleCount} completed ticket(s)`,
              color: '#1D4ED8',
              bg: '#EFF6FF',
              border: '#BFDBFE',
            },
            {
              title: 'BOM Food Cost',
              val: `Rs. ${report.theoreticalFoodCost.toLocaleString()}`,
              sub: `${report.consumptionEntriesCount} recipe log(s)`,
              color: '#7C3AED',
              bg: '#F5F3FF',
              border: '#DDD6FE',
            },
            {
              title: 'Kitchen Cash Spent',
              val: `Rs. ${report.kitchenCashSpent.toLocaleString()}`,
              sub: `${report.kitchenCashEntries.length} cash entry(s)`,
              color: '#0F172A',
              bg: '#F8FAFC',
              border: '#CBD5E1',
            },
            {
              title: 'Manual Usage / Waste',
              val: String(report.manualUsageCount),
              sub: `Spoilage/Spill: ${report.spoilageSpillCount} • Recook: ${report.recookCount}`,
              color: '#B45309',
              bg: '#FFFBEB',
              border: '#FDE68A',
            },
            {
              title: 'Damage / Wastage Loss',
              val: `Rs. ${report.totalDamageLoss.toLocaleString()}`,
              sub: `${report.damages.length} recorded incident(s)`,
              color: '#DC2626',
              bg: '#FEF2F2',
              border: '#FECACA',
            },
            {
              title: 'Cancelled KOT Value',
              val: `Rs. ${report.cancelledAmount.toLocaleString()}`,
              sub: `${report.cancelledLogs.length} unpaid cancel(s) • ${report.cancelKots} minus KOT`,
              color: '#991B1B',
              bg: '#FFF1F2',
              border: '#FECDD3',
            },
          ].map((k) => (
            <View
              key={k.title}
              style={[
                styles.kpiCard,
                {
                  minWidth: isMobile ? '46%' : 215,
                  backgroundColor: k.bg,
                  borderColor: k.border,
                },
              ]}
            >
              <Text style={styles.kpiTitle}>{k.title}</Text>
              <Text style={[styles.kpiVal, { color: k.color }]}>{k.val}</Text>
              <Text style={styles.kpiSub}>{k.sub}</Text>
            </View>
          ))}
        </View>

        {/* SECTION TABS */}
        <View style={styles.sectionTabs}>
          {(
            [
              { key: 'dishes', label: `Dish Production (${report.dishes.length})`, icon: 'restaurant-outline' },
              { key: 'consumption', label: `Raw Material & Usage (${report.ingredients.length})`, icon: 'cube-outline' },
              {
                key: 'handovers',
                label: `Handovers & Cash (${report.sessions.length + report.chillerHandovers.length})`,
                icon: 'clipboard-outline',
              },
              {
                key: 'wastage',
                label: `Wastage & Cancels (${report.damages.length + report.cancelledLogs.length})`,
                icon: 'alert-circle-outline',
              },
            ] as const
          ).map((t) => {
            const active = activeTab === t.key;
            return (
              <TouchableOpacity
                key={t.key}
                onPress={() => setActiveTab(t.key)}
                style={[styles.sectionTabBtn, active && styles.sectionTabBtnActive]}
              >
                <Ionicons name={t.icon} size={15} color={active ? '#52171B' : '#64748B'} />
                <Text style={[styles.sectionTabText, active && styles.sectionTabTextActive]}>
                  {t.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* TAB 1: DISH PRODUCTION */}
        {activeTab === 'dishes' && (
          <View style={styles.panelCard}>
            <View style={styles.panelToolbar}>
              <View style={styles.stationChips}>
                {(
                  [
                    { key: 'all', label: `All (${report.dishes.length})` },
                    { key: 'main', label: `Main Kitchen (${report.dishes.filter((d) => d.station === 'main').length})` },
                    { key: 'juice', label: `Juice Bar (${report.dishes.filter((d) => d.station === 'juice').length})` },
                  ] as const
                ).map((st) => {
                  const active = stationFilter === st.key;
                  return (
                    <TouchableOpacity
                      key={st.key}
                      onPress={() => setStationFilter(st.key)}
                      style={[styles.stationChip, active && styles.stationChipActive]}
                    >
                      <Text style={[styles.stationChipText, active && styles.stationChipTextActive]}>
                        {st.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View style={styles.searchWrap}>
                <Ionicons name="search" size={15} color="#64748B" />
                <TextInput
                  style={styles.searchInput}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder="Search dish name..."
                  placeholderTextColor="#94A3B8"
                />
                {searchQuery.length > 0 && (
                  <TouchableOpacity onPress={() => setSearchQuery('')}>
                    <Ionicons name="close-circle" size={15} color="#94A3B8" />
                  </TouchableOpacity>
                )}
              </View>
            </View>

            {filteredDishes.length === 0 ? (
              <Text style={styles.emptyText}>No kitchen dish production records in this window.</Text>
            ) : (
              <View style={{ gap: 8 }}>
                {filteredDishes.map((d, idx) => {
                  const maxQty = filteredDishes[0]?.qty || 1;
                  const pct = Math.max(6, Math.min(100, Math.round((d.qty / maxQty) * 100)));
                  const isJuice = d.station === 'juice';
                  return (
                    <View key={`${d.station}_${d.name}_${idx}`} style={styles.rowCard}>
                      <View style={styles.rowTop}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, flexWrap: 'wrap' }}>
                          <Text style={styles.rowRank}>#{idx + 1}</Text>
                          <Text style={styles.rowTitle}>{d.name}</Text>
                          <View
                            style={[
                              styles.stationBadge,
                              { backgroundColor: isJuice ? '#DBEAFE' : '#FEF3C7' },
                            ]}
                          >
                            <Text
                              style={[
                                styles.stationBadgeText,
                                { color: isJuice ? '#1E40AF' : '#92400E' },
                              ]}
                            >
                              {isJuice ? 'JUICE BAR' : 'MAIN KITCHEN'}
                            </Text>
                          </View>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                          <Text style={styles.rowMeta}>{d.kotCount} KOT</Text>
                          <Text style={styles.rowQty}>{d.qty} qty</Text>
                          <Text style={styles.rowAmount}>Rs. {Math.round(d.revenue).toLocaleString()}</Text>
                        </View>
                      </View>
                      <View style={styles.barTrack}>
                        <View
                          style={[
                            styles.barFill,
                            {
                              width: `${pct}%`,
                              backgroundColor: isJuice ? '#2563EB' : '#D5A943',
                            },
                          ]}
                        />
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        )}

        {/* TAB 2: RAW MATERIAL CONSUMPTION & MANUAL USAGE */}
        {activeTab === 'consumption' && (
          <View style={{ gap: 14 }}>
            <View style={styles.panelCard}>
              <View style={styles.panelToolbar}>
                <Text style={styles.panelTitle}>
                  Raw Material Consumption (Recipe BOM + Manual Adjustments)
                </Text>
                <View style={styles.searchWrap}>
                  <Ionicons name="search" size={15} color="#64748B" />
                  <TextInput
                    style={styles.searchInput}
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder="Search ingredient..."
                    placeholderTextColor="#94A3B8"
                  />
                </View>
              </View>

              {filteredIngredients.length === 0 ? (
                <Text style={styles.emptyText}>No raw material consumption logged in this window.</Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {filteredIngredients.map((ing) => (
                    <View key={ing.itemId} style={styles.rowCard}>
                      <View style={styles.rowTop}>
                        <Text style={styles.rowTitle}>{ing.name}</Text>
                        <Text style={styles.rowAmount}>Rs. {Math.round(ing.estCost).toLocaleString()}</Text>
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 4 }}>
                        <Text style={styles.rowMeta}>
                          Recipe BOM: <Text style={{ fontWeight: '800', color: '#0F172A' }}>{ing.recipeQty.toFixed(2)} {ing.unit}</Text>
                        </Text>
                        <Text style={styles.rowMeta}>
                          Manual Adj:{' '}
                          <Text style={{ fontWeight: '800', color: ing.manualDelta > 0 ? '#DC2626' : '#047857' }}>
                            {ing.manualDelta >= 0 ? '+' : ''}
                            {ing.manualDelta.toFixed(2)} {ing.unit}
                          </Text>
                        </Text>
                        <Text style={styles.rowMeta}>
                          Net Used: <Text style={{ fontWeight: '900', color: '#52171B' }}>{ing.netQty.toFixed(2)} {ing.unit}</Text>
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </View>

            <View style={styles.panelCard}>
              <Text style={styles.panelTitle}>
                Manual Kitchen Usage Log ({report.manualEntries.length})
              </Text>
              {report.manualEntries.length === 0 ? (
                <Text style={styles.emptyText}>No manual usage / spoilage entries in this period.</Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {report.manualEntries.map((m) => (
                    <View key={m.id} style={styles.rowCard}>
                      <View style={styles.rowTop}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Text style={styles.rowTitle}>{m.itemName}</Text>
                          <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                            <Text style={{ fontSize: 10, fontWeight: '900', color: '#92400E', textTransform: 'uppercase' }}>
                              {m.reason}
                            </Text>
                          </View>
                        </View>
                        <Text style={{ fontSize: 13, fontWeight: '900', color: m.delta >= 0 ? '#DC2626' : '#059669' }}>
                          {m.delta >= 0 ? '+' : ''}
                          {m.delta}
                        </Text>
                      </View>
                      <Text style={styles.rowMeta}>
                        {new Date(m.at).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        {m.by ? ` • By ${m.by}` : ''}
                        {m.dish ? ` • Dish: ${m.dish}` : ''}
                        {m.note ? ` • ${m.note}` : ''}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          </View>
        )}

        {/* TAB 3: HANDOVERS, CHILLER & KITCHEN CASH */}
        {activeTab === 'handovers' && (
          <View style={{ gap: 14 }}>
            <View style={styles.panelCard}>
              <Text style={styles.panelTitle}>
                Kitchen Handover Sessions ({report.sessions.length})
              </Text>
              {report.sessions.length === 0 ? (
                <Text style={styles.emptyText}>No kitchen handover sessions in this period.</Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {report.sessions.map((sess) => (
                    <View key={sess.id} style={styles.rowCard}>
                      <View style={styles.rowTop}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Text style={styles.rowTitle}>
                            {sess.headChef} • {sess.dayLabel}
                          </Text>
                          <View style={{ backgroundColor: '#F1F5F9', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                            <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#334155', textTransform: 'uppercase' }}>
                              {sess.station || 'all'} • {sess.status}
                            </Text>
                          </View>
                        </View>
                        <Text style={styles.rowAmount}>
                          Cash Issued: Rs. {Math.round(sess.cashHandedOver || 0).toLocaleString()}
                        </Text>
                      </View>
                      <Text style={styles.rowMeta}>
                        {sess.lines.length} stock item(s)
                        {typeof sess.cashReturned === 'number'
                          ? ` • Returned: Rs. ${Math.round(sess.cashReturned).toLocaleString()}`
                          : ''}
                        {sess.summary
                          ? ` • Issued Value: Rs. ${Math.round(sess.summary.issuedValue).toLocaleString()} • Used: Rs. ${Math.round(sess.summary.usedValue).toLocaleString()}`
                          : ''}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>

            <View style={styles.panelCard}>
              <Text style={styles.panelTitle}>
                Chiller & Floor Stock Handovers ({report.chillerHandovers.length})
              </Text>
              {report.chillerHandovers.length === 0 ? (
                <Text style={styles.emptyText}>No chiller handovers recorded in this period.</Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {report.chillerHandovers.map((ch) => (
                    <View key={ch.id} style={styles.rowCard}>
                      <View style={styles.rowTop}>
                        <Text style={styles.rowTitle}>
                          {ch.itemName} ({ch.qty} {ch.unit})
                        </Text>
                        <Text style={[styles.rowMeta, { fontWeight: '800', color: '#047857' }]}>
                          {ch.status.toUpperCase()}
                        </Text>
                      </View>
                      <Text style={styles.rowMeta}>
                        {ch.fromLocation} → {ch.toFloor} ({ch.toChiller}) • Handed: {ch.handedOverBy} • Received: {ch.receivedByFloorManager}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>

            <View style={styles.panelCard}>
              <Text style={styles.panelTitle}>
                Kitchen Cash Ledger ({report.kitchenCashEntries.length} • Rs. {report.kitchenCashSpent.toLocaleString()})
              </Text>
              {report.kitchenCashEntries.length === 0 ? (
                <Text style={styles.emptyText}>No kitchen cash purchases in this period.</Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {report.kitchenCashEntries.map((kc) => (
                    <View key={kc.id} style={styles.rowCard}>
                      <View style={styles.rowTop}>
                        <Text style={styles.rowTitle}>
                          {kc.itemName ? `${kc.itemName}${kc.qty ? ` (${kc.qty})` : ''}` : kc.note || 'Kitchen Purchase'}
                        </Text>
                        <Text style={[styles.rowAmount, { color: '#DC2626' }]}>
                          Rs. {Math.round(kc.amount).toLocaleString()}
                        </Text>
                      </View>
                      <Text style={styles.rowMeta}>
                        {new Date(kc.at).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        {kc.by ? ` • By ${kc.by}` : ''}
                        {kc.note ? ` • ${kc.note}` : ''}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          </View>
        )}

        {/* TAB 4: WASTAGE, DAMAGES & CANCELLED KOTS */}
        {activeTab === 'wastage' && (
          <View style={{ gap: 14 }}>
            <View style={styles.panelCard}>
              <Text style={[styles.panelTitle, { color: '#991B1B' }]}>
                Damage & Wastage Records ({report.damages.length} • Rs. {report.totalDamageLoss.toLocaleString()})
              </Text>
              {report.damages.length === 0 ? (
                <Text style={styles.emptyText}>Zero damage or wastage incidents recorded in this window.</Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {report.damages.map((dm) => (
                    <View key={dm.id} style={[styles.rowCard, { borderColor: '#FECACA', backgroundColor: '#FEF2F2' }]}>
                      <View style={styles.rowTop}>
                        <Text style={[styles.rowTitle, { color: '#991B1B' }]}>
                          {dm.incidentCode ? `[${dm.incidentCode}] ` : ''}{dm.itemName} (x{dm.quantity})
                        </Text>
                        <Text style={[styles.rowAmount, { color: '#DC2626' }]}>
                          Rs. {Math.round(dm.netLoss ?? dm.totalLoss ?? 0).toLocaleString()}
                        </Text>
                      </View>
                      <Text style={[styles.rowMeta, { color: '#7F1D1D' }]}>
                        {dm.category} • {dm.location} • Reported by {dm.reportedBy}
                        {dm.reason ? ` • ${dm.reason}` : ''}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>

            <View style={styles.panelCard}>
              <Text style={[styles.panelTitle, { color: '#991B1B' }]}>
                Cancelled Orders / Unpaid Releases Audit ({report.cancelledLogs.length} • Rs. {report.cancelledAmount.toLocaleString()})
              </Text>
              {report.cancelledLogs.length === 0 ? (
                <Text style={styles.emptyText}>Zero unpaid order cancellations in this window.</Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {report.cancelledLogs.map((c) => (
                    <View key={c.id} style={[styles.rowCard, { borderColor: '#FECDD3', backgroundColor: '#FFF1F2' }]}>
                      <View style={styles.rowTop}>
                        <Text style={[styles.rowTitle, { color: '#991B1B' }]}>
                          {c.tableName || c.ticketId} • By {c.cancelledBy}
                        </Text>
                        <Text style={[styles.rowAmount, { color: '#DC2626' }]}>
                          Rs. {Math.round(c.totalAmount).toLocaleString()}
                        </Text>
                      </View>
                      <Text style={[styles.rowMeta, { color: '#7F1D1D' }]}>
                        {new Date(c.cancelledAt).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        {c.reason ? ` • Reason: ${c.reason}` : ''} • {c.totalQty} item(s)
                      </Text>
                      {Array.isArray(c.items) && c.items.length > 0 && (
                        <Text style={{ fontSize: 11, color: '#881337', marginTop: 2 }}>
                          Items: {c.items.map((it) => `${it.qty}x ${it.name}`).join(', ')}
                        </Text>
                      )}
                    </View>
                  ))}
                </View>
              )}
            </View>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F4F6F9' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    gap: 12,
  },
  headerMobile: { flexDirection: 'column', alignItems: 'stretch' },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 9,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 16.5, fontWeight: '900', color: '#0F172A' },
  headerSub: { fontSize: 11.5, color: '#64748B', marginTop: 2 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  printBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#D5A943',
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 9,
  },
  printBtnText: { fontSize: 12, fontWeight: '900', color: '#24050A' },
  content: { padding: 16, gap: 14, maxWidth: 1220, width: '100%', alignSelf: 'center', paddingBottom: 40 },
  filterCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 14,
    gap: 8,
  },
  filterLabel: { fontSize: 12, fontWeight: '800', color: '#334155' },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  periodChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  periodChipActive: { backgroundColor: '#52171B', borderColor: '#52171B' },
  periodChipText: { fontSize: 12, fontWeight: '800', color: '#475569' },
  periodChipTextActive: { color: '#F3D179' },
  shiftPickerLabel: { fontSize: 11, fontWeight: '700', color: '#64748B' },
  shiftChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  shiftChipActive: { backgroundColor: '#FEF3C7', borderColor: '#D97706' },
  shiftChipText: { fontSize: 11.5, fontWeight: '700', color: '#475569' },
  shiftChipTextActive: { color: '#92400E', fontWeight: '900' },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCard: { flexGrow: 1, borderRadius: 12, borderWidth: 1, padding: 12 },
  kpiTitle: { fontSize: 10.5, fontWeight: '800', color: '#64748B', textTransform: 'uppercase' },
  kpiVal: { fontSize: 18, fontWeight: '900', marginTop: 3 },
  kpiSub: { fontSize: 10.5, color: '#64748B', marginTop: 2 },
  sectionTabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 4,
    gap: 4,
  },
  sectionTabBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 9,
  },
  sectionTabBtnActive: { backgroundColor: '#FDF2F4', borderWidth: 1, borderColor: '#FBCFE8' },
  sectionTabText: { fontSize: 12, fontWeight: '700', color: '#64748B' },
  sectionTabTextActive: { color: '#52171B', fontWeight: '900' },
  panelCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 15,
    gap: 12,
  },
  panelTitle: { fontSize: 14, fontWeight: '900', color: '#0F172A' },
  panelToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
  },
  stationChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  stationChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  stationChipActive: { backgroundColor: '#52171B', borderColor: '#52171B' },
  stationChipText: { fontSize: 11.5, fontWeight: '800', color: '#475569' },
  stationChipTextActive: { color: '#FFFFFF' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 10,
    backgroundColor: '#F8FAFC',
    minWidth: 210,
  },
  searchInput: { flex: 1, paddingVertical: 7, fontSize: 12.5, color: '#0F172A' },
  emptyText: { textAlign: 'center', color: '#64748B', fontSize: 12.5, paddingVertical: 18 },
  rowCard: {
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    padding: 11,
    backgroundColor: '#F8FAFC',
    gap: 4,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  rowRank: { fontSize: 12, fontWeight: '900', color: '#64748B' },
  rowTitle: { fontSize: 13.5, fontWeight: '900', color: '#0F172A' },
  rowMeta: { fontSize: 11.5, color: '#475569' },
  rowQty: { fontSize: 12.5, fontWeight: '900', color: '#0F172A' },
  rowAmount: { fontSize: 13.5, fontWeight: '900', color: '#52171B' },
  stationBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  stationBadgeText: { fontSize: 10, fontWeight: '900' },
  barTrack: { height: 5, borderRadius: 4, backgroundColor: '#E2E8F0', overflow: 'hidden', marginTop: 3 },
  barFill: { height: '100%', borderRadius: 4 },
});
