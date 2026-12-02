import type { Invoice, StaffMember } from '../store/restaurantStore';
import type { CashierDrawerEntry, ShiftRecord } from '../store/shiftStore';

export interface CashierShiftSummaryRow {
  cashierKey: string;
  cashierId: string;
  cashierName: string;
  username?: string;
  assignedFloors: string[];
  openingFloat: number;
  hasExplicitDrawer: boolean;
  openedAt?: number;
  ordersCount: number;
  cashSales: number;
  cardSales: number;
  onlineSales: number;
  totalSales: number;
  discounts: number;
  expectedCash: number;
}

export function normalizeCashierPersonKey(val?: string | null): string {
  if (!val) return '';
  return String(val)
    .replace(/\s*\((order taker|waiter|pos|staff|cashier|manager|floor manager|admin|duty manager)\)\s*/gi, '')
    .trim()
    .toLowerCase();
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

export function hasCashierOpenedDrawerInShift(
  shift: ShiftRecord | null | undefined,
  cashierId?: string | null,
  cashierName?: string | null,
  username?: string | null
): boolean {
  if (!shift) return false;
  const cleanId = (cashierId || '').trim();
  const cleanName = normalizeCashierPersonKey(cashierName);
  const cleanUser = (username || '').trim().toLowerCase();
  const drawers = getEffectiveShiftDrawers(shift);

  return drawers.some((d) => {
    if (cleanId && d.cashierId && d.cashierId === cleanId) return true;
    if (cleanUser && d.username && d.username.trim().toLowerCase() === cleanUser) return true;
    if (cleanName && normalizeCashierPersonKey(d.cashierName) === cleanName) return true;
    return false;
  });
}

export function getStaffAssignedFloors(
  member?: StaffMember | null
): string[] {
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
  staff: StaffMember[] = []
): {
  rows: CashierShiftSummaryRow[];
  totalOpeningFloat: number;
  totalCashSales: number;
  totalCardSales: number;
  totalOnlineSales: number;
  totalSales: number;
  totalOrders: number;
  totalDiscounts: number;
} {
  if (!shift) {
    return {
      rows: [],
      totalOpeningFloat: 0,
      totalCashSales: 0,
      totalCardSales: 0,
      totalOnlineSales: 0,
      totalSales: 0,
      totalOrders: 0,
      totalDiscounts: 0,
    };
  }

  const startT = Number(shift.openedAt || 0);
  const endT = Number(shift.closedAt || Date.now());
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
      const byN = staff.find(
        (s) => s && (normalizeCashierPersonKey(s.name) === n || (s.username && s.username.trim().toLowerCase() === n))
      );
      if (byN) return byN;
    }
    return undefined;
  };

  // 1. Seed every cashier who opened a drawer in this shift
  const drawers = getEffectiveShiftDrawers(shift);
  for (const d of drawers) {
    const matched = findStaffForCashier(d.cashierId, d.cashierName, d.username);
    const key = normalizeCashierPersonKey(matched?.name || d.cashierName) || d.cashierId || 'cashier';
    const floors =
      Array.isArray(d.assignedFloors) && d.assignedFloors.length > 0
        ? d.assignedFloors
        : getStaffAssignedFloors(matched);
    byKey.set(key, {
      cashierKey: key,
      cashierId: d.cashierId || matched?.id || key,
      cashierName: (d.cashierName || matched?.name || 'Cashier').replace(/\s*\([^)]*\)\s*$/g, '').trim(),
      username: d.username || matched?.username,
      assignedFloors: floors,
      openingFloat: Number(d.openingFloat || 0),
      hasExplicitDrawer: true,
      openedAt: d.openedAt,
      ordersCount: 0,
      cashSales: 0,
      cardSales: 0,
      onlineSales: 0,
      totalSales: 0,
      discounts: 0,
      expectedCash: Number(d.openingFloat || 0),
    });
  }

  // 2. Attribute every settled invoice within this shift window to its exact cashier
  const shiftInvoices = (invoices || []).filter((inv) => {
    if (!inv || inv.status === 'voided' || inv.isUnpaidBill || inv.status === 'unpaid') return false;
    const t = Number(inv.timeSettled || inv.timePlaced || 0);
    return t >= startT && t <= endT;
  });

  for (const inv of shiftInvoices) {
    const rawCashier = inv.cashier || inv.server || shift.cashierName || 'Cashier';
    const normKey = normalizeCashierPersonKey(rawCashier) || 'cashier';
    let row = byKey.get(normKey);
    if (!row) {
      const matched = findStaffForCashier(undefined, rawCashier, normKey);
      const displayName = (matched?.name || rawCashier).replace(/\s*\([^)]*\)\s*$/g, '').trim() || 'Cashier';
      row = {
        cashierKey: normKey,
        cashierId: matched?.id || normKey,
        cashierName: displayName,
        username: matched?.username,
        assignedFloors: getStaffAssignedFloors(matched),
        openingFloat: 0,
        hasExplicitDrawer: false,
        ordersCount: 0,
        cashSales: 0,
        cardSales: 0,
        onlineSales: 0,
        totalSales: 0,
        discounts: 0,
        expectedCash: 0,
      };
      byKey.set(normKey, row);
    }

    row.ordersCount += 1;
    row.discounts += Number(inv.discount || 0);

    if (Array.isArray(inv.payments) && inv.payments.length > 0) {
      for (const p of inv.payments) {
        const amt = Number(p?.amount || 0);
        if (p.type === 'cash') row.cashSales += amt;
        else if (p.type === 'card') row.cardSales += amt;
        else if (p.type === 'online') row.onlineSales += amt;
        else row.cashSales += amt;
      }
    } else {
      row.cashSales += Number(inv.total || 0);
    }

    row.totalSales = row.cashSales + row.cardSales + row.onlineSales;
    row.expectedCash = row.openingFloat + row.cashSales;
  }

  const rows = Array.from(byKey.values()).sort((a, b) => b.totalSales - a.totalSales || b.openingFloat - a.openingFloat);
  return {
    rows,
    totalOpeningFloat: rows.reduce((s, r) => s + r.openingFloat, 0),
    totalCashSales: rows.reduce((s, r) => s + r.cashSales, 0),
    totalCardSales: rows.reduce((s, r) => s + r.cardSales, 0),
    totalOnlineSales: rows.reduce((s, r) => s + r.onlineSales, 0),
    totalSales: rows.reduce((s, r) => s + r.totalSales, 0),
    totalOrders: rows.reduce((s, r) => s + r.ordersCount, 0),
    totalDiscounts: rows.reduce((s, r) => s + r.discounts, 0),
  };
}
