import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { appStorage } from './storage';

export type ShiftType = 'Morning' | 'Evening' | 'Night';
export type ShiftStatus = 'open' | 'closed' | 'audited';

export interface CashDenominations {
  d5000: number;
  d1000: number;
  d500: number;
  d100: number;
  d50: number;
  d20: number;
  d10: number;
  coins: number;
}

export interface CashierDrawerEntry {
  cashierId: string;
  cashierName: string;
  username?: string;
  assignedFloors?: string[];
  openingFloat: number;
  openedAt: number;
  notes?: string;
  updatedAt?: number;
  editedBy?: string;
  // Independent per-cashier drawer closing & blind audit fields
  status?: 'open' | 'closed';
  closedAt?: number;
  closedBy?: string;
  actualCountedCash?: number;
  denominations?: CashDenominations;
  closingNotes?: string;
  systemCashSales?: number;
  systemCardSales?: number;
  systemOnlineSales?: number;
  systemTotalSales?: number;
  settledOrdersCount?: number;
  cashPayouts?: number;
  expectedCashInDrawer?: number;
  cashVariance?: number;
  varianceType?: 'balanced' | 'shortage' | 'overage';
}

export interface CashierTipEntry {
  id: string;
  shiftId: string;
  cashierId: string;
  cashierName: string;
  amount: number;
  method: 'cash';
  invoiceRef?: string;
  note?: string;
  createdAt: number;
}

export function getShiftCashTipsTotal(
  shift?: ShiftRecord | null,
  cashierId?: string,
  cashierName?: string
): number {
  const tips = Array.isArray(shift?.cashierTips) ? shift!.cashierTips : [];
  const normId = (v?: string) => String(v || '').trim().toLowerCase();
  const normName = (v?: string) =>
    String(v || '')
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  const cId = normId(cashierId);
  const cName = normName(cashierName);
  return tips.reduce((sum, t) => {
    if (!t || t.method !== 'cash') return sum;
    if (cId || cName) {
      const tId = normId(t.cashierId);
      const tName = normName(t.cashierName);
      const match = (cId && tId && cId === tId) || (cName && tName && cName === tName);
      if (!match) return sum;
    }
    return sum + Math.max(0, Math.round(Number(t.amount || 0)));
  }, 0);
}

export interface ShiftRecord {
  id: string;
  shiftType: ShiftType;
  registerId: string;
  cashierId: string;
  cashierName: string;
  openedAt: number;
  openedBy: string;
  openingFloat: number;
  openingNotes?: string;
  openingFloatEditedBy?: string;
  openingFloatEditedAt?: number;
  openingFloatEditReason?: string;
  cashierDrawers?: CashierDrawerEntry[];
  cashierTips?: CashierTipEntry[];
  updatedAt?: number;
  status: ShiftStatus;

  // Blind Cashier Closing Fields (Only entered by Cashier without seeing system totals)
  closedAt?: number;
  closedBy?: string;
  closedRole?: string;
  actualCountedCash?: number;
  denominations?: CashDenominations;
  cardSlipsCount?: number;
  cardSlipsTotal?: number;
  cashierNotes?: string;

  // System Recorded Totals (Hidden from Cashier during Shift Close; visible to Manager/Admin)
  systemCashSales?: number;
  systemCardSales?: number;
  systemOnlineSales?: number;
  systemTotalSales?: number;
  settledOrdersCount?: number;
  cashPayouts?: number;
  expectedCashInDrawer?: number; // openingFloat + systemCashSales - cashPayouts
  cashVariance?: number; // actualCountedCash - expectedCashInDrawer
  varianceType?: 'balanced' | 'shortage' | 'overage';

  // Manager Audit & Approval
  auditedBy?: string;
  auditedAt?: number;
  auditNotes?: string;
  isApproved?: boolean;
}

export const INITIAL_DENOMINATIONS: CashDenominations = {
  d5000: 0,
  d1000: 0,
  d500: 0,
  d100: 0,
  d50: 0,
  d20: 0,
  d10: 0,
  coins: 0,
};

export function calculateDenominationTotal(denoms: CashDenominations): number {
  return (
    (denoms.d5000 || 0) * 5000 +
    (denoms.d1000 || 0) * 1000 +
    (denoms.d500 || 0) * 500 +
    (denoms.d100 || 0) * 100 +
    (denoms.d50 || 0) * 50 +
    (denoms.d20 || 0) * 20 +
    (denoms.d10 || 0) * 10 +
    (denoms.coins || 0)
  );
}

export const INITIAL_SHIFTS: ShiftRecord[] = [];

const isLegacyDummyShift = (s: ShiftRecord | null | undefined): boolean => {
  if (!s) return true;
  const note = (s.openingNotes || '').trim();
  if (
    note === 'Morning float issued: Rs. 5,000 in petty change.' ||
    note === 'Dinner rush shift. Rs. 8,000 float given to drawer.'
  ) {
    return true;
  }
  if (s.cashierName === 'Sara Ahmed' && s.systemTotalSales === 66250 && s.settledOrdersCount === 22) {
    return true;
  }
  return false;
};

interface ShiftState {
  shifts: ShiftRecord[];
  activeShiftId: string | null;
  dummyPurgeVersion?: number;

  // Actions
  openShift: (params: {
    shiftType: ShiftType;
    registerId: string;
    cashierId: string;
    cashierName: string;
    username?: string;
    assignedFloors?: string[];
    openedBy: string;
    openingFloat: number;
    openingNotes?: string;
  }) => ShiftRecord | null;

  upsertCashierDrawer: (
    shiftId: string,
    entry: {
      cashierId: string;
      cashierName: string;
      username?: string;
      assignedFloors?: string[];
      openingFloat: number;
      notes?: string;
      editedBy?: string;
    }
  ) => ShiftRecord | null;

  closeCashierDrawerBlind: (
    shiftId: string,
    params: {
      cashierId: string;
      cashierName: string;
      username?: string;
      assignedFloors?: string[];
      countedCash: number;
      denominations?: CashDenominations;
      closingNotes?: string;
      closedBy: string;
      systemCashSales: number;
      systemCardSales: number;
      systemOnlineSales: number;
      settledOrdersCount: number;
      cashPayouts?: number;
    }
  ) => ShiftRecord | null;

  reopenCashierDrawer: (
    shiftId: string,
    cashierId: string,
    reopenedBy: string,
    cashierName?: string
  ) => ShiftRecord | null;

  closeShiftBlind: (
    shiftId: string,
    params: {
      countedCash: number;
      denominations?: CashDenominations;
      cardSlipsCount?: number;
      cardSlipsTotal?: number;
      cashierNotes?: string;
      closedBy: string;
      closedRole?: string;
      systemCashSales: number;
      systemCardSales: number;
      systemOnlineSales: number;
      settledOrdersCount: number;
      cashPayouts: number;
    }
  ) => ShiftRecord | null;

  auditShift: (
    shiftId: string,
    params: {
      auditedBy: string;
      auditNotes: string;
      isApproved: boolean;
    }
  ) => void;

  updateShiftOpeningFloat: (
    shiftId: string,
    newOpeningFloat: number,
    editedBy: string,
    reason?: string
  ) => ShiftRecord | null;

  reopenShift: (shiftId: string, reopenedBy: string) => void;
  addShiftTip: (
    shiftId: string,
    params: {
      cashierId: string;
      cashierName: string;
      amount: number;
      invoiceRef?: string;
      note?: string;
    }
  ) => CashierTipEntry | null;

  deleteShiftTip: (shiftId: string, tipId: string) => void;

  setActiveShiftId: (shiftId: string | null) => void;
  getActiveShift: () => ShiftRecord | null;
  syncFromServer: (remote: { shifts?: ShiftRecord[]; activeShiftId?: string | null }) => void;
}

const normalizeDrawerKey = (d?: { cashierId?: string; cashierName?: string; username?: string }): string => {
  if (!d) return '';
  if (d.cashierId && d.cashierId.trim()) return `id:${d.cashierId.trim().toLowerCase()}`;
  if (d.username && d.username.trim()) return `u:${d.username.trim().toLowerCase()}`;
  return `n:${String(d.cashierName || '').replace(/\s*\([^)]*\)\s*/g, '').trim().toLowerCase()}`;
};

const mergeCashierDrawers = (
  a?: CashierDrawerEntry[],
  b?: CashierDrawerEntry[]
): CashierDrawerEntry[] | undefined => {
  const listA = Array.isArray(a) ? a : [];
  const listB = Array.isArray(b) ? b : [];
  if (listA.length === 0 && listB.length === 0) return undefined;
  const map = new Map<string, CashierDrawerEntry>();
  for (const item of [...listA, ...listB]) {
    if (!item || (!item.cashierId && !item.cashierName)) continue;
    const key = normalizeDrawerKey(item);
    const prev = map.get(key);
    const itemTs = Math.max(Number(item.updatedAt || 0), Number(item.closedAt || 0), Number(item.openedAt || 0));
    const prevTs = prev ? Math.max(Number(prev.updatedAt || 0), Number(prev.closedAt || 0), Number(prev.openedAt || 0)) : -1;
    if (!prev || itemTs >= prevTs) {
      map.set(key, item);
    }
  }
  return Array.from(map.values()).sort((x, y) => Number(x.openedAt || 0) - Number(y.openedAt || 0));
};

export const useShiftStore = create<ShiftState>()(
  persist(
    (set, get) => ({
      shifts: [],
      activeShiftId: null,
      dummyPurgeVersion: 1,

      openShift: (params) => {
        // STRICT SHIFT LOCK: NEVER auto-close a previous open shift!
        // User MUST explicitly close the currently open shift before opening a new one.
        const existingOpen = get().shifts.find((s) => s && s.status === 'open');
        if (existingOpen) {
          if (get().activeShiftId !== existingOpen.id) {
            set({ activeShiftId: existingOpen.id });
          }
          return null;
        }

        const now = Date.now();
        const pktDateStr = new Date(now + 5 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
        const existingShifts = get().shifts || [];
        const existingShiftIds = new Set(existingShifts.map((s) => s?.id).filter(Boolean));
        let maxSeqNum = existingShifts.length;
        for (const s of existingShifts) {
          const m = s?.id ? /-(\d+)$/.exec(String(s.id)) : null;
          if (m) {
            const n = Number(m[1]);
            if (Number.isFinite(n) && n > maxSeqNum) maxSeqNum = n;
          }
        }
        let nextSeq = maxSeqNum + 1;
        let id = `SH-${pktDateStr}-${String(nextSeq).padStart(2, '0')}`;
        while (existingShiftIds.has(id)) {
          nextSeq += 1;
          id = `SH-${pktDateStr}-${String(nextSeq).padStart(2, '0')}`;
        }

        const newShift: ShiftRecord = {
          id,
          shiftType: params.shiftType,
          registerId: params.registerId,
          cashierId: params.cashierId,
          cashierName: params.cashierName,
          openedAt: now,
          openedBy: params.openedBy,
          openingFloat: params.openingFloat,
          openingNotes: params.openingNotes,
          cashierDrawers: [
            {
              cashierId: params.cashierId,
              cashierName: params.cashierName,
              username: params.username,
              assignedFloors: params.assignedFloors,
              openingFloat: Math.max(0, Math.round(Number(params.openingFloat) || 0)),
              openedAt: now,
              updatedAt: now,
              notes: params.openingNotes,
              status: 'open',
            },
          ],
          updatedAt: now,
          status: 'open',
        };

        set((state) => ({
          shifts: [newShift, ...state.shifts],
          activeShiftId: newShift.id,
        }));

        return newShift;
      },

      upsertCashierDrawer: (shiftId, entry) => {
        const now = Date.now();
        const safeFloat = Math.max(0, Math.round(Number(entry.openingFloat) || 0));
        let updated: ShiftRecord | null = null;
        set((state) => ({
          shifts: state.shifts.map((s) => {
            if (s.id !== shiftId) return s;
            const existingDrawers: CashierDrawerEntry[] = Array.isArray(s.cashierDrawers)
              ? [...s.cashierDrawers]
              : [];
            // Preserve the shift opener's original opening float as their own drawer if not yet seeded
            const openerKey = normalizeDrawerKey({ cashierId: s.cashierId, cashierName: s.cashierName });
            const hasOpener = existingDrawers.some((d) => normalizeDrawerKey(d) === openerKey);
            if (!hasOpener && (s.cashierId || s.cashierName)) {
              existingDrawers.push({
                cashierId: s.cashierId || 'main-cashier',
                cashierName: s.cashierName || 'Main Cashier',
                openingFloat: Number(s.openingFloat || 0),
                openedAt: s.openedAt || now,
                updatedAt: s.updatedAt || s.openedAt || now,
              });
            }
            const targetKey = normalizeDrawerKey({
              cashierId: entry.cashierId,
              cashierName: entry.cashierName,
              username: entry.username,
            });
            const prevMatch = existingDrawers.find((d) => normalizeDrawerKey(d) === targetKey);
            const nextEntry: CashierDrawerEntry = {
              ...(prevMatch || {}),
              cashierId: entry.cashierId,
              cashierName: entry.cashierName,
              username: entry.username || prevMatch?.username,
              assignedFloors: entry.assignedFloors || prevMatch?.assignedFloors,
              openingFloat: safeFloat,
              openedAt: prevMatch?.openedAt || now,
              updatedAt: now,
              notes: entry.notes?.trim() || prevMatch?.notes || undefined,
              editedBy: entry.editedBy || prevMatch?.editedBy,
              status: prevMatch?.status || 'open',
            };
            if (nextEntry.status === 'closed' && typeof nextEntry.systemCashSales === 'number') {
              const exp = safeFloat + (nextEntry.systemCashSales || 0) - (nextEntry.cashPayouts || 0);
              nextEntry.expectedCashInDrawer = exp;
              if (typeof nextEntry.actualCountedCash === 'number') {
                const v = nextEntry.actualCountedCash - exp;
                nextEntry.cashVariance = v;
                nextEntry.varianceType = v === 0 ? 'balanced' : v > 0 ? 'overage' : 'shortage';
              }
            }
            const merged = mergeCashierDrawers(existingDrawers, [nextEntry]) || [nextEntry];
            const isMainOpener = targetKey === openerKey;
            updated = {
              ...s,
              openingFloat: isMainOpener ? safeFloat : s.openingFloat,
              cashierDrawers: merged,
              updatedAt: now,
            };
            return updated;
          }),
        }));
        return updated;
      },

      closeCashierDrawerBlind: (shiftId, params) => {
        const now = Date.now();
        const safeCounted = Math.max(0, Math.round(Number(params.countedCash) || 0));
        const safePayouts = Math.max(0, Math.round(Number(params.cashPayouts) || 0));
        let updated: ShiftRecord | null = null;
        set((state) => ({
          shifts: state.shifts.map((s) => {
            if (s.id !== shiftId) return s;
            const existingDrawers: CashierDrawerEntry[] = Array.isArray(s.cashierDrawers)
              ? [...s.cashierDrawers]
              : [];
            const openerKey = normalizeDrawerKey({ cashierId: s.cashierId, cashierName: s.cashierName });
            const hasOpener = existingDrawers.some((d) => normalizeDrawerKey(d) === openerKey);
            if (!hasOpener && (s.cashierId || s.cashierName)) {
              existingDrawers.push({
                cashierId: s.cashierId || 'main-cashier',
                cashierName: s.cashierName || 'Main Cashier',
                openingFloat: Number(s.openingFloat || 0),
                openedAt: s.openedAt || now,
                updatedAt: s.updatedAt || s.openedAt || now,
                status: 'open',
              });
            }
            const targetKey = normalizeDrawerKey({
              cashierId: params.cashierId,
              cashierName: params.cashierName,
              username: params.username,
            });
            const prevMatch = existingDrawers.find((d) => normalizeDrawerKey(d) === targetKey);
            const openingFloat = Number(prevMatch?.openingFloat ?? (targetKey === openerKey ? s.openingFloat : 0) ?? 0);
            const expectedCash = openingFloat + Number(params.systemCashSales || 0) - safePayouts;
            const variance = safeCounted - expectedCash;
            const varianceType: 'balanced' | 'shortage' | 'overage' =
              variance === 0 ? 'balanced' : variance > 0 ? 'overage' : 'shortage';

            const closedDrawer: CashierDrawerEntry = {
              ...(prevMatch || {}),
              cashierId: prevMatch?.cashierId || params.cashierId,
              cashierName: prevMatch?.cashierName || params.cashierName,
              username: params.username || prevMatch?.username,
              assignedFloors: params.assignedFloors || prevMatch?.assignedFloors,
              openingFloat,
              openedAt: prevMatch?.openedAt || s.openedAt || now,
              updatedAt: now,
              status: 'closed',
              closedAt: now,
              closedBy: params.closedBy,
              actualCountedCash: safeCounted,
              denominations: params.denominations,
              closingNotes: params.closingNotes?.trim() || undefined,
              systemCashSales: Number(params.systemCashSales || 0),
              systemCardSales: Number(params.systemCardSales || 0),
              systemOnlineSales: Number(params.systemOnlineSales || 0),
              systemTotalSales:
                Number(params.systemCashSales || 0) +
                Number(params.systemCardSales || 0) +
                Number(params.systemOnlineSales || 0),
              settledOrdersCount: Number(params.settledOrdersCount || 0),
              cashPayouts: safePayouts,
              expectedCashInDrawer: expectedCash,
              cashVariance: variance,
              varianceType,
            };

            const merged = mergeCashierDrawers(existingDrawers, [closedDrawer]) || [closedDrawer];
            updated = {
              ...s,
              cashierDrawers: merged,
              updatedAt: now,
            };
            return updated;
          }),
        }));
        return updated;
      },

      reopenCashierDrawer: (shiftId, cashierId, reopenedBy, cashierName) => {
        const now = Date.now();
        let updated: ShiftRecord | null = null;
        set((state) => ({
          shifts: state.shifts.map((s) => {
            if (s.id !== shiftId || s.status !== 'open') return s;
            const existingDrawers: CashierDrawerEntry[] = Array.isArray(s.cashierDrawers)
              ? [...s.cashierDrawers]
              : [];
            const targetKey = normalizeDrawerKey({ cashierId, cashierName });
            const nextDrawers = existingDrawers.map((d) => {
              if (normalizeDrawerKey(d) !== targetKey && d.cashierId !== cashierId) return d;
              return {
                ...d,
                status: 'open' as const,
                closedAt: undefined,
                closedBy: undefined,
                actualCountedCash: undefined,
                denominations: undefined,
                closingNotes: undefined,
                cashVariance: undefined,
                varianceType: undefined,
                editedBy: reopenedBy,
                updatedAt: now,
              };
            });
            updated = {
              ...s,
              cashierDrawers: nextDrawers,
              updatedAt: now,
            };
            return updated;
          }),
        }));
        return updated;
      },

      closeShiftBlind: (shiftId, params) => {
        const state = get();
        const target = state.shifts.find((s) => s.id === shiftId);
        if (!target) return null;

        const openerKey = normalizeDrawerKey({ cashierId: target.cashierId, cashierName: target.cashierName });
        const drawersList = Array.isArray(target.cashierDrawers) ? target.cashierDrawers : [];
        const hasOpenerDrawer = drawersList.some((d) => normalizeDrawerKey(d) === openerKey);
        const totalOpeningFloat =
          drawersList.length > 0
            ? drawersList.reduce((sum, d) => sum + Number(d.openingFloat || 0), 0) + (hasOpenerDrawer ? 0 : Number(target.openingFloat || 0))
            : Number(target.openingFloat || 0);

        const expectedCash = totalOpeningFloat + params.systemCashSales - params.cashPayouts;
        const variance = params.countedCash - expectedCash;
        const varianceType: 'balanced' | 'shortage' | 'overage' =
          variance === 0 ? 'balanced' : variance > 0 ? 'overage' : 'shortage';

        const closedNow = Date.now();
        const closedDrawers = drawersList.length > 0
          ? drawersList.map((d) =>
              d && d.status !== 'closed'
                ? {
                    ...d,
                    status: 'closed' as const,
                    closedAt: d.closedAt || closedNow,
                    closedBy: d.closedBy || params.closedBy,
                    updatedAt: closedNow,
                  }
                : d
            )
          : target.cashierDrawers;

        const updatedShift: ShiftRecord = {
          ...target,
          cashierDrawers: closedDrawers,
          status: 'closed',
          closedAt: closedNow,
          closedBy: params.closedBy,
          closedRole: params.closedRole || 'Cashier',
          actualCountedCash: params.countedCash,
          denominations: params.denominations,
          cardSlipsCount: params.cardSlipsCount || 0,
          cardSlipsTotal: params.cardSlipsTotal || 0,
          cashierNotes: params.cashierNotes,

          // System recorded financials calculated confidentially
          systemCashSales: params.systemCashSales,
          systemCardSales: params.systemCardSales,
          systemOnlineSales: params.systemOnlineSales,
          systemTotalSales: params.systemCashSales + params.systemCardSales + params.systemOnlineSales,
          settledOrdersCount: params.settledOrdersCount,
          cashPayouts: params.cashPayouts,
          expectedCashInDrawer: expectedCash,
          cashVariance: variance,
          varianceType,
        };

        set((s) => {
          const nextShifts = s.shifts.map((item) => {
            if (item.id === shiftId) return updatedShift;
            return item;
          });
          const remainingOpen = nextShifts.find((item) => item.status === 'open');
          return {
            shifts: nextShifts,
            activeShiftId: remainingOpen ? remainingOpen.id : null,
          };
        });

        return updatedShift;
      },

      auditShift: (shiftId, params) => {
        set((state) => ({
          shifts: state.shifts.map((s) =>
            s.id === shiftId
              ? {
                  ...s,
                  status: 'audited',
                  auditedBy: params.auditedBy,
                  auditedAt: Date.now(),
                  auditNotes: params.auditNotes,
                  isApproved: params.isApproved,
                  updatedAt: Date.now(),
                }
              : s
          ),
        }));
      },

      updateShiftOpeningFloat: (shiftId, newOpeningFloat, editedBy, reason) => {
        const safeFloat = Math.max(0, Math.round(Number(newOpeningFloat) || 0));
        const now = Date.now();
        let updated: ShiftRecord | null = null;
        set((state) => ({
          shifts: state.shifts.map((s) => {
            if (s.id !== shiftId) return s;
            const prevFloat = Number(s.openingFloat || 0);
            const editNote = `Opening balance edited by ${editedBy}: Rs. ${prevFloat.toLocaleString()} → Rs. ${safeFloat.toLocaleString()}${reason?.trim() ? ` (${reason.trim()})` : ''}`;
            const nextNotes = s.openingNotes ? `${s.openingNotes} | ${editNote}` : editNote;
            let nextExpected = s.expectedCashInDrawer;
            let nextVariance = s.cashVariance;
            let nextVarianceType = s.varianceType;
            const openerKey = normalizeDrawerKey({ cashierId: s.cashierId, cashierName: s.cashierName });
            const nextDrawers = Array.isArray(s.cashierDrawers)
              ? s.cashierDrawers.map((d) =>
                  normalizeDrawerKey(d) === openerKey
                    ? { ...d, openingFloat: safeFloat, updatedAt: now, editedBy }
                    : d
                )
              : undefined;
            const totalFloatAfterEdit =
              nextDrawers && nextDrawers.length > 0
                ? nextDrawers.reduce((sum, d) => sum + Number(d.openingFloat || 0), 0) +
                  (nextDrawers.some((d) => normalizeDrawerKey(d) === openerKey) ? 0 : safeFloat)
                : safeFloat;
            if (s.status !== 'open' && typeof s.systemCashSales === 'number') {
              nextExpected = totalFloatAfterEdit + (s.systemCashSales || 0) - (s.cashPayouts || 0);
              if (typeof s.actualCountedCash === 'number') {
                nextVariance = s.actualCountedCash - nextExpected;
                nextVarianceType =
                  nextVariance === 0 ? 'balanced' : nextVariance > 0 ? 'overage' : 'shortage';
              }
            }
            updated = {
              ...s,
              openingFloat: safeFloat,
              ...(nextDrawers ? { cashierDrawers: nextDrawers } : {}),
              openingNotes: nextNotes,
              openingFloatEditedBy: editedBy,
              openingFloatEditedAt: now,
              openingFloatEditReason: reason?.trim() || undefined,
              updatedAt: now,
              expectedCashInDrawer: nextExpected,
              cashVariance: nextVariance,
              varianceType: nextVarianceType,
            };
            return updated;
          }),
        }));
        return updated;
      },

      reopenShift: (shiftId, _reopenedBy) => {
        // Never allow two open shifts simultaneously
        const existingOtherOpen = get().shifts.find((s) => s && s.status === 'open' && s.id !== shiftId);
        if (existingOtherOpen) return;
        set((state) => ({
          shifts: state.shifts.map((s) =>
            s.id === shiftId
              ? {
                  ...s,
                  status: 'open',
                  closedAt: undefined,
                  closedBy: undefined,
                  actualCountedCash: undefined,
                  cashVariance: undefined,
                  varianceType: undefined,
                  updatedAt: Date.now(),
                }
              : s
          ),
          activeShiftId: shiftId,
        }));
      },

      addShiftTip: (shiftId, params) => {
        const amt = Math.round(Number(params.amount || 0));
        if (!shiftId || amt <= 0) return null;
        const now = Date.now();
        const newTip: CashierTipEntry = {
          id: `tip_${now}_${Math.random().toString(36).slice(2, 6)}`,
          shiftId,
          cashierId: params.cashierId || 'cashier',
          cashierName: params.cashierName || 'Cashier',
          amount: amt,
          method: 'cash',
          invoiceRef: params.invoiceRef?.trim() || undefined,
          note: params.note?.trim() || undefined,
          createdAt: now,
        };
        const normTipName = (v?: string) =>
          String(v || '')
            .replace(/\s*\([^)]*\)\s*/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const tipCid = String(newTip.cashierId || '').trim().toLowerCase();
        const tipCname = normTipName(newTip.cashierName);

        set((state) => ({
          shifts: state.shifts.map((s) => {
            if (s.id !== shiftId) return s;
            const nextTips = [newTip, ...(Array.isArray(s.cashierTips) ? s.cashierTips : [])];
            const nextDrawers = Array.isArray(s.cashierDrawers)
              ? s.cashierDrawers.map((d) => {
                  if (!d || d.status !== 'closed' || typeof d.expectedCashInDrawer !== 'number') return d;
                  const dId = String(d.cashierId || '').trim().toLowerCase();
                  const dName = normTipName(d.cashierName);
                  const matches = (tipCid && dId && tipCid === dId) || (tipCname && dName && tipCname === dName);
                  if (!matches) return d;
                  const nextExp = d.expectedCashInDrawer - amt;
                  const nextVar = typeof d.actualCountedCash === 'number' ? d.actualCountedCash - nextExp : d.cashVariance;
                  return {
                    ...d,
                    cashPayouts: Number(d.cashPayouts || 0) + amt,
                    expectedCashInDrawer: nextExp,
                    cashVariance: nextVar,
                    varianceType:
                      typeof nextVar === 'number'
                        ? nextVar === 0
                          ? ('balanced' as const)
                          : nextVar > 0
                            ? ('overage' as const)
                            : ('shortage' as const)
                        : d.varianceType,
                    updatedAt: now,
                  };
                })
              : s.cashierDrawers;

            let nextExpected = s.expectedCashInDrawer;
            let nextPayouts = s.cashPayouts;
            let nextVariance = s.cashVariance;
            let nextVarType = s.varianceType;
            if (s.status !== 'open' && typeof s.expectedCashInDrawer === 'number') {
              nextExpected = s.expectedCashInDrawer - amt;
              nextPayouts = Number(s.cashPayouts || 0) + amt;
              if (typeof s.actualCountedCash === 'number') {
                nextVariance = s.actualCountedCash - nextExpected;
                nextVarType = nextVariance === 0 ? 'balanced' : nextVariance > 0 ? 'overage' : 'shortage';
              }
            }
            return {
              ...s,
              cashierTips: nextTips,
              cashierDrawers: nextDrawers,
              cashPayouts: nextPayouts,
              expectedCashInDrawer: nextExpected,
              cashVariance: nextVariance,
              varianceType: nextVarType,
              updatedAt: Math.max(now, Number(s.updatedAt || 0) + 1),
            };
          }),
        }));
        return newTip;
      },

      deleteShiftTip: (shiftId, tipId) => {
        if (!shiftId || !tipId) return;
        const now = Date.now();
        const normTipName = (v?: string) =>
          String(v || '')
            .replace(/\s*\([^)]*\)\s*/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        set((state) => ({
          shifts: state.shifts.map((s) => {
            if (s.id !== shiftId) return s;
            const prevTips = Array.isArray(s.cashierTips) ? s.cashierTips : [];
            const removed = prevTips.find((t) => t && t.id === tipId);
            const nextTips = prevTips.filter((t) => t && t.id !== tipId);
            const removedAmt = removed && removed.method === 'cash' ? Math.max(0, Math.round(Number(removed.amount || 0))) : 0;
            const rCid = String(removed?.cashierId || '').trim().toLowerCase();
            const rCname = normTipName(removed?.cashierName);

            const nextDrawers =
              removedAmt > 0 && Array.isArray(s.cashierDrawers)
                ? s.cashierDrawers.map((d) => {
                    if (!d || d.status !== 'closed' || typeof d.expectedCashInDrawer !== 'number') return d;
                    const dId = String(d.cashierId || '').trim().toLowerCase();
                    const dName = normTipName(d.cashierName);
                    const matches = (rCid && dId && rCid === dId) || (rCname && dName && rCname === dName);
                    if (!matches) return d;
                    const nextExp = d.expectedCashInDrawer + removedAmt;
                    const nextVar = typeof d.actualCountedCash === 'number' ? d.actualCountedCash - nextExp : d.cashVariance;
                    return {
                      ...d,
                      cashPayouts: Math.max(0, Number(d.cashPayouts || 0) - removedAmt),
                      expectedCashInDrawer: nextExp,
                      cashVariance: nextVar,
                      varianceType:
                        typeof nextVar === 'number'
                          ? nextVar === 0
                            ? ('balanced' as const)
                            : nextVar > 0
                              ? ('overage' as const)
                              : ('shortage' as const)
                          : d.varianceType,
                      updatedAt: now,
                    };
                  })
                : s.cashierDrawers;

            let nextExpected = s.expectedCashInDrawer;
            let nextPayouts = s.cashPayouts;
            let nextVariance = s.cashVariance;
            let nextVarType = s.varianceType;
            if (removedAmt > 0 && s.status !== 'open' && typeof s.expectedCashInDrawer === 'number') {
              nextExpected = s.expectedCashInDrawer + removedAmt;
              nextPayouts = Math.max(0, Number(s.cashPayouts || 0) - removedAmt);
              if (typeof s.actualCountedCash === 'number') {
                nextVariance = s.actualCountedCash - nextExpected;
                nextVarType = nextVariance === 0 ? 'balanced' : nextVariance > 0 ? 'overage' : 'shortage';
              }
            }
            return {
              ...s,
              cashierTips: nextTips,
              cashierDrawers: nextDrawers,
              cashPayouts: nextPayouts,
              expectedCashInDrawer: nextExpected,
              cashVariance: nextVariance,
              varianceType: nextVarType,
              updatedAt: Math.max(now, Number(s.updatedAt || 0) + 1),
            };
          }),
        }));
      },

      setActiveShiftId: (shiftId) => set({ activeShiftId: shiftId }),

      getActiveShift: () => {
        const state = get();
        if (state.activeShiftId) {
          return state.shifts.find((s) => s.id === state.activeShiftId && s.status === 'open') || null;
        }
        return state.shifts.find((s) => s.status === 'open') || null;
      },

      syncFromServer: (remote) => {
        if (!remote || typeof remote !== 'object') return;
        set((state) => {
          let updatedShifts = state.shifts;
          let updatedActiveId = state.activeShiftId;

          if (Array.isArray(remote.shifts)) {
            const getShiftVerTs = (sh: ShiftRecord) =>
              Math.max(Number(sh.updatedAt || 0), Number(sh.closedAt || 0), Number(sh.openedAt || 0));
            const sMap = new Map<string, ShiftRecord>();
            for (const loc of state.shifts || []) {
              if (loc && loc.id && !isLegacyDummyShift(loc)) sMap.set(loc.id, loc);
            }
            for (const rem of remote.shifts) {
              if (!rem || !rem.id || isLegacyDummyShift(rem)) continue;
              const prev = sMap.get(rem.id);
              if (!prev) {
                sMap.set(rem.id, rem);
              } else {
                const mergedDrawers = mergeCashierDrawers(prev.cashierDrawers, rem.cashierDrawers);
                // Never let an automatic/unattributed close (missing closedBy) silently close an open shift!
                const isUnattributedAutoClose =
                  prev.status === 'open' &&
                  rem.status !== 'open' &&
                  !String(rem.closedBy || '').trim();
                // Authoritative Server Close Lock (clock-skew proof): if Master Server explicitly closed a shift,
                // a stale client cache from days/weeks ago can NEVER keep it open!
                const isAuthoritativeServerClose =
                  prev.status === 'open' &&
                  rem.status !== 'open' &&
                  Boolean(String(rem.closedBy || '').trim());
                const chosen = isUnattributedAutoClose
                  ? prev
                  : isAuthoritativeServerClose
                    ? rem
                    : getShiftVerTs(rem) >= getShiftVerTs(prev)
                      ? rem
                      : prev;
                const mergedTipsMap = new Map<string, CashierTipEntry>();
                for (const t of [...(prev.cashierTips || []), ...(rem.cashierTips || [])]) {
                  if (t && t.id) mergedTipsMap.set(t.id, t);
                }
                const mergedTips = Array.from(mergedTipsMap.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
                sMap.set(rem.id, {
                  ...chosen,
                  ...(mergedDrawers ? { cashierDrawers: mergedDrawers } : {}),
                  ...(mergedTips.length > 0 ? { cashierTips: mergedTips } : {}),
                });
              }
            }
            updatedShifts = Array.from(sMap.values()).sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
          }

          const currentOpen = updatedShifts.find((s) => s.status === 'open');
          if (remote.activeShiftId && updatedShifts.some((s) => s.id === remote.activeShiftId && s.status === 'open')) {
            updatedActiveId = remote.activeShiftId;
          } else if (currentOpen) {
            updatedActiveId = currentOpen.id;
          } else {
            updatedActiveId = null;
          }

          // When Master Server advances to a different shift (or closes the previously cached shift),
          // purge stale local POS draft & held bills so old-shift data can never flash or linger on screen!
          if (state.activeShiftId && state.activeShiftId !== updatedActiveId) {
            try {
              if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.removeItem('@sultan_pos_draft_v1');
                window.localStorage.removeItem('@sultan_pos_held_bills_v1');
              }
            } catch { }
          }

          return {
            shifts: updatedShifts,
            activeShiftId: updatedActiveId,
            dummyPurgeVersion: 1,
          };
        });
      },
    }),
    {
      name: 'sultan-shift-store-v1',
      storage: appStorage,
      merge: (persistedState: any, currentState) => {
        const p = persistedState as Partial<ShiftState> | undefined;
        const alreadyPurged = (p?.dummyPurgeVersion || 0) >= 1;
        const cleanedShifts = alreadyPurged
          ? (Array.isArray(p?.shifts) ? p.shifts : []).filter((s) => !isLegacyDummyShift(s))
          : [];
        const matchedActive =
          alreadyPurged && p?.activeShiftId
            ? cleanedShifts.find((s) => s.id === p.activeShiftId && s.status === 'open')
            : undefined;
        // Stale Browser Cache Guard (24h): if a browser was last opened days/weeks ago (e.g. 13 Dec cache opened on 26 Dec),
        // NEVER hydrate that ancient shift as active on startup — wait for Master Server's live shift instead!
        const STALE_SHIFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
        const isStaleCachedShift = Boolean(
          matchedActive &&
          Number(matchedActive.openedAt || 0) > 0 &&
          Date.now() - Number(matchedActive.openedAt || 0) > STALE_SHIFT_MAX_AGE_MS
        );
        if (isStaleCachedShift) {
          try {
            if (typeof window !== 'undefined' && window.localStorage) {
              window.localStorage.removeItem('@sultan_pos_draft_v1');
              window.localStorage.removeItem('@sultan_pos_held_bills_v1');
              window.localStorage.removeItem('@sultan_pos_kot_outbox_v1');
            }
          } catch { }
        }
        const activeId = matchedActive && !isStaleCachedShift ? matchedActive.id : null;
        return {
          ...currentState,
          ...p,
          shifts: cleanedShifts,
          activeShiftId: activeId,
          dummyPurgeVersion: 1,
        };
      },
    }
  )
);
