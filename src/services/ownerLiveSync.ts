import AsyncStorage from '@react-native-async-storage/async-storage';
import { doc, getDoc, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { firebaseConfig, getFirestoreDb, isFirebaseConfigured } from './firebase';
import type { OwnerLiveAuthDescriptor } from '../utils/ownerAccountGuard';
import { getActiveServerHttpUrl } from './syncService';

export interface OwnerDrawerRow {
  name: string;
  status: string;
  openingFloat: number;
  cashSales: number;
  cardSales: number;
  onlineSales: number;
  referenceSales: number;
  totalSales: number;
  ordersCount: number;
}

export interface OwnerPeriodStats {
  grossSales: number;
  netSales: number;
  discounts: number;
  cashSales: number;
  cardSales: number;
  onlineSales: number;
  referenceSales: number;
  dineInSales: number;
  dineInOrders: number;
  takeawaySales: number;
  takeawayOrders: number;
  deliverySales: number;
  deliveryOrders: number;
  ordersCount: number;
  expensesTotal: number;
  expensesCash?: number;
  playlandRevenue: number;
  playlandCount: number;
  netOperatingProfit: number;
}

export interface OwnerShiftRow {
  id: string;
  dateKey?: string;
  shiftType: string;
  status: string;
  openedAt: number;
  closedAt: number | null;
  cashierName: string;
  openingFloat: number;
  grossSales?: number;
  discounts?: number;
  totalSales: number;
  cashSales: number;
  cardSales: number;
  onlineSales: number;
  referenceSales: number;
  dineInSales?: number;
  dineInOrders?: number;
  takeawaySales?: number;
  takeawayOrders?: number;
  deliverySales?: number;
  deliveryOrders?: number;
  floorBreakdown?: Array<{ floor: string; orders: number; revenue: number }>;
  playlandRevenue?: number;
  playlandCount?: number;
  cashExpenses: number;
  totalExpenses: number;
  expectedCash: number;
  countedCash: number | null;
  ordersCount: number;
}

export interface OwnerRecentBill {
  id: string;
  dailyInvoiceNumber: string;
  tableName: string;
  orderType: string;
  cashier: string;
  server: string;
  total: number;
  discount: number;
  paymentMethod: string;
  timeSettled: number;
  itemsCount: number;
  hasFraudFlag?: boolean;
}

export interface OwnerRecentExpense {
  id: string;
  category: string;
  amount: number;
  method: string;
  note: string;
  paidBy: string;
  at: number;
}

export interface OwnerLiveSummary {
  updatedAt: number;
  serverTime: number;
  webVersion: number;
  ownerAuth?: OwnerLiveAuthDescriptor;
  printers: {
    kitchenOnline: boolean;
    juiceOnline: boolean;
  };
  activeShift: {
    id: string;
    shiftType: string;
    openedAt: number;
    cashierName: string;
    openingFloat: number;
    cashSales: number;
    cardSales: number;
    onlineSales: number;
    referenceSales: number;
    totalSales: number;
    discounts: number;
    ordersCount: number;
    cashExpenses: number;
    totalExpenses: number;
    expectedCash: number;
    drawers: OwnerDrawerRow[];
  } | null;
  runningTables: {
    count: number;
    pendingTotal: number;
    items: Array<{
      name: string;
      floor: string;
      status: string;
      server: string;
      billTotal: number;
      occupiedSince: number;
    }>;
  };
  todayMetrics: OwnerPeriodStats;
  yesterdayMetrics: OwnerPeriodStats;
  monthToDate: OwnerPeriodStats;
  accountsSummary: {
    foodRevenue: number;
    playlandRevenue: number;
    returnsTotal: number;
    opexTotal: number;
    accountsReceivableRef: number;
    staffAdvancesReceivable: number;
    supplierPayables: number;
    salaryPaymentsCount: number;
    netOperatingProfit: number;
  };
  dailyTrend7d: Array<{
    dateKey: string;
    label: string;
    revenue: number;
    opex: number;
    orders: number;
  }>;
  topItemsToday: Array<{
    name: string;
    qty: number;
    revenue: number;
  }>;
  recentBills: OwnerRecentBill[];
  recentExpenses: OwnerRecentExpense[];
  allShiftsSummary: OwnerShiftRow[];
  recentAlerts: Array<{
    id: string;
    type?: string;
    severity?: string;
    message?: string;
    cashier?: string;
    timestamp?: number;
  }>;
}

export type OwnerSyncStatus = 'live' | 'syncing' | 'offline';

const OWNER_CACHE_KEY = '@sultan_owner_live_cache_v1';
const FIRESTORE_OWNER_LIVE_REST_URL = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/sultan_restaurant/owner_live?key=${firebaseConfig.apiKey}`;

let currentSummary: OwnerLiveSummary | null = null;
let currentStatus: OwnerSyncStatus = 'syncing';
let lastSyncedAtMs = 0;
let lastErrorMsg: string | null = null;
let unsubFirestore: Unsubscribe | null = null;
let started = false;

const listeners = new Set<() => void>();
function emitChange() {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch { }
  });
}

function decodeFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue.fields || {};
    for (const k of Object.keys(fields)) out[k] = decodeFirestoreRestValue(fields[k]);
    return out;
  }
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map(decodeFirestoreRestValue);
  }
  return val;
}

function acceptSummary(summary: OwnerLiveSummary) {
  if (!summary || typeof summary !== 'object') return;
  if (currentSummary && Number(summary.updatedAt || 0) < Number(currentSummary.updatedAt || 0)) {
    return;
  }
  currentSummary = summary;
  currentStatus = 'live';
  lastSyncedAtMs = Date.now();
  lastErrorMsg = null;
  emitChange();
  AsyncStorage.setItem(OWNER_CACHE_KEY, JSON.stringify(summary)).catch(() => { });
}

export async function refreshOwnerLiveNow(): Promise<boolean> {
  currentStatus = currentSummary ? currentStatus : 'syncing';
  emitChange();

  // 1. Try Firestore SDK direct read (~6 KB doc)
  if (isFirebaseConfigured) {
    const db = getFirestoreDb();
    if (db) {
      try {
        const snap = await getDoc(doc(db, 'sultan_restaurant', 'owner_live'));
        if (snap.exists()) {
          const data = snap.data();
          if (data?.summary) {
            acceptSummary(data.summary as OwnerLiveSummary);
            return true;
          }
        }
      } catch (e: any) {
        lastErrorMsg = e?.message || 'Cloud read error';
      }
    }

    // 2. Firestore REST API direct fallback (works even if WebChannel blocked on mobile carrier)
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
      const res = await fetch(FIRESTORE_OWNER_LIVE_REST_URL, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (res.ok) {
        const json = await res.json();
        const decoded = json?.fields?.summary ? decodeFirestoreRestValue(json.fields.summary) : null;
        if (decoded) {
          acceptSummary(decoded as OwnerLiveSummary);
          return true;
        }
      }
    } catch (e: any) {
      lastErrorMsg = e?.message || 'Network offline';
    }
  }

  if (!currentSummary) {
    currentStatus = 'offline';
  }
  emitChange();
  return false;
}

/**
 * Fetches the latest dedicated Owner App auth descriptor (`ownerAuth`) from:
 * 1) Cloud Firestore (`sultan_restaurant/owner_live`) SDK or REST (~6 KB),
 * 2) Local Restaurant LAN server (`/api/owner/live-summary`), if on same Wi-Fi,
 * 3) AsyncStorage cache (`@sultan_owner_live_cache_v1`) as offline fallback.
 */
export async function fetchLatestOwnerAuthDescriptor(): Promise<OwnerLiveAuthDescriptor | null> {
  // 1. Refresh from Firestore Cloud (SDK + REST)
  await refreshOwnerLiveNow();
  if (currentSummary?.ownerAuth) {
    return currentSummary.ownerAuth;
  }

  // 2. LAN Server fallback (if Owner phone happens to be on restaurant Wi-Fi with no internet)
  const baseUrl = getActiveServerHttpUrl();
  if (baseUrl) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
      const res = await fetch(`${baseUrl}/api/owner/live-summary`, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (res.ok) {
        const json = await res.json();
        if (json && json.ownerAuth) {
          acceptSummary(json as OwnerLiveSummary);
          return json.ownerAuth as OwnerLiveAuthDescriptor;
        }
      }
    } catch { }
  }

  // 3. Cached offline summary
  try {
    const raw = await AsyncStorage.getItem(OWNER_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as OwnerLiveSummary | null;
      if (parsed?.ownerAuth) {
        if (!currentSummary) currentSummary = parsed;
        return parsed.ownerAuth;
      }
    }
  } catch { }

  return null;
}

export async function initOwnerLiveSync(): Promise<void> {
  if (started) return;
  started = true;

  // Warm start from AsyncStorage cache in < 30ms
  try {
    const raw = await AsyncStorage.getItem(OWNER_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !currentSummary) {
        currentSummary = parsed;
        emitChange();
      }
    }
  } catch { }

  // Immediate REST + SDK fetch
  void refreshOwnerLiveNow();

  // Real-time Cloud Firestore streaming WebSocket listener (~6 KB doc)
  const db = getFirestoreDb();
  if (db && !unsubFirestore) {
    try {
      unsubFirestore = onSnapshot(
        doc(db, 'sultan_restaurant', 'owner_live'),
        (docSnap) => {
          if (!docSnap.exists()) return;
          const data = docSnap.data();
          if (data?.summary) {
            acceptSummary(data.summary as OwnerLiveSummary);
          }
        },
        (err) => {
          lastErrorMsg = err?.message || 'Realtime listener reconnecting';
          emitChange();
        }
      );
    } catch { }
  }
}

export function stopOwnerLiveSync(): void {
  started = false;
  if (unsubFirestore) {
    try {
      unsubFirestore();
    } catch { }
    unsubFirestore = null;
  }
}

export function useOwnerLiveSync() {
  const [, setTick] = useState(0);

  useEffect(() => {
    const cb = () => setTick((t) => t + 1);
    listeners.add(cb);
    void initOwnerLiveSync();

    // Update "Xs ago" display ticker smoothly
    const secInterval = setInterval(() => setTick((t) => t + 1), 5000);
    return () => {
      listeners.delete(cb);
      clearInterval(secInterval);
    };
  }, []);

  return {
    summary: currentSummary,
    status: currentStatus,
    lastSyncedAt: lastSyncedAtMs,
    error: lastErrorMsg,
    refreshNow: refreshOwnerLiveNow,
  };
}
