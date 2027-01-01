import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import FullscreenButton from '../../components/FullscreenButton';
import OrderSlip, { printOrderSlip } from '../../components/OrderSlip';
import StationPrinterModal from '../../components/StationPrinterModal';
import SyncStatusBadge from '../../components/SyncStatusBadge';
import { isFirebaseConfigured } from '../../services/firebase';
import { broadcastImmediately, getActiveServerHttpUrl, markApplyingRemoteUpdate, parseServerEndpoints } from '../../services/syncService';
import { resolveMenuCatalogStation } from '../../utils/stationRouting';
import {
  computeStationSequenceGaps,
  formatStationTicketCode,
  getTicketStationSeq,
  RecoveredSeqReport,
  StationSequenceStatusResponse,
} from '../../utils/kotSequenceTracker';
import { useAuthStore } from '../../store/authStore';
import { useOpsStore } from '../../store/opsStore';
import { Ticket, useRestaurantStore } from '../../store/restaurantStore';
import { useSettingsStore } from '../../store/settingsStore';
import {
  enqueueKdsAutoPrint,
  markKdsTicketPrinted,
  getKdsAutoPrintEnabled,
  printKdsTestSlip,
  seedExistingKdsTicketsAsPrinted,
  setKdsAutoPrintEnabled,
} from '../../utils/kdsAutoPrint';

// Dual-Tone Audio Chime using Web Audio API
function playKitchenChime(isAddOn: boolean = false) {
  if (useSettingsStore.getState().settings.kdsSoundAlerts === false) return;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          ctx.resume();
        }
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);

        if (isAddOn) {
          // Energetic 3-tone rapid ascending alert for Add-on order
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(587.33, now); // D5
          osc.frequency.setValueAtTime(880, now + 0.12); // A5
          osc.frequency.setValueAtTime(1174.66, now + 0.24); // D6
          gain.gain.setValueAtTime(0.35, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
          osc.start(now);
          osc.stop(now + 0.65);
        } else {
          // Warm 2-tone restaurant chime for new regular order
          osc.type = 'sine';
          osc.frequency.setValueAtTime(523.25, now); // C5
          osc.frequency.setValueAtTime(659.25, now + 0.15); // E5
          gain.gain.setValueAtTime(0.3, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
          osc.start(now);
          osc.stop(now + 0.55);
        }
      }
    } catch (e) {
      // AudioContext could require initial user gesture
    }
  }
}

export default function KitchenDisplayScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isMobile = width < 768;
  const tickets = useRestaurantStore((state) => state.tickets);
  const menuItems = useRestaurantStore((state) => state.menuItems);
  const systemSettings = useSettingsStore((s) => s.settings);
  const toggleItem = useRestaurantStore((state) => state.toggleTicketItem);
  const bumpTicket = useRestaurantStore((state) => state.bumpTicket);
  const updateTicketStatus = useRestaurantStore((state) => state.updateTicketStatus);
  const startCookingTicket = useRestaurantStore((state) => state.startCookingTicket);
  const markItemReady = useRestaurantStore((state) => state.markItemReady);
  const markItemServed = useRestaurantStore((state) => state.markItemServed);
  const [activeFilter, setActiveFilter] = useState<'all' | 'pending' | 'cooking' | 'ready' | 'addons' | 'served'>('all');
  const stationFilter: 'main' = 'main';
  const [now, setNow] = useState(() => Date.now());
  const [latestAlert, setLatestAlert] = useState<{
    id: string;
    tableName: string;
    isAddOn: boolean;
    roundNumber?: number;
    itemCount: number;
    server: string;
  } | null>(null);

  const [printingTicket, setPrintingTicket] = useState<Ticket | null>(null);
  const [autoPrintEnabled, setAutoPrintEnabled] = useState<boolean>(() => getKdsAutoPrintEnabled('main'));
  const autoPrintRef = useRef<boolean>(autoPrintEnabled);
  const [lastAutoPrintedTicket, setLastAutoPrintedTicket] = useState<string | null>(null);
  const [showPrinterModal, setShowPrinterModal] = useState(false);
  const [printerStatus, setPrinterStatus] = useState<{ online: boolean; label: string }>({
    online: true,
    label: 'Kitchen Printer',
  });
  const [seqStatus, setSeqStatus] = useState<StationSequenceStatusResponse | null>(null);
  const [gapReports, setGapReports] = useState<RecoveredSeqReport[]>([]);
  const [dismissedGapKeys, setDismissedGapKeys] = useState<Set<string>>(() => new Set());
  const [recoveringGaps, setRecoveringGaps] = useState(false);
  const lastGapCheckRef = useRef<number>(0);
  const ackedSeqsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const pollPrinter = async () => {
      try {
        const base = (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin && !window.location.origin.includes('netlify.app') && !window.location.origin.includes('sultanrestaurant.com.pk'))
          ? window.location.origin
          : getActiveServerHttpUrl();
        const res = await fetch(`${base}/api/print/status?station=main`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        const k = data?.kitchen;
        if (!k?.config) return;
        if (k.config.mode === 'agent') {
          const isOnline = !!k.agent?.online;
          setPrinterStatus({
            online: isOnline,
            label: isOnline
              ? `Kitchen: ${k.agent.activePrinter || 'POS-80'}`
              : 'Kitchen Offline',
          });
        } else if (k.config.mode === 'network') {
          setPrinterStatus({
            online: !!k.config.host,
            label: k.config.host ? `LAN ${k.config.host}` : 'Set Kitchen IP',
          });
        } else {
          setPrinterStatus({
            online: k.config.mode !== 'disabled',
            label: `Kitchen: ${k.config.printerName || 'POS-80'}`,
          });
        }
      } catch {}
    };
    pollPrinter();
    const t = setInterval(pollPrinter, 12000);
    return () => clearInterval(t);
  }, []);

  const toggleAutoPrint = () => {
    setAutoPrintEnabled((prev) => {
      const next = !prev;
      autoPrintRef.current = next;
      setKdsAutoPrintEnabled('main', next);
      return next;
    });
  };

  // Kitchen Inventory Modal state
  const [showInventoryModal, setShowInventoryModal] = useState(false);
  const [inventorySearch, setInventorySearch] = useState('');
  const [inventoryCategory, setInventoryCategory] = useState('All');
  const inventory = useOpsStore((s) => s.inventory);

  const kitchenCategories = ['All', 'Meat', 'Produce', 'Spices', 'Grains', 'Dairy', 'Pantry', 'Packaging'];

  const filteredKitchenInventory = useMemo(() => {
    return (inventory || []).filter((item) => {
      if (!item) return false;
      const isJuiceItem = item.category === 'Juice & Fruits' || item.category === 'Beverages';
      if (isJuiceItem && !(item.name || '').toLowerCase().includes('water') && !(item.name || '').toLowerCase().includes('tea')) {
        return false;
      }
      if (inventoryCategory !== 'All' && item.category !== inventoryCategory) {
        return false;
      }
      if (inventorySearch.trim()) {
        const q = inventorySearch.toLowerCase();
        const matchesName = (item.name || '').toLowerCase().includes(q);
        const matchesUrdu = (item.urduName || '').toLowerCase().includes(q);
        const matchesCode = (item.itemCode || '').toLowerCase().includes(q);
        const matchesLoc = (item.location || '').toLowerCase().includes(q);
        return matchesName || matchesUrdu || matchesCode || matchesLoc;
      }
      return true;
    });
  }, [inventory, inventoryCategory, inventorySearch]);

  const lowStockCount = useMemo(() => {
    return (inventory || []).filter((item) => {
      if (!item) return false;
      const isJuiceItem = item.category === 'Juice & Fruits' || item.category === 'Beverages';
      if (isJuiceItem) return false;
      return item.stock <= item.threshold;
    }).length;
  }, [inventory]);

  const handleLogout = () => {
    const doLogout = () => {
      useAuthStore.getState().logout();
      router.replace('/login');
    };

    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm('Are you sure you want to log out of Kitchen KDS?')) {
        doLogout();
      }
    } else {
      Alert.alert('Logout Kitchen KDS', 'Are you sure you want to log out of the Kitchen Display?', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Logout', style: 'destructive', onPress: doLogout },
      ]);
    }
  };

  // Track seen tickets to trigger notification & hands-free auto-print on newly incoming tickets
  const seenTicketIdsRef = useRef<Set<string>>(new Set((tickets || []).filter((t) => !!t && !!t.id).map((t) => t.id)));
  const isInitialMount = useRef(true);
  const mountedAtRef = useRef<number>(Date.now());
  const initialSyncDoneRef = useRef(false);

  // Seed already-cached tickets as printed on initial mount so reopening KDS never reprints old orders
  useEffect(() => {
    seedExistingKdsTicketsAsPrinted('main', tickets || []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // KOT-Only Browser Print Guard: prevent Chrome from ever printing KDS webpage screenshots to POS-80
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') return;
    const styleId = 'sultan-kds-block-browser-print';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      styleEl.textContent = '@media print { html, body { display: none !important; visibility: hidden !important; } }';
      document.head.appendChild(styleEl);
    }
    const origPrint = window.print;
    try {
      (window as any).print = () => {
        console.warn('[Kitchen KDS] Blocked browser window.print() — use Dedicated Thermal Print Agent.');
      };
    } catch {}
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'p') {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      try {
        (window as any).print = origPrint;
      } catch {}
      try {
        const el = document.getElementById(styleId);
        if (el) el.remove();
      } catch {}
    };
  }, []);

  // Auto-clear last printed badge after 6 seconds
  useEffect(() => {
    if (!lastAutoPrintedTicket) return;
    const t = setTimeout(() => setLastAutoPrintedTicket(null), 6000);
    return () => clearTimeout(t);
  }, [lastAutoPrintedTicket]);

  // Live ticking clock (1s) so KOT countdown timer and elapsed-time colors refresh in real-time
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const lastTicketMutationRef = useRef<number>(0);

  // Initial sync & Auto-Reconnecting Real-Time WebSocket with timeout & dead-socket watchdog
  useEffect(() => {
    let unmounted = false;
    let socket: WebSocket | null = null;
    let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let wsPingTimer: ReturnType<typeof setInterval> | null = null;
    let lastWsActivityAt = Date.now();
    let isFetchingLive = false;

    const fetchWithTimeout = async (url: string, timeoutMs = 2500) => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        return await fetch(url, {
          cache: 'no-store',
          ...(controller ? { signal: controller.signal } : {}),
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const fetchSequenceStatus = async () => {
      try {
        const baseHttpUrl = getActiveServerHttpUrl();
        const sRes = await fetchWithTimeout(`${baseHttpUrl}/api/kot/sequence-status?station=main`, 2500);
        if (sRes.ok && !unmounted) {
          const sData = await sRes.json();
          if (sData?.success) setSeqStatus(sData);
        }
      } catch { }
    };

    // Fetch active kitchen tickets from central sync hub
    const fetchLiveTickets = async () => {
      fetchSequenceStatus();
      // Skip poll response if chef just clicked Start Cooking / Mark Ready / Mark Dispatched within last 2.5s
      if (isFetchingLive || Date.now() - lastTicketMutationRef.current < 2500) return;
      isFetchingLive = true;
      try {
        const baseHttpUrl = getActiveServerHttpUrl();
        // 1. Fetch lightweight tickets-only slice from local sync endpoint (cuts 5.5MB poll down to ~18KB gzipped!)
        const res = await fetchWithTimeout(`${baseHttpUrl}/api/sync?scope=tickets`, 2800);
        if (res.ok && Date.now() - lastTicketMutationRef.current >= 2500) {
          const data = await res.json();
          if (data && Array.isArray(data.tickets)) {
            if (!initialSyncDoneRef.current) {
              initialSyncDoneRef.current = true;
              const historical = (data.tickets as Ticket[]).filter(
                (t) => t && t.id && (t.timePlaced || 0) < mountedAtRef.current - 60000
              );
              historical.forEach((t) => seenTicketIdsRef.current.add(t.id));
              seedExistingKdsTicketsAsPrinted('main', historical);
            }
            markApplyingRemoteUpdate(400);
            useRestaurantStore.getState().syncFromServer({ tickets: data.tickets });
          }
        }
      } catch (_) { } finally {
        isFetchingLive = false;
      }
    };

    fetchLiveTickets();
    const pollInterval = setInterval(fetchLiveTickets, 3000);

    // 2. Auto-reconnecting WebSocket stream + 6.5s dead-socket watchdog
    const connectWs = () => {
      if (unmounted) return;
      if (wsPingTimer) {
        clearInterval(wsPingTimer);
        wsPingTimer = null;
      }
      try {
        const { wsUrl } = parseServerEndpoints(getActiveServerHttpUrl());
        const kdsWsUrl = `${wsUrl}${wsUrl.includes('?') ? '&' : '?'}role=kds`;
        socket = new WebSocket(kdsWsUrl);
        socket.onopen = () => {
          lastWsActivityAt = Date.now();
          fetchLiveTickets();
          wsPingTimer = setInterval(() => {
            if (!socket || socket.readyState !== WebSocket.OPEN) return;
            if (Date.now() - lastWsActivityAt > 6500) {
              try { socket.close(); } catch { }
              return;
            }
            try { socket.send(JSON.stringify({ type: 'PING' })); } catch { }
          }, 2500);
        };
        socket.onmessage = (event) => {
          lastWsActivityAt = Date.now();
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'PONG') return;
            if (msg.type === 'NEW_ORDER_ALERT' && msg.ticket) {
              const incomingTicket = msg.ticket as Ticket;
              const wasSeen = !!(incomingTicket.id && seenTicketIdsRef.current.has(incomingTicket.id));
              if (incomingTicket.id) seenTicketIdsRef.current.add(incomingTicket.id);
              const currentTickets = useRestaurantStore.getState().tickets || [];
              const existing = currentTickets.find((t: Ticket) => t.id === incomingTicket.id);
              if (!existing || (!existing.kitchenKotSeq && incomingTicket.kitchenKotSeq)) {
                markApplyingRemoteUpdate(400);
                useRestaurantStore.getState().syncFromServer({
                  tickets: [incomingTicket, ...currentTickets.filter((t: Ticket) => t.id !== incomingTicket.id)],
                });
              }
              if (!wasSeen) {
                const catalog = useRestaurantStore.getState().menuItems || [];
                const stationItems = (incomingTicket.items || []).filter(
                  (it: any) => resolveMenuCatalogStation(it, catalog, true) === 'main'
                );
                if (stationItems.length > 0) {
                  playKitchenChime(!!incomingTicket.isAddOn);
                  setLatestAlert({
                    id: formatStationTicketCode(incomingTicket, 'main'),
                    tableName: incomingTicket.tableName,
                    isAddOn: !!incomingTicket.isAddOn,
                    roundNumber: incomingTicket.roundNumber,
                    itemCount: stationItems.reduce((s: number, it: any) => s + (it.qty || 1), 0),
                    server: incomingTicket.server,
                  });
                  enqueueKdsAutoPrint(incomingTicket, 'main', {
                    enabled: autoPrintRef.current,
                    onPrinted: (id) => setLastAutoPrintedTicket(id),
                  });
                }
              }
              fetchSequenceStatus();
            } else if (msg.type === 'SERVER_BROADCAST' && Array.isArray(msg?.state?.tickets)) {
              if (Date.now() - lastTicketMutationRef.current >= 2500) {
                markApplyingRemoteUpdate(400);
                useRestaurantStore.getState().syncFromServer({ tickets: msg.state.tickets });
              }
              if (msg?.state?.kotSequenceState) {
                const kss = msg.state.kotSequenceState;
                setSeqStatus({
                  success: true,
                  shiftId: kss.shiftId || null,
                  shiftStartedAt: kss.shiftStartedAt || 0,
                  kitchenSeq: Number(kss.kitchenSeq || 0),
                  juiceSeq: Number(kss.juiceSeq || 0),
                  currentSeq: Number(kss.kitchenSeq || 0),
                  ledger: Array.isArray(kss.ledger?.main) ? kss.ledger.main : [],
                });
              }
            } else if (msg.type === 'ORDER_STATUS_CHANGED') {
              const currentTickets = useRestaurantStore.getState().tickets || [];
              const updated = currentTickets.map((t: Ticket) => {
                if ((t as any).orderId === msg.orderId || (t as any).orderNumber === msg.orderNumber) {
                  const s = msg.status === 'READY' || msg.status === 'READY_FOR_PICKUP' ? 'ready' : (msg.status === 'SERVED' || msg.status === 'DELIVERED' ? 'served' : 'cooking');
                  return { ...t, status: s as any };
                }
                return t;
              });
              markApplyingRemoteUpdate(400);
              useRestaurantStore.getState().syncFromServer({ tickets: updated });
            } else if (msg.type === 'KOT_DELIVERY_UPDATE' && msg.ticketId && msg.kotDelivery) {
              const currentTickets = useRestaurantStore.getState().tickets || [];
              const updated = currentTickets.map((t: Ticket) =>
                t && t.id === msg.ticketId ? { ...t, kotDelivery: msg.kotDelivery } : t
              );
              markApplyingRemoteUpdate(400);
              useRestaurantStore.getState().syncFromServer({ tickets: updated });
            } else if (msg.type === 'TICKET_AUTO_PRINTED' && msg.ticketId && (!msg.station || msg.station === 'main' || msg.station === 'all')) {
              setLastAutoPrintedTicket(msg.ticketId);
              seenTicketIdsRef.current.add(msg.ticketId);
              markKdsTicketPrinted('main', { id: msg.ticketId } as any);
            }
          } catch (e) { }
        };
        socket.onclose = () => {
          if (wsPingTimer) {
            clearInterval(wsPingTimer);
            wsPingTimer = null;
          }
          if (!unmounted) {
            wsReconnectTimer = setTimeout(connectWs, 1800);
          }
        };
      } catch (e) {
        if (!unmounted) {
          wsReconnectTimer = setTimeout(connectWs, 2000);
        }
      }
    };
    connectWs();

    const handleOnline = () => {
      fetchLiveTickets();
      if (!socket || socket.readyState !== WebSocket.OPEN) connectWs();
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', handleOnline);
    }

    return () => {
      unmounted = true;
      clearInterval(pollInterval);
      if (wsPingTimer) clearInterval(wsPingTimer);
      if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', handleOnline);
      }
      if (socket) {
        try { socket.close(); } catch (e) { }
      }
    };
  }, []);

  // Watch for new tickets arriving in local store to trigger audio chime & hands-free auto-print
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }

    const newlyAdded = (tickets || []).filter((t) => {
      if (!t || !t.id) return false;
      if (seenTicketIdsRef.current.has(t.id)) return false;
      const items = Array.isArray(t.items) ? t.items : [];
      const matchingItems = items.filter((i) => resolveMenuCatalogStation(i, menuItems, true) === stationFilter);
      const stationStatus = (t.stationStatuses && t.stationStatuses[stationFilter]) ? t.stationStatuses[stationFilter]! : t.status;
      return matchingItems.length > 0 && (stationStatus === 'pending' || stationStatus === 'cooking');
    });

    (tickets || []).forEach((t) => {
      if (t?.id) seenTicketIdsRef.current.add(t.id);
    });

    if (newlyAdded.length > 0) {
      // Queue ALL newly arrived tickets sequentially (oldest first) so rapid rush orders never drop a slip
      const ordered = [...newlyAdded].sort((a, b) => (a.timePlaced || 0) - (b.timePlaced || 0));
      ordered.forEach((t) => {
        enqueueKdsAutoPrint(t, 'main', {
          enabled: autoPrintRef.current,
          onPrinted: (id) => setLastAutoPrintedTicket(id),
        });
      });

      const newest = ordered[ordered.length - 1];
      const isAddOn = !!newest.isAddOn;

      playKitchenChime(isAddOn);

      const items = Array.isArray(newest.items) ? newest.items : [];
      const stationItemCount = items
        .filter((i) => (i?.station || 'main') === stationFilter)
        .reduce((sum, it) => sum + (it?.qty || 0), 0);

      setLatestAlert({
        id: newest.id,
        tableName: newest.tableName,
        isAddOn,
        roundNumber: newest.roundNumber,
        itemCount: stationItemCount,
        server: newest.server,
      });

      const timer = setTimeout(() => {
        setLatestAlert(null);
      }, 8000);

      return () => clearTimeout(timer);
    }
  }, [tickets]);

  // Deduplicate tickets by ID and orderId / orderNumber so the kitchen never sees duplicate cards
  const uniqueTickets = useMemo(() => {
    const seenIds = new Set<string>();
    const seenOrderKeys = new Map<string, Ticket>();
    const withoutOrder: Ticket[] = [];

    for (const t of tickets || []) {
      if (!t || !t.id || seenIds.has(t.id)) continue;
      seenIds.add(t.id);
      const orderKey = t.orderId
        ? `oid_${t.orderId}`
        : (t.orderNumber ? `onum_${t.orderNumber}` : null);

      if (!orderKey) {
        withoutOrder.push(t);
        continue;
      }

      const existing = seenOrderKeys.get(orderKey);
      if (!existing) {
        seenOrderKeys.set(orderKey, t);
      } else {
        const STATUS_RANK: Record<string, number> = { pending: 0, cooking: 1, ready: 2, served: 3 };
        const extRank = STATUS_RANK[existing.status] ?? 0;
        const curRank = STATUS_RANK[t.status] ?? 0;
        if (curRank > extRank) {
          seenOrderKeys.set(orderKey, t);
        } else if (curRank === extRank) {
          const existingCount = Array.isArray(existing.items) ? existing.items.length : 0;
          const currentCount = Array.isArray(t.items) ? t.items.length : 0;
          if (currentCount > existingCount || (t.timePlaced || 0) > (existing.timePlaced || 0)) {
            seenOrderKeys.set(orderKey, t);
          }
        }
      }
    }
    return [...seenOrderKeys.values(), ...withoutOrder];
  }, [tickets]);

  const autoRouteBev = systemSettings.kdsAutoRouteBeverages !== false;
  const stationTickets = uniqueTickets
    .filter((t) => !!t && Array.isArray(t.items))
    .map((t) => {
      const items = Array.isArray(t.items) ? t.items : [];
      const matchingItems = items.filter((i) => resolveMenuCatalogStation(i, menuItems, autoRouteBev) === stationFilter);
      const allMatchingServed = matchingItems.length > 0 && matchingItems.every((i) => i.itemStatus === 'served');
      const allMatchingReady = matchingItems.length > 0 && matchingItems.every((i) => i.itemStatus === 'ready' || i.itemStatus === 'served' || i.completed);
      const explicitStationStatus = t.stationStatuses && t.stationStatuses[stationFilter];
      let stationStatus: Ticket['status'] = explicitStationStatus ? explicitStationStatus : t.status;
      if (t.status === 'served' || allMatchingServed || explicitStationStatus === 'served') {
        stationStatus = 'served';
      } else if (allMatchingReady) {
        stationStatus = 'ready';
      }

      return { ...t, items: matchingItems, stationStatus };
    })
    .filter((t) => Array.isArray(t.items) && t.items.length > 0);

  const activeTickets = stationTickets.filter((t) => t.stationStatus === 'pending' || t.stationStatus === 'cooking' || t.stationStatus === 'ready');
  const pendingCount = stationTickets.filter((t) => t.stationStatus === 'pending').length;
  const cookingCount = stationTickets.filter((t) => t.stationStatus === 'cooking').length;
  const readyCount = stationTickets.filter((t) => t.stationStatus === 'ready').length;
  const servedCount = stationTickets.filter((t) => t.stationStatus === 'served').length;
  const addOnsCount = stationTickets.filter((t) => t.isAddOn && (t.stationStatus === 'pending' || t.stationStatus === 'cooking')).length;

  const filteredTickets = stationTickets.filter((t) => {
    if (activeFilter === 'pending') return t.stationStatus === 'pending';
    if (activeFilter === 'cooking') return t.stationStatus === 'cooking';
    if (activeFilter === 'ready') return t.stationStatus === 'ready';
    if (activeFilter === 'served') return t.stationStatus === 'served';
    if (activeFilter === 'addons') return t.isAddOn && (t.stationStatus === 'pending' || t.stationStatus === 'cooking');
    return t.stationStatus === 'pending' || t.stationStatus === 'cooking' || t.stationStatus === 'ready';
  });

  // Sort newest first so new orders appear at Column 1 and push earlier orders forward! (Never blocked by sequence gaps)
  const sortedTickets = [...filteredTickets].sort((a, b) => (b.timePlaced || 0) - (a.timePlaced || 0));

  const seqGapInfo = useMemo(
    () =>
      computeStationSequenceGaps({
        station: 'main',
        stationTickets,
        serverSeqStatus: seqStatus,
        dismissedKeys: dismissedGapKeys,
      }),
    [stationTickets, seqStatus, dismissedGapKeys]
  );

  const triggerGapRecovery = async (seqsToRecover: number[], force = false) => {
    if (seqsToRecover.length === 0) {
      setGapReports([]);
      return;
    }
    if (!force && Date.now() - lastGapCheckRef.current < 4000) return;
    lastGapCheckRef.current = Date.now();
    setRecoveringGaps(true);
    try {
      const baseHttpUrl = getActiveServerHttpUrl().replace(/\/+$/, '');
      const res = await fetch(`${baseHttpUrl}/api/kot/recover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          station: 'main',
          missingSeqs: seqsToRecover,
          shiftId: seqGapInfo.shiftId,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const recoveredList: RecoveredSeqReport[] = Array.isArray(data?.recovered) ? data.recovered : [];
        const existingTickets = useRestaurantStore.getState().tickets || [];
        const existingIdSet = new Set(existingTickets.map((t) => t?.id).filter(Boolean));
        const restoredTickets = recoveredList
          .filter((r) => r.found && r.ticket && !r.ticket.isSettled && r.ledgerEntry?.status !== 'cancelled' && !existingIdSet.has(r.ticket.id))
          .map((r) => r.ticket as Ticket);

        if (restoredTickets.length > 0) {
          markApplyingRemoteUpdate(400);
          useRestaurantStore.getState().syncFromServer({
            tickets: [...restoredTickets, ...existingTickets],
          });
        }
        setGapReports(recoveredList);
      }
    } catch { } finally {
      setRecoveringGaps(false);
    }
  };

  useEffect(() => {
    if (seqGapInfo.missingSeqs.length > 0) {
      triggerGapRecovery(seqGapInfo.missingSeqs, false);
    } else if (gapReports.length > 0) {
      setGapReports([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seqGapInfo.missingSeqs.join(','), seqGapInfo.shiftId]);

  // Acknowledge newly received Kitchen KOT sequence numbers to server
  useEffect(() => {
    const newSeqs: number[] = [];
    for (const tk of stationTickets) {
      const s = getTicketStationSeq(tk, 'main');
      if (s <= 0) continue;
      const key = `${tk.kotShiftId || seqGapInfo.shiftId || 'day'}:${s}`;
      if (!ackedSeqsRef.current.has(key)) {
        ackedSeqsRef.current.add(key);
        newSeqs.push(s);
      }
    }
    if (newSeqs.length > 0) {
      const baseHttpUrl = getActiveServerHttpUrl().replace(/\/+$/, '');
      if (baseHttpUrl) {
        fetch(`${baseHttpUrl}/api/kot/ack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ station: 'main', seqs: newSeqs, shiftId: seqGapInfo.shiftId }),
        }).catch(() => { });
      }
    }
  }, [stationTickets, seqGapInfo.shiftId]);

  const handleTicketAction = (ticket: typeof stationTickets[0]) => {
    lastTicketMutationRef.current = Date.now();
    const baseHttpUrl = getActiveServerHttpUrl();
    const orderId = (ticket as any).orderId || ticket.orderNumber;

    if (ticket.stationStatus === 'pending') {
      startCookingTicket(ticket.id, stationFilter);
      if (orderId) {
        fetch(`${baseHttpUrl}/api/public/orders/${orderId}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'PREPARING' })
        }).catch(() => { });
      }
    } else if (ticket.stationStatus === 'cooking') {
      updateTicketStatus(ticket.id, 'ready', stationFilter);
      if (orderId) {
        fetch(`${baseHttpUrl}/api/public/orders/${orderId}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'READY' })
        }).catch(() => { });
      }
    } else if (ticket.stationStatus === 'ready') {
      bumpTicket(ticket.id, stationFilter);
      if (orderId) {
        fetch(`${baseHttpUrl}/api/public/orders/${orderId}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'SERVED' })
        }).catch(() => { });
      }
    } else {
      updateTicketStatus(ticket.id, 'ready', stationFilter);
    }
    broadcastImmediately();
  };

  // Automated Phase Transitions for KDS orders:
  // 1. Pending -> Cooking after 30 seconds
  // 2. Cooking -> Ready when preparation timer expires
  // 3. Ready -> Served (Dispatched) after 1.5 minutes (90 seconds)
  const autoStartedCookingIdsRef = useRef<Set<string>>(new Set());
  const autoMarkedReadyIdsRef = useRef<Set<string>>(new Set());
  const autoDispatchedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const ticket of stationTickets) {
      if (!ticket || !ticket.id) continue;

      // 1. Pending -> Cooking after 30s
      if (ticket.stationStatus === 'pending') {
        const placedAt = ticket.timePlaced || now;
        const elapsedSec = (now - placedAt) / 1000;
        if (elapsedSec >= 30 && !autoStartedCookingIdsRef.current.has(ticket.id)) {
          autoStartedCookingIdsRef.current.add(ticket.id);
          console.log(`[KDS Auto-Cooking] 30 seconds elapsed for ticket #${ticket.id}. Starting cooking automatically!`);
          handleTicketAction(ticket);
        }
      }

      // 2. Cooking -> Ready when prep timer expires (remainingSeconds <= 0)
      else if (ticket.stationStatus === 'cooking') {
        const items = Array.isArray(ticket.items) ? ticket.items : [];
        const defaultPrepTime = systemSettings.kdsTargetPrepMinutes || 15;
        const maxPrepTimeMin = items.length > 0
          ? Math.max(...items.map((i) => i.prepTimeMin || defaultPrepTime))
          : defaultPrepTime;
        const totalAllowedSeconds = maxPrepTimeMin * 60;
        const startTime = ticket.cookingStartedAt || ticket.timePlaced || now;
        const elapsedSeconds = Math.max(0, Math.floor((now - startTime) / 1000));

        if (elapsedSeconds >= totalAllowedSeconds && !autoMarkedReadyIdsRef.current.has(ticket.id)) {
          autoMarkedReadyIdsRef.current.add(ticket.id);
          console.log(`[KDS Auto-Ready] Prep time (${maxPrepTimeMin}m) elapsed for ticket #${ticket.id}. Marking all ready automatically!`);
          handleTicketAction(ticket);
        }
      }

      // 3. Ready -> Dispatched after 1.5 minutes (90 seconds)
      else if (ticket.stationStatus === 'ready') {
        const items = Array.isArray(ticket.items) ? ticket.items : [];
        const readyStartTime = ticket.readyAt || Math.max(0, ...items.map(i => i.readyAt || 0)) || ticket.timePlaced || now;
        const readyElapsedSec = Math.max(0, Math.floor((now - readyStartTime) / 1000));

        if (readyElapsedSec >= 90 && !autoDispatchedIdsRef.current.has(ticket.id)) {
          autoDispatchedIdsRef.current.add(ticket.id);
          console.log(`[KDS Auto-Dispatch] 1.5 minutes (90s) elapsed since ready for ticket #${ticket.id}. Auto-dispatching!`);
          handleTicketAction(ticket);
        }
      }
    }
  }, [now, stationTickets]);

  const renderTicket = (item: typeof stationTickets[0]) => {
    const items = Array.isArray(item.items) ? item.items : [];
    const defaultPrepTime = systemSettings.kdsTargetPrepMinutes || 15;
    const maxPrepTimeMin = items.length > 0
      ? Math.max(...items.map((i) => i.prepTimeMin || defaultPrepTime))
      : defaultPrepTime;

    const isPending = item.stationStatus === 'pending';
    const isCooking = item.stationStatus === 'cooking';
    const isReady = item.stationStatus === 'ready';
    const isServed = item.stationStatus === 'served';
    const isAddOn = !!item.isAddOn;

    // 1. 30-Second Auto-Start countdown for pending orders
    const pendingElapsedSeconds = isPending ? Math.max(0, Math.floor((now - (item.timePlaced || now)) / 1000)) : 0;
    const autoStartSecondsLeft = Math.max(0, 30 - pendingElapsedSeconds);

    // 2. 1.5-Minute (90s) Auto-Dispatch countdown for ready orders
    const readyStartTime = item.readyAt || Math.max(0, ...items.map(i => i.readyAt || 0)) || item.timePlaced || now;
    const readyElapsedSeconds = isReady ? Math.max(0, Math.floor((now - readyStartTime) / 1000)) : 0;
    const autoDispatchSecondsLeft = Math.max(0, 90 - readyElapsedSeconds);

    // Countdown calculations
    const startTime = item.cookingStartedAt || item.timePlaced || now;
    const elapsedSeconds = isCooking ? Math.max(0, Math.floor((now - startTime) / 1000)) : 0;
    const totalAllowedSeconds = maxPrepTimeMin * 60;
    const remainingSeconds = totalAllowedSeconds - elapsedSeconds;
    const isOverdue = isCooking && remainingSeconds <= 0;
    const overdueSeconds = Math.abs(remainingSeconds);
    const progressPct = Math.min(100, Math.max(0, (elapsedSeconds / totalAllowedSeconds) * 100));

    let headerColor = '#10B981'; // Green on track
    if (isServed) {
      headerColor = '#48484A'; // Neutral slate
    } else if (isReady) {
      headerColor = '#007AFF'; // Blue for ready to pick up
    } else if (isPending) {
      headerColor = '#D97706'; // Amber for awaiting start
    } else if (isOverdue) {
      headerColor = '#DC2626'; // Crimson red (> max prep time)
    } else if (remainingSeconds <= 180) {
      headerColor = '#EA580C'; // Orange for urgency (< 3 mins)
    } else if (isAddOn) {
      headerColor = '#D5A943'; // Gold for Add-on
    }

    const allItemsCompleted = items.length > 0 && items.every((i) => i.completed || i.itemStatus === 'ready' || i.itemStatus === 'served');

    return (
      <View
        style={[
          styles.ticketCard,
          isPending && { borderColor: '#D97706', borderWidth: 1.5 },
          isReady && styles.ticketCardReady,
          isAddOn && !isReady && !isServed && !isPending && styles.ticketCardAddOn,
          isServed && { opacity: 0.85, borderColor: '#48484A' },
        ]}
      >
        {/* Ticket Header */}
        <View style={[styles.ticketHeader, { backgroundColor: headerColor }]}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text style={styles.ticketId}>{formatStationTicketCode(item, stationFilter)}</Text>
              {(item.invoiceNumber || item.unifiedOrderSeq) && (
                <View style={{ backgroundColor: 'rgba(0,0,0,0.28)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 }}>
                  <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#FEF3C7' }}>
                    {item.invoiceNumber || `INV-${item.unifiedOrderSeq}`}
                  </Text>
                </View>
              )}
              {item.kotDelivery?.main?.status === 'printed' && (
                <View style={{ backgroundColor: '#14532D', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 }}>
                  <Text style={{ fontSize: 9.5, fontWeight: '900', color: '#86EFAC' }}>PRINTED</Text>
                </View>
              )}
              {isPending && (
                <View style={[styles.addOnTag, { backgroundColor: '#78350F' }]}>
                  <Ionicons name="time" size={11} color="#FDE68A" />
                  <Text style={[styles.addOnTagText, { color: '#FDE68A', fontWeight: '800' }]}>
                    AUTO COOK IN {autoStartSecondsLeft}s
                  </Text>
                </View>
              )}
              {isAddOn && (
                <View style={styles.addOnTag}>
                  <Ionicons name="flash" size={11} color="#000" />
                  <Text style={styles.addOnTagText}>+ ITEM ADDED (R#{item.roundNumber || 2})</Text>
                </View>
              )}
              {isReady && (
                <View style={[styles.readyTag, { backgroundColor: '#0284C7' }]}>
                  <Ionicons name="time" size={11} color="#fff" />
                  <Text style={[styles.readyTagText, { color: '#fff', fontWeight: '800' }]}>
                    READY (AUTO DISPATCH IN {autoDispatchSecondsLeft}s)
                  </Text>
                </View>
              )}
              {isServed && (
                <View style={[styles.readyTag, { backgroundColor: '#3A3A3C' }]}>
                  <Text style={[styles.readyTagText, { color: '#bbb' }]}>SERVED</Text>
                </View>
              )}
            </View>
            <Text style={styles.ticketTable} numberOfLines={1}>
              TABLE: {item.tableName}
            </Text>
            <Text style={{ fontSize: 12.5, fontWeight: '800', color: 'rgba(0,0,0,0.75)', marginTop: 1 }} numberOfLines={1}>
              Order Taker: {item.orderTakenBy || item.server}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 6 }}>
            <View style={[
              styles.timeBadge,
              isPending && { backgroundColor: '#78350F' },
              isOverdue && { backgroundColor: '#7F1D1D' },
              isReady && { backgroundColor: '#1E3A8A' }
            ]}>
              <Ionicons
                name={isPending ? 'hourglass-outline' : isOverdue ? 'alert-circle' : isReady ? 'checkmark-circle' : 'timer-outline'}
                size={13}
                color={isOverdue ? '#FCA5A5' : isPending ? '#FDE68A' : '#fff'}
              />
              <Text style={[styles.timeText, isOverdue && { color: '#FCA5A5' }, isPending && { color: '#FDE68A' }]}>
                {isPending
                  ? `${maxPrepTimeMin}m (Est)`
                  : isReady
                    ? 'READY'
                    : isServed
                      ? 'SERVED'
                      : isOverdue
                        ? `+${Math.floor(overdueSeconds / 60)}m ${overdueSeconds % 60}s`
                        : `${Math.floor(remainingSeconds / 60)}:${(remainingSeconds % 60).toString().padStart(2, '0')}`}
              </Text>
            </View>
            <TouchableOpacity
              style={{ backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, flexDirection: 'row', alignItems: 'center', gap: 4 }}
              onPress={async () => {
                try {
                  const origin = typeof window !== 'undefined' ? window.location.origin : '';
                  const res = await fetch(`${origin}/api/print/kot`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ticket: item, station: stationFilter, forceReprint: true }),
                  });
                  if (res.ok) {
                    setLastAutoPrintedTicket(item.id);
                    return;
                  }
                } catch (_) {}
                setPrintingTicket(item);
              }}
            >
              <Ionicons name="print-outline" size={12} color="#fff" />
              <Text style={{ fontSize: 10, color: '#fff', fontWeight: 'bold' }}>PRINT</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Live Timer Progress Bar (When Cooking) */}
        {isCooking && (
          <View style={{ height: 4, backgroundColor: 'rgba(0,0,0,0.3)', width: '100%' }}>
            <View
              style={{
                height: 4,
                backgroundColor: isOverdue ? '#EF4444' : remainingSeconds <= 180 ? '#F97316' : '#34D399',
                width: `${progressPct}%`
              }}
            />
          </View>
        )}

        {/* Add-On Notice Ribbon if this is extra items for table */}
        {isAddOn && !isServed && (
          <View style={styles.addOnRibbon}>
            <Ionicons name="add-circle" size={13} color="#D5A943" style={{ marginRight: 4 }} />
            <Text style={styles.addOnRibbonText}>
              ADD-ON ITEMS • EXPEDITE FOR RUNNING TABLE
            </Text>
          </View>
        )}

        {/* Ticket Items */}
        <ScrollView style={styles.ticketBody} showsVerticalScrollIndicator={false}>
          {item.notes ? (
            <View style={styles.orderNoteBanner}>
              <Ionicons name="chatbox-ellipses" size={15} color="#FDE68A" style={{ marginTop: 1 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.orderNoteBannerLabel}>ORDER COMMENT / INSTRUCTIONS</Text>
                <Text style={styles.orderNoteBannerText}>{item.notes}</Text>
              </View>
            </View>
          ) : null}
          {items.map((food) => {
            const isItemDone = food.completed || food.itemStatus === 'served' || isServed;
            const isItemReady = food.itemStatus === 'ready';

            return (
              <View
                key={food.id}
                style={[styles.foodRow, isItemDone && styles.foodRowCompleted]}
              >
                <TouchableOpacity
                  style={[
                    styles.qtyBox,
                    isItemDone && { backgroundColor: '#1E3A24' },
                    isItemReady && { backgroundColor: '#1E3A5F' }
                  ]}
                  onPress={() => {
                    if (!isServed) {
                      lastTicketMutationRef.current = Date.now();
                      toggleItem(item.id, food.id);
                      broadcastImmediately();
                    }
                  }}
                  activeOpacity={0.7}
                >
                  {isItemDone ? (
                    <Ionicons name="checkmark" size={18} color="#34C759" />
                  ) : isItemReady ? (
                    <Ionicons name="flash" size={16} color="#60A5FA" />
                  ) : (
                    <Text style={styles.qtyText}>{food.qty}</Text>
                  )}
                </TouchableOpacity>

                <View style={styles.foodDetails}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <Text
                      style={[
                        styles.foodName,
                        isItemDone && styles.textCompleted,
                      ]}
                    >
                      {food.name}
                    </Text>
                    <View style={styles.itemPrepPill}>
                      <Ionicons name="stopwatch-outline" size={10} color="#D5A943" />
                      <Text style={styles.itemPrepText}>{food.prepTimeMin || defaultPrepTime}m</Text>
                    </View>
                  </View>

                  {food.notes ? (
                    <View style={styles.notesContainer}>
                      <Ionicons name="pencil" size={12} color="#D5A943" />
                      <Text style={styles.foodNotes}>{food.notes}</Text>
                    </View>
                  ) : null}

                  {/* Fast Serve / Ready Actions for this item */}
                  {!isServed && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                      {isItemReady ? (
                        <>
                          <View style={styles.itemReadyBadge}>
                            <Ionicons name="flash" size={11} color="#60A5FA" />
                            <Text style={styles.itemReadyBadgeText}>READY (AWAITING SERVER)</Text>
                          </View>
                          <TouchableOpacity
                            style={styles.itemMarkServedBtn}
                            onPress={() => {
                              lastTicketMutationRef.current = Date.now();
                              markItemServed(item.id, food.id, stationFilter);
                              broadcastImmediately();
                            }}
                          >
                            <Ionicons name="checkmark-done" size={11} color="#fff" />
                            <Text style={styles.itemMarkServedBtnText}>SERVE</Text>
                          </TouchableOpacity>
                        </>
                      ) : food.itemStatus === 'served' ? (
                        <View style={styles.itemServedBadge}>
                          <Ionicons name="checkmark-done-circle" size={12} color="#34C759" />
                          <Text style={styles.itemServedBadgeText}>SERVED</Text>
                        </View>
                      ) : (
                        <TouchableOpacity
                          style={styles.itemFastReadyBtn}
                          onPress={() => {
                            lastTicketMutationRef.current = Date.now();
                            markItemReady(item.id, food.id, stationFilter);
                            broadcastImmediately();
                          }}
                        >
                          <Ionicons name="flash" size={11} color="#000" />
                          <Text style={styles.itemFastReadyBtnText}>SERVE FIRST / READY</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  )}
                </View>
              </View>
            );
          })}
        </ScrollView>

        {/* Ticket Footer / Action */}
        {isPending ? (
          <TouchableOpacity
            style={[styles.bumpButton, { backgroundColor: '#F59E0B' }]}
            onPress={() => handleTicketAction(item)}
            activeOpacity={0.8}
          >
            <Ionicons name="flame" size={20} color="#000" />
            <Text style={[styles.bumpButtonText, { color: '#000', fontWeight: '900' }]}>
              {autoStartSecondsLeft > 0
                ? `START COOKING (AUTO IN ${autoStartSecondsLeft}s)`
                : 'STARTING COOKING...'}
            </Text>
          </TouchableOpacity>
        ) : isCooking ? (
          <TouchableOpacity
            style={[
              styles.bumpButton,
              allItemsCompleted ? styles.bumpButtonReady : null,
            ]}
            onPress={() => handleTicketAction(item)}
            activeOpacity={0.8}
          >
            <Ionicons
              name={allItemsCompleted ? 'notifications' : 'checkmark-circle-outline'}
              size={18}
              color={allItemsCompleted ? '#000' : '#888'}
            />
            <Text
              style={[
                styles.bumpButtonText,
                allItemsCompleted ? styles.bumpTextReady : null,
              ]}
            >
              {remainingSeconds > 0
                ? `MARK ALL READY (AUTO IN ${Math.floor(remainingSeconds / 60)}m ${(remainingSeconds % 60).toString().padStart(2, '0')}s)`
                : 'MARKING ALL READY...'}
            </Text>
          </TouchableOpacity>
        ) : isReady ? (
          <TouchableOpacity
            style={[styles.bumpButton, styles.bumpButtonDispatched]}
            onPress={() => handleTicketAction(item)}
            activeOpacity={0.8}
          >
            <Ionicons name="checkmark-done-circle" size={18} color="#fff" />
            <Text style={[styles.bumpButtonText, styles.bumpTextWhite]}>
              {autoDispatchSecondsLeft > 0
                ? `MARK ALL DISPATCHED (AUTO IN ${autoDispatchSecondsLeft}s)`
                : 'DISPATCHING...'}
            </Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[styles.bumpButton, { backgroundColor: '#2C2C2E', borderColor: '#48484A' }]}
            onPress={() => handleTicketAction(item)}
            activeOpacity={0.8}
          >
            <Ionicons name="arrow-undo" size={18} color="#bbb" />
            <Text style={[styles.bumpButtonText, { color: '#bbb' }]}>
              DISPATCHED (TAP TO RECALL)
            </Text>
          </TouchableOpacity>
        )}
      </View>
    );
  };

  if (systemSettings.enableKdsModule === false) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
        <Ionicons name="lock-closed-outline" size={56} color="#D5A943" style={{ marginBottom: 14 }} />
        <Text style={{ fontSize: 20, fontWeight: '900', color: '#FFFFFF', textAlign: 'center', marginBottom: 6 }}>
          Kitchen KDS Module Disabled
        </Text>
        <Text style={{ fontSize: 13.5, color: '#9CA3AF', textAlign: 'center', maxWidth: 420, marginBottom: 20 }}>
          The Kitchen & Juice Bar KDS module has been disabled in System Settings by Admin.
        </Text>
        <TouchableOpacity
          style={{ backgroundColor: '#D5A943', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10 }}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        >
          <Text style={{ fontWeight: '800', color: '#140306' }}>Go Back</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* Top KDS Navbar */}
      <View style={[styles.navbar, isMobile && { flexDirection: 'column', alignItems: 'stretch', paddingHorizontal: 12, paddingVertical: 10, gap: 10 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
          <View style={styles.navLeft}>
            <View style={styles.stationBadge}>
              <Ionicons name="restaurant" size={20} color="#D5A943" />
            </View>
            <View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Text style={[styles.navTitle, isMobile && { fontSize: 16 }]}>SULTAN KITCHEN KDS</Text>
                <View style={styles.liveIndicator}>
                  <View style={styles.livePulseDot} />
                  <Text style={styles.liveIndicatorText}>LIVE</Text>
                </View>
                <View
                  style={{
                    backgroundColor: 'rgba(213, 169, 67, 0.16)',
                    borderWidth: 1,
                    borderColor: 'rgba(213, 169, 67, 0.45)',
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: 6,
                  }}
                >
                  <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#FDE68A' }}>
                    {seqGapInfo.highestSeq > 0 ? `SERIES: KOT #1–#${seqGapInfo.highestSeq}` : 'SERIES: READY #1'}
                  </Text>
                </View>
              </View>
              <Text style={styles.navSubtitle}>
                Main Station • KOT Expediting{seqGapInfo.shiftId ? ` • ${seqGapInfo.shiftId}` : ''}
              </Text>
            </View>
          </View>

          {isMobile && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <TouchableOpacity
                style={[styles.autoPrintBtn, autoPrintEnabled && styles.autoPrintBtnActive]}
                onPress={toggleAutoPrint}
                activeOpacity={0.75}
              >
                <Ionicons
                  name="print"
                  size={15}
                  color={autoPrintEnabled ? '#34D399' : '#94A3B8'}
                />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.inventoryNavBtn}
                onPress={() => setShowInventoryModal(true)}
                activeOpacity={0.75}
              >
                <Ionicons name="cube" size={15} color="#D5A943" />
                {lowStockCount > 0 && (
                  <View style={styles.inventoryBadge}>
                    <Text style={styles.inventoryBadgeText}>{lowStockCount}</Text>
                  </View>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.logoutNavBtn}
                onPress={handleLogout}
                activeOpacity={0.75}
              >
                <Ionicons name="log-out-outline" size={15} color="#FF453A" />
              </TouchableOpacity>
              <FullscreenButton variant="compact" />
              <SyncStatusBadge compact />
            </View>
          )}
        </View>

        {/* Status Filter Badges - Horizontal Scrollable on Mobile */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, paddingVertical: 2, alignItems: 'center' }}
        >
          <TouchableOpacity
            style={[styles.filterPill, activeFilter === 'all' && styles.filterPillActive]}
            onPress={() => setActiveFilter('all')}
          >
            <Text style={[styles.filterPillText, activeFilter === 'all' && styles.filterPillTextActive]}>
              Active ({activeTickets.length})
            </Text>
          </TouchableOpacity>

          {pendingCount > 0 && (
            <TouchableOpacity
              style={[styles.filterPill, activeFilter === 'pending' && { backgroundColor: '#F59E0B', borderColor: '#F59E0B' }]}
              onPress={() => setActiveFilter('pending')}
            >
              <View style={[styles.dot, { backgroundColor: '#F59E0B' }]} />
              <Text style={[styles.filterPillText, activeFilter === 'pending' && { color: '#000', fontWeight: '800' }]}>
                Pending ({pendingCount})
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[styles.filterPill, activeFilter === 'cooking' && styles.filterPillActiveCooking]}
            onPress={() => setActiveFilter('cooking')}
          >
            <View style={[styles.dot, { backgroundColor: '#FF9500' }]} />
            <Text style={[styles.filterPillText, activeFilter === 'cooking' && styles.filterPillTextActive]}>
              Cooking ({cookingCount})
            </Text>
          </TouchableOpacity>

          {addOnsCount > 0 && (
            <TouchableOpacity
              style={[styles.filterPill, activeFilter === 'addons' && styles.filterPillActiveAddons]}
              onPress={() => setActiveFilter('addons')}
            >
              <Ionicons name="flash" size={12} color={activeFilter === 'addons' ? '#000' : '#D5A943'} />
              <Text style={[styles.filterPillText, activeFilter === 'addons' && styles.filterPillActiveAddons]}>
                Add-ons ({addOnsCount})
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[styles.filterPill, activeFilter === 'ready' && styles.filterPillActiveReady]}
            onPress={() => setActiveFilter('ready')}
          >
            <View style={[styles.dot, { backgroundColor: '#007AFF' }]} />
            <Text style={[styles.filterPillText, activeFilter === 'ready' && styles.filterPillTextActive]}>
              Ready ({readyCount})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.filterPill, activeFilter === 'served' && { backgroundColor: '#48484A', borderColor: '#636366' }]}
            onPress={() => setActiveFilter('served')}
          >
            <Ionicons name="checkmark-done" size={12} color={activeFilter === 'served' ? '#fff' : '#8E8E93'} />
            <Text style={[styles.filterPillText, activeFilter === 'served' && { color: '#fff' }]}>
              Served ({servedCount})
            </Text>
          </TouchableOpacity>
        </ScrollView>

        {/* Right Action Buttons: Desktop Only */}
        {!isMobile && (
          <View style={styles.navRightActions}>
            <TouchableOpacity
              style={[styles.autoPrintBtn, autoPrintEnabled && styles.autoPrintBtnActive]}
              onPress={toggleAutoPrint}
              activeOpacity={0.75}
              {...(Platform.OS === 'web'
                ? ({ title: 'Automatically print every incoming KOT to the connected kitchen printer' } as any)
                : {})}
            >
              <View
                style={[
                  styles.autoPrintDot,
                  { backgroundColor: autoPrintEnabled ? '#34D399' : '#64748B' },
                ]}
              />
              <Ionicons
                name="print"
                size={15}
                color={autoPrintEnabled ? '#34D399' : '#94A3B8'}
              />
              <Text
                style={[
                  styles.autoPrintBtnText,
                  autoPrintEnabled && styles.autoPrintBtnTextActive,
                ]}
              >
                {lastAutoPrintedTicket
                  ? `Printed ${lastAutoPrintedTicket}`
                  : autoPrintEnabled
                    ? 'Auto-Print: ON'
                    : 'Auto-Print: OFF'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.testPrintBtn,
                { borderColor: printerStatus.online ? 'rgba(52,211,153,0.45)' : 'rgba(245,158,11,0.55)' },
              ]}
              onPress={() => setShowPrinterModal(true)}
              activeOpacity={0.75}
              {...(Platform.OS === 'web'
                ? ({ title: 'Configure dedicated Main Kitchen thermal printer' } as any)
                : {})}
            >
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: printerStatus.online ? '#34D399' : '#F59E0B',
                }}
              />
              <Text style={styles.testPrintBtnText}>{printerStatus.label}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.testPrintBtn}
              onPress={async () => {
                const res = await printKdsTestSlip('main');
                if (!res.success) setShowPrinterModal(true);
              }}
              activeOpacity={0.75}
              {...(Platform.OS === 'web'
                ? ({ title: 'Send a test 80mm KOT slip strictly to the Kitchen printer' } as any)
                : {})}
            >
              <Ionicons name="receipt-outline" size={15} color="#D5A943" />
              <Text style={styles.testPrintBtnText}>Test Print</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.inventoryNavBtn}
              onPress={() => setShowInventoryModal(true)}
              activeOpacity={0.75}
            >
              <Ionicons name="cube" size={16} color="#D5A943" />
              <Text style={styles.inventoryNavBtnText}>Kitchen Inventory</Text>
              {lowStockCount > 0 && (
                <View style={styles.inventoryBadge}>
                  <Text style={styles.inventoryBadgeText}>{lowStockCount} Low</Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.logoutNavBtn}
              onPress={handleLogout}
              activeOpacity={0.75}
            >
              <Ionicons name="log-out-outline" size={16} color="#FF453A" />
              <Text style={styles.logoutNavBtnText}>Logout</Text>
            </TouchableOpacity>

            <FullscreenButton variant="pill" />
            <SyncStatusBadge />
          </View>
        )}
      </View>

      {/* Real-time Incoming Order Alert Banner */}
      {latestAlert && (
        <View style={[styles.alertBanner, latestAlert.isAddOn ? styles.alertBannerAddOn : styles.alertBannerNew]}>
          <View style={styles.alertIconBox}>
            <Ionicons
              name={latestAlert.isAddOn ? 'flash' : 'notifications'}
              size={22}
              color="#fff"
            />
          </View>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={styles.alertHeading}>
                {latestAlert.isAddOn ? 'ADD-ON ORDER RECEIVED!' : 'NEW KOT TICKET!'}
              </Text>
              {latestAlert.isAddOn && (
                <View style={styles.alertRoundPill}>
                  <Text style={styles.alertRoundText}>ROUND #{latestAlert.roundNumber || 2}</Text>
                </View>
              )}
            </View>
            <Text style={styles.alertDetail}>
              {latestAlert.tableName} • {latestAlert.itemCount} items ordered by {latestAlert.server} ({latestAlert.id})
            </Text>
          </View>
          <TouchableOpacity
            style={styles.alertDismissBtn}
            onPress={() => setLatestAlert(null)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="close" size={20} color="#fff" />
          </TouchableOpacity>
        </View>
      )}

      {/* Non-Blocking Missing KOT / Failed Print Alert Strip */}
      {(seqGapInfo.missingSeqs.length > 0 || seqGapInfo.failedPrintEntries.length > 0) && (
        <View
          style={{
            backgroundColor: '#450A0A',
            borderBottomWidth: 1,
            borderBottomColor: '#EF4444',
            paddingHorizontal: 14,
            paddingVertical: 8,
            gap: 6,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <Ionicons name="warning" size={18} color="#FCA5A5" />
              <Text style={{ color: '#FEE2E2', fontWeight: '800', fontSize: 12.5, flex: 1 }}>
                {seqGapInfo.missingSeqs.length > 0
                  ? `MISSING KITCHEN KOT: ${seqGapInfo.missingSeqs.map((s) => `KOT #${s}`).join(', ')} not received (Next KOTs continue normally)`
                  : `${seqGapInfo.failedPrintEntries.length} KOT Printer Failure(s) detected`}
              </Text>
            </View>
            <TouchableOpacity
              style={{ backgroundColor: '#B91C1C', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6 }}
              onPress={() => triggerGapRecovery(seqGapInfo.missingSeqs, true)}
              disabled={recoveringGaps}
            >
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 11 }}>
                {recoveringGaps ? 'Checking...' : 'Check / Recover'}
              </Text>
            </TouchableOpacity>
          </View>

          {seqGapInfo.missingSeqs.map((seq) => {
            const report = gapReports.find((r) => r.seq === seq);
            return (
              <View
                key={`gap-${seq}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  backgroundColor: 'rgba(0,0,0,0.28)',
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <Text style={{ color: '#FECACA', fontSize: 11.5, fontWeight: '700', flex: 1 }}>
                  KOT #{seq}: {report ? report.reason : 'Checking server ledger...'}
                </Text>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  {report?.canReprint && report.ticket && (
                    <TouchableOpacity
                      style={{ backgroundColor: '#D97706', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 5 }}
                      onPress={async () => {
                        try {
                          const baseHttpUrl = getActiveServerHttpUrl().replace(/\/+$/, '');
                          await fetch(`${baseHttpUrl}/api/print/kot`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ ticket: report.ticket, station: 'main', forceReprint: true }),
                          });
                          setLastAutoPrintedTicket(`KOT #${seq}`);
                        } catch { }
                      }}
                    >
                      <Text style={{ color: '#000', fontWeight: '800', fontSize: 10.5 }}>Reprint</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={{ backgroundColor: 'rgba(255,255,255,0.14)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 5 }}
                    onPress={() => {
                      setDismissedGapKeys((prev) => {
                        const next = new Set(prev);
                        next.add(`${seqGapInfo.shiftId}:${seq}`);
                        return next;
                      });
                    }}
                  >
                    <Text style={{ color: '#F3F4F6', fontWeight: '700', fontSize: 10.5 }}>Dismiss</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}

          {seqGapInfo.failedPrintEntries.map((entry) => (
            <View
              key={`printfail-${entry.seq}`}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                backgroundColor: 'rgba(120, 53, 15, 0.45)',
                borderRadius: 6,
                paddingHorizontal: 10,
                paddingVertical: 5,
                gap: 8,
              }}
            >
              <Text style={{ color: '#FDE68A', fontSize: 11.5, fontWeight: '700', flex: 1 }}>
                KOT #{entry.seq} ({entry.tableName || 'Table'}) Printer Failed: {entry.printError || 'Offline'}
              </Text>
              <TouchableOpacity
                style={{ backgroundColor: 'rgba(255,255,255,0.14)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 5 }}
                onPress={() => {
                  setDismissedGapKeys((prev) => {
                    const next = new Set(prev);
                    next.add(`${seqGapInfo.shiftId}:print:${entry.seq}`);
                    return next;
                  });
                }}
              >
                <Text style={{ color: '#F3F4F6', fontWeight: '700', fontSize: 10.5 }}>Dismiss</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      )}

      {/* Main Ticket Area - Multi-Column Responsive Grid */}
      <View style={styles.body}>
        {sortedTickets.length === 0 ? (
          <View style={styles.emptyState}>
            <View style={styles.emptyIconBox}>
              <Ionicons name="restaurant-outline" size={48} color="#444" />
            </View>
            <Text style={styles.emptyText}>Kitchen is Clear!</Text>
            <Text style={styles.emptySubText}>
              {activeFilter === 'ready'
                ? 'No tickets currently waiting for pickup.'
                : activeFilter === 'cooking'
                  ? 'No items currently in the cooking queue.'
                  : activeFilter === 'addons'
                    ? 'No add-on orders currently pending.'
                    : 'All kitchen tickets have been prepared and served.'}
            </Text>
          </View>
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={[styles.columnsContainer, isMobile && { padding: 10, gap: 12 }]}
            showsVerticalScrollIndicator={true}
          >
            {sortedTickets.map((ticket) => (
              <View
                key={ticket.id}
                style={[
                  styles.ticketColumnWrap,
                  isMobile && {
                    width: width >= 560 ? '48%' : '100%',
                    maxWidth: width >= 560 ? '49%' : '100%',
                    minHeight: 320,
                  },
                ]}
              >
                {renderTicket(ticket)}
              </View>
            ))}
          </ScrollView>
        )}
      </View>

      {/* Print Preview Modal */}
      <Modal visible={!!printingTicket} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <ScrollView contentContainerStyle={styles.printPreviewContent}>
            <TouchableOpacity style={styles.closeBtn} onPress={() => setPrintingTicket(null)}>
              <Text style={styles.closeBtnText}>Close</Text>
            </TouchableOpacity>

            {printingTicket && <OrderSlip ticket={printingTicket} />}

            <TouchableOpacity style={styles.printBtnAction} onPress={async () => {
              if (!printingTicket) return;
              try {
                const origin = typeof window !== 'undefined' ? window.location.origin : '';
                const res = await fetch(`${origin}/api/print/kot`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ ticket: printingTicket, station: stationFilter, forceReprint: true }),
                });
                if (res.ok) {
                  const data = await res.json().catch(() => ({}));
                  if (data && (data.success || data.queued)) {
                    setLastAutoPrintedTicket(printingTicket.id);
                    setPrintingTicket(null);
                    return;
                  }
                }
              } catch (_) {}
              // Never fall back to browser window.print() / iframe print on KDS — open Printer Status modal instead
              setPrintingTicket(null);
              setShowPrinterModal(true);
            }}>
              <Text style={styles.printBtnText}>Print Slip (Direct Thermal)</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>

      {/* Dedicated Main Kitchen Printer Configuration Modal */}
      <StationPrinterModal
        visible={showPrinterModal}
        station="main"
        onClose={() => setShowPrinterModal(false)}
        onStatusUpdated={(st) => setPrinterStatus({ online: st.online, label: st.label })}
      />

      {/* Kitchen Inventory & Stock Quick Modal */}
      <Modal
        visible={showInventoryModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowInventoryModal(false)}
      >
        <View style={styles.inventoryModalOverlay}>
          <View style={styles.inventoryModalContainer}>
            {/* Modal Header */}
            <View style={styles.inventoryModalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View style={styles.inventoryIconBadge}>
                  <Ionicons name="cube" size={22} color="#D5A943" />
                </View>
                <View>
                  <Text style={styles.inventoryModalTitle}>Kitchen Raw Materials & Stock</Text>
                  <Text style={styles.inventoryModalSubtitle}>
                    Live pantry inventory, low stock thresholds & reorder levels
                  </Text>
                </View>
              </View>

              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {/* Handover Module Shortcut Button */}
                <TouchableOpacity
                  style={styles.handoverNavBtn}
                  onPress={() => {
                    setShowInventoryModal(false);
                    router.push('/kitchen/day');
                  }}
                  activeOpacity={0.8}
                >
                  <Ionicons name="clipboard-outline" size={16} color="#D5A943" />
                  <Text style={styles.handoverNavBtnText}>Day Console / Handover</Text>
                </TouchableOpacity>

                {/* Close Button */}
                <TouchableOpacity
                  style={styles.invModalCloseBtn}
                  onPress={() => setShowInventoryModal(false)}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                >
                  <Ionicons name="close" size={20} color="#fff" />
                </TouchableOpacity>
              </View>
            </View>

            {/* Quick Stats Strip */}
            <View style={styles.invStatsStrip}>
              <View style={styles.invStatBox}>
                <Text style={styles.invStatLabel}>Total Kitchen Items</Text>
                <Text style={styles.invStatValue}>{filteredKitchenInventory.length}</Text>
              </View>
              <View style={[styles.invStatBox, lowStockCount > 0 && { borderColor: '#E65100' }]}>
                <Text style={styles.invStatLabel}>Low / Reorder Alert</Text>
                <Text style={[styles.invStatValue, lowStockCount > 0 && { color: '#FF9500' }]}>
                  {lowStockCount} items
                </Text>
              </View>
              <View style={styles.invStatBox}>
                <Text style={styles.invStatLabel}>Filter Category</Text>
                <Text style={[styles.invStatValue, { color: '#D5A943' }]}>{inventoryCategory}</Text>
              </View>
            </View>

            {/* Search and Category Filters */}
            <View style={styles.invFilterSection}>
              <View style={styles.invSearchBar}>
                <Ionicons name="search" size={16} color="#8E8E93" />
                <TextInput
                  style={styles.invSearchInput}
                  placeholder="Search ingredient by English or Urdu name..."
                  placeholderTextColor="#666"
                  value={inventorySearch}
                  onChangeText={setInventorySearch}
                />
                {inventorySearch.length > 0 && (
                  <TouchableOpacity onPress={() => setInventorySearch('')}>
                    <Ionicons name="close-circle" size={16} color="#8E8E93" />
                  </TouchableOpacity>
                )}
              </View>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.invCategoryScroll}
              >
                {kitchenCategories.map((cat) => {
                  const isSel = inventoryCategory === cat;
                  return (
                    <TouchableOpacity
                      key={cat}
                      style={[styles.invCatPill, isSel && styles.invCatPillActive]}
                      onPress={() => setInventoryCategory(cat)}
                    >
                      <Text style={[styles.invCatPillText, isSel && styles.invCatPillTextActive]}>
                        {cat}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            {/* Items List */}
            <FlatList
              data={filteredKitchenInventory}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.invListContainer}
              ListEmptyComponent={
                <View style={styles.invEmptyContainer}>
                  <Ionicons name="cube-outline" size={40} color="#48484A" />
                  <Text style={styles.invEmptyTitle}>No ingredients matched</Text>
                  <Text style={styles.invEmptySub}>Try searching for a different item name or clear filter.</Text>
                </View>
              }
              renderItem={({ item }) => {
                const isOut = item.stock <= 0;
                const isCritical = !isOut && item.stock <= item.threshold * 0.5;
                const isLow = !isOut && !isCritical && item.stock <= item.threshold;
                const isOk = !isOut && !isCritical && !isLow;

                return (
                  <View style={[styles.invRowCard, isOut && styles.invRowOut, (isLow || isCritical) && styles.invRowLow]}>
                    <View style={styles.invRowLeft}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <Text style={styles.invItemName}>{item.name}</Text>
                        {item.urduName ? <Text style={styles.invItemUrdu}>{item.urduName}</Text> : null}
                      </View>
                      <View style={styles.invRowMeta}>
                        <View style={styles.invCategoryTag}>
                          <Text style={styles.invCategoryTagText}>{item.category}</Text>
                        </View>
                        {item.location ? (
                          <Text style={styles.invLocationText}>{item.location}</Text>
                        ) : null}
                        <Text style={styles.invThresholdText}>Min threshold: {item.threshold} {item.unit}</Text>
                      </View>
                    </View>

                    <View style={styles.invRowRight}>
                      <View
                        style={[
                          styles.invBadge,
                          isOut && styles.invBadgeOut,
                          isCritical && styles.invBadgeCritical,
                          isLow && styles.invBadgeLow,
                          isOk && styles.invBadgeOk,
                        ]}
                      >
                        <Ionicons
                          name={isOut ? 'close-circle' : (isLow || isCritical ? 'alert-circle' : 'checkmark-circle')}
                          size={14}
                          color={isOut ? '#FF453A' : (isCritical ? '#FF3B30' : (isLow ? '#FF9F0A' : '#30D158'))}
                        />
                        <Text
                          style={[
                            styles.invStockValueText,
                            isOut && { color: '#FF453A' },
                            isCritical && { color: '#FF3B30' },
                            isLow && { color: '#FF9F0A' },
                            isOk && { color: '#30D158' },
                          ]}
                        >
                          {item.stock} {item.unit}
                        </Text>
                      </View>
                      <Text style={styles.invStatusLabel}>
                        {isOut ? 'OUT OF STOCK' : (isCritical ? 'CRITICAL LEVEL' : (isLow ? 'LOW STOCK' : 'IN STOCK'))}
                      </Text>
                    </View>
                  </View>
                );
              }}
            />
          </View>
        </View>
      </Modal>

    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0F0F12',
  },
  navbar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    backgroundColor: '#18181D',
    borderBottomWidth: 1,
    borderBottomColor: '#282830',
    flexWrap: 'wrap',
    gap: 12,
  },
  navLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  stationBadge: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(213, 169, 67, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(213, 169, 67, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#193322',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#34C759',
  },
  livePulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#34C759',
  },
  liveIndicatorText: {
    color: '#34C759',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  navTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#fff',
    letterSpacing: 0.5,
  },
  navSubtitle: {
    fontSize: 12,
    color: '#8E8E93',
  },
  filterPills: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#24242C',
  },
  filterPillActive: {
    backgroundColor: '#3A3A48',
  },
  filterPillActiveCooking: {
    backgroundColor: '#4A3319',
  },
  filterPillActiveReady: {
    backgroundColor: '#19334D',
  },
  filterPillActiveAddons: {
    backgroundColor: '#4A3C19',
  },
  filterPillText: {
    color: '#999',
    fontSize: 13,
    fontWeight: '600',
  },
  filterPillTextActive: {
    color: '#fff',
  },
  filterPillTextActiveAddons: {
    color: '#D5A943',
    fontWeight: '700',
  },
  navRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  autoPrintBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#26262E',
    borderWidth: 1,
    borderColor: '#3A3A48',
  },
  autoPrintBtnActive: {
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
    borderColor: 'rgba(52, 211, 153, 0.55)',
  },
  autoPrintDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  autoPrintBtnText: {
    color: '#94A3B8',
    fontSize: 12.5,
    fontWeight: '700',
  },
  autoPrintBtnTextActive: {
    color: '#34D399',
  },
  testPrintBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#26262E',
    borderWidth: 1,
    borderColor: '#3A3A48',
  },
  testPrintBtnText: {
    color: '#D5A943',
    fontSize: 12.5,
    fontWeight: '700',
  },
  inventoryNavBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#26262E',
    borderWidth: 1,
    borderColor: '#3A3A48',
  },
  inventoryNavBtnText: {
    color: '#D5A943',
    fontSize: 13,
    fontWeight: '700',
  },
  inventoryBadge: {
    backgroundColor: '#E65100',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    marginLeft: 2,
  },
  inventoryBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '800',
  },
  logoutNavBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(255, 69, 58, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255, 69, 58, 0.3)',
  },
  logoutNavBtnText: {
    color: '#FF453A',
    fontSize: 13,
    fontWeight: '700',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  body: {
    flex: 1,
  },
  columnsContainer: {
    padding: 16,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
    alignItems: 'stretch',
  },
  ticketColumnWrap: {
    width: 330,
    minHeight: 380,
    maxHeight: 520,
    flexGrow: 1,
    maxWidth: 420,
  },
  ticketCard: {
    flex: 1,
    backgroundColor: '#1C1C22',
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#2C2C36',
    display: 'flex',
    flexDirection: 'column',
  },
  ticketCardReady: {
    borderColor: '#007AFF',
  },
  ticketHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  ticketId: {
    fontSize: 23,
    fontWeight: '900',
    color: '#000',
    letterSpacing: 0.5,
  },
  readyTag: {
    backgroundColor: '#fff',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  readyTagText: {
    fontSize: 10,
    fontWeight: '900',
    color: '#007AFF',
  },
  ticketTable: {
    fontSize: 18,
    fontWeight: '900',
    color: '#000',
    marginTop: 3,
  },
  timeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#000',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  timeText: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#fff',
  },
  ticketBody: {
    flex: 1,
    padding: 12,
  },
  foodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
    backgroundColor: '#262630',
    padding: 10,
    borderRadius: 10,
  },
  foodRowCompleted: {
    backgroundColor: '#1A1A22',
    opacity: 0.65,
  },
  qtyBox: {
    width: 38,
    height: 38,
    backgroundColor: '#343442',
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  qtyText: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '900',
  },
  foodDetails: {
    flex: 1,
    justifyContent: 'center',
  },
  foodName: {
    color: '#fff',
    fontSize: 17,
    fontWeight: '800',
  },
  notesContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 5,
    backgroundColor: 'rgba(213, 169, 67, 0.14)',
    borderLeftWidth: 3,
    borderLeftColor: '#D5A943',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  orderNoteBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#3B260A',
    borderWidth: 1.5,
    borderColor: '#D5A943',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 10,
  },
  orderNoteBannerLabel: {
    color: '#D5A943',
    fontSize: 10.5,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  orderNoteBannerText: {
    color: '#FEF3C7',
    fontSize: 13.5,
    fontWeight: '800',
    marginTop: 2,
  },
  foodNotes: {
    color: '#F3D179',
    fontSize: 14,
    fontWeight: '700',
  },
  textCompleted: {
    textDecorationLine: 'line-through',
    color: '#8E8E93',
  },
  itemPrepPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#1E1E26',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#343442',
  },
  itemPrepText: {
    color: '#F3D179',
    fontSize: 12,
    fontWeight: '800',
  },
  itemFastReadyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#D5A943',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    alignSelf: 'flex-start',
  },
  itemFastReadyBtnText: {
    color: '#000',
    fontSize: 12,
    fontWeight: '900',
  },
  itemReadyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(96, 165, 250, 0.2)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1.2,
    borderColor: 'rgba(96, 165, 250, 0.5)',
  },
  itemReadyBadgeText: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '900',
  },
  itemMarkServedBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#2563EB',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  itemMarkServedBtnText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '900',
  },
  itemServedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(52, 199, 89, 0.2)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1.2,
    borderColor: 'rgba(52, 199, 89, 0.5)',
  },
  itemServedBadgeText: {
    color: '#86EFAC',
    fontSize: 12,
    fontWeight: '900',
  },
  bumpButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#262630',
    paddingVertical: 15,
    borderTopWidth: 1,
    borderTopColor: '#2C2C38',
  },
  bumpButtonReady: {
    backgroundColor: '#D5A943', // Gold highlight
  },
  bumpButtonDispatched: {
    backgroundColor: '#007AFF', // Blue served
  },
  bumpButtonText: {
    color: '#8E8E93',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  bumpTextReady: {
    color: '#000',
  },
  bumpTextWhite: {
    color: '#fff',
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 30,
  },
  emptyIconBox: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#1E1E26',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyText: {
    color: '#fff',
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 6,
  },
  emptySubText: {
    color: '#8E8E93',
    fontSize: 15,
    textAlign: 'center',
    maxWidth: 360,
  },
  ticketCardAddOn: {
    borderColor: '#D5A943',
    borderWidth: 1.5,
  },
  addOnTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#000',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  addOnTagText: {
    fontSize: 10,
    fontWeight: '900',
    color: '#D5A943',
  },
  addOnRibbon: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(213, 169, 67, 0.15)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(213, 169, 67, 0.3)',
  },
  addOnRibbonText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#D5A943',
    letterSpacing: 0.5,
  },
  soundButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#262630',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#3A3A48',
  },
  soundButtonText: {
    color: '#D5A943',
    fontSize: 12,
    fontWeight: '700',
  },
  alertBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 12,
    gap: 12,
  },
  alertBannerAddOn: {
    backgroundColor: '#8B4500',
    borderBottomWidth: 2,
    borderBottomColor: '#FF9500',
  },
  alertBannerNew: {
    backgroundColor: '#1E4620',
    borderBottomWidth: 2,
    borderBottomColor: '#34C759',
  },
  alertIconBox: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  alertHeading: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  alertRoundPill: {
    backgroundColor: '#fff',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  alertRoundText: {
    color: '#8B4500',
    fontSize: 10,
    fontWeight: '900',
  },
  alertDetail: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  alertDismissBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(0,0,0,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  printPreviewContent: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 24,
    marginVertical: 40,
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    alignItems: 'center',
  },
  closeBtn: {
    position: 'absolute',
    top: 12,
    right: 12,
    zIndex: 10,
    backgroundColor: '#f1f2f6',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  closeBtnText: {
    color: '#333',
    fontWeight: 'bold',
    fontSize: 12,
  },
  printBtnAction: {
    backgroundColor: '#D5A943',
    paddingVertical: 14,
    paddingHorizontal: 40,
    borderRadius: 12,
    marginTop: 20,
    width: '100%',
    alignItems: 'center',
  },
  printBtnText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '800',
  },
  // Kitchen Inventory Modal Styles
  inventoryModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  inventoryModalContainer: {
    width: '100%',
    maxWidth: 820,
    maxHeight: '90%',
    backgroundColor: '#18181D',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#2E2E38',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.5,
    shadowRadius: 20,
    elevation: 10,
  },
  inventoryModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 16,
    backgroundColor: '#202028',
    borderBottomWidth: 1,
    borderBottomColor: '#2C2C36',
    flexWrap: 'wrap',
    gap: 12,
  },
  inventoryIconBadge: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(213, 169, 67, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(213, 169, 67, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inventoryModalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#fff',
  },
  inventoryModalSubtitle: {
    fontSize: 12,
    color: '#8E8E93',
  },
  handoverNavBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#2A2415',
    borderWidth: 1,
    borderColor: '#4A3D1E',
  },
  handoverNavBtnText: {
    color: '#D5A943',
    fontSize: 12,
    fontWeight: '700',
  },
  invModalCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#2A2A34',
    alignItems: 'center',
    justifyContent: 'center',
  },
  invStatsStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: '#15151A',
    borderBottomWidth: 1,
    borderBottomColor: '#24242C',
    gap: 12,
  },
  invStatBox: {
    width: '31%',
    flexGrow: 1,
    minWidth: 110,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#1E1E26',
    borderWidth: 1,
    borderColor: '#2A2A36',
  },
  invStatLabel: {
    fontSize: 11,
    color: '#8E8E93',
    fontWeight: '600',
  },
  invStatValue: {
    fontSize: 16,
    fontWeight: '800',
    color: '#fff',
    marginTop: 2,
  },
  invFilterSection: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#24242C',
    gap: 10,
  },
  invSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#24242C',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 40,
    borderWidth: 1,
    borderColor: '#343440',
  },
  invSearchInput: {
    flex: 1,
    color: '#fff',
    fontSize: 14,
  },
  invCategoryScroll: {
    gap: 8,
    paddingVertical: 2,
  },
  invCatPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#22222A',
    borderWidth: 1,
    borderColor: '#2E2E3A',
  },
  invCatPillActive: {
    backgroundColor: '#D5A943',
    borderColor: '#D5A943',
  },
  invCatPillText: {
    color: '#8E8E93',
    fontSize: 12,
    fontWeight: '600',
  },
  invCatPillTextActive: {
    color: '#000',
    fontWeight: '800',
  },
  invListContainer: {
    padding: 20,
    gap: 10,
  },
  invRowCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#202028',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#2C2C38',
  },
  invRowLow: {
    borderColor: 'rgba(255, 159, 10, 0.4)',
    backgroundColor: 'rgba(255, 159, 10, 0.05)',
  },
  invRowOut: {
    borderColor: 'rgba(255, 69, 58, 0.4)',
    backgroundColor: 'rgba(255, 69, 58, 0.06)',
  },
  invRowLeft: {
    flex: 1,
    marginRight: 16,
  },
  invItemName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#fff',
  },
  invItemUrdu: {
    fontSize: 13,
    color: '#D5A943',
    fontWeight: '600',
  },
  invRowMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 6,
    flexWrap: 'wrap',
  },
  invCategoryTag: {
    backgroundColor: '#2A2A36',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  invCategoryTagText: {
    fontSize: 11,
    color: '#C7C7CC',
    fontWeight: '600',
  },
  invLocationText: {
    fontSize: 11,
    color: '#8E8E93',
  },
  invThresholdText: {
    fontSize: 11,
    color: '#8E8E93',
  },
  invRowRight: {
    alignItems: 'flex-end',
  },
  invBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  invBadgeOk: {
    backgroundColor: 'rgba(48, 209, 88, 0.12)',
  },
  invBadgeLow: {
    backgroundColor: 'rgba(255, 159, 10, 0.15)',
  },
  invBadgeCritical: {
    backgroundColor: 'rgba(255, 59, 48, 0.18)',
  },
  invBadgeOut: {
    backgroundColor: 'rgba(255, 69, 58, 0.2)',
  },
  invStockValueText: {
    fontSize: 14,
    fontWeight: '800',
  },
  invStatusLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#8E8E93',
    marginTop: 4,
    letterSpacing: 0.3,
  },
  invEmptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
  },
  invEmptyTitle: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
    marginTop: 10,
  },
  invEmptySub: {
    color: '#8E8E93',
    fontSize: 12,
    marginTop: 4,
  },
});
