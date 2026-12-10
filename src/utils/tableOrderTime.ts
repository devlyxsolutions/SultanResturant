import type { Table } from '../store/restaurantStore';

/**
 * Resolves the exact timestamp (epoch ms) when a sitting's first order was taken
 * for a table without overwriting it on later add-on KOTs.
 *
 * Returns null for available / empty tables so UI badges never show stale times.
 */
export function resolveTableOrderTakenAt(
  table?: Partial<Table> | null,
  earliestTicketTimePlaced?: number | null
): number | null {
  if (!table) return null;

  const lastSettledAt = Number(table.lastSettledAt || 0);
  const ticketStart = Number(earliestTicketTimePlaced || 0);
  const validTicketStart =
    Number.isFinite(ticketStart) && ticketStart > 0 && ticketStart > lastSettledAt
      ? ticketStart
      : 0;

  const occ = Number(table.occupiedSince || 0);
  const validOccRaw =
    Number.isFinite(occ) && occ > 0 && occ > lastSettledAt ? occ : 0;

  const ordersUpdatedAt = Number(table.ordersUpdatedAt || 0);
  const validOrdersUpdated =
    Number.isFinite(ordersUpdatedAt) && ordersUpdatedAt > 0 && ordersUpdatedAt > lastSettledAt
      ? ordersUpdatedAt
      : 0;

  const billedAt = Number(table.billedAt || 0);
  const validBilledAt =
    Number.isFinite(billedAt) && billedAt > 0 && billedAt > lastSettledAt ? billedAt : 0;

  const hasActiveOrders = Array.isArray(table.orders) && table.orders.length > 0;
  const isActive =
    table.status === 'occupied' ||
    table.status === 'billed' ||
    validTicketStart > 0 ||
    hasActiveOrders;

  if (!isActive) return null;

  // Prefer earliest active KOT timestamp first — immune to add-on bumps or legacy sentinels.
  if (validTicketStart > 0) {
    return validTicketStart;
  }

  // Guard against legacy server sentinels that accidentally froze occupiedSince at lastSettledAt + 1000.
  const isLegacySettledSentinel =
    lastSettledAt > 0 && validOccRaw > 0 && Math.abs(validOccRaw - (lastSettledAt + 1000)) <= 1500;
  if (validOccRaw > 0 && !isLegacySettledSentinel) {
    return validOccRaw;
  }

  if (validOrdersUpdated > 0) return validOrdersUpdated;
  if (validBilledAt > 0) return validBilledAt;
  if (validOccRaw > 0) return validOccRaw;

  const fallbackTicket = Number(earliestTicketTimePlaced || 0);
  if (Number.isFinite(fallbackTicket) && fallbackTicket > 0 && hasActiveOrders) {
    return fallbackTicket;
  }

  return null;
}

/**
 * Formats an epoch timestamp into deterministic 12-hour clock time (e.g. "4:15 PM").
 */
export function formatOrderClockTime(ts?: number | null): string {
  const n = Number(ts || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '';
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  return `${hours}:${minutes} ${ampm}`;
}
