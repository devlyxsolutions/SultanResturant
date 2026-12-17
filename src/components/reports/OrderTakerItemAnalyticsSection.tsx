import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { Floor, Invoice, Table } from '../../store/restaurantStore';
import {
  buildFloorColdDrinksSummary,
  buildOrderTakerColdDrinksSummary,
  buildOrderTakerFullAnalytics,
  ItemOrderStat,
  openPrintableHtmlReport,
  OrderTakerFilterMode,
  printSingleItemDrilldownReport,
} from '../../utils/itemAnalytics';
import { ItemDrilldownModal } from '../ItemSalesAndDrinksPanel';
import RoyalDropdown, { DropdownOption } from '../RoyalDropdown';

interface OrderTakerItemAnalyticsSectionProps {
  invoices: Invoice[];
  tables: Table[];
  floors?: Floor[];
  scopeLabel: string;
  canViewRevenue?: boolean;
}

const C = {
  burgundy: '#52171B',
  burgundyDark: '#3A0E12',
  gold: '#D5A943',
  goldLight: '#FEF9EC',
  goldBorder: '#F3DFAA',
  surface: '#FFFFFF',
  canvas: '#F8FAFC',
  border: '#E2E8F0',
  ink: '#0F172A',
  sub: '#475569',
  muted: '#64748B',
  emerald: '#059669',
  emeraldBg: '#ECFDF5',
  blue: '#1D4ED8',
  blueBg: '#EFF6FF',
  rose: '#BE123C',
  roseBg: '#FFF1F2',
};

export const OrderTakerItemAnalyticsSection: React.FC<OrderTakerItemAnalyticsSectionProps> = ({
  invoices,
  tables,
  floors,
  scopeLabel,
  canViewRevenue = true,
}) => {
  const [filterMode, setFilterMode] = useState<OrderTakerFilterMode>('order_takers_only');
  const [selectedOtKey, setSelectedOtKey] = useState<string>('');
  const [selectedFloor, setSelectedFloor] = useState<string>('');
  const [tableQuery, setTableQuery] = useState<string>('');
  const [itemQuery, setItemQuery] = useState<string>('');
  const [selectedReportItemKey, setSelectedReportItemKey] = useState<string>('');
  const [modalItem, setModalItem] = useState<ItemOrderStat | null>(null);
  const [drinksTab, setDrinksTab] = useState<'ordertaker' | 'floor'>('ordertaker');
  const [showAllMatrixRows, setShowAllMatrixRows] = useState<boolean>(false);

  const matrix = useMemo(
    () => buildOrderTakerFullAnalytics(invoices, tables, filterMode, selectedFloor, tableQuery),
    [invoices, tables, filterMode, selectedFloor, tableQuery]
  );

  const otDrinks = useMemo(
    () => buildOrderTakerColdDrinksSummary(invoices, tables, filterMode),
    [invoices, tables, filterMode]
  );

  const floorDrinks = useMemo(
    () => buildFloorColdDrinksSummary(invoices, tables, floors),
    [invoices, tables, floors]
  );

  const itemDropdownOptions = useMemo<DropdownOption<string>[]>(() => {
    const opts: DropdownOption<string>[] = [
      {
        label: 'Select any item to generate its Order Taker Punch Report...',
        value: '',
        icon: 'restaurant-outline',
        sublabel: `${matrix.items.length} ordered dishes available in ${scopeLabel}`,
      },
    ];
    for (const it of matrix.items) {
      opts.push({
        label: it.name,
        value: it.key,
        icon: 'flame-outline',
        badge: `${it.qty}×`,
        sublabel: `${it.byOrderTaker.length} staff • ${it.ordersCount} bills${canViewRevenue ? ` • Rs. ${it.revenue.toLocaleString()}` : ''}`,
      });
    }
    return opts;
  }, [matrix.items, scopeLabel, canViewRevenue]);

  const activeSingleItem = useMemo(
    () =>
      selectedReportItemKey
        ? matrix.items.find((it) => it.key === selectedReportItemKey) || null
        : null,
    [matrix.items, selectedReportItemKey]
  );

  const normItemQuery = itemQuery.trim().toLowerCase();

  const filteredRows = useMemo(() => {
    return matrix.rows.filter((r) => {
      if (selectedOtKey && r.orderTakerKey !== selectedOtKey) return false;
      if (normItemQuery && !r.itemName.toLowerCase().includes(normItemQuery)) return false;
      return true;
    });
  }, [matrix.rows, selectedOtKey, normItemQuery]);

  const filteredTotals = useMemo(
    () =>
      filteredRows.reduce(
        (acc, r) => ({
          qty: acc.qty + r.qty,
          orders: acc.orders + r.ordersCount,
          revenue: acc.revenue + r.revenue,
        }),
        { qty: 0, orders: 0, revenue: 0 }
      ),
    [filteredRows]
  );

  const visibleMatrixRows = showAllMatrixRows ? filteredRows : filteredRows.slice(0, 60);

  const hasActiveFilters = Boolean(
    selectedOtKey || selectedFloor || tableQuery.trim() || itemQuery.trim() || selectedReportItemKey
  );

  const resetAllFilters = () => {
    setSelectedOtKey('');
    setSelectedFloor('');
    setTableQuery('');
    setItemQuery('');
    setSelectedReportItemKey('');
  };

  const handlePrintFilteredMatrix = () => {
    const selectedOtObj = matrix.orderTakers.find((o) => o.key === selectedOtKey);
    const filterDesc = [
      filterMode === 'order_takers_only' ? 'Order Takers Only' : 'All Staff (Incl. Counter)',
      selectedOtObj ? `Order Taker: ${selectedOtObj.name}` : 'All Order Takers',
      selectedFloor ? `Floor: ${selectedFloor}` : 'All Floors',
      tableQuery.trim() ? `Table: ${tableQuery.trim()}` : '',
      itemQuery.trim() ? `Item Search: "${itemQuery.trim()}"` : '',
    ]
      .filter(Boolean)
      .join(' • ');

    const rowsHtml = filteredRows
      .map((r, i) => {
        const flStr = Object.entries(r.floors)
          .sort((a, b) => b[1] - a[1])
          .map(([fl, q]) => `<span class="tag">${fl}: ${q}</span>`)
          .join('');
        const tbStr = Object.entries(r.tables)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([tb, q]) => `<span class="tag">${tb}: ${q}×</span>`)
          .join('');
        return `<tr>
          <td>${i + 1}</td>
          <td><strong>${r.orderTakerName}</strong> <span style="color:#64748B;font-size:10px">(${r.roleBadge})</span></td>
          <td><strong>${r.itemName}</strong></td>
          <td class="num">${r.qty}</td>
          <td class="num">${r.ordersCount}</td>
          <td>${flStr}</td>
          <td>${tbStr}</td>
          <td class="num">${canViewRevenue ? `Rs. ${r.revenue.toLocaleString()}` : '••••'}</td>
        </tr>`;
      })
      .join('');

    const html = `
      <div class="hdr">
        <div>
          <div class="brand">SULTAN RESTAURANT — ORDER TAKER, ITEM, FLOOR & TABLE REPORT</div>
          <div class="sub">${scopeLabel} • ${filterDesc}</div>
        </div>
        <div class="meta">Printed: ${new Date().toLocaleString()}</div>
      </div>
      <div class="kpis">
        <div class="kpi"><div class="kpi-lbl">Matching Rows</div><div class="kpi-val">${filteredRows.length}</div></div>
        <div class="kpi"><div class="kpi-lbl">Total Items Ordered</div><div class="kpi-val">${filteredTotals.qty}×</div></div>
        <div class="kpi"><div class="kpi-lbl">Total Item Revenue</div><div class="kpi-val">${canViewRevenue ? `Rs. ${filteredTotals.revenue.toLocaleString()}` : '••••'}</div></div>
      </div>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Order Taker</th>
            <th>Item / Dish</th>
            <th class="num">Qty</th>
            <th class="num">Bills</th>
            <th>Floor-Wise</th>
            <th>Table-Wise</th>
            <th class="num">Revenue</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || '<tr><td colspan="8">No matching records.</td></tr>'}
          <tr class="tot">
            <td colspan="3">GRAND TOTAL</td>
            <td class="num">${filteredTotals.qty}</td>
            <td class="num">${filteredTotals.orders}</td>
            <td colspan="2"></td>
            <td class="num">${canViewRevenue ? `Rs. ${filteredTotals.revenue.toLocaleString()}` : '••••'}</td>
          </tr>
        </tbody>
      </table>
    `;
    void openPrintableHtmlReport(`Order Taker Item Report - ${scopeLabel}`, html);
  };

  return (
    <View style={styles.container}>
      {/* ==================== 1. DEDICATED SINGLE-ITEM REPORT GENERATOR ==================== */}
      <View style={[styles.card, { borderColor: C.goldBorder, backgroundColor: '#FFFDF8' }]}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <View style={styles.titleRow}>
              <View style={[styles.iconBox, { backgroundColor: C.goldLight }]}>
                <Ionicons name="analytics" size={17} color={C.burgundy} />
              </View>
              <Text style={styles.cardTitle}>
                Single Item Order Taker Punch Report Generator
              </Text>
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{scopeLabel}</Text>
              </View>
            </View>
            <Text style={styles.cardSub}>
              Koi bhi ek item select karein — foran report aa jayegi ke yeh item kis-kis Order Taker ne kitni dafa aur kis Floor/Table par punch kiya
            </Text>
          </View>

          <View style={styles.toggleWrap}>
            <TouchableOpacity
              style={[
                styles.togglePill,
                filterMode === 'order_takers_only' && styles.togglePillActive,
              ]}
              onPress={() => setFilterMode('order_takers_only')}
            >
              <Text
                style={[
                  styles.toggleText,
                  filterMode === 'order_takers_only' && styles.toggleTextActive,
                ]}
              >
                Order Takers Only
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.togglePill, filterMode === 'all' && styles.togglePillActive]}
              onPress={() => setFilterMode('all')}
            >
              <Text style={[styles.toggleText, filterMode === 'all' && styles.toggleTextActive]}>
                All Staff (Incl. Counter)
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <View style={{ flex: 1, minWidth: 260 }}>
            <RoyalDropdown
              value={selectedReportItemKey}
              options={itemDropdownOptions}
              onSelect={(val) => setSelectedReportItemKey(String(val || ''))}
              placeholder="Select any dish / item to view Order Taker report..."
              searchable
              searchPlaceholder="Type dish name (e.g. Zinger, Chicken Mandi, Karahi, Water)..."
              icon="restaurant-outline"
            />
          </View>

          {activeSingleItem && (
            <>
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={() =>
                  printSingleItemDrilldownReport(
                    activeSingleItem,
                    scopeLabel,
                    filterMode,
                    canViewRevenue
                  )
                }
                activeOpacity={0.8}
              >
                <Ionicons name="print-outline" size={15} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>Print / Save Item PDF</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.outlineBtn}
                onPress={() => setSelectedReportItemKey('')}
                activeOpacity={0.8}
              >
                <Ionicons name="close-circle-outline" size={15} color={C.burgundy} />
                <Text style={styles.outlineBtnText}>Close Item</Text>
              </TouchableOpacity>
            </>
          )}
        </View>

        {/* Inline Generated Single-Item Report */}
        {activeSingleItem && (
          <View style={styles.generatedBox}>
            <View style={styles.kpiRow}>
              <View style={[styles.kpiCard, { backgroundColor: C.goldLight, borderColor: C.goldBorder }]}>
                <Text style={[styles.kpiLabel, { color: C.burgundy }]}>SELECTED ITEM</Text>
                <Text style={[styles.kpiValue, { fontSize: 15, color: C.burgundyDark }]} numberOfLines={2}>
                  {activeSingleItem.name}
                </Text>
              </View>
              <View style={[styles.kpiCard, { backgroundColor: C.blueBg, borderColor: '#BFDBFE' }]}>
                <Text style={[styles.kpiLabel, { color: C.blue }]}>TOTAL PUNCHED QTY</Text>
                <Text style={[styles.kpiValue, { color: '#1E3A8A' }]}>{activeSingleItem.qty}×</Text>
                <Text style={styles.kpiSub}>{activeSingleItem.ordersCount} paid bills</Text>
              </View>
              <View style={[styles.kpiCard, { backgroundColor: '#F5F3FF', borderColor: '#DDD6FE' }]}>
                <Text style={[styles.kpiLabel, { color: '#5B21B6' }]}>ORDER TAKERS</Text>
                <Text style={[styles.kpiValue, { color: '#4C1D95' }]}>
                  {activeSingleItem.byOrderTaker.length}
                </Text>
                <Text style={styles.kpiSub}>Staff who punched item</Text>
              </View>
              <View style={[styles.kpiCard, { backgroundColor: C.emeraldBg, borderColor: '#A7F3D0' }]}>
                <Text style={[styles.kpiLabel, { color: C.emerald }]}>TOTAL REVENUE</Text>
                <Text style={[styles.kpiValue, { color: '#064E3B' }]}>
                  {canViewRevenue ? `Rs. ${activeSingleItem.revenue.toLocaleString()}` : '••••'}
                </Text>
                <Text style={styles.kpiSub}>Settled sales</Text>
              </View>
            </View>

            {/* Order Taker Breakdown for Selected Item */}
            <Text style={styles.subHeading}>
              Order Taker-Wise Punch Breakdown — {activeSingleItem.name}
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}
            >
              <View style={[styles.tableWrap, { minWidth: 700, flex: 1 }]}>
                <View style={styles.tHead}>
                  <Text style={[styles.th, { width: 40 }]}>#</Text>
                  <Text style={[styles.th, { flex: 1.4, textAlign: 'left' }]}>ORDER TAKER</Text>
                  <Text style={[styles.th, { flex: 0.8 }]}>QTY PUNCHED</Text>
                  <Text style={[styles.th, { flex: 0.7 }]}>BILLS</Text>
                  <Text style={[styles.th, { flex: 0.7 }]}>SHARE</Text>
                  <Text style={[styles.th, { flex: 1.4, textAlign: 'left' }]}>FLOOR-WISE</Text>
                  <Text style={[styles.th, { flex: 1.8, textAlign: 'left' }]}>TABLE-WISE</Text>
                  <Text style={[styles.th, { flex: 1.1, textAlign: 'right' }]}>REVENUE</Text>
                </View>
                {activeSingleItem.byOrderTaker.map((ot, i) => {
                  const pct =
                    activeSingleItem.qty > 0
                      ? ((ot.qty / activeSingleItem.qty) * 100).toFixed(0)
                      : '0';
                  const flEntries = Object.entries(ot.floors).sort((a, b) => b[1] - a[1]);
                  const tbEntries = Object.entries(ot.tables)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 6);
                  return (
                    <View key={ot.key} style={styles.tRow}>
                      <Text style={[styles.tdCenter, { width: 40, color: C.muted }]}>#{i + 1}</Text>
                      <View style={{ flex: 1.4 }}>
                        <Text style={styles.tdPrimary}>{ot.name}</Text>
                        <Text style={styles.tdRole}>{ot.roleBadge}</Text>
                      </View>
                      <Text style={[styles.tdBoldCenter, { flex: 0.8, color: C.burgundy }]}>
                        {ot.qty}×
                      </Text>
                      <Text style={[styles.tdCenter, { flex: 0.7 }]}>{ot.ordersCount}</Text>
                      <Text style={[styles.tdCenter, { flex: 0.7, color: C.blue }]}>{pct}%</Text>
                      <View style={{ flex: 1.4, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                        {flEntries.map(([fl, q]) => (
                          <View key={fl} style={styles.miniChip}>
                            <Text style={styles.miniChipText}>
                              {fl.replace(' Floor', '')}: {q}
                            </Text>
                          </View>
                        ))}
                      </View>
                      <View style={{ flex: 1.8, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                        {tbEntries.map(([tb, q]) => (
                          <View
                            key={tb}
                            style={[styles.miniChip, { backgroundColor: C.blueBg, borderColor: '#BFDBFE' }]}
                          >
                            <Text style={[styles.miniChipText, { color: C.blue }]}>
                              {tb}: {q}×
                            </Text>
                          </View>
                        ))}
                      </View>
                      <Text style={[styles.tdRev, { flex: 1.1 }]}>
                        {canViewRevenue ? `Rs. ${ot.revenue.toLocaleString()}` : '••••'}
                      </Text>
                    </View>
                  );
                })}
                <View style={styles.tTotalRow}>
                  <Text style={[styles.totLabel, { width: 40 }]}>Σ</Text>
                  <Text style={[styles.totLabel, { flex: 1.4 }]}>GRAND TOTAL</Text>
                  <Text style={[styles.totNum, { flex: 0.8 }]}>{activeSingleItem.qty}×</Text>
                  <Text style={[styles.totNum, { flex: 0.7 }]}>{activeSingleItem.ordersCount}</Text>
                  <Text style={[styles.totNum, { flex: 0.7 }]}>100%</Text>
                  <View style={{ flex: 3.2 }} />
                  <Text style={[styles.totRev, { flex: 1.1 }]}>
                    {canViewRevenue ? `Rs. ${activeSingleItem.revenue.toLocaleString()}` : '••••'}
                  </Text>
                </View>
              </View>
            </ScrollView>

            {/* Floor-Wise & Table-Wise Summary for Selected Item */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              <View style={{ flex: 1, minWidth: 260, gap: 6 }}>
                <Text style={styles.subHeading}>Floor-Wise Summary</Text>
                <View style={styles.tableWrap}>
                  <View style={styles.tHead}>
                    <Text style={[styles.th, { flex: 1.5, textAlign: 'left' }]}>FLOOR</Text>
                    <Text style={[styles.th, { flex: 0.7 }]}>QTY</Text>
                    <Text style={[styles.th, { flex: 0.7 }]}>BILLS</Text>
                    <Text style={[styles.th, { flex: 1.1, textAlign: 'right' }]}>REVENUE</Text>
                  </View>
                  {activeSingleItem.byFloor.map((f) => (
                    <View key={f.floor} style={styles.tRow}>
                      <Text style={[styles.tdPrimary, { flex: 1.5 }]}>{f.floor}</Text>
                      <Text style={[styles.tdBoldCenter, { flex: 0.7, color: C.burgundy }]}>
                        {f.qty}×
                      </Text>
                      <Text style={[styles.tdCenter, { flex: 0.7 }]}>{f.ordersCount}</Text>
                      <Text style={[styles.tdRev, { flex: 1.1 }]}>
                        {canViewRevenue ? `Rs. ${f.revenue.toLocaleString()}` : '••••'}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>

              <View style={{ flex: 1.3, minWidth: 300, gap: 6 }}>
                <Text style={styles.subHeading}>
                  Table-Wise Summary ({activeSingleItem.byTable.length} tables)
                </Text>
                <View style={styles.tableWrap}>
                  <View style={styles.tHead}>
                    <Text style={[styles.th, { flex: 1, textAlign: 'left' }]}>TABLE</Text>
                    <Text style={[styles.th, { flex: 1.2, textAlign: 'left' }]}>FLOOR</Text>
                    <Text style={[styles.th, { flex: 0.7 }]}>QTY</Text>
                    <Text style={[styles.th, { flex: 1.1, textAlign: 'right' }]}>REVENUE</Text>
                  </View>
                  {activeSingleItem.byTable.slice(0, 15).map((t) => (
                    <View key={`${t.floor}_${t.table}`} style={styles.tRow}>
                      <Text style={[styles.tdPrimary, { flex: 1 }]}>{t.table}</Text>
                      <Text style={{ flex: 1.2, fontSize: 11, color: C.sub }}>{t.floor}</Text>
                      <Text style={[styles.tdBoldCenter, { flex: 0.7, color: C.blue }]}>
                        {t.qty}×
                      </Text>
                      <Text style={[styles.tdRev, { flex: 1.1 }]}>
                        {canViewRevenue ? `Rs. ${t.revenue.toLocaleString()}` : '••••'}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </View>
          </View>
        )}
      </View>

      {/* ==================== 2. ORDER TAKER PERFORMANCE LEADERBOARD ==================== */}
      <View style={styles.card}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <View style={styles.titleRow}>
              <View style={[styles.iconBox, { backgroundColor: C.blueBg }]}>
                <Ionicons name="people" size={17} color={C.blue} />
              </View>
              <Text style={styles.cardTitle}>
                Order Taker Summary ({matrix.orderTakers.length})
              </Text>
            </View>
            <Text style={styles.cardSub}>
              Tap any Order Taker row below to filter their exact punched items, tables & floors
            </Text>
          </View>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}
        >
          <View style={[styles.tableWrap, { minWidth: 740, flex: 1 }]}>
            <View style={styles.tHead}>
              <Text style={[styles.th, { width: 38 }]}>#</Text>
              <Text style={[styles.th, { flex: 1.4, textAlign: 'left' }]}>ORDER TAKER</Text>
              <Text style={[styles.th, { flex: 0.75 }]}>BILLS</Text>
              <Text style={[styles.th, { flex: 0.85 }]}>ITEMS SOLD</Text>
              <Text style={[styles.th, { flex: 0.75, color: C.blue }]}>WATER</Text>
              <Text style={[styles.th, { flex: 0.8, color: '#991B1B' }]}>SOFT DRK</Text>
              <Text style={[styles.th, { flex: 1.8, textAlign: 'left' }]}>FLOORS & TOP ITEMS</Text>
              <Text style={[styles.th, { flex: 1.15, textAlign: 'right' }]}>BILL REVENUE</Text>
            </View>
            {matrix.orderTakers.length === 0 ? (
              <View style={{ padding: 20, alignItems: 'center' }}>
                <Text style={{ fontSize: 12, color: C.muted }}>
                  No paid Order Taker bills in {scopeLabel}.
                </Text>
              </View>
            ) : (
              matrix.orderTakers.map((ot, idx) => {
                const isSelected = selectedOtKey === ot.key;
                const flList = Object.entries(ot.floors).sort((a, b) => b[1] - a[1]);
                return (
                  <TouchableOpacity
                    key={ot.key}
                    style={[
                      styles.tRow,
                      isSelected && { backgroundColor: C.goldLight, borderLeftWidth: 3, borderLeftColor: C.burgundy },
                    ]}
                    onPress={() => setSelectedOtKey(isSelected ? '' : ot.key)}
                    activeOpacity={0.78}
                  >
                    <Text style={[styles.tdCenter, { width: 38, color: C.muted }]}>#{idx + 1}</Text>
                    <View style={{ flex: 1.4 }}>
                      <Text style={[styles.tdPrimary, isSelected && { color: C.burgundy, fontWeight: '900' }]}>
                        {ot.name}
                      </Text>
                      <Text style={styles.tdRole}>{ot.roleBadge}</Text>
                    </View>
                    <Text style={[styles.tdCenter, { flex: 0.75 }]}>{ot.billsCount}</Text>
                    <Text style={[styles.tdBoldCenter, { flex: 0.85, color: C.burgundy }]}>
                      {ot.totalUnitsSold}×
                    </Text>
                    <Text style={[styles.tdBoldCenter, { flex: 0.75, color: C.blue }]}>
                      {ot.waterTotal}
                    </Text>
                    <Text style={[styles.tdBoldCenter, { flex: 0.8, color: '#991B1B' }]}>
                      {ot.softDrinksTotal}
                    </Text>
                    <View style={{ flex: 1.8, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                      {flList.map(([fl, c]) => (
                        <View key={fl} style={styles.miniChip}>
                          <Text style={styles.miniChipText}>
                            {fl.replace(' Floor', '')} ({c}b)
                          </Text>
                        </View>
                      ))}
                      {ot.topItems.slice(0, 2).map((ti) => (
                        <View
                          key={ti.name}
                          style={[styles.miniChip, { backgroundColor: '#FEF9EC', borderColor: C.goldBorder }]}
                        >
                          <Text style={[styles.miniChipText, { color: C.burgundy }]} numberOfLines={1}>
                            {ti.name}: {ti.qty}×
                          </Text>
                        </View>
                      ))}
                    </View>
                    <Text style={[styles.tdRev, { flex: 1.15 }]}>
                      {canViewRevenue ? `Rs. ${ot.totalRevenue.toLocaleString()}` : '••••'}
                    </Text>
                  </TouchableOpacity>
                );
              })
            )}
          </View>
        </ScrollView>
      </View>

      {/* ==================== 3. FULL ORDER TAKER × ITEM × FLOOR × TABLE SEARCH MATRIX ==================== */}
      <View style={styles.card}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <View style={styles.titleRow}>
              <View style={styles.iconBox}>
                <Ionicons name="search" size={16} color={C.burgundy} />
              </View>
              <Text style={styles.cardTitle}>
                Order Taker × Item × Floor & Table Filter Matrix
              </Text>
            </View>
            <Text style={styles.cardSub}>
              Search kis Order Taker ne kaun sa item kitni dafa punch kiya • Tap any item name for full item report
            </Text>
          </View>

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {hasActiveFilters && (
              <TouchableOpacity style={styles.outlineBtn} onPress={resetAllFilters}>
                <Ionicons name="refresh" size={14} color={C.burgundy} />
                <Text style={styles.outlineBtnText}>Reset Filters</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.primaryBtn} onPress={handlePrintFilteredMatrix}>
              <Ionicons name="print-outline" size={15} color="#FFFFFF" />
              <Text style={styles.primaryBtnText}>Print / PDF</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Combined Clean Filter Strip: Order Takers + Floors side-by-side */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, flex: 1, minWidth: 240 }}>
            <Text style={{ fontSize: 11, fontWeight: '800', color: C.muted, marginRight: 2 }}>ORDER TAKER:</Text>
            <TouchableOpacity
              style={[styles.filterChip, !selectedOtKey && styles.filterChipActive]}
              onPress={() => setSelectedOtKey('')}
            >
              <Text style={[styles.filterChipText, !selectedOtKey && styles.filterChipTextActive]}>
                All ({matrix.orderTakers.length})
              </Text>
            </TouchableOpacity>
            {matrix.orderTakers.map((ot) => {
              const active = selectedOtKey === ot.key;
              return (
                <TouchableOpacity
                  key={ot.key}
                  style={[styles.filterChip, active && styles.filterChipActive]}
                  onPress={() => setSelectedOtKey(active ? '' : ot.key)}
                >
                  <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                    {ot.name} ({ot.totalUnitsSold}×)
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <Text style={{ fontSize: 11, fontWeight: '800', color: C.muted, marginRight: 2 }}>FLOOR:</Text>
            <TouchableOpacity
              style={[styles.filterChip, !selectedFloor && styles.filterChipBlueActive]}
              onPress={() => setSelectedFloor('')}
            >
              <Text style={[styles.filterChipText, !selectedFloor && styles.filterChipTextActive]}>
                All Floors
              </Text>
            </TouchableOpacity>
            {matrix.distinctFloors.map((fl) => {
              const active = selectedFloor === fl;
              return (
                <TouchableOpacity
                  key={fl}
                  style={[styles.filterChip, active && styles.filterChipBlueActive]}
                  onPress={() => setSelectedFloor(active ? '' : fl)}
                >
                  <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                    {fl}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* Dual Search Bars: Item Search + Table Filter */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          <View style={[styles.searchBox, { flex: 1.5, minWidth: 230 }]}>
            <Ionicons name="restaurant-outline" size={16} color={C.muted} />
            <TextInput
              style={styles.searchInput}
              value={itemQuery}
              onChangeText={setItemQuery}
              placeholder="Search item / dish (e.g. Zinger, Karahi, Mandi, Water)..."
              placeholderTextColor="#94A3B8"
            />
            {itemQuery.length > 0 && (
              <TouchableOpacity onPress={() => setItemQuery('')}>
                <Ionicons name="close-circle" size={18} color="#94A3B8" />
              </TouchableOpacity>
            )}
          </View>

          <View style={[styles.searchBox, { flex: 1, minWidth: 180 }]}>
            <Ionicons name="grid-outline" size={16} color={C.muted} />
            <TextInput
              style={styles.searchInput}
              value={tableQuery}
              onChangeText={setTableQuery}
              placeholder="Filter table (e.g. F-01, R-M-04, G-06)..."
              placeholderTextColor="#94A3B8"
            />
            {tableQuery.length > 0 && (
              <TouchableOpacity onPress={() => setTableQuery('')}>
                <Ionicons name="close-circle" size={18} color="#94A3B8" />
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Matching Totals Strip */}
        <View style={styles.summaryBanner}>
          <Text style={styles.summaryBannerText}>
            Matching Results:{' '}
            <Text style={{ fontWeight: '900', color: C.burgundy }}>
              {filteredTotals.qty.toLocaleString()}× items ordered
            </Text>{' '}
            across {filteredRows.length} Order-Taker × Dish rows
            {canViewRevenue ? ` • Total Rs. ${filteredTotals.revenue.toLocaleString()}` : ''}
          </Text>
        </View>

        {/* Matrix Table */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}
        >
          <View style={[styles.tableWrap, { minWidth: 780, flex: 1 }]}>
            <View style={styles.tHead}>
              <Text style={[styles.th, { width: 38 }]}>#</Text>
              <Text style={[styles.th, { flex: 1.2, textAlign: 'left' }]}>ORDER TAKER</Text>
              <Text style={[styles.th, { flex: 1.6, textAlign: 'left' }]}>ITEM / DISH (TAP FOR REPORT)</Text>
              <Text style={[styles.th, { flex: 0.7 }]}>QTY</Text>
              <Text style={[styles.th, { flex: 0.65 }]}>BILLS</Text>
              <Text style={[styles.th, { flex: 1.2, textAlign: 'left' }]}>FLOOR-WISE</Text>
              <Text style={[styles.th, { flex: 1.7, textAlign: 'left' }]}>TABLE-WISE</Text>
              <Text style={[styles.th, { flex: 1.05, textAlign: 'right' }]}>REVENUE</Text>
            </View>

            {visibleMatrixRows.length === 0 ? (
              <View style={{ padding: 24, alignItems: 'center' }}>
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: C.sub }}>
                  No matching Order Taker / Item records found.
                </Text>
              </View>
            ) : (
              visibleMatrixRows.map((r, idx) => {
                const flEntries = Object.entries(r.floors).sort((a, b) => b[1] - a[1]);
                const tbEntries = Object.entries(r.tables)
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 6);
                const fullItemStat = matrix.items.find((it) => it.key === r.itemKey) || null;
                return (
                  <View key={r.id} style={styles.tRow}>
                    <Text style={[styles.tdCenter, { width: 38, color: C.muted }]}>#{idx + 1}</Text>
                    <TouchableOpacity
                      style={{ flex: 1.2 }}
                      onPress={() =>
                        setSelectedOtKey(selectedOtKey === r.orderTakerKey ? '' : r.orderTakerKey)
                      }
                    >
                      <Text style={styles.tdPrimary} numberOfLines={1}>
                        {r.orderTakerName}
                      </Text>
                      <Text style={styles.tdRole}>{r.roleBadge}</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{ flex: 1.6, flexDirection: 'row', alignItems: 'center', gap: 5 }}
                      onPress={() => {
                        if (fullItemStat) setModalItem(fullItemStat);
                      }}
                    >
                      <Text
                        style={[styles.tdPrimary, { color: C.burgundy, textDecorationLine: 'underline', flex: 1 }]}
                        numberOfLines={2}
                      >
                        {r.itemName}
                      </Text>
                    </TouchableOpacity>

                    <Text style={[styles.tdBoldCenter, { flex: 0.7, color: C.burgundy }]}>
                      {r.qty}×
                    </Text>
                    <Text style={[styles.tdCenter, { flex: 0.65 }]}>{r.ordersCount}</Text>

                    <View style={{ flex: 1.2, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                      {flEntries.map(([fl, q]) => (
                        <View key={fl} style={styles.miniChip}>
                          <Text style={styles.miniChipText}>
                            {fl.replace(' Floor', '')}: {q}
                          </Text>
                        </View>
                      ))}
                    </View>

                    <View style={{ flex: 1.7, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                      {tbEntries.map(([tb, q]) => (
                        <View
                          key={tb}
                          style={[styles.miniChip, { backgroundColor: C.blueBg, borderColor: '#BFDBFE' }]}
                        >
                          <Text style={[styles.miniChipText, { color: C.blue }]}>
                            {tb}: {q}×
                          </Text>
                        </View>
                      ))}
                    </View>

                    <Text style={[styles.tdRev, { flex: 1.05 }]}>
                      {canViewRevenue ? `Rs. ${r.revenue.toLocaleString()}` : '••••'}
                    </Text>
                  </View>
                );
              })
            )}

            <View style={styles.tTotalRow}>
              <Text style={[styles.totLabel, { width: 38 }]}>Σ</Text>
              <Text style={[styles.totLabel, { flex: 2.8 }]}>
                GRAND TOTAL ({filteredRows.length} rows)
              </Text>
              <Text style={[styles.totNum, { flex: 0.7 }]}>{filteredTotals.qty}×</Text>
              <Text style={[styles.totNum, { flex: 0.65 }]}>{filteredTotals.orders}</Text>
              <View style={{ flex: 2.9 }} />
              <Text style={[styles.totRev, { flex: 1.05 }]}>
                {canViewRevenue ? `Rs. ${filteredTotals.revenue.toLocaleString()}` : '••••'}
              </Text>
            </View>
          </View>
        </ScrollView>

        {filteredRows.length > 60 && (
          <TouchableOpacity
            style={styles.showMoreBtn}
            onPress={() => setShowAllMatrixRows((v) => !v)}
          >
            <Text style={styles.showMoreText}>
              {showAllMatrixRows
                ? 'Show Top 60 Rows'
                : `Show All ${filteredRows.length} Rows`}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* ==================== 4. WATER & SOFT DRINKS REPORT (ORDER TAKER & FLOOR) ==================== */}
      <View style={styles.card}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <View style={styles.titleRow}>
              <View style={[styles.iconBox, { backgroundColor: C.blueBg }]}>
                <Ionicons name="water" size={17} color={C.blue} />
              </View>
              <Text style={styles.cardTitle}>
                Water & Soft Drinks Report ({drinksTab === 'ordertaker' ? 'Order Taker-Wise' : 'Floor-Wise'})
              </Text>
            </View>
            <Text style={styles.cardSub}>
              Strictly 4 items: Water (Small & Large) • Soft Drink (Tin & 1.5 Ltr)
            </Text>
          </View>

          <View style={styles.toggleWrap}>
            <TouchableOpacity
              style={[styles.togglePill, drinksTab === 'ordertaker' && styles.togglePillActive]}
              onPress={() => setDrinksTab('ordertaker')}
            >
              <Text
                style={[styles.toggleText, drinksTab === 'ordertaker' && styles.toggleTextActive]}
              >
                Order Taker-Wise
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.togglePill, drinksTab === 'floor' && styles.togglePillActive]}
              onPress={() => setDrinksTab('floor')}
            >
              <Text style={[styles.toggleText, drinksTab === 'floor' && styles.toggleTextActive]}>
                Floor-Wise
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}
        >
          {drinksTab === 'ordertaker' ? (
            <View style={[styles.tableWrap, { minWidth: 720, flex: 1 }]}>
              <View style={styles.tHead}>
                <Text style={[styles.th, { flex: 1.6, textAlign: 'left' }]}>ORDER TAKER</Text>
                <Text style={[styles.th, { flex: 0.8 }]}>BILLS</Text>
                <Text style={[styles.th, { flex: 0.85 }]}>WATER (S)</Text>
                <Text style={[styles.th, { flex: 0.85 }]}>WATER (L)</Text>
                <Text style={[styles.th, { flex: 0.95 }]}>SOFT (TIN)</Text>
                <Text style={[styles.th, { flex: 0.95 }]}>SOFT (1.5L)</Text>
                <Text style={[styles.th, { flex: 0.85, color: C.blue }]}>Σ WATER</Text>
                <Text style={[styles.th, { flex: 0.85, color: '#991B1B' }]}>Σ DRINKS</Text>
                <Text style={[styles.th, { flex: 1.15, textAlign: 'right' }]}>REVENUE</Text>
              </View>
              {otDrinks.rows.map((r) => (
                <View key={r.key} style={styles.tRow}>
                  <View style={{ flex: 1.6 }}>
                    <Text style={styles.tdPrimary}>{r.name}</Text>
                    <Text style={styles.tdRole}>{r.roleBadge}</Text>
                  </View>
                  <Text style={[styles.tdCenter, { flex: 0.8 }]}>
                    {r.billsWithDrinks}/{r.totalBills}
                  </Text>
                  <Text style={[styles.tdCenter, { flex: 0.85 }]}>{r.waterSmall}</Text>
                  <Text style={[styles.tdCenter, { flex: 0.85 }]}>{r.waterLarge}</Text>
                  <Text style={[styles.tdCenter, { flex: 0.95 }]}>{r.softDrinkTin}</Text>
                  <Text style={[styles.tdCenter, { flex: 0.95 }]}>{r.softDrink15L}</Text>
                  <Text style={[styles.tdBoldCenter, { flex: 0.85, color: C.blue }]}>
                    {r.totalWater}
                  </Text>
                  <Text style={[styles.tdBoldCenter, { flex: 0.85, color: '#991B1B' }]}>
                    {r.totalSoftDrinks}
                  </Text>
                  <Text style={[styles.tdRev, { flex: 1.15 }]}>
                    {canViewRevenue ? `Rs. ${r.revenue.toLocaleString()}` : '••••'}
                  </Text>
                </View>
              ))}
              <View style={styles.tTotalRow}>
                <Text style={[styles.totLabel, { flex: 1.6 }]}>GRAND TOTAL</Text>
                <Text style={[styles.totNum, { flex: 0.8 }]}>
                  {otDrinks.totals.billsWithDrinks}/{otDrinks.totals.totalBills}
                </Text>
                <Text style={[styles.totNum, { flex: 0.85 }]}>{otDrinks.totals.waterSmall}</Text>
                <Text style={[styles.totNum, { flex: 0.85 }]}>{otDrinks.totals.waterLarge}</Text>
                <Text style={[styles.totNum, { flex: 0.95 }]}>{otDrinks.totals.softDrinkTin}</Text>
                <Text style={[styles.totNum, { flex: 0.95 }]}>{otDrinks.totals.softDrink15L}</Text>
                <Text style={[styles.totNum, { flex: 0.85, color: '#93C5FD' }]}>
                  {otDrinks.totals.totalWater}
                </Text>
                <Text style={[styles.totNum, { flex: 0.85, color: '#FCA5A5' }]}>
                  {otDrinks.totals.totalSoftDrinks}
                </Text>
                <Text style={[styles.totRev, { flex: 1.15 }]}>
                  {canViewRevenue ? `Rs. ${otDrinks.totals.revenue.toLocaleString()}` : '••••'}
                </Text>
              </View>
            </View>
          ) : (
            <View style={[styles.tableWrap, { minWidth: 660, flex: 1 }]}>
              <View style={styles.tHead}>
                <Text style={[styles.th, { flex: 1.7, textAlign: 'left' }]}>FLOOR / CHANNEL</Text>
                <Text style={[styles.th, { flex: 0.9 }]}>WATER (S)</Text>
                <Text style={[styles.th, { flex: 0.9 }]}>WATER (L)</Text>
                <Text style={[styles.th, { flex: 1.0 }]}>SOFT (TIN)</Text>
                <Text style={[styles.th, { flex: 1.0 }]}>SOFT (1.5L)</Text>
                <Text style={[styles.th, { flex: 0.9, color: C.blue }]}>Σ WATER</Text>
                <Text style={[styles.th, { flex: 0.9, color: '#991B1B' }]}>Σ DRINKS</Text>
                <Text style={[styles.th, { flex: 1.2, textAlign: 'right' }]}>REVENUE</Text>
              </View>
              {floorDrinks.rows.map((r) => (
                <View key={r.floor} style={styles.tRow}>
                  <Text style={[styles.tdPrimary, { flex: 1.7 }]}>{r.floor}</Text>
                  <Text style={[styles.tdCenter, { flex: 0.9 }]}>{r.waterSmall}</Text>
                  <Text style={[styles.tdCenter, { flex: 0.9 }]}>{r.waterLarge}</Text>
                  <Text style={[styles.tdCenter, { flex: 1.0 }]}>{r.softDrinkTin}</Text>
                  <Text style={[styles.tdCenter, { flex: 1.0 }]}>{r.softDrink15L}</Text>
                  <Text style={[styles.tdBoldCenter, { flex: 0.9, color: C.blue }]}>
                    {r.totalWater}
                  </Text>
                  <Text style={[styles.tdBoldCenter, { flex: 0.9, color: '#991B1B' }]}>
                    {r.totalSoftDrinks}
                  </Text>
                  <Text style={[styles.tdRev, { flex: 1.2 }]}>
                    {canViewRevenue ? `Rs. ${r.revenue.toLocaleString()}` : '••••'}
                  </Text>
                </View>
              ))}
              <View style={styles.tTotalRow}>
                <Text style={[styles.totLabel, { flex: 1.7 }]}>GRAND TOTAL</Text>
                <Text style={[styles.totNum, { flex: 0.9 }]}>{floorDrinks.totals.waterSmall}</Text>
                <Text style={[styles.totNum, { flex: 0.9 }]}>{floorDrinks.totals.waterLarge}</Text>
                <Text style={[styles.totNum, { flex: 1.0 }]}>{floorDrinks.totals.softDrinkTin}</Text>
                <Text style={[styles.totNum, { flex: 1.0 }]}>{floorDrinks.totals.softDrink15L}</Text>
                <Text style={[styles.totNum, { flex: 0.9, color: '#93C5FD' }]}>
                  {floorDrinks.totals.totalWater}
                </Text>
                <Text style={[styles.totNum, { flex: 0.9, color: '#FCA5A5' }]}>
                  {floorDrinks.totals.totalSoftDrinks}
                </Text>
                <Text style={[styles.totRev, { flex: 1.2 }]}>
                  {canViewRevenue ? `Rs. ${floorDrinks.totals.revenue.toLocaleString()}` : '••••'}
                </Text>
              </View>
            </View>
          )}
        </ScrollView>
      </View>

      <ItemDrilldownModal
        visible={modalItem !== null}
        item={modalItem}
        scopeLabel={scopeLabel}
        canViewRevenue={canViewRevenue}
        initialFilterMode={filterMode}
        onClose={() => setModalItem(null)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    gap: 16,
  },
  card: {
    backgroundColor: C.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.border,
    padding: 16,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  iconBox: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#FEF2F2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: C.ink,
  },
  cardSub: {
    fontSize: 11.5,
    color: C.muted,
    marginTop: 2,
  },
  badge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: C.goldLight,
    borderWidth: 1,
    borderColor: C.goldBorder,
  },
  badgeText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: C.burgundy,
  },
  toggleWrap: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    padding: 3,
    gap: 3,
  },
  togglePill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  togglePillActive: {
    backgroundColor: C.burgundy,
  },
  toggleText: {
    fontSize: 11,
    fontWeight: '700',
    color: C.sub,
  },
  toggleTextActive: {
    color: '#FFFFFF',
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: C.burgundy,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  primaryBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  outlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: C.goldLight,
    borderWidth: 1,
    borderColor: C.goldBorder,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
  },
  outlineBtnText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: C.burgundy,
  },
  generatedBox: {
    borderTopWidth: 1,
    borderTopColor: C.border,
    paddingTop: 12,
    gap: 12,
  },
  subHeading: {
    fontSize: 13,
    fontWeight: '800',
    color: C.burgundy,
  },
  kpiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  kpiCard: {
    flex: 1,
    minWidth: 140,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    gap: 2,
  },
  kpiLabel: {
    fontSize: 9.5,
    fontWeight: '800',
  },
  kpiValue: {
    fontSize: 18,
    fontWeight: '900',
  },
  kpiSub: {
    fontSize: 10.5,
    color: C.muted,
    fontWeight: '600',
  },
  filterChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: C.canvas,
    borderWidth: 1,
    borderColor: C.border,
  },
  filterChipActive: {
    backgroundColor: C.burgundy,
    borderColor: C.burgundy,
  },
  filterChipBlueActive: {
    backgroundColor: C.blue,
    borderColor: C.blue,
  },
  filterChipText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: C.sub,
  },
  filterChipTextActive: {
    color: '#FFFFFF',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.canvas,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: C.ink,
    padding: 0,
  },
  summaryBanner: {
    backgroundColor: C.goldLight,
    borderWidth: 1,
    borderColor: C.goldBorder,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  summaryBannerText: {
    fontSize: 12,
    fontWeight: '600',
    color: C.ink,
  },
  tableWrap: {
    width: '100%',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.border,
    overflow: 'hidden',
  },
  tHead: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  th: {
    fontSize: 10,
    fontWeight: '800',
    color: C.sub,
    textAlign: 'center',
  },
  tRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    backgroundColor: '#FFFFFF',
  },
  tdPrimary: {
    fontSize: 12,
    fontWeight: '700',
    color: C.ink,
  },
  tdRole: {
    fontSize: 9.5,
    fontWeight: '600',
    color: C.muted,
  },
  tdCenter: {
    fontSize: 12,
    fontWeight: '700',
    color: C.ink,
    textAlign: 'center',
  },
  tdBoldCenter: {
    fontSize: 12.5,
    fontWeight: '900',
    textAlign: 'center',
  },
  tdRev: {
    fontSize: 12,
    fontWeight: '800',
    color: C.emerald,
    textAlign: 'right',
  },
  miniChip: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  miniChipText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: C.sub,
  },
  tTotalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    paddingHorizontal: 10,
    backgroundColor: C.burgundyDark,
  },
  totLabel: {
    fontSize: 11.5,
    fontWeight: '900',
    color: '#FDE68A',
  },
  totNum: {
    fontSize: 12,
    fontWeight: '900',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  totRev: {
    fontSize: 12,
    fontWeight: '900',
    color: '#6EE7B7',
    textAlign: 'right',
  },
  showMoreBtn: {
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: C.goldLight,
    borderWidth: 1,
    borderColor: C.goldBorder,
  },
  showMoreText: {
    fontSize: 12,
    fontWeight: '800',
    color: C.burgundy,
  },
});
