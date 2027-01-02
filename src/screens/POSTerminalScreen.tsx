import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Image,
  Modal,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import FullscreenButton from '../components/FullscreenButton';
import InvoiceComponent, { extractKotNumbersFromTickets, formatStaffWithExactRole, printInvoiceReceipt } from '../components/Invoice';
import { printCashierCancellationSlip } from '../utils/cancellationSlipPrinter';
import MoveTableModal from '../components/MoveTableModal';
import PermissionDeniedScreen from '../components/PermissionDeniedScreen';
import RoyalDropdown from '../components/RoyalDropdown';
import SeatingTypeIcon from '../components/SeatingTypeIcon';
import SultanLogo from '../components/SultanLogo';
import { TouchNumericKeypad } from '../components/TouchNumericKeypad';
import { CancellationPasswordModal, useCancellationGate } from '../components/CancellationPasswordModal';
import { isCancellationPasswordRequired } from '../utils/cancellationGuard';
import {
  evaluateBillFraudTriggers,
  matchesSettledOrderForHeld,
  normalizeInvoicePaymentsToTotal,
  prunePaidHeldBills,
  resolveCurrentSittingTempBillTotal,
  verifyFraudAuthSecret,
} from '../utils/billingGuards';
import { recordSystemLog } from '../services/auditLogService';
import {
  FLOOR_ORDER,
  getTableFloor,
  getTableSeatingType,
  SeatingZoneType,
  sortFloors,
} from '../constants/floors';
import {
  CustomerDisplayState,
  INITIAL_CFD_STATE,
  publishCustomerDisplayState,
  subscribeToCustomerDisplay,
} from '../services/customerDisplaySync';
import { broadcastImmediately, getActiveServerHttpUrl, postPosAtomicEndpoint, postPosSettleWithOutbox, subscribeKotDeliveryUpdate } from '../services/syncService';
import {
  EventDiscount,
  Invoice,
  isWaiterPaymentPending,
  MenuItem,
  OrderItem,
  Payment,
  PendingTakeawayOrder,
  Table,
  useAuthStore,
  useDiscountStore,
  useRestaurantStore,
} from '../store';
import { useOpsStore } from '../store/opsStore';
import { useRolePermissions, useRoleStore, type RolePermissions } from '../store/roleStore';
import { useSettingsStore } from '../store/settingsStore';
import { getShiftCashTipsTotal, useShiftStore } from '../store/shiftStore';
import { calculateOrderDiscount } from '../utils/discountCalculator';
import { resolveMenuImageUri } from '../utils/menuImage';
import { findActiveStaffMember } from '../utils/orderTakerScope';
import { findTableReservation, getReservationTableCount, isGroupReservation } from '../utils/reservationHelpers';
import { filterCashierStaffList, getCashierDrawerInShift, getStaffAssignedFloors, getTotalShiftOpeningFloat, hasCashierOpenedDrawerInShift, isDedicatedCashierStaff } from '../utils/shiftReportHelpers';
import {
  findMatchingParkedTakeawayForCheckout,
  findSettledInvoiceForPendingTakeaway,
  synthesizeOrphanPendingTakeawaysFromTickets,
  type ParkedTakeawayDuplicateMatch,
} from '../utils/pendingBillsHelper';

function createInvoicePayload(
  data: Omit<Invoice, 'id' | 'timePlaced' | 'timeSettled'> & { ownerKey?: string; preferredSeq?: number }
): Invoice {
  const now = Date.now();
  const { ownerKey, preferredSeq, ...rest } = data;
  const allocated = useRestaurantStore.getState().allocateNextInvoiceSeq({
    tableId: ownerKey || rest.tableId,
    isPendingBill: false,
    preferredSeq,
  });
  const openShiftObj = (useShiftStore.getState().shifts || []).find((s) => s && s.status === 'open');
  return {
    ...rest,
    id: allocated.id,
    shiftId: rest.shiftId || openShiftObj?.id,
    invoiceSeq: allocated.seq,
    dailyInvoiceNumber: allocated.dailyInvoiceNumber,
    timePlaced: now,
    timeSettled: now,
  };
}

function getCategoryIcon(catName: string): keyof typeof Ionicons.glyphMap {
  const c = (catName || '').toLowerCase().trim();
  if (c === 'all') return 'apps';
  if (c.includes('appetizer') || c.includes('starter') || c.includes('snack') || c.includes('fries')) return 'fast-food-outline';
  if (c.includes('main') || c.includes('karahi') || c.includes('handi') || c.includes('curry')) return 'flame-outline';
  if (c.includes('bbq') || c.includes('grill') || c.includes('kebab') || c.includes('tikka')) return 'bonfire-outline';
  if (c.includes('dessert') || c.includes('sweet') || c.includes('kunafa') || c.includes('ice') || c.includes('bakery')) return 'ice-cream-outline';
  if (c.includes('drink') || c.includes('beverage') || c.includes('juice') || c.includes('shake') || c.includes('tea') || c.includes('mocktail') || c.includes('coffee')) return 'wine-outline';
  if (c.includes('deal') || c.includes('combo') || c.includes('special') || c.includes('platter')) return 'pricetags-outline';
  if (c.includes('rice') || c.includes('biryani') || c.includes('pulao') || c.includes('mandi')) return 'restaurant-outline';
  if (c.includes('bread') || c.includes('naan') || c.includes('roti')) return 'nutrition-outline';
  if (c.includes('burger') || c.includes('sandwich') || c.includes('wrap')) return 'fast-food-outline';
  if (c.includes('pizza') || c.includes('pasta')) return 'pizza-outline';
  if (c.includes('fish') || c.includes('seafood') || c.includes('prawn')) return 'fish-outline';
  if (c.includes('salad') || c.includes('soup')) return 'leaf-outline';
  return 'restaurant-outline';
}

const CATEGORY_COLOR_PALETTE = [
  { primary: '#059669', softBg: '#ECFDF5', iconBg: '#D1FAE5', border: '#A7F3D0' }, // Emerald
  { primary: '#D97706', softBg: '#FFFBEB', iconBg: '#FEF3C7', border: '#FDE68A' }, // Amber
  { primary: '#0284C7', softBg: '#F0F9FF', iconBg: '#E0F2FE', border: '#BAE6FD' }, // Sky Blue
  { primary: '#E11D48', softBg: '#FFF1F2', iconBg: '#FFE4E6', border: '#FECDD3' }, // Rose
  { primary: '#7C3AED', softBg: '#F5F3FF', iconBg: '#EDE9FE', border: '#DDD6FE' }, // Purple
  { primary: '#EA580C', softBg: '#FFF7ED', iconBg: '#FFEDD5', border: '#FED7AA' }, // Orange
  { primary: '#0D9488', softBg: '#F0FDFA', iconBg: '#CCFBF1', border: '#99F6E4' }, // Teal
  { primary: '#4F46E5', softBg: '#EEF2FF', iconBg: '#E0E7FF', border: '#C7D2FE' }, // Indigo
  { primary: '#DC2626', softBg: '#FEF2F2', iconBg: '#FEE2E2', border: '#FECACA' }, // Red
  { primary: '#9333EA', softBg: '#FAF5FF', iconBg: '#F3E8FF', border: '#E9D5FF' }, // Violet
];

function getCategoryTheme(catName: string, index: number) {
  const c = (catName || '').toLowerCase();
  if (c.includes('karahi') || c.includes('bbq') || c.includes('main')) return CATEGORY_COLOR_PALETTE[8];
  if (c.includes('salad') || c.includes('green') || c.includes('soup')) return CATEGORY_COLOR_PALETTE[0];
  if (c.includes('mocktail') || c.includes('beverage') || c.includes('drink') || c.includes('juice')) return CATEGORY_COLOR_PALETTE[2];
  if (c.includes('bakery') || c.includes('dessert') || c.includes('sweet')) return CATEGORY_COLOR_PALETTE[3];
  if (c.includes('pizza') || c.includes('burger') || c.includes('appetizer')) return CATEGORY_COLOR_PALETTE[5];
  if (c.includes('continental') || c.includes('steak')) return CATEGORY_COLOR_PALETTE[4];
  if (c.includes('chinese') || c.includes('rice')) return CATEGORY_COLOR_PALETTE[1];
  return CATEGORY_COLOR_PALETTE[index % CATEGORY_COLOR_PALETTE.length];
}

function getDefaultItemPrepMins(name?: string, category?: string, explicitPrep?: number): number {
  if (typeof explicitPrep === 'number' && explicitPrep > 0) return explicitPrep;
  const text = `${name || ''} ${category || ''}`.toLowerCase();
  if (text.includes('drink') || text.includes('beverage') || text.includes('mocktail') || text.includes('shake') || text.includes('coffee') || text.includes('salad')) return 8;
  if (text.includes('soup') || text.includes('appetizer') || text.includes('fries') || text.includes('bakery') || text.includes('dessert')) return 12;
  if (text.includes('chinese') || text.includes('burger') || text.includes('sandwich') || text.includes('pasta')) return 16;
  if (text.includes('pizza') || text.includes('continental') || text.includes('steak') || text.includes('fish')) return 20;
  if (text.includes('karahi') || text.includes('handi') || text.includes('bbq') || text.includes('mandi') || text.includes('platter')) return 25;
  return 15;
}

function formatCountdownMMSS(totalSeconds: number): string {
  const safeSecs = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safeSecs / 60);
  const secs = safeSecs % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function estimateOrderPrepTime(
  items: { id?: string; name?: string; qty?: number; prepTimeMin?: number; category?: string }[],
  menuCatalog: MenuItem[],
  timePlaced?: number,
  nowMs: number = Date.now()
) {
  if (!items || items.length === 0) {
    return {
      totalPrepMins: 0,
      totalPrepSeconds: 0,
      elapsedMins: 0,
      elapsedSeconds: 0,
      remainingMins: 0,
      remainingSeconds: 0,
      countdownText: '00:00',
      elapsedText: '00:00',
      progressPct: 0,
      itemBreakdowns: [] as { name: string; qty: number; prepMins: number; remainingSecs: number; countdown: string }[],
    };
  }
  let maxPrep = 0;
  let totalPortions = 0;
  const elapsedSeconds = timePlaced ? Math.max(0, Math.floor((nowMs - timePlaced) / 1000)) : 0;

  const itemBreakdowns = items.map((it) => {
    const baseId = (it.id || '').split('-')[0];
    const catalogMatch = menuCatalog.find((m) => m.id === it.id || m.id === baseId || m.name === it.name);
    const prepMins = getDefaultItemPrepMins(
      it.name,
      it.category || catalogMatch?.category,
      it.prepTimeMin ?? catalogMatch?.prepTimeMin
    );
    const qty = Number(it.qty) || 1;
    totalPortions += qty;
    if (prepMins > maxPrep) maxPrep = prepMins;
    const itemTotalSecs = prepMins * 60;
    const itemRemSecs = Math.max(0, itemTotalSecs - elapsedSeconds);
    return {
      name: it.name || 'Dish',
      qty,
      prepMins,
      remainingSecs: itemRemSecs,
      countdown: formatCountdownMMSS(itemRemSecs),
    };
  });

  // Parallel kitchen stations: longest dish + 2 mins buffer per extra portion beyond first (max +12 mins buffer)
  const extraBuffer = Math.min(12, Math.max(0, totalPortions - 1) * 2);
  const totalPrepMins = maxPrep + extraBuffer;
  const totalPrepSeconds = totalPrepMins * 60;
  const remainingSeconds = Math.max(0, totalPrepSeconds - elapsedSeconds);
  const elapsedMins = Math.floor(elapsedSeconds / 60);
  const remainingMins = Math.ceil(remainingSeconds / 60);
  const progressPct =
    totalPrepSeconds > 0 ? Math.min(100, Math.round((elapsedSeconds / totalPrepSeconds) * 100)) : 0;

  return {
    totalPrepMins,
    totalPrepSeconds,
    elapsedMins,
    elapsedSeconds,
    remainingMins,
    remainingSeconds,
    countdownText: formatCountdownMMSS(remainingSeconds),
    elapsedText: formatCountdownMMSS(elapsedSeconds),
    progressPct,
    itemBreakdowns,
  };
}

type HeldPosBill = {
  id: string;
  heldAt: number;
  label: string;
  orderType: 'takeaway' | 'dine-in' | 'delivery';
  selectedTableId: string;
  tableName?: string;
  takeawayCustomerName: string;
  activeTakeawayPendingId: string | null;
  activeDeliverySessionId: string | null;
  selectedCustomerId: string;
  selectedServer: string;
  cart: OrderItem[];
  loadedCart: OrderItem[];
  loadedTicketId: string | null;
  discountAmount: string;
  extraChargeAmount: string;
  extraChargeReason: string;
  orderNotes: string;
  subTotal: number;
  total: number;
  heldBy: string;
};

const POS_HELD_BILLS_KEY = '@sultan_pos_held_bills_v1';

const readHeldPosBills = (): HeldPosBill[] => {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(POS_HELD_BILLS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return parsed.filter((b) => b && b.id && Array.isArray(b.cart) && b.cart.length > 0 && Number(b.heldAt || 0) >= cutoff);
  } catch {
    return [];
  }
};

const writeHeldPosBills = (list: HeldPosBill[]) => {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(POS_HELD_BILLS_KEY, JSON.stringify((list || []).slice(0, 30)));
  } catch { }
};

interface POSTerminalScreenProps {
  role?: 'admin' | 'manager' | 'floor_manager';
  backRoute?: string;
  shiftRoute?: string;
}

export default function POSTerminalScreen({
  role = 'admin',
  backRoute = '/admin/dashboard',
  shiftRoute = '/admin/shift',
}: POSTerminalScreenProps) {
  const router = useRouter();
  const searchParams = useLocalSearchParams();
  const prefillTableId = (searchParams.prefillTableId || searchParams.tableId) as string | undefined;
  const prefillCustomerId = searchParams.prefillCustomerId as string | undefined;
  const prefillCustomerPhone = searchParams.prefillCustomerPhone as string | undefined;
  const prefillCustomerName = searchParams.prefillCustomerName as string | undefined;
  const prefillCustomerAddress = searchParams.prefillCustomerAddress as string | undefined;
  const paramOrderType = searchParams.orderType as string | undefined;

  const { width, height } = useWindowDimensions();
  const isLandscape = (width > height && width >= 700) || width >= 1000;
  const isTablet = width >= 700 && width < 1120;
  const isTightDesktop = width >= 700 && width < 1180;
  const isCompactDesktop = width >= 700 && width < 1380;
  const isMobile = width < 700;
  const numCols = isLandscape
    ? (width >= 1220 ? 4 : width >= 920 ? 3 : 2)
    : (width < 500 ? 2 : 3);

  const [mobileTab, setMobileTab] = useState<'menu' | 'cart' | 'running'>('menu');
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [categorySearchQuery, setCategorySearchQuery] = useState('');
  const [tableSearchQuery, setTableSearchQuery] = useState('');
  const [pendingOrderSearchQuery, setPendingOrderSearchQuery] = useState('');

  const user = useAuthStore((state) => state.user);
  const { can, roleName, permissions } = useRolePermissions();

  const requirePosPerm = (permKey: keyof RolePermissions, actionLabel: string): boolean => {
    if (role === 'admin' || can(permKey)) return true;
    const msg = `Permission Restricted: Your account (${user?.name || roleName}) is not authorized to ${actionLabel}. Please contact Admin in System Settings.`;
    if (Platform.OS === 'web') window.alert(msg);
    else Alert.alert('Permission Restricted', msg);
    return false;
  };

  const isOrderTakerRole = useMemo(() => {
    const userRole = (user?.role || '').toLowerCase();
    const posRole = (role || '').toString().toLowerCase();
    const customRole = (user?.customRoleId || '').toLowerCase();
    return (
      userRole === 'waiter' ||
      userRole === 'order_taker' ||
      userRole === 'ordertaker' ||
      posRole === 'waiter' ||
      posRole === 'order_taker' ||
      customRole === 'role-waiter' ||
      customRole === 'role-order-taker'
    );
  }, [user?.role, user?.customRoleId, role]);

  const isCashierOrManagement = useMemo(() => {
    if (isOrderTakerRole) return false;
    const userRole = (user?.role || '').toLowerCase();
    const posRole = (role || '').toString().toLowerCase();
    const customRole = (user?.customRoleId || '').toLowerCase();
    if (posRole === 'admin' || posRole === 'manager' || posRole === 'floor_manager') return true;
    if (userRole === 'admin' || userRole === 'manager' || userRole === 'cashier' || userRole.includes('floor')) return true;
    if (customRole === 'role-admin' || customRole === 'role-manager' || customRole === 'role-cashier' || customRole.includes('floor')) return true;
    return can('canAccessPOS') || can('canAccessInvoices');
  }, [isOrderTakerRole, user?.role, user?.customRoleId, role, can]);

  const [orderTakerMode, setOrderTakerMode] = useState<boolean>(false);
  const hidePrices = isOrderTakerRole ? true : isCashierOrManagement ? orderTakerMode : true;

  // Stores
  const menuItems = useRestaurantStore((state) => state.menuItems) || [];
  const regions = useRestaurantStore((state) => state.regions) || [];
  const customers = useRestaurantStore((state) => state.customers) || [];
  const tables = useRestaurantStore((state) => state.tables) || [];
  const reservations = useRestaurantStore((state) => state.reservations) || [];
  const seatReservation = useRestaurantStore((state) => state.seatReservation);
  const dynamicFloors = useRestaurantStore((state) => state.floors) || [];
  const addCustomer = useRestaurantStore((state) => state.addCustomer);
  const updateCustomer = useRestaurantStore((state) => state.updateCustomer);
  const saveInvoice = useRestaurantStore((state) => state.saveInvoice);
  const recordStaffLedgerEntry = useRestaurantStore((state) => state.recordStaffLedgerEntry);
  const placeOrder = useRestaurantStore((state) => state.placeOrder);
  const settleBill = useRestaurantStore((state) => state.settleBill);
  const transferTable = useRestaurantStore((state) => state.transferTable);
  const markTableBilled = useRestaurantStore((state) => state.markTableBilled);
  const reconcileTableCartItems = useRestaurantStore((state) => state.reconcileTableCartItems);
  const dismissTicket = useRestaurantStore((state) => state.dismissTicket);
  const clearTableTickets = useRestaurantStore((state) => state.clearTableTickets);
  const clearAllOldTickets = useRestaurantStore((state) => state.clearAllOldTickets);
  const logCancelledPunchedItems = useRestaurantStore((state) => state.logCancelledPunchedItems);
  const tickets = useRestaurantStore((state) => state.tickets) || [];
  const pendingTakeaways = useRestaurantStore((state) => state.pendingTakeaways) || [];
  const upsertPendingTakeaway = useRestaurantStore((state) => state.upsertPendingTakeaway);
  const settlePendingTakeaway = useRestaurantStore((state) => state.settlePendingTakeaway);
  const cancelPendingTakeaway = useRestaurantStore((state) => state.cancelPendingTakeaway);
  const [movingSourceTable, setMovingSourceTable] = useState<Table | null>(null);
  const activeRunningTickets = useMemo(
    () => tickets.filter((t) => t && !t.isSettled && t.status !== 'served'),
    [tickets]
  );
  const posVisibleRunningTickets = useMemo(
    () => tickets.filter((t) => t && !(t.isSettled && t.status === 'served')),
    [tickets]
  );
  const invoices = useRestaurantStore((state) => state.invoices) || [];
  const operationalDayStartAt = useRestaurantStore((state) => state.operationalDayStartAt) || 0;
  const deletedTicketIds = useRestaurantStore((state) => state.deletedTicketIds) || [];
  const activePendingTakeaways = useMemo(() => {
    const settledTwIdSet = new Set<string>();
    for (const inv of invoices || []) {
      if (inv && inv.status !== 'voided' && inv.status !== 'refunded' && inv.customer?.id) {
        settledTwIdSet.add(inv.customer.id);
      }
    }
    const explicitActive = (pendingTakeaways || []).filter(
      (p) =>
        p &&
        p.status !== 'settled' &&
        p.status !== 'cancelled' &&
        !settledTwIdSet.has(p.id) &&
        !findSettledInvoiceForPendingTakeaway(p, invoices)
    );
    const recoveredOrphans = synthesizeOrphanPendingTakeawaysFromTickets(pendingTakeaways, tickets, invoices).filter(
      (p) => !settledTwIdSet.has(p.id)
    );
    return [...explicitActive, ...recoveredOrphans].sort(
      (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)
    );
  }, [pendingTakeaways, tickets, invoices]);
  const staff = useRestaurantStore((state) => state.staff) || [];

  const systemSettings = useSettingsStore((s) => s.settings);
  const shifts = useShiftStore((state) => state.shifts);
  const activeShiftId = useShiftStore((state) => state.activeShiftId);
  const openShift = useShiftStore((state) => state.openShift);
  const upsertCashierDrawer = useShiftStore((state) => state.upsertCashierDrawer);
  const addShiftTip = useShiftStore((state) => state.addShiftTip);
  const deleteShiftTip = useShiftStore((state) => state.deleteShiftTip);
  const activeShift = shifts.find((s) => s.id === activeShiftId && s.status === 'open');
  const allRoles = useRoleStore((s) => s.roles) || [];
  const activeStaffRecord = useMemo(() => findActiveStaffMember(user, staff), [user, staff]);
  const eligibleCashierStaff = useMemo(() => filterCashierStaffList(staff, allRoles), [staff, allRoles]);
  const isDedicatedCashierRole = useMemo(
    () => isDedicatedCashierStaff(activeStaffRecord, user, allRoles),
    [activeStaffRecord, user, allRoles]
  );
  // Strict Cashier-only KOT Print Status visibility:
  // Live "Printing... -> PRINTED ✓" status is ONLY shown to Cashiers (NEVER Waiters, Order Takers, Administration, Floor Managers, etc.)
  const isCashierOnlyPrintStatus = useMemo(() => {
    if (isOrderTakerRole || hidePrices) return false;
    return isDedicatedCashierRole;
  }, [isOrderTakerRole, hidePrices, isDedicatedCashierRole]);
  const assignedCashierFloors = useMemo(() => {
    if (role === 'admin') return [];
    return getStaffAssignedFloors(activeStaffRecord);
  }, [role, activeStaffRecord]);
  const hasMyDrawerInActiveShift = useMemo(() => {
    if (!activeShift || !user) return true;
    return hasCashierOpenedDrawerInShift(
      activeShift,
      activeStaffRecord?.id || user.staffId || user.id,
      activeStaffRecord?.name || user.name,
      activeStaffRecord?.username || user.username
    );
  }, [activeShift, user, activeStaffRecord]);
  const topBarShiftFloat = useMemo(() => {
    if (!activeShift) return 0;
    if (isDedicatedCashierRole && user) {
      const myDrawer = getCashierDrawerInShift(
        activeShift,
        activeStaffRecord?.id || user.staffId || user.id,
        activeStaffRecord?.name || user.name,
        activeStaffRecord?.username || user.username
      );
      if (myDrawer) return Number(myDrawer.openingFloat || 0);
    }
    return getTotalShiftOpeningFloat(activeShift);
  }, [activeShift, isDedicatedCashierRole, activeStaffRecord, user]);
  const soldOutIds = useOpsStore((state) => state.unavailableItemIds);
  const suppliers = useOpsStore((state) => state.suppliers) || [];
  const customerLedgerEntries = useOpsStore((state) => state.customerLedgerEntries) || [];
  const recordSupplierPayment = useOpsStore((state) => state.recordSupplierPayment);
  const recordCustomerKhataEntry = useOpsStore((state) => state.recordCustomerKhataEntry);

  // Catalog Filters
  const [activeCategory, setActiveCategory] = useState<string>('ALL');
  const [activeRegion, setActiveRegion] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [variantModalItem, setVariantModalItem] = useState<MenuItem | null>(null);

  // Cart & Order Context
  const [cart, setCart] = useState<OrderItem[]>([]);
  const [orderNotes, setOrderNotes] = useState('');
  const [editingNoteItem, setEditingNoteItem] = useState<OrderItem | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [variantNoteDraft, setVariantNoteDraft] = useState('');
  const isSendingKotRef = useRef<boolean>(false);
  const isFlushingKotOutboxRef = useRef<boolean>(false);
  const [activeDeliverySessionId, setActiveDeliverySessionId] = useState<string | null>(null);
  const [pendingOutboxCount, setPendingOutboxCount] = useState<number>(0);
  const [kotSentPopup, setKotSentPopup] = useState<{
    ticketId: string;
    kotSeq: number;
    invoiceLabel: string;
    targetLabel: string;
    stationSummary: string;
    itemSummary: string;
    sentItemsList: { name: string; qty: number; station: 'main' | 'juice'; isCancel?: boolean }[];
    expectedStations: ('main' | 'juice')[];
    serverAcked: boolean;
    kotDelivery?: {
      serverAckAt?: number;
      main?: { status?: string; printer?: string; pcName?: string; ackAt?: number; error?: string };
      juice?: { status?: string; printer?: string; pcName?: string; ackAt?: number; error?: string };
    };
    prepMins: number;
    isAddOn: boolean;
    isCancelOnly: boolean;
    sentAt: number;
  } | null>(null);
  const kotSentPopupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [kotBlockedModal, setKotBlockedModal] = useState<{
    actionLabel: string;
    unsentCount: number;
    isAddOn: boolean;
  } | null>(null);
  const [duplicateTakeawayModal, setDuplicateTakeawayModal] = useState<{
    match: ParkedTakeawayDuplicateMatch;
    currentLabel: string;
    currentTotal: number;
    onLinkExisting: () => void;
    onCreateSeparate: () => void;
  } | null>(null);
  const {
    promptConfig: cancelPromptConfig,
    isPromptOpen: isCancelAuthOpen,
    requestAuthorization: requestCancellationAuth,
    closePrompt: closeCancelPrompt,
    handleVerified: handleCancelAuthVerified,
  } = useCancellationGate();

  const ITEM_NOTE_PRESETS = [
    'Less Spicy',
    'Medium Spicy',
    'Extra Spicy',
    'No Onion',
    'No Garlic',
    'Less Oil',
    'Well Done',
    'Extra Sauce',
    'No Mayo',
    'Cheese on Top',
    'Less Sugar',
    'Less Ice',
    'No Ice',
    'Room Temp',
    'Pack Separately',
  ];

  const ORDER_NOTE_PRESETS = [
    'Serve Starters First',
    'Serve All Together',
    'Medium Spicy Overall',
    'Less Spicy Overall',
    'Family / Kids Table',
    'VIP Guest Priority',
    'Pack Leftovers',
    'Extra Cutlery & Napkins',
  ];

  const toggleCommaNoteToken = (current: string, token: string): string => {
    const parts = current
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const exists = parts.some((p) => p.toLowerCase() === token.toLowerCase());
    if (exists) {
      return parts.filter((p) => p.toLowerCase() !== token.toLowerCase()).join(', ');
    }
    return [...parts, token].join(', ');
  };

  const hasCommaNoteToken = (current: string, token: string): boolean =>
    current
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .includes(token.toLowerCase());

  const openItemNoteModal = (item: OrderItem) => {
    setEditingNoteItem(item);
    setNoteDraft(item.notes || '');
  };

  const saveItemNote = () => {
    if (!editingNoteItem) return;
    const clean = noteDraft.trim() || undefined;
    const nextCart = cart.map((i) => (i.id === editingNoteItem.id ? { ...i, notes: clean } : i));
    setCart(nextCart);
    // Keep live table order notes synchronized when editing a note on an active table
    if (orderType === 'dine-in' && selectedTableId) {
      const targetTable = tables.find((t) => t && t.id === selectedTableId);
      if (targetTable && Array.isArray(targetTable.orders) && targetTable.orders.some((o) => o && o.id === editingNoteItem.id)) {
        useRestaurantStore.getState().updateTable(selectedTableId, {
          orders: targetTable.orders.map((o) => (o && o.id === editingNoteItem.id ? { ...o, notes: clean } : o)),
          ordersUpdatedAt: Date.now(),
        });
      }
    }
    setEditingNoteItem(null);
    setNoteDraft('');
  };

  // Fast O(1) in-cart lookup map to eliminate scroll lag
  const cartQtyMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const c of cart) {
      const baseId = c.id.includes('-') ? c.id.split('-')[0] : c.id;
      map[baseId] = (map[baseId] || 0) + c.qty;
      map[c.id] = (map[c.id] || 0) + c.qty;
    }
    return map;
  }, [cart]);
  const [loadedCart, setLoadedCart] = useState<OrderItem[]>([]);
  const [orderType, setOrderType] = useState<'takeaway' | 'dine-in' | 'delivery'>('takeaway');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [selectedServer, setSelectedServer] = useState<string>('');

  // Modals
  const [customerModalVisible, setCustomerModalVisible] = useState(false);
  const [tableModalVisible, setTableModalVisible] = useState(false);
  const [checkoutModalVisible, setCheckoutModalVisible] = useState(false);
  const [pendingOrdersModalVisible, setPendingOrdersModalVisible] = useState(false);
  const [takeawayPendingModalVisible, setTakeawayPendingModalVisible] = useState(false);
  const [heldBills, setHeldBills] = useState<HeldPosBill[]>(() => readHeldPosBills());
  const [heldBillsModalVisible, setHeldBillsModalVisible] = useState(false);
  const [takeawayPendingSearch, setTakeawayPendingSearch] = useState('');
  const [takeawayCustomerName, setTakeawayCustomerName] = useState('');
  const [activeTakeawayPendingId, setActiveTakeawayPendingId] = useState<string | null>(null);
  const [takeawayNameError, setTakeawayNameError] = useState(false);
  const takeawayNameInputRef = useRef<any>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    // Only tick frequently when running tickets view/modal is active to avoid 1-second render thrashing during billing
    const intervalMs = (mobileTab === 'running' || pendingOrdersModalVisible) ? 1000 : 15000;
    const timer = setInterval(() => setNowTick(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [mobileTab, pendingOrdersModalVisible]);
  const [kdsModalFilter, setKdsModalFilter] = useState<'all' | 'pending' | 'cooking' | 'ready' | 'takeaway' | 'dine-in' | 'delivery'>('all');
  const [kdsStatusToast, setKdsStatusToast] = useState<string | null>(null);
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const [discountModalVisible, setDiscountModalVisible] = useState(false);
  const [customDiscountInput, setCustomDiscountInput] = useState('');

  // Customer Creation Form
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [isCreatingNewCustomer, setIsCreatingNewCustomer] = useState(false);

  // Discounts & Extra Manual Charges & Payments
  const campaigns = useDiscountStore((state) => state.campaigns) || [];
  const [selectedEventCampaign, setSelectedEventCampaign] = useState<EventDiscount | null>(null);
  const [discountAmount, setDiscountAmount] = useState('0');
  const [extraChargeAmount, setExtraChargeAmount] = useState('0');
  const [extraChargeReason, setExtraChargeReason] = useState('');
  const [extraChargeExpanded, setExtraChargeExpanded] = useState(false);
  const [roundOffAmount, setRoundOffAmount] = useState<number>(0);
  const [roundOffExpanded, setRoundOffExpanded] = useState(false);
  const [payments, setPayments] = useState<Payment[]>([{ type: 'cash', amount: 0 }]);
  const [activePaymentIndex, setActivePaymentIndex] = useState<number>(0);
  const [selectedStaffKhataId, setSelectedStaffKhataId] = useState<string>('');
  const [staffKhataNote, setStaffKhataNote] = useState<string>('');
  const [staffKhataSearch, setStaffKhataSearch] = useState<string>('');
  const [selectedSupplierKhataId, setSelectedSupplierKhataId] = useState<string>('');
  const [supplierKhataSearch, setSupplierKhataSearch] = useState<string>('');
  const [supplierKhataNote, setSupplierKhataNote] = useState<string>('');
  const [selectedCustomerKhataId, setSelectedCustomerKhataId] = useState<string>('');
  const [customerKhataSearch, setCustomerKhataSearch] = useState<string>('');
  const [customerKhataNote, setCustomerKhataNote] = useState<string>('');
  const [quickAddCustOpen, setQuickAddCustOpen] = useState<boolean>(false);
  const [quickAddCustName, setQuickAddCustName] = useState<string>('');
  const [quickAddCustPhone, setQuickAddCustPhone] = useState<string>('');
  // Phase 1 #2: Fraud / Discount / Temp-Bill Reduction Authorization Modal
  const [fraudAuthModal, setFraudAuthModal] = useState<{
    reasons: string[];
    flags: string[];
    onAuthorized: (authBy: string) => void;
  } | null>(null);
  const [fraudAuthSecret, setFraudAuthSecret] = useState('');
  const [fraudAuthError, setFraudAuthError] = useState('');
  // Phase 2 #5: Quick Switch Cashier PIN / Counter Lock Modal (zero browser logout, zero cart loss!)
  const [quickSwitchModalVisible, setQuickSwitchModalVisible] = useState(false);
  const [isCounterLocked, setIsCounterLocked] = useState(false);
  const [quickSwitchPin, setQuickSwitchPin] = useState('');
  const [quickSwitchError, setQuickSwitchError] = useState('');
  // Phase 4 #13: Item-Wise Split Bill Modal State (settle selected items into Part #1 while remaining items stay open!)
  const [splitBillModalVisible, setSplitBillModalVisible] = useState(false);
  const [splitQtys, setSplitQtys] = useState<Record<string, number>>({});
  const [splitPayMethod, setSplitPayMethod] = useState<'cash' | 'card' | 'online'>('cash');

  // Optional Idle Auto-Lock (when Master enables posIdleLockMinutes > 0 in Settings)
  const lastActivityRef = useRef<number>(Date.now());
  useEffect(() => {
    const idleMins = Math.max(0, Number(systemSettings.posIdleLockMinutes || 0));
    if (!idleMins || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const touch = () => { lastActivityRef.current = Date.now(); };
    const evs = ['mousemove', 'keydown', 'touchstart', 'mousedown'] as const;
    evs.forEach((ev) => window.addEventListener(ev, touch, { passive: true }));
    const timer = setInterval(() => {
      if (!isCounterLocked && Date.now() - lastActivityRef.current >= idleMins * 60 * 1000) {
        setIsCounterLocked(true);
        setQuickSwitchPin('');
        setQuickSwitchError('');
        setQuickSwitchModalVisible(true);
      }
    }, 15000);
    return () => {
      clearInterval(timer);
      evs.forEach((ev) => window.removeEventListener(ev, touch));
    };
  }, [systemSettings.posIdleLockMinutes, isCounterLocked]);

  const handleQuickSwitchByPin = (rawPin?: string) => {
    const pin = String(rawPin ?? quickSwitchPin).trim();
    if (!pin) {
      setQuickSwitchError('Enter 4-digit Cashier / Manager PIN.');
      return;
    }
    const matched = (staff || []).find((s) => {
      if (!s || s.status === 'Inactive') return false;
      if (String(s.pin || '').trim() !== pin) return false;
      const r = String(s.role || '').trim().toLowerCase();
      const cr = String(s.customRoleId || '').trim().toLowerCase();
      // Only allow Cashier, Manager, Floor Manager, or Admin to operate POS billing counter
      const isPosEligible =
        s.id === 'st-master' ||
        r.includes('admin') ||
        r.includes('manager') ||
        r.includes('cashier') ||
        cr === 'role-admin' ||
        cr === 'role-manager' ||
        cr === 'role-cashier' ||
        cr === 'role-floor-manager';
      return isPosEligible;
    });
    if (!matched) {
      setQuickSwitchError('Invalid PIN or role does not have POS Counter access.');
      return;
    }
    const prevName = user?.name || 'Previous User';
    const rLow = String(matched.role || '').trim().toLowerCase();
    const mappedRole =
      matched.id === 'st-master' || rLow === 'admin' || matched.customRoleId === 'role-admin'
        ? 'admin'
        : rLow.includes('floor')
          ? 'floor_manager'
          : 'manager';
    const nextZones =
      Array.isArray(matched.assignedZones) && matched.assignedZones.length > 0
        ? matched.assignedZones
        : matched.assignedZone
          ? [matched.assignedZone]
          : undefined;
    useAuthStore.getState().login(matched.name, mappedRole, {
      staffId: matched.id,
      username: matched.username,
      customRoleId: matched.customRoleId,
      assignedZone: matched.assignedZone,
      assignedZones: nextZones,
      sessionId: user?.sessionId,
      loginTime: Date.now(),
    });
    try {
      recordSystemLog({
        module: 'ROLES_SECURITY',
        action: isCounterLocked ? 'POS Counter Unlocked via PIN' : 'Quick Cashier Switch via PIN',
        actionType: 'SECURITY',
        severity: 'info',
        summary: `POS Counter switched from "${prevName}" to "${matched.name}" (${matched.role}) via Quick PIN without logging out.`,
      });
    } catch {}
    lastActivityRef.current = Date.now();
    setIsCounterLocked(false);
    setQuickSwitchModalVisible(false);
    setQuickSwitchPin('');
    setQuickSwitchError('');
    showKdsToast(`👤 Active Counter Cashier: ${matched.name} (${matched.role})`);
  };

  // Table Modal Filters
  const [tableModalFloor, setTableModalFloor] = useState<string>('All');
  const [tableModalSeatingType, setTableModalSeatingType] = useState<'all' | SeatingZoneType>('all');
  const [tableModalStatus, setTableModalStatus] = useState<'all' | 'available' | 'occupied' | 'reserved'>('all');

  const [generatedInvoice, setGeneratedInvoice] = useState<any>(null);
  const [tableDecisionModal, setTableDecisionModal] = useState<{ tableId: string; tableName: string; invoice: any } | null>(null);
  const [loadedTicketId, setLoadedTicketId] = useState<string | null>(null);
  const [shortcutsModalVisible, setShortcutsModalVisible] = useState(false);
  const [tipModalVisible, setTipModalVisible] = useState(false);
  const [tipAmountInput, setTipAmountInput] = useState('');
  const [tipInvoiceRef, setTipInvoiceRef] = useState('');
  const [tipNote, setTipNote] = useState('');
  const [tipError, setTipError] = useState('');
  const [recentInvoicesModalVisible, setRecentInvoicesModalVisible] = useState(false);
  const [shiftStartModalVisible, setShiftStartModalVisible] = useState(false);
  const [shiftOpeningFloat, setShiftOpeningFloat] = useState('5000');
  const [shiftTypeChoice, setShiftTypeChoice] = useState<'Morning' | 'Evening' | 'Night'>(() => {
    const h = new Date().getHours();
    if (h >= 6 && h < 14) return 'Morning';
    if (h >= 14 && h < 22) return 'Evening';
    return 'Night';
  });
  const [shiftCashierId, setShiftCashierId] = useState<string>(user?.staffId || '');
  const [shiftCashierName, setShiftCashierName] = useState<string>(user?.name || 'Cashier');
  const [isStartingShift, setIsStartingShift] = useState(false);
  const hasAutoPromptedShiftRef = useRef(false);
  const [cashierDrawerModalVisible, setCashierDrawerModalVisible] = useState(false);
  const [cashierDrawerFloatInput, setCashierDrawerFloatInput] = useState('5000');
  const [cashierDrawerNotesInput, setCashierDrawerNotesInput] = useState('');
  const [isSavingCashierDrawer, setIsSavingCashierDrawer] = useState(false);
  const promptedCashierDrawerShiftRef = useRef<string | null>(null);

  // Auto-prompt ONLY dedicated Cashiers (NEVER Administration / Admin / Manager / Order Taker) to enter their own Opening Balance when main shift is already open
  useEffect(() => {
    if (!activeShift || !user) return;
    if (!isDedicatedCashierRole || role === 'admin' || isOrderTakerRole) return;
    if (hasMyDrawerInActiveShift) {
      promptedCashierDrawerShiftRef.current = activeShift.id;
      return;
    }
    const promptKey = `${activeShift.id}::${activeStaffRecord?.id || user.staffId || user.username || user.name}`;
    if (promptedCashierDrawerShiftRef.current === promptKey) return;
    const timer = setTimeout(() => {
      const latestShifts = useShiftStore.getState().shifts || [];
      const latestActive = latestShifts.find((s) => s.id === activeShift.id && s.status === 'open');
      if (!latestActive) return;
      if (
        hasCashierOpenedDrawerInShift(
          latestActive,
          activeStaffRecord?.id || user.staffId || user.id,
          activeStaffRecord?.name || user.name,
          activeStaffRecord?.username || user.username
        )
      ) {
        promptedCashierDrawerShiftRef.current = promptKey;
        return;
      }
      promptedCashierDrawerShiftRef.current = promptKey;
      setCashierDrawerFloatInput('5000');
      setCashierDrawerNotesInput('');
      setCashierDrawerModalVisible(true);
    }, 950);
    return () => clearTimeout(timer);
  }, [activeShift, user, isDedicatedCashierRole, role, isOrderTakerRole, hasMyDrawerInActiveShift, activeStaffRecord]);

  const handleConfirmCashierDrawerFloat = () => {
    if (!activeShift || !user) return;
    const floatNum = parseFloat(cashierDrawerFloatInput);
    if (isNaN(floatNum) || floatNum < 0) {
      const msg = 'Please enter a valid Opening Balance (0 or more).';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Invalid Opening Balance', msg);
      return;
    }
    setIsSavingCashierDrawer(true);
    try {
      const myId = activeStaffRecord?.id || user.staffId || user.id || `cashier_${(user.username || user.name || 'staff').toLowerCase()}`;
      const myName = activeStaffRecord?.name || user.name || 'Cashier';
      const myUsername = activeStaffRecord?.username || user.username;
      upsertCashierDrawer(activeShift.id, {
        cashierId: myId,
        cashierName: myName,
        username: myUsername,
        assignedFloors: assignedCashierFloors.length > 0 ? assignedCashierFloors : undefined,
        openingFloat: floatNum,
        notes: cashierDrawerNotesInput.trim() || undefined,
      });
      broadcastImmediately();
      setCashierDrawerModalVisible(false);
      showKdsToast(
        `${myName} Opening Balance saved: Rs. ${floatNum.toLocaleString()}${assignedCashierFloors.length > 0 ? ` (${assignedCashierFloors.join(', ')})` : ''}`
      );
    } finally {
      setIsSavingCashierDrawer(false);
    }
  };

  // Auto-prompt Cashier once on POS boot when no shift is open yet so they set Opening Drawer Balance & start KOT #1 / SOT #1
  useEffect(() => {
    if (hasAutoPromptedShiftRef.current) return;
    if ((!isDedicatedCashierRole && !can('canStartCloseShift')) || isOrderTakerRole) return;
    if (activeShift) {
      hasAutoPromptedShiftRef.current = true;
      return;
    }
    const timer = setTimeout(() => {
      if (hasAutoPromptedShiftRef.current) return;
      const latestShifts = useShiftStore.getState().shifts || [];
      const latestActiveId = useShiftStore.getState().activeShiftId;
      const currentlyOpen =
        latestShifts.find((s) => s.id === latestActiveId && s.status === 'open') ||
        latestShifts.find((s) => s.status === 'open');
      if (currentlyOpen) {
        hasAutoPromptedShiftRef.current = true;
        return;
      }
      hasAutoPromptedShiftRef.current = true;
      const defaultCashier =
        (isDedicatedCashierRole ? activeStaffRecord : undefined) || eligibleCashierStaff[0];
      if (defaultCashier) {
        setShiftCashierId(defaultCashier.id);
        setShiftCashierName(defaultCashier.name);
      } else if (user?.staffId) {
        setShiftCashierId(user.staffId);
        if (user?.name) setShiftCashierName(user.name);
      }
      setShiftStartModalVisible(true);
    }, 850);
    return () => clearTimeout(timer);
  }, [activeShift, isDedicatedCashierRole, can, isOrderTakerRole, activeStaffRecord, eligibleCashierStaff, user?.staffId, user?.name]);

  const handleConfirmPosStartShift = async () => {
    // STRICT RULE: Never start a new shift while a previous shift is still open!
    const latestShifts = useShiftStore.getState().shifts || [];
    const existingOpenShift = latestShifts.find((s) => s && s.status === 'open');
    if (existingOpenShift) {
      const msg = `Active Shift (${existingOpenShift.id} • ${existingOpenShift.cashierName}) abhi OPEN hai!\n\nNayi shift start karne ke liye pehle purani shift ko manually CLOSE karein.`;
      setShiftStartModalVisible(false);
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Close Previous Shift First • پہلے پرانی شفٹ بند کریں', msg);
      return;
    }

    const floatNum = parseFloat(shiftOpeningFloat);
    if (isNaN(floatNum) || floatNum < 0) {
      const msg = 'Please enter a valid Opening Drawer Balance (0 or more).';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Invalid Drawer Balance', msg);
      return;
    }
    setIsStartingShift(true);
    try {
      const resolvedId = shiftCashierId || user?.staffId || staff[0]?.id || 'st-cashier';
      const resolvedName = shiftCashierName || user?.name || staff[0]?.name || 'Cashier';
      const openerStaff = staff.find((s) => s.id === resolvedId) || activeStaffRecord;
      const openerFloors = getStaffAssignedFloors(openerStaff);
      const created = openShift({
        shiftType: shiftTypeChoice,
        registerId: openerFloors.length > 0 ? `POS (${openerFloors.join(', ')})` : 'Counter-01 (Main POS)',
        cashierId: resolvedId,
        cashierName: resolvedName,
        username: openerStaff?.username || user?.username,
        assignedFloors: openerFloors.length > 0 ? openerFloors : undefined,
        openedBy: user?.name ? `${user.name} (${user.role || 'Cashier'})` : resolvedName,
        openingFloat: floatNum,
      });
      if (!created) {
        const msg = 'Pehle se aik shift OPEN hai. Nayi shift start karne se pehle purani shift close karein.';
        setShiftStartModalVisible(false);
        if (Platform.OS === 'web') window.alert(msg);
        else Alert.alert('Previous Shift Still Open', msg);
        return;
      }
      broadcastImmediately();

      try {
        const base = getActiveServerHttpUrl().replace(/\/+$/, '');
        if (base) {
          await fetch(`${base}/api/shift/reset-kot-sequence`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shiftId: created.id, shiftStartedAt: created.openedAt }),
          }).catch(() => { });
        }
      } catch { }

      setShiftStartModalVisible(false);
      showKdsToast(
        `Shift Started (${resolvedName}) • Opening Drawer: Rs. ${floatNum.toLocaleString()} • KOT #1 / SOT #1 Live`
      );
    } finally {
      setIsStartingShift(false);
    }
  };

  const searchInputRef = useRef<any>(null);
  const prefilledRef = useRef<string | null>(null);
  const prefilledCustRef = useRef<string | null>(null);
  const hasHydratedDraftRef = useRef(false);

  // Power-outage / sudden restart protection: restore unsent POS cart draft on boot
  useEffect(() => {
    if (prefillTableId || prefillCustomerId || prefillCustomerPhone) {
      hasHydratedDraftRef.current = true;
      return;
    }
    let cancelled = false;
    AsyncStorage.getItem('@sultan_pos_draft_cart_v1')
      .then((raw) => {
        if (cancelled) return;
        if (raw) {
          try {
            const draft = JSON.parse(raw);
            if (draft && Array.isArray(draft.cart) && draft.cart.length > 0) {
              setCart(draft.cart);
              if (Array.isArray(draft.loadedCart)) setLoadedCart(draft.loadedCart);
              if (draft.orderType) setOrderType(draft.orderType);
              if (draft.selectedTableId) setSelectedTableId(String(draft.selectedTableId));
              if (typeof draft.orderNotes === 'string') setOrderNotes(draft.orderNotes);
              if (typeof draft.selectedServer === 'string') setSelectedServer(draft.selectedServer);
              if (typeof draft.discountAmount === 'string') setDiscountAmount(draft.discountAmount);
              if (typeof draft.extraChargeAmount === 'string') setExtraChargeAmount(draft.extraChargeAmount);
              if (typeof draft.extraChargeReason === 'string') setExtraChargeReason(draft.extraChargeReason);
              if (typeof draft.takeawayCustomerName === 'string') setTakeawayCustomerName(draft.takeawayCustomerName);
              if (typeof draft.activeTakeawayPendingId === 'string') setActiveTakeawayPendingId(draft.activeTakeawayPendingId);
            }
          } catch { }
        }
      })
      .catch(() => { })
      .finally(() => {
        hasHydratedDraftRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hasHydratedDraftRef.current) return;
    const payload = {
      cart,
      loadedCart,
      selectedTableId,
      orderType,
      orderNotes,
      selectedServer,
      discountAmount,
      extraChargeAmount,
      extraChargeReason,
      takeawayCustomerName,
      activeTakeawayPendingId,
      savedAt: Date.now(),
    };
    AsyncStorage.setItem('@sultan_pos_draft_cart_v1', JSON.stringify(payload)).catch(() => { });
  }, [cart, loadedCart, selectedTableId, orderType, orderNotes, selectedServer, discountAmount, extraChargeAmount, extraChargeReason, takeawayCustomerName, activeTakeawayPendingId]);

  const allRestaurantFloors = useMemo(() => {
    const configured = (dynamicFloors || []).map((f) => f.name.trim()).filter(Boolean);
    if (configured.length > 0) {
      const extraWithTables = Array.from(
        new Set(
          tables
            .map((t) => getTableFloor(t).trim())
            .filter((fl) => fl && !configured.some((c) => c.toLowerCase() === fl.toLowerCase()))
        )
      );
      return [...configured, ...extraWithTables];
    }
    const discovered = Array.from(new Set(tables.map((t) => getTableFloor(t)).filter(Boolean)));
    return sortFloors(discovered.length > 0 ? discovered : FLOOR_ORDER);
  }, [dynamicFloors, tables]);

  const availableFloors = useMemo(() => {
    if (assignedCashierFloors.length === 0) return allRestaurantFloors;
    const assignedLower = new Set(assignedCashierFloors.map((f) => f.toLowerCase()));
    const scoped = allRestaurantFloors.filter((fl) => assignedLower.has(fl.toLowerCase()));
    return scoped.length > 0 ? scoped : allRestaurantFloors;
  }, [allRestaurantFloors, assignedCashierFloors]);

  const scopedTablesForUser = useMemo(() => {
    if (assignedCashierFloors.length === 0) return tables;
    const assignedLower = new Set(assignedCashierFloors.map((f) => f.toLowerCase()));
    const matching = tables.filter((t) => assignedLower.has(getTableFloor(t).trim().toLowerCase()));
    return matching.length > 0 ? matching : tables;
  }, [tables, assignedCashierFloors]);

  const filteredModalTables = useMemo(() => {
    return scopedTablesForUser.filter((t) => {
      const tFloor = getTableFloor(t);
      if (tableModalFloor !== 'All' && tFloor.toLowerCase() !== tableModalFloor.toLowerCase()) return false;
      const tType = getTableSeatingType(t);
      if (tType === 'majlis' && systemSettings.enableMajlisSeating === false) return false;
      if (tType === 'couches' && systemSettings.enableCouchSeating === false) return false;
      if (tableModalSeatingType !== 'all' && tType !== tableModalSeatingType) return false;
      if (tableModalStatus !== 'all') {
        if (tableModalStatus === 'available' && t.status !== 'available') return false;
        if (tableModalStatus === 'occupied' && t.status !== 'occupied' && t.status !== 'billed') return false;
        if (tableModalStatus === 'reserved' && t.status !== 'reserved') return false;
      }
      if (tableSearchQuery.trim()) {
        const q = tableSearchQuery.toLowerCase().trim();
        const res = findTableReservation(t, reservations);
        const matchesName = t.name.toLowerCase().includes(q);
        const matchesFloor = tFloor.toLowerCase().includes(q);
        const matchesServer = Boolean(t.server && t.server.toLowerCase().includes(q));
        const matchesGuest = Boolean(res?.customerName?.toLowerCase().includes(q));
        const matchesOccasion = Boolean(res?.occasion?.toLowerCase().includes(q));
        if (!matchesName && !matchesFloor && !matchesServer && !matchesGuest && !matchesOccasion) return false;
      }
      return true;
    });
  }, [scopedTablesForUser, reservations, tableModalFloor, tableModalSeatingType, tableModalStatus, tableSearchQuery, systemSettings.enableMajlisSeating, systemSettings.enableCouchSeating]);

  const recent8Invoices = useMemo(() => {
    return [...invoices]
      .filter((inv) => inv && inv.id && inv.status !== 'voided')
      .sort((a, b) => (b.timeSettled || b.timePlaced || 0) - (a.timeSettled || a.timePlaced || 0))
      .slice(0, 8);
  }, [invoices]);

  const normalizeCartItemName = (name?: string) => (name || '').replace(/\s+/g, ' ').trim().toLowerCase();

  const mergeNotesText = (a?: string, b?: string): string | undefined => {
    const parts = [a, b]
      .map((s) => String(s || '').trim())
      .filter(Boolean);
    if (parts.length === 0) return undefined;
    const unique: string[] = [];
    for (const p of parts) {
      if (!unique.some((u) => u.toLowerCase() === p.toLowerCase())) {
        unique.push(p);
      }
    }
    return unique.join(' • ');
  };

  const extractOrderNotesFromTickets = (tkList: typeof tickets): string => {
    const collected: string[] = [];
    for (const tk of tkList) {
      const raw = String(tk?.notes || '').trim();
      if (!raw) continue;
      if (raw === 'ITEM CANCELLED FROM RUNNING ORDER') continue;
      if (/^\[Moved from .+\]$/i.test(raw)) continue;
      if (!collected.some((c) => c.toLowerCase() === raw.toLowerCase())) {
        collected.push(raw);
      }
    }
    return collected.join(' | ');
  };

  const enrichItemsWithTicketNotes = (srcItems: OrderItem[], tkList: typeof tickets): OrderItem[] => {
    if (!Array.isArray(tkList) || tkList.length === 0) return srcItems.map((i) => ({ ...i }));
    const noteById = new Map<string, string>();
    const noteByName = new Map<string, string>();
    for (const tk of tkList) {
      for (const it of tk?.items || []) {
        const n = String(it?.notes || '').trim();
        if (!n) continue;
        if (it.id) {
          noteById.set(it.id, mergeNotesText(noteById.get(it.id), n) || n);
        }
        const norm = normalizeCartItemName(it.name);
        if (norm) {
          noteByName.set(norm, mergeNotesText(noteByName.get(norm), n) || n);
        }
      }
    }
    return srcItems.map((ci) => {
      const mergedNote = mergeNotesText(
        ci.notes,
        noteById.get(ci.id) || noteByName.get(normalizeCartItemName(ci.name))
      );
      return mergedNote ? { ...ci, notes: mergedNote } : { ...ci };
    });
  };

  const computeTableBaseline = (tId: string) => {
    const targetTable = tables.find((t) => t.id === tId || t.name.toLowerCase() === tId.toLowerCase());
    const tableTickets = tickets.filter(
      (t) =>
        t &&
        !t.isSettled &&
        !t.isMinusKot &&
        t.kotType !== 'MINUS' &&
        !String(t.id || '').toUpperCase().startsWith('MINUS') &&
        !String(t.id || '').toUpperCase().startsWith('CANCEL') &&
        t.tableId !== 'SETTLED-HISTORY' &&
        t.tableId !== 'SETTLED-ORDER' &&
        (t.tableId === tId || (targetTable && t.tableId === targetTable.id))
    );
    const latestTicketTime = tableTickets.reduce(
      (max, t) => Math.max(max, t.itemsUpdatedAt || t.timePlaced || 0),
      0
    );

    const combinedItems: OrderItem[] = [];
    const mergeOrderItem = (item: OrderItem) => {
      const norm = normalizeCartItemName(item.name);
      const existing = combinedItems.find(
        (i) => i.id === item.id || (norm && normalizeCartItemName(i.name) === norm)
      );
      if (existing) {
        existing.qty += item.qty;
        const mergedNote = mergeNotesText(existing.notes, item.notes);
        if (mergedNote) existing.notes = mergedNote;
      } else {
        combinedItems.push({ ...item });
      }
    };

    if (
      targetTable &&
      Array.isArray(targetTable.orders) &&
      targetTable.orders.length > 0 &&
      (targetTable.status === 'billed' || (targetTable.ordersUpdatedAt || 0) >= latestTicketTime)
    ) {
      targetTable.orders.forEach(mergeOrderItem);
    } else {
      if (tableTickets.length > 0) {
        tableTickets.forEach((ticket) => {
          (ticket.items || []).forEach(mergeOrderItem);
        });
      }
      if (targetTable && targetTable.orders && targetTable.orders.length > 0) {
        if (combinedItems.length === 0) {
          targetTable.orders.forEach(mergeOrderItem);
        } else if (!targetTable.ordersUpdatedAt) {
          targetTable.orders.forEach((to) => {
            const norm = normalizeCartItemName(to.name);
            const existing = combinedItems.find(
              (i) => i.id === to.id || (norm && normalizeCartItemName(i.name) === norm)
            );
            if (!existing) {
              combinedItems.push({ ...to });
            } else {
              const mergedNote = mergeNotesText(existing.notes, to.notes);
              if (mergedNote) existing.notes = mergedNote;
            }
          });
        }
      }
    }

    const enrichedItems = enrichItemsWithTicketNotes(combinedItems, tableTickets);
    const tableOrderNotes = extractOrderNotesFromTickets(tableTickets);

    return { targetTable, tableTickets, combinedItems: enrichedItems, tableOrderNotes };
  };

  const buildCartSignature = (list: OrderItem[]) =>
    list
      .map((i) => `${i.id}:${normalizeCartItemName(i.name)}:${i.qty}:${String(i.notes || '').trim()}`)
      .sort()
      .join('|');

  const loadedSittingRef = useRef<{ tableId: string; occupiedSince: number } | null>(null);

  // Keep POS cart in sync with live table updates from waiters/other PCs when cashier has no unsaved local edits
  useEffect(() => {
    if (orderType !== 'dine-in' || !selectedTableId) {
      loadedSittingRef.current = null;
      return;
    }

    // Layer 2 Stale Multi-Tab Guard: if the exact occupied sitting loaded in this POS tab was already settled
    // by another tab or cashier (status transitioned to available with 0 orders & lastSettledAt >= occupiedSince),
    // immediately clear this stale cart so the cashier can NEVER accidentally double-settle the same sitting!
    const liveSelTbl = tables.find((t) => t && t.id === selectedTableId);
    const tracked = loadedSittingRef.current;
    if (
      tracked &&
      tracked.tableId === selectedTableId &&
      tracked.occupiedSince > 0 &&
      liveSelTbl &&
      liveSelTbl.status === 'available' &&
      (!Array.isArray(liveSelTbl.orders) || liveSelTbl.orders.length === 0) &&
      Number(liveSelTbl.lastSettledAt || 0) >= tracked.occupiedSince
    ) {
      loadedSittingRef.current = null;
      setCart([]);
      setLoadedCart([]);
      setOrderNotes('');
      setSelectedTableId('');
      setCheckoutModalVisible(false);
      showKdsToast(`✅ ${liveSelTbl.name} already settled on another tab/counter — cleared.`);
      return;
    }

    if (liveSelTbl && (liveSelTbl.status === 'occupied' || liveSelTbl.status === 'billed') && Number(liveSelTbl.occupiedSince || 0) > 0) {
      loadedSittingRef.current = { tableId: selectedTableId, occupiedSince: Number(liveSelTbl.occupiedSince) };
    }

    const { tableTickets, combinedItems } = computeTableBaseline(selectedTableId);
    if (buildCartSignature(combinedItems) === buildCartSignature(loadedCart)) return;

    if (buildCartSignature(cart) === buildCartSignature(loadedCart)) {
      setCart(combinedItems);
      setLoadedCart(JSON.parse(JSON.stringify(combinedItems)));
      return;
    }

    // Guard against pre-KOT Temp Bill self-doubling: if no KOT has been sent yet and
    // the table's stored orders already match the cashier's local cart, sync loadedCart
    // without additively re-merging the same items back onto `cart`.
    if (tableTickets.length === 0 && buildCartSignature(combinedItems) === buildCartSignature(cart)) {
      setLoadedCart(JSON.parse(JSON.stringify(combinedItems)));
      return;
    }

    // Cashier has unsent local edits in `cart` WHILE an Order Taker / another counter punched new items on this table!
    // Additively merge newly arrived remote deltas (combinedItems - loadedCart) into `cart` so floor Add-On items NEVER disappear!
    const normKey = (it: OrderItem) => normalizeCartItemName(it.name) || String(it.id || '');
    const loadedQtyByKey = new Map<string, number>();
    loadedCart.forEach((lc) => {
      const k = normKey(lc);
      loadedQtyByKey.set(k, (loadedQtyByKey.get(k) || 0) + Number(lc.qty || 1));
    });
    const remoteQtyByKey = new Map<string, { sample: OrderItem; qty: number }>();
    combinedItems.forEach((ci) => {
      const k = normKey(ci);
      const prev = remoteQtyByKey.get(k);
      if (prev) prev.qty += Number(ci.qty || 1);
      else remoteQtyByKey.set(k, { sample: ci, qty: Number(ci.qty || 1) });
    });

    const nextCart = cart.map((c) => ({ ...c }));
    let mergedAnyRemoteAdd = false;
    remoteQtyByKey.forEach(({ sample, qty: rQty }, k) => {
      const prevLoadedQty = loadedQtyByKey.get(k) || 0;
      if (rQty > prevLoadedQty) {
        const addedRemoteDiff = rQty - prevLoadedQty;
        mergedAnyRemoteAdd = true;
        const idx = nextCart.findIndex((c) => normKey(c) === k);
        if (idx >= 0) {
          nextCart[idx] = { ...nextCart[idx], qty: Number(nextCart[idx].qty || 1) + addedRemoteDiff };
        } else {
          nextCart.push({ ...sample, qty: addedRemoteDiff });
        }
      }
    });
    if (mergedAnyRemoteAdd) {
      setCart(nextCart);
    }
    setLoadedCart(JSON.parse(JSON.stringify(combinedItems)));
  }, [orderType, selectedTableId, tables, tickets]);

  // Select Table & Load Running Orders
  const handleTableSelect = (tId: string) => {
    setSelectedTableId(tId);
    setOrderType('dine-in');
    setActiveTakeawayPendingId(null);
    setActiveDeliverySessionId(null);
    setLoadedTicketId(null);
    setTakeawayCustomerName('');
    setTakeawayNameError(false);
    setTableModalVisible(false);

    const { targetTable, tableTickets, combinedItems, tableOrderNotes } = computeTableBaseline(tId);
    loadedSittingRef.current =
      targetTable && (targetTable.status === 'occupied' || targetTable.status === 'billed') && Number(targetTable.occupiedSince || 0) > 0
        ? { tableId: tId, occupiedSince: Number(targetTable.occupiedSince) }
        : null;

    const foundWaiterRaw =
      targetTable?.server || tableTickets.find((t) => t.server && !t.server.toLowerCase().includes('pos'))?.server;
    const foundWaiterClean = foundWaiterRaw
      ? String(foundWaiterRaw).replace(/\s*\((order taker|waiter|cashier|admin|manager|floor manager|pos|staff)\)\s*$/i, '').trim()
      : '';
    setSelectedServer(foundWaiterClean);
    setOrderNotes(tableOrderNotes || '');

    if (combinedItems.length > 0) {
      setCart(combinedItems);
      setLoadedCart(JSON.parse(JSON.stringify(combinedItems)));
      setMobileTab('cart');
    } else {
      setCart([]);
      setLoadedCart([]);
    }

    if (targetTable && (targetTable.extraCharge || 0) > 0) {
      setExtraChargeAmount(String(targetTable.extraCharge));
      setExtraChargeReason(targetTable.extraChargeReason || '');
    } else {
      setExtraChargeAmount('0');
      setExtraChargeReason('');
    }
    setExtraChargeExpanded(false);
    // Always reset per-invoice adjustments when switching tables so discounts/round-off NEVER leak from a previous invoice!
    setSelectedEventCampaign(null);
    setDiscountAmount('0');
    setCustomDiscountInput('0');
    setRoundOffAmount(0);
    setRoundOffExpanded(false);
  };

  const handleClearSelectedTable = () => {
    if (!selectedTableId) return;
    if (!requirePosPerm('posCanReleaseTable', 'release occupied tables without billing')) return;
    const targetTable = tables.find((t) => t.id === selectedTableId);
    const tblName = targetTable ? targetTable.name : 'this table';
    const confirmMsg = `Release ${tblName} and reset running bill?`;
    const executeRelease = async () => {
      const releaseTargetId = selectedTableId;
      const releaseItems = (
        loadedCart.length > 0
          ? loadedCart
          : cart.length > 0
            ? cart
            : Array.isArray(targetTable?.orders)
              ? targetTable.orders
              : []
      ).filter((it) => it && it.name && Number(it.qty || 0) > 0);
      const releaseOrderTaker = targetTable?.server || selectedServer || undefined;
      const releaseFloor = targetTable?.floor;
      const activeReleaseTk = tickets.find(
        (tk) => tk && tk.tableId === releaseTargetId && !tk.isSettled && (tk.invoiceNumber || tk.unifiedOrderSeq)
      );
      const releaseRefNo =
        activeReleaseTk?.invoiceNumber ||
        (activeReleaseTk?.unifiedOrderSeq ? `INV-${activeReleaseTk.unifiedOrderSeq}` : `TBL-${tblName}`);
      clearTableTickets(releaseTargetId);
      settleBill(releaseTargetId);
      const releasePromise = postPosAtomicEndpoint('/api/pos/release-table', {
        tableId: releaseTargetId,
        reason: 'Table released without billing',
      }).catch(() => { });
      setCart([]);
      setLoadedCart([]);
      setOrderNotes('');
      setSelectedTableId('');
      setSelectedEventCampaign(null);
      setDiscountAmount('0');
      setCustomDiscountInput('0');
      setExtraChargeAmount('0');
      setExtraChargeReason('');
      setExtraChargeExpanded(false);
      setRoundOffAmount(0);
      setRoundOffExpanded(false);
      setSelectedStaffKhataId('');
      setStaffKhataNote('');
      setStaffKhataSearch('');
      setSelectedSupplierKhataId('');
      setSupplierKhataNote('');
      setSupplierKhataSearch('');
      setSelectedCustomerKhataId('');
      setCustomerKhataNote('');
      setCustomerKhataSearch('');
      setQuickAddCustOpen(false);
      setActiveTakeawayPendingId(null);
      setActiveDeliverySessionId(null);
      setTakeawayCustomerName('');
      setTakeawayNameError(false);
      setSelectedServer('');
      if (releaseItems.length > 0) {
        // Wait for /api/pos/release-table ACK before opening blocking window.print() dialog
        await Promise.race([
          releasePromise,
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
        printCashierCancellationSlip({
          kind: 'TABLE_CANCELLED',
          refNo: releaseRefNo,
          tableName: tblName,
          floor: releaseFloor,
          orderTakenBy: releaseOrderTaker,
          cancelledBy: user?.name || 'Cashier',
          cancelledByRole: user?.customRoleId === 'role-cashier' ? 'Cashier' : (user?.role || 'Cashier'),
          reason: 'Table released / cancelled without billing',
          items: releaseItems.map((it) => ({
            name: it.name,
            qty: Number(it.qty || 1),
            price: Number(it.price || 0),
            notes: it.notes,
          })),
          totalAmount: releaseItems.reduce((s, it) => s + Math.round(Number(it.price || 0) * Number(it.qty || 1)), 0),
        });
      }
    };
    if (isCancellationPasswordRequired(systemSettings)) {
      requestCancellationAuth(
        {
          title: 'Authorize Table Release / Cancel',
          actionSummary: `${confirmMsg} (Running bill: Rs. ${Math.round(targetTable?.billTotal || total || 0).toLocaleString()})`,
          confirmLabel: 'Verify & Release Table',
        },
        executeRelease
      );
      return;
    }
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) {
        executeRelease();
      }
    } else {
      Alert.alert('Release Table', confirmMsg, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Release',
          style: 'destructive',
          onPress: executeRelease,
        },
      ]);
    }
  };

  useEffect(() => {
    if (prefillTableId && typeof prefillTableId === 'string' && prefilledRef.current !== prefillTableId) {
      prefilledRef.current = prefillTableId;
      setOrderType('dine-in');
      handleTableSelect(prefillTableId);
    }
  }, [prefillTableId]);

  useEffect(() => {
    const custKey = (prefillCustomerId || prefillCustomerPhone) as string | undefined;
    if (custKey && prefilledCustRef.current !== custKey) {
      prefilledCustRef.current = custKey;
      if (prefillCustomerId && typeof prefillCustomerId === 'string') {
        setSelectedCustomerId(prefillCustomerId);
      }
      setSelectedTableId('');
      setOrderType(paramOrderType === 'takeaway' || paramOrderType === 'delivery' ? paramOrderType : 'delivery');
      if (prefillCustomerName && typeof prefillCustomerName === 'string') setCustomerName(prefillCustomerName);
      if (prefillCustomerPhone && typeof prefillCustomerPhone === 'string') setCustomerPhone(prefillCustomerPhone);
      if (prefillCustomerAddress && typeof prefillCustomerAddress === 'string') setCustomerAddress(prefillCustomerAddress);
    }
  }, [prefillCustomerId, prefillCustomerPhone, prefillCustomerName, prefillCustomerAddress, paramOrderType]);

  // Categories
  const categoryList = useMemo(() => {
    const set = new Set<string>();
    menuItems.forEach((m) => {
      if (m.category && m.category !== 'All' && m.category !== 'ALL') {
        set.add(m.category);
      }
    });
    let list = Array.from(set);
    if (systemSettings.posShowDealsTab === false) {
      list = list.filter((c) => !c.toLowerCase().includes('deal'));
    }
    if (categorySearchQuery.trim()) {
      const q = categorySearchQuery.toLowerCase().trim();
      list = list.filter((c) => c.toLowerCase().includes(q));
    }
    return list;
  }, [menuItems, systemSettings.posShowDealsTab, categorySearchQuery]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: menuItems.length };
    menuItems.forEach((m) => {
      if (m.category) {
        const key = m.category.trim();
        counts[key] = (counts[key] || 0) + 1;
      }
    });
    return counts;
  }, [menuItems]);

  const filteredItems = useMemo(() => {
    return menuItems.filter((item) => {
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        item.name.toLowerCase().includes(q) ||
        (item.category && item.category.toLowerCase().includes(q)) ||
        (item.region && item.region.toLowerCase().includes(q));
      if (!matchesSearch) return false;

      if (activeRegion !== 'ALL') {
        if ((item.region || '').trim().toLowerCase() !== activeRegion.trim().toLowerCase()) return false;
      }

      if (activeCategory === 'ALL' || activeCategory === 'All') return true;
      if (activeCategory === 'Deals & Combos' || activeCategory === 'Deals') {
        return Boolean(item.isDeal || (item.category && item.category.toLowerCase() === 'deals'));
      }
      return (item.category || '').trim().toLowerCase() === activeCategory.trim().toLowerCase();
    });
  }, [menuItems, searchQuery, activeCategory, activeRegion]);

  // Financial Calculations
  useEffect(() => {
    const canTakeaway = systemSettings.enableTakeaway !== false && (role === 'admin' || can('posCanTakeaway'));
    const canDineIn = systemSettings.enableDineIn !== false && (role === 'admin' || can('posCanDineIn'));
    const canDelivery = systemSettings.enableDelivery !== false && (role === 'admin' || can('posCanDelivery'));

    if (orderType === 'takeaway' && !canTakeaway) {
      if (canDineIn) setOrderType('dine-in');
      else if (canDelivery) setOrderType('delivery');
    } else if (orderType === 'dine-in' && !canDineIn) {
      if (canTakeaway) setOrderType('takeaway');
      else if (canDelivery) setOrderType('delivery');
    } else if (orderType === 'delivery' && !canDelivery) {
      if (canTakeaway) setOrderType('takeaway');
      else if (canDineIn) setOrderType('dine-in');
    }
  }, [orderType, systemSettings.enableTakeaway, systemSettings.enableDineIn, systemSettings.enableDelivery, role, permissions]);

  const effectiveTaxRate = systemSettings.taxEnabled ? (systemSettings.taxRatePercent || 0) / 100 : 0;
  const subTotal = cart.reduce((sum, item) => sum + item.price * item.qty, 0);
  const discountVal = parseFloat(discountAmount) || 0;
  const extraChargeVal = Math.max(0, parseFloat(extraChargeAmount) || 0);
  const afterDiscount = Math.max(0, subTotal - discountVal);
  const serviceCharge =
    orderType === 'dine-in' && systemSettings.serviceChargeEnabled
      ? Math.round(afterDiscount * ((systemSettings.serviceChargePercent || 0) / 100))
      : 0;
  const deliveryCharges = orderType === 'delivery' ? (systemSettings.deliveryFeeDefault ?? 150) : 0;
  const tax = afterDiscount * effectiveTaxRate;
  const rawTotal = afterDiscount + extraChargeVal + tax + serviceCharge + deliveryCharges;
  const baseTotal = systemSettings.roundTotals ? Math.round(rawTotal) : rawTotal;
  const total = Math.max(0, baseTotal + roundOffAmount);

  useEffect(() => {
    if (cart.length === 0 && roundOffAmount !== 0) {
      setRoundOffAmount(0);
      setRoundOffExpanded(false);
    }
  }, [cart.length, roundOffAmount]);

  const applyRoundOffMode = (mode: 'smart' | 'to10' | 'down10' | 'down50' | 'down100' | 'clear') => {
    if (mode === 'clear' || baseTotal <= 0) {
      setRoundOffAmount(0);
      if (checkoutModalVisible) {
        setPayments((prev) => (prev.length === 1 ? [{ ...prev[0], amount: Math.round(baseTotal) }] : prev));
      }
      return;
    }
    const roundedBase = Math.round(baseTotal);
    let delta = 0;
    if (mode === 'smart') {
      const rem10 = roundedBase % 10;
      if (rem10 >= 8) {
        delta = 10 - rem10;
      } else if (rem10 > 0) {
        delta = -rem10;
      } else {
        const rem50 = roundedBase % 50;
        if (rem50 > 0) delta = -rem50;
        else {
          const rem100 = roundedBase % 100;
          if (rem100 > 0 && roundedBase > 100) delta = -rem100;
        }
      }
    } else if (mode === 'to10') {
      const rem = roundedBase % 10;
      delta = rem === 0 ? 0 : rem >= 5 ? 10 - rem : -rem;
    } else if (mode === 'down10') {
      const rem = roundedBase % 10;
      delta = rem > 0 ? -rem : 0;
    } else if (mode === 'down50') {
      const rem = roundedBase % 50;
      delta = rem > 0 ? -rem : 0;
    } else if (mode === 'down100') {
      const rem = roundedBase % 100;
      delta = rem > 0 && roundedBase > 100 ? -rem : 0;
    }
    const nextDelta = Math.round(roundedBase + delta - baseTotal);
    const nextTotal = Math.max(0, baseTotal + nextDelta);
    setRoundOffAmount(nextDelta);
    if (checkoutModalVisible) {
      setPayments((prev) => (prev.length === 1 ? [{ ...prev[0], amount: Math.round(nextTotal) }] : prev));
    }
  };

  const isStaffKhataCheckout = payments.some((p) => p.type === 'staff_khata');
  const isSupplierKhataCheckout = payments.some((p) => p.type === 'supplier_khata');
  const isCustomerKhataCheckout = payments.some((p) => p.type === 'customer_khata');
  const isAnyKhataCheckout = isStaffKhataCheckout || isSupplierKhataCheckout || isCustomerKhataCheckout;
  const activeKhataSubTab: 'staff_khata' | 'supplier_khata' | 'customer_khata' = isSupplierKhataCheckout
    ? 'supplier_khata'
    : isCustomerKhataCheckout
      ? 'customer_khata'
      : 'staff_khata';

  const filteredSuppliersForKhata = useMemo(() => {
    const q = supplierKhataSearch.trim().toLowerCase();
    const list = (suppliers || []).slice().sort((a, b) => (b.currentBalance || 0) - (a.currentBalance || 0) || a.name.localeCompare(b.name));
    if (!q) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        String(s.contactPerson || '').toLowerCase().includes(q) ||
        String(s.phone || '').includes(q) ||
        String(s.category || '').toLowerCase().includes(q)
    );
  }, [suppliers, supplierKhataSearch]);
  const selectedSupplierKhataObj = (suppliers || []).find((s) => s && s.id === selectedSupplierKhataId);

  const customerDueMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of customerLedgerEntries || []) {
      if (!e || !e.customerId) continue;
      const cur = m.get(e.customerId) || 0;
      const delta = e.entryType === 'payment_received' ? -Math.abs(Number(e.amount || 0)) : Math.abs(Number(e.amount || 0));
      m.set(e.customerId, cur + delta);
    }
    return m;
  }, [customerLedgerEntries]);

  const filteredCustomersForKhata = useMemo(() => {
    const q = customerKhataSearch.trim().toLowerCase();
    const list = (customers || []).slice().sort((a, b) => (customerDueMap.get(b.id) || 0) - (customerDueMap.get(a.id) || 0) || a.name.localeCompare(b.name));
    if (!q) return list.slice(0, 60);
    return list
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          String(c.phone || '').includes(q)
      )
      .slice(0, 60);
  }, [customers, customerKhataSearch, customerDueMap]);
  const selectedCustomerKhataObj = (customers || []).find((c) => c && c.id === selectedCustomerKhataId);
  const activeStaffForKhata = useMemo(
    () =>
      (staff || [])
        .filter((s) => s && s.status !== 'Inactive')
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [staff]
  );
  const filteredStaffForKhata = useMemo(() => {
    const q = staffKhataSearch.trim().toLowerCase();
    if (!q) return activeStaffForKhata;
    return activeStaffForKhata.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        String(s.designation || s.role || '').toLowerCase().includes(q) ||
        String(s.phone || '').includes(q)
    );
  }, [activeStaffForKhata, staffKhataSearch]);
  const selectedStaffKhataObj = activeStaffForKhata.find((s) => s.id === selectedStaffKhataId);

  const applySpotDiscount = (rawNextDisc: number) => {
    const safeDisc = Math.max(0, Math.min(Math.round(subTotal), Math.round(rawNextDisc)));
    setDiscountAmount(String(safeDisc));
    const nextAfter = Math.max(0, subTotal - safeDisc);
    const nextSvc =
      orderType === 'dine-in' && systemSettings.serviceChargeEnabled
        ? Math.round(nextAfter * ((systemSettings.serviceChargePercent || 0) / 100))
        : 0;
    const nextTax = nextAfter * effectiveTaxRate;
    const nextRaw = nextAfter + extraChargeVal + nextTax + nextSvc + deliveryCharges;
    const nextBase = systemSettings.roundTotals ? Math.round(nextRaw) : nextRaw;
    const nextTot = Math.max(0, nextBase + roundOffAmount);
    if (checkoutModalVisible) {
      setPayments((prev) => {
        if (prev.length !== 1) return prev;
        const isSingleCard = prev[0].type === 'card';
        const nextPra = isSingleCard && cardPraTaxRate > 0 ? Math.round(nextTot * cardPraTaxRate) : 0;
        return [{ ...prev[0], amount: Math.round(nextTot + nextPra) }];
      });
    }
  };

  // Card-Only PRA Tax (applies strictly on the Card payment portion, 0% on Cash/Online/Khata)
  const cardPraTaxRatePercent =
    systemSettings.cardPraTaxEnabled !== false ? Math.max(0, Number(systemSettings.cardPraTaxRatePercent ?? 8)) : 0;
  const cardPraTaxRate = cardPraTaxRatePercent / 100;
  const cardPraTaxLabel = (systemSettings.cardPraTaxLabel || 'PRA Tax').trim() || 'PRA Tax';
  const hasCardPayment = checkoutModalVisible && payments.some((p) => p.type === 'card');
  const nonCardPaidSum = payments
    .filter((p) => p.type !== 'card')
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const cardTaxBaseAmount = hasCardPayment ? Math.max(0, Math.min(total, total - nonCardPaidSum)) : 0;
  const cardPraTaxAmount =
    hasCardPayment && cardPraTaxRate > 0 && cardTaxBaseAmount > 0
      ? Math.round(cardTaxBaseAmount * cardPraTaxRate)
      : 0;
  const checkoutPayableTotal = Math.round(total + cardPraTaxAmount);

  const totalPaid = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const remaining = Math.max(0, checkoutPayableTotal - totalPaid);
  const changeDue = Math.max(0, totalPaid - checkoutPayableTotal);

  const selectedCustomerObj = customers.find((c) => c.id === selectedCustomerId);
  const selectedTableObj = tables.find((t) => t.id === selectedTableId);

  const formatOrderClockTime = (ts?: number) => {
    if (!ts || !Number.isFinite(ts) || ts <= 0) return '';
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
  };

  const selectedTableOrderTiming = useMemo(() => {
    if (!selectedTableObj) return null;
    const tblTickets = (tickets || []).filter(
      (tk) =>
        tk &&
        !tk.isSettled &&
        tk.tableId === selectedTableObj.id &&
        tk.tableId !== 'SETTLED-HISTORY' &&
        tk.tableId !== 'SETTLED-ORDER'
    );
    const ticketTimes = tblTickets.map((tk) => Number(tk.timePlaced || 0)).filter((n) => n > 0);
    const firstKotAt =
      ticketTimes.length > 0
        ? Math.min(...ticketTimes)
        : selectedTableObj.status === 'occupied' || selectedTableObj.status === 'billed'
          ? Number(selectedTableObj.occupiedSince || 0) || undefined
          : undefined;
    const billedAt =
      selectedTableObj.status === 'billed' && Number(selectedTableObj.billedAt || 0) > 0
        ? Number(selectedTableObj.billedAt)
        : undefined;
    if (!firstKotAt && !billedAt) return null;
    return { firstKotAt, billedAt };
  }, [selectedTableObj, tickets]);

  const activePendingTakeawayObj = useMemo(
    () => (activeTakeawayPendingId ? activePendingTakeaways.find((p) => p.id === activeTakeawayPendingId) || null : null),
    [activeTakeawayPendingId, activePendingTakeaways]
  );

  const orderTakerDropdownOptions = useMemo(() => {
    const opts: { label: string; value: string; sublabel?: string; badge?: string }[] = [
      {
        label: 'Cashier / Self (No Order Taker)',
        value: '',
        sublabel: user?.name || 'Counter Billing',
      },
    ];
    const seen = new Set<string>();
    (staff || []).forEach((s) => {
      if (!s || !s.name || s.status === 'Inactive') return;
      const roleStr = String(s.role || '').toLowerCase();
      const customStr = String(s.customRoleId || '').toLowerCase();
      const isOrderTakerRole =
        roleStr.includes('waiter') ||
        roleStr.includes('order') ||
        roleStr.includes('taker') ||
        roleStr.includes('server') ||
        roleStr.includes('floor') ||
        customStr.includes('waiter') ||
        customStr.includes('order') ||
        customStr.includes('floor');
      if (!isOrderTakerRole) return;
      const cleanName = String(s.name).trim();
      const key = cleanName.toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      opts.push({
        label: cleanName,
        value: cleanName,
        badge: roleStr.includes('floor') ? 'Floor Mgr' : 'Order Taker',
      });
    });

    const curClean = String(selectedServer || '')
      .replace(/\s*\((order taker|waiter|cashier|admin|manager|floor manager|pos|staff)\)\s*$/i, '')
      .trim();
    if (curClean && !seen.has(curClean.toLowerCase())) {
      opts.push({
        label: curClean,
        value: curClean,
        badge: 'Assigned',
      });
    }
    return opts;
  }, [staff, selectedServer, user?.name]);

  const handleSetFullPayment = () => {
    const exact = Math.round(total);
    setPayments((prev) => [{ type: prev[0]?.type || 'cash', amount: exact }]);
  };

  const handleSetPaymentAmount = (amt: number) => {
    setPayments((prev) => [{ type: prev[0]?.type || 'cash', amount: amt }]);
  };

  const handleCancelRunningOrder = (ticketId: string) => {
    if (!requirePosPerm('posCanDismissTicket', 'cancel or dismiss running kitchen orders')) return;
    const targetTk = tickets.find((tk) => tk && tk.id === ticketId);
    const confirmMsg = `Cancel and remove Ticket #${ticketId}?`;
    const executeCancel = () => {
      dismissTicket(ticketId);
      if (loadedTicketId === ticketId) setLoadedTicketId(null);
      if (targetTk && Array.isArray(targetTk.items) && targetTk.items.length > 0) {
        const matchedTbl = tables.find((t) => t && t.id === targetTk.tableId);
        printCashierCancellationSlip({
          kind: 'KOT_CANCELLED',
          refNo: targetTk.invoiceNumber || (targetTk.unifiedOrderSeq ? `KOT #${targetTk.unifiedOrderSeq}` : ticketId),
          tableName: targetTk.tableName || matchedTbl?.name || targetTk.tableId || 'Running Order',
          floor: matchedTbl?.floor,
          orderTakenBy: targetTk.orderTakenBy || targetTk.server,
          cancelledBy: user?.name || 'Cashier',
          cancelledByRole: user?.customRoleId === 'role-cashier' ? 'Cashier' : (user?.role || 'Cashier'),
          reason: 'Running KOT cancelled at POS counter',
          items: targetTk.items.map((it) => ({
            name: it.name,
            qty: Number(it.qty || 1),
            price: Number(it.price || 0),
            notes: it.notes,
          })),
          totalAmount: targetTk.items.reduce((s, it) => s + Math.round(Number(it.price || 0) * Number(it.qty || 1)), 0),
        });
      }
    };
    if (isCancellationPasswordRequired(systemSettings)) {
      requestCancellationAuth(
        {
          title: 'Authorize KOT Cancellation',
          actionSummary: confirmMsg,
          confirmLabel: 'Verify & Cancel KOT',
        },
        executeCancel
      );
      return;
    }
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) {
        executeCancel();
      }
    } else {
      Alert.alert('Cancel Order', confirmMsg, [
        { text: 'Keep Order', style: 'cancel' },
        {
          text: 'Yes, Cancel',
          style: 'destructive',
          onPress: executeCancel,
        },
      ]);
    }
  };

  const handleClearAllOrphanTickets = () => {
    if (!requirePosPerm('posCanDismissTicket', 'cancel or purge all running kitchen orders')) return;
    const confirmMsg = 'Clear all running tickets and release all occupied tables?';
    const executePurge = () => {
      clearAllOldTickets();
      setLoadedTicketId(null);
    };
    if (isCancellationPasswordRequired(systemSettings)) {
      requestCancellationAuth(
        {
          title: 'Authorize Purge All Running Orders',
          actionSummary: confirmMsg,
          confirmLabel: 'Verify & Clear All',
        },
        executePurge
      );
      return;
    }
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) {
        executePurge();
      }
    } else {
      Alert.alert('Purge Running Orders', confirmMsg, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear All',
          style: 'destructive',
          onPress: executePurge,
        },
      ]);
    }
  };

  // Dual-Screen Customer Display Sync
  const isRecentlyPaidRef = useRef(false);
  const getCurrentCfdState = (): CustomerDisplayState => {
    const hasItems = cart.length > 0;
    return {
      isPosActive: true,
      status: hasItems ? 'active' : 'idle',
      cart: hasItems
        ? cart.map((item) => ({
          id: item.id,
          name: item.name,
          price: item.price,
          qty: item.qty,
          notes: item.notes,
          selectedVariant: (item as any).selectedVariant,
          selectedAddons: (item as any).selectedAddons,
          subtotal: item.price * item.qty,
        }))
        : [],
      itemCount: hasItems ? cart.reduce((s, i) => s + i.qty, 0) : 0,
      subTotal: hasItems ? subTotal : 0,
      discountVal: hasItems ? discountVal : 0,
      extraCharge: hasItems ? extraChargeVal : 0,
      extraChargeReason: hasItems && extraChargeVal > 0 ? (extraChargeReason.trim() || 'Extra Portion') : '',
      tax: hasItems ? tax : 0,
      serviceCharge: hasItems ? serviceCharge : 0,
      deliveryCharges: hasItems ? deliveryCharges : 0,
      total: hasItems ? total : 0,
      tenderedAmount: hasItems ? totalPaid : 0,
      changeDue: hasItems ? changeDue : 0,
      orderType,
      tableName: hasItems ? (selectedTableObj?.name || (orderType === 'takeaway' && takeawayCustomerName.trim() ? `Takeaway • ${takeawayCustomerName.trim()}` : '')) : '',
      customerName: hasItems ? (selectedCustomerObj?.name || takeawayCustomerName.trim()) : '',
      cashierName: user?.name || 'Cashier',
      lastUpdated: Date.now(),
    };
  };

  useEffect(() => {
    publishCustomerDisplayState(getCurrentCfdState());
    return () => {
      try {
        publishCustomerDisplayState({
          ...getCurrentCfdState(),
          isPosActive: false,
          status: 'idle',
        });
      } catch { }
    };
  }, []);

  useEffect(() => {
    if (cart.length > 0) {
      isRecentlyPaidRef.current = false;
    } else if (isRecentlyPaidRef.current) {
      return;
    }
    const currentState = getCurrentCfdState();
    publishCustomerDisplayState(currentState);
    const unsubscribe = subscribeToCustomerDisplay(() => { }, () => getCurrentCfdState());
    return () => unsubscribe();
  }, [cart, subTotal, discountVal, extraChargeVal, extraChargeReason, tax, serviceCharge, deliveryCharges, total, totalPaid, changeDue, orderType, selectedTableObj?.name, selectedCustomerObj?.name, takeawayCustomerName, user?.name]);

  const handleOpenCustomerDisplay = async () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      let targetLeft = Math.round(window.screen?.availWidth || window.screen?.width || 1280);
      let targetTop = 0;
      let targetWidth = Math.round(window.screen?.availWidth || window.screen?.width || 1280);
      let targetHeight = Math.round(window.screen?.availHeight || window.screen?.height || 800);
      let detectedSecondaryScreen: any = null;

      try {
        const winAny = window as any;
        if (typeof winAny.getScreenDetails === 'function') {
          const details = await winAny.getScreenDetails();
          const screens: any[] = Array.isArray(details?.screens) ? details.screens : [];
          const secondary =
            screens.find((s) => s && !s.isPrimary) ||
            screens.find((s) => s && details?.currentScreen && s !== details.currentScreen) ||
            null;
          if (secondary) {
            detectedSecondaryScreen = secondary;
            targetLeft = Math.round(Number(secondary.availLeft ?? secondary.left ?? targetLeft));
            targetTop = Math.round(Number(secondary.availTop ?? secondary.top ?? 0));
            targetWidth = Math.round(Number(secondary.availWidth ?? secondary.width ?? targetWidth));
            targetHeight = Math.round(Number(secondary.availHeight ?? secondary.height ?? targetHeight));
          } else {
            // Only single screen connected — open cleanly on primary screen
            targetLeft = 0;
            targetTop = 0;
          }
        } else if ((window.screen as any)?.isExtended === false) {
          targetLeft = 0;
          targetTop = 0;
        }
      } catch {
        // Fallback: if browser reports extended display or unknown, position on right extended monitor
        if ((window.screen as any)?.isExtended === false) {
          targetLeft = 0;
          targetTop = 0;
        }
      }

      const features = [
        `left=${targetLeft}`,
        `top=${targetTop}`,
        `width=${targetWidth}`,
        `height=${targetHeight}`,
        'popup=yes',
        'menubar=no',
        'toolbar=no',
        'location=no',
        'status=no',
        'resizable=yes',
      ].join(',');

      const cfdWindow = window.open(
        '/customer-display?autoFullscreen=1',
        'SultanCustomerDisplay',
        features
      );

      if (cfdWindow) {
        try {
          cfdWindow.moveTo(targetLeft, targetTop);
          cfdWindow.resizeTo(targetWidth, targetHeight);
        } catch {}
        cfdWindow.focus();

        const tryEnterFullscreen = () => {
          try {
            const docEl = cfdWindow.document?.documentElement as any;
            if (docEl && typeof docEl.requestFullscreen === 'function' && !cfdWindow.document.fullscreenElement) {
              if (detectedSecondaryScreen) {
                docEl.requestFullscreen({ screen: detectedSecondaryScreen }).catch(() => {
                  docEl.requestFullscreen().catch(() => {});
                });
              } else {
                docEl.requestFullscreen().catch(() => {});
              }
            }
          } catch {}
          try {
            cfdWindow.postMessage({ type: 'SULTAN_ENTER_FULLSCREEN' }, window.location.origin);
          } catch {}
        };

        tryEnterFullscreen();
        setTimeout(tryEnterFullscreen, 650);
        setTimeout(tryEnterFullscreen, 1400);
      }
    } else {
      Alert.alert('Dual Screen Customer Display', 'Open /customer-display in a browser on the customer monitor.');
    }
  };

  // Keyboard Shortcuts
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isCancelAuthOpen) {
        if (e.key === 'Escape') closeCancelPrompt();
        return;
      }
      const target = e.target as HTMLElement | null;
      const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');

      if (e.key === 'F1' || (e.ctrlKey && (e.key === 'k' || e.key === 'K' || e.key === '/'))) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (e.key === 'Escape') {
        if (shortcutsModalVisible) return setShortcutsModalVisible(false);
        if (heldBillsModalVisible) return setHeldBillsModalVisible(false);
        if (checkoutModalVisible) return setCheckoutModalVisible(false);
        if (pendingOrdersModalVisible) return setPendingOrdersModalVisible(false);
        if (tableModalVisible) return setTableModalVisible(false);
        if (customerModalVisible) return setCustomerModalVisible(false);
        if (discountModalVisible) return setDiscountModalVisible(false);
        if (variantModalItem) return setVariantModalItem(null);
        if (tableDecisionModal) return setTableDecisionModal(null);
        if (searchQuery) return setSearchQuery('');
        searchInputRef.current?.blur();
        return;
      }
      if (checkoutModalVisible) {
        if (e.key === 'F10' || (e.ctrlKey && (e.key === 'f' || e.key === 'F'))) {
          e.preventDefault();
          handleSetFullPayment();
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          handleFinalizeOrder();
          return;
        }
      }
      if (isInput && !e.key.startsWith('F')) return;

      if (e.key === 'F2') {
        e.preventDefault();
        handleOrderTypeChange('dine-in');
      } else if (e.key === 'F3') {
        e.preventDefault();
        handleOrderTypeChange('takeaway');
      } else if (e.key === 'F4') {
        e.preventDefault();
        handleOrderTypeChange('delivery');
      } else if (e.key === 'F6' || (e.ctrlKey && (e.key === 'r' || e.key === 'R'))) {
        e.preventDefault();
        setPendingOrdersModalVisible((prev) => !prev);
      } else if (e.key === 'F7' || (e.ctrlKey && (e.key === 'd' || e.key === 'D'))) {
        e.preventDefault();
        if (!requirePosPerm('canApplyCustomDiscount', 'apply custom discounts')) return;
        setDiscountModalVisible(true);
      } else if (e.altKey && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        if (cart.length > 0) handleHoldCurrentBill();
        else if (heldBills.length > 0) setHeldBillsModalVisible(true);
      } else if (e.key === 'F8' || (e.ctrlKey && (e.key === 'h' || e.key === 'H'))) {
        e.preventDefault();
        if (cart.length > 0 || loadedCart.length > 0) sendToKitchen();
      } else if (e.key === 'F9' || (e.ctrlKey && e.key === 'Enter')) {
        e.preventDefault();
        if (cart.length > 0) openCheckout();
      } else if (e.key === 'F10' || (e.ctrlKey && (e.key === 'i' || e.key === 'I'))) {
        e.preventDefault();
        setRecentInvoicesModalVisible((prev) => !prev);
      } else if (e.key === 'F11' || (!isInput && e.key === '?')) {
        e.preventDefault();
        setShortcutsModalVisible((prev) => !prev);
      } else if (e.key === 'F12' || (e.ctrlKey && e.key === 'Delete')) {
        e.preventDefault();
        if (cart.length > 0) clearCart();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  // Recalculate Event Campaign Discount
  useEffect(() => {
    if (selectedEventCampaign) {
      if (cart.length === 0) {
        setDiscountAmount('0');
        return;
      }
      const cartWithCat = cart.map((ci) => {
        const baseId = ci.id.split('-')[0];
        const mi = menuItems.find((m) => m.id === baseId || m.id === ci.id);
        return {
          id: ci.id,
          name: ci.name,
          price: ci.price,
          qty: ci.qty,
          category: mi?.category || 'Mains',
        };
      });
      const res = calculateOrderDiscount(selectedEventCampaign, cartWithCat, subTotal);
      setDiscountAmount(res.eligible && res.discountAmount > 0 ? res.discountAmount.toString() : '0');
    }
  }, [cart, selectedEventCampaign, subTotal, menuItems]);

  const handleOrderTypeChange = (type: 'takeaway' | 'dine-in' | 'delivery') => {
    if (type === 'dine-in' && !requirePosPerm('posCanDineIn', 'take Dine-In table orders')) return;
    if (type === 'takeaway' && !requirePosPerm('posCanTakeaway', 'process Takeaway counter orders')) return;
    if (type === 'delivery' && !requirePosPerm('posCanDelivery', 'create Delivery orders')) return;
    if (type !== orderType) {
      setSelectedEventCampaign(null);
      setDiscountAmount('0');
      setCustomDiscountInput('0');
      setRoundOffAmount(0);
      setRoundOffExpanded(false);
    }
    setOrderType(type);
    setLoadedTicketId(null);
    if (type === 'dine-in') {
      setSelectedCustomerId('');
      setActiveTakeawayPendingId(null);
      setTakeawayNameError(false);
      if (!selectedTableId) setTableModalVisible(true);
    } else {
      setSelectedTableId('');
      setTakeawayNameError(false);
      if (type === 'delivery') {
        setActiveTakeawayPendingId(null);
        if (!selectedCustomerId) {
          setCustomerSearchQuery('');
          setIsCreatingNewCustomer(false);
          setCustomerModalVisible(true);
        }
      }
    }
  };

  const isPosItemBlocked = (item: MenuItem) => {
    const isSoldOutFlag = (soldOutIds || []).includes(item.id);
    const isZeroStock = Boolean(item.trackStock && typeof item.stockQty === 'number' && item.stockQty <= 0);
    if (isZeroStock) return true;
    if (isSoldOutFlag && systemSettings.blockOutOfStockPosOrders) return true;
    return false;
  };

  const addToCart = (item: MenuItem) => {
    if (isPosItemBlocked(item)) {
      const msg = `"${item.name}" is currently Sold Out.`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Sold Out', msg);
      return;
    }
    if (item.variants && item.variants.length > 0) {
      setVariantModalItem(item);
      return;
    }
    setCart((prev) => {
      // Phase 4 #11: Punch-Time Price Lock! Never overwrite an earlier punched item's locked price when menu price changes mid-service.
      const existingSamePrice = prev.find(
        (i) => i.id === item.id && Math.round(Number(i.price || 0)) === Math.round(Number(item.price || 0))
      );
      if (existingSamePrice) {
        return prev.map((i) =>
          i.id === existingSamePrice.id && Math.round(Number(i.price || 0)) === Math.round(Number(item.price || 0))
            ? { ...i, qty: i.qty + 1 }
            : i
        );
      }
      const existingDifferentPrice = prev.find((i) => i.id === item.id);
      const lineId = existingDifferentPrice ? `${item.id}::p${Math.round(Number(item.price || 0))}` : item.id;
      const existingTagged = prev.find((i) => i.id === lineId);
      if (existingTagged) {
        return prev.map((i) => (i.id === lineId ? { ...i, qty: i.qty + 1 } : i));
      }
      return [
        ...prev,
        {
          id: lineId,
          name: item.name,
          price: item.price,
          qty: 1,
          completed: false,
          station: item.station || 'main',
        },
      ];
    });
  };

  const handleVariantSelect = (variant: { name: string; price: number }) => {
    if (!variantModalItem) return;
    const variantId = `${variantModalItem.id}-${variant.name}`;
    const variantName = `${variantModalItem.name} (${variant.name})`;
    const cleanNote = variantNoteDraft.trim() || undefined;
    setCart((prev) => {
      // Phase 4 #11: Punch-Time Price Lock for variants too
      const existingSamePrice = prev.find(
        (i) => i.id === variantId && Math.round(Number(i.price || 0)) === Math.round(Number(variant.price || 0))
      );
      if (existingSamePrice) {
        const mergedNote = cleanNote
          ? Array.from(new Set([existingSamePrice.notes, cleanNote].filter(Boolean))).join(', ')
          : existingSamePrice.notes;
        return prev.map((i) =>
          i.id === variantId && Math.round(Number(i.price || 0)) === Math.round(Number(variant.price || 0))
            ? { ...i, qty: i.qty + 1, notes: mergedNote }
            : i
        );
      }
      const existingDiffPrice = prev.find((i) => i.id === variantId);
      const lineId = existingDiffPrice ? `${variantId}::p${Math.round(Number(variant.price || 0))}` : variantId;
      const existingTagged = prev.find((i) => i.id === lineId);
      if (existingTagged) {
        const mergedNote = cleanNote
          ? Array.from(new Set([existingTagged.notes, cleanNote].filter(Boolean))).join(', ')
          : existingTagged.notes;
        return prev.map((i) => (i.id === lineId ? { ...i, qty: i.qty + 1, notes: mergedNote } : i));
      }
      return [
        ...prev,
        {
          id: lineId,
          name: variantName,
          price: variant.price,
          qty: 1,
          notes: cleanNote,
          completed: false,
          station: variantModalItem.station || 'main',
        },
      ];
    });
    setVariantNoteDraft('');
    setVariantModalItem(null);
  };

  /**
   * Returns how many units of `itemId` have ALREADY been sent in a KOT (or printed provisional bill)
   * for the current active order.
   * Before KOT is sent -> 0 (draft cart +/- and remove work freely with ZERO password popup).
   * After KOT is sent (or bill printed) -> reducing below sent qty or removing requires Cancellation Password.
   */
  const getKotSentQtyForItem = (itemId: string): number => {
    const loadedQty = loadedCart
      .filter((lc) => lc && lc.id === itemId)
      .reduce((sum, lc) => sum + Number(lc.qty || 0), 0);

    const activeOwnerKey =
      orderType === 'dine-in'
        ? selectedTableId
        : orderType === 'takeaway'
          ? activeTakeawayPendingId || ''
          : activeDeliverySessionId || '';

    let activeTicketQty = 0;
    if (activeOwnerKey) {
      for (const tk of tickets || []) {
        if (
          !tk ||
          tk.isSettled ||
          tk.isMinusKot ||
          tk.kotType === 'MINUS' ||
          String(tk.id || '').toUpperCase().startsWith('MINUS') ||
          String(tk.id || '').toUpperCase().startsWith('CANCEL-')
        ) {
          continue;
        }
        if (tk.tableId === activeOwnerKey) {
          for (const it of tk.items || []) {
            if (it && it.id === itemId) {
              activeTicketQty += Number(it.qty || 0);
            }
          }
        }
      }
    }

    const tblObj = selectedTableId ? tables.find((t) => t.id === selectedTableId) : undefined;
    const tblBilled = Boolean(tblObj?.status === 'billed');
    const twBilled = Boolean(activePendingTakeawayObj?.isBillPrinted);
    if (tblBilled || twBilled) {
      const billedQty = tblBilled
        ? (tblObj?.orders || [])
            .filter((o) => o && o.id === itemId)
            .reduce((s, o) => s + Number(o.qty || 0), 0)
        : (activePendingTakeawayObj?.items || [])
            .filter((o) => o && o.id === itemId)
            .reduce((s, o) => s + Number(o.qty || 0), 0);
      return Math.max(loadedQty, activeTicketQty, billedQty);
    }

    return Math.max(loadedQty, activeTicketQty);
  };

  const hasAnySentKotOrPrintedBill = (): boolean => {
    if (loadedCart.length > 0) return true;
    const activeOwnerKey =
      orderType === 'dine-in'
        ? selectedTableId
        : orderType === 'takeaway'
          ? activeTakeawayPendingId || ''
          : activeDeliverySessionId || '';
    if (
      activeOwnerKey &&
      (tickets || []).some(
        (tk) =>
          tk &&
          !tk.isSettled &&
          !tk.isMinusKot &&
          tk.kotType !== 'MINUS' &&
          !String(tk.id || '').toUpperCase().startsWith('MINUS') &&
          !String(tk.id || '').toUpperCase().startsWith('CANCEL-') &&
          tk.tableId === activeOwnerKey
      )
    ) {
      return true;
    }
    if (selectedTableId && tables.find((t) => t.id === selectedTableId)?.status === 'billed') return true;
    if (activePendingTakeawayObj?.hasKotSent || activePendingTakeawayObj?.isBillPrinted) return true;
    return false;
  };

  const updateQty = (id: string, delta: number) => {
    if (delta < 0) {
      const target = cart.find((i) => i.id === id);
      if (!target) return;
      const cancelQty = Math.min(target.qty, Math.abs(delta));
      const nextQty = target.qty + delta;
      const sentQty = getKotSentQtyForItem(id);
      const isCancellingSentKotItem = sentQty > 0 && nextQty < sentQty;
      const isFromLoaded = sentQty > 0;
      const actorName = user?.name || 'Cashier';
      const tblObj = tables.find((t) => t.id === selectedTableId);
      const tblLabel = tblObj?.name || (orderType === 'delivery' ? 'POS Delivery' : 'POS Counter');
      const applyDecrement = () => {
        logCancelledPunchedItems({
          ticketId: loadedTicketId || (selectedTableId ? `TBL-${selectedTableId}` : 'POS-CART'),
          tableId: selectedTableId || orderType,
          tableName: tblLabel,
          floor: tblObj?.floor || tblObj?.zone,
          orderType,
          server: selectedServer || actorName,
          cancelledBy: actorName,
          cancelledByRole: String(user?.role || role || 'Cashier'),
          reason:
            nextQty <= 0
              ? isFromLoaded
                ? 'Punched item cancelled at POS billing'
                : 'Item cancelled from POS cart'
              : isFromLoaded
                ? 'Punched item qty reduced at POS billing'
                : 'Item qty reduced in POS cart',
          source: isFromLoaded ? 'removed_at_billing' : 'pos_cart_remove',
          items: [
            {
              id: target.id,
              name: target.name,
              qty: cancelQty,
              price: target.price || 0,
              lineTotal: (target.price || 0) * cancelQty,
              notes: target.notes,
              station: target.station,
            },
          ],
          totalQty: cancelQty,
          totalAmount: (target.price || 0) * cancelQty,
          timePlaced: Date.now(),
        });
        setCart((prev) =>
          prev
            .map((i) => (i.id === id ? { ...i, qty: i.qty + delta } : i))
            .filter((i) => i.qty > 0)
        );
      };
      if (isCancellingSentKotItem) {
        requestCancellationAuth(
          {
            title: 'Authorize KOT Item Cancellation',
            actionSummary: `${nextQty <= 0 ? 'Cancel' : 'Reduce'} ${cancelQty}x ${target.name} (already sent to Kitchen — Rs. ${Math.round((target.price || 0) * cancelQty).toLocaleString()}) on ${tblLabel}`,
            confirmLabel: 'Verify & Update Item',
          },
          applyDecrement
        );
      } else {
        applyDecrement();
      }
      return;
    }
    setCart((prev) =>
      prev
        .map((i) => (i.id === id ? { ...i, qty: i.qty + delta } : i))
        .filter((i) => i.qty > 0)
    );
  };

  const removeFromCart = (id: string) => {
    const target = cart.find((i) => i.id === id);
    if (!target) {
      setCart((prev) => prev.filter((i) => i.id !== id));
      return;
    }
    const sentQty = getKotSentQtyForItem(id);
    const isFromLoaded = sentQty > 0;
    const actorName = user?.name || 'Cashier';
    const tblObj = tables.find((t) => t.id === selectedTableId);
    const tblLabel = tblObj?.name || (orderType === 'delivery' ? 'POS Delivery' : 'POS Counter');
    const executeRemove = () => {
      logCancelledPunchedItems({
        ticketId: loadedTicketId || (selectedTableId ? `TBL-${selectedTableId}` : 'POS-CART'),
        tableId: selectedTableId || orderType,
        tableName: tblLabel,
        floor: tblObj?.floor || tblObj?.zone,
        orderType,
        server: selectedServer || actorName,
        cancelledBy: actorName,
        cancelledByRole: String(user?.role || role || 'Cashier'),
        reason: isFromLoaded ? 'Punched item cancelled at POS billing' : 'Item cancelled from POS cart',
        source: isFromLoaded ? 'removed_at_billing' : 'pos_cart_remove',
        items: [
          {
            id: target.id,
            name: target.name,
            qty: target.qty,
            price: target.price || 0,
            lineTotal: (target.price || 0) * target.qty,
            notes: target.notes,
            station: target.station,
          },
        ],
        totalQty: target.qty,
        totalAmount: (target.price || 0) * target.qty,
        timePlaced: Date.now(),
      });
      setCart((prev) => prev.filter((i) => i.id !== id));
    };
    if (isFromLoaded) {
      requestCancellationAuth(
        {
          title: 'Authorize KOT Item Removal',
          actionSummary: `Remove ${target.qty}x ${target.name} (already sent to Kitchen — Rs. ${Math.round((target.price || 0) * target.qty).toLocaleString()}) from ${tblLabel}`,
          confirmLabel: 'Verify & Remove Item',
        },
        executeRemove
      );
    } else {
      executeRemove();
    }
  };

  const clearCart = () => {
    const resetCartUi = () => {
      setCart([]);
      setLoadedCart([]);
      setOrderNotes('');
      setSelectedCustomerId('');
      setSelectedTableId('');
      setSelectedEventCampaign(null);
      setDiscountAmount('0');
      setCustomDiscountInput('0');
      setExtraChargeAmount('0');
      setExtraChargeReason('');
      setExtraChargeExpanded(false);
      setRoundOffAmount(0);
      setRoundOffExpanded(false);
      setSelectedStaffKhataId('');
      setStaffKhataNote('');
      setStaffKhataSearch('');
      setSelectedSupplierKhataId('');
      setSupplierKhataNote('');
      setSupplierKhataSearch('');
      setSelectedCustomerKhataId('');
      setCustomerKhataNote('');
      setCustomerKhataSearch('');
      setQuickAddCustOpen(false);
      setActiveTakeawayPendingId(null);
      setActiveDeliverySessionId(null);
      setTakeawayCustomerName('');
      setTakeawayNameError(false);
      setSelectedServer('');
    };
    if (cart.length === 0) {
      resetCartUi();
      return;
    }
    const isFromLoaded = hasAnySentKotOrPrintedBill();
    const actorName = user?.name || 'Cashier';
    const tblObj = tables.find((t) => t.id === selectedTableId);
    const tblLabel = tblObj?.name || (orderType === 'delivery' ? 'POS Delivery' : 'POS Counter');
    const items = cart.map((c) => ({
      id: c.id,
      name: c.name,
      qty: c.qty,
      price: c.price || 0,
      lineTotal: (c.price || 0) * c.qty,
      notes: c.notes,
      station: c.station,
    }));
    const totalQty = items.reduce((s, i) => s + i.qty, 0);
    const totalAmt = items.reduce((s, i) => s + i.lineTotal, 0);
    const executeClear = () => {
      logCancelledPunchedItems({
        ticketId: loadedTicketId || (selectedTableId ? `TBL-${selectedTableId}` : 'POS-CLEAR'),
        tableId: selectedTableId || orderType,
        tableName: tblLabel,
        floor: tblObj?.floor || tblObj?.zone,
        orderType,
        server: selectedServer || actorName,
        cancelledBy: actorName,
        cancelledByRole: String(user?.role || role || 'Cashier'),
        reason: isFromLoaded ? 'Cleared loaded punched order from POS cart' : 'Cleared all items from POS cart',
        source: isFromLoaded ? 'removed_at_billing' : 'pos_cart_remove',
        items,
        totalQty,
        totalAmount: totalAmt,
        timePlaced: Date.now(),
      });
      resetCartUi();
    };
    if (isFromLoaded) {
      requestCancellationAuth(
        {
          title: 'Authorize Clear Sent Order',
          actionSummary: `Clear ${totalQty} item(s) worth Rs. ${Math.round(totalAmt).toLocaleString()} (KOT already sent) from ${tblLabel}`,
          confirmLabel: 'Verify & Clear Order',
        },
        executeClear
      );
    } else {
      executeClear();
    }
  };

  const handleSaveNewCustomer = () => {
    if (!requirePosPerm('posCanManageCustomers', 'register or edit customer profiles')) return;
    if (!customerName || !customerPhone) {
      if (Platform.OS === 'web') window.alert('Name and Phone required');
      else Alert.alert('Error', 'Name and Phone required');
      return;
    }
    const existing = customers.find((c) => c.phone === customerPhone);
    if (existing) {
      updateCustomer(existing.id, { name: customerName, address: customerAddress });
      setSelectedCustomerId(existing.id);
      if (orderType === 'takeaway') {
        setTakeawayCustomerName(customerName.trim());
        setTakeawayNameError(false);
      }
    } else {
      addCustomer({ name: customerName, phone: customerPhone, address: customerAddress });
      if (orderType === 'takeaway') {
        setTakeawayCustomerName(customerName.trim());
        setTakeawayNameError(false);
      }
    }
    setIsCreatingNewCustomer(false);
  };

  const showKdsToast = (msg: string) => {
    setKdsStatusToast(msg);
    setTimeout(() => {
      setKdsStatusToast((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  const handlePrintPendingSlipForTicket = (ticket: typeof tickets[0]) => {
    if (!requirePosPerm('posCanPrintUnpaidBill', 'print pending order slips')) return;
    const isTable = ticket.tableId && ticket.tableId !== 'takeaway' && ticket.tableId !== 'delivery';
    const targetTable = isTable ? tables.find((tbl) => tbl.id === ticket.tableId) : null;
    const targetTableName = targetTable
      ? targetTable.name
      : ticket.tableName || (ticket.tableId ? ticket.tableId.toUpperCase() : 'TAKEAWAY');
    const derivedOrderType: 'dine-in' | 'takeaway' | 'delivery' = isTable
      ? 'dine-in'
      : ticket.tableId?.toLowerCase() === 'delivery'
        ? 'delivery'
        : 'takeaway';

    const ticketSub = (ticket.items || []).reduce((sum, it) => sum + it.price * it.qty, 0);
    const ticketTax = ticketSub * effectiveTaxRate;
    const ticketService =
      derivedOrderType === 'dine-in' && systemSettings.serviceChargeEnabled
        ? Math.round(ticketSub * ((systemSettings.serviceChargePercent || 0) / 100))
        : 0;
    const rawTicketTotal = ticketSub + ticketTax + ticketService;
    const ticketTotal = systemSettings.roundTotals ? Math.round(rawTicketTotal) : rawTicketTotal;

    const ticketKotNumbers = extractKotNumbersFromTickets([ticket]);
    const ticketSeq = Number(ticket.unifiedOrderSeq || ticket.kitchenKotSeq || ticket.juiceKotSeq || 0);
    const resolvedInvId =
      ticket.invoiceNumber ||
      (ticketSeq > 0 ? `INV-${ticketSeq}` : `INV-${ticket.id.replace(/^KOT-/, '')}`);
    const resolvedKotNumbers =
      ticketKotNumbers.length > 0
        ? ticketKotNumbers
        : [`#${ticketSeq > 0 ? ticketSeq : ticket.id.replace(/^KOT-/, '')}`];
    const pendingInvoice: Invoice = {
      id: resolvedInvId,
      invoiceSeq: ticketSeq > 0 ? ticketSeq : undefined,
      dailyInvoiceNumber: resolvedInvId,
      kotNumbers: resolvedKotNumbers,
      orderType: derivedOrderType,
      tableId: isTable ? ticket.tableId : undefined,
      tableName: targetTableName,
      server: ticket.server ? formatStaffWithExactRole(ticket.server, 'Order Taker') : formatStaffWithExactRole(user?.name, 'Cashier'),
      orderTakenBy: (ticket.orderTakenBy || ticket.server) ? formatStaffWithExactRole(ticket.orderTakenBy || ticket.server, 'Order Taker') : formatStaffWithExactRole(user?.name, 'Cashier'),
      cashier: formatStaffWithExactRole(user?.name, 'Cashier'),
      timePlaced: ticket.timePlaced || Date.now(),
      timeSettled: Date.now(),
      items: ticket.items || [],
      subTotal: ticketSub,
      discount: 0,
      tax: ticketTax,
      serviceCharge: ticketService > 0 ? ticketService : undefined,
      total: ticketTotal,
      payments: [],
      status: 'unpaid',
      isUnpaidBill: true,
      notes: ticket.notes || undefined,
    };

    printInvoiceReceipt(pendingInvoice);
    showKdsToast(`Pending Slip printed for ${targetTableName}`);
  };

  const resolveMenuObjForCartItem = (ci: { id: string; name: string; price: number; station?: 'main' | 'juice' }): MenuItem => {
    const baseMenu = menuItems.find(
      (m) => m.id === ci.id || ci.id.startsWith(`${m.id}-`)
    );
    return baseMenu
      ? {
        ...baseMenu,
        id: ci.id,
        name: ci.name,
        price: ci.price,
        station: ci.station || baseMenu.station || 'main',
      }
      : {
        id: ci.id,
        name: ci.name,
        price: ci.price,
        category: 'Mains',
        station: ci.station || 'main',
      };
  };

  const buildCartDeltas = () => {
    const addedKotItems: { item: MenuItem; qty: number; notes?: string }[] = [];
    const minusKotItems: { item: MenuItem; qty: number; notes?: string }[] = [];

    // Aggregate current cart by canonical key (item ID, falling back to normalized name)
    const cartMap = new Map<string, { item: OrderItem; qty: number; normName: string }>();
    const findCanonicalKey = (
      map: Map<string, { item: OrderItem; qty: number; normName: string }>,
      id: string,
      normName: string
    ) => {
      if (map.has(id)) return id;
      for (const [k, v] of map.entries()) {
        if (normName && v.normName === normName) return k;
      }
      return id;
    };

    cart.forEach((c) => {
      const normName = normalizeCartItemName(c.name);
      const key = findCanonicalKey(cartMap, c.id, normName);
      const prev = cartMap.get(key);
      if (prev) {
        prev.qty += c.qty;
        const merged = mergeNotesText(prev.item.notes, c.notes);
        if (merged) prev.item = { ...prev.item, notes: merged };
      } else {
        cartMap.set(key, { item: { ...c }, qty: c.qty, normName });
      }
    });

    // Baseline = strictly items ALREADY SENT to Kitchen/Juice Bar via KOT tickets.
    // Pending / Temp Bill alone NEVER counts as a sent KOT.
    const baseMap = new Map<string, { item: OrderItem; qty: number; normName: string }>();
    const addToBaseMap = (src: OrderItem) => {
      const normName = normalizeCartItemName(src.name);
      const key = findCanonicalKey(baseMap, src.id, normName);
      const prev = baseMap.get(key);
      if (prev) prev.qty += src.qty;
      else baseMap.set(key, { item: src, qty: src.qty, normName });
    };

    let hasPriorSentOrder = false;
    if (orderType === 'dine-in' && selectedTableId) {
      // For Dine-In, active unsettled KOT tickets are the source of truth for what Kitchen already received.
      // When prior KOT(s) already exist for this table, also guard with Math.max against loadedCart so
      // previously sent items NEVER re-print on an Add-On KOT — ONLY newly added items/qty print!
      // (A table with ONLY a Pending / Temp Bill has tableTickets.length === 0, so Send KOT (F8) still sends it cleanly.)
      const { tableTickets } = computeTableBaseline(selectedTableId);
      hasPriorSentOrder = tableTickets.length > 0;
      tableTickets.forEach((tk) => {
        (tk.items || []).forEach(addToBaseMap);
      });
      if (hasPriorSentOrder && loadedCart.length > 0) {
        const loadedAgg = new Map<string, { item: OrderItem; qty: number; normName: string }>();
        loadedCart.forEach((lc) => {
          const normName = normalizeCartItemName(lc.name);
          const key = findCanonicalKey(loadedAgg, lc.id, normName);
          const prev = loadedAgg.get(key);
          if (prev) prev.qty += lc.qty;
          else loadedAgg.set(key, { item: lc, qty: lc.qty, normName });
        });
        loadedAgg.forEach(({ item: lItem, qty: lQty, normName }, lKey) => {
          const baseKey = findCanonicalKey(baseMap, lKey, normName);
          const existingBase = baseMap.get(baseKey);
          if (existingBase) {
            existingBase.qty = Math.max(existingBase.qty, lQty);
          } else {
            baseMap.set(baseKey, { item: lItem, qty: lQty, normName });
          }
        });
      }
    } else if (orderType === 'takeaway' && activeTakeawayPendingId) {
      const existingTw = activePendingTakeaways.find((p) => p && p.id === activeTakeawayPendingId);
      const twTickets = tickets.filter(
        (t) =>
          t &&
          !t.isSettled &&
          !t.isMinusKot &&
          t.kotType !== 'MINUS' &&
          !String(t.id || '').toUpperCase().startsWith('MINUS') &&
          !String(t.id || '').toUpperCase().startsWith('CANCEL') &&
          (t.tableId === activeTakeawayPendingId || (existingTw?.ticketIds || []).includes(t.id))
      );
      if (twTickets.length > 0) {
        hasPriorSentOrder = true;
        twTickets.forEach((tk) => {
          (tk.items || []).forEach(addToBaseMap);
        });
      } else if (existingTw?.hasKotSent && loadedCart.length > 0) {
        hasPriorSentOrder = true;
        loadedCart.forEach(addToBaseMap);
      }
    } else {
      hasPriorSentOrder = loadedCart.length > 0;
      loadedCart.forEach(addToBaseMap);
    }
    // Build explicit loaded-baseline map strictly from `loadedCart` (what cashier actually loaded & saw):
    // `minusKotItems` MUST ONLY come from explicit reductions below `loadedCart` AFTER a prior KOT was sent,
    // NEVER from unseen remote floor KOTs or pre-KOT Temp Bills!
    const loadedOnlyMap = new Map<string, { item: OrderItem; qty: number; normName: string }>();
    if (hasPriorSentOrder) {
      loadedCart.forEach((lc) => {
        const normName = normalizeCartItemName(lc.name);
        const key = findCanonicalKey(loadedOnlyMap, lc.id, normName);
        const prev = loadedOnlyMap.get(key);
        if (prev) prev.qty += lc.qty;
        else loadedOnlyMap.set(key, { item: lc, qty: lc.qty, normName });
      });
    }

    const matchedBaseKeys = new Set<string>();
    const matchedLoadedKeys = new Set<string>();

    cartMap.forEach(({ item: cItem, qty: cQty, normName }, cartKey) => {
      const baseKey = findCanonicalKey(baseMap, cartKey, normName);
      const baseEntry = baseMap.get(baseKey);
      if (baseEntry) matchedBaseKeys.add(baseKey);
      const lQty = baseEntry?.qty || 0;
      if (cQty > lQty) {
        addedKotItems.push({
          item: resolveMenuObjForCartItem(cItem),
          qty: cQty - lQty,
          notes: cItem.notes,
        });
      }

      const loadedKey = findCanonicalKey(loadedOnlyMap, cartKey, normName);
      const loadedEntry = loadedOnlyMap.get(loadedKey);
      if (loadedEntry) {
        matchedLoadedKeys.add(loadedKey);
        if (loadedEntry.qty > cQty) {
          minusKotItems.push({
            item: resolveMenuObjForCartItem(cItem),
            qty: loadedEntry.qty - cQty,
            notes: cItem.notes,
          });
        }
      }
    });

    loadedOnlyMap.forEach(({ item: lItem, qty: lQty }, loadedKey) => {
      if (matchedLoadedKeys.has(loadedKey)) return;
      if (lQty > 0) {
        minusKotItems.push({
          item: resolveMenuObjForCartItem(lItem),
          qty: lQty,
          notes: lItem.notes,
        });
      }
    });

    return { addedKotItems, minusKotItems, hasPriorSentOrder };
  };

  // Durable Non-Blocking POS KOT Outbox (guarantees zero POS freeze & zero missed KOTs across router drops)
  const POS_KOT_OUTBOX_KEY = '@sultan_pos_kot_outbox_v1';

  const readPosKotOutbox = (): any[] => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return [];
    try {
      const raw = window.localStorage.getItem(POS_KOT_OUTBOX_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      // 45-minute max TTL (survives 20-30 min router outages) + drop empty/malformed jobs so "Syncing KOT..." NEVER gets stuck!
      const fresh = arr.filter((x) => {
        if (!x || !x.clientRequestId) return false;
        if (!x.ticket && !x.minusTicket) return false;
        const jobTs = Number(x.createdAt || x.ticket?.timePlaced || 0);
        return jobTs > 0 && Date.now() - jobTs < 45 * 60 * 1000;
      });
      if (fresh.length !== arr.length) {
        try {
          window.localStorage.setItem(POS_KOT_OUTBOX_KEY, JSON.stringify(fresh));
        } catch { }
      }
      return fresh;
    } catch {
      return [];
    }
  };

  const writePosKotOutbox = (jobs: any[]) => {
    const clean = (jobs || []).slice(-60);
    setPendingOutboxCount(clean.length);
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(POS_KOT_OUTBOX_KEY, JSON.stringify(clean));
    } catch { }
  };

  const requestServerUnifiedOrderSeq = async (ownerKey?: string): Promise<number | undefined> => {
    try {
      const base = getActiveServerHttpUrl().replace(/\/+$/, '');
      if (!base) return undefined;
      const ctrl = new AbortController();
      const tmr = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch(`${base}/api/pos/allocate-order-seq`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerKey: ownerKey || '',
          isFinalSettlement: false,
        }),
        signal: ctrl.signal,
      });
      clearTimeout(tmr);
      if (res.ok) {
        const data = await res.json();
        const s = Number(data?.seq || 0);
        if (s > 0 && s < 10000) {
          if (data?.invoiceSequenceState) {
            useRestaurantStore.setState({ invoiceSequenceState: data.invoiceSequenceState });
          }
          return s;
        }
      }
    } catch { }
    return undefined;
  };

  const flushPosKotOutbox = async () => {
    if (isFlushingKotOutboxRef.current) return;
    const queue = readPosKotOutbox();
    if (queue.length === 0) {
      setPendingOutboxCount(0);
      return;
    }
    isFlushingKotOutboxRef.current = true;
    try {
      const base = getActiveServerHttpUrl().replace(/\/+$/, '');
      if (!base) return;
      const completedIds = new Set<string>();
      const liveStore = useRestaurantStore.getState();
      const liveTickets = liveStore.tickets || [];
      const liveTables = liveStore.tables || [];
      for (const job of queue) {
        // Self-healing outbox pre-check: if this KOT ALREADY synced to server (via WS/poll) OR its table was already settled,
        // drop it immediately so "Syncing 1 KOT..." never stays stuck and a paid order is never re-printed!
        if (job?.ticket && !job?.minusTicket) {
          const jTblId = String(job.ticket.tableId || job.ownerKey || '').trim();
          const jPlacedTs = Number(job.ticket.timePlaced || job.createdAt || 0);
          const jRound = Number(job.ticket.roundNumber || 1);
          const jFirstItemKey = Array.isArray(job.ticket.items) && job.ticket.items[0]
            ? String(job.ticket.items[0].id || job.ticket.items[0].name || '')
            : '';
          const jItemCount = Array.isArray(job.ticket.items) ? job.ticket.items.length : 0;
          const alreadySynced = liveTickets.some((tk) => {
            if (!tk) return false;
            const tkAcked = Boolean(tk.isSettled || tk.kotDelivery?.serverAckAt || tk.kotDelivery?.main?.status === 'printed' || tk.kotDelivery?.juice?.status === 'printed');
            if (!tkAcked) return false;
            const tkOwner = String((tk as any).settledTableId || tk.tableId || '');
            const tkPlaced = Number(tk.timePlaced || 0);
            if (
              job.ticket.id &&
              tk.id === job.ticket.id &&
              (!jTblId || tkOwner === jTblId) &&
              (jPlacedTs === 0 || Math.abs(tkPlaced - jPlacedTs) <= 1000)
            ) {
              return true;
            }
            const tkFirstItemKey = Array.isArray(tk.items) && tk.items[0]
              ? String(tk.items[0].id || tk.items[0].name || '')
              : '';
            const sameItemsSig = jItemCount > 0 && Array.isArray(tk.items) && tk.items.length === jItemCount && tkFirstItemKey === jFirstItemKey;
            if (
              jTblId &&
              tkOwner === jTblId &&
              jPlacedTs > 0 &&
              Math.abs(tkPlaced - jPlacedTs) <= 250 &&
              sameItemsSig &&
              Number(tk.roundNumber || 1) === jRound
            ) {
              return true;
            }
            return false;
          });
          const tableAlreadySettled = Boolean(
            jTblId &&
            liveTables.some((tbl) => {
              if (!tbl || tbl.id !== jTblId) return false;
              const tblSettled = Number(tbl.lastSettledAt || 0);
              const tblSettledClientTs = Number(tbl.lastSettledInvoiceClientTs || 0);
              // If the table's latest settled bill was actually paid offline BEFORE this new KOT was punched,
              // this queued KOT belongs to the NEW customer sitting — NEVER drop it on router reconnect!
              if (tblSettledClientTs > 0 && jPlacedTs > 0 && jPlacedTs > tblSettledClientTs + 5000) {
                return false;
              }
              if (job.prevTableSettledAt !== undefined) {
                return tblSettled > Number(job.prevTableSettledAt || 0);
              }
              return jPlacedTs > 0 && tblSettled > jPlacedTs;
            })
          );
          if (alreadySynced || tableAlreadySettled) {
            if (alreadySynced && !tableAlreadySettled && job.pendingTakeaway && job.pendingTakeaway.id) {
              const livePts = Array.isArray(liveStore.pendingTakeaways) ? liveStore.pendingTakeaways : [];
              const liveMatch = livePts.find((p) => p && p.id === job.pendingTakeaway.id);
              const isTerminalLocal = Boolean(liveMatch && (liveMatch.status === 'settled' || liveMatch.status === 'cancelled'));
              if (!isTerminalLocal) {
                postPosAtomicEndpoint('/api/pos/pending-takeaway', {
                  action: 'upsert',
                  entry: {
                    ...job.pendingTakeaway,
                    pendingSeq: Number(job.requestedSeq || job.pendingTakeaway.orderSeq || 0) || undefined,
                  },
                }).catch(() => { });
              }
            }
            if (job.clientRequestId) completedIds.add(job.clientRequestId);
            continue; // Already confirmed on server or settled — cleanly drop from outbox!
          }
        }
        try {
          const nowMs = Date.now();
          const jobRefTs = Number(job.createdAt || job.ticket?.timePlaced || nowMs);
          const payloadJson = JSON.stringify({
            ...job,
            clientNow: nowMs,
            retryAgeMs: Math.max(0, nowMs - jobRefTs),
          });
          // Try primary hub first; if it fails or returns HTML (e.g. old local server lacking /api/pos/send-kot), immediately fall back to Master Hub 192.168.1.10!
          const candidateBases = Array.from(new Set([base, 'http://192.168.1.10:5050'].filter(Boolean)));
          let ackedResp: any = null;
          for (const targetBase of candidateBases) {
            try {
              const ctrl = new AbortController();
              const tmr = setTimeout(() => ctrl.abort(), 8000);
              const res = await fetch(`${targetBase}/api/pos/send-kot`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: payloadJson,
                signal: ctrl.signal,
              });
              clearTimeout(tmr);
              if (res.ok) {
                const parsed = await res.json().catch(() => null);
                if (parsed && parsed.success) {
                  ackedResp = parsed;
                  break;
                }
              } else if (res.status === 409) {
                const errData = await res.json().catch(() => null);
                if (errData && errData.soldOutBlocked) {
                  // Phase 4 #12: Drop sold-out blocked KOT from outbox & alert Cashier!
                  ackedResp = { success: true, expired: true, soldOutBlocked: true };
                  if (job.ticket?.id) {
                    useRestaurantStore.setState((s) => ({
                      tickets: (s.tickets || []).filter((tk) => tk && tk.id !== job.ticket.id),
                    }));
                  }
                  showKdsToast(`🚫 ${errData.error || 'Dish Sold Out — KOT Blocked!'}`);
                  break;
                }
              } else if (res.status === 400) {
                // Permanent client validation error (e.g. empty legacy payload) -> drop so outbox never loops forever!
                ackedResp = { success: true, expired: true };
                break;
              }
            } catch { }
          }
          if (ackedResp && ackedResp.success) {
            const resp = ackedResp;
            if (resp && resp.success) {
              if (job.clientRequestId) completedIds.add(job.clientRequestId);
              if (resp.alreadySettled || resp.expired) {
                continue; // Stale/settled job cleanly dropped by Master — do NOT mutate live store tickets!
              }
              const authSeq = Number(resp.orderSeq || 0);
              const tId = job.ticket?.id || job.minusTicket?.id;
              if (tId) {
                const authTicketId = resp.ticket?.id || tId;
                const mergedAckDelivery = {
                  ...(resp.ticket?.kotDelivery || {}),
                  ...(resp.kotDelivery || {}),
                  serverAckAt: Date.now(),
                };
                setKotSentPopup((prev) => {
                  if (!prev) return prev;
                  if (prev.ticketId !== tId && prev.ticketId !== authTicketId) return prev;
                  return {
                    ...prev,
                    ticketId: authTicketId,
                    kotSeq: authSeq || prev.kotSeq,
                    invoiceLabel: authSeq ? `INV-${authSeq}` : prev.invoiceLabel,
                    serverAcked: true,
                    kotDelivery: {
                      ...(prev.kotDelivery || {}),
                      ...mergedAckDelivery,
                    },
                  };
                });
                if (job.ticket?.id) {
                  useRestaurantStore.setState((s) => {
                    const mapped = (s.tickets || []).map((tk) =>
                      tk && tk.id === tId
                        ? {
                          ...tk,
                          ...(resp.ticket ? resp.ticket : {}),
                          id: authTicketId,
                          unifiedOrderSeq: authSeq || tk.unifiedOrderSeq,
                          kotDelivery: {
                            ...(tk.kotDelivery || {}),
                            ...mergedAckDelivery,
                          },
                        }
                        : tk
                    );
                    const seen = new Set<string>();
                    const deduped = mapped.filter((tk) => {
                      if (!tk || !tk.id || seen.has(tk.id)) return false;
                      seen.add(tk.id);
                      return true;
                    });
                    return {
                      tickets: deduped,
                      ...(resp.table && resp.table.id
                        ? {
                          tables: (s.tables || []).map((tbl) =>
                            tbl && tbl.id === resp.table.id ? { ...tbl, ...resp.table } : tbl
                          ),
                        }
                        : {}),
                      ...(resp.invoiceSequenceState ? { invoiceSequenceState: resp.invoiceSequenceState } : {}),
                    };
                  });
                } else if (resp.table && resp.table.id) {
                  // Pure Cancel/Minus KOT (no new add ticket): immediately apply server's authoritative reconciled table!
                  useRestaurantStore.setState((s) => ({
                    tables: (s.tables || []).map((tbl) =>
                      tbl && tbl.id === resp.table.id ? { ...tbl, ...resp.table } : tbl
                    ),
                    ...(resp.invoiceSequenceState ? { invoiceSequenceState: resp.invoiceSequenceState } : {}),
                  }));
                }
              }
              continue; // Successfully ACKed by Master Server -> remove from outbox!
            }
          }
        } catch { }
      }
      // Preserve any newly-enqueued KOTs added concurrently while this flush was awaiting network I/O
      const latestQueue = readPosKotOutbox();
      const remaining = latestQueue.filter((j) => j && j.clientRequestId && !completedIds.has(j.clientRequestId));
      writePosKotOutbox(remaining);
    } finally {
      isFlushingKotOutboxRef.current = false;
    }
  };

  useEffect(() => {
    return subscribeKotDeliveryUpdate((ticketId, deliveryPatch) => {
      setKotSentPopup((prev) => {
        if (!prev || prev.ticketId !== ticketId) return prev;
        return {
          ...prev,
          serverAcked: true,
          kotDelivery: {
            ...(prev.kotDelivery || {}),
            ...deliveryPatch,
          },
        };
      });
    });
  }, []);

  // Also mirror live ticket kotDelivery updates into the open KOT popup and schedule smooth auto-close once PRINTED
  useEffect(() => {
    if (!kotSentPopup || !isCashierOnlyPrintStatus) return;
    const liveTk = tickets.find((tk) => tk && tk.id === kotSentPopup.ticketId);
    const liveDel = liveTk?.kotDelivery || kotSentPopup.kotDelivery;
    const expected = kotSentPopup.expectedStations.length > 0 ? kotSentPopup.expectedStations : (['main'] as ('main' | 'juice')[]);
    const allPrinted = expected.every((st) => liveDel?.[st]?.status === 'printed');
    if (allPrinted) {
      if (kotSentPopupTimerRef.current) clearTimeout(kotSentPopupTimerRef.current);
      kotSentPopupTimerRef.current = setTimeout(() => {
        setKotSentPopup(null);
        kotSentPopupTimerRef.current = null;
      }, 3200);
    }
  }, [kotSentPopup, tickets, isCashierOnlyPrintStatus]);

  useEffect(() => {
    setPendingOutboxCount(readPosKotOutbox().length);
    flushPosKotOutbox();
    const timer = setInterval(() => {
      flushPosKotOutbox();
    }, 2500);
    const onOnline = () => flushPosKotOutbox();
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }
    return () => {
      clearInterval(timer);
      if (kotSentPopupTimerRef.current) {
        clearTimeout(kotSentPopupTimerRef.current);
        kotSentPopupTimerRef.current = null;
      }
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncCartDeltasToKitchenAndTable = (
    targetId: string,
    targetName: string,
    serverLabel: string,
    unifiedOrderSeq: number,
    cleanOrderTakerName: string
  ) => {
    const { addedKotItems, minusKotItems, hasPriorSentOrder } = buildCartDeltas();
    const isTableTarget = Boolean(targetId && targetId !== 'takeaway' && targetId !== 'delivery' && !targetId.startsWith('TW-') && !targetId.startsWith('ORD-'));
    const canReconcileTickets = Boolean(targetId && targetId !== 'takeaway' && targetId !== 'delivery');
    // Explicit manual Send KOT (F8) MUST ALWAYS dispatch KOT whenever KDS module is enabled
    // (autoSendKdsOnOrder = false must never silently drop manual Send KOT clicks!).
    const canSendKds = systemSettings.enableKdsModule !== false;
    const invoiceNumberLabel = unifiedOrderSeq > 0 ? `INV-${unifiedOrderSeq}` : undefined;

    let cancelTicketPayload: any = null;
    if (minusKotItems.length > 0) {
      if (canReconcileTickets) {
        reconcileTableCartItems(
          targetId,
          cart,
          subTotal,
          minusKotItems.map((m) => ({ id: m.item.id, name: m.item.name, qty: m.qty })),
          { skipSync: true }
        );
      }
      if (canSendKds) {
        const nowC = new Date();
        const cYmd = `${nowC.getFullYear()}${String(nowC.getMonth() + 1).padStart(2, '0')}${String(nowC.getDate()).padStart(2, '0')}`;
        cancelTicketPayload = {
          id: `CANCEL-${cYmd}-${unifiedOrderSeq || Math.floor(Math.random() * 9000) + 1000}-${Math.random().toString(36).slice(2, 6)}`,
          tableId: targetId,
          tableName: targetName,
          server: serverLabel,
          orderTakenBy: cleanOrderTakerName,
          invoiceNumber: invoiceNumberLabel,
          timePlaced: Date.now(),
          status: 'pending',
          isMinusKot: true,
          kotType: 'MINUS',
          unifiedOrderSeq,
          notes: orderNotes.trim() ? `CANCEL / MINUS • ${orderNotes.trim()}` : 'ITEM CANCELLED FROM RUNNING ORDER',
          items: minusKotItems.map((m) => ({
            id: m.item.id,
            name: m.item.name,
            price: m.item.price,
            qty: m.qty,
            notes: m.notes,
            station: m.item.station || 'main',
            completed: false,
            itemStatus: 'pending',
          })),
        };
      }
    }

    let createdTicket: typeof tickets[0] | undefined;
    if (addedKotItems.length > 0 && canSendKds) {
      placeOrder(
        targetId,
        serverLabel,
        addedKotItems,
        hasPriorSentOrder,
        undefined,
        orderNotes.trim() || undefined,
        targetName,
        {
          unifiedOrderSeq,
          orderTakenBy: cleanOrderTakerName,
          invoiceNumber: invoiceNumberLabel,
          exactTableOrders: isTableTarget ? cart : undefined,
          exactTableSubTotal: isTableTarget ? subTotal : undefined,
          skipSync: true,
        }
      );
      const latestTicket = useRestaurantStore.getState().tickets?.[0];
      if (latestTicket) {
        createdTicket = latestTicket;
      }
    }

    return {
      addedKotItems,
      minusKotItems,
      hasPriorSentOrder,
      createdTicketId: createdTicket?.id,
      createdTicket,
      cancelTicketPayload,
    };
  };

  const resolveTakeawayGuestName = () =>
    (takeawayCustomerName.trim() || selectedCustomerObj?.name?.trim() || '');

  const requireTakeawayGuestName = (actionLabel: string): string | null => {
    if (orderType !== 'takeaway') return '';
    const name = resolveTakeawayGuestName();
    if (name) {
      setTakeawayNameError(false);
      return name;
    }
    setTakeawayNameError(true);
    setMobileTab('cart');
    setTimeout(() => {
      try { takeawayNameInputRef.current?.focus?.(); } catch { }
    }, 100);
    showKdsToast(`Takeaway ${actionLabel} ke liye Customer ka Naam likhna zaroori hai!`);
    return null;
  };

  const handleStartNewTakeaway = () => {
    setOrderType('takeaway');
    setSelectedTableId('');
    setSelectedCustomerId('');
    setActiveTakeawayPendingId(null);
    setActiveDeliverySessionId(null);
    setTakeawayCustomerName('');
    setTakeawayNameError(false);
    setCart([]);
    setLoadedCart([]);
    setOrderNotes('');
    setSelectedEventCampaign(null);
    setDiscountAmount('0');
    setCustomDiscountInput('0');
    setExtraChargeAmount('0');
    setExtraChargeReason('');
    setExtraChargeExpanded(false);
    setRoundOffAmount(0);
    setRoundOffExpanded(false);
    setLoadedTicketId(null);
    setTakeawayPendingModalVisible(false);
    setMobileTab('menu');
  };

  const handleLoadPendingTakeaway = (tw: PendingTakeawayOrder, autoOpenCheckout = false) => {
    if (autoOpenCheckout && !requirePosPerm('posCanSettleBill', 'settle bills and collect payment')) return;
    setOrderType('takeaway');
    setSelectedTableId('');
    setActiveTakeawayPendingId(tw.id);
    setTakeawayCustomerName(tw.customerName || '');
    setTakeawayNameError(false);
    setSelectedCustomerId(tw.customerId || '');
    const cleanTwServer = tw.server
      ? String(tw.server).replace(/\s*\((order taker|waiter|cashier|admin|manager|floor manager|pos|staff)\)\s*$/i, '').trim()
      : '';
    setSelectedServer(cleanTwServer);
    const itemsCopy = (tw.items || []).map((i) => ({ ...i }));
    setCart(itemsCopy);
    setLoadedCart(tw.hasKotSent ? JSON.parse(JSON.stringify(itemsCopy)) : []);
    setSelectedEventCampaign(null);
    setDiscountAmount(String(tw.discount || 0));
    setCustomDiscountInput(String(tw.discount || 0));
    setExtraChargeAmount(String(tw.extraCharge || 0));
    setExtraChargeReason(tw.extraChargeReason || '');
    setExtraChargeExpanded(false);
    setRoundOffAmount(0);
    setRoundOffExpanded(false);
    setOrderNotes(tw.notes || '');
    setLoadedTicketId(tw.ticketIds?.[0] || null);
    setTakeawayPendingModalVisible(false);
    setPendingOrdersModalVisible(false);

    if (autoOpenCheckout) {
      const isPendingTakeawayBill = tw.status === 'billed' || tw.isBillPrinted === true;
      if (!tw.hasKotSent && !isPendingTakeawayBill && systemSettings.enableKdsModule !== false) {
        setMobileTab('cart');
        setKotBlockedModal({
          actionLabel: 'Pay & Generate Bill',
          unsentCount: itemsCopy.reduce((sum, x) => sum + (x.qty || 1), 0),
          isAddOn: false,
        });
      } else {
        setTimeout(() => {
          setPayments([{ type: 'cash', amount: Math.round(tw.total || 0) }]);
          setActivePaymentIndex(0);
          setCheckoutModalVisible(true);
        }, 120);
      }
    } else {
      setMobileTab('cart');
    }
  };

  const handleReprintPendingTakeawayBill = (tw: PendingTakeawayOrder) => {
    if (!requirePosPerm('posCanPrintUnpaidBill', 'print pending takeaway bills')) return;
    const pendingSeq = useRestaurantStore.getState().allocateNextInvoiceSeq({
      tableId: tw.id,
      isPendingBill: true,
    });
    const billId = tw.pendingBillId || pendingSeq.dailyInvoiceNumber;
    const twLinkedTickets = tickets.filter(
      (tk) => tk && !tk.isSettled && (tk.tableId === tw.id || (tw.ticketIds || []).includes(tk.id))
    );
    const twKotNumbers = extractKotNumbersFromTickets(twLinkedTickets);
    const resolvedTwKotNumbers =
      twKotNumbers.length > 0 ? twKotNumbers : [`#${tw.orderSeq || pendingSeq.seq}`];
    const unpaidInvoice: Invoice = {
      id: billId,
      invoiceSeq: tw.orderSeq || pendingSeq.seq,
      dailyInvoiceNumber: billId,
      kotNumbers: resolvedTwKotNumbers,
      orderType: 'takeaway',
      tableName: `Takeaway • ${tw.customerName}`,
      customer: {
        id: tw.customerId || tw.id,
        name: tw.customerName,
        phone: tw.customerPhone || '',
        totalOrders: 0,
        totalSpent: 0,
      },
      server: tw.server || formatStaffWithExactRole(user?.name, 'Cashier'),
      orderTakenBy: tw.server || formatStaffWithExactRole(user?.name, 'Cashier'),
      cashier: formatStaffWithExactRole(user?.name, 'Cashier'),
      timePlaced: tw.createdAt || Date.now(),
      timeSettled: Date.now(),
      items: tw.items || [],
      subTotal: tw.subTotal || 0,
      discount: tw.discount || 0,
      extraCharge: (tw.extraCharge || 0) > 0 ? tw.extraCharge : undefined,
      extraChargeReason: (tw.extraCharge || 0) > 0 ? tw.extraChargeReason : undefined,
      tax: tw.tax || 0,
      serviceCharge: (tw.serviceCharge || 0) > 0 ? tw.serviceCharge : undefined,
      total: tw.total || 0,
      payments: [],
      status: 'unpaid',
      isUnpaidBill: true,
      notes: tw.notes || undefined,
    };
    const updatedRec: PendingTakeawayOrder = {
      ...tw,
      status: 'billed',
      isBillPrinted: true,
      pendingBillId: billId,
      updatedAt: Date.now(),
    };
    upsertPendingTakeaway(updatedRec);
    postPosAtomicEndpoint('/api/pos/pending-takeaway', {
      action: 'upsert',
      entry: { ...updatedRec, pendingSeq: pendingSeq.seq },
    }).catch(() => { });
    broadcastImmediately();
    printInvoiceReceipt(unpaidInvoice);
    showKdsToast(`Takeaway Pending Bill (${billId}) printed for ${tw.customerName}`);
  };

  const handleCancelPendingTakeaway = (tw: PendingTakeawayOrder) => {
    if (!requirePosPerm('posCanDismissTicket', 'cancel pending takeaway orders')) return;
    const confirmMsg = `Cancel pending takeaway order for "${tw.customerName}" (Rs. ${Math.round(tw.total || 0).toLocaleString()})?`;
    const executeCancel = () => {
      cancelPendingTakeaway(tw.id);
      postPosAtomicEndpoint('/api/pos/pending-takeaway', {
        action: 'cancel',
        id: tw.id,
      }).catch(() => { });
      broadcastImmediately();
      if (activeTakeawayPendingId === tw.id) {
        setActiveTakeawayPendingId(null);
        setTakeawayCustomerName('');
        setCart([]);
        setLoadedCart([]);
        setOrderNotes('');
        setDiscountAmount('0');
        setExtraChargeAmount('0');
        setExtraChargeReason('');
      }
      showKdsToast(`Cancelled Takeaway Pending for ${tw.customerName}`);
    };
    if (isCancellationPasswordRequired(systemSettings)) {
      requestCancellationAuth(
        {
          title: 'Authorize Takeaway Cancellation',
          actionSummary: confirmMsg,
          confirmLabel: 'Verify & Cancel Takeaway',
        },
        executeCancel
      );
      return;
    }
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) executeCancel();
    } else {
      Alert.alert('Cancel Takeaway Pending', confirmMsg, [
        { text: 'Keep Order', style: 'cancel' },
        { text: 'Yes, Cancel', style: 'destructive', onPress: executeCancel },
      ]);
    }
  };

  const sendToKitchen = async () => {
    if (!requirePosPerm('posCanSendKot', 'dispatch KOT tickets to Kitchen')) return;
    if (cart.length === 0 && loadedCart.length === 0) return;
    if (isSendingKotRef.current) return; // Prevent rapid double-tap duplicate KOTs
    if (orderType === 'dine-in' && systemSettings.posRequireTableForDineIn !== false && !selectedTableId) {
      setTableModalVisible(true);
      return;
    }

    let takeawayName = '';
    let takeawayId = activeTakeawayPendingId;
    if (orderType === 'takeaway') {
      const validated = requireTakeawayGuestName('KOT');
      if (!validated) return;
      takeawayName = validated;
      if (!takeawayId) {
        takeawayId = `TW-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setActiveTakeawayPendingId(takeawayId);
      }
    }

    let deliveryOwnerKey = activeDeliverySessionId;
    if (orderType !== 'dine-in' && orderType !== 'takeaway' && !deliveryOwnerKey) {
      deliveryOwnerKey = `ORD-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setActiveDeliverySessionId(deliveryOwnerKey);
    }

    const ownerKey =
      orderType === 'dine-in'
        ? selectedTableId
        : orderType === 'takeaway' && takeawayId
          ? takeawayId
          : (deliveryOwnerKey || '');

    const tId = orderType === 'dine-in' ? selectedTableId : (orderType === 'takeaway' && takeawayId ? takeawayId : (deliveryOwnerKey || orderType));
    const targetTable = selectedTableId ? tables.find((t) => t.id === selectedTableId) : null;
    const targetTableName = targetTable
      ? targetTable.name
      : orderType === 'takeaway' && takeawayName
        ? `Takeaway • ${takeawayName}`
        : selectedCustomerObj?.name
          ? `${orderType === 'delivery' ? 'Delivery' : 'Takeaway'} • ${selectedCustomerObj.name}`
          : orderType === 'delivery'
            ? 'Delivery'
            : 'Takeaway';

    const { addedKotItems, minusKotItems, hasPriorSentOrder } = buildCartDeltas();

    if (addedKotItems.length === 0 && minusKotItems.length === 0) {
      showKdsToast('All items in cart are already sent to Kitchen & Juice Bar (no new Add-On or Cancel items).');
      return;
    }

    // Phase 4 #12: Real-Time Out-of-Stock ("Sold Out") Race Check on newly added KOT items (never blocks cancel-only KOT!)
    if (addedKotItems.length > 0) {
      const liveSoldOut = new Set(
        (useOpsStore.getState().unavailableItemIds || []).map((x) => String(x || '').trim().toLowerCase())
      );
      const blockedDishes: string[] = [];
      for (const k of addedKotItems) {
        const idLow = String(k.item?.id || '').trim().toLowerCase();
        const baseId = idLow.replace(/::p\d+(\.\d+)?$/i, '').split('::')[0];
        const baseNoVar = baseId.replace(/-[^-]+$/, '');
        const menuRec = (menuItems || []).find((m) => {
          if (!m) return false;
          const mId = String(m.id || '').trim().toLowerCase();
          return mId === idLow || mId === baseId || mId === baseNoVar;
        });
        if (
          liveSoldOut.has(idLow) ||
          liveSoldOut.has(baseId) ||
          liveSoldOut.has(baseNoVar) ||
          menuRec?.available === false
        ) {
          blockedDishes.push(k.item?.name || k.item?.id || 'Item');
        }
      }
      if (blockedDishes.length > 0) {
        const uniq = Array.from(new Set(blockedDishes));
        const msg = `🚫 SOLD OUT! Kitchen ne yeh item(s) Out of Stock mark kar diye hain:\n\n• ${uniq.join('\n• ')}\n\nCart se hata kar dobara Send KOT karein.`;
        if (Platform.OS === 'web') window.alert(msg);
        else Alert.alert('Sold Out — KOT Blocked', msg);
        return;
      }
    }

    isSendingKotRef.current = true;
    setTimeout(() => {
      isSendingKotRef.current = false;
    }, 800);

    // Unified Atomic Order / Invoice / KOT Sequence (fast ~3ms LAN call prevents dual-cashier collision; instant offline fallback)
    const serverAuthSeq = await requestServerUnifiedOrderSeq(ownerKey || undefined);
    const allocatedKotSeq = useRestaurantStore.getState().allocateNextInvoiceSeq({
      tableId: ownerKey || undefined,
      isKot: true,
      preferredSeq: serverAuthSeq,
    });
    const unifiedSeq = serverAuthSeq || allocatedKotSeq.seq;

    const cleanOrderTakerName = selectedServer
      ? formatStaffWithExactRole(selectedServer, 'Order Taker')
      : formatStaffWithExactRole(user?.name, 'Cashier');
    const serverLabel = cleanOrderTakerName;

    const changedItems = [...addedKotItems, ...minusKotItems];
    const hasMain = changedItems.some((k) => (k.item.station || 'main') === 'main');
    const hasJuice = changedItems.some((k) => (k.item.station || 'main') === 'juice');
    const stationSummary = hasMain && hasJuice ? 'Kitchen + Juice KDS' : hasJuice ? 'Juice Bar KDS' : 'Kitchen KDS';
    const sentPrepEst = estimateOrderPrepTime(
      changedItems.map((k) => ({ id: k.item.id, name: k.item.name, qty: k.qty, prepTimeMin: k.item.prepTimeMin, category: k.item.category })),
      menuItems
    );

    const { createdTicketId, createdTicket, cancelTicketPayload } = syncCartDeltasToKitchenAndTable(
      tId,
      targetTableName,
      serverLabel,
      unifiedSeq,
      cleanOrderTakerName
    );

    // STRICT RULE: Never auto-print an Unpaid Customer Bill when clicking "Send KOT (F8)".
    // Unpaid / Pending Bills ONLY print when the Cashier explicitly clicks "Pending / Temp Bill".
    let pendingRecord: PendingTakeawayOrder | undefined;
    if (orderType === 'takeaway' && takeawayId && takeawayName) {
      if (cart.length === 0 && minusKotItems.length > 0) {
        cancelPendingTakeaway(takeawayId);
        postPosAtomicEndpoint('/api/pos/pending-takeaway', { action: 'cancel', id: takeawayId }).catch(() => { });
      } else {
        const existingTw = pendingTakeaways.find((p) => p && p.id === takeawayId);
        const nextTicketIds = Array.from(
          new Set([...(existingTw?.ticketIds || []), ...(createdTicketId ? [createdTicketId] : [])])
        );
        pendingRecord = {
          id: takeawayId,
          orderSeq: unifiedSeq,
          customerName: takeawayName,
          customerPhone: selectedCustomerObj?.phone || existingTw?.customerPhone,
          customerId: selectedCustomerObj?.id || existingTw?.customerId,
          items: cart.map((i) => ({ ...i })),
          subTotal,
          discount: discountVal,
          extraCharge: extraChargeVal > 0 ? extraChargeVal : undefined,
          extraChargeReason: extraChargeVal > 0 ? (extraChargeReason.trim() || 'Extra Portion / Manual Charge') : undefined,
          tax,
          serviceCharge: serviceCharge > 0 ? serviceCharge : undefined,
          total,
          notes: orderNotes.trim() || undefined,
          server: cleanOrderTakerName,
          cashier: formatStaffWithExactRole(user?.name, 'Cashier'),
          status: existingTw?.isBillPrinted ? 'billed' : 'kot_pending',
          hasKotSent: true,
          isBillPrinted: Boolean(existingTw?.isBillPrinted),
          pendingBillId: existingTw?.pendingBillId || `INV-${unifiedSeq}`,
          ticketIds: nextTicketIds,
          createdAt: existingTw?.createdAt || Date.now(),
          updatedAt: Date.now(),
        };
        upsertPendingTakeaway(pendingRecord, { skipSync: true });
        // Always persist Takeaway Pending directly via atomic endpoint in parallel with /api/pos/send-kot
        // so a fast LAN-peer/state sync arriving before send-kot can NEVER drop the Takeaway Pending entry!
        postPosAtomicEndpoint('/api/pos/pending-takeaway', {
          action: 'upsert',
          entry: { ...pendingRecord, pendingSeq: unifiedSeq },
        }).catch(() => { });
      }
    }

    // Queue atomic idempotent KOT dispatch in non-blocking durable outbox (zero UI freeze, guaranteed single delivery!)
    // Guard: NEVER enqueue an empty job if neither createdTicket nor cancelTicketPayload exists!
    let enqueuedOutboxReqId = '';
    if (createdTicket || cancelTicketPayload) {
      const prevTableSettledAt =
        orderType === 'dine-in' && selectedTableId
          ? Number((useRestaurantStore.getState().tables || []).find((t) => t && t.id === selectedTableId)?.lastSettledAt || 0)
          : 0;
      const outboxJob = {
        clientRequestId: `kotreq_${createdTicketId || cancelTicketPayload?.id || Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        ownerKey,
        requestedSeq: unifiedSeq,
        tableId: orderType === 'dine-in' ? selectedTableId : undefined,
        prevTableSettledAt,
        cartOrders: cart.map((i) => ({ ...i })),
        subTotal,
        ticket: createdTicket || null,
        minusTicket: cancelTicketPayload || null,
        pendingTakeaway: pendingRecord || null,
        createdAt: Date.now(),
      };
      enqueuedOutboxReqId = outboxJob.clientRequestId;
      const currentOutbox = readPosKotOutbox();
      writePosKotOutbox([...currentOutbox, outboxJob]);
      flushPosKotOutbox();
      // Safety-net WS/HTTP broadcast 6.5s later ONLY if lightweight 2KB /api/pos/send-kot didn't ACK yet (never clogs weak Wi-Fi during fast KOT send!)
      setTimeout(() => {
        try {
          const stillPending = readPosKotOutbox().some((j) => j && j.clientRequestId === outboxJob.clientRequestId);
          if (stillPending) {
            broadcastImmediately();
          }
        } catch { }
      }, 6500);
    }

    // Sync loadedCart baseline immediately without wiping cart (so customer bill/collection remains intact)
    setLoadedCart(JSON.parse(JSON.stringify(cart)));

    // State 1 Auto-Print: Wait for /api/pos/send-kot ACK (~15-40ms on LAN) BEFORE opening blocking window.print() dialog
    // so Edge's modal print dialog NEVER freezes or aborts the server cancellation request (prevents cancelled item resurrection)!
    if (cancelTicketPayload && Array.isArray(cancelTicketPayload.items) && cancelTicketPayload.items.length > 0) {
      const cancelItemsList = cancelTicketPayload.items.map((it: any) => ({
        name: String(it.name || ''),
        qty: Math.max(1, Number(it.qty || 1)),
        price: Number(it.price || 0),
        notes: it.notes,
      }));
      const cancelSlipPayload = {
        kind: 'ITEM_CANCELLED' as const,
        refNo: unifiedSeq > 0 ? `KOT #${unifiedSeq} (INV-${unifiedSeq})` : String(cancelTicketPayload.id || 'CANCEL-KOT'),
        tableName: targetTableName,
        floor: selectedTableObj?.floor,
        orderTakenBy: cleanOrderTakerName,
        cancelledBy: user?.name || 'Cashier',
        cancelledByRole: user?.customRoleId === 'role-cashier' ? 'Cashier' : (user?.role || 'Cashier'),
        reason: orderNotes.trim() || 'Punched item(s) cancelled from running order',
        items: cancelItemsList,
        totalAmount: cancelItemsList.reduce((s: number, it: any) => s + Math.round(it.price * it.qty), 0),
      };
      (async () => {
        if (enqueuedOutboxReqId) {
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline) {
            const stillQueued = readPosKotOutbox().some((j) => j && j.clientRequestId === enqueuedOutboxReqId);
            if (!stillQueued) break;
            if (!isFlushingKotOutboxRef.current) {
              flushPosKotOutbox();
            }
            await new Promise((r) => setTimeout(r, 40));
          }
        }
        printCashierCancellationSlip(cancelSlipPayload);
      })().catch(() => {
        printCashierCancellationSlip(cancelSlipPayload);
      });
    }

    const deltaSummaryParts = [];
    if (addedKotItems.length > 0) {
      deltaSummaryParts.push(`${hasPriorSentOrder ? 'ADD-ON ' : ''}+${addedKotItems.reduce((s, i) => s + i.qty, 0)}`);
    }
    if (minusKotItems.length > 0) {
      deltaSummaryParts.push(`CANCEL -${minusKotItems.reduce((s, i) => s + i.qty, 0)}`);
    }
    const toastSummary =
      orderType === 'takeaway' && takeawayName
        ? `KOT #${unifiedSeq} (INV-${unifiedSeq}) sent to ${stationSummary} for "${takeawayName}"`
        : minusKotItems.length > 0 || hasPriorSentOrder
          ? `KOT #${unifiedSeq} (${deltaSummaryParts.join(' / ')}) sent to ${stationSummary} (${targetTableName})`
          : `KOT #${unifiedSeq} (INV-${unifiedSeq}) sent to ${stationSummary} (${targetTableName}) • ⏱️ ~${sentPrepEst.totalPrepMins}m`;
    showKdsToast(toastSummary);
    if (kotSentPopupTimerRef.current) {
      clearTimeout(kotSentPopupTimerRef.current);
    }
    const expectedStationsList: ('main' | 'juice')[] = [];
    if (hasMain) expectedStationsList.push('main');
    if (hasJuice) expectedStationsList.push('juice');
    const sentItemsList = [
      ...addedKotItems.map((k) => ({
        name: k.item.name,
        qty: k.qty,
        station: (k.item.station === 'juice' ? 'juice' : 'main') as 'main' | 'juice',
        isCancel: false,
      })),
      ...minusKotItems.map((k) => ({
        name: k.item.name,
        qty: k.qty,
        station: (k.item.station === 'juice' ? 'juice' : 'main') as 'main' | 'juice',
        isCancel: true,
      })),
    ];
    setKotSentPopup({
      ticketId: createdTicketId || cancelTicketPayload?.id || '',
      kotSeq: unifiedSeq,
      invoiceLabel: `INV-${unifiedSeq}`,
      targetLabel: orderType === 'takeaway' && takeawayName ? `Takeaway • ${takeawayName}` : targetTableName,
      stationSummary,
      itemSummary: deltaSummaryParts.length > 0 ? `${deltaSummaryParts.join(' / ')} item(s)` : `${changedItems.reduce((s, i) => s + i.qty, 0)} item(s)`,
      sentItemsList,
      expectedStations: expectedStationsList.length > 0 ? expectedStationsList : ['main'],
      serverAcked: false,
      kotDelivery: undefined,
      prepMins: sentPrepEst.totalPrepMins,
      isAddOn: Boolean(hasPriorSentOrder && addedKotItems.length > 0),
      isCancelOnly: addedKotItems.length === 0 && minusKotItems.length > 0,
      sentAt: Date.now(),
    });
    // Cashiers keep the popup open briefly while live PRINTED ✓ ACK arrives (auto-closes 3.2s after PRINTED, max 9s fallback).
    // Non-cashier roles close after 2.4s without printer status.
    kotSentPopupTimerRef.current = setTimeout(() => {
      setKotSentPopup(null);
      kotSentPopupTimerRef.current = null;
    }, isCashierOnlyPrintStatus ? 9000 : 2400);
  };

  const ensureKotSentBeforeBilling = (actionLabel: string): boolean => {
    if (systemSettings.enableKdsModule === false) {
      return true;
    }
    if (cart.length === 0) return true;
    // If a Pending / Temporary Bill was already printed/saved (or order was restored onto a table without KOT),
    // allow settling it cleanly WITHOUT forcing a duplicate KOT!
    if (orderType === 'dine-in' && selectedTableId) {
      const tbl = tables.find((t) => t && t.id === selectedTableId);
      if (tbl && (tbl.status === 'billed' || (tbl.status === 'occupied' && Array.isArray(tbl.orders) && tbl.orders.length > 0 && computeTableBaseline(selectedTableId).tableTickets.length === 0))) {
        return true;
      }
    } else if (orderType === 'takeaway' && activeTakeawayPendingId) {
      const existingTw = activePendingTakeaways.find((p) => p && p.id === activeTakeawayPendingId);
      if (existingTw && (existingTw.status === 'billed' || existingTw.isBillPrinted)) {
        return true;
      }
    }
    const { addedKotItems, hasPriorSentOrder } = buildCartDeltas();
    if (!hasPriorSentOrder || addedKotItems.length > 0) {
      const unsentQty = addedKotItems.reduce((sum, x) => sum + (x.qty || 1), 0);
      setKotBlockedModal({
        actionLabel,
        unsentCount: unsentQty > 0 ? unsentQty : cart.reduce((sum, x) => sum + (x.qty || 1), 0),
        isAddOn: Boolean(hasPriorSentOrder && addedKotItems.length > 0),
      });
      return false;
    }
    return true;
  };

  const openCheckout = () => {
    if (!requirePosPerm('posCanSettleBill', 'settle bills and collect payment')) return;
    if (cart.length === 0) return;
    if (systemSettings.requireActiveShiftForPos && !activeShift) {
      setShiftStartModalVisible(true);
      return;
    }
    if (orderType === 'dine-in' && systemSettings.posRequireTableForDineIn !== false && !selectedTableId) {
      setTableModalVisible(true);
      return;
    }
    if (
      orderType === 'delivery' &&
      systemSettings.posRequireCustomerForDelivery !== false &&
      (!selectedCustomerObj || !selectedCustomerObj.phone)
    ) {
      setCustomerModalVisible(true);
      return;
    }
    if (!ensureKotSentBeforeBilling('Pay & Generate Bill')) return;
    setPayments([{ type: 'cash', amount: Math.round(total) }]);
    setActivePaymentIndex(0);
    setSelectedStaffKhataId('');
    setStaffKhataNote('');
    setStaffKhataSearch('');
      setSelectedSupplierKhataId('');
      setSupplierKhataNote('');
      setSupplierKhataSearch('');
      setSelectedCustomerKhataId('');
      setCustomerKhataNote('');
      setCustomerKhataSearch('');
      setQuickAddCustOpen(false);
    setCheckoutModalVisible(true);
  };

  const handleCreateBillFromTicket = (ticket: typeof tickets[0], autoOpenCheckout = true) => {
    if (autoOpenCheckout && !requirePosPerm('posCanSettleBill', 'settle bills and collect payment')) return;

    const matchedPendingTw = activePendingTakeaways.find(
      (tw) => tw.id === ticket.tableId || (Array.isArray(tw.ticketIds) && tw.ticketIds.includes(ticket.id))
    );
    if (matchedPendingTw) {
      handleLoadPendingTakeaway(matchedPendingTw, autoOpenCheckout);
      return;
    }

    setLoadedTicketId(ticket.id);

    const isTable = ticket.tableId && ticket.tableId !== 'takeaway' && ticket.tableId !== 'delivery' && !ticket.tableId.startsWith('TW-');
    const targetTable = isTable
      ? tables.find(
        (t) =>
          t.id === ticket.tableId ||
          (ticket.tableName && t.name.trim().toLowerCase() === ticket.tableName.trim().toLowerCase())
      )
      : null;

    if (targetTable) {
      handleTableSelect(targetTable.id);
    } else {
      const isDelivery = ticket.tableId?.toLowerCase() === 'delivery';
      setOrderType(isDelivery ? 'delivery' : 'takeaway');
      setSelectedTableId('');
      setSelectedServer(ticket.server || '');
      const itemsCopy = ticket.items.map((i) => ({ ...i }));
      setCart(itemsCopy);
      setLoadedCart(JSON.parse(JSON.stringify(itemsCopy)));
      setSelectedEventCampaign(null);
      setDiscountAmount('0');
      setCustomDiscountInput('0');
      setExtraChargeAmount('0');
      setExtraChargeReason('');
      setExtraChargeExpanded(false);
      setRoundOffAmount(0);
      setRoundOffExpanded(false);
    }

    if (ticket.notes) {
      setOrderNotes(ticket.notes);
    }
    setPendingOrdersModalVisible(false);

    if (autoOpenCheckout) {
      setTimeout(() => {
        const ticketSub = ticket.items.reduce((s, it) => s + it.price * it.qty, 0);
        const ticketExtra = targetTable ? Math.max(0, Number(targetTable.extraCharge || 0)) : 0;
        const ticketTax = ticketSub * effectiveTaxRate;
        const ticketService =
          Boolean(targetTable) && systemSettings.serviceChargeEnabled
            ? Math.round(ticketSub * ((systemSettings.serviceChargePercent || 0) / 100))
            : 0;
        const rawTicketTotal = ticketSub + ticketExtra + ticketTax + ticketService;
        const ticketTotal = systemSettings.roundTotals ? Math.round(rawTicketTotal) : rawTicketTotal;
        setPayments([{ type: 'cash', amount: ticketTotal }]);
        setCheckoutModalVisible(true);
      }, 120);
    } else {
      setMobileTab('cart');
    }
  };

  const handleFinalizeOrder = () => {
    if (!requirePosPerm('posCanSettleBill', 'settle bills and collect payment')) return;
    const totalCollected = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const remainingToCollect = checkoutPayableTotal - totalCollected;

    if (remainingToCollect > 0.01) {
      const msg = `Please collect full payment. Remaining due: Rs. ${remainingToCollect.toFixed(0)}`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Incomplete Payment', msg);
      return;
    }

    const hasStaffKhataPayment =
      payments.some((p) => p.type === 'staff_khata' && (Number(p.amount) || 0) > 0) ||
      (isStaffKhataCheckout && total <= 0);
    const chosenKhataStaff = hasStaffKhataPayment
      ? activeStaffForKhata.find((s) => s && s.id === selectedStaffKhataId)
      : undefined;
    if (hasStaffKhataPayment && !chosenKhataStaff) {
      const msg = 'Please select a Hotel Staff Member before saving a Staff Khata bill.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Select Staff Member', msg);
      return;
    }

    const hasSupplierKhataPayment =
      payments.some((p) => p.type === 'supplier_khata' && (Number(p.amount) || 0) > 0) ||
      (isSupplierKhataCheckout && total <= 0);
    const chosenKhataSupplier = hasSupplierKhataPayment
      ? (suppliers || []).find((s) => s && s.id === selectedSupplierKhataId)
      : undefined;
    if (hasSupplierKhataPayment && !chosenKhataSupplier) {
      const msg = 'Please select a Supplier before settling a Supplier Khata (Contra) bill.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Select Supplier', msg);
      return;
    }

    const hasCustomerKhataPayment =
      payments.some((p) => p.type === 'customer_khata' && (Number(p.amount) || 0) > 0) ||
      (isCustomerKhataCheckout && total <= 0);
    const chosenKhataCustomer = hasCustomerKhataPayment
      ? (customers || []).find((c) => c && c.id === selectedCustomerKhataId)
      : undefined;
    if (hasCustomerKhataPayment && !chosenKhataCustomer) {
      const msg = 'Please select or quick-add a Customer before settling a Customer Khata bill.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Select Customer', msg);
      return;
    }

    const targetTableId = selectedTableId;
    const targetTableName = selectedTableObj?.name || `Table ${targetTableId}`;
    const wasDineIn = orderType === 'dine-in' && targetTableId;

    // Phase 1 #4: Waiter Cash Collection Handover Guard (never silently wipe waiter-collected cash!)
    const activeWpc = wasDineIn && selectedTableObj?.waiterPaymentCollection?.status === 'pending_cashier'
      ? selectedTableObj.waiterPaymentCollection
      : null;
    if (activeWpc && Platform.OS === 'web') {
      const okHandover = window.confirm(
        `⚠️ WAITER CASH HANDOVER ALERT!\n\nOrder Taker "${activeWpc.collectedByWaiter}" ne pehle hi ${targetTableName} se Rs. ${Math.round(activeWpc.totalAmount || 0).toLocaleString()} (${String(activeWpc.paymentMethod || 'cash').toUpperCase()}) collect kar liye hain.\n\nKya aap ne "${activeWpc.collectedByWaiter}" se yeh cash physically receive kar li hai? (OK dabane par handover record ho kar bill settle hoga)`
      );
      if (!okHandover) return;
    }

    // Phase 1 #2: Post-Temp-Bill Drop, Heavy Manual Discount & Negative Round-Off Fraud Guard
    const printedTempTotal = wasDineIn
      ? Math.max(resolveCurrentSittingTempBillTotal(selectedTableObj), selectedTableObj?.status === 'billed' ? Number(selectedTableObj?.billTotal || 0) : 0)
      : (orderType === 'takeaway' && activeTakeawayPendingId
          ? Number(pendingTakeaways.find((p) => p && p.id === activeTakeawayPendingId && p.isBillPrinted)?.total || 0)
          : 0);
    const fraudCheck = evaluateBillFraudTriggers({
      subTotal,
      total,
      discountVal,
      roundOffAmount,
      hasReferencePayment: false,
      hasStaffKhataPayment,
      tempBillPrintedTotal: printedTempTotal,
      isSplitBill: false,
      settings: systemSettings,
    });

    const executeFinalizeOrder = (fraudAuthBy?: string, overridePendingTwId?: string | null) => {
      const fallbackRoleLabel =
        user?.customRoleId === 'role-cashier'
          ? 'Cashier'
          : role === 'admin'
            ? 'Admin'
            : role === 'floor_manager'
              ? 'Floor Manager'
              : 'Cashier';
      const currentUserName = user?.name
        ? formatStaffWithExactRole(user.name, fallbackRoleLabel)
        : 'POS Cashier';
      const orderCreator = selectedServer
        ? formatStaffWithExactRole(selectedServer, 'Order Taker')
        : currentUserName;
      const cashierName = currentUserName;
      const changeDueAmount = Math.max(0, totalCollected - checkoutPayableTotal);

      const invoicePayments = normalizeInvoicePaymentsToTotal(payments, checkoutPayableTotal);

      const settledPendingTwId =
        orderType === 'takeaway'
          ? (overridePendingTwId !== undefined ? overridePendingTwId : activeTakeawayPendingId)
          : null;
      const settledPendingTwObj = settledPendingTwId
        ? pendingTakeaways.find((p) => p && p.id === settledPendingTwId)
        : undefined;

      const rawTwGuestName = orderType === 'takeaway' ? resolveTakeawayGuestName() : '';
      const twGuestName =
        rawTwGuestName ||
        (orderType === 'takeaway' && settledPendingTwObj?.customerName ? settledPendingTwObj.customerName.trim() : '');
      const resolvedInvoiceCustomer =
        selectedCustomerObj ||
        (twGuestName || settledPendingTwId
          ? {
            id: settledPendingTwId || `tw-guest-${Date.now()}`,
            name: twGuestName || settledPendingTwObj?.customerName || 'Takeaway Guest',
            phone: settledPendingTwObj?.customerPhone || '',
            totalOrders: 0,
            totalSpent: 0,
          }
          : undefined);
      const resolvedInvoiceTableName =
        selectedTableObj?.name || (orderType === 'takeaway' && twGuestName ? `Takeaway • ${twGuestName}` : undefined);

      const linkedTicketsForInvoice: typeof tickets = [];
      if (targetTableId) {
        linkedTicketsForInvoice.push(...computeTableBaseline(targetTableId).tableTickets);
      }
      if (settledPendingTwId) {
        tickets.forEach((tk) => {
          if (tk && !tk.isSettled && (tk.tableId === settledPendingTwId || (settledPendingTwObj?.ticketIds || []).includes(tk.id))) {
            if (!linkedTicketsForInvoice.some((x) => x.id === tk.id)) linkedTicketsForInvoice.push(tk);
          }
        });
      }
      const isLoadedTicketOwnedByOrder = (tk: (typeof tickets)[number] | undefined): boolean => {
        if (!tk) return false;
        if (wasDineIn) return String(tk.tableId || '') === String(targetTableId);
        if (orderType === 'takeaway') {
          return Boolean(
            !tk.tableId ||
            tk.tableId === 'takeaway' ||
            (settledPendingTwId && tk.tableId === settledPendingTwId) ||
            (settledPendingTwObj?.ticketIds || []).includes(tk.id)
          );
        }
        return Boolean(!tk.tableId || tk.tableId === 'delivery' || (activeDeliverySessionId && tk.tableId === activeDeliverySessionId));
      };
      if (loadedTicketId) {
        const loadedTk = tickets.find((tk) => tk && tk.id === loadedTicketId);
        if (loadedTk && isLoadedTicketOwnedByOrder(loadedTk) && !linkedTicketsForInvoice.some((x) => x.id === loadedTk.id)) {
          linkedTicketsForInvoice.push(loadedTk);
        }
      }
      if (activeDeliverySessionId) {
        tickets.forEach((tk) => {
          if (tk && !tk.isSettled && tk.tableId === activeDeliverySessionId) {
            if (!linkedTicketsForInvoice.some((x) => x.id === tk.id)) linkedTicketsForInvoice.push(tk);
          }
        });
      }
      const invoiceKotNumbers = extractKotNumbersFromTickets(linkedTicketsForInvoice);
      const preferredOrderSeq = linkedTicketsForInvoice
        .filter((tk) => tk && !tk.isSettled)
        .map((tk) => Number(tk?.unifiedOrderSeq || 0))
        .find((n) => n > 0 && n < 10000)
        || linkedTicketsForInvoice.map((tk) => Number(tk?.unifiedOrderSeq || 0)).find((n) => n > 0 && n < 10000);
      const settlementOwnerKey =
        selectedTableObj?.id || settledPendingTwId || activeDeliverySessionId || undefined;
      const handoverAuditNote = activeWpc
        ? `Collected by Order Taker: ${activeWpc.collectedByWaiter} (${String(activeWpc.paymentMethod || 'cash').toUpperCase()}) • Handover confirmed by ${cashierName}`
        : '';
      const baseNotes =
        orderNotes.trim() ||
        settledPendingTwObj?.notes?.trim() ||
        extractOrderNotesFromTickets(linkedTicketsForInvoice) ||
        '';
      const resolvedInvoiceNotes = [handoverAuditNote, baseNotes].filter(Boolean).join(' • ') || undefined;
      const resolvedInvoiceItems = enrichItemsWithTicketNotes(cart, linkedTicketsForInvoice);

      const invoice = createInvoicePayload({
        ownerKey: settlementOwnerKey,
        preferredSeq: preferredOrderSeq,
        orderType,
        kotNumbers: invoiceKotNumbers.length > 0 ? invoiceKotNumbers : undefined,
        server: orderCreator,
        orderTakenBy: orderCreator,
        cashier: cashierName,
        customer: resolvedInvoiceCustomer,
        tableName: resolvedInvoiceTableName,
        tableId: selectedTableObj?.id,
        tableOccupiedSince: selectedTableObj?.occupiedSince,
        waiterPayId: activeWpc?.id || undefined,
        tempBillPrintedTotal: printedTempTotal > 0 ? printedTempTotal : undefined,
        fraudFlags: fraudCheck.flags.length > 0 ? fraudCheck.flags : undefined,
        fraudAuthBy: fraudAuthBy || (role === 'admin' && fraudCheck.flags.length > 0 ? `${user?.name || 'Master'} (Admin)` : undefined),
        items: resolvedInvoiceItems,
        subTotal,
        discount: discountVal,
        extraCharge: extraChargeVal > 0 ? extraChargeVal : undefined,
        extraChargeReason: extraChargeVal > 0 ? (extraChargeReason.trim() || 'Extra Portion / Manual Charge') : undefined,
        roundOff: roundOffAmount !== 0 ? roundOffAmount : undefined,
        tax: Math.round(tax + cardPraTaxAmount),
        ...(cardPraTaxAmount > 0
          ? {
            praTax: cardPraTaxAmount,
            praTaxRate: cardPraTaxRatePercent,
            praTaxLabel: cardPraTaxLabel,
          }
          : {}),
        serviceCharge: serviceCharge > 0 ? serviceCharge : undefined,
        total: checkoutPayableTotal,
        payments: invoicePayments,
        tenderedAmount: totalCollected,
        changeReturned: changeDueAmount,
        ...(chosenKhataStaff
          ? {
            staffAccountId: chosenKhataStaff.id,
            staffAccountName: chosenKhataStaff.name,
            staffAccountRole: chosenKhataStaff.designation || chosenKhataStaff.role,
            staffAccountNote: staffKhataNote.trim() || undefined,
          }
          : {}),
        ...(chosenKhataSupplier
          ? {
            supplierAccountId: chosenKhataSupplier.id,
            supplierAccountName: chosenKhataSupplier.name,
            supplierAccountNote: supplierKhataNote.trim() || undefined,
          }
          : {}),
        ...(chosenKhataCustomer
          ? {
            customerKhataId: chosenKhataCustomer.id,
            customerKhataName: chosenKhataCustomer.name,
            customerKhataPhone: chosenKhataCustomer.phone || undefined,
            customerKhataNote: customerKhataNote.trim() || undefined,
          }
          : {}),
        notes: resolvedInvoiceNotes,
      });

      if (loadedTicketId) {
        const ownedLoadedTk = tickets.find((tk) => tk && tk.id === loadedTicketId);
        if (ownedLoadedTk && isLoadedTicketOwnedByOrder(ownedLoadedTk)) {
          dismissTicket(loadedTicketId, { isSettlementCleanup: true });
        }
        setLoadedTicketId(null);
      }
      if (targetTableId) {
        clearTableTickets(targetTableId, { isSettlementCleanup: true });
      }
      if (activeDeliverySessionId) {
        clearTableTickets(activeDeliverySessionId, { isSettlementCleanup: true });
      }
      if (settledPendingTwId) {
        settlePendingTakeaway(settledPendingTwId, invoice.id);
      }

      saveInvoice(invoice);

      if (chosenKhataStaff) {
        const khataAmt = invoicePayments
          .filter((p) => p.type === 'staff_khata')
          .reduce((sum, p) => sum + Number(p.amount || 0), 0);
        if (khataAmt > 0) {
          const itemLine = resolvedInvoiceItems
            .map((it) => `${it.qty}x ${it.name}`)
            .join(', ')
            .slice(0, 140);
          recordStaffLedgerEntry({
            staffId: chosenKhataStaff.id,
            staffName: chosenKhataStaff.name,
            entryType: 'staff_purchase',
            amount: Math.round(khataAmt),
            paymentMethod: 'cash',
            entryDate: new Date().toISOString().split('T')[0],
            note: [staffKhataNote.trim(), resolvedInvoiceTableName].filter(Boolean).join(' • ') || 'Staff POS Khata',
            recordedBy: cashierName,
            voucherNumber: invoice.dailyInvoiceNumber || invoice.id,
            linkedInvoiceId: invoice.id,
            itemsSummary: itemLine,
            skipAutoExpense: true,
          });
        }
      }

      if (chosenKhataSupplier) {
        const supContraAmt = invoicePayments
          .filter((p) => p.type === 'supplier_khata')
          .reduce((sum, p) => sum + Number(p.amount || 0), 0);
        if (supContraAmt > 0) {
          const itemLine = resolvedInvoiceItems
            .map((it) => `${it.qty}x ${it.name}`)
            .join(', ')
            .slice(0, 160);
          const invRefNo = invoice.dailyInvoiceNumber || invoice.id;
          recordSupplierPayment(
            {
              supplierId: chosenKhataSupplier.id,
              supplierName: chosenKhataSupplier.name,
              amount: Math.round(supContraAmt),
              method: 'pos_contra',
              reference: invRefNo,
              sourceInvoiceId: invoice.id,
              itemsSummary: itemLine,
              notes: [
                `POS Food Bill Contra (${invRefNo})`,
                resolvedInvoiceTableName,
                supplierKhataNote.trim(),
              ]
                .filter(Boolean)
                .join(' • '),
              paidBy: cashierName,
            },
            { autoRecordExpense: false }
          );
        }
      }

      if (chosenKhataCustomer) {
        const custKhataAmt = invoicePayments
          .filter((p) => p.type === 'customer_khata')
          .reduce((sum, p) => sum + Number(p.amount || 0), 0);
        if (custKhataAmt > 0) {
          const itemLine = resolvedInvoiceItems
            .map((it) => `${it.qty}x ${it.name}`)
            .join(', ')
            .slice(0, 160);
          const invRefNo = invoice.dailyInvoiceNumber || invoice.id;
          recordCustomerKhataEntry({
            customerId: chosenKhataCustomer.id,
            customerName: chosenKhataCustomer.name,
            customerPhone: chosenKhataCustomer.phone || undefined,
            entryType: 'pos_bill',
            amount: Math.round(custKhataAmt),
            method: 'adjustment',
            sourceInvoiceId: invoice.id,
            voucherRef: invRefNo,
            itemsSummary: itemLine,
            note: [customerKhataNote.trim(), resolvedInvoiceTableName].filter(Boolean).join(' • ') || `POS Bill ${invRefNo}`,
            recordedBy: cashierName,
          });
        }
      }

      if (wasDineIn && targetTableId) {
        settleBill(targetTableId);
      }

      // Immediately clear any Held Bills matching this paid order (even if settled from Table Grid / Takeaway Pending)
      updateHeldBills((prev) =>
        prev.filter(
          (hb) =>
            !matchesSettledOrderForHeld(hb, {
              tableId: wasDineIn ? targetTableId : null,
              tableName: selectedTableObj?.name || null,
              pendingTakeawayId: settledPendingTwId,
              deliverySessionId: activeDeliverySessionId,
              ticketId: loadedTicketId,
              customerName: twGuestName || selectedCustomerObj?.name || null,
              total,
            })
        )
      );

      const ticketsToSettleIds = Array.from(
        new Set([...(settledPendingTwObj?.ticketIds || [])])
      );

      // Phase 1 #1: Durable Settle Outbox + Server Double-Settle Lock (persisted locally before network send!)
      const settlePromise = postPosSettleWithOutbox({
        invoice,
        tableId: wasDineIn && targetTableId ? targetTableId : undefined,
        tableOccupiedSince: selectedTableObj?.occupiedSince || undefined,
        waiterPayId: activeWpc?.id || undefined,
        tempBillPrintedTotal: printedTempTotal > 0 ? printedTempTotal : undefined,
        pendingTakeawayId: settledPendingTwId || undefined,
        ticketsToSettleIds,
        settleBeforeMs: Date.now(),
      }).catch(() => null);

      Promise.race([
        settlePromise,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 450)),
      ]).then((serverRes: any) => {
        if (serverRes && serverRes.duplicateBlocked) {
          useRestaurantStore.getState().removeRejectedInvoice(invoice.id);
          const dupMsg = serverRes.message || `Duplicate bill blocked — table already settled as ${serverRes.invoiceId || ''}.`;
          showKdsToast(`🛡️ ${dupMsg}`);
          if (Platform.OS === 'web') window.alert(`🛡️ ${dupMsg}`);
          else Alert.alert('Duplicate Bill Blocked', dupMsg);
          return;
        }
        printInvoiceReceipt(invoice);
      });

      // Late reconciliation if server took >450ms and returned duplicateBlocked, or warn on temporary network retry
      settlePromise.then((serverRes: any) => {
        if (serverRes && serverRes.duplicateBlocked) {
          useRestaurantStore.getState().removeRejectedInvoice(invoice.id);
          showKdsToast(`🛡️ ${serverRes.message || 'Duplicate settlement blocked by Master Server'}`);
        } else if (!serverRes || (!serverRes.ok && !serverRes.rejected)) {
          showKdsToast(`⚠️ Bill ${invoice.dailyInvoiceNumber || invoice.id} queued locally — auto-syncing to server...`);
        }
      });

      broadcastImmediately();

      if (selectedCustomerObj) {
        updateCustomer(selectedCustomerObj.id, {
          totalOrders: selectedCustomerObj.totalOrders + 1,
          totalSpent: selectedCustomerObj.totalSpent + total,
        });
      }

      isRecentlyPaidRef.current = true;
      publishCustomerDisplayState({
        isPosActive: true,
        status: 'paid',
        cart: cart.map((item) => ({
          id: item.id,
          name: item.name,
          price: item.price,
          qty: item.qty,
          notes: item.notes,
          subtotal: item.price * item.qty,
        })),
        itemCount: cart.reduce((s, i) => s + i.qty, 0),
        subTotal,
        discountVal,
        extraCharge: extraChargeVal,
        extraChargeReason: extraChargeVal > 0 ? (extraChargeReason.trim() || 'Extra Portion') : '',
        tax,
        serviceCharge,
        deliveryCharges,
        total,
        tenderedAmount: totalCollected,
        changeDue: changeDueAmount,
        orderType,
        tableName: targetTableName,
        customerName: selectedCustomerObj?.name,
        cashierName,
        invoiceId: invoice.id,
        lastUpdated: Date.now(),
      });
      setTimeout(() => {
        isRecentlyPaidRef.current = false;
        publishCustomerDisplayState({
          ...INITIAL_CFD_STATE,
          isPosActive: true,
          status: 'idle',
          cashierName,
          lastUpdated: Date.now(),
        });
      }, 5000);

      setCart([]);
      setLoadedCart([]);
      setOrderNotes('');
      setSelectedEventCampaign(null);
      setDiscountAmount('0');
      setCustomDiscountInput('0');
      setExtraChargeAmount('0');
      setExtraChargeReason('');
      setExtraChargeExpanded(false);
      setRoundOffAmount(0);
      setRoundOffExpanded(false);
      setSelectedStaffKhataId('');
      setStaffKhataNote('');
      setStaffKhataSearch('');
      setSelectedSupplierKhataId('');
      setSupplierKhataNote('');
      setSupplierKhataSearch('');
      setSelectedCustomerKhataId('');
      setCustomerKhataNote('');
      setCustomerKhataSearch('');
      setQuickAddCustOpen(false);
      setActiveTakeawayPendingId(null);
      setActiveDeliverySessionId(null);
      setTakeawayCustomerName('');
      setTakeawayNameError(false);
      setCheckoutModalVisible(false);
      setSelectedCustomerId('');
      setSelectedTableId('');
      setSelectedServer('');
    };

    const checkDuplicateParkedTakeawayAndFinalize = (fraudAuthBy?: string) => {
      if (orderType === 'takeaway' && !activeTakeawayPendingId) {
        const directGuestName = resolveTakeawayGuestName() || selectedCustomerObj?.name || '';
        const dupMatch = findMatchingParkedTakeawayForCheckout({
          pendingTakeaways,
          invoices,
          currentGuestName: directGuestName,
          currentTotal: total,
          currentItems: cart,
          currentActiveTakeawayId: activeTakeawayPendingId,
        });
        if (dupMatch) {
          setDuplicateTakeawayModal({
            match: dupMatch,
            currentLabel: directGuestName ? `Takeaway • ${directGuestName}` : 'Counter Takeaway',
            currentTotal: Math.round(total),
            onLinkExisting: () => {
              setDuplicateTakeawayModal(null);
              executeFinalizeOrder(fraudAuthBy, dupMatch.takeaway.id);
            },
            onCreateSeparate: () => {
              setDuplicateTakeawayModal(null);
              executeFinalizeOrder(fraudAuthBy, null);
            },
          });
          return;
        }
      }
      executeFinalizeOrder(fraudAuthBy);
    };

    if (fraudCheck.requiresAuth && role !== 'admin') {
      setFraudAuthSecret('');
      setFraudAuthError('');
      setFraudAuthModal({
        reasons: fraudCheck.reasons,
        flags: fraudCheck.flags,
        onAuthorized: (authBy) => checkDuplicateParkedTakeawayAndFinalize(authBy),
      });
      return;
    }

    checkDuplicateParkedTakeawayAndFinalize();
  };

  const updatePayment = (idx: number, field: 'type' | 'amount', value: string) => {
    const newP = payments.map((p) => ({ ...p }));
    if (field === 'type') {
      newP[idx].type = value as any;
      if (newP.length === 1) {
        if (value === 'card') {
          const singleCardPra = cardPraTaxRate > 0 ? Math.round(total * cardPraTaxRate) : 0;
          newP[0].amount = Math.round(total + singleCardPra);
        } else {
          newP[0].amount = Math.round(total);
        }
      } else if (value === 'card') {
        const otherNonCard = newP
          .filter((p, i) => i !== idx && p.type !== 'card')
          .reduce((s, p) => s + (Number(p.amount) || 0), 0);
        const remBase = Math.max(0, total - otherNonCard);
        const splitCardPra = cardPraTaxRate > 0 ? Math.round(remBase * cardPraTaxRate) : 0;
        newP[idx].amount = Math.round(remBase + splitCardPra);
      }
    } else {
      newP[idx].amount = parseFloat(value) || 0;
    }
    setPayments(newP);
  };

  const updateHeldBills = (updater: (prev: HeldPosBill[]) => HeldPosBill[]) => {
    setHeldBills((prev) => {
      const next = updater(prev).slice(0, 30);
      writeHeldPosBills(next);
      return next;
    });
  };

  // Automatically remove any Held Bills whose order/table/takeaway/ticket is already paid off or belongs to a closed shift/day
  useEffect(() => {
    setHeldBills((prev) => {
      if (!prev || prev.length === 0) return prev;
      const cleaned = prunePaidHeldBills(prev, {
        operationalDayStartAt,
        tables,
        pendingTakeaways,
        tickets,
        invoices,
        deletedTicketIds,
      });
      if (cleaned.length !== prev.length) {
        writeHeldPosBills(cleaned);
        return cleaned;
      }
      return prev;
    });
  }, [tables, pendingTakeaways, tickets, invoices, operationalDayStartAt, deletedTicketIds]);

  const buildCurrentHeldSnapshot = (existingCount: number): HeldPosBill => {
    const tblObj = selectedTableId ? tables.find((t) => t.id === selectedTableId) : null;
    const custName = takeawayCustomerName.trim() || selectedCustomerObj?.name?.trim() || '';
    const autoLabel = tblObj
      ? `${tblObj.name}${tblObj.floor ? ` (${tblObj.floor})` : ''}`
      : custName
        ? `${orderType === 'delivery' ? 'Delivery' : 'Takeaway'} • ${custName}`
        : `${orderType === 'delivery' ? 'Delivery' : orderType === 'dine-in' ? 'Dine-In' : 'Walk-in'} Hold #${existingCount + 1}`;
    return {
      id: `HOLD-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      heldAt: Date.now(),
      label: autoLabel,
      orderType,
      selectedTableId,
      tableName: tblObj?.name,
      takeawayCustomerName,
      activeTakeawayPendingId,
      activeDeliverySessionId,
      selectedCustomerId,
      selectedServer,
      cart: cart.map((i) => ({ ...i })),
      loadedCart: loadedCart.map((i) => ({ ...i })),
      loadedTicketId,
      discountAmount,
      extraChargeAmount,
      extraChargeReason,
      orderNotes,
      subTotal,
      total,
      heldBy: user?.name || 'Cashier',
    };
  };

  const resetActiveCartForNextBill = () => {
    setCart([]);
    setLoadedCart([]);
    setOrderNotes('');
    setSelectedCustomerId('');
    setSelectedTableId('');
    setSelectedEventCampaign(null);
    setDiscountAmount('0');
    setCustomDiscountInput('0');
    setExtraChargeAmount('0');
    setExtraChargeReason('');
    setExtraChargeExpanded(false);
    setRoundOffAmount(0);
    setRoundOffExpanded(false);
    setActiveTakeawayPendingId(null);
    setActiveDeliverySessionId(null);
    setTakeawayCustomerName('');
    setTakeawayNameError(false);
    setSelectedServer('');
    setLoadedTicketId(null);
  };

  const handleHoldCurrentBill = () => {
    if (cart.length === 0) return;
    const snapshot = buildCurrentHeldSnapshot(heldBills.length);
    updateHeldBills((prev) => [
      snapshot,
      ...prev.filter(
        (hb) =>
          !matchesSettledOrderForHeld(hb, {
            tableId: snapshot.selectedTableId || null,
            pendingTakeawayId: snapshot.activeTakeawayPendingId,
            deliverySessionId: snapshot.activeDeliverySessionId,
            ticketId: snapshot.loadedTicketId,
          })
      ),
    ]);
    resetActiveCartForNextBill();
    setMobileTab('menu');
    showKdsToast(
      `Bill Held (${snapshot.label} • Rs. ${Math.round(snapshot.total || 0).toLocaleString()}) — Ready for next bill!`
    );
  };

  const handleResumeHeldBill = (held: HeldPosBill) => {
    // If cashier already started punching another bill, auto-hold it instead of losing it!
    const swapSnapshot = cart.length > 0 ? buildCurrentHeldSnapshot(heldBills.length) : null;
    updateHeldBills((prev) => {
      const remaining = prev.filter((b) => b.id !== held.id);
      return swapSnapshot ? [swapSnapshot, ...remaining] : remaining;
    });

    setOrderType(held.orderType || 'takeaway');
    setSelectedTableId(held.selectedTableId || '');
    setTakeawayCustomerName(held.takeawayCustomerName || '');
    setActiveTakeawayPendingId(held.activeTakeawayPendingId || null);
    setActiveDeliverySessionId(held.activeDeliverySessionId || null);
    setSelectedCustomerId(held.selectedCustomerId || '');
    setSelectedServer(held.selectedServer || '');
    setCart((held.cart || []).map((i) => ({ ...i })));
    setLoadedCart((held.loadedCart || []).map((i) => ({ ...i })));
    setLoadedTicketId(held.loadedTicketId || null);
    setSelectedEventCampaign(null);
    setDiscountAmount(held.discountAmount || '0');
    setExtraChargeAmount(held.extraChargeAmount || '0');
    setExtraChargeReason(held.extraChargeReason || '');
    setExtraChargeExpanded(false);
    setOrderNotes(held.orderNotes || '');
    setTakeawayNameError(false);
    setHeldBillsModalVisible(false);
    setMobileTab('cart');
    showKdsToast(
      swapSnapshot
        ? `Resumed "${held.label}" (previous bill auto-held as "${swapSnapshot.label}")`
        : `Resumed Held Bill: ${held.label}`
    );
  };

  const handleDeleteHeldBill = (held: HeldPosBill) => {
    const confirmMsg = `Remove held bill "${held.label}" (Rs. ${Math.round(held.total || 0).toLocaleString()})?`;
    const doRemove = () => {
      updateHeldBills((prev) => prev.filter((b) => b.id !== held.id));
      showKdsToast(`Removed held bill: ${held.label}`);
    };
    const heldHasSentKot = Boolean((held.loadedCart && held.loadedCart.length > 0) || held.loadedTicketId);
    if (heldHasSentKot && isCancellationPasswordRequired(systemSettings)) {
      requestCancellationAuth(
        {
          title: 'Authorize Held Bill Removal',
          actionSummary: `${confirmMsg} (contains KOT-sent items)`,
          confirmLabel: 'Verify & Remove Bill',
        },
        doRemove
      );
      return;
    }
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) doRemove();
    } else {
      Alert.alert('Remove Held Bill', confirmMsg, [
        { text: 'Keep', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: doRemove },
      ]);
    }
  };

  const handlePrintUnpaidBill = async () => {
    if (!requirePosPerm('posCanPrintUnpaidBill', 'print provisional unpaid bills')) return;
    if (cart.length === 0 && loadedCart.length === 0) return;
    if (orderType === 'dine-in' && !selectedTableId) {
      setTableModalVisible(true);
      showKdsToast('Please select the table first before printing Temporary / Pending Bill.');
      return;
    }
    // Pending / Temporary Bill does NOT require KOT to be sent first (prints provisional bill only, zero KOT dispatched).

    let takeawayName = '';
    let takeawayId = activeTakeawayPendingId;
    if (orderType === 'takeaway') {
      const validated = requireTakeawayGuestName('Pending Bill');
      if (!validated) return;
      takeawayName = validated;
      if (!takeawayId) {
        takeawayId = `TW-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setActiveTakeawayPendingId(takeawayId);
      }
    }

    const targetTable = selectedTableId ? tables.find((t) => t.id === selectedTableId) : null;
    const targetTableName = targetTable
      ? targetTable.name
      : orderType === 'takeaway' && takeawayName
        ? `Takeaway • ${takeawayName}`
        : orderType === 'dine-in'
          ? 'Table'
          : orderType.toUpperCase();

    let deliveryKey = activeDeliverySessionId;
    if (!selectedTableId && orderType !== 'takeaway' && !deliveryKey) {
      deliveryKey = `ORD-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setActiveDeliverySessionId(deliveryKey);
    }

    const seqOwnerKey =
      selectedTableId || (orderType === 'takeaway' && takeawayId ? takeawayId : (deliveryKey || undefined));
    const serverPendingSeq = await requestServerUnifiedOrderSeq(seqOwnerKey);
    const pendingSeq = useRestaurantStore.getState().allocateNextInvoiceSeq({
      tableId: seqOwnerKey,
      isPendingBill: true,
      preferredSeq: serverPendingSeq,
    });

    const resolvedCustomer =
      selectedCustomerObj ||
      (orderType === 'takeaway' && takeawayName
        ? {
          id: takeawayId || `tw-${Date.now()}`,
          name: takeawayName,
          phone: '',
          totalOrders: 0,
          totalSpent: 0,
        }
        : undefined);

    const linkedTicketsForUnpaid: typeof tickets = [];
    if (selectedTableId) {
      linkedTicketsForUnpaid.push(...computeTableBaseline(selectedTableId).tableTickets);
    } else if (orderType === 'takeaway' && takeawayId) {
      const twMatch = pendingTakeaways.find((p) => p && p.id === takeawayId);
      tickets.forEach((tk) => {
        if (tk && !tk.isSettled && (tk.tableId === takeawayId || (twMatch?.ticketIds || []).includes(tk.id))) {
          if (!linkedTicketsForUnpaid.some((x) => x.id === tk.id)) linkedTicketsForUnpaid.push(tk);
        }
      });
    }
    if (loadedTicketId) {
      const loadedTk = tickets.find((tk) => tk && tk.id === loadedTicketId);
      const ownsUnpaidLoadedTk = Boolean(
        loadedTk &&
        (selectedTableId
          ? String(loadedTk.tableId || '') === String(selectedTableId)
          : orderType === 'takeaway'
            ? (!loadedTk.tableId || loadedTk.tableId === 'takeaway' || (takeawayId && loadedTk.tableId === takeawayId))
            : (!loadedTk.tableId || loadedTk.tableId === 'delivery' || (activeDeliverySessionId && loadedTk.tableId === activeDeliverySessionId)))
      );
      if (ownsUnpaidLoadedTk && loadedTk && !linkedTicketsForUnpaid.some((x) => x.id === loadedTk.id)) {
        linkedTicketsForUnpaid.push(loadedTk);
      }
    }
    const unpaidKotNumbers = extractKotNumbersFromTickets(linkedTicketsForUnpaid);
    const resolvedUnpaidKotNumbers =
      unpaidKotNumbers.length > 0 ? unpaidKotNumbers : [`#${pendingSeq.seq}`];
    const resolvedUnpaidNotes =
      orderNotes.trim() ||
      extractOrderNotesFromTickets(linkedTicketsForUnpaid) ||
      undefined;
    const resolvedUnpaidItems = enrichItemsWithTicketNotes(cart, linkedTicketsForUnpaid);

    const unpaidInvoice: Invoice = {
      id: pendingSeq.dailyInvoiceNumber,
      invoiceSeq: pendingSeq.seq,
      dailyInvoiceNumber: pendingSeq.dailyInvoiceNumber,
      kotNumbers: resolvedUnpaidKotNumbers,
      orderType: orderType === 'dine-in' ? 'dine-in' : (orderType as any),
      tableId: selectedTableId || undefined,
      tableName: targetTableName,
      customer: resolvedCustomer,
      server: selectedServer ? formatStaffWithExactRole(selectedServer, 'Order Taker') : formatStaffWithExactRole(user?.name, 'Cashier'),
      orderTakenBy: selectedServer ? formatStaffWithExactRole(selectedServer, 'Order Taker') : formatStaffWithExactRole(user?.name, 'Cashier'),
      cashier: formatStaffWithExactRole(user?.name, 'Cashier'),
      timePlaced: Date.now(),
      timeSettled: Date.now(),
      items: resolvedUnpaidItems,
      subTotal,
      discount: discountVal,
      extraCharge: extraChargeVal > 0 ? extraChargeVal : undefined,
      extraChargeReason: extraChargeVal > 0 ? (extraChargeReason.trim() || 'Extra Portion / Manual Charge') : undefined,
      roundOff: roundOffAmount !== 0 ? roundOffAmount : undefined,
      tax,
      serviceCharge: serviceCharge > 0 ? serviceCharge : undefined,
      total,
      payments: [],
      status: 'unpaid',
      isUnpaidBill: true,
      notes: resolvedUnpaidNotes,
    };

    if (selectedTableId) {
      const resolvedPendingTotal = extraChargeVal > 0 ? total : subTotal;
      const resolvedExtraReason = extraChargeVal > 0 ? (extraChargeReason.trim() || 'Extra Portion / Manual Charge') : undefined;
      markTableBilled(
        selectedTableId,
        unpaidInvoice.id,
        cart,
        resolvedPendingTotal,
        extraChargeVal,
        resolvedExtraReason
      );
      // Sync loadedCart baseline immediately so the live-table sync useEffect does not
      // treat this Temp Bill write as a remote Order Taker Add-On and double cart quantities.
      setLoadedCart(JSON.parse(JSON.stringify(cart)));
      postPosAtomicEndpoint('/api/pos/mark-billed', {
        tableId: selectedTableId,
        invoiceId: unpaidInvoice.id,
        dailyInvoiceNumber: unpaidInvoice.id,
        seq: pendingSeq.seq,
        orders: cart,
        billTotal: resolvedPendingTotal,
        extraCharge: extraChargeVal,
        extraChargeReason: resolvedExtraReason || '',
        cashier: formatStaffWithExactRole(user?.name, 'Cashier'),
      }).catch(() => { });
    } else if (orderType === 'takeaway' && takeawayId && takeawayName) {
      const existingTw = pendingTakeaways.find((p) => p && p.id === takeawayId);
      const pendingRecord: PendingTakeawayOrder = {
        id: takeawayId,
        orderSeq: pendingSeq.seq,
        customerName: takeawayName,
        customerPhone: selectedCustomerObj?.phone || existingTw?.customerPhone,
        customerId: selectedCustomerObj?.id || existingTw?.customerId,
        items: cart.map((i) => ({ ...i })),
        subTotal,
        discount: discountVal,
        extraCharge: extraChargeVal > 0 ? extraChargeVal : undefined,
        extraChargeReason: extraChargeVal > 0 ? (extraChargeReason.trim() || 'Extra Portion / Manual Charge') : undefined,
        tax,
        serviceCharge: serviceCharge > 0 ? serviceCharge : undefined,
        total,
        notes: orderNotes.trim() || undefined,
        server: selectedServer ? formatStaffWithExactRole(selectedServer, 'Order Taker') : formatStaffWithExactRole(user?.name, 'Cashier'),
        cashier: formatStaffWithExactRole(user?.name, 'Cashier'),
        status: 'billed',
        hasKotSent: Boolean(existingTw?.hasKotSent || (Array.isArray(existingTw?.ticketIds) && existingTw.ticketIds.length > 0)),
        isBillPrinted: true,
        pendingBillId: unpaidInvoice.id,
        ticketIds: existingTw?.ticketIds || [],
        createdAt: existingTw?.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
      upsertPendingTakeaway(pendingRecord);
      postPosAtomicEndpoint('/api/pos/pending-takeaway', {
        action: 'upsert',
        entry: { ...pendingRecord, pendingSeq: pendingSeq.seq },
      }).catch(() => { });
    }
    broadcastImmediately();
    if (cart.length > 0) {
      printInvoiceReceipt(unpaidInvoice);
    }
    showKdsToast(
      orderType === 'takeaway' && takeawayName
        ? `Takeaway Pending Bill (${unpaidInvoice.id}) saved & printed for "${takeawayName}" (No KOT sent)`
        : `Temporary / Pending Bill printed for ${targetTableName} (No KOT sent)`
    );
  };

  const totalCartQty = cart.reduce((s, i) => s + i.qty, 0);
  const cartPrepEstimate = useMemo(
    () => estimateOrderPrepTime(cart, menuItems, undefined),
    [cart, menuItems]
  );

  // Live Order Taker Payment Collections Pending Cashier Handover ("Order Taker ke naam par bolti hui pending payments")
  // Collections the cashier has already received on this device — hidden instantly, even before the sync round-trip
  const [receivedWaiterPayIds, setReceivedWaiterPayIds] = useState<string[]>([]);
  const pendingWaiterCollections = useMemo(() => {
    const receivedIds = new Set<string>(receivedWaiterPayIds);
    invoices.forEach((inv: any) => {
      if (inv?.waiterPayId) receivedIds.add(inv.waiterPayId);
    });
    return tables.filter((t) => {
      if (!t || !isWaiterPaymentPending(t)) return false;
      const col = t.waiterPaymentCollection!;
      if (receivedIds.has(col.id)) return false;
      // Legacy invoices (before waiterPayId) — same table, cashier-received after this collection
      return !invoices.some(
        (inv: any) =>
          !inv?.waiterPayId &&
          inv?.tableId === t.id &&
          typeof inv?.notes === 'string' &&
          inv.notes.startsWith('Collected by Order Taker') &&
          (inv.timeSettled || inv.timePlaced || 0) >= (col.collectedAt || 0)
      );
    });
  }, [tables, invoices, receivedWaiterPayIds]);

  const waiterLiabilitySummary = useMemo(() => {
    const byWaiter = new Map<string, { waiterName: string; totalAmount: number; count: number; tables: string[] }>();
    pendingWaiterCollections.forEach((t) => {
      const col = t.waiterPaymentCollection;
      if (!col) return;
      const wName = col.collectedByWaiter || t.server || 'Order Taker';
      const key = wName.trim().toLowerCase();
      const prev = byWaiter.get(key) || { waiterName: wName, totalAmount: 0, count: 0, tables: [] };
      prev.totalAmount += col.totalAmount || 0;
      prev.count += 1;
      prev.tables.push(t.name);
      byWaiter.set(key, prev);
    });
    return Array.from(byWaiter.values());
  }, [pendingWaiterCollections]);

  const seenWaiterPayIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    pendingWaiterCollections.forEach((t) => {
      const col = t.waiterPaymentCollection;
      if (col && col.id && !seenWaiterPayIdsRef.current.has(col.id)) {
        seenWaiterPayIdsRef.current.add(col.id);
        showKdsToast(
          `💰 Payment Collected by ${col.collectedByWaiter} on ${t.name} (Rs. ${col.totalAmount.toLocaleString()} • ${col.paymentMethod.toUpperCase()}) — Waiting for Cashier Receive!`
        );
      }
    });
  }, [pendingWaiterCollections]);

  const handleReceiveWaiterPaymentAndSettle = (targetTable: typeof tables[0]) => {
    if (!requirePosPerm('posCanSettleBill', 'receive Order Taker payment and settle bill')) return;
    const col = targetTable.waiterPaymentCollection;
    if (!col) return;
    setReceivedWaiterPayIds((prev) => (prev.includes(col.id) ? prev : [...prev.slice(-50), col.id]));

    const tableTickets = tickets.filter((tk) => tk && !tk.isSettled && tk.tableId === targetTable.id);
    const rawItems: OrderItem[] =
      tableTickets.length > 0
        ? tableTickets.flatMap((tk) => (tk.items || []).map((i) => ({ ...i })))
        : (targetTable.orders || []).map((i) => ({ ...i }));
    const mergedMap = new Map<string, OrderItem>();
    rawItems.forEach((it) => {
      const prev = mergedMap.get(it.id);
      if (prev) {
        prev.qty += it.qty;
      } else {
        mergedMap.set(it.id, { ...it });
      }
    });
    const finalItems = Array.from(mergedMap.values());
    const cashierName = user?.name ? `${user.name} (Cashier)` : 'POS Cashier';
    const payType = col.paymentMethod === 'card' ? 'card' : col.paymentMethod === 'online' ? 'online' : 'cash';

    const handoverBaselineTickets = computeTableBaseline(targetTable.id).tableTickets;
    const handoverKotNumbers = extractKotNumbersFromTickets(handoverBaselineTickets);
    const handoverPreferredSeq = handoverBaselineTickets
      .map((tk) => Number(tk?.unifiedOrderSeq || 0))
      .find((n) => n > 0 && n < 10000);
    const invoice = createInvoicePayload({
      preferredSeq: handoverPreferredSeq,
      orderType: 'dine-in',
      kotNumbers: handoverKotNumbers.length > 0 ? handoverKotNumbers : undefined,
      server: col.collectedByWaiter || targetTable.server || 'Order Taker',
      orderTakenBy: col.collectedByWaiter || targetTable.server || 'Order Taker',
      cashier: cashierName,
      tableName: targetTable.name,
      tableId: targetTable.id,
      items: finalItems,
      subTotal: col.subTotal || finalItems.reduce((s, i) => s + i.price * i.qty, 0),
      discount: 0,
      tax: col.tax || 0,
      serviceCharge: col.serviceCharge > 0 ? col.serviceCharge : undefined,
      total: col.totalAmount,
      payments: [
        {
          type: payType as any,
          amount: col.totalAmount,
          tendered: col.tenderedAmount || col.totalAmount,
          change: col.changeReturned || 0,
        },
      ],
      tenderedAmount: col.tenderedAmount || col.totalAmount,
      changeReturned: col.changeReturned || 0,
    });
    invoice.notes = `Collected by Order Taker: ${col.collectedByWaiter} (${col.paymentMethod.toUpperCase()}) • Received by Cashier: ${cashierName}${col.notes ? ` • ${col.notes}` : ''}`;
    (invoice as any).waiterPayId = col.id;

    saveInvoice(invoice);
    clearTableTickets(targetTable.id, { isSettlementCleanup: true });
    settleBill(targetTable.id);
    updateHeldBills((prev) =>
      prev.filter((hb) => !matchesSettledOrderForHeld(hb, { tableId: targetTable.id, tableName: targetTable.name }))
    );
    if (selectedTableId === targetTable.id) {
      setCart([]);
      setLoadedCart([]);
      setOrderNotes('');
      setSelectedEventCampaign(null);
      setDiscountAmount('0');
      setCustomDiscountInput('0');
      setExtraChargeAmount('0');
      setExtraChargeReason('');
      setExtraChargeExpanded(false);
      setRoundOffAmount(0);
      setRoundOffExpanded(false);
      setSelectedTableId('');
    }
    const handoverSettlePromise = postPosSettleWithOutbox({
      invoice,
      tableId: targetTable.id,
      tableOccupiedSince: targetTable.occupiedSince || undefined,
      waiterPayId: col.id,
      settleBeforeMs: Date.now(),
    }).catch(() => null);
    broadcastImmediately();
    Promise.race([
      handoverSettlePromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 450)),
    ]).then((res: any) => {
      if (res && res.duplicateBlocked) {
        useRestaurantStore.getState().removeRejectedInvoice(invoice.id);
        showKdsToast(`🛡️ ${res.message || 'Waiter handover already settled by another cashier!'}`);
        return;
      }
      printInvoiceReceipt(invoice);
      showKdsToast(
        `✅ Received Rs. ${col.totalAmount.toLocaleString()} from ${col.collectedByWaiter} & settled ${targetTable.name}!`
      );
    });
    handoverSettlePromise.then((serverRes: any) => {
      if (serverRes && serverRes.duplicateBlocked) {
        useRestaurantStore.getState().removeRejectedInvoice(invoice.id);
        showKdsToast(`🛡️ ${serverRes.message || 'Waiter handover already settled by another cashier!'}`);
      } else if (!serverRes || (!serverRes.ok && !serverRes.rejected)) {
        showKdsToast(`⚠️ Bill ${invoice.dailyInvoiceNumber || invoice.id} queued locally — auto-syncing to server...`);
      }
    });
  };

  if (role !== 'admin' && !can('canAccessPOS')) {
    return (
      <PermissionDeniedScreen
        moduleName="POS Billing Terminal"
        urduModuleName="پی او ایس بلنگ ٹرمینل"
        requiredPermission="canAccessPOS"
        backRoute={backRoute}
      />
    );
  }

  if (systemSettings.enablePosModule === false) {
    return (
      <View style={[styles.screen, { alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
        <Ionicons name="lock-closed-outline" size={56} color="#B45309" style={{ marginBottom: 12 }} />
        <Text style={{ fontSize: 20, fontWeight: '900', color: '#1E293B', marginBottom: 6 }}>
          POS Terminal Module Disabled
        </Text>
        <Text style={{ fontSize: 14, color: '#64748B', textAlign: 'center', maxWidth: 420, marginBottom: 20 }}>
          Enable the POS module in System Settings to resume billing.
        </Text>
        <TouchableOpacity
          style={{ backgroundColor: '#52141C', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10 }}
          onPress={() => router.replace(backRoute as any)}
        >
          <Text style={{ fontWeight: '800', color: '#FFFFFF' }}>Go Back</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: '#24050A' }]} edges={['top', 'bottom']}>
      <StatusBar barStyle="light-content" />

      {/* ========================================================
          1. CLEAN STREAMLINED TOP COMMAND BAR (RESPONSIVE)
          ======================================================== */}
      <View
        style={[
          styles.topBar,
          isCompactDesktop && { paddingHorizontal: 10, paddingVertical: 6, gap: 6 },
          isMobile && { paddingHorizontal: 8, paddingVertical: 6, gap: 6 },
        ]}
      >
        {/* Left: Back + Brand + Order Type Switcher */}
        <View style={[styles.topBarLeft, isCompactDesktop && { gap: 6 }]}>
          <TouchableOpacity style={[styles.backBtn, isCompactDesktop && { width: 30, height: 30 }]} onPress={() => router.replace(backRoute as any)}>
            <Ionicons name="arrow-back" size={17} color="#F3D179" />
          </TouchableOpacity>

          <View style={styles.brandWrap}>
            <SultanLogo size="xs" width={24} height={24} />
            {!isMobile && !isTightDesktop && <Text style={styles.brandText}>SULTAN POS</Text>}
          </View>

          {/* Order Type Pill Switcher directly in Top Bar on Desktop/Tablet */}
          {!isMobile && (
            <View style={[styles.topOrderTypeGroup, isCompactDesktop && { marginLeft: 2, padding: 2, gap: 2 }]}>
              {systemSettings.enableDineIn !== false && (role === 'admin' || can('posCanDineIn')) && (
                <TouchableOpacity
                  style={[styles.topOrderTypeBtn, isCompactDesktop && { paddingHorizontal: 8, paddingVertical: 4 }, orderType === 'dine-in' && styles.topOrderTypeBtnActive]}
                  onPress={() => handleOrderTypeChange('dine-in')}
                >
                  <Ionicons name="restaurant-outline" size={14} color={orderType === 'dine-in' ? '#24050A' : '#E2E8F0'} />
                  <Text style={[styles.topOrderTypeText, isCompactDesktop && { fontSize: 11.5 }, orderType === 'dine-in' && styles.topOrderTypeTextActive]}>
                    Dine-In
                  </Text>
                  {!isCompactDesktop && (
                    <Text style={[styles.topOrderKey, orderType === 'dine-in' && { color: '#24050A' }]}>F2</Text>
                  )}
                </TouchableOpacity>
              )}
              {systemSettings.enableTakeaway !== false && (role === 'admin' || can('posCanTakeaway')) && (
                <TouchableOpacity
                  style={[styles.topOrderTypeBtn, isCompactDesktop && { paddingHorizontal: 8, paddingVertical: 4 }, orderType === 'takeaway' && styles.topOrderTypeBtnActive]}
                  onPress={() => handleOrderTypeChange('takeaway')}
                >
                  <Ionicons name="bag-handle-outline" size={14} color={orderType === 'takeaway' ? '#24050A' : '#E2E8F0'} />
                  <Text style={[styles.topOrderTypeText, isCompactDesktop && { fontSize: 11.5 }, orderType === 'takeaway' && styles.topOrderTypeTextActive]}>
                    Takeaway
                  </Text>
                  {!isCompactDesktop && (
                    <Text style={[styles.topOrderKey, orderType === 'takeaway' && { color: '#24050A' }]}>F3</Text>
                  )}
                </TouchableOpacity>
              )}
              {systemSettings.enableDelivery !== false && (role === 'admin' || can('posCanDelivery')) && (
                <TouchableOpacity
                  style={[styles.topOrderTypeBtn, isCompactDesktop && { paddingHorizontal: 8, paddingVertical: 4 }, orderType === 'delivery' && styles.topOrderTypeBtnActive]}
                  onPress={() => handleOrderTypeChange('delivery')}
                >
                  <Ionicons name="bicycle-outline" size={14} color={orderType === 'delivery' ? '#24050A' : '#E2E8F0'} />
                  <Text style={[styles.topOrderTypeText, isCompactDesktop && { fontSize: 11.5 }, orderType === 'delivery' && styles.topOrderTypeTextActive]}>
                    Delivery
                  </Text>
                  {!isCompactDesktop && (
                    <Text style={[styles.topOrderKey, orderType === 'delivery' && { color: '#24050A' }]}>F4</Text>
                  )}
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>

        {/* Center: Clean Fast Search Input */}
        <View
          style={[
            styles.topSearchWrap,
            isCompactDesktop && { minWidth: 165, maxWidth: 260, height: 32, paddingHorizontal: 8 },
            isMobile && { flex: 1, minWidth: 110, marginHorizontal: 4, height: 34 },
          ]}
        >
          <Ionicons name="search" size={15} color="#94A3B8" />
          <TextInput
            ref={searchInputRef}
            style={[styles.topSearchInput, isCompactDesktop && { fontSize: 12 }, Platform.OS === 'web' && ({ outlineStyle: 'none' } as any)]}
            placeholder={isMobile || isTightDesktop ? 'Search dishes...' : 'Search dish name or category... (F1)'}
            placeholderTextColor="#94A3B8"
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={16} color="#94A3B8" />
            </TouchableOpacity>
          )}
        </View>

        {/* Right: Essential Quick Actions */}
        <View style={[styles.topBarRight, isCompactDesktop && { gap: 5 }]}>
          {pendingOutboxCount > 0 && (
            <TouchableOpacity
              style={[
                styles.topActionBtn,
                isCompactDesktop && styles.topActionBtnCompact,
                { backgroundColor: 'rgba(245, 158, 11, 0.35)', borderColor: '#FBBF24' },
              ]}
              onPress={flushPosKotOutbox}
              {...(Platform.OS === 'web' ? ({ title: `Syncing ${pendingOutboxCount} pending KOT` } as any) : {})}
            >
              <Ionicons name="cloud-upload-outline" size={15} color="#FDE68A" />
              {!isMobile && !isTightDesktop && (
                <Text style={[styles.topActionText, { color: '#FDE68A' }]}>
                  Sync ({pendingOutboxCount})
                </Text>
              )}
            </TouchableOpacity>
          )}
          {/* Held Bills Quick Switcher */}
          {!hidePrices && (
            <TouchableOpacity
              style={[
                styles.topActionBtn,
                isCompactDesktop && styles.topActionBtnCompact,
                heldBills.length > 0 && {
                  backgroundColor: 'rgba(99, 102, 241, 0.32)',
                  borderColor: '#818CF8',
                },
              ]}
              onPress={() => setHeldBillsModalVisible(true)}
              {...(Platform.OS === 'web' ? ({ title: `Held Bills (${heldBills.length})` } as any) : {})}
            >
              <Ionicons
                name="pause-circle"
                size={15}
                color={heldBills.length > 0 ? '#C7D2FE' : '#F3D179'}
              />
              {!isMobile && <Text style={[styles.topActionText, isCompactDesktop && { fontSize: 11.5 }]}>Held</Text>}
              <View
                style={[
                  styles.topCountBadge,
                  heldBills.length > 0 && { backgroundColor: '#6366F1' },
                ]}
              >
                <Text
                  style={[
                    styles.topCountBadgeText,
                    heldBills.length > 0 && { color: '#FFFFFF' },
                  ]}
                >
                  {heldBills.length}
                </Text>
              </View>
            </TouchableOpacity>
          )}

          {/* Takeaway Pending Bills & KOTs (Always 1-Tap Accessible) */}
          <TouchableOpacity
            style={[
              styles.topActionBtn,
              isCompactDesktop && styles.topActionBtnCompact,
              activePendingTakeaways.length > 0 && {
                backgroundColor: 'rgba(245, 158, 11, 0.28)',
                borderColor: '#F59E0B',
              },
            ]}
            onPress={() => setTakeawayPendingModalVisible(true)}
            {...(Platform.OS === 'web' ? ({ title: `Takeaway Pending Bills (${activePendingTakeaways.length})` } as any) : {})}
          >
            <Ionicons
              name="bag-handle"
              size={15}
              color={activePendingTakeaways.length > 0 ? '#FBBF24' : '#F3D179'}
            />
            {!isMobile && (
              <Text style={[styles.topActionText, isCompactDesktop && { fontSize: 11.5 }]}>
                {isCompactDesktop ? 'Takeaway' : 'Takeaway Pending'}
              </Text>
            )}
            <View
              style={[
                styles.topCountBadge,
                activePendingTakeaways.length > 0 && { backgroundColor: '#F59E0B' },
              ]}
            >
              <Text
                style={[
                  styles.topCountBadgeText,
                  activePendingTakeaways.length > 0 && { color: '#24050A' },
                ]}
              >
                {activePendingTakeaways.length}
              </Text>
            </View>
          </TouchableOpacity>

          {/* Running KDS Orders */}
          <TouchableOpacity
            style={[
              styles.topActionBtn,
              isCompactDesktop && styles.topActionBtnCompact,
              activeRunningTickets.length > 0 && styles.topActionBtnHighlight,
            ]}
            onPress={() => setPendingOrdersModalVisible(true)}
            {...(Platform.OS === 'web' ? ({ title: `Running KDS Orders (${activeRunningTickets.length})` } as any) : {})}
          >
            <Ionicons name="flame" size={15} color={activeRunningTickets.length > 0 ? '#F59E0B' : '#F3D179'} />
            {!isMobile && <Text style={[styles.topActionText, isCompactDesktop && { fontSize: 11.5 }]}>Running</Text>}
            <View style={styles.topCountBadge}>
              <Text style={styles.topCountBadgeText}>{activeRunningTickets.length}</Text>
            </View>
          </TouchableOpacity>

          {/* Recent Bills Reprint */}
          <TouchableOpacity
            style={[styles.topActionBtn, isCompactDesktop && styles.topActionBtnCompact]}
            onPress={() => setRecentInvoicesModalVisible(true)}
            {...(Platform.OS === 'web' ? ({ title: 'Recent Bills Reprint' } as any) : {})}
          >
            <Ionicons name="receipt-outline" size={15} color="#F3D179" />
            {!isMobile && !isTightDesktop && <Text style={[styles.topActionText, isCompactDesktop && { fontSize: 11.5 }]}>Recents</Text>}
          </TouchableOpacity>

          {/* Cashier / Admin Playland Quick Switch (Only visible when Playland module & permission granted!) */}
          {systemSettings.enablePlayland !== false && !isOrderTakerRole && (role === 'admin' || can('canAccessPlayland')) && (
            <TouchableOpacity
              style={[
                styles.topActionBtn,
                isCompactDesktop && styles.topActionBtnCompact,
                {
                  backgroundColor: 'rgba(236, 72, 153, 0.22)',
                  borderColor: 'rgba(244, 114, 182, 0.55)',
                },
              ]}
              onPress={() => router.push((role === 'admin' ? '/admin/playland' : '/manager/playland') as any)}
              {...(Platform.OS === 'web' ? ({ title: 'Playland Ticketing Counter' } as any) : {})}
            >
              <Ionicons name="happy-outline" size={15} color="#FBCFE8" />
              {!isMobile && !isTightDesktop && <Text style={[styles.topActionText, isCompactDesktop && { fontSize: 11.5 }, { color: '#FDF2F8' }]}>Playland</Text>}
            </TouchableOpacity>
          )}

          {/* Customer Display (Desktop/Tablet) */}
          {!isMobile && (
            <TouchableOpacity
              style={[styles.topActionBtn, isCompactDesktop && styles.topActionBtnCompact]}
              onPress={handleOpenCustomerDisplay}
              {...(Platform.OS === 'web' ? ({ title: 'Open Customer Display Screen' } as any) : {})}
            >
              <Ionicons name="desktop-outline" size={15} color="#F3D179" />
              {!isTightDesktop && (
                <Text style={[styles.topActionText, isCompactDesktop && { fontSize: 11.5 }]}>
                  {isCompactDesktop ? 'Display' : 'Customer Screen'}
                </Text>
              )}
            </TouchableOpacity>
          )}

          {/* Floor Scope Pill (when Cashier is assigned specific floor(s) by Admin) */}
          {assignedCashierFloors.length > 0 && !isMobile && (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: isCompactDesktop ? 4 : 5,
                maxWidth: isCompactDesktop ? 130 : 190,
                borderRadius: 8,
                backgroundColor: 'rgba(212, 175, 55, 0.16)',
                borderWidth: 1,
                borderColor: 'rgba(212, 175, 55, 0.45)',
              }}
            >
              <Ionicons name="business" size={12} color="#F3D179" />
              <Text style={{ fontSize: 11, fontWeight: '800', color: '#F3D179', flexShrink: 1 }} numberOfLines={1}>
                {assignedCashierFloors.join(', ')}
              </Text>
            </View>
          )}

          {/* Phase 2 #5: 1-Click Quick Cashier Switch / Counter Lock Button */}
          {!isOrderTakerRole && (
            <TouchableOpacity
              style={[
                styles.topActionBtn,
                isCompactDesktop && styles.topActionBtnCompact,
                {
                  backgroundColor: 'rgba(16, 185, 129, 0.22)',
                  borderColor: 'rgba(52, 211, 153, 0.55)',
                },
              ]}
              onPress={() => {
                setQuickSwitchPin('');
                setQuickSwitchError('');
                setQuickSwitchModalVisible(true);
              }}
              {...(Platform.OS === 'web' ? ({ title: 'Quick Cashier PIN Switch / Counter Lock' } as any) : {})}
            >
              <Ionicons name="key-outline" size={14} color="#A7F3D0" />
              {!isMobile && (
                <Text style={[styles.topActionText, isCompactDesktop && { fontSize: 11.5 }, { color: '#ECFDF5' }]} numberOfLines={1}>
                  {user?.name ? (isCompactDesktop ? user.name.split(' ')[0] : `${user.name.split(' ')[0]} • Switch`) : 'PIN'}
                </Text>
              )}
            </TouchableOpacity>
          )}

          {/* Shift Status */}
          <TouchableOpacity
            style={[
              styles.topShiftBtn,
              isCompactDesktop && { height: 31, paddingHorizontal: 8, gap: 5 },
              (!activeShift || (activeShift && !hasMyDrawerInActiveShift && role !== 'admin' && !isOrderTakerRole)) && {
                backgroundColor: 'rgba(245, 158, 11, 0.2)',
                borderColor: 'rgba(251, 191, 36, 0.65)',
              },
            ]}
            onPress={() => {
              if (activeShift) {
                if (!hasMyDrawerInActiveShift && role !== 'admin' && !isOrderTakerRole) {
                  setCashierDrawerModalVisible(true);
                } else {
                  router.push(shiftRoute as any);
                }
              } else {
                if (user?.staffId) setShiftCashierId(user.staffId);
                if (user?.name) setShiftCashierName(user.name);
                setShiftStartModalVisible(true);
              }
            }}
          >
            <View
              style={[
                styles.shiftGreenDot,
                (!activeShift || (activeShift && !hasMyDrawerInActiveShift && role !== 'admin' && !isOrderTakerRole)) && { backgroundColor: '#FBBF24' },
              ]}
            />
            <Text
              style={[
                styles.topShiftText,
                isCompactDesktop && { fontSize: 11.5 },
                (!activeShift || (activeShift && !hasMyDrawerInActiveShift && role !== 'admin' && !isOrderTakerRole)) && { color: '#FDE68A' },
              ]}
              numberOfLines={1}
            >
              {activeShift
                ? !hasMyDrawerInActiveShift && role !== 'admin' && !isOrderTakerRole
                  ? (isCompactDesktop ? 'Float' : 'Add Opening Float')
                  : isMobile || isTightDesktop
                    ? 'Shift Open'
                    : isCompactDesktop
                      ? `Shift: Rs. ${topBarShiftFloat.toLocaleString()}`
                      : `Shift Open (Rs. ${topBarShiftFloat.toLocaleString()})`
                : 'Open Shift'}
            </Text>
          </TouchableOpacity>

          {activeShift && !isOrderTakerRole && !hidePrices && (() => {
            const myTipsTotal = getShiftCashTipsTotal(
              activeShift,
              isDedicatedCashierRole ? (activeStaffRecord?.id || user?.staffId || user?.id) : undefined,
              isDedicatedCashierRole ? (activeStaffRecord?.name || user?.name) : undefined
            );
            return (
              <TouchableOpacity
                style={[
                  styles.topActionBtn,
                  isCompactDesktop && styles.topActionBtnCompact,
                  { backgroundColor: 'rgba(16, 185, 129, 0.2)', borderColor: 'rgba(110, 231, 183, 0.5)' },
                ]}
                onPress={() => {
                  setTipAmountInput('');
                  setTipInvoiceRef('');
                  setTipNote('');
                  setTipError('');
                  setTipModalVisible(true);
                }}
              >
                <Ionicons name="cash-outline" size={14} color="#6EE7B7" />
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#6EE7B7', marginLeft: 4 }}>
                  {myTipsTotal > 0 ? `Tip: Rs. ${myTipsTotal.toLocaleString()}` : 'Tip Cash'}
                </Text>
              </TouchableOpacity>
            );
          })()}

          {!isMobile && !isTightDesktop && (
            <TouchableOpacity
              style={[styles.topActionBtn, isCompactDesktop && styles.topActionBtnCompact]}
              onPress={() => setShortcutsModalVisible(true)}
              {...(Platform.OS === 'web' ? ({ title: 'Keyboard Shortcuts (F11)' } as any) : {})}
            >
              <Ionicons name="keypad-outline" size={15} color="#F3D179" />
            </TouchableOpacity>
          )}

          <FullscreenButton variant="compact" />
        </View>
      </View>

      {/* ========================================================
          FULL-PAGE MODE SWITCHER (ON ALL DEVICES: MENU vs CART vs RUNNING KDS)
          ======================================================== */}
      <View style={styles.mobileTabBar}>
        <TouchableOpacity
          style={[styles.mobileTabBtn, mobileTab === 'menu' && styles.mobileTabBtnActive]}
          onPress={() => setMobileTab('menu')}
          activeOpacity={0.85}
        >
          <Ionicons
            name="restaurant"
            size={18}
            color={mobileTab === 'menu' ? '#F3D179' : '#475569'}
          />
          <Text style={[styles.mobileTabText, isCompactDesktop && { fontSize: 11.5 }, mobileTab === 'menu' && styles.mobileTabTextActive]} numberOfLines={1}>
            {isMobile || isTightDesktop ? `1. Menu (${filteredItems.length})` : `1. Order / Menu Dishes (${filteredItems.length})`}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.mobileTabBtn, mobileTab === 'cart' && styles.mobileTabBtnActive]}
          onPress={() => setMobileTab('cart')}
          activeOpacity={0.85}
        >
          <Ionicons
            name="cart"
            size={19}
            color={mobileTab === 'cart' ? '#F3D179' : '#475569'}
          />
          <Text style={[styles.mobileTabText, isCompactDesktop && { fontSize: 11.5 }, mobileTab === 'cart' && styles.mobileTabTextActive]} numberOfLines={1}>
            {isMobile || isTightDesktop ? `2. Cart (${totalCartQty}` : `2. Current Cart & Bill (${totalCartQty}`}
            {!hidePrices && totalCartQty > 0 ? ` • Rs. ${Math.round(total).toLocaleString()}` : ''})
          </Text>
          {totalCartQty > 0 && (
            <View
              style={{
                backgroundColor: mobileTab === 'cart' ? '#D4AF37' : '#52141C',
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: 10,
              }}
            >
              <Text
                style={{
                  color: mobileTab === 'cart' ? '#24050A' : '#FFFFFF',
                  fontSize: 12,
                  fontWeight: '900',
                }}
              >
                {totalCartQty}
              </Text>
            </View>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.mobileTabBtn,
            mobileTab === 'running' && { backgroundColor: '#B45309', borderColor: '#F59E0B' },
          ]}
          onPress={() => setMobileTab('running')}
          activeOpacity={0.85}
        >
          <Ionicons
            name="flame"
            size={19}
            color={mobileTab === 'running' ? '#FFFFFF' : '#B45309'}
          />
          <Text
            style={[
              styles.mobileTabText,
              isCompactDesktop && { fontSize: 11.5 },
              mobileTab === 'running' && { color: '#FFFFFF', fontWeight: '900' },
            ]}
            numberOfLines={1}
          >
            {isMobile || isTightDesktop ? `3. Running (${activeRunningTickets.length})` : `3. Running KDS & Prep Time (${activeRunningTickets.length})`}
          </Text>
          {activeRunningTickets.length > 0 && (
            <View
              style={{
                backgroundColor: mobileTab === 'running' ? '#FFFFFF' : '#FEF3C7',
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: '#F59E0B',
              }}
            >
              <Text
                style={{
                  color: '#B45309',
                  fontSize: 12,
                  fontWeight: '900',
                }}
              >
                {activeRunningTickets.length} Live
              </Text>
            </View>
          )}
        </TouchableOpacity>
      </View>

      {/* Toast Notification */}
      {kdsStatusToast && (
        <View style={styles.toastBanner}>
          <Ionicons name="checkmark-circle" size={18} color="#10B981" />
          <Text style={styles.toastBannerText}>{kdsStatusToast}</Text>
          <TouchableOpacity onPress={() => setKdsStatusToast(null)}>
            <Ionicons name="close" size={18} color="#64748B" />
          </TouchableOpacity>
        </View>
      )}

      {/* ========================================================================
          LIVE CASHIER ALERT BANNER: ORDER TAKER COLLECTED PAYMENTS (PENDING CASHIER RECEIVE)
          ======================================================================== */}
      {pendingWaiterCollections.length > 0 && (
        <View
          style={{
            backgroundColor: '#FFFBEB',
            borderBottomWidth: 2,
            borderBottomColor: '#F59E0B',
            paddingHorizontal: 14,
            paddingVertical: 10,
            gap: 8,
          }}
        >
          {/* Row 1: Alert Title + Per-Order-Taker Liability Summary Pills ("Kis Order Taker ke Naam Par Payment Bol Rahi Hai") */}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View
                style={{
                  backgroundColor: '#D97706',
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 6,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <Ionicons name="notifications" size={14} color="#FFFFFF" />
                <Text style={{ color: '#FFFFFF', fontSize: 11.5, fontWeight: '900' }}>
                  PENDING CASHIER RECEIVE ({pendingWaiterCollections.length})
                </Text>
              </View>
              <Text style={{ fontSize: 13, fontWeight: '900', color: '#92400E' }}>
                Order Taker Collected Payments — Waiting for Cashier Handover:
              </Text>
            </View>

            {/* Per-Waiter Liability Pills */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {waiterLiabilitySummary.map((w) => (
                <View
                  key={w.waiterName}
                  style={{
                    backgroundColor: '#FEF3C7',
                    borderWidth: 1.5,
                    borderColor: '#D97706',
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                  }}
                >
                  <Ionicons name="person" size={12} color="#92400E" />
                  <Text style={{ fontSize: 12, fontWeight: '900', color: '#78350F' }}>
                    {w.waiterName}: Rs. {w.totalAmount.toLocaleString()} ({w.count} {w.count === 1 ? 'Order' : 'Orders'} Pending)
                  </Text>
                </View>
              ))}
            </View>
          </View>

          {/* Row 2: Actionable Pending Table Collection Cards */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
            {pendingWaiterCollections.map((t) => {
              const col = t.waiterPaymentCollection!;
              return (
                <View
                  key={col.id}
                  style={{
                    backgroundColor: '#FFFFFF',
                    borderWidth: 1.5,
                    borderColor: '#F59E0B',
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#0F172A' }}>{t.name}</Text>
                      <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                        <Text style={{ fontSize: 11, fontWeight: '900', color: '#92400E' }}>
                          {col.paymentMethod.toUpperCase()}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#15803D' }}>
                        Rs. {col.totalAmount.toLocaleString()}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#B45309', marginTop: 2 }}>
                      👤 Collected by: {col.collectedByWaiter} • {new Date(col.collectedAt).toLocaleTimeString()}
                      {col.notes ? ` • "${col.notes}"` : ''}
                    </Text>
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <TouchableOpacity
                      style={{
                        backgroundColor: '#F1F5F9',
                        borderWidth: 1,
                        borderColor: '#CBD5E1',
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        borderRadius: 8,
                      }}
                      onPress={() => {
                        handleTableSelect(t.id);
                        setMobileTab('cart');
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>Open Bill</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{
                        backgroundColor: '#16A34A',
                        paddingHorizontal: 12,
                        paddingVertical: 7,
                        borderRadius: 8,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 5,
                      }}
                      onPress={() => handleReceiveWaiterPaymentAndSettle(t)}
                    >
                      <Ionicons name="checkmark-done-circle" size={15} color="#FFFFFF" />
                      <Text style={{ fontSize: 12, fontWeight: '900', color: '#FFFFFF' }}>
                        Receive Cash & Settle
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* ========================================================
          2. FULL-PAGE WORKSPACE (TAB 1: MENU | TAB 2: FULL-PAGE CART | TAB 3: RUNNING KDS)
          ======================================================== */}
      <View style={[styles.workspace, (!isLandscape || mobileTab !== 'menu') && { flexDirection: 'column' }]}>
        {/* --------------------------------------------------------
            TAB 1 (MENU): LEFT CATEGORY RAIL
            -------------------------------------------------------- */}
        {mobileTab === 'menu' && (
          <View style={[styles.categoryRail, isLandscape ? { width: width < 1000 ? 180 : width < 1250 ? 205 : 230 } : styles.categoryRailMobile]}>
            {isLandscape && (
              <View style={{ padding: 10, borderBottomWidth: 1, borderBottomColor: '#E2E8F0', gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Text style={styles.categoryRailTitle}>CATEGORIES</Text>
                  <Text style={styles.categoryRailCount}>{categoryList.length + 1}</Text>
                </View>
                {/* Category Search Box */}
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: '#F8FAFC',
                    borderRadius: 9,
                    borderWidth: 1.5,
                    borderColor: '#CBD5E1',
                    paddingHorizontal: 10,
                    height: 38,
                    gap: 6,
                  }}
                >
                  <Ionicons name="search" size={15} color="#52141C" />
                  <TextInput
                    style={[
                      { flex: 1, fontSize: 13, fontWeight: '700', color: '#0F172A', paddingVertical: 0 },
                      Platform.OS === 'web' && ({ outlineStyle: 'none' } as any),
                    ]}
                    placeholder="Search category..."
                    placeholderTextColor="#94A3B8"
                    value={categorySearchQuery}
                    onChangeText={setCategorySearchQuery}
                  />
                  {categorySearchQuery.length > 0 && (
                    <TouchableOpacity onPress={() => setCategorySearchQuery('')}>
                      <Ionicons name="close-circle" size={16} color="#94A3B8" />
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            )}
            <ScrollView
              horizontal={!isLandscape}
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={isMobile ? styles.categoryRailScrollMobile : styles.categoryRailScroll}
            >
              {/* All Items Button */}
              {(() => {
                const isAll = activeCategory === 'ALL' || activeCategory === 'All';
                return (
                  <TouchableOpacity
                    style={[
                      styles.categoryItem,
                      {
                        backgroundColor: isAll ? '#52141C' : '#FDF2F4',
                        borderColor: isAll ? '#D4AF37' : '#FBCFE8',
                        borderLeftColor: '#52141C',
                      },
                      isMobile && styles.categoryItemMobile,
                    ]}
                    onPress={() => setActiveCategory('ALL')}
                    activeOpacity={0.8}
                  >
                    <View
                      style={[
                        styles.categoryIconBox,
                        { backgroundColor: isAll ? '#D4AF37' : '#FCE7F3' },
                      ]}
                    >
                      <Ionicons name="apps" size={18} color={isAll ? '#24050A' : '#52141C'} />
                    </View>
                    <Text
                      style={[styles.categoryName, isAll && styles.categoryNameActive]}
                      numberOfLines={2}
                    >
                      All Dishes
                    </Text>
                    <View
                      style={[
                        styles.categoryBadge,
                        { backgroundColor: isAll ? 'rgba(212, 175, 55, 0.28)' : '#FCE7F3' },
                      ]}
                    >
                      <Text
                        style={[
                          styles.categoryBadgeText,
                          { color: isAll ? '#F3D179' : '#52141C' },
                        ]}
                      >
                        {menuItems.length}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })()}

              {/* Colorful Larger Category Rows */}
              {categoryList.map((cat, idx) => {
                const isActive = activeCategory.toLowerCase() === cat.toLowerCase();
                const count = categoryCounts[cat] || 0;
                const theme = getCategoryTheme(cat, idx);
                return (
                  <TouchableOpacity
                    key={cat}
                    style={[
                      styles.categoryItem,
                      {
                        backgroundColor: isActive ? theme.primary : theme.softBg,
                        borderColor: isActive ? theme.primary : theme.border,
                        borderLeftColor: theme.primary,
                      },
                      isMobile && styles.categoryItemMobile,
                    ]}
                    onPress={() => setActiveCategory(cat)}
                    activeOpacity={0.82}
                  >
                    <View
                      style={[
                        styles.categoryIconBox,
                        { backgroundColor: isActive ? '#FFFFFF' : theme.iconBg },
                      ]}
                    >
                      <Ionicons
                        name={getCategoryIcon(cat)}
                        size={18}
                        color={theme.primary}
                      />
                    </View>
                    <Text
                      style={[
                        styles.categoryName,
                        { color: isActive ? '#FFFFFF' : '#0F172A' },
                        isActive && styles.categoryNameActive,
                      ]}
                      numberOfLines={2}
                    >
                      {cat}
                    </Text>
                    <View
                      style={[
                        styles.categoryBadge,
                        { backgroundColor: isActive ? 'rgba(255,255,255,0.24)' : theme.iconBg },
                      ]}
                    >
                      <Text
                        style={[
                          styles.categoryBadgeText,
                          { color: isActive ? '#FFFFFF' : theme.primary },
                        ]}
                      >
                        {count}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* --------------------------------------------------------
            TAB 1 (MENU): SPACIOUS FULL-WIDTH DISHES CATALOG GRID
            -------------------------------------------------------- */}
        {mobileTab === 'menu' && (
          <View style={styles.catalogPane}>
            {/* Slim Filter Strip: Active Category Title */}
            <View style={styles.catalogFilterBar}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={styles.activeCatTitle}>
                  {activeCategory === 'ALL' ? 'All Menu Dishes' : activeCategory}
                </Text>
                <View style={styles.activeCatCountPill}>
                  <Text style={styles.activeCatCountText}>{filteredItems.length} items</Text>
                </View>
              </View>
            </View>

            {/* Dish Grid */}
            <FlatList
              key={`pos-grid-${numCols}`}
              data={filteredItems}
              keyExtractor={(item) => item.id}
              numColumns={numCols}
              columnWrapperStyle={numCols > 1 ? styles.dishRow : undefined}
              contentContainerStyle={[styles.dishGridContent, totalCartQty > 0 && { paddingBottom: 96 }]}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              initialNumToRender={12}
              maxToRenderPerBatch={12}
              windowSize={5}
              removeClippedSubviews={Platform.OS === 'android'}
              ListEmptyComponent={
                <View style={styles.emptyCatalogBox}>
                  <Ionicons name="search-outline" size={44} color="#CBD5E1" />
                  <Text style={styles.emptyCatalogTitle}>No dishes found</Text>
                  <Text style={styles.emptyCatalogSub}>Try clearing the search or choosing another category</Text>
                </View>
              }
              renderItem={({ item }) => {
                const inCartQty = cartQtyMap[item.id] || 0;
                const isInCart = inCartQty > 0;
                const isOutOfStock = isPosItemBlocked(item);
                const hasVariants = Boolean(item.variants && item.variants.length > 0);
                const imageUri = resolveMenuImageUri(item);

                return (
                  <TouchableOpacity
                    style={[
                      styles.dishCard,
                      { flex: 1 / numCols },
                      isInCart && styles.dishCardActive,
                      isOutOfStock && { opacity: 0.55 },
                    ]}
                    onPress={() => addToCart(item)}
                    activeOpacity={0.78}
                    disabled={isOutOfStock}
                  >
                    {/* Dish Image */}
                    <View style={styles.dishImgBox}>
                      {imageUri && !failedImages[item.id] ? (
                        <Image
                          source={{ uri: imageUri }}
                          style={styles.dishImg}
                          resizeMode="cover"
                          onError={() => setFailedImages((prev) => ({ ...prev, [item.id]: true }))}
                        />
                      ) : (
                        <View style={styles.dishImgFallback}>
                          <Ionicons
                            name={item.isDeal ? 'gift-outline' : 'restaurant-outline'}
                            size={26}
                            color="#D4AF37"
                          />
                        </View>
                      )}

                      {/* Single Clean Price Badge or Variant Tag */}
                      {!hidePrices && (
                        <View style={[styles.dishPriceTag, isInCart && styles.dishPriceTagActive]}>
                          <Text style={[styles.dishPriceTagText, isInCart && { color: '#24050A' }]}>
                            Rs. {item.price.toLocaleString()}
                          </Text>
                        </View>
                      )}

                      {/* Quantity Badge when in Cart */}
                      {isInCart && (
                        <View style={styles.dishQtyBadge}>
                          <Text style={styles.dishQtyBadgeText}>{inCartQty}×</Text>
                        </View>
                      )}

                      {isOutOfStock && (
                        <View style={styles.soldOutOverlay}>
                          <Text style={styles.soldOutOverlayText}>SOLD OUT</Text>
                        </View>
                      )}
                    </View>

                    {/* Dish Info */}
                    <View style={styles.dishBody}>
                      <Text style={styles.dishTitle} numberOfLines={2}>
                        {item.name}
                      </Text>
                      <View style={styles.dishFooterRow}>
                        <View style={styles.dishMetaWrap}>
                          <Text style={styles.dishCategoryLabel} numberOfLines={1}>
                            {hasVariants ? `${item.variants?.length} Sizes` : item.category}
                          </Text>
                          <Text style={styles.dishPriceText}>
                            {hasVariants ? `From Rs. ${item.price.toLocaleString()}` : `Rs. ${item.price.toLocaleString()}`}
                          </Text>
                        </View>
                        <View style={[styles.dishAddIcon, isInCart && styles.dishAddIconActive]}>
                          <Ionicons
                            name="add"
                            size={16}
                            color={isInCart ? '#FFFFFF' : '#52141C'}
                          />
                        </View>
                      </View>
                    </View>
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        )}

        {/* --------------------------------------------------------
            TAB 2 (CART): FULL-PAGE SPACIOUS ORDER CART & BILLING VIEW (SEPARATE PAGE)
            -------------------------------------------------------- */}
        {mobileTab === 'cart' && (
          <View style={[styles.ticketPanel, { width: '100%', flex: 1, borderLeftWidth: 0 }]}>
            {/* Top Bar inside Full-Page Cart: Back to Menu + Order Type Switcher */}
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: 18,
                paddingVertical: 12,
                backgroundColor: '#FFFFFF',
                borderBottomWidth: 1,
                borderBottomColor: '#E2E8F0',
                gap: 12,
              }}
            >
              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  backgroundColor: '#F1F5F9',
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: '#CBD5E1',
                }}
                onPress={() => setMobileTab('menu')}
              >
                <Ionicons name="arrow-back" size={18} color="#52141C" />
                <Text style={{ fontSize: 14, fontWeight: '900', color: '#52141C' }}>
                  + Add More Dishes (Menu)
                </Text>
              </TouchableOpacity>

              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                {(['dine-in', 'takeaway', 'delivery'] as const).map((t) => {
                  const active = orderType === t;
                  return (
                    <TouchableOpacity
                      key={t}
                      style={[
                        {
                          paddingHorizontal: 18,
                          paddingVertical: 10,
                          borderRadius: 10,
                          backgroundColor: active ? '#52141C' : '#F1F5F9',
                          borderWidth: 1,
                          borderColor: active ? '#52141C' : '#CBD5E1',
                        },
                      ]}
                      onPress={() => handleOrderTypeChange(t)}
                    >
                      <Text
                        style={{
                          fontSize: 13.5,
                          fontWeight: '900',
                          color: active ? '#F3D179' : '#334155',
                        }}
                      >
                        {t.toUpperCase()}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Full-Page Cart Main Body: 2 Wide Columns on Desktop/Landscape, Stacked on Mobile */}
            <View style={{ flex: 1, flexDirection: !isLandscape ? 'column' : 'row', overflow: 'hidden' }}>
              {/* LEFT SIDE OF FULL-PAGE CART: Table/Customer Context + Large Cart Item Rows + Cooking Comments */}
              <View style={{ flex: 1.4, borderRightWidth: !isLandscape ? 0 : 1, borderRightColor: '#E2E8F0', display: 'flex', flexDirection: 'column' }}>

                {/* 1. Order Context Header (Table or Customer Selector + Order Taker Dropdown) */}
                <View style={[styles.ticketContextCard, { zIndex: 50, overflow: 'visible' }]}>
                  {orderType === 'dine-in' ? (
                    <View style={styles.contextRow}>
                      <TouchableOpacity
                        style={styles.contextSelectBtn}
                        onPress={() => setTableModalVisible(true)}
                        activeOpacity={0.8}
                      >
                        <View style={[styles.contextIconOrb, selectedTableObj && { backgroundColor: '#DCFCE7' }]}>
                          <Ionicons
                            name="restaurant"
                            size={16}
                            color={selectedTableObj ? '#15803D' : '#B45309'}
                          />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.contextSmallLabel}>DINE-IN TABLE / CABIN</Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                            <Text style={styles.contextMainValue} numberOfLines={1}>
                              {selectedTableObj
                                ? `${selectedTableObj.name} • ${getTableFloor(selectedTableObj)}`
                                : 'Tap to Select Table'}
                            </Text>
                            {selectedTableOrderTiming?.firstKotAt ? (
                              <View
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 4,
                                  backgroundColor: '#FFFBEB',
                                  borderWidth: 1,
                                  borderColor: '#FCD34D',
                                  paddingHorizontal: 8,
                                  paddingVertical: 2,
                                  borderRadius: 6,
                                }}
                              >
                                <Ionicons name="time-outline" size={12} color="#B45309" />
                                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#92400E' }}>
                                  KOT: {formatOrderClockTime(selectedTableOrderTiming.firstKotAt)}
                                </Text>
                              </View>
                            ) : null}
                            {selectedTableOrderTiming?.billedAt ? (
                              <View
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 4,
                                  backgroundColor: '#FEF3C7',
                                  borderWidth: 1,
                                  borderColor: '#F59E0B',
                                  paddingHorizontal: 8,
                                  paddingVertical: 2,
                                  borderRadius: 6,
                                }}
                              >
                                <Ionicons name="receipt-outline" size={12} color="#92400E" />
                                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#78350F' }}>
                                  Pending Bill: {formatOrderClockTime(selectedTableOrderTiming.billedAt)}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        </View>
                        <View style={styles.contextActionPill}>
                          <Text style={styles.contextActionPillText}>
                            {selectedTableObj ? 'Change' : 'Select'}
                          </Text>
                        </View>
                      </TouchableOpacity>

                      {selectedTableObj && (selectedTableObj.status === 'occupied' || selectedTableObj.status === 'billed' || tickets.some((tk) => tk.tableId === selectedTableObj.id)) && (
                        <TouchableOpacity
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            backgroundColor: '#52141C',
                            borderWidth: 1,
                            borderColor: '#D4AF37',
                            paddingHorizontal: 11,
                            paddingVertical: 9,
                            borderRadius: 10,
                          }}
                          onPress={() => setMovingSourceTable(selectedTableObj)}
                          {...(Platform.OS === 'web' ? ({ title: 'Move / Transfer Table' } as any) : {})}
                        >
                          <Ionicons name="swap-horizontal" size={15} color="#F3D179" />
                          <Text style={{ color: '#F3D179', fontSize: 12.5, fontWeight: '900' }}>Move Table</Text>
                        </TouchableOpacity>
                      )}

                      {selectedTableObj && (
                        <TouchableOpacity
                          style={styles.releaseTableIconBtn}
                          onPress={handleClearSelectedTable}
                          {...(Platform.OS === 'web' ? ({ title: 'Release Table' } as any) : {})}
                        >
                          <Ionicons name="refresh-outline" size={16} color="#DC2626" />
                        </TouchableOpacity>
                      )}
                    </View>
                  ) : orderType === 'takeaway' ? (
                    <View style={{ gap: 8 }}>
                      <View
                        style={[
                          styles.contextSelectBtn,
                          {
                            paddingVertical: 8,
                            borderColor: takeawayNameError
                              ? '#DC2626'
                              : activeTakeawayPendingId
                                ? '#F59E0B'
                                : '#CBD5E1',
                            backgroundColor: takeawayNameError
                              ? '#FEF2F2'
                              : activeTakeawayPendingId
                                ? '#FFFBEB'
                                : '#FFFFFF',
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.contextIconOrb,
                            resolveTakeawayGuestName()
                              ? { backgroundColor: '#FEF3C7' }
                              : takeawayNameError
                                ? { backgroundColor: '#FEE2E2' }
                                : undefined,
                          ]}
                        >
                          <Ionicons
                            name="bag-handle"
                            size={16}
                            color={takeawayNameError ? '#DC2626' : '#B45309'}
                          />
                        </View>
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                            <Text
                              style={[
                                styles.contextSmallLabel,
                                takeawayNameError && { color: '#DC2626' },
                              ]}
                            >
                              {activeTakeawayPendingId
                                ? 'EDITING TAKEAWAY PENDING *'
                                : 'TAKEAWAY CUSTOMER NAME * (REQUIRED FOR PENDING)'}
                            </Text>
                            {activePendingTakeawayObj?.createdAt ? (
                              <View
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 3,
                                  backgroundColor: '#FEF3C7',
                                  borderWidth: 1,
                                  borderColor: '#F59E0B',
                                  paddingHorizontal: 7,
                                  paddingVertical: 1,
                                  borderRadius: 6,
                                }}
                              >
                                <Ionicons name="time-outline" size={11} color="#B45309" />
                                <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#92400E' }}>
                                  {activePendingTakeawayObj.isBillPrinted ? 'Pending' : 'KOT'}: {formatOrderClockTime(activePendingTakeawayObj.createdAt)}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <TextInput
                            ref={takeawayNameInputRef}
                            style={[
                              {
                                fontSize: 14,
                                fontWeight: '800',
                                color: '#0F172A',
                                paddingVertical: 3,
                                paddingHorizontal: 0,
                              },
                              Platform.OS === 'web' && ({ outlineStyle: 'none' } as any),
                            ]}
                            placeholder="Customer ka naam likhein (e.g. Bilal / Ali)..."
                            placeholderTextColor={takeawayNameError ? '#EF4444' : '#94A3B8'}
                            value={takeawayCustomerName}
                            onChangeText={(txt) => {
                              setTakeawayCustomerName(txt);
                              if (txt.trim()) setTakeawayNameError(false);
                            }}
                          />
                        </View>
                        <TouchableOpacity
                          style={styles.contextActionPill}
                          onPress={() => {
                            setCustomerSearchQuery('');
                            setIsCreatingNewCustomer(false);
                            setCustomerModalVisible(true);
                          }}
                        >
                          <Text style={styles.contextActionPillText}>
                            {selectedCustomerObj ? 'CRM ✓' : 'CRM'}
                          </Text>
                        </TouchableOpacity>
                      </View>

                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <TouchableOpacity
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 6,
                            backgroundColor: activePendingTakeaways.length > 0 ? '#FEF3C7' : '#F1F5F9',
                            borderWidth: 1,
                            borderColor: activePendingTakeaways.length > 0 ? '#F59E0B' : '#CBD5E1',
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 8,
                          }}
                          onPress={() => setTakeawayPendingModalVisible(true)}
                        >
                          <Ionicons name="receipt-outline" size={14} color={activePendingTakeaways.length > 0 ? '#B45309' : '#475569'} />
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '900',
                              color: activePendingTakeaways.length > 0 ? '#92400E' : '#475569',
                            }}
                          >
                            Takeaway Pending ({activePendingTakeaways.length})
                          </Text>
                        </TouchableOpacity>

                        {activeTakeawayPendingId && (
                          <TouchableOpacity
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 5,
                              backgroundColor: '#EFF6FF',
                              borderWidth: 1,
                              borderColor: '#93C5FD',
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 8,
                            }}
                            onPress={handleStartNewTakeaway}
                          >
                            <Ionicons name="add-circle-outline" size={14} color="#1D4ED8" />
                            <Text style={{ fontSize: 12, fontWeight: '900', color: '#1D4ED8' }}>
                              + New Takeaway
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  ) : (
                    <TouchableOpacity
                      style={styles.contextSelectBtn}
                      onPress={() => {
                        setCustomerSearchQuery('');
                        setIsCreatingNewCustomer(false);
                        setCustomerModalVisible(true);
                      }}
                      activeOpacity={0.8}
                    >
                      <View style={[styles.contextIconOrb, selectedCustomerObj && { backgroundColor: '#DBEAFE' }]}>
                        <Ionicons
                          name="bicycle"
                          size={16}
                          color={selectedCustomerObj ? '#1D4ED8' : '#52141C'}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.contextSmallLabel}>DELIVERY CUSTOMER</Text>
                        <Text style={styles.contextMainValue} numberOfLines={1}>
                          {selectedCustomerObj
                            ? `${selectedCustomerObj.name} (${selectedCustomerObj.phone})`
                            : 'Select Delivery Customer *'}
                        </Text>
                      </View>
                      <View style={styles.contextActionPill}>
                        <Text style={styles.contextActionPillText}>
                          {selectedCustomerObj ? 'Change' : 'Customer'}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  )}

                  {/* Order Taker Dropdown (Select Order Taker for Bill & KOT Print) */}
                  <View style={{ marginTop: 8, zIndex: 60 }}>
                    <RoyalDropdown
                      options={orderTakerDropdownOptions}
                      value={
                        String(selectedServer || '')
                          .replace(/\s*\((order taker|waiter|cashier|admin|manager|floor manager|pos|staff)\)\s*$/i, '')
                          .trim()
                      }
                      onSelect={(val) => setSelectedServer(val)}
                      placeholder="Select Order Taker (Optional)..."
                      prefix="Order Taker:"
                      icon="person-outline"
                      searchable={true}
                      searchPlaceholder="Search Order Taker name..."
                      maxHeight={220}
                      triggerStyle={{
                        minHeight: 38,
                        paddingVertical: 6,
                        paddingHorizontal: 10,
                        backgroundColor: selectedServer ? '#FFFBEB' : '#F8FAFC',
                        borderColor: selectedServer ? '#F59E0B' : '#CBD5E1',
                      }}
                    />
                  </View>
                </View>

                {/* 2. Cart Header Bar */}
                <View style={styles.ticketItemsHeader}>
                  <Text style={styles.ticketItemsHeaderTitle}>
                    ORDER ITEMS ({totalCartQty})
                  </Text>
                  {cart.length > 0 && (
                    <TouchableOpacity style={styles.clearCartLink} onPress={clearCart}>
                      <Ionicons name="trash-outline" size={13} color="#DC2626" />
                      <Text style={styles.clearCartLinkText}>Clear All</Text>
                    </TouchableOpacity>
                  )}
                </View>

                {/* 3. Compact Single-Row Order Items List (Fits 8-10 items without scrolling) */}
                <ScrollView
                  style={styles.ticketItemsScroll}
                  contentContainerStyle={styles.ticketItemsContent}
                  showsVerticalScrollIndicator={true}
                  keyboardShouldPersistTaps="handled"
                >
                  {cart.length === 0 ? (
                    <View style={styles.emptyTicketBox}>
                      <Ionicons name="receipt-outline" size={38} color="#CBD5E1" />
                      <Text style={styles.emptyTicketTitle}>No Items Added Yet</Text>
                      <Text style={styles.emptyTicketSub}>
                        Tap any dish on the menu grid to add it to this bill
                      </Text>
                    </View>
                  ) : (
                    <>
                      {cart.map((item, idx) => (
                        <View key={item.id} style={styles.ticketRow}>
                          <View style={styles.ticketRowLeft}>
                            <Text style={styles.ticketRowIndex}>{idx + 1}.</Text>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.ticketRowName} numberOfLines={2}>
                                {item.name}
                              </Text>
                              {!hidePrices && (
                                <Text style={styles.ticketRowUnit}>
                                  Rs. {item.price.toLocaleString()} each
                                </Text>
                              )}
                              <TouchableOpacity
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  alignSelf: 'flex-start',
                                  gap: 5,
                                  marginTop: 5,
                                  paddingHorizontal: 10,
                                  paddingVertical: 4,
                                  borderRadius: 8,
                                  backgroundColor: item.notes ? '#FEF3C7' : '#F8FAFC',
                                  borderWidth: 1,
                                  borderColor: item.notes ? '#F59E0B' : '#CBD5E1',
                                }}
                                onPress={() => openItemNoteModal(item)}
                                activeOpacity={0.78}
                              >
                                <Ionicons
                                  name={item.notes ? 'chatbubble-ellipses' : 'create-outline'}
                                  size={12}
                                  color={item.notes ? '#92400E' : '#64748B'}
                                />
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: '800',
                                    color: item.notes ? '#92400E' : '#475569',
                                  }}
                                  numberOfLines={2}
                                >
                                  {item.notes ? `${item.notes}  •  Edit Note` : '+ Add Item Note / Comment'}
                                </Text>
                              </TouchableOpacity>
                            </View>
                          </View>

                          <View style={styles.ticketRowRight}>
                            <View style={styles.qtyStepper}>
                              <TouchableOpacity
                                style={styles.qtyBtn}
                                onPress={() => updateQty(item.id, -1)}
                              >
                                <Ionicons name="remove" size={13} color="#1E293B" />
                              </TouchableOpacity>
                              <Text style={styles.qtyValText}>{item.qty}</Text>
                              <TouchableOpacity
                                style={[styles.qtyBtn, styles.qtyBtnPlus]}
                                onPress={() => updateQty(item.id, 1)}
                              >
                                <Ionicons name="add" size={13} color="#FFFFFF" />
                              </TouchableOpacity>
                            </View>

                            {!hidePrices && (
                              <Text style={styles.ticketRowSubtotal}>
                                Rs. {(item.price * item.qty).toLocaleString()}
                              </Text>
                            )}

                            <TouchableOpacity
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 2,
                                backgroundColor: '#FEF2F2',
                                borderWidth: 1,
                                borderColor: '#FCA5A5',
                                paddingHorizontal: 6,
                                paddingVertical: 3,
                                borderRadius: 5,
                              }}
                              onPress={() => removeFromCart(item.id)}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            >
                              <Ionicons name="close" size={11} color="#DC2626" />
                              <Text style={{ fontSize: 10, fontWeight: '800', color: '#DC2626' }}>Cancel</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      ))}

                      {/* Overall Order Notes & Special Kitchen Comments Section */}
                      <View
                        style={{
                          backgroundColor: '#FFFBEB',
                          borderWidth: 1.5,
                          borderColor: '#FDE68A',
                          borderRadius: 12,
                          padding: 12,
                          marginTop: 8,
                          gap: 8,
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                            <Ionicons name="chatbox-ellipses-outline" size={17} color="#92400E" />
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 13, fontWeight: '900', color: '#78350F' }}>
                                Overall Order Notes & Kitchen Comments
                              </Text>
                              <Text style={{ fontSize: 11, color: '#B45309', fontWeight: '600' }}>
                                Prints on KOT slip & displays on Kitchen / Juice Bar KDS
                              </Text>
                            </View>
                          </View>
                          {orderNotes.trim().length > 0 && (
                            <TouchableOpacity
                              style={{
                                backgroundColor: '#FEF2F2',
                                paddingHorizontal: 10,
                                paddingVertical: 4,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: '#FECACA',
                              }}
                              onPress={() => setOrderNotes('')}
                            >
                              <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>Clear</Text>
                            </TouchableOpacity>
                          )}
                        </View>

                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                          {ORDER_NOTE_PRESETS.map((preset) => {
                            const active = hasCommaNoteToken(orderNotes, preset);
                            return (
                              <TouchableOpacity
                                key={preset}
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 5,
                                  borderRadius: 8,
                                  backgroundColor: active ? '#52141C' : '#FFFFFF',
                                  borderWidth: 1,
                                  borderColor: active ? '#52141C' : '#FCD34D',
                                }}
                                onPress={() => setOrderNotes((prev) => toggleCommaNoteToken(prev, preset))}
                                activeOpacity={0.78}
                              >
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: '800',
                                    color: active ? '#F3D179' : '#78350F',
                                  }}
                                >
                                  {active ? `✓ ${preset}` : `+ ${preset}`}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>

                        <TextInput
                          style={{
                            backgroundColor: '#FFFFFF',
                            borderWidth: 1,
                            borderColor: '#FCD34D',
                            borderRadius: 9,
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            fontSize: 12.5,
                            fontWeight: '700',
                            color: '#0F172A',
                            minHeight: 46,
                          }}
                          placeholder="Write overall order comments (e.g. Serve starters first, make all Karahi medium spicy, VIP table)..."
                          placeholderTextColor="#94A3B8"
                          value={orderNotes}
                          onChangeText={setOrderNotes}
                          multiline
                        />
                      </View>
                    </>
                  )}
                </ScrollView>
              </View>

              {/* RIGHT SIDE OF FULL-PAGE CART: Large Financial Summary & Big Action Buttons */}
              <View style={[styles.ticketFooter, isLandscape && { width: 420, borderTopWidth: 0, justifyContent: 'space-between', padding: 20, backgroundColor: '#F8FAFC' }]}>
                {/* Estimated Kitchen Preparation Time Banner */}
                {cart.length > 0 && (
                  <View
                    style={{
                      backgroundColor: '#FFFBEB',
                      borderWidth: 1.5,
                      borderColor: '#F59E0B',
                      borderRadius: 12,
                      padding: 12,
                      gap: 4,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="time" size={18} color="#B45309" />
                        <Text style={{ fontSize: 13, fontWeight: '900', color: '#92400E' }}>
                          EST. KITCHEN PREP TIME
                        </Text>
                      </View>
                      <View
                        style={{
                          backgroundColor: '#B45309',
                          paddingHorizontal: 10,
                          paddingVertical: 3,
                          borderRadius: 8,
                        }}
                      >
                        <Text style={{ color: '#FFFFFF', fontSize: 13.5, fontWeight: '900' }}>
                          ~{cartPrepEstimate.totalPrepMins} Mins
                        </Text>
                      </View>
                    </View>
                    <Text style={{ fontSize: 11.5, color: '#B45309', fontWeight: '600' }} numberOfLines={2}>
                      {cartPrepEstimate.itemBreakdowns
                        .map((b) => `${b.qty}x ${b.name} (${b.prepMins}m)`)
                        .join(' • ')}
                    </Text>
                  </View>
                )}
                {!hidePrices && (
                  <View style={styles.summaryBox}>
                    <View style={styles.summaryLine}>
                      <Text style={styles.summaryLabel}>Subtotal</Text>
                      <Text style={styles.summaryVal}>Rs. {subTotal.toLocaleString()}</Text>
                    </View>

                    {/* Clean Unified 3-Button Adjustment Strip: Discount | Extra | Round Off */}
                    <View
                      style={{
                        flexDirection: 'row',
                        gap: 6,
                        marginVertical: 4,
                      }}
                    >
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => {
                          if (!requirePosPerm('canApplyCustomDiscount', 'apply custom discounts')) return;
                          setCustomDiscountInput(discountAmount);
                          setDiscountModalVisible(true);
                        }}
                        style={{
                          flex: 1,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 4,
                          paddingVertical: 7,
                          paddingHorizontal: 6,
                          borderRadius: 8,
                          backgroundColor: discountVal > 0 ? '#059669' : '#ECFDF5',
                          borderWidth: 1.2,
                          borderColor: discountVal > 0 ? '#047857' : '#10B981',
                        }}
                      >
                        <Ionicons
                          name="pricetag"
                          size={12}
                          color={discountVal > 0 ? '#FFFFFF' : '#059669'}
                        />
                        <Text
                          numberOfLines={1}
                          style={{
                            fontSize: 11,
                            fontWeight: '800',
                            color: discountVal > 0 ? '#FFFFFF' : '#047857',
                          }}
                        >
                          {discountVal > 0 ? `-Rs.${Math.round(discountVal).toLocaleString()}` : 'Discount'}
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => {
                          setRoundOffExpanded(false);
                          setExtraChargeExpanded((prev) => !prev);
                        }}
                        style={{
                          flex: 1,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 4,
                          paddingVertical: 7,
                          paddingHorizontal: 6,
                          borderRadius: 8,
                          backgroundColor: extraChargeVal > 0 || extraChargeExpanded ? '#D97706' : '#FFFBEB',
                          borderWidth: 1.2,
                          borderColor: extraChargeVal > 0 || extraChargeExpanded ? '#B45309' : '#F59E0B',
                        }}
                      >
                        <Ionicons
                          name={extraChargeExpanded ? 'chevron-up' : 'add-circle'}
                          size={12}
                          color={extraChargeVal > 0 || extraChargeExpanded ? '#FFFFFF' : '#D97706'}
                        />
                        <Text
                          numberOfLines={1}
                          style={{
                            fontSize: 11,
                            fontWeight: '800',
                            color: extraChargeVal > 0 || extraChargeExpanded ? '#FFFFFF' : '#B45309',
                          }}
                        >
                          {extraChargeVal > 0 ? `+Rs.${Math.round(extraChargeVal).toLocaleString()}` : 'Extra'}
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => {
                          setExtraChargeExpanded(false);
                          if (roundOffAmount === 0) {
                            applyRoundOffMode('smart');
                            setRoundOffExpanded(true);
                          } else {
                            setRoundOffExpanded((v) => !v);
                          }
                        }}
                        style={{
                          flex: 1,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 4,
                          paddingVertical: 7,
                          paddingHorizontal: 6,
                          borderRadius: 8,
                          backgroundColor: roundOffAmount !== 0 || roundOffExpanded ? '#52141C' : '#FDF2F4',
                          borderWidth: 1.2,
                          borderColor: roundOffAmount !== 0 || roundOffExpanded ? '#52141C' : '#BE123C',
                        }}
                      >
                        <Ionicons
                          name="swap-vertical"
                          size={12}
                          color={roundOffAmount !== 0 || roundOffExpanded ? '#F3D179' : '#9F1239'}
                        />
                        <Text
                          numberOfLines={1}
                          style={{
                            fontSize: 11,
                            fontWeight: '800',
                            color: roundOffAmount !== 0 || roundOffExpanded ? '#FFFFFF' : '#881337',
                          }}
                        >
                          {roundOffAmount !== 0
                            ? `${roundOffAmount < 0 ? '-' : '+'}Rs.${Math.abs(roundOffAmount).toLocaleString()}`
                            : 'Round Off'}
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {/* Active Adjustment Summary Lines (only shown when applied, keeping cart clean) */}
                    {discountVal > 0 && (
                      <View style={styles.summaryLine}>
                        <Text style={[styles.summaryLabel, { color: '#059669' }]}>
                          Discount{selectedEventCampaign ? ` (${selectedEventCampaign.title})` : ''}
                        </Text>
                        <Text style={[styles.summaryVal, { color: '#059669' }]}>
                          - Rs. {discountVal.toLocaleString()}
                        </Text>
                      </View>
                    )}

                    {extraChargeVal > 0 && (
                      <View style={styles.summaryLine}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1 }}>
                          <Text style={[styles.summaryLabel, { color: '#B45309' }]} numberOfLines={1}>
                            Extra{extraChargeReason.trim() ? ` (${extraChargeReason.trim()})` : ''}
                          </Text>
                          <TouchableOpacity
                            onPress={() => {
                              setExtraChargeAmount('0');
                              setExtraChargeReason('');
                              setExtraChargeExpanded(false);
                            }}
                          >
                            <Ionicons name="close-circle" size={14} color="#DC2626" />
                          </TouchableOpacity>
                        </View>
                        <Text style={[styles.summaryVal, { color: '#D97706' }]}>
                          + Rs. {extraChargeVal.toLocaleString()}
                        </Text>
                      </View>
                    )}

                    {extraChargeExpanded && (
                      <View style={styles.extraInlinePanel}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#92400E' }}>+ Rs.</Text>
                          <TextInput
                            style={styles.extraAmtInput}
                            keyboardType="numeric"
                            placeholder="0"
                            placeholderTextColor="#94A3B8"
                            value={extraChargeAmount === '0' ? '' : extraChargeAmount}
                            onChangeText={(txt) => setExtraChargeAmount(txt.replace(/[^0-9.]/g, ''))}
                          />
                          {[100, 200, 300, 500].map((amt) => (
                            <TouchableOpacity
                              key={amt}
                              style={styles.extraQuickChip}
                              onPress={() => setExtraChargeAmount(String((parseFloat(extraChargeAmount) || 0) + amt))}
                            >
                              <Text style={styles.extraQuickChipText}>+{amt}</Text>
                            </TouchableOpacity>
                          ))}
                          {extraChargeVal > 0 && (
                            <TouchableOpacity
                              style={[styles.extraQuickChip, { backgroundColor: '#FEE2E2', borderColor: '#FCA5A5' }]}
                              onPress={() => {
                                setExtraChargeAmount('0');
                                setExtraChargeReason('');
                              }}
                            >
                              <Text style={[styles.extraQuickChipText, { color: '#DC2626' }]}>Clear</Text>
                            </TouchableOpacity>
                          )}
                        </View>

                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                          {['Extra Rice', 'Extra Gravy', 'Extra Naan', 'Extra Drink', 'Special Extra'].map((preset) => {
                            const active = extraChargeReason.trim().toLowerCase() === preset.toLowerCase();
                            return (
                              <TouchableOpacity
                                key={preset}
                                style={[styles.extraReasonChip, active && styles.extraReasonChipActive]}
                                onPress={() => setExtraChargeReason(preset)}
                              >
                                <Text style={[styles.extraReasonChipText, active && { color: '#FFFFFF' }]}>{preset}</Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>

                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <TextInput
                            style={styles.extraReasonInput}
                            placeholder="Reason (e.g. Extra rice dalwae)..."
                            placeholderTextColor="#94A3B8"
                            value={extraChargeReason}
                            onChangeText={setExtraChargeReason}
                          />
                          <TouchableOpacity
                            style={styles.extraDoneBtn}
                            onPress={() => setExtraChargeExpanded(false)}
                          >
                            <Text style={styles.extraDoneBtnText}>Done</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    )}

                    {systemSettings.taxEnabled && (
                      <View style={styles.summaryLine}>
                        <Text style={styles.summaryLabel}>
                          {systemSettings.taxLabel || 'GST'} ({systemSettings.taxRatePercent || 0}%)
                        </Text>
                        <Text style={styles.summaryVal}>Rs. {Math.round(tax).toLocaleString()}</Text>
                      </View>
                    )}

                    {orderType === 'delivery' && (
                      <View style={styles.summaryLine}>
                        <Text style={styles.summaryLabel}>Delivery Fee</Text>
                        <Text style={styles.summaryVal}>Rs. {deliveryCharges.toLocaleString()}</Text>
                      </View>
                    )}

                    {roundOffAmount !== 0 && (
                      <View style={styles.summaryLine}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                          <Text style={styles.summaryLabel}>Round Off</Text>
                          <TouchableOpacity
                            onPress={() => {
                              applyRoundOffMode('clear');
                              setRoundOffExpanded(false);
                            }}
                          >
                            <Ionicons name="close-circle" size={14} color="#DC2626" />
                          </TouchableOpacity>
                        </View>
                        <Text
                          style={[
                            styles.summaryVal,
                            roundOffAmount < 0 && { color: '#059669' },
                            roundOffAmount > 0 && { color: '#B45309' },
                          ]}
                        >
                          {`${roundOffAmount < 0 ? '- ' : '+ '}Rs. ${Math.abs(roundOffAmount).toLocaleString()}`}
                        </Text>
                      </View>
                    )}

                    {roundOffExpanded && (
                      <View style={styles.roundOffChipsRow}>
                        {[
                          { key: 'to10' as const, label: 'Nearest 10' },
                          { key: 'down10' as const, label: 'Down 10' },
                          { key: 'down50' as const, label: 'Down 50' },
                          { key: 'down100' as const, label: 'Down 100' },
                        ].map((opt) => (
                          <TouchableOpacity
                            key={opt.key}
                            style={styles.roundOffQuickChip}
                            onPress={() => applyRoundOffMode(opt.key)}
                          >
                            <Text style={styles.roundOffQuickChipText}>{opt.label}</Text>
                          </TouchableOpacity>
                        ))}
                        {roundOffAmount !== 0 && (
                          <TouchableOpacity
                            style={[styles.roundOffQuickChip, { backgroundColor: '#FEE2E2', borderColor: '#FCA5A5' }]}
                            onPress={() => {
                              applyRoundOffMode('clear');
                              setRoundOffExpanded(false);
                            }}
                          >
                            <Text style={[styles.roundOffQuickChipText, { color: '#DC2626' }]}>Reset</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    )}

                    <View style={styles.grandTotalRow}>
                      <Text style={styles.grandTotalLabel}>TOTAL PAYABLE</Text>
                      <Text style={styles.grandTotalAmount}>
                        Rs. {Math.round(total).toLocaleString()}
                      </Text>
                    </View>
                  </View>
                )}

                {/* Clean Action Buttons */}
                {hidePrices ? (
                  <TouchableOpacity
                    style={[styles.primaryPayBtn, cart.length === 0 && { opacity: 0.5 }]}
                    onPress={sendToKitchen}
                    disabled={cart.length === 0}
                  >
                    <Ionicons name="paper-plane" size={17} color="#FFFFFF" />
                    <Text style={styles.primaryPayBtnText}>SEND ORDER TO KITCHEN (F8)</Text>
                  </TouchableOpacity>
                ) : (
                  <View style={{ gap: 8 }}>
                    {/* Secondary Actions Row: Send KOT & Print Unpaid Bill side-by-side */}
                    <View style={styles.secondaryActionsRow}>
                      {(() => {
                        const deltaPreview = buildCartDeltas();
                        const addCnt = deltaPreview.addedKotItems.reduce((s, i) => s + i.qty, 0);
                        const minCnt = deltaPreview.minusKotItems.reduce((s, i) => s + i.qty, 0);
                        const isAddDelta = deltaPreview.hasPriorSentOrder && addCnt > 0 && minCnt === 0;
                        const isCancelDelta = minCnt > 0 && addCnt === 0;
                        const isBothDelta = addCnt > 0 && minCnt > 0;
                        const btnLabel = isBothDelta
                          ? `ADD +${addCnt} / CANCEL -${minCnt} KOT (F8)`
                          : isCancelDelta
                            ? `Send CANCEL KOT (-${minCnt}) (F8)`
                            : isAddDelta
                              ? `Send ADD KOT (+${addCnt}) (F8)`
                              : 'Send KOT (F8)';
                        return (
                          <TouchableOpacity
                            style={[
                              styles.secActionBtn,
                              styles.secActionKot,
                              isAddDelta && { backgroundColor: '#DCFCE7', borderColor: '#16A34A' },
                              (isCancelDelta || isBothDelta) && { backgroundColor: '#FEE2E2', borderColor: '#DC2626' },
                              ((cart.length === 0 && loadedCart.length === 0) || (role !== 'admin' && !can('posCanSendKot'))) && { opacity: 0.5 },
                            ]}
                            onPress={sendToKitchen}
                            disabled={cart.length === 0 && loadedCart.length === 0}
                          >
                            <Ionicons
                              name={isCancelDelta ? 'close-circle' : isAddDelta ? 'add-circle' : 'flame'}
                              size={15}
                              color={isCancelDelta || isBothDelta ? '#B91C1C' : isAddDelta ? '#15803D' : '#B45309'}
                            />
                            <Text
                              style={[
                                styles.secActionKotText,
                                isAddDelta && { color: '#15803D' },
                                (isCancelDelta || isBothDelta) && { color: '#B91C1C' },
                              ]}
                            >
                              {btnLabel}
                            </Text>
                          </TouchableOpacity>
                        );
                      })()}

                      {(role === 'admin' || can('posCanPrintUnpaidBill')) && (
                        <TouchableOpacity
                          style={[
                            styles.secActionBtn,
                            styles.secActionSlip,
                            cart.length === 0 && loadedCart.length === 0 && { opacity: 0.5 },
                          ]}
                          onPress={handlePrintUnpaidBill}
                          disabled={cart.length === 0 && loadedCart.length === 0}
                        >
                          <Ionicons name="print-outline" size={15} color="#475569" />
                          <Text style={styles.secActionSlipText}>Pending / Temp Bill</Text>
                        </TouchableOpacity>
                      )}

                      <TouchableOpacity
                        style={[
                          styles.secActionBtn,
                          {
                            flex: 0.72,
                            backgroundColor: '#EEF2FF',
                            borderColor: '#A5B4FC',
                          },
                          cart.length === 0 && { opacity: 0.5 },
                        ]}
                        onPress={handleHoldCurrentBill}
                        disabled={cart.length === 0}
                      >
                        <Ionicons name="pause-circle-outline" size={15} color="#4338CA" />
                        <Text style={[styles.secActionSlipText, { color: '#3730A3' }]}>Hold</Text>
                      </TouchableOpacity>
                    </View>

                    {/* Primary Checkout Button */}
                    <TouchableOpacity
                      style={[
                        styles.primaryPayBtn,
                        (cart.length === 0 || (role !== 'admin' && !can('posCanSettleBill'))) && { opacity: 0.5 },
                      ]}
                      onPress={openCheckout}
                      disabled={cart.length === 0}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Ionicons name="card" size={18} color="#24050A" />
                        <Text style={styles.primaryPayBtnText}>
                          COLLECT PAYMENT & PRINT BILL
                        </Text>
                      </View>
                      <View style={styles.payBtnF9Badge}>
                        <Text style={styles.payBtnF9Text}>F9</Text>
                      </View>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            </View>
          </View>
        )}

        {/* --------------------------------------------------------
            TAB 3 (RUNNING KDS & PENDING BILLS): FULL-PAGE VIEW WITH PREP TIME & LIVE COUNTDOWN
            -------------------------------------------------------- */}
        {mobileTab === 'running' && (
          <View style={{ flex: 1, backgroundColor: '#F8FAFC', padding: 16 }}>
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 14,
                gap: 10,
              }}
            >
              <View>
                <Text style={{ fontSize: 18, fontWeight: '900', color: '#0F172A' }}>
                  Running Kitchen Orders & Pending Bills ({activeRunningTickets.length} Active{posVisibleRunningTickets.length > activeRunningTickets.length ? ` • ${posVisibleRunningTickets.length - activeRunningTickets.length} Dispatched` : ''})
                </Text>
                <Text style={{ fontSize: 13, color: '#64748B', fontWeight: '600' }}>
                  Live second-by-second kitchen preparation countdown timer for all active orders
                </Text>
              </View>

              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                <View style={[styles.modalSearchBox, { minWidth: 240, backgroundColor: '#FFFFFF' }]}>
                  <Ionicons name="search" size={16} color="#94A3B8" />
                  <TextInput
                    style={[styles.modalSearchInput, Platform.OS === 'web' && ({ outlineStyle: 'none' } as any)]}
                    placeholder="Search table, ticket or dish..."
                    value={pendingOrderSearchQuery}
                    onChangeText={setPendingOrderSearchQuery}
                  />
                </View>
                {posVisibleRunningTickets.length > 0 && (role === 'admin' || can('posCanDismissTicket')) && (
                  <TouchableOpacity
                    style={[styles.filterChip, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5', paddingVertical: 9 }]}
                    onPress={handleClearAllOrphanTickets}
                  >
                    <Text style={[styles.filterChipText, { color: '#DC2626' }]}>Clear All Running</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>

            <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 40 }}>
              {/* Dedicated Takeaway Pending Bills & KOT Section inside Running Tab */}
              {activePendingTakeaways.length > 0 && (
                <View
                  style={{
                    backgroundColor: '#FFFBEB',
                    borderRadius: 14,
                    borderWidth: 1.5,
                    borderColor: '#F59E0B',
                    padding: 14,
                    gap: 10,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="bag-handle" size={20} color="#B45309" />
                      <Text style={{ fontSize: 16, fontWeight: '900', color: '#78350F' }}>
                        Takeaway Pending Bills & Orders ({activePendingTakeaways.length})
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={{
                        backgroundColor: '#52141C',
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 8,
                      }}
                      onPress={handleStartNewTakeaway}
                    >
                      <Text style={{ color: '#F3D179', fontSize: 12, fontWeight: '900' }}>+ New Takeaway</Text>
                    </TouchableOpacity>
                  </View>

                  {activePendingTakeaways
                    .filter((tw) => {
                      const q = pendingOrderSearchQuery.toLowerCase().trim();
                      if (!q) return true;
                      return (
                        tw.customerName.toLowerCase().includes(q) ||
                        (tw.pendingBillId && tw.pendingBillId.toLowerCase().includes(q)) ||
                        (tw.items || []).some((i) => i.name.toLowerCase().includes(q))
                      );
                    })
                    .map((tw) => {
                      const linkedTickets = tickets.filter(
                        (tk) => tk && !tk.isSettled && (tk.tableId === tw.id || (tw.ticketIds || []).includes(tk.id))
                      );
                      const kdsStatus = linkedTickets.length > 0
                        ? (linkedTickets.every((k) => k.status === 'served')
                          ? 'DISPATCHED'
                          : linkedTickets.every((k) => k.status === 'ready' || k.status === 'served')
                            ? 'READY'
                            : linkedTickets.some((k) => k.status === 'cooking')
                              ? 'COOKING'
                              : 'KOT PENDING')
                        : null;
                      const minsAgo = Math.max(0, Math.floor((nowTick - (tw.createdAt || nowTick)) / 60000));
                      return (
                        <View
                          key={tw.id}
                          style={{
                            backgroundColor: '#FFFFFF',
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: tw.isBillPrinted ? '#F59E0B' : '#FDE68A',
                            padding: 12,
                            gap: 8,
                          }}
                        >
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F172A' }}>
                                👤 {tw.customerName}
                              </Text>
                              {tw.isBillPrinted && (
                                <View style={{ backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text style={{ fontSize: 11, fontWeight: '900', color: '#92400E' }}>
                                    TEMP BILL{tw.pendingBillId ? ` • ${tw.pendingBillId}` : ''}
                                  </Text>
                                </View>
                              )}
                              {tw.hasKotSent && (
                                <View style={{ backgroundColor: kdsStatus === 'READY' ? '#DCFCE7' : '#EFF6FF', borderWidth: 1, borderColor: kdsStatus === 'READY' ? '#22C55E' : '#93C5FD', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text style={{ fontSize: 11, fontWeight: '900', color: kdsStatus === 'READY' ? '#15803D' : '#1D4ED8' }}>
                                    {kdsStatus || 'KOT SENT'}
                                  </Text>
                                </View>
                              )}
                              <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B' }}>
                                🕒 {formatOrderClockTime(tw.createdAt)} ({minsAgo === 0 ? 'Just now' : `${minsAgo}m ago`})
                              </Text>
                              {!hidePrices && (
                                <Text style={{ fontSize: 16, fontWeight: '900', color: '#52141C' }}>
                                  • Rs. {Math.round(tw.total || 0).toLocaleString()}
                                </Text>
                              )}
                            </View>

                            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                              <TouchableOpacity
                                style={[styles.runningActionBtn, { paddingHorizontal: 10, height: 34, flexDirection: 'row', gap: 5 }]}
                                onPress={() => handleReprintPendingTakeawayBill(tw)}
                              >
                                <Ionicons name="print-outline" size={14} color="#334155" />
                                <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Temp Bill</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={[styles.runningActionBtn, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE', paddingHorizontal: 12, height: 34 }]}
                                onPress={() => handleLoadPendingTakeaway(tw, false)}
                              >
                                <Text style={{ fontSize: 12, fontWeight: '900', color: '#1D4ED8' }}>Open / Edit</Text>
                              </TouchableOpacity>
                              {!hidePrices && (
                                <TouchableOpacity
                                  style={[styles.runningActionBtn, { backgroundColor: '#52141C', borderColor: '#52141C', paddingHorizontal: 14, height: 34 }]}
                                  onPress={() => handleLoadPendingTakeaway(tw, true)}
                                >
                                  <Text style={{ fontSize: 12, fontWeight: '900', color: '#F3D179' }}>Pay & Settle</Text>
                                </TouchableOpacity>
                              )}
                              {(role === 'admin' || can('posCanDismissTicket')) && (
                                <TouchableOpacity
                                  style={[styles.runningActionBtn, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5', paddingHorizontal: 9, height: 34 }]}
                                  onPress={() => handleCancelPendingTakeaway(tw)}
                                >
                                  <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#DC2626' }}>Cancel</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          </View>

                          <Text style={{ fontSize: 13, fontWeight: '700', color: '#334155' }} numberOfLines={2}>
                            {(tw.items || []).map((it) => `${it.qty}x ${it.name}`).join(', ')}
                            {(tw.extraCharge || 0) > 0 ? `  •  +Rs. ${(tw.extraCharge || 0).toLocaleString()} (${tw.extraChargeReason || 'Extra'})` : ''}
                          </Text>
                        </View>
                      );
                    })}
                </View>
              )}

              {posVisibleRunningTickets
                .filter((t) => {
                  const q = pendingOrderSearchQuery.toLowerCase().trim();
                  if (!q) return true;
                  return (
                    t.id.toLowerCase().includes(q) ||
                    (t.tableName && t.tableName.toLowerCase().includes(q)) ||
                    t.items.some((i) => i.name.toLowerCase().includes(q))
                  );
                })
                .map((t) => {
                  const tSub = t.items.reduce((s, i) => s + i.price * i.qty, 0);
                  const prepEst = estimateOrderPrepTime(t.items, menuItems, t.timePlaced, nowTick);
                  const isServed = t.status === 'served';
                  const isReady = t.status === 'ready' || isServed;
                  const isOverdue = !isReady && prepEst.remainingSeconds === 0 && prepEst.elapsedSeconds >= prepEst.totalPrepSeconds;

                  return (
                    <View
                      key={t.id}
                      style={{
                        backgroundColor: '#FFFFFF',
                        borderRadius: 14,
                        borderWidth: 1.5,
                        borderColor: isServed ? '#94A3B8' : isReady ? '#22C55E' : isOverdue ? '#EF4444' : '#E2E8F0',
                        padding: 16,
                        gap: 12,
                      }}
                    >
                      {/* Top Row: Table / Order Name + Status + Total Prep & Remaining Countdown */}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F172A' }}>
                            {t.tableName || t.tableId?.toUpperCase() || 'TAKEAWAY'}
                          </Text>
                          <View
                            style={{
                              backgroundColor: isServed ? '#E2E8F0' : isReady ? '#DCFCE7' : '#FEF3C7',
                              paddingHorizontal: 10,
                              paddingVertical: 4,
                              borderRadius: 8,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 12,
                                fontWeight: '900',
                                color: isServed ? '#334155' : isReady ? '#15803D' : '#B45309',
                              }}
                            >
                              {isServed ? 'DISPATCHED / SERVED' : (t.status || 'pending').toUpperCase()}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: '#334155' }}>
                            {t.unifiedOrderSeq || t.kitchenKotSeq || t.juiceKotSeq
                              ? `KOT / INV #${t.unifiedOrderSeq || t.kitchenKotSeq || t.juiceKotSeq}`
                              : `Ticket #${t.id.slice(-5)}`}
                            {t.timePlaced ? ` • 🕒 ${formatOrderClockTime(t.timePlaced)}` : ''}
                          </Text>
                          {(() => {
                            const hasM = (t.items || []).some((it) => (it.station || 'main') === 'main');
                            const hasJ = (t.items || []).some((it) => it.station === 'juice');
                            const dMain = t.kotDelivery?.main;
                            const dJuice = t.kotDelivery?.juice;
                            const srvAck = Boolean(t.kotDelivery?.serverAckAt || t.unifiedOrderSeq || t.kitchenKotSeq || t.juiceKotSeq);
                            return (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <View
                                  style={{
                                    backgroundColor: srvAck ? '#ECFDF5' : '#FEF3C7',
                                    borderWidth: 1,
                                    borderColor: srvAck ? '#6EE7B7' : '#FCD34D',
                                    paddingHorizontal: 7,
                                    paddingVertical: 2,
                                    borderRadius: 6,
                                  }}
                                >
                                  <Text style={{ fontSize: 11, fontWeight: '800', color: srvAck ? '#047857' : '#B45309' }}>
                                    {srvAck ? '📡 Server OK ✓' : '⏳ Sending...'}
                                  </Text>
                                </View>
                                {isCashierOnlyPrintStatus && hasM && (
                                  <View
                                    style={{
                                      backgroundColor: dMain?.status === 'printed' ? '#DCFCE7' : dMain?.status === 'retrying' ? '#FEE2E2' : '#EFF6FF',
                                      borderWidth: 1,
                                      borderColor: dMain?.status === 'printed' ? '#4ADE80' : dMain?.status === 'retrying' ? '#FCA5A5' : '#BFDBFE',
                                      paddingHorizontal: 7,
                                      paddingVertical: 2,
                                      borderRadius: 6,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 11,
                                        fontWeight: '800',
                                        color: dMain?.status === 'printed' ? '#15803D' : dMain?.status === 'retrying' ? '#B91C1C' : '#1D4ED8',
                                      }}
                                    >
                                      {dMain?.status === 'printed'
                                        ? '🍳 Kitchen Printed ✓'
                                        : dMain?.status === 'retrying'
                                          ? '⚠️ Kitchen Retry'
                                          : '⏳ Kitchen Queued'}
                                    </Text>
                                  </View>
                                )}
                                {isCashierOnlyPrintStatus && hasJ && (
                                  <View
                                    style={{
                                      backgroundColor: dJuice?.status === 'printed' ? '#DCFCE7' : dJuice?.status === 'retrying' ? '#FEE2E2' : '#EFF6FF',
                                      borderWidth: 1,
                                      borderColor: dJuice?.status === 'printed' ? '#4ADE80' : dJuice?.status === 'retrying' ? '#FCA5A5' : '#BFDBFE',
                                      paddingHorizontal: 7,
                                      paddingVertical: 2,
                                      borderRadius: 6,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 11,
                                        fontWeight: '800',
                                        color: dJuice?.status === 'printed' ? '#15803D' : dJuice?.status === 'retrying' ? '#B91C1C' : '#1D4ED8',
                                      }}
                                    >
                                      {dJuice?.status === 'printed'
                                        ? '🍹 Juice Printed ✓'
                                        : dJuice?.status === 'retrying'
                                          ? '⚠️ Juice Retry'
                                          : '⏳ Juice Queued'}
                                    </Text>
                                  </View>
                                )}
                              </View>
                            );
                          })()}
                          {!hidePrices && (
                            <Text style={{ fontSize: 16, fontWeight: '900', color: '#52141C' }}>
                              • Rs. {tSub.toLocaleString()}
                            </Text>
                          )}
                        </View>

                        {/* Action Buttons */}
                        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                          {(() => {
                            const sourceTbl = t.tableId ? tables.find((tbl) => tbl.id === t.tableId) : undefined;
                            if (!sourceTbl) return null;
                            return (
                              <TouchableOpacity
                                style={[
                                  styles.runningActionBtn,
                                  { backgroundColor: '#52141C', borderColor: '#D4AF37', paddingHorizontal: 12, height: 38, flexDirection: 'row', gap: 5 },
                                ]}
                                onPress={() => setMovingSourceTable(sourceTbl)}
                              >
                                <Ionicons name="swap-horizontal" size={15} color="#F3D179" />
                                <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#F3D179' }}>Move Table</Text>
                              </TouchableOpacity>
                            );
                          })()}
                          <TouchableOpacity
                            style={[styles.runningActionBtn, { paddingHorizontal: 12, height: 38, flexDirection: 'row', gap: 6 }]}
                            onPress={() => handlePrintPendingSlipForTicket(t)}
                          >
                            <Ionicons name="print-outline" size={16} color="#334155" />
                            <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#334155' }}>Print Slip</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[styles.runningActionBtn, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE', paddingHorizontal: 14, height: 38 }]}
                            onPress={() => handleCreateBillFromTicket(t, false)}
                          >
                            <Text style={{ fontSize: 13, fontWeight: '900', color: '#1D4ED8' }}>Load in Cart</Text>
                          </TouchableOpacity>
                          {!hidePrices && !t.isSettled && (
                            <TouchableOpacity
                              style={[styles.runningActionBtn, { backgroundColor: '#52141C', borderColor: '#52141C', paddingHorizontal: 16, height: 38 }]}
                              onPress={() => handleCreateBillFromTicket(t, true)}
                            >
                              <Text style={{ fontSize: 13, fontWeight: '900', color: '#F3D179' }}>Settle & Pay Bill</Text>
                            </TouchableOpacity>
                          )}
                          {(role === 'admin' || can('posCanDismissTicket')) && (
                            <TouchableOpacity
                              style={[styles.runningActionBtn, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5', height: 32, paddingHorizontal: 9, flexDirection: 'row', gap: 4 }]}
                              onPress={() => handleCancelRunningOrder(t.id)}
                            >
                              <Ionicons name="close-circle" size={13} color="#DC2626" />
                              <Text style={{ fontSize: 11, fontWeight: '900', color: '#DC2626' }}>Cancel</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      </View>

                      {/* Kitchen Preparation Time & Live Progress Box */}
                      <View
                        style={{
                          backgroundColor: isReady ? '#F0FDF4' : isOverdue ? '#FEF2F2' : '#FFFBEB',
                          borderRadius: 10,
                          padding: 12,
                          borderWidth: 1,
                          borderColor: isReady ? '#BBF7D0' : isOverdue ? '#FECACA' : '#FDE68A',
                          gap: 8,
                        }}
                      >
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Ionicons
                              name={isReady ? 'checkmark-circle' : 'stopwatch'}
                              size={20}
                              color={isReady ? '#15803D' : isOverdue ? '#DC2626' : '#B45309'}
                            />
                            <Text
                              style={{
                                fontSize: 14,
                                fontWeight: '900',
                                color: isReady ? '#15803D' : isOverdue ? '#DC2626' : '#92400E',
                              }}
                            >
                              Total Kitchen Prep Time: {prepEst.totalPrepMins} Mins • Elapsed: {prepEst.elapsedText}
                            </Text>
                          </View>

                          <View
                            style={{
                              backgroundColor: isServed ? '#475569' : isReady ? '#16A34A' : isOverdue ? '#DC2626' : '#D97706',
                              paddingHorizontal: 14,
                              paddingVertical: 6,
                              borderRadius: 8,
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <Ionicons name={isReady ? 'checkmark-done' : 'timer-outline'} size={16} color="#FFFFFF" />
                            <Text
                              style={{
                                color: '#FFFFFF',
                                fontSize: 14,
                                fontWeight: '900',
                                fontVariant: ['tabular-nums'],
                              }}
                            >
                              {isServed
                                ? 'DISPATCHED FROM KITCHEN'
                                : isReady
                                  ? 'ORDER READY TO SERVE'
                                  : prepEst.remainingSeconds > 0
                                    ? `TIME LEFT: ${prepEst.countdownText}`
                                    : `OVERDUE (${prepEst.elapsedText} ELAPSED)`}
                            </Text>
                          </View>
                        </View>

                        {/* Live Visual Progress Bar */}
                        <View
                          style={{
                            height: 8,
                            backgroundColor: 'rgba(0,0,0,0.08)',
                            borderRadius: 4,
                            overflow: 'hidden',
                          }}
                        >
                          <View
                            style={{
                              width: `${isReady ? 100 : prepEst.progressPct}%`,
                              height: '100%',
                              backgroundColor: isReady ? '#16A34A' : isOverdue ? '#DC2626' : '#F59E0B',
                            }}
                          />
                        </View>

                        {/* Per-Dish Prep Time Breakdown with Live Second Countdown */}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                          {prepEst.itemBreakdowns.map((b, bIdx) => (
                            <View
                              key={bIdx}
                              style={{
                                backgroundColor: '#FFFFFF',
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: '#E2E8F0',
                              }}
                            >
                              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#1E293B', fontVariant: ['tabular-nums'] }}>
                                {b.qty}× {b.name}{' '}
                                <Text style={{ color: isReady || b.remainingSecs === 0 ? '#16A34A' : '#B45309', fontWeight: '900' }}>
                                  ({isReady || b.remainingSecs === 0 ? 'Ready' : `${b.countdown} left / ${b.prepMins}m`})
                                </Text>
                              </Text>
                            </View>
                          ))}
                        </View>
                      </View>
                    </View>
                  );
                })}

              {posVisibleRunningTickets.length === 0 && (
                <View style={{ alignItems: 'center', paddingVertical: 60 }}>
                  <Ionicons name="checkmark-done-circle-outline" size={54} color="#CBD5E1" />
                  <Text style={{ fontSize: 17, fontWeight: '900', color: '#475569', marginTop: 10 }}>
                    No Running Kitchen Orders Right Now
                  </Text>
                  <Text style={{ fontSize: 13.5, color: '#94A3B8', marginTop: 4 }}>
                    Orders dispatched via "Send KOT (F8)" will appear here with a live preparation countdown timer.
                  </Text>
                </View>
              )}
            </ScrollView>
          </View>
        )}
      </View>

      {/* Floating Bottom Bar on Menu Tab (Centered Pill on All Devices) to Jump to Full-Page Cart */}
      {mobileTab === 'menu' && totalCartQty > 0 && (
        <View pointerEvents="box-none" style={styles.mobileFloatingBarWrap}>
          <TouchableOpacity
            style={styles.mobileFloatingBar}
            onPress={() => setMobileTab('cart')}
            activeOpacity={0.9}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={styles.mobileFloatingQtyCircle}>
                <Text style={styles.mobileFloatingQtyText}>{totalCartQty}</Text>
              </View>
              <Text style={styles.mobileFloatingLabel}>
                View Cart ({totalCartQty} {totalCartQty === 1 ? 'Item' : 'Items'})
              </Text>
            </View>
            <View style={styles.mobileFloatingDivider} />
            <Text style={styles.mobileFloatingTotal}>
              {hidePrices ? `Open Cart ➔` : `Rs. ${Math.round(total).toLocaleString()} • Open ➔`}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ========================================================
          MODAL 1: TABLE & CABIN SELECTION
          ======================================================== */}
      <Modal visible={tableModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 820, maxHeight: '88%' }]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Select Dining Table or Majlis Cabin</Text>
                <Text style={styles.modalSub}>
                  {filteredModalTables.length} seating units shown
                  {assignedCashierFloors.length > 0 ? `  •  Assigned: ${assignedCashierFloors.join(', ')}` : ''}
                </Text>
              </View>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setTableModalVisible(false)}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            {/* Filters Bar */}
            <View style={styles.tableModalFilters}>
              {/* Floor Tabs */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {(availableFloors.length > 1 ? ['All', ...availableFloors] : availableFloors).map((fl) => {
                  const active =
                    tableModalFloor.toLowerCase() === fl.toLowerCase() ||
                    (availableFloors.length === 1 && tableModalFloor === 'All');
                  return (
                    <TouchableOpacity
                      key={fl}
                      style={[styles.filterChip, active && styles.filterChipActive]}
                      onPress={() => setTableModalFloor(fl)}
                    >
                      <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                        {fl === 'All' ? (assignedCashierFloors.length > 0 ? 'My Floors' : 'All Floors') : fl}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {/* Search + Status & Seating Type */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <View style={[styles.modalSearchBox, { flex: 1, minWidth: 180 }]}>
                  <Ionicons name="search" size={15} color="#94A3B8" />
                  <TextInput
                    style={[styles.modalSearchInput, Platform.OS === 'web' && ({ outlineStyle: 'none' } as any)]}
                    placeholder="Search table or cabin..."
                    value={tableSearchQuery}
                    onChangeText={setTableSearchQuery}
                  />
                </View>

                {(['all', 'available', 'occupied', 'reserved'] as const).map((st) => {
                  const active = tableModalStatus === st;
                  const count =
                    st === 'all'
                      ? scopedTablesForUser.length
                      : st === 'occupied'
                        ? scopedTablesForUser.filter((x) => x.status === 'occupied' || x.status === 'billed').length
                        : scopedTablesForUser.filter((x) => x.status === st).length;
                  return (
                    <TouchableOpacity
                      key={st}
                      style={[
                        styles.filterChip,
                        active && styles.filterChipActive,
                        st === 'reserved' && !active && count > 0 && { borderColor: '#C4B5FD', backgroundColor: '#FAF5FF' },
                      ]}
                      onPress={() => setTableModalStatus(st)}
                    >
                      <Text
                        style={[
                          styles.filterChipText,
                          active && styles.filterChipTextActive,
                          st === 'reserved' && !active && count > 0 && { color: '#6D28D9' },
                        ]}
                      >
                        {st.charAt(0).toUpperCase() + st.slice(1)} ({count})
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <ScrollView contentContainerStyle={styles.tableGridWrap}>
              {filteredModalTables.map((t) => {
                const isSelected = selectedTableId === t.id;
                const isBusy = t.status === 'occupied' || t.status === 'billed';
                const isReserved = t.status === 'reserved';
                const res = findTableReservation(t, reservations, ['confirmed', 'seated']);
                const isGroup = isGroupReservation(res);
                const primaryTable = t.mergedInto ? tables.find((x) => x.id === t.mergedInto) : undefined;
                const sType = getTableSeatingType(t);
                const tTickets = tickets.filter((tk) => tk.tableId === t.id);
                const runningBill =
                  t.billTotal ||
                  tTickets.reduce(
                    (sum, tk) => sum + tk.items.reduce((s, i) => s + i.price * i.qty, 0),
                    0
                  );

                const onPickTable = () => {
                  if (isReserved && res && res.status === 'confirmed') {
                    const msg = `${t.name} is RESERVED for ${res.customerName} (${res.guestsCount} Guests at ${res.timeSlot}${res.occasion ? ` • ${res.occasion}` : ''
                      }).\n\nCheck-in & seat this ${isGroup ? 'group arrangement' : 'reservation'} now and open order on ${primaryTable ? primaryTable.name : t.name
                      }?`;
                    const proceed = () => {
                      seatReservation(res.id);
                      broadcastImmediately();
                      handleTableSelect(res.tableId || t.id);
                    };
                    if (Platform.OS === 'web') {
                      if (window.confirm(msg)) proceed();
                    } else {
                      Alert.alert('Reserved Table Check-In', msg, [
                        { text: 'Cancel', style: 'cancel' },
                        { text: 'Seat & Open Order', onPress: proceed },
                      ]);
                    }
                    return;
                  }
                  // If tapping a secondary joined table of a seated group, route to the primary table so all items stay on one unified bill
                  handleTableSelect(primaryTable ? primaryTable.id : t.id);
                };

                return (
                  <TouchableOpacity
                    key={t.id}
                    style={[
                      styles.tablePickerCard,
                      isBusy && styles.tablePickerCardBusy,
                      isReserved && { borderColor: '#A855F7', backgroundColor: '#FAF5FF' },
                      isSelected && styles.tablePickerCardSelected,
                    ]}
                    onPress={onPickTable}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                        <SeatingTypeIcon
                          type={sType}
                          size={16}
                          color={isReserved ? '#7C3AED' : isBusy ? '#DC2626' : '#15803D'}
                        />
                        <Text style={styles.tablePickerName} numberOfLines={1}>{t.name}</Text>
                      </View>
                      <View
                        style={[
                          styles.tableStatusDot,
                          { backgroundColor: isReserved ? '#7C3AED' : isBusy ? '#DC2626' : '#16A34A' },
                        ]}
                      />
                    </View>
                    <Text style={styles.tablePickerMeta}>
                      {getTableFloor(t)} • {t.seats} Seats
                    </Text>
                    {isReserved && res ? (
                      <View style={{ marginTop: 4, gap: 2 }}>
                        <Text style={{ fontSize: 11, fontWeight: '900', color: '#6D28D9' }} numberOfLines={1}>
                          {isGroup ? `GROUP • ${res.guestsCount}G` : `RESERVED • ${res.guestsCount}G`} • {res.timeSlot}
                        </Text>
                        <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#4C1D95' }} numberOfLines={1}>
                          {res.customerName}
                          {primaryTable ? ` (Joined ${primaryTable.name})` : getReservationTableCount(res) > 1 ? ` (${getReservationTableCount(res)} units)` : ''}
                        </Text>
                      </View>
                    ) : (
                      <Text
                        style={[
                          styles.tablePickerStatus,
                          { color: isBusy ? '#DC2626' : '#15803D' },
                        ]}
                        numberOfLines={2}
                      >
                        {primaryTable
                          ? `Joined with ${primaryTable.name}${res && isGroup ? ` (${res.guestsCount}G)` : ''}`
                          : t.status === 'billed' && !t.isPaid
                            ? !hidePrices && runningBill > 0
                              ? `TEMP BILL • Rs. ${runningBill.toLocaleString()}`
                              : 'Temp / Pending Bill'
                            : isBusy
                              ? !hidePrices && runningBill > 0
                                ? `${res && isGroup ? `Group ${res.guestsCount}G • ` : ''}Occupied • Rs. ${runningBill.toLocaleString()}`
                                : res && isGroup
                                  ? `Seated Group • ${res.guestsCount} Guests`
                                  : 'Occupied'
                              : 'Available'}
                      </Text>
                    )}
                    {isBusy && !primaryTable && (
                      <TouchableOpacity
                        style={{
                          marginTop: 6,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 4,
                          backgroundColor: '#52141C',
                          borderWidth: 1,
                          borderColor: '#D4AF37',
                          borderRadius: 7,
                          paddingVertical: 5,
                          paddingHorizontal: 8,
                        }}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          setTableModalVisible(false);
                          setMovingSourceTable(t);
                        }}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="swap-horizontal" size={12} color="#F3D179" />
                        <Text style={{ fontSize: 11, fontWeight: '900', color: '#F3D179' }}>Move Table</Text>
                      </TouchableOpacity>
                    )}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 2: CUSTOMER SELECTION & REGISTRATION
          ======================================================== */}
      <Modal visible={customerModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 540 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Customer Profile</Text>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setCustomerModalVisible(false)}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            {isCreatingNewCustomer ? (
              <View style={{ padding: 16, gap: 12 }}>
                <Text style={styles.inputLabel}>Full Name *</Text>
                <TextInput
                  style={styles.textInputField}
                  placeholder="Enter customer name"
                  value={customerName}
                  onChangeText={setCustomerName}
                />
                <Text style={styles.inputLabel}>Phone Number *</Text>
                <TextInput
                  style={styles.textInputField}
                  placeholder="03XX-XXXXXXX"
                  keyboardType="phone-pad"
                  value={customerPhone}
                  onChangeText={setCustomerPhone}
                />
                <Text style={styles.inputLabel}>Delivery Address</Text>
                <TextInput
                  style={[styles.textInputField, { height: 70 }]}
                  placeholder="House #, Street, Sector / Area"
                  multiline
                  value={customerAddress}
                  onChangeText={setCustomerAddress}
                />
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
                  <TouchableOpacity
                    style={[styles.modalSecBtn, { flex: 1 }]}
                    onPress={() => setIsCreatingNewCustomer(false)}
                  >
                    <Text style={styles.modalSecBtnText}>Back</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.modalPrimaryBtn, { flex: 1 }]}
                    onPress={handleSaveNewCustomer}
                  >
                    <Text style={styles.modalPrimaryBtnText}>Save & Select</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={{ padding: 16, gap: 12 }}>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={[styles.modalSearchBox, { flex: 1 }]}>
                    <Ionicons name="search" size={16} color="#94A3B8" />
                    <TextInput
                      style={styles.modalSearchInput}
                      placeholder="Search name or phone..."
                      value={customerSearchQuery}
                      onChangeText={setCustomerSearchQuery}
                    />
                  </View>
                  <TouchableOpacity
                    style={styles.modalPrimaryBtn}
                    onPress={() => {
                      setCustomerName('');
                      setCustomerPhone(customerSearchQuery);
                      setCustomerAddress('');
                      setIsCreatingNewCustomer(true);
                    }}
                  >
                    <Ionicons name="add" size={16} color="#FFFFFF" />
                    <Text style={styles.modalPrimaryBtnText}>New</Text>
                  </TouchableOpacity>
                </View>

                <ScrollView style={{ maxHeight: 340 }}>
                  {customers
                    .filter((c) => {
                      const q = customerSearchQuery.toLowerCase().trim();
                      return !q || c.name.toLowerCase().includes(q) || c.phone.includes(q);
                    })
                    .map((c) => (
                      <TouchableOpacity
                        key={c.id}
                        style={[
                          styles.custListRow,
                          selectedCustomerId === c.id && styles.custListRowActive,
                        ]}
                        onPress={() => {
                          setSelectedCustomerId(c.id);
                          if (orderType === 'takeaway') {
                            setTakeawayCustomerName(c.name);
                            setTakeawayNameError(false);
                          }
                          setCustomerModalVisible(false);
                        }}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={styles.custListName}>{c.name}</Text>
                          <Text style={styles.custListPhone}>
                            {c.phone} {c.address ? `• ${c.address}` : ''}
                          </Text>
                        </View>
                        <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
                      </TouchableOpacity>
                    ))}
                </ScrollView>
              </View>
            )}
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 3: VARIANT / PORTION SIZE PICKER
          ======================================================== */}
      <Modal visible={!!variantModalItem} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 440 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{variantModalItem?.name}</Text>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setVariantModalItem(null)}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>
            <View style={{ padding: 16, gap: 10 }}>
              <Text style={{ fontSize: 13, color: '#64748B', fontWeight: '600' }}>
                Select portion size / variant:
              </Text>
              {(variantModalItem?.variants || []).map((v) => (
                <TouchableOpacity
                  key={v.name}
                  style={styles.variantChoiceBtn}
                  onPress={() => handleVariantSelect(v)}
                >
                  <Text style={styles.variantChoiceName}>{v.name}</Text>
                  {!hidePrices && (
                    <Text style={styles.variantChoicePrice}>Rs. {v.price.toLocaleString()}</Text>
                  )}
                </TouchableOpacity>
              ))}
              <View style={{ marginTop: 6, gap: 6 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#475569' }}>
                  Optional Cooking Note / Comment for this Dish:
                </Text>
                <TextInput
                  style={styles.textInputField}
                  placeholder="e.g. Less spicy, extra sauce, no onion..."
                  placeholderTextColor="#94A3B8"
                  value={variantNoteDraft}
                  onChangeText={setVariantNoteDraft}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 3B: ITEM-WISE COOKING COMMENT & NOTE EDITOR
          ======================================================== */}
      <Modal visible={!!editingNoteItem} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 520 }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Dish Cooking Note / Comment</Text>
                <Text style={styles.modalSub}>{editingNoteItem?.name}</Text>
              </View>
              <TouchableOpacity
                style={styles.modalCloseBtn}
                onPress={() => {
                  setEditingNoteItem(null);
                  setNoteDraft('');
                }}
              >
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            <View style={{ padding: 16, gap: 12 }}>
              <Text style={styles.inputLabel}>Quick Kitchen & Bar Instructions (Tap to Toggle)</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
                {ITEM_NOTE_PRESETS.map((preset) => {
                  const active = hasCommaNoteToken(noteDraft, preset);
                  return (
                    <TouchableOpacity
                      key={preset}
                      style={{
                        paddingHorizontal: 11,
                        paddingVertical: 6,
                        borderRadius: 8,
                        backgroundColor: active ? '#52141C' : '#F8FAFC',
                        borderWidth: 1,
                        borderColor: active ? '#52141C' : '#CBD5E1',
                      }}
                      onPress={() => setNoteDraft((prev) => toggleCommaNoteToken(prev, preset))}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: '800',
                          color: active ? '#F3D179' : '#334155',
                        }}
                      >
                        {active ? `✓ ${preset}` : `+ ${preset}`}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={styles.inputLabel}>Custom Instruction for Chef / Barman</Text>
              <TextInput
                style={[styles.textInputField, { minHeight: 60 }]}
                placeholder="Type special cooking instruction for this item..."
                placeholderTextColor="#94A3B8"
                value={noteDraft}
                onChangeText={setNoteDraft}
                multiline
              />

              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
                {noteDraft.trim().length > 0 && (
                  <TouchableOpacity
                    style={[styles.modalSecBtn, { borderColor: '#FECACA', backgroundColor: '#FEF2F2' }]}
                    onPress={() => setNoteDraft('')}
                  >
                    <Text style={[styles.modalSecBtnText, { color: '#DC2626' }]}>Clear Note</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={styles.modalSecBtn}
                  onPress={() => {
                    setEditingNoteItem(null);
                    setNoteDraft('');
                  }}
                >
                  <Text style={styles.modalSecBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.modalPrimaryBtn} onPress={saveItemNote}>
                  <Ionicons name="checkmark-circle" size={16} color="#FFFFFF" />
                  <Text style={styles.modalPrimaryBtnText}>Save Dish Note</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 4: DISCOUNT & PROMO CAMPAIGN PICKER
          ======================================================== */}
      <Modal visible={discountModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 480 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Apply Discount or Promotion</Text>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setDiscountModalVisible(false)}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            <View style={{ padding: 16, gap: 14 }}>
              <Text style={styles.inputLabel}>Custom Discount Amount (Rs.)</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  style={[styles.textInputField, { flex: 1 }]}
                  keyboardType="numeric"
                  placeholder="0"
                  value={customDiscountInput}
                  onChangeText={setCustomDiscountInput}
                />
                <TouchableOpacity
                  style={styles.modalPrimaryBtn}
                  onPress={() => {
                    setSelectedEventCampaign(null);
                    setDiscountAmount(String(Math.max(0, parseFloat(customDiscountInput) || 0)));
                    setDiscountModalVisible(false);
                  }}
                >
                  <Text style={styles.modalPrimaryBtnText}>Apply</Text>
                </TouchableOpacity>
              </View>

              {/* Quick Percentage Buttons */}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {[5, 10, 15, 20].map((pct) => (
                  <TouchableOpacity
                    key={pct}
                    style={[styles.filterChip, { flex: 1, alignItems: 'center' }]}
                    onPress={() => {
                      const amt = Math.round((subTotal * pct) / 100);
                      setSelectedEventCampaign(null);
                      setDiscountAmount(String(amt));
                      setDiscountModalVisible(false);
                    }}
                  >
                    <Text style={styles.filterChipText}>{pct}% Off</Text>
                  </TouchableOpacity>
                ))}
              </View>

              {campaigns.filter((c) => c.status === 'active').length > 0 && (
                <>
                  <Text style={styles.inputLabel}>Active Promotional Campaigns</Text>
                  <ScrollView style={{ maxHeight: 200 }}>
                    {campaigns
                      .filter((c) => c.status === 'active')
                      .map((camp) => (
                        <TouchableOpacity
                          key={camp.id}
                          style={[
                            styles.custListRow,
                            selectedEventCampaign?.id === camp.id && styles.custListRowActive,
                          ]}
                          onPress={() => {
                            setSelectedEventCampaign(camp);
                            setDiscountModalVisible(false);
                          }}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={styles.custListName}>{camp.title}</Text>
                            <Text style={styles.custListPhone}>{camp.description || camp.type}</Text>
                          </View>
                          <Ionicons name="pricetag" size={16} color="#059669" />
                        </TouchableOpacity>
                      ))}
                  </ScrollView>
                </>
              )}

              {discountVal > 0 && (
                <TouchableOpacity
                  style={[styles.modalSecBtn, { borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' }]}
                  onPress={() => {
                    setSelectedEventCampaign(null);
                    setDiscountAmount('0');
                    setCustomDiscountInput('0');
                    setDiscountModalVisible(false);
                  }}
                >
                  <Text style={[styles.modalSecBtnText, { color: '#DC2626' }]}>Remove Discount</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 5: CLEAN FAST CHECKOUT & PAYMENT SETTLEMENT
          ======================================================== */}
      <Modal visible={checkoutModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 820 }]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Settle Bill & Print Receipt</Text>
                <Text style={styles.modalSub}>
                  {orderType.toUpperCase()}{' '}
                  {selectedTableObj ? `• ${selectedTableObj.name}` : ''}{' '}
                  {selectedCustomerObj ? `• ${selectedCustomerObj.name}` : ''}{' '}
                  {selectedServer ? `• Order Taker: ${selectedServer}` : ''}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {orderType === 'dine-in' && selectedTableId && totalCartQty > 1 && (
                  <TouchableOpacity
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 9,
                      backgroundColor: '#FEF3C7',
                      borderWidth: 1,
                      borderColor: '#F59E0B',
                    }}
                    onPress={() => {
                      const initMap: Record<string, number> = {};
                      cart.forEach((it) => {
                        initMap[it.id] = 0;
                      });
                      setSplitQtys(initMap);
                      setSplitPayMethod('cash');
                      setSplitBillModalVisible(true);
                    }}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="git-branch-outline" size={14} color="#B45309" />
                    <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#92400E' }}>Split Bill (Items)</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setCheckoutModalVisible(false)}>
                  <Ionicons name="close" size={20} color="#475569" />
                </TouchableOpacity>
              </View>
            </View>

            <View style={[styles.checkoutBody, isMobile && { flexDirection: 'column' }]}>
              {/* Left Column: Totals, Payment Method, Denomination Pills */}
              <View style={styles.checkoutLeftCol}>
                {/* Total Banner */}
                <View style={styles.checkoutTotalBanner}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.checkoutTotalLabel}>NET PAYABLE</Text>
                    <Text style={styles.checkoutTotalItems}>
                      {totalCartQty} items
                      {extraChargeVal > 0
                        ? ` • +Rs. ${extraChargeVal.toLocaleString()} (${extraChargeReason.trim() || 'Extra'})`
                        : ''}
                      {roundOffAmount !== 0
                        ? ` • Round Off ${roundOffAmount < 0 ? '-' : '+'}Rs. ${Math.abs(roundOffAmount).toLocaleString()}`
                        : ''}
                    </Text>
                    {cardPraTaxAmount > 0 && (
                      <View
                        style={{
                          marginTop: 5,
                          alignSelf: 'flex-start',
                          backgroundColor: 'rgba(59, 130, 246, 0.22)',
                          borderWidth: 1,
                          borderColor: 'rgba(147, 197, 253, 0.55)',
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 6,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#DBEAFE' }}>
                          💳 + {cardPraTaxLabel} ({cardPraTaxRatePercent}%): Rs. {cardPraTaxAmount.toLocaleString()}
                          {nonCardPaidSum > 0 ? ` (on Card Rs. ${Math.round(cardTaxBaseAmount).toLocaleString()})` : ''}
                        </Text>
                      </View>
                    )}
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 6 }}>
                    <Text style={styles.checkoutTotalValue}>
                      Rs. {Math.round(checkoutPayableTotal).toLocaleString()}
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <TouchableOpacity
                        style={styles.checkoutRoundOffBtn}
                        onPress={() => applyRoundOffMode(roundOffAmount === 0 ? 'smart' : 'down50')}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="swap-vertical-outline" size={11} color="#24050A" />
                        <Text style={styles.checkoutRoundOffBtnText}>
                          {roundOffAmount === 0 ? 'Round Off' : 'Round 50'}
                        </Text>
                      </TouchableOpacity>
                      {roundOffAmount !== 0 && (
                        <TouchableOpacity
                          style={[styles.checkoutRoundOffBtn, { backgroundColor: '#FEE2E2' }]}
                          onPress={() => applyRoundOffMode('clear')}
                        >
                          <Text style={[styles.checkoutRoundOffBtnText, { color: '#DC2626' }]}>Undo</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                </View>

                {/* Payment Lines */}
                {payments.map((p, idx) => {
                  const isKhataLine = p.type === 'staff_khata' || p.type === 'supplier_khata' || p.type === 'customer_khata';
                  return (
                  <View key={idx} style={styles.paymentLineCard}>
                    <View style={styles.paymentMethodTabs}>
                      {(['cash', 'card', 'online', 'khata'] as const).map((method) => {
                        const active = method === 'khata' ? isKhataLine : p.type === method;
                        return (
                          <TouchableOpacity
                            key={method}
                            style={[
                              styles.payMethodTab,
                              active && styles.payMethodTabActive,
                              method === 'khata' && active && { backgroundColor: '#B45309', borderColor: '#B45309' },
                            ]}
                            onPress={() => updatePayment(idx, 'type', method === 'khata' ? activeKhataSubTab : method)}
                          >
                            <Ionicons
                              name={
                                method === 'cash'
                                  ? 'cash-outline'
                                  : method === 'card'
                                    ? 'card-outline'
                                    : method === 'online'
                                      ? 'phone-portrait-outline'
                                      : 'book-outline'
                              }
                              size={14}
                              color={active ? '#FFFFFF' : method === 'khata' ? '#B45309' : '#475569'}
                            />
                            <Text
                              style={[
                                styles.payMethodTabText,
                                method === 'khata' && !active && { color: '#B45309' },
                                active && { color: '#FFFFFF' },
                              ]}
                            >
                              {method === 'khata' ? 'KHATA / CREDIT' : method.toUpperCase()}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
                      <Text style={{ fontSize: 13, fontWeight: '700', color: '#475569' }}>
                        {isKhataLine ? 'Khata Amount Rs.' : 'Tendered Rs.'}
                      </Text>
                      <TextInput
                        style={[styles.textInputField, { flex: 1, fontSize: 18, fontWeight: '900' }]}
                        keyboardType="numeric"
                        value={String(p.amount || '')}
                        onFocus={() => setActivePaymentIndex(idx)}
                        onChangeText={(val) => updatePayment(idx, 'amount', val)}
                      />
                      {payments.length > 1 && (
                        <TouchableOpacity
                          onPress={() => setPayments((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <Ionicons name="trash-outline" size={18} color="#DC2626" />
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                  );
                })}

                {/* Unified Khata / Credit Selector (Staff | Supplier Contra | Customer Udhaar) */}
                {isAnyKhataCheckout && (
                  <View style={styles.referenceCheckoutCard}>
                    {/* 3-Way Khata Type Switcher */}
                    <View style={{ flexDirection: 'row', gap: 6, marginBottom: 10 }}>
                      {(
                        [
                          { k: 'staff_khata', label: 'Staff Khata', icon: 'person-outline' },
                          { k: 'supplier_khata', label: 'Supplier Khata', icon: 'business-outline' },
                          { k: 'customer_khata', label: 'Customer Khata', icon: 'people-outline' },
                        ] as const
                      ).map((tab) => {
                        const sel = activeKhataSubTab === tab.k;
                        return (
                          <TouchableOpacity
                            key={tab.k}
                            onPress={() => {
                              setPayments((prev) => {
                                const idx = prev.findIndex(
                                  (x) => x.type === 'staff_khata' || x.type === 'supplier_khata' || x.type === 'customer_khata'
                                );
                                if (idx < 0) return prev;
                                return prev.map((x, i) => (i === idx ? { ...x, type: tab.k } : x));
                              });
                            }}
                            style={{
                              flex: 1,
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 4,
                              paddingVertical: 7,
                              paddingHorizontal: 6,
                              borderRadius: 8,
                              backgroundColor: sel ? '#52141C' : '#FFFFFF',
                              borderWidth: 1,
                              borderColor: sel ? '#52141C' : '#F59E0B',
                            }}
                          >
                            <Ionicons name={tab.icon} size={13} color={sel ? '#F3D179' : '#92400E'} />
                            <Text style={{ fontSize: 11, fontWeight: '900', color: sel ? '#F3D179' : '#78350F' }} numberOfLines={1}>
                              {tab.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>

                    {/* Drawer Cash = Rs. 0 Reassurance Banner */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#FEF3C7', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7, marginBottom: 8 }}>
                      <Ionicons name="shield-checkmark-outline" size={14} color="#92400E" />
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#78350F', flex: 1 }}>
                        {isSupplierKhataCheckout
                          ? 'Drawer Cash: Rs. 0 • Auto-deducts from Supplier Payable with exact INV# reference'
                          : isCustomerKhataCheckout
                            ? 'Drawer Cash: Rs. 0 • Posts to Customer Khata Ledger (Receivable)'
                            : 'Drawer Cash: Rs. 0 • Debits Staff Khata Ledger directly'}
                      </Text>
                    </View>

                    {isStaffKhataCheckout && (
                      <>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="person-circle" size={16} color="#B45309" />
                        <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#78350F' }}>
                          Select Hotel Staff (Direct Khata Ledger)
                        </Text>
                      </View>
                      {selectedStaffKhataObj && (
                        <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1, borderColor: '#F59E0B' }}>
                          <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#92400E' }}>
                            NO PASSWORD • KHATA
                          </Text>
                        </View>
                      )}
                    </View>

                    <TextInput
                      style={[styles.textInputField, { fontSize: 12.5, paddingVertical: 6, backgroundColor: '#FFFFFF', marginBottom: 8 }]}
                      placeholder="Search staff name or role (e.g. Qasim, Bilal, Kitchen)..."
                      placeholderTextColor="#94A3B8"
                      value={staffKhataSearch}
                      onChangeText={setStaffKhataSearch}
                    />

                    <ScrollView style={{ maxHeight: 145, marginBottom: 8 }} nestedScrollEnabled>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {filteredStaffForKhata.map((st) => {
                          const selected = selectedStaffKhataId === st.id;
                          return (
                            <TouchableOpacity
                              key={st.id}
                              style={[
                                styles.refHeadChip,
                                selected && styles.refHeadChipActive,
                              ]}
                              onPress={() => setSelectedStaffKhataId(st.id)}
                              activeOpacity={0.8}
                            >
                              <Ionicons
                                name={selected ? 'checkmark-circle' : 'person-outline'}
                                size={13}
                                color={selected ? '#F3D179' : '#92400E'}
                              />
                              <View>
                                <Text style={[styles.refHeadChipName, selected && { color: '#FFFFFF' }]}>
                                  {st.name}
                                </Text>
                                <Text style={[styles.refHeadChipSub, selected && { color: '#FDE68A' }]}>
                                  {st.designation || st.role}
                                </Text>
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </ScrollView>

                    {/* On-Spot Discount right inside Staff Khata checkout */}
                    <View style={{ backgroundColor: '#FFFFFF', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#FDE68A', marginBottom: 8, gap: 6 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#78350F' }}>
                          On-Spot Discount (Rs.)
                        </Text>
                        <TextInput
                          style={[styles.textInputField, { width: 110, fontSize: 13, fontWeight: '900', paddingVertical: 4, textAlign: 'right' }]}
                          keyboardType="numeric"
                          value={discountAmount === '0' ? '' : discountAmount}
                          placeholder="0"
                          placeholderTextColor="#94A3B8"
                          onChangeText={(v) => applySpotDiscount(parseFloat(v.replace(/[^0-9.]/g, '')) || 0)}
                        />
                      </View>
                      <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                        {[0, 10, 20, 50, 100].map((pct) => (
                          <TouchableOpacity
                            key={pct}
                            onPress={() => applySpotDiscount(pct === 0 ? 0 : Math.round((subTotal * pct) / 100))}
                            style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B' }}
                          >
                            <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#92400E' }}>
                              {pct === 0 ? 'Full' : `${pct}% Off`}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>

                    <TextInput
                      style={[styles.textInputField, { fontSize: 12.5, paddingVertical: 7, backgroundColor: '#FFFFFF' }]}
                      placeholder="Optional note (e.g. Lunch, Staff Tea, Dinner)..."
                      placeholderTextColor="#94A3B8"
                      value={staffKhataNote}
                      onChangeText={setStaffKhataNote}
                    />
                    <Text style={{ fontSize: 10.5, fontWeight: '600', color: '#92400E', marginTop: 6 }}>
                      • Included in Sales • Directly Debited to Employee Khata • Excluded from Cash Drawer
                    </Text>
                      </>
                    )}

                    {/* Supplier Khata (Contra Food Adjustment) */}
                    {isSupplierKhataCheckout && (
                      <>
                        <TextInput
                          style={[styles.textInputField, { fontSize: 12.5, paddingVertical: 6, backgroundColor: '#FFFFFF', marginBottom: 8 }]}
                          placeholder="Search supplier name, contact, or category..."
                          placeholderTextColor="#94A3B8"
                          value={supplierKhataSearch}
                          onChangeText={setSupplierKhataSearch}
                        />
                        <ScrollView style={{ maxHeight: 155, marginBottom: 8 }} nestedScrollEnabled>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {filteredSuppliersForKhata.map((sup) => {
                              const selected = selectedSupplierKhataId === sup.id;
                              const bal = Math.round(Number(sup.currentBalance || 0));
                              return (
                                <TouchableOpacity
                                  key={sup.id}
                                  style={[styles.refHeadChip, selected && styles.refHeadChipActive]}
                                  onPress={() => setSelectedSupplierKhataId(sup.id)}
                                  activeOpacity={0.8}
                                >
                                  <Ionicons
                                    name={selected ? 'checkmark-circle' : 'business-outline'}
                                    size={13}
                                    color={selected ? '#F3D179' : '#92400E'}
                                  />
                                  <View>
                                    <Text style={[styles.refHeadChipName, selected && { color: '#FFFFFF' }]}>
                                      {sup.name}
                                    </Text>
                                    <Text style={[styles.refHeadChipSub, selected && { color: '#FDE68A' }]}>
                                      Payable: Rs. {bal.toLocaleString()}
                                    </Text>
                                  </View>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        </ScrollView>
                        {selectedSupplierKhataObj && (() => {
                          const curBal = Math.round(Number(selectedSupplierKhataObj.currentBalance || 0));
                          const supPayAmt = Math.round(
                            payments
                              .filter((x) => x.type === 'supplier_khata')
                              .reduce((s, x) => s + Number(x.amount || 0), 0)
                          );
                          const nextBal = curBal - supPayAmt;
                          return (
                            <View style={{ backgroundColor: '#ECFDF5', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#6EE7B7', marginBottom: 8 }}>
                              <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#065F46' }}>
                                Contra Preview: Rs. {curBal.toLocaleString()} − Rs. {supPayAmt.toLocaleString()} → New Payable: Rs. {nextBal.toLocaleString()}
                              </Text>
                            </View>
                          );
                        })()}
                        <TextInput
                          style={[styles.textInputField, { fontSize: 12.5, paddingVertical: 7, backgroundColor: '#FFFFFF' }]}
                          placeholder="Optional note (e.g. Supplier family dinner contra)..."
                          placeholderTextColor="#94A3B8"
                          value={supplierKhataNote}
                          onChangeText={setSupplierKhataNote}
                        />
                      </>
                    )}

                    {/* Customer Khata (Udhaar / Receivable) */}
                    {isCustomerKhataCheckout && (
                      <>
                        <View style={{ flexDirection: 'row', gap: 6, marginBottom: 8 }}>
                          <TextInput
                            style={[styles.textInputField, { flex: 1, fontSize: 12.5, paddingVertical: 6, backgroundColor: '#FFFFFF' }]}
                            placeholder="Search customer name or phone..."
                            placeholderTextColor="#94A3B8"
                            value={customerKhataSearch}
                            onChangeText={setCustomerKhataSearch}
                          />
                          <TouchableOpacity
                            onPress={() => setQuickAddCustOpen((v) => !v)}
                            style={{ paddingHorizontal: 10, borderRadius: 8, backgroundColor: '#52141C', justifyContent: 'center', alignItems: 'center' }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '800', color: '#F3D179' }}>
                              {quickAddCustOpen ? 'Close' : '+ New'}
                            </Text>
                          </TouchableOpacity>
                        </View>
                        {quickAddCustOpen && (
                          <View style={{ backgroundColor: '#FFFFFF', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#F59E0B', marginBottom: 8, gap: 6 }}>
                            <View style={{ flexDirection: 'row', gap: 6 }}>
                              <TextInput
                                style={[styles.textInputField, { flex: 1, fontSize: 12, paddingVertical: 5 }]}
                                placeholder="Customer Name *"
                                value={quickAddCustName}
                                onChangeText={setQuickAddCustName}
                              />
                              <TextInput
                                style={[styles.textInputField, { flex: 1, fontSize: 12, paddingVertical: 5 }]}
                                placeholder="Phone (03XX-...)"
                                value={quickAddCustPhone}
                                onChangeText={setQuickAddCustPhone}
                              />
                            </View>
                            <TouchableOpacity
                              onPress={() => {
                                const nm = quickAddCustName.trim();
                                const ph = quickAddCustPhone.trim();
                                if (!nm) return;
                                addCustomer({
                                  name: nm,
                                  phone: ph,
                                });
                                const created = useRestaurantStore
                                  .getState()
                                  .customers.find(
                                    (c) =>
                                      c &&
                                      c.name.trim().toLowerCase() === nm.toLowerCase() &&
                                      (!ph || String(c.phone || '').trim() === ph)
                                  );
                                if (created?.id) {
                                  setSelectedCustomerKhataId(created.id);
                                }
                                setQuickAddCustName('');
                                setQuickAddCustPhone('');
                                setQuickAddCustOpen(false);
                              }}
                              style={{ backgroundColor: '#047857', paddingVertical: 6, borderRadius: 7, alignItems: 'center' }}
                            >
                              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#FFFFFF' }}>Save & Select Customer</Text>
                            </TouchableOpacity>
                          </View>
                        )}
                        <ScrollView style={{ maxHeight: 150, marginBottom: 8 }} nestedScrollEnabled>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {filteredCustomersForKhata.map((cust) => {
                              const selected = selectedCustomerKhataId === cust.id;
                              const due = Math.round(customerDueMap.get(cust.id) || 0);
                              return (
                                <TouchableOpacity
                                  key={cust.id}
                                  style={[styles.refHeadChip, selected && styles.refHeadChipActive]}
                                  onPress={() => setSelectedCustomerKhataId(cust.id)}
                                  activeOpacity={0.8}
                                >
                                  <Ionicons
                                    name={selected ? 'checkmark-circle' : 'person-outline'}
                                    size={13}
                                    color={selected ? '#F3D179' : '#92400E'}
                                  />
                                  <View>
                                    <Text style={[styles.refHeadChipName, selected && { color: '#FFFFFF' }]}>
                                      {cust.name}
                                    </Text>
                                    <Text style={[styles.refHeadChipSub, selected && { color: '#FDE68A' }]}>
                                      {cust.phone || 'No phone'}{due > 0 ? ` • Due: Rs. ${due.toLocaleString()}` : ''}
                                    </Text>
                                  </View>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        </ScrollView>
                        {selectedCustomerKhataObj && (() => {
                          const curDue = Math.round(customerDueMap.get(selectedCustomerKhataObj.id) || 0);
                          const addDue = Math.round(
                            payments
                              .filter((x) => x.type === 'customer_khata')
                              .reduce((s, x) => s + Number(x.amount || 0), 0)
                          );
                          return (
                            <View style={{ backgroundColor: '#EFF6FF', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#93C5FD', marginBottom: 8 }}>
                              <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#1E40AF' }}>
                                Customer Khata Preview: Current Due Rs. {curDue.toLocaleString()} + Rs. {addDue.toLocaleString()} → New Due: Rs. {(curDue + addDue).toLocaleString()}
                              </Text>
                            </View>
                          );
                        })()}
                        <TextInput
                          style={[styles.textInputField, { fontSize: 12.5, paddingVertical: 7, backgroundColor: '#FFFFFF' }]}
                          placeholder="Optional note (e.g. Monthly corporate account, VIP guest)..."
                          placeholderTextColor="#94A3B8"
                          value={customerKhataNote}
                          onChangeText={setCustomerKhataNote}
                        />
                      </>
                    )}
                  </View>
                )}

                {/* Split Payment Button */}
                {systemSettings.posAllowSplitPayment !== false &&
                  (role === 'admin' || can('posCanSplitPayment')) &&
                  payments.length < 3 && (
                    <TouchableOpacity
                      style={styles.splitPayBtn}
                      onPress={() =>
                        setPayments((prev) => [...prev, { type: 'card', amount: Math.max(0, Math.round(remaining)) }])
                      }
                    >
                      <Ionicons name="git-branch-outline" size={15} color="#52141C" />
                      <Text style={styles.splitPayBtnText}>+ Add Split Payment Method</Text>
                    </TouchableOpacity>
                  )}

                {/* Quick Cash Denominations */}
                {!isAnyKhataCheckout && (
                  <View style={styles.quickCashRow}>
                    <TouchableOpacity style={styles.quickCashPill} onPress={handleSetFullPayment}>
                      <Text style={styles.quickCashText}>Exact ({Math.round(total)})</Text>
                    </TouchableOpacity>
                    {[500, 1000, 2000, 5000].map((amt) => (
                      <TouchableOpacity
                        key={amt}
                        style={styles.quickCashPill}
                        onPress={() => handleSetPaymentAmount(amt)}
                      >
                        <Text style={styles.quickCashText}>Rs. {amt}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}

                {/* Change Due / Balance Status */}
                <View
                  style={[
                    styles.changeDueBanner,
                    remaining > 0
                      ? { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }
                      : isAnyKhataCheckout
                        ? { backgroundColor: '#FFFBEB', borderColor: '#F59E0B' }
                        : { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: '800',
                      color: remaining > 0 ? '#DC2626' : isAnyKhataCheckout ? '#92400E' : '#065F46',
                    }}
                  >
                    {remaining > 0
                      ? 'REMAINING BALANCE DUE'
                      : isSupplierKhataCheckout
                        ? `SUPPLIER CONTRA (${selectedSupplierKhataObj?.name || 'SELECT SUPPLIER'})`
                        : isCustomerKhataCheckout
                          ? `CUSTOMER KHATA (${selectedCustomerKhataObj?.name || 'SELECT CUSTOMER'})`
                          : isStaffKhataCheckout
                            ? `STAFF KHATA (${selectedStaffKhataObj?.name || 'SELECT STAFF'})`
                            : 'CHANGE TO RETURN'}
                  </Text>
                  <Text
                    style={{
                      fontSize: 20,
                      fontWeight: '900',
                      color: remaining > 0 ? '#DC2626' : isAnyKhataCheckout ? '#B45309' : '#059669',
                    }}
                  >
                    {remaining > 0
                      ? `Rs. ${Math.round(remaining).toLocaleString()}`
                      : isAnyKhataCheckout
                        ? 'KHATA'
                        : `Rs. ${Math.round(changeDue).toLocaleString()}`}
                  </Text>
                </View>
              </View>

              {/* Right Column: Touch Keypad + Finalize CTA */}
              <View style={styles.checkoutRightCol}>
                {!isMobile && (
                  <TouchNumericKeypad
                    value={String(payments[activePaymentIndex]?.amount || '')}
                    onChangeText={(nextVal: string) => updatePayment(activePaymentIndex, 'amount', nextVal)}
                    exactAmount={Math.round(total)}
                    compact
                  />
                )}

                <TouchableOpacity
                  style={[
                    styles.confirmSettleBtn,
                    (remaining > 0.01 ||
                      (isStaffKhataCheckout && !selectedStaffKhataId) ||
                      (isSupplierKhataCheckout && !selectedSupplierKhataId) ||
                      (isCustomerKhataCheckout && !selectedCustomerKhataId)) && { opacity: 0.55 },
                  ]}
                  onPress={handleFinalizeOrder}
                >
                  <Ionicons name={isAnyKhataCheckout ? 'book' : 'checkmark-circle'} size={20} color="#24050A" />
                  <Text style={styles.confirmSettleBtnText}>
                    {isSupplierKhataCheckout
                      ? 'ADJUST SUPPLIER KHATA & PRINT (ENTER)'
                      : isCustomerKhataCheckout
                        ? 'POST TO CUSTOMER KHATA & PRINT (ENTER)'
                        : isStaffKhataCheckout
                          ? 'ADD TO STAFF KHATA & PRINT (ENTER)'
                          : 'CONFIRM & PRINT RECEIPT (ENTER)'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 6: RUNNING KDS ORDERS (F6)
          ======================================================== */}
      <Modal visible={pendingOrdersModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 760, maxHeight: '86%' }]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Running Kitchen Orders ({posVisibleRunningTickets.length})</Text>
                <Text style={styles.modalSub}>Tap any order to load into POS for billing or add-ons</Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                {posVisibleRunningTickets.length > 0 && (role === 'admin' || can('posCanDismissTicket')) && (
                  <TouchableOpacity
                    style={[styles.filterChip, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }]}
                    onPress={handleClearAllOrphanTickets}
                  >
                    <Text style={[styles.filterChipText, { color: '#DC2626' }]}>Clear All</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setPendingOrdersModalVisible(false)}>
                  <Ionicons name="close" size={20} color="#475569" />
                </TouchableOpacity>
              </View>
            </View>

            <View style={{ padding: 14, gap: 10 }}>
              <View style={styles.modalSearchBox}>
                <Ionicons name="search" size={16} color="#94A3B8" />
                <TextInput
                  style={styles.modalSearchInput}
                  placeholder="Search table, ticket ID, or dish..."
                  value={pendingOrderSearchQuery}
                  onChangeText={setPendingOrderSearchQuery}
                />
              </View>

              <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 10 }}>
                {posVisibleRunningTickets
                  .filter((t) => {
                    const q = pendingOrderSearchQuery.toLowerCase().trim();
                    if (!q) return true;
                    return (
                      t.id.toLowerCase().includes(q) ||
                      (t.tableName && t.tableName.toLowerCase().includes(q)) ||
                      t.items.some((i) => i.name.toLowerCase().includes(q))
                    );
                  })
                  .map((t) => {
                    const tSub = t.items.reduce((s, i) => s + i.price * i.qty, 0);
                    const prepEst = estimateOrderPrepTime(t.items, menuItems, t.timePlaced, nowTick);
                    const isServed = t.status === 'served';
                    const isReady = t.status === 'ready' || isServed;
                    return (
                      <View key={t.id} style={styles.runningOrderCard}>
                        <View style={{ flex: 1, gap: 4 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <Text style={styles.runningOrderTitle}>
                              {t.tableName || t.tableId?.toUpperCase() || 'TAKEAWAY'}
                            </Text>
                            <View style={styles.runningStatusPill}>
                              <Text style={styles.runningStatusText}>{isServed ? 'DISPATCHED' : (t.status || 'pending').toUpperCase()}</Text>
                            </View>
                            <View
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                backgroundColor: isServed ? '#F1F5F9' : isReady ? '#DCFCE7' : '#FFFBEB',
                                borderWidth: 1,
                                borderColor: isServed ? '#94A3B8' : isReady ? '#22C55E' : '#F59E0B',
                                paddingHorizontal: 8,
                                paddingVertical: 2,
                                borderRadius: 6,
                              }}
                            >
                              <Ionicons
                                name={isServed ? 'checkmark-done' : 'time-outline'}
                                size={13}
                                color={isServed ? '#334155' : isReady ? '#15803D' : '#B45309'}
                              />
                              <Text
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: '900',
                                  color: isServed ? '#334155' : isReady ? '#15803D' : '#B45309',
                                  fontVariant: ['tabular-nums'],
                                }}
                              >
                                {isServed
                                  ? 'Dispatched from Kitchen'
                                  : isReady
                                    ? 'Ready to Serve!'
                                    : `Prep: ${prepEst.totalPrepMins}m • Time Left: ${prepEst.remainingSeconds > 0 ? prepEst.countdownText : 'Due now'}`}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '700' }}>
                              #{t.id.slice(-5)}{t.timePlaced ? ` • 🕒 ${formatOrderClockTime(t.timePlaced)}` : ''}
                            </Text>
                          </View>
                          <Text style={styles.runningOrderItems} numberOfLines={2}>
                            {prepEst.itemBreakdowns.map((b) => `${b.qty}x ${b.name} (${b.prepMins}m)`).join(', ')}
                          </Text>
                          {!hidePrices && (
                            <Text style={styles.runningOrderAmount}>Rs. {tSub.toLocaleString()}</Text>
                          )}
                        </View>

                        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                          {(() => {
                            const sourceTbl = t.tableId ? tables.find((tbl) => tbl.id === t.tableId) : undefined;
                            if (!sourceTbl) return null;
                            return (
                              <TouchableOpacity
                                style={[styles.runningActionBtn, { backgroundColor: '#52141C', borderColor: '#D4AF37', flexDirection: 'row', gap: 4 }]}
                                onPress={() => {
                                  setPendingOrdersModalVisible(false);
                                  setMovingSourceTable(sourceTbl);
                                }}
                              >
                                <Ionicons name="swap-horizontal" size={13} color="#F3D179" />
                                <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#F3D179' }}>Move</Text>
                              </TouchableOpacity>
                            );
                          })()}
                          <TouchableOpacity
                            style={styles.runningActionBtn}
                            onPress={() => handlePrintPendingSlipForTicket(t)}
                          >
                            <Ionicons name="print-outline" size={15} color="#475569" />
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[styles.runningActionBtn, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' }]}
                            onPress={() => handleCreateBillFromTicket(t, false)}
                          >
                            <Text style={{ fontSize: 12, fontWeight: '800', color: '#1D4ED8' }}>Load</Text>
                          </TouchableOpacity>
                          {!hidePrices && !t.isSettled && (
                            <TouchableOpacity
                              style={[styles.runningActionBtn, { backgroundColor: '#52141C', borderColor: '#52141C' }]}
                              onPress={() => handleCreateBillFromTicket(t, true)}
                            >
                              <Text style={{ fontSize: 12, fontWeight: '800', color: '#F3D179' }}>Pay Bill</Text>
                            </TouchableOpacity>
                          )}
                          {(role === 'admin' || can('posCanDismissTicket')) && (
                            <TouchableOpacity
                              style={[styles.runningActionBtn, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5', paddingHorizontal: 8, paddingVertical: 4, flexDirection: 'row', gap: 3 }]}
                              onPress={() => handleCancelRunningOrder(t.id)}
                            >
                              <Ionicons name="close-circle" size={12} color="#DC2626" />
                              <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#DC2626' }}>Cancel</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      </View>
                    );
                  })}

                {posVisibleRunningTickets.length === 0 && (
                  <View style={{ alignItems: 'center', padding: 36 }}>
                    <Ionicons name="checkmark-done-circle-outline" size={44} color="#CBD5E1" />
                    <Text style={{ fontSize: 15, fontWeight: '800', color: '#64748B', marginTop: 8 }}>
                      No active orders in kitchen
                    </Text>
                  </View>
                )}
              </ScrollView>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 6B: TAKEAWAY PENDING BILLS & KOT ORDERS (ALWAYS NAMED)
          ======================================================== */}
      <Modal visible={takeawayPendingModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 780, maxHeight: '86%' }]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>
                  🛍️ Takeaway Pending ({activePendingTakeaways.length})
                </Text>
                <Text style={styles.modalSub}>
                  All unpaid Takeaway KOTs & Temporary / Pending Bills — grouped by Customer Name
                </Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TouchableOpacity
                  style={{
                    backgroundColor: '#52141C',
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                  }}
                  onPress={handleStartNewTakeaway}
                >
                  <Ionicons name="add" size={16} color="#F3D179" />
                  <Text style={{ color: '#F3D179', fontSize: 12.5, fontWeight: '900' }}>New Takeaway</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.modalCloseBtn}
                  onPress={() => setTakeawayPendingModalVisible(false)}
                >
                  <Ionicons name="close" size={20} color="#475569" />
                </TouchableOpacity>
              </View>
            </View>

            <View style={{ padding: 14, gap: 10 }}>
              <View style={styles.modalSearchBox}>
                <Ionicons name="search" size={16} color="#94A3B8" />
                <TextInput
                  style={[styles.modalSearchInput, Platform.OS === 'web' && ({ outlineStyle: 'none' } as any)]}
                  placeholder="Search by customer name, pending bill #, or dish..."
                  placeholderTextColor="#94A3B8"
                  value={takeawayPendingSearch}
                  onChangeText={setTakeawayPendingSearch}
                />
              </View>

              <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 10 }}>
                {activePendingTakeaways
                  .filter((tw) => {
                    const q = takeawayPendingSearch.toLowerCase().trim();
                    if (!q) return true;
                    return (
                      tw.customerName.toLowerCase().includes(q) ||
                      (tw.pendingBillId && tw.pendingBillId.toLowerCase().includes(q)) ||
                      (tw.items || []).some((it) => it.name.toLowerCase().includes(q))
                    );
                  })
                  .map((tw) => {
                    const linkedTickets = tickets.filter(
                      (tk) => tk && !tk.isSettled && (tk.tableId === tw.id || (tw.ticketIds || []).includes(tk.id))
                    );
                    const kdsStatus = linkedTickets.length > 0
                      ? (linkedTickets.every((k) => k.status === 'served')
                        ? 'DISPATCHED'
                        : linkedTickets.every((k) => k.status === 'ready' || k.status === 'served')
                          ? 'READY'
                          : linkedTickets.some((k) => k.status === 'cooking')
                            ? 'COOKING'
                            : 'KOT PENDING')
                      : null;
                    const minsAgo = Math.max(0, Math.floor((nowTick - (tw.createdAt || nowTick)) / 60000));
                    return (
                      <View
                        key={tw.id}
                        style={[
                          styles.runningOrderCard,
                          {
                            borderColor: tw.isBillPrinted ? '#F59E0B' : '#CBD5E1',
                            backgroundColor: tw.isBillPrinted ? '#FFFDF7' : '#FFFFFF',
                            flexDirection: 'column',
                            alignItems: 'stretch',
                            gap: 10,
                          },
                        ]}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <Text style={[styles.runningOrderTitle, { fontSize: 16 }]}>
                              👤 {tw.customerName}
                            </Text>
                            {tw.isBillPrinted && (
                              <View style={{ backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                                <Text style={{ fontSize: 11, fontWeight: '900', color: '#92400E' }}>
                                  UNPAID BILL{tw.pendingBillId ? ` • ${tw.pendingBillId}` : ''}
                                </Text>
                              </View>
                            )}
                            {tw.hasKotSent && (
                              <View style={{ backgroundColor: kdsStatus === 'READY' ? '#DCFCE7' : '#EFF6FF', borderWidth: 1, borderColor: kdsStatus === 'READY' ? '#22C55E' : '#93C5FD', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                                <Text style={{ fontSize: 11, fontWeight: '900', color: kdsStatus === 'READY' ? '#15803D' : '#1D4ED8' }}>
                                  {kdsStatus || 'KOT IN KITCHEN'}
                                </Text>
                              </View>
                            )}
                            <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '700' }}>
                              🕒 {formatOrderClockTime(tw.createdAt)} ({minsAgo === 0 ? 'Just now' : `${minsAgo}m ago`})
                            </Text>
                          </View>
                          {!hidePrices && (
                            <Text style={[styles.runningOrderAmount, { fontSize: 16 }]}>
                              Rs. {Math.round(tw.total || 0).toLocaleString()}
                            </Text>
                          )}
                        </View>

                        <Text style={styles.runningOrderItems} numberOfLines={3}>
                          {(tw.items || []).map((it) => `${it.qty}x ${it.name}`).join(', ')}
                          {(tw.extraCharge || 0) > 0
                            ? `  •  Extra: +Rs. ${(tw.extraCharge || 0).toLocaleString()} (${tw.extraChargeReason || 'Manual'})`
                            : ''}
                          {(tw.discount || 0) > 0
                            ? `  •  Discount: -Rs. ${(tw.discount || 0).toLocaleString()}`
                            : ''}
                        </Text>

                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                          <TouchableOpacity
                            style={[styles.runningActionBtn, { flexDirection: 'row', gap: 5, paddingHorizontal: 10 }]}
                            onPress={() => handleReprintPendingTakeawayBill(tw)}
                          >
                            <Ionicons name="print-outline" size={14} color="#334155" />
                            <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Temp Bill</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[styles.runningActionBtn, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE', paddingHorizontal: 12 }]}
                            onPress={() => handleLoadPendingTakeaway(tw, false)}
                          >
                            <Text style={{ fontSize: 12, fontWeight: '900', color: '#1D4ED8' }}>Open / Edit</Text>
                          </TouchableOpacity>
                          {!hidePrices && (
                            <TouchableOpacity
                              style={[styles.runningActionBtn, { backgroundColor: '#52141C', borderColor: '#52141C', paddingHorizontal: 14 }]}
                              onPress={() => handleLoadPendingTakeaway(tw, true)}
                            >
                              <Text style={{ fontSize: 12, fontWeight: '900', color: '#F3D179' }}>Pay & Settle</Text>
                            </TouchableOpacity>
                          )}
                          {(role === 'admin' || can('posCanDismissTicket')) && (
                            <TouchableOpacity
                              style={[styles.runningActionBtn, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5', paddingHorizontal: 9 }]}
                              onPress={() => handleCancelPendingTakeaway(tw)}
                            >
                              <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#DC2626' }}>Cancel</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      </View>
                    );
                  })}

                {activePendingTakeaways.length === 0 && (
                  <View style={{ alignItems: 'center', padding: 36 }}>
                    <Ionicons name="bag-check-outline" size={44} color="#CBD5E1" />
                    <Text style={{ fontSize: 15, fontWeight: '800', color: '#64748B', marginTop: 8 }}>
                      No Pending Takeaway orders right now
                    </Text>
                    <Text style={{ fontSize: 12.5, color: '#94A3B8', marginTop: 4, textAlign: 'center' }}>
                      When you Send KOT or print a Pending / Temp Bill for a Takeaway order, it will appear here under the customer&apos;s name.
                    </Text>
                  </View>
                )}
              </ScrollView>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 7: RECENT 8 INVOICES (F10 QUICK REPRINT)
          ======================================================== */}
      <Modal visible={recentInvoicesModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 680 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Recent Settled Invoices (Quick Reprint)</Text>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setRecentInvoicesModalVisible(false)}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 440, padding: 16 }}>
              {recent8Invoices.map((inv) => (
                <View key={inv.id} style={styles.runningOrderCard}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.runningOrderTitle}>
                      {inv.dailyInvoiceNumber || inv.id} • {inv.tableName || inv.orderType?.toUpperCase()}
                    </Text>
                    <Text style={styles.runningOrderItems}>
                      {new Date(inv.timeSettled || inv.timePlaced).toLocaleTimeString()} •{' '}
                      {(inv.items || []).length} items
                    </Text>
                    {!hidePrices && (
                      <Text style={styles.runningOrderAmount}>Rs. {Math.round(inv.total).toLocaleString()}</Text>
                    )}
                  </View>
                  <TouchableOpacity
                    style={[styles.modalPrimaryBtn, { paddingHorizontal: 14 }]}
                    onPress={() => printInvoiceReceipt(inv)}
                  >
                    <Ionicons name="print-outline" size={15} color="#FFFFFF" />
                    <Text style={styles.modalPrimaryBtnText}>Reprint</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {recent8Invoices.length === 0 && (
                <Text style={{ textAlign: 'center', color: '#64748B', padding: 24 }}>
                  No recent invoices found.
                </Text>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 8: POST-PAYMENT TABLE RELEASE DECISION
          ======================================================== */}
      <Modal visible={!!tableDecisionModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 440, padding: 20, gap: 14 }]}>
            <Text style={styles.modalTitle}>Bill Settled for {tableDecisionModal?.tableName}</Text>
            <Text style={{ fontSize: 13.5, color: '#475569' }}>
              Would you like to release {tableDecisionModal?.tableName} and mark it Available now, or keep it occupied?
            </Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <TouchableOpacity
                style={[styles.modalSecBtn, { flex: 1 }]}
                onPress={() => setTableDecisionModal(null)}
              >
                <Text style={styles.modalSecBtnText}>Keep Occupied</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalPrimaryBtn, { flex: 1, backgroundColor: '#16A34A' }]}
                onPress={() => {
                  if (tableDecisionModal?.tableId) {
                    settleBill(tableDecisionModal.tableId);
                    updateHeldBills((prev) =>
                      prev.filter((hb) => !matchesSettledOrderForHeld(hb, { tableId: tableDecisionModal.tableId }))
                    );
                  }
                  setTableDecisionModal(null);
                }}
              >
                <Text style={styles.modalPrimaryBtnText}>Release Table</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL: CASHIER TIP (CASH ONLY — DEDUCTS FROM DRAWER)
          ======================================================== */}
      <Modal visible={tipModalVisible} transparent animationType="fade" onRequestClose={() => setTipModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 480, width: '94%' }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Cashier Tip Payout (Cash Only)</Text>
                <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                  Online extra tip amount jo cashier cash drawer se nikal kar de raha hai
                </Text>
              </View>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setTipModalVisible(false)}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            <View style={{ padding: 16, gap: 10 }}>
              <View style={{ backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 9, padding: 9, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="cash" size={16} color="#047857" />
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#065F46', flex: 1 }}>
                  Payment Mode: CASH ONLY — Yeh amount aap ke Cash Drawer mein se minus ho jayegi.
                </Text>
              </View>

              {tipError ? <Text style={{ color: '#DC2626', fontSize: 12, fontWeight: '800' }}>{tipError}</Text> : null}

              <View>
                <Text style={{ fontSize: 11, fontWeight: '800', color: '#334155', marginBottom: 4 }}>TIP AMOUNT (RS.) *</Text>
                <TextInput
                  style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, fontWeight: '900', color: '#0F172A', backgroundColor: '#F8FAFC' }}
                  keyboardType="numeric"
                  value={tipAmountInput}
                  onChangeText={(t) => setTipAmountInput(t.replace(/[^0-9]/g, ''))}
                  placeholder="e.g. 500"
                  placeholderTextColor="#94A3B8"
                />
              </View>

              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#334155', marginBottom: 4 }}>INVOICE # (OPTIONAL)</Text>
                  <TextInput
                    style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, color: '#0F172A', backgroundColor: '#F8FAFC' }}
                    value={tipInvoiceRef}
                    onChangeText={setTipInvoiceRef}
                    placeholder="e.g. INV-42"
                    placeholderTextColor="#94A3B8"
                  />
                </View>
                <View style={{ flex: 1.5 }}>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#334155', marginBottom: 4 }}>NOTE / WAITER NAME</Text>
                  <TextInput
                    style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, color: '#0F172A', backgroundColor: '#F8FAFC' }}
                    value={tipNote}
                    onChangeText={setTipNote}
                    placeholder="e.g. Extra online tip"
                    placeholderTextColor="#94A3B8"
                  />
                </View>
              </View>

              <TouchableOpacity
                style={{ backgroundColor: '#52141C', borderRadius: 10, paddingVertical: 11, alignItems: 'center' }}
                onPress={() => {
                  if (!activeShift) return;
                  const amt = Math.round(Number(tipAmountInput || 0));
                  if (!amt || amt <= 0) {
                    setTipError('Valid tip amount (Rs. > 0) darj karein.');
                    return;
                  }
                  setTipError('');
                  addShiftTip(activeShift.id, {
                    cashierId: activeStaffRecord?.id || user?.staffId || user?.id || 'cashier',
                    cashierName: activeStaffRecord?.name || user?.name || 'Cashier',
                    amount: amt,
                    invoiceRef: tipInvoiceRef,
                    note: tipNote,
                  });
                  broadcastImmediately();
                  setTipAmountInput('');
                  setTipInvoiceRef('');
                  setTipNote('');
                }}
              >
                <Text style={{ color: '#F3D179', fontWeight: '900', fontSize: 13 }}>Save Cash Tip (-Rs. from Drawer)</Text>
              </TouchableOpacity>

              {activeShift && Array.isArray(activeShift.cashierTips) && activeShift.cashierTips.length > 0 && (
                <View style={{ marginTop: 4, borderTopWidth: 1, borderTopColor: '#E2E8F0', paddingTop: 10 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#0F172A', marginBottom: 6 }}>
                    Recorded Shift Tips ({activeShift.cashierTips.length}) • Total: Rs. {getShiftCashTipsTotal(activeShift).toLocaleString()}
                  </Text>
                  <ScrollView style={{ maxHeight: 170 }}>
                    {activeShift.cashierTips.map((tp) => (
                      <View
                        key={tp.id}
                        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F172A' }}>
                            -Rs. {tp.amount.toLocaleString()} (CASH) {tp.invoiceRef ? `• ${tp.invoiceRef}` : ''}
                          </Text>
                          <Text style={{ fontSize: 11, color: '#64748B' }}>
                            By {tp.cashierName}{tp.note ? ` • ${tp.note}` : ''}
                          </Text>
                        </View>
                        <TouchableOpacity
                          onPress={() => {
                            deleteShiftTip(activeShift.id, tp.id);
                            broadcastImmediately();
                          }}
                          style={{ padding: 5 }}
                        >
                          <Ionicons name="trash-outline" size={15} color="#EF4444" />
                        </TouchableOpacity>
                      </View>
                    ))}
                  </ScrollView>
                </View>
              )}
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 9: KEYBOARD SHORTCUTS (F11)
          ======================================================== */}
      <Modal visible={shortcutsModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 460 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>POS Keyboard Shortcuts</Text>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setShortcutsModalVisible(false)}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>
            <View style={{ padding: 16, gap: 10 }}>
              {[
                ['F1 / Ctrl+K', 'Focus Dish Search'],
                ['F2', 'Switch to Dine-In & Select Table'],
                ['F3', 'Switch to Takeaway'],
                ['F4', 'Switch to Delivery'],
                ['F6', 'Open Running Kitchen Orders'],
                ['F7', 'Apply Discount / Promotion'],
                ['F8', 'Send KOT to Kitchen & Print Unpaid Slip'],
                ['Alt+H', 'Hold Current Bill (Start Next Bill)'],
                ['F9 / Ctrl+Enter', 'Collect Payment & Checkout'],
                ['F10', 'Recent 8 Invoices (Quick Reprint)'],
                ['F12', 'Clear Current Order Cart'],
              ].map(([key, desc]) => (
                <View key={key} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ fontSize: 13, color: '#334155', fontWeight: '600' }}>{desc}</Text>
                  <View style={{ backgroundColor: '#F1F5F9', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#52141C' }}>{key}</Text>
                  </View>
                </View>
              ))}
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================
          MODAL 9B: HELD BILLS (RESUME / SWAP / DELETE)
          ======================================================== */}
      <Modal visible={heldBillsModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 620, maxHeight: '85%' }]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Held Bills ({heldBills.length})</Text>
                <Text style={styles.modalSub}>
                  Tap Resume to load a held bill back into the cart (any active cart is auto-held safely)
                </Text>
              </View>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setHeldBillsModalVisible(false)}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 480 }} contentContainerStyle={{ padding: 16, gap: 10 }}>
              {heldBills.map((hb) => {
                const itemQty = (hb.cart || []).reduce((s, it) => s + (it.qty || 0), 0);
                const heldClock = formatOrderClockTime(hb.heldAt);
                return (
                  <View
                    key={hb.id}
                    style={{
                      backgroundColor: '#F8FAFC',
                      borderWidth: 1.5,
                      borderColor: '#C7D2FE',
                      borderRadius: 12,
                      padding: 12,
                      gap: 8,
                    }}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <View style={{ flex: 1, minWidth: 180 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <Ionicons name="pause-circle" size={16} color="#4338CA" />
                          <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F172A' }}>
                            {hb.label}
                          </Text>
                          <View style={{ backgroundColor: '#EEF2FF', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                            <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#3730A3' }}>
                              {hb.orderType.toUpperCase()} • {itemQty} items
                            </Text>
                          </View>
                        </View>
                        <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B', marginTop: 2 }}>
                          Held at {heldClock} by {hb.heldBy}
                          {hb.selectedServer ? ` • Order Taker: ${hb.selectedServer}` : ''}
                        </Text>
                      </View>

                      <Text style={{ fontSize: 17, fontWeight: '900', color: '#52141C' }}>
                        Rs. {Math.round(hb.total || 0).toLocaleString()}
                      </Text>
                    </View>

                    <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#334155' }} numberOfLines={2}>
                      {(hb.cart || []).map((it) => `${it.qty}x ${it.name}`).join(', ')}
                    </Text>

                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                      <TouchableOpacity
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          backgroundColor: '#FEF2F2',
                          borderWidth: 1,
                          borderColor: '#FCA5A5',
                          paddingHorizontal: 11,
                          paddingVertical: 7,
                          borderRadius: 8,
                        }}
                        onPress={() => handleDeleteHeldBill(hb)}
                      >
                        <Ionicons name="trash-outline" size={14} color="#DC2626" />
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#DC2626' }}>Remove</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 5,
                          backgroundColor: '#4338CA',
                          paddingHorizontal: 14,
                          paddingVertical: 7,
                          borderRadius: 8,
                        }}
                        onPress={() => handleResumeHeldBill(hb)}
                      >
                        <Ionicons name="play-circle-outline" size={15} color="#FFFFFF" />
                        <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#FFFFFF' }}>Resume Bill</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}

              {heldBills.length === 0 && (
                <View style={{ alignItems: 'center', paddingVertical: 32, gap: 8 }}>
                  <Ionicons name="pause-circle-outline" size={44} color="#CBD5E1" />
                  <Text style={{ fontSize: 15, fontWeight: '800', color: '#475569' }}>
                    No Bills on Hold
                  </Text>
                  <Text style={{ fontSize: 12.5, color: '#94A3B8', textAlign: 'center' }}>
                    Click the "Hold" button in the cart (or press Alt+H) to pause any bill and start the next customer immediately.
                  </Text>
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {generatedInvoice && (
        <Modal visible={!!generatedInvoice} transparent animationType="fade">
          <View style={styles.modalBackdrop}>
            <View style={[styles.modalCard, { maxWidth: 440, padding: 16 }]}>
              <InvoiceComponent invoice={generatedInvoice} />
              <TouchableOpacity
                style={[styles.modalPrimaryBtn, { marginTop: 12 }]}
                onPress={() => setGeneratedInvoice(null)}
              >
                <Text style={styles.modalPrimaryBtnText}>Done</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      )}
      {/* Move / Transfer Table Modal (Universal Cashier & Manager Access) */}
      <MoveTableModal
        visible={!!movingSourceTable}
        sourceTable={movingSourceTable}
        availableTables={tables.filter(
          (t) => t.id !== movingSourceTable?.id && t.status === 'available'
        )}
        onClose={() => setMovingSourceTable(null)}
        onConfirmMove={(targetTable, note) => {
          if (!movingSourceTable) return;
          const fromName = movingSourceTable.name;
          const fromId = movingSourceTable.id;
          const movedBy = user?.name || roleName || 'Cashier';
          transferTable(fromId, targetTable.id, note, movedBy);
          if (selectedTableId === fromId) {
            setSelectedTableId(targetTable.id);
          }
          broadcastImmediately();
          setMovingSourceTable(null);
          const msg = `Moved ${fromName} ➔ ${targetTable.name}\nNote: ${note} (Logged in System Logs)`;
          if (Platform.OS === 'web') window.alert(msg);
          else Alert.alert('Table Moved', msg);
        }}
      />

      {/* Quick Open Cash Drawer & Start Shift Modal */}
      <Modal
        visible={shiftStartModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setShiftStartModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 480, padding: 20, gap: 14 }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Start Shift & Opening Drawer • شفٹ شروع کریں</Text>
                <Text style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                  Cash drawer opening balance darj karein — Kitchen KOT #1 aur Juice SOT #1 start ho jayenge.
                </Text>
              </View>
              <TouchableOpacity
                style={styles.modalCloseBtn}
                onPress={() => setShiftStartModalVisible(false)}
              >
                <Ionicons name="close" size={18} color="#475569" />
              </TouchableOpacity>
            </View>

            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>
                Shift Timing / شفٹ کا وقت
              </Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {(['Morning', 'Evening', 'Night'] as const).map((t) => {
                  const sel = shiftTypeChoice === t;
                  return (
                    <TouchableOpacity
                      key={t}
                      onPress={() => setShiftTypeChoice(t)}
                      style={{
                        flex: 1,
                        paddingVertical: 9,
                        borderRadius: 10,
                        alignItems: 'center',
                        backgroundColor: sel ? '#52141C' : '#F1F5F9',
                        borderWidth: 1,
                        borderColor: sel ? '#D4AF37' : '#CBD5E1',
                      }}
                    >
                      <Text style={{ fontSize: 12.5, fontWeight: '800', color: sel ? '#F3D179' : '#334155' }}>
                        {t}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>
                Cashier on Duty / کیشیئر
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {eligibleCashierStaff.map((st) => {
                    const sel = (shiftCashierId || eligibleCashierStaff[0]?.id) === st.id;
                    return (
                      <TouchableOpacity
                        key={st.id}
                        onPress={() => {
                          setShiftCashierId(st.id);
                          setShiftCashierName(st.name);
                        }}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          borderRadius: 20,
                          backgroundColor: sel ? '#52141C' : '#F8FAFC',
                          borderWidth: 1,
                          borderColor: sel ? '#D4AF37' : '#CBD5E1',
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: sel ? '#FFFFFF' : '#334155' }}>
                          {st.name} ({st.role})
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
              </ScrollView>
            </View>

            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>
                Opening Drawer Balance (دراز میں ابتدائی رقم)
              </Text>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  backgroundColor: '#F8FAFC',
                  borderWidth: 1.5,
                  borderColor: '#CBD5E1',
                  borderRadius: 12,
                  paddingHorizontal: 14,
                  height: 48,
                  gap: 8,
                }}
              >
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#52141C' }}>Rs.</Text>
                <TextInput
                  value={shiftOpeningFloat}
                  onChangeText={(txt) => setShiftOpeningFloat(txt.replace(/[^0-9.]/g, ''))}
                  keyboardType="numeric"
                  placeholder="5000"
                  placeholderTextColor="#94A3B8"
                  style={{ flex: 1, fontSize: 20, fontWeight: '900', color: '#0F172A' }}
                />
              </View>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                {['0', '2000', '5000', '10000', '15000'].map((amt) => {
                  const sel = shiftOpeningFloat === amt;
                  return (
                    <TouchableOpacity
                      key={amt}
                      onPress={() => setShiftOpeningFloat(amt)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 8,
                        backgroundColor: sel ? '#FEF3C7' : '#F1F5F9',
                        borderWidth: 1,
                        borderColor: sel ? '#D97706' : '#CBD5E1',
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '800', color: sel ? '#92400E' : '#475569' }}>
                        Rs. {parseInt(amt, 10).toLocaleString()}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
              <TouchableOpacity
                style={[styles.modalPrimaryBtn, { flex: 1, backgroundColor: '#E2E8F0' }]}
                onPress={() => setShiftStartModalVisible(false)}
              >
                <Text style={[styles.modalPrimaryBtnText, { color: '#334155' }]}>Later</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={isStartingShift}
                style={[styles.modalPrimaryBtn, { flex: 2, backgroundColor: '#15803D' }]}
                onPress={handleConfirmPosStartShift}
              >
                <Text style={styles.modalPrimaryBtnText}>
                  {isStartingShift ? 'Starting...' : 'Start Shift & KOT #1  •  شفٹ شروع کریں'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* KOT Required Before Billing Guard Modal */}
      <Modal
        visible={Boolean(kotBlockedModal)}
        transparent
        animationType="fade"
        onRequestClose={() => setKotBlockedModal(null)}
      >
        <View style={[styles.modalBackdrop, { justifyContent: 'center', alignItems: 'center', padding: 16 }]}>
          <View style={[styles.modalCard, { maxWidth: 440, width: '100%', padding: 22, gap: 14, borderWidth: 2, borderColor: '#F59E0B' }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 46, height: 46, borderRadius: 12, backgroundColor: '#FEF3C7', alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="warning" size={26} color="#D97706" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 17, fontWeight: '900', color: '#1E293B' }}>
                  Send KOT Required First
                </Text>
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#B45309', marginTop: 2 }}>
                  بل سے پہلے KOT بھیجنا ضروری ہے
                </Text>
              </View>
            </View>

            <View style={{ backgroundColor: '#FFFBEB', borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#FDE68A' }}>
              <Text style={{ fontSize: 13.5, color: '#78350F', lineHeight: 20, fontWeight: '600' }}>
                {kotBlockedModal?.isAddOn
                  ? `Is order mein ${kotBlockedModal.unsentCount} naye Add-On item(s) hain jin ki KOT abhi Kitchen / Juice Bar ko send nahi hui. "${kotBlockedModal.actionLabel}" se pehle Send KOT (F8) karein.`
                  : `Is order ke ${kotBlockedModal?.unsentCount || 0} item(s) ki KOT abhi Kitchen / Juice Bar ko send nahi hui. "${kotBlockedModal?.actionLabel || 'Bill'}" generate karne se pehle Send KOT (F8) karein.`}
              </Text>
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 2 }}>
              <TouchableOpacity
                style={[styles.modalPrimaryBtn, { flex: 1, backgroundColor: '#E2E8F0' }]}
                onPress={() => setKotBlockedModal(null)}
              >
                <Text style={[styles.modalPrimaryBtnText, { color: '#334155' }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalPrimaryBtn, { flex: 2, backgroundColor: '#D97706', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6 }]}
                onPress={() => {
                  setKotBlockedModal(null);
                  sendToKitchen();
                }}
              >
                <Ionicons name="paper-plane" size={16} color="#FFFFFF" />
                <Text style={styles.modalPrimaryBtnText}>Send KOT Now (F8)</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* KOT Sending -> Printed Confirmation Popup Modal (Live PRINTED Status shown ONLY to Cashier!) */}
      <Modal
        visible={Boolean(kotSentPopup)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (kotSentPopupTimerRef.current) {
            clearTimeout(kotSentPopupTimerRef.current);
            kotSentPopupTimerRef.current = null;
          }
          setKotSentPopup(null);
        }}
      >
        {(() => {
          if (!kotSentPopup) return null;
          const livePopupTicket = tickets.find((tk) => tk && tk.id === kotSentPopup.ticketId);
          const mergedDelivery = {
            ...(kotSentPopup.kotDelivery || {}),
            ...(livePopupTicket?.kotDelivery || {}),
          };
          const expectedSt = kotSentPopup.expectedStations.length > 0 ? kotSentPopup.expectedStations : (['main'] as ('main' | 'juice')[]);
          const allPrinted = expectedSt.every((st) => mergedDelivery?.[st]?.status === 'printed');
          const anyRetrying = expectedSt.some((st) => mergedDelivery?.[st]?.status === 'retrying' || mergedDelivery?.[st]?.status === 'failed');
          const isServerAcked = Boolean(kotSentPopup.serverAcked || mergedDelivery?.serverAckAt || livePopupTicket?.kotDelivery?.serverAckAt);

          const accentColor = kotSentPopup.isCancelOnly
            ? '#DC2626'
            : isCashierOnlyPrintStatus
              ? allPrinted
                ? '#16A34A'
                : anyRetrying
                  ? '#DC2626'
                  : '#2563EB'
              : kotSentPopup.isAddOn
                ? '#D97706'
                : '#16A34A';
          const iconBg = kotSentPopup.isCancelOnly
            ? '#FEE2E2'
            : isCashierOnlyPrintStatus
              ? allPrinted
                ? '#DCFCE7'
                : anyRetrying
                  ? '#FEE2E2'
                  : '#DBEAFE'
              : kotSentPopup.isAddOn
                ? '#FEF3C7'
                : '#DCFCE7';
          const iconName: keyof typeof Ionicons.glyphMap = kotSentPopup.isCancelOnly
            ? 'close-circle'
            : isCashierOnlyPrintStatus
              ? allPrinted
                ? 'checkmark-circle'
                : anyRetrying
                  ? 'warning'
                  : 'print'
              : kotSentPopup.isAddOn
                ? 'add-circle'
                : 'checkmark-circle';

          const headingText = kotSentPopup.isCancelOnly
            ? (isCashierOnlyPrintStatus && allPrinted ? `Cancel KOT #${kotSentPopup.kotSeq} Printed ✓` : `Cancel KOT #${kotSentPopup.kotSeq} ${isServerAcked ? 'Sent' : 'Sending...'}`)
            : kotSentPopup.isAddOn
              ? (isCashierOnlyPrintStatus
                ? (allPrinted ? `Add-On KOT #${kotSentPopup.kotSeq} Printed ✓` : anyRetrying ? `Add-On KOT #${kotSentPopup.kotSeq} Retry ⚠️` : isServerAcked ? `Add-On KOT #${kotSentPopup.kotSeq} Printing...` : `Sending Add-On KOT #${kotSentPopup.kotSeq}...`)
                : `Add-On KOT #${kotSentPopup.kotSeq} Sent!`)
              : (isCashierOnlyPrintStatus
                ? (allPrinted ? `KOT #${kotSentPopup.kotSeq} Printed ✓` : anyRetrying ? `KOT #${kotSentPopup.kotSeq} Retry ⚠️` : isServerAcked ? `KOT #${kotSentPopup.kotSeq} Printing...` : `Sending KOT #${kotSentPopup.kotSeq}...`)
                : `KOT #${kotSentPopup.kotSeq} Sent!`);

          const urduSub = isCashierOnlyPrintStatus
            ? (allPrinted
              ? 'KOT کامیابی سے پرنٹ ہو گئی ✓'
              : anyRetrying
                ? 'پرنٹر جواب نہیں دے رہا — دوبارہ کوشش جاری ہے'
                : isServerAcked
                  ? 'KOT بھیج دی گئی — پرنٹ ہو رہی ہے...'
                  : 'KOT بھیجی جا رہی ہے...')
            : 'KOT کامیابی سے بھیج دی گئی';

          return (
            <View style={[styles.modalBackdrop, { justifyContent: 'center', alignItems: 'center', padding: 16 }]}>
              <View
                style={[
                  styles.modalCard,
                  {
                    maxWidth: 420,
                    width: '100%',
                    padding: 22,
                    alignItems: 'center',
                    gap: 10,
                    borderWidth: 2,
                    borderColor: accentColor,
                  },
                ]}
              >
                <View
                  style={{
                    width: 58,
                    height: 58,
                    borderRadius: 29,
                    backgroundColor: iconBg,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Ionicons name={iconName} size={36} color={accentColor} />
                </View>

                <Text style={{ fontSize: 19, fontWeight: '900', color: '#0F172A', textAlign: 'center' }}>
                  {headingText}
                </Text>
                <Text style={{ fontSize: 13, fontWeight: '700', color: accentColor, textAlign: 'center' }}>
                  {urduSub}
                </Text>

                {/* Cashier-ONLY Live Real-Time Printer Confirmation Pills */}
                {isCashierOnlyPrintStatus && (
                  <View style={{ width: '100%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
                    {expectedSt.map((st) => {
                      const info = mergedDelivery?.[st];
                      const isPrinted = info?.status === 'printed';
                      const isRetry = info?.status === 'retrying' || info?.status === 'failed';
                      const stLabel = st === 'juice' ? 'Juice Bar' : 'Kitchen';
                      const printerTag = info?.printer ? ` (${info.printer})` : '';
                      return (
                        <View
                          key={st}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 8,
                            borderWidth: 1.5,
                            backgroundColor: isPrinted ? '#DCFCE7' : isRetry ? '#FEE2E2' : '#EFF6FF',
                            borderColor: isPrinted ? '#22C55E' : isRetry ? '#EF4444' : '#60A5FA',
                          }}
                        >
                          <Ionicons
                            name={isPrinted ? 'checkmark-done-circle' : isRetry ? 'alert-circle' : 'print-outline'}
                            size={15}
                            color={isPrinted ? '#15803D' : isRetry ? '#B91C1C' : '#1D4ED8'}
                          />
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '900',
                              color: isPrinted ? '#15803D' : isRetry ? '#B91C1C' : '#1D4ED8',
                            }}
                          >
                            {stLabel}: {isPrinted ? `PRINTED ✓${printerTag}` : isRetry ? 'RETRYING ⚠️' : isServerAcked ? 'PRINTING...' : 'SENDING...'}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                )}

                <View
                  style={{
                    width: '100%',
                    backgroundColor: '#F8FAFC',
                    borderRadius: 10,
                    padding: 12,
                    borderWidth: 1,
                    borderColor: '#E2E8F0',
                    gap: 5,
                  }}
                >
                  <Text style={{ fontSize: 14, fontWeight: '800', color: '#1E293B', textAlign: 'center' }}>
                    {kotSentPopup.targetLabel}  •  {kotSentPopup.invoiceLabel}
                  </Text>
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#475569', textAlign: 'center' }}>
                    {kotSentPopup.stationSummary}  •  {kotSentPopup.itemSummary}
                  </Text>
                  {kotSentPopup.sentItemsList.length > 0 && (
                    <View style={{ marginTop: 4, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#E2E8F0', gap: 2 }}>
                      {kotSentPopup.sentItemsList.slice(0, 6).map((it, idx) => (
                        <Text
                          key={`${it.name}-${idx}`}
                          style={{
                            fontSize: 12,
                            fontWeight: '800',
                            color: it.isCancel ? '#B91C1C' : '#0F172A',
                          }}
                          numberOfLines={1}
                        >
                          {it.isCancel ? `−${it.qty}x ` : kotSentPopup.isAddOn ? `+${it.qty}x ` : `${it.qty}x `}
                          {it.name}
                        </Text>
                      ))}
                      {kotSentPopup.sentItemsList.length > 6 && (
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B' }}>
                          +{kotSentPopup.sentItemsList.length - 6} more item(s)
                        </Text>
                      )}
                    </View>
                  )}
                  {!kotSentPopup.isCancelOnly && (kotSentPopup.prepMins || 0) > 0 && (
                    <Text style={{ fontSize: 11.5, fontWeight: '600', color: '#64748B', textAlign: 'center', marginTop: 2 }}>
                      Est. Prep Time: ~{kotSentPopup.prepMins} min
                    </Text>
                  )}
                </View>

                <TouchableOpacity
                  style={[
                    styles.modalPrimaryBtn,
                    {
                      width: '100%',
                      marginTop: 4,
                      backgroundColor: accentColor,
                    },
                  ]}
                  onPress={() => {
                    if (kotSentPopupTimerRef.current) {
                      clearTimeout(kotSentPopupTimerRef.current);
                      kotSentPopupTimerRef.current = null;
                    }
                    setKotSentPopup(null);
                  }}
                >
                  <Text style={styles.modalPrimaryBtnText}>OK</Text>
                </TouchableOpacity>
              </View>
            </View>
          );
        })()}
      </Modal>

      {/* Per-Cashier Opening Balance Popup (when Main Shift is already open) */}
      <Modal
        visible={cashierDrawerModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setCashierDrawerModalVisible(false)}
      >
        <View style={[styles.modalBackdrop, { justifyContent: 'center', alignItems: 'center', padding: 16 }]}>
          <View style={[styles.modalCard, { maxWidth: 460, width: '100%', padding: 22, gap: 14, borderWidth: 2, borderColor: '#D4AF37' }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                <View style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: '#FEF3C7', alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name="wallet" size={24} color="#B45309" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F172A' }}>
                    Cashier Opening Balance
                  </Text>
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#92400E', marginTop: 2 }}>
                    کیشیئر اوپننگ بیلنس درج کریں  •  {activeShift?.id || ''}
                  </Text>
                </View>
              </View>
              <TouchableOpacity style={styles.modalCloseBtn} onPress={() => setCashierDrawerModalVisible(false)}>
                <Ionicons name="close" size={18} color="#475569" />
              </TouchableOpacity>
            </View>

            <View style={{ backgroundColor: '#F8FAFC', borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#E2E8F0', gap: 4 }}>
              <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#1E293B' }}>
                Cashier: {activeStaffRecord?.name || user?.name || 'Cashier'}
                {assignedCashierFloors.length > 0 ? `  •  Floor: ${assignedCashierFloors.join(', ')}` : ''}
              </Text>
              <Text style={{ fontSize: 12, color: '#475569', lineHeight: 17 }}>
                Main shift pehle se active hai ({activeShift?.cashierName || 'Main Cashier'}). Apna drawer opening balance add karein taa ke aapki cashier-wise report accurate bane.
              </Text>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#334155' }}>
                Your Opening Drawer Balance (Rs.) / آپ کا اوپننگ کیش
              </Text>
              <TextInput
                style={{
                  borderWidth: 1.5,
                  borderColor: '#CBD5E1',
                  borderRadius: 10,
                  paddingHorizontal: 14,
                  paddingVertical: 11,
                  fontSize: 18,
                  fontWeight: '900',
                  color: '#0F172A',
                  backgroundColor: '#FFFFFF',
                }}
                keyboardType="numeric"
                value={cashierDrawerFloatInput}
                onChangeText={setCashierDrawerFloatInput}
                placeholder="e.g. 5000"
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                {['0', '2000', '5000', '10000', '20000'].map((amt) => {
                  const sel = cashierDrawerFloatInput === amt;
                  return (
                    <TouchableOpacity
                      key={amt}
                      onPress={() => setCashierDrawerFloatInput(amt)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 8,
                        backgroundColor: sel ? '#FEF3C7' : '#F1F5F9',
                        borderWidth: 1,
                        borderColor: sel ? '#D97706' : '#CBD5E1',
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '800', color: sel ? '#92400E' : '#475569' }}>
                        Rs. {parseInt(amt, 10).toLocaleString()}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 5 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>Note (Optional)</Text>
              <TextInput
                style={{
                  borderWidth: 1,
                  borderColor: '#CBD5E1',
                  borderRadius: 9,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  fontSize: 13,
                  color: '#0F172A',
                  backgroundColor: '#FFFFFF',
                }}
                value={cashierDrawerNotesInput}
                onChangeText={setCashierDrawerNotesInput}
                placeholder="e.g. Rooftop counter petty cash..."
              />
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 2 }}>
              <TouchableOpacity
                style={[styles.modalPrimaryBtn, { flex: 1, backgroundColor: '#E2E8F0' }]}
                onPress={() => setCashierDrawerModalVisible(false)}
              >
                <Text style={[styles.modalPrimaryBtnText, { color: '#334155' }]}>Later</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={isSavingCashierDrawer}
                style={[styles.modalPrimaryBtn, { flex: 2, backgroundColor: '#15803D' }]}
                onPress={handleConfirmCashierDrawerFloat}
              >
                <Text style={styles.modalPrimaryBtnText}>
                  {isSavingCashierDrawer ? 'Saving...' : 'Save Opening Balance'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
      {/* PHASE 4 #13: ITEM-WISE SPLIT BILL MODAL (Settle Part #1 while Remaining Items stay open on table!) */}
      <Modal visible={splitBillModalVisible} transparent animationType="fade">
        <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.78)', justifyContent: 'center', alignItems: 'center', padding: 16 }}>
          <View style={{ width: '100%', maxWidth: 520, maxHeight: '88%', backgroundColor: '#FFFFFF', borderRadius: 18, overflow: 'hidden', borderWidth: 2, borderColor: '#F59E0B' }}>
            <View style={{ backgroundColor: '#FFFBEB', padding: 14, borderBottomWidth: 1, borderBottomColor: '#FDE68A', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15.5, fontWeight: '900', color: '#92400E' }}>
                  ✂️ Split Bill by Items — {selectedTableObj?.name || 'Table'}
                </Text>
                <Text style={{ fontSize: 11.5, fontWeight: '600', color: '#B45309' }}>
                  Select items for Guest #1 bill. Unselected items stay open on the table!
                </Text>
              </View>
              <TouchableOpacity onPress={() => setSplitBillModalVisible(false)} style={{ padding: 6 }}>
                <Ionicons name="close" size={20} color="#92400E" />
              </TouchableOpacity>
            </View>
            {(() => {
              const splitItems: OrderItem[] = [];
              const remainItems: OrderItem[] = [];
              cart.forEach((it) => {
                const chosen = Math.max(0, Math.min(it.qty, Number(splitQtys[it.id] || 0)));
                if (chosen > 0) splitItems.push({ ...it, qty: chosen });
                if (it.qty - chosen > 0) remainItems.push({ ...it, qty: it.qty - chosen });
              });
              const partSub = splitItems.reduce((s, i) => s + Number(i.price || 0) * Number(i.qty || 1), 0);
              const partTax = partSub * effectiveTaxRate;
              const partSvc =
                orderType === 'dine-in' && systemSettings.serviceChargeEnabled
                  ? Math.round(partSub * ((systemSettings.serviceChargePercent || 0) / 100))
                  : 0;
              const partTotal = systemSettings.roundTotals ? Math.round(partSub + partTax + partSvc) : (partSub + partTax + partSvc);
              const remainSub = remainItems.reduce((s, i) => s + Number(i.price || 0) * Number(i.qty || 1), 0);
              const canConfirmSplit = splitItems.length > 0 && remainItems.length > 0;
              return (
                <>
                  <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingTop: 10 }}>
                    <TouchableOpacity
                      style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#EEF2FF', borderWidth: 1, borderColor: '#C7D2FE' }}
                      onPress={() => {
                        const halfMap: Record<string, number> = {};
                        let pickedAny = false;
                        cart.forEach((it, idx) => {
                          const h = it.qty > 1 ? Math.floor(it.qty / 2) : (idx % 2 === 0 ? 1 : 0);
                          halfMap[it.id] = h;
                          if (h > 0) pickedAny = true;
                        });
                        if (!pickedAny && cart[0]) halfMap[cart[0].id] = 1;
                        setSplitQtys(halfMap);
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#3730A3' }}>Auto Half (~50%)</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#CBD5E1' }}
                      onPress={() => {
                        const cleared: Record<string, number> = {};
                        cart.forEach((it) => { cleared[it.id] = 0; });
                        setSplitQtys(cleared);
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#475569' }}>Clear All</Text>
                    </TouchableOpacity>
                  </View>
                  <ScrollView style={{ maxHeight: 280, paddingHorizontal: 14, paddingVertical: 10 }}>
                    {cart.map((it) => {
                      const chosen = Math.max(0, Math.min(it.qty, Number(splitQtys[it.id] || 0)));
                      return (
                        <View key={it.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }}>
                          <View style={{ flex: 1, paddingRight: 8 }}>
                            <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F172A' }}>{it.name}</Text>
                            <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '600' }}>
                              Rs. {Math.round(it.price).toLocaleString()} × {it.qty} on table
                            </Text>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <TouchableOpacity
                              onPress={() => setSplitQtys((p) => ({ ...p, [it.id]: Math.max(0, (p[it.id] || 0) - 1) }))}
                              style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center' }}
                            >
                              <Text style={{ fontSize: 16, fontWeight: '900', color: '#334155' }}>-</Text>
                            </TouchableOpacity>
                            <Text style={{ minWidth: 36, textAlign: 'center', fontSize: 13.5, fontWeight: '900', color: chosen > 0 ? '#059669' : '#94A3B8' }}>
                              {chosen}/{it.qty}
                            </Text>
                            <TouchableOpacity
                              onPress={() => setSplitQtys((p) => ({ ...p, [it.id]: Math.min(it.qty, (p[it.id] || 0) + 1) }))}
                              style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#6EE7B7', alignItems: 'center', justifyContent: 'center' }}
                            >
                              <Text style={{ fontSize: 16, fontWeight: '900', color: '#047857' }}>+</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      );
                    })}
                  </ScrollView>
                  <View style={{ padding: 14, borderTopWidth: 1, borderTopColor: '#E2E8F0', backgroundColor: '#F8FAFC', gap: 10 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <View>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B' }}>THIS SPLIT BILL</Text>
                        <Text style={{ fontSize: 18, fontWeight: '900', color: '#059669' }}>
                          Rs. {Math.round(partTotal + (splitPayMethod === 'card' && cardPraTaxRate > 0 ? Math.round(partTotal * cardPraTaxRate) : 0)).toLocaleString()}
                        </Text>
                        {splitPayMethod === 'card' && cardPraTaxRate > 0 && partTotal > 0 && (
                          <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#1D4ED8' }}>
                            Incl. {cardPraTaxLabel} ({cardPraTaxRatePercent}%): Rs. {Math.round(partTotal * cardPraTaxRate).toLocaleString()}
                          </Text>
                        )}
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B' }}>STAYS ON TABLE</Text>
                        <Text style={{ fontSize: 15, fontWeight: '800', color: '#B45309' }}>Rs. {Math.round(remainSub).toLocaleString()} ({remainItems.reduce((s, i) => s + i.qty, 0)} items)</Text>
                      </View>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {(['cash', 'card', 'online'] as const).map((m) => (
                        <TouchableOpacity
                          key={m}
                          onPress={() => setSplitPayMethod(m)}
                          style={{
                            flex: 1,
                            paddingVertical: 8,
                            borderRadius: 9,
                            alignItems: 'center',
                            backgroundColor: splitPayMethod === m ? '#52171B' : '#FFFFFF',
                            borderWidth: 1,
                            borderColor: splitPayMethod === m ? '#52171B' : '#CBD5E1',
                          }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '900', color: splitPayMethod === m ? '#F3D179' : '#334155' }}>
                            {m.toUpperCase()}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    {!canConfirmSplit && (
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#B45309', textAlign: 'center' }}>
                        Select at least 1 item to pay AND leave at least 1 item on table (or use normal Settle for full bill).
                      </Text>
                    )}
                    <TouchableOpacity
                      disabled={!canConfirmSplit}
                      style={{
                        paddingVertical: 12,
                        borderRadius: 11,
                        backgroundColor: canConfirmSplit ? '#059669' : '#CBD5E1',
                        alignItems: 'center',
                      }}
                      onPress={() => {
                        if (!canConfirmSplit || !selectedTableId || !selectedTableObj) return;
                        const nextPart = Number(selectedTableObj.splitBillCount || 0) + 1;
                        const cashierLabel = user?.name ? formatStaffWithExactRole(user.name, role === 'admin' ? 'Admin' : 'Cashier') : 'POS Cashier';
                        const orderCreatorLabel = selectedServer ? formatStaffWithExactRole(selectedServer, 'Order Taker') : cashierLabel;
                        const splitCardPra = splitPayMethod === 'card' && cardPraTaxRate > 0 ? Math.round(partTotal * cardPraTaxRate) : 0;
                        const finalSplitTotal = Math.round(partTotal + splitCardPra);
                        const splitInv = createInvoicePayload({
                          ownerKey: `${selectedTableObj.id}_split_${nextPart}`,
                          orderType: 'dine-in',
                          server: orderCreatorLabel,
                          orderTakenBy: orderCreatorLabel,
                          cashier: cashierLabel,
                          tableId: selectedTableObj.id,
                          tableName: `${selectedTableObj.name} (Split #${nextPart})`,
                          tableOccupiedSince: selectedTableObj.occupiedSince,
                          isSplitBill: true,
                          splitBillPart: nextPart,
                          items: splitItems,
                          subTotal: partSub,
                          discount: 0,
                          tax: Math.round(partTax + splitCardPra),
                          ...(splitCardPra > 0
                            ? {
                              praTax: splitCardPra,
                              praTaxRate: cardPraTaxRatePercent,
                              praTaxLabel: cardPraTaxLabel,
                            }
                            : {}),
                          serviceCharge: partSvc > 0 ? partSvc : undefined,
                          total: finalSplitTotal,
                          payments: [{ type: splitPayMethod, amount: finalSplitTotal }],
                          tenderedAmount: finalSplitTotal,
                          changeReturned: 0,
                          notes: `Split Bill Part #${nextPart} (${splitPayMethod.toUpperCase()}) — Remaining ${remainItems.reduce((s, i) => s + i.qty, 0)} item(s) still open on ${selectedTableObj.name}`,
                        });
                        saveInvoice(splitInv);
                        useRestaurantStore.getState().updateTable(selectedTableObj.id, {
                          status: 'occupied',
                          orders: remainItems,
                          billTotal: remainSub,
                          splitBillCount: nextPart,
                          tempBillPrintedTotal: undefined,
                          ordersUpdatedAt: Date.now(),
                        });
                        postPosSettleWithOutbox({
                          invoice: splitInv,
                          tableId: selectedTableObj.id,
                          isSplitBill: true,
                          remainingOrders: remainItems,
                          settleBeforeMs: Date.now(),
                        }).catch(() => { });
                        broadcastImmediately();
                        setCart(remainItems);
                        setLoadedCart(JSON.parse(JSON.stringify(remainItems)));
                        setPayments([{ type: 'cash', amount: Math.round(remainSub) }]);
                        setSplitBillModalVisible(false);
                        printInvoiceReceipt(splitInv);
                        showKdsToast(`✂️ Split Bill #${nextPart} (Rs. ${Math.round(partTotal).toLocaleString()} ${splitPayMethod.toUpperCase()}) paid! Remaining Rs. ${Math.round(remainSub).toLocaleString()} stays open on ${selectedTableObj.name}.`);
                      }}
                    >
                      <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#FFFFFF' }}>
                        Settle Split Part #{Number(selectedTableObj?.splitBillCount || 0) + 1} (Rs. {Math.round(partTotal).toLocaleString()}) & Print
                      </Text>
                    </TouchableOpacity>
                  </View>
                </>
              );
            })()}
          </View>
        </View>
      </Modal>
      {/* DUPLICATE PARKED TAKEAWAY ALERT MODAL (prevents accidental double-entry & leftover pending bills) */}
      <Modal
        visible={Boolean(duplicateTakeawayModal)}
        transparent
        animationType="fade"
        onRequestClose={() => setDuplicateTakeawayModal(null)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.72)', justifyContent: 'center', alignItems: 'center', padding: 18 }}>
          <View style={{ width: '100%', maxWidth: 480, backgroundColor: '#FFFFFF', borderRadius: 16, overflow: 'hidden', borderWidth: 1, borderColor: '#FDE68A' }}>
            <View style={{ backgroundColor: '#7C2D12', paddingHorizontal: 18, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                <Ionicons name="warning" size={22} color="#FDE047" />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '900', color: '#FEF08A' }}>
                    Same Order Pehle Se Pending Mein Hai!
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#FED7AA', marginTop: 1 }}>
                    Possible Duplicate Parked Takeaway Detected
                  </Text>
                </View>
              </View>
            </View>
            {duplicateTakeawayModal && (
              <View style={{ padding: 16, gap: 12 }}>
                <Text style={{ fontSize: 12.5, color: '#334155', lineHeight: 18 }}>
                  Aap jo bill abhi settle kar rahe hain (<Text style={{ fontWeight: '800', color: '#0F172A' }}>{duplicateTakeawayModal.currentLabel} • Rs. {duplicateTakeawayModal.currentTotal.toLocaleString()}</Text>), us jaisa bilkul same order pehle se <Text style={{ fontWeight: '800' }}>Pending Takeaways</Text> mein save hai:
                </Text>

                <View style={{ backgroundColor: '#FFFBEB', borderWidth: 1.5, borderColor: '#F59E0B', borderRadius: 12, padding: 12, gap: 6 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <View style={{ backgroundColor: '#92400E', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}>
                      <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#FEF3C7' }}>
                        {duplicateTakeawayModal.match.invoiceRef}
                      </Text>
                    </View>
                    <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}>
                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#92400E' }}>
                        {duplicateTakeawayModal.match.matchReason === 'guest_and_total'
                          ? 'Same Customer & Amount'
                          : 'Same Items & Amount'}
                      </Text>
                    </View>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
                    <Text style={{ fontSize: 14, fontWeight: '900', color: '#0F172A', flex: 1 }}>
                      {duplicateTakeawayModal.match.guestLabel}
                    </Text>
                    <Text style={{ fontSize: 15, fontWeight: '900', color: '#B45309' }}>
                      Rs. {duplicateTakeawayModal.match.amount.toLocaleString()}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 11.5, color: '#475569' }} numberOfLines={2}>
                    Items: {duplicateTakeawayModal.match.itemsSummary}
                  </Text>
                  <Text style={{ fontSize: 10.5, color: '#64748B' }}>
                    Parked at: {new Date(duplicateTakeawayModal.match.openedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </Text>
                </View>

                <Text style={{ fontSize: 11.5, color: '#475569', lineHeight: 16 }}>
                  Agar yeh wahi customer payment kar raha hai to pehle se maujood <Text style={{ fontWeight: '800' }}>{duplicateTakeawayModal.match.invoiceRef}</Text> ko settle karein taake woh Pending mein na phansa rahe. Agar kisi doosre customer ka alag order hai to "Alag Naya Bill Banayein" chunein.
                </Text>

                <View style={{ gap: 8, marginTop: 4 }}>
                  <TouchableOpacity
                    onPress={duplicateTakeawayModal.onLinkExisting}
                    style={{ backgroundColor: '#059669', borderRadius: 10, paddingVertical: 12, paddingHorizontal: 14, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 }}
                  >
                    <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                    <Text style={{ fontSize: 13, fontWeight: '900', color: '#FFFFFF' }}>
                      Isi Pending Bill ({duplicateTakeawayModal.match.invoiceRef}) Ko Settle Karein
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={duplicateTakeawayModal.onCreateSeparate}
                    style={{ backgroundColor: '#EFF6FF', borderWidth: 1, borderColor: '#93C5FD', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14, alignItems: 'center' }}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#1D4ED8' }}>
                      Nahi, Yeh Doosre Customer Ka Alag Bill Hai (New INV)
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setDuplicateTakeawayModal(null)}
                    style={{ paddingVertical: 8, alignItems: 'center' }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B' }}>
                      Cancel • Wapas Checkout Par Jayein
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        </View>
      </Modal>
      {/* PHASE 2 #5: QUICK SWITCH CASHIER / LOCK COUNTER PIN MODAL */}
      <Modal
        visible={quickSwitchModalVisible || isCounterLocked}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!isCounterLocked) setQuickSwitchModalVisible(false);
        }}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.82)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ width: '100%', maxWidth: 400, backgroundColor: '#FFFFFF', borderRadius: 18, overflow: 'hidden', borderWidth: 2, borderColor: isCounterLocked ? '#DC2626' : '#059669' }}>
            <View style={{ backgroundColor: isCounterLocked ? '#FEF2F2' : '#ECFDF5', padding: 16, borderBottomWidth: 1, borderBottomColor: isCounterLocked ? '#FECACA' : '#A7F3D0', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons name={isCounterLocked ? 'lock-closed' : 'people-circle'} size={26} color={isCounterLocked ? '#DC2626' : '#059669'} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15.5, fontWeight: '900', color: isCounterLocked ? '#991B1B' : '#065F46' }}>
                  {isCounterLocked ? 'POS Counter Locked' : 'Quick Switch Cashier (PIN)'}
                </Text>
                <Text style={{ fontSize: 11.5, fontWeight: '600', color: '#475569' }}>
                  Current: {user?.name || 'Cashier'} • Cart & open tables stay intact
                </Text>
              </View>
            </View>
            <View style={{ padding: 16, gap: 12 }}>
              <TextInput
                value={quickSwitchPin}
                onChangeText={(v) => { setQuickSwitchPin(v.replace(/\s/g, '')); setQuickSwitchError(''); }}
                placeholder="Enter Cashier / Manager PIN"
                placeholderTextColor="#94A3B8"
                secureTextEntry
                keyboardType="numeric"
                autoFocus
                onSubmitEditing={() => handleQuickSwitchByPin()}
                style={{ borderWidth: 1.5, borderColor: quickSwitchError ? '#DC2626' : '#CBD5E1', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 18, fontWeight: '900', letterSpacing: 6, textAlign: 'center', color: '#0F172A' }}
              />
              {Boolean(quickSwitchError) && (
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#DC2626', textAlign: 'center' }}>{quickSwitchError}</Text>
              )}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((k) => (
                  <TouchableOpacity
                    key={k}
                    style={{ width: '30%', paddingVertical: 11, borderRadius: 10, backgroundColor: k === 'C' ? '#FEE2E2' : k === '⌫' ? '#FEF3C7' : '#F1F5F9', alignItems: 'center' }}
                    onPress={() => {
                      setQuickSwitchError('');
                      if (k === 'C') setQuickSwitchPin('');
                      else if (k === '⌫') setQuickSwitchPin((p) => p.slice(0, -1));
                      else setQuickSwitchPin((p) => (p.length < 8 ? p + k : p));
                    }}
                  >
                    <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F172A' }}>{k}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                {!isCounterLocked && (
                  <>
                    <TouchableOpacity
                      style={{ flex: 1, paddingVertical: 11, borderRadius: 10, backgroundColor: '#F1F5F9', alignItems: 'center' }}
                      onPress={() => { setQuickSwitchModalVisible(false); setQuickSwitchPin(''); setQuickSwitchError(''); }}
                    >
                      <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#475569' }}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={{ flex: 1, paddingVertical: 11, borderRadius: 10, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5', alignItems: 'center' }}
                      onPress={() => { setIsCounterLocked(true); setQuickSwitchPin(''); setQuickSwitchError(''); }}
                    >
                      <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#DC2626' }}>🔒 Lock</Text>
                    </TouchableOpacity>
                  </>
                )}
                <TouchableOpacity
                  style={{ flex: 1.4, paddingVertical: 11, borderRadius: 10, backgroundColor: '#059669', alignItems: 'center' }}
                  onPress={() => handleQuickSwitchByPin()}
                >
                  <Text style={{ fontSize: 13, fontWeight: '900', color: '#FFFFFF' }}>
                    {isCounterLocked ? 'Unlock Counter' : 'Switch Cashier'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>
      {/* PHASE 1 #2: FRAUD / TEMP-BILL DROP / HEAVY DISCOUNT AUTHORIZATION MODAL */}
      <Modal visible={Boolean(fraudAuthModal)} transparent animationType="fade">
        <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.72)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ width: '100%', maxWidth: 440, backgroundColor: '#FFFFFF', borderRadius: 16, overflow: 'hidden', borderWidth: 2, borderColor: '#DC2626' }}>
            <View style={{ backgroundColor: '#FEF2F2', padding: 16, borderBottomWidth: 1, borderBottomColor: '#FECACA', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons name="shield-checkmark" size={24} color="#DC2626" />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '900', color: '#991B1B' }}>Manager / Master Authorization Required</Text>
                <Text style={{ fontSize: 11.5, color: '#B91C1C', fontWeight: '600' }}>Billing Leakage & Fraud Guard</Text>
              </View>
            </View>
            <View style={{ padding: 16, gap: 10 }}>
              {(fraudAuthModal?.reasons || []).map((r, idx) => (
                <View key={idx} style={{ backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FDE68A', borderRadius: 8, padding: 10 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#92400E' }}>⚠️ {r}</Text>
                </View>
              ))}
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155', marginTop: 4 }}>
                {isCancellationPasswordRequired(systemSettings)
                  ? 'Enter Master Cancellation Password:'
                  : 'Enter Admin / Manager PIN (or Cancellation Password):'}
              </Text>
              <TextInput
                value={fraudAuthSecret}
                onChangeText={(v) => { setFraudAuthSecret(v); setFraudAuthError(''); }}
                placeholder="Enter PIN / Password"
                placeholderTextColor="#94A3B8"
                secureTextEntry
                autoFocus
                style={{ borderWidth: 1.5, borderColor: fraudAuthError ? '#DC2626' : '#CBD5E1', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, fontWeight: '800', color: '#0F172A' }}
              />
              {Boolean(fraudAuthError) && (
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#DC2626' }}>{fraudAuthError}</Text>
              )}
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
                <TouchableOpacity
                  style={{ flex: 1, paddingVertical: 11, borderRadius: 10, backgroundColor: '#F1F5F9', alignItems: 'center' }}
                  onPress={() => { setFraudAuthModal(null); setFraudAuthSecret(''); setFraudAuthError(''); }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#475569' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={{ flex: 1.4, paddingVertical: 11, borderRadius: 10, backgroundColor: '#DC2626', alignItems: 'center' }}
                  onPress={() => {
                    const check = verifyFraudAuthSecret(fraudAuthSecret, systemSettings, staff);
                    if (!check.ok) {
                      setFraudAuthError(check.error || 'Invalid PIN or Password.');
                      return;
                    }
                    const cb = fraudAuthModal?.onAuthorized;
                    setFraudAuthModal(null);
                    setFraudAuthSecret('');
                    setFraudAuthError('');
                    if (cb) cb(check.authorizedBy || 'Authorized Manager');
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '900', color: '#FFFFFF' }}>Verify & Settle Bill</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>
      <CancellationPasswordModal
        visible={isCancelAuthOpen}
        title={cancelPromptConfig?.title || 'Authorize Cancellation'}
        actionSummary={cancelPromptConfig?.actionSummary}
        confirmLabel={cancelPromptConfig?.confirmLabel}
        onCancel={closeCancelPrompt}
        onVerified={handleCancelAuthVerified}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F1F5F9',
  },

  /* 1. TOP COMMAND BAR */
  topBar: {
    minHeight: 54,
    backgroundColor: '#24050A',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(212, 175, 55, 0.3)',
    rowGap: 6,
    columnGap: 10,
  },
  topBarLeft: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    flexShrink: 1,
    gap: 8,
  },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.3)',
  },
  brandWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  brandText: {
    color: '#F3D179',
    fontSize: 14,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  topOrderTypeGroup: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderRadius: 9,
    padding: 3,
    gap: 3,
    marginLeft: 6,
  },
  topOrderTypeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
  },
  topOrderTypeBtnActive: {
    backgroundColor: '#D4AF37',
  },
  topOrderTypeText: {
    color: '#E2E8F0',
    fontSize: 12,
    fontWeight: '700',
  },
  topOrderTypeTextActive: {
    color: '#24050A',
    fontWeight: '900',
  },
  topOrderKey: {
    fontSize: 10,
    fontWeight: '800',
    color: '#94A3B8',
    marginLeft: 2,
  },
  topSearchWrap: {
    flex: 1,
    maxWidth: 400,
    height: 36,
    backgroundColor: '#FFFFFF',
    borderRadius: 9,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    gap: 7,
  },
  topSearchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
    fontWeight: '600',
    paddingVertical: 0,
  },
  topBarRight: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexShrink: 1,
    gap: 6,
  },
  topActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.25)',
  },
  topActionBtnCompact: {
    height: 31,
    paddingHorizontal: 8,
    gap: 4,
  },
  topActionBtnHighlight: {
    backgroundColor: 'rgba(245, 158, 11, 0.18)',
    borderColor: '#F59E0B',
  },
  topActionText: {
    color: '#F8FAFC',
    fontSize: 12,
    fontWeight: '700',
  },
  topCountBadge: {
    backgroundColor: '#D4AF37',
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  topCountBadgeText: {
    color: '#24050A',
    fontSize: 11,
    fontWeight: '900',
  },
  topShiftBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.4)',
  },
  shiftGreenDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#10B981',
  },
  topShiftText: {
    color: '#A7F3D0',
    fontSize: 12,
    fontWeight: '800',
  },

  /* FULL-PAGE MODE SWITCHER */
  mobileTabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1.5,
    borderBottomColor: '#CBD5E1',
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 8,
  },
  mobileTabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 4,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
  },
  mobileTabBtnActive: {
    backgroundColor: '#52141C',
    borderColor: '#D4AF37',
  },
  mobileTabText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#334155',
  },
  mobileTabTextActive: {
    color: '#F3D179',
    fontWeight: '900',
  },

  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ECFDF5',
    borderBottomWidth: 1,
    borderBottomColor: '#A7F3D0',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  toastBannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: '#065F46',
  },

  /* 2. WORKSPACE */
  workspace: {
    flex: 1,
    flexDirection: 'row',
    overflow: 'hidden',
  },

  /* LEFT CATEGORY RAIL */
  categoryRail: {
    width: 265,
    backgroundColor: '#FFFFFF',
    borderRightWidth: 1,
    borderRightColor: '#E2E8F0',
  },
  categoryRailMobile: {
    width: '100%',
    height: 62,
    borderRightWidth: 0,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  categoryRailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  categoryRailTitle: {
    fontSize: 12,
    fontWeight: '900',
    color: '#334155',
    letterSpacing: 0.8,
  },
  categoryRailCount: {
    fontSize: 12,
    fontWeight: '900',
    color: '#52141C',
    backgroundColor: '#FDF2F4',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
  },
  categoryRailScroll: {
    padding: 10,
    gap: 8,
  },
  categoryRailScrollMobile: {
    paddingHorizontal: 10,
    alignItems: 'center',
    gap: 8,
  },
  categoryItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 13,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderLeftWidth: 5,
    gap: 10,
  },
  categoryItemMobile: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    height: 44,
  },
  categoryItemActive: {
    backgroundColor: '#52141C',
  },
  categoryIconBox: {
    width: 36,
    height: 36,
    borderRadius: 9,
    backgroundColor: '#FDF2F4',
    alignItems: 'center',
    justifyContent: 'center',
  },
  categoryIconBoxActive: {
    backgroundColor: '#D4AF37',
  },
  categoryName: {
    flex: 1,
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
    lineHeight: 18,
  },
  categoryNameActive: {
    color: '#FFFFFF',
    fontWeight: '900',
  },
  categoryBadge: {
    backgroundColor: '#E2E8F0',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  categoryBadgeActive: {
    backgroundColor: 'rgba(212, 175, 55, 0.25)',
  },
  categoryBadgeText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#475569',
  },
  categoryBadgeTextActive: {
    color: '#F3D179',
  },

  /* CENTER DISH CATALOG */
  catalogPane: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  catalogFilterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    gap: 10,
  },
  activeCatTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0F172A',
  },
  activeCatCountPill: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  activeCatCountText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#475569',
  },
  cuisinePillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  cuisinePill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  cuisinePillActive: {
    backgroundColor: '#52141C',
    borderColor: '#52141C',
  },
  cuisinePillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  cuisinePillTextActive: {
    color: '#F3D179',
  },

  dishGridContent: {
    padding: 12,
  },
  dishGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  dishRow: {
    gap: 10,
    marginBottom: 10,
  },
  dishCard: {
    minWidth: 0,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    overflow: 'hidden',
  },
  dishCardActive: {
    borderColor: '#52141C',
    backgroundColor: '#FFFDF9',
  },
  dishImgBox: {
    height: 92,
    backgroundColor: '#1E080C',
    position: 'relative',
  },
  dishImg: {
    width: '100%',
    height: '100%',
  },
  dishImgFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dishPriceTag: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  dishPriceTagActive: {
    backgroundColor: '#D4AF37',
  },
  dishPriceTagText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '900',
  },
  dishQtyBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: '#52141C',
    borderWidth: 1.5,
    borderColor: '#D4AF37',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 12,
  },
  dishQtyBadgeText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '900',
  },
  soldOutOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  soldOutOverlayText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '900',
    backgroundColor: '#DC2626',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
  },
  dishBody: {
    padding: 10,
    justifyContent: 'space-between',
    flex: 1,
    gap: 6,
  },
  dishTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0F172A',
    lineHeight: 18,
  },
  dishFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dishMetaWrap: {
    flex: 1,
    marginRight: 6,
  },
  dishCategoryLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  dishPriceText: {
    fontSize: 13,
    fontWeight: '900',
    color: '#52141C',
    marginTop: 2,
  },
  dishAddIcon: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dishAddIconActive: {
    backgroundColor: '#52141C',
  },
  emptyCatalogBox: {
    width: '100%',
    paddingVertical: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCatalogTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#475569',
    marginTop: 10,
  },
  emptyCatalogSub: {
    fontSize: 13,
    color: '#94A3B8',
    marginTop: 4,
  },

  /* RIGHT ORDER TICKET PANEL */
  ticketPanel: {
    width: 390,
    backgroundColor: '#FFFFFF',
    borderLeftWidth: 1,
    borderLeftColor: '#E2E8F0',
    display: 'flex',
    flexDirection: 'column',
  },
  mobileOrderTypeRow: {
    flexDirection: 'row',
    padding: 8,
    gap: 6,
    backgroundColor: '#F8FAFC',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  mobileOrderTypeBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 7,
    alignItems: 'center',
    backgroundColor: '#E2E8F0',
  },
  mobileOrderTypeBtnActive: {
    backgroundColor: '#52141C',
  },
  mobileOrderTypeText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#475569',
  },
  mobileOrderTypeTextActive: {
    color: '#F3D179',
  },
  ticketContextCard: {
    padding: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  contextRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  contextSelectBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  contextIconOrb: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  contextSmallLabel: {
    fontSize: 9.5,
    fontWeight: '800',
    color: '#64748B',
    letterSpacing: 0.4,
  },
  contextMainValue: {
    fontSize: 13.5,
    fontWeight: '900',
    color: '#0F172A',
  },
  contextActionPill: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
  },
  contextActionPillText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#52141C',
  },
  releaseTableIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FCA5A5',
    alignItems: 'center',
    justifyContent: 'center',
  },

  ticketItemsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  ticketItemsHeaderTitle: {
    fontSize: 11,
    fontWeight: '900',
    color: '#64748B',
    letterSpacing: 0.6,
  },
  clearCartLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  clearCartLinkText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#DC2626',
  },

  ticketItemsScroll: {
    flex: 1,
  },
  ticketItemsContent: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 4,
  },
  emptyTicketBox: {
    paddingVertical: 50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTicketTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#64748B',
    marginTop: 8,
  },
  emptyTicketSub: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 2,
    textAlign: 'center',
    maxWidth: 220,
  },

  /* SPACIOUS FULL-PAGE TICKET ITEM ROW */
  ticketRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    gap: 12,
    flexWrap: 'wrap',
  },
  ticketRowLeft: {
    flex: 1,
    flexBasis: 160,
    minWidth: 160,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  ticketRowIndex: {
    fontSize: 14,
    fontWeight: '900',
    color: '#64748B',
    width: 24,
  },
  ticketRowName: {
    fontSize: 15.5,
    fontWeight: '900',
    color: '#0F172A',
  },
  ticketRowUnit: {
    fontSize: 12.5,
    color: '#64748B',
    fontWeight: '700',
    marginTop: 2,
  },
  ticketRowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginLeft: 'auto',
  },
  qtyStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
  },
  qtyBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyBtnPlus: {
    backgroundColor: '#52141C',
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
  },
  qtyValText: {
    minWidth: 36,
    textAlign: 'center',
    fontSize: 15,
    fontWeight: '900',
    color: '#0F172A',
  },
  ticketRowSubtotal: {
    minWidth: 80,
    textAlign: 'right',
    fontSize: 15.5,
    fontWeight: '900',
    color: '#52141C',
  },
  removeRowBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FCA5A5',
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* FOOTER & TOTALS */
  ticketFooter: {
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    gap: 10,
  },
  summaryBox: {
    gap: 4,
  },
  summaryLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  summaryLabel: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: '600',
  },
  summaryVal: {
    fontSize: 12.5,
    color: '#1E293B',
    fontWeight: '800',
  },
  promoMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  promoMiniBtnText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#059669',
  },
  extraMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FFFBEB',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  extraMiniBtnText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#B45309',
  },
  extraInlinePanel: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FCD34D',
    borderRadius: 8,
    padding: 8,
    gap: 6,
    marginVertical: 2,
  },
  extraAmtInput: {
    width: 68,
    height: 28,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#F59E0B',
    borderRadius: 6,
    paddingHorizontal: 7,
    fontSize: 12.5,
    fontWeight: '900',
    color: '#0F172A',
    textAlign: 'center',
  },
  extraQuickChip: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FCD34D',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  extraQuickChipText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#B45309',
  },
  extraReasonChip: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  extraReasonChipActive: {
    backgroundColor: '#D97706',
    borderColor: '#B45309',
  },
  extraReasonChipText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#92400E',
  },
  extraReasonInput: {
    flex: 1,
    height: 30,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 6,
    paddingHorizontal: 8,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  extraDoneBtn: {
    backgroundColor: '#B45309',
    paddingHorizontal: 10,
    height: 30,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  extraDoneBtnText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '900',
  },
  grandTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  grandTotalLabel: {
    fontSize: 13,
    fontWeight: '900',
    color: '#0F172A',
  },
  grandTotalAmount: {
    fontSize: 22,
    fontWeight: '900',
    color: '#52141C',
  },

  secondaryActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 38,
    borderRadius: 9,
    borderWidth: 1,
  },
  secActionKot: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FCD34D',
  },
  secActionKotText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#B45309',
  },
  secActionSlip: {
    backgroundColor: '#F8FAFC',
    borderColor: '#CBD5E1',
  },
  secActionSlipText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#334155',
  },
  primaryPayBtn: {
    height: 46,
    borderRadius: 10,
    backgroundColor: '#D4AF37',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
  },
  primaryPayBtnText: {
    color: '#24050A',
    fontSize: 13.5,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  payBtnF9Badge: {
    backgroundColor: 'rgba(36, 5, 10, 0.14)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  payBtnF9Text: {
    color: '#24050A',
    fontSize: 11,
    fontWeight: '900',
  },

  /* ROUND OFF & REFERENCE CHECKOUT CONTROLS */
  roundOffBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  roundOffBtnActive: {
    backgroundColor: '#52141C',
    borderColor: '#52141C',
  },
  roundOffBtnText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#52141C',
  },
  roundOffClearMini: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundOffChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
    marginBottom: 6,
  },
  roundOffQuickChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  roundOffQuickChipText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#334155',
  },
  checkoutRoundOffBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#F3D179',
  },
  checkoutRoundOffBtnText: {
    fontSize: 11,
    fontWeight: '900',
    color: '#24050A',
  },
  referenceCheckoutCard: {
    backgroundColor: '#FFFBEB',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1.5,
    borderColor: '#F59E0B',
    marginBottom: 10,
  },
  refHeadChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#FDE68A',
  },
  refHeadChipActive: {
    backgroundColor: '#52141C',
    borderColor: '#D4AF37',
  },
  refHeadChipName: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  refHeadChipSub: {
    fontSize: 10,
    fontWeight: '700',
    color: '#92400E',
  },

  /* MOBILE / DESKTOP CENTERED FLOATING CART BAR */
  mobileFloatingBarWrap: {
    position: 'absolute',
    bottom: 14,
    left: 12,
    right: 12,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 40,
  },
  mobileFloatingBar: {
    width: '100%',
    maxWidth: 540,
    minHeight: 54,
    borderRadius: 999,
    backgroundColor: '#24050A',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderWidth: 1.5,
    borderColor: '#D4AF37',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28,
    shadowRadius: 12,
    elevation: 8,
  },
  mobileFloatingDivider: {
    width: 1,
    height: 22,
    backgroundColor: 'rgba(212, 175, 55, 0.4)',
  },
  mobileFloatingQtyCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#D4AF37',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mobileFloatingQtyText: {
    color: '#24050A',
    fontSize: 13,
    fontWeight: '900',
  },
  mobileFloatingLabel: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  mobileFloatingTotal: {
    color: '#F3D179',
    fontSize: 15,
    fontWeight: '900',
  },

  /* MODALS */
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0F172A',
  },
  modalSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  modalCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tableModalFilters: {
    padding: 12,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  filterChipActive: {
    backgroundColor: '#52141C',
    borderColor: '#52141C',
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  filterChipTextActive: {
    color: '#FFFFFF',
  },
  modalSearchBox: {
    height: 38,
    backgroundColor: '#F8FAFC',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    gap: 8,
  },
  modalSearchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
  },
  tableGridWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 14,
    gap: 10,
  },
  tablePickerCard: {
    width: '31.5%',
    minWidth: 160,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#F0FDF4',
    borderWidth: 1.5,
    borderColor: '#BBF7D0',
    gap: 4,
  },
  tablePickerCardBusy: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  tablePickerCardSelected: {
    borderColor: '#52141C',
    borderWidth: 2,
  },
  tablePickerName: {
    fontSize: 14.5,
    fontWeight: '900',
    color: '#0F172A',
  },
  tableStatusDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  tablePickerMeta: {
    fontSize: 11.5,
    color: '#64748B',
    fontWeight: '600',
  },
  tablePickerStatus: {
    fontSize: 12,
    fontWeight: '800',
    marginTop: 2,
  },
  inputLabel: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#334155',
  },
  textInputField: {
    height: 40,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 14,
    color: '#0F172A',
    backgroundColor: '#F8FAFC',
  },
  modalPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#52141C',
    paddingHorizontal: 16,
    height: 40,
    borderRadius: 8,
  },
  modalPrimaryBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  modalSecBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 16,
    height: 40,
    borderRadius: 8,
  },
  modalSecBtnText: {
    color: '#334155',
    fontSize: 13,
    fontWeight: '800',
  },
  custListRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  custListRowActive: {
    backgroundColor: '#FDF2F4',
  },
  custListName: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
  },
  custListPhone: {
    fontSize: 12,
    color: '#64748B',
  },
  variantChoiceBtn: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 14,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  variantChoiceName: {
    fontSize: 14.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  variantChoicePrice: {
    fontSize: 14.5,
    fontWeight: '900',
    color: '#52141C',
  },
  checkoutBody: {
    flexDirection: 'row',
    padding: 16,
    gap: 16,
  },
  checkoutLeftCol: {
    flex: 1.2,
    gap: 12,
  },
  checkoutRightCol: {
    flex: 1,
    gap: 12,
    justifyContent: 'space-between',
  },
  checkoutTotalBanner: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#24050A',
    padding: 14,
    borderRadius: 12,
  },
  checkoutTotalLabel: {
    color: '#F3D179',
    fontSize: 11,
    fontWeight: '800',
  },
  checkoutTotalItems: {
    color: '#CBD5E1',
    fontSize: 12,
  },
  checkoutTotalValue: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '900',
  },
  paymentLineCard: {
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  paymentMethodTabs: {
    flexDirection: 'row',
    gap: 6,
  },
  payMethodTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  payMethodTabActive: {
    backgroundColor: '#52141C',
    borderColor: '#52141C',
  },
  payMethodTabText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#475569',
  },
  splitPayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#52141C',
  },
  splitPayBtnText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#52141C',
  },
  quickCashRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  quickCashPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  quickCashText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  changeDueBanner: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  confirmSettleBtn: {
    height: 48,
    borderRadius: 10,
    backgroundColor: '#D4AF37',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  confirmSettleBtnText: {
    color: '#24050A',
    fontSize: 14,
    fontWeight: '900',
  },
  runningOrderCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 8,
    gap: 10,
  },
  runningOrderTitle: {
    fontSize: 14.5,
    fontWeight: '900',
    color: '#0F172A',
  },
  runningStatusPill: {
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  runningStatusText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#B45309',
  },
  runningOrderItems: {
    fontSize: 12.5,
    color: '#475569',
    marginTop: 2,
  },
  runningOrderAmount: {
    fontSize: 13.5,
    fontWeight: '900',
    color: '#52141C',
    marginTop: 2,
  },
  runningActionBtn: {
    paddingHorizontal: 10,
    height: 34,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
