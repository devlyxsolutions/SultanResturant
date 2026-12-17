import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { Floor, Invoice, Table } from '../store/restaurantStore';
import {
  buildFloorColdDrinksSummary,
  buildItemOrderAnalytics,
  buildOrderTakerColdDrinksSummary,
  ItemOrderStat,
  openPrintableHtmlReport,
  OrderTakerFilterMode,
  printSingleItemDrilldownReport,
} from '../utils/itemAnalytics';

interface ItemSalesAndDrinksPanelProps {
  invoices: Invoice[];
  tables: Table[];
  floors?: Floor[];
  scopeLabel?: string;
  canViewRevenue?: boolean;
  compact?: boolean;
  isMobile?: boolean;
}

const BRAND = {
  burgundy: '#52171B',
  burgundyDark: '#3A0E12',
  gold: '#D5A943',
  goldLight: '#FEF9EC',
  goldBorder: '#F3DFAA',
  surface: '#FFFFFF',
  canvas: '#F8FAFC',
  border: '#E2E8F0',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#64748B',
  emerald: '#059669',
  emeraldBg: '#ECFDF5',
  blue: '#1D4ED8',
  blueBg: '#EFF6FF',
  amber: '#B45309',
  amberBg: '#FFFBEB',
};

export interface ItemDrilldownModalProps {
  visible: boolean;
  item: ItemOrderStat | null;
  scopeLabel: string;
  canViewRevenue?: boolean;
  initialFilterMode?: OrderTakerFilterMode;
  onClose: () => void;
}

export const ItemDrilldownModal: React.FC<ItemDrilldownModalProps> = ({
  visible,
  item,
  scopeLabel,
  canViewRevenue = true,
  initialFilterMode = 'all',
  onClose,
}) => {
  const [otFilter, setOtFilter] = useState<OrderTakerFilterMode>(initialFilterMode);

  if (!item) return null;

  const filteredOrderTakers =
    otFilter === 'order_takers_only'
      ? item.byOrderTaker.filter((o) => o.isOrderTakerOnly)
      : item.byOrderTaker;

  const totalQty = filteredOrderTakers.reduce((s, o) => s + o.qty, 0);
  const totalOrders = filteredOrderTakers.reduce((s, o) => s + o.ordersCount, 0);
  const totalRev = filteredOrderTakers.reduce((s, o) => s + o.revenue, 0);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          {/* Modal Header */}
          <View style={styles.modalHeader}>
            <View style={{ flex: 1 }}>
              <View style={styles.titleRow}>
                <View style={[styles.iconCircle, { backgroundColor: BRAND.goldLight }]}>
                  <Ionicons name="analytics" size={16} color={BRAND.burgundy} />
                </View>
                <Text style={styles.modalTitle} numberOfLines={2}>
                  {item.name}
                </Text>
                <View style={styles.scopeBadge}>
                  <Text style={styles.scopeBadgeText}>{scopeLabel}</Text>
                </View>
              </View>
              <Text style={styles.sectionSubtitle}>
                Complete Order Taker Punch, Floor-Wise & Table-Wise Paid Report
              </Text>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TouchableOpacity
                style={styles.printBtn}
                onPress={() =>
                  printSingleItemDrilldownReport(item, scopeLabel, otFilter, canViewRevenue)
                }
                activeOpacity={0.8}
              >
                <Ionicons name="print-outline" size={15} color="#FFFFFF" />
                <Text style={styles.printBtnText}>Print / PDF</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.closeModalBtn} onPress={onClose} activeOpacity={0.75}>
                <Ionicons name="close" size={20} color={BRAND.textPrimary} />
              </TouchableOpacity>
            </View>
          </View>

          <ScrollView style={{ maxHeight: 620 }} contentContainerStyle={{ gap: 14, paddingBottom: 8 }}>
            {/* Top KPI Summary */}
            <View style={styles.drinkKpiRow}>
              <View style={[styles.drinkKpiBox, { backgroundColor: BRAND.goldLight, borderColor: BRAND.goldBorder }]}>
                <Text style={[styles.drinkKpiLabel, { color: BRAND.burgundy }]}>TOTAL ORDERED</Text>
                <Text style={[styles.drinkKpiValue, { color: BRAND.burgundyDark }]}>
                  {totalQty}×
                </Text>
                <Text style={styles.drinkKpiSub}>Settled units</Text>
              </View>

              <View style={[styles.drinkKpiBox, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' }]}>
                <Text style={[styles.drinkKpiLabel, { color: '#1E40AF' }]}>PAID BILLS</Text>
                <Text style={[styles.drinkKpiValue, { color: '#1E3A8A' }]}>{totalOrders}</Text>
                <Text style={styles.drinkKpiSub}>Invoices with dish</Text>
              </View>

              <View style={[styles.drinkKpiBox, { backgroundColor: '#F5F3FF', borderColor: '#DDD6FE' }]}>
                <Text style={[styles.drinkKpiLabel, { color: '#5B21B6' }]}>STAFF PUNCHED</Text>
                <Text style={[styles.drinkKpiValue, { color: '#4C1D95' }]}>
                  {filteredOrderTakers.length}
                </Text>
                <Text style={styles.drinkKpiSub}>Order takers</Text>
              </View>

              <View style={[styles.drinkKpiBox, { backgroundColor: BRAND.emeraldBg, borderColor: '#A7F3D0' }]}>
                <Text style={[styles.drinkKpiLabel, { color: '#065F46' }]}>ITEM REVENUE</Text>
                <Text style={[styles.drinkKpiValue, { color: '#064E3B' }]}>
                  {canViewRevenue ? `Rs. ${totalRev.toLocaleString()}` : '••••'}
                </Text>
                <Text style={styles.drinkKpiSub}>Paid item total</Text>
              </View>
            </View>

            {/* 1. Order Taker-Wise Punch Breakdown */}
            <View style={styles.subSectionBox}>
              <View style={styles.headerRow}>
                <Text style={styles.subSectionTitle}>
                  1. Kis Order Taker Ne Kitni Dafa Punch Kiya ({filteredOrderTakers.length})
                </Text>
                <View style={styles.sortToggle}>
                  <TouchableOpacity
                    style={[styles.sortPill, otFilter === 'all' && styles.sortPillActive]}
                    onPress={() => setOtFilter('all')}
                  >
                    <Text style={[styles.sortPillText, otFilter === 'all' && styles.sortPillTextActive]}>
                      All Staff
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.sortPill,
                      otFilter === 'order_takers_only' && styles.sortPillActive,
                    ]}
                    onPress={() => setOtFilter('order_takers_only')}
                  >
                    <Text
                      style={[
                        styles.sortPillText,
                        otFilter === 'order_takers_only' && styles.sortPillTextActive,
                      ]}
                    >
                      Order Takers Only
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {filteredOrderTakers.length === 0 ? (
                <Text style={styles.emptySub}>No Order Taker records for this filter.</Text>
              ) : (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}
                >
                  <View style={[styles.tableWrap, { minWidth: 660, flex: 1 }]}>
                    <View style={styles.tHead}>
                      <Text style={[styles.th, { width: 38 }]}>#</Text>
                      <Text style={[styles.th, { flex: 1.5, textAlign: 'left' }]}>ORDER TAKER</Text>
                      <Text style={[styles.th, { flex: 0.8 }]}>QTY</Text>
                      <Text style={[styles.th, { flex: 0.7 }]}>BILLS</Text>
                      <Text style={[styles.th, { flex: 0.8 }]}>SHARE</Text>
                      <Text style={[styles.th, { flex: 1.8, textAlign: 'left' }]}>FLOORS & TABLES</Text>
                      <Text style={[styles.th, { flex: 1.1, textAlign: 'right' }]}>REVENUE</Text>
                    </View>
                    {filteredOrderTakers.map((ot, i) => {
                      const share = totalQty > 0 ? ((ot.qty / totalQty) * 100).toFixed(0) : '0';
                      const topTables = Object.entries(ot.tables)
                        .sort((a, b) => b[1] - a[1])
                        .slice(0, 5);
                      return (
                        <View key={ot.key} style={styles.tRow}>
                          <Text style={[styles.tdNum, { width: 38, color: BRAND.textMuted }]}>
                            #{i + 1}
                          </Text>
                          <View style={{ flex: 1.5 }}>
                            <Text style={styles.tdFloor} numberOfLines={1}>
                              {ot.name}
                            </Text>
                            <Text style={{ fontSize: 9.5, color: BRAND.textMuted, fontWeight: '600' }}>
                              {ot.roleBadge}
                            </Text>
                          </View>
                          <Text style={[styles.tdBold, { flex: 0.8, color: BRAND.burgundy }]}>
                            {ot.qty}×
                          </Text>
                          <Text style={[styles.tdNum, { flex: 0.7 }]}>{ot.ordersCount}</Text>
                          <Text style={[styles.tdNum, { flex: 0.8, color: BRAND.blue }]}>
                            {share}%
                          </Text>
                          <View style={{ flex: 1.8, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                            {topTables.map(([tb, q]) => (
                              <View key={tb} style={styles.floorMiniTag}>
                                <Text style={styles.floorMiniTagText}>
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
                      <Text style={[styles.tdTotalLabel, { width: 38 }]}>Σ</Text>
                      <Text style={[styles.tdTotalLabel, { flex: 1.5 }]}>GRAND TOTAL</Text>
                      <Text style={[styles.tdTotalNum, { flex: 0.8 }]}>{totalQty}×</Text>
                      <Text style={[styles.tdTotalNum, { flex: 0.7 }]}>{totalOrders}</Text>
                      <Text style={[styles.tdTotalNum, { flex: 0.8 }]}>100%</Text>
                      <Text style={[styles.tdTotalLabel, { flex: 1.8 }]} />
                      <Text style={[styles.tdTotalRev, { flex: 1.1 }]}>
                        {canViewRevenue ? `Rs. ${totalRev.toLocaleString()}` : '••••'}
                      </Text>
                    </View>
                  </View>
                </ScrollView>
              )}
            </View>

            {/* 2. Floor-Wise & 3. Table-Wise Side-by-Side */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              <View style={[styles.subSectionBox, { flex: 1, minWidth: 260 }]}>
                <Text style={styles.subSectionTitle}>2. Floor-Wise Breakdown</Text>
                <View style={styles.tableWrap}>
                  <View style={styles.tHead}>
                    <Text style={[styles.th, { flex: 1.5, textAlign: 'left' }]}>FLOOR / CHANNEL</Text>
                    <Text style={[styles.th, { flex: 0.7 }]}>QTY</Text>
                    <Text style={[styles.th, { flex: 0.7 }]}>BILLS</Text>
                    <Text style={[styles.th, { flex: 1.1, textAlign: 'right' }]}>REVENUE</Text>
                  </View>
                  {item.byFloor.map((fl) => (
                    <View key={fl.floor} style={styles.tRow}>
                      <Text style={[styles.tdFloor, { flex: 1.5 }]}>{fl.floor}</Text>
                      <Text style={[styles.tdBold, { flex: 0.7, color: BRAND.burgundy }]}>
                        {fl.qty}×
                      </Text>
                      <Text style={[styles.tdNum, { flex: 0.7 }]}>{fl.ordersCount}</Text>
                      <Text style={[styles.tdRev, { flex: 1.1 }]}>
                        {canViewRevenue ? `Rs. ${fl.revenue.toLocaleString()}` : '••••'}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>

              <View style={[styles.subSectionBox, { flex: 1.2, minWidth: 300 }]}>
                <Text style={styles.subSectionTitle}>
                  3. Table-Wise Breakdown ({item.byTable.length})
                </Text>
                <View style={styles.tableWrap}>
                  <View style={styles.tHead}>
                    <Text style={[styles.th, { flex: 1.1, textAlign: 'left' }]}>TABLE</Text>
                    <Text style={[styles.th, { flex: 1.2, textAlign: 'left' }]}>FLOOR</Text>
                    <Text style={[styles.th, { flex: 0.7 }]}>QTY</Text>
                    <Text style={[styles.th, { flex: 1.1, textAlign: 'right' }]}>REVENUE</Text>
                  </View>
                  {item.byTable.slice(0, 25).map((tb) => (
                    <View key={`${tb.floor}_${tb.table}`} style={styles.tRow}>
                      <Text style={[styles.tdFloor, { flex: 1.1 }]}>{tb.table}</Text>
                      <Text style={{ flex: 1.2, fontSize: 11, color: BRAND.textSecondary }}>
                        {tb.floor}
                      </Text>
                      <Text style={[styles.tdBold, { flex: 0.7, color: BRAND.blue }]}>
                        {tb.qty}×
                      </Text>
                      <Text style={[styles.tdRev, { flex: 1.1 }]}>
                        {canViewRevenue ? `Rs. ${tb.revenue.toLocaleString()}` : '••••'}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

export const ItemSalesAndDrinksPanel: React.FC<ItemSalesAndDrinksPanelProps> = ({
  invoices,
  tables,
  floors,
  scopeLabel = 'Recent Shift',
  canViewRevenue = true,
  compact = false,
  isMobile = false,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'qty' | 'revenue'>('qty');
  const [showAllItems, setShowAllItems] = useState(false);
  const [selectedItem, setSelectedItem] = useState<ItemOrderStat | null>(null);

  // Water & Soft Drinks mode switcher: Floor-Wise vs Order Taker-Wise
  const [drinksGroupBy, setDrinksGroupBy] = useState<'floor' | 'ordertaker'>('floor');
  const [drinksOtFilter, setDrinksOtFilter] = useState<OrderTakerFilterMode>('all');

  const analytics = useMemo(
    () => buildItemOrderAnalytics(invoices, tables),
    [invoices, tables]
  );

  const drinksSummary = useMemo(
    () => buildFloorColdDrinksSummary(invoices, tables, floors),
    [invoices, tables, floors]
  );

  const otDrinksSummary = useMemo(
    () => buildOrderTakerColdDrinksSummary(invoices, tables, drinksOtFilter),
    [invoices, tables, drinksOtFilter]
  );

  const activeDrinkTotals =
    drinksGroupBy === 'floor' ? drinksSummary.totals : otDrinksSummary.totals;

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const displayedItems = useMemo(() => {
    const base =
      sortBy === 'revenue'
        ? [...analytics.items].sort((a, b) => b.revenue - a.revenue || b.qty - a.qty)
        : analytics.items;

    if (normalizedQuery) {
      return base.filter((it) => it.name.toLowerCase().includes(normalizedQuery));
    }
    const defaultLimit = compact ? 8 : 12;
    return showAllItems ? base : base.slice(0, defaultLimit);
  }, [analytics.items, sortBy, normalizedQuery, showAllItems, compact]);

  const searchMatchTotals = useMemo(() => {
    if (!normalizedQuery) return null;
    return displayedItems.reduce(
      (acc, it) => ({
        qty: acc.qty + it.qty,
        orders: acc.orders + it.ordersCount,
        revenue: acc.revenue + it.revenue,
      }),
      { qty: 0, orders: 0, revenue: 0 }
    );
  }, [displayedItems, normalizedQuery]);

  const boxWidth = compact
    ? isMobile
      ? '100%'
      : '48.5%'
    : isMobile
      ? '48%'
      : '23.8%';

  const handlePrintColdDrinks = () => {
    const isFloor = drinksGroupBy === 'floor';
    const rowsHtml = isFloor
      ? drinksSummary.rows
          .map(
            (r) => `<tr>
              <td><strong>${r.floor}</strong></td>
              <td class="num">${r.waterSmall}</td>
              <td class="num">${r.waterLarge}</td>
              <td class="num">${r.softDrinkTin}</td>
              <td class="num">${r.softDrink15L}</td>
              <td class="num">${r.totalWater}</td>
              <td class="num">${r.totalSoftDrinks}</td>
              <td class="num">${canViewRevenue ? `Rs. ${r.revenue.toLocaleString()}` : '••••'}</td>
            </tr>`
          )
          .join('')
      : otDrinksSummary.rows
          .map(
            (r) => `<tr>
              <td><strong>${r.name}</strong> <span style="color:#64748B;font-size:10px">(${r.roleBadge})</span></td>
              <td class="num">${r.billsWithDrinks}/${r.totalBills}</td>
              <td class="num">${r.waterSmall}</td>
              <td class="num">${r.waterLarge}</td>
              <td class="num">${r.softDrinkTin}</td>
              <td class="num">${r.softDrink15L}</td>
              <td class="num">${r.totalWater}</td>
              <td class="num">${r.totalSoftDrinks}</td>
              <td class="num">${canViewRevenue ? `Rs. ${r.revenue.toLocaleString()}` : '••••'}</td>
            </tr>`
          )
          .join('');

    const tot = activeDrinkTotals;
    const html = `
      <div class="hdr">
        <div>
          <div class="brand">SULTAN RESTAURANT — WATER & SOFT DRINKS REPORT</div>
          <div class="sub">${isFloor ? 'Floor-Wise Breakdown' : `Order Taker-Wise Breakdown (${drinksOtFilter === 'order_takers_only' ? 'Order Takers Only' : 'All Staff'})`} • ${scopeLabel}</div>
        </div>
        <div class="meta">Printed: ${new Date().toLocaleString()}</div>
      </div>
      <table>
        <thead>
          <tr>
            <th>${isFloor ? 'Floor / Channel' : 'Order Taker'}</th>
            ${isFloor ? '' : '<th class="num">Drink Bills</th>'}
            <th class="num">Water (S)</th>
            <th class="num">Water (L)</th>
            <th class="num">Soft (Tin)</th>
            <th class="num">Soft (1.5L)</th>
            <th class="num">Total Water</th>
            <th class="num">Total Soft</th>
            <th class="num">Revenue</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr class="tot">
            <td>GRAND TOTAL</td>
            ${isFloor ? '' : `<td class="num">${otDrinksSummary.totals.billsWithDrinks}/${otDrinksSummary.totals.totalBills}</td>`}
            <td class="num">${tot.waterSmall}</td>
            <td class="num">${tot.waterLarge}</td>
            <td class="num">${tot.softDrinkTin}</td>
            <td class="num">${tot.softDrink15L}</td>
            <td class="num">${tot.totalWater}</td>
            <td class="num">${tot.totalSoftDrinks}</td>
            <td class="num">${canViewRevenue ? `Rs. ${tot.revenue.toLocaleString()}` : '••••'}</td>
          </tr>
        </tbody>
      </table>
    `;
    void openPrintableHtmlReport(`Water & Soft Drinks - ${scopeLabel}`, html);
  };

  return (
    <View style={[styles.wrapper, compact && styles.wrapperCompact]}>
      {/* ==================== 1. MOST ORDERED ITEMS BOXES + SEARCH BAR ==================== */}
      <View style={[styles.card, compact && styles.cardCompact]}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <View style={styles.titleRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="flame" size={compact ? 14 : 16} color={BRAND.burgundy} />
              </View>
              <Text style={[styles.sectionTitle, compact && { fontSize: 13.5 }]}>
                Most Ordered Items & Dish Search
              </Text>
              <View style={styles.scopeBadge}>
                <Text style={styles.scopeBadgeText}>{scopeLabel}</Text>
              </View>
            </View>
            <Text style={styles.sectionSubtitle}>
              Paid / Settled orders • {analytics.totalPaidInvoices} bills •{' '}
              {analytics.totalUnitsSold.toLocaleString()} items • Tap any item for Order Taker & Table report
            </Text>
          </View>

          <View style={styles.sortToggle}>
            <TouchableOpacity
              style={[styles.sortPill, sortBy === 'qty' && styles.sortPillActive]}
              onPress={() => setSortBy('qty')}
              activeOpacity={0.75}
            >
              <Text style={[styles.sortPillText, sortBy === 'qty' && styles.sortPillTextActive]}>
                Most Ordered
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.sortPill, sortBy === 'revenue' && styles.sortPillActive]}
              onPress={() => setSortBy('revenue')}
              activeOpacity={0.75}
            >
              <Text style={[styles.sortPillText, sortBy === 'revenue' && styles.sortPillTextActive]}>
                Top Sale (Rs.)
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Live Item Search Bar */}
        <View style={styles.searchBarContainer}>
          <Ionicons name="search" size={16} color={BRAND.textMuted} />
          <TextInput
            style={styles.searchInput}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search any dish (e.g. Zinger Burger, White Handi, Pizza, Roti) & tap card for Order Taker report..."
            placeholderTextColor="#94A3B8"
            autoCorrect={false}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity
              onPress={() => setSearchQuery('')}
              style={styles.clearBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close-circle" size={18} color="#94A3B8" />
            </TouchableOpacity>
          )}
        </View>

        {/* Search Summary Strip when searching */}
        {normalizedQuery.length > 0 && searchMatchTotals && (
          <View style={styles.searchSummaryStrip}>
            <Ionicons name="checkmark-circle" size={15} color={BRAND.burgundy} />
            <Text style={styles.searchSummaryText}>
              &ldquo;{searchQuery.trim()}&rdquo; —{' '}
              <Text style={{ fontWeight: '900', color: BRAND.burgundy }}>
                {searchMatchTotals.qty}× sold
              </Text>{' '}
              ({displayedItems.length} matching {displayedItems.length === 1 ? 'dish' : 'dishes'})
              {canViewRevenue ? ` • Rs. ${searchMatchTotals.revenue.toLocaleString()}` : ''} • Tap item for Order Taker breakdown
            </Text>
          </View>
        )}

        {/* Clickable Item Boxes Grid */}
        {displayedItems.length === 0 ? (
          <View style={styles.emptyState}>
            <Ionicons
              name={normalizedQuery ? 'search-outline' : 'restaurant-outline'}
              size={24}
              color="#CBD5E1"
            />
            <Text style={styles.emptyTitle}>
              {normalizedQuery
                ? `"${searchQuery.trim()}" — 0 sold in ${scopeLabel}`
                : `No paid items found in ${scopeLabel}`}
            </Text>
            <Text style={styles.emptySub}>
              {normalizedQuery
                ? 'Try a shorter keyword like "Zinger", "Karahi", "Pizza", or "Water".'
                : 'Settled shift items will rank automatically here.'}
            </Text>
          </View>
        ) : (
          <View style={styles.boxesGrid}>
            {displayedItems.map((item, idx) => {
              const rank = idx + 1;
              const isTop3 = !normalizedQuery && rank <= 3;
              const floorEntries = Object.entries(item.floors).sort((a, b) => b[1] - a[1]);
              const topOt = item.byOrderTaker[0];
              return (
                <TouchableOpacity
                  key={item.key}
                  style={[
                    styles.itemBox,
                    { width: boxWidth as any },
                    isTop3 && styles.itemBoxTop,
                  ]}
                  onPress={() => setSelectedItem(item)}
                  activeOpacity={0.78}
                >
                  <View style={styles.itemBoxTopRow}>
                    <View style={[styles.rankBadge, isTop3 && styles.rankBadgeTop]}>
                      <Text style={[styles.rankBadgeText, isTop3 && styles.rankBadgeTextTop]}>
                        #{rank}
                      </Text>
                    </View>
                    <View style={styles.qtyPill}>
                      <Text style={styles.qtyPillText}>{item.qty}×</Text>
                    </View>
                  </View>

                  <Text style={styles.itemBoxName} numberOfLines={2}>
                    {item.name}
                  </Text>

                  <View style={styles.itemBoxMetaRow}>
                    <Text style={styles.itemBoxOrders}>
                      {item.ordersCount} {item.ordersCount === 1 ? 'bill' : 'bills'} •{' '}
                      {item.byOrderTaker.length} staff
                    </Text>
                    <Text style={styles.itemBoxRev}>
                      {canViewRevenue ? `Rs. ${item.revenue.toLocaleString()}` : '••••'}
                    </Text>
                  </View>

                  {floorEntries.length > 0 && (
                    <View style={styles.floorTagRow}>
                      {topOt && (
                        <View
                          style={[
                            styles.floorMiniTag,
                            { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' },
                          ]}
                        >
                          <Text
                            style={[styles.floorMiniTagText, { color: BRAND.blue }]}
                            numberOfLines={1}
                          >
                            👤 {topOt.name}: {topOt.qty}×
                          </Text>
                        </View>
                      )}
                      {floorEntries.slice(0, 2).map(([fl, q]) => (
                        <View key={fl} style={styles.floorMiniTag}>
                          <Text style={styles.floorMiniTagText} numberOfLines={1}>
                            {fl.replace(' Floor', '')}: {q}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        )}

        {/* Expand / Collapse all items when not searching */}
        {!normalizedQuery && analytics.items.length > (compact ? 8 : 12) && (
          <TouchableOpacity
            style={styles.expandBtn}
            onPress={() => setShowAllItems((v) => !v)}
            activeOpacity={0.75}
          >
            <Text style={styles.expandBtnText}>
              {showAllItems
                ? 'Show Top Items Only'
                : `View All ${analytics.items.length} Ordered Items`}
            </Text>
            <Ionicons
              name={showAllItems ? 'chevron-up' : 'chevron-down'}
              size={14}
              color={BRAND.burgundy}
            />
          </TouchableOpacity>
        )}
      </View>

      {/* ==================== 2. FLOOR-WISE & ORDER TAKER-WISE WATER & SOFT DRINKS ==================== */}
      <View style={[styles.card, compact && styles.cardCompact]}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <View style={styles.titleRow}>
              <View style={[styles.iconCircle, { backgroundColor: BRAND.blueBg }]}>
                <Ionicons name="water" size={compact ? 14 : 16} color={BRAND.blue} />
              </View>
              <Text style={[styles.sectionTitle, compact && { fontSize: 13.5 }]}>
                {drinksGroupBy === 'floor'
                  ? 'Floor-Wise Water & Soft Drinks'
                  : 'Order Taker-Wise Water & Soft Drinks'}
              </Text>
              <View style={[styles.scopeBadge, { backgroundColor: BRAND.blueBg, borderColor: '#BFDBFE' }]}>
                <Text style={[styles.scopeBadgeText, { color: BRAND.blue }]}>{scopeLabel}</Text>
              </View>
            </View>
            <Text style={styles.sectionSubtitle}>
              Paid / Settled breakdown: Water (Small & Large) • Soft Drink (Tin & 1.5 Ltr)
            </Text>
          </View>

          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <View style={styles.sortToggle}>
              <TouchableOpacity
                style={[styles.sortPill, drinksGroupBy === 'floor' && styles.sortPillActive]}
                onPress={() => setDrinksGroupBy('floor')}
                activeOpacity={0.75}
              >
                <Text
                  style={[
                    styles.sortPillText,
                    drinksGroupBy === 'floor' && styles.sortPillTextActive,
                  ]}
                >
                  Floor-Wise
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.sortPill, drinksGroupBy === 'ordertaker' && styles.sortPillActive]}
                onPress={() => setDrinksGroupBy('ordertaker')}
                activeOpacity={0.75}
              >
                <Text
                  style={[
                    styles.sortPillText,
                    drinksGroupBy === 'ordertaker' && styles.sortPillTextActive,
                  ]}
                >
                  Order Taker-Wise
                </Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={[styles.printBtn, { backgroundColor: BRAND.blue }]}
              onPress={handlePrintColdDrinks}
              activeOpacity={0.8}
            >
              <Ionicons name="print-outline" size={14} color="#FFFFFF" />
              <Text style={styles.printBtnText}>Print</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Sub-filter when Order Taker-Wise is selected */}
        {drinksGroupBy === 'ordertaker' && (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Text style={{ fontSize: 11.5, color: BRAND.textSecondary, fontWeight: '600' }}>
              Showing {otDrinksSummary.rows.length}{' '}
              {drinksOtFilter === 'order_takers_only' ? 'Order Takers' : 'Staff (incl. Counter)'}
            </Text>
            <View style={styles.sortToggle}>
              <TouchableOpacity
                style={[styles.sortPill, drinksOtFilter === 'all' && styles.sortPillActive]}
                onPress={() => setDrinksOtFilter('all')}
              >
                <Text
                  style={[
                    styles.sortPillText,
                    drinksOtFilter === 'all' && styles.sortPillTextActive,
                  ]}
                >
                  All (Incl. Counter)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.sortPill,
                  drinksOtFilter === 'order_takers_only' && styles.sortPillActive,
                ]}
                onPress={() => setDrinksOtFilter('order_takers_only')}
              >
                <Text
                  style={[
                    styles.sortPillText,
                    drinksOtFilter === 'order_takers_only' && styles.sortPillTextActive,
                  ]}
                >
                  Order Takers Only
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* 4 Summary Pills */}
        <View style={styles.drinkKpiRow}>
          <View style={[styles.drinkKpiBox, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' }]}>
            <Text style={[styles.drinkKpiLabel, { color: '#1E40AF' }]}>TOTAL WATER</Text>
            <Text style={[styles.drinkKpiValue, { color: '#1E3A8A' }]}>
              {activeDrinkTotals.totalWater}
            </Text>
            <Text style={styles.drinkKpiSub}>
              S: {activeDrinkTotals.waterSmall} • L: {activeDrinkTotals.waterLarge}
            </Text>
          </View>

          <View style={[styles.drinkKpiBox, { backgroundColor: '#FEF2F2', borderColor: '#FECACA' }]}>
            <Text style={[styles.drinkKpiLabel, { color: '#991B1B' }]}>TOTAL SOFT DRINKS</Text>
            <Text style={[styles.drinkKpiValue, { color: '#7F1D1D' }]}>
              {activeDrinkTotals.totalSoftDrinks}
            </Text>
            <Text style={styles.drinkKpiSub}>
              Tin: {activeDrinkTotals.softDrinkTin} • 1.5L: {activeDrinkTotals.softDrink15L}
            </Text>
          </View>

          <View style={[styles.drinkKpiBox, { backgroundColor: BRAND.goldLight, borderColor: BRAND.goldBorder }]}>
            <Text style={[styles.drinkKpiLabel, { color: BRAND.burgundy }]}>ALL UNITS</Text>
            <Text style={[styles.drinkKpiValue, { color: BRAND.burgundyDark }]}>
              {activeDrinkTotals.totalQty}
            </Text>
            <Text style={styles.drinkKpiSub}>Bottles & Tins</Text>
          </View>

          <View style={[styles.drinkKpiBox, { backgroundColor: BRAND.emeraldBg, borderColor: '#A7F3D0' }]}>
            <Text style={[styles.drinkKpiLabel, { color: '#065F46' }]}>REVENUE</Text>
            <Text style={[styles.drinkKpiValue, { color: '#064E3B' }]}>
              {canViewRevenue ? `Rs. ${activeDrinkTotals.revenue.toLocaleString()}` : '••••'}
            </Text>
            <Text style={styles.drinkKpiSub}>Paid Cold Drinks</Text>
          </View>
        </View>

        {/* Breakdown Table: Floor-Wise OR Order Taker-Wise */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}
        >
          {drinksGroupBy === 'floor' ? (
            <View style={[styles.tableWrap, { minWidth: compact ? 520 : 640, flex: 1 }]}>
              <View style={styles.tHead}>
                <Text style={[styles.th, { flex: 1.7, textAlign: 'left' }]}>FLOOR / CHANNEL</Text>
                <Text style={[styles.th, { flex: 0.9 }]}>WATER (S)</Text>
                <Text style={[styles.th, { flex: 0.9 }]}>WATER (L)</Text>
                <Text style={[styles.th, { flex: 1.0 }]}>SOFT (TIN)</Text>
                <Text style={[styles.th, { flex: 1.0 }]}>SOFT (1.5L)</Text>
                <Text style={[styles.th, { flex: 0.9, color: BRAND.blue }]}>Σ WATER</Text>
                <Text style={[styles.th, { flex: 0.9, color: '#991B1B' }]}>Σ DRINKS</Text>
                <Text style={[styles.th, { flex: 1.2, textAlign: 'right' }]}>REVENUE</Text>
              </View>

              {drinksSummary.rows.map((r) => (
                <View key={r.floor} style={styles.tRow}>
                  <Text style={[styles.tdFloor, { flex: 1.7 }]} numberOfLines={1}>
                    {r.floor}
                  </Text>
                  <Text style={[styles.tdNum, { flex: 0.9 }, r.waterSmall === 0 && styles.tdZero]}>
                    {r.waterSmall}
                  </Text>
                  <Text style={[styles.tdNum, { flex: 0.9 }, r.waterLarge === 0 && styles.tdZero]}>
                    {r.waterLarge}
                  </Text>
                  <Text style={[styles.tdNum, { flex: 1.0 }, r.softDrinkTin === 0 && styles.tdZero]}>
                    {r.softDrinkTin}
                  </Text>
                  <Text style={[styles.tdNum, { flex: 1.0 }, r.softDrink15L === 0 && styles.tdZero]}>
                    {r.softDrink15L}
                  </Text>
                  <Text style={[styles.tdBold, { flex: 0.9, color: BRAND.blue }]}>
                    {r.totalWater}
                  </Text>
                  <Text style={[styles.tdBold, { flex: 0.9, color: '#991B1B' }]}>
                    {r.totalSoftDrinks}
                  </Text>
                  <Text style={[styles.tdRev, { flex: 1.2 }]}>
                    {canViewRevenue ? `Rs. ${r.revenue.toLocaleString()}` : '••••'}
                  </Text>
                </View>
              ))}

              <View style={styles.tTotalRow}>
                <Text style={[styles.tdTotalLabel, { flex: 1.7 }]}>GRAND TOTAL</Text>
                <Text style={[styles.tdTotalNum, { flex: 0.9 }]}>{drinksSummary.totals.waterSmall}</Text>
                <Text style={[styles.tdTotalNum, { flex: 0.9 }]}>{drinksSummary.totals.waterLarge}</Text>
                <Text style={[styles.tdTotalNum, { flex: 1.0 }]}>{drinksSummary.totals.softDrinkTin}</Text>
                <Text style={[styles.tdTotalNum, { flex: 1.0 }]}>{drinksSummary.totals.softDrink15L}</Text>
                <Text style={[styles.tdTotalNum, { flex: 0.9, color: '#93C5FD' }]}>
                  {drinksSummary.totals.totalWater}
                </Text>
                <Text style={[styles.tdTotalNum, { flex: 0.9, color: '#FCA5A5' }]}>
                  {drinksSummary.totals.totalSoftDrinks}
                </Text>
                <Text style={[styles.tdTotalRev, { flex: 1.2 }]}>
                  {canViewRevenue ? `Rs. ${drinksSummary.totals.revenue.toLocaleString()}` : '••••'}
                </Text>
              </View>
            </View>
          ) : (
            <View style={[styles.tableWrap, { minWidth: compact ? 580 : 720, flex: 1 }]}>
              <View style={styles.tHead}>
                <Text style={[styles.th, { flex: 1.7, textAlign: 'left' }]}>ORDER TAKER</Text>
                <Text style={[styles.th, { flex: 0.8 }]}>BILLS</Text>
                <Text style={[styles.th, { flex: 0.85 }]}>WATER (S)</Text>
                <Text style={[styles.th, { flex: 0.85 }]}>WATER (L)</Text>
                <Text style={[styles.th, { flex: 0.95 }]}>SOFT (TIN)</Text>
                <Text style={[styles.th, { flex: 0.95 }]}>SOFT (1.5L)</Text>
                <Text style={[styles.th, { flex: 0.85, color: BRAND.blue }]}>Σ WATER</Text>
                <Text style={[styles.th, { flex: 0.85, color: '#991B1B' }]}>Σ DRINKS</Text>
                <Text style={[styles.th, { flex: 1.2, textAlign: 'right' }]}>REVENUE</Text>
              </View>

              {otDrinksSummary.rows.length === 0 ? (
                <View style={{ padding: 18, alignItems: 'center' }}>
                  <Text style={styles.emptySub}>No paid cold drinks recorded for this filter.</Text>
                </View>
              ) : (
                otDrinksSummary.rows.map((r) => (
                  <View key={r.key} style={styles.tRow}>
                    <View style={{ flex: 1.7 }}>
                      <Text style={styles.tdFloor} numberOfLines={1}>
                        {r.name}
                      </Text>
                      <Text style={{ fontSize: 9.5, color: BRAND.textMuted, fontWeight: '600' }}>
                        {r.roleBadge}
                      </Text>
                    </View>
                    <Text style={[styles.tdNum, { flex: 0.8, color: BRAND.textSecondary }]}>
                      {r.billsWithDrinks}/{r.totalBills}
                    </Text>
                    <Text style={[styles.tdNum, { flex: 0.85 }, r.waterSmall === 0 && styles.tdZero]}>
                      {r.waterSmall}
                    </Text>
                    <Text style={[styles.tdNum, { flex: 0.85 }, r.waterLarge === 0 && styles.tdZero]}>
                      {r.waterLarge}
                    </Text>
                    <Text style={[styles.tdNum, { flex: 0.95 }, r.softDrinkTin === 0 && styles.tdZero]}>
                      {r.softDrinkTin}
                    </Text>
                    <Text style={[styles.tdNum, { flex: 0.95 }, r.softDrink15L === 0 && styles.tdZero]}>
                      {r.softDrink15L}
                    </Text>
                    <Text style={[styles.tdBold, { flex: 0.85, color: BRAND.blue }]}>
                      {r.totalWater}
                    </Text>
                    <Text style={[styles.tdBold, { flex: 0.85, color: '#991B1B' }]}>
                      {r.totalSoftDrinks}
                    </Text>
                    <Text style={[styles.tdRev, { flex: 1.2 }]}>
                      {canViewRevenue ? `Rs. ${r.revenue.toLocaleString()}` : '••••'}
                    </Text>
                  </View>
                ))
              )}

              <View style={styles.tTotalRow}>
                <Text style={[styles.tdTotalLabel, { flex: 1.7 }]}>GRAND TOTAL</Text>
                <Text style={[styles.tdTotalNum, { flex: 0.8 }]}>
                  {otDrinksSummary.totals.billsWithDrinks}/{otDrinksSummary.totals.totalBills}
                </Text>
                <Text style={[styles.tdTotalNum, { flex: 0.85 }]}>
                  {otDrinksSummary.totals.waterSmall}
                </Text>
                <Text style={[styles.tdTotalNum, { flex: 0.85 }]}>
                  {otDrinksSummary.totals.waterLarge}
                </Text>
                <Text style={[styles.tdTotalNum, { flex: 0.95 }]}>
                  {otDrinksSummary.totals.softDrinkTin}
                </Text>
                <Text style={[styles.tdTotalNum, { flex: 0.95 }]}>
                  {otDrinksSummary.totals.softDrink15L}
                </Text>
                <Text style={[styles.tdTotalNum, { flex: 0.85, color: '#93C5FD' }]}>
                  {otDrinksSummary.totals.totalWater}
                </Text>
                <Text style={[styles.tdTotalNum, { flex: 0.85, color: '#FCA5A5' }]}>
                  {otDrinksSummary.totals.totalSoftDrinks}
                </Text>
                <Text style={[styles.tdTotalRev, { flex: 1.2 }]}>
                  {canViewRevenue ? `Rs. ${otDrinksSummary.totals.revenue.toLocaleString()}` : '••••'}
                </Text>
              </View>
            </View>
          )}
        </ScrollView>
      </View>

      {/* Single-Item Order Taker + Floor + Table Drill-Down Modal */}
      <ItemDrilldownModal
        visible={selectedItem !== null}
        item={selectedItem}
        scopeLabel={scopeLabel}
        canViewRevenue={canViewRevenue}
        onClose={() => setSelectedItem(null)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    gap: 14,
    marginBottom: 16,
  },
  wrapperCompact: {
    gap: 10,
    marginBottom: 8,
  },
  card: {
    backgroundColor: BRAND.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BRAND.border,
    padding: 16,
    gap: 12,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 1,
  },
  cardCompact: {
    padding: 12,
    borderRadius: 12,
    gap: 10,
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
  iconCircle: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: '#FEF2F2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  sectionSubtitle: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    marginTop: 3,
  },
  scopeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: BRAND.goldLight,
    borderWidth: 1,
    borderColor: BRAND.goldBorder,
  },
  scopeBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  sortToggle: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    padding: 3,
    gap: 3,
  },
  sortPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  sortPillActive: {
    backgroundColor: BRAND.burgundy,
  },
  sortPillText: {
    fontSize: 11,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  sortPillTextActive: {
    color: '#FFFFFF',
  },
  printBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: BRAND.burgundy,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9,
  },
  printBtnText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  searchBarContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.canvas,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: BRAND.textPrimary,
    padding: 0,
  },
  clearBtn: {
    padding: 2,
  },
  searchSummaryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: BRAND.goldLight,
    borderWidth: 1,
    borderColor: BRAND.goldBorder,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  searchSummaryText: {
    fontSize: 12,
    fontWeight: '600',
    color: BRAND.textPrimary,
    flex: 1,
  },
  boxesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  itemBox: {
    backgroundColor: BRAND.canvas,
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 12,
    padding: 11,
    gap: 6,
  },
  itemBoxTop: {
    backgroundColor: BRAND.goldLight,
    borderColor: BRAND.goldBorder,
  },
  itemBoxTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  rankBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: '#E2E8F0',
  },
  rankBadgeTop: {
    backgroundColor: BRAND.burgundy,
  },
  rankBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: BRAND.textSecondary,
  },
  rankBadgeTextTop: {
    color: '#FDE68A',
  },
  qtyPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: BRAND.burgundy,
  },
  qtyPillText: {
    fontSize: 12.5,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  itemBoxName: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
    minHeight: 32,
  },
  itemBoxMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  itemBoxOrders: {
    fontSize: 11,
    fontWeight: '600',
    color: BRAND.textMuted,
  },
  itemBoxRev: {
    fontSize: 11.5,
    fontWeight: '800',
    color: BRAND.emerald,
  },
  floorTagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 2,
  },
  floorMiniTag: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  floorMiniTagText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  expandBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: BRAND.goldLight,
    borderWidth: 1,
    borderColor: BRAND.goldBorder,
  },
  expandBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  emptyState: {
    paddingVertical: 24,
    alignItems: 'center',
    gap: 4,
  },
  emptyTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  emptySub: {
    fontSize: 11,
    color: BRAND.textMuted,
    textAlign: 'center',
  },
  drinkKpiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  drinkKpiBox: {
    flex: 1,
    minWidth: 120,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    gap: 2,
  },
  drinkKpiLabel: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  drinkKpiValue: {
    fontSize: 18,
    fontWeight: '900',
  },
  drinkKpiSub: {
    fontSize: 10.5,
    fontWeight: '600',
    color: BRAND.textMuted,
  },
  tableWrap: {
    width: '100%',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BRAND.border,
    overflow: 'hidden',
  },
  tHead: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: BRAND.border,
  },
  th: {
    fontSize: 10,
    fontWeight: '800',
    color: BRAND.textSecondary,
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
  tdFloor: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textPrimary,
  },
  tdNum: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textPrimary,
    textAlign: 'center',
  },
  tdZero: {
    color: '#CBD5E1',
    fontWeight: '500',
  },
  tdBold: {
    fontSize: 12.5,
    fontWeight: '900',
    textAlign: 'center',
  },
  tdRev: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.emerald,
    textAlign: 'right',
  },
  tTotalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    paddingHorizontal: 10,
    backgroundColor: BRAND.burgundyDark,
  },
  tdTotalLabel: {
    fontSize: 11.5,
    fontWeight: '900',
    color: '#FDE68A',
  },
  tdTotalNum: {
    fontSize: 12,
    fontWeight: '900',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  tdTotalRev: {
    fontSize: 12,
    fontWeight: '900',
    color: '#6EE7B7',
    textAlign: 'right',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 880,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: BRAND.border,
    padding: 18,
    gap: 14,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: BRAND.border,
    paddingBottom: 12,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  closeModalBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  subSectionBox: {
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 12,
    padding: 12,
    gap: 10,
    backgroundColor: '#FAFBFD',
  },
  subSectionTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
});
