import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { appStorage } from './storage';

export type RideCategory = 'jhoola' | 'arcade' | 'vr' | 'softplay' | 'pass' | 'service';

export interface PlaylandRideVariant {
  id: string;
  name: string; // e.g. "5 Mins", "10 Mins", "15 Mins", "1 Hour"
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
  cartItemId: string; // unique ID for ride + variant combo
  rideId: string;
  name: string;
  variantId: string;
  variantName: string;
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
  paymentMethod: 'cash' | 'card' | 'online' | 'reference';
  referenceHeadId?: string;
  referenceHeadName?: string;
  referencePaymentStatus?: 'pending' | 'paid';
  referenceNote?: string;
  referencePaidAt?: number;
  referencePaidBy?: string;
  referencePaidMethod?: 'cash' | 'card' | 'online' | 'adjustment';
  referencePaidNote?: string;
  issuedAt: number;
  issuedBy: string;
  status: 'active' | 'used' | 'expired' | 'refunded';
  redeemedRidesCount?: number;
  updatedAt?: number;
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
    roundOff?: number;
    paymentMethod: 'cash' | 'card' | 'online' | 'reference';
    referenceHeadId?: string;
    referenceHeadName?: string;
    referenceNote?: string;
    issuedBy: string;
  }) => PlaylandTicket;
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

  // Ride Management (Admin)
  toggleRideStatus: (rideId: string) => void;
  addNewRide: (ride: Omit<PlaylandRide, 'id'>) => PlaylandRide;
  updateRide: (rideId: string, updates: Partial<PlaylandRide>) => void;
  deleteRide: (rideId: string) => void;

  // Isolated Server Sync (dedicated /api/playland/state — zero impact on restaurant POS/KOTs)
  syncFromServer: () => Promise<boolean>;
  pushToServer: () => Promise<boolean>;
}

export const INITIAL_RIDES: PlaylandRide[] = [
  {
    id: 'PL-R1',
    name: 'Sultan Royal Carousel',
    category: 'jhoola',
    price: 200,
    variants: [
      { id: 'v1-1', name: '5 Mins', durationMinutes: 5, price: 200 },
      { id: 'v1-2', name: '10 Mins', durationMinutes: 10, price: 350 },
      { id: 'v1-3', name: '15 Mins', durationMinutes: 15, price: 480 },
    ],
    icon: 'color-palette-outline',
    minAge: '2+ yrs',
    duration: '5 Mins',
    capacity: 16,
    isActive: true,
    color: '#D5A943',
  },
  {
    id: 'PL-R2',
    name: 'Mini Roller Coaster',
    category: 'jhoola',
    price: 300,
    variants: [
      { id: 'v2-1', name: '3 Mins (1 Round)', durationMinutes: 3, price: 300 },
      { id: 'v2-2', name: '6 Mins (2 Rounds)', durationMinutes: 6, price: 500 },
    ],
    icon: 'rocket-outline',
    minAge: '5+ yrs',
    duration: '3 Mins',
    capacity: 12,
    isActive: true,
    color: '#FF6B6B',
  },
  {
    id: 'PL-R3',
    name: 'Sultan Bumper Cars',
    category: 'jhoola',
    price: 250,
    variants: [
      { id: 'v3-1', name: '6 Mins', durationMinutes: 6, price: 250 },
      { id: 'v3-2', name: '12 Mins', durationMinutes: 12, price: 450 },
    ],
    icon: 'car-sport-outline',
    minAge: '4+ yrs',
    duration: '6 Mins',
    capacity: 10,
    isActive: true,
    color: '#4D96FF',
  },
  {
    id: 'PL-R4',
    name: 'Sultan Jungle Safari Train',
    category: 'jhoola',
    price: 180,
    variants: [
      { id: 'v4-1', name: '8 Mins', durationMinutes: 8, price: 180 },
      { id: 'v4-2', name: '15 Mins', durationMinutes: 15, price: 300 },
    ],
    icon: 'train-outline',
    minAge: 'All Ages',
    duration: '8 Mins',
    capacity: 20,
    isActive: true,
    color: '#6BCB77',
  },
  {
    id: 'PL-R5',
    name: 'Flying Chair Swings',
    category: 'jhoola',
    price: 220,
    variants: [
      { id: 'v5-1', name: '5 Mins', durationMinutes: 5, price: 220 },
      { id: 'v5-2', name: '10 Mins', durationMinutes: 10, price: 380 },
    ],
    icon: 'planet-outline',
    minAge: '6+ yrs',
    duration: '5 Mins',
    capacity: 14,
    isActive: true,
    color: '#FFD93D',
  },
  {
    id: 'PL-R6',
    name: 'Toddler Soft Play Kingdom',
    category: 'softplay',
    price: 350,
    variants: [
      { id: 'v6-1', name: '30 Mins', durationMinutes: 30, price: 350 },
      { id: 'v6-2', name: '60 Mins (1 Hour)', durationMinutes: 60, price: 600 },
      { id: 'v6-3', name: 'Unlimited Day', durationMinutes: 300, price: 1000 },
    ],
    icon: 'happy-outline',
    minAge: '1-6 yrs',
    duration: '30 Mins',
    capacity: 25,
    isActive: true,
    color: '#FF9F45',
  },
  {
    id: 'PL-R7',
    name: '9D Virtual Reality Cinema',
    category: 'vr',
    price: 350,
    variants: [
      { id: 'v7-1', name: '1 Ride (10 Mins)', durationMinutes: 10, price: 350 },
      { id: 'v7-2', name: '2 Rides (20 Mins)', durationMinutes: 20, price: 600 },
    ],
    icon: 'glasses-outline',
    minAge: '7+ yrs',
    duration: '10 Mins',
    capacity: 6,
    isActive: true,
    color: '#9B51E0',
  },
  {
    id: 'PL-R8',
    name: 'Arcade 10x Token Pack',
    category: 'arcade',
    price: 400,
    variants: [
      { id: 'v8-1', name: '10 Tokens', price: 400 },
      { id: 'v8-2', name: '25 Tokens', price: 900 },
      { id: 'v8-3', name: '50 Tokens', price: 1600 },
    ],
    icon: 'game-controller-outline',
    minAge: 'All Ages',
    duration: 'Tokens',
    capacity: 50,
    isActive: true,
    color: '#00C9A7',
  },
  {
    id: 'PL-R9',
    name: 'Sultan All-Access Super Pass',
    category: 'pass',
    price: 999,
    variants: [
      { id: 'v9-1', name: '2 Hours Pass', durationMinutes: 120, price: 999 },
      { id: 'v9-2', name: 'Full Day Unlimited', durationMinutes: 480, price: 1600 },
    ],
    icon: 'ribbon-outline',
    minAge: 'All Kids',
    duration: 'All Jhoolay',
    capacity: 99,
    isActive: true,
    color: '#E0A96D',
  },
  {
    id: 'PL-R10',
    name: 'Royal Family 4-Kid Combo',
    category: 'pass',
    price: 3200,
    variants: [
      { id: 'v10-1', name: '2 Hours (4 Kids)', durationMinutes: 120, price: 3200 },
      { id: 'v10-2', name: 'Full Day (4 Kids)', durationMinutes: 480, price: 5500 },
    ],
    icon: 'gift-outline',
    minAge: 'Family',
    duration: '4 Kids Combo',
    capacity: 99,
    isActive: true,
    color: '#D5A943',
  },
];

export const INITIAL_CUSTOMERS: PlaylandCustomer[] = [];

const LEGACY_PLAYLAND_DUMMY_CUST_IDS = new Set(['cust-1', 'cust-2']);
const LEGACY_PLAYLAND_DUMMY_TICKET_IDS = new Set(['pltk-1792239314139-572']);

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
      deletedRideIds: [],
      cart: [],
      tickets: [],
      customers: INITIAL_CUSTOMERS,
      activeFilter: 'all',
      searchQuery: '',
      dummyPurgeVersion: 1,
      lastSyncedAt: 0,

      setFilter: (category) => set({ activeFilter: category }),
      setSearchQuery: (query) => set({ searchQuery: query }),

      addToCart: (ride, selectedVariant, quantity = 1) => {
        set((state) => {
          const variant = selectedVariant || (ride.variants && ride.variants.length > 0
            ? ride.variants[0]
            : { id: 'default', name: ride.duration || 'Standard', price: ride.price });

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
        set((state) => {
          return {
            cart: state.cart
              .map((c) => {
                if (c.cartItemId === cartItemId) {
                  const newQty = c.qty + delta;
                  return newQty > 0 ? { ...c, qty: newQty } : null;
                }
                return c;
              })
              .filter(Boolean) as PlaylandCartItem[],
          };
        });
      },

      clearCart: () => set({ cart: [] }),

      addOrUpdateCustomer: ({ childName, parentName, parentPhone }) => {
        if (!parentPhone && !childName) return;
        set((state) => {
          const existing = state.customers.find(
            (c) => (parentPhone && c.parentPhone === parentPhone) || (childName && c.childName.toLowerCase() === childName.toLowerCase())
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
            childName: childName || 'Guest Child',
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
        roundOff = 0,
        paymentMethod,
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
        const ticketNum = Math.floor(100000 + Math.random() * 900000);
        const ticketId = buildUniquePlaylandId('PL');
        const ticketCode = `SLT-PL-${ticketNum}`;
        const isRef = paymentMethod === 'reference' && Boolean(referenceHeadId || referenceHeadName);

        const newTicket: PlaylandTicket = {
          id: ticketId,
          ticketCode,
          childName: childName?.trim() || 'Young Sultan Guest',
          parentName: parentName?.trim() || '',
          parentPhone: parentPhone?.trim() || 'N/A',
          childAge: childAge?.trim() || undefined,
          wristbandColor,
          notes: notes?.trim() || undefined,
          items: [...state.cart],
          subTotal,
          roundOff: safeRoundOff !== 0 ? safeRoundOff : undefined,
          totalAmount: total,
          paymentMethod,
          ...(isRef
            ? {
                referenceHeadId,
                referenceHeadName: referenceHeadName || 'Reference Account',
                referencePaymentStatus: 'pending' as const,
                referenceNote: referenceNote?.trim() || undefined,
              }
            : {}),
          issuedAt: now,
          updatedAt: now,
          issuedBy: issuedBy || 'Playland Cashier',
          status: 'active',
          redeemedRidesCount: 0,
        };

        // Auto save to customer CRM if phone or child name is given
        if (parentPhone && parentPhone !== 'N/A') {
          get().addOrUpdateCustomer({
            childName: childName?.trim() || 'Guest Child',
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

      refundTicket: (ticketId) => {
        const now = Date.now();
        set((state) => ({
          tickets: state.tickets.map((t) =>
            t.id === ticketId ? { ...t, status: 'refunded', updatedAt: now } : t
          ),
        }));
        get().pushToServer().catch(() => { });
      },

      markPlaylandReferencePaid: (ticketId, opts) => {
        let updated: PlaylandTicket | null = null;
        const now = Date.now();
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
            updated = {
              ...t,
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
        const now = Date.now();
        set((state) => {
          const next = state.tickets.map((t) => {
            if (t.id !== ticketId) return t;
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
          return { success: false, message: `Ticket ${ticket.ticketCode} already fully redeemed.` };
        }

        if (ticket.status === 'expired' || ticket.status === 'refunded') {
          return { success: false, message: `Ticket ${ticket.ticketCode} is ${ticket.status}.` };
        }

        const now = Date.now();
        const newRedeemed = (ticket.redeemedRidesCount || 0) + 1;
        const totalRidesCount = ticket.items.reduce((s, i) => s + i.qty, 0);
        const isFullyUsed = newRedeemed >= totalRidesCount;

        set({
          tickets: state.tickets.map((t) =>
            t.id === ticket.id
              ? {
                  ...t,
                  redeemedRidesCount: newRedeemed,
                  status: isFullyUsed ? 'used' : 'active',
                  updatedAt: now,
                }
              : t
          ),
        });

        get().pushToServer().catch(() => { });
        return {
          success: true,
          message: `Punched! Valid for ${ticket.childName} (${newRedeemed}/${totalRidesCount} rides used).`,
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
          variants: rideData.variants && rideData.variants.length > 0
            ? rideData.variants
            : [{ id: `v-${newId}-1`, name: rideData.duration || 'Standard', price: rideData.price }],
        };
        set((state) => ({
          rides: [newRide, ...state.rides],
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

          set((state) => {
            const delRideSet = new Set<string>([
              ...(state.deletedRideIds || []),
              ...(Array.isArray(data.deletedPlaylandRideIds) ? data.deletedPlaylandRideIds : []),
            ]);

            // Merge rides by id + updatedAt (preserving variants safely)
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
                        : [{ id: `v-${rem.id}-1`, name: rem.duration || 'Standard', price: Number(rem.price || 200) }],
                };
                if (!prev || Number(remNorm.updatedAt || 0) >= Number(prev.updatedAt || 0)) {
                  rideMap.set(rem.id, remNorm);
                }
              }
            }

            // Merge tickets by id + updatedAt (never lose local tickets or newer refund/redeem status)
            const ticketMap = new Map<string, PlaylandTicket>();
            for (const t of state.tickets || []) {
              if (t && t.id) ticketMap.set(t.id, t);
            }
            if (Array.isArray(data.playlandTickets)) {
              for (const rem of data.playlandTickets) {
                if (!rem || !rem.id) continue;
                const prev = ticketMap.get(rem.id);
                const prevTs = Number(prev?.updatedAt || prev?.issuedAt || 0);
                const remTs = Number(rem.updatedAt || rem.issuedAt || 0);
                if (!prev || remTs >= prevTs) {
                  ticketMap.set(rem.id, rem);
                }
              }
            }

            // Merge customers by phone / id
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
              rides: Array.from(rideMap.values()),
              deletedRideIds: Array.from(delRideSet).slice(-200),
              tickets: Array.from(ticketMap.values()).sort((a, b) => Number(b.issuedAt || 0) - Number(a.issuedAt || 0)),
              customers: Array.from(custMap.values()).sort((a, b) => Number(b.lastVisited || 0) - Number(a.lastVisited || 0)),
              lastSyncedAt: Date.now(),
            };
          });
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
              deletedPlaylandRideIds: st.deletedRideIds || [],
              playlandTickets: (st.tickets || []).slice(0, 500),
              playlandCustomers: (st.customers || []).slice(0, 500),
            }),
          });
          if (!res.ok) return false;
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
        if (state && (state.dummyPurgeVersion || 0) < 1) {
          state.customers = (state.customers || []).filter(
            (c) => c && !LEGACY_PLAYLAND_DUMMY_CUST_IDS.has(c.id)
          );
          state.tickets = (state.tickets || []).filter(
            (t) => t && !LEGACY_PLAYLAND_DUMMY_TICKET_IDS.has(t.id)
          );
          state.dummyPurgeVersion = 1;
        }
        if (state && Array.isArray(state.rides)) {
          state.rides = state.rides.map((r) => {
            if (!r.variants || r.variants.length === 0) {
              const matchedInitial = INITIAL_RIDES.find((init) => init.id === r.id);
              if (matchedInitial) {
                return { ...r, variants: matchedInitial.variants };
              }
              return {
                ...r,
                variants: [
                  { id: `v-${r.id}-1`, name: r.duration || 'Standard', price: r.price || 200 },
                ],
              };
            }
            return r;
          });
        }
      },
    }
  )
);
