import type { Invoice, StaffMember, Table } from '../store/restaurantStore';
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
  if (discountVal > 0 && (discountVal > maxDiscAmt || discPct > maxDiscPct)) {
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
