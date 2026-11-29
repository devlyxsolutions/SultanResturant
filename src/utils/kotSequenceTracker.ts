import type { Ticket } from '../store/restaurantStore';

export type StationLedgerEntry = {
  seq: number;
  ticketId: string;
  tableId?: string;
  tableName?: string;
  server?: string;
  isAddOn?: boolean;
  roundNumber?: number;
  timePlaced?: number;
  itemCount?: number;
  itemsSummary?: string;
  status?: string;
  printStatus?: string;
  printError?: string | null;
  stationAckAt?: number | null;
  updatedAt?: number;
};

export type StationSequenceStatusResponse = {
  success: boolean;
  shiftId: string | null;
  shiftStartedAt: number;
  kitchenSeq: number;
  juiceSeq: number;
  currentSeq: number;
  ledger: StationLedgerEntry[];
};

export type RecoveredSeqReport = {
  seq: number;
  found: boolean;
  ticket?: Ticket | null;
  ledgerEntry?: StationLedgerEntry | null;
  reason: string;
  canReprint: boolean;
};

export function getTicketStationSeq(ticket: Partial<Ticket> | null | undefined, station: 'main' | 'juice'): number {
  if (!ticket) return 0;
  const stSeq = station === 'juice' ? Number(ticket.juiceKotSeq || 0) : Number(ticket.kitchenKotSeq || 0);
  if (stSeq > 0) return stSeq;
  return Number(ticket.unifiedOrderSeq || 0);
}

export function formatStationTicketCode(ticket: Partial<Ticket> | null | undefined, station: 'main' | 'juice'): string {
  if (!ticket) return 'KOT';
  const seq = getTicketStationSeq(ticket, station);
  if (seq > 0) {
    return `KOT #${seq}`;
  }
  return String(ticket.id || 'KOT');
}

export function computeStationSequenceGaps(params: {
  station: 'main' | 'juice';
  stationTickets: Ticket[];
  serverSeqStatus: StationSequenceStatusResponse | null;
  dismissedKeys?: Set<string>;
}) {
  const { station, stationTickets, serverSeqStatus, dismissedKeys } = params;
  const activeShiftId =
    serverSeqStatus?.shiftId ||
    stationTickets.find((t) => !!t?.kotShiftId)?.kotShiftId ||
    '';

  const presentSeqSet = new Set<number>();
  const presentTicketIdSet = new Set<string>();
  let maxPresentSeq = 0;

  for (const t of stationTickets) {
    if (!t) continue;
    if (t.id) presentTicketIdSet.add(t.id);
    const seq = getTicketStationSeq(t, station);
    if (seq <= 0) continue;
    if (activeShiftId && t.kotShiftId && t.kotShiftId !== activeShiftId) continue;
    presentSeqSet.add(seq);
    if (seq > maxPresentSeq) maxPresentSeq = seq;
  }

  const serverSeq = serverSeqStatus ? Number(serverSeqStatus.currentSeq || 0) : 0;
  const highestSeq = Math.max(maxPresentSeq, serverSeq);
  const ledger = Array.isArray(serverSeqStatus?.ledger) ? serverSeqStatus.ledger : [];
  const missingSeqs: number[] = [];
  const seenMissing = new Set<number>();

  // With Unified Order/Invoice/KOT numbering, only check sequences that were ACTUALLY dispatched to this station in the server ledger!
  for (const entry of ledger) {
    if (!entry || !entry.seq) continue;
    if (entry.status === 'settled' || entry.status === 'served' || entry.status === 'cancelled') continue;
    if (presentTicketIdSet.has(entry.ticketId) || presentSeqSet.has(entry.seq)) continue;
    if (seenMissing.has(entry.seq)) continue;
    const dismissKey = `${activeShiftId}:${entry.seq}`;
    if (!dismissedKeys?.has(dismissKey)) {
      seenMissing.add(entry.seq);
      missingSeqs.push(entry.seq);
    }
  }
  const failedPrintEntries = ledger.filter((entry) => {
    if (!entry || entry.printStatus !== 'failed') return false;
    const printDismissKey = `${activeShiftId}:print:${entry.seq}`;
    return !dismissedKeys?.has(printDismissKey);
  });

  return {
    shiftId: activeShiftId,
    highestSeq,
    presentCount: presentSeqSet.size,
    missingSeqs,
    failedPrintEntries,
  };
}
