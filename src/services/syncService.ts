import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { onValue, ref, set } from 'firebase/database';
import { collection, doc, getDoc, getDocs, onSnapshot, setDoc, Unsubscribe } from 'firebase/firestore';
import { Platform } from 'react-native';
import { IS_MASTER_ADMIN_APP, IS_OWNER_APP } from '../constants/appEdition';
import { initOwnerLiveSync } from './ownerLiveSync';
import { getKitchenSyncState, useKitchenStore } from '../store/kitchenStore';
import { getOpsSyncState, useOpsStore } from '../store/opsStore';
import { useRestaurantStore } from '../store/restaurantStore';
import { useRoleStore } from '../store/roleStore';
import { useSettingsStore } from '../store/settingsStore';
import { useShiftStore } from '../store/shiftStore';
import { usePlaylandStore } from '../store/playlandStore';
import { useCloudSummaryStore } from '../store/cloudSummaryStore';
import { useAuthStore } from '../store/authStore';
import {
  fetchPublicMenuFromCloud,
  isCustomerPortalRoute,
  isPublicCloudHost,
  isPublicCloudHostname,
  publishPublicMenuToCloud,
  startCloudOrdersListener,
} from './cloudMenuBridge';
import { FIREBASE_REST_BASE_URL, getFirebaseDb, getFirestoreDb, isFirebaseConfigured } from './firebase';

export type SyncStatus = 'connected' | 'connecting' | 'offline';

const kotDeliveryListeners = new Set<(ticketId: string, kotDelivery: any) => void>();

export function subscribeKotDeliveryUpdate(
  listener: (ticketId: string, kotDelivery: any) => void
): () => void {
  kotDeliveryListeners.add(listener);
  return () => {
    kotDeliveryListeners.delete(listener);
  };
}

function notifyKotDeliveryListeners(ticketId: string, kotDelivery: any) {
  if (!ticketId || !kotDelivery) return;
  kotDeliveryListeners.forEach((fn) => {
    try {
      fn(ticketId, kotDelivery);
    } catch { }
  });
}

// Order Taker Android/iOS tablets communicate 100% EXCLUSIVELY with the local LAN Master Server
// (ZERO Firebase/Firestore/RTDB reads, writes, listeners, or internet polling — eliminates tablet hangs!).
// Dedicated Master Admin Cloud APK (IS_MASTER_ADMIN_APP) keeps full Cloud Firebase + LAN bidirectional sync so Owner can manage from anywhere!
const IS_NATIVE_LOCAL_ONLY = Platform.OS !== 'web' && !IS_MASTER_ADMIN_APP;

// Any browser opened on local restaurant LAN (192.168.x.x / localhost / 10.x / 172.16-31.x)
// communicates 100% EXCLUSIVELY with the Local Master Server (ZERO direct Firebase reads/writes!).
// Only the Master Server (server.js), Master Admin Cloud APK, and public Cloud/Netlify portals talk to Firebase.
function isLanWebTerminal(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location) return false;
  if (IS_MASTER_ADMIN_APP) return false;
  const host = (window.location.hostname || '').toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
    host.endsWith('.local')
  );
}

const IS_CLOUD_FIREBASE_DISABLED = IS_NATIVE_LOCAL_ONLY || isLanWebTerminal();

function isNativeWaiterSession(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useAuthStore } = require('../store/authStore');
    const role = String(useAuthStore?.getState?.()?.user?.role || '').toLowerCase();
    // Apply ultra-light ~25KB waiter sync payload on BOTH Native APKs AND Web Chrome Android Order Takers!
    return role === 'waiter' || role === 'order taker' || role === 'ordertaker';
  } catch {
    return false;
  }
}

export interface SyncInfo {
  status: SyncStatus;
  serverIp: string;
  serverPort: number;
  serverUrl?: string;
  isCloudDb?: boolean;
  lastSyncedAt: number | null;
  totalSyncedEvents: number;
  deviceId: string;
}

const SERVER_PORT = 5050;
const STORAGE_KEY_SERVER_IP = '@sultan_server_ip';
const STORAGE_KEY_DEVICE_ID = '@sultan_device_id';
let cachedDeviceId: string | null = null;

export function getStableDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      let tabId = '';
      try {
        tabId = window.sessionStorage?.getItem('@sultan_tab_id') || '';
        if (!tabId) {
          tabId = Math.random().toString(36).substring(2, 6);
          window.sessionStorage?.setItem('@sultan_tab_id', tabId);
        }
      } catch { }
      const stored = window.localStorage.getItem(STORAGE_KEY_DEVICE_ID);
      if (stored && stored.length > 5) {
        cachedDeviceId = tabId ? `${stored}_${tabId}` : stored;
        return cachedDeviceId;
      }
      const created = `dev_${Platform.OS}_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
      window.localStorage.setItem(STORAGE_KEY_DEVICE_ID, created);
      cachedDeviceId = tabId ? `${created}_${tabId}` : created;
      return cachedDeviceId;
    }
  } catch { }
  cachedDeviceId = `dev_${Platform.OS}_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
  return cachedDeviceId;
}

export function getDeviceFriendlyName(): string {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    let browser = 'Browser';
    if (ua.includes('Edg/')) browser = 'Edge';
    else if (ua.includes('Chrome/')) browser = 'Chrome';
    else if (ua.includes('Safari/') && !ua.includes('Chrome')) browser = 'Safari';
    else if (ua.includes('Firefox/')) browser = 'Firefox';

    let os = 'PC';
    if (ua.includes('Windows')) os = 'Windows';
    else if (ua.includes('Macintosh') || ua.includes('Mac OS')) os = 'Mac';
    else if (ua.includes('Android')) os = 'Android';
    else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';

    return `${browser} on ${os}`;
  }
  return `${Platform.OS.toUpperCase()} Terminal`;
}

export const DEVICE_ID = getStableDeviceId();

const FIREBASE_REST_URL = `${FIREBASE_REST_BASE_URL}/sultan_restaurant/live_state.json`;
const FIREBASE_REST_LAST_UPDATED_URL = `${FIREBASE_REST_BASE_URL}/sultan_restaurant/last_updated.json`;
let isRtdbAccessible = false;

let currentServerAddress = '192.168.1.10';
let syncStatus: SyncStatus = 'offline';
let isLanConnected = false;
let isCloudConnected = false;
let isDiscoveringLan = false;
let lanHttpPollTimer: ReturnType<typeof setInterval> | null = null;
let lastSyncedAt: number | null = null;
let totalSyncedEvents = 0;
let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let offlineGraceTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let debounceMutationTimer: ReturnType<typeof setTimeout> | null = null;
let firebasePollingTimer: ReturnType<typeof setInterval> | null = null;
let remoteUpdateUnlockTimer: ReturnType<typeof setTimeout> | null = null;
let activePutAbortController: AbortController | null = null;
let activeLanPostAbortController: AbortController | null = null;
let wsAckFallbackTimer: ReturnType<typeof setTimeout> | null = null;
let isPollingLanSync = false;
let currentBroadcastSeq: number = 0;
let lastLocalBroadcastTimestamp: number = 0;
let lastProcessedRemoteTimestamp: number = 0;
let serverClockOffsetMs: number = 0;

export function updateServerClockOffset(serverTime?: number) {
  if (typeof serverTime === 'number' && Number.isFinite(serverTime) && serverTime > 1700000000000) {
    serverClockOffsetMs = serverTime - Date.now();
  }
}

export function getSyncedNow(): number {
  return Date.now() + serverClockOffsetMs;
}
let lastProcessedPacketId: string = '';
const processedPacketIds = new Set<string>();
let sseConnection: any = null;
let firestoreUnsubscribe: Unsubscribe | null = null;
let cloudSummaryUnsubscribe: Unsubscribe | null = null;
let cloudArchivesFetchInFlight = false;
const shiftArchiveFetchInFlight = new Set<string>();

/**
 * On-demand full cloud archive loader (called ONLY when user clicks "Load All History" on Cloud Live).
 * Avoids downloading ~5.5 MB on every page load so Firebase Spark Free Quota stays well under limits!
 */
export async function loadAllCloudInvoiceArchives(): Promise<number> {
  const store = useCloudSummaryStore.getState();
  if (isLanConnected || store.archiveLoaded || cloudArchivesFetchInFlight) {
    return store.archivedInvoices.length;
  }
  const firestoreDb = getFirestoreDb();
  if (!firestoreDb) return 0;
  cloudArchivesFetchInFlight = true;
  store.setArchiveLoading(true);
  try {
    const snap = await getDocs(collection(firestoreDb, 'sultan_invoice_archives'));
    const byId = new Map<string, any>();
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      if (data && Array.isArray(data.invoices)) {
        for (const inv of data.invoices) {
          if (inv && inv.id && !byId.has(inv.id)) {
            byId.set(inv.id, inv);
          }
        }
      }
    });
    const merged = Array.from(byId.values()).sort(
      (a: any, b: any) =>
        Number(b?.timeSettled || b?.timePlaced || 0) - Number(a?.timeSettled || a?.timePlaced || 0)
    );
    useCloudSummaryStore.getState().setArchivedInvoices(merged);
    return merged.length;
  } catch (err) {
    useCloudSummaryStore.getState().setArchiveLoading(false);
    console.warn('[SyncService] Failed to load cloud invoice archives:', err);
    return 0;
  } finally {
    cloudArchivesFetchInFlight = false;
  }
}

/**
 * Smart 1-shift lazy loader (1–2 Firestore reads instead of 22!) when selecting an older closed shift online.
 */
export async function loadShiftCloudArchive(shiftId: string): Promise<number> {
  const cleanId = String(shiftId || '').replace(/[^A-Za-z0-9_-]/g, '_');
  if (!cleanId || isLanConnected) return 0;
  const store = useCloudSummaryStore.getState();
  if (store.archiveLoaded || store.loadedShiftIds.includes(cleanId) || shiftArchiveFetchInFlight.has(cleanId)) {
    return 0;
  }
  const firestoreDb = getFirestoreDb();
  if (!firestoreDb) return 0;
  shiftArchiveFetchInFlight.add(cleanId);
  store.setArchiveLoading(true);
  try {
    const collected: any[] = [];
    const singleSnap = await getDoc(doc(firestoreDb, 'sultan_invoice_archives', cleanId));
    if (singleSnap.exists()) {
      const data = singleSnap.data();
      if (data && Array.isArray(data.invoices)) collected.push(...data.invoices);
    } else {
      // Multi-part shift (> 220 bills, e.g. SH-20261209-13_P1, _P2)
      for (let p = 1; p <= 4; p++) {
        const partSnap = await getDoc(doc(firestoreDb, 'sultan_invoice_archives', `${cleanId}_P${p}`));
        if (!partSnap.exists()) break;
        const data = partSnap.data();
        if (data && Array.isArray(data.invoices)) collected.push(...data.invoices);
      }
    }
    useCloudSummaryStore.getState().mergeShiftArchiveInvoices(cleanId, collected);
    return collected.length;
  } catch (err) {
    useCloudSummaryStore.getState().setArchiveLoading(false);
    console.warn(`[SyncService] Failed to load shift archive ${cleanId}:`, err);
    return 0;
  } finally {
    shiftArchiveFetchInFlight.delete(cleanId);
  }
}
let isApplyingRemoteUpdate = false;
let hasReceivedInitialSync = false;
let hasHydratedRemoteOps = false;
let isInitialized = false;
let hasUnsyncedLocalChanges = false;
let currentWsUrl = '';
let unackedPacketId = '';
let pendingFlushTimer: ReturnType<typeof setInterval> | null = null;
let lastSentClientStateJson = '';
let lastSentClientStateAt = 0;

export function markApplyingRemoteUpdate(durationMs = 350) {
  isApplyingRemoteUpdate = true;
  if (debounceMutationTimer) {
    clearTimeout(debounceMutationTimer);
    debounceMutationTimer = null;
  }
  if (remoteUpdateUnlockTimer) {
    clearTimeout(remoteUpdateUnlockTimer);
  }
  remoteUpdateUnlockTimer = setTimeout(() => {
    isApplyingRemoteUpdate = false;
    remoteUpdateUnlockTimer = null;
  }, durationMs);
}

function rememberPacketId(packetId?: string) {
  if (!packetId) return;
  lastProcessedPacketId = packetId;
  processedPacketIds.add(packetId);
  if (processedPacketIds.size > 80) {
    const first = processedPacketIds.values().next().value;
    if (first) processedPacketIds.delete(first);
  }
}

function hasSeenPacket(packetId?: string): boolean {
  if (!packetId) return false;
  return packetId === lastProcessedPacketId || processedPacketIds.has(packetId);
}

function applyRemoteStateSafely(state: any, packetId?: string, timestamp?: number) {
  if (!state || typeof state !== 'object') return;
  rememberPacketId(packetId);
  const syncedNow = getSyncedNow();
  if (typeof timestamp === 'number' && timestamp > lastProcessedRemoteTimestamp) {
    lastProcessedRemoteTimestamp = Math.min(timestamp, syncedNow + 15000);
  } else if (!lastProcessedRemoteTimestamp) {
    lastProcessedRemoteTimestamp = syncedNow;
  }
  hasReceivedInitialSync = true;
  hasHydratedRemoteOps = true;
  isApplyingRemoteUpdate = true;
  if (debounceMutationTimer) {
    clearTimeout(debounceMutationTimer);
    debounceMutationTimer = null;
  }
  if (remoteUpdateUnlockTimer) {
    clearTimeout(remoteUpdateUnlockTimer);
  }

  applyRemoteState(state);

  lastSyncedAt = Date.now();
  totalSyncedEvents++;
  syncStatus = 'connected';
  notifyListeners();

  remoteUpdateUnlockTimer = setTimeout(() => {
    isApplyingRemoteUpdate = false;
    remoteUpdateUnlockTimer = null;
  }, 250);
}

function applyRemoteState(state: any) {
  if (!state || typeof state !== 'object') return;
  useRestaurantStore.getState().syncFromServer(state);
  useOpsStore.getState().syncFromServer(state);
  useKitchenStore.getState().syncFromServer(state);
  useRoleStore.getState().syncFromServer?.(state);
  useSettingsStore.getState().syncFromServer?.(state);
  if (state.shifts || state.activeShiftId !== undefined) {
    useShiftStore.getState().syncFromServer?.({
      shifts: state.shifts,
      activeShiftId: state.activeShiftId,
    });
  }
  if (
    Array.isArray(state.playlandTickets) ||
    Array.isArray(state.playlandRides) ||
    Array.isArray(state.playlandCustomers)
  ) {
    usePlaylandStore.getState().hydrateFromServerState?.(state);
  }
  if (state.cloudArchiveSummary && typeof state.cloudArchiveSummary === 'object') {
    useCloudSummaryStore.getState().setSummary(state.cloudArchiveSummary);
  }
}

// Listeners for UI state updates
const statusListeners = new Set<(info: SyncInfo) => void>();

export function parseServerEndpoints(input: string): { wsUrl: string; httpUrl: string; displayAddress: string } {
  const trimmed = (input || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { wsUrl: '', httpUrl: '', displayAddress: 'Not Configured' };
  }

  // Explicit WebSocket protocol
  if (trimmed.startsWith('wss://') || trimmed.startsWith('ws://')) {
    const wsUrl = trimmed;
    const httpUrl = trimmed.replace('wss://', 'https://').replace('ws://', 'http://');
    const displayAddress = trimmed.replace(/^wss?:\/\//, '');
    return { wsUrl, httpUrl, displayAddress };
  }

  // Explicit HTTP/HTTPS protocol
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    const httpUrl = trimmed;
    const wsUrl = trimmed.replace('https://', 'wss://').replace('http://', 'ws://');
    const displayAddress = trimmed.replace(/^https?:\/\//, '');
    return { wsUrl, httpUrl, displayAddress };
  }

  // Local IP or localhost
  const isLocalIp =
    trimmed.startsWith('192.168.') ||
    trimmed.startsWith('10.') ||
    trimmed.startsWith('127.0.0.1') ||
    trimmed.startsWith('localhost') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(trimmed);

  const hasPort = trimmed.includes(':');

  if (isLocalIp) {
    const hostWithPort = hasPort ? trimmed : `${trimmed}:${SERVER_PORT}`;
    return {
      wsUrl: `ws://${hostWithPort}`,
      httpUrl: `http://${hostWithPort}`,
      displayAddress: hostWithPort,
    };
  }

  // Cloud domain (e.g. onrender.com, glitch.me, etc.)
  return {
    wsUrl: `wss://${trimmed}`,
    httpUrl: `https://${trimmed}`,
    displayAddress: trimmed,
  };
}

function notifyListeners() {
  const { wsUrl, displayAddress } = parseServerEndpoints(currentServerAddress);
  const info: SyncInfo = {
    status: syncStatus,
    serverIp: currentServerAddress || '192.168.100.155',
    serverPort: SERVER_PORT,
    serverUrl: wsUrl || displayAddress || 'ws://192.168.100.155:5050',
    isCloudDb: isCloudConnected,
    lastSyncedAt,
    totalSyncedEvents,
    deviceId: DEVICE_ID,
  };
  statusListeners.forEach((fn) => {
    try {
      fn(info);
    } catch { }
  });
}

export function subscribeToSyncStatus(listener: (info: SyncInfo) => void) {
  statusListeners.add(listener);
  const { wsUrl, displayAddress } = parseServerEndpoints(currentServerAddress);
  listener({
    status: syncStatus,
    serverIp: currentServerAddress || '192.168.100.155',
    serverPort: SERVER_PORT,
    serverUrl: wsUrl || displayAddress || 'ws://192.168.100.155:5050',
    isCloudDb: isCloudConnected,
    lastSyncedAt,
    totalSyncedEvents,
    deviceId: DEVICE_ID,
  });
  return () => {
    statusListeners.delete(listener);
  };
}

/** Fetches health metadata from a candidate Sultan Hub endpoint */
async function fetchSultanHealth(
  httpUrl: string,
  timeoutMs = 950
): Promise<{ ok: boolean; instanceId?: string; lastUpdated?: number }> {
  if (!httpUrl) return { ok: false };
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const res = await fetch(`${httpUrl.replace(/\/+$/, '')}/health`, {
      method: 'GET',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) return { ok: false };
    const data = await res.json();
    const serverName = String(data?.server || '').toLowerCase();
    // Strictly require Sultan server identity — never sync with unrelated POS servers on the same machine
    if (!serverName || !serverName.includes('sultan')) {
      return { ok: false };
    }
    return {
      ok: Boolean(data && data.status === 'online'),
      instanceId: data?.instanceId ? String(data.instanceId) : undefined,
      lastUpdated: typeof data?.lastUpdated === 'number' ? data.lastUpdated : undefined,
    };
  } catch {
    return { ok: false };
  }
}

/** Verifies that a given HTTP base URL hosts Sultan Restaurant's Central POS Hub (and NOT another POS app on port 5050). */
async function verifySultanServer(httpUrl: string, timeoutMs = 950): Promise<boolean> {
  const h = await fetchSultanHealth(httpUrl, timeoutMs);
  return h.ok;
}

/** Probes a candidate LAN IP to check if Sultan Central POS Hub is running there */
async function probeLanIp(ip: string, timeoutMs = 900): Promise<boolean> {
  return verifySultanServer(`http://${ip}:${SERVER_PORT}`, timeoutMs);
}

/** Automatically discovers the Sultan POS Hub IP across common restaurant LAN subnets (192.168.0.x, 192.168.100.x, 192.168.1.x) */
export async function discoverLocalServerIp(): Promise<string | null> {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
    const h = window.location.hostname;
    if (h !== 'localhost' && h !== '127.0.0.1' && !isPublicCloudHostname(h)) {
      return h;
    }
  }
  if (isDiscoveringLan) return null;
  isDiscoveringLan = true;

  try {
    // 0. Check current address first so we don't flood sockets if already valid
    if (currentServerAddress && (await probeLanIp(currentServerAddress, 850))) {
      isLanConnected = true;
      return currentServerAddress;
    }

    // 1. High-priority known static & router DHCP IPs in small batches of 6 (prevents Android OkHttp queue timeout)
    const priorityIps = [
      '192.168.1.10',
      '192.168.0.148',
      '192.168.0.100',
      '192.168.0.101',
      '192.168.0.102',
      '192.168.100.155',
      '192.168.0.103',
      '192.168.0.104',
      '192.168.0.105',
      '192.168.0.106',
      '192.168.100.2',
      '192.168.100.4',
      '192.168.100.5',
      '192.168.100.6',
      '192.168.100.100',
      '192.168.100.101',
      '192.168.1.100',
      '192.168.1.2',
    ].filter(Boolean);

    const uniquePriority = Array.from(new Set(priorityIps));
    for (let i = 0; i < uniquePriority.length; i += 6) {
      const chunk = uniquePriority.slice(i, i + 6);
      const hits = await Promise.all(
        chunk.map(async (ip) => ((await probeLanIp(ip, 950)) ? ip : null))
      );
      const winner = hits.find(Boolean);
      if (winner) {
        currentServerAddress = winner;
        isLanConnected = true;
        try {
          await AsyncStorage.setItem(STORAGE_KEY_SERVER_IP, winner);
        } catch { }
        connectWebSocket();
        return winner;
      }
    }

    // 2. Scan across 192.168.0.x, 192.168.100.x, and 192.168.1.x in Android-safe batches of 8
    const subnets = ['192.168.0', '192.168.100', '192.168.1'];
    for (const subnet of subnets) {
      const candidates: string[] = [];
      for (let i = 100; i <= 160; i++) {
        candidates.push(`${subnet}.${i}`);
      }
      for (let i = 2; i <= 50; i++) {
        candidates.push(`${subnet}.${i}`);
      }
      const batchSize = 8;
      for (let b = 0; b < candidates.length; b += batchSize) {
        if (isLanConnected) return currentServerAddress;
        const batch = candidates.slice(b, b + batchSize);
        const results = await Promise.all(
          batch.map(async (ip) => ((await probeLanIp(ip, 850)) ? ip : null))
        );
        const found = results.find(Boolean);
        if (found) {
          currentServerAddress = found;
          isLanConnected = true;
          try {
            await AsyncStorage.setItem(STORAGE_KEY_SERVER_IP, found);
          } catch { }
          connectWebSocket();
          return found;
        }
      }
    }
  } catch { } finally {
    isDiscoveringLan = false;
  }
  return null;
}

/** Resolves default server host based on environment */
export async function resolveDefaultServerIp(): Promise<string> {
  // 1. If running in Web browser, always prefer the browser's current LAN IP host
  if (typeof window !== 'undefined' && window.location?.hostname) {
    const host = window.location.hostname;
    // Public cloud domains (sultanrestaurant.com.pk, netlify.app) have no local POS hub
    if (isPublicCloudHostname(host)) {
      return '';
    }
    if (host !== 'localhost' && host !== '127.0.0.1') {
      return host;
    }
    // If desktop app opened on 127.0.0.1/localhost of a secondary Cashier PC, prefer Basement Master Hub (192.168.1.10)
    // unless 127.0.0.1 is itself that exact server instance.
    try {
      const [localHealth, masterHealth] = await Promise.all([
        fetchSultanHealth(`http://127.0.0.1:${SERVER_PORT}`, 450),
        fetchSultanHealth(`http://192.168.1.10:${SERVER_PORT}`, 650),
      ]);
      if (masterHealth.ok && (!localHealth.ok || !localHealth.instanceId || localHealth.instanceId !== masterHealth.instanceId)) {
        return '192.168.1.10';
      }
    } catch { }
    return '127.0.0.1';
  }

  // 2. Check custom saved address in storage (ignore old dead 192.168.1.4 / 192.168.1.14 defaults)
  try {
    const saved = await AsyncStorage.getItem(STORAGE_KEY_SERVER_IP);
    if (saved && saved.trim() && saved.trim() !== '192.168.1.4' && saved.trim() !== '192.168.1.14') {
      return saved.trim();
    }
  } catch { }

  // 3. Check build-time environment variable
  const envUrl = process.env.EXPO_PUBLIC_SYNC_SERVER_URL;
  if (envUrl && envUrl.trim()) {
    return envUrl.trim();
  }

  // 4. If running on Mobile (Expo Go), extract host computer IP
  const hostUri =
    Constants.expoConfig?.hostUri ||
    (Constants as any).manifest2?.extra?.expoClient?.hostUri ||
    (Constants as any).manifest?.debuggerHost;

  if (hostUri) {
    const ip = hostUri.split(':')[0];
    if (ip && ip.length > 3) {
      return ip;
    }
  }

  // 5. Default fallback to host computer's known LAN IP
  return '192.168.1.10';
}

export function getActiveServerHttpUrl(): string {
  const { httpUrl: configuredHttpUrl } = parseServerEndpoints(currentServerAddress || '192.168.1.10');
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
    const loc = window.location;
    // If a client PC accidentally opened an old local server on localhost/127.0.0.1 while Master Hub IP is configured,
    // route atomic POS API calls directly to the Master LAN Hub so KOTs NEVER stall or hit an old local server!
    if ((loc.hostname === 'localhost' || loc.hostname === '127.0.0.1') && configuredHttpUrl && !isLoopbackHost(currentServerAddress)) {
      return configuredHttpUrl;
    }
    // Port 8081 is Expo Metro dev server (no backend API routes); always point API calls to Central Hub on port 5050!
    if (loc.port === '8081') {
      return `${loc.protocol}//${loc.hostname}:${SERVER_PORT}`;
    }
    if (loc.port === '5050' || loc.port === '5000' || loc.port === '80' || !loc.port) {
      return loc.origin;
    }
    return `${loc.protocol}//${loc.hostname}:${SERVER_PORT}`;
  }
  return configuredHttpUrl || `http://192.168.1.10:${SERVER_PORT}`;
}

export async function setCustomServerIp(newAddress: string) {
  const cleaned = (newAddress || '').trim();
  currentServerAddress = cleaned;
  if (cleaned) {
    await AsyncStorage.setItem(STORAGE_KEY_SERVER_IP, cleaned);
  } else {
    await AsyncStorage.removeItem(STORAGE_KEY_SERVER_IP);
  }
  reconnect();
}

/** Instantaneous state load from Local LAN Hub first, then Cloud Firestore / REST */
async function fetchInitialFirebaseState() {
  let loadedRemotely = false;

  // 0. Try Local LAN Central Server first (<50ms on restaurant Wi-Fi / LAN), ONLY if verified as Sultan Hub
  // In Master Admin Cloud APK away on 4G/5G, use fast 700ms probe so Firebase loads immediately without waiting!
  const { httpUrl } = parseServerEndpoints(currentServerAddress);
  const lanVerifyTimeout = IS_MASTER_ADMIN_APP ? 650 : 1000;
  const lanFetchTimeout = IS_MASTER_ADMIN_APP ? 950 : 1400;
  if (httpUrl && (await verifySultanServer(httpUrl, lanVerifyTimeout))) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), lanFetchTimeout) : null;
      const lanRes = await fetch(`${httpUrl}/api/sync`, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (lanRes.ok) {
        const lanState = await lanRes.json();
        if (lanState && typeof lanState === 'object') {
          applyRemoteStateSafely(lanState.state || lanState, lanState.packetId, lanState.timestamp);
          isLanConnected = true;
          loadedRemotely = true;
        }
      }
    } catch {
      // Trigger auto-discovery in background if default IP didn't respond
      discoverLocalServerIp().catch(() => { });
    }
  }

  // 1. Direct Cloud Firestore state fetch (<100ms when internet is available, only if LAN didn't load)
  // Waiter APKs and restaurant LAN browsers are strictly LAN-only (never touch Firebase directly)
  if (!loadedRemotely && !IS_CLOUD_FIREBASE_DISABLED) {
    const firestoreDb = getFirestoreDb();
    if (firestoreDb) {
      try {
        const docRef = doc(firestoreDb, 'sultan_restaurant', 'live_state');
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data?.state) {
            isCloudConnected = true;
            applyRemoteStateSafely(data.state, data.packetId, data.timestamp);
            loadedRemotely = true;
          }
        }
      } catch (e) {
        isCloudConnected = false;
        console.warn('[SyncService] Initial Firestore fetch error:', e);
      }
    }
  }

  // 2. Fallback to Firebase REST only if neither LAN nor Firestore loaded
  if (!loadedRemotely && !IS_CLOUD_FIREBASE_DISABLED) {
    try {
      const res = await fetch(FIREBASE_REST_URL);
      if (res.ok) {
        const data = await res.json();
        if (data?.state) {
          isCloudConnected = true;
          applyRemoteStateSafely(data.state, data.packetId, data.timestamp);
          loadedRemotely = true;
          isRtdbAccessible = true;
        }
      }
    } catch (_) { }
  }

  hasReceivedInitialSync = true;
}

/** Native browser Server-Sent Events (SSE) stream for zero-latency, sub-100ms real-time pushes */
function initWebSSE() {
  if (!isRtdbAccessible || Platform.OS !== 'web' || typeof window === 'undefined' || !window.EventSource) {
    return;
  }

  if (sseConnection) {
    try {
      sseConnection.close();
    } catch { }
    sseConnection = null;
  }

  try {
    const sse = new window.EventSource(FIREBASE_REST_URL);
    sseConnection = sse;

    sse.addEventListener('put', (event: MessageEvent) => {
      try {
        if (!event.data) return;
        const payload = JSON.parse(event.data);
        const data = payload?.data;
        if (!data) return;

        // Ignore updates sent by this device
        if (data.senderId === DEVICE_ID) return;

        // Ignore duplicates or older packets
        if (hasSeenPacket(data.packetId)) return;
        if (data.timestamp && lastProcessedRemoteTimestamp && data.timestamp < lastProcessedRemoteTimestamp) return;

        if (data.state) {
          applyRemoteStateSafely(data.state, data.packetId, data.timestamp);
        }
      } catch (err) {
        console.warn('[SyncService] SSE message parse error:', err);
      }
    });

    sse.onerror = () => {
      try {
        sse.close();
      } catch { }
      sseConnection = null;
    };
  } catch (err) {
    console.warn('[SyncService] Failed to initialize SSE stream:', err);
  }
}

/** High-frequency heartbeat polling (every 1s) to guarantee instant sync on mobile networks */
async function pollFirebaseUpdates() {
  if (!isRtdbAccessible || isApplyingRemoteUpdate) return;
  try {
    const res = await fetch(FIREBASE_REST_LAST_UPDATED_URL);
    if (!res.ok) return;
    const lastUpdated = await res.json();
    if (typeof lastUpdated === 'number' && lastUpdated > lastProcessedRemoteTimestamp) {
      const stateRes = await fetch(FIREBASE_REST_URL);
      if (stateRes.ok) {
        const data = await stateRes.json();
        if (
          data?.state &&
          data.senderId !== DEVICE_ID &&
          !hasSeenPacket(data.packetId) &&
          (!data.timestamp || !lastProcessedRemoteTimestamp || data.timestamp >= lastProcessedRemoteTimestamp)
        ) {
          applyRemoteStateSafely(data.state, data.packetId, data.timestamp || lastUpdated);
        }
      }
    }
  } catch {
    // Network retry on next 1-second pulse
  }
}

/** Initialize Firebase Realtime sync channel with multi-tier real-time pipeline */
function initFirebaseSync() {
  if (IS_CLOUD_FIREBASE_DISABLED) return;
  syncStatus = 'connecting';
  notifyListeners();

  // 1. Instant initial load from Cloud
  fetchInitialFirebaseState();

  // Fallback unlock for initial sync in case network is slow at boot
  setTimeout(() => {
    hasReceivedInitialSync = true;
  }, 2500);

  // 2. Browser SSE Stream for zero-latency instant updates (<100ms)
  initWebSSE();

  // 3. Real-time Cloud Firestore listener (onSnapshot) - Only attach if NOT connected to LAN server
  const firestoreDb = getFirestoreDb();
  if (firestoreDb && !isLanConnected) {
    if (firestoreUnsubscribe) {
      try {
        firestoreUnsubscribe();
      } catch { }
      firestoreUnsubscribe = null;
    }
    if (cloudSummaryUnsubscribe) {
      try {
        cloudSummaryUnsubscribe();
      } catch { }
      cloudSummaryUnsubscribe = null;
    }

    try {
      const cloudSummaryDocRef = doc(firestoreDb, 'sultan_restaurant', 'cloud_summary');
      cloudSummaryUnsubscribe = onSnapshot(
        cloudSummaryDocRef,
        (sumSnap) => {
          try {
            if (!sumSnap.exists()) return;
            const sData = sumSnap.data();
            if (!sData) return;
            if (sData.cloudArchiveSummary && typeof sData.cloudArchiveSummary === 'object') {
              useCloudSummaryStore.getState().setSummary(sData.cloudArchiveSummary);
            }
            if (Array.isArray(sData.playlandTickets) && sData.playlandTickets.length > 0) {
              usePlaylandStore.getState().hydrateFromServerState?.({
                playlandTickets: sData.playlandTickets,
              });
            }
          } catch { }
        },
        () => { }
      );
    } catch { }

    try {
      const liveStateDocRef = doc(firestoreDb, 'sultan_restaurant', 'live_state');
      firestoreUnsubscribe = onSnapshot(
        liveStateDocRef,
        (docSnap) => {
          try {
            if (!docSnap.exists()) return;
            const data = docSnap.data();
            if (!data) return;

            if (data.senderId === DEVICE_ID) return;
            if (hasSeenPacket(data.packetId)) return;
            if (data.timestamp && lastProcessedRemoteTimestamp && data.timestamp < lastProcessedRemoteTimestamp) return;

            if (data.state) {
              applyRemoteStateSafely(data.state, data.packetId, data.timestamp);
            }
          } catch (err: any) {
            console.warn('[SyncService] Firestore snapshot parse error:', err);
          }
        },
        (err: any) => {
          console.warn('[SyncService] Firestore subscription error:', err);
        }
      );
    } catch (err) {
      console.warn('[SyncService] Failed to attach Firestore listener:', err);
    }
  }

  // 4. Real-time Firebase Realtime DB SDK WebSocket listener - Only attach if NOT connected to LAN server
  const db = getFirebaseDb();
  if (db && !isLanConnected) {
    const stateRef = ref(db, 'sultan_restaurant/live_state');

    onValue(stateRef, (snapshot) => {
      try {
        const data = snapshot.val();
        if (!data) return;

        if (data.senderId === DEVICE_ID) return;
        if (hasSeenPacket(data.packetId)) return;
        if (data.timestamp && lastProcessedRemoteTimestamp && data.timestamp < lastProcessedRemoteTimestamp) return;

        if (data.state) {
          applyRemoteStateSafely(data.state, data.packetId, data.timestamp);
        }
      } catch (err: any) {
        console.warn('[SyncService] Firebase parse error:', err);
      }
    }, (err: any) => {
      console.warn('[SyncService] Firebase subscription error:', err);
    });
  }

  // 5. Lightweight background fallback pulse (only needed on native mobile; web uses persistent WebSockets)
  if (Platform.OS !== 'web') {
    if (firebasePollingTimer) clearInterval(firebasePollingTimer);
    firebasePollingTimer = setInterval(pollFirebaseUpdates, 4000);
  }
}

let lastServerKnownUpdated = 0;
let lastWsReceivedAt = 0;
let peerLanHubHttpUrl = '';
let lastPeerProbeAt = 0;
let lastPeerKnownUpdated = 0;

function isLoopbackHost(addr: string): boolean {
  const clean = (addr || '').trim().toLowerCase();
  return clean === '127.0.0.1' || clean === 'localhost' || clean.startsWith('127.0.0.1:') || clean.startsWith('localhost:');
}

async function resolvePeerLanMasterHub(localHttpUrl: string): Promise<string> {
  const now = Date.now();
  if (now - lastPeerProbeAt < 10000) return peerLanHubHttpUrl;
  lastPeerProbeAt = now;
  try {
    const localHealth = await fetchSultanHealth(localHttpUrl, 700);
    const localId = localHealth.instanceId;
    let savedIp = '';
    try {
      savedIp = (await AsyncStorage.getItem(STORAGE_KEY_SERVER_IP)) || '';
    } catch { }
    const candidates = Array.from(
      new Set([
        savedIp && !isLoopbackHost(savedIp) ? parseServerEndpoints(savedIp).httpUrl : '',
        `http://192.168.1.10:${SERVER_PORT}`,
      ].filter(Boolean))
    );
    for (const cand of candidates) {
      if (!cand || cand === localHttpUrl) continue;
      const h = await fetchSultanHealth(cand, 700);
      if (h.ok && (!localId || !h.instanceId || h.instanceId !== localId)) {
        peerLanHubHttpUrl = cand;
        return peerLanHubHttpUrl;
      }
    }
  } catch { }
  peerLanHubHttpUrl = '';
  return '';
}

async function pollLocalLanFallback(forcePull = false) {
  if (!forcePull && isApplyingRemoteUpdate) return;
  if (isPollingLanSync) return;
  const { httpUrl } = parseServerEndpoints(currentServerAddress);
  // If running on localhost/127.0.0.1 (e.g. second Cashier PC), keep checking if a Master LAN Hub is reachable too
  if (httpUrl && isLoopbackHost(currentServerAddress)) {
    resolvePeerLanMasterHub(httpUrl)
      .then(async (peerUrl) => {
        if (!peerUrl || peerUrl === httpUrl) return;
        try {
          const pRes = await fetch(`${peerUrl}/api/sync`);
          if (!pRes.ok) return;
          const pState = await pRes.json();
          const pTs = Number(pState?.lastUpdated || pState?.timestamp || 0);
          if (pState && typeof pState === 'object' && (!lastPeerKnownUpdated || pTs !== lastPeerKnownUpdated)) {
            if (pTs) lastPeerKnownUpdated = pTs;
            applyRemoteStateSafely(pState.state || pState, pState.packetId, pTs || Date.now());
          }
        } catch { }
      })
      .catch(() => { });
  }
  // Only skip HTTP GET when WS is healthy AND no unacknowledged local orders are waiting
  if (!forcePull && !hasUnsyncedLocalChanges && ws && ws.readyState === WebSocket.OPEN && Date.now() - lastWsReceivedAt < 15000 && hasReceivedInitialSync) {
    return;
  }
  if (!httpUrl) return;
  isPollingLanSync = true;
  try {
    if (!(await verifySultanServer(httpUrl, 2000))) {
      isLanConnected = false;
      return;
    }
    if (getPendingPosSettleJobs().length > 0) {
      await flushPosSettleOutbox().catch(() => 0);
    }
    if (hasUnsyncedLocalChanges && !isApplyingRemoteUpdate) {
      broadcastLocalState(true);
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const syncQuery = isKdsBrowserRoute()
        ? '?scope=tickets'
        : isPosOperationalRoute()
          ? '?scope=pos'
          : '';
      const res = await fetch(`${httpUrl}/api/sync${syncQuery}`, {
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res.ok) {
        const serverState = await res.json();
        if (timer) clearTimeout(timer);
        if (serverState && typeof serverState === 'object') {
          isLanConnected = true;
          syncStatus = 'connected';
          const srvTs = Number(serverState.lastUpdated || serverState.timestamp || 0);
          if (!hasReceivedInitialSync || forcePull || !srvTs || srvTs !== lastServerKnownUpdated) {
            if (srvTs) lastServerKnownUpdated = srvTs;
            applyRemoteStateSafely(serverState.state || serverState, serverState.packetId, srvTs || Date.now());
          } else {
            notifyListeners();
          }
          if (hasUnsyncedLocalChanges) {
            broadcastLocalState(true);
          }
        }
      } else if (timer) {
        clearTimeout(timer);
      }
    } catch {
      if (timer) clearTimeout(timer);
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        isLanConnected = false;
        discoverLocalServerIp().catch(() => { });
      }
    }
  } finally {
    isPollingLanSync = false;
  }
}

function connectWebSocket(forceReconnect = false) {
  const { wsUrl, httpUrl } = parseServerEndpoints(currentServerAddress);

  // Never tear down an already-open or connecting WebSocket to the same server URL
  if (
    !forceReconnect &&
    ws &&
    (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) &&
    currentWsUrl === wsUrl
  ) {
    return;
  }

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }

  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch { }
    ws = null;
  }

  if (!wsUrl) {
    syncStatus = isCloudConnected ? 'connected' : 'offline';
    notifyListeners();
    return;
  }

  // Verify the target port 5050 server actually belongs to Sultan Restaurant before opening WebSocket
  verifySultanServer(httpUrl, 2000).then((isSultan) => {
    if (!isSultan) {
      isLanConnected = false;
      syncStatus = isCloudConnected ? 'connected' : 'offline';
      notifyListeners();
      // CRITICAL: ALWAYS reschedule reconnectTimer on temporary Wi-Fi drops / server restarts so terminals NEVER stay stuck Offline!
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectWebSocket();
        }, 3000);
      }
      return;
    }
    openVerifiedWebSocket(wsUrl);
  });
}

function isBrowserServedFromLanIp(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location?.hostname) return false;
  const h = window.location.hostname;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h === 'localhost';
}

function isWaiterBrowserRoute(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location?.pathname) return false;
  return window.location.pathname.startsWith('/waiter');
}

function isKdsBrowserRoute(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location?.pathname) return false;
  const p = window.location.pathname;
  return p.startsWith('/kitchen/kds') || p.startsWith('/juicebar/kds');
}

function isPosOperationalRoute(): boolean {
  if (isNativeWaiterSession()) return true;
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location?.pathname) return false;
  const p = window.location.pathname;
  return (
    p.startsWith('/pos') ||
    p.startsWith('/waiter') ||
    p.startsWith('/playland') ||
    p.startsWith('/manager/pos')
  );
}

function openVerifiedWebSocket(wsUrl: string) {
  try {
    const roleParam = isWaiterBrowserRoute()
      ? 'waiter'
      : isKdsBrowserRoute()
        ? 'kds'
        : '';
    const finalWsUrl = roleParam
      ? `${wsUrl}${wsUrl.includes('?') ? '&' : '?'}role=${roleParam}`
      : wsUrl;
    currentWsUrl = finalWsUrl;
    ws = new WebSocket(finalWsUrl);

    ws.onopen = () => {
      if (offlineGraceTimer) {
        clearTimeout(offlineGraceTimer);
        offlineGraceTimer = null;
      }
      isLanConnected = true;
      syncStatus = 'connected';
      lastSyncedAt = Date.now();
      lastWsReceivedAt = Date.now();
      totalSyncedEvents++;
      // Detach any active Cloud Firestore snapshot listener while directly connected to LAN Master Server
      if (firestoreUnsubscribe) {
        try {
          firestoreUnsubscribe();
        } catch { }
        firestoreUnsubscribe = null;
      }
      if (cloudSummaryUnsubscribe) {
        try {
          cloudSummaryUnsubscribe();
        } catch { }
        cloudSummaryUnsubscribe = null;
      }
      notifyListeners();

      // Request fresh server state immediately on connect
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'PING' }));
        } catch { }
      }

      // Flush any offline local orders & queued settle-bill settlements immediately upon reconnection
      if (getPendingPosSettleJobs().length > 0) {
        flushPosSettleOutbox().catch(() => { });
      }
      if (hasUnsyncedLocalChanges) {
        broadcastLocalState(true);
      }

      // Start keep-alive + dead-socket watchdog (5s ping / 25s timeout so Android Chrome & multi-floor Wi-Fi never self-disconnect!)
      pingTimer = setInterval(() => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        if (Platform.OS === 'web' && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return; // Never self-kill socket while Chrome tab/screen is sleeping in background!
        }
        if (lastWsReceivedAt > 0 && Date.now() - lastWsReceivedAt > 25000) {
          console.warn('[SyncService] WebSocket PONG timed out (>25s dead link) — reconnecting...');
          try {
            ws.close();
          } catch { }
          connectWebSocket(true);
          pollLocalLanFallback(true).catch(() => { });
          return;
        }
        try {
          ws.send(JSON.stringify({ type: 'PING' }));
        } catch {
          try {
            ws.close();
          } catch { }
          connectWebSocket(true);
        }
      }, 5000);
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data as string);

        if (data.type === 'PONG') {
          updateServerClockOffset(data.serverTime);
          lastWsReceivedAt = Date.now();
          if (data.lastUpdated && Number(data.lastUpdated) !== lastServerKnownUpdated) {
            pollLocalLanFallback(true).catch(() => { });
          }
          return;
        }
        if (data.type === 'SYNC_ACK') {
          updateServerClockOffset(data.serverTime);
          lastWsReceivedAt = Date.now();
          lastSyncedAt = Date.now();
          if (wsAckFallbackTimer) {
            clearTimeout(wsAckFallbackTimer);
            wsAckFallbackTimer = null;
          }
          if (!unackedPacketId || data.packetId === unackedPacketId) {
            hasUnsyncedLocalChanges = false;
            unackedPacketId = '';
          }
          notifyListeners();
          return;
        }
        updateServerClockOffset(data.serverTime);
        lastWsReceivedAt = Date.now();

        // Ignore messages sent by this same device
        if (data.senderId === DEVICE_ID) return;

        if (data.type === 'SYSTEM_LOG_BATCH' && Array.isArray(data.logs) && data.logs.length > 0) {
          if (IS_NATIVE_LOCAL_ONLY) return;
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { useSystemLogStore } = require('../store/systemLogStore');
            useSystemLogStore?.getState()?.pushLogs(data.logs);
          } catch { }
        } else if (data.type === 'FORCE_LOGOUT_DEVICE') {
          markApplyingRemoteUpdate(400);
          useRestaurantStore.setState((s) => {
            const mergedRevSessions = data.revokedSessions && typeof data.revokedSessions === 'object'
              ? { ...(s.revokedSessions || {}), ...data.revokedSessions }
              : (s.revokedSessions || {});
            const nextFla = data.forceLogoutAll && typeof data.forceLogoutAll === 'object'
              ? data.forceLogoutAll
              : s.forceLogoutAll;
            let nextActiveSessions = Array.isArray(data.activeStaffSessions) ? data.activeStaffSessions : undefined;
            if (nextActiveSessions) {
              try {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const { useAuthStore } = require('../store/authStore');
                const currentUser = useAuthStore?.getState?.()?.user;
                const mySid = currentUser?.sessionId;
                if (mySid && !nextActiveSessions.some((sess: any) => sess && sess.sessionId === mySid)) {
                  const kickedByFla = Boolean(
                    nextFla &&
                    nextFla.timestamp &&
                    Date.now() - nextFla.timestamp < 24 * 60 * 60 * 1000 &&
                    nextFla.exceptSessionId !== mySid &&
                    (!currentUser.loginTime || currentUser.loginTime <= nextFla.timestamp)
                  );
                  if (!mergedRevSessions[mySid] && !kickedByFla) {
                    const localMine = (s.activeStaffSessions || []).find((sess) => sess && sess.sessionId === mySid);
                    if (localMine) {
                      nextActiveSessions = [...nextActiveSessions, localMine];
                    }
                  }
                }
              } catch { }
            }
            return {
              ...(nextActiveSessions ? { activeStaffSessions: nextActiveSessions } : {}),
              ...(data.revokedSessions && typeof data.revokedSessions === 'object'
                ? { revokedSessions: mergedRevSessions }
                : {}),
              ...(data.revokedDeviceIds && typeof data.revokedDeviceIds === 'object'
                ? {
                  revokedDeviceIds: {
                    ...(s.revokedDeviceIds || {}),
                    ...data.revokedDeviceIds,
                  },
                }
                : {}),
              ...(data.forceLogoutAll && typeof data.forceLogoutAll === 'object'
                ? { forceLogoutAll: data.forceLogoutAll }
                : {}),
            };
          });
        } else if (data.type === 'INIT_STATE' || data.type === 'SERVER_BROADCAST') {
          if (data.state) {
            isLanConnected = true;
            if (data.state.lastUpdated) {
              lastServerKnownUpdated = Number(data.state.lastUpdated);
            }
            applyRemoteStateSafely(data.state, data.packetId, data.timestamp);
          }
        } else if (data.type === 'FOOD_READY_ALERT') {
          if (data.lastFoodReadyAlert) {
            markApplyingRemoteUpdate(400);
            useRestaurantStore.setState((s) => ({
              lastFoodReadyAlert: data.lastFoodReadyAlert,
              foodReadyAlerts: [
                data.lastFoodReadyAlert,
                ...(s.foodReadyAlerts || []).filter((a) => a && a.id !== data.lastFoodReadyAlert.id),
              ].slice(0, 25),
              tickets: s.tickets.map((t) => (t.id === data.ticketId && data.ticket ? { ...t, ...data.ticket } : t)),
            }));
          }
        } else if (data.type === 'TICKET_DISPATCHED') {
          markApplyingRemoteUpdate(400);
          useRestaurantStore.setState((s) => ({
            tickets: s.tickets.map((t) => (t.id === data.ticketId && data.ticket ? { ...t, ...data.ticket } : t)),
            lastFoodReadyAlert: s.lastFoodReadyAlert?.ticketId === data.ticketId ? null : s.lastFoodReadyAlert,
            foodReadyAlerts: (s.foodReadyAlerts || []).filter((a) => a.ticketId !== data.ticketId),
          }));
        } else if (data.type === 'COOKING_STARTED_ALERT') {
          if (data.lastFoodReadyAlert) {
            markApplyingRemoteUpdate(400);
            useRestaurantStore.setState((s) => ({
              lastFoodReadyAlert: data.lastFoodReadyAlert,
              foodReadyAlerts: [
                data.lastFoodReadyAlert,
                ...(s.foodReadyAlerts || []).filter((a) => a && a.id !== data.lastFoodReadyAlert.id),
              ].slice(0, 25),
              tickets: s.tickets.map((t) => (t.id === data.ticketId && data.ticket ? { ...t, ...data.ticket } : t)),
            }));
          }
        } else if (data.type === 'KOT_DELIVERY_UPDATE' && data.ticketId && data.kotDelivery) {
          notifyKotDeliveryListeners(String(data.ticketId), data.kotDelivery);
          markApplyingRemoteUpdate(400);
          useRestaurantStore.setState((s) => ({
            tickets: (s.tickets || []).map((t) =>
              t && t.id === data.ticketId
                ? {
                  ...t,
                  kotDelivery: {
                    ...(t.kotDelivery || {}),
                    ...data.kotDelivery,
                  },
                }
                : t
            ),
          }));
        } else if (data.type === 'TICKET_AUTO_PRINTED' && data.ticketId && (data.station === 'main' || data.station === 'juice')) {
          const stKey = data.station as 'main' | 'juice';
          const printedPatch = {
            serverAckAt: Date.now(),
            [stKey]: {
              status: 'printed',
              ackAt: Number(data.timestamp || Date.now()),
              printer: data.printer,
              pcName: data.pcName,
              updatedAt: Date.now(),
            },
          };
          notifyKotDeliveryListeners(String(data.ticketId), printedPatch);
          markApplyingRemoteUpdate(400);
          useRestaurantStore.setState((s) => ({
            tickets: (s.tickets || []).map((t) =>
              t && t.id === data.ticketId
                ? {
                  ...t,
                  kotDelivery: {
                    ...(t.kotDelivery || {}),
                    serverAckAt: t.kotDelivery?.serverAckAt || Date.now(),
                    [stKey]: printedPatch[stKey],
                  },
                }
                : t
            ),
          }));
        } else if (data.type === 'ORDER_STATUS_CHANGED') {
          const { orderId, orderNumber, status, riderName, riderPhone, assignedWaiter } = data;
          markApplyingRemoteUpdate(400);
          useRestaurantStore.setState((s) => ({
            onlineOrders: (s.onlineOrders || []).map((o) => {
              if ((orderId && o.id === orderId) || (orderNumber && o.orderNumber === orderNumber)) {
                return {
                  ...o,
                  status: status || o.status,
                  riderName: riderName || o.riderName,
                  riderPhone: riderPhone || o.riderPhone,
                  assignedWaiter: assignedWaiter || o.assignedWaiter,
                  updatedAt: Date.now(),
                };
              }
              return o;
            }),
          }));
        }
      } catch (err) {
        console.warn('[SyncService] Failed to parse message:', err);
      }
    };

    ws.onerror = () => {
      // Handled in onclose
    };

    ws.onclose = () => {
      ws = null;
      isLanConnected = false;
      if (!isCloudConnected) {
        // Show smooth "Connecting..." during brief router roaming / screen wake; only show Red "Offline" if reconnect fails >6.5s!
        if (syncStatus === 'connected') {
          syncStatus = 'connecting';
          notifyListeners();
        }
        if (!offlineGraceTimer) {
          offlineGraceTimer = setTimeout(() => {
            offlineGraceTimer = null;
            if (!isLanConnected && !isCloudConnected) {
              syncStatus = 'offline';
              notifyListeners();
            }
          }, 6500);
        }
      }
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      // Only run subnet IP discovery if NOT already served directly from a known LAN server IP (avoids Chrome connection-pool flood!)
      if (!isBrowserServedFromLanIp()) {
        discoverLocalServerIp().catch(() => { });
      }
      // Fast reconnect after 1.5s
      reconnectTimer = setTimeout(() => {
        connectWebSocket();
      }, 1500);
    };
  } catch {
    isLanConnected = false;
    if (!isCloudConnected) {
      syncStatus = 'offline';
      notifyListeners();
    }
    discoverLocalServerIp().catch(() => { });
    reconnectTimer = setTimeout(() => {
      connectWebSocket();
    }, 3500);
  }
}

export function reconnect() {
  connectWebSocket(true);
  if (IS_NATIVE_LOCAL_ONLY) {
    pollLocalLanFallback(true).catch(() => { });
    return;
  }
  if (isFirebaseConfigured) {
    initFirebaseSync();
  }
}

/** Broadcast local state changes to Firebase Cloud Database or WebSocket server */
function broadcastLocalState(force = false) {
  if (!force && isApplyingRemoteUpdate) return;
  const hadUnsyncedBefore = hasUnsyncedLocalChanges;
  // Never allow public customer browsers on Netlify/4G (/menu or /feedback) to overwrite POS live_state!
  if (isCustomerPortalRoute() && isPublicCloudHost()) return;
  // Keep public cloud menu snapshot fresh only from cloud-enabled hosts (Master Server handles LAN->Cloud menu sync!)
  if (!IS_CLOUD_FIREBASE_DISABLED && !isCustomerPortalRoute()) {
    publishPublicMenuToCloud();
  }

  const state = useRestaurantStore.getState();
  const opsState = getOpsSyncState();
  const kitchenState = getKitchenSyncState();
  const roleState = useRoleStore.getState();
  const shiftState = useShiftStore.getState();

  const safeOpsPayload: Record<string, any> = {};
  for (const [k, v] of Object.entries(opsState)) {
    if (hasHydratedRemoteOps || !Array.isArray(v) || v.length > 0) {
      safeOpsPayload[k] = v;
    }
  }
  const safeKitchenPayload: Record<string, any> = {};
  for (const [k, v] of Object.entries(kitchenState)) {
    if (hasHydratedRemoteOps || !Array.isArray(v) || v.length > 0) {
      safeKitchenPayload[k] = v;
    }
  }

  // Ultra-light ~40KB operational-only payload on Waiter tablets (native & browser) and Kitchen/Juice KDS screens
  // (never serializes/uploads 2,700+ historical invoices, 3,000 kitchenConsumption rows, or inventory!)
  const leanWaiterMode = isNativeWaiterSession() || isWaiterBrowserRoute() || isKdsBrowserRoute();
  // On full POS/Admin LAN terminals, server union-merges invoices & kitchenConsumption by id — only upload
  // the newest 150 invoices + any invoice edited/settled in the last 60 min (cuts 4.8MB CLIENT_UPDATE down to ~450KB losslessly!).
  const recentCutoffMs = Date.now() - 60 * 60 * 1000;
  const trimmedInvoicesForSync = (() => {
    const allInvs = Array.isArray(state.invoices) ? state.invoices : [];
    if (allInvs.length <= 160 || (!isLanConnected && !IS_CLOUD_FIREBASE_DISABLED)) {
      return allInvs;
    }
    const keptMap = new Map<string, any>();
    for (let i = 0; i < Math.min(150, allInvs.length); i++) {
      const inv = allInvs[i];
      if (inv && inv.id) keptMap.set(inv.id, inv);
    }
    for (let i = 150; i < allInvs.length; i++) {
      const inv = allInvs[i];
      if (!inv || !inv.id) continue;
      const modTs = Math.max(Number(inv.updatedAt || 0), Number(inv.timeSettled || 0), Number(inv.timePlaced || 0));
      if (modTs >= recentCutoffMs || inv.isUnpaidBill || inv.status === 'unpaid') {
        keptMap.set(inv.id, inv);
      }
    }
    // Always include any durable outbox pending settled invoices so LAN sync also guarantees zero invoice loss
    for (const job of readPosSettleOutbox()) {
      const outInv = job?.payload?.invoice;
      if (outInv && outInv.id && !keptMap.has(outInv.id)) {
        keptMap.set(outInv.id, outInv);
      }
    }
    return Array.from(keptMap.values());
  })();
  if (
    !leanWaiterMode &&
    Array.isArray(safeKitchenPayload.kitchenConsumption) &&
    safeKitchenPayload.kitchenConsumption.length > 150 &&
    (isLanConnected || IS_CLOUD_FIREBASE_DISABLED)
  ) {
    safeKitchenPayload.kitchenConsumption = safeKitchenPayload.kitchenConsumption.slice(0, 150);
  }
  const statePayload = leanWaiterMode
    ? {
      tables: state.tables,
      tickets: state.tickets,
      deletedTicketIds: state.deletedTicketIds || [],
      tableMoveLogs: (state.tableMoveLogs || []).slice(0, 30),
      lastTableMoveAlert: state.lastTableMoveAlert || null,
      cancelledOrderLogs: (state.cancelledOrderLogs || []).slice(0, 30),
      lastOrderCancelledAlert: state.lastOrderCancelledAlert || null,
      pendingFloorOrderAlert: state.pendingFloorOrderAlert,
      lastBeverageOrderAlert: state.lastBeverageOrderAlert,
      lastFoodReadyAlert: state.lastFoodReadyAlert,
      foodReadyAlerts: state.foodReadyAlerts || [],
      activeStaffSessions: state.activeStaffSessions || [],
    }
    : {
      tables: state.tables,
      deletedTableIds: state.deletedTableIds || [],
      deletedFloorIds: state.deletedFloorIds || [],
      floors: state.floors || [],
      tickets: state.tickets,
      pendingTakeaways: state.pendingTakeaways || [],
      deletedTicketIds: state.deletedTicketIds || [],
      tableMoveLogs: (state.tableMoveLogs || []).slice(0, 50),
      lastTableMoveAlert: state.lastTableMoveAlert || null,
      operationalDayStartAt: state.operationalDayStartAt || 0,
      invoiceSequenceState: state.invoiceSequenceState,
      invoices: trimmedInvoicesForSync,
      customers: state.customers,
      referenceHeads: state.referenceHeads || [],
      menuItems: state.menuItems,
      categories: state.categories,
      regions: state.regions,
      zones: state.zones,
      staff: state.staff,
      attendance: state.attendance || [],
      salaryPayments: state.salaryPayments || [],
      staffLedgerEntries: state.staffLedgerEntries || [],
      feedbacks: state.feedbacks || [],
      salesReturns: state.salesReturns || [],
      reservations: state.reservations,
      onlineOrders: state.onlineOrders,
      pendingFloorOrderAlert: state.pendingFloorOrderAlert,
      lastBillPaidAlert: state.lastBillPaidAlert,
      lastFoodReadyAlert: state.lastFoodReadyAlert,
      foodReadyAlerts: state.foodReadyAlerts || [],
      roles: roleState.roles,
      shifts: shiftState.shifts,
      activeShiftId: shiftState.activeShiftId,
      systemSettings: useSettingsStore.getState().settings,
      activeStaffSessions: state.activeStaffSessions || [],
      revokedSessions: state.revokedSessions || {},
      revokedDeviceIds: state.revokedDeviceIds || {},
      forceLogoutAll: state.forceLogoutAll || null,
      ...safeOpsPayload,
      ...safeKitchenPayload,
    };

  // Skip redundant auto-triggered WebSocket CLIENT_UPDATE floods when no synced state field actually changed
  const serializedState = JSON.stringify(statePayload);
  if (
    !force &&
    !hadUnsyncedBefore &&
    serializedState === lastSentClientStateJson &&
    Date.now() - lastSentClientStateAt < 45000
  ) {
    return;
  }
  lastSentClientStateJson = serializedState;
  lastSentClientStateAt = Date.now();
  hasUnsyncedLocalChanges = true;

  const now = Math.max(getSyncedNow(), lastProcessedRemoteTimestamp + 1, lastLocalBroadcastTimestamp + 1);
  lastLocalBroadcastTimestamp = now;
  const broadcastSeq = ++currentBroadcastSeq;
  const packetId = `${DEVICE_ID}_${now}_${Math.random().toString(36).substring(2, 7)}`;
  rememberPacketId(packetId);
  lastProcessedRemoteTimestamp = now;

  const payload = {
    type: 'CLIENT_UPDATE',
    senderId: DEVICE_ID,
    packetId,
    timestamp: now,
    state: statePayload,
  };

  unackedPacketId = packetId;

  const sendSingleFlightHttpSync = () => {
    const { httpUrl } = parseServerEndpoints(currentServerAddress);
    if (!httpUrl) return;
    if (peerLanHubHttpUrl && peerLanHubHttpUrl !== httpUrl) {
      try {
        fetch(`${peerLanHubHttpUrl}/api/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }).catch(() => { });
      } catch { }
    }
    try {
      // Abort any older in-flight POST /api/sync so browser's 6-connection pool NEVER starves fast 2KB /api/pos/send-kot calls!
      if (activeLanPostAbortController) {
        try {
          activeLanPostAbortController.abort();
        } catch { }
        activeLanPostAbortController = null;
      }
      const postCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      activeLanPostAbortController = postCtrl;
      const postTimer = postCtrl ? setTimeout(() => postCtrl.abort(), 7000) : null;
      fetch(`${httpUrl}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        ...(postCtrl ? { signal: postCtrl.signal } : {}),
      })
        .then(async (res) => {
          if (postTimer) clearTimeout(postTimer);
          if (activeLanPostAbortController === postCtrl) activeLanPostAbortController = null;
          if (res.ok) {
            if (unackedPacketId === packetId || broadcastSeq === currentBroadcastSeq) {
              hasUnsyncedLocalChanges = false;
              unackedPacketId = '';
            }
            isLanConnected = true;
            syncStatus = 'connected';
            lastSyncedAt = Date.now();
            totalSyncedEvents++;
            notifyListeners();
          } else {
            console.warn(`[SyncService] POST /api/sync returned HTTP ${res.status}; keeping local changes queued`);
            hasUnsyncedLocalChanges = true;
          }
        })
        .catch(() => {
          if (postTimer) clearTimeout(postTimer);
          if (activeLanPostAbortController === postCtrl) activeLanPostAbortController = null;
          // Only trigger LAN IP discovery if this request was NOT intentionally aborted by a newer broadcast
          if (postCtrl && postCtrl.signal.aborted && broadcastSeq !== currentBroadcastSeq) return;
          discoverLocalServerIp()
            .then((discoveredIp) => {
              if (discoveredIp) {
                const retryEp = parseServerEndpoints(discoveredIp);
                if (retryEp.httpUrl) {
                  fetch(`${retryEp.httpUrl}/api/sync`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                  })
                    .then((r) => {
                      if (r.ok && (unackedPacketId === packetId || broadcastSeq === currentBroadcastSeq)) {
                        hasUnsyncedLocalChanges = false;
                        unackedPacketId = '';
                      }
                    })
                    .catch(() => { });
                }
              }
            })
            .catch(() => { });
        });
    } catch { }
  };

  if (wsAckFallbackTimer) {
    clearTimeout(wsAckFallbackTimer);
    wsAckFallbackTimer = null;
  }

  // 1. Direct Local LAN WebSocket Broadcast (compressed via perMessageDeflate; avoids double 2x upload over multi-floor Wi-Fi!)
  let sentOverOpenWs = false;
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
      sentOverOpenWs = true;
      lastSyncedAt = Date.now();
      totalSyncedEvents++;
      notifyListeners();
    } catch (wsErr) {
      console.warn('[SyncService] Local LAN ws.send error:', wsErr);
    }
  }

  // 2. Direct Local LAN HTTP POST Broadcast: ONLY run immediately if WS is closed, OR as a 2.5s fallback if WS SYNC_ACK hasn't arrived!
  if (sentOverOpenWs) {
    wsAckFallbackTimer = setTimeout(() => {
      wsAckFallbackTimer = null;
      if (hasUnsyncedLocalChanges && unackedPacketId === packetId) {
        sendSingleFlightHttpSync();
      }
    }, 2500);
  } else {
    sendSingleFlightHttpSync();
  }

  // 3. Cloud Firebase (Cloud/Remote Hosts & Master Admin Cloud APK ONLY — Restaurant LAN browsers & Waiter APKs strictly use Local Master Server!)
  // Safety: Master Cloud APK NEVER pushes to Cloud Firestore until AFTER it has received initial live state from cloud/LAN.
  if (
    !IS_CLOUD_FIREBASE_DISABLED &&
    isFirebaseConfigured &&
    !isLanConnected &&
    ((!isPublicCloudHost() && !IS_MASTER_ADMIN_APP) || hasReceivedInitialSync)
  ) {
    // Abort any older in-flight HTTP PUT so an older packet can never finish after a newer packet
    if (activePutAbortController) {
      try {
        activePutAbortController.abort();
      } catch { }
      activePutAbortController = null;
    }

    // A. Push to Cloud Firestore (sultan_restaurant/live_state) — keep under Firestore's 1MB limit
    const firestoreDb = getFirestoreDb();
    if (firestoreDb) {
      try {
        const cleanPayload = JSON.parse(JSON.stringify(payload));
        if (cleanPayload?.state) {
          if (Array.isArray(cleanPayload.state.menuItems)) {
            cleanPayload.state.menuItems = cleanPayload.state.menuItems.map((m: any) =>
              m && typeof m.image === 'string' && m.image.startsWith('data:') && m.image.length > 2048
                ? { ...m, image: '' }
                : m
            );
          }
          if (Array.isArray(cleanPayload.state.invoices) && cleanPayload.state.invoices.length > 0) {
            cleanPayload.state.invoices = [...cleanPayload.state.invoices]
              .sort((a: any, b: any) =>
                Number(b?.timeSettled || b?.timePlaced || b?.updatedAt || 0) -
                Number(a?.timeSettled || a?.timePlaced || a?.updatedAt || 0)
              )
              .slice(0, 350);
          }
          // Preserve server-computed cloudArchiveSummary & Playland tickets so online browser tabs
          // never wipe them out when pushing CLIENT_UPDATE to Firestore.
          const curCloudSummary = useCloudSummaryStore.getState().summary;
          if (curCloudSummary && !cleanPayload.state.cloudArchiveSummary) {
            cleanPayload.state.cloudArchiveSummary = curCloudSummary;
          }
          const curPlaylandTickets = usePlaylandStore.getState().tickets;
          if (
            Array.isArray(curPlaylandTickets) &&
            curPlaylandTickets.length > 0 &&
            !Array.isArray(cleanPayload.state.playlandTickets)
          ) {
            cleanPayload.state.playlandTickets = curPlaylandTickets.slice(0, 120);
          }
        }
        setDoc(doc(firestoreDb, 'sultan_restaurant', 'live_state'), cleanPayload, { merge: true })
          .then(() => {
            if (broadcastSeq === currentBroadcastSeq) {
              lastSyncedAt = Date.now();
              totalSyncedEvents++;
              syncStatus = 'connected';
              notifyListeners();
            }
          })
          .catch((err) => {
            console.warn('[SyncService] Firestore write error:', err);
          });
      } catch { }
    }

    // B. Via Firebase Realtime DB Web SDK
    const db = getFirebaseDb();
    if (db) {
      try {
        const stateRef = ref(db, 'sultan_restaurant/live_state');
        set(stateRef, payload).catch(() => { });
        const lastUpdatedRef = ref(db, 'sultan_restaurant/last_updated');
        set(lastUpdatedRef, now).catch(() => { });
      } catch { }
    }

    // C. Direct HTTP REST PUT (guaranteed to deliver across all platforms and networks if RTDB active)
    if (isRtdbAccessible) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (controller) {
        activePutAbortController = controller;
      }

      fetch(FIREBASE_REST_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {}),
      })
        .then(() => {
          if (broadcastSeq !== currentBroadcastSeq) return;
          fetch(FIREBASE_REST_LAST_UPDATED_URL, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(now),
          }).catch(() => { });

          lastSyncedAt = Date.now();
          totalSyncedEvents++;
          syncStatus = 'connected';
          notifyListeners();
        })
        .catch((err) => {
          if (err?.name === 'AbortError') return;
          console.warn('[SyncService] Firebase REST write error:', err);
        });
    }
  }
}

let immediateBroadcastPending = false;
/** Force immediate cloud broadcast without any debounce delay (coalesced across synchronous mutations) */
export function broadcastImmediately() {
  hasUnsyncedLocalChanges = true;
  if (debounceMutationTimer) {
    clearTimeout(debounceMutationTimer);
    debounceMutationTimer = null;
  }
  if (immediateBroadcastPending) return;
  immediateBroadcastPending = true;
  setTimeout(() => {
    immediateBroadcastPending = false;
    broadcastLocalState(true);
  }, 0);
}

export async function initSyncService() {
  if (isInitialized) return;
  isInitialized = true;

  // Lightweight Real-Time Financial-Only Owner Edition:
  // Strictly read-only ~6 KB Cloud Firestore stream (zero LAN discovery, zero 5 MB live_state pulls, zero writes).
  if (IS_OWNER_APP) {
    initOwnerLiveSync().catch(() => { });
    return;
  }

  // Public customer portal on Netlify / Cloud (4G/5G mobile phones scanning QR codes):
  // Skip all private LAN probes & live_state writes — hydrate lightweight public menu directly from Firestore!
  if (isCustomerPortalRoute() && isPublicCloudHost()) {
    syncStatus = 'connecting';
    notifyListeners();
    fetchPublicMenuFromCloud()
      .then((ok) => {
        if (ok) {
          isCloudConnected = true;
          syncStatus = 'connected';
          lastSyncedAt = Date.now();
          hasReceivedInitialSync = true;
          notifyListeners();
        }
      })
      .catch(() => { });
    return;
  }

  try {
    currentServerAddress = await resolveDefaultServerIp();
  } catch { }
  if (!isPublicCloudHost()) {
    ensurePosSettleOutboxAutoFlush();
    connectWebSocket();
    if (IS_CLOUD_FIREBASE_DISABLED) {
      // Immediate LAN-only bootstrap for Waiter APKs & LAN PC/Chrome browsers (ZERO Firebase reads/writes!)
      fetchInitialFirebaseState().catch(() => { });
      setTimeout(() => {
        hasReceivedInitialSync = true;
      }, 2000);
    }
    discoverLocalServerIp().catch(() => { });
    if (lanHttpPollTimer) clearInterval(lanHttpPollTimer);
    lanHttpPollTimer = setInterval(
      pollLocalLanFallback,
      IS_MASTER_ADMIN_APP ? 8000 : IS_NATIVE_LOCAL_ONLY ? 3500 : 2200
    );
    if (pendingFlushTimer) clearInterval(pendingFlushTimer);
    pendingFlushTimer = setInterval(() => {
      if (hasUnsyncedLocalChanges && !isApplyingRemoteUpdate) {
        broadcastLocalState(true);
      }
      // Auto-retry any queued POS bill settlements even while WebSocket stays open (zero overhead when empty)
      if (readPosSettleOutbox().length > 0) {
        flushPosSettleOutbox().catch(() => 0);
      }
    }, IS_NATIVE_LOCAL_ONLY ? 4500 : 4000);
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', () => {
        connectWebSocket(true);
        pollLocalLanFallback(true).catch(() => { });
        if (hasUnsyncedLocalChanges && !isApplyingRemoteUpdate) {
          broadcastLocalState(true);
        }
      });
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            lastWsReceivedAt = Date.now();
            if (ws && ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'PING' }));
              } catch {
                connectWebSocket(true);
              }
            } else {
              connectWebSocket(true);
            }
            pollLocalLanFallback(true).catch(() => { });
          }
        });
      }
    }
  }

  if (!IS_CLOUD_FIREBASE_DISABLED && isFirebaseConfigured) {
    let cloudFirebaseStarted = false;
    const startCloudFirebaseNow = () => {
      if (cloudFirebaseStarted) return;
      cloudFirebaseStarted = true;
      initFirebaseSync();
      // Only attach cloud orders listener & menu publish on native/LAN-master hubs, NOT on public cloud web tabs
      if (!isCustomerPortalRoute() && !isPublicCloudHost()) {
        startCloudOrdersListener(() => {
          broadcastImmediately();
        });
        setTimeout(() => {
          publishPublicMenuToCloud(true);
        }, 2000);
      }
    };

    // Public Cloud Web (sultanrestaurant.com.pk): NEVER execute Firebase reads/writes before staff login!
    // Prevents bots, crawlers, and unauthenticated /login or /portal visits from burning Firestore 50K daily reads.
    if (isPublicCloudHost() && !IS_MASTER_ADMIN_APP && !useAuthStore.getState().isAuthenticated) {
      const unsubAuth = useAuthStore.subscribe((authState) => {
        if (authState.isAuthenticated) {
          try { unsubAuth(); } catch { }
          startCloudFirebaseNow();
        }
      });
    } else {
      startCloudFirebaseNow();
    }
  }

  const triggerDebouncedBroadcast = () => {
    if (isApplyingRemoteUpdate || !hasReceivedInitialSync) return;
    if (useSettingsStore.getState().settings.autoSyncEnabled === false) return;
    if (debounceMutationTimer) clearTimeout(debounceMutationTimer);
    debounceMutationTimer = setTimeout(() => {
      broadcastLocalState();
    }, 180);
  };

  // Listen to local restaurant store mutations
  useRestaurantStore.subscribe(triggerDebouncedBroadcast);

  // Listen to operations store mutations
  useOpsStore.subscribe(triggerDebouncedBroadcast);

  // Listen to kitchen operations store mutations
  useKitchenStore.subscribe(triggerDebouncedBroadcast);

  // Listen to role and permissions store mutations
  useRoleStore.subscribe(triggerDebouncedBroadcast);

  // Listen to shift & cash drawer store mutations
  useShiftStore.subscribe(triggerDebouncedBroadcast);

  // Listen to system settings store mutations
  useSettingsStore.subscribe(triggerDebouncedBroadcast);
}

export async function forceSyncNow(): Promise<boolean> {
  if (hasUnsyncedLocalChanges && hasReceivedInitialSync && !isPublicCloudHost()) {
    broadcastLocalState(true);
  }
  // 1. Always try Local LAN Central Hub first (works 100% offline & online)
  let { httpUrl } = parseServerEndpoints(currentServerAddress);
  if (httpUrl) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), IS_MASTER_ADMIN_APP ? 800 : 1500) : null;
      const syncQuery = isKdsBrowserRoute()
        ? '?scope=tickets'
        : isPosOperationalRoute()
          ? '?scope=pos'
          : '';
      const res = await fetch(`${httpUrl}/api/sync${syncQuery}`, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (res.ok) {
        const serverState = await res.json();
        isLanConnected = true;
        applyRemoteStateSafely(serverState.state || serverState);
        reconnect();
        return true;
      }
    } catch { }
  }

  // 2. If current IP didn't answer, auto-discover LAN Server IP and retry (skip long LAN scan on Master Cloud 4G app)
  const discovered = IS_MASTER_ADMIN_APP ? null : await discoverLocalServerIp();
  if (discovered) {
    const endpoints = parseServerEndpoints(discovered);
    if (endpoints.httpUrl) {
      try {
        const res = await fetch(`${endpoints.httpUrl}/api/sync`);
        if (res.ok) {
          const serverState = await res.json();
          isLanConnected = true;
          applyRemoteStateSafely(serverState.state || serverState);
          return true;
        }
      } catch { }
    }
  }

  // 3. Fallback to Cloud Firestore / Firebase Realtime DB ONLY on Cloud/Remote Hosts & Master Admin Cloud APK (NEVER on LAN terminals!)
  if (!IS_CLOUD_FIREBASE_DISABLED && isFirebaseConfigured) {
    const firestoreDb = getFirestoreDb();
    if (firestoreDb) {
      try {
        // Hydrate dedicated tamper-proof cloud_summary doc (never overwritten by old CLIENT_UPDATE tabs)
        getDoc(doc(firestoreDb, 'sultan_restaurant', 'cloud_summary'))
          .then((sumSnap) => {
            if (!sumSnap.exists()) return;
            const sData = sumSnap.data();
            if (sData?.cloudArchiveSummary && typeof sData.cloudArchiveSummary === 'object') {
              useCloudSummaryStore.getState().setSummary(sData.cloudArchiveSummary);
            }
            if (Array.isArray(sData?.playlandTickets) && sData.playlandTickets.length > 0) {
              usePlaylandStore.getState().hydrateFromServerState?.({
                playlandTickets: sData.playlandTickets,
              });
            }
          })
          .catch(() => { });

        const docSnap = await getDoc(doc(firestoreDb, 'sultan_restaurant', 'live_state'));
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data?.state) {
            isCloudConnected = true;
            syncStatus = 'connected';
            lastSyncedAt = Date.now();
            notifyListeners();
            applyRemoteStateSafely(data.state, data.packetId, data.timestamp);
            return true;
          }
        }
      } catch (err) {
        console.warn('[SyncService] Firestore forceSync error:', err);
      }
    }

    try {
      const res = await fetch(FIREBASE_REST_URL);
      if (res.ok) {
        const data = await res.json();
        if (data?.state) {
          isCloudConnected = true;
          syncStatus = 'connected';
          lastSyncedAt = Date.now();
          notifyListeners();
          applyRemoteStateSafely(data.state, data.packetId, data.timestamp);
          return true;
        }
      }
    } catch (err) {
      console.warn('[SyncService] Firebase forceSync error:', err);
    }
  }

  reconnect();
  return false;
}

const POS_SETTLE_OUTBOX_KEY = '@sultan_pos_settle_outbox_v1';
const POS_SETTLE_OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PosSettleOutboxJob {
  jobId: string;
  createdAt: number;
  payload: Record<string, any>;
}

let memoryPosSettleOutbox: PosSettleOutboxJob[] = [];
let activeFlushSettlePromise: Promise<number> | null = null;
let settleOutboxIntervalStarted = false;

function readPosSettleOutbox(): PosSettleOutboxJob[] {
  const now = Date.now();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(POS_SETTLE_OUTBOX_KEY);
      if (!raw) return memoryPosSettleOutbox;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      const fresh = arr.filter((x: any) => {
        if (!x || !x.jobId || !x.payload?.invoice?.id) return false;
        const ts = Number(x.createdAt || x.payload?.invoice?.timeSettled || 0);
        return ts > 0 && now - ts < POS_SETTLE_OUTBOX_MAX_AGE_MS;
      });
      if (fresh.length !== arr.length) {
        try {
          window.localStorage.setItem(POS_SETTLE_OUTBOX_KEY, JSON.stringify(fresh));
        } catch { }
      }
      memoryPosSettleOutbox = fresh;
      return fresh;
    }
  } catch { }
  return memoryPosSettleOutbox.filter((x) => {
    const ts = Number(x?.createdAt || x?.payload?.invoice?.timeSettled || 0);
    return Boolean(x && x.jobId && x.payload?.invoice?.id && ts > 0 && now - ts < POS_SETTLE_OUTBOX_MAX_AGE_MS);
  });
}

function writePosSettleOutbox(jobs: PosSettleOutboxJob[]) {
  const clean = (jobs || []).slice(-100);
  memoryPosSettleOutbox = clean;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(POS_SETTLE_OUTBOX_KEY, JSON.stringify(clean));
      } catch {
        // QuotaExceededError self-heal: free recoverable heavy cache so critical paid-bill outbox NEVER drops!
        try {
          window.localStorage.removeItem('kitchen-storage');
          window.localStorage.setItem(POS_SETTLE_OUTBOX_KEY, JSON.stringify(clean));
        } catch { }
      }
    }
  } catch { }
}

export function getPendingPosSettleJobs(): PosSettleOutboxJob[] {
  return readPosSettleOutbox();
}

export function hasPendingPosSettleForTable(tableId?: string | null, remoteOccTs = 0): boolean {
  if (!tableId) return false;
  return readPosSettleOutbox().some((j) => {
    if (!j?.payload || j.payload.isSplitBill || String(j.payload.tableId || '') !== String(tableId)) return false;
    if (remoteOccTs <= 0) return true;
    const settleTs = Math.max(Number(j.createdAt || 0), Number(j.payload?.invoice?.timeSettled || 0));
    return settleTs >= remoteOccTs;
  });
}

function enqueuePosSettleJob(payload: Record<string, any>): PosSettleOutboxJob {
  const invoiceId = String(payload?.invoice?.id || '').trim();
  const job: PosSettleOutboxJob = {
    jobId: `settle_${invoiceId || Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
    payload,
  };
  const existing = readPosSettleOutbox().filter(
    (j) => j && String(j.payload?.invoice?.id || '') !== invoiceId
  );
  writePosSettleOutbox([...existing, job]);
  ensurePosSettleOutboxAutoFlush();
  return job;
}

function removePosSettleJobByInvoiceId(invoiceId?: string) {
  if (!invoiceId) return;
  const current = readPosSettleOutbox();
  const next = current.filter((j) => j && String(j.payload?.invoice?.id || '') !== String(invoiceId));
  if (next.length !== current.length) {
    writePosSettleOutbox(next);
  }
}

export function ensurePosSettleOutboxAutoFlush() {
  if (settleOutboxIntervalStarted) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  settleOutboxIntervalStarted = true;
  window.addEventListener('online', () => {
    flushPosSettleOutbox().catch(() => 0);
  });
  setInterval(() => {
    if (readPosSettleOutbox().length > 0) {
      flushPosSettleOutbox().catch(() => 0);
    }
  }, 3000);
}

function buildLanCandidateUrls(): string[] {
  const { httpUrl } = parseServerEndpoints(currentServerAddress);
  return Array.from(
    new Set(
      [
        httpUrl,
        typeof window !== 'undefined' && window.location?.hostname && !isPublicCloudHostname(window.location.hostname)
          ? `http://${window.location.hostname}:${SERVER_PORT}`
          : '',
        `http://192.168.1.10:${SERVER_PORT}`,
      ].filter(Boolean)
    )
  );
}

export interface PosSettleResult {
  reachedServer: boolean;
  ok: boolean;
  duplicateBlocked?: boolean;
  message?: string;
  invoice?: any;
  table?: any;
  rejected?: boolean;
  offlineQueued?: boolean;
}

async function sendSettleBillRequest(payload: Record<string, any>): Promise<PosSettleResult> {
  if (isCustomerPortalRoute() && isPublicCloudHost()) {
    return { reachedServer: false, ok: false, offlineQueued: true };
  }
  const candidates = buildLanCandidateUrls();
  for (const base of candidates) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
      const res = await fetch(`${base.replace(/\/+$/, '')}/api/pos/settle-bill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      const data = await res.json().catch(() => null);
      if (res.ok || res.status === 409) {
        if (data?.timestamp && Number(data.timestamp) > lastServerKnownUpdated) {
          lastServerKnownUpdated = Number(data.timestamp);
        }
        return {
          reachedServer: true,
          ok: !data?.duplicateBlocked && Boolean(data?.success !== false),
          duplicateBlocked: Boolean(data?.duplicateBlocked),
          message: data?.message,
          invoice: data?.invoice,
          table: data?.table,
        };
      }
      if (res.status === 400 || res.status === 422) {
        return {
          reachedServer: true,
          ok: false,
          rejected: true,
          message: data?.error || data?.message || 'Rejected by server',
        };
      }
    } catch { }
  }
  return { reachedServer: false, ok: false, offlineQueued: true };
}

/** Flush any offline queued POS bill settlements to Master Server in chronological order */
export async function flushPosSettleOutbox(): Promise<number> {
  if (activeFlushSettlePromise) return activeFlushSettlePromise;
  const run = async (): Promise<number> => {
    const queue = readPosSettleOutbox().sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
    if (queue.length === 0) return 0;
    for (const job of queue) {
      const res = await sendSettleBillRequest(job.payload);
      if (!res.reachedServer) {
        break;
      }
      const origId = String(job.payload?.invoice?.id || '');
      removePosSettleJobByInvoiceId(origId);
      if (res.duplicateBlocked && origId) {
        try {
          useRestaurantStore.getState().removeRejectedInvoice(origId);
        } catch { }
      } else if (res.ok && res.invoice && res.invoice.id && origId && res.invoice.id !== origId) {
        // Server re-minted collision ID (e.g. two cashiers offline picked same daily sequence)
        try {
          useRestaurantStore.setState((s) => ({
            invoices: [
              res.invoice,
              ...(s.invoices || []).filter((inv) => inv && inv.id !== origId && inv.id !== res.invoice.id),
            ],
          }));
        } catch { }
      }
    }
    return readPosSettleOutbox().length;
  };
  activeFlushSettlePromise = run().finally(() => {
    activeFlushSettlePromise = null;
  });
  return activeFlushSettlePromise;
}

/** Enqueues settlement in durable local outbox BEFORE sending so router drops NEVER lose paid invoices */
export async function postPosSettleWithOutbox(payload: Record<string, any>): Promise<PosSettleResult> {
  enqueuePosSettleJob(payload);
  const res = await sendSettleBillRequest(payload);
  if (res.reachedServer) {
    removePosSettleJobByInvoiceId(String(payload?.invoice?.id || ''));
    if (res.duplicateBlocked && payload?.invoice?.id) {
      try {
        useRestaurantStore.getState().removeRejectedInvoice(String(payload.invoice.id));
      } catch { }
    } else if (res.ok && res.invoice && res.invoice.id && payload?.invoice?.id && res.invoice.id !== payload.invoice.id) {
      try {
        useRestaurantStore.setState((s) => ({
          invoices: [
            res.invoice,
            ...(s.invoices || []).filter((inv) => inv && inv.id !== payload.invoice.id && inv.id !== res.invoice.id),
          ],
        }));
      } catch { }
    }
  } else {
    // Immediate short retry in case of a brief Wi-Fi/router blip (periodic timer also keeps retrying until confirmed)
    setTimeout(() => {
      flushPosSettleOutbox().catch(() => 0);
    }, 3000);
  }
  return res;
}

/** Sends an atomic POS command (e.g. /api/pos/mark-billed or /api/pos/release-table) directly to the Master LAN Hub */
export async function postPosAtomicEndpoint(path: string, body: Record<string, any>): Promise<boolean> {
  if (isCustomerPortalRoute() && isPublicCloudHost()) return false;
  const candidates = buildLanCandidateUrls();
  for (const base of candidates) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;
      const res = await fetch(`${base.replace(/\/+$/, '')}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.timestamp && Number(data.timestamp) > lastServerKnownUpdated) {
          lastServerKnownUpdated = Number(data.timestamp);
        }
        return true;
      }
    } catch { }
  }
  return false;
}

/** Sends an atomic Supplier / PurchaseOrder / SupplierPayment (Khata) update directly to Master Server + broadcasts immediately */
export function pushSupplierAtomicToServer(payload: {
  suppliers?: any[];
  purchaseOrders?: any[];
  supplierPayments?: any[];
  expenses?: any[];
  deletedRecordIds?: string[];
  inventoryItems?: any[];
  stockMovements?: any[];
}): void {
  try {
    const base = getActiveServerHttpUrl().replace(/\/+$/, '');
    if (base) {
      fetch(`${base}/api/ops/supplier-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    }
  } catch { }
  try {
    broadcastImmediately();
  } catch { }
}
