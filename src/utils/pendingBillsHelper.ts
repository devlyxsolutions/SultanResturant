import { getTableFloor } from '../constants/floors';
import type { Invoice, OrderItem, PendingTakeawayOrder, Table, Ticket } from '../store/restaurantStore';

export type PendingBillKind = 'billed_table' | 'running_table' | 'pending_takeaway' | 'unpaid_invoice';

export function isStaffKhataInvoice(inv?: Partial<Invoice> | null): boolean {
  if (!inv) return false;
  return Boolean(
    inv.staffAccountId ||
      inv.staffAccountName ||
      (Array.isArray(inv.payments) && inv.payments.some((p) => p?.type === 'staff_khata'))
  );
}

export interface PendingBillItem {
  id: string;
  kind: PendingBillKind;
  orderType: 'dine-in' | 'takeaway' | 'delivery';
  label: string;
  tableId?: string;
  takeawayId?: string;
  invoiceId?: string;
  invoiceRef: string;
  floor: string;
  server: string;
  cashier?: string;
  customerName?: string;
  customerPhone?: string;
  items: OrderItem[];
  itemsCount: number;
  itemsSummary: string;
  amount: number;
  openedAt: number;
  billedAt?: number;
  statusLabel: string;
  isStaffKhata?: boolean;
  staffAccountId?: string;
  staffAccountName?: string;
  waiterCollected?: boolean;
  waiterCollectedBy?: string;
  waiterCollectedAmount?: number;
}

export function isStaffKhataPendingBill(item?: Partial<PendingBillItem> | null): boolean {
  return Boolean(item && (item.isStaffKhata || item.staffAccountId || item.staffAccountName));
}

export function filterShiftBlockingPendingBills(items: PendingBillItem[] = []): PendingBillItem[] {
  return (Array.isArray(items) ? items : []).filter((it) => !isStaffKhataPendingBill(it));
}

export function filterStaffKhataPendingBills(items: PendingBillItem[] = []): PendingBillItem[] {
  return (Array.isArray(items) ? items : []).filter((it) => isStaffKhataPendingBill(it));
}

export interface CollectPendingBillsInput {
  tables?: Table[];
  pendingTakeaways?: PendingTakeawayOrder[];
  tickets?: Ticket[];
  invoices?: Invoice[];
}

function summarizeItems(items: OrderItem[]): { count: number; summary: string } {
  const safe = Array.isArray(items) ? items : [];
  const count = safe.reduce((sum, it) => sum + Math.max(0, Number(it?.qty || 0)), 0);
  const parts = safe.slice(0, 4).map((it) => `${it.qty}x ${it.name}`);
  const summary =
    parts.length > 0 ? `${parts.join(', ')}${safe.length > 4 ? ` +${safe.length - 4} more` : ''}` : 'Active table';
  return { count, summary };
}

function computeItemsTotal(items: OrderItem[]): number {
  return Math.round(
    (Array.isArray(items) ? items : []).reduce(
      (sum, it) => sum + Math.max(0, Number(it?.price || 0)) * Math.max(0, Number(it?.qty || 0)),
      0
    )
  );
}

const GENERIC_TAKEAWAY_GUESTS = new Set([
  '',
  'walk-in',
  'walkin',
  'walk in',
  'guest',
  'customer',
  'cash',
  'takeaway',
  'counter',
  'n/a',
  'na',
]);

function normalizeTakeawayGuestName(raw?: string): string {
  return String(raw || '')
    .replace(/^Takeaway\s*[•·\-–]?\s*/i, '')
    .trim()
    .toLowerCase();
}

function isNamedTakeawayGuest(normalizedName: string): boolean {
  return Boolean(normalizedName && !GENERIC_TAKEAWAY_GUESTS.has(normalizedName));
}

function buildTakeawayItemsSignature(items: OrderItem[] = []): string {
  const counts = new Map<string, number>();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue;
    const qty = Math.max(0, Number(it.qty || 0));
    if (qty <= 0) continue;
    const nm = String(it.name || it.id || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (!nm) continue;
    counts.set(nm, (counts.get(nm) || 0) + qty);
  }
  return Array.from(counts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([nm, qty]) => `${nm}:${qty}`)
    .join('|');
}

export interface ParkedTakeawayDuplicateMatch {
  takeaway: PendingTakeawayOrder;
  invoiceRef: string;
  guestLabel: string;
  amount: number;
  itemsSummary: string;
  matchReason: 'guest_and_total' | 'identical_items_and_total';
  openedAt: number;
}

/**
 * Checks whether a direct Takeaway counter checkout matches an already-parked unpaid
 * Pending Takeaway (by Customer Name + Total OR Identical Items + Total), so cashiers get
 * an explicit alert with the existing INV# instead of accidentally creating a second bill.
 */
export function findMatchingParkedTakeawayForCheckout(params: {
  pendingTakeaways?: PendingTakeawayOrder[];
  invoices?: Invoice[];
  currentGuestName?: string;
  currentTotal: number;
  currentItems?: OrderItem[];
  currentActiveTakeawayId?: string | null;
  nowMs?: number;
}): ParkedTakeawayDuplicateMatch | null {
  const list = Array.isArray(params.pendingTakeaways) ? params.pendingTakeaways : [];
  const invoices = Array.isArray(params.invoices) ? params.invoices : [];
  if (list.length === 0) return null;

  const now = Number(params.nowMs || Date.now());
  const curTotal = Math.round(Number(params.currentTotal || 0));
  if (curTotal <= 0) return null;

  const curGuest = normalizeTakeawayGuestName(params.currentGuestName);
  const curSig = buildTakeawayItemsSignature(params.currentItems || []);

  const candidates = list
    .filter((p) => {
      if (!p || !p.id) return false;
      if (p.status === 'settled' || p.status === 'cancelled') return false;
      if (params.currentActiveTakeawayId && p.id === params.currentActiveTakeawayId) return false;
      const createdAt = Number(p.createdAt || p.updatedAt || 0);
      if (createdAt > 0 && now - createdAt > 24 * 3600 * 1000) return false;
      if (findSettledInvoiceForPendingTakeaway(p, invoices)) return false;
      return true;
    })
    .sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));

  let itemFallbackMatch: ParkedTakeawayDuplicateMatch | null = null;

  for (const p of candidates) {
    const ptItems = Array.isArray(p.items) ? p.items.filter((it) => it && Number(it.qty || 0) > 0) : [];
    const ptTotal = Math.round(
      Number(p.total || 0) > 0
        ? Number(p.total || 0)
        : Number(p.subTotal || 0) > 0
          ? Number(p.subTotal || 0)
          : computeItemsTotal(ptItems)
    );
    if (ptTotal <= 0 || Math.abs(ptTotal - curTotal) > 5) continue;

    const ptGuest = normalizeTakeawayGuestName(p.customerName);
    const guestMatches = isNamedTakeawayGuest(curGuest) && isNamedTakeawayGuest(ptGuest) && ptGuest === curGuest;
    const ptSig = buildTakeawayItemsSignature(ptItems);
    const itemsMatch = Boolean(curSig && ptSig && ptSig === curSig);

    const invoiceRef = p.pendingBillId || (p.orderSeq ? `INV-${p.orderSeq}` : p.id);
    const guestLabel = p.customerName?.trim() ? `Takeaway • ${p.customerName.trim()}` : `Takeaway (${invoiceRef})`;
    const { summary } = summarizeItems(ptItems);
    const openedAt = Number(p.createdAt || p.updatedAt || now);

    if (guestMatches) {
      return {
        takeaway: p,
        invoiceRef,
        guestLabel,
        amount: ptTotal,
        itemsSummary: summary,
        matchReason: 'guest_and_total',
        openedAt,
      };
    }
    if (itemsMatch && !itemFallbackMatch) {
      itemFallbackMatch = {
        takeaway: p,
        invoiceRef,
        guestLabel,
        amount: ptTotal,
        itemsSummary: summary,
        matchReason: 'identical_items_and_total',
        openedAt,
      };
    }
  }

  return itemFallbackMatch;
}

export function synthesizeOrphanPendingTakeawaysFromTickets(
  pendingTakeaways: PendingTakeawayOrder[] = [],
  tickets: Ticket[] = [],
  invoices: Invoice[] = [],
  nowMs?: number
): PendingTakeawayOrder[] {
  const safePts = Array.isArray(pendingTakeaways) ? pendingTakeaways : [];
  const safeTickets = Array.isArray(tickets) ? tickets : [];
  const safeInvoices = Array.isArray(invoices) ? invoices : [];
  if (safeTickets.length === 0) return [];

  const now = Number(nowMs || Date.now());
  const existingTwIds = new Set<string>();
  for (const p of safePts) {
    if (p && p.id) existingTwIds.add(p.id);
  }
  const settledInvoiceTwIds = new Set<string>();
  for (const inv of safeInvoices) {
    if (!inv || inv.status === 'voided' || inv.status === 'refunded' || inv.isUnpaidBill === true || inv.status === 'unpaid') {
      continue;
    }
    if (inv.pendingTakeawayId) settledInvoiceTwIds.add(inv.pendingTakeawayId);
    if (inv.customer?.id && String(inv.customer.id).startsWith('TW-')) settledInvoiceTwIds.add(inv.customer.id);
    if (inv.tableId && String(inv.tableId).startsWith('TW-')) settledInvoiceTwIds.add(inv.tableId);
  }

  const isCancelTicket = (tk: Ticket): boolean => {
    const idStr = String(tk.id || '').toUpperCase();
    const tblName = String(tk.tableName || '').toLowerCase();
    return Boolean(
      (tk as any).isCancelTicket ||
      idStr.includes('-CANCEL-') ||
      tblName.includes('cancel')
    );
  };

  const grouped = new Map<string, { pos: Ticket[]; cancels: Ticket[] }>();
  for (const tk of safeTickets) {
    if (!tk || tk.isSettled) continue;
    const twId = String(tk.tableId || '').trim();
    if (!twId.startsWith('TW-')) continue;
    if (existingTwIds.has(twId) || settledInvoiceTwIds.has(twId)) continue;
    const placed = Number(tk.timePlaced || 0);
    // Only self-heal recent operational tickets (within 24h) — never resurrect stale historical leftovers
    if (placed <= 0 || now - placed > 24 * 3600 * 1000) continue;
    const bucket = grouped.get(twId) || { pos: [], cancels: [] };
    if (isCancelTicket(tk)) {
      bucket.cancels.push(tk);
    } else {
      bucket.pos.push(tk);
    }
    grouped.set(twId, bucket);
  }

  const recovered: PendingTakeawayOrder[] = [];
  for (const [twId, { pos, cancels }] of grouped.entries()) {
    if (pos.length === 0) continue;
    pos.sort((a, b) => Number(a.timePlaced || 0) - Number(b.timePlaced || 0));

    // Aggregate positive items and subtract any cancellation tickets for the same TW-* id
    const itemMap = new Map<string, OrderItem>();
    const makeKey = (it: OrderItem) => `${String(it.id || it.name || '').trim().toLowerCase()}::${Math.round(Number(it.price || 0))}`;
    for (const tk of pos) {
      for (const it of Array.isArray(tk.items) ? tk.items : []) {
        if (!it) continue;
        const qty = Math.max(0, Number(it.qty || 0));
        if (qty <= 0) continue;
        const k = makeKey(it);
        const prev = itemMap.get(k);
        if (prev) {
          prev.qty = Number(prev.qty || 0) + qty;
        } else {
          itemMap.set(k, {
            id: it.id,
            name: it.name,
            price: Number(it.price || 0),
            qty,
            completed: false,
            station: it.station || 'main',
            ...(it.notes ? { notes: it.notes } : {}),
          });
        }
      }
    }
    for (const tk of cancels) {
      for (const it of Array.isArray(tk.items) ? tk.items : []) {
        if (!it) continue;
        const qty = Math.abs(Number(it.qty || 0));
        if (qty <= 0) continue;
        const k = makeKey(it);
        const prev = itemMap.get(k);
        if (prev) {
          prev.qty = Math.max(0, Number(prev.qty || 0) - qty);
        }
      }
    }

    const netItems = Array.from(itemMap.values()).filter((it) => Number(it.qty || 0) > 0);
    if (netItems.length === 0) continue;

    const firstTk = pos[0];
    const lastTk = pos[pos.length - 1];
    const subTotal = computeItemsTotal(netItems);
    const invNumStr = String(firstTk.invoiceNumber || '').trim();
    const parsedInvSeq = /^INV-(\d+)$/i.exec(invNumStr);
    const orderSeq = Number(firstTk.unifiedOrderSeq || (parsedInvSeq ? Number(parsedInvSeq[1]) : 0) || 0);
    const cleanGuest = String(firstTk.tableName || '')
      .replace(/^Takeaway\s*[•·\-–]?\s*/i, '')
      .replace(/\s*\(Add-on\)\s*$/i, '')
      .trim();
    const customerName = cleanGuest || (orderSeq > 0 ? `Takeaway #${orderSeq}` : `Takeaway ${twId.slice(-4)}`);

    const synthetic: PendingTakeawayOrder = {
      id: twId,
      orderSeq: orderSeq || undefined,
      customerName,
      items: netItems,
      subTotal,
      discount: 0,
      tax: 0,
      total: subTotal,
      server: firstTk.server || firstTk.orderTakenBy || 'POS Counter',
      cashier: firstTk.orderTakenBy || firstTk.server || 'POS Counter',
      status: 'kot_pending',
      hasKotSent: true,
      isBillPrinted: false,
      pendingBillId: invNumStr || (orderSeq > 0 ? `INV-${orderSeq}` : undefined),
      ticketIds: pos.map((t) => t.id).filter(Boolean),
      createdAt: Number(firstTk.timePlaced || now),
      updatedAt: Number(lastTk.timePlaced || firstTk.timePlaced || now),
    };

    // Suppress orphan KOT if a matching Takeaway invoice was already re-punched & paid (e.g., guest + total match)
    if (findSettledInvoiceForPendingTakeaway(synthetic, safeInvoices)) {
      continue;
    }

    recovered.push(synthetic);
  }

  return recovered.sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));
}

export function findSettledInvoiceForPendingTakeaway(
  p: PendingTakeawayOrder,
  invoices: Invoice[] = []
): Invoice | undefined {
  if (!p || !p.id) return undefined;
  const ptCreated = Number(p.createdAt || p.updatedAt || 0);
  const ptGuest = normalizeTakeawayGuestName(p.customerName);
  const ptBillRef = String(p.pendingBillId || '').trim().toUpperCase();
  const ptItems = Array.isArray(p.items) ? p.items.filter((it) => it && Number(it.qty || 0) > 0) : [];
  const ptTotal = Math.round(
    Number(p.total || 0) > 0
      ? Number(p.total || 0)
      : Number(p.subTotal || 0) > 0
        ? Number(p.subTotal || 0)
        : computeItemsTotal(ptItems)
  );

  for (const inv of invoices) {
    if (!inv || !inv.id) continue;
    if (inv.status === 'voided' || inv.status === 'refunded' || inv.isUnpaidBill === true || inv.status === 'unpaid') {
      continue;
    }
    if (inv.pendingTakeawayId && inv.pendingTakeawayId === p.id) {
      return inv;
    }
    if (inv.orderType !== 'takeaway' && inv.orderType !== 'delivery') continue;
    const invSettled = Number(inv.timeSettled || inv.timePlaced || 0);
    if (ptCreated > 0 && invSettled > 0) {
      if (invSettled < ptCreated - 120_000 || invSettled - ptCreated > 36 * 3600 * 1000) continue;
    } else {
      continue;
    }
    const invTotal = Math.round(Number(inv.total || 0));
    if (ptTotal > 0 && Math.abs(invTotal - ptTotal) > 2) continue;

    const invGuest = normalizeTakeawayGuestName(inv.customer?.name || inv.tableName);
    const invBillNo = String(inv.dailyInvoiceNumber || '').trim().toUpperCase();
    const guestMatched = Boolean(ptGuest && invGuest && ptGuest === invGuest);
    const billNoMatched = Boolean(ptBillRef && invBillNo && ptBillRef === invBillNo);
    if (guestMatched || billNoMatched) {
      return inv;
    }
  }
  return undefined;
}

/**
 * Collects every live unsettled / pending bill across the restaurant:
 * 1. Tables in `billed` (temporary bill printed, awaiting payment) or `occupied` (running dine-in order) status
 * 2. Unsettled `pendingTakeaways` (`status !== 'settled' && status !== 'cancelled'`)
 * 3. Any explicit `unpaid` invoices not already represented by a billed table
 *
 * Shared by BOTH Shift Management (to block closing a shift while any bill is pending)
 * and Invoices & Orders screen (to display live Pending Bills clearly).
 */
export function collectPendingBills(input: CollectPendingBillsInput): PendingBillItem[] {
  const tables = Array.isArray(input.tables) ? input.tables : [];
  const pendingTakeaways = Array.isArray(input.pendingTakeaways) ? input.pendingTakeaways : [];
  const tickets = Array.isArray(input.tickets) ? input.tickets : [];
  const invoices = Array.isArray(input.invoices) ? input.invoices : [];

  const results: PendingBillItem[] = [];
  const seenTableIds = new Set<string>();
  const seenInvoiceIds = new Set<string>();
  const tableFloorById = new Map<string, string>();
  const tableFloorByName = new Map<string, string>();

  for (const t of tables) {
    if (!t) continue;
    const fl = getTableFloor(t);
    if (t.id) tableFloorById.set(t.id, fl);
    if (t.name) tableFloorByName.set(t.name.trim().toLowerCase(), fl);
  }

  // Group active (non-settled) tickets by tableId as fallback when table.orders hasn't hydrated yet
  const activeTicketsByTable = new Map<string, Ticket[]>();
  for (const tk of tickets) {
    if (!tk || !tk.tableId || tk.isSettled) continue;
    const list = activeTicketsByTable.get(tk.tableId) || [];
    list.push(tk);
    activeTicketsByTable.set(tk.tableId, list);
  }

  // 1. Billed & Occupied Tables
  for (const t of tables) {
    if (!t || (t.status !== 'billed' && t.status !== 'occupied')) continue;

    const tableOrders = Array.isArray(t.orders) ? t.orders.filter((it) => it && Number(it.qty || 0) > 0) : [];
    const tableTickets = activeTicketsByTable.get(t.id) || [];

    // Skip joined secondary table shell that has zero orders & zero bill (its primary table carries the bill)
    if (t.mergedInto && tableOrders.length === 0 && Number(t.billTotal || 0) <= 0 && tableTickets.length === 0) {
      continue;
    }

    const fallbackItems: OrderItem[] =
      tableOrders.length > 0
        ? tableOrders
        : tableTickets.flatMap((tk) => (Array.isArray(tk.items) ? tk.items : [])).filter((it) => it && Number(it.qty || 0) > 0);

    const computedSub = computeItemsTotal(fallbackItems);
    const extraCharge = Math.max(0, Number(t.extraCharge || 0));
    const amount = Math.round(Number(t.billTotal || 0) > 0 ? Number(t.billTotal || 0) : computedSub + extraCharge);
    const { count, summary } = summarizeItems(fallbackItems);
    const earliestTicketTs = tableTickets.reduce(
      (min, tk) => (tk.timePlaced && tk.timePlaced < min ? tk.timePlaced : min),
      Number.MAX_SAFE_INTEGER
    );
    const openedAt =
      Number(t.billedAt || 0) ||
      Number(t.occupiedSince || 0) ||
      (earliestTicketTs < Number.MAX_SAFE_INTEGER ? earliestTicketTs : 0) ||
      Number(t.ordersUpdatedAt || 0) ||
      Date.now();

    const invoiceRef =
      t.lastInvoiceId ||
      tableTickets[0]?.invoiceNumber ||
      tableTickets[0]?.orderNumber ||
      tableTickets[0]?.id ||
      (t.status === 'billed' ? 'Pending Bill' : 'Running Order');

    if (t.id) seenTableIds.add(t.id);
    if (t.lastInvoiceId) seenInvoiceIds.add(t.lastInvoiceId);

    const wpc = t.waiterPaymentCollection && t.waiterPaymentCollection.status === 'pending_cashier' ? t.waiterPaymentCollection : null;

    const tblStaffId = (t as any).staffAccountId as string | undefined;
    const tblStaffName = (t as any).staffAccountName as string | undefined;
    const isTableStaffKhata = Boolean(tblStaffId || tblStaffName);

    results.push({
      id: `table:${t.id}`,
      kind: t.status === 'billed' ? 'billed_table' : 'running_table',
      orderType: 'dine-in',
      label: t.name || t.id,
      tableId: t.id,
      invoiceId: t.lastInvoiceId,
      invoiceRef,
      floor: getTableFloor(t),
      server: t.server || tableTickets[0]?.server || 'Staff',
      items: fallbackItems,
      itemsCount: count,
      itemsSummary: summary,
      amount,
      openedAt,
      billedAt: t.billedAt,
      statusLabel: isTableStaffKhata
        ? 'STAFF KHATA PENDING'
        : wpc
          ? 'WAITER HANDOVER'
          : t.status === 'billed'
            ? 'PENDING BILL'
            : 'RUNNING TABLE',
      ...(isTableStaffKhata
        ? {
            isStaffKhata: true,
            staffAccountId: tblStaffId,
            staffAccountName: tblStaffName,
          }
        : {}),
      waiterCollected: Boolean(wpc),
      waiterCollectedBy: wpc?.collectedByWaiter,
      waiterCollectedAmount: wpc?.totalAmount,
    });
  }

  // 2. Active / Unsettled Pending Takeaways (including self-healed orphan TW-* KOTs, skipping already-paid bills)
  const effectivePendingTakeaways: PendingTakeawayOrder[] = [
    ...pendingTakeaways,
    ...synthesizeOrphanPendingTakeawaysFromTickets(pendingTakeaways, tickets, invoices),
  ];
  for (const p of effectivePendingTakeaways) {
    if (!p || !p.id || p.status === 'settled' || p.status === 'cancelled') continue;
    if (findSettledInvoiceForPendingTakeaway(p, invoices)) continue;
    const safeItems = Array.isArray(p.items) ? p.items.filter((it) => it && Number(it.qty || 0) > 0) : [];
    const { count, summary } = summarizeItems(safeItems);
    const amount = Math.round(
      Number(p.total || 0) > 0
        ? Number(p.total || 0)
        : Number(p.subTotal || 0) > 0
          ? Number(p.subTotal || 0)
          : computeItemsTotal(safeItems)
    );
    if (p.pendingBillId) seenInvoiceIds.add(p.pendingBillId);
    const twStaffId = (p as any).staffAccountId as string | undefined;
    const twStaffName = (p as any).staffAccountName as string | undefined;
    const isTwStaffKhata = Boolean(twStaffId || twStaffName);

    results.push({
      id: `takeaway:${p.id}`,
      kind: 'pending_takeaway',
      orderType: 'takeaway',
      label: p.customerName?.trim()
        ? `Takeaway • ${p.customerName.trim()}`
        : `Takeaway #${p.orderSeq || p.id.slice(-4)}`,
      takeawayId: p.id,
      invoiceId: p.pendingBillId,
      invoiceRef: p.pendingBillId || (p.orderSeq ? `TW-${p.orderSeq}` : p.id),
      floor: 'Takeaway',
      server: p.server || p.cashier || 'POS Counter',
      cashier: p.cashier,
      customerName: p.customerName,
      customerPhone: p.customerPhone,
      items: safeItems,
      itemsCount: count,
      itemsSummary: summary,
      amount,
      openedAt: Number(p.createdAt || p.updatedAt || Date.now()),
      billedAt: p.isBillPrinted ? Number(p.updatedAt || p.createdAt || Date.now()) : undefined,
      statusLabel: isTwStaffKhata
        ? 'STAFF KHATA PENDING'
        : p.status === 'billed' || p.isBillPrinted
          ? 'PENDING TAKEAWAY'
          : 'TAKEAWAY KOT',
      ...(isTwStaffKhata
        ? {
            isStaffKhata: true,
            staffAccountId: twStaffId,
            staffAccountName: twStaffName,
          }
        : {}),
    });
  }

  // 3. Explicit Unpaid Invoices not already covered above
  for (const inv of invoices) {
    if (!inv || !inv.id) continue;
    if (inv.status === 'voided' || inv.status === 'refunded') continue;
    const isUnpaid = inv.isUnpaidBill === true || inv.status === 'unpaid';
    if (!isUnpaid) continue;
    if (seenInvoiceIds.has(inv.id)) continue;
    if (inv.tableId && seenTableIds.has(inv.tableId)) continue;

    const isInvStaffKhata = isStaffKhataInvoice(inv);
    const safeItems = Array.isArray(inv.items) ? inv.items : [];
    const { count, summary } = summarizeItems(safeItems);
    const floor =
      inv.orderType === 'takeaway'
        ? 'Takeaway'
        : inv.orderType === 'delivery'
          ? 'Delivery'
          : (inv.tableId ? tableFloorById.get(inv.tableId) : undefined) ||
            (inv.tableName ? tableFloorByName.get(inv.tableName.trim().toLowerCase()) : undefined) ||
            'Dine-In';

    results.push({
      id: `invoice:${inv.id}`,
      kind: 'unpaid_invoice',
      orderType: inv.orderType || 'dine-in',
      label: inv.tableName || (inv.orderType === 'takeaway' ? 'Takeaway Bill' : inv.orderType === 'delivery' ? 'Delivery Bill' : inv.id),
      tableId: inv.tableId,
      invoiceId: inv.id,
      invoiceRef: inv.dailyInvoiceNumber || inv.id,
      floor,
      server: inv.orderTakenBy || inv.server || 'Staff',
      cashier: inv.cashier,
      customerName: inv.customer?.name,
      customerPhone: inv.customer?.phone,
      items: safeItems,
      itemsCount: count,
      itemsSummary: summary,
      amount: Math.round(Number(inv.total || 0)),
      openedAt: Number(inv.timePlaced || inv.timeSettled || Date.now()),
      billedAt: Number(inv.timeSettled || inv.timePlaced || Date.now()),
      statusLabel: isInvStaffKhata ? 'STAFF KHATA PENDING' : 'UNPAID INVOICE',
      ...(isInvStaffKhata
        ? {
            isStaffKhata: true,
            staffAccountId: inv.staffAccountId,
            staffAccountName: inv.staffAccountName,
          }
        : {}),
    });
  }

  // Sort: Billed tables / Pending Takeaways / Unpaid Invoices first, then Running tables; newest first within priority
  const priority: Record<PendingBillKind, number> = {
    billed_table: 0,
    unpaid_invoice: 1,
    pending_takeaway: 2,
    running_table: 3,
  };
  return results.sort((a, b) => {
    if (priority[a.kind] !== priority[b.kind]) return priority[a.kind] - priority[b.kind];
    return b.openedAt - a.openedAt;
  });
}

export function getPendingBillsTotal(items: PendingBillItem[]): number {
  return items.reduce((sum, it) => sum + Math.round(Number(it.amount || 0)), 0);
}
