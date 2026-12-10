export interface MoveTableLike {
  id: string;
  status: string;
  billTotal?: number;
  orders?: any[];
  server?: string;
  serverId?: string;
  isPaid?: boolean;
  lastInvoiceId?: string;
  billedAt?: number;
  occupiedSince?: number;
  ordersUpdatedAt?: number;
  tempBillPrintedTotal?: number;
  tempBillPrintedAt?: number;
  tempBillPrintedBy?: string;
  tempBillPrintCount?: number;
  splitBillCount?: number;
  reservationId?: string;
  waiterPaymentCollection?: any;
  lastMoveNote?: string;
  lastMovedFrom?: string;
  lastMovedBy?: string;
  lastMovedAt?: number;
  lastSettledAt?: number;
}

export interface MoveTicketLike {
  id?: string;
  tableId?: string;
  isSettled?: boolean;
  isMinusKot?: boolean;
  kotType?: string;
  movedFromTableId?: string;
  lastMovedAt?: number;
}

function isCancelOrMinusTk(tk: MoveTicketLike | null | undefined): boolean {
  if (!tk) return true;
  if (tk.isMinusKot || tk.kotType === 'MINUS') return true;
  const up = String(tk.id || '').toUpperCase();
  return up.startsWith('MINUS') || up.startsWith('CANCEL');
}

/**
 * Builds a map from vacated source table ID -> latest move timestamp for any active unsettled
 * ticket that was moved away to a currently active destination table.
 */
export function buildMovedOutSourceMap(
  tables: MoveTableLike[],
  tickets: MoveTicketLike[]
): Map<string, number> {
  const activeStatusById = new Map<string, string>();
  for (const t of tables || []) {
    if (t && t.id) activeStatusById.set(t.id, t.status);
  }
  const map = new Map<string, number>();
  for (const tk of tickets || []) {
    if (!tk || tk.isSettled || isCancelOrMinusTk(tk)) continue;
    const fromId = tk.movedFromTableId;
    const movedAt = Number(tk.lastMovedAt || 0);
    if (!fromId || !tk.tableId || tk.tableId === fromId || movedAt <= 0) continue;
    const dstStatus = activeStatusById.get(tk.tableId);
    if (dstStatus === 'occupied' || dstStatus === 'billed') {
      const prev = map.get(fromId) || 0;
      if (movedAt > prev) map.set(fromId, movedAt);
    }
  }
  return map;
}

/**
 * Vacates any source table whose active tickets have moved away and whose own orders predate the move,
 * preventing duplicate ghost orders on both the old and new tables.
 */
export function vacateMovedGhostTables<T extends MoveTableLike>(
  tables: T[],
  tickets: MoveTicketLike[]
): T[] {
  const movedOutBySource = buildMovedOutSourceMap(tables, tickets);
  if (movedOutBySource.size === 0) return tables;
  const activeTableIdsWithTickets = new Set<string>();
  for (const tk of tickets || []) {
    if (!tk || tk.isSettled || isCancelOrMinusTk(tk)) continue;
    if (tk.tableId && tk.tableId !== 'SETTLED-HISTORY' && tk.tableId !== 'SETTLED-ORDER') {
      activeTableIdsWithTickets.add(tk.tableId);
    }
  }
  return (tables || []).map((t) => {
    if (!t || !t.id) return t;
    const movedOutAt = movedOutBySource.get(t.id) || 0;
    if (
      movedOutAt > 0 &&
      (t.status === 'occupied' || t.status === 'billed') &&
      !activeTableIdsWithTickets.has(t.id)
    ) {
      const srcOrdersTs = Number(t.ordersUpdatedAt || t.occupiedSince || 0);
      if (srcOrdersTs === 0 || movedOutAt >= srcOrdersTs) {
        return {
          ...t,
          status: 'available',
          billTotal: 0,
          orders: [],
          server: undefined,
          serverId: undefined,
          isPaid: false,
          lastInvoiceId: undefined,
          billedAt: undefined,
          occupiedSince: undefined,
          ordersUpdatedAt: undefined,
          tempBillPrintedTotal: undefined,
          tempBillPrintedAt: undefined,
          tempBillPrintedBy: undefined,
          tempBillPrintCount: undefined,
          splitBillCount: undefined,
          reservationId: undefined,
          waiterPaymentCollection: null,
          lastMoveNote: undefined,
          lastMovedFrom: undefined,
          lastMovedBy: undefined,
          lastMovedAt: movedOutAt,
          lastSettledAt: Math.max(Number(t.lastSettledAt || 0), movedOutAt),
        };
      }
    }
    return t;
  });
}
