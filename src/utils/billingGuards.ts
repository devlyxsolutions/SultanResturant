import type { Invoice, OrderItem, PendingTakeawayOrder, StaffMember, Table, Ticket } from '../store/restaurantStore';
import type { ShiftRecord } from '../store/shiftStore';
import type { SystemSettings } from '../store/settingsStore';
import {
  hasConfiguredCancellationPassword,
  isCancellationPasswordRequired,
  verifyCancellationPassword,
} from './cancellationGuard';

export interface FraudCheckInput {
  subTotal: number;
  total: number;
  discountVal: number;
  roundOffAmount: number;
  hasReferencePayment: boolean;
  hasStaffKhataPayment?: boolean;
  tempBillPrintedTotal?: number;
  isSplitBill?: boolean;
  settings?: Partial<SystemSettings> | null;
}

export interface FraudCheckResult {
  requiresAuth: boolean;
  flags: string[];
  reasons: string[];
  tempBillDropAmount: number;
}

export function evaluateBillFraudTriggers(input: FraudCheckInput): FraudCheckResult {
  const settings = input.settings || {};
  const enabled = settings.fraudGuardEnabled !== false;
  const maxDiscAmt = Math.max(0, Number(settings.maxDiscountWithoutAuthAmount ?? 200));
  const maxDiscPct = Math.max(0, Number(settings.maxDiscountWithoutAuthPercent ?? 5));
  const requireTempDropAuth = settings.requireAuthOnTempBillReduction !== false;
  const requireRefAuth = Boolean(settings.requireAuthOnReferenceCheckout);

  const subTotal = Math.max(0, Number(input.subTotal || 0));
  const total = Math.max(0, Number(input.total || 0));
  const discountVal = Math.max(0, Number(input.discountVal || 0));
  const roundOffAmount = Number(input.roundOffAmount || 0);
  const printedTotal = Math.max(0, Number(input.tempBillPrintedTotal || 0));
  const tempBillDropAmount =
    !input.isSplitBill && printedTotal > 0 && total < printedTotal - 1
      ? Math.round(printedTotal - total)
      : 0;

  const flags: string[] = [];
  const reasons: string[] = [];
  let requiresAuth = false;

  if (tempBillDropAmount > 0) {
    flags.push('TEMP_BILL_REDUCED');
    reasons.push(
      `Temp Bill Rs. ${Math.round(printedTotal).toLocaleString()} ke baad bill Rs. ${tempBillDropAmount.toLocaleString()} kam kiya gaya (New Total: Rs. ${Math.round(total).toLocaleString()}).`
    );
    if (enabled && requireTempDropAuth) requiresAuth = true;
  }

  const discPct = subTotal > 0 ? (discountVal / subTotal) * 100 : 0;
  if (!input.hasStaffKhataPayment && discountVal > 0 && (discountVal > maxDiscAmt || discPct > maxDiscPct)) {
    flags.push('HEAVY_DISCOUNT');
    reasons.push(
      `Manual Discount Rs. ${Math.round(discountVal).toLocaleString()} (${discPct.toFixed(1)}%) limit (Rs. ${maxDiscAmt} / ${maxDiscPct}%) se zyada hai.`
    );
    if (enabled) requiresAuth = true;
  }

  const maxNegRoundOff = Math.max(100, maxDiscAmt);
  if (roundOffAmount < -maxNegRoundOff) {
    flags.push('HEAVY_NEGATIVE_ROUNDOFF');
    reasons.push(
      `Negative Round-Off (Rs. ${Math.round(roundOffAmount).toLocaleString()}) allowed limit (-Rs. ${maxNegRoundOff}) se zyada hai.`
    );
    if (enabled) requiresAuth = true;
  }

  if (input.hasReferencePayment) {
    flags.push('REFERENCE_BILL');
    if (enabled && requireRefAuth) {
      reasons.push('Reference / Owner Account checkout ke liye Manager / Master authorization zaroori hai.');
      requiresAuth = true;
    }
  }

  if (input.hasStaffKhataPayment) {
    // Staff Khata checkout uses on-spot discount without password prompt per store policy
    flags.push('STAFF_KHATA_BILL');
  }

  return { requiresAuth, flags, reasons, tempBillDropAmount };
}

export function verifyFraudAuthSecret(
  enteredSecret: string,
  settings?: Partial<SystemSettings> | null,
  staff: StaffMember[] = []
): { ok: boolean; authorizedBy?: string; error?: string } {
  const secret = String(enteredSecret || '').trim();
  if (!secret) {
    return { ok: false, error: 'Please enter Manager/Admin PIN or Cancellation Password.' };
  }

  // 1. If Master Cancellation Password is enabled & configured, enforce it strictly first
  if (isCancellationPasswordRequired(settings) && hasConfiguredCancellationPassword(settings)) {
    const res = verifyCancellationPassword(secret, settings, staff);
    if (res.ok) return { ok: true, authorizedBy: 'Master Cancellation Password' };
    return { ok: false, error: res.error || 'Incorrect Cancellation Password.' };
  }

  // 2. Otherwise check configured Cancellation Password (if set) OR any active Admin/Manager PIN
  if (hasConfiguredCancellationPassword(settings) && secret === String(settings?.cancellationPassword || '').trim()) {
    return { ok: true, authorizedBy: 'Cancellation Password' };
  }

  const matchedManager = (Array.isArray(staff) ? staff : []).find((s) => {
    if (!s || s.status === 'Inactive') return false;
    const role = String(s.role || '').trim().toLowerCase();
    const customRoleId = String(s.customRoleId || '').trim().toLowerCase();
    const isApprover =
      s.id === 'st-master' ||
      role === 'admin' ||
      role === 'manager' ||
      role === 'floor manager' ||
      customRoleId === 'role-admin' ||
      customRoleId === 'role-manager';
    return isApprover && String(s.pin || '').trim() === secret;
  });

  if (matchedManager) {
    return { ok: true, authorizedBy: `${matchedManager.name} (${matchedManager.role})` };
  }

  return { ok: false, error: 'Invalid Admin / Manager PIN or Cancellation Password.' };
}

export function findClosedShiftForInvoice(
  inv: Invoice | null | undefined,
  shifts: ShiftRecord[] = []
): ShiftRecord | null {
  if (!inv || !Array.isArray(shifts) || shifts.length === 0) return null;
  const closedShifts = shifts.filter((s) => s && s.status !== 'open');
  if (closedShifts.length === 0) return null;

  if (inv.shiftId) {
    const direct = closedShifts.find((s) => s.id === inv.shiftId);
    if (direct) return direct;
  }

  const ts = Number(inv.timeSettled || inv.timePlaced || 0);
  if (ts > 0) {
    for (const s of closedShifts) {
      const start = Number(s.openedAt || 0);
      const end = Number(s.closedAt || 0);
      if (start > 0 && end >= start && ts >= start && ts <= end + 60000) {
        return s;
      }
    }
  }
  return null;
}

export interface WaiterHandoverRow {
  waiterName: string;
  totalAmount: number;
  count: number;
  tables: string[];
  paymentMethods: string[];
  oldestCollectedAt: number;
}

export function computeWaiterHandoverSummary(
  tables: Table[] = [],
  invoices: Invoice[] = []
): { totalAmount: number; totalCount: number; byWaiter: WaiterHandoverRow[] } {
  const receivedIds = new Set<string>();
  for (const inv of Array.isArray(invoices) ? invoices : []) {
    if (inv && (inv as any).waiterPayId) {
      receivedIds.add(String((inv as any).waiterPayId));
    }
  }

  const map = new Map<string, WaiterHandoverRow>();
  let totalAmount = 0;
  let totalCount = 0;

  for (const t of Array.isArray(tables) ? tables : []) {
    const col = t?.waiterPaymentCollection;
    if (!col || col.status !== 'pending_cashier') continue;
    if (col.id && receivedIds.has(col.id)) continue;
    const wName = String(col.collectedByWaiter || t.server || 'Order Taker').trim();
    const key = wName.toLowerCase();
    const amt = Math.round(Number(col.totalAmount || 0));
    const method = String(col.paymentMethod || 'cash').toUpperCase();
    const prev = map.get(key) || {
      waiterName: wName,
      totalAmount: 0,
      count: 0,
      tables: [],
      paymentMethods: [],
      oldestCollectedAt: Number(col.collectedAt || Date.now()),
    };
    prev.totalAmount += amt;
    prev.count += 1;
    if (t.name && !prev.tables.includes(t.name)) prev.tables.push(t.name);
    if (!prev.paymentMethods.includes(method)) prev.paymentMethods.push(method);
    if (col.collectedAt && col.collectedAt < prev.oldestCollectedAt) {
      prev.oldestCollectedAt = col.collectedAt;
    }
    map.set(key, prev);
    totalAmount += amt;
    totalCount += 1;
  }

  const byWaiter = Array.from(map.values()).sort((a, b) => b.totalAmount - a.totalAmount);
  return { totalAmount, totalCount, byWaiter };
}

export interface HeldBillCandidate {
  id: string;
  heldAt: number;
  label?: string;
  orderType?: 'takeaway' | 'dine-in' | 'delivery';
  selectedTableId?: string;
  tableName?: string;
  takeawayCustomerName?: string;
  activeTakeawayPendingId?: string | null;
  activeDeliverySessionId?: string | null;
  selectedCustomerId?: string;
  loadedCart?: OrderItem[];
  loadedTicketId?: string | null;
  total?: number;
}

export interface PruneHeldBillsContext {
  operationalDayStartAt?: number;
  tables?: Table[];
  pendingTakeaways?: PendingTakeawayOrder[];
  tickets?: Ticket[];
  invoices?: Invoice[];
  settledTicketIds?: string[];
  deletedTicketIds?: string[];
}

export function matchesSettledOrderForHeld(
  hb: HeldBillCandidate | null | undefined,
  target: {
    tableId?: string | null;
    tableName?: string | null;
    pendingTakeawayId?: string | null;
    deliverySessionId?: string | null;
    ticketId?: string | null;
    customerName?: string | null;
    total?: number;
  }
): boolean {
  if (!hb) return false;
  if (target.tableId && hb.selectedTableId && hb.selectedTableId === target.tableId) return true;
  if (target.tableName && hb.tableName && hb.tableName.trim().toLowerCase() === target.tableName.trim().toLowerCase()) {
    return true;
  }
  if (target.pendingTakeawayId && hb.activeTakeawayPendingId && hb.activeTakeawayPendingId === target.pendingTakeawayId) {
    return true;
  }
  if (target.deliverySessionId && hb.activeDeliverySessionId && hb.activeDeliverySessionId === target.deliverySessionId) {
    return true;
  }
  if (target.ticketId && hb.loadedTicketId && hb.loadedTicketId === target.ticketId) {
    return true;
  }
  const hbCust = (hb.takeawayCustomerName || '').trim().toLowerCase();
  const targetCust = (target.customerName || '').trim().toLowerCase();
  if (
    hbCust &&
    targetCust &&
    hbCust === targetCust &&
    (!target.total || Math.abs(Math.round(Number(hb.total || 0)) - Math.round(Number(target.total || 0))) <= 5)
  ) {
    return true;
  }
  return false;
}

/**
 * Automatically removes Held POS Bills that belong to a prior closed day/shift OR
 * correspond to an order/table/takeaway/ticket that has already been paid off or cancelled.
 */
export function prunePaidHeldBills<T extends HeldBillCandidate>(
  heldBills: T[],
  ctx: PruneHeldBillsContext
): T[] {
  if (!Array.isArray(heldBills) || heldBills.length === 0) return [];

  const opDayStart = Number(ctx.operationalDayStartAt || 0);
  const tableMap = new Map<string, Table>();
  for (const t of ctx.tables || []) {
    if (t?.id) tableMap.set(t.id, t);
  }
  const twMap = new Map<string, PendingTakeawayOrder>();
  for (const tw of ctx.pendingTakeaways || []) {
    if (tw?.id) twMap.set(tw.id, tw);
  }
  const tkMap = new Map<string, Ticket>();
  const tkByOwner = new Map<string, Ticket[]>();
  for (const tk of ctx.tickets || []) {
    if (!tk?.id) continue;
    tkMap.set(tk.id, tk);
    if (tk.tableId) {
      const arr = tkByOwner.get(tk.tableId) || [];
      arr.push(tk);
      tkByOwner.set(tk.tableId, arr);
    }
  }
  const settledTicketSet = new Set<string>(ctx.settledTicketIds || []);
  const deletedTicketSet = new Set<string>(ctx.deletedTicketIds || []);

  const paidInvoices = (ctx.invoices || []).filter(
    (inv) => inv && inv.status !== 'voided' && inv.status !== 'refunded'
  );

  return heldBills.filter((hb) => {
    if (!hb || !hb.id) return false;
    const heldAt = Number(hb.heldAt || 0);

    // 1. Any held bill from before the active operational day / last closed shift is stale
    if (opDayStart > 0 && heldAt > 0 && heldAt < opDayStart) {
      return false;
    }

    // 2. Loaded KOT ticket settled / cancelled / deleted
    if (hb.loadedTicketId) {
      if (settledTicketSet.has(hb.loadedTicketId) || deletedTicketSet.has(hb.loadedTicketId)) {
        return false;
      }
      const tk = tkMap.get(hb.loadedTicketId);
      if (tk && (tk.isSettled || String(tk.status) === 'cancelled')) {
        return false;
      }
    }

    // 3. Dine-In table settled or released after hold
    if (hb.selectedTableId) {
      const tbl = tableMap.get(hb.selectedTableId);
      if (tbl) {
        if (Number(tbl.lastSettledAt || 0) >= heldAt - 5000) {
          return false;
        }
        const hadSentOrder = Boolean(hb.loadedTicketId || (hb.loadedCart && hb.loadedCart.length > 0));
        if (hadSentOrder && tbl.status === 'available' && (!tbl.orders || tbl.orders.length === 0)) {
          return false;
        }
      }
      const paidForTable = paidInvoices.some((inv) => {
        const invTs = Number(inv.timeSettled || inv.timePlaced || 0);
        if (invTs < heldAt - 5000) return false;
        if (inv.tableId && inv.tableId === hb.selectedTableId) return true;
        if (hb.tableName && inv.tableName && inv.tableName.trim().toLowerCase() === hb.tableName.trim().toLowerCase()) {
          return true;
        }
        return false;
      });
      if (paidForTable) return false;
    }

    // 4. Takeaway Pending order settled / cancelled
    if (hb.activeTakeawayPendingId) {
      const tw = twMap.get(hb.activeTakeawayPendingId);
      if (tw && (tw.status === 'settled' || tw.status === 'cancelled')) {
        return false;
      }
      if (tw && Array.isArray(tw.ticketIds) && tw.ticketIds.length > 0) {
        const allTkDone = tw.ticketIds.every((id) => {
          if (settledTicketSet.has(id) || deletedTicketSet.has(id)) return true;
          const tk = tkMap.get(id);
          return Boolean(tk && (tk.isSettled || String(tk.status) === 'cancelled'));
        });
        if (allTkDone) return false;
      }
      const paidForTw = paidInvoices.some((inv) => {
        const invTs = Number(inv.timeSettled || inv.timePlaced || 0);
        if (invTs < heldAt - 5000) return false;
        if (inv.customer?.id && inv.customer.id === hb.activeTakeawayPendingId) return true;
        return false;
      });
      if (paidForTw) return false;
    }

    // 5. Delivery session tickets settled
    if (hb.activeDeliverySessionId) {
      const delTks = tkByOwner.get(hb.activeDeliverySessionId) || [];
      if (delTks.length > 0 && delTks.every((tk) => tk.isSettled || String(tk.status) === 'cancelled')) {
        return false;
      }
    }

    // 6. Walk-in / named Takeaway / Delivery matched by customer name + amount after heldAt
    const twGuest = (hb.takeawayCustomerName || '').trim().toLowerCase();
    if (twGuest && Math.round(Number(hb.total || 0)) > 0) {
      const matchedNamedPaid = paidInvoices.some((inv) => {
        const invTs = Number(inv.timeSettled || inv.timePlaced || 0);
        if (invTs < heldAt - 5000) return false;
        const invCust = (inv.customer?.name || '').trim().toLowerCase();
        const invTbl = (inv.tableName || '').trim().toLowerCase();
        const sameName =
          invCust === twGuest ||
          invTbl === `takeaway • ${twGuest}` ||
          invTbl === twGuest;
        if (!sameName) return false;
        return Math.abs(Math.round(Number(inv.total || 0)) - Math.round(Number(hb.total || 0))) <= 5;
      });
      if (matchedNamedPaid) return false;
    }

    return true;
  });
}

/** Returns valid Temp Bill total strictly for the table's current sitting (ignores stale pre-settlement leftovers). */
export function resolveCurrentSittingTempBillTotal(table?: Partial<Table> | null): number {
  if (!table || (table.status !== 'occupied' && table.status !== 'billed')) return 0;
  const printedTotal = Math.max(0, Number(table.tempBillPrintedTotal || 0));
  if (!(printedTotal > 0)) return 0;
  const lastSettledAt = Number(table.lastSettledAt || 0);
  const printedAt = Number(table.tempBillPrintedAt || 0);
  if (lastSettledAt > 0 && printedAt > 0 && printedAt <= lastSettledAt) {
    return 0;
  }
  return printedTotal;
}

/** Scrubs stale temp-bill fields whenever a table is available or carries pre-settlement metadata. */
export function scrubStaleTableTempBill(table: Table): Table {
  if (!table) return table;
  if (table.status === 'available') {
    if (
      table.tempBillPrintedTotal === undefined &&
      table.tempBillPrintedAt === undefined &&
      table.tempBillPrintedBy === undefined &&
      table.tempBillPrintCount === undefined &&
      table.billedAt === undefined &&
      table.lastInvoiceId === undefined
    ) {
      return table;
    }
    return {
      ...table,
      tempBillPrintedTotal: undefined,
      tempBillPrintedAt: undefined,
      tempBillPrintedBy: undefined,
      tempBillPrintCount: undefined,
      billedAt: undefined,
      lastInvoiceId: undefined,
    };
  }
  const lastSettledAt = Number(table.lastSettledAt || 0);
  const printedAt = Number(table.tempBillPrintedAt || 0);
  if (lastSettledAt > 0 && printedAt > 0 && printedAt <= lastSettledAt && Number(table.tempBillPrintedTotal || 0) > 0) {
    return {
      ...table,
      tempBillPrintedTotal: undefined,
      tempBillPrintedAt: undefined,
      tempBillPrintedBy: undefined,
      tempBillPrintCount: undefined,
    };
  }
  return table;
}

/**
 * Normalizes invoice payment allocations so applied `amount` sum matches `invoiceTotal`
 * even when Cash, Card, or Online has a tendered > bill amount (preventing Rs. 130+ revenue inflation).
 */
export function normalizeInvoicePaymentsToTotal<T extends { type?: string; amount?: number; tendered?: number; change?: number }>(
  payments: T[],
  invoiceTotal: number
): T[] {
  const valid = (Array.isArray(payments) ? payments : []).filter((p) => p && Number(p.amount || 0) > 0);
  if (valid.length === 0) return [];
  const totalDue = Math.max(0, Number(invoiceTotal || 0));
  const totalCollected = valid.reduce((s, p) => s + Number(p.amount || 0), 0);
  let excess = Math.max(0, totalCollected - totalDue);
  if (excess <= 0.01) {
    return valid.map((p) => ({ ...p }));
  }

  // Deduct excess (change/over-entry) first from cash if present, otherwise from any over-tendered leg (card/online)
  const sortedIndices = valid
    .map((p, idx) => ({ idx, isCash: p.type === 'cash' ? 0 : 1 }))
    .sort((a, b) => a.isCash - b.isCash || b.idx - a.idx)
    .map((x) => x.idx);

  const out = valid.map((p) => ({ ...p }));
  for (const idx of sortedIndices) {
    if (excess <= 0.01) break;
    const leg = out[idx];
    const legAmt = Number(leg.amount || 0);
    const deduct = Math.min(legAmt, excess);
    if (deduct > 0) {
      out[idx] = {
        ...leg,
        tendered: leg.tendered ?? legAmt,
        amount: Math.max(0, Math.round((legAmt - deduct) * 100) / 100),
        change: Math.round((Number(leg.change || 0) + deduct) * 100) / 100,
      };
      excess -= deduct;
    }
  }
  return out;
}
