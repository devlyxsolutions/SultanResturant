import { Platform } from 'react-native';
import { SULTAN_LOGO_BASE64 } from '../constants/logoBase64';
import { getTableFloor } from '../constants/floors';
import { getActiveServerHttpUrl } from '../services/syncService';
import type { CancelledOrderLog, Invoice, SalesReturn, StaffMember, Table, Ticket } from '../store/restaurantStore';
import type { ChillerHandoverRecord, DamageRecord, Expense, InventoryItem } from '../store/opsStore';
import {
  getShiftCashTipsTotal,
  type CashDenominations,
  type CashierDrawerEntry,
  type CashierTipEntry,
  type ShiftRecord,
} from '../store/shiftStore';
import type { PlaylandTicket } from '../store/playlandStore';
import type { CashEntry, ConsumptionEntry, KitchenSession, ManualUsage } from '../types/kitchen';
import {
  buildFloorColdDrinksSummary,
  buildItemOrderAnalytics,
  type FloorColdDrinksSummary,
  type ItemOrderAnalyticsResult,
} from './itemAnalytics';

export const PKR_DENOMINATION_META: {
  key: keyof CashDenominations;
  label: string;
  shortLabel: string;
  value: number;
  color: string;
}[] = [
  { key: 'd5000', label: '5,000', shortLabel: '5000', value: 5000, color: '#78350F' },
  { key: 'd1000', label: '1,000', shortLabel: '1000', value: 1000, color: '#1E3A8A' },
  { key: 'd500', label: '500', shortLabel: '500', value: 500, color: '#065F46' },
  { key: 'd100', label: '100', shortLabel: '100', value: 100, color: '#991B1B' },
  { key: 'd50', label: '50', shortLabel: '50', value: 50, color: '#6B21A8' },
  { key: 'd20', label: '20', shortLabel: '20', value: 20, color: '#C2410C' },
  { key: 'd10', label: '10', shortLabel: '10', value: 10, color: '#15803D' },
  { key: 'coins', label: 'Coins', shortLabel: 'Coins', value: 1, color: '#475569' },
];

export interface FormattedDenomLine {
  key: keyof CashDenominations;
  label: string;
  shortLabel: string;
  count: number;
  unitValue: number;
  subtotal: number;
  color: string;
}

export function hasAnyDenominationCount(denoms?: Partial<CashDenominations> | null): boolean {
  if (!denoms || typeof denoms !== 'object') return false;
  return PKR_DENOMINATION_META.some((m) => Number(denoms[m.key] || 0) > 0);
}

export function formatDenominationBreakdownLines(
  denoms?: Partial<CashDenominations> | null
): FormattedDenomLine[] {
  if (!denoms || typeof denoms !== 'object') return [];
  const out: FormattedDenomLine[] = [];
  for (const m of PKR_DENOMINATION_META) {
    const count = Math.max(0, Math.round(Number(denoms[m.key] || 0)));
    if (count > 0) {
      out.push({
        key: m.key,
        label: m.label,
        shortLabel: m.shortLabel,
        count,
        unitValue: m.value,
        subtotal: count * m.value,
        color: m.color,
      });
    }
  }
  return out;
}

export function sumCashierDenominations(
  entries: ({ denominations?: CashDenominations | null } | null | undefined)[]
): CashDenominations | undefined {
  const acc: CashDenominations = {
    d5000: 0,
    d1000: 0,
    d500: 0,
    d100: 0,
    d50: 0,
    d20: 0,
    d10: 0,
    coins: 0,
  };
  let any = false;
  for (const row of entries || []) {
    const d = row?.denominations;
    if (!d) continue;
    for (const m of PKR_DENOMINATION_META) {
      const cnt = Math.max(0, Math.round(Number(d[m.key] || 0)));
      if (cnt > 0) {
        acc[m.key] += cnt;
        any = true;
      }
    }
  }
  return any ? acc : undefined;
}

export interface CashierShiftSummaryRow {
  cashierKey: string;
  cashierId: string;
  cashierName: string;
  username?: string;
  assignedFloors: string[];
  openingFloat: number;
  hasExplicitDrawer: boolean;
  openedAt?: number;
  drawerStatus: 'open' | 'closed';
  closedAt?: number;
  closedBy?: string;
  actualCountedCash?: number;
  denominations?: CashDenominations;
  cashVariance?: number;
  varianceType?: 'balanced' | 'shortage' | 'overage';
  closingNotes?: string;
  ordersCount: number;
  restaurantOrdersCount?: number;
  restaurantSales?: number;
  restaurantCashSales?: number;
  restaurantCardSales?: number;
  restaurantOnlineSales?: number;
  restaurantReferenceSales?: number;
  playlandTicketsCount?: number;
  playlandSales?: number;
  playlandCashSales?: number;
  playlandCardSales?: number;
  playlandOnlineSales?: number;
  playlandReferenceSales?: number;
  cashSales: number;
  cardSales: number;
  onlineSales: number;
  referenceSales: number;
  totalSales: number;
  discounts: number;
  cashTips?: number;
  expectedCash: number;
}

export interface FloorChannelSummaryRow {
  label: string;
  ordersCount: number;
  revenue: number;
}

export interface DishProductionRow {
  name: string;
  station: 'main' | 'juice';
  qty: number;
  revenue: number;
  kotCount: number;
}

export interface IngredientConsumptionRow {
  itemId: string;
  name: string;
  unit: string;
  recipeQty: number;
  manualDelta: number;
  netQty: number;
  estCost: number;
}

export interface KitchenAnalyticsSummary {
  windowLabel: string;
  startAt: number;
  endAt: number;
  totalKots: number;
  mainKots: number;
  juiceKots: number;
  addOnKots: number;
  cancelKots: number;
  totalItemsPrepared: number;
  mainItemsPrepared: number;
  juiceItemsPrepared: number;
  avgPrepMins: number;
  prepSampleCount: number;
  consumptionEntriesCount: number;
  theoreticalFoodCost: number;
  consumptionRevenue: number;
  manualUsageCount: number;
  spoilageSpillCount: number;
  recookCount: number;
  kitchenCashSpent: number;
  kitchenCashEntries: CashEntry[];
  sessions: KitchenSession[];
  chillerHandovers: ChillerHandoverRecord[];
  damages: DamageRecord[];
  totalDamageLoss: number;
  cancelledLogs: CancelledOrderLog[];
  cancelledAmount: number;
  dishes: DishProductionRow[];
  ingredients: IngredientConsumptionRow[];
  manualEntries: ManualUsage[];
}

export interface FullShiftDetailedReport {
  shift: ShiftRecord;
  startAt: number;
  endAt: number;
  grossSubTotal: number;
  totalDiscounts: number;
  totalTax: number;
  praTaxTotal: number;
  praTaxBillsCount: number;
  totalServiceCharge: number;
  serviceChargeBillsCount: number;
  totalExtraCharge: number;
  netRevenue: number;
  restaurantRevenue?: number;
  playlandRevenue?: number;
  playlandCashSales?: number;
  playlandTicketsCount?: number;
  cashSales: number;
  cardSales: number;
  onlineSales: number;
  referenceSales: number;
  returnsCount: number;
  returnsTotal: number;
  cashExpenses: Expense[];
  allExpenses: Expense[];
  cashierTips?: CashierTipEntry[];
  cashTipsTotal?: number;
  cashPayouts: number;
  totalExpenses: number;
  totalOpeningFloat: number;
  expectedCash: number;
  countedCash?: number;
  variance?: number;
  invoices: Invoice[];
  playlandTickets?: PlaylandTicket[];
  cashierReport: ReturnType<typeof computeCashierWiseShiftReport>;
  floorBreakdown: FloorChannelSummaryRow[];
  topDishes: { name: string; qty: number; revenue: number }[];
  itemOrderAnalytics: ItemOrderAnalyticsResult;
  floorColdDrinks: FloorColdDrinksSummary;
  kitchen: KitchenAnalyticsSummary;
}

export function normalizeCashierPersonKey(val?: string | null): string {
  if (!val) return '';
  return String(val)
    .replace(/\s*\((order taker|waiter|pos|staff|cashier|manager|floor manager|admin|administration|duty manager|kitchen|juice bar)\)\s*/gi, '')
    .trim()
    .toLowerCase();
}

export interface CashierIdentityKeys {
  staffIds: Set<string>;
  nameKeys: Set<string>;
  displayName: string;
}

/**
 * Builds normalized ID/username/name keys for matching invoices and shift drawer rows
 * strictly to the logged-in cashier account.
 */
export function buildCashierIdentityKeys(
  user?: { id?: string | null; staffId?: string | null; name?: string | null; username?: string | null } | null,
  activeStaffRecord?: Partial<StaffMember> | null
): CashierIdentityKeys {
  const staffIds = new Set<string>();
  const nameKeys = new Set<string>();

  [activeStaffRecord?.id, user?.staffId, user?.id].forEach((val) => {
    const clean = String(val || '').trim();
    if (clean) staffIds.add(clean);
  });

  [
    activeStaffRecord?.name,
    user?.name,
    activeStaffRecord?.username,
    user?.username,
  ].forEach((val) => {
    const k = normalizeCashierPersonKey(val);
    if (k) nameKeys.add(k);
    const raw = String(val || '').trim().toLowerCase();
    if (raw) nameKeys.add(raw);
  });

  const displayName =
    (activeStaffRecord?.name || user?.name || 'Cashier')
      .replace(/\s*\([^)]*\)\s*$/g, '')
      .trim() || 'Cashier';

  return { staffIds, nameKeys, displayName };
}

/**
 * Matches whether an invoice was billed/collected by the given cashier identity,
 * aligned with computeCashierWiseShiftReport's invoice attribution.
 */
export function doesInvoiceBelongToCashier(
  inv: Invoice | null | undefined,
  identity: CashierIdentityKeys,
  fallbackShiftCashierName?: string | null
): boolean {
  if (!inv) return false;
  const invCashierId = String((inv as { cashierId?: string }).cashierId || '').trim();
  if (invCashierId && identity.staffIds.has(invCashierId)) return true;

  const rawCashier = inv.cashier || inv.server || fallbackShiftCashierName || '';
  const invKey = normalizeCashierPersonKey(rawCashier);
  return Boolean(invKey && identity.nameKeys.has(invKey));
}

export function doesCashierRowMatchIdentity(
  row: Partial<CashierShiftSummaryRow> | null | undefined,
  identity: CashierIdentityKeys
): boolean {
  if (!row) return false;
  const rowId = String(row.cashierId || '').trim();
  if (rowId && identity.staffIds.has(rowId)) return true;
  const rowUser = String(row.username || '').trim().toLowerCase();
  if (rowUser && identity.nameKeys.has(rowUser)) return true;
  const rowKey = String(row.cashierKey || '').trim().toLowerCase();
  if (rowKey && identity.nameKeys.has(rowKey)) return true;
  const rowNameKey = normalizeCashierPersonKey(row.cashierName);
  return Boolean(rowNameKey && identity.nameKeys.has(rowNameKey));
}

/**
 * Strictly identifies a dedicated Cashier staff member / account.
 * NEVER matches Admin, Administration, Manager, Floor Manager, Order Taker, Kitchen, or Juice Bar.
 */
export function isDedicatedCashierStaff(
  member?: Partial<StaffMember> | null,
  user?: { role?: string | null; customRoleId?: string | null } | null,
  roles?: { id?: string; name?: string; baseRole?: string }[]
): boolean {
  const customRoleId = String(member?.customRoleId || user?.customRoleId || '').trim().toLowerCase();
  if (customRoleId === 'role-cashier') return true;
  if (customRoleId && customRoleId !== 'role-cashier') {
    const matchedRole = Array.isArray(roles)
      ? roles.find((r) => r && String(r.id || '').trim().toLowerCase() === customRoleId)
      : undefined;
    if (matchedRole) {
      const rName = String(matchedRole.name || '').trim().toLowerCase();
      return rName === 'cashier' || rName.includes('cashier');
    }
    // Custom role explicitly assigned (e.g. role-mwrhvpux-354 "Administration", role-admin, role-manager, role-waiter):
    // NEVER treat non-cashier custom roles as Cashier!
    return false;
  }

  const mRole = String(member?.role || '').trim().toLowerCase();
  const uRole = String(user?.role || '').trim().toLowerCase();
  const desig = String(member?.designation || '').trim().toLowerCase();

  if (
    mRole.includes('admin') ||
    uRole === 'admin' ||
    mRole === 'manager' ||
    mRole.includes('floor') ||
    mRole.includes('waiter') ||
    mRole.includes('order') ||
    mRole.includes('kitchen') ||
    mRole.includes('juice') ||
    mRole.includes('playland')
  ) {
    return false;
  }

  return mRole === 'cashier' || uRole === 'cashier' || desig === 'cashier' || desig.includes('cashier');
}

/**
 * Returns ONLY Active staff members whose assigned role is strictly Cashier.
 * Prevents Administration (e.g. Mubashir), Admin, Kitchen, Waiters, or Inactive staff from appearing in Cashier lists.
 */
export function filterCashierStaffList(
  staff: StaffMember[] = [],
  roles?: { id?: string; name?: string; baseRole?: string }[]
): StaffMember[] {
  const active = (Array.isArray(staff) ? staff : []).filter(
    (s) => s && s.id && s.status !== 'Inactive' && s.hasSystemAccess !== false
  );
  const dedicatedCashiers = active.filter((s) => isDedicatedCashierStaff(s, null, roles));
  if (dedicatedCashiers.length > 0) return dedicatedCashiers;
  return active.filter((s) => {
    const r = String(s.role || '').toLowerCase();
    return r === 'cashier' || r === 'manager';
  });
}

/**
 * Unified Operational Business-Day Boundary (Midnight Cross-Over Safe):
 * - While a shift is OPEN (even past 12:00 AM midnight), the business day stays anchored at activeShift.openedAt
 *   so post-midnight bills continue seamlessly inside that shift and NEVER reset at 12:00 AM.
 * - Once a shift closes (even at 1:30 AM after midnight), operationalDayStartAt / lastClosedAt + 1 starts the
 *   new day at strictly Rs. 0 sales so yesterday's late-night bills never bleed into Today!
 */
export function getEffectiveBusinessDayStart(params: {
  activeShift?: ShiftRecord | null;
  shifts?: ShiftRecord[] | null;
  operationalDayStartAt?: number;
  invoiceSequenceDayStartAt?: number;
  tables?: Table[] | null;
  invoices?: Invoice[] | null;
  now?: number;
}): number {
  const now = Number(params.now || Date.now());
  const d = new Date(now);
  const calendarMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const explicitReset = Number(params.operationalDayStartAt || 0);

  const openShift =
    (params.activeShift && params.activeShift.status === 'open' ? params.activeShift : null) ||
    (Array.isArray(params.shifts) ? params.shifts.find((s) => s && s.status === 'open') || null : null);
  if (openShift && Number(openShift.openedAt || 0) > 0) {
    return Number(openShift.openedAt);
  }

  let latestClosedAfterMidnight = 0;
  if (Array.isArray(params.shifts)) {
    for (const s of params.shifts) {
      if (!s || s.status === 'open') continue;
      const closedAt = Number(s.closedAt || 0);
      if (closedAt >= calendarMidnight && closedAt > latestClosedAfterMidnight) {
        latestClosedAfterMidnight = closedAt + 1;
      }
    }
  }

  // Irregular Late-Night Service Continuity (00:00-04:59 AM when staff operated past 12 AM without an open shift):
  // Keep yesterday's anchor while tables are still occupied/billed or bills settled within the last 6 hours.
  if (d.getHours() < 5 && latestClosedAfterMidnight === 0 && explicitReset < calendarMidnight) {
    const curSeqStart = Number(params.invoiceSequenceDayStartAt || 0);
    if (curSeqStart > 0 && curSeqStart < calendarMidnight && now - curSeqStart < 24 * 3600 * 1000) {
      const hasLateActivity =
        (Array.isArray(params.tables) && params.tables.some((t) => t && (t.status === 'occupied' || t.status === 'billed'))) ||
        (Array.isArray(params.invoices) &&
          params.invoices.some((inv) => {
            if (!inv || inv.status === 'voided' || inv.status === 'refunded' || inv.isUnpaidBill || inv.status === 'unpaid') {
              return false;
            }
            const ts = Number(inv.timeSettled || inv.timePlaced || 0);
            return ts >= curSeqStart && now - ts <= 6 * 3600 * 1000;
          }));
      if (hasLateActivity) {
        return Math.max(curSeqStart, explicitReset);
      }
    }
  }

  return Math.max(calendarMidnight, explicitReset, latestClosedAfterMidnight);
}

/**
 * Midnight Cross-Over Descriptor (Phase 2 #6):
 * Clearly reports whether the current "Today" Operational Day belongs to a running shift
 * that started before 12:00 AM midnight so Reports & Invoices never confuse calendar day vs shift day,
 * and computes a non-overlapping "Yesterday" window (never leaving a 12:00 AM - 01:30 AM black hole
 * after a late-night shift closes!).
 */
export function getOperationalDayDescriptor(params: {
  activeShift?: ShiftRecord | null;
  shifts?: ShiftRecord[] | null;
  operationalDayStartAt?: number;
  now?: number;
}): {
  startAt: number;
  yesterdayStart: number;
  yesterdayEnd: number;
  spansMidnight: boolean;
  hasOpenShift: boolean;
  shiftId: string | null;
  todayChipLabel: string;
  bannerText: string;
} {
  const now = Number(params.now || Date.now());
  const d = new Date(now);
  const calendarMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const startAt = getEffectiveBusinessDayStart(params);

  const openShift =
    (params.activeShift && params.activeShift.status === 'open' ? params.activeShift : null) ||
    (Array.isArray(params.shifts) ? params.shifts.find((s) => s && s.status === 'open') || null : null);

  const spansMidnight = Boolean(openShift && Number(openShift.openedAt || 0) > 0 && Number(openShift.openedAt) < calendarMidnight);
  const opAnchorMidnight = (() => {
    const od = new Date(startAt);
    return new Date(od.getFullYear(), od.getMonth(), od.getDate()).getTime();
  })();

  let latestClosedPostMidnightShift: ShiftRecord | null = null;
  if (!openShift && Array.isArray(params.shifts)) {
    for (const s of params.shifts) {
      if (!s || s.status === 'open') continue;
      const closedAt = Number(s.closedAt || 0);
      if (closedAt >= calendarMidnight && (!latestClosedPostMidnightShift || closedAt > Number(latestClosedPostMidnightShift.closedAt || 0))) {
        latestClosedPostMidnightShift = s;
      }
    }
  }

  let yesterdayStart: number;
  let yesterdayEnd: number;
  if (spansMidnight) {
    yesterdayStart = opAnchorMidnight - dayMs;
    yesterdayEnd = Math.max(yesterdayStart, startAt - 1);
  } else if (latestClosedPostMidnightShift && Number(latestClosedPostMidnightShift.openedAt || 0) < calendarMidnight) {
    const prevOpAnchor = new Date(Number(latestClosedPostMidnightShift.openedAt));
    const prevCalMidnight = new Date(prevOpAnchor.getFullYear(), prevOpAnchor.getMonth(), prevOpAnchor.getDate()).getTime();
    let prevDayShiftCutover = prevCalMidnight;
    for (const s of params.shifts || []) {
      if (!s || s.status === 'open' || s.id === latestClosedPostMidnightShift.id) continue;
      const sOpen = Number(s.openedAt || 0);
      const sClose = Number(s.closedAt || 0);
      // If an even earlier shift ran past the previous midnight and closed before the latest yesterday shift opened,
      // Yesterday starts strictly after that earlier close so double-late-night shifts never overlap.
      if (sOpen < prevCalMidnight && sClose >= prevCalMidnight && sClose < Number(latestClosedPostMidnightShift.openedAt || 0)) {
        prevDayShiftCutover = Math.max(prevDayShiftCutover, sClose + 1);
      }
    }
    yesterdayStart = prevDayShiftCutover;
    yesterdayEnd = Math.max(yesterdayStart, startAt - 1);
  } else {
    yesterdayStart = calendarMidnight - dayMs;
    yesterdayEnd = calendarMidnight - 1;
  }

  const openTimeStr = openShift?.openedAt
    ? new Date(openShift.openedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';
  const openDateStr = openShift?.openedAt
    ? new Date(openShift.openedAt).toLocaleDateString('en-PK', { day: '2-digit', month: 'short' })
    : '';

  const todayChipLabel = spansMidnight
    ? 'Today (Op. Day • Post-Midnight)'
    : openShift
      ? 'Today (Active Shift)'
      : 'Today';

  const bannerText = spansMidnight && openShift
    ? `Operational Day (${openShift.id} • opened ${openDateStr} ${openTimeStr} — includes post-midnight sales until shift close)`
    : openShift
      ? `Operational Day (${openShift.id} • opened ${openTimeStr})`
      : `Operational Day (${d.toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' })})`;

  return {
    startAt,
    yesterdayStart,
    yesterdayEnd,
    spansMidnight,
    hasOpenShift: Boolean(openShift),
    shiftId: openShift ? openShift.id : null,
    todayChipLabel,
    bannerText,
  };
}

/**
 * Matches whether a paid invoice belongs to a given ShiftRecord.
 * Uses explicit invoice.shiftId when tagged (v91+), falling back cleanly to [openedAt, closedAt] for legacy invoices.
 */
export function doesInvoiceBelongToShift(
  inv: Invoice | null | undefined,
  shift: ShiftRecord | null | undefined
): boolean {
  if (!inv || !shift) return false;
  if (inv.status === 'voided' || inv.status === 'refunded' || inv.isUnpaidBill || inv.status === 'unpaid') return false;
  if (inv.shiftId) {
    return inv.shiftId === shift.id;
  }
  const startT = Number(shift.openedAt || 0);
  const endT = shift.status === 'open' || !shift.closedAt ? Number.MAX_SAFE_INTEGER : Number(shift.closedAt);
  const t = Number(inv.timeSettled || inv.timePlaced || 0);
  return t >= startT && t <= endT;
}

/**
 * Checks whether a Playland ticket is settled/paid (excludes unpaid pending bills & refunded tickets).
 */
export function isPaidPlaylandTicket(ticket: PlaylandTicket | null | undefined): boolean {
  if (!ticket || !ticket.id) return false;
  if (ticket.status === 'refunded') return false;
  if (ticket.billStatus === 'pending' || ticket.billStatus === 'refunded') return false;
  return true;
}

/**
 * Matches whether a PAID Playland ticket belongs to a given ShiftRecord.
 * Uses explicit ticket.shiftId when stamped, otherwise matches paidAt/issuedAt within [openedAt, closedAt].
 */
export function doesPlaylandTicketBelongToShift(
  ticket: PlaylandTicket | null | undefined,
  shift: ShiftRecord | null | undefined
): boolean {
  if (!isPaidPlaylandTicket(ticket) || !shift) return false;
  const startT = Number(shift.openedAt || 0);
  const endT = shift.status === 'open' || !shift.closedAt ? Number.MAX_SAFE_INTEGER : Number(shift.closedAt);
  const t = Number(ticket!.paidAt || ticket!.issuedAt || 0);
  // Hard sanity guard: a ticket paid BEFORE this shift opened (e.g., previous day's ticket with stale shiftId)
  // can NEVER belong to this shift — while post-midnight tickets inside an open shift (t >= startT) ALWAYS belong!
  if (t > 0 && startT > 0 && t < startT - 60000) return false;
  if (ticket!.shiftId) {
    return ticket!.shiftId === shift.id;
  }
  return t >= startT && t <= endT;
}

/**
 * Matches whether a Playland ticket was collected/issued by the given cashier identity.
 */
export function doesPlaylandTicketBelongToCashier(
  ticket: PlaylandTicket | null | undefined,
  identity: CashierIdentityKeys,
  fallbackShiftCashierName?: string | null
): boolean {
  if (!ticket) return false;
  const rawCashier = ticket.paidBy || ticket.issuedBy || fallbackShiftCashierName || '';
  const key = normalizeCashierPersonKey(rawCashier);
  return Boolean(key && identity.nameKeys.has(key));
}

export function getEffectiveShiftDrawers(shift: ShiftRecord | null | undefined): CashierDrawerEntry[] {
  if (!shift) return [];
  const list: CashierDrawerEntry[] = Array.isArray(shift.cashierDrawers)
    ? shift.cashierDrawers.filter((d) => Boolean(d && (d.cashierId || d.cashierName)))
    : [];

  const openerKey = normalizeCashierPersonKey(shift.cashierName);
  const openerExists = list.some(
    (d) =>
      (shift.cashierId && d.cashierId === shift.cashierId) ||
      (openerKey && normalizeCashierPersonKey(d.cashierName) === openerKey)
  );

  if (!openerExists && (shift.cashierId || shift.cashierName)) {
    return [
      {
        cashierId: shift.cashierId || `cashier_${openerKey || 'main'}`,
        cashierName: shift.cashierName || 'Main Cashier',
        openingFloat: Number(shift.openingFloat || 0),
        openedAt: shift.openedAt || Date.now(),
        updatedAt: shift.updatedAt || shift.openedAt || Date.now(),
      },
      ...list,
    ];
  }
  return list;
}

export function getTotalShiftOpeningFloat(shift: ShiftRecord | null | undefined): number {
  if (!shift) return 0;
  const drawers = getEffectiveShiftDrawers(shift);
  if (drawers.length === 0) return Number(shift.openingFloat || 0);
  return drawers.reduce((sum, d) => sum + Number(d.openingFloat || 0), 0);
}

export function getCashierDrawerInShift(
  shift: ShiftRecord | null | undefined,
  cashierId?: string | null,
  cashierName?: string | null,
  username?: string | null
): CashierDrawerEntry | null {
  if (!shift) return null;
  const cleanId = (cashierId || '').trim();
  const cleanName = normalizeCashierPersonKey(cashierName);
  const cleanUser = (username || '').trim().toLowerCase();
  const drawers = getEffectiveShiftDrawers(shift);

  return (
    drawers.find((d) => {
      if (cleanId && d.cashierId && d.cashierId === cleanId) return true;
      if (cleanUser && d.username && d.username.trim().toLowerCase() === cleanUser) return true;
      if (cleanName && normalizeCashierPersonKey(d.cashierName) === cleanName) return true;
      return false;
    }) || null
  );
}

export function hasCashierOpenedDrawerInShift(
  shift: ShiftRecord | null | undefined,
  cashierId?: string | null,
  cashierName?: string | null,
  username?: string | null
): boolean {
  return Boolean(getCashierDrawerInShift(shift, cashierId, cashierName, username));
}

export function getStaffAssignedFloors(member?: StaffMember | null): string[] {
  if (!member) return [];
  const zones =
    Array.isArray(member.assignedZones) && member.assignedZones.length > 0
      ? member.assignedZones
      : member.assignedZone
        ? [member.assignedZone]
        : [];
  const clean = zones
    .map((z) => String(z || '').trim())
    .filter((z) => Boolean(z) && z.toLowerCase() !== 'all' && z.toLowerCase() !== 'all floors');
  return Array.from(new Set(clean));
}

export function computeCashierWiseShiftReport(
  shift: ShiftRecord | null | undefined,
  invoices: Invoice[] = [],
  staff: StaffMember[] = [],
  playlandTickets: PlaylandTicket[] = []
): {
  rows: CashierShiftSummaryRow[];
  totalOpeningFloat: number;
  totalCashSales: number;
  totalCardSales: number;
  totalOnlineSales: number;
  totalReferenceSales: number;
  totalPlaylandSales: number;
  totalPlaylandCashSales: number;
  totalPlaylandTicketsCount: number;
  totalSales: number;
  totalOrders: number;
  totalDiscounts: number;
  totalCountedCash: number;
  hasAnyClosedDrawerCount: boolean;
  openDrawersCount: number;
  closedDrawersCount: number;
} {
  if (!shift) {
    return {
      rows: [],
      totalOpeningFloat: 0,
      totalCashSales: 0,
      totalCardSales: 0,
      totalOnlineSales: 0,
      totalReferenceSales: 0,
      totalPlaylandSales: 0,
      totalPlaylandCashSales: 0,
      totalPlaylandTicketsCount: 0,
      totalSales: 0,
      totalOrders: 0,
      totalDiscounts: 0,
      totalCountedCash: 0,
      hasAnyClosedDrawerCount: false,
      openDrawersCount: 0,
      closedDrawersCount: 0,
    };
  }

  const byKey = new Map<string, CashierShiftSummaryRow>();

  const findStaffForCashier = (id?: string, name?: string, username?: string): StaffMember | undefined => {
    if (id) {
      const byId = staff.find((s) => s && s.id === id);
      if (byId) return byId;
    }
    if (username) {
      const u = username.trim().toLowerCase();
      const byU = staff.find((s) => s && s.username && s.username.trim().toLowerCase() === u);
      if (byU) return byU;
    }
    const n = normalizeCashierPersonKey(name);
    if (n) {
      const candidates = staff.filter(
        (s) => s && (normalizeCashierPersonKey(s.name) === n || (s.username && s.username.trim().toLowerCase() === n))
      );
      if (candidates.length > 0) {
        // Strictly prefer Active Cashiers over Inactive / Kitchen homonyms (e.g. Ahsan Cashier vs Ahsan Inactive Kitchen)
        return (
          candidates.find((s) => s.status !== 'Inactive' && isDedicatedCashierStaff(s)) ||
          candidates.find((s) => s.status !== 'Inactive' && s.hasSystemAccess !== false) ||
          candidates.find((s) => s.status !== 'Inactive') ||
          candidates[0]
        );
      }
    }
    return undefined;
  };

  const drawers = getEffectiveShiftDrawers(shift);
  for (const d of drawers) {
    const matched = findStaffForCashier(d.cashierId, d.cashierName, d.username);
    // Skip accidental 0-float drawers attached to non-cashier administrative roles (e.g. Administration Mubashir)
    if (matched && !isDedicatedCashierStaff(matched) && Number(d.openingFloat || 0) === 0 && d.cashierId !== shift.cashierId) {
      continue;
    }
    const key = normalizeCashierPersonKey(matched?.name || d.cashierName) || d.cashierId || 'cashier';
    const floors =
      Array.isArray(d.assignedFloors) && d.assignedFloors.length > 0
        ? d.assignedFloors
        : getStaffAssignedFloors(matched);
    const isDrawerClosed = d.status === 'closed' || shift.status !== 'open';
    byKey.set(key, {
      cashierKey: key,
      cashierId: d.cashierId || matched?.id || key,
      cashierName: (d.cashierName || matched?.name || 'Cashier').replace(/\s*\([^)]*\)\s*$/g, '').trim(),
      username: d.username || matched?.username,
      assignedFloors: floors,
      openingFloat: Number(d.openingFloat || 0),
      hasExplicitDrawer: true,
      openedAt: d.openedAt,
      drawerStatus: isDrawerClosed ? 'closed' : 'open',
      closedAt: d.closedAt,
      closedBy: d.closedBy,
      actualCountedCash: typeof d.actualCountedCash === 'number' ? d.actualCountedCash : undefined,
      denominations:
        d.denominations && hasAnyDenominationCount(d.denominations)
          ? d.denominations
          : drawers.length === 1 && shift.status !== 'open' && shift.denominations && hasAnyDenominationCount(shift.denominations)
            ? shift.denominations
            : undefined,
      closingNotes: d.closingNotes,
      ordersCount: 0,
      restaurantOrdersCount: 0,
      restaurantSales: 0,
      restaurantCashSales: 0,
      restaurantCardSales: 0,
      restaurantOnlineSales: 0,
      restaurantReferenceSales: 0,
      playlandTicketsCount: 0,
      playlandSales: 0,
      playlandCashSales: 0,
      playlandCardSales: 0,
      playlandOnlineSales: 0,
      playlandReferenceSales: 0,
      cashSales: 0,
      cardSales: 0,
      onlineSales: 0,
      referenceSales: 0,
      totalSales: 0,
      discounts: 0,
      expectedCash: Number(d.openingFloat || 0),
    });
  }

  const getOrCreateCashierRow = (rawCashierName: string): CashierShiftSummaryRow => {
    const normKey = normalizeCashierPersonKey(rawCashierName) || 'cashier';
    let row = byKey.get(normKey);
    if (!row) {
      const matched = findStaffForCashier(undefined, rawCashierName, normKey);
      const displayName = (matched?.name || rawCashierName).replace(/\s*\([^)]*\)\s*$/g, '').trim() || 'Cashier';
      row = {
        cashierKey: normKey,
        cashierId: matched?.id || normKey,
        cashierName: displayName,
        username: matched?.username,
        assignedFloors: getStaffAssignedFloors(matched),
        openingFloat: 0,
        hasExplicitDrawer: false,
        drawerStatus: shift.status !== 'open' ? 'closed' : 'open',
        ordersCount: 0,
        restaurantOrdersCount: 0,
        restaurantSales: 0,
        restaurantCashSales: 0,
        restaurantCardSales: 0,
        restaurantOnlineSales: 0,
        restaurantReferenceSales: 0,
        playlandTicketsCount: 0,
        playlandSales: 0,
        playlandCashSales: 0,
        playlandCardSales: 0,
        playlandOnlineSales: 0,
        playlandReferenceSales: 0,
        cashSales: 0,
        cardSales: 0,
        onlineSales: 0,
        referenceSales: 0,
        totalSales: 0,
        discounts: 0,
        expectedCash: 0,
      };
      byKey.set(normKey, row);
    }
    return row;
  };

  const shiftInvoices = (invoices || []).filter((inv) => doesInvoiceBelongToShift(inv, shift));

  for (const inv of shiftInvoices) {
    const rawCashier = inv.cashier || inv.server || shift.cashierName || 'Cashier';
    const row = getOrCreateCashierRow(rawCashier);

    row.ordersCount += 1;
    row.restaurantOrdersCount = (row.restaurantOrdersCount || 0) + 1;
    row.discounts += Number(inv.discount || 0);

    const invNet = Number(inv.total || 0);
    row.restaurantSales = (row.restaurantSales || 0) + invNet;
    if (Array.isArray(inv.payments) && inv.payments.length > 0) {
      let pSum = 0;
      let invCash = 0;
      let invCard = 0;
      let invOnline = 0;
      let invReference = 0;
      for (const p of inv.payments) {
        const amt = Number(p?.amount || 0);
        pSum += amt;
        if (p.type === 'card') invCard += amt;
        else if (p.type === 'online') invOnline += amt;
        else if (p.type === 'reference' || p.type === 'staff_khata' || p.type === 'supplier_khata' || p.type === 'customer_khata') invReference += amt;
        else invCash += amt;
      }
      if (Math.abs(pSum - invNet) > 0.5 && inv.payments.length === 1) {
        const singleType = inv.payments[0]?.type;
        if (singleType === 'card') {
          row.cardSales += invNet;
          row.restaurantCardSales = (row.restaurantCardSales || 0) + invNet;
        } else if (singleType === 'online') {
          row.onlineSales += invNet;
          row.restaurantOnlineSales = (row.restaurantOnlineSales || 0) + invNet;
        } else if (singleType === 'reference' || singleType === 'staff_khata' || singleType === 'supplier_khata' || singleType === 'customer_khata') {
          row.referenceSales += invNet;
          row.restaurantReferenceSales = (row.restaurantReferenceSales || 0) + invNet;
        } else {
          row.cashSales += invNet;
          row.restaurantCashSales = (row.restaurantCashSales || 0) + invNet;
        }
      } else {
        row.cashSales += invCash;
        row.cardSales += invCard;
        row.onlineSales += invOnline;
        row.referenceSales += invReference;
        row.restaurantCashSales = (row.restaurantCashSales || 0) + invCash;
        row.restaurantCardSales = (row.restaurantCardSales || 0) + invCard;
        row.restaurantOnlineSales = (row.restaurantOnlineSales || 0) + invOnline;
        row.restaurantReferenceSales = (row.restaurantReferenceSales || 0) + invReference;
      }
    } else if (inv.referenceHeadId || inv.staffAccountId || inv.supplierAccountId || inv.customerKhataId) {
      row.referenceSales += invNet;
      row.restaurantReferenceSales = (row.restaurantReferenceSales || 0) + invNet;
    } else {
      row.cashSales += invNet;
      row.restaurantCashSales = (row.restaurantCashSales || 0) + invNet;
    }

    row.totalSales = row.cashSales + row.cardSales + row.onlineSales + row.referenceSales;
    row.expectedCash = row.openingFloat + row.cashSales;
  }

  // Attribute paid Playland / Massage Chair tickets to the collecting cashier (paidBy / issuedBy)
  const shiftPlayland = (playlandTickets || []).filter((pt) => doesPlaylandTicketBelongToShift(pt, shift));
  for (const pt of shiftPlayland) {
    const rawCashier = pt.paidBy || pt.issuedBy || shift.cashierName || 'Cashier';
    const row = getOrCreateCashierRow(rawCashier);
    const amt = Math.round(Number(pt.totalAmount || 0));
    if (amt <= 0) continue;

    row.ordersCount += 1;
    row.playlandTicketsCount = (row.playlandTicketsCount || 0) + 1;
    row.playlandSales = (row.playlandSales || 0) + amt;

    if (pt.paymentMethod === 'card') {
      row.cardSales += amt;
      row.playlandCardSales = (row.playlandCardSales || 0) + amt;
    } else if (pt.paymentMethod === 'online') {
      row.onlineSales += amt;
      row.playlandOnlineSales = (row.playlandOnlineSales || 0) + amt;
    } else if (pt.paymentMethod === 'reference' || pt.referenceHeadId || pt.referenceHeadName) {
      row.referenceSales += amt;
      row.playlandReferenceSales = (row.playlandReferenceSales || 0) + amt;
    } else {
      row.cashSales += amt;
      row.playlandCashSales = (row.playlandCashSales || 0) + amt;
    }

    row.totalSales = row.cashSales + row.cardSales + row.onlineSales + row.referenceSales;
    row.expectedCash = row.openingFloat + row.cashSales;
  }

  for (const row of byKey.values()) {
    const rowTips = getShiftCashTipsTotal(shift, row.cashierId, row.cashierName);
    row.cashTips = rowTips;
    row.expectedCash = row.openingFloat + row.cashSales - rowTips;
    if (typeof row.actualCountedCash === 'number') {
      const v = row.actualCountedCash - row.expectedCash;
      row.cashVariance = v;
      row.varianceType = v === 0 ? 'balanced' : v > 0 ? 'overage' : 'shortage';
    }
  }

  const rows = Array.from(byKey.values()).sort((a, b) => b.totalSales - a.totalSales || b.openingFloat - a.openingFloat);
  const countedRows = rows.filter((r) => typeof r.actualCountedCash === 'number');
  // Only dedicated cashiers / explicit drawers count toward openDrawersCount & closedDrawersCount so
  // ad-hoc Playland Counter / Admin collections (hasExplicitDrawer: false) never block shift cash sync!
  const trackedDrawerRows = rows.filter((r) => {
    if (r.hasExplicitDrawer) return true;
    const matched = findStaffForCashier(r.cashierId, r.cashierName, r.username);
    return Boolean(matched && isDedicatedCashierStaff(matched));
  });
  const drawerStatusRows = trackedDrawerRows.length > 0 ? trackedDrawerRows : rows;
  return {
    rows,
    totalOpeningFloat: rows.reduce((s, r) => s + r.openingFloat, 0),
    totalCashSales: rows.reduce((s, r) => s + r.cashSales, 0),
    totalCardSales: rows.reduce((s, r) => s + r.cardSales, 0),
    totalOnlineSales: rows.reduce((s, r) => s + r.onlineSales, 0),
    totalReferenceSales: rows.reduce((s, r) => s + r.referenceSales, 0),
    totalPlaylandSales: rows.reduce((s, r) => s + Number(r.playlandSales || 0), 0),
    totalPlaylandCashSales: rows.reduce((s, r) => s + Number(r.playlandCashSales || 0), 0),
    totalPlaylandTicketsCount: rows.reduce((s, r) => s + Number(r.playlandTicketsCount || 0), 0),
    totalSales: rows.reduce((s, r) => s + r.totalSales, 0),
    totalOrders: rows.reduce((s, r) => s + r.ordersCount, 0),
    totalDiscounts: rows.reduce((s, r) => s + r.discounts, 0),
    totalCountedCash: countedRows.reduce((s, r) => s + Number(r.actualCountedCash || 0), 0),
    hasAnyClosedDrawerCount: countedRows.length > 0,
    openDrawersCount: drawerStatusRows.filter((r) => r.drawerStatus === 'open').length,
    closedDrawersCount: drawerStatusRows.filter((r) => r.drawerStatus === 'closed').length,
  };
}

export function buildKitchenAnalyticsReport(params: {
  windowLabel: string;
  startAt: number;
  endAt: number;
  tickets: Ticket[];
  kitchenConsumption: ConsumptionEntry[];
  kitchenManualUsage: ManualUsage[];
  kitchenCash: CashEntry[];
  kitchenSessions: KitchenSession[];
  chillerHandovers: ChillerHandoverRecord[];
  damageRecords: DamageRecord[];
  cancelledOrderLogs: CancelledOrderLog[];
  inventory: InventoryItem[];
}): KitchenAnalyticsSummary {
  const { windowLabel, startAt, endAt } = params;
  const inRange = (ts?: number) => {
    const n = Number(ts || 0);
    return n >= startAt && n <= endAt;
  };

  const windowTickets = (params.tickets || []).filter((tk) => tk && inRange(tk.timePlaced));
  let mainKots = 0;
  let juiceKots = 0;
  let addOnKots = 0;
  let cancelKots = 0;
  let mainItemsPrepared = 0;
  let juiceItemsPrepared = 0;
  const prepDurationsMin: number[] = [];
  const dishMap = new Map<string, DishProductionRow>();

  for (const tk of windowTickets) {
    const isCancel = Boolean(
      tk.isMinusKot ||
      tk.kotType === 'MINUS' ||
      String(tk.id || '').toUpperCase().startsWith('CANCEL') ||
      String(tk.id || '').toUpperCase().startsWith('MINUS')
    );
    if (isCancel) {
      cancelKots += 1;
      continue;
    }
    if (tk.isAddOn || tk.kotType === 'ADD') addOnKots += 1;

    const items = Array.isArray(tk.items) ? tk.items : [];
    const hasMain = items.some((it) => (it?.station || 'main') !== 'juice');
    const hasJuice = items.some((it) => it?.station === 'juice');
    if (hasMain) mainKots += 1;
    if (hasJuice) juiceKots += 1;

    if (tk.readyAt && tk.timePlaced && tk.readyAt > tk.timePlaced) {
      const mins = (tk.readyAt - tk.timePlaced) / 60000;
      if (mins >= 0.5 && mins <= 120) prepDurationsMin.push(mins);
    }

    const seenInTicket = new Set<string>();
    for (const it of items) {
      if (!it || !it.name) continue;
      const st: 'main' | 'juice' = it.station === 'juice' ? 'juice' : 'main';
      const qty = Math.max(0, Number(it.qty || 1));
      const lineRev = qty * Number(it.price || 0);
      if (st === 'juice') juiceItemsPrepared += qty;
      else mainItemsPrepared += qty;

      const dKey = `${st}::${String(it.name).trim().toLowerCase()}`;
      const existing = dishMap.get(dKey);
      if (existing) {
        existing.qty += qty;
        existing.revenue += lineRev;
        if (!seenInTicket.has(dKey)) {
          existing.kotCount += 1;
          seenInTicket.add(dKey);
        }
      } else {
        dishMap.set(dKey, {
          name: String(it.name).trim(),
          station: st,
          qty,
          revenue: lineRev,
          kotCount: 1,
        });
        seenInTicket.add(dKey);
      }
    }
  }

  const consumptionList = (params.kitchenConsumption || []).filter((c) => c && inRange(c.at));
  const manualList = (params.kitchenManualUsage || []).filter((m) => m && inRange(m.at));
  const cashList = (params.kitchenCash || []).filter((c) => c && inRange(c.at));
  const sessionsList = (params.kitchenSessions || []).filter(
    (s) => s && (inRange(s.issuedAt) || inRange(s.createdAt) || inRange(s.closingSubmittedAt))
  );
  const chillerList = (params.chillerHandovers || []).filter((c) => c && inRange(c.at));
  const damagesList = (params.damageRecords || []).filter(
    (d) => d && (inRange(d.incidentDate) || inRange(d.createdAt))
  );
  const cancelledList = (params.cancelledOrderLogs || []).filter((c) => c && inRange(c.cancelledAt));

  const invById = new Map<string, InventoryItem>();
  for (const inv of params.inventory || []) {
    if (inv && inv.id) invById.set(inv.id, inv);
  }

  const ingMap = new Map<string, IngredientConsumptionRow>();
  for (const c of consumptionList) {
    for (const u of c.usage || []) {
      if (!u || !u.itemId) continue;
      const inv = invById.get(u.itemId);
      const qty = Number(u.qty || 0);
      const prev = ingMap.get(u.itemId);
      if (prev) {
        prev.recipeQty += qty;
        prev.netQty = prev.recipeQty + prev.manualDelta;
        prev.estCost = Math.max(0, prev.netQty) * Number(inv?.costPerUnit || 0);
      } else {
        ingMap.set(u.itemId, {
          itemId: u.itemId,
          name: inv?.name || u.itemId,
          unit: inv?.unit || 'unit',
          recipeQty: qty,
          manualDelta: 0,
          netQty: qty,
          estCost: Math.max(0, qty) * Number(inv?.costPerUnit || 0),
        });
      }
    }
  }
  for (const m of manualList) {
    if (!m || !m.itemId) continue;
    const inv = invById.get(m.itemId);
    const delta = Number(m.delta || 0);
    const prev = ingMap.get(m.itemId);
    if (prev) {
      prev.manualDelta += delta;
      prev.netQty = prev.recipeQty + prev.manualDelta;
      prev.estCost = Math.max(0, prev.netQty) * Number(inv?.costPerUnit || 0);
    } else {
      ingMap.set(m.itemId, {
        itemId: m.itemId,
        name: m.itemName || inv?.name || m.itemId,
        unit: inv?.unit || 'unit',
        recipeQty: 0,
        manualDelta: delta,
        netQty: delta,
        estCost: Math.max(0, delta) * Number(inv?.costPerUnit || 0),
      });
    }
  }

  const avgPrepMins =
    prepDurationsMin.length > 0
      ? Math.round((prepDurationsMin.reduce((s, v) => s + v, 0) / prepDurationsMin.length) * 10) / 10
      : 0;

  return {
    windowLabel,
    startAt,
    endAt,
    totalKots: windowTickets.length - cancelKots,
    mainKots,
    juiceKots,
    addOnKots,
    cancelKots,
    totalItemsPrepared: mainItemsPrepared + juiceItemsPrepared,
    mainItemsPrepared,
    juiceItemsPrepared,
    avgPrepMins,
    prepSampleCount: prepDurationsMin.length,
    consumptionEntriesCount: consumptionList.length,
    theoreticalFoodCost: Math.round(consumptionList.reduce((s, c) => s + Number(c.cost || 0), 0)),
    consumptionRevenue: Math.round(consumptionList.reduce((s, c) => s + Number(c.revenue || 0), 0)),
    manualUsageCount: manualList.length,
    spoilageSpillCount: manualList.filter((m) => m.reason === 'spoilage' || m.reason === 'spill').length,
    recookCount: manualList.filter((m) => m.reason === 'recook').length,
    kitchenCashSpent: Math.round(cashList.reduce((s, c) => s + Number(c.amount || 0), 0)),
    kitchenCashEntries: cashList,
    sessions: sessionsList,
    chillerHandovers: chillerList,
    damages: damagesList,
    totalDamageLoss: Math.round(damagesList.reduce((s, d) => s + Number(d.netLoss ?? d.totalLoss ?? 0), 0)),
    cancelledLogs: cancelledList,
    cancelledAmount: Math.round(cancelledList.reduce((s, c) => s + Number(c.totalAmount || 0), 0)),
    dishes: Array.from(dishMap.values()).sort((a, b) => b.qty - a.qty || b.revenue - a.revenue),
    ingredients: Array.from(ingMap.values()).sort((a, b) => b.estCost - a.estCost || Math.abs(b.netQty) - Math.abs(a.netQty)),
    manualEntries: manualList,
  };
}

export function buildFullShiftDetailedReport(params: {
  shift: ShiftRecord;
  invoices: Invoice[];
  playlandTickets?: PlaylandTicket[];
  tables: Table[];
  tickets: Ticket[];
  staff: StaffMember[];
  salesReturns: SalesReturn[];
  cancelledOrderLogs: CancelledOrderLog[];
  expenses: Expense[];
  kitchenConsumption: ConsumptionEntry[];
  kitchenManualUsage: ManualUsage[];
  kitchenCash: CashEntry[];
  kitchenSessions: KitchenSession[];
  chillerHandovers: ChillerHandoverRecord[];
  damageRecords: DamageRecord[];
  inventory: InventoryItem[];
}): FullShiftDetailedReport {
  const { shift } = params;
  const startAt = Number(shift.openedAt || 0);
  const endAt = Number(shift.closedAt || Date.now());

  const shiftInvoices = (params.invoices || [])
    .filter((inv) => doesInvoiceBelongToShift(inv, shift))
    .sort((a, b) => Number(b.timeSettled || b.timePlaced || 0) - Number(a.timeSettled || a.timePlaced || 0));

  const shiftPlaylandTickets = (params.playlandTickets || [])
    .filter((pt) => doesPlaylandTicketBelongToShift(pt, shift))
    .sort((a, b) => Number(b.paidAt || b.issuedAt || 0) - Number(a.paidAt || a.issuedAt || 0));

  let grossSubTotal = 0;
  let totalDiscounts = 0;
  let totalTax = 0;
  let praTaxTotal = 0;
  let praTaxBillsCount = 0;
  let totalServiceCharge = 0;
  let serviceChargeBillsCount = 0;
  let totalExtraCharge = 0;
  let cashSales = 0;
  let cardSales = 0;
  let onlineSales = 0;
  let referenceSales = 0;

  const tableById = new Map<string, Table>();
  const tableByName = new Map<string, Table>();
  for (const t of params.tables || []) {
    if (!t) continue;
    if (t.id) tableById.set(t.id, t);
    if (t.name) tableByName.set(t.name.trim().toLowerCase(), t);
  }

  const floorMap = new Map<string, FloorChannelSummaryRow>();
  const dishMap = new Map<string, { name: string; qty: number; revenue: number }>();

  for (const inv of shiftInvoices) {
    grossSubTotal += Number(inv.subTotal || 0);
    totalDiscounts += Number(inv.discount || 0);
    totalTax += Number(inv.tax || 0);
    const invPraTax = Number(inv.praTax || (Array.isArray(inv.payments) && inv.payments.some((p) => p?.type === 'card') ? inv.tax || 0 : 0));
    if (invPraTax > 0) {
      praTaxTotal += invPraTax;
      praTaxBillsCount += 1;
    }
    const invServiceCharge = Math.max(0, Number(inv.serviceCharge || 0));
    if (invServiceCharge > 0) {
      totalServiceCharge += invServiceCharge;
      serviceChargeBillsCount += 1;
    }
    totalExtraCharge += Number(inv.extraCharge || 0);

    if (Array.isArray(inv.payments) && inv.payments.length > 0) {
      for (const p of inv.payments) {
        const amt = Number(p?.amount || 0);
        if (p.type === 'cash') cashSales += amt;
        else if (p.type === 'card') cardSales += amt;
        else if (p.type === 'online') onlineSales += amt;
        else if (p.type === 'reference' || p.type === 'staff_khata' || p.type === 'supplier_khata' || p.type === 'customer_khata') referenceSales += amt;
        else cashSales += amt;
      }
    } else if (inv.referenceHeadId || inv.staffAccountId || inv.supplierAccountId || inv.customerKhataId) {
      referenceSales += Number(inv.total || 0);
    } else {
      cashSales += Number(inv.total || 0);
    }

    let channelLabel = 'Takeaway';
    if (inv.orderType === 'delivery') {
      channelLabel = 'Delivery';
    } else if (inv.orderType === 'takeaway') {
      channelLabel = 'Takeaway';
    } else {
      const tRec =
        (inv.tableId ? tableById.get(inv.tableId) : undefined) ||
        (inv.tableName ? tableByName.get(inv.tableName.trim().toLowerCase()) : undefined);
      channelLabel = tRec ? getTableFloor(tRec) : 'Dine-In';
    }
    const prevFl = floorMap.get(channelLabel);
    if (prevFl) {
      prevFl.ordersCount += 1;
      prevFl.revenue += Number(inv.total || 0);
    } else {
      floorMap.set(channelLabel, { label: channelLabel, ordersCount: 1, revenue: Number(inv.total || 0) });
    }

    for (const it of inv.items || []) {
      if (!it || !it.name) continue;
      const k = String(it.name).trim().toLowerCase();
      const q = Number(it.qty || 1);
      const rev = q * Number(it.price || 0);
      const prevD = dishMap.get(k);
      if (prevD) {
        prevD.qty += q;
        prevD.revenue += rev;
      } else {
        dishMap.set(k, { name: String(it.name).trim(), qty: q, revenue: rev });
      }
    }
  }

  const restaurantRevenue = cashSales + cardSales + onlineSales + referenceSales;
  let playlandRevenue = 0;
  let playlandCashSales = 0;
  for (const pt of shiftPlaylandTickets) {
    const amt = Math.round(Number(pt.totalAmount || 0));
    if (amt <= 0) continue;
    playlandRevenue += amt;
    if (pt.paymentMethod === 'card') cardSales += amt;
    else if (pt.paymentMethod === 'online') onlineSales += amt;
    else if (pt.paymentMethod === 'reference' || pt.referenceHeadId || pt.referenceHeadName) referenceSales += amt;
    else {
      cashSales += amt;
      playlandCashSales += amt;
    }
  }
  if (shiftPlaylandTickets.length > 0 && playlandRevenue > 0) {
    floorMap.set('Basement Playland', {
      label: 'Basement Playland',
      ordersCount: shiftPlaylandTickets.length,
      revenue: playlandRevenue,
    });
  }

  const shiftReturns = (params.salesReturns || []).filter((r) => {
    const t = Number(r?.returnedAt || 0);
    return t >= startAt && t <= endAt;
  });
  const returnsTotal = shiftReturns.reduce((s, r) => s + Number(r.refundAmount || 0), 0);

  const allExpenses = (params.expenses || []).filter((e) => e && e.at >= startAt && e.at <= endAt);
  const cashExpenses = allExpenses.filter((e) => e.method === 'cash');
  const shiftCashierTips = Array.isArray(shift.cashierTips)
    ? shift.cashierTips.filter((t) => t && t.method === 'cash' && Number(t.amount || 0) > 0)
    : [];
  const cashTipsTotal = shiftCashierTips.reduce((s, t) => s + Math.max(0, Math.round(Number(t.amount || 0))), 0);
  const cashPayouts = cashExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  const totalExpenses = allExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);

  const cashierReport = computeCashierWiseShiftReport(shift, shiftInvoices, params.staff, shiftPlaylandTickets);
  const totalOpeningFloat = getTotalShiftOpeningFloat(shift);
  const expectedCash = totalOpeningFloat + cashSales - cashPayouts - cashTipsTotal;
  const countedCash = typeof shift.actualCountedCash === 'number' ? shift.actualCountedCash : undefined;
  const variance = typeof countedCash === 'number' ? countedCash - expectedCash : undefined;

  const kitchen = buildKitchenAnalyticsReport({
    windowLabel: `Shift ${shift.id}`,
    startAt,
    endAt,
    tickets: params.tickets,
    kitchenConsumption: params.kitchenConsumption,
    kitchenManualUsage: params.kitchenManualUsage,
    kitchenCash: params.kitchenCash,
    kitchenSessions: params.kitchenSessions,
    chillerHandovers: params.chillerHandovers,
    damageRecords: params.damageRecords,
    cancelledOrderLogs: params.cancelledOrderLogs,
    inventory: params.inventory,
  });

  return {
    shift,
    startAt,
    endAt,
    grossSubTotal,
    totalDiscounts,
    totalTax,
    praTaxTotal,
    praTaxBillsCount,
    totalServiceCharge,
    serviceChargeBillsCount,
    totalExtraCharge,
    netRevenue: cashSales + cardSales + onlineSales + referenceSales,
    restaurantRevenue,
    playlandRevenue,
    playlandCashSales,
    playlandTicketsCount: shiftPlaylandTickets.length,
    cashSales,
    cardSales,
    onlineSales,
    referenceSales,
    returnsCount: shiftReturns.length,
    returnsTotal,
    cashExpenses,
    allExpenses,
    cashierTips: shiftCashierTips,
    cashTipsTotal,
    cashPayouts,
    totalExpenses,
    totalOpeningFloat,
    expectedCash,
    countedCash,
    variance,
    invoices: shiftInvoices,
    playlandTickets: shiftPlaylandTickets,
    cashierReport,
    floorBreakdown: Array.from(floorMap.values()).sort((a, b) => b.revenue - a.revenue),
    topDishes: Array.from(dishMap.values()).sort((a, b) => b.qty - a.qty || b.revenue - a.revenue),
    itemOrderAnalytics: buildItemOrderAnalytics(shiftInvoices, params.tables),
    floorColdDrinks: buildFloorColdDrinksSummary(shiftInvoices, params.tables),
    kitchen,
  };
}

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildFullShiftReportPrintHtml(report: FullShiftDetailedReport): string {
  const { shift, cashierReport, floorBreakdown, invoices, topDishes, kitchen, cashExpenses } = report;
  const fmtRs = (n: number) => `Rs. ${Math.round(Number(n || 0)).toLocaleString()}`;
  const fmtTime = (ts?: number) => (ts ? new Date(ts).toLocaleString('en-PK', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Active');

  const cashierRows = cashierReport.rows
    .map(
      (r) => {
        const countedCell = typeof r.actualCountedCash === 'number' ? fmtRs(r.actualCountedCash) : '-';
        const varCell =
          typeof r.cashVariance === 'number'
            ? r.cashVariance === 0
              ? '<span style="color:#047857;font-weight:800;">OK (0)</span>'
              : r.cashVariance < 0
                ? `<span style="color:#DC2626;font-weight:800;">-${fmtRs(Math.abs(r.cashVariance))}</span>`
                : `<span style="color:#1D4ED8;font-weight:800;">+${fmtRs(r.cashVariance)}</span>`
            : '-';
        const statusCell = r.drawerStatus === 'closed'
          ? `CLOSED${r.closedAt ? ` (${escapeHtml(fmtTime(r.closedAt))})` : ''}`
          : 'OPEN';
        const denomLines = formatDenominationBreakdownLines(r.denominations);
        const denomHtml = denomLines.length > 0
          ? `<div style="margin-top:3px;font-size:9px;color:#334155;">Notes: ${denomLines
              .map((dl) => `<b>Rs.${dl.label}×${dl.count}</b> (${fmtRs(dl.subtotal)})`)
              .join(' • ')}</div>`
          : '';
        const playlandNote = (r.playlandSales || 0) > 0
          ? `<div style="margin-top:2px;font-size:9px;color:#7C3AED;font-weight:700;">Playland: ${fmtRs(r.playlandSales || 0)} (${r.playlandTicketsCount || 0} tkt)</div>`
          : '';
        const tipNote = (r.cashTips || 0) > 0
          ? `<div style="margin-top:2px;font-size:9px;color:#B45309;font-weight:700;">Tip Cash: -${fmtRs(r.cashTips || 0)}</div>`
          : '';
        return `<tr>
        <td><b>${escapeHtml(r.cashierName)}</b><div style="font-size:9px;color:#64748B;">${statusCell}</div>${playlandNote}${tipNote}${denomHtml}</td>
        <td>${escapeHtml(r.assignedFloors.length > 0 ? r.assignedFloors.join(', ') : 'All Floors')}</td>
        <td class="num">${fmtRs(r.openingFloat)}</td>
        <td class="num">${r.ordersCount}</td>
        <td class="num">${fmtRs(r.cashSales)}</td>
        <td class="num">${fmtRs(r.cardSales + r.onlineSales)}${r.referenceSales > 0 ? `<div style="font-size:9px;color:#B45309;font-weight:700;">Ref: ${fmtRs(r.referenceSales)}</div>` : ''}</td>
        <td class="num"><b>${fmtRs(r.expectedCash)}</b></td>
        <td class="num"><b>${countedCell}</b></td>
        <td class="num">${varCell}</td>
      </tr>`;
      }
    )
    .join('');

  const floorRows = floorBreakdown
    .map(
      (f) => `<tr>
        <td><b>${escapeHtml(f.label)}</b></td>
        <td class="num">${f.ordersCount}</td>
        <td class="num"><b>${fmtRs(f.revenue)}</b></td>
      </tr>`
    )
    .join('');

  const invoiceRows = invoices
    .map((inv) => {
      const payLabel =
        Array.isArray(inv.payments) && inv.payments.length > 0
          ? inv.payments.map((p) => `${String(p.type || 'cash').toUpperCase()} ${fmtRs(p.amount)}`).join(', ')
          : 'CASH';
      return `<tr>
        <td><b>${escapeHtml(inv.dailyInvoiceNumber || inv.id)}</b></td>
        <td>${escapeHtml(new Date(inv.timeSettled || inv.timePlaced).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</td>
        <td>${escapeHtml(inv.tableName || inv.orderType || 'POS')}</td>
        <td>${escapeHtml(inv.cashier || inv.server || '-')}</td>
        <td>${escapeHtml(payLabel)}</td>
        <td class="num">${(inv.items || []).reduce((s, it) => s + Number(it?.qty || 1), 0)}</td>
        <td class="num">${Number(inv.discount || 0) > 0 ? fmtRs(inv.discount) : '-'}</td>
        <td class="num"><b>${fmtRs(inv.total)}</b></td>
      </tr>`;
    })
    .join('');

  const itemAnalytics = report.itemOrderAnalytics || buildItemOrderAnalytics(invoices);
  const floorDrinks = report.floorColdDrinks || buildFloorColdDrinksSummary(invoices);

  const dishRows = itemAnalytics.items
    .map(
      (d, idx) => `<tr>
        <td>${idx + 1}</td>
        <td><b>${escapeHtml(d.name)}</b></td>
        <td class="num"><b>${d.qty}</b></td>
        <td class="num">${d.ordersCount}</td>
        <td class="num"><b>${fmtRs(d.revenue)}</b></td>
      </tr>`
    )
    .join('');

  const floorDrinkRows = floorDrinks.rows
    .map(
      (r) => `<tr>
        <td><b>${escapeHtml(r.floor)}</b></td>
        <td class="num">${r.waterSmall}</td>
        <td class="num">${r.waterLarge}</td>
        <td class="num">${r.softDrinkTin}</td>
        <td class="num">${r.softDrink15L}</td>
        <td class="num"><b>${r.totalWater}</b></td>
        <td class="num"><b>${r.totalSoftDrinks}</b></td>
        <td class="num"><b>${fmtRs(r.revenue)}</b></td>
      </tr>`
    )
    .join('');
  const floorDrinkTotalRow = `<tr style="background:#FDF2F4;font-weight:900;">
        <td><b>GRAND TOTAL</b></td>
        <td class="num"><b>${floorDrinks.totals.waterSmall}</b></td>
        <td class="num"><b>${floorDrinks.totals.waterLarge}</b></td>
        <td class="num"><b>${floorDrinks.totals.softDrinkTin}</b></td>
        <td class="num"><b>${floorDrinks.totals.softDrink15L}</b></td>
        <td class="num"><b>${floorDrinks.totals.totalWater}</b></td>
        <td class="num"><b>${floorDrinks.totals.totalSoftDrinks}</b></td>
        <td class="num"><b>${fmtRs(floorDrinks.totals.revenue)}</b></td>
      </tr>`;

  const expenseRows = cashExpenses
    .map(
      (e) => `<tr>
        <td>${escapeHtml(new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</td>
        <td><b>${escapeHtml(e.category)}</b></td>
        <td>${escapeHtml(e.note || '-')}</td>
        <td>${escapeHtml(e.paidBy || '-')}</td>
        <td class="num"><b>${fmtRs(e.amount)}</b></td>
      </tr>`
    )
    .join('');

  const tipEntries = Array.isArray(report.cashierTips) ? report.cashierTips : [];
  const tipCashTotal = Number(report.cashTipsTotal || 0);
  const tipRows = tipEntries
    .map(
      (t) => `<tr>
        <td>${escapeHtml(new Date(t.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</td>
        <td><b>${escapeHtml(t.cashierName || 'Cashier')}</b></td>
        <td>${escapeHtml(t.invoiceRef || '-')}</td>
        <td>${escapeHtml(t.note || 'Tip Cash paid from drawer')}</td>
        <td class="num" style="color:#B45309;"><b>-${fmtRs(t.amount)}</b></td>
      </tr>`
    )
    .join('');

  const cancelRows = kitchen.cancelledLogs
    .slice(0, 30)
    .map(
      (c) => `<tr>
        <td>${escapeHtml(new Date(c.cancelledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</td>
        <td><b>${escapeHtml(c.tableName || c.ticketId)}</b></td>
        <td>${escapeHtml(c.cancelledBy)}</td>
        <td>${escapeHtml(c.reason || '-')}</td>
        <td class="num">${c.totalQty}</td>
        <td class="num"><b>${fmtRs(c.totalAmount)}</b></td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Shift Full Report - ${escapeHtml(shift.id)}</title><style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #0F172A; margin: 0; font-size: 11px; }
    .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #52171B; padding-bottom: 10px; margin-bottom: 14px; }
    .hdr-left { display: flex; align-items: center; gap: 12px; }
    .logo { width: 58px; height: 58px; object-fit: contain; }
    h1 { margin: 0; font-size: 18px; color: #52171B; }
    .sub { color: #475569; font-size: 11px; margin-top: 2px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 14px; }
    .kpi { border: 1px solid #CBD5E1; border-radius: 8px; padding: 8px 10px; background: #F8FAFC; }
    .kpi-lbl { font-size: 10px; color: #64748B; font-weight: 700; text-transform: uppercase; }
    .kpi-val { font-size: 15px; font-weight: 900; color: #0F172A; margin-top: 2px; }
    h2 { font-size: 13px; color: #52171B; border-left: 4px solid #D4AF37; padding-left: 8px; margin: 14px 0 6px 0; text-transform: uppercase; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 10.5px; }
    th, td { border: 1px solid #CBD5E1; padding: 5px 7px; text-align: left; }
    th { background: #F1F5F9; font-weight: 800; color: #334155; }
    .num { text-align: right; white-space: nowrap; }
    .footer { margin-top: 16px; border-top: 1px dashed #94A3B8; padding-top: 8px; text-align: center; font-size: 10px; color: #475569; }
  </style></head><body>
    <div class="hdr">
      <div class="hdr-left">
        <img src="${SULTAN_LOGO_BASE64}" class="logo" alt="Sultan" />
        <div>
          <h1>SULTAN RESTAURANT — FULL SHIFT CLOSING REPORT</h1>
          <div class="sub">Shift: <b>${escapeHtml(shift.id)}</b> (${escapeHtml(shift.shiftType)}) • Opened: ${escapeHtml(fmtTime(report.startAt))} • Closed: ${escapeHtml(fmtTime(shift.closedAt))}</div>
          <div class="sub">Opened By: ${escapeHtml(shift.openedBy)} • Status: <b>${escapeHtml(shift.status.toUpperCase())}</b></div>
        </div>
      </div>
      <div style="text-align:right;font-size:10.5px;">
        <div>Printed: ${escapeHtml(new Date().toLocaleString())}</div>
        <div><b>${invoices.length} Paid Invoices${(report.playlandTicketsCount || 0) > 0 ? ` + ${report.playlandTicketsCount} Playland` : ''}</b></div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-lbl">Total Sale (Net)</div><div class="kpi-val">${fmtRs(report.netRevenue)}${(report.playlandRevenue || 0) > 0 ? `<div style="font-size:9px;color:#6D28D9;font-weight:700;">Incl. Playland ${fmtRs(report.playlandRevenue || 0)}</div>` : ''}</div></div>
      <div class="kpi"><div class="kpi-lbl">Cash Sales</div><div class="kpi-val" style="color:#047857">${fmtRs(report.cashSales)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Total Card</div><div class="kpi-val" style="color:#1D4ED8">${fmtRs(report.cardSales)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Total Online</div><div class="kpi-val" style="color:#7C3AED">${fmtRs(report.onlineSales)}</div></div>
      <div class="kpi"><div class="kpi-lbl">PRA Tax (Card)</div><div class="kpi-val" style="color:#3730A3">${fmtRs(report.praTaxTotal || 0)}<div style="font-size:9px;color:#475569;font-weight:700;">${report.praTaxBillsCount || 0} card bill(s)</div></div></div>
      <div class="kpi"><div class="kpi-lbl">Service Charge (Dine-In)</div><div class="kpi-val" style="color:#0F766E">${fmtRs(report.totalServiceCharge || 0)}<div style="font-size:9px;color:#475569;font-weight:700;">${report.serviceChargeBillsCount || 0} dine-in bill(s)</div></div></div>
      <div class="kpi"><div class="kpi-lbl">Total Discounts</div><div class="kpi-val" style="color:#B45309">${fmtRs(report.totalDiscounts)}${report.returnsTotal > 0 ? ` / Ret ${fmtRs(report.returnsTotal)}` : ''}</div></div>
      <div class="kpi"><div class="kpi-lbl">Opening Float / Exp${tipCashTotal > 0 ? ' / Tips' : ''}</div><div class="kpi-val">${fmtRs(report.totalOpeningFloat)} / -${fmtRs(report.cashPayouts)}${tipCashTotal > 0 ? `<div style="font-size:9px;color:#B45309;font-weight:700;">Tip Cash: -${fmtRs(tipCashTotal)} (${tipEntries.length})</div>` : ''}</div></div>
      <div class="kpi"><div class="kpi-lbl">Balance Cash (Expected)</div><div class="kpi-val" style="color:#52171B">${fmtRs(report.expectedCash)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Counted / Variance</div><div class="kpi-val">${report.countedCash !== undefined ? `${fmtRs(report.countedCash)} (${(report.variance || 0) >= 0 ? '+' : ''}${fmtRs(report.variance || 0)})` : 'Live Shift'}</div></div>
    </div>

    <h2>1. Cashier-Wise Opening, Sales &amp; Closing Breakdown (${cashierReport.rows.length})</h2>
    <table><thead><tr><th>Cashier / Status</th><th>Assigned Floor</th><th class="num">Opening</th><th class="num">Bills</th><th class="num">Cash Sales</th><th class="num">Card / Online</th><th class="num">Expected Cash</th><th class="num">Counted Cash</th><th class="num">Variance</th></tr></thead><tbody>${cashierRows || '<tr><td colspan="9">No cashier records</td></tr>'}</tbody></table>

    <h2>2. Floor & Channel Sales Summary</h2>
    <table><thead><tr><th>Floor / Channel</th><th class="num">Invoices</th><th class="num">Revenue</th></tr></thead><tbody>${floorRows || '<tr><td colspan="3">No sales</td></tr>'}</tbody></table>

    <h2>3. Kitchen & Juice Bar Operations Summary</h2>
    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-lbl">Total KOTs (Main / Juice)</div><div class="kpi-val">${kitchen.totalKots} (${kitchen.mainKots} / ${kitchen.juiceKots})</div></div>
      <div class="kpi"><div class="kpi-lbl">Items Prepared</div><div class="kpi-val">${kitchen.totalItemsPrepared} (M:${kitchen.mainItemsPrepared} • J:${kitchen.juiceItemsPrepared})</div></div>
      <div class="kpi"><div class="kpi-lbl">Avg Prep / Food Cost</div><div class="kpi-val">${kitchen.avgPrepMins}m • ${fmtRs(kitchen.theoreticalFoodCost)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Kitchen Cash / Damage</div><div class="kpi-val">${fmtRs(kitchen.kitchenCashSpent)} / ${fmtRs(kitchen.totalDamageLoss)}</div></div>
    </div>

    <h2>4. Item-Wise Order Count — Most Ordered First (${itemAnalytics.items.length} dishes • ${itemAnalytics.totalUnitsSold} total units)</h2>
    <table><thead><tr><th>#</th><th>Item Name</th><th class="num">Qty Ordered</th><th class="num">Bills</th><th class="num">Revenue</th></tr></thead><tbody>${dishRows || '<tr><td colspan="5">No items sold</td></tr>'}</tbody></table>

    <h2>4B. Floor-Wise Water &amp; Soft Drinks Summary (${floorDrinks.totals.totalWater} Water • ${floorDrinks.totals.totalSoftDrinks} Soft Drinks)</h2>
    <table><thead><tr><th>Floor / Channel</th><th class="num">Water (S)</th><th class="num">Water (L)</th><th class="num">Soft (Tin)</th><th class="num">Soft (1.5L)</th><th class="num">Total Water</th><th class="num">Total Drinks</th><th class="num">Revenue</th></tr></thead><tbody>${floorDrinkRows}${floorDrinkTotalRow}</tbody></table>

    ${cashExpenses.length > 0 ? `<h2>5. Cash Expenses & Payouts (${cashExpenses.length})</h2><table><thead><tr><th>Time</th><th>Category</th><th>Note</th><th>Paid By</th><th class="num">Amount</th></tr></thead><tbody>${expenseRows}</tbody></table>` : ''}

    ${tipEntries.length > 0 ? `<h2>5B. Cashier Tip Cash Withdrawals (${tipEntries.length} • -${fmtRs(tipCashTotal)})</h2><table><thead><tr><th>Time</th><th>Cashier</th><th>Invoice / Ref</th><th>Note</th><th class="num">Tip Cash</th></tr></thead><tbody>${tipRows}<tr style="background:#FFFBEB;font-weight:900;"><td colspan="4"><b>TOTAL TIP CASH (DEDUCTED FROM DRAWER)</b></td><td class="num" style="color:#B45309;"><b>-${fmtRs(tipCashTotal)}</b></td></tr></tbody></table>` : ''}

    ${kitchen.cancelledLogs.length > 0 ? `<h2>6. Cancelled Orders / Unpaid Releases Audit (${kitchen.cancelledLogs.length} • ${fmtRs(kitchen.cancelledAmount)})</h2><table><thead><tr><th>Time</th><th>Table / KOT</th><th>Cancelled By</th><th>Reason</th><th class="num">Qty</th><th class="num">Value</th></tr></thead><tbody>${cancelRows}</tbody></table>` : ''}

    <h2>7. Complete Invoices Ledger (${invoices.length})</h2>
    <table><thead><tr><th>Invoice #</th><th>Time</th><th>Table / Type</th><th>Cashier</th><th>Payment</th><th class="num">Items</th><th class="num">Disc</th><th class="num">Total</th></tr></thead><tbody>${invoiceRows || '<tr><td colspan="8">No invoices</td></tr>'}</tbody></table>

    <div class="footer">Sultan Restaurant POS — Powered &amp; Designed by Nizaam Digital Solution</div>
  </body></html>`;
}

export function buildKitchenReportPrintHtml(report: KitchenAnalyticsSummary): string {
  const fmtRs = (n: number) => `Rs. ${Math.round(Number(n || 0)).toLocaleString()}`;
  const dishRows = report.dishes
    .slice(0, 60)
    .map(
      (d, idx) => `<tr>
        <td>${idx + 1}</td>
        <td><b>${escapeHtml(d.name)}</b></td>
        <td>${d.station === 'juice' ? 'Juice Bar' : 'Main Kitchen'}</td>
        <td class="num">${d.kotCount}</td>
        <td class="num"><b>${d.qty}</b></td>
        <td class="num">${fmtRs(d.revenue)}</td>
      </tr>`
    )
    .join('');

  const ingRows = report.ingredients
    .slice(0, 50)
    .map(
      (ing) => `<tr>
        <td><b>${escapeHtml(ing.name)}</b></td>
        <td class="num">${ing.recipeQty.toFixed(2)} ${escapeHtml(ing.unit)}</td>
        <td class="num">${ing.manualDelta >= 0 ? '+' : ''}${ing.manualDelta.toFixed(2)} ${escapeHtml(ing.unit)}</td>
        <td class="num"><b>${ing.netQty.toFixed(2)} ${escapeHtml(ing.unit)}</b></td>
        <td class="num">${fmtRs(ing.estCost)}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Kitchen Report - ${escapeHtml(report.windowLabel)}</title><style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #0F172A; margin: 0; font-size: 11px; }
    .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #52171B; padding-bottom: 10px; margin-bottom: 14px; }
    .hdr-left { display: flex; align-items: center; gap: 12px; }
    .logo { width: 54px; height: 54px; object-fit: contain; }
    h1 { margin: 0; font-size: 18px; color: #52171B; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 14px; }
    .kpi { border: 1px solid #CBD5E1; border-radius: 8px; padding: 8px 10px; background: #F8FAFC; }
    .kpi-lbl { font-size: 10px; color: #64748B; font-weight: 700; text-transform: uppercase; }
    .kpi-val { font-size: 15px; font-weight: 900; color: #0F172A; margin-top: 2px; }
    h2 { font-size: 13px; color: #52171B; border-left: 4px solid #D4AF37; padding-left: 8px; margin: 14px 0 6px 0; text-transform: uppercase; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 10.5px; }
    th, td { border: 1px solid #CBD5E1; padding: 5px 7px; text-align: left; }
    th { background: #F1F5F9; font-weight: 800; color: #334155; }
    .num { text-align: right; white-space: nowrap; }
    .footer { margin-top: 16px; border-top: 1px dashed #94A3B8; padding-top: 8px; text-align: center; font-size: 10px; color: #475569; }
  </style></head><body>
    <div class="hdr">
      <div class="hdr-left">
        <img src="${SULTAN_LOGO_BASE64}" class="logo" alt="Sultan" />
        <div>
          <h1>SULTAN RESTAURANT — KITCHEN OPERATIONS REPORT</h1>
          <div style="color:#475569;">Period: <b>${escapeHtml(report.windowLabel)}</b> • Printed: ${escapeHtml(new Date().toLocaleString())}</div>
        </div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-lbl">Total KOTs</div><div class="kpi-val">${report.totalKots} (Main:${report.mainKots} • Juice:${report.juiceKots})</div></div>
      <div class="kpi"><div class="kpi-lbl">Items Prepared</div><div class="kpi-val">${report.totalItemsPrepared}</div></div>
      <div class="kpi"><div class="kpi-lbl">Avg Prep Time</div><div class="kpi-val">${report.avgPrepMins} min</div></div>
      <div class="kpi"><div class="kpi-lbl">BOM Food Cost</div><div class="kpi-val">${fmtRs(report.theoreticalFoodCost)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Kitchen Cash Spent</div><div class="kpi-val">${fmtRs(report.kitchenCashSpent)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Manual Adjustments</div><div class="kpi-val">${report.manualUsageCount} (Waste:${report.spoilageSpillCount})</div></div>
      <div class="kpi"><div class="kpi-lbl">Damage / Loss</div><div class="kpi-val" style="color:#DC2626">${fmtRs(report.totalDamageLoss)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Cancelled KOT Value</div><div class="kpi-val" style="color:#B45309">${fmtRs(report.cancelledAmount)}</div></div>
    </div>

    <h2>1. Station & Dish-Wise Production (${report.dishes.length} dishes)</h2>
    <table><thead><tr><th>#</th><th>Dish Name</th><th>Station</th><th class="num">KOTs</th><th class="num">Qty Prepared</th><th class="num">Revenue</th></tr></thead><tbody>${dishRows || '<tr><td colspan="6">No dishes in this period</td></tr>'}</tbody></table>

    ${report.ingredients.length > 0 ? `<h2>2. Raw Material Consumption & Manual Usage (${report.ingredients.length} items)</h2><table><thead><tr><th>Ingredient</th><th class="num">Recipe Qty</th><th class="num">Manual Adj</th><th class="num">Net Used</th><th class="num">Est. Cost</th></tr></thead><tbody>${ingRows}</tbody></table>` : ''}

    <div class="footer">Sultan Restaurant POS — Kitchen Intelligence Report • Nizaam Digital Solution</div>
  </body></html>`;
}

export function buildInvoicesLedgerPrintHtml(params: {
  title: string;
  subtitle: string;
  invoices: Invoice[];
  totalRevenue: number;
  cashTotal: number;
  digitalTotal: number;
  totalDiscount: number;
  totalTax: number;
  totalServiceCharge?: number;
  serviceChargeBillsCount?: number;
  voidedCount: number;
  cashTipsTotal?: number;
  cashTipsCount?: number;
  cashierTips?: CashierTipEntry[];
}): string {
  const fmtRs = (n: number) => `Rs. ${Math.round(Number(n || 0)).toLocaleString()}`;
  const validCount = params.invoices.filter((i) => i.status !== 'voided').length;
  const rows = params.invoices
    .map((inv) => {
      const payLabel =
        Array.isArray(inv.payments) && inv.payments.length > 0
          ? inv.payments.map((p) => `${String(p.type || 'cash').toUpperCase()} ${fmtRs(p.amount)}`).join(', ')
          : 'CASH';
      const itemsText = (inv.items || []).map((it) => `${it.qty}x ${it.name}`).join(', ');
      const statusTxt =
        inv.status === 'voided'
          ? 'VOIDED'
          : inv.status === 'refunded'
            ? 'REFUNDED'
            : inv.editedAt
              ? 'PAID (EDITED)'
              : 'PAID';
      return `<tr>
        <td><b>${escapeHtml(inv.dailyInvoiceNumber || inv.id)}</b><div style="font-size:9px;color:#64748B;">${escapeHtml(statusTxt)}</div></td>
        <td>${escapeHtml(new Date(inv.timeSettled || inv.timePlaced).toLocaleString('en-PK', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }))}</td>
        <td>${escapeHtml(inv.tableName || inv.orderType || 'POS')}</td>
        <td>${escapeHtml(inv.cashier || inv.server || '-')}</td>
        <td style="max-width:210px;">${escapeHtml(itemsText)}</td>
        <td>${escapeHtml(payLabel)}</td>
        <td class="num">${Number(inv.discount || 0) > 0 ? fmtRs(inv.discount) : '-'}</td>
        <td class="num"><b>${fmtRs(inv.total)}</b></td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(params.title)}</title><style>
    @page { size: A4; margin: 11mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #0F172A; margin: 0; font-size: 10.5px; }
    .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #52171B; padding-bottom: 9px; margin-bottom: 12px; }
    .hdr-left { display: flex; align-items: center; gap: 11px; }
    .logo { width: 52px; height: 52px; object-fit: contain; }
    h1 { margin: 0; font-size: 17px; color: #52171B; }
    .sub { color: #475569; font-size: 10.5px; margin-top: 2px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
    .kpi { border: 1px solid #CBD5E1; border-radius: 7px; padding: 7px 9px; background: #F8FAFC; }
    .kpi-lbl { font-size: 9.5px; color: #64748B; font-weight: 700; text-transform: uppercase; }
    .kpi-val { font-size: 14px; font-weight: 900; color: #0F172A; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 9.8px; }
    th, td { border: 1px solid #CBD5E1; padding: 4.5px 6px; text-align: left; vertical-align: top; }
    th { background: #52171B; color: #FFFFFF; font-weight: 800; }
    .num { text-align: right; white-space: nowrap; }
    .footer { margin-top: 14px; border-top: 1px dashed #94A3B8; padding-top: 7px; text-align: center; font-size: 9.5px; color: #475569; }
  </style></head><body>
    <div class="hdr">
      <div class="hdr-left">
        <img src="${SULTAN_LOGO_BASE64}" class="logo" alt="Sultan" />
        <div>
          <h1>${escapeHtml(params.title)}</h1>
          <div class="sub">${escapeHtml(params.subtitle)}</div>
        </div>
      </div>
      <div style="text-align:right;font-size:10px;">
        <div>Generated: ${escapeHtml(new Date().toLocaleString())}</div>
        <div><b>${params.invoices.length} Records (${validCount} Paid / ${params.voidedCount} Voided)</b></div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-lbl">Total Paid Revenue</div><div class="kpi-val" style="color:#047857">${fmtRs(params.totalRevenue)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Cash Collected</div><div class="kpi-val">${fmtRs(params.cashTotal)}${(params.cashTipsTotal || 0) > 0 ? `<div style="font-size:9px;color:#B45309;font-weight:700;">Tip Cash: -${fmtRs(params.cashTipsTotal || 0)} (${params.cashTipsCount || 0})</div>` : ''}</div></div>
      <div class="kpi"><div class="kpi-lbl">Card / Online</div><div class="kpi-val" style="color:#1D4ED8">${fmtRs(params.digitalTotal)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Service Charge (Dine-In)</div><div class="kpi-val" style="color:#0F766E">${fmtRs(params.totalServiceCharge || 0)}${(params.serviceChargeBillsCount || 0) > 0 ? `<div style="font-size:9px;color:#475569;font-weight:700;">${params.serviceChargeBillsCount} dine-in bill(s)</div>` : ''}</div></div>
      <div class="kpi"><div class="kpi-lbl">Discounts / Tax</div><div class="kpi-val" style="color:#B45309">${fmtRs(params.totalDiscount)} / ${fmtRs(params.totalTax)}</div></div>
    </div>

    ${Array.isArray(params.cashierTips) && params.cashierTips.length > 0 ? `
    <div style="margin-bottom:12px;border:1px solid #FDE68A;border-radius:7px;padding:8px 10px;background:#FFFBEB;">
      <div style="font-size:11px;font-weight:900;color:#92400E;margin-bottom:5px;text-transform:uppercase;">Cashier Tip Cash (${params.cashierTips.length} Entries • Total: -${fmtRs(params.cashTipsTotal || 0)} Deducted From Drawer)</div>
      <table><thead><tr><th>Time</th><th>Cashier</th><th>Invoice / Ref</th><th>Note</th><th class="num">Tip Cash</th></tr></thead><tbody>
        ${params.cashierTips.map((t) => `<tr><td>${escapeHtml(new Date(t.createdAt).toLocaleString('en-PK', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }))}</td><td><b>${escapeHtml(t.cashierName || 'Cashier')}</b></td><td>${escapeHtml(t.invoiceRef || '-')}</td><td>${escapeHtml(t.note || 'Tip Cash')}</td><td class="num" style="color:#B45309;"><b>-${fmtRs(t.amount)}</b></td></tr>`).join('')}
      </tbody></table>
    </div>` : ''}

    <table>
      <thead>
        <tr>
          <th>Invoice #</th>
          <th>Date &amp; Time</th>
          <th>Table / Type</th>
          <th>Cashier</th>
          <th>Items</th>
          <th>Payment</th>
          <th class="num">Disc</th>
          <th class="num">Total</th>
        </tr>
      </thead>
      <tbody>${rows || '<tr><td colspan="8">No invoices match the selected filter.</td></tr>'}</tbody>
    </table>

    <div class="footer">Sultan Restaurant POS — Invoices Audit Ledger • Powered by Nizaam Digital Solution</div>
  </body></html>`;
}

export function printHtmlDocument(
  html: string,
  frameId = 'sultan-a4-print-frame'
): { ok: boolean; message: string } {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') {
    return { ok: false, message: 'Direct A4 print is supported on desktop web terminals.' };
  }
  const old = document.getElementById(frameId);
  if (old) old.remove();
  const iframe = document.createElement('iframe');
  iframe.id = frameId;
  iframe.style.position = 'fixed';
  iframe.style.top = '-9999px';
  iframe.style.left = '-9999px';
  iframe.style.width = '210mm';
  iframe.style.height = '297mm';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {}
    }, 220);
    return { ok: true, message: 'A4 Print preview opened.' };
  }
  return { ok: false, message: 'Unable to open print preview frame.' };
}

/**
 * Generates a real A4 vector PDF via Sultan Central Hub (/api/reports/export-pdf)
 * and downloads it directly as a .pdf file into the user's Downloads folder.
 * Falls back cleanly to A4 browser Print-to-PDF if the server endpoint is unreachable.
 */
export async function downloadHtmlAsPdf(
  html: string,
  rawFilename: string
): Promise<{ ok: boolean; method: 'server-pdf' | 'browser-print'; filename: string; message: string }> {
  const safeBase = String(rawFilename || `Sultan_Report_${Date.now()}`)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.pdf$/i, '');
  const filename = `${safeBase}.pdf`;

  try {
    const base =
      Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : getActiveServerHttpUrl();

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 25000) : null;

    const res = await fetch(`${base.replace(/\/+$/, '')}/api/reports/export-pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ html, filename }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (timer) clearTimeout(timer);

    if (res.ok && Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const blob = await res.blob();
      if (blob.size > 500) {
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          try {
            document.body.removeChild(a);
            URL.revokeObjectURL(blobUrl);
          } catch {}
        }, 2500);
        return {
          ok: true,
          method: 'server-pdf',
          filename,
          message: `PDF saved to Downloads: ${filename}`,
        };
      }
    }
  } catch {
    // Graceful fallback below
  }

  const fallback = printHtmlDocument(html, 'sultan-pdf-fallback-frame');
  return {
    ok: fallback.ok,
    method: 'browser-print',
    filename,
    message: fallback.ok
      ? 'Print dialog opened — choose "Save as PDF" to save the report.'
      : fallback.message,
  };
}


export interface ShiftSlipSummary {
  totalSale: number;
  cashSales: number;
  cardSales: number;
  onlineSales: number;
  referenceSales: number;
  playlandSales: number;
  playlandCashSales: number;
  playlandTicketsCount: number;
  totalDiscounts: number;
  openingFloat: number;
  cashPayouts: number;
  balanceCash: number;
  ordersCount: number;
}

/**
 * Single authoritative breakdown for Thermal Z-Report / X-Report slip modal & print HTML.
 * Guarantees Total Sale, Total Card, Total Online, Playland, Total Discounts, and Balance Cash match invoices + Playland + shift ledger.
 */
export function computeShiftSlipSummary(
  shift: ShiftRecord | null | undefined,
  invoices: Invoice[] = [],
  fallbackFinancials?: {
    cashSales?: number;
    cardSales?: number;
    onlineSales?: number;
    referenceSales?: number;
    playlandSales?: number;
    playlandCashSales?: number;
    playlandTicketsCount?: number;
    cashPayouts?: number;
    expectedCash?: number;
    ordersCount?: number;
  },
  playlandTickets: PlaylandTicket[] = []
): ShiftSlipSummary {
  const openingFloat = getTotalShiftOpeningFloat(shift);
  const cashPayouts = Math.round(Number(shift?.cashPayouts ?? fallbackFinancials?.cashPayouts ?? 0));
  const shiftInvs = shift ? (invoices || []).filter((inv) => doesInvoiceBelongToShift(inv, shift)) : [];
  const shiftPlay = shift ? (playlandTickets || []).filter((pt) => doesPlaylandTicketBelongToShift(pt, shift)) : [];

  if (shiftInvs.length === 0 && shiftPlay.length === 0) {
    const cashSales = Math.round(Number(shift?.systemCashSales ?? fallbackFinancials?.cashSales ?? 0));
    const cardSales = Math.round(Number(shift?.systemCardSales ?? fallbackFinancials?.cardSales ?? 0));
    const onlineSales = Math.round(Number(shift?.systemOnlineSales ?? fallbackFinancials?.onlineSales ?? 0));
    const referenceSales = Math.round(Number(fallbackFinancials?.referenceSales ?? 0));
    const playlandSales = Math.round(Number(fallbackFinancials?.playlandSales ?? 0));
    const playlandCashSales = Math.round(Number(fallbackFinancials?.playlandCashSales ?? 0));
    const playlandTicketsCount = Math.round(Number(fallbackFinancials?.playlandTicketsCount ?? 0));
    const balanceCash =
      typeof shift?.expectedCashInDrawer === 'number' && shift?.status !== 'open'
        ? Math.round(shift.expectedCashInDrawer)
        : Math.round(openingFloat + cashSales - cashPayouts);
    return {
      totalSale: cashSales + cardSales + onlineSales + referenceSales,
      cashSales,
      cardSales,
      onlineSales,
      referenceSales,
      playlandSales,
      playlandCashSales,
      playlandTicketsCount,
      totalDiscounts: 0,
      openingFloat: Math.round(openingFloat),
      cashPayouts,
      balanceCash,
      ordersCount: Math.round(Number(fallbackFinancials?.ordersCount ?? 0)),
    };
  }

  let cashSales = 0;
  let cardSales = 0;
  let onlineSales = 0;
  let referenceSales = 0;
  let playlandSales = 0;
  let playlandCashSales = 0;
  let totalDiscounts = 0;
  let totalSale = 0;

  for (const inv of shiftInvs) {
    const invNet = Number(inv.total || 0);
    totalSale += invNet;
    totalDiscounts += Number(inv.discount || 0);

    if (Array.isArray(inv.payments) && inv.payments.length > 0) {
      for (const p of inv.payments) {
        const amt = Number(p?.amount || 0);
        if (p.type === 'card') cardSales += amt;
        else if (p.type === 'online') onlineSales += amt;
        else if (p.type === 'reference' || p.type === 'staff_khata' || p.type === 'supplier_khata' || p.type === 'customer_khata') referenceSales += amt;
        else cashSales += amt;
      }
    } else if (inv.referenceHeadId || inv.staffAccountId || inv.supplierAccountId || inv.customerKhataId) {
      referenceSales += invNet;
    } else {
      cashSales += invNet;
    }
  }

  for (const pt of shiftPlay) {
    const amt = Math.round(Number(pt.totalAmount || 0));
    if (amt <= 0) continue;
    playlandSales += amt;
    totalSale += amt;
    if (pt.paymentMethod === 'card') cardSales += amt;
    else if (pt.paymentMethod === 'online') onlineSales += amt;
    else if (pt.paymentMethod === 'reference' || pt.referenceHeadId || pt.referenceHeadName) referenceSales += amt;
    else {
      cashSales += amt;
      playlandCashSales += amt;
    }
  }

  cashSales = Math.round(cashSales);
  cardSales = Math.round(cardSales);
  onlineSales = Math.round(onlineSales);
  referenceSales = Math.round(referenceSales);

  return {
    totalSale: Math.round(totalSale),
    cashSales,
    cardSales,
    onlineSales,
    referenceSales,
    playlandSales: Math.round(playlandSales),
    playlandCashSales: Math.round(playlandCashSales),
    playlandTicketsCount: shiftPlay.length,
    totalDiscounts: Math.round(totalDiscounts),
    openingFloat: Math.round(openingFloat),
    cashPayouts,
    balanceCash: Math.round(openingFloat + cashSales - cashPayouts),
    ordersCount: shiftInvs.length + shiftPlay.length,
  };
}
