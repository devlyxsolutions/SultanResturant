import type { Floor, Invoice, OrderItem, Table } from '../store/restaurantStore';

export type ColdDrinkSlot = 'waterSmall' | 'waterLarge' | 'softDrinkTin' | 'softDrink15L';

export interface ItemOrderStat {
  key: string;
  name: string;
  qty: number;
  ordersCount: number;
  revenue: number;
  floors: Record<string, number>;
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

  // Name-based exact fallback (covers custom/edited menu IDs without ever false-matching juices/teas)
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

/**
 * Aggregates paid/settled invoices into per-item order counts, bill counts, revenue,
 * and per-floor distribution, sorted by Most Ordered (qty DESC, revenue DESC).
 */
export function buildItemOrderAnalytics(
  invoices: Invoice[] | null | undefined,
  tables?: Table[] | null
): ItemOrderAnalyticsResult {
  const tableById = new Map<string, Table>();
  for (const t of tables || []) {
    if (t && t.id) tableById.set(t.id, t);
  }

  const map = new Map<string, ItemOrderStat>();
  let totalUnitsSold = 0;
  let totalPaidInvoices = 0;
  let totalRevenue = 0;

  for (const inv of invoices || []) {
    if (!isPaidSettledInvoice(inv)) continue;
    totalPaidInvoices++;
    const floorLabel = resolveInvoiceFloorLabel(inv, tableById);
    const seenKeysInInvoice = new Set<string>();

    for (const it of inv.items || []) {
      if (!it) continue;
      const qty = Number(it.qty || 0);
      if (!(qty > 0)) continue;
      const name = String(it.name || 'Item').trim() || 'Item';
      const key = name.toLowerCase().replace(/\s+/g, ' ');
      const lineRev = Math.round(Number(it.price || 0) * qty);

      let entry = map.get(key);
      if (!entry) {
        entry = {
          key,
          name,
          qty: 0,
          ordersCount: 0,
          revenue: 0,
          floors: {},
        };
        map.set(key, entry);
      }

      entry.qty += qty;
      entry.revenue += lineRev;
      entry.floors[floorLabel] = (entry.floors[floorLabel] || 0) + qty;
      if (!seenKeysInInvoice.has(key)) {
        entry.ordersCount += 1;
        seenKeysInInvoice.add(key);
      }

      totalUnitsSold += qty;
      totalRevenue += lineRev;
    }
  }

  const items = Array.from(map.values()).sort(
    (a, b) => b.qty - a.qty || b.revenue - a.revenue || a.name.localeCompare(b.name)
  );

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

  // Pre-seed real configured floors (excluding legacy Main Hall if empty) in clean order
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

  // Keep seeded floors + Takeaway/Delivery/any other floor that actually had drinks sold
  const rows = floorOrder
    .map((fl) => rowMap.get(fl)!)
    .filter((r) => r && (r.totalQty > 0 || seedFloors.includes(r.floor)));

  return { rows, totals };
}
