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
import type { Floor, Invoice, Table } from '../store/restaurantStore';
import {
  buildFloorColdDrinksSummary,
  buildItemOrderAnalytics,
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

  const analytics = useMemo(
    () => buildItemOrderAnalytics(invoices, tables),
    [invoices, tables]
  );

  const drinksSummary = useMemo(
    () => buildFloorColdDrinksSummary(invoices, tables, floors),
    [invoices, tables, floors]
  );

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
    ? (isMobile ? '100%' : '48.5%')
    : (isMobile ? '48%' : '23.8%');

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
              Paid / Settled orders only • {analytics.totalPaidInvoices} bills •{' '}
              {analytics.totalUnitsSold.toLocaleString()} total items ordered ({analytics.items.length} dishes)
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
            placeholder="Search any dish (e.g. Zinger Burger, White Handi, Pizza, Roti)..."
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
              {canViewRevenue ? ` • Rs. ${searchMatchTotals.revenue.toLocaleString()}` : ''}
            </Text>
          </View>
        )}

        {/* Item Boxes Grid */}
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
              return (
                <View
                  key={item.key}
                  style={[
                    styles.itemBox,
                    { width: boxWidth as any },
                    isTop3 && styles.itemBoxTop,
                  ]}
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
                      {item.ordersCount} {item.ordersCount === 1 ? 'bill' : 'bills'}
                    </Text>
                    <Text style={styles.itemBoxRev}>
                      {canViewRevenue ? `Rs. ${item.revenue.toLocaleString()}` : '••••'}
                    </Text>
                  </View>

                  {floorEntries.length > 0 && (
                    <View style={styles.floorTagRow}>
                      {floorEntries.slice(0, 3).map(([fl, q]) => (
                        <View key={fl} style={styles.floorMiniTag}>
                          <Text style={styles.floorMiniTagText} numberOfLines={1}>
                            {fl.replace(' Floor', '')}: {q}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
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

      {/* ==================== 2. FLOOR-WISE WATER & SOFT DRINKS ==================== */}
      <View style={[styles.card, compact && styles.cardCompact]}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <View style={styles.titleRow}>
              <View style={[styles.iconCircle, { backgroundColor: BRAND.blueBg }]}>
                <Ionicons name="water" size={compact ? 14 : 16} color={BRAND.blue} />
              </View>
              <Text style={[styles.sectionTitle, compact && { fontSize: 13.5 }]}>
                Floor-Wise Water & Soft Drinks
              </Text>
              <View style={[styles.scopeBadge, { backgroundColor: BRAND.blueBg, borderColor: '#BFDBFE' }]}>
                <Text style={[styles.scopeBadgeText, { color: BRAND.blue }]}>{scopeLabel}</Text>
              </View>
            </View>
            <Text style={styles.sectionSubtitle}>
              Paid / Settled breakdown: Water (Small & Large) • Soft Drink (Tin & 1.5 Ltr)
            </Text>
          </View>
        </View>

        {/* 4 Summary Pills */}
        <View style={styles.drinkKpiRow}>
          <View style={[styles.drinkKpiBox, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' }]}>
            <Text style={[styles.drinkKpiLabel, { color: '#1E40AF' }]}>TOTAL WATER</Text>
            <Text style={[styles.drinkKpiValue, { color: '#1E3A8A' }]}>
              {drinksSummary.totals.totalWater}
            </Text>
            <Text style={styles.drinkKpiSub}>
              S: {drinksSummary.totals.waterSmall} • L: {drinksSummary.totals.waterLarge}
            </Text>
          </View>

          <View style={[styles.drinkKpiBox, { backgroundColor: '#FEF2F2', borderColor: '#FECACA' }]}>
            <Text style={[styles.drinkKpiLabel, { color: '#991B1B' }]}>TOTAL SOFT DRINKS</Text>
            <Text style={[styles.drinkKpiValue, { color: '#7F1D1D' }]}>
              {drinksSummary.totals.totalSoftDrinks}
            </Text>
            <Text style={styles.drinkKpiSub}>
              Tin: {drinksSummary.totals.softDrinkTin} • 1.5L: {drinksSummary.totals.softDrink15L}
            </Text>
          </View>

          <View style={[styles.drinkKpiBox, { backgroundColor: BRAND.goldLight, borderColor: BRAND.goldBorder }]}>
            <Text style={[styles.drinkKpiLabel, { color: BRAND.burgundy }]}>ALL UNITS</Text>
            <Text style={[styles.drinkKpiValue, { color: BRAND.burgundyDark }]}>
              {drinksSummary.totals.totalQty}
            </Text>
            <Text style={styles.drinkKpiSub}>Bottles & Tins</Text>
          </View>

          <View style={[styles.drinkKpiBox, { backgroundColor: BRAND.emeraldBg, borderColor: '#A7F3D0' }]}>
            <Text style={[styles.drinkKpiLabel, { color: '#065F46' }]}>REVENUE</Text>
            <Text style={[styles.drinkKpiValue, { color: '#064E3B' }]}>
              {canViewRevenue ? `Rs. ${drinksSummary.totals.revenue.toLocaleString()}` : '••••'}
            </Text>
            <Text style={styles.drinkKpiSub}>Paid Cold Drinks</Text>
          </View>
        </View>

        {/* Floor-Wise Breakdown Table */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={[styles.tableWrap, { minWidth: compact ? 520 : 640 }]}>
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

            {/* Grand Total Row */}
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
        </ScrollView>
      </View>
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
});
