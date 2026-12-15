import { Platform } from 'react-native';
import type { Floor, Invoice, OrderItem, Table } from '../store/restaurantStore';

export type ColdDrinkSlot = 'waterSmall' | 'waterLarge' | 'softDrinkTin' | 'softDrink15L';
export type OrderTakerFilterMode = 'all' | 'order_takers_only';

export interface ResolvedOrderTakerInfo {
  key: string;
  name: string;
  roleBadge: 'Order Taker' | 'Floor Manager' | 'Cashier' | 'Admin' | 'Counter';
  isOrderTakerOnly: boolean;
}

export interface ItemOrderTakerBreakdown {
  key: string;
  name: string;
  roleBadge: string;
  isOrderTakerOnly: boolean;
  qty: number;
  ordersCount: number;
  revenue: number;
  floors: Record<string, number>;
  tables: Record<string, number>;
}

export interface ItemFloorBreakdown {
  floor: string;
  qty: number;
  ordersCount: number;
  revenue: number;
}

export interface ItemTableBreakdown {
  table: string;
  floor: string;
  qty: number;
  ordersCount: number;
  revenue: number;
}

export interface ItemOrderStat {
  key: string;
  name: string;
  qty: number;
  ordersCount: number;
  revenue: number;
  floors: Record<string, number>;
  tables: Record<string, number>;
  byOrderTaker: ItemOrderTakerBreakdown[];
  byFloor: ItemFloorBreakdown[];
  byTable: ItemTableBreakdown[];
}

export interface ItemOrderAnalyticsResult {
  items: ItemOrderStat[];
  totalUnitsSold: number;
  totalPaidInvoices: number;
  totalRevenue: number;
}

export interface FloorColdDrinksRow {
  floor: string;
  waterSmall: number;
  waterLarge: number;
  totalWater: number;
  softDrinkTin: number;
  softDrink15L: number;
  totalSoftDrinks: number;
  totalQty: number;
  revenue: number;
}

export interface FloorColdDrinksSummary {
  rows: FloorColdDrinksRow[];
  totals: FloorColdDrinksRow;
}

export interface OrderTakerColdDrinksRow {
  key: string;
  name: string;
  roleBadge: string;
  isOrderTakerOnly: boolean;
  billsWithDrinks: number;
  totalBills: number;
  waterSmall: number;
  waterLarge: number;
  totalWater: number;
  softDrinkTin: number;
  softDrink15L: number;
  totalSoftDrinks: number;
  totalQty: number;
  revenue: number;
  floors: Record<string, number>;
}

export interface OrderTakerColdDrinksSummary {
  rows: OrderTakerColdDrinksRow[];
  totals: OrderTakerColdDrinksRow;
}

export interface OrderTakerItemRow {
  id: string;
  orderTakerKey: string;
  orderTakerName: string;
  roleBadge: string;
  isOrderTakerOnly: boolean;
  itemKey: string;
  itemName: string;
  qty: number;
  ordersCount: number;
  revenue: number;
  floors: Record<string, number>;
  tables: Record<string, number>;
}

export interface OrderTakerPerformanceSummary {
  key: string;
  name: string;
  roleBadge: string;
  isOrderTakerOnly: boolean;
  billsCount: number;
  totalUnitsSold: number;
  totalRevenue: number;
  waterTotal: number;
  softDrinksTotal: number;
  floors: Record<string, number>;
  tables: Record<string, number>;
  topItems: { name: string; qty: number; revenue: number }[];
}

export interface OrderTakerFullAnalyticsResult {
  orderTakers: OrderTakerPerformanceSummary[];
  rows: OrderTakerItemRow[];
  items: ItemOrderStat[];
  distinctFloors: string[];
  distinctTables: string[];
  totalPaidInvoices: number;
  totalUnitsSold: number;
  totalRevenue: number;
}

/**
 * Strictly returns true ONLY for settled/paid restaurant invoices
 * (excludes voided, refunded, and unpaid/pending bills).
 */
export function isPaidSettledInvoice(inv: Invoice | null | undefined): inv is Invoice {
  if (!inv) return false;
  if (inv.status === 'voided' || inv.status === 'refunded' || inv.status === 'unpaid') return false;
  if (inv.isUnpaidBill === true) return false;
  return true;
}

const KNOWN_COUNTER_NAMES = new Set([
  'sharjeel',
  'tanveer',
  'tanveerroof',
  'zubair akhtar',
  'zubair_akhtar',
  'haseeb',
  'a_haseeb',
  'cashier',
  'cashier 2',
  'master admin',
  'master',
  'admin',
]);

/**
 * Normalizes Order Taker / Server identity from an invoice.
 * Merges legacy role suffixes for the same person (e.g. "Ahsan (Order Taker)" + "Ahsan (Kitchen)" -> "Ahsan")
 * and accurately separates Order Takers / Floor Managers from Cashier / Admin direct counter bills.
 */
export function resolveInvoiceOrderTaker(inv: Invoice | null | undefined): ResolvedOrderTakerInfo {
  const raw = String(inv?.orderTakenBy || inv?.server || inv?.cashier || '').trim();
  if (!raw) {
    return {
      key: 'counter_walkin',
      name: 'Counter / Walk-In',
      roleBadge: 'Counter',
      isOrderTakerOnly: false,
    };
  }

  const m = raw.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  const rawBaseName = (m ? m[1] : raw).trim();
  const rawRole = (m ? m[2] : '').trim().toLowerCase();
  const baseKey = rawBaseName.toLowerCase().replace(/\s+/g, ' ');

  const isAdminRole =
    rawRole === 'admin' ||
    rawRole === 'master admin' ||
    baseKey === 'master admin' ||
    baseKey === 'master';
  if (isAdminRole) {
    return {
      key: `counter_${baseKey}`,
      name: rawBaseName,
      roleBadge: 'Admin',
      isOrderTakerOnly: false,
    };
  }

  const isCashierRole =
    rawRole === 'cashier' ||
    rawRole === 'pos' ||
    KNOWN_COUNTER_NAMES.has(baseKey);
  if (isCashierRole) {
    return {
      key: `counter_${baseKey}`,
      name: rawBaseName,
      roleBadge: 'Cashier',
      isOrderTakerOnly: false,
    };
  }

  const isFloorMgr = rawRole.includes('floor manager');
  const cleanDisplayName =
    rawBaseName.length > 0
      ? rawBaseName.charAt(0).toUpperCase() + rawBaseName.slice(1)
      : 'Order Taker';

  return {
    key: `ot_${baseKey}`,
    name: cleanDisplayName,
    roleBadge: isFloorMgr ? 'Floor Manager' : 'Order Taker',
    isOrderTakerOnly: true,
  };
}

/**
 * Resolves the floor or channel label for an invoice using authoritative Table records first,
 * falling back cleanly to tableName prefix (G-/F-/R-/P-) and Takeaway/Delivery channels.
 */
export function resolveInvoiceFloorLabel(
  inv: Invoice | null | undefined,
  tableById?: Map<string, Table>
): string {
  if (!inv) return 'Other';
  if (inv.orderType === 'takeaway') return 'Takeaway';
  if (inv.orderType === 'delivery') return 'Delivery';

  const tbl = inv.tableId && tableById ? tableById.get(inv.tableId) : undefined;
  const tblFloor = String(tbl?.floor || tbl?.zone || '').trim();
  if (tblFloor) return tblFloor;

  const tn = String(inv.tableName || '').trim();
  const tnUpper = tn.toUpperCase();
  if (tnUpper.startsWith('G-') || tnUpper.startsWith('GF-') || tnUpper.includes('GROUND')) return 'Ground Floor';
  if (tnUpper.startsWith('F-') || tnUpper.startsWith('FF-') || tnUpper.includes('FAMILY')) return 'Family Floor';
  if (tnUpper.startsWith('R-') || tnUpper.startsWith('RT-') || tnUpper.includes('ROOF')) return 'Rooftop';
  if (tnUpper.startsWith('P-') || tnUpper.includes('PARTY')) return 'Party Hall';
  if (tnUpper.includes('TAKEAWAY')) return 'Takeaway';
  if (tnUpper.includes('DELIVERY')) return 'Delivery';
  return 'Dine-In';
}

/**
 * Resolves clean Table / Channel label (e.g. "F-01", "R-M-04", "G-06", "Takeaway", "Delivery"),
 * stripping move notes like "G-04 (from G-M-16)" -> "G-04".
 */
export function resolveInvoiceTableLabel(
  inv: Invoice | null | undefined,
  tableById?: Map<string, Table>
): string {
  if (!inv) return 'Unknown';
  if (inv.orderType === 'takeaway') return 'Takeaway';
  if (inv.orderType === 'delivery') return 'Delivery';

  const tbl = inv.tableId && tableById ? tableById.get(inv.tableId) : undefined;
  if (tbl?.name) return String(tbl.name).trim();

  const raw = String(inv.tableName || '').trim();
  if (!raw) return 'Walk-In';
  if (/^takeaway/i.test(raw)) return 'Takeaway';
  if (/^delivery/i.test(raw)) return 'Delivery';

  const stripped = raw
    .replace(/\s*\((?:from|moved|add-on)[^)]*\)/gi, '')
    .split('•')[0]
    .trim();
  return stripped || raw;
}

/**
 * Strictly classifies ONLY the 4 tracked Cold Drinks & Water items:
 *   1. Water (Small)
 *   2. Water (Large)
 *   3. Soft Drink (Tin)
 *   4. Soft Drink (1.5 Ltr)
 * Returns null for all other beverages (Mocktails, Tea, Coffee, Juices, etc.).
 */
export function classifyColdDrinkSlot(item: Partial<OrderItem> | null | undefined): ColdDrinkSlot | null {
  if (!item) return null;
  const idLower = String(item.id || '').trim().toLowerCase();
  const nameLower = String(item.name || '').trim().toLowerCase();

  if (idLower.startsWith('slt-drk-water')) {
    if (idLower.includes('small') || /\bsmall\b/.test(nameLower)) return 'waterSmall';
    if (idLower.includes('large') || /\blarge\b/.test(nameLower)) return 'waterLarge';
  }
  if (idLower.startsWith('slt-drk-soft-drink')) {
    if (idLower.includes('tin') || /\btin\b|\bcan\b/.test(nameLower)) return 'softDrinkTin';
    if (idLower.includes('1.5') || /1\.5\s*(ltr|l|liter|litre)?/.test(nameLower)) return 'softDrink15L';
  }

  const isWater = /\bwater\b/.test(nameLower) && !/\bwatermelon\b/.test(nameLower);
  if (isWater) {
    if (/\bsmall\b|\b500\s*ml\b|\b0\.5\b/.test(nameLower)) return 'waterSmall';
    if (/\blarge\b|\b1\.5\b|\b1500\s*ml\b|\bbig\b/.test(nameLower)) return 'waterLarge';
  }

  const isSoftDrink = /\bsoft\s*drink\b/.test(nameLower);
  if (isSoftDrink) {
    if (/\btin\b|\bcan\b|\b250\s*ml\b|\b300\s*ml\b/.test(nameLower)) return 'softDrinkTin';
    if (/1\.5\s*(ltr|l|liter|litre)?\b|\bjumbo\b|\b1500\s*ml\b/.test(nameLower)) return 'softDrink15L';
  }

  return null;
}

interface InternalItemAccumulator {
  key: string;
  name: string;
  qty: number;
  ordersCount: number;
  revenue: number;
  floors: Record<string, number>;
  tables: Record<string, number>;
  otMap: Map<string, ItemOrderTakerBreakdown>;
  floorMap: Map<string, ItemFloorBreakdown>;
  tableMap: Map<string, ItemTableBreakdown>;
}

/**
 * Aggregates paid/settled invoices into per-item order counts, bill counts, revenue,
 * Order Taker breakdown, Floor breakdown, and Table breakdown.
 */
export function buildItemOrderAnalytics(
  invoices: Invoice[] | null | undefined,
  tables?: Table[] | null,
  filterMode: OrderTakerFilterMode = 'all'
): ItemOrderAnalyticsResult {
  const tableById = new Map<string, Table>();
  for (const t of tables || []) {
    if (t && t.id) tableById.set(t.id, t);
  }

  const map = new Map<string, InternalItemAccumulator>();
  let totalUnitsSold = 0;
  let totalPaidInvoices = 0;
  let totalRevenue = 0;

  for (const inv of invoices || []) {
    if (!isPaidSettledInvoice(inv)) continue;
    const ot = resolveInvoiceOrderTaker(inv);
    if (filterMode === 'order_takers_only' && !ot.isOrderTakerOnly) continue;

    totalPaidInvoices++;
    const floorLabel = resolveInvoiceFloorLabel(inv, tableById);
    const tableLabel = resolveInvoiceTableLabel(inv, tableById);
    const seenKeysInInvoice = new Set<string>();

    for (const it of inv.items || []) {
      if (!it) continue;
      const qty = Number(it.qty || 0);
      if (!(qty > 0)) continue;
      const name = String(it.name || 'Item').trim() || 'Item';
      const key = name.toLowerCase().replace(/\s+/g, ' ');
      const lineRev = Math.round(Number(it.price || 0) * qty);
      const isFirstInInvoice = !seenKeysInInvoice.has(key);
      if (isFirstInInvoice) seenKeysInInvoice.add(key);

      let entry = map.get(key);
      if (!entry) {
        entry = {
          key,
          name,
          qty: 0,
          ordersCount: 0,
          revenue: 0,
          floors: {},
          tables: {},
          otMap: new Map(),
          floorMap: new Map(),
          tableMap: new Map(),
        };
        map.set(key, entry);
      }

      entry.qty += qty;
      entry.revenue += lineRev;
      entry.floors[floorLabel] = (entry.floors[floorLabel] || 0) + qty;
      entry.tables[tableLabel] = (entry.tables[tableLabel] || 0) + qty;
      if (isFirstInInvoice) entry.ordersCount += 1;

      // Order Taker breakdown for this item
      let otEntry = entry.otMap.get(ot.key);
      if (!otEntry) {
        otEntry = {
          key: ot.key,
          name: ot.name,
          roleBadge: ot.roleBadge,
          isOrderTakerOnly: ot.isOrderTakerOnly,
          qty: 0,
          ordersCount: 0,
          revenue: 0,
          floors: {},
          tables: {},
        };
        entry.otMap.set(ot.key, otEntry);
      }
      otEntry.qty += qty;
      otEntry.revenue += lineRev;
      otEntry.floors[floorLabel] = (otEntry.floors[floorLabel] || 0) + qty;
      otEntry.tables[tableLabel] = (otEntry.tables[tableLabel] || 0) + qty;
      if (isFirstInInvoice) otEntry.ordersCount += 1;

      // Floor breakdown for this item
      let flEntry = entry.floorMap.get(floorLabel);
      if (!flEntry) {
        flEntry = { floor: floorLabel, qty: 0, ordersCount: 0, revenue: 0 };
        entry.floorMap.set(floorLabel, flEntry);
      }
      flEntry.qty += qty;
      flEntry.revenue += lineRev;
      if (isFirstInInvoice) flEntry.ordersCount += 1;

      // Table breakdown for this item
      const tblKey = `${floorLabel}::${tableLabel}`;
      let tbEntry = entry.tableMap.get(tblKey);
      if (!tbEntry) {
        tbEntry = { table: tableLabel, floor: floorLabel, qty: 0, ordersCount: 0, revenue: 0 };
        entry.tableMap.set(tblKey, tbEntry);
      }
      tbEntry.qty += qty;
      tbEntry.revenue += lineRev;
      if (isFirstInInvoice) tbEntry.ordersCount += 1;

      totalUnitsSold += qty;
      totalRevenue += lineRev;
    }
  }

  const items: ItemOrderStat[] = Array.from(map.values())
    .map((acc) => ({
      key: acc.key,
      name: acc.name,
      qty: acc.qty,
      ordersCount: acc.ordersCount,
      revenue: acc.revenue,
      floors: acc.floors,
      tables: acc.tables,
      byOrderTaker: Array.from(acc.otMap.values()).sort(
        (a, b) => b.qty - a.qty || b.revenue - a.revenue || a.name.localeCompare(b.name)
      ),
      byFloor: Array.from(acc.floorMap.values()).sort(
        (a, b) => b.qty - a.qty || b.revenue - a.revenue
      ),
      byTable: Array.from(acc.tableMap.values()).sort(
        (a, b) => b.qty - a.qty || b.revenue - a.revenue || a.table.localeCompare(b.table)
      ),
    }))
    .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue || a.name.localeCompare(b.name));

  return {
    items,
    totalUnitsSold,
    totalPaidInvoices,
    totalRevenue,
  };
}

/**
 * Builds floor-wise summary for ONLY the 4 tracked items:
 * Water (Small), Water (Large), Soft Drink (Tin), Soft Drink (1.5 Ltr).
 */
export function buildFloorColdDrinksSummary(
  invoices: Invoice[] | null | undefined,
  tables?: Table[] | null,
  configuredFloors?: Floor[] | null
): FloorColdDrinksSummary {
  const tableById = new Map<string, Table>();
  for (const t of tables || []) {
    if (t && t.id) tableById.set(t.id, t);
  }

  const emptyRow = (floor: string): FloorColdDrinksRow => ({
    floor,
    waterSmall: 0,
    waterLarge: 0,
    totalWater: 0,
    softDrinkTin: 0,
    softDrink15L: 0,
    totalSoftDrinks: 0,
    totalQty: 0,
    revenue: 0,
  });

  const floorOrder: string[] = [];
  const rowMap = new Map<string, FloorColdDrinksRow>();
  const ensureFloor = (fl: string): FloorColdDrinksRow => {
    const clean = fl.trim() || 'Other';
    let row = rowMap.get(clean);
    if (!row) {
      row = emptyRow(clean);
      rowMap.set(clean, row);
      floorOrder.push(clean);
    }
    return row;
  };

  const defaultPriority = ['Ground Floor', 'Family Floor', 'Rooftop', 'Party Hall'];
  const configuredNames = (configuredFloors || [])
    .map((f) => String(f?.name || '').trim())
    .filter((n) => n && n.toLowerCase() !== 'main hall');

  const seedFloors = configuredNames.length > 0 ? configuredNames : defaultPriority;
  for (const fl of seedFloors) {
    ensureFloor(fl);
  }

  const totals = emptyRow('Grand Total');

  for (const inv of invoices || []) {
    if (!isPaidSettledInvoice(inv)) continue;
    const floorLabel = resolveInvoiceFloorLabel(inv, tableById);

    for (const it of inv.items || []) {
      const slot = classifyColdDrinkSlot(it);
      if (!slot) continue;
      const qty = Number(it?.qty || 0);
      if (!(qty > 0)) continue;
      const lineRev = Math.round(Number(it?.price || 0) * qty);

      const row = ensureFloor(floorLabel);
      row[slot] += qty;
      row.totalWater = row.waterSmall + row.waterLarge;
      row.totalSoftDrinks = row.softDrinkTin + row.softDrink15L;
      row.totalQty = row.totalWater + row.totalSoftDrinks;
      row.revenue += lineRev;

      totals[slot] += qty;
      totals.totalWater = totals.waterSmall + totals.waterLarge;
      totals.totalSoftDrinks = totals.softDrinkTin + totals.softDrink15L;
      totals.totalQty = totals.totalWater + totals.totalSoftDrinks;
      totals.revenue += lineRev;
    }
  }

  const rows = floorOrder
    .map((fl) => rowMap.get(fl)!)
    .filter((r) => r && (r.totalQty > 0 || seedFloors.includes(r.floor)));

  return { rows, totals };
}

/**
 * Builds Order Taker-wise summary for ONLY the 4 tracked Cold Drinks & Water items:
 * Water (Small), Water (Large), Soft Drink (Tin), Soft Drink (1.5 Ltr).
 */
export function buildOrderTakerColdDrinksSummary(
  invoices: Invoice[] | null | undefined,
  tables?: Table[] | null,
  filterMode: OrderTakerFilterMode = 'all'
): OrderTakerColdDrinksSummary {
  const tableById = new Map<string, Table>();
  for (const t of tables || []) {
    if (t && t.id) tableById.set(t.id, t);
  }

  const emptyRow = (
    key: string,
    name: string,
    roleBadge: string,
    isOrderTakerOnly: boolean
  ): OrderTakerColdDrinksRow => ({
    key,
    name,
    roleBadge,
    isOrderTakerOnly,
    billsWithDrinks: 0,
    totalBills: 0,
    waterSmall: 0,
    waterLarge: 0,
    totalWater: 0,
    softDrinkTin: 0,
    softDrink15L: 0,
    totalSoftDrinks: 0,
    totalQty: 0,
    revenue: 0,
    floors: {},
  });

  const rowMap = new Map<string, OrderTakerColdDrinksRow>();
  const totals = emptyRow('grand_total', 'GRAND TOTAL', '', true);

  for (const inv of invoices || []) {
    if (!isPaidSettledInvoice(inv)) continue;
    const ot = resolveInvoiceOrderTaker(inv);
    if (filterMode === 'order_takers_only' && !ot.isOrderTakerOnly) continue;

    const floorLabel = resolveInvoiceFloorLabel(inv, tableById);
    let row = rowMap.get(ot.key);
    if (!row) {
      row = emptyRow(ot.key, ot.name, ot.roleBadge, ot.isOrderTakerOnly);
      rowMap.set(ot.key, row);
    }
    row.totalBills += 1;
    totals.totalBills += 1;

    let hadDrinkInBill = false;
    for (const it of inv.items || []) {
      const slot = classifyColdDrinkSlot(it);
      if (!slot) continue;
      const qty = Number(it?.qty || 0);
      if (!(qty > 0)) continue;
      const lineRev = Math.round(Number(it?.price || 0) * qty);
      hadDrinkInBill = true;

      row[slot] += qty;
      row.totalWater = row.waterSmall + row.waterLarge;
      row.totalSoftDrinks = row.softDrinkTin + row.softDrink15L;
      row.totalQty = row.totalWater + row.totalSoftDrinks;
      row.revenue += lineRev;
      row.floors[floorLabel] = (row.floors[floorLabel] || 0) + qty;

      totals[slot] += qty;
      totals.totalWater = totals.waterSmall + totals.waterLarge;
      totals.totalSoftDrinks = totals.softDrinkTin + totals.softDrink15L;
      totals.totalQty = totals.totalWater + totals.totalSoftDrinks;
      totals.revenue += lineRev;
      totals.floors[floorLabel] = (totals.floors[floorLabel] || 0) + qty;
    }

    if (hadDrinkInBill) {
      row.billsWithDrinks += 1;
      totals.billsWithDrinks += 1;
    }
  }

  const rows = Array.from(rowMap.values())
    .filter((r) => r.totalQty > 0 || r.totalBills > 0)
    .sort(
      (a, b) =>
        b.totalQty - a.totalQty ||
        b.revenue - a.revenue ||
        b.totalBills - a.totalBills ||
        a.name.localeCompare(b.name)
    );

  return { rows, totals };
}

/**
 * Full cross-matrix analytics across Order Taker × Item × Floor × Table
 * for the dedicated Financial Reports tab & filters.
 */
export function buildOrderTakerFullAnalytics(
  invoices: Invoice[] | null | undefined,
  tables?: Table[] | null,
  filterMode: OrderTakerFilterMode = 'all',
  floorFilter = '',
  tableFilter = ''
): OrderTakerFullAnalyticsResult {
  const tableById = new Map<string, Table>();
  for (const t of tables || []) {
    if (t && t.id) tableById.set(t.id, t);
  }

  const allFloorsSet = new Set<string>();
  const allTablesSet = new Set<string>();
  const normTableFilter = tableFilter.trim().toLowerCase();

  // First collect distinct floors/tables across the period (respecting filterMode)
  const matchingInvoices: Invoice[] = [];
  for (const inv of invoices || []) {
    if (!isPaidSettledInvoice(inv)) continue;
    const ot = resolveInvoiceOrderTaker(inv);
    if (filterMode === 'order_takers_only' && !ot.isOrderTakerOnly) continue;

    const fl = resolveInvoiceFloorLabel(inv, tableById);
    const tb = resolveInvoiceTableLabel(inv, tableById);
    allFloorsSet.add(fl);
    allTablesSet.add(tb);

    if (floorFilter && fl !== floorFilter) continue;
    if (normTableFilter && !tb.toLowerCase().includes(normTableFilter)) continue;
    matchingInvoices.push(inv);
  }

  const itemAnalytics = buildItemOrderAnalytics(matchingInvoices, tables, filterMode);

  const otMap = new Map<
    string,
    OrderTakerPerformanceSummary & { itemQuickMap: Map<string, { name: string; qty: number; revenue: number }> }
  >();
  const rowMap = new Map<string, OrderTakerItemRow>();

  for (const inv of matchingInvoices) {
    const ot = resolveInvoiceOrderTaker(inv);
    const fl = resolveInvoiceFloorLabel(inv, tableById);
    const tb = resolveInvoiceTableLabel(inv, tableById);

    let otSum = otMap.get(ot.key);
    if (!otSum) {
      otSum = {
        key: ot.key,
        name: ot.name,
        roleBadge: ot.roleBadge,
        isOrderTakerOnly: ot.isOrderTakerOnly,
        billsCount: 0,
        totalUnitsSold: 0,
        totalRevenue: 0,
        waterTotal: 0,
        softDrinksTotal: 0,
        floors: {},
        tables: {},
        topItems: [],
        itemQuickMap: new Map(),
      };
      otMap.set(ot.key, otSum);
    }

    otSum.billsCount += 1;
    otSum.totalRevenue += Math.round(Number(inv.total || 0));
    otSum.floors[fl] = (otSum.floors[fl] || 0) + 1;
    otSum.tables[tb] = (otSum.tables[tb] || 0) + 1;

    const seenItemInBill = new Set<string>();
    for (const it of inv.items || []) {
      if (!it) continue;
      const qty = Number(it.qty || 0);
      if (!(qty > 0)) continue;
      const itemName = String(it.name || 'Item').trim() || 'Item';
      const itemKey = itemName.toLowerCase().replace(/\s+/g, ' ');
      const lineRev = Math.round(Number(it.price || 0) * qty);
      const isFirst = !seenItemInBill.has(itemKey);
      if (isFirst) seenItemInBill.add(itemKey);

      otSum.totalUnitsSold += qty;
      const drinkSlot = classifyColdDrinkSlot(it);
      if (drinkSlot === 'waterSmall' || drinkSlot === 'waterLarge') otSum.waterTotal += qty;
      else if (drinkSlot === 'softDrinkTin' || drinkSlot === 'softDrink15L') otSum.softDrinksTotal += qty;

      const qItem = otSum.itemQuickMap.get(itemKey);
      if (qItem) {
        qItem.qty += qty;
        qItem.revenue += lineRev;
      } else {
        otSum.itemQuickMap.set(itemKey, { name: itemName, qty, revenue: lineRev });
      }

      const rowId = `${ot.key}__${itemKey}`;
      let row = rowMap.get(rowId);
      if (!row) {
        row = {
          id: rowId,
          orderTakerKey: ot.key,
          orderTakerName: ot.name,
          roleBadge: ot.roleBadge,
          isOrderTakerOnly: ot.isOrderTakerOnly,
          itemKey,
          itemName,
          qty: 0,
          ordersCount: 0,
          revenue: 0,
          floors: {},
          tables: {},
        };
        rowMap.set(rowId, row);
      }
      row.qty += qty;
      row.revenue += lineRev;
      row.floors[fl] = (row.floors[fl] || 0) + qty;
      row.tables[tb] = (row.tables[tb] || 0) + qty;
      if (isFirst) row.ordersCount += 1;
    }
  }

  const orderTakers: OrderTakerPerformanceSummary[] = Array.from(otMap.values())
    .map(({ itemQuickMap, ...rest }) => ({
      ...rest,
      topItems: Array.from(itemQuickMap.values())
        .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
        .slice(0, 5),
    }))
    .sort(
      (a, b) =>
        b.totalUnitsSold - a.totalUnitsSold ||
        b.totalRevenue - a.totalRevenue ||
        b.billsCount - a.billsCount ||
        a.name.localeCompare(b.name)
    );

  const rows = Array.from(rowMap.values()).sort(
    (a, b) =>
      b.qty - a.qty ||
      b.revenue - a.revenue ||
      a.orderTakerName.localeCompare(b.orderTakerName) ||
      a.itemName.localeCompare(b.itemName)
  );

  return {
    orderTakers,
    rows,
    items: itemAnalytics.items,
    distinctFloors: Array.from(allFloorsSet).sort(),
    distinctTables: Array.from(allTablesSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    totalPaidInvoices: itemAnalytics.totalPaidInvoices,
    totalUnitsSold: itemAnalytics.totalUnitsSold,
    totalRevenue: itemAnalytics.totalRevenue,
  };
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Cross-platform HTML Print / Save-as-PDF trigger (Web browser print dialog + Native expo-print).
 */
export async function openPrintableHtmlReport(title: string, bodyHtml: string): Promise<void> {
  const fullHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif; }
    body { margin: 0; padding: 24px; color: #0F172A; background: #FFFFFF; font-size: 12px; }
    .hdr { border-bottom: 3px solid #52171B; padding-bottom: 12px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: flex-end; }
    .brand { font-size: 20px; font-weight: 900; color: #52171B; letter-spacing: 0.4px; }
    .sub { font-size: 12px; color: #475569; margin-top: 3px; font-weight: 600; }
    .meta { text-align: right; font-size: 11px; color: #64748B; }
    .kpis { display: flex; gap: 10px; margin-bottom: 16px; flex-wrap: wrap; }
    .kpi { flex: 1; min-width: 130px; border: 1px solid #E2E8F0; border-radius: 10px; padding: 10px 12px; background: #F8FAFC; }
    .kpi-lbl { font-size: 10px; font-weight: 800; color: #64748B; text-transform: uppercase; }
    .kpi-val { font-size: 17px; font-weight: 900; color: #0F172A; margin-top: 3px; }
    h3 { font-size: 13px; font-weight: 800; color: #52171B; margin: 16px 0 8px; text-transform: uppercase; letter-spacing: 0.4px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
    th { background: #52171B; color: #FFFFFF; font-size: 10.5px; font-weight: 800; text-transform: uppercase; padding: 8px 9px; text-align: left; }
    td { padding: 7px 9px; border-bottom: 1px solid #E2E8F0; font-size: 11.5px; color: #1E293B; }
    tr:nth-child(even) td { background: #F8FAFC; }
    .num { text-align: right; font-weight: 700; }
    .tot td { background: #FEF9EC !important; font-weight: 900; border-top: 2px solid #D5A943; color: #3A0E12; }
    .tag { display: inline-block; background: #F1F5F9; border: 1px solid #CBD5E1; border-radius: 5px; padding: 1px 6px; font-size: 10px; margin: 1px 3px 1px 0; font-weight: 700; }
    @media print { body { padding: 10px; } }
  </style>
</head>
<body>
  ${bodyHtml}
</body>
</html>`;

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const win = window.open('', '_blank', 'width=980,height=780');
    if (win) {
      win.document.open();
      win.document.write(fullHtml);
      win.document.close();
      setTimeout(() => {
        try {
          win.focus();
          win.print();
        } catch {
          // ignore
        }
      }, 280);
      return;
    }

    // Fallback if popup blocked: request vector PDF directly from local SultanServer
    try {
      const safeName = `${title.replace(/[^a-z0-9_-]/gi, '_')}.pdf`;
      const res = await fetch(`${window.location.origin}/api/reports/export-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: fullHtml, filename: safeName }),
      });
      if (res.ok && typeof document !== 'undefined') {
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = safeName;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          try {
            document.body.removeChild(a);
            URL.revokeObjectURL(blobUrl);
          } catch {
            // ignore
          }
        }, 2000);
      }
    } catch {
      // ignore
    }
  }
}

export async function printSingleItemDrilldownReport(
  item: ItemOrderStat,
  scopeLabel: string,
  filterMode: OrderTakerFilterMode,
  canViewRevenue = true
): Promise<void> {
  const filteredOts =
    filterMode === 'order_takers_only'
      ? item.byOrderTaker.filter((o) => o.isOrderTakerOnly)
      : item.byOrderTaker;

  const totalQty = filteredOts.reduce((s, o) => s + o.qty, 0);
  const totalOrders = filteredOts.reduce((s, o) => s + o.ordersCount, 0);
  const totalRev = filteredOts.reduce((s, o) => s + o.revenue, 0);

  const otRowsHtml = filteredOts
    .map((o, idx) => {
      const share = totalQty > 0 ? ((o.qty / totalQty) * 100).toFixed(1) : '0.0';
      const topTables = Object.entries(o.tables)
        .sort((a, b) => b[1] - a[1])
        .map(([tb, q]) => `<span class="tag">${escapeHtml(tb)}: ${q}x</span>`)
        .join('');
      const topFloors = Object.entries(o.floors)
        .sort((a, b) => b[1] - a[1])
        .map(([fl, q]) => `<span class="tag">${escapeHtml(fl)}: ${q}</span>`)
        .join('');
      return `<tr>
        <td>#${idx + 1}</td>
        <td><strong>${escapeHtml(o.name)}</strong> <span style="color:#64748B;font-size:10px">(${escapeHtml(o.roleBadge)})</span></td>
        <td class="num">${o.qty}</td>
        <td class="num">${o.ordersCount}</td>
        <td class="num">${share}%</td>
        <td>${topFloors || '—'}</td>
        <td>${topTables || '—'}</td>
        <td class="num">${canViewRevenue ? `Rs. ${o.revenue.toLocaleString()}` : '••••'}</td>
      </tr>`;
    })
    .join('');

  const floorRowsHtml = item.byFloor
    .map(
      (f) => `<tr>
        <td><strong>${escapeHtml(f.floor)}</strong></td>
        <td class="num">${f.qty}</td>
        <td class="num">${f.ordersCount}</td>
        <td class="num">${canViewRevenue ? `Rs. ${f.revenue.toLocaleString()}` : '••••'}</td>
      </tr>`
    )
    .join('');

  const tableRowsHtml = item.byTable
    .map(
      (t) => `<tr>
        <td><strong>${escapeHtml(t.table)}</strong></td>
        <td>${escapeHtml(t.floor)}</td>
        <td class="num">${t.qty}</td>
        <td class="num">${t.ordersCount}</td>
        <td class="num">${canViewRevenue ? `Rs. ${t.revenue.toLocaleString()}` : '••••'}</td>
      </tr>`
    )
    .join('');

  const body = `
    <div class="hdr">
      <div>
        <div class="brand">SULTAN RESTAURANT — ITEM PUNCH & ORDER TAKER REPORT</div>
        <div class="sub">Item: ${escapeHtml(item.name)} • Period: ${escapeHtml(scopeLabel)} (${filterMode === 'order_takers_only' ? 'Order Takers Only' : 'All Staff'})</div>
      </div>
      <div class="meta">Printed: ${escapeHtml(new Date().toLocaleString())}</div>
    </div>

    <div class="kpis">
      <div class="kpi"><div class="kpi-lbl">Selected Item</div><div class="kpi-val">${escapeHtml(item.name)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Total Qty Ordered</div><div class="kpi-val">${totalQty}</div></div>
      <div class="kpi"><div class="kpi-lbl">Paid Bills Count</div><div class="kpi-val">${totalOrders}</div></div>
      <div class="kpi"><div class="kpi-lbl">Total Revenue</div><div class="kpi-val">${canViewRevenue ? `Rs. ${totalRev.toLocaleString()}` : '••••'}</div></div>
    </div>

    <h3>1. Order Taker-Wise Punch Breakdown (${filteredOts.length})</h3>
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Order Taker</th>
          <th class="num">Qty Punched</th>
          <th class="num">Bills</th>
          <th class="num">Share %</th>
          <th>Floor Breakdown</th>
          <th>Table Breakdown</th>
          <th class="num">Revenue</th>
        </tr>
      </thead>
      <tbody>
        ${otRowsHtml || '<tr><td colspan="8">No records for selected filter.</td></tr>'}
        <tr class="tot">
          <td colspan="2">GRAND TOTAL</td>
          <td class="num">${totalQty}</td>
          <td class="num">${totalOrders}</td>
          <td class="num">100%</td>
          <td colspan="2"></td>
          <td class="num">${canViewRevenue ? `Rs. ${totalRev.toLocaleString()}` : '••••'}</td>
        </tr>
      </tbody>
    </table>

    <h3>2. Floor-Wise Breakdown</h3>
    <table>
      <thead>
        <tr><th>Floor / Channel</th><th class="num">Qty</th><th class="num">Bills</th><th class="num">Revenue</th></tr>
      </thead>
      <tbody>${floorRowsHtml || '<tr><td colspan="4">—</td></tr>'}</tbody>
    </table>

    <h3>3. Table-Wise Breakdown</h3>
    <table>
      <thead>
        <tr><th>Table / Channel</th><th>Floor</th><th class="num">Qty</th><th class="num">Bills</th><th class="num">Revenue</th></tr>
      </thead>
      <tbody>${tableRowsHtml || '<tr><td colspan="5">—</td></tr>'}</tbody>
    </table>
  `;

  await openPrintableHtmlReport(`Item Report - ${item.name}`, body);
}
