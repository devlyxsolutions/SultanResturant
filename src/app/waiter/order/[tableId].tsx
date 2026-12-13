import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import MoveTableModal from '../../../components/MoveTableModal';
import SyncStatusBadge from '../../../components/SyncStatusBadge';
import { getTableFloor } from '../../../constants/floors';
import { broadcastImmediately, getActiveServerHttpUrl } from '../../../services/syncService';
import {
  MenuItem,
  Table,
  useAuthStore,
  useOpsStore,
  useRestaurantStore,
} from '../../../store';
import { useSettingsStore } from '../../../store/settingsStore';
import { findActiveStaffMember } from '../../../utils/orderTakerScope';
import { formatOrderClockTime, resolveTableOrderTakenAt } from '../../../utils/tableOrderTime';

interface CartEntry {
  item: MenuItem;
  qty: number;
  notes?: string;
}

const WAITER_KOT_OUTBOX_KEY = 'sultan_waiter_kot_outbox_v1';
const WAITER_KOT_OUTBOX_TTL_MS = 15 * 60 * 1000;

interface WaiterKotOutboxJob {
  clientRequestId: string;
  explicitTicketId: string;
  ownerKey: string;
  tableId?: string;
  prevTableSettledAt: number;
  cartOrders: any[];
  subTotal: number;
  ticket: any;
  createdAt: number;
}

let nativeMemoryWaiterOutbox: WaiterKotOutboxJob[] = [];

function readWaiterKotOutbox(): WaiterKotOutboxJob[] {
  const now = Date.now();
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) {
    nativeMemoryWaiterOutbox = nativeMemoryWaiterOutbox.filter(
      (j) => j && j.clientRequestId && j.ticket && now - Number(j.createdAt || 0) < WAITER_KOT_OUTBOX_TTL_MS
    );
    return nativeMemoryWaiterOutbox;
  }
  try {
    const raw = window.localStorage.getItem(WAITER_KOT_OUTBOX_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (j) => j && j.clientRequestId && j.ticket && now - Number(j.createdAt || 0) < WAITER_KOT_OUTBOX_TTL_MS
    );
  } catch {
    return [];
  }
}

function writeWaiterKotOutbox(jobs: WaiterKotOutboxJob[]) {
  const trimmed = jobs.slice(-30);
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) {
    nativeMemoryWaiterOutbox = trimmed;
    return;
  }
  try {
    window.localStorage.setItem(WAITER_KOT_OUTBOX_KEY, JSON.stringify(trimmed));
  } catch { }
}

let isFlushingWaiterOutbox = false;

async function flushWaiterKotOutbox(): Promise<void> {
  if (isFlushingWaiterOutbox) return;
  const jobs = readWaiterKotOutbox();
  if (jobs.length === 0) return;
  isFlushingWaiterOutbox = true;
  try {
    const base = getActiveServerHttpUrl().replace(/\/+$/, '');
    const candidates = Array.from(new Set([base, 'http://192.168.1.10:5050'].filter(Boolean)));
    const completedIds = new Set<string>();

    for (const job of jobs) {
      const now = Date.now();
      if (now - Number(job.createdAt || 0) >= WAITER_KOT_OUTBOX_TTL_MS) {
        completedIds.add(job.clientRequestId);
        continue;
      }
      const payload = JSON.stringify({
        clientRequestId: job.clientRequestId,
        ownerKey: job.ownerKey,
        tableId: job.tableId,
        prevTableSettledAt: job.prevTableSettledAt,
        cartOrders: job.cartOrders,
        subTotal: job.subTotal,
        ticket: job.ticket,
        createdAt: job.createdAt,
        clientNow: now,
        retryAgeMs: Math.max(0, now - Number(job.createdAt || now)),
      });
      for (const targetBase of candidates) {
        try {
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const tmr = ctrl ? setTimeout(() => ctrl.abort(), 7000) : null;
          const res = await fetch(`${targetBase}/api/pos/send-kot`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
            ...(ctrl ? { signal: ctrl.signal } : {}),
          });
          if (tmr) clearTimeout(tmr);
          if (res.ok) {
            const resp = await res.json().catch(() => null);
            if (resp && resp.success) {
              completedIds.add(job.clientRequestId);
              if (resp.ticket?.id) {
                useRestaurantStore.setState((s) => ({
                  tickets: (s.tickets || []).map((tk) =>
                    tk && tk.id === job.explicitTicketId ? { ...tk, ...resp.ticket, id: resp.ticket.id } : tk
                  ),
                }));
              }
              break;
            }
          }
        } catch { }
      }
    }

    if (completedIds.size > 0) {
      const latest = readWaiterKotOutbox();
      writeWaiterKotOutbox(latest.filter((j) => !completedIds.has(j.clientRequestId)));
    }
  } finally {
    isFlushingWaiterOutbox = false;
  }
}

const QUICK_ITEM_NOTES = [
  'Extra Spicy',
  'Less Spicy',
  'No Onion',
  'Less Oil',
  'Well Done',
  'No Ice',
  'Less Sugar',
];

const QUICK_ORDER_NOTES = ['Serve Together', 'Starters First', 'VIP Guest', 'Rush Priority'];

const CATEGORY_COLORS = [
  { bg: '#FDF2F4', border: '#E9A8B3', accent: '#52171B', text: '#52171B' },
  { bg: '#ECFDF5', border: '#A7F3D0', accent: '#059669', text: '#065F46' },
  { bg: '#FFFBEB', border: '#FDE68A', accent: '#D97706', text: '#92400E' },
  { bg: '#EFF6FF', border: '#BFDBFE', accent: '#2563EB', text: '#1E40AF' },
  { bg: '#F5F3FF', border: '#DDD6FE', accent: '#7C3AED', text: '#5B21B6' },
  { bg: '#FFF7ED', border: '#FED7AA', accent: '#EA580C', text: '#9A3412' },
  { bg: '#F0FDFA', border: '#99F6E4', accent: '#0D9488', text: '#115E59' },
  { bg: '#EEF2FF', border: '#C7D2FE', accent: '#4F46E5', text: '#3730A3' },
];

function getCategoryIcon(cat: string): keyof typeof Ionicons.glyphMap {
  const c = (cat || '').toLowerCase();
  if (c.includes('bbq') || c.includes('grill') || c.includes('tikka') || c.includes('kebab')) return 'bonfire-outline';
  if (c.includes('karahi') || c.includes('handi') || c.includes('curry') || c.includes('main')) return 'flame-outline';
  if (c.includes('drink') || c.includes('juice') || c.includes('shake') || c.includes('beverage') || c.includes('tea')) return 'wine-outline';
  if (c.includes('dessert') || c.includes('sweet') || c.includes('ice') || c.includes('kunafa')) return 'ice-cream-outline';
  if (c.includes('rice') || c.includes('biryani') || c.includes('mandi') || c.includes('pulao')) return 'restaurant-outline';
  if (c.includes('naan') || c.includes('roti') || c.includes('bread')) return 'nutrition-outline';
  if (c.includes('pizza') || c.includes('pasta')) return 'pizza-outline';
  if (c.includes('soup') || c.includes('salad')) return 'leaf-outline';
  if (c.includes('deal') || c.includes('platter') || c.includes('combo')) return 'pricetags-outline';
  return 'fast-food-outline';
}

function toggleNoteToken(current: string, token: string): string {
  const parts = current
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const exists = parts.some((p) => p.toLowerCase() === token.toLowerCase());
  if (exists) return parts.filter((p) => p.toLowerCase() !== token.toLowerCase()).join(', ');
  return [...parts, token].join(', ');
}

const CategoryCard = memo(function CategoryCard({
  name,
  count,
  index,
  onSelect,
}: {
  name: string;
  count: number;
  index: number;
  onSelect: (cat: string) => void;
}) {
  const theme = CATEGORY_COLORS[index % CATEGORY_COLORS.length];
  return (
    <TouchableOpacity
      style={[styles.catCard, { backgroundColor: theme.bg, borderColor: theme.border }]}
      onPress={() => onSelect(name)}
      activeOpacity={0.78}
    >
      <View style={[styles.catIconWrap, { backgroundColor: theme.accent }]}>
        <Ionicons name={getCategoryIcon(name)} size={24} color="#FFFFFF" />
      </View>
      <Text style={[styles.catTitle, { color: theme.text }]} numberOfLines={2}>
        {name}
      </Text>
      <Text style={styles.catCount}>
        {count} {count === 1 ? 'dish' : 'dishes'}
      </Text>
    </TouchableOpacity>
  );
});

const DishCard = memo(function DishCard({
  item,
  qtyInCart,
  isSoldOut,
  onAdd,
  onDecrement,
}: {
  item: MenuItem;
  qtyInCart: number;
  isSoldOut: boolean;
  onAdd: (item: MenuItem) => void;
  onDecrement: (item: MenuItem) => void;
}) {
  const hasVariants = Array.isArray(item.variants) && item.variants.length > 0;
  const priceLabel = hasVariants
    ? `Rs. ${Math.min(...item.variants!.map((v) => Number(v.price || 0))).toLocaleString()}+`
    : `Rs. ${Math.round(Number(item.price || 0)).toLocaleString()}`;

  return (
    <TouchableOpacity
      style={[
        styles.dishCard,
        qtyInCart > 0 && styles.dishCardInCart,
        isSoldOut && styles.dishCardSoldOut,
      ]}
      onPress={() => onAdd(item)}
      disabled={isSoldOut}
      activeOpacity={0.78}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={styles.dishName} numberOfLines={2}>
          {item.name}
        </Text>
        <View style={styles.dishMetaRow}>
          <Text style={styles.dishPrice}>{priceLabel}</Text>
          {hasVariants && (
            <View style={styles.variantPill}>
              <Text style={styles.variantPillText}>{item.variants!.length} Sizes</Text>
            </View>
          )}
          {isSoldOut && (
            <View style={styles.soldOutPill}>
              <Text style={styles.soldOutPillText}>SOLD OUT</Text>
            </View>
          )}
        </View>
      </View>

      {!isSoldOut && (
        <View style={styles.dishActionWrap}>
          {qtyInCart > 0 && !hasVariants ? (
            <View style={styles.stepperRow}>
              <TouchableOpacity
                style={styles.stepperBtn}
                onPress={(e) => {
                  e.stopPropagation?.();
                  onDecrement(item);
                }}
              >
                <Ionicons name="remove" size={16} color="#52171B" />
              </TouchableOpacity>
              <Text style={styles.stepperQty}>{qtyInCart}</Text>
              <TouchableOpacity
                style={[styles.stepperBtn, styles.stepperBtnAdd]}
                onPress={(e) => {
                  e.stopPropagation?.();
                  onAdd(item);
                }}
              >
                <Ionicons name="add" size={16} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.addBtn}>
              <Ionicons name="add" size={18} color="#FFFFFF" />
              {qtyInCart > 0 && <Text style={styles.addBtnCount}>{qtyInCart}</Text>}
            </View>
          )}
        </View>
      )}
    </TouchableOpacity>
  );
});

export default function TableOrderScreen() {
  const { tableId } = useLocalSearchParams();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const isLandscape = width >= 900 || (width > height && width >= 760);
  const catCols = width < 480 ? 2 : width < 760 ? 3 : isLandscape ? 3 : 4;

  // Targeted store bindings (lightweight — zero unrelated subscriptions)
  const tables = useRestaurantStore((s) => s.tables) || [];
  const tickets = useRestaurantStore((s) => s.tickets) || [];
  const staff = useRestaurantStore((s) => s.staff) || [];
  const menuItems = useRestaurantStore((s) => s.menuItems) || [];
  const storeCategories = useRestaurantStore((s) => s.categories) || [];
  const placeOrder = useRestaurantStore((s) => s.placeOrder);
  const updateTable = useRestaurantStore((s) => s.updateTable);
  const transferTable = useRestaurantStore((s) => s.transferTable);
  const unavailableIds = useOpsStore((s) => s.unavailableItemIds) || [];
  const systemSettings = useSettingsStore((s) => s.settings);
  const user = useAuthStore((s) => s.user);

  const currentStaff = useMemo(() => findActiveStaffMember(user, staff), [user, staff]);
  const unavailableSet = useMemo(() => new Set(unavailableIds), [unavailableIds]);

  const tableIdStr = String(tableId || '');
  const isTakeaway = tableIdStr === 'takeaway';
  const table = useMemo(() => tables.find((t) => t && t.id === tableIdStr), [tables, tableIdStr]);
  const tableName = isTakeaway ? 'Takeaway' : table ? table.name : `Table ${tableIdStr}`;
  const floorName = isTakeaway ? 'Counter' : table ? getTableFloor(table) : 'Floor';

  // Category-first menu navigation state: null = Show Categories Grid first!
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Cart & modals
  const [cart, setCart] = useState<CartEntry[]>([]);
  const [cartSheetVisible, setCartSheetVisible] = useState(false);
  const [variantModalItem, setVariantModalItem] = useState<MenuItem | null>(null);
  const [variantNoteDraft, setVariantNoteDraft] = useState('');
  const [noteModalItem, setNoteModalItem] = useState<CartEntry | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [orderNotes, setOrderNotes] = useState('');

  // Pre-KOT Guest Repeat Confirmation Modal (#5)
  const [confirmKotModalVisible, setConfirmKotModalVisible] = useState(false);
  const [isSendingKot, setIsSendingKot] = useState(false);
  // Synchronous ref guard prevents sub-50ms Android double-tap from firing placeOrder twice (eliminates 2x bill qty!)
  const isSendingKotRef = useRef(false);

  // Post-KOT Confirmation Modal (#6)
  const [kotSentInfo, setKotSentInfo] = useState<{
    kotNumber: string;
    itemsCount: number;
    stations: string;
    total: number;
  } | null>(null);

  // Read-Only Running Bill Summary Modal (#7 — NO payment collect!)
  const [billSummaryVisible, setBillSummaryVisible] = useState(false);
  const [moveModalVisible, setMoveModalVisible] = useState(false);

  // Active running tickets for this table (read-only bill view)
  const activeTickets = useMemo(
    () =>
      tickets.filter(
        (tk) =>
          tk &&
          !tk.isSettled &&
          tk.tableId === tableIdStr &&
          tk.tableId !== 'SETTLED-HISTORY' &&
          tk.tableId !== 'SETTLED-ORDER' &&
          !tk.isMinusKot &&
          tk.kotType !== 'MINUS'
      ),
    [tickets, tableIdStr]
  );

  const runningItems = useMemo(() => {
    const map = new Map<string, { name: string; qty: number; price: number; notes?: string }>();
    if (activeTickets.length > 0) {
      for (const tk of activeTickets) {
        for (const it of tk.items || []) {
          if (!it) continue;
          const k = `${it.id || it.name}::${it.price || 0}`;
          const prev = map.get(k);
          const q = Math.max(0, Number(it.qty || 1));
          if (prev) prev.qty += q;
          else map.set(k, { name: it.name, qty: q, price: Number(it.price || 0), notes: it.notes });
        }
      }
    } else if (table && Array.isArray(table.orders) && table.orders.length > 0) {
      for (const it of table.orders) {
        if (!it) continue;
        const k = `${it.id || it.name}::${it.price || 0}`;
        const prev = map.get(k);
        const q = Math.max(0, Number(it.qty || 1));
        if (prev) prev.qty += q;
        else map.set(k, { name: it.name, qty: q, price: Number(it.price || 0), notes: it.notes });
      }
    }
    return Array.from(map.values());
  }, [activeTickets, table]);

  const runningSubTotal = useMemo(
    () => runningItems.reduce((sum, it) => sum + it.price * it.qty, 0),
    [runningItems]
  );
  const runningTax = useMemo(
    () => (systemSettings.taxEnabled ? Math.round(runningSubTotal * ((systemSettings.taxRatePercent || 0) / 100)) : 0),
    [runningSubTotal, systemSettings.taxEnabled, systemSettings.taxRatePercent]
  );
  const runningService = useMemo(
    () =>
      systemSettings.serviceChargeEnabled
        ? Math.round(runningSubTotal * ((systemSettings.serviceChargePercent || 0) / 100))
        : 0,
    [runningSubTotal, systemSettings.serviceChargeEnabled, systemSettings.serviceChargePercent]
  );
  const runningGrandTotal = useMemo(
    () => Math.max(Number(table?.billTotal || 0), runningSubTotal + runningTax + runningService),
    [table?.billTotal, runningSubTotal, runningTax, runningService]
  );

  const isExistingOrderActive =
    activeTickets.length > 0 || table?.status === 'occupied' || table?.status === 'billed';

  const sortedActiveTickets = useMemo(
    () => [...activeTickets].sort((a, b) => Number(a.timePlaced || 0) - Number(b.timePlaced || 0)),
    [activeTickets]
  );

  const earliestTicketTimePlaced = useMemo(() => {
    let earliest = 0;
    for (const tk of sortedActiveTickets) {
      const tp = Number(tk.timePlaced || 0);
      if (Number.isFinite(tp) && tp > 0 && (earliest === 0 || tp < earliest)) {
        earliest = tp;
      }
    }
    return earliest;
  }, [sortedActiveTickets]);

  const orderTakenAt = useMemo(
    () => (isExistingOrderActive ? resolveTableOrderTakenAt(table, earliestTicketTimePlaced) : null),
    [isExistingOrderActive, table, earliestTicketTimePlaced]
  );
  const orderTakenLabel = useMemo(() => formatOrderClockTime(orderTakenAt), [orderTakenAt]);

  // Category list with dish counts
  const categoriesWithCounts = useMemo(() => {
    const countMap = new Map<string, number>();
    for (const c of storeCategories) {
      const clean = String(c || '').trim();
      if (clean && clean.toLowerCase() !== 'all') countMap.set(clean, 0);
    }
    for (const m of menuItems) {
      if (!m || !m.name) continue;
      const cat = String(m.category || 'Other').trim();
      if (!cat || cat.toLowerCase() === 'all') continue;
      countMap.set(cat, (countMap.get(cat) || 0) + 1);
    }
    return Array.from(countMap.entries())
      .filter(([, cnt]) => cnt > 0)
      .map(([name, count]) => ({ name, count }));
  }, [storeCategories, menuItems]);

  // Visible dishes when a category is selected OR when user types in search box
  const showingDishes = Boolean(selectedCategory || searchQuery.trim());
  const visibleDishes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menuItems.filter((m) => {
      if (!m || !m.name) return false;
      if (q) {
        return (
          m.name.toLowerCase().includes(q) ||
          String(m.category || '').toLowerCase().includes(q)
        );
      }
      if (selectedCategory) {
        return String(m.category || 'Other').trim().toLowerCase() === selectedCategory.toLowerCase();
      }
      return false;
    });
  }, [menuItems, selectedCategory, searchQuery]);

  // Fast O(1) cart qty map
  const cartQtyMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const c of cart) {
      map[c.item.id] = (map[c.item.id] || 0) + c.qty;
      const baseId = c.item.id.includes('__v_') ? c.item.id.split('__v_')[0] : c.item.id;
      if (baseId !== c.item.id) map[baseId] = (map[baseId] || 0) + c.qty;
    }
    return map;
  }, [cart]);

  const cartTotal = useMemo(
    () => cart.reduce((sum, c) => sum + Number(c.item.price || 0) * c.qty, 0),
    [cart]
  );
  const cartTotalQty = useMemo(() => cart.reduce((sum, c) => sum + c.qty, 0), [cart]);

  const availableTransferTables = useMemo(
    () => tables.filter((t) => t && t.id !== tableIdStr && t.status === 'available'),
    [tables, tableIdStr]
  );

  const isItemSoldOut = useCallback(
    (item: MenuItem) =>
      unavailableSet.has(item.id) ||
      Boolean(item.trackStock && typeof item.stockQty === 'number' && item.stockQty <= 0),
    [unavailableSet]
  );

  const handleAddItem = useCallback(
    (item: MenuItem) => {
      if (isItemSoldOut(item)) return;
      if (Array.isArray(item.variants) && item.variants.length > 0) {
        setVariantNoteDraft('');
        setVariantModalItem(item);
        return;
      }
      setCart((prev) => {
        const idx = prev.findIndex((c) => c.item.id === item.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
          return next;
        }
        return [...prev, { item, qty: 1 }];
      });
    },
    [isItemSoldOut]
  );

  const handleDecrementMenuItem = useCallback((item: MenuItem) => {
    setCart((prev) =>
      prev
        .map((c) => (c.item.id === item.id ? { ...c, qty: c.qty - 1 } : c))
        .filter((c) => c.qty > 0)
    );
  }, []);

  const handleUpdateCartQty = (itemId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.item.id === itemId ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0)
    );
  };

  const handleSelectVariant = (variant: { name: string; price: number }) => {
    if (!variantModalItem) return;
    const variantId = `${variantModalItem.id}__v_${variant.name}`;
    const variantItem: MenuItem = {
      ...variantModalItem,
      id: variantId,
      name: `${variantModalItem.name} (${variant.name})`,
      price: Number(variant.price || 0),
      variants: undefined,
    };
    const cleanNote = variantNoteDraft.trim() || undefined;
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.item.id === variantId);
      if (idx >= 0) {
        const next = prev.slice();
        const merged = cleanNote
          ? Array.from(new Set([next[idx].notes, cleanNote].filter(Boolean))).join(', ')
          : next[idx].notes;
        next[idx] = { ...next[idx], qty: next[idx].qty + 1, notes: merged };
        return next;
      }
      return [...prev, { item: variantItem, qty: 1, notes: cleanNote }];
    });
    setVariantModalItem(null);
    setVariantNoteDraft('');
  };

  const handleSaveItemNote = () => {
    if (!noteModalItem) return;
    const clean = noteDraft.trim() || undefined;
    setCart((prev) =>
      prev.map((c) => (c.item.id === noteModalItem.item.id ? { ...c, notes: clean } : c))
    );
    setNoteModalItem(null);
    setNoteDraft('');
  };

  // Auto-flush any pending Waiter KOT outbox jobs on mount, reconnect, and every 6s (weak Rooftop Wi-Fi resilience!)
  useEffect(() => {
    flushWaiterKotOutbox().catch(() => { });
    const interval = setInterval(() => {
      flushWaiterKotOutbox().catch(() => { });
    }, 6000);
    const onOnline = () => {
      flushWaiterKotOutbox().catch(() => { });
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }
    return () => {
      clearInterval(interval);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    };
  }, []);

  // STEP #5 -> #6: Confirmed KOT Dispatch via Fast Atomic Master Server /api/pos/send-kot!
  const handleConfirmAndSendKot = async () => {
    if (cart.length === 0 || isSendingKot || isSendingKotRef.current) return;
    isSendingKotRef.current = true;
    setIsSendingKot(true);

    try {
      // Phase 4 #12: Live Out-of-Stock ("Sold Out") Race Check BEFORE sending KOT
      const liveUnavailable = new Set(
        (useOpsStore.getState().unavailableItemIds || []).map((x) => String(x || '').trim().toLowerCase())
      );
      const liveMenu = useRestaurantStore.getState().menuItems || [];
      const soldOutInCart: string[] = [];
      for (const c of cart) {
        const idLow = String(c.item?.id || '').trim().toLowerCase();
        const baseId = idLow.replace(/::p\d+(\.\d+)?$/i, '').split('::')[0];
        const baseNoVar = baseId.replace(/-[^-]+$/, '');
        const menuRec = liveMenu.find((m) => {
          if (!m) return false;
          const mId = String(m.id || '').trim().toLowerCase();
          return mId === idLow || mId === baseId || mId === baseNoVar;
        });
        if (
          liveUnavailable.has(idLow) ||
          liveUnavailable.has(baseId) ||
          liveUnavailable.has(baseNoVar) ||
          menuRec?.available === false
        ) {
          soldOutInCart.push(c.item?.name || c.item?.id || 'Item');
        }
      }
      if (soldOutInCart.length > 0) {
        const uniqueNames = Array.from(new Set(soldOutInCart));
        const msg = `⚠️ SOLD OUT! Kitchen ne yeh dish(es) khatam (Out of Stock) mark kar di hain:\n\n• ${uniqueNames.join('\n• ')}\n\nInhein cart se hata kar KOT dobara bhejein.`;
        if (Platform.OS === 'web') window.alert(msg);
        else Alert.alert('Dish Sold Out', msg);
        return;
      }
      const roundNum = activeTickets.length + 1;
      const isAddOn = isExistingOrderActive || activeTickets.length > 0;
      const kotItems = cart.map((c) => ({
        item: c.item,
        qty: c.qty,
        notes: c.notes?.trim() || undefined,
      }));
      const combinedNote = orderNotes.trim() || undefined;

      const orderServerName =
        table && table.status !== 'available' && table.server
          ? table.server
          : currentStaff?.name || user?.name || 'Order Taker';
      const orderServerId =
        table && table.status !== 'available' && table.serverId
          ? table.serverId
          : currentStaff?.id || user?.staffId || user?.id;

      // Globally unique date-scoped Waiter KOT ID (zero cross-day collision!)
      const nowDt = new Date();
      const kotYmd = `${nowDt.getFullYear()}${String(nowDt.getMonth() + 1).padStart(2, '0')}${String(nowDt.getDate()).padStart(2, '0')}`;
      const explicitTicketId = `KOT-${kotYmd}-W${Date.now().toString(36).slice(-5).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const newBillTotal = (table?.billTotal || runningSubTotal) + cartTotal;

      // 1. Update local store immediately with skipSync=true on BOTH placeOrder & updateTable
      // so weak Wi-Fi NEVER fires a competing full /api/sync burst alongside lightweight 2KB /api/pos/send-kot!
      placeOrder(
        tableIdStr,
        orderServerName,
        kotItems,
        isAddOn,
        orderServerId,
        combinedNote,
        undefined,
        { explicitTicketId, orderTakenBy: orderServerName, skipSync: true }
      );

      const safeNow = Math.max(Date.now(), table?.lastSettledAt ? Number(table.lastSettledAt) + 1000 : 0);
      if (table) {
        updateTable(
          table.id,
          {
            ...(table.status !== 'occupied' && table.status !== 'billed'
              ? { status: 'occupied', occupiedSince: safeNow }
              : {}),
            ordersUpdatedAt: safeNow,
            server: orderServerName,
            serverId: orderServerId,
            billTotal: newBillTotal,
          },
          { skipSync: true }
        );
      }

      // Grab the exact created ticket & table orders from store for atomic dispatch
      const latestState = useRestaurantStore.getState();
      const createdTicket = (latestState.tickets || []).find((tk) => tk && tk.id === explicitTicketId) || null;
      const latestTable = (latestState.tables || []).find((t) => t && t.id === tableIdStr) || table;

      // 2. Fast 2KB Atomic POST /api/pos/send-kot with durable idempotent Waiter outbox fallback
      let displayKotNo = `Round #${roundNum}`;
      let atomicAcked = false;
      const base = getActiveServerHttpUrl().replace(/\/+$/, '');
      const candidates = Array.from(new Set([base, 'http://192.168.1.10:5050'].filter(Boolean)));
      const createdAtMs = Date.now();
      const clientRequestId = `otkot_${explicitTicketId}_${createdAtMs}`;

      if (createdTicket) {
        const outboxJob: WaiterKotOutboxJob = {
          clientRequestId,
          explicitTicketId,
          ownerKey: tableIdStr,
          tableId: isTakeaway ? undefined : tableIdStr,
          prevTableSettledAt: Number(table?.lastSettledAt || 0),
          cartOrders: Array.isArray(latestTable?.orders) ? latestTable.orders : [],
          subTotal: newBillTotal,
          ticket: createdTicket,
          createdAt: createdAtMs,
        };
        // Persist in durable outbox BEFORE network call so app reload/Wi-Fi drop never loses the KOT
        writeWaiterKotOutbox([...readWaiterKotOutbox(), outboxJob]);

        const atomicBody = JSON.stringify({
          clientRequestId: outboxJob.clientRequestId,
          ownerKey: outboxJob.ownerKey,
          tableId: outboxJob.tableId,
          prevTableSettledAt: outboxJob.prevTableSettledAt,
          cartOrders: outboxJob.cartOrders,
          subTotal: outboxJob.subTotal,
          ticket: outboxJob.ticket,
          createdAt: createdAtMs,
          clientNow: Date.now(),
          retryAgeMs: 0,
        });

        for (const targetBase of candidates) {
          try {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const tmr = ctrl ? setTimeout(() => ctrl.abort(), 7000) : null;
            const res = await fetch(`${targetBase}/api/pos/send-kot`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: atomicBody,
              ...(ctrl ? { signal: ctrl.signal } : {}),
            });
            if (tmr) clearTimeout(tmr);
            if (res.status === 409) {
              const errData = await res.json().catch(() => null);
              if (errData && errData.soldOutBlocked) {
                // Server caught sub-second Sold-Out race! Roll back optimistic local ticket & drop outbox job!
                writeWaiterKotOutbox(readWaiterKotOutbox().filter((j) => j.clientRequestId !== clientRequestId));
                useRestaurantStore.setState((s) => ({
                  tickets: (s.tickets || []).filter((tk) => tk && tk.id !== explicitTicketId),
                }));
                const blockedMsg = errData.error || `Sold Out: ${(errData.soldOutItems || []).join(', ')}`;
                if (Platform.OS === 'web') window.alert(`🚫 ${blockedMsg}`);
                else Alert.alert('Dish Sold Out (Blocked)', blockedMsg);
                setIsSendingKot(false);
                return;
              }
            }
            if (res.ok) {
              const resp = await res.json().catch(() => null);
              if (resp && resp.success) {
                atomicAcked = true;
                // Remove from durable outbox immediately on ACK
                writeWaiterKotOutbox(readWaiterKotOutbox().filter((j) => j.clientRequestId !== clientRequestId));
                const authSeq = Number(resp.orderSeq || resp.ticket?.unifiedOrderSeq || 0);
                if (authSeq > 0) displayKotNo = `KOT #${authSeq}`;
                else if (resp.ticket?.id) displayKotNo = String(resp.ticket.id);

                // Reconcile local ticket ID & table state with authoritative server response
                // (prevents duplicate KOTs or source-table ghost orders if server redirected an offline add-on!)
                if (resp.ticket?.id || resp.table || resp.redirectedToTableId) {
                  useRestaurantStore.setState((s) => ({
                    tickets: resp.ticket?.id
                      ? (s.tickets || []).map((tk) =>
                        tk && tk.id === explicitTicketId
                          ? { ...tk, ...resp.ticket, id: resp.ticket.id }
                          : tk
                      )
                      : s.tickets,
                    tables: (s.tables || []).map((tbl) => {
                      if (!tbl) return tbl;
                      if (resp.table && tbl.id === resp.table.id) {
                        return { ...tbl, ...resp.table };
                      }
                      if (resp.redirectedFromTableId && tbl.id === resp.redirectedFromTableId && tbl.id !== resp.redirectedToTableId) {
                        return {
                          ...tbl,
                          status: 'available',
                          billTotal: 0,
                          orders: [],
                          ordersUpdatedAt: undefined,
                          server: undefined,
                          serverId: undefined,
                          occupiedSince: undefined,
                          lastSettledAt: Math.max(Number(tbl.lastSettledAt || 0), Date.now()),
                        };
                      }
                      return tbl;
                    }),
                    ...(resp.invoiceSequenceState ? { invoiceSequenceState: resp.invoiceSequenceState } : {}),
                  }));
                }
                break;
              }
            }
          } catch {}
        }
      }

      // Both web (localStorage) & native (in-memory) outbox retry safely with the SAME clientRequestId every 6s (zero duplicate!)
      if (!atomicAcked) {
        flushWaiterKotOutbox().catch(() => { });
      }

      const hasMain = cart.some((c) => (c.item.station || 'main') !== 'juice');
      const hasJuice = cart.some((c) => c.item.station === 'juice');
      const stationsLabel = [hasMain ? 'Main Kitchen' : '', hasJuice ? 'Juice Bar' : '']
        .filter(Boolean)
        .join(' & ') || 'Kitchen';

      const sentQty = cartTotalQty;
      const sentTotal = cartTotal;

      setCart([]);
      setOrderNotes('');
      setConfirmKotModalVisible(false);
      setCartSheetVisible(false);
      setKotSentInfo({
        kotNumber: displayKotNo,
        itemsCount: sentQty,
        stations: stationsLabel,
        total: sentTotal,
      });
    } finally {
      isSendingKotRef.current = false;
      setIsSendingKot(false);
    }
  };

  const handleTransferTable = (targetTable: Table, note: string) => {
    if (!table) return;
    const movedBy = currentStaff?.name || user?.name || 'Order Taker';
    transferTable(table.id, targetTable.id, note, movedBy);
    broadcastImmediately();
    setMoveModalVisible(false);
    const doneMsg = `Moved ${table.name} -> ${targetTable.name}`;
    if (Platform.OS === 'web') window.alert(doneMsg);
    else Alert.alert('Table Moved', doneMsg);
    router.replace(`/waiter/order/${targetTable.id}` as any);
  };

  const renderCategoryCard = useCallback(
    ({ item, index }: { item: { name: string; count: number }; index: number }) => (
      <CategoryCard
        name={item.name}
        count={item.count}
        index={index}
        onSelect={(cat) => {
          setSelectedCategory(cat);
          setSearchQuery('');
        }}
      />
    ),
    []
  );

  const renderDishCard = useCallback(
    ({ item }: { item: MenuItem }) => (
      <DishCard
        item={item}
        qtyInCart={cartQtyMap[item.id] || 0}
        isSoldOut={isItemSoldOut(item)}
        onAdd={handleAddItem}
        onDecrement={handleDecrementMenuItem}
      />
    ),
    [cartQtyMap, isItemSoldOut, handleAddItem, handleDecrementMenuItem]
  );

  const renderCartListContent = () => (
    <View style={{ flex: 1 }}>
      {cart.length === 0 ? (
        <View style={styles.emptyCartBox}>
          <Ionicons name="cart-outline" size={38} color="#CBD5E1" />
          <Text style={styles.emptyCartTitle}>No New Items Yet</Text>
          <Text style={styles.emptyCartSub}>
            Category select kar ke dishes add karein
          </Text>
        </View>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 8 }}>
          {cart.map((entry) => (
            <View key={entry.item.id} style={styles.cartRow}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={styles.cartItemName}>{entry.item.name}</Text>
                <Text style={styles.cartItemPrice}>
                  Rs. {Math.round(entry.item.price).toLocaleString()} x {entry.qty} ={' '}
                  <Text style={{ fontWeight: '900', color: '#52171B' }}>
                    Rs. {Math.round(entry.item.price * entry.qty).toLocaleString()}
                  </Text>
                </Text>
                {entry.notes ? (
                  <Text style={styles.cartItemNote}>Note: {entry.notes}</Text>
                ) : null}
              </View>

              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                <View style={styles.stepperRow}>
                  <TouchableOpacity
                    style={styles.stepperBtn}
                    onPress={() => handleUpdateCartQty(entry.item.id, -1)}
                  >
                    <Ionicons name="remove" size={15} color="#52171B" />
                  </TouchableOpacity>
                  <Text style={styles.stepperQty}>{entry.qty}</Text>
                  <TouchableOpacity
                    style={[styles.stepperBtn, styles.stepperBtnAdd]}
                    onPress={() => handleUpdateCartQty(entry.item.id, 1)}
                  >
                    <Ionicons name="add" size={15} color="#FFFFFF" />
                  </TouchableOpacity>
                </View>

                <TouchableOpacity
                  style={styles.noteTagBtn}
                  onPress={() => {
                    setNoteModalItem(entry);
                    setNoteDraft(entry.notes || '');
                  }}
                >
                  <Ionicons name="create-outline" size={12} color="#B45309" />
                  <Text style={styles.noteTagText}>{entry.notes ? 'Edit Note' : '+ Note'}</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </ScrollView>
      )}

      {/* Cart Footer: Review & Send KOT */}
      <View style={styles.cartFooter}>
        <View style={styles.cartTotalRow}>
          <Text style={styles.cartTotalLabel}>New Order ({cartTotalQty} items)</Text>
          <Text style={styles.cartTotalVal}>Rs. {Math.round(cartTotal).toLocaleString()}</Text>
        </View>
        <TouchableOpacity
          style={[styles.sendKotBtn, cart.length === 0 && styles.sendKotBtnDisabled]}
          disabled={cart.length === 0}
          onPress={() => {
            setCartSheetVisible(false);
            setConfirmKotModalVisible(true);
          }}
          activeOpacity={0.85}
        >
          <Ionicons name="checkmark-done" size={20} color="#FFFFFF" />
          <Text style={styles.sendKotBtnText}>Confirm & Send KOT</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <StatusBar barStyle="light-content" />

      {/* CLEAN TOP HEADER */}
      <View style={styles.topBar}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => router.replace('/waiter' as any)}
          activeOpacity={0.75}
        >
          <Ionicons name="arrow-back" size={20} color="#F3D179" />
        </TouchableOpacity>

        <View style={{ flex: 1 }}>
          <Text style={styles.tableTitle} numberOfLines={1}>
            {tableName}
          </Text>
          <Text style={styles.tableFloorSub} numberOfLines={1}>
            {orderTakenLabel ? `${floorName} • Order: ${orderTakenLabel}` : floorName}
          </Text>
        </View>

        {/* Read-Only Table Bill Pill (#7 — NO payment collection!) */}
        {runningItems.length > 0 && (
          <TouchableOpacity
            style={styles.readOnlyBillPill}
            onPress={() => setBillSummaryVisible(true)}
            activeOpacity={0.8}
          >
            <Ionicons name="receipt-outline" size={15} color="#24050A" />
            <Text style={styles.readOnlyBillText}>
              Bill Rs. {Math.round(runningGrandTotal).toLocaleString()}
            </Text>
          </TouchableOpacity>
        )}

        {!isTakeaway && table && isExistingOrderActive && (
          <TouchableOpacity
            style={styles.moveTableBtn}
            onPress={() => setMoveModalVisible(true)}
            activeOpacity={0.8}
          >
            <Ionicons name="swap-horizontal" size={16} color="#F3D179" />
          </TouchableOpacity>
        )}

        <SyncStatusBadge compact />
      </View>

      {/* MAIN WORKSPACE */}
      <View style={styles.workspace}>
        {/* LEFT / MAIN AREA: SEARCH + CATEGORIES OR ITEMS */}
        <View style={{ flex: 1 }}>
          {/* Quick Dish Search + Back to Categories Header */}
          <View style={styles.menuTopControls}>
            {showingDishes && (
              <TouchableOpacity
                style={styles.backToCatsBtn}
                onPress={() => {
                  setSelectedCategory(null);
                  setSearchQuery('');
                }}
                activeOpacity={0.8}
              >
                <Ionicons name="arrow-back" size={18} color="#FFFFFF" />
                <Text style={styles.backToCatsText}>Categories</Text>
              </TouchableOpacity>
            )}

            <View style={styles.dishSearchWrap}>
              <Ionicons name="search" size={16} color="#64748B" />
              <TextInput
                style={styles.dishSearchInput}
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Search any dish..."
                placeholderTextColor="#94A3B8"
              />
              {searchQuery.length > 0 && (
                <TouchableOpacity onPress={() => setSearchQuery('')}>
                  <Ionicons name="close-circle" size={17} color="#94A3B8" />
                </TouchableOpacity>
              )}
            </View>
          </View>

          {/* STEP 1: CATEGORIES GRID (FIRST!) OR STEP 2: ITEMS LIST */}
          {!showingDishes ? (
            <FlatList
              key={`cats_${catCols}`}
              data={categoriesWithCounts}
              renderItem={renderCategoryCard}
              keyExtractor={(item) => item.name}
              numColumns={catCols}
              contentContainerStyle={styles.catsGridContent}
              columnWrapperStyle={styles.catsGridRow}
              showsVerticalScrollIndicator={false}
              ListHeaderComponent={
                <Text style={styles.sectionPrompt}>
                  Select Category • کیٹیگری منتخب کریں
                </Text>
              }
              ListEmptyComponent={
                <View style={styles.emptyCartBox}>
                  <Text style={styles.emptyCartTitle}>Menu loading from server...</Text>
                </View>
              }
            />
          ) : (
            <FlatList
              data={visibleDishes}
              renderItem={renderDishCard}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.dishesListContent}
              showsVerticalScrollIndicator={false}
              removeClippedSubviews={Platform.OS === 'android'}
              initialNumToRender={16}
              maxToRenderPerBatch={14}
              windowSize={5}
              ListHeaderComponent={
                <View style={styles.activeCatBanner}>
                  <Text style={styles.activeCatBannerTitle}>
                    {searchQuery.trim()
                      ? `Search: "${searchQuery.trim()}"`
                      : selectedCategory}
                  </Text>
                  <Text style={styles.activeCatBannerCount}>
                    {visibleDishes.length} {visibleDishes.length === 1 ? 'item' : 'items'}
                  </Text>
                </View>
              }
              ListEmptyComponent={
                <View style={styles.emptyCartBox}>
                  <Ionicons name="restaurant-outline" size={38} color="#CBD5E1" />
                  <Text style={styles.emptyCartTitle}>No dishes found</Text>
                </View>
              }
            />
          )}
        </View>

        {/* LANDSCAPE RIGHT CART SIDEBAR */}
        {isLandscape && (
          <View style={styles.landscapeCartSidebar}>
            <View style={styles.cartHeader}>
              <Text style={styles.cartHeaderTitle}>New Order Cart</Text>
              {cart.length > 0 && (
                <TouchableOpacity onPress={() => setCart([])}>
                  <Text style={styles.clearCartText}>Clear</Text>
                </TouchableOpacity>
              )}
            </View>
            {renderCartListContent()}
          </View>
        )}
      </View>

      {/* PORTRAIT BOTTOM STICKY CART BAR */}
      {!isLandscape && cart.length > 0 && (
        <View style={styles.mobileStickyBar}>
          <TouchableOpacity
            style={styles.mobileCartSummaryBtn}
            onPress={() => setCartSheetVisible(true)}
            activeOpacity={0.85}
          >
            <View style={styles.mobileCartBadge}>
              <Text style={styles.mobileCartBadgeText}>{cartTotalQty}</Text>
            </View>
            <View>
              <Text style={styles.mobileCartTotalText}>
                Rs. {Math.round(cartTotal).toLocaleString()}
              </Text>
              <Text style={styles.mobileCartTapHint}>Tap to edit items</Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.mobileReviewKotBtn}
            onPress={() => setConfirmKotModalVisible(true)}
            activeOpacity={0.85}
          >
            <Ionicons name="checkmark-done" size={19} color="#FFFFFF" />
            <Text style={styles.mobileReviewKotText}>Send KOT</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ============================================================ */}
      {/* PORTRAIT CART SHEET MODAL                                    */}
      {/* ============================================================ */}
      <Modal
        visible={cartSheetVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCartSheetVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { height: '80%', maxWidth: 520 }]}>
            <View style={styles.modalHeader}>
              <Ionicons name="cart" size={20} color="#F3D179" />
              <Text style={[styles.modalHeaderTitle, { flex: 1 }]}>
                Order Cart • {tableName}
              </Text>
              {cart.length > 0 && (
                <TouchableOpacity onPress={() => setCart([])} style={{ marginRight: 10 }}>
                  <Text style={{ color: '#FCA5A5', fontSize: 12.5, fontWeight: '800' }}>Clear</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity onPress={() => setCartSheetVisible(false)}>
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
            {renderCartListContent()}
          </View>
        </View>
      </Modal>

      {/* ============================================================ */}
      {/* VARIANT / SIZE PICKER MODAL                                  */}
      {/* ============================================================ */}
      <Modal
        visible={Boolean(variantModalItem)}
        transparent
        animationType="fade"
        onRequestClose={() => setVariantModalItem(null)}
      >
        <View style={styles.modalBackdrop}>
          {variantModalItem && (
            <View style={[styles.modalCard, { maxWidth: 440 }]}>
              <View style={styles.modalHeader}>
                <Text style={[styles.modalHeaderTitle, { flex: 1 }]} numberOfLines={2}>
                  {variantModalItem.name}
                </Text>
                <TouchableOpacity onPress={() => setVariantModalItem(null)}>
                  <Ionicons name="close" size={22} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
                <Text style={styles.fieldLabel}>Select Size / Option:</Text>
                <View style={{ gap: 8 }}>
                  {(variantModalItem.variants || []).map((v) => (
                    <TouchableOpacity
                      key={v.name}
                      style={styles.variantChoiceBtn}
                      onPress={() => handleSelectVariant(v)}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.variantChoiceName}>{v.name}</Text>
                      <Text style={styles.variantChoicePrice}>
                        Rs. {Math.round(Number(v.price || 0)).toLocaleString()}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text style={styles.fieldLabel}>Optional Dish Note:</Text>
                <View style={styles.chipsWrap}>
                  {QUICK_ITEM_NOTES.map((tok) => {
                    const active = variantNoteDraft.toLowerCase().includes(tok.toLowerCase());
                    return (
                      <TouchableOpacity
                        key={tok}
                        style={[styles.noteChip, active && styles.noteChipActive]}
                        onPress={() => setVariantNoteDraft((prev) => toggleNoteToken(prev, tok))}
                      >
                        <Text style={[styles.noteChipText, active && styles.noteChipTextActive]}>
                          {tok}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <TextInput
                  style={styles.simpleInput}
                  value={variantNoteDraft}
                  onChangeText={setVariantNoteDraft}
                  placeholder="Custom note (Optional)..."
                  placeholderTextColor="#94A3B8"
                />
              </ScrollView>
            </View>
          )}
        </View>
      </Modal>

      {/* ============================================================ */}
      {/* ITEM NOTE MODAL                                              */}
      {/* ============================================================ */}
      <Modal
        visible={Boolean(noteModalItem)}
        transparent
        animationType="fade"
        onRequestClose={() => setNoteModalItem(null)}
      >
        <View style={styles.modalBackdrop}>
          {noteModalItem && (
            <View style={[styles.modalCard, { maxWidth: 420 }]}>
              <View style={styles.modalHeader}>
                <Text style={[styles.modalHeaderTitle, { flex: 1 }]} numberOfLines={1}>
                  Note: {noteModalItem.item.name}
                </Text>
                <TouchableOpacity onPress={() => setNoteModalItem(null)}>
                  <Ionicons name="close" size={22} color="#FFFFFF" />
                </TouchableOpacity>
              </View>
              <View style={{ padding: 16, gap: 12 }}>
                <View style={styles.chipsWrap}>
                  {QUICK_ITEM_NOTES.map((tok) => {
                    const active = noteDraft.toLowerCase().includes(tok.toLowerCase());
                    return (
                      <TouchableOpacity
                        key={tok}
                        style={[styles.noteChip, active && styles.noteChipActive]}
                        onPress={() => setNoteDraft((prev) => toggleNoteToken(prev, tok))}
                      >
                        <Text style={[styles.noteChipText, active && styles.noteChipTextActive]}>
                          {tok}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <TextInput
                  style={styles.simpleInput}
                  value={noteDraft}
                  onChangeText={setNoteDraft}
                  placeholder="Kitchen instruction..."
                  placeholderTextColor="#94A3B8"
                />
                <TouchableOpacity style={styles.confirmGreenBtn} onPress={handleSaveItemNote}>
                  <Text style={styles.confirmGreenBtnText}>Save Note</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>

      {/* ============================================================ */}
      {/* MODAL #5: PRE-KOT ORDER REPEAT & CONFIRMATION POPUP          */}
      {/* ============================================================ */}
      <Modal
        visible={confirmKotModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!isSendingKot) setConfirmKotModalVisible(false);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 500, maxHeight: '90%' }]}>
            <View style={styles.modalHeader}>
              <Ionicons name="megaphone" size={22} color="#F3D179" />
              <View style={{ flex: 1 }}>
                <Text style={styles.modalHeaderTitle}>
                  Repeat & Confirm Order • آرڈر کنفرم کریں
                </Text>
                <Text style={styles.modalHeaderSub}>
                  {tableName} ({floorName}) — Guest ko yeh items repeat karein
                </Text>
              </View>
              <TouchableOpacity
                disabled={isSendingKot}
                onPress={() => setConfirmKotModalVisible(false)}
              >
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>

            <View style={styles.repeatNoticeBanner}>
              <Ionicons name="information-circle" size={18} color="#92400E" />
              <Text style={styles.repeatNoticeText}>
                KOT bhejne se pehle guest ko poora order repeat kar ke tasalli kar lein!
              </Text>
            </View>

            <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ padding: 14, gap: 8 }}>
              {cart.map((entry, idx) => (
                <View key={entry.item.id} style={styles.confirmOrderRow}>
                  <View style={styles.confirmQtyCircle}>
                    <Text style={styles.confirmQtyText}>{entry.qty}x</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.confirmItemName}>
                      {idx + 1}. {entry.item.name}
                    </Text>
                    {entry.notes ? (
                      <Text style={styles.confirmItemNote}>Note: {entry.notes}</Text>
                    ) : null}
                  </View>
                  <Text style={styles.confirmItemPrice}>
                    Rs. {Math.round(entry.item.price * entry.qty).toLocaleString()}
                  </Text>
                </View>
              ))}

              {/* Optional Order Note */}
              <View style={{ marginTop: 6, gap: 6 }}>
                <Text style={styles.fieldLabel}>Order Instruction (Optional):</Text>
                <View style={styles.chipsWrap}>
                  {QUICK_ORDER_NOTES.map((tok) => {
                    const active = orderNotes.toLowerCase().includes(tok.toLowerCase());
                    return (
                      <TouchableOpacity
                        key={tok}
                        style={[styles.noteChip, active && styles.noteChipActive]}
                        onPress={() => setOrderNotes((prev) => toggleNoteToken(prev, tok))}
                      >
                        <Text style={[styles.noteChipText, active && styles.noteChipTextActive]}>
                          {tok}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <TextInput
                  style={styles.simpleInput}
                  value={orderNotes}
                  onChangeText={setOrderNotes}
                  placeholder="Any special kitchen note..."
                  placeholderTextColor="#94A3B8"
                />
              </View>
            </ScrollView>

            <View style={styles.confirmModalFooter}>
              <View style={styles.cartTotalRow}>
                <Text style={styles.cartTotalLabel}>
                  Total ({cartTotalQty} {cartTotalQty === 1 ? 'item' : 'items'})
                </Text>
                <Text style={styles.cartTotalVal}>
                  Rs. {Math.round(cartTotal).toLocaleString()}
                </Text>
              </View>

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity
                  style={styles.editBackBtn}
                  disabled={isSendingKot}
                  onPress={() => setConfirmKotModalVisible(false)}
                >
                  <Text style={styles.editBackBtnText}>Edit Order</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.confirmGreenBtn, { flex: 1.6 }, isSendingKot && { opacity: 0.7 }]}
                  disabled={isSendingKot}
                  onPress={() => void handleConfirmAndSendKot()}
                  activeOpacity={0.85}
                >
                  {isSendingKot ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Ionicons name="paper-plane" size={18} color="#FFFFFF" />
                  )}
                  <Text style={styles.confirmGreenBtnText}>
                    {isSendingKot ? 'Sending KOT...' : 'Confirm & Send KOT'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* ============================================================ */}
      {/* MODAL #6: POST-KOT SENT CONFIRMATION POPUP                   */}
      {/* ============================================================ */}
      <Modal
        visible={Boolean(kotSentInfo)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setKotSentInfo(null);
          router.replace('/waiter' as any);
        }}
      >
        <View style={styles.modalBackdrop}>
          {kotSentInfo && (
            <View style={[styles.modalCard, { maxWidth: 410, padding: 22, alignItems: 'center', gap: 12 }]}>
              <View style={styles.successIconCircle}>
                <Ionicons name="checkmark" size={40} color="#FFFFFF" />
              </View>
              <Text style={styles.successTitle}>{kotSentInfo.kotNumber} Sent!</Text>
              <Text style={styles.successUrdu}>کے او ٹی کچن میں بھیج دی گئی ہے</Text>

              <View style={styles.successDetailsBox}>
                <Text style={styles.successDetailLine}>
                  Table: <Text style={{ fontWeight: '900' }}>{tableName}</Text> ({floorName})
                </Text>
                <Text style={styles.successDetailLine}>
                  Items: <Text style={{ fontWeight: '900' }}>{kotSentInfo.itemsCount}</Text> • Amount:{' '}
                  <Text style={{ fontWeight: '900', color: '#047857' }}>
                    Rs. {Math.round(kotSentInfo.total).toLocaleString()}
                  </Text>
                </Text>
                <Text style={styles.successDetailLine}>
                  Sent to: <Text style={{ fontWeight: '900' }}>{kotSentInfo.stations}</Text>
                </Text>
              </View>

              <View style={{ flexDirection: 'row', gap: 10, width: '100%', marginTop: 4 }}>
                <TouchableOpacity
                  style={styles.editBackBtn}
                  onPress={() => setKotSentInfo(null)}
                >
                  <Text style={styles.editBackBtnText}>Add More</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.confirmGreenBtn, { flex: 1.5 }]}
                  onPress={() => {
                    setKotSentInfo(null);
                    router.replace('/waiter' as any);
                  }}
                >
                  <Text style={styles.confirmGreenBtnText}>Back to Tables</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>

      {/* ============================================================ */}
      {/* MODAL #7: READ-ONLY TABLE BILL SUMMARY (ZERO PAYMENT COLLECT)*/}
      {/* ============================================================ */}
      <Modal
        visible={billSummaryVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setBillSummaryVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 440, maxHeight: '85%' }]}>
            <View style={styles.modalHeader}>
              <Ionicons name="receipt" size={20} color="#F3D179" />
              <View style={{ flex: 1 }}>
                <Text style={styles.modalHeaderTitle}>
                  Table Bill Summary • {tableName}
                </Text>
                <Text style={styles.modalHeaderSub}>
                  Read-only bill total (Payment Cashier Counter par hogi)
                </Text>
              </View>
              <TouchableOpacity onPress={() => setBillSummaryVisible(false)}>
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ padding: 16, gap: 8 }}>
              {(orderTakenLabel || sortedActiveTickets.length > 0) && (
                <View style={styles.kotTimesCard}>
                  <View style={styles.kotTimesHeaderRow}>
                    <Ionicons name="time-outline" size={15} color="#7F1D1D" />
                    <Text style={styles.kotTimesTitle}>
                      {orderTakenLabel ? `First Order: ${orderTakenLabel}` : 'Order Times'}
                    </Text>
                  </View>
                  {sortedActiveTickets.length > 0 && (
                    <View style={styles.kotTimesChipsWrap}>
                      {sortedActiveTickets.map((tk, idx) => {
                        const tkTime = formatOrderClockTime(tk.timePlaced);
                        const kotNum = tk.kitchenKotSeq || tk.juiceKotSeq || tk.roundNumber || idx + 1;
                        const label = `KOT #${kotNum}`;
                        return (
                          <View key={tk.id || idx} style={styles.kotTimeChip}>
                            <Text style={styles.kotTimeChipText}>
                              {tkTime ? `${label} • ${tkTime}` : label}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  )}
                </View>
              )}
              {runningItems.map((it, idx) => (
                <View key={`${it.name}_${idx}`} style={styles.billLineRow}>
                  <Text style={styles.billLineName}>
                    {it.qty}x {it.name}
                  </Text>
                  <Text style={styles.billLineAmt}>
                    Rs. {Math.round(it.price * it.qty).toLocaleString()}
                  </Text>
                </View>
              ))}
            </ScrollView>

            <View style={styles.billSummaryFooter}>
              <View style={styles.billLineRow}>
                <Text style={styles.billMetaLbl}>Subtotal</Text>
                <Text style={styles.billMetaVal}>Rs. {Math.round(runningSubTotal).toLocaleString()}</Text>
              </View>
              {runningTax > 0 && (
                <View style={styles.billLineRow}>
                  <Text style={styles.billMetaLbl}>{systemSettings.taxLabel || 'Tax'}</Text>
                  <Text style={styles.billMetaVal}>Rs. {runningTax.toLocaleString()}</Text>
                </View>
              )}
              {runningService > 0 && (
                <View style={styles.billLineRow}>
                  <Text style={styles.billMetaLbl}>Service Charge</Text>
                  <Text style={styles.billMetaVal}>Rs. {runningService.toLocaleString()}</Text>
                </View>
              )}
              <View style={styles.billGrandTotalBox}>
                <Text style={styles.billGrandTotalLbl}>TOTAL BILL</Text>
                <Text style={styles.billGrandTotalVal}>
                  Rs. {Math.round(runningGrandTotal).toLocaleString()}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.closeBillBtn}
                onPress={() => setBillSummaryVisible(false)}
              >
                <Text style={styles.closeBillBtnText}>Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* MOVE TABLE MODAL */}
      {table && (
        <MoveTableModal
          visible={moveModalVisible}
          sourceTable={table}
          availableTables={availableTransferTables}
          onClose={() => setMoveModalVisible(false)}
          onConfirmMove={handleTransferTable}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F3F5F8' },
  topBar: {
    backgroundColor: '#3A0F12',
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tableTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '900' },
  tableFloorSub: { color: '#F3D179', fontSize: 11.5, fontWeight: '700' },
  readOnlyBillPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#F3D179',
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9,
  },
  readOnlyBillText: { color: '#24050A', fontSize: 12.5, fontWeight: '900' },
  moveTableBtn: {
    width: 36,
    height: 36,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  workspace: { flex: 1, flexDirection: 'row' },
  menuTopControls: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  backToCatsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#52171B',
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 10,
  },
  backToCatsText: { color: '#FFFFFF', fontSize: 13, fontWeight: '900' },
  dishSearchWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 40,
  },
  dishSearchInput: { flex: 1, fontSize: 14, fontWeight: '700', color: '#0F172A' },
  sectionPrompt: {
    fontSize: 14,
    fontWeight: '900',
    color: '#334155',
    marginBottom: 8,
  },
  catsGridContent: { padding: 12, paddingBottom: 100, gap: 10 },
  catsGridRow: { gap: 10 },
  catCard: {
    flex: 1,
    minHeight: 118,
    borderRadius: 16,
    borderWidth: 1.5,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  catIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  catTitle: { fontSize: 14.5, fontWeight: '900', textAlign: 'center' },
  catCount: { fontSize: 11.5, fontWeight: '700', color: '#64748B' },
  dishesListContent: { padding: 12, paddingBottom: 105, gap: 9 },
  activeCatBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
    paddingHorizontal: 2,
  },
  activeCatBannerTitle: { fontSize: 15.5, fontWeight: '900', color: '#52171B' },
  activeCatBannerCount: { fontSize: 12, fontWeight: '800', color: '#64748B' },
  dishCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 13,
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    padding: 13,
  },
  dishCardInCart: { borderColor: '#52171B', backgroundColor: '#FFFDF8' },
  dishCardSoldOut: { opacity: 0.5 },
  dishName: { fontSize: 15, fontWeight: '900', color: '#0F172A' },
  dishMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  dishPrice: { fontSize: 14, fontWeight: '900', color: '#059669' },
  variantPill: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  variantPillText: { fontSize: 10.5, fontWeight: '800', color: '#1D4ED8' },
  soldOutPill: {
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  soldOutPillText: { fontSize: 10.5, fontWeight: '900', color: '#DC2626' },
  dishActionWrap: { alignItems: 'flex-end' },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: '#52171B',
    minWidth: 42,
    height: 38,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  addBtnCount: { color: '#F3D179', fontSize: 13, fontWeight: '900' },
  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stepperBtn: {
    width: 34,
    height: 34,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperBtnAdd: { backgroundColor: '#52171B', borderColor: '#52171B' },
  stepperQty: { minWidth: 24, textAlign: 'center', fontSize: 15, fontWeight: '900', color: '#0F172A' },
  landscapeCartSidebar: {
    width: 340,
    backgroundColor: '#FFFFFF',
    borderLeftWidth: 1.5,
    borderLeftColor: '#E2E8F0',
  },
  cartHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  cartHeaderTitle: { fontSize: 14.5, fontWeight: '900', color: '#0F172A' },
  clearCartText: { fontSize: 12.5, fontWeight: '800', color: '#DC2626' },
  emptyCartBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 6,
  },
  emptyCartTitle: { fontSize: 15, fontWeight: '800', color: '#475569' },
  emptyCartSub: { fontSize: 12.5, color: '#94A3B8', textAlign: 'center' },
  cartRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderRadius: 11,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 10,
  },
  cartItemName: { fontSize: 13.5, fontWeight: '900', color: '#0F172A' },
  cartItemPrice: { fontSize: 12, color: '#475569' },
  cartItemNote: { fontSize: 11.5, fontWeight: '700', color: '#B45309' },
  noteTagBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  noteTagText: { fontSize: 11, fontWeight: '800', color: '#B45309' },
  cartFooter: {
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    gap: 10,
  },
  cartTotalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cartTotalLabel: { fontSize: 13.5, fontWeight: '800', color: '#475569' },
  cartTotalVal: { fontSize: 18, fontWeight: '900', color: '#52171B' },
  sendKotBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#059669',
    paddingVertical: 14,
    borderRadius: 12,
  },
  sendKotBtnDisabled: { backgroundColor: '#94A3B8' },
  sendKotBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '900' },
  mobileStickyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: '#3A0F12',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderTopWidth: 1.5,
    borderTopColor: '#D4AF37',
  },
  mobileCartSummaryBtn: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  mobileCartBadge: {
    minWidth: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#F3D179',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  mobileCartBadgeText: { color: '#24050A', fontSize: 15, fontWeight: '900' },
  mobileCartTotalText: { color: '#FFFFFF', fontSize: 16, fontWeight: '900' },
  mobileCartTapHint: { color: '#F3D179', fontSize: 11, fontWeight: '700' },
  mobileReviewKotBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#059669',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 11,
  },
  mobileReviewKotText: { color: '#FFFFFF', fontSize: 14.5, fontWeight: '900' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#D4AF37',
  },
  modalHeader: {
    backgroundColor: '#3A0F12',
    paddingHorizontal: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  modalHeaderTitle: { color: '#F3D179', fontSize: 16, fontWeight: '900' },
  modalHeaderSub: { color: '#E2E8F0', fontSize: 11.5, marginTop: 2 },
  fieldLabel: { fontSize: 12.5, fontWeight: '800', color: '#334155' },
  variantChoiceBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 11,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  variantChoiceName: { fontSize: 15, fontWeight: '900', color: '#0F172A' },
  variantChoicePrice: { fontSize: 15, fontWeight: '900', color: '#059669' },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  noteChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  noteChipActive: { backgroundColor: '#52171B', borderColor: '#52171B' },
  noteChipText: { fontSize: 12, fontWeight: '800', color: '#334155' },
  noteChipTextActive: { color: '#F3D179' },
  simpleInput: {
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
    color: '#0F172A',
    backgroundColor: '#F8FAFC',
  },
  repeatNoticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFBEB',
    borderBottomWidth: 1,
    borderBottomColor: '#FDE68A',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  repeatNoticeText: { flex: 1, fontSize: 12.5, fontWeight: '800', color: '#92400E' },
  confirmOrderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 11,
    padding: 10,
  },
  confirmQtyCircle: {
    minWidth: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#52171B',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  confirmQtyText: { color: '#F3D179', fontSize: 14, fontWeight: '900' },
  confirmItemName: { fontSize: 14.5, fontWeight: '900', color: '#0F172A' },
  confirmItemNote: { fontSize: 12, fontWeight: '800', color: '#B45309', marginTop: 2 },
  confirmItemPrice: { fontSize: 14, fontWeight: '900', color: '#047857' },
  confirmModalFooter: {
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    gap: 10,
  },
  editBackBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  editBackBtnText: { fontSize: 13.5, fontWeight: '800', color: '#334155' },
  confirmGreenBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: '#059669',
    paddingVertical: 13,
    borderRadius: 11,
  },
  confirmGreenBtnText: { color: '#FFFFFF', fontSize: 14.5, fontWeight: '900' },
  successIconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#059669',
    alignItems: 'center',
    justifyContent: 'center',
  },
  successTitle: { fontSize: 22, fontWeight: '900', color: '#047857' },
  successUrdu: { fontSize: 14, fontWeight: '800', color: '#334155' },
  successDetailsBox: {
    width: '100%',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  successDetailLine: { fontSize: 13, color: '#334155' },
  billLineRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  billLineName: { fontSize: 14, fontWeight: '800', color: '#0F172A', flex: 1 },
  billLineAmt: { fontSize: 14, fontWeight: '900', color: '#334155' },
  billSummaryFooter: {
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    gap: 6,
  },
  billMetaLbl: { fontSize: 13, color: '#64748B', fontWeight: '700' },
  billMetaVal: { fontSize: 13, color: '#0F172A', fontWeight: '800' },
  billGrandTotalBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#FDF2F4',
    borderWidth: 1.5,
    borderColor: '#E9A8B3',
    borderRadius: 11,
    padding: 12,
    marginTop: 6,
  },
  billGrandTotalLbl: { fontSize: 14, fontWeight: '900', color: '#52171B' },
  billGrandTotalVal: { fontSize: 20, fontWeight: '900', color: '#52171B' },
  closeBillBtn: {
    marginTop: 8,
    backgroundColor: '#52171B',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  closeBillBtnText: { color: '#F3D179', fontSize: 14, fontWeight: '900' },
  kotTimesCard: {
    backgroundColor: '#FDF2F4',
    borderWidth: 1,
    borderColor: '#E9A8B3',
    borderRadius: 10,
    padding: 10,
    gap: 6,
    marginBottom: 4,
  },
  kotTimesHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  kotTimesTitle: { fontSize: 12.5, fontWeight: '900', color: '#7F1D1D' },
  kotTimesChipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  kotTimeChip: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#F3C4CD',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  kotTimeChipText: { fontSize: 11, fontWeight: '800', color: '#52171B' },
});
