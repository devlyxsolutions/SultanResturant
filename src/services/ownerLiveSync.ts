import AsyncStorage from '@react-native-async-storage/async-storage';
import { doc, getDoc, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { AppState, type NativeEventSubscription } from 'react-native';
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

export interface OwnerRecentBillItem {
  name: string;
  qty: number;
  price: number;
}

export interface OwnerRunningTable {
  name: string;
  floor: string;
  status: string;
  server: string;
  billTotal: number;
  extraCharge?: number;
  occupiedSince: number;
  itemsCount?: number;
  items?: OwnerRecentBillItem[];
}

export interface OwnerRecentBill {
  id: string;
  dailyInvoiceNumber: string;
  tableName: string;
  orderType: string;
  cashier: string;
  server: string;
  subTotal?: number;
  total: number;
  discount: number;
  extraCharge?: number;
  paymentMethod: string;
  timeSettled: number;
  itemsCount: number;
  items?: OwnerRecentBillItem[];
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
    items: OwnerRunningTable[];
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
export type OwnerConnectionMode = 'lan' | 'cloud' | 'offline';

const OWNER_CACHE_KEY = '@sultan_owner_live_cache_v1';
const DEFAULT_RESTAURANT_LAN_BASE = 'http://192.168.1.10:5050';
const FIRESTORE_OWNER_LIVE_REST_URL = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/sultan_restaurant/owner_live?key=${firebaseConfig.apiKey}`;

let currentSummary: OwnerLiveSummary | null = null;
let currentStatus: OwnerSyncStatus = 'syncing';
let currentConnectionMode: OwnerConnectionMode = 'offline';
let lastSyncedAtMs = 0;
let lastErrorMsg: string | null = null;
let isQuotaExceeded = false;
let unsubFirestore: Unsubscribe | null = null;
let lanPollTimer: ReturnType<typeof setInterval> | null = null;
let lanRecheckTimer: ReturnType<typeof setInterval> | null = null;
let appStateSub: NativeEventSubscription | null = null;
let consecutiveLanFailures = 0;
let started = false;

function isFirestoreQuotaError(err: any, httpStatus?: number): boolean {
  if (httpStatus === 429) return true;
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    code.includes('quota') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('429')
  );
}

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

function acceptSummary(summary: OwnerLiveSummary, source: 'lan' | 'cloud' = 'cloud') {
  if (!summary || typeof summary !== 'object') return;
  // Allow LAN to always update cleanly; for Cloud ignore strictly older snapshots
  if (
    source === 'cloud' &&
    currentSummary &&
    Number(summary.updatedAt || 0) < Number(currentSummary.updatedAt || 0)
  ) {
    return;
  }
  currentSummary = summary;
  currentStatus = 'live';
  currentConnectionMode = source;
  lastSyncedAtMs = Date.now();
  lastErrorMsg = null;
  isQuotaExceeded = false;
  emitChange();
  AsyncStorage.setItem(OWNER_CACHE_KEY, JSON.stringify(summary)).catch(() => { });
}

function getCandidateLanBases(): string[] {
  const candidates: string[] = [];
  try {
    const active = String(getActiveServerHttpUrl() || '').trim().replace(/\/+$/, '');
    if (active && /^https?:\/\/(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|localhost|127\.0\.0\.1)/i.test(active)) {
      candidates.push(active);
    }
  } catch { }
  if (!candidates.includes(DEFAULT_RESTAURANT_LAN_BASE)) {
    candidates.push(DEFAULT_RESTAURANT_LAN_BASE);
  }
  return candidates;
}

function detachCloudFirestoreListener(): void {
  if (unsubFirestore) {
    try {
      unsubFirestore();
    } catch { }
    unsubFirestore = null;
  }
}

function ensureCloudFirestoreListener(): void {
  if (currentConnectionMode === 'lan') return; // Zero Firebase reads while Inside Restaurant!
  const db = getFirestoreDb();
  if (!db || unsubFirestore) return;
  try {
    unsubFirestore = onSnapshot(
      doc(db, 'sultan_restaurant', 'owner_live'),
      (docSnap) => {
        if (currentConnectionMode === 'lan') return;
        if (!docSnap.exists()) return;
        // CRITICAL: Never let stale Firestore SDK local cache mask an active HTTP 429 quota state!
        if (docSnap.metadata?.fromCache) return;
        const data = docSnap.data();
        if (data?.summary) {
          acceptSummary(data.summary as OwnerLiveSummary, 'cloud');
        }
      },
      (err) => {
        if (currentConnectionMode === 'lan') return;
        if (isFirestoreQuotaError(err)) isQuotaExceeded = true;
        lastErrorMsg = err?.message || 'Realtime listener reconnecting';
        emitChange();
      }
    );
  } catch { }
}

function stopLanPolling(): void {
  if (lanPollTimer) {
    clearInterval(lanPollTimer);
    lanPollTimer = null;
  }
}

function startLanPolling(): void {
  if (lanPollTimer) return;
  lanPollTimer = setInterval(() => {
    void (async () => {
      const ok = await tryFetchFromRestaurantLan(1200);
      if (ok) {
        consecutiveLanFailures = 0;
        return;
      }
      consecutiveLanFailures += 1;
      // Owner stepped outside restaurant Wi-Fi -> seamlessly switch to Cloud Firestore!
      if (consecutiveLanFailures >= 2) {
        stopLanPolling();
        currentConnectionMode = 'cloud';
        emitChange();
        ensureCloudFirestoreListener();
        void refreshFromCloudOnly();
      }
    })();
  }, 10000);
}

/**
 * Ultra-fast restaurant LAN probe (800ms timeout).
 * If Owner's phone is connected to restaurant Wi-Fi, fetches directly from Master Server
 * (zero Firebase reads, works even during Cloud quota maintenance!).
 */
async function tryFetchFromRestaurantLan(timeoutMs = 800): Promise<boolean> {
  const bases = getCandidateLanBases();
  for (const base of bases) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      const res = await fetch(`${base}/api/owner/live-summary?t=${Date.now()}`, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (res.ok) {
        const json = await res.json();
        if (json && json.todayMetrics) {
          consecutiveLanFailures = 0;
          detachCloudFirestoreListener(); // Pause Cloud listener -> 0 Firestore reads inside restaurant!
          acceptSummary(json as OwnerLiveSummary, 'lan');
          startLanPolling();
          return true;
        }
      }
    } catch { }
  }
  return false;
}

async function refreshFromCloudOnly(): Promise<boolean> {
  if (isFirebaseConfigured) {
    // 1. Direct Firestore REST check FIRST (never fooled by Firestore SDK local cache — detects HTTP 429 with 100% accuracy!)
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
      const res = await fetch(FIRESTORE_OWNER_LIVE_REST_URL, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (res.status === 429) {
        isQuotaExceeded = true;
        currentConnectionMode = 'cloud';
        lastErrorMsg = 'Backend update in progress';
        emitChange();
        return false;
      }
      if (res.ok) {
        const json = await res.json();
        const decoded = json?.fields?.summary ? decodeFirestoreRestValue(json.fields.summary) : null;
        if (decoded) {
          acceptSummary(decoded as OwnerLiveSummary, 'cloud');
          return true;
        }
      }
    } catch (e: any) {
      if (isFirestoreQuotaError(e)) {
        isQuotaExceeded = true;
        currentConnectionMode = 'cloud';
        lastErrorMsg = 'Backend update in progress';
        emitChange();
        return false;
      }
      lastErrorMsg = e?.message || 'Network offline';
    }

    // 2. Fallback to Firestore SDK only if REST did not return 429
    const db = getFirestoreDb();
    if (db) {
      try {
        const snap = await getDoc(doc(db, 'sultan_restaurant', 'owner_live'));
        if (snap.exists() && !snap.metadata?.fromCache) {
          const data = snap.data();
          if (data?.summary) {
            acceptSummary(data.summary as OwnerLiveSummary, 'cloud');
            return true;
          }
        }
      } catch (e: any) {
        if (isFirestoreQuotaError(e)) {
          isQuotaExceeded = true;
          currentConnectionMode = 'cloud';
        }
        lastErrorMsg = e?.message || 'Cloud read error';
      }
    }
  }

  if (!currentSummary) {
    currentStatus = 'offline';
    if (!isQuotaExceeded) currentConnectionMode = 'offline';
  }
  emitChange();
  return false;
}

export async function refreshOwnerLiveNow(): Promise<boolean> {
  currentStatus = currentSummary ? currentStatus : 'syncing';
  emitChange();

  // 1. Inside Restaurant check first (800ms fast LAN probe -> 0 Firebase reads!)
  const lanOk = await tryFetchFromRestaurantLan(800);
  if (lanOk) return true;

  // 2. Outside Restaurant -> automatically switch to Cloud Firestore
  stopLanPolling();
  ensureCloudFirestoreListener();
  return refreshFromCloudOnly();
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

  // Smart LAN-first bootstrap -> automatically falls back to Cloud Firestore if outside restaurant
  void refreshOwnerLiveNow();

  // Periodic 30s LAN re-check when outside restaurant (auto-switches to Inside Restaurant on arrival!)
  if (!lanRecheckTimer) {
    lanRecheckTimer = setInterval(() => {
      if (currentConnectionMode !== 'lan') {
        void tryFetchFromRestaurantLan(800);
      }
    }, 30000);
  }

  // Re-probe LAN/Cloud immediately whenever Owner brings app back to foreground
  if (!appStateSub && typeof AppState?.addEventListener === 'function') {
    appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void refreshOwnerLiveNow();
      }
    });
  }
}

export function stopOwnerLiveSync(): void {
  started = false;
  detachCloudFirestoreListener();
  stopLanPolling();
  if (lanRecheckTimer) {
    clearInterval(lanRecheckTimer);
    lanRecheckTimer = null;
  }
  if (appStateSub) {
    try {
      appStateSub.remove();
    } catch { }
    appStateSub = null;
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
    connectionMode: currentConnectionMode,
    lastSyncedAt: lastSyncedAtMs,
    error: lastErrorMsg,
    quotaExceeded: isQuotaExceeded,
    refreshNow: refreshOwnerLiveNow,
  };
}
