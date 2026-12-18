import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { appStorage } from './storage';

export type RideCategory = 'playarea' | 'massage' | 'service' | 'jhoola' | 'arcade' | 'vr' | 'softplay' | 'pass';
export type PlaylandBillingMode = 'separate' | 'dine_in';
export type PlaylandBillStatus = 'pending' | 'paid' | 'refunded';
export type PlaylandPaymentMethod = 'cash' | 'card' | 'online' | 'reference';

export interface PlaylandRideVariant {
  id: string;
  name: string; // e.g. "60 Mins (1 Hour)", "120 Mins (2 Hours)"
  durationMinutes?: number;
  price: number;
}

export interface PlaylandRide {
  id: string;
  name: string;
  category: RideCategory;
  price: number; // base price
  variants: PlaylandRideVariant[];
  icon: string;
  minAge?: string;
  duration?: string;
  capacity?: number;
  isActive: boolean;
  color?: string;
  updatedAt?: number;
}

export interface PlaylandCartItem {
  cartItemId: string; // unique ID for service + variant combo
  rideId: string;
  name: string;
  variantId: string;
  variantName: string;
  durationMinutes?: number;
  price: number;
  qty: number;
  category: RideCategory;
}

export interface PlaylandCustomer {
  id: string;
  childName: string;
  parentName?: string;
  parentPhone: string;
  totalVisits: number;
  lastVisited: number;
}

export interface PlaylandTicket {
  id: string;
  ticketCode: string;
  childName?: string;
  parentName?: string;
  parentPhone?: string;
  childAge?: string;
  wristbandColor?: string;
  notes?: string;
  items: PlaylandCartItem[];
  subTotal?: number;
  roundOff?: number;
  totalAmount: number;
  /** Separate Playland ledger vs Dine-In Table reference tag (never mutates restaurant POS!) */
  billingMode?: PlaylandBillingMode;
  linkedTableId?: string;
  linkedTableName?: string;
  linkedFloor?: string;
  /** Payment collection lifecycle: pending (unpaid) -> paid -> refunded */
  billStatus?: PlaylandBillStatus;
  paymentMethod?: PlaylandPaymentMethod;
  paidAt?: number;
  paidBy?: string;
  paidNote?: string;
  /** Reference Head tracking (when paymentMethod === 'reference') */
  referenceHeadId?: string;
  referenceHeadName?: string;
  referencePaymentStatus?: 'pending' | 'paid';
  referenceNote?: string;
  referencePaidAt?: number;
  referencePaidBy?: string;
  referencePaidMethod?: 'cash' | 'card' | 'online' | 'adjustment';
  referencePaidNote?: string;
  /** Live session / timer tracking for Play Area & Massage Chairs */
  sessionState?: 'running' | 'queued';
  sessionDurationMins?: number;
  sessionEndsAt?: number;
  sessionCompletedAt?: number;
  dailySeq?: number;
  /** Linked active Restaurant Shift ID when collected/paid so cashier & shift closing include Playland cash/card */
  shiftId?: string;
  issuedAt: number;
  issuedBy: string;
  status: 'active' | 'used' | 'expired' | 'refunded';
  redeemedRidesCount?: number;
  updatedAt?: number;
}

export const LEGACY_DUMMY_RIDE_IDS: string[] = [
  'PL-R1',
  'PL-R2',
  'PL-R3',
  'PL-R4',
  'PL-R5',
  'PL-R6',
  'PL-R7',
  'PL-R8',
  'PL-R9',
  'PL-R10',
];

const LEGACY_DUMMY_RIDE_SET = new Set<string>(LEGACY_DUMMY_RIDE_IDS);

export const INITIAL_RIDES: PlaylandRide[] = [
  {
    id: 'PL-PLAY-AREA',
    name: 'Kids Play Area',
    category: 'playarea',
    price: 300,
    variants: [
      { id: 'pa-60', name: '60 Mins (1 Hour)', durationMinutes: 60, price: 300 },
      { id: 'pa-120', name: '120 Mins (2 Hours)', durationMinutes: 120, price: 500 },
    ],
    icon: 'happy-outline',
    minAge: 'Kids & Families',
    duration: '60 / 120 Mins',
    capacity: 40,
    isActive: true,
    color: '#D4AF37',
  },
  {
    id: 'PL-CHAIR-1',
    name: 'Massage Chair 1',
    category: 'massage',
    price: 300,
    variants: [
      { id: 'mc1-60', name: '60 Mins (1 Hour)', durationMinutes: 60, price: 300 },
      { id: 'mc1-120', name: '120 Mins (2 Hours)', durationMinutes: 120, price: 500 },
    ],
    icon: 'sparkles-outline',
    minAge: 'Chair #1 • Luxury Massage',
    duration: '60 / 120 Mins',
    capacity: 1,
    isActive: true,
    color: '#52141C',
  },
  {
    id: 'PL-CHAIR-2',
    name: 'Massage Chair 2',
    category: 'massage',
    price: 300,
    variants: [
      { id: 'mc2-60', name: '60 Mins (1 Hour)', durationMinutes: 60, price: 300 },
      { id: 'mc2-120', name: '120 Mins (2 Hours)', durationMinutes: 120, price: 500 },
    ],
    icon: 'sparkles-outline',
    minAge: 'Chair #2 • Luxury Massage',
    duration: '60 / 120 Mins',
    capacity: 1,
    isActive: true,
    color: '#0D9488',
  },
];

export const INITIAL_CUSTOMERS: PlaylandCustomer[] = [];

const LEGACY_PLAYLAND_DUMMY_CUST_IDS = new Set(['cust-1', 'cust-2']);
const LEGACY_PLAYLAND_DUMMY_TICKET_IDS = new Set(['pltk-1792239314139-572']);

export function getEffectiveBillStatus(ticket: PlaylandTicket | null | undefined): PlaylandBillStatus {
  if (!ticket) return 'paid';
  if (ticket.status === 'refunded' || ticket.billStatus === 'refunded') return 'refunded';
  if (ticket.billStatus === 'pending') return 'pending';
  return 'paid';
}

export function getTicketBillingMode(ticket: PlaylandTicket | null | undefined): PlaylandBillingMode {
  if (!ticket) return 'separate';
  if (ticket.billingMode === 'dine_in' || Boolean(ticket.linkedTableName || ticket.linkedTableId)) {
    return 'dine_in';
  }
  return 'separate';
}

export function getStationActiveTickets(tickets: PlaylandTicket[], rideId: string, nowTs: number = Date.now()): PlaylandTicket[] {
  const cutoff = nowTs - 12 * 60 * 60 * 1000; // Active sessions within last 12 hours
  return (tickets || []).filter((t) => {
    if (!t || t.status !== 'active' || t.sessionState === 'queued' || getEffectiveBillStatus(t) === 'refunded') return false;
    if ((t.issuedAt || 0) < cutoff) return false;
    return Array.isArray(t.items) && t.items.some((it) => it && it.rideId === rideId);
  });
}

export function getStationQueuedTickets(tickets: PlaylandTicket[], rideId: string, nowTs: number = Date.now()): PlaylandTicket[] {
  const cutoff = nowTs - 12 * 60 * 60 * 1000;
  return (tickets || [])
    .filter((t) => {
      if (!t || t.status !== 'active' || t.sessionState !== 'queued' || getEffectiveBillStatus(t) === 'refunded') return false;
      if ((t.issuedAt || 0) < cutoff) return false;
      return Array.isArray(t.items) && t.items.some((it) => it && it.rideId === rideId);
    })
    .sort((a, b) => Number(a.issuedAt || 0) - Number(b.issuedAt || 0));
}

function normalizePlaylandRides(
  rawRides: PlaylandRide[] | undefined,
  deletedIds: string[] | undefined
): { rides: PlaylandRide[]; deletedRideIds: string[] } {
  const delSet = new Set<string>([...(deletedIds || []), ...LEGACY_DUMMY_RIDE_IDS]);
  const kept: PlaylandRide[] = [];
  const seen = new Set<string>();

  for (const r of rawRides || []) {
    if (!r || !r.id || delSet.has(r.id) || LEGACY_DUMMY_RIDE_SET.has(r.id)) continue;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const matchedInit = INITIAL_RIDES.find((init) => init.id === r.id);
    const variants =
      Array.isArray(r.variants) && r.variants.length > 0
        ? r.variants
        : matchedInit
          ? matchedInit.variants
          : [{ id: `v-${r.id}-1`, name: r.duration || '60 Mins', durationMinutes: 60, price: Number(r.price || 300) }];
    kept.push({ ...r, variants });
  }

  // Ensure the 3 core stations exist unless explicitly deleted by admin
  for (const initRide of INITIAL_RIDES) {
    if (!seen.has(initRide.id) && !delSet.has(initRide.id)) {
      kept.push(initRide);
      seen.add(initRide.id);
    }
  }

  // Sort core stations cleanly: Play Area -> Massage Chair 1 -> Massage Chair 2 -> any custom
  const orderRank = (id: string) =>
    id === 'PL-PLAY-AREA' ? 0 : id === 'PL-CHAIR-1' ? 1 : id === 'PL-CHAIR-2' ? 2 : 10;
  kept.sort((a, b) => orderRank(a.id) - orderRank(b.id));

  return {
    rides: kept,
    deletedRideIds: Array.from(delSet).slice(-200),
  };
}

function getActiveOpenShiftIdSafe(): string | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useShiftStore } = require('./shiftStore');
    const st = useShiftStore?.getState?.();
    const shiftsArr = Array.isArray(st?.shifts) ? st.shifts : [];
    const activeId = st?.activeShiftId;
    const openSh =
      (activeId ? shiftsArr.find((s: any) => s && s.id === activeId && s.status === 'open') : null) ||
      shiftsArr.find((s: any) => s && s.status === 'open') ||
      null;
    return openSh?.id ? String(openSh.id) : undefined;
  } catch {
    return undefined;
  }
}

function mergePlaylandTicketSafely(prev: PlaylandTicket | undefined, inc: PlaylandTicket): PlaylandTicket {
  if (!prev) return inc;
  const prevBill = getEffectiveBillStatus(prev);
  const incBill = getEffectiveBillStatus(inc);
  const prevTs = Number(prev.updatedAt || prev.issuedAt || 0);
  const incTs = Number(inc.updatedAt || inc.issuedAt || 0);

  // Refunded is terminal — never revert via stale non-refunded packet
  if (prevBill === 'refunded' && incBill !== 'refunded') return prev;
  if (incBill === 'refunded' && prevBill !== 'refunded') return { ...prev, ...inc, shiftId: inc.shiftId || prev.shiftId };

  // Paid bill must never be reverted to pending by an older/equal packet
  if (prevBill === 'paid' && incBill === 'pending' && incTs <= prevTs) return prev;

  // Paid Reference status must never be reverted to pending by an older/equal packet
  if (prev.referencePaymentStatus === 'paid' && inc.referencePaymentStatus === 'pending' && incTs <= prevTs) {
    return prev;
  }

  return incTs >= prevTs
    ? { ...prev, ...inc, shiftId: inc.shiftId || prev.shiftId }
    : { ...inc, ...prev, shiftId: prev.shiftId || inc.shiftId };
}

interface PlaylandState {
  rides: PlaylandRide[];
  deletedRideIds: string[];
  cart: PlaylandCartItem[];
  tickets: PlaylandTicket[];
  customers: PlaylandCustomer[];
  activeFilter: RideCategory | 'all';
  searchQuery: string;
  dummyPurgeVersion?: number;
  catalogVersion?: number;
  lastSyncedAt?: number;

  // Filter & Search
  setFilter: (category: RideCategory | 'all') => void;
  setSearchQuery: (query: string) => void;

  // Cart Actions
  addToCart: (ride: PlaylandRide, variant?: PlaylandRideVariant, quantity?: number) => void;
  removeFromCart: (cartItemId: string) => void;
  updateQty: (cartItemId: string, delta: number) => void;
  clearCart: () => void;

  // Ticket / Billing Actions
  issueTicket: (params: {
    childName?: string;
    parentName?: string;
    parentPhone?: string;
    childAge?: string;
    wristbandColor?: string;
    notes?: string;
    billingMode?: PlaylandBillingMode;
    linkedTableId?: string;
    linkedTableName?: string;
    linkedFloor?: string;
    billStatus?: 'pending' | 'paid';
    roundOff?: number;
    paymentMethod?: PlaylandPaymentMethod;
    referenceHeadId?: string;
    referenceHeadName?: string;
    referenceNote?: string;
    issuedBy: string;
  }) => PlaylandTicket;

  collectPendingTicketPayment: (
    ticketId: string,
    opts: {
      paymentMethod: PlaylandPaymentMethod;
      roundOff?: number;
      referenceHeadId?: string;
      referenceHeadName?: string;
      referenceNote?: string;
      paidBy?: string;
      paidNote?: string;
    }
  ) => PlaylandTicket | null;

  updateTicketBillingLink: (
    ticketId: string,
    opts: {
      billingMode: PlaylandBillingMode;
      linkedTableId?: string;
      linkedTableName?: string;
      linkedFloor?: string;
    }
  ) => PlaylandTicket | null;

  completeTicketSession: (ticketId: string) => PlaylandTicket | null;
  startQueuedTicketSession: (ticketId: string) => PlaylandTicket | null;
  extendTicketSession: (ticketId: string, extraMinutes: number, extraPrice?: number) => PlaylandTicket | null;
  refundTicket: (ticketId: string) => void;
  redeemTicket: (ticketIdOrCode: string) => { success: boolean; message: string };
  markPlaylandReferencePaid: (
    ticketId: string,
    opts?: {
      paidMethod?: 'cash' | 'card' | 'online' | 'adjustment';
      paidNote?: string;
      paidBy?: string;
    }
  ) => PlaylandTicket | null;
  markPlaylandReferencePending: (ticketId: string) => PlaylandTicket | null;

  // Customer Management
  addOrUpdateCustomer: (data: { childName: string; parentName?: string; parentPhone: string }) => void;

  // Service / Station Management (Admin)
  toggleRideStatus: (rideId: string) => void;
  addNewRide: (ride: Omit<PlaylandRide, 'id'>) => PlaylandRide;
  updateRide: (rideId: string, updates: Partial<PlaylandRide>) => void;
  deleteRide: (rideId: string) => void;

  // Isolated Server Sync (dedicated /api/playland/state + live WS hydration — zero impact on restaurant POS/KOTs)
  hydrateFromServerState: (remote: {
    playlandRides?: PlaylandRide[];
    deletedPlaylandRideIds?: string[];
    playlandTickets?: PlaylandTicket[];
    playlandCustomers?: PlaylandCustomer[];
    deletedRecordIds?: string[];
  }) => void;
  syncFromServer: () => Promise<boolean>;
  pushToServer: () => Promise<boolean>;
}

function getPlaylandApiBase(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getActiveServerHttpUrl } = require('../services/syncService');
    if (typeof getActiveServerHttpUrl === 'function') {
      return String(getActiveServerHttpUrl() || '').replace(/\/+$/, '');
    }
  } catch { }
  return '';
}

function buildUniquePlaylandId(prefix: string): string {
  const now = new Date();
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${ymd}-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

export const usePlaylandStore = create<PlaylandState>()(
  persist(
    (set, get) => ({
      rides: INITIAL_RIDES,
      deletedRideIds: [...LEGACY_DUMMY_RIDE_IDS],
      cart: [],
      tickets: [],
      customers: INITIAL_CUSTOMERS,
      activeFilter: 'all',
      searchQuery: '',
      dummyPurgeVersion: 2,
      catalogVersion: 2,
      lastSyncedAt: 0,

      setFilter: (category) => set({ activeFilter: category }),
      setSearchQuery: (query) => set({ searchQuery: query }),

      addToCart: (ride, selectedVariant, quantity = 1) => {
        set((state) => {
          const variant =
            selectedVariant ||
            (ride.variants && ride.variants.length > 0
              ? ride.variants[0]
              : { id: 'default', name: ride.duration || '60 Mins', durationMinutes: 60, price: ride.price });

          const cartItemId = `${ride.id}_${variant.id}`;
          const existingIndex = state.cart.findIndex((c) => c.cartItemId === cartItemId);

          if (existingIndex >= 0) {
            const updated = [...state.cart];
            updated[existingIndex] = {
              ...updated[existingIndex],
              qty: updated[existingIndex].qty + quantity,
            };
            return { cart: updated };
          }

          const newItem: PlaylandCartItem = {
            cartItemId,
            rideId: ride.id,
            name: ride.name,
            variantId: variant.id,
            variantName: variant.name,
            durationMinutes: variant.durationMinutes || 60,
            price: variant.price,
            qty: quantity,
            category: ride.category,
          };

          return { cart: [...state.cart, newItem] };
        });
      },

      removeFromCart: (cartItemId) => {
        set((state) => ({
          cart: state.cart.filter((c) => c.cartItemId !== cartItemId),
        }));
      },

      updateQty: (cartItemId, delta) => {
        set((state) => ({
          cart: state.cart
            .map((c) => {
              if (c.cartItemId === cartItemId) {
                const newQty = c.qty + delta;
                return newQty > 0 ? { ...c, qty: newQty } : null;
              }
              return c;
            })
            .filter(Boolean) as PlaylandCartItem[],
        }));
      },

      clearCart: () => set({ cart: [] }),

      addOrUpdateCustomer: ({ childName, parentName, parentPhone }) => {
        if (!parentPhone && !childName) return;
        set((state) => {
          const existing = state.customers.find(
            (c) =>
              (parentPhone && parentPhone !== 'N/A' && c.parentPhone === parentPhone) ||
              (childName && c.childName.toLowerCase() === childName.toLowerCase())
          );
          if (existing) {
            return {
              customers: state.customers.map((c) =>
                c.id === existing.id
                  ? {
                      ...c,
                      childName: childName || c.childName,
                      parentName: parentName || c.parentName,
                      parentPhone: parentPhone || c.parentPhone,
                      totalVisits: c.totalVisits + 1,
                      lastVisited: Date.now(),
                    }
                  : c
              ),
            };
          }
          const newCust: PlaylandCustomer = {
            id: `cust-${Date.now()}`,
            childName: childName || 'Guest',
            parentName: parentName || '',
            parentPhone: parentPhone || 'N/A',
            totalVisits: 1,
            lastVisited: Date.now(),
          };
          return { customers: [newCust, ...state.customers] };
        });
      },

      issueTicket: ({
        childName,
        parentName,
        parentPhone,
        childAge,
        wristbandColor = 'Gold',
        notes,
        billingMode = 'separate',
        linkedTableId,
        linkedTableName,
        linkedFloor,
        billStatus = 'paid',
        roundOff = 0,
        paymentMethod = 'cash',
        referenceHeadId,
        referenceHeadName,
        referenceNote,
        issuedBy,
      }) => {
        const state = get();
        const now = Date.now();
        const subTotal = state.cart.reduce((sum, item) => sum + item.price * item.qty, 0);
        const safeRoundOff = Number.isFinite(Number(roundOff)) ? Math.round(Number(roundOff)) : 0;
        const total = Math.max(0, subTotal + safeRoundOff);

        // Daily sequential Playland Invoice Series (SLT-PL-1, SLT-PL-2, ... starting at 1 each day)
        const midnightTs = new Date(now).setHours(0, 0, 0, 0);
        const activeOpenShiftId = getActiveOpenShiftIdSafe();
        let dayStart = midnightTs;
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useShiftStore } = require('./shiftStore');
          const shState = useShiftStore.getState();
          const openSh = (shState.shifts || []).find((s: any) => s && s.status === 'open');
          if (openSh?.openedAt && Number(openSh.openedAt) < dayStart && now - Number(openSh.openedAt) < 20 * 60 * 60 * 1000) {
            dayStart = Number(openSh.openedAt);
          }
        } catch { }
        let maxDailySeq = 0;
        for (const t of state.tickets || []) {
          if (!t || Number(t.issuedAt || 0) < dayStart) continue;
          if (typeof t.dailySeq === 'number' && t.dailySeq > 0 && t.dailySeq < 10000) {
            if (t.dailySeq > maxDailySeq) maxDailySeq = t.dailySeq;
          } else {
            const m = String(t.ticketCode || '').match(/^SLT-PL-(\d+)$/i);
            if (m) {
              const n = parseInt(m[1], 10);
              if (n > 0 && n < 10000 && n > maxDailySeq) maxDailySeq = n;
            }
          }
        }
        const nextDailySeq = maxDailySeq + 1;
        const ticketId = buildUniquePlaylandId('PL');
        const ticketCode = `SLT-PL-${nextDailySeq}`;

        const effectiveMode: PlaylandBillingMode =
          billingMode === 'dine_in' || Boolean(linkedTableName?.trim() || linkedTableId?.trim())
            ? 'dine_in'
            : 'separate';
        const isPendingBill = billStatus === 'pending';
        const isRef = !isPendingBill && paymentMethod === 'reference' && Boolean(referenceHeadId || referenceHeadName);

        // Compute session duration in minutes (max duration among selected items, default 60m)
        const maxDurationMins = state.cart.reduce((mx, item) => {
          const itemMins = Number(item.durationMinutes || 60);
          return Math.max(mx, itemMins);
        }, 0) || 60;

        const cleanTableName = linkedTableName?.trim() || undefined;
        const defaultGuestName =
          childName?.trim() ||
          (effectiveMode === 'dine_in' && cleanTableName ? `${cleanTableName} Guest` : 'Playland Guest');

        const isChairBusy = state.cart.some((item) => {
          if (item.category !== 'massage' && !String(item.rideId).startsWith('PL-CHAIR-')) return false;
          return getStationActiveTickets(state.tickets, item.rideId, now).length > 0;
        });
        const newTicket: PlaylandTicket = {
          id: ticketId,
          ticketCode,
          dailySeq: nextDailySeq,
          childName: defaultGuestName,
          parentName: parentName?.trim() || '',
          parentPhone: parentPhone?.trim() || 'N/A',
          childAge: childAge?.trim() || undefined,
          wristbandColor,
          notes: notes?.trim() || undefined,
          items: [...state.cart],
          subTotal,
          roundOff: safeRoundOff !== 0 ? safeRoundOff : undefined,
          totalAmount: total,
          billingMode: effectiveMode,
          ...(effectiveMode === 'dine_in'
            ? {
                linkedTableId: linkedTableId?.trim() || undefined,
                linkedTableName: cleanTableName || 'Dine-In Table',
                linkedFloor: linkedFloor?.trim() || undefined,
              }
            : {}),
          billStatus: isPendingBill ? 'pending' : 'paid',
          paymentMethod: isPendingBill ? undefined : paymentMethod,
          ...(!isPendingBill
            ? {
                paidAt: now,
                paidBy: issuedBy || 'Playland Counter',
                ...(activeOpenShiftId ? { shiftId: activeOpenShiftId } : {}),
              }
            : {}),
          ...(isRef
            ? {
                referenceHeadId,
                referenceHeadName: referenceHeadName || 'Reference Account',
                referencePaymentStatus: 'pending' as const,
                referenceNote: referenceNote?.trim() || undefined,
              }
            : {}),
          sessionState: isChairBusy ? 'queued' : 'running',
          sessionDurationMins: maxDurationMins,
          sessionEndsAt: isChairBusy ? undefined : now + maxDurationMins * 60 * 1000,
          issuedAt: now,
          updatedAt: now,
          issuedBy: issuedBy || 'Playland Counter',
          status: 'active',
          redeemedRidesCount: 0,
        };

        if (parentPhone && parentPhone !== 'N/A') {
          get().addOrUpdateCustomer({
            childName: defaultGuestName,
            parentName: parentName?.trim(),
            parentPhone: parentPhone.trim(),
          });
        }

        set({
          tickets: [newTicket, ...state.tickets],
          cart: [],
        });

        get().pushToServer().catch(() => { });
        return newTicket;
      },

      collectPendingTicketPayment: (ticketId, opts) => {
        let updated: PlaylandTicket | null = null;
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            if (getEffectiveBillStatus(t) === 'refunded') return t;
            const prevTs = Number(t.updatedAt || t.issuedAt || 0);
            const now = Math.max(Date.now(), prevTs + 1);
            const subTotal = Number(t.subTotal ?? t.totalAmount ?? 0);
            const safeRoundOff =
              opts.roundOff !== undefined && Number.isFinite(Number(opts.roundOff))
                ? Math.round(Number(opts.roundOff))
                : Number(t.roundOff || 0);
            const finalTotal = Math.max(0, subTotal + safeRoundOff);
            const isRef =
              opts.paymentMethod === 'reference' && Boolean(opts.referenceHeadId || opts.referenceHeadName);

            const activeOpenShiftId = getActiveOpenShiftIdSafe();
            updated = {
              ...t,
              billStatus: 'paid',
              paymentMethod: opts.paymentMethod,
              subTotal,
              roundOff: safeRoundOff !== 0 ? safeRoundOff : undefined,
              totalAmount: finalTotal,
              paidAt: now,
              paidBy: (opts.paidBy || 'Playland Counter').trim(),
              paidNote: opts.paidNote ? String(opts.paidNote).trim() : t.paidNote,
              ...(activeOpenShiftId ? { shiftId: activeOpenShiftId } : {}),
              ...(isRef
                ? {
                    referenceHeadId: opts.referenceHeadId,
                    referenceHeadName: opts.referenceHeadName || 'Reference Account',
                    referencePaymentStatus: 'pending' as const,
                    referenceNote: opts.referenceNote?.trim() || t.referenceNote,
                  }
                : {
                    referenceHeadId: undefined,
                    referenceHeadName: undefined,
                    referencePaymentStatus: undefined,
                  }),
              updatedAt: now,
            };
            return updated;
          });
          return { tickets: next };
        });

        if (updated) {
          get().pushToServer().catch(() => { });
        }
        return updated;
      },

      updateTicketBillingLink: (ticketId, opts) => {
        let updated: PlaylandTicket | null = null;
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            if (getEffectiveBillStatus(t) === 'refunded') return t;
            const prevTs = Number(t.updatedAt || t.issuedAt || 0);
            const now = Math.max(Date.now(), prevTs + 1);
            const isDineIn = opts.billingMode === 'dine_in';
            updated = {
              ...t,
              billingMode: isDineIn ? 'dine_in' : 'separate',
              linkedTableId: isDineIn ? opts.linkedTableId?.trim() || undefined : undefined,
              linkedTableName: isDineIn ? opts.linkedTableName?.trim() || 'Dine-In Table' : undefined,
              linkedFloor: isDineIn ? opts.linkedFloor?.trim() || undefined : undefined,
              updatedAt: now,
            };
            return updated;
          });
          return { tickets: next };
        });
        if (updated) {
          get().pushToServer().catch(() => { });
        }
        return updated;
      },

      completeTicketSession: (ticketId) => {
        let updated: PlaylandTicket | null = null;
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            if (t.status === 'refunded') return t;
            const prevTs = Number(t.updatedAt || t.issuedAt || 0);
            const now = Math.max(Date.now(), prevTs + 1);
            const totalQty = (t.items || []).reduce((s, i) => s + Number(i.qty || 1), 0);
            updated = {
              ...t,
              status: 'used',
              redeemedRidesCount: totalQty,
              sessionCompletedAt: now,
              updatedAt: now,
            };
            return updated;
          });
          return { tickets: next };
        });
        if (updated) {
          get().pushToServer().catch(() => { });
        }
        return updated;
      },

      extendTicketSession: (ticketId, extraMinutes, extraPrice = 0) => {
        let updated: PlaylandTicket | null = null;
        const mins = Math.max(5, Math.round(Number(extraMinutes) || 30));
        const addAmt = Math.max(0, Math.round(Number(extraPrice) || 0));
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            if (t.status === 'refunded') return t;
            const prevTs = Number(t.updatedAt || t.issuedAt || 0);
            const now = Math.max(Date.now(), prevTs + 1);
            const baseEnd = Math.max(now, Number(t.sessionEndsAt || now));
            const nextEndsAt = baseEnd + mins * 60 * 1000;
            const nextSub = Math.round(Number(t.subTotal || t.totalAmount || 0) + addAmt);
            const nextTotal = Math.max(0, nextSub + Number(t.roundOff || 0));
            const extNote = `+${mins}m Extended${addAmt > 0 ? ` (+Rs. ${addAmt})` : ''}`;
            const nextTicket: PlaylandTicket = {
              ...t,
              status: 'active',
              sessionEndsAt: nextEndsAt,
              subTotal: nextSub,
              totalAmount: nextTotal,
              notes: t.notes ? `${t.notes} • ${extNote}` : extNote,
              updatedAt: now,
            };
            updated = nextTicket;
            return nextTicket;
          });
          return { tickets: next };
        });
        if (updated) {
          get().pushToServer().catch(() => { });
        }
        return updated;
      },

      startQueuedTicketSession: (ticketId) => {
        let updated: PlaylandTicket | null = null;
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            const prevTs = Number(t.updatedAt || t.issuedAt || 0);
            const now = Math.max(Date.now(), prevTs + 1);
            const mins = Number(t.sessionDurationMins || 60);
            const nextTicket: PlaylandTicket = {
              ...t,
              status: 'active',
              sessionState: 'running',
              sessionEndsAt: now + mins * 60 * 1000,
              updatedAt: now,
            };
            updated = nextTicket;
            return nextTicket;
          });
          return { tickets: next };
        });
        if (updated) {
          get().pushToServer().catch(() => { });
        }
        return updated;
      },

      refundTicket: (ticketId) => {
        set((state) => ({
          tickets: state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            const prevTs = Number(t.updatedAt || t.issuedAt || 0);
            const now = Math.max(Date.now(), prevTs + 1);
            return { ...t, status: 'refunded', billStatus: 'refunded', updatedAt: now };
          }),
        }));
        get().pushToServer().catch(() => { });
      },

      markPlaylandReferencePaid: (ticketId, opts) => {
        let updated: PlaylandTicket | null = null;
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            const prevTs = Number(t.updatedAt || t.issuedAt || 0);
            const now = Math.max(Date.now(), prevTs + 1);
            updated = {
              ...t,
              billStatus: 'paid',
              referencePaymentStatus: 'paid',
              referencePaidAt: now,
              referencePaidBy: (opts?.paidBy || 'Master Admin').trim(),
              referencePaidMethod: opts?.paidMethod || 'cash',
              referencePaidNote: opts?.paidNote ? String(opts.paidNote).trim() : t.referencePaidNote,
              updatedAt: now,
            };
            return updated;
          });
          return { tickets: next };
        });
        if (updated) {
          get().pushToServer().catch(() => { });
        }
        return updated;
      },

      markPlaylandReferencePending: (ticketId) => {
        let updated: PlaylandTicket | null = null;
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            const prevTs = Number(t.updatedAt || t.issuedAt || 0);
            const now = Math.max(Date.now(), prevTs + 1);
            updated = {
              ...t,
              referencePaymentStatus: 'pending',
              referencePaidAt: undefined,
              referencePaidBy: undefined,
              referencePaidMethod: undefined,
              updatedAt: now,
            };
            return updated;
          });
          return { tickets: next };
        });
        if (updated) {
          get().pushToServer().catch(() => { });
        }
        return updated;
      },

      redeemTicket: (ticketIdOrCode) => {
        const state = get();
        const clean = ticketIdOrCode.trim().toUpperCase();
        const ticket = state.tickets.find(
          (t) => t.id.toUpperCase() === clean || t.ticketCode.toUpperCase() === clean
        );

        if (!ticket) {
          return { success: false, message: 'Ticket not found. Please check ticket code.' };
        }

        if (ticket.status === 'used') {
          return { success: false, message: `Ticket ${ticket.ticketCode} session already completed.` };
        }

        if (ticket.status === 'expired' || ticket.status === 'refunded') {
          return { success: false, message: `Ticket ${ticket.ticketCode} is ${ticket.status}.` };
        }

        const prevTs = Number(ticket.updatedAt || ticket.issuedAt || 0);
        const now = Math.max(Date.now(), prevTs + 1);
        const newRedeemed = (ticket.redeemedRidesCount || 0) + 1;
        const totalQty = ticket.items.reduce((s, i) => s + i.qty, 0);
        const isFullyUsed = newRedeemed >= totalQty;

        set({
          tickets: state.tickets.map((t) =>
            t.id === ticket.id
              ? {
                  ...t,
                  redeemedRidesCount: newRedeemed,
                  status: isFullyUsed ? 'used' : 'active',
                  sessionCompletedAt: isFullyUsed ? now : t.sessionCompletedAt,
                  updatedAt: now,
                }
              : t
          ),
        });

        get().pushToServer().catch(() => { });
        return {
          success: true,
          message: `Verified & Punched for ${ticket.childName || 'Guest'} (${newRedeemed}/${totalQty} sessions).`,
        };
      },

      toggleRideStatus: (rideId) => {
        const now = Date.now();
        set((state) => ({
          rides: state.rides.map((r) =>
            r.id === rideId ? { ...r, isActive: !r.isActive, updatedAt: now } : r
          ),
        }));
        get().pushToServer().catch(() => { });
      },

      addNewRide: (rideData) => {
        const now = Date.now();
        const newId = buildUniquePlaylandId('PLR');
        const newRide: PlaylandRide = {
          ...rideData,
          id: newId,
          updatedAt: now,
          variants:
            rideData.variants && rideData.variants.length > 0
              ? rideData.variants
              : [{ id: `v-${newId}-1`, name: rideData.duration || '60 Mins', durationMinutes: 60, price: rideData.price }],
        };
        set((state) => ({
          rides: [...state.rides, newRide],
          deletedRideIds: (state.deletedRideIds || []).filter((id) => id !== newId),
        }));
        get().pushToServer().catch(() => { });
        return newRide;
      },

      updateRide: (rideId, updates) => {
        const now = Date.now();
        set((state) => ({
          rides: state.rides.map((r) =>
            r.id === rideId ? { ...r, ...updates, updatedAt: now } : r
          ),
        }));
        get().pushToServer().catch(() => { });
      },

      deleteRide: (rideId) => {
        set((state) => ({
          rides: state.rides.filter((r) => r.id !== rideId),
          deletedRideIds: Array.from(new Set([...(state.deletedRideIds || []), rideId])).slice(-200),
        }));
        get().pushToServer().catch(() => { });
      },

      hydrateFromServerState: (data) => {
        if (!data || typeof data !== 'object') return;
        const hasAnyPlaylandKey =
          Array.isArray(data.playlandRides) ||
          Array.isArray(data.deletedPlaylandRideIds) ||
          Array.isArray(data.playlandTickets) ||
          Array.isArray(data.playlandCustomers);
        if (!hasAnyPlaylandKey) return;

        set((state) => {
          const delRideSet = new Set<string>([
            ...(state.deletedRideIds || []),
            ...(Array.isArray(data.deletedPlaylandRideIds) ? data.deletedPlaylandRideIds : []),
            ...LEGACY_DUMMY_RIDE_IDS,
          ]);
          const deletedRecSet = new Set<string>(
            Array.isArray(data.deletedRecordIds) ? data.deletedRecordIds.filter(Boolean) : []
          );

          // Merge services by id + updatedAt (never resurrect legacy dummy rides)
          const rideMap = new Map<string, PlaylandRide>();
          for (const r of state.rides || []) {
            if (r && r.id && !delRideSet.has(r.id)) rideMap.set(r.id, r);
          }
          if (Array.isArray(data.playlandRides)) {
            for (const rem of data.playlandRides) {
              if (!rem || !rem.id || delRideSet.has(rem.id)) continue;
              const prev = rideMap.get(rem.id);
              const remNorm: PlaylandRide = {
                ...rem,
                variants:
                  Array.isArray(rem.variants) && rem.variants.length > 0
                    ? rem.variants
                    : prev?.variants && prev.variants.length > 0
                      ? prev.variants
                      : [{ id: `v-${rem.id}-1`, name: rem.duration || '60 Mins', durationMinutes: 60, price: Number(rem.price || 300) }],
              };
              if (!prev || Number(remNorm.updatedAt || 0) >= Number(prev.updatedAt || 0)) {
                rideMap.set(rem.id, remNorm);
              }
            }
          }

          const normalizedCatalog = normalizePlaylandRides(
            Array.from(rideMap.values()),
            Array.from(delRideSet)
          );

          // Merge tickets safely with Pending -> Paid -> Refunded lifecycle protection
          const ticketMap = new Map<string, PlaylandTicket>();
          for (const t of state.tickets || []) {
            if (t && t.id && !deletedRecSet.has(t.id)) ticketMap.set(t.id, t);
          }
          if (Array.isArray(data.playlandTickets)) {
            for (const rem of data.playlandTickets) {
              if (!rem || !rem.id || deletedRecSet.has(rem.id)) continue;
              ticketMap.set(rem.id, mergePlaylandTicketSafely(ticketMap.get(rem.id), rem));
            }
          }

          // Merge customers by id
          const custMap = new Map<string, PlaylandCustomer>();
          for (const c of state.customers || []) {
            if (c && c.id) custMap.set(c.id, c);
          }
          if (Array.isArray(data.playlandCustomers)) {
            for (const rem of data.playlandCustomers) {
              if (!rem || !rem.id) continue;
              const prev = custMap.get(rem.id);
              if (!prev || Number(rem.lastVisited || 0) >= Number(prev.lastVisited || 0)) {
                custMap.set(rem.id, rem);
              }
            }
          }

          return {
            rides: normalizedCatalog.rides,
            deletedRideIds: normalizedCatalog.deletedRideIds,
            tickets: Array.from(ticketMap.values()).sort((a, b) => Number(b.issuedAt || 0) - Number(a.issuedAt || 0)),
            customers: Array.from(custMap.values()).sort((a, b) => Number(b.lastVisited || 0) - Number(a.lastVisited || 0)),
            lastSyncedAt: Date.now(),
          };
        });
      },

      syncFromServer: async () => {
        const base = getPlaylandApiBase();
        if (!base) return false;
        try {
          const res = await fetch(`${base}/api/playland/state?t=${Date.now()}`, {
            headers: { 'Cache-Control': 'no-cache' },
          });
          if (!res.ok) return false;
          const data = await res.json();
          if (!data || !data.success) return false;

          get().hydrateFromServerState(data);
          return true;
        } catch {
          return false;
        }
      },

      pushToServer: async () => {
        const base = getPlaylandApiBase();
        if (!base) return false;
        try {
          const st = get();
          const res = await fetch(`${base}/api/playland/state`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              playlandRides: st.rides || [],
              deletedPlaylandRideIds: Array.from(new Set([...(st.deletedRideIds || []), ...LEGACY_DUMMY_RIDE_IDS])).slice(-200),
              playlandTickets: (st.tickets || []).slice(0, 500),
              playlandCustomers: (st.customers || []).slice(0, 500),
            }),
          });
          if (!res.ok) return false;
          try {
            const data = await res.json();
            if (data && data.success) {
              get().hydrateFromServerState(data);
              return true;
            }
          } catch { }
          set({ lastSyncedAt: Date.now() });
          return true;
        } catch {
          return false;
        }
      },
    }),
    {
      name: 'sultan-playland-storage',
      storage: appStorage,
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        if ((state.dummyPurgeVersion || 0) < 2) {
          state.customers = (state.customers || []).filter(
            (c) => c && !LEGACY_PLAYLAND_DUMMY_CUST_IDS.has(c.id)
          );
          state.tickets = (state.tickets || []).filter(
            (t) => t && !LEGACY_PLAYLAND_DUMMY_TICKET_IDS.has(t.id)
          );
          state.dummyPurgeVersion = 2;
        }
        // Always purge legacy 10 dummy rides & ensure Play Area + 2 Massage Chairs are cleanly normalized
        const normalized = normalizePlaylandRides(state.rides, state.deletedRideIds);
        state.rides = normalized.rides;
        state.deletedRideIds = normalized.deletedRideIds;
        state.catalogVersion = 2;
      },
    }
  )
);
