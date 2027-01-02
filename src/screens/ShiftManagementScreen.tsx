import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import FullscreenButton from '../components/FullscreenButton';
import { SULTAN_LOGO_BASE64 } from '../constants/logoBase64';
import {
  DenominationBreakdownPills,
  DenominationCounterGrid,
} from '../components/DenominationCounterBox';
import { TouchNumericKeypad } from '../components/TouchNumericKeypad';
import { ItemSalesAndDrinksPanel } from '../components/ItemSalesAndDrinksPanel';
import { broadcastImmediately, flushPosSettleOutbox, getActiveServerHttpUrl } from '../services/syncService';
import { useAuthStore } from '../store/authStore';
import { useKitchenStore } from '../store/kitchenStore';
import { useOpsStore } from '../store/opsStore';
import { useRestaurantStore } from '../store/restaurantStore';
import { useRolePermissions, useRoleStore } from '../store/roleStore';
import {
  CashDenominations,
  INITIAL_DENOMINATIONS,
  ShiftRecord,
  ShiftType,
  calculateDenominationTotal,
  getShiftCashTipsTotal,
  useShiftStore,
} from '../store/shiftStore';
import { findActiveStaffMember } from '../utils/orderTakerScope';
import {
  collectPendingBills,
  filterShiftBlockingPendingBills,
  filterStaffKhataPendingBills,
  getPendingBillsTotal,
  PendingBillItem,
} from '../utils/pendingBillsHelper';
import StaffKhataParkModal from '../components/StaffKhataParkModal';
import { computeWaiterHandoverSummary } from '../utils/billingGuards';
import { usePlaylandStore } from '../store/playlandStore';
import {
  buildCashierIdentityKeys,
  buildFullShiftDetailedReport,
  buildFullShiftReportPrintHtml,
  CashierShiftSummaryRow,
  computeCashierWiseShiftReport,
  computeShiftSlipSummary,
  doesCashierRowMatchIdentity,
  doesInvoiceBelongToShift,
  doesPlaylandTicketBelongToShift,
  downloadHtmlAsPdf,
  filterCashierStaffList,
  formatDenominationBreakdownLines,
  getCashierDrawerInShift,
  getStaffAssignedFloors,
  getTotalShiftOpeningFloat,
  hasAnyDenominationCount,
  hasCashierOpenedDrawerInShift,
  isDedicatedCashierStaff,
  printHtmlDocument,
  sumCashierDenominations,
} from '../utils/shiftReportHelpers';

const REGISTER_OPTIONS = [
  'Counter #1 (Main Dining)',
  'Counter #2 (Family Hall)',
  'Takeaway & Delivery Counter',
  'Juice Bar & Cafe Counter',
];

function getAutoShiftType(): ShiftType {
  const hour = new Date().getHours();
  if (hour >= 6 && hour < 16) return 'Morning';
  if (hour >= 16 && hour < 24) return 'Evening';
  return 'Night';
}

export default function ShiftManagementScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ action?: string }>();
  const isNewDayHighlight = params?.action === 'newday';
  const { width } = useWindowDimensions();
  const isMobile = width < 768;

  // Stores
  const user = useAuthStore((s) => s.user);
  const staff = useRestaurantStore((s) => s.staff) || [];
  const invoices = useRestaurantStore((s) => s.invoices) || [];
  const tables = useRestaurantStore((s) => s.tables) || [];
  const floors = useRestaurantStore((s) => s.floors) || [];
  const tickets = useRestaurantStore((s) => s.tickets) || [];
  const pendingTakeaways = useRestaurantStore((s) => s.pendingTakeaways) || [];
  const salesReturns = useRestaurantStore((s) => s.salesReturns) || [];
  const cancelledOrderLogs = useRestaurantStore((s) => s.cancelledOrderLogs) || [];
  const operationalDayStartAt = useRestaurantStore((s) => s.operationalDayStartAt) || 0;
  const startNewDayReset = useRestaurantStore((s) => s.startNewDayReset);
  const expenses = useOpsStore((s) => s.expenses) || [];
  const inventory = useOpsStore((s) => s.inventory) || [];
  const chillerHandovers = useOpsStore((s) => s.chillerHandovers) || [];
  const damageRecords = useOpsStore((s) => s.damageRecords) || [];
  const kitchenConsumption = useKitchenStore((s) => s.kitchenConsumption) || [];
  const kitchenManualUsage = useKitchenStore((s) => s.kitchenManualUsage) || [];
  const kitchenCash = useKitchenStore((s) => s.kitchenCash) || [];
  const kitchenSessions = useKitchenStore((s) => s.kitchenSessions) || [];
  const [isStartingNewDay, setIsStartingNewDay] = useState(false);
  const [isCheckingCloseShift, setIsCheckingCloseShift] = useState(false);
  const [pendingBlockerModal, setPendingBlockerModal] = useState<{
    title: string;
    subtitle: string;
    items: PendingBillItem[];
    totalAmount: number;
  } | null>(null);
  const [staffKhataParkTarget, setStaffKhataParkTarget] = useState<PendingBillItem | null>(null);

  const allPendingBills = useMemo(
    () => collectPendingBills({ tables, pendingTakeaways, tickets, invoices }),
    [tables, pendingTakeaways, tickets, invoices]
  );
  const pendingBills = useMemo(
    () => filterShiftBlockingPendingBills(allPendingBills),
    [allPendingBills]
  );
  const staffPendingBills = useMemo(
    () => filterStaffKhataPendingBills(allPendingBills),
    [allPendingBills]
  );
  const pendingBillsTotal = useMemo(() => getPendingBillsTotal(pendingBills), [pendingBills]);
  const staffPendingBillsTotal = useMemo(() => getPendingBillsTotal(staffPendingBills), [staffPendingBills]);
  // Phase 1 #4: Live Per-Waiter Pending Cash Handover Ledger
  const waiterHandoverSummary = useMemo(
    () => computeWaiterHandoverSummary(tables, invoices),
    [tables, invoices]
  );
  // Phase 6 #16: Live Playland Pending Bills Reminder (separate ledger, non-blocking reminder on Shift Close)
  const playlandTickets = usePlaylandStore((s) => s.tickets) || [];
  const unpaidPlaylandBills = useMemo(
    () => playlandTickets.filter((pt) => pt && pt.status !== 'refunded' && pt.billStatus === 'pending'),
    [playlandTickets]
  );
  const unpaidPlaylandTotal = useMemo(
    () => unpaidPlaylandBills.reduce((sum, pt) => sum + Math.round(Number(pt.totalAmount || 0)), 0),
    [unpaidPlaylandBills]
  );
  const posBaseRoute = user?.role === 'admin' ? '/admin/pos' : '/manager/pos';
  const invoicesBaseRoute = user?.role === 'admin' ? '/admin/invoices' : '/manager/invoices';

  // Full Detailed Shift Report Modal State
  const [fullReportShift, setFullReportShift] = useState<ShiftRecord | null>(null);
  const [fullReportTab, setFullReportTab] = useState<'overview' | 'invoices' | 'dishes' | 'kitchen'>('overview');
  const [fullReportSearch, setFullReportSearch] = useState('');
  const [isSavingShiftPdf, setIsSavingShiftPdf] = useState(false);
  const [shiftPdfToast, setShiftPdfToast] = useState<string | null>(null);

  const shifts = useShiftStore((s) => s.shifts) || [];
  const activeShiftId = useShiftStore((s) => s.activeShiftId);
  const openShift = useShiftStore((s) => s.openShift);

  const { can, canViewRevenue } = useRolePermissions();
  const allRoles = useRoleStore((s) => s.roles) || [];
  const [adminPrivacyPreview, setAdminPrivacyPreview] = useState(false);

  const activeStaffRecord = useMemo(() => findActiveStaffMember(user, staff), [user, staff]);
  const eligibleCashierStaff = useMemo(() => filterCashierStaffList(staff, allRoles), [staff, allRoles]);
  const isDedicatedCashier = useMemo(
    () => isDedicatedCashierStaff(activeStaffRecord, user, allRoles),
    [activeStaffRecord, user, allRoles]
  );
  const myCashierKeys = useMemo(
    () => buildCashierIdentityKeys(user, activeStaffRecord),
    [user, activeStaffRecord]
  );

  // Strict Cashier Blind Audit for actual Cashiers; Administration/Management honor their configured canViewRevenue permission!
  const isCashierPrivacy = isDedicatedCashier || !canViewRevenue || adminPrivacyPreview;
  const isAdminUser = user?.role === 'admin' || (!isDedicatedCashier && can('canViewRevenue') && can('canStartCloseShift'));
  const closeShiftBlind = useShiftStore((s) => s.closeShiftBlind);
  const closeCashierDrawerBlind = useShiftStore((s) => s.closeCashierDrawerBlind);
  const reopenCashierDrawer = useShiftStore((s) => s.reopenCashierDrawer);
  const auditShift = useShiftStore((s) => s.auditShift);
  const updateShiftOpeningFloat = useShiftStore((s) => s.updateShiftOpeningFloat);
  const upsertCashierDrawer = useShiftStore((s) => s.upsertCashierDrawer);

  // Per-Cashier Close Counter State (shared between inline My Cash Counter card & Close Counter modal)
  const [closingCashierTarget, setClosingCashierTarget] = useState<CashierShiftSummaryRow | null>(null);
  const [closingCashierDraftOwnerId, setClosingCashierDraftOwnerId] = useState<string>('');
  const [closingCashierCountInput, setClosingCashierCountInput] = useState('');
  const [closingCashierNotes, setClosingCashierNotes] = useState('');
  const [closingCashierDenoms, setClosingCashierDenoms] = useState<CashDenominations>({ ...INITIAL_DENOMINATIONS });
  const [showInlineCashierDenoms, setShowInlineCashierDenoms] = useState(true);
  const [showClosingCashierDenoms, setShowClosingCashierDenoms] = useState(true);
  const [showClosingCashierKeypad, setShowClosingCashierKeypad] = useState(false);

  const handleUpdateClosingCashierDenoms = (nextDenoms: CashDenominations, ownerId?: string) => {
    setClosingCashierDenoms(nextDenoms);
    if (ownerId) setClosingCashierDraftOwnerId(ownerId);
    const computedTotal = Math.round(calculateDenominationTotal(nextDenoms));
    setClosingCashierCountInput(computedTotal > 0 ? String(computedTotal) : '');
  };

  // Admin: Open Additional Cashier Counter Picker Modal State
  const [openCounterPickerVisible, setOpenCounterPickerVisible] = useState(false);
  const [pickerCashierId, setPickerCashierId] = useState('');
  const [pickerOpeningFloat, setPickerOpeningFloat] = useState('5000');
  const [pickerNotes, setPickerNotes] = useState('');

  // Cashier Drawer Opening Float Modal State (for secondary cashiers or Admin editing per-cashier float)
  const [drawerModalTarget, setDrawerModalTarget] = useState<{
    shiftId: string;
    cashierId: string;
    cashierName: string;
    username?: string;
    assignedFloors?: string[];
  } | null>(null);
  const [drawerFloatDraft, setDrawerFloatDraft] = useState('5000');
  const [drawerNotesDraft, setDrawerNotesDraft] = useState('');

  const handleOpenCashierDrawerModal = (
    shiftId: string,
    target: { cashierId: string; cashierName: string; username?: string; assignedFloors?: string[]; currentFloat?: number }
  ) => {
    setDrawerModalTarget({
      shiftId,
      cashierId: target.cashierId,
      cashierName: target.cashierName,
      username: target.username,
      assignedFloors: target.assignedFloors,
    });
    setDrawerFloatDraft(String(target.currentFloat ?? 5000));
    setDrawerNotesDraft('');
  };

  const handleSaveCashierDrawerModal = () => {
    if (!drawerModalTarget) return;
    const parsed = Math.max(0, Math.round(Number(drawerFloatDraft) || 0));
    upsertCashierDrawer(drawerModalTarget.shiftId, {
      cashierId: drawerModalTarget.cashierId,
      cashierName: drawerModalTarget.cashierName,
      username: drawerModalTarget.username,
      assignedFloors: drawerModalTarget.assignedFloors,
      openingFloat: parsed,
      notes: drawerNotesDraft.trim() || undefined,
      editedBy: isAdminUser && user?.name ? `${user.name} (Admin)` : undefined,
    });
    broadcastImmediately();
    setDrawerModalTarget(null);
    setDrawerFloatDraft('5000');
    setDrawerNotesDraft('');
  };

  // Admin Edit Opening Float Modal State
  const [editingFloatShift, setEditingFloatShift] = useState<ShiftRecord | null>(null);
  const [editFloatInput, setEditFloatInput] = useState('');
  const [editFloatReason, setEditFloatReason] = useState('');

  const handleOpenEditFloatModal = (shift: ShiftRecord) => {
    if (!isAdminUser) return;
    setEditingFloatShift(shift);
    setEditFloatInput(String(shift.openingFloat || 0));
    setEditFloatReason(shift.openingFloatEditReason || '');
  };

  const handleSaveEditedFloat = () => {
    if (!isAdminUser || !editingFloatShift) return;
    const parsed = Math.max(0, Math.round(Number(editFloatInput) || 0));
    const actor = user?.name ? `${user.name} (Admin)` : 'Master Admin';
    updateShiftOpeningFloat(editingFloatShift.id, parsed, actor, editFloatReason);
    broadcastImmediately();
    setEditingFloatShift(null);
    setEditFloatInput('');
    setEditFloatReason('');
  };

  const [activeTab, setActiveTab] = useState<'active' | 'history'>('active');
  const [selectedShiftForDetail, setSelectedShiftForDetail] = useState<ShiftRecord | null>(null);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportModalType, setReportModalType] = useState<'X-Report' | 'Z-Report'>('Z-Report');

  // Form State: Open New Shift (strictly default to an Active Cashier — NEVER Administration / Master Admin!)
  const defaultCashierRec =
    (isDedicatedCashier && activeStaffRecord ? activeStaffRecord : undefined) || eligibleCashierStaff[0];
  const [newShiftType, setNewShiftType] = useState<ShiftType>(() => getAutoShiftType());
  const [newRegisterId, setNewRegisterId] = useState(REGISTER_OPTIONS[0]);
  const [newCashierId, setNewCashierId] = useState(defaultCashierRec?.id || user?.staffId || 'st-emp-f16');
  const [newCashierName, setNewCashierName] = useState(defaultCashierRec?.name || user?.name || 'Cashier');
  const [newOpeningFloat, setNewOpeningFloat] = useState('5000');

  useEffect(() => {
    usePlaylandStore.getState().syncFromServer().catch(() => {});
  }, []);

  useEffect(() => {
    if (eligibleCashierStaff.length === 0) return;
    if (!eligibleCashierStaff.some((s) => s.id === newCashierId)) {
      const pick = (isDedicatedCashier && activeStaffRecord ? activeStaffRecord : undefined) || eligibleCashierStaff[0];
      if (pick) {
        setNewCashierId(pick.id);
        setNewCashierName(pick.name);
      }
    }
  }, [eligibleCashierStaff, newCashierId, isDedicatedCashier, activeStaffRecord]);

  // Form State: Close Shift
  const [countedCashInput, setCountedCashInput] = useState('');
  const [showCountKeypad, setShowCountKeypad] = useState(true);
  const [showFloatKeypad, setShowFloatKeypad] = useState(false);
  const [showDenominations, setShowDenominations] = useState(false);
  const [denominations, setDenominations] = useState<CashDenominations>(INITIAL_DENOMINATIONS);
  const [cashierNotes, setCashierNotes] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [historyDatePreset, setHistoryDatePreset] = useState<'all' | 'today' | 'yesterday' | 'week' | 'month' | 'custom'>('all');
  const [historyFromDate, setHistoryFromDate] = useState('');
  const [historyToDate, setHistoryToDate] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | 'open' | 'balanced' | 'short'>('all');
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState<number>(10);
  const [expandedHistoryShiftId, setExpandedHistoryShiftId] = useState<string | null>(null);

  // Active shift object
  const activeShift = useMemo(() => {
    if (activeShiftId) {
      return shifts.find((s) => s.id === activeShiftId && s.status === 'open') || null;
    }
    return shifts.find((s) => s.status === 'open') || null;
  }, [shifts, activeShiftId]);

  // Denomination computed total
  const calculatedDenomTotal = useMemo(() => {
    return calculateDenominationTotal(denominations);
  }, [denominations]);

  // If user counted notes, keep input in sync
  useEffect(() => {
    if (showDenominations && calculatedDenomTotal > 0) {
      setCountedCashInput(String(calculatedDenomTotal));
    }
  }, [showDenominations, calculatedDenomTotal]);

  // Financials for active shift (Restaurant Invoices + Paid Playland Tickets)
  const shiftFinancials = useMemo(() => {
    if (!activeShift) {
      return {
        cashSales: 0,
        cardSales: 0,
        onlineSales: 0,
        referenceSales: 0,
        praTaxTotal: 0,
        praTaxBillsCount: 0,
        serviceChargeTotal: 0,
        serviceChargeBillsCount: 0,
        playlandSales: 0,
        playlandCashSales: 0,
        playlandTicketsCount: 0,
        totalSales: 0,
        ordersCount: 0,
        cashPayouts: 0,
        cashTipsTotal: 0,
        expectedCash: 0,
      };
    }

    const startT = activeShift.openedAt;
    const endT = activeShift.closedAt || Number.MAX_SAFE_INTEGER;

    const shiftInvoices = (invoices || []).filter((inv) => doesInvoiceBelongToShift(inv, activeShift));
    const shiftPlayland = (playlandTickets || []).filter((pt) => doesPlaylandTicketBelongToShift(pt, activeShift));

    let cashSales = 0;
    let cardSales = 0;
    let onlineSales = 0;
    let referenceSales = 0;
    let praTaxTotal = 0;
    let praTaxBillsCount = 0;
    let serviceChargeTotal = 0;
    let serviceChargeBillsCount = 0;
    let playlandSales = 0;
    let playlandCashSales = 0;
    let totalNetSales = 0;

    shiftInvoices.forEach((inv) => {
      const invNet = Number(inv.total || 0);
      totalNetSales += invNet;
      const invPra = Number(
        inv.praTax ||
        (Array.isArray(inv.payments) && inv.payments.some((p) => p?.type === 'card') ? inv.tax || 0 : 0)
      );
      if (invPra > 0) {
        praTaxTotal += invPra;
        praTaxBillsCount += 1;
      }
      const invSvc = Math.max(0, Number(inv.serviceCharge || 0));
      if (invSvc > 0) {
        serviceChargeTotal += invSvc;
        serviceChargeBillsCount += 1;
      }
      if (inv.payments && inv.payments.length > 0) {
        let pSum = 0;
        let invCash = 0;
        let invCard = 0;
        let invOnline = 0;
        let invReference = 0;
        inv.payments.forEach((p) => {
          const amt = Number(p.amount || 0);
          pSum += amt;
          if (p.type === 'card') invCard += amt;
          else if (p.type === 'online') invOnline += amt;
          else if (p.type === 'reference' || p.type === 'staff_khata') invReference += amt;
          else invCash += amt;
        });
        // Guard against any minor payment-array rounding discrepancy vs authoritative inv.total
        if (Math.abs(pSum - invNet) > 0.5 && inv.payments.length === 1) {
          const singleType = inv.payments[0]?.type;
          if (singleType === 'card') cardSales += invNet;
          else if (singleType === 'online') onlineSales += invNet;
          else if (singleType === 'reference' || singleType === 'staff_khata') referenceSales += invNet;
          else cashSales += invNet;
        } else {
          cashSales += invCash;
          cardSales += invCard;
          onlineSales += invOnline;
          referenceSales += invReference;
        }
      } else if (inv.referenceHeadId || inv.staffAccountId) {
        referenceSales += invNet;
      } else if (inv.status === 'settled' || !inv.status) {
        cashSales += invNet;
      }
    });

    shiftPlayland.forEach((pt) => {
      const amt = Math.round(Number(pt.totalAmount || 0));
      if (amt <= 0) return;
      playlandSales += amt;
      totalNetSales += amt;
      if (pt.paymentMethod === 'card') cardSales += amt;
      else if (pt.paymentMethod === 'online') onlineSales += amt;
      else if (pt.paymentMethod === 'reference' || pt.referenceHeadId || pt.referenceHeadName) referenceSales += amt;
      else {
        cashSales += amt;
        playlandCashSales += amt;
      }
    });

    const shiftExpenses = (expenses || []).filter((e) => {
      return e.method === 'cash' && e.at >= startT && e.at <= endT;
    });
    const cashTipsTotal = getShiftCashTipsTotal(activeShift);
    const cashPayouts = shiftExpenses.reduce((sum, e) => sum + e.amount, 0) + cashTipsTotal;
    const totalOpeningFloat = getTotalShiftOpeningFloat(activeShift);
    const expectedCash = totalOpeningFloat + cashSales - cashPayouts;

    return {
      cashSales,
      cardSales,
      onlineSales,
      referenceSales,
      praTaxTotal,
      praTaxBillsCount,
      serviceChargeTotal,
      serviceChargeBillsCount,
      playlandSales,
      playlandCashSales,
      playlandTicketsCount: shiftPlayland.length,
      totalSales: totalNetSales,
      ordersCount: shiftInvoices.length + shiftPlayland.length,
      cashPayouts,
      cashTipsTotal,
      totalOpeningFloat,
      expectedCash,
    };
  }, [activeShift, invoices, playlandTickets, expenses]);

  const activeCashierReport = useMemo(
    () => computeCashierWiseShiftReport(activeShift, invoices, staff, playlandTickets),
    [activeShift, invoices, staff, playlandTickets]
  );

  const detailCashierReport = useMemo(
    () => computeCashierWiseShiftReport(selectedShiftForDetail || activeShift, invoices, staff, playlandTickets),
    [selectedShiftForDetail, activeShift, invoices, staff, playlandTickets]
  );

  const fullShiftReport = useMemo(() => {
    if (!fullReportShift) return null;
    return buildFullShiftDetailedReport({
      shift: fullReportShift,
      invoices,
      playlandTickets,
      tables,
      tickets,
      staff,
      salesReturns,
      cancelledOrderLogs,
      expenses,
      kitchenConsumption,
      kitchenManualUsage,
      kitchenCash,
      kitchenSessions,
      chillerHandovers,
      damageRecords,
      inventory,
    });
  }, [
    fullReportShift,
    invoices,
    playlandTickets,
    tables,
    tickets,
    staff,
    salesReturns,
    cancelledOrderLogs,
    expenses,
    kitchenConsumption,
    kitchenManualUsage,
    kitchenCash,
    kitchenSessions,
    chillerHandovers,
    damageRecords,
    inventory,
  ]);

  const filteredFullReportInvoices = useMemo(() => {
    if (!fullShiftReport) return [];
    const q = fullReportSearch.trim().toLowerCase();
    if (!q) return fullShiftReport.invoices;
    return fullShiftReport.invoices.filter((inv) => {
      const invNo = String(inv.dailyInvoiceNumber || inv.id || '').toLowerCase();
      const tbl = String(inv.tableName || inv.orderType || '').toLowerCase();
      const csh = String(inv.cashier || inv.server || '').toLowerCase();
      const itemsText = (inv.items || []).map((it) => String(it?.name || '')).join(' ').toLowerCase();
      return invNo.includes(q) || tbl.includes(q) || csh.includes(q) || itemsText.includes(q);
    });
  }, [fullShiftReport, fullReportSearch]);

  const openFullShiftReport = (shift: ShiftRecord) => {
    setFullReportShift(shift);
    setFullReportTab('overview');
    setFullReportSearch('');
  };

  const handlePrintFullShiftReport = () => {
    if (!fullShiftReport) return;
    const html = buildFullShiftReportPrintHtml(fullShiftReport);
    const res = printHtmlDocument(html, 'shift-full-report-print-frame');
    if (!res.ok) {
      Alert.alert('Print Full Shift Report', res.message);
    }
  };

  const handleDownloadShiftPdf = async () => {
    if (!fullShiftReport || isSavingShiftPdf) return;
    setIsSavingShiftPdf(true);
    try {
      const html = buildFullShiftReportPrintHtml(fullShiftReport);
      const fname = `Sultan_Shift_Report_${fullShiftReport.shift.id}_${new Date().toISOString().slice(0, 10)}`;
      const res = await downloadHtmlAsPdf(html, fname);
      setShiftPdfToast(res.message);
      setTimeout(() => setShiftPdfToast((prev) => (prev === res.message ? null : prev)), 4500);
    } finally {
      setIsSavingShiftPdf(false);
    }
  };

  const currentCashierDrawer = useMemo(() => {
    if (!activeShift || !user) return null;
    return getCashierDrawerInShift(
      activeShift,
      activeStaffRecord?.id || user.staffId || user.id,
      activeStaffRecord?.name || user.name,
      activeStaffRecord?.username || user.username
    );
  }, [activeShift, user, activeStaffRecord]);

  const hasCurrentCashierDrawer = Boolean(currentCashierDrawer);

  const currentCashierRow = useMemo(() => {
    if (!activeShift || !user) return null;
    const myId = activeStaffRecord?.id || user.staffId || user.id;
    const myUser = (activeStaffRecord?.username || user.username || '').trim().toLowerCase();
    const myName = (activeStaffRecord?.name || user.name || '').replace(/\s*\([^)]*\)\s*/g, '').trim().toLowerCase();
    return (
      activeCashierReport.rows.find(
        (r) =>
          (myId && r.cashierId === myId) ||
          (myUser && r.username && r.username.trim().toLowerCase() === myUser) ||
          (myName && r.cashierName.replace(/\s*\([^)]*\)\s*/g, '').trim().toLowerCase() === myName)
      ) || null
    );
  }, [activeShift, user, activeStaffRecord, activeCashierReport.rows]);

  // Pending bills filtered for a specific cashier's assigned floors (so Rooftop cashier can close Rooftop independently!)
  const getPendingBillsForCashier = (assignedFloors?: string[]): PendingBillItem[] => {
    if (!assignedFloors || assignedFloors.length === 0) return pendingBills;
    const normSet = new Set(assignedFloors.map((f) => f.trim().toLowerCase()));
    return pendingBills.filter((pb) => {
      const fl = String(pb.floor || '').trim().toLowerCase();
      return fl && normSet.has(fl);
    });
  };

  // Auto-sync combined counted cash & currency notes for full Business Shift Seal once ALL individual counters are closed
  useEffect(() => {
    if (
      activeShift &&
      activeCashierReport.rows.length > 0 &&
      activeCashierReport.openDrawersCount === 0 &&
      activeCashierReport.hasAnyClosedDrawerCount
    ) {
      setCountedCashInput(String(Math.round(activeCashierReport.totalCountedCash)));
      const combined = sumCashierDenominations(activeCashierReport.rows);
      if (combined) {
        setDenominations(combined);
      }
    }
  }, [
    activeShift?.id,
    activeCashierReport.rows,
    activeCashierReport.openDrawersCount,
    activeCashierReport.hasAnyClosedDrawerCount,
    activeCashierReport.totalCountedCash,
  ]);

  const handleOpenCloseCashierModal = (row: CashierShiftSummaryRow) => {
    if (!activeShift) return;
    const floorPending = getPendingBillsForCashier(row.assignedFloors);
    if (floorPending.length > 0) {
      const floorPendingTotal = getPendingBillsTotal(floorPending);
      setPendingBlockerModal({
        title: `${row.cashierName} Counter Close Blocked • پینڈنگ بل باقی ہیں`,
        subtitle: `${row.assignedFloors.length > 0 ? row.assignedFloors.join(', ') : 'Counter'} par ${floorPending.length} pending bill(s) (Rs. ${floorPendingTotal.toLocaleString()}) abhi open hain. Pehle settle karein.`,
        items: floorPending,
        totalAmount: floorPendingTotal,
      });
      return;
    }
    setClosingCashierTarget(row);
    const keepExistingDraft =
      closingCashierDraftOwnerId && closingCashierDraftOwnerId === row.cashierId;
    if (!keepExistingDraft) {
      setClosingCashierDraftOwnerId(row.cashierId);
      const existingDenoms =
        row.denominations && hasAnyDenominationCount(row.denominations)
          ? { ...INITIAL_DENOMINATIONS, ...row.denominations }
          : { ...INITIAL_DENOMINATIONS };
      setClosingCashierDenoms(existingDenoms);
      const prefilledTotal = hasAnyDenominationCount(existingDenoms)
        ? Math.round(calculateDenominationTotal(existingDenoms))
        : typeof row.actualCountedCash === 'number'
          ? Math.round(row.actualCountedCash)
          : 0;
      setClosingCashierCountInput(prefilledTotal > 0 ? String(prefilledTotal) : '');
      setClosingCashierNotes(row.closingNotes || '');
    }
    setShowClosingCashierDenoms(true);
    setShowClosingCashierKeypad(false);
  };

  const handleConfirmCloseCashierDrawer = () => {
    if (!activeShift || !closingCashierTarget) return;
    const denomTotal = Math.round(calculateDenominationTotal(closingCashierDenoms));
    const hasNotes = hasAnyDenominationCount(closingCashierDenoms);
    const typedCount = Math.round(parseFloat(closingCashierCountInput) || 0);
    const counted = closingCashierCountInput.trim().length > 0 ? typedCount : denomTotal;
    if ((!closingCashierCountInput.trim() && !hasNotes) || counted < 0) {
      const msg = 'Please enter the physical cash amount or currency note counts in this cashier counter.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Enter Counted Cash', msg);
      return;
    }

    const savedDenoms = hasNotes ? { ...closingCashierDenoms } : undefined;
    const updated = closeCashierDrawerBlind(activeShift.id, {
      cashierId: closingCashierTarget.cashierId,
      cashierName: closingCashierTarget.cashierName,
      username: closingCashierTarget.username,
      assignedFloors: closingCashierTarget.assignedFloors,
      countedCash: counted,
      denominations: savedDenoms,
      closingNotes: closingCashierNotes.trim() || undefined,
      closedBy: user?.name ? `${user.name} (${isDedicatedCashier ? 'Cashier' : (user.role || 'Admin')})` : closingCashierTarget.cashierName,
      systemCashSales: closingCashierTarget.cashSales,
      systemCardSales: closingCashierTarget.cardSales,
      systemOnlineSales: closingCashierTarget.onlineSales,
      settledOrdersCount: closingCashierTarget.ordersCount,
      cashPayouts: getShiftCashTipsTotal(activeShift, closingCashierTarget.cashierId, closingCashierTarget.cashierName),
    });

    if (updated) {
      broadcastImmediately();
      const closedName = closingCashierTarget.cashierName;
      setClosingCashierTarget(null);
      setClosingCashierDraftOwnerId('');
      setClosingCashierCountInput('');
      setClosingCashierNotes('');
      setClosingCashierDenoms({ ...INITIAL_DENOMINATIONS });
      const notesLine = savedDenoms
        ? `\nNotes: ${formatDenominationBreakdownLines(savedDenoms).map((l) => `${l.label} × ${l.count}`).join(', ')}`
        : '';
      const doneMsg = `${closedName} ka counter safely close ho gaya (Counted Cash: Rs. ${counted.toLocaleString()})${notesLine}\n\nBaqi cashiers ki counters normal chalti rahengi. Master/Admin Shifts page par mukammal cashier-wise hisaab aur notes show ho rahe hain.`;
      if (Platform.OS === 'web') window.alert(doneMsg);
      else Alert.alert('Counter Closed • کاؤنٹر بند ہو گیا', doneMsg);
    }
  };

  const handleReopenCashierCounter = (row: CashierShiftSummaryRow) => {
    if (!activeShift || !isAdminUser) return;
    const msg = `Reopen ${row.cashierName}'s cash counter in active shift ${activeShift.id}?`;
    const runReopen = () => {
      reopenCashierDrawer(
        activeShift.id,
        row.cashierId,
        user?.name ? `${user.name} (Admin)` : 'Master Admin',
        row.cashierName
      );
      broadcastImmediately();
    };
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) runReopen();
    } else {
      Alert.alert('Reopen Counter', msg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Reopen', onPress: runReopen },
      ]);
    }
  };

  const availableUnopenedCashiers = useMemo(() => {
    if (!activeShift) return eligibleCashierStaff;
    return eligibleCashierStaff.filter(
      (st) => !hasCashierOpenedDrawerInShift(activeShift, st.id, st.name, st.username)
    );
  }, [activeShift, eligibleCashierStaff]);

  const handleOpenAdminCounterPicker = () => {
    if (!activeShift || !isAdminUser) return;
    const firstAvail = availableUnopenedCashiers[0] || eligibleCashierStaff[0];
    setPickerCashierId(firstAvail?.id || '');
    setPickerOpeningFloat('5000');
    setPickerNotes('');
    setOpenCounterPickerVisible(true);
  };

  const handleConfirmAdminOpenCounter = () => {
    if (!activeShift || !pickerCashierId) return;
    const targetStaff = eligibleCashierStaff.find((s) => s.id === pickerCashierId);
    if (!targetStaff) return;
    const parsed = Math.max(0, Math.round(Number(pickerOpeningFloat) || 0));
    upsertCashierDrawer(activeShift.id, {
      cashierId: targetStaff.id,
      cashierName: targetStaff.name,
      username: targetStaff.username,
      assignedFloors: getStaffAssignedFloors(targetStaff),
      openingFloat: parsed,
      notes: pickerNotes.trim() || undefined,
      editedBy: user?.name ? `${user.name} (Admin)` : 'Master Admin',
    });
    broadcastImmediately();
    setOpenCounterPickerVisible(false);
  };

  // Realtime variance
  const countedNum = parseFloat(countedCashInput) || 0;
  const difference = countedCashInput ? countedNum - shiftFinancials.expectedCash : null;

  // Handlers
  const handleStartShift = () => {
    if (!can('canStartCloseShift')) {
      const msg = 'Permission Denied: Aap ke role ko Shift Start/Close karne ki ijazat nahi hai.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Permission Denied', msg);
      return;
    }
    // STRICT RULE: Previous open shift must NEVER auto-close; user must close it first.
    const existingOpen = (useShiftStore.getState().shifts || []).find((s) => s && s.status === 'open');
    if (existingOpen) {
      const msg = `Shift ${existingOpen.id} (${existingOpen.cashierName}) abhi OPEN hai!\n\nNayi shift start karne ke liye pehle purani shift ko manually CLOSE karein.`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Close Previous Shift First • پہلے پرانی شفٹ بند کریں', msg);
      return;
    }

    const floatNum = parseFloat(newOpeningFloat) || 0;
    if (floatNum < 0) {
      Alert.alert('Invalid Float', 'Please enter a valid opening float amount.');
      return;
    }

    const openerStaff = staff.find((st) => st.id === newCashierId);
    const openerFloors = getStaffAssignedFloors(openerStaff);
    const created = openShift({
      shiftType: newShiftType,
      registerId: newRegisterId,
      cashierId: newCashierId,
      cashierName: newCashierName,
      username: openerStaff?.username,
      assignedFloors: openerFloors.length > 0 ? openerFloors : undefined,
      openedBy: user?.name ? `${user.name} (${user.role || 'Staff'})` : 'Duty Manager',
      openingFloat: floatNum,
    });

    if (!created) {
      const msg = 'Pehle se aik shift OPEN hai. Nayi shift start karne se pehle purani shift close karein.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Previous Shift Still Open', msg);
      return;
    }

    setCountedCashInput('');
    setDenominations(INITIAL_DENOMINATIONS);
    setShowDenominations(false);
    setCashierNotes('');
    broadcastImmediately();

    try {
      const base = getActiveServerHttpUrl().replace(/\/+$/, '');
      if (base) {
        fetch(`${base}/api/shift/reset-kot-sequence`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shiftId: created.id, shiftStartedAt: created.openedAt }),
        }).catch(() => { });
      }
    } catch { }

    Alert.alert(
      'Shift Started! • شفٹ شروع ہو گئی',
      `Shift ${created.id} is now LIVE on ${created.registerId}.\nKitchen KOT #1 & Juice Bar SOT #1 series started.`
    );
  };

  const executeNewDayStart = async () => {
    // Double-check before executing: never auto-close open shifts or wipe pending bills
    if (pendingBills.length > 0) {
      setPendingBlockerModal({
        title: 'Pending Bills Exist • پہلے پینڈنگ بل کلیئر کریں',
        subtitle: 'Start New Day karne se pehle tamam pending bills aur open tables settle/clear karein.',
        items: pendingBills,
        totalAmount: pendingBillsTotal,
      });
      return;
    }
    const existingOpen = (useShiftStore.getState().shifts || []).find((s) => s && s.status === 'open');
    if (existingOpen) {
      const msg = `Shift ${existingOpen.id} abhi OPEN hai!\n\nShift khud automatic close nahi hogi. Start New Day se pehle active shift ko manually CLOSE karein.`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Close Active Shift First • پہلے شفٹ بند کریں', msg);
      return;
    }

    setIsStartingNewDay(true);
    try {
      const now = Date.now();
      let serverTimestamp = now;
      try {
        const base = getActiveServerHttpUrl().replace(/\/+$/, '');
        if (base) {
          const res = await fetch(`${base}/api/admin/start-new-day`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              preserveAllInvoices: true,
              closeOpenShifts: false,
              actorName: user?.name ? `${user.name} (${user.role || 'Cashier'})` : 'Cashier New Day',
            }),
          });
          const data = await res.json().catch(() => null);
          if (!res.ok) {
            if (data?.error === 'PENDING_BILLS_EXIST' && Array.isArray(data?.items)) {
              setPendingBlockerModal({
                title: 'Pending Bills Exist • پہلے پینڈنگ بل کلیئر کریں',
                subtitle: data.message || 'Server par pending bills mojood hain. Pehle sab settle karein.',
                items: data.items.map((it: any) => ({
                  id: String(it.id || it.tableId || Math.random()),
                  kind: it.kind || 'billed_table',
                  orderType: it.orderType || 'dine-in',
                  label: String(it.label || 'Table'),
                  tableId: it.tableId,
                  takeawayId: it.takeawayId,
                  invoiceRef: String(it.invoiceRef || 'Pending'),
                  floor: String(it.floor || 'Dine-In'),
                  server: String(it.server || 'Staff'),
                  items: [],
                  itemsCount: Number(it.itemsCount || 0),
                  itemsSummary: `${Number(it.itemsCount || 0)} item(s)`,
                  amount: Math.round(Number(it.amount || 0)),
                  openedAt: Number(it.openedAt || Date.now()),
                  statusLabel: String(it.statusLabel || 'PENDING BILL'),
                })),
                totalAmount: Math.round(Number(data.totalAmount || 0)),
              });
              return;
            }
            const errMsg = data?.message || 'Cannot Start New Day while an open shift or pending bill exists.';
            if (Platform.OS === 'web') window.alert(errMsg);
            else Alert.alert('Start New Day Blocked', errMsg);
            return;
          }
          if (data?.timestamp) serverTimestamp = Number(data.timestamp);
        }
      } catch { }

      startNewDayReset(serverTimestamp);
      broadcastImmediately();
      setActiveTab('active');

      const doneMsg =
        'New Day Started! • نیا دن شروع ہو گیا\n\n• All settled invoices & sales history safely saved\n• Today Revenue & Orders reset to Rs. 0\n• Kitchen KOT #1 & Juice Bar SOT #1 ready\n\nAb Opening Drawer Balance darj kar ke Shift Start karein.';
      if (Platform.OS === 'web') window.alert(doneMsg);
      else Alert.alert('New Day Started • نیا دن شروع', doneMsg);
    } finally {
      setIsStartingNewDay(false);
    }
  };

  const handleStartNewDayPress = () => {
    if (pendingBills.length > 0) {
      setPendingBlockerModal({
        title: 'Pending Bills Exist • پہلے پینڈنگ بل کلیئر کریں',
        subtitle: `Start New Day se pehle ${pendingBills.length} pending bill(s) (Rs. ${pendingBillsTotal.toLocaleString()}) settle karein.`,
        items: pendingBills,
        totalAmount: pendingBillsTotal,
      });
      return;
    }
    if (activeShift) {
      const msg = `Shift ${activeShift.id} (${activeShift.cashierName}) abhi OPEN hai!\n\nShift khud automatic close nahi hoti. Pehle active shift ko manually CLOSE karein, us ke baad Start New Day karein.`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Close Active Shift First • پہلے شفٹ بند کریں', msg);
      return;
    }
    const confirmMsg =
      'Start New Day & Save All Data? • نیا دن شروع کریں؟\n\n• Ab tak ki tamam invoices aur sale history mehfooz save rahegi.\n• Aaj ka Dashboard Revenue aur Orders 0 ho jayega aur KOT #1 / SOT #1 se naya din start hoga.';
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) {
        void executeNewDayStart();
      }
      return;
    }
    Alert.alert('Start New Day • نیا دن شروع کریں', confirmMsg, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Save & Start New Day', style: 'destructive', onPress: () => void executeNewDayStart() },
    ]);
  };

  const handleCloseShift = async () => {
    if (!activeShift || isCheckingCloseShift) return;
    if (!can('canStartCloseShift')) {
      const msg = 'Permission Denied: Aap ke role ko Shift Close karne ki ijazat nahi hai.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Permission Denied', msg);
      return;
    }

    // ANTI-BLUNDER GUARD: Prevent closing the full Business Shift while individual cashier counters are still OPEN!
    if (activeCashierReport.openDrawersCount > 0) {
      const openNames = activeCashierReport.rows
        .filter((r) => r.drawerStatus === 'open')
        .map((r) => r.cashierName)
        .join(', ');
      if (isDedicatedCashier && activeCashierReport.rows.length > 1) {
        const blockMsg = `Abhi ${activeCashierReport.openDrawersCount} cashier counter(s) OPEN hain (${openNames}).\n\nHar cashier pehle apna alag counter close kare. Poori business shift tabhi close hogi jab tamam cashiers apne counters close kar dein!`;
        if (Platform.OS === 'web') window.alert(blockMsg);
        else Alert.alert('Close Individual Counters First', blockMsg);
        return;
      }
      if (activeCashierReport.rows.length > 1 && Platform.OS === 'web') {
        const ok = window.confirm(
          `Warning: ${activeCashierReport.openDrawersCount} Cashier Counter(s) Still OPEN (${openNames})!\n\nBehtar hai pehle har cashier ka counter alag close karein taake har cashier ka alag hisaab & variance record ho.\n\nPhir bhi COMBINED total Rs. ${countedNum.toLocaleString()} ke saath poori shift close karni hai?`
        );
        if (!ok) return;
      }
    }

    // STRICT RULE 1: Block closing shift if ANY pending bill / open table / pending takeaway / waiter cash handover exists locally
    if (pendingBills.length > 0) {
      const waiterNote = waiterHandoverSummary.totalCount > 0
        ? ` (Is mein ${waiterHandoverSummary.totalCount} Waiter Cash Handover Rs. ${waiterHandoverSummary.totalAmount.toLocaleString()} bhi shamil hai!)`
        : '';
      setPendingBlockerModal({
        title: waiterHandoverSummary.totalCount > 0
          ? 'Shift Close Blocked • پینڈنگ بلز + ویٹر کیش ہینڈ اوور باقی ہے'
          : 'Shift Close Blocked • پینڈنگ بل باقی ہیں',
        subtitle: `Shift close karne se pehle neechay diye gaye ${pendingBills.length} pending bill(s) (Rs. ${pendingBillsTotal.toLocaleString()})${waiterNote} settle/clear karna lazmi hai.`,
        items: pendingBills,
        totalAmount: pendingBillsTotal,
      });
      return;
    }

    // Phase 6 #16: Playland Unpaid Pending Bills Reminder on Shift Close
    if (unpaidPlaylandBills.length > 0 && Platform.OS === 'web') {
      const okPlayland = window.confirm(
        `🎡 PLAYLAND PENDING BILLS REMINDER!\n\nAbhi Play Area / Massage Chairs ke ${unpaidPlaylandBills.length} Pending Bill(s) UNPAID hain (Total: Rs. ${unpaidPlaylandTotal.toLocaleString()}).\n\nBehtar hai pehle Playland pending bills settle kar lein taake raat ko cash miss na ho.\n\nPhir bhi Restaurant Shift close karni hai?`
      );
      if (!okPlayland) return;
    }

    if (!countedCashInput.trim() || countedNum <= 0) {
      const msg = 'Please enter the total physical cash counted in drawer before closing.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Enter Counted Cash • کیش درج کریں', msg);
      return;
    }

    // STRICT RULE 2: Flush any offline queued settlements first, then live check Master Server
    setIsCheckingCloseShift(true);
    try {
      await flushPosSettleOutbox().catch(() => 0);
      const base = getActiveServerHttpUrl().replace(/\/+$/, '');
      if (base) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 2500) : null;
        try {
          const res = await fetch(`${base}/api/shift/pending-bills`, {
            method: 'GET',
            headers: { 'Cache-Control': 'no-store' },
            ...(controller ? { signal: controller.signal } : {}),
          });
          if (res.ok) {
            const data = await res.json().catch(() => null);
            if (data?.success && Number(data.count || 0) > 0 && Array.isArray(data.items)) {
              const serverItems: PendingBillItem[] = data.items.map((it: any) => ({
                id: String(it.id || it.tableId || Math.random()),
                kind: it.kind || 'billed_table',
                orderType: it.orderType || 'dine-in',
                label: String(it.label || 'Table'),
                tableId: it.tableId,
                takeawayId: it.takeawayId,
                invoiceRef: String(it.invoiceRef || 'Pending'),
                floor: String(it.floor || 'Dine-In'),
                server: String(it.server || 'Staff'),
                items: [],
                itemsCount: Number(it.itemsCount || 0),
                itemsSummary: `${Number(it.itemsCount || 0)} item(s)`,
                amount: Math.round(Number(it.amount || 0)),
                openedAt: Number(it.openedAt || Date.now()),
                statusLabel: String(it.statusLabel || 'PENDING BILL'),
              }));
              setPendingBlockerModal({
                title: 'Shift Close Blocked • پینڈنگ بل باقی ہیں',
                subtitle: `Master Server par ${data.count} pending bill(s) (Rs. ${Math.round(Number(data.totalAmount || 0)).toLocaleString()}) abhi open hain. Pehle sab settle karein.`,
                items: serverItems,
                totalAmount: Math.round(Number(data.totalAmount || 0)),
              });
              return;
            }
          }
        } catch {
          // Offline / LAN timeout fallback: local pendingBills already verified empty above
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      const aggregatedCashierDenoms =
        showDenominations && hasAnyDenominationCount(denominations)
          ? denominations
          : sumCashierDenominations(activeCashierReport.rows);

      const closed = closeShiftBlind(activeShift.id, {
        countedCash: countedNum,
        denominations: aggregatedCashierDenoms,
        cashierNotes: cashierNotes.trim() || undefined,
        closedBy: user?.name ? `${user.name} (${isDedicatedCashier ? 'Cashier' : (user.role || 'Staff')})` : activeShift.cashierName,
        closedRole: isDedicatedCashier ? 'Cashier' : (user?.role || 'Cashier'),
        systemCashSales: shiftFinancials.cashSales,
        systemCardSales: shiftFinancials.cardSales,
        systemOnlineSales: shiftFinancials.onlineSales,
        settledOrdersCount: shiftFinancials.ordersCount,
        cashPayouts: shiftFinancials.cashPayouts,
      });

      if (closed) {
        // Midnight Cross-Over / New Day = 0 Sale Guarantee:
        // Advance operationalDayStartAt to closedAt + 1 so even if shift ran past 12:00 AM (e.g. 1:23 AM),
        // ALL its bills stay strictly in this closed shift and the new day starts at Rs. 0 and KOT #1 / INV #1!
        const nextDayAnchor = Number(closed.closedAt || Date.now()) + 1;
        startNewDayReset(nextDayAnchor);
        broadcastImmediately();
        setSelectedShiftForDetail(closed);
        setReportModalType('Z-Report');
        setActiveTab('history');
        if (!isCashierPrivacy) {
          openFullShiftReport(closed);
        } else {
          setShowReportModal(true);
        }
      }
    } finally {
      setIsCheckingCloseShift(false);
    }
  };

  const handleUpdateDenomination = (key: keyof CashDenominations, val: string) => {
    const num = parseInt(val, 10) || 0;
    setDenominations((prev) => ({
      ...prev,
      [key]: num >= 0 ? num : 0,
    }));
  };

  const openReport = (type: 'X-Report' | 'Z-Report', shift?: ShiftRecord) => {
    setReportModalType(type);
    if (shift) setSelectedShiftForDetail(shift);
    setShowReportModal(true);
  };

  const handlePrint = () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const targetShift = selectedShiftForDetail || activeShift;
      const slipSummary = computeShiftSlipSummary(targetShift, invoices, shiftFinancials, playlandTickets);
      const cashierRowsHtml = detailCashierReport.rows.length > 0
        ? `<div class="line"></div>
          <div class="center bold" style="font-size:11px;margin-bottom:3px;">CASHIER-WISE BREAKDOWN</div>
          ${detailCashierReport.rows
            .map(
              (r) => `<div style="margin:3px 0;padding-bottom:3px;border-bottom:1px dotted #999;">
                <div class="row"><span class="bold">${r.cashierName}${r.assignedFloors.length > 0 ? ` (${r.assignedFloors.join('/')})` : ''} [${r.drawerStatus.toUpperCase()}]</span><span class="bold">${r.ordersCount} ord</span></div>
                <div class="row"><span>Open: Rs.${r.openingFloat.toLocaleString()}</span><span>Cash: Rs.${r.cashSales.toLocaleString()}</span></div>
                <div class="row"><span>Card: Rs.${r.cardSales.toLocaleString()}</span><span>Online: Rs.${r.onlineSales.toLocaleString()}</span></div>
                ${(r.playlandSales || 0) > 0 ? `<div class="row"><span>Playland (${r.playlandTicketsCount || 0} tkt):</span><span>Rs.${(r.playlandSales || 0).toLocaleString()}</span></div>` : ''}
                ${(r.cashTips || 0) > 0 ? `<div class="row"><span>Tip Cash (Deducted):</span><span>-Rs.${(r.cashTips || 0).toLocaleString()}</span></div>` : ''}
                <div class="row"><span class="bold">Total Sale: Rs.${r.totalSales.toLocaleString()}</span><span class="bold">Bal Cash: Rs.${r.expectedCash.toLocaleString()}</span></div>
                ${typeof r.actualCountedCash === 'number' ? `<div class="row"><span class="bold">Counted: Rs.${r.actualCountedCash.toLocaleString()}</span><span class="bold">Var: ${(r.cashVariance || 0) >= 0 ? '+' : ''}Rs.${(r.cashVariance || 0).toLocaleString()}</span></div>` : ''}
                ${hasAnyDenominationCount(r.denominations) ? `<div style="font-size:10px;margin-top:2px;">Notes: ${formatDenominationBreakdownLines(r.denominations).map((l) => `${l.label}x${l.count}`).join(', ')}</div>` : ''}
              </div>`
            )
            .join('')}`
        : '';
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${reportModalType} Slip</title><style>
        @page { size: 72mm auto; margin: 0mm !important; }
        * { box-sizing: border-box; margin: 0; padding: 0; color: #000 !important; }
        html, body { margin: 0 !important; padding: 1.5mm 1.5mm 4mm 1mm !important; width: 66mm !important; max-width: 66mm !important; background: #fff !important; font-family: Arial, sans-serif; font-size: 11px; }
        .center { text-align: center; }
        .title { font-size: 16px; font-weight: 900; }
        .sub { font-size: 11px; font-weight: 800; margin-bottom: 4px; }
        .line { border-top: 1.5px dashed #000; margin: 5px 0; }
        .row { display: flex; justify-content: space-between; margin: 2.5px 0; font-size: 11px; }
        .bold { font-weight: 800; }
        .logo-img { width: 130px; height: 120px; object-fit: contain; display: block; margin: 0 auto 4px auto; }
      </style></head><body>
        <div class="center">
          <img src="${SULTAN_LOGO_BASE64}" alt="Sultan Logo" class="logo-img" />
          <div style="font-size:13px;font-weight:700;margin:2px 0;">جہاں ہر مہمان ہے سلطان</div>
          <div class="sub">${reportModalType} • SHIFT SUMMARY</div>
        </div>
        <div class="line"></div>
        <div class="row"><span>Shift ID:</span><span class="bold">${targetShift?.id || 'N/A'}</span></div>
        <div class="row"><span>Cashier:</span><span class="bold">${targetShift?.cashierName || 'Staff'}</span></div>
        <div class="row"><span>Orders:</span><span class="bold">${slipSummary.ordersCount} bills</span></div>
        <div class="row"><span>Printed:</span><span>${new Date().toLocaleString()}</span></div>
        <div class="line"></div>
        <div class="row" style="font-size:12px;"><span class="bold">Total Sale:</span><span class="bold">Rs. ${slipSummary.totalSale.toLocaleString()}</span></div>
        <div class="row"><span>Total Cash Sales:</span><span class="bold">Rs. ${slipSummary.cashSales.toLocaleString()}</span></div>
        <div class="row"><span>Total Card:</span><span class="bold">Rs. ${slipSummary.cardSales.toLocaleString()}</span></div>
        <div class="row"><span>Total Online:</span><span class="bold">Rs. ${slipSummary.onlineSales.toLocaleString()}</span></div>
        ${slipSummary.playlandSales > 0 ? `<div class="row"><span>Incl. Playland (${slipSummary.playlandTicketsCount}):</span><span class="bold">Rs. ${slipSummary.playlandSales.toLocaleString()}</span></div>` : ''}
        ${slipSummary.referenceSales > 0 ? `<div class="row"><span>Staff Khata / Ref:</span><span class="bold">Rs. ${slipSummary.referenceSales.toLocaleString()}</span></div>` : ''}
        <div class="row"><span>Total Discounts:</span><span class="bold">Rs. ${slipSummary.totalDiscounts.toLocaleString()}</span></div>
        <div class="line"></div>
        <div class="row"><span>Opening Float:</span><span class="bold">Rs. ${slipSummary.openingFloat.toLocaleString()}</span></div>
        <div class="row"><span>Cash Expenses:</span><span class="bold">-Rs. ${slipSummary.cashPayouts.toLocaleString()}</span></div>
        <div class="line"></div>
        <div class="row" style="font-size:13px;"><span class="bold">Balance Cash:</span><span class="bold">Rs. ${slipSummary.balanceCash.toLocaleString()}</span></div>
        ${selectedShiftForDetail?.actualCountedCash !== undefined ? `<div class="row"><span class="bold">Counted Cash:</span><span class="bold">Rs. ${selectedShiftForDetail.actualCountedCash.toLocaleString()}</span></div>` : ''}
        ${cashierRowsHtml}
        <div class="line"></div>
        <div class="center" style="font-size:9.5px;font-weight:700;margin-top:4px;">Powered & Designed by Nizaam Digital Solution</div>
      </body></html>`;
      const old = document.getElementById('shift-print-frame');
      if (old) old.remove();
      const iframe = document.createElement('iframe');
      iframe.id = 'shift-print-frame';
      iframe.style.position = 'fixed';
      iframe.style.top = '-9999px';
      iframe.style.left = '-9999px';
      iframe.style.width = '66mm';
      iframe.style.height = '600px';
      document.body.appendChild(iframe);
      const doc = iframe.contentWindow?.document;
      if (doc) {
        doc.open();
        doc.write(html);
        doc.close();
        setTimeout(() => {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        }, 180);
      }
    } else {
      Alert.alert('Printing Slip', 'Sending report to Sultan Thermal Receipt Printer...');
    }
  };

  // Filtered & Date-Scoped Past Shifts
  const filteredShifts = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    const startOfYesterday = startOfToday - 86400000;

    let rangeStart = 0;
    let rangeEnd = Number.MAX_SAFE_INTEGER;
    if (historyDatePreset === 'today') {
      rangeStart = startOfToday;
    } else if (historyDatePreset === 'yesterday') {
      rangeStart = startOfYesterday;
      rangeEnd = startOfToday - 1;
    } else if (historyDatePreset === 'week') {
      rangeStart = startOfToday - 6 * 86400000;
    } else if (historyDatePreset === 'month') {
      rangeStart = startOfToday - 29 * 86400000;
    } else if (historyDatePreset === 'custom') {
      if (historyFromDate.trim()) {
        const parsedFrom = new Date(`${historyFromDate.trim()}T00:00:00`).getTime();
        if (!Number.isNaN(parsedFrom)) rangeStart = parsedFrom;
      }
      if (historyToDate.trim()) {
        const parsedTo = new Date(`${historyToDate.trim()}T23:59:59.999`).getTime();
        if (!Number.isNaN(parsedTo)) rangeEnd = parsedTo;
      }
    }

    const q = historySearch.trim().toLowerCase();

    return shifts.filter((s) => {
      if (!s) return false;
      const openedAt = Number(s.openedAt || 0);
      if (openedAt < rangeStart || openedAt > rangeEnd) return false;

      if (historyStatusFilter === 'open' && s.status !== 'open') return false;
      if (historyStatusFilter === 'balanced') {
        const isClosed = s.status === 'closed' || s.status === 'audited';
        if (!isClosed || (s.cashVariance ?? 0) !== 0) return false;
      }
      if (historyStatusFilter === 'short') {
        const isClosed = s.status === 'closed' || s.status === 'audited';
        if (!isClosed || (s.cashVariance ?? 0) >= 0) return false;
      }

      if (q) {
        const drawerNames = (s.cashierDrawers || []).map((d) => String(d?.cashierName || '')).join(' ').toLowerCase();
        const match =
          String(s.id || '').toLowerCase().includes(q) ||
          String(s.cashierName || '').toLowerCase().includes(q) ||
          String(s.registerId || '').toLowerCase().includes(q) ||
          String(s.shiftType || '').toLowerCase().includes(q) ||
          drawerNames.includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [shifts, historySearch, historyDatePreset, historyFromDate, historyToDate, historyStatusFilter]);

  const historyTotalPages = useMemo(() => {
    if (historyPageSize <= 0) return 1;
    return Math.max(1, Math.ceil(filteredShifts.length / historyPageSize));
  }, [filteredShifts.length, historyPageSize]);

  const safeHistoryPage = Math.min(historyPage, historyTotalPages);

  const paginatedShifts = useMemo(() => {
    if (historyPageSize <= 0) return filteredShifts;
    const startIdx = (safeHistoryPage - 1) * historyPageSize;
    return filteredShifts.slice(startIdx, startIdx + historyPageSize);
  }, [filteredShifts, safeHistoryPage, historyPageSize]);

  const historySummary = useMemo(() => {
    let totalCash = 0;
    let totalSales = 0;
    let totalFloat = 0;
    let netVariance = 0;
    for (const s of filteredShifts) {
      const rep = computeCashierWiseShiftReport(s, invoices, staff, playlandTickets);
      totalFloat += getTotalShiftOpeningFloat(s);
      totalCash += rep.totalCashSales || s.systemCashSales || 0;
      totalSales += rep.totalSales || s.systemCashSales || 0;
      if (s.status === 'closed' || s.status === 'audited') {
        netVariance += Number(s.cashVariance || 0);
      }
    }
    return { totalCash, totalSales, totalFloat, netVariance };
  }, [filteredShifts, invoices, staff, playlandTickets]);

  return (
    <View style={styles.container}>
      {/* ======================================================== */}
      {/* TOP HEADER BAR                                           */}
      {/* ======================================================== */}
      <View style={[styles.header, isMobile && styles.headerMobile]}>
        <View style={styles.headerLeft}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/admin/dashboard'))}
            activeOpacity={0.7}
          >
            <Ionicons name="chevron-back" size={20} color="#52171B" />
          </TouchableOpacity>
          <View>
            <Text style={styles.headerTitle}>Shift & Cash Drawer  •  کیش و شفٹ</Text>
            <Text style={styles.headerSubtitle}>
              {activeShift
                ? `Active: ${activeShift.id} • Cashier: ${activeShift.cashierName}`
                : 'No shift active • نیا شفٹ شروع کریں'}
            </Text>
          </View>
        </View>

        <View style={styles.headerRight}>
          {user?.role === 'admin' && (
            <TouchableOpacity
              style={[
                styles.privacyToggleBtn,
                adminPrivacyPreview ? styles.privacyToggleBtnActive : undefined,
              ]}
              onPress={() => setAdminPrivacyPreview(!adminPrivacyPreview)}
              activeOpacity={0.8}
            >
              <Ionicons
                name={adminPrivacyPreview ? 'eye-off' : 'eye'}
                size={14}
                color={adminPrivacyPreview ? '#DC2626' : '#059669'}
              />
              <Text style={[styles.privacyToggleText, adminPrivacyPreview && { color: '#DC2626' }]}>
                {adminPrivacyPreview ? 'Cashier Blind View' : 'Admin Audit View'}
              </Text>
            </TouchableOpacity>
          )}

          <FullscreenButton variant={isMobile ? 'compact' : 'pill'} />

          {activeShift && (
            <TouchableOpacity
              style={styles.posBtn}
              onPress={() => router.push('/admin/pos')}
              activeOpacity={0.8}
            >
              <Ionicons name="calculator" size={15} color="#24050A" />
              <Text style={styles.posBtnText}>Launch POS</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* ======================================================== */}
      {/* NAVIGATION TABS                                          */}
      {/* ======================================================== */}
      <View style={styles.tabsRow}>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'active' && styles.tabBtnActive]}
          onPress={() => setActiveTab('active')}
          activeOpacity={0.8}
        >
          <Ionicons
            name={activeShift ? 'radio-button-on' : 'play-circle'}
            size={16}
            color={activeTab === 'active' ? '#52171B' : '#64748B'}
          />
          <Text style={[styles.tabBtnText, activeTab === 'active' && styles.tabBtnTextActive]}>
            {activeShift ? 'Live Shift Dashboard (لائیو شفٹ)' : 'Start Shift (شفٹ شروع کریں)'}
          </Text>
          {activeShift && <View style={styles.livePulseDot} />}
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'history' && styles.tabBtnActive]}
          onPress={() => setActiveTab('history')}
          activeOpacity={0.8}
        >
          <Ionicons
            name="time-outline"
            size={16}
            color={activeTab === 'history' ? '#52171B' : '#64748B'}
          />
          <Text style={[styles.tabBtnText, activeTab === 'history' && styles.tabBtnTextActive]}>
            Shift History ({shifts.length})
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.contentScroll}
        contentContainerStyle={[
          styles.contentContainer,
          activeTab === 'history' && { maxWidth: 1460 },
        ]}
      >
        {/* ======================================================== */}
        {/* TAB 1: ACTIVE SHIFT OR EASY START FORM                   */}
        {/* ======================================================== */}
        {activeTab === 'active' && (
          <>
            {/* ---------------------------------------------------- */}
            {/* NEW DAY START BAR (SAVE ALL INVOICES & RESET TABLES) */}
            {/* ---------------------------------------------------- */}
            <View
              style={{
                backgroundColor: isNewDayHighlight ? '#FFFBEB' : '#FFFFFF',
                borderWidth: isNewDayHighlight ? 2 : 1.5,
                borderColor: isNewDayHighlight ? '#D97706' : '#E2E8F0',
                borderRadius: 16,
                padding: 16,
                marginBottom: 14,
                flexDirection: isMobile ? 'column' : 'row',
                alignItems: isMobile ? 'stretch' : 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      backgroundColor: '#FEF3C7',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name="sunny" size={18} color="#D97706" />
                  </View>
                  <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F172A' }}>
                    Start New Day  •  نیا دن شروع کریں
                  </Text>
                </View>
                <Text style={{ fontSize: 12, color: '#475569', lineHeight: 17 }}>
                  Tamam invoices aur purana data mehfooz save kar ke sab tables khali (Available), aaj ki sale 0 aur KOT #1 / SOT #1 reset karein.
                  {operationalDayStartAt > 0
                    ? ` (Last Reset: ${new Date(operationalDayStartAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
                    : ''}
                </Text>
              </View>
              <TouchableOpacity
                disabled={isStartingNewDay}
                onPress={handleStartNewDayPress}
                activeOpacity={0.85}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  backgroundColor: '#B45309',
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                  borderRadius: 12,
                  opacity: isStartingNewDay ? 0.65 : 1,
                }}
              >
                <Ionicons name="refresh-circle" size={18} color="#FFFFFF" />
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '900' }}>
                  {isStartingNewDay ? 'Resetting Day...' : 'Save Sales & Start New Day'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* ---------------------------------------------------- */}
            {/* CASE 1: NO SHIFT IS ACTIVE -> SIMPLE START CARD      */}
            {/* ---------------------------------------------------- */}
            {!activeShift ? (
              <View style={styles.easyCard}>
                <View style={styles.cardHeaderBox}>
                  <View style={styles.iconCircle}>
                    <Ionicons name="key" size={22} color="#D5A943" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.cardTitle}>Open Register & Start Shift • نئی شفٹ شروع کریں</Text>
                    <Text style={styles.cardSubtitle}>
                      Cashier aur opening float check kar ke 1-click mein shift start karein.
                    </Text>
                  </View>
                </View>

                {/* 1. Quick Shift Type Pill */}
                <Text style={styles.fieldLabel}>Shift Timing / شفٹ کا وقت</Text>
                <View style={styles.quickTypeRow}>
                  {(['Morning', 'Evening', 'Night'] as ShiftType[]).map((type) => {
                    const isSel = newShiftType === type;
                    return (
                      <TouchableOpacity
                        key={type}
                        style={[styles.quickTypeBtn, isSel && styles.quickTypeBtnActive]}
                        onPress={() => setNewShiftType(type)}
                      >
                        <Ionicons
                          name={type === 'Morning' ? 'sunny' : type === 'Evening' ? 'moon' : 'cloudy-night'}
                          size={15}
                          color={isSel ? '#FFFFFF' : '#64748B'}
                        />
                        <Text style={[styles.quickTypeBtnText, isSel && styles.quickTypeBtnTextActive]}>
                          {type} Shift
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* 2. Cashier Selector (Strictly Active Cashiers only — excludes Administration / Kitchen / Waiters / Inactive) */}
                <Text style={styles.fieldLabel}>Cashier on Duty / کیشیئر</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
                  {eligibleCashierStaff.map((st) => {
                    const isSel = newCashierId === st.id;
                    return (
                      <TouchableOpacity
                        key={st.id}
                        style={[styles.staffChip, isSel && styles.staffChipActive]}
                        onPress={() => {
                          setNewCashierId(st.id);
                          setNewCashierName(st.name);
                        }}
                      >
                        <Ionicons name="person" size={13} color={isSel ? '#FFFFFF' : '#52171B'} />
                        <Text style={[styles.staffChipText, isSel && styles.staffChipTextActive]}>
                          {st.name} ({st.role})
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>

                {/* 3. Opening Float with 1-Tap Quick Amount Buttons */}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                  <Text style={styles.fieldLabel}>Opening Float in Drawer (دراز میں ابتدائی رقم)</Text>
                  <TouchableOpacity
                    style={[styles.keypadToggleChip, showFloatKeypad && styles.keypadToggleChipActive]}
                    onPress={() => setShowFloatKeypad(!showFloatKeypad)}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="keypad" size={13} color={showFloatKeypad ? '#52171B' : '#64748B'} />
                    <Text style={[styles.keypadToggleChipText, showFloatKeypad && styles.keypadToggleChipTextActive]}>
                      {showFloatKeypad ? 'Touch Keypad (آن)' : 'Touch Keypad'}
                    </Text>
                  </TouchableOpacity>
                </View>
                <View style={styles.floatInputContainer}>
                  <Text style={styles.floatCurrencyPrefix}>Rs.</Text>
                  <TextInput
                    style={styles.floatTextInput}
                    value={newOpeningFloat}
                    onChangeText={setNewOpeningFloat}
                    keyboardType="numeric"
                    showSoftInputOnFocus={false}
                    {...({ inputMode: 'none' } as any)}
                    placeholder="5000"
                    placeholderTextColor="#94A3B8"
                  />
                </View>
                {showFloatKeypad && (
                  <TouchNumericKeypad
                    value={newOpeningFloat}
                    onChangeText={setNewOpeningFloat}
                    quickAmounts={[1000, 2000, 5000, 10000]}
                    style={{ marginTop: 8, marginBottom: 8 }}
                  />
                )}

                {/* Quick Float Shortcuts */}
                <View style={styles.quickAmountRow}>
                  {['2000', '5000', '10000', '15000'].map((amt) => (
                    <TouchableOpacity
                      key={amt}
                      style={[styles.quickAmtBtn, newOpeningFloat === amt && styles.quickAmtBtnActive]}
                      onPress={() => setNewOpeningFloat(amt)}
                    >
                      <Text style={[styles.quickAmtBtnText, newOpeningFloat === amt && styles.quickAmtBtnTextActive]}>
                        Rs. {parseInt(amt).toLocaleString()}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {/* Big Start Button */}
                <TouchableOpacity
                  style={styles.bigStartBtn}
                  onPress={handleStartShift}
                  activeOpacity={0.85}
                >
                  <Ionicons name="play" size={20} color="#FFFFFF" />
                  <Text style={styles.bigStartBtnText}>
                    START SHIFT NOW  •  شفٹ شروع کریں
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              /* ---------------------------------------------------- */
              /* CASE 2: SHIFT IS ACTIVE -> CLEAN LIVE DASHBOARD      */
              /* ---------------------------------------------------- */
              <View style={{ gap: 16 }}>
                {/* HERO STATS CARD */}
                <View style={styles.heroShiftCard}>
                  <View style={styles.heroShiftTop}>
                    <View style={styles.heroShiftBadge}>
                      <View style={styles.heroPulseDot} />
                      <Text style={styles.heroShiftBadgeText}>LIVE SHIFT ACTIVE</Text>
                    </View>
                    <Text style={styles.heroShiftTiming}>
                      {activeShift.shiftType} Shift • Started {new Date(activeShift.openedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </Text>
                  </View>

                  <View style={styles.heroShiftMainRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.heroLabel}>
                        {isCashierPrivacy
                          ? 'Blind Shift Cash Drawer (بلائنڈ کیش آڈٹ محفوظ ہے)'
                          : 'Expected Cash in Drawer (متوقع کیش)'}
                      </Text>
                      <Text style={styles.heroExpectedAmount}>
                        {isCashierPrivacy ? '••••••••' : `Rs. ${shiftFinancials.expectedCash.toLocaleString()}`}
                      </Text>
                      <Text style={styles.heroFormulaText}>
                        {isCashierPrivacy
                          ? 'Cashier Privacy Protected • Draz mein mojood physical cash count kar ke darj karein.'
                          : `Total Float (${activeCashierReport.rows.length || 1} cashier): Rs. ${(shiftFinancials.totalOpeningFloat ?? activeShift.openingFloat).toLocaleString()} + Cash: Rs. ${shiftFinancials.cashSales.toLocaleString()} - Payouts: Rs. ${shiftFinancials.cashPayouts.toLocaleString()}`}
                      </Text>
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {isAdminUser && (
                        <TouchableOpacity
                          style={[
                            styles.heroReportBtn,
                            { backgroundColor: 'rgba(213, 169, 67, 0.22)', borderColor: '#F3D179' },
                          ]}
                          onPress={() => handleOpenEditFloatModal(activeShift)}
                          activeOpacity={0.8}
                        >
                          <Ionicons name="create-outline" size={16} color="#F3D179" />
                          <Text style={[styles.heroReportBtnText, { color: '#F3D179' }]}>
                            Edit Opening Balance
                          </Text>
                        </TouchableOpacity>
                      )}
                      {!isCashierPrivacy && (
                        <>
                          <TouchableOpacity
                            style={styles.heroReportBtn}
                            onPress={() => openReport('X-Report', activeShift)}
                            activeOpacity={0.8}
                          >
                            <Ionicons name="receipt-outline" size={16} color="#D5A943" />
                            <Text style={styles.heroReportBtnText}>Mid-Shift X-Report</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[
                              styles.heroReportBtn,
                              { backgroundColor: '#D5A943', borderColor: '#F3D179' },
                            ]}
                            onPress={() => openFullShiftReport(activeShift)}
                            activeOpacity={0.85}
                          >
                            <Ionicons name="document-text" size={16} color="#24050A" />
                            <Text style={[styles.heroReportBtnText, { color: '#24050A', fontWeight: '900' }]}>
                              Full Shift Report
                            </Text>
                          </TouchableOpacity>
                        </>
                      )}
                    </View>
                  </View>
                </View>

                {/* 4 LIVE METRIC TILES */}
                <View style={styles.metricsGrid}>
                  <View style={styles.metricTile}>
                    <View style={[styles.metricIconWrap, { backgroundColor: '#ECFDF5' }]}>
                      <Ionicons name="cash" size={18} color="#059669" />
                    </View>
                    <Text style={styles.metricValue}>
                      {isCashierPrivacy ? '••••••••' : `Rs. ${shiftFinancials.cashSales.toLocaleString()}`}
                    </Text>
                    <Text style={styles.metricLabel}>Cash Sales (نقد)</Text>
                  </View>

                  <View style={[styles.metricTile, { borderColor: '#BFDBFE', backgroundColor: '#F8FAFF' }]}>
                    <View style={[styles.metricIconWrap, { backgroundColor: '#DBEAFE' }]}>
                      <Ionicons name="card" size={18} color="#2563EB" />
                    </View>
                    <Text style={[styles.metricValue, { color: '#1D4ED8' }]}>
                      {isCashierPrivacy
                        ? '••••••••'
                        : `Rs. ${Math.round(shiftFinancials.cardSales || 0).toLocaleString()}`}
                    </Text>
                    <Text style={styles.metricLabel}>Card POS (کارڈ)</Text>
                  </View>

                  <View style={[styles.metricTile, { borderColor: '#DDD6FE', backgroundColor: '#FAF7FF' }]}>
                    <View style={[styles.metricIconWrap, { backgroundColor: '#EDE9FE' }]}>
                      <Ionicons name="globe-outline" size={18} color="#7C3AED" />
                    </View>
                    <Text style={[styles.metricValue, { color: '#6D28D9' }]}>
                      {isCashierPrivacy
                        ? '••••••••'
                        : `Rs. ${Math.round(shiftFinancials.onlineSales || 0).toLocaleString()}`}
                    </Text>
                    <Text style={styles.metricLabel}>Online / Bank (آن لائن)</Text>
                  </View>

                  {!isCashierPrivacy && (
                    <View style={[styles.metricTile, { borderColor: '#BFDBFE', backgroundColor: '#F8FAFF' }]}>
                      <View style={[styles.metricIconWrap, { backgroundColor: '#DBEAFE' }]}>
                        <Ionicons name="document-text" size={18} color="#1D4ED8" />
                      </View>
                      <Text style={[styles.metricValue, { color: '#1E40AF' }]}>
                        Rs. {Math.round(shiftFinancials.praTaxTotal || 0).toLocaleString()}
                      </Text>
                      <Text style={styles.metricLabel}>
                        PRA Tax ({shiftFinancials.praTaxBillsCount || 0} Card bill{(shiftFinancials.praTaxBillsCount || 0) === 1 ? '' : 's'})
                      </Text>
                    </View>
                  )}

                  {!isCashierPrivacy && (
                    <View style={[styles.metricTile, { borderColor: '#99F6E4', backgroundColor: '#F0FDFA' }]}>
                      <View style={[styles.metricIconWrap, { backgroundColor: '#CCFBF1' }]}>
                        <Ionicons name="sparkles" size={18} color="#0F766E" />
                      </View>
                      <Text style={[styles.metricValue, { color: '#0F766E' }]}>
                        Rs. {Math.round(shiftFinancials.serviceChargeTotal || 0).toLocaleString()}
                      </Text>
                      <Text style={styles.metricLabel}>
                        Service Charge ({shiftFinancials.serviceChargeBillsCount || 0} Dine-In bill{(shiftFinancials.serviceChargeBillsCount || 0) === 1 ? '' : 's'})
                      </Text>
                    </View>
                  )}

                  {!isCashierPrivacy && (shiftFinancials.playlandSales || 0) > 0 && (
                    <View style={styles.metricTile}>
                      <View style={[styles.metricIconWrap, { backgroundColor: '#F5F3FF' }]}>
                        <Ionicons name="happy" size={18} color="#7C3AED" />
                      </View>
                      <Text style={[styles.metricValue, { color: '#6D28D9' }]}>
                        Rs. {(shiftFinancials.playlandSales || 0).toLocaleString()}
                      </Text>
                      <Text style={styles.metricLabel}>Playland ({shiftFinancials.playlandTicketsCount || 0} tkt)</Text>
                    </View>
                  )}

                  {!isCashierPrivacy && (shiftFinancials.referenceSales || 0) > 0 && (
                    <View style={styles.metricTile}>
                      <View style={[styles.metricIconWrap, { backgroundColor: '#FEF3C7' }]}>
                        <Ionicons name="ribbon" size={18} color="#B45309" />
                      </View>
                      <Text style={[styles.metricValue, { color: '#B45309' }]}>
                        Rs. {(shiftFinancials.referenceSales || 0).toLocaleString()}
                      </Text>
                      <Text style={styles.metricLabel}>Reference Bills (ریفرنس)</Text>
                    </View>
                  )}

                  <View style={styles.metricTile}>
                    <View style={[styles.metricIconWrap, { backgroundColor: '#FEF3C7' }]}>
                      <Ionicons name="receipt" size={18} color="#D97706" />
                    </View>
                    <Text style={styles.metricValue}>
                      {isDedicatedCashier ? (currentCashierRow?.ordersCount ?? 0) : shiftFinancials.ordersCount}
                    </Text>
                    <Text style={styles.metricLabel}>
                      {isDedicatedCashier ? 'My Paid Orders (میرے آرڈر)' : 'Total Orders (کل آرڈر)'}
                    </Text>
                  </View>

                  <View style={styles.metricTile}>
                    <View style={[styles.metricIconWrap, { backgroundColor: '#FEE2E2' }]}>
                      <Ionicons name="wallet" size={18} color="#DC2626" />
                    </View>
                    <Text style={styles.metricValue}>
                      {isCashierPrivacy ? '••••••••' : `Rs. ${shiftFinancials.cashPayouts.toLocaleString()}`}
                    </Text>
                    <Text style={styles.metricLabel}>
                      {shiftFinancials.cashTipsTotal > 0 && !isCashierPrivacy
                        ? `Exp / Payouts (Tip: -Rs. ${shiftFinancials.cashTipsTotal.toLocaleString()})`
                        : 'Expenses / Payouts'}
                    </Text>
                  </View>
                </View>

                {/* SECONDARY CASHIER OWN OPENING FLOAT BANNER (if not yet entered for this active shift) */}
                {!isAdminUser && !hasCurrentCashierDrawer && user && (
                  <View
                    style={{
                      backgroundColor: '#FFFBEB',
                      borderWidth: 1.5,
                      borderColor: '#F59E0B',
                      borderRadius: 14,
                      padding: 14,
                      marginBottom: 14,
                      flexDirection: isMobile ? 'column' : 'row',
                      alignItems: isMobile ? 'stretch' : 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#92400E' }}>
                        Add Your Opening Drawer Balance • اپنا اوپننگ بیلنس درج کریں
                      </Text>
                      <Text style={{ fontSize: 12, color: '#78350F', marginTop: 2 }}>
                        Main shift active hai. {activeStaffRecord?.name || user.name}, apna counter opening float enter karein taa ke aapki cashier-wise report ban jaye.
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={{
                        backgroundColor: '#D97706',
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderRadius: 10,
                        alignItems: 'center',
                      }}
                      onPress={() =>
                        handleOpenCashierDrawerModal(activeShift.id, {
                          cashierId: activeStaffRecord?.id || user.staffId || user.id || 'cashier',
                          cashierName: activeStaffRecord?.name || user.name || 'Cashier',
                          username: activeStaffRecord?.username || user.username,
                          assignedFloors: getStaffAssignedFloors(activeStaffRecord),
                          currentFloat: 5000,
                        })
                      }
                    >
                      <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '900' }}>
                        + Set Opening Balance
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}

                {/* DEDICATED CASHIER OWN INDEPENDENT COUNTER CARD (Open / Close ONLY their own drawer!) */}
                {isDedicatedCashier && hasCurrentCashierDrawer && currentCashierRow && (
                  <View
                    style={{
                      backgroundColor: currentCashierRow.drawerStatus === 'closed' ? '#ECFDF5' : '#FFFFFF',
                      borderWidth: 1.5,
                      borderColor: currentCashierRow.drawerStatus === 'closed' ? '#10B981' : '#52171B',
                      borderRadius: 16,
                      padding: 16,
                      gap: 12,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: 19,
                            backgroundColor: currentCashierRow.drawerStatus === 'closed' ? '#D1FAE5' : '#FDF2F4',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Ionicons
                            name={currentCashierRow.drawerStatus === 'closed' ? 'checkmark-done-circle' : 'person-circle'}
                            size={22}
                            color={currentCashierRow.drawerStatus === 'closed' ? '#047857' : '#52171B'}
                          />
                        </View>
                        <View>
                          <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F172A' }}>
                            My Cash Counter • {currentCashierRow.cashierName}
                          </Text>
                          <Text style={{ fontSize: 12, color: '#475569', fontWeight: '600' }}>
                            {currentCashierRow.assignedFloors.length > 0 ? currentCashierRow.assignedFloors.join(', ') : 'All Floors'} • Opening Balance: Rs. {currentCashierRow.openingFloat.toLocaleString()} • {currentCashierRow.ordersCount} paid bill(s)
                          </Text>
                        </View>
                      </View>

                      <View
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 999,
                          backgroundColor: currentCashierRow.drawerStatus === 'closed' ? '#047857' : '#15803D',
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '900', color: '#FFFFFF' }}>
                          {currentCashierRow.drawerStatus === 'closed' ? '✓ COUNTER CLOSED' : '● COUNTER OPEN'}
                        </Text>
                      </View>
                    </View>

                    {currentCashierRow.drawerStatus === 'open' ? (
                      <View style={{ gap: 10 }}>
                        {(() => {
                          const myPending = getPendingBillsForCashier(currentCashierRow.assignedFloors);
                          const myPendingAmt = getPendingBillsTotal(myPending);
                          return myPending.length > 0 ? (
                            <View style={{ backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5', borderRadius: 10, padding: 10 }}>
                              <Text style={{ fontSize: 12, fontWeight: '800', color: '#991B1B' }}>
                                {myPending.length} Pending Bill(s) on your floor (Rs. {myPendingAmt.toLocaleString()}) — counter close karne se pehle settle karein.
                              </Text>
                            </View>
                          ) : null;
                        })()}

                        {/* INLINE PKR CURRENCY NOTE COUNTER & CLOSING CASH ENTRY */}
                        <View
                          style={{
                            backgroundColor: '#F8FAFC',
                            borderWidth: 1,
                            borderColor: '#E2E8F0',
                            borderRadius: 12,
                            padding: 12,
                            gap: 10,
                          }}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#52171B' }}>
                                Enter Closing Cash & Currency Notes • کیش اور نوٹ درج کریں
                              </Text>
                              <Text style={{ fontSize: 11, color: '#64748B', marginTop: 1 }}>
                                Har note ki tadad darj karein — total cash khud calculate hoga aur Admin ko show hoga
                              </Text>
                            </View>
                            <TouchableOpacity
                              onPress={() => setShowInlineCashierDenoms((p) => !p)}
                              style={{
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 8,
                                backgroundColor: '#FFF8EC',
                                borderWidth: 1,
                                borderColor: '#E7D5AE',
                              }}
                            >
                              <Text style={{ fontSize: 11, fontWeight: '800', color: '#52171B' }}>
                                {showInlineCashierDenoms ? 'Hide Notes ▲' : 'Show Notes ▼'}
                              </Text>
                            </TouchableOpacity>
                          </View>

                          {showInlineCashierDenoms && (
                            <DenominationCounterGrid
                              denominations={closingCashierDenoms}
                              onChange={(next) => handleUpdateClosingCashierDenoms(next, currentCashierRow.cashierId)}
                              compact
                            />
                          )}

                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                            <View style={{ flex: 1, minWidth: 190, gap: 4 }}>
                              <Text style={{ fontSize: 11, fontWeight: '800', color: '#334155' }}>
                                Total Physical Cash in Counter (Rs.)
                              </Text>
                              <TextInput
                                style={{
                                  borderWidth: 1.5,
                                  borderColor: '#52171B',
                                  borderRadius: 9,
                                  paddingHorizontal: 12,
                                  paddingVertical: 8,
                                  fontSize: 17,
                                  fontWeight: '900',
                                  color: '#0F172A',
                                  backgroundColor: '#FFFFFF',
                                }}
                                keyboardType="numeric"
                                value={closingCashierCountInput}
                                onChangeText={(t) => {
                                  setClosingCashierDraftOwnerId(currentCashierRow.cashierId);
                                  setClosingCashierCountInput(t.replace(/[^0-9]/g, ''));
                                }}
                                placeholder="0 (notes se auto-fill)"
                                placeholderTextColor="#94A3B8"
                              />
                            </View>
                            <View style={{ flex: 1, minWidth: 200, gap: 4 }}>
                              <Text style={{ fontSize: 11, fontWeight: '800', color: '#334155' }}>
                                Handover Note (Optional)
                              </Text>
                              <TextInput
                                style={{
                                  borderWidth: 1,
                                  borderColor: '#CBD5E1',
                                  borderRadius: 9,
                                  paddingHorizontal: 10,
                                  paddingVertical: 9,
                                  fontSize: 13,
                                  color: '#0F172A',
                                  backgroundColor: '#FFFFFF',
                                }}
                                value={closingCashierNotes}
                                onChangeText={(t) => {
                                  setClosingCashierDraftOwnerId(currentCashierRow.cashierId);
                                  setClosingCashierNotes(t);
                                }}
                                placeholder="e.g. Cash handed over to Manager"
                                placeholderTextColor="#94A3B8"
                              />
                            </View>
                          </View>
                        </View>

                        <Text style={{ fontSize: 12, color: '#64748B' }}>
                          Aap sirf apna counter alag close karenge — doosre cashiers ki shifts aur pending/paid bills bilkul mehfooz aur live rahengi.
                        </Text>
                        <TouchableOpacity
                          style={{
                            backgroundColor: '#52171B',
                            borderRadius: 11,
                            paddingVertical: 13,
                            paddingHorizontal: 16,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 8,
                          }}
                          onPress={() => handleOpenCloseCashierModal(currentCashierRow)}
                          activeOpacity={0.85}
                        >
                          <Ionicons name="lock-closed" size={17} color="#F3D179" />
                          <Text style={{ color: '#F3D179', fontSize: 13.5, fontWeight: '900' }}>
                            Close My Cash Counter (Blind Handover) • اپنا کاؤنٹر بند کریں
                          </Text>
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <View style={{ gap: 8 }}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: '#065F46' }}>
                          Submitted Physical Cash: Rs. {(currentCashierRow.actualCountedCash || 0).toLocaleString()}
                          {currentCashierRow.closedAt ? ` • Closed at ${new Date(currentCashierRow.closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                        </Text>
                        {hasAnyDenominationCount(currentCashierRow.denominations) && (
                          <DenominationBreakdownPills
                            denominations={currentCashierRow.denominations}
                            theme="light"
                            compact
                            title="Submitted Currency Notes • جمع کروائے گئے نوٹ"
                          />
                        )}
                        <Text style={{ fontSize: 11.5, color: '#047857' }}>
                          Aapka hisaab mehfooz save ho gaya hai aur Master Admin Shifts page par cashier-wise show ho raha hai.
                        </Text>
                      </View>
                    )}
                  </View>
                )}

                {/* CASHIER-WISE LIVE SHIFT MANAGEMENT & RECONCILIATION (Visible to Master / Admin / Authorized Audit View) */}
                {!isCashierPrivacy && (
                  <View
                    style={{
                      backgroundColor: '#FFFFFF',
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                      padding: 16,
                      marginBottom: 4,
                      gap: 12,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                        <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: '#FDF2F4', alignItems: 'center', justifyContent: 'center' }}>
                          <Ionicons name="people" size={19} color="#52171B" />
                        </View>
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <Text style={{ fontSize: 15.5, fontWeight: '900', color: '#0F172A' }}>
                              Cashier-Wise Counters &amp; Closing  •  کیشیئر وائز حساب کتاب
                            </Text>
                            <View style={{ flexDirection: 'row', gap: 5 }}>
                              <View style={{ backgroundColor: '#DCFCE7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 }}>
                                <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#15803D' }}>
                                  {activeCashierReport.openDrawersCount} Open
                                </Text>
                              </View>
                              <View style={{ backgroundColor: '#DBEAFE', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 }}>
                                <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#1D4ED8' }}>
                                  {activeCashierReport.closedDrawersCount} Closed
                                </Text>
                              </View>
                            </View>
                          </View>
                          <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                            Combined Float: Rs. {activeCashierReport.totalOpeningFloat.toLocaleString()} • Total Sales: Rs. {activeCashierReport.totalSales.toLocaleString()}
                            {activeCashierReport.hasAnyClosedDrawerCount ? ` • Submitted Cash: Rs. ${activeCashierReport.totalCountedCash.toLocaleString()}` : ''}
                          </Text>
                        </View>
                      </View>

                      {isAdminUser && (
                        <TouchableOpacity
                          onPress={handleOpenAdminCounterPicker}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            backgroundColor: '#52171B',
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            borderRadius: 9,
                          }}
                          activeOpacity={0.85}
                        >
                          <Ionicons name="person-add-outline" size={14} color="#F3D179" />
                          <Text style={{ fontSize: 12, fontWeight: '900', color: '#F3D179' }}>
                            + Open Cashier Counter
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>

                    {activeCashierReport.rows.length === 0 ? (
                      <Text style={{ fontSize: 12.5, color: '#64748B', fontStyle: 'italic' }}>
                        No cashier activity recorded yet in this shift.
                      </Text>
                    ) : (
                      <View style={{ gap: 10 }}>
                        {activeCashierReport.rows.map((row) => {
                          const isClosedCounter = row.drawerStatus === 'closed';
                          const floorPending = getPendingBillsForCashier(row.assignedFloors);
                          const floorPendingAmt = getPendingBillsTotal(floorPending);
                          const hasVar = typeof row.cashVariance === 'number';
                          return (
                            <View
                              key={row.cashierKey}
                              style={{
                                borderWidth: 1.5,
                                borderColor: isClosedCounter ? '#93C5FD' : '#CBD5E1',
                                borderRadius: 13,
                                padding: 13,
                                backgroundColor: isClosedCounter ? '#F0F9FF' : '#F8FAFC',
                                gap: 10,
                              }}
                            >
                              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                  <Text style={{ fontSize: 14.5, fontWeight: '900', color: '#0F172A' }}>
                                    {row.cashierName}
                                  </Text>
                                  <View
                                    style={{
                                      backgroundColor: isClosedCounter ? '#1D4ED8' : '#15803D',
                                      paddingHorizontal: 8,
                                      paddingVertical: 2,
                                      borderRadius: 999,
                                    }}
                                  >
                                    <Text style={{ fontSize: 10, fontWeight: '900', color: '#FFFFFF' }}>
                                      {isClosedCounter ? '✓ CLOSED' : '● OPEN'}
                                    </Text>
                                  </View>
                                  <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#92400E' }}>
                                      {row.assignedFloors.length > 0 ? row.assignedFloors.join(', ') : 'All Floors'}
                                    </Text>
                                  </View>
                                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#475569' }}>
                                    {row.ordersCount} paid
                                  </Text>
                                  {(row.playlandSales || 0) > 0 && (
                                    <View style={{ backgroundColor: '#F3E8FF', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#6D28D9' }}>
                                        🎡 Playland: Rs. {(row.playlandSales || 0).toLocaleString()} ({row.playlandTicketsCount || 0})
                                      </Text>
                                    </View>
                                  )}
                                  {floorPending.length > 0 && (
                                    <View style={{ backgroundColor: '#FEE2E2', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#B91C1C' }}>
                                        {floorPending.length} pending (Rs. {floorPendingAmt.toLocaleString()})
                                      </Text>
                                    </View>
                                  )}
                                  {row.openedAt && (
                                    <Text style={{ fontSize: 10.5, color: '#64748B' }}>
                                      In: {new Date(row.openedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                      {row.closedAt ? ` • Out: ${new Date(row.closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                                    </Text>
                                  )}
                                </View>

                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  {isAdminUser && (
                                    <TouchableOpacity
                                      onPress={() =>
                                        handleOpenCashierDrawerModal(activeShift.id, {
                                          cashierId: row.cashierId,
                                          cashierName: row.cashierName,
                                          username: row.username,
                                          assignedFloors: row.assignedFloors,
                                          currentFloat: row.openingFloat,
                                        })
                                      }
                                      style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: 9,
                                        paddingVertical: 5,
                                        borderRadius: 7,
                                        backgroundColor: '#FFFFFF',
                                        borderWidth: 1,
                                        borderColor: '#CBD5E1',
                                      }}
                                    >
                                      <Ionicons name="create-outline" size={13} color="#52171B" />
                                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#52171B' }}>Edit Float</Text>
                                    </TouchableOpacity>
                                  )}
                                  {!isClosedCounter ? (
                                    <TouchableOpacity
                                      onPress={() => handleOpenCloseCashierModal(row)}
                                      style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        borderRadius: 7,
                                        backgroundColor: '#52171B',
                                      }}
                                    >
                                      <Ionicons name="lock-closed-outline" size={13} color="#F3D179" />
                                      <Text style={{ fontSize: 11, fontWeight: '900', color: '#F3D179' }}>Close Counter</Text>
                                    </TouchableOpacity>
                                  ) : (
                                    isAdminUser && (
                                      <TouchableOpacity
                                        onPress={() => handleReopenCashierCounter(row)}
                                        style={{
                                          flexDirection: 'row',
                                          alignItems: 'center',
                                          gap: 4,
                                          paddingHorizontal: 9,
                                          paddingVertical: 5,
                                          borderRadius: 7,
                                          backgroundColor: '#FFFBEB',
                                          borderWidth: 1,
                                          borderColor: '#F59E0B',
                                        }}
                                      >
                                        <Ionicons name="refresh-outline" size={13} color="#B45309" />
                                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#B45309' }}>Reopen</Text>
                                      </TouchableOpacity>
                                    )
                                  )}
                                </View>
                              </View>

                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                <View style={{ flex: 1, minWidth: 100, backgroundColor: '#FFFFFF', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#E2E8F0' }}>
                                  <Text style={{ fontSize: 10, color: '#64748B', fontWeight: '700' }}>Opening Balance</Text>
                                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A', marginTop: 2 }}>
                                    Rs. {row.openingFloat.toLocaleString()}
                                  </Text>
                                </View>
                                <View style={{ flex: 1, minWidth: 100, backgroundColor: '#ECFDF5', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#A7F3D0' }}>
                                  <Text style={{ fontSize: 10, color: '#065F46', fontWeight: '700' }}>Cash Sales</Text>
                                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#047857', marginTop: 2 }}>
                                    Rs. {row.cashSales.toLocaleString()}
                                  </Text>
                                </View>
                                <View style={{ flex: 1, minWidth: 95, backgroundColor: '#EFF6FF', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#BFDBFE' }}>
                                  <Text style={{ fontSize: 10, color: '#1E40AF', fontWeight: '700' }}>Card POS</Text>
                                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#1D4ED8', marginTop: 2 }}>
                                    Rs. {Math.round(row.cardSales || 0).toLocaleString()}
                                  </Text>
                                </View>
                                <View style={{ flex: 1, minWidth: 95, backgroundColor: '#F5F3FF', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#DDD6FE' }}>
                                  <Text style={{ fontSize: 10, color: '#5B21B6', fontWeight: '700' }}>Online / Bank</Text>
                                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#6D28D9', marginTop: 2 }}>
                                    Rs. {Math.round(row.onlineSales || 0).toLocaleString()}
                                  </Text>
                                </View>
                                {(row.referenceSales || 0) > 0 && (
                                  <View style={{ flex: 1, minWidth: 100, backgroundColor: '#FFFBEB', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#FDE68A' }}>
                                    <Text style={{ fontSize: 10, color: '#92400E', fontWeight: '700' }}>Reference</Text>
                                    <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#B45309', marginTop: 2 }}>
                                      Rs. {(row.referenceSales || 0).toLocaleString()}
                                    </Text>
                                  </View>
                                )}
                                {(row.cashTips || 0) > 0 && (
                                  <View style={{ flex: 1, minWidth: 100, backgroundColor: '#FEF3C7', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#F59E0B' }}>
                                    <Text style={{ fontSize: 10, color: '#92400E', fontWeight: '700' }}>Tip Cash (Deducted)</Text>
                                    <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#B45309', marginTop: 2 }}>
                                      -Rs. {(row.cashTips || 0).toLocaleString()}
                                    </Text>
                                  </View>
                                )}
                                <View style={{ flex: 1, minWidth: 110, backgroundColor: '#FDF2F4', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#FBCFE8' }}>
                                  <Text style={{ fontSize: 10, color: '#831843', fontWeight: '700' }}>Expected Cash</Text>
                                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#52171B', marginTop: 2 }}>
                                    Rs. {row.expectedCash.toLocaleString()}
                                  </Text>
                                </View>
                                {typeof row.actualCountedCash === 'number' && (
                                  <View
                                    style={{
                                      flex: 1,
                                      minWidth: 120,
                                      backgroundColor:
                                        !hasVar || row.cashVariance === 0
                                          ? '#ECFDF5'
                                          : (row.cashVariance || 0) < 0
                                            ? '#FEF2F2'
                                            : '#EFF6FF',
                                      borderRadius: 8,
                                      padding: 8,
                                      borderWidth: 1,
                                      borderColor:
                                        !hasVar || row.cashVariance === 0
                                          ? '#6EE7B7'
                                          : (row.cashVariance || 0) < 0
                                            ? '#FCA5A5'
                                            : '#93C5FD',
                                    }}
                                  >
                                    <Text style={{ fontSize: 10, color: '#334155', fontWeight: '800' }}>Counted / Variance</Text>
                                    <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A', marginTop: 2 }}>
                                      Rs. {row.actualCountedCash.toLocaleString()}
                                    </Text>
                                    {hasVar && (
                                      <Text
                                        style={{
                                          fontSize: 10.5,
                                          fontWeight: '900',
                                          marginTop: 1,
                                          color:
                                            row.cashVariance === 0
                                              ? '#047857'
                                              : (row.cashVariance || 0) < 0
                                                ? '#DC2626'
                                                : '#1D4ED8',
                                        }}
                                      >
                                        {row.cashVariance === 0
                                          ? '✓ EXACT MATCH (0)'
                                          : (row.cashVariance || 0) < 0
                                            ? `SHORT -Rs. ${Math.abs(row.cashVariance || 0).toLocaleString()}`
                                            : `OVER +Rs. ${(row.cashVariance || 0).toLocaleString()}`}
                                      </Text>
                                    )}
                                  </View>
                                )}
                              </View>

                              {hasAnyDenominationCount(row.denominations) && (
                                <DenominationBreakdownPills
                                  denominations={row.denominations}
                                  theme="light"
                                  compact
                                  title="Submitted Currency Notes Breakdown"
                                />
                              )}

                              {Boolean(row.closingNotes) && (
                                <Text style={{ fontSize: 11, color: '#475569', fontStyle: 'italic' }}>
                                  Closing Note: {row.closingNotes}
                                </Text>
                              )}
                            </View>
                          );
                        })}
                      </View>
                    )}
                  </View>
                )}

                {/* EASY CLOSE FULL BUSINESS SHIFT CARD (Dedicated Cashiers with open counters close THEIR OWN counter above first!) */}
                {isDedicatedCashier && activeCashierReport.openDrawersCount > 0 ? (
                  <View
                    style={{
                      backgroundColor: '#F8FAFC',
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                      borderRadius: 14,
                      padding: 14,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <Ionicons name="shield-checkmark-outline" size={20} color="#475569" />
                    <Text style={{ flex: 1, fontSize: 12.5, color: '#334155', fontWeight: '600', lineHeight: 18 }}>
                      Multi-Cashier Safety Active: Har cashier upar se apna alag counter close kare. Jab tamam counters ({activeCashierReport.openDrawersCount} open) close ho jayein, tab Full Business Shift seal ho kar agla din Rs. 0 se start hoga.
                    </Text>
                  </View>
                ) : (
                <View style={styles.easyCloseCard}>
                  <View style={styles.closeHeader}>
                    <Ionicons name="lock-closed" size={22} color="#52171B" />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.closeTitle}>
                        {activeCashierReport.rows.length > 1
                          ? 'Seal Full Business Shift (All Counters Combined) • مکمل شفٹ بند کریں'
                          : 'End Shift & Cash Drawer Close • شفٹ بند کریں'}
                      </Text>
                      <Text style={styles.closeSub}>
                        {activeCashierReport.openDrawersCount === 0 && activeCashierReport.hasAnyClosedDrawerCount
                          ? `Tamam ${activeCashierReport.closedDrawersCount} counter(s) close ho chuke hain — combined submitted cash (Rs. ${activeCashierReport.totalCountedCash.toLocaleString()}) auto-filled hai.`
                          : 'Draz mein mojood physical cash count kar ke enter karein aur business shift seal karein.'}
                      </Text>
                    </View>
                  </View>

                  {/* STAFF KHATA PENDING BILLS INFO BANNER (NON-BLOCKING) */}
                  {staffPendingBills.length > 0 && (
                    <View
                      style={{
                        backgroundColor: '#FFFBEB',
                        borderWidth: 1.5,
                        borderColor: '#F59E0B',
                        borderRadius: 12,
                        padding: 12,
                        gap: 6,
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                          <Ionicons name="checkmark-done-circle" size={20} color="#D97706" />
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#92400E' }}>
                              {staffPendingBills.length} Staff Khata Pending Bill(s) — Rs. {staffPendingBillsTotal.toLocaleString()} (Shift Close Allowed ✓)
                            </Text>
                            <Text style={{ fontSize: 11.5, color: '#78350F', marginTop: 1 }}>
                              Staff Khata ki pending invoices ke hotay hue bhi shift close ho sakti hai — har staff member ka remaining hisaab Ledger main mehfooz rahega.
                            </Text>
                          </View>
                        </View>
                        <TouchableOpacity
                          onPress={() => router.push(`${invoicesBaseRoute}?tab=staff_khata` as any)}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            backgroundColor: '#FFFFFF',
                            borderWidth: 1,
                            borderColor: '#F59E0B',
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 8,
                          }}
                          activeOpacity={0.8}
                        >
                          <Ionicons name="book-outline" size={14} color="#B45309" />
                          <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#B45309' }}>
                            View Staff Ledger
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}

                  {/* PENDING BILLS BLOCKER BANNER */}
                  {pendingBills.length > 0 && (
                    <View
                      style={{
                        backgroundColor: '#FEF2F2',
                        borderWidth: 1.5,
                        borderColor: '#FCA5A5',
                        borderRadius: 12,
                        padding: 12,
                        gap: 8,
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                          <Ionicons name="alert-circle" size={20} color="#DC2626" />
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#991B1B' }}>
                              {pendingBills.length} Pending Bill(s) Remaining — Rs. {pendingBillsTotal.toLocaleString()}
                            </Text>
                            <Text style={{ fontSize: 11.5, color: '#7F1D1D', marginTop: 1 }}>
                              Pending bills clear/settle kiye baghair shift close nahi ho sakti.
                            </Text>
                          </View>
                        </View>
                        <TouchableOpacity
                          onPress={() => router.push(`${invoicesBaseRoute}?tab=pending` as any)}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            backgroundColor: '#FFFFFF',
                            borderWidth: 1,
                            borderColor: '#FCA5A5',
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 8,
                          }}
                          activeOpacity={0.8}
                        >
                          <Ionicons name="receipt-outline" size={14} color="#B91C1C" />
                          <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#B91C1C' }}>
                            View in Invoices
                          </Text>
                        </TouchableOpacity>
                      </View>

                      <View style={{ gap: 6 }}>
                        {pendingBills.slice(0, 4).map((pb) => (
                          <View
                            key={pb.id}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              backgroundColor: '#FFFFFF',
                              borderWidth: 1,
                              borderColor: '#FECACA',
                              borderRadius: 9,
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                            }}
                          >
                            <View style={{ flex: 1 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#0F172A' }}>
                                  {pb.label}
                                </Text>
                                <View
                                  style={{
                                    backgroundColor: pb.kind === 'billed_table' ? '#FEF3C7' : '#FEE2E2',
                                    paddingHorizontal: 6,
                                    paddingVertical: 1.5,
                                    borderRadius: 5,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 9.5,
                                      fontWeight: '900',
                                      color: pb.kind === 'billed_table' ? '#92400E' : '#B91C1C',
                                    }}
                                  >
                                    {pb.statusLabel}
                                  </Text>
                                </View>
                                <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '700' }}>
                                  {pb.floor}
                                </Text>
                              </View>
                              <Text style={{ fontSize: 11, color: '#64748B', marginTop: 1 }} numberOfLines={1}>
                                {pb.server} • {pb.itemsSummary}
                              </Text>
                            </View>
                            <View style={{ alignItems: 'flex-end', gap: 4 }}>
                              <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#B91C1C' }}>
                                Rs. {pb.amount.toLocaleString()}
                              </Text>
                              <TouchableOpacity
                                onPress={() =>
                                  router.push(
                                    (pb.tableId
                                      ? `${posBaseRoute}?tableId=${encodeURIComponent(pb.tableId)}`
                                      : posBaseRoute) as any
                                  )
                                }
                                style={{
                                  backgroundColor: '#52171B',
                                  paddingHorizontal: 8,
                                  paddingVertical: 3,
                                  borderRadius: 6,
                                }}
                                activeOpacity={0.8}
                              >
                                <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#F3D179' }}>
                                  Settle in POS
                                </Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                        ))}
                        {pendingBills.length > 4 && (
                          <TouchableOpacity
                            onPress={() =>
                              setPendingBlockerModal({
                                title: `All ${pendingBills.length} Pending Bills • پینڈنگ بلز`,
                                subtitle: `Total Pending: Rs. ${pendingBillsTotal.toLocaleString()} — Shift close karne ke liye pehle sab settle karein.`,
                                items: pendingBills,
                                totalAmount: pendingBillsTotal,
                              })
                            }
                            style={{ alignSelf: 'flex-start', paddingVertical: 2 }}
                          >
                            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#B91C1C', textDecorationLine: 'underline' }}>
                              +{pendingBills.length - 4} more pending bill(s) — Tap to view full list
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  )}

                  {/* PHASE 1 #4: LIVE PER-WAITER UN-HANDED CASH LEDGER */}
                  {waiterHandoverSummary.totalCount > 0 && (
                    <View
                      style={{
                        backgroundColor: '#FFFBEB',
                        borderWidth: 1.5,
                        borderColor: '#F59E0B',
                        borderRadius: 12,
                        padding: 12,
                        marginBottom: 12,
                        gap: 8,
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Ionicons name="wallet" size={16} color="#B45309" />
                          <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#92400E' }}>
                            Order Taker Cash Handover Pending ({waiterHandoverSummary.totalCount})
                          </Text>
                        </View>
                        <Text style={{ fontSize: 13, fontWeight: '900', color: '#B45309' }}>
                          Rs. {waiterHandoverSummary.totalAmount.toLocaleString()}
                        </Text>
                      </View>
                      {waiterHandoverSummary.byWaiter.map((w) => (
                        <View
                          key={w.waiterName}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            backgroundColor: '#FFFFFF',
                            borderRadius: 8,
                            paddingHorizontal: 10,
                            paddingVertical: 7,
                            borderWidth: 1,
                            borderColor: '#FDE68A',
                          }}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 12, fontWeight: '800', color: '#1E293B' }}>
                              👤 {w.waiterName} ({w.paymentMethods.join('/')})
                            </Text>
                            <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '600' }}>
                              Tables: {w.tables.join(', ')}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#B45309' }}>
                            Rs. {w.totalAmount.toLocaleString()}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}

                  {/* PHASE 6 #16: PLAYLAND UNPAID PENDING BILLS REMINDER */}
                  {unpaidPlaylandBills.length > 0 && (
                    <View
                      style={{
                        backgroundColor: '#FDF2F8',
                        borderWidth: 1.5,
                        borderColor: '#EC4899',
                        borderRadius: 12,
                        padding: 12,
                        marginBottom: 12,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#9D174D' }}>
                          🎡 {unpaidPlaylandBills.length} Playland Pending Bill(s) Unpaid (Rs. {unpaidPlaylandTotal.toLocaleString()})
                        </Text>
                        <Text style={{ fontSize: 11, color: '#BE185D', fontWeight: '600', marginTop: 2 }}>
                          Play Area & Massage Chairs ke pending bills closing se pehle clear kar lein.
                        </Text>
                      </View>
                      <TouchableOpacity
                        onPress={() => router.push('/playland' as any)}
                        style={{ backgroundColor: '#9D174D', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8 }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>Open Playland</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {/* Counted Cash Input */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <Text style={styles.fieldLabel}>Enter Actual Cash Counted in Drawer (گنتی شدہ رقم)</Text>
                    <TouchableOpacity
                      style={[styles.keypadToggleChip, showCountKeypad && styles.keypadToggleChipActive]}
                      onPress={() => setShowCountKeypad(!showCountKeypad)}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="keypad" size={13} color={showCountKeypad ? '#52171B' : '#64748B'} />
                      <Text style={[styles.keypadToggleChipText, showCountKeypad && styles.keypadToggleChipTextActive]}>
                        {showCountKeypad ? 'Touch Keypad (آن)' : 'Touch Keypad'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.countInputRow}>
                    <View style={[styles.countInputWrap, isCashierPrivacy && { flex: 1 }]}>
                      <Text style={styles.floatCurrencyPrefix}>Rs.</Text>
                      <TextInput
                        style={styles.countTextInput}
                        value={countedCashInput}
                        onChangeText={setCountedCashInput}
                        keyboardType="numeric"
                        showSoftInputOnFocus={false}
                        {...({ inputMode: 'none' } as any)}
                        placeholder="0"
                        placeholderTextColor="#94A3B8"
                      />
                    </View>

                    {/* Exact Match Button - STRICTLY HIDDEN FOR CASHIER PRIVACY */}
                    {!isCashierPrivacy && (
                      <TouchableOpacity
                        style={styles.matchBtn}
                        onPress={() => setCountedCashInput(String(shiftFinancials.expectedCash))}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="flash" size={14} color="#D5A943" />
                        <Text style={styles.matchBtnText}>Exact Match (Rs. {shiftFinancials.expectedCash.toLocaleString()})</Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Responsive Non-Blocking Touch Number Keypad */}
                  {showCountKeypad && (
                    <TouchNumericKeypad
                      value={countedCashInput}
                      onChangeText={setCountedCashInput}
                      quickAmounts={[500, 1000, 5000, 10000]}
                      exactAmount={!isCashierPrivacy ? shiftFinancials.expectedCash : undefined}
                      style={{ marginTop: 8, marginBottom: 8 }}
                    />
                  )}

                  {/* Realtime Difference Indicator (ADMIN/AUDITOR ONLY - strictly hidden from cashier to prevent reverse calculation) */}
                  {!isCashierPrivacy && difference !== null && (
                    <View
                      style={[
                        styles.diffBanner,
                        difference === 0 ? styles.diffBalanced : difference < 0 ? styles.diffShort : styles.diffOver,
                      ]}
                    >
                      <Ionicons
                        name={difference === 0 ? 'checkmark-circle' : difference < 0 ? 'warning' : 'information-circle'}
                        size={20}
                        color={difference === 0 ? '#059669' : difference < 0 ? '#DC2626' : '#2563EB'}
                      />
                      <Text
                        style={[
                          styles.diffText,
                          { color: difference === 0 ? '#059669' : difference < 0 ? '#DC2626' : '#2563EB' },
                        ]}
                      >
                        {difference === 0
                          ? 'Cash is 100% Balanced! (بیلنس برابر ہے)'
                          : difference < 0
                            ? `Cash Shortage: -Rs. ${Math.abs(difference).toLocaleString()} (کمی ہے)`
                            : `Cash Extra: +Rs. ${difference.toLocaleString()} (اضافی ہے)`}
                      </Text>
                    </View>
                  )}

                  {/* Cashier Blind Privacy Reassurance Notice */}
                  {isCashierPrivacy && (
                    <View style={styles.cashierPrivacyNotice}>
                      <Ionicons name="shield-checkmark" size={16} color="#059669" />
                      <Text style={styles.cashierPrivacyNoticeText}>
                        Blind Cash Count Active: Physical draz ginti darj karein. System shift seal kar ke secure audit record banaye ga.
                      </Text>
                    </View>
                  )}

                  {/* Optional Note Denominations Accordion */}
                  <TouchableOpacity
                    style={styles.denomToggleBtn}
                    onPress={() => setShowDenominations(!showDenominations)}
                    activeOpacity={0.8}
                  >
                    <Ionicons
                      name={showDenominations ? 'chevron-up-circle' : 'calculator-outline'}
                      size={16}
                      color="#52171B"
                    />
                    <Text style={styles.denomToggleText}>
                      {showDenominations
                        ? 'Hide Note Calculator (نوٹوں کی تفصیل بند کریں)'
                        : 'Count by Notes (5000, 1000, 500 نوٹوں کی گنتی)'}
                    </Text>
                  </TouchableOpacity>

                  {showDenominations && (
                    <View style={styles.denomBox}>
                      <View style={styles.denomGridSmall}>
                        {[
                          { key: 'd5000', label: '5000', val: 5000, color: '#78350F' },
                          { key: 'd1000', label: '1000', val: 1000, color: '#1E3A8A' },
                          { key: 'd500', label: '500', val: 500, color: '#065F46' },
                          { key: 'd100', label: '100', val: 100, color: '#991B1B' },
                          { key: 'd50', label: '50', val: 50, color: '#6B21A8' },
                          { key: 'd20', label: '20', val: 20, color: '#C2410C' },
                          { key: 'd10', label: '10', val: 10, color: '#15803D' },
                          { key: 'coins', label: 'Coins', val: 1, color: '#64748B' },
                        ].map((item) => (
                          <View key={item.key} style={styles.denomItemSmall}>
                            <View style={[styles.miniBadge, { backgroundColor: item.color }]}>
                              <Text style={styles.miniBadgeText}>₨. {item.label}</Text>
                            </View>
                            <View style={styles.denomStepperRow}>
                              <TouchableOpacity
                                style={styles.denomStepperBtn}
                                onPress={() => {
                                  const curr = denominations[item.key as keyof CashDenominations] || 0;
                                  handleUpdateDenomination(item.key as keyof CashDenominations, String(Math.max(0, curr - 1)));
                                }}
                                activeOpacity={0.7}
                              >
                                <Ionicons name="remove" size={13} color="#475569" />
                              </TouchableOpacity>
                              <TextInput
                                style={styles.miniDenomInput}
                                value={denominations[item.key as keyof CashDenominations] ? String(denominations[item.key as keyof CashDenominations]) : ''}
                                onChangeText={(t) => handleUpdateDenomination(item.key as keyof CashDenominations, t)}
                                keyboardType="numeric"
                                showSoftInputOnFocus={false}
                                {...({ inputMode: 'numeric' } as any)}
                                placeholder="0"
                                placeholderTextColor="#94A3B8"
                              />
                              <TouchableOpacity
                                style={styles.denomStepperBtn}
                                onPress={() => {
                                  const curr = denominations[item.key as keyof CashDenominations] || 0;
                                  handleUpdateDenomination(item.key as keyof CashDenominations, String(curr + 1));
                                }}
                                activeOpacity={0.7}
                              >
                                <Ionicons name="add" size={13} color="#475569" />
                              </TouchableOpacity>
                            </View>
                          </View>
                        ))}
                      </View>
                      <Text style={styles.denomCalcSum}>
                        Total from Notes: Rs. {calculatedDenomTotal.toLocaleString()}
                      </Text>
                    </View>
                  )}

                  {/* Handover Remarks */}
                  <TextInput
                    style={styles.notesInput}
                    value={cashierNotes}
                    onChangeText={setCashierNotes}
                    placeholder="Handover Notes / ریمارکس (Optional, e.g. Keys handed to manager...)"
                    placeholderTextColor="#94A3B8"
                  />

                  {/* Submit Button */}
                  <TouchableOpacity
                    style={[
                      styles.bigCloseBtn,
                      pendingBills.length > 0
                        ? { backgroundColor: '#B91C1C' }
                        : (!countedCashInput.trim() || countedNum <= 0 || isCheckingCloseShift) && styles.bigCloseBtnDisabled,
                    ]}
                    onPress={() => void handleCloseShift()}
                    disabled={pendingBills.length === 0 && (!countedCashInput.trim() || countedNum <= 0 || isCheckingCloseShift)}
                    activeOpacity={0.85}
                  >
                    <Ionicons name={pendingBills.length > 0 ? 'alert-circle' : 'lock-closed'} size={18} color="#FFFFFF" />
                    <Text style={styles.bigCloseBtnText}>
                      {pendingBills.length > 0
                        ? `CLOSE BLOCKED: ${pendingBills.length} PENDING BILL(S) — TAP TO VIEW`
                        : isCheckingCloseShift
                          ? 'CHECKING PENDING BILLS...'
                          : 'CLOSE SHIFT & PRINT Z-REPORT  •  شفٹ بند کریں'}
                    </Text>
                  </TouchableOpacity>
                </View>
                )}
              </View>
            )}
          </>
        )}

        {/* ======================================================== */}
        {/* TAB 2: SHIFT AUDIT HISTORY (DATE FILTER + PAGINATED TABLE) */}
        {/* ======================================================== */}
        {activeTab === 'history' && (
          <View style={{ gap: 12 }}>
            {/* Top Search & Date-Wise Filter Bar */}
            <View
              style={{
                backgroundColor: '#FFFFFF',
                borderRadius: 14,
                borderWidth: 1,
                borderColor: '#E2E8F0',
                padding: 14,
                gap: 10,
              }}
            >
              {/* Row 1: Search + Status Filter + Reset */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                <View style={[styles.historySearchWrap, { flex: 1.5, minWidth: 230, height: 42, paddingVertical: 0 }]}>
                  <Ionicons name="search" size={17} color="#64748B" />
                  <TextInput
                    style={[
                      styles.historySearchInput,
                      Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : undefined,
                    ]}
                    value={historySearch}
                    onChangeText={(txt) => {
                      setHistorySearch(txt);
                      setHistoryPage(1);
                    }}
                    placeholder="Search shifts by ID, Cashier, Counter, or Shift Type..."
                    placeholderTextColor="#94A3B8"
                  />
                  {historySearch.length > 0 && (
                    <TouchableOpacity
                      onPress={() => {
                        setHistorySearch('');
                        setHistoryPage(1);
                      }}
                    >
                      <Ionicons name="close-circle" size={16} color="#94A3B8" />
                    </TouchableOpacity>
                  )}
                </View>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {(
                    [
                      { key: 'all', label: 'All Shifts' },
                      { key: 'open', label: 'Live' },
                      { key: 'balanced', label: 'Balanced' },
                      { key: 'short', label: 'Shortage' },
                    ] as const
                  ).map((st) => {
                    const active = historyStatusFilter === st.key;
                    return (
                      <TouchableOpacity
                        key={st.key}
                        onPress={() => {
                          setHistoryStatusFilter(st.key);
                          setHistoryPage(1);
                        }}
                        style={{
                          height: 36,
                          paddingHorizontal: 11,
                          borderRadius: 9,
                          justifyContent: 'center',
                          borderWidth: 1,
                          borderColor: active ? '#52171B' : '#CBD5E1',
                          backgroundColor: active ? '#52171B' : '#F8FAFC',
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            fontWeight: '800',
                            color: active ? '#F3D179' : '#334155',
                          }}
                        >
                          {st.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* Row 2: Date-Wise Presets + From Date -> To Date */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <Text style={{ fontSize: 11, fontWeight: '900', color: '#52171B', marginRight: 2 }}>
                    DATE FILTER:
                  </Text>
                  {(
                    [
                      { key: 'all', label: 'All Dates' },
                      { key: 'today', label: 'Today' },
                      { key: 'yesterday', label: 'Yesterday' },
                      { key: 'week', label: 'Past 7 Days' },
                      { key: 'month', label: 'Past 30 Days' },
                    ] as const
                  ).map((dp) => {
                    const active = historyDatePreset === dp.key;
                    return (
                      <TouchableOpacity
                        key={dp.key}
                        onPress={() => {
                          setHistoryDatePreset(dp.key);
                          setHistoryPage(1);
                        }}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: active ? '#1D4ED8' : '#E2E8F0',
                          backgroundColor: active ? '#1D4ED8' : '#F8FAFC',
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            fontWeight: '800',
                            color: active ? '#FFFFFF' : '#475569',
                          }}
                        >
                          {dp.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#64748B' }}>From</Text>
                  {Platform.OS === 'web' ? (
                    <input
                      type="date"
                      value={historyFromDate}
                      onChange={(e: any) => {
                        setHistoryFromDate(e?.target?.value || '');
                        setHistoryDatePreset('custom');
                        setHistoryPage(1);
                      }}
                      style={{
                        border: '1px solid #CBD5E1',
                        borderRadius: 8,
                        padding: '5px 8px',
                        fontSize: 12,
                        fontWeight: 700,
                        color: '#0F172A',
                        backgroundColor: '#F8FAFC',
                      }}
                    />
                  ) : (
                    <TextInput
                      style={{
                        borderWidth: 1,
                        borderColor: '#CBD5E1',
                        borderRadius: 8,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        fontSize: 12,
                        minWidth: 100,
                        backgroundColor: '#F8FAFC',
                      }}
                      value={historyFromDate}
                      onChangeText={(v) => {
                        setHistoryFromDate(v);
                        setHistoryDatePreset('custom');
                        setHistoryPage(1);
                      }}
                      placeholder="YYYY-MM-DD"
                    />
                  )}
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#64748B' }}>To</Text>
                  {Platform.OS === 'web' ? (
                    <input
                      type="date"
                      value={historyToDate}
                      onChange={(e: any) => {
                        setHistoryToDate(e?.target?.value || '');
                        setHistoryDatePreset('custom');
                        setHistoryPage(1);
                      }}
                      style={{
                        border: '1px solid #CBD5E1',
                        borderRadius: 8,
                        padding: '5px 8px',
                        fontSize: 12,
                        fontWeight: 700,
                        color: '#0F172A',
                        backgroundColor: '#F8FAFC',
                      }}
                    />
                  ) : (
                    <TextInput
                      style={{
                        borderWidth: 1,
                        borderColor: '#CBD5E1',
                        borderRadius: 8,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        fontSize: 12,
                        minWidth: 100,
                        backgroundColor: '#F8FAFC',
                      }}
                      value={historyToDate}
                      onChangeText={(v) => {
                        setHistoryToDate(v);
                        setHistoryDatePreset('custom');
                        setHistoryPage(1);
                      }}
                      placeholder="YYYY-MM-DD"
                    />
                  )}

                  {(historySearch || historyDatePreset !== 'all' || historyStatusFilter !== 'all' || historyFromDate || historyToDate) && (
                    <TouchableOpacity
                      onPress={() => {
                        setHistorySearch('');
                        setHistoryDatePreset('all');
                        setHistoryFromDate('');
                        setHistoryToDate('');
                        setHistoryStatusFilter('all');
                        setHistoryPage(1);
                      }}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 6,
                        borderRadius: 8,
                        backgroundColor: '#FEF2F2',
                        borderWidth: 1,
                        borderColor: '#FECACA',
                      }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>Reset</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            </View>

            {/* Compact Executive KPI Strip */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 1, minWidth: 140, backgroundColor: '#FFFFFF', borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', padding: 11 }}>
                <Text style={{ fontSize: 10, fontWeight: '800', color: '#64748B' }}>FILTERED SHIFTS</Text>
                <Text style={{ fontSize: 18, fontWeight: '900', color: '#0F172A', marginTop: 2 }}>{filteredShifts.length}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 140, backgroundColor: '#ECFDF5', borderRadius: 12, borderWidth: 1, borderColor: '#A7F3D0', padding: 11 }}>
                <Text style={{ fontSize: 10, fontWeight: '800', color: '#065F46' }}>TOTAL SALES</Text>
                <Text style={{ fontSize: 18, fontWeight: '900', color: '#064E3B', marginTop: 2 }}>
                  {isCashierPrivacy ? '••••••' : `Rs. ${Math.round(historySummary.totalSales).toLocaleString()}`}
                </Text>
              </View>
              <View style={{ flex: 1, minWidth: 140, backgroundColor: '#EFF6FF', borderRadius: 12, borderWidth: 1, borderColor: '#BFDBFE', padding: 11 }}>
                <Text style={{ fontSize: 10, fontWeight: '800', color: '#1E40AF' }}>CASH SALES</Text>
                <Text style={{ fontSize: 18, fontWeight: '900', color: '#1E3A8A', marginTop: 2 }}>
                  {isCashierPrivacy ? '••••••' : `Rs. ${Math.round(historySummary.totalCash).toLocaleString()}`}
                </Text>
              </View>
              <View style={{ flex: 1, minWidth: 140, backgroundColor: '#FEF9EC', borderRadius: 12, borderWidth: 1, borderColor: '#F3DFAA', padding: 11 }}>
                <Text style={{ fontSize: 10, fontWeight: '800', color: '#52171B' }}>NET VARIANCE</Text>
                <Text
                  style={{
                    fontSize: 18,
                    fontWeight: '900',
                    marginTop: 2,
                    color: isCashierPrivacy
                      ? '#52171B'
                      : historySummary.netVariance === 0
                        ? '#059669'
                        : historySummary.netVariance < 0
                          ? '#DC2626'
                          : '#1D4ED8',
                  }}
                >
                  {isCashierPrivacy
                    ? '••••••'
                    : historySummary.netVariance === 0
                      ? 'Rs. 0 (OK)'
                      : `${historySummary.netVariance > 0 ? '+' : '-'}Rs. ${Math.abs(Math.round(historySummary.netVariance)).toLocaleString()}`}
                </Text>
              </View>
            </View>

            {/* Professional Paginated Shift History Table */}
            {filteredShifts.length === 0 ? (
              <View style={styles.emptyCard}>
                <Ionicons name="receipt-outline" size={40} color="#CBD5E1" />
                <Text style={styles.emptyCardText}>No shift records found for this date/filter.</Text>
              </View>
            ) : (
              <View
                style={{
                  backgroundColor: '#FFFFFF',
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: '#E2E8F0',
                  overflow: 'hidden',
                }}
              >
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}
                >
                  <View style={{ flex: 1, minWidth: 1020 }}>
                    {/* Table Header */}
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        backgroundColor: '#3A0E12',
                        paddingVertical: 11,
                        paddingHorizontal: 14,
                      }}
                    >
                      <Text style={{ flex: 1.35, fontSize: 10.5, fontWeight: '900', color: '#F3D179' }}>SHIFT ID & STATUS</Text>
                      <Text style={{ flex: 1.35, fontSize: 10.5, fontWeight: '900', color: '#F3D179' }}>DATE & TIME</Text>
                      <Text style={{ flex: 1.3, fontSize: 10.5, fontWeight: '900', color: '#F3D179' }}>CASHIER(S)</Text>
                      <Text style={{ flex: 0.9, fontSize: 10.5, fontWeight: '900', color: '#F3D179', textAlign: 'right' }}>FLOAT</Text>
                      <Text style={{ flex: 0.95, fontSize: 10.5, fontWeight: '900', color: '#F3D179', textAlign: 'right' }}>CASH SALE</Text>
                      <Text style={{ flex: 0.95, fontSize: 10.5, fontWeight: '900', color: '#F3D179', textAlign: 'right' }}>TOTAL SALE</Text>
                      <Text style={{ flex: 1.1, fontSize: 10.5, fontWeight: '900', color: '#F3D179', textAlign: 'center' }}>VARIANCE</Text>
                      <Text style={{ flex: 2.1, fontSize: 10.5, fontWeight: '900', color: '#F3D179', textAlign: 'right' }}>ACTIONS</Text>
                    </View>

                    {/* Table Rows */}
                    {paginatedShifts.map((s, rowIdx) => {
                      const isClosed = s.status === 'closed' || s.status === 'audited';
                      const variance = s.cashVariance ?? 0;
                      const isBalanced = variance === 0 && isClosed;
                      const isShortage = variance < 0;
                      const isExpanded = expandedHistoryShiftId === s.id;
                      const histCashiers = computeCashierWiseShiftReport(s, invoices, staff, playlandTickets);
                      const myHistRow = isDedicatedCashier
                        ? histCashiers.rows.find((r) => doesCashierRowMatchIdentity(r, myCashierKeys)) || null
                        : null;
                      const openDateStr = new Date(s.openedAt).toLocaleDateString('en-PK', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                      });
                      const openTimeStr = new Date(s.openedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                      const closeTimeStr = s.closedAt
                        ? new Date(s.closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                        : 'LIVE';
                      const rowCashSales = isDedicatedCashier
                        ? (myHistRow?.cashSales ?? 0)
                        : (histCashiers.totalCashSales || s.systemCashSales || 0);
                      const rowTotalSales = isDedicatedCashier
                        ? (myHistRow?.totalSales ?? 0)
                        : (histCashiers.totalSales || s.systemCashSales || 0);
                      const rowFloat = isDedicatedCashier
                        ? (myHistRow?.openingFloat ?? 0)
                        : getTotalShiftOpeningFloat(s);
                      const cashierLabel = isDedicatedCashier
                        ? myCashierKeys.displayName
                        : histCashiers.rows.length > 0
                          ? histCashiers.rows.map((r) => r.cashierName).join(', ')
                          : s.cashierName;

                      return (
                        <View
                          key={s.id}
                          style={{
                            borderBottomWidth: 1,
                            borderBottomColor: '#E2E8F0',
                            backgroundColor: rowIdx % 2 === 0 ? '#FFFFFF' : '#FAFBFD',
                          }}
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              paddingVertical: 11,
                              paddingHorizontal: 14,
                              gap: 6,
                            }}
                          >
                            {/* 1. Shift ID & Status */}
                            <View style={{ flex: 1.35, gap: 3 }}>
                              <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#0F172A' }}>
                                {s.id}
                              </Text>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                                <View
                                  style={{
                                    paddingHorizontal: 6,
                                    paddingVertical: 1.5,
                                    borderRadius: 5,
                                    backgroundColor: s.status === 'open' ? '#DCFCE7' : '#F1F5F9',
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 9.5,
                                      fontWeight: '900',
                                      color: s.status === 'open' ? '#047857' : '#475569',
                                    }}
                                  >
                                    {s.status === 'open' ? '● LIVE' : String(s.shiftType || 'CLOSED').toUpperCase()}
                                  </Text>
                                </View>
                                <Text style={{ fontSize: 10.5, color: '#64748B', fontWeight: '600' }}>
                                  {histCashiers.totalOrders} bills
                                </Text>
                              </View>
                            </View>

                            {/* 2. Date & Time */}
                            <View style={{ flex: 1.35, gap: 2 }}>
                              <Text style={{ fontSize: 12, fontWeight: '700', color: '#1E293B' }}>
                                {openDateStr}
                              </Text>
                              <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '600' }}>
                                {openTimeStr} → {closeTimeStr}
                              </Text>
                            </View>

                            {/* 3. Cashiers */}
                            <View style={{ flex: 1.3, gap: 2 }}>
                              <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F172A' }} numberOfLines={2}>
                                {cashierLabel}
                              </Text>
                              {!isDedicatedCashier && histCashiers.rows.length > 1 && (
                                <Text style={{ fontSize: 10, color: '#64748B', fontWeight: '700' }}>
                                  {histCashiers.rows.length} cashiers
                                </Text>
                              )}
                            </View>

                            {/* 4. Float */}
                            <Text style={{ flex: 0.9, fontSize: 12, fontWeight: '700', color: '#334155', textAlign: 'right' }}>
                              {isCashierPrivacy && !isDedicatedCashier
                                ? '••••••'
                                : `Rs. ${Math.round(rowFloat).toLocaleString()}`}
                            </Text>

                            {/* 5. Cash Sale */}
                            <Text style={{ flex: 0.95, fontSize: 12, fontWeight: '800', color: '#059669', textAlign: 'right' }}>
                              {isCashierPrivacy && !isDedicatedCashier
                                ? '••••••'
                                : `Rs. ${Math.round(rowCashSales).toLocaleString()}`}
                            </Text>

                            {/* 6. Total Sale */}
                            <Text style={{ flex: 0.95, fontSize: 12.5, fontWeight: '900', color: '#0F172A', textAlign: 'right' }}>
                              {isCashierPrivacy && !isDedicatedCashier
                                ? '••••••'
                                : `Rs. ${Math.round(rowTotalSales).toLocaleString()}`}
                            </Text>

                            {/* 7. Variance Badge */}
                            <View style={{ flex: 1.1, alignItems: 'center' }}>
                              <View
                                style={[
                                  styles.historyStatusPill,
                                  s.status === 'open'
                                    ? styles.statusOpen
                                    : isCashierPrivacy
                                      ? styles.statusBalanced
                                      : isBalanced
                                        ? styles.statusBalanced
                                        : isShortage
                                          ? styles.statusShort
                                          : styles.statusOver,
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.historyStatusText,
                                    s.status === 'open'
                                      ? { color: '#059669' }
                                      : isCashierPrivacy
                                        ? { color: '#475569' }
                                        : isBalanced
                                          ? { color: '#059669' }
                                          : isShortage
                                            ? { color: '#DC2626' }
                                            : { color: '#2563EB' },
                                  ]}
                                >
                                  {s.status === 'open'
                                    ? 'LIVE'
                                    : isCashierPrivacy
                                      ? 'CLOSED'
                                      : isBalanced
                                        ? 'BALANCED'
                                        : isShortage
                                          ? `SHORT -${Math.abs(variance).toLocaleString()}`
                                          : `OVER +${variance.toLocaleString()}`}
                                </Text>
                              </View>
                            </View>

                            {/* 8. Actions */}
                            <View style={{ flex: 2.1, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                              {!isCashierPrivacy && histCashiers.rows.length > 0 && (
                                <TouchableOpacity
                                  style={[
                                    styles.viewSlipBtn,
                                    isExpanded && { backgroundColor: '#EFF6FF', borderColor: '#3B82F6' },
                                  ]}
                                  onPress={() =>
                                    setExpandedHistoryShiftId(isExpanded ? null : s.id)
                                  }
                                  activeOpacity={0.8}
                                >
                                  <Ionicons
                                    name={isExpanded ? 'chevron-up' : 'people-outline'}
                                    size={13}
                                    color="#1D4ED8"
                                  />
                                  <Text style={[styles.viewSlipBtnText, { color: '#1D4ED8' }]}>
                                    Cashiers ({histCashiers.rows.length})
                                  </Text>
                                </TouchableOpacity>
                              )}
                              {isAdminUser && (
                                <TouchableOpacity
                                  style={[styles.viewSlipBtn, { backgroundColor: '#FFFBEB', borderColor: '#F59E0B' }]}
                                  onPress={() => handleOpenEditFloatModal(s)}
                                  activeOpacity={0.8}
                                >
                                  <Ionicons name="create-outline" size={13} color="#B45309" />
                                  <Text style={[styles.viewSlipBtnText, { color: '#B45309' }]}>Float</Text>
                                </TouchableOpacity>
                              )}
                              {!isCashierPrivacy && (
                                <TouchableOpacity
                                  style={[styles.viewSlipBtn, { backgroundColor: '#52171B', borderColor: '#52171B' }]}
                                  onPress={() => openFullShiftReport(s)}
                                  activeOpacity={0.85}
                                >
                                  <Ionicons name="stats-chart" size={13} color="#F3D179" />
                                  <Text style={[styles.viewSlipBtnText, { color: '#F3D179' }]}>Full Report</Text>
                                </TouchableOpacity>
                              )}
                              {!isCashierPrivacy && (
                                <TouchableOpacity
                                  style={styles.viewSlipBtn}
                                  onPress={() => openReport('Z-Report', s)}
                                  activeOpacity={0.8}
                                >
                                  <Ionicons name="document-text" size={13} color="#52171B" />
                                  <Text style={styles.viewSlipBtnText}>Z-Report</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          </View>

                          {/* Expandable Cashier-Wise Drawer Breakdown */}
                          {isExpanded && !isCashierPrivacy && histCashiers.rows.length > 0 && (
                            <View
                              style={{
                                backgroundColor: '#F8FAFC',
                                borderTopWidth: 1,
                                borderTopColor: '#E2E8F0',
                                paddingHorizontal: 16,
                                paddingVertical: 10,
                                gap: 6,
                              }}
                            >
                              <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#52171B', textTransform: 'uppercase' }}>
                                Cashier-Wise Accounts & Currency Notes — {s.id}
                              </Text>
                              {histCashiers.rows.map((cr) => (
                                <View
                                  key={cr.cashierKey}
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    flexWrap: 'wrap',
                                    gap: 8,
                                    backgroundColor: '#FFFFFF',
                                    borderWidth: 1,
                                    borderColor: '#E2E8F0',
                                    borderRadius: 8,
                                    paddingHorizontal: 10,
                                    paddingVertical: 7,
                                  }}
                                >
                                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <Text style={{ fontSize: 12, fontWeight: '900', color: '#0F172A' }}>{cr.cashierName}</Text>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#92400E', backgroundColor: '#FEF3C7', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 }}>
                                      {cr.assignedFloors.length > 0 ? cr.assignedFloors.join(', ') : 'All Floors'}
                                    </Text>
                                    <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '700' }}>
                                      {cr.ordersCount} bills
                                    </Text>
                                  </View>
                                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                    <Text style={{ fontSize: 11, color: '#334155' }}>
                                      Open: <Text style={{ fontWeight: '800' }}>Rs. {cr.openingFloat.toLocaleString()}</Text>
                                    </Text>
                                    <Text style={{ fontSize: 11, color: '#047857' }}>
                                      Cash: <Text style={{ fontWeight: '800' }}>Rs. {cr.cashSales.toLocaleString()}</Text>
                                    </Text>
                                    <Text style={{ fontSize: 11, color: '#1D4ED8' }}>
                                      Card: <Text style={{ fontWeight: '800' }}>Rs. {Math.round(cr.cardSales || 0).toLocaleString()}</Text>
                                    </Text>
                                    <Text style={{ fontSize: 11, color: '#6D28D9' }}>
                                      Online: <Text style={{ fontWeight: '800' }}>Rs. {Math.round(cr.onlineSales || 0).toLocaleString()}</Text>
                                    </Text>
                                    <Text style={{ fontSize: 11, color: '#52171B' }}>
                                      Exp: <Text style={{ fontWeight: '900' }}>Rs. {cr.expectedCash.toLocaleString()}</Text>
                                    </Text>
                                    {typeof cr.actualCountedCash === 'number' && (
                                      <Text
                                        style={{
                                          fontSize: 11,
                                          fontWeight: '900',
                                          color:
                                            (cr.cashVariance || 0) === 0
                                              ? '#047857'
                                              : (cr.cashVariance || 0) < 0
                                                ? '#DC2626'
                                                : '#1D4ED8',
                                        }}
                                      >
                                        Counted: Rs. {cr.actualCountedCash.toLocaleString()} ({(cr.cashVariance || 0) === 0 ? 'OK' : `${(cr.cashVariance || 0) > 0 ? '+' : ''}${(cr.cashVariance || 0).toLocaleString()}`})
                                      </Text>
                                    )}
                                  </View>
                                  {hasAnyDenominationCount(cr.denominations) && (
                                    <View style={{ width: '100%', marginTop: 4 }}>
                                      <DenominationBreakdownPills
                                        denominations={cr.denominations}
                                        theme="light"
                                        compact
                                        title="Currency Notes"
                                      />
                                    </View>
                                  )}
                                </View>
                              ))}
                            </View>
                          )}
                        </View>
                      );
                    })}
                  </View>
                </ScrollView>

                {/* Pagination Footer */}
                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    paddingHorizontal: 14,
                    paddingVertical: 11,
                    backgroundColor: '#F8FAFC',
                    borderTopWidth: 1,
                    borderTopColor: '#E2E8F0',
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                    Showing{' '}
                    <Text style={{ fontWeight: '900', color: '#0F172A' }}>
                      {historyPageSize <= 0 ? 1 : (safeHistoryPage - 1) * historyPageSize + 1}
                    </Text>
                    –
                    <Text style={{ fontWeight: '900', color: '#0F172A' }}>
                      {historyPageSize <= 0
                        ? filteredShifts.length
                        : Math.min(safeHistoryPage * historyPageSize, filteredShifts.length)}
                    </Text>{' '}
                    of <Text style={{ fontWeight: '900', color: '#0F172A' }}>{filteredShifts.length}</Text> shifts
                  </Text>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    {/* Page Size Selector */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#64748B' }}>Rows:</Text>
                      {[10, 20, 50, 0].map((sz) => {
                        const active = historyPageSize === sz;
                        return (
                          <TouchableOpacity
                            key={sz}
                            onPress={() => {
                              setHistoryPageSize(sz);
                              setHistoryPage(1);
                            }}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: 6,
                              borderWidth: 1,
                              borderColor: active ? '#52171B' : '#CBD5E1',
                              backgroundColor: active ? '#52171B' : '#FFFFFF',
                            }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '800', color: active ? '#F3D179' : '#334155' }}>
                              {sz === 0 ? 'All' : sz}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>

                    {/* Prev / Page / Next */}
                    {historyPageSize > 0 && historyTotalPages > 1 && (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <TouchableOpacity
                          disabled={safeHistoryPage <= 1}
                          onPress={() => setHistoryPage((p) => Math.max(1, p - 1))}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            backgroundColor: safeHistoryPage <= 1 ? '#F1F5F9' : '#FFFFFF',
                            opacity: safeHistoryPage <= 1 ? 0.5 : 1,
                          }}
                        >
                          <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>Prev</Text>
                        </TouchableOpacity>

                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A', paddingHorizontal: 6 }}>
                          Page {safeHistoryPage} / {historyTotalPages}
                        </Text>

                        <TouchableOpacity
                          disabled={safeHistoryPage >= historyTotalPages}
                          onPress={() => setHistoryPage((p) => Math.min(historyTotalPages, p + 1))}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            backgroundColor: safeHistoryPage >= historyTotalPages ? '#F1F5F9' : '#FFFFFF',
                            opacity: safeHistoryPage >= historyTotalPages ? 0.5 : 1,
                          }}
                        >
                          <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>Next</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                </View>
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {/* ======================================================== */}
      {/* ADMIN: EDIT OPENING SHIFT DRAWER BALANCE MODAL           */}
      {/* ======================================================== */}
      <Modal
        visible={Boolean(editingFloatShift)}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingFloatShift(null)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={{
              width: '92%',
              maxWidth: 440,
              backgroundColor: '#FFFFFF',
              borderRadius: 16,
              padding: 20,
              gap: 14,
              borderWidth: 1.5,
              borderColor: '#D5A943',
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 17, fontWeight: '900', color: '#3A0F12' }}>
                  Edit Opening Shift Balance (Admin)
                </Text>
                {editingFloatShift && (
                  <Text style={{ fontSize: 12, fontWeight: '600', color: '#64748B', marginTop: 2 }}>
                    {editingFloatShift.id} • {editingFloatShift.cashierName} ({editingFloatShift.shiftType})
                  </Text>
                )}
              </View>
              <TouchableOpacity onPress={() => setEditingFloatShift(null)} style={{ padding: 4 }}>
                <Ionicons name="close" size={22} color="#64748B" />
              </TouchableOpacity>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#334155' }}>
                New Opening Drawer Balance (Rs.)
              </Text>
              <TextInput
                style={{
                  borderWidth: 1.5,
                  borderColor: '#D5A943',
                  borderRadius: 10,
                  paddingHorizontal: 14,
                  paddingVertical: 11,
                  fontSize: 20,
                  fontWeight: '900',
                  color: '#0F172A',
                  backgroundColor: '#FFFDF7',
                }}
                keyboardType="numeric"
                placeholder="0"
                placeholderTextColor="#94A3B8"
                value={editFloatInput}
                onChangeText={(t) => setEditFloatInput(t.replace(/[^0-9]/g, ''))}
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                {[0, 5000, 10000, 20000, 50000].map((amt) => (
                  <TouchableOpacity
                    key={amt}
                    onPress={() => setEditFloatInput(String(amt))}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 8,
                      backgroundColor: '#FFFBEB',
                      borderWidth: 1,
                      borderColor: '#FCD34D',
                    }}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#92400E' }}>
                      Rs. {amt.toLocaleString()}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#334155' }}>
                Reason / Note (Optional)
              </Text>
              <TextInput
                style={{
                  borderWidth: 1,
                  borderColor: '#CBD5E1',
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 9,
                  fontSize: 13.5,
                  fontWeight: '600',
                  color: '#0F172A',
                  backgroundColor: '#F8FAFC',
                }}
                placeholder="e.g. Wrong float entered at shift start"
                placeholderTextColor="#94A3B8"
                value={editFloatReason}
                onChangeText={setEditFloatReason}
              />
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
              <TouchableOpacity
                onPress={() => setEditingFloatShift(null)}
                style={{
                  flex: 1,
                  paddingVertical: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: '#CBD5E1',
                  alignItems: 'center',
                  backgroundColor: '#F8FAFC',
                }}
              >
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#475569' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleSaveEditedFloat}
                style={{
                  flex: 1.4,
                  paddingVertical: 12,
                  borderRadius: 10,
                  alignItems: 'center',
                  backgroundColor: '#52171B',
                  borderWidth: 1,
                  borderColor: '#D5A943',
                }}
              >
                <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#F3D179' }}>
                  Save Opening Balance
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ======================================================== */}
      {/* THERMAL Z-REPORT / X-REPORT MODAL                        */}
      {/* ======================================================== */}
      <Modal
        visible={showReportModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowReportModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.receiptPaper}>
            {/* Header */}
            <View style={styles.receiptHeader}>
              <Image
                source={{ uri: SULTAN_LOGO_BASE64 }}
                style={{ width: 130, height: 120, alignSelf: 'center', marginBottom: 4 }}
                resizeMode="contain"
              />
              <Text style={styles.receiptTagline}>جہاں ہر مہمان ہے سلطان</Text>
              <Text style={styles.receiptReportType}>{reportModalType.toUpperCase()} SLIP</Text>
            </View>

            <View style={styles.receiptDashed} />

            {/* Meta */}
            <View style={styles.receiptRow}>
              <Text style={styles.receiptLabel}>Shift Reference:</Text>
              <Text style={styles.receiptVal}>{selectedShiftForDetail?.id || activeShift?.id}</Text>
            </View>
            <View style={styles.receiptRow}>
              <Text style={styles.receiptLabel}>Register Counter:</Text>
              <Text style={styles.receiptVal}>{selectedShiftForDetail?.registerId || activeShift?.registerId}</Text>
            </View>
            <View style={styles.receiptRow}>
              <Text style={styles.receiptLabel}>Cashier on Duty:</Text>
              <Text style={styles.receiptVal}>{selectedShiftForDetail?.cashierName || activeShift?.cashierName}</Text>
            </View>

            <View style={styles.receiptDashed} />

            {/* Breakdown */}
            {(() => {
              const slip = computeShiftSlipSummary(selectedShiftForDetail || activeShift, invoices, shiftFinancials, playlandTickets);
              return (
                <>
                  <View style={styles.receiptRow}>
                    <Text style={[styles.receiptLabel, { fontWeight: '800' }]}>Total Sale ({slip.ordersCount} bills):</Text>
                    <Text style={[styles.receiptVal, { fontWeight: '900', color: '#0F172A' }]}>
                      Rs. {slip.totalSale.toLocaleString()}
                    </Text>
                  </View>
                  <View style={styles.receiptRow}>
                    <Text style={styles.receiptLabel}>Cash Sales Revenue:</Text>
                    <Text style={[styles.receiptVal, { color: '#059669', fontWeight: '700' }]}>
                      Rs. {slip.cashSales.toLocaleString()}
                    </Text>
                  </View>
                  <View style={styles.receiptRow}>
                    <Text style={styles.receiptLabel}>Total Card Sales:</Text>
                    <Text style={[styles.receiptVal, { color: '#1D4ED8', fontWeight: '700' }]}>
                      Rs. {slip.cardSales.toLocaleString()}
                    </Text>
                  </View>
                  <View style={styles.receiptRow}>
                    <Text style={styles.receiptLabel}>Total Online Sales:</Text>
                    <Text style={[styles.receiptVal, { color: '#7C3AED', fontWeight: '700' }]}>
                      Rs. {slip.onlineSales.toLocaleString()}
                    </Text>
                  </View>
                  {slip.playlandSales > 0 && (
                    <View style={styles.receiptRow}>
                      <Text style={styles.receiptLabel}>Incl. Playland ({slip.playlandTicketsCount} tkt):</Text>
                      <Text style={[styles.receiptVal, { color: '#6D28D9', fontWeight: '700' }]}>
                        Rs. {slip.playlandSales.toLocaleString()}
                      </Text>
                    </View>
                  )}
                  {slip.referenceSales > 0 && (
                    <View style={styles.receiptRow}>
                      <Text style={styles.receiptLabel}>Staff Khata / Ref Bills:</Text>
                      <Text style={[styles.receiptVal, { color: '#B45309', fontWeight: '700' }]}>
                        Rs. {slip.referenceSales.toLocaleString()}
                      </Text>
                    </View>
                  )}
                  <View style={styles.receiptRow}>
                    <Text style={styles.receiptLabel}>Total Discounts:</Text>
                    <Text style={[styles.receiptVal, { color: '#B45309', fontWeight: '700' }]}>
                      Rs. {slip.totalDiscounts.toLocaleString()}
                    </Text>
                  </View>

                  <View style={styles.receiptDashed} />

                  <View style={styles.receiptRow}>
                    <Text style={styles.receiptLabel}>Opening Cash Float:</Text>
                    <Text style={styles.receiptVal}>Rs. {slip.openingFloat.toLocaleString()}</Text>
                  </View>
                  <View style={styles.receiptRow}>
                    <Text style={styles.receiptLabel}>Cash Expenses Payout:</Text>
                    <Text style={[styles.receiptVal, { color: '#DC2626' }]}>
                      -Rs. {slip.cashPayouts.toLocaleString()}
                    </Text>
                  </View>

                  <View style={styles.receiptDashed} />

                  <View style={styles.receiptRow}>
                    <Text style={[styles.receiptLabel, { fontWeight: '900' }]}>Balance Cash (Expected):</Text>
                    <Text style={[styles.receiptVal, { fontWeight: '900' }]}>
                      Rs. {slip.balanceCash.toLocaleString()}
                    </Text>
                  </View>
                </>
              );
            })()}

            {selectedShiftForDetail?.actualCountedCash !== undefined && (
              <>
                <View style={styles.receiptRow}>
                  <Text style={[styles.receiptLabel, { fontWeight: '800', color: '#52171B' }]}>
                    Counted Physical Cash:
                  </Text>
                  <Text style={[styles.receiptVal, { fontWeight: '800', color: '#52171B' }]}>
                    Rs. {selectedShiftForDetail.actualCountedCash.toLocaleString()}
                  </Text>
                </View>

                <View style={styles.receiptRow}>
                  <Text style={[styles.receiptLabel, { fontWeight: '900' }]}>Reconciliation Variance:</Text>
                  <Text
                    style={[
                      styles.receiptVal,
                      {
                        fontWeight: '900',
                        color:
                          (selectedShiftForDetail.cashVariance || 0) === 0
                            ? '#059669'
                            : (selectedShiftForDetail.cashVariance || 0) > 0
                              ? '#2563EB'
                              : '#DC2626',
                      },
                    ]}
                  >
                    {(selectedShiftForDetail.cashVariance || 0) === 0
                      ? 'BALANCED (0)'
                      : (selectedShiftForDetail.cashVariance || 0) > 0
                        ? `+ Rs. ${selectedShiftForDetail.cashVariance?.toLocaleString()} (Over)`
                        : `- Rs. ${Math.abs(selectedShiftForDetail.cashVariance || 0).toLocaleString()} (Short)`}
                  </Text>
                </View>
              </>
            )}

            {detailCashierReport.rows.length > 0 && (
              <>
                <View style={styles.receiptDashed} />
                <Text style={{ textAlign: 'center', fontSize: 11, fontWeight: '900', color: '#52171B', marginBottom: 4 }}>
                  CASHIER-WISE BREAKDOWN ({detailCashierReport.rows.length})
                </Text>
                <ScrollView style={{ maxHeight: 150 }} nestedScrollEnabled>
                  {detailCashierReport.rows.map((r) => (
                    <View
                      key={r.cashierKey}
                      style={{
                        borderBottomWidth: 1,
                        borderBottomColor: '#E2E8F0',
                        paddingVertical: 4,
                        gap: 2,
                      }}
                    >
                      <View style={styles.receiptRow}>
                        <Text style={[styles.receiptLabel, { fontWeight: '800', color: '#0F172A' }]}>
                          {r.cashierName}{r.assignedFloors.length > 0 ? ` (${r.assignedFloors.join(', ')})` : ''}
                        </Text>
                        <Text style={[styles.receiptVal, { fontWeight: '800' }]}>{r.ordersCount} ord</Text>
                      </View>
                      <View style={styles.receiptRow}>
                        <Text style={{ fontSize: 11, color: '#475569' }}>
                          Open: Rs. {r.openingFloat.toLocaleString()} • Cash: Rs. {r.cashSales.toLocaleString()}
                        </Text>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#52171B' }}>
                          Exp: Rs. {r.expectedCash.toLocaleString()}
                        </Text>
                      </View>
                      {(r.cardSales + r.onlineSales) > 0 && (
                        <Text style={{ fontSize: 10.5, color: '#1D4ED8' }}>
                          Card: Rs. {Math.round(r.cardSales || 0).toLocaleString()} • Online: Rs. {Math.round(r.onlineSales || 0).toLocaleString()} • Total: Rs. {r.totalSales.toLocaleString()}
                        </Text>
                      )}
                      {hasAnyDenominationCount(r.denominations) && (
                        <View style={{ marginTop: 4 }}>
                          <DenominationBreakdownPills
                            denominations={r.denominations}
                            theme="light"
                            compact
                            title="Notes Submitted"
                          />
                        </View>
                      )}
                    </View>
                  ))}
                </ScrollView>
              </>
            )}

            <View style={styles.receiptDashed} />
            <Text style={{ textAlign: 'center', fontSize: 10, fontWeight: '700', color: '#111827', marginBottom: 8 }}>
              Powered & Designed by Nizaam Digital Solution
            </Text>

            {/* Actions */}
            <View style={[styles.receiptActions, { flexWrap: 'wrap' }]}>
              <TouchableOpacity
                style={styles.receiptCloseBtn}
                onPress={() => setShowReportModal(false)}
              >
                <Text style={styles.receiptCloseBtnText}>Close</Text>
              </TouchableOpacity>

              {!isCashierPrivacy && (selectedShiftForDetail || activeShift) && (
                <TouchableOpacity
                  style={[styles.receiptPrintBtn, { backgroundColor: '#D5A943' }]}
                  onPress={() => {
                    const target = selectedShiftForDetail || activeShift;
                    setShowReportModal(false);
                    if (target) openFullShiftReport(target);
                  }}
                >
                  <Ionicons name="stats-chart" size={15} color="#24050A" />
                  <Text style={[styles.receiptPrintBtnText, { color: '#24050A', fontWeight: '900' }]}>
                    Full Report
                  </Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity
                style={styles.receiptPrintBtn}
                onPress={handlePrint}
              >
                <Ionicons name="print" size={16} color="#FFFFFF" />
                <Text style={styles.receiptPrintBtnText}>Print Thermal Slip</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* PER-CASHIER OPENING BALANCE MODAL */}
      <Modal
        visible={Boolean(drawerModalTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => setDrawerModalTarget(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.receiptPaper, { maxWidth: 420, width: '92%', padding: 20, gap: 12 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F172A' }}>
                  Cashier Opening Balance
                </Text>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B', marginTop: 2 }}>
                  {drawerModalTarget?.cashierName}
                  {drawerModalTarget?.assignedFloors && drawerModalTarget.assignedFloors.length > 0
                    ? ` • ${drawerModalTarget.assignedFloors.join(', ')}`
                    : ''}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setDrawerModalTarget(null)} style={{ padding: 4 }}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>
                Opening Cash Balance (Rs.)
              </Text>
              <TextInput
                style={{
                  borderWidth: 1.5,
                  borderColor: '#CBD5E1',
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  fontSize: 18,
                  fontWeight: '900',
                  color: '#0F172A',
                  backgroundColor: '#FFFFFF',
                }}
                keyboardType="numeric"
                value={drawerFloatDraft}
                onChangeText={setDrawerFloatDraft}
                placeholder="e.g. 5000"
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {['0', '2000', '5000', '10000', '20000'].map((amt) => (
                  <TouchableOpacity
                    key={amt}
                    onPress={() => setDrawerFloatDraft(amt)}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: 7,
                      backgroundColor: drawerFloatDraft === amt ? '#FEF3C7' : '#F1F5F9',
                      borderWidth: 1,
                      borderColor: drawerFloatDraft === amt ? '#D97706' : '#CBD5E1',
                    }}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: drawerFloatDraft === amt ? '#92400E' : '#475569' }}>
                      Rs. {parseInt(amt, 10).toLocaleString()}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            <View style={{ gap: 5 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>Note (Optional)</Text>
              <TextInput
                style={{
                  borderWidth: 1,
                  borderColor: '#CBD5E1',
                  borderRadius: 9,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  fontSize: 13,
                  color: '#0F172A',
                }}
                value={drawerNotesDraft}
                onChangeText={setDrawerNotesDraft}
                placeholder="e.g. Rooftop counter cash..."
              />
            </View>

            <View style={styles.receiptActions}>
              <TouchableOpacity
                style={styles.receiptCloseBtn}
                onPress={() => setDrawerModalTarget(null)}
              >
                <Text style={styles.receiptCloseBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.receiptPrintBtn, { backgroundColor: '#15803D' }]}
                onPress={handleSaveCashierDrawerModal}
              >
                <Text style={styles.receiptPrintBtnText}>Save Balance</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ADMIN: OPEN ADDITIONAL CASHIER COUNTER PICKER MODAL */}
      <Modal
        visible={openCounterPickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setOpenCounterPickerVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.receiptPaper, { maxWidth: 450, width: '92%', padding: 20, gap: 12 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F172A' }}>
                  Open Cashier Counter • نیا کیشیئر کاؤنٹر کھولیں
                </Text>
                <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                  Select cashier and assign their independent opening cash float for Shift {activeShift?.id}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setOpenCounterPickerVisible(false)} style={{ padding: 4 }}>
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Select Active Cashier *</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
                {eligibleCashierStaff.map((st) => {
                  const selected = pickerCashierId === st.id;
                  const alreadyHas = activeShift ? hasCashierOpenedDrawerInShift(activeShift, st.id, st.name, st.username) : false;
                  const fls = getStaffAssignedFloors(st);
                  return (
                    <TouchableOpacity
                      key={st.id}
                      onPress={() => setPickerCashierId(st.id)}
                      style={{
                        paddingHorizontal: 11,
                        paddingVertical: 7,
                        borderRadius: 9,
                        borderWidth: 1.5,
                        borderColor: selected ? '#52171B' : '#CBD5E1',
                        backgroundColor: selected ? '#FDF2F4' : '#F8FAFC',
                      }}
                    >
                      <Text style={{ fontSize: 12.5, fontWeight: '800', color: selected ? '#52171B' : '#0F172A' }}>
                        {st.name}{alreadyHas ? ' (Update)' : ''}
                      </Text>
                      <Text style={{ fontSize: 10, color: '#64748B' }}>
                        {fls.length > 0 ? fls.join(', ') : 'All Floors'}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Opening Balance (Rs.)</Text>
              <TextInput
                style={{
                  borderWidth: 1.5,
                  borderColor: '#CBD5E1',
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  fontSize: 18,
                  fontWeight: '900',
                  color: '#0F172A',
                  backgroundColor: '#FFFFFF',
                }}
                keyboardType="numeric"
                value={pickerOpeningFloat}
                onChangeText={setPickerOpeningFloat}
                placeholder="5000"
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {['0', '2000', '5000', '10000', '20000'].map((amt) => (
                  <TouchableOpacity
                    key={amt}
                    onPress={() => setPickerOpeningFloat(amt)}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: 7,
                      backgroundColor: pickerOpeningFloat === amt ? '#FEF3C7' : '#F1F5F9',
                      borderWidth: 1,
                      borderColor: pickerOpeningFloat === amt ? '#D97706' : '#CBD5E1',
                    }}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: pickerOpeningFloat === amt ? '#92400E' : '#475569' }}>
                      Rs. {parseInt(amt, 10).toLocaleString()}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            <TextInput
              style={{
                borderWidth: 1,
                borderColor: '#CBD5E1',
                borderRadius: 9,
                paddingHorizontal: 10,
                paddingVertical: 8,
                fontSize: 13,
                color: '#0F172A',
              }}
              value={pickerNotes}
              onChangeText={setPickerNotes}
              placeholder="Counter note (optional, e.g. Rooftop float)"
              placeholderTextColor="#94A3B8"
            />

            <View style={styles.receiptActions}>
              <TouchableOpacity style={styles.receiptCloseBtn} onPress={() => setOpenCounterPickerVisible(false)}>
                <Text style={styles.receiptCloseBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.receiptPrintBtn, { backgroundColor: '#15803D' }]}
                onPress={handleConfirmAdminOpenCounter}
              >
                <Text style={styles.receiptPrintBtnText}>Open Counter</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* INDEPENDENT PER-CASHIER CLOSE COUNTER MODAL (Blind for Cashier / Full Audit for Admin) */}
      <Modal
        visible={Boolean(closingCashierTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => setClosingCashierTarget(null)}
      >
        <View style={styles.modalOverlay}>
          {closingCashierTarget && (
            <View style={[styles.receiptPaper, { maxWidth: 560, width: '95%', maxHeight: '92%', padding: 20, gap: 10 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16.5, fontWeight: '900', color: '#52171B' }}>
                    Close Counter • {closingCashierTarget.cashierName}
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                    {closingCashierTarget.assignedFloors.length > 0 ? closingCashierTarget.assignedFloors.join(', ') : 'All Floors'} • Opening Float: Rs. {closingCashierTarget.openingFloat.toLocaleString()} • {closingCashierTarget.ordersCount} paid bill(s)
                  </Text>
                </View>
                <TouchableOpacity onPress={() => setClosingCashierTarget(null)} style={{ padding: 4 }}>
                  <Ionicons name="close" size={20} color="#475569" />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 520 }} showsVerticalScrollIndicator contentContainerStyle={{ gap: 12, paddingBottom: 4 }}>
                {!isCashierPrivacy ? (
                  <View
                    style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      gap: 8,
                      backgroundColor: '#F8FAFC',
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                      borderRadius: 10,
                      padding: 10,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 95 }}>
                      <Text style={{ fontSize: 10, color: '#64748B', fontWeight: '700' }}>Opening</Text>
                      <Text style={{ fontSize: 13, fontWeight: '900', color: '#0F172A' }}>Rs. {closingCashierTarget.openingFloat.toLocaleString()}</Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 95 }}>
                      <Text style={{ fontSize: 10, color: '#065F46', fontWeight: '700' }}>Cash Sales</Text>
                      <Text style={{ fontSize: 13, fontWeight: '900', color: '#047857' }}>Rs. {closingCashierTarget.cashSales.toLocaleString()}</Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 105 }}>
                      <Text style={{ fontSize: 10, color: '#831843', fontWeight: '700' }}>Expected Cash</Text>
                      <Text style={{ fontSize: 13, fontWeight: '900', color: '#52171B' }}>Rs. {closingCashierTarget.expectedCash.toLocaleString()}</Text>
                    </View>
                  </View>
                ) : (
                  <View style={{ backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 9, padding: 10 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#065F46' }}>
                      Blind Handover: Apne draz ke PKR currency notes aur total physical cash count kar ke darj karein. Baqi counters is se mutasir nahi honge.
                    </Text>
                  </View>
                )}

                {/* PKR CURRENCY NOTES COUNT SECTION */}
                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#52171B' }}>
                      Currency Notes Breakdown • کرنسی نوٹوں کی گنتی
                    </Text>
                    <TouchableOpacity onPress={() => setShowClosingCashierDenoms((p) => !p)}>
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#52171B' }}>
                        {showClosingCashierDenoms ? 'Hide Notes ▲' : 'Count by Notes ▼'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  {showClosingCashierDenoms && (
                    <DenominationCounterGrid
                      denominations={closingCashierDenoms}
                      onChange={(next) => handleUpdateClosingCashierDenoms(next, closingCashierTarget.cashierId)}
                      compact
                    />
                  )}
                </View>

                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>
                      Physical Cash Counted in Counter (Rs.) *
                    </Text>
                    <TouchableOpacity onPress={() => setShowClosingCashierKeypad((p) => !p)}>
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#52171B' }}>
                        {showClosingCashierKeypad ? 'Hide Keypad' : 'Show Keypad'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <TextInput
                    style={{
                      borderWidth: 1.5,
                      borderColor: '#52171B',
                      borderRadius: 10,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      fontSize: 20,
                      fontWeight: '900',
                      color: '#0F172A',
                      backgroundColor: '#FFFFFF',
                    }}
                    keyboardType="numeric"
                    value={closingCashierCountInput}
                    onChangeText={(t) => {
                      setClosingCashierDraftOwnerId(closingCashierTarget.cashierId);
                      setClosingCashierCountInput(t.replace(/[^0-9]/g, ''));
                    }}
                    placeholder="0"
                  />
                  {hasAnyDenominationCount(closingCashierDenoms) &&
                    (() => {
                      const notesSum = Math.round(calculateDenominationTotal(closingCashierDenoms));
                      const manualNum = Math.round(parseFloat(closingCashierCountInput) || 0);
                      return closingCashierCountInput.trim().length > 0 && notesSum !== manualNum ? (
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#B45309' }}>
                          Note: Currency notes total is Rs. {notesSum.toLocaleString()} (manual override entered).
                        </Text>
                      ) : null;
                    })()}
                  {showClosingCashierKeypad && (
                    <TouchNumericKeypad
                      value={closingCashierCountInput}
                      onChangeText={(t) => {
                        setClosingCashierDraftOwnerId(closingCashierTarget.cashierId);
                        setClosingCashierCountInput(t);
                      }}
                      quickAmounts={[1000, 5000, 10000, 20000]}
                      exactAmount={!isCashierPrivacy ? closingCashierTarget.expectedCash : undefined}
                      style={{ marginTop: 4 }}
                    />
                  )}
                </View>

                {!isCashierPrivacy && closingCashierCountInput.trim().length > 0 && (() => {
                  const diff = (parseFloat(closingCashierCountInput) || 0) - closingCashierTarget.expectedCash;
                  return (
                    <View
                      style={{
                        padding: 9,
                        borderRadius: 8,
                        backgroundColor: diff === 0 ? '#ECFDF5' : diff < 0 ? '#FEF2F2' : '#EFF6FF',
                        borderWidth: 1,
                        borderColor: diff === 0 ? '#6EE7B7' : diff < 0 ? '#FCA5A5' : '#93C5FD',
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: '900',
                          color: diff === 0 ? '#047857' : diff < 0 ? '#DC2626' : '#1D4ED8',
                        }}
                      >
                        {diff === 0
                          ? '✓ Exact Match (Rs. 0 Variance)'
                          : diff < 0
                            ? `Shortage: -Rs. ${Math.abs(diff).toLocaleString()}`
                            : `Overage: +Rs. ${diff.toLocaleString()}`}
                      </Text>
                    </View>
                  );
                })()}

                <TextInput
                  style={{
                    borderWidth: 1,
                    borderColor: '#CBD5E1',
                    borderRadius: 9,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    fontSize: 13,
                    color: '#0F172A',
                  }}
                  value={closingCashierNotes}
                  onChangeText={(t) => {
                    setClosingCashierDraftOwnerId(closingCashierTarget.cashierId);
                    setClosingCashierNotes(t);
                  }}
                  placeholder="Handover note (optional, e.g. Handed over to Master)"
                  placeholderTextColor="#94A3B8"
                />
              </ScrollView>

              <View style={styles.receiptActions}>
                <TouchableOpacity style={styles.receiptCloseBtn} onPress={() => setClosingCashierTarget(null)}>
                  <Text style={styles.receiptCloseBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.receiptPrintBtn, { backgroundColor: '#52171B' }]}
                  onPress={handleConfirmCloseCashierDrawer}
                >
                  <Text style={[styles.receiptPrintBtnText, { color: '#F3D179' }]}>Confirm Close Counter</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>

      {/* ======================================================== */}
      {/* FULL DETAILED SHIFT CLOSING REPORT MODAL (A4 + TABS)     */}
      {/* ======================================================== */}
      <Modal
        visible={Boolean(fullReportShift && fullShiftReport)}
        transparent
        animationType="fade"
        onRequestClose={() => setFullReportShift(null)}
      >
        <View style={styles.modalOverlay}>
          {fullShiftReport && (
            <View
              style={{
                width: isMobile ? '96%' : '92%',
                maxWidth: 1020,
                maxHeight: '92%',
                backgroundColor: '#FFFFFF',
                borderRadius: 18,
                overflow: 'hidden',
                borderWidth: 1.5,
                borderColor: '#D5A943',
              }}
            >
              {/* TOP BURGUNDY HEADER */}
              <View
                style={{
                  backgroundColor: '#3A0F12',
                  paddingHorizontal: 18,
                  paddingVertical: 14,
                  flexDirection: isMobile ? 'column' : 'row',
                  alignItems: isMobile ? 'stretch' : 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                  <Image
                    source={{ uri: SULTAN_LOGO_BASE64 }}
                    style={{ width: 44, height: 44 }}
                    resizeMode="contain"
                  />
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <Text style={{ color: '#F3D179', fontSize: 16, fontWeight: '900' }}>
                        FULL SHIFT CLOSING REPORT
                      </Text>
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 2,
                          borderRadius: 999,
                          backgroundColor:
                            fullShiftReport.shift.status === 'open'
                              ? '#065F46'
                              : (fullShiftReport.variance ?? 0) === 0
                                ? '#047857'
                                : (fullShiftReport.variance ?? 0) < 0
                                  ? '#B91C1C'
                                  : '#1D4ED8',
                        }}
                      >
                        <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '900' }}>
                          {fullShiftReport.shift.status === 'open'
                            ? 'LIVE SHIFT'
                            : (fullShiftReport.variance ?? 0) === 0
                              ? 'CLOSED • BALANCED'
                              : (fullShiftReport.variance ?? 0) < 0
                                ? `SHORT (-Rs. ${Math.abs(fullShiftReport.variance || 0).toLocaleString()})`
                                : `OVER (+Rs. ${(fullShiftReport.variance || 0).toLocaleString()})`}
                        </Text>
                      </View>
                    </View>
                    <Text style={{ color: '#E2E8F0', fontSize: 11.5, marginTop: 2 }}>
                      {fullShiftReport.shift.id} ({fullShiftReport.shift.shiftType}) • Opened{' '}
                      {new Date(fullShiftReport.startAt).toLocaleString([], {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {fullShiftReport.shift.closedAt
                        ? ` → Closed ${new Date(fullShiftReport.shift.closedAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`
                        : ' • Currently Active'}
                    </Text>
                  </View>
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <TouchableOpacity
                    onPress={() => void handleDownloadShiftPdf()}
                    disabled={isSavingShiftPdf}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      backgroundColor: '#10B981',
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 9,
                      opacity: isSavingShiftPdf ? 0.65 : 1,
                    }}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="download" size={15} color="#FFFFFF" />
                    <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '900' }}>
                      {isSavingShiftPdf ? 'Saving PDF...' : 'Save PDF'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={handlePrintFullShiftReport}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      backgroundColor: '#D5A943',
                      paddingHorizontal: 11,
                      paddingVertical: 8,
                      borderRadius: 9,
                    }}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="print" size={15} color="#24050A" />
                    <Text style={{ color: '#24050A', fontSize: 12, fontWeight: '900' }}>
                      Print A4
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => {
                      const target = fullShiftReport.shift;
                      setFullReportShift(null);
                      openReport(target.status === 'open' ? 'X-Report' : 'Z-Report', target);
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      backgroundColor: 'rgba(255,255,255,0.12)',
                      borderWidth: 1,
                      borderColor: 'rgba(243,209,121,0.45)',
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 9,
                    }}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="receipt-outline" size={14} color="#F3D179" />
                    <Text style={{ color: '#F3D179', fontSize: 12, fontWeight: '800' }}>Thermal Slip</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => setFullReportShift(null)}
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 9,
                      backgroundColor: 'rgba(255,255,255,0.12)',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name="close" size={20} color="#FFFFFF" />
                  </TouchableOpacity>
                </View>
              </View>

              {/* SECTION TABS */}
              {shiftPdfToast && (
                <View
                  style={{
                    backgroundColor: '#ECFDF5',
                    borderBottomWidth: 1,
                    borderBottomColor: '#A7F3D0',
                    paddingHorizontal: 16,
                    paddingVertical: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <Ionicons name="checkmark-circle" size={16} color="#059669" />
                  <Text style={{ color: '#065F46', fontSize: 12, fontWeight: '800', flex: 1 }}>
                    {shiftPdfToast}
                  </Text>
                </View>
              )}
              <View
                style={{
                  flexDirection: 'row',
                  backgroundColor: '#F8FAFC',
                  borderBottomWidth: 1,
                  borderBottomColor: '#E2E8F0',
                  paddingHorizontal: 12,
                  flexWrap: 'wrap',
                }}
              >
                {(
                  [
                    { key: 'overview', label: 'Overview & Cashiers', icon: 'pie-chart-outline' },
                    { key: 'invoices', label: `Invoices (${fullShiftReport.invoices.length})`, icon: 'receipt-outline' },
                    { key: 'dishes', label: `Items & Drinks (${fullShiftReport.topDishes.length})`, icon: 'restaurant-outline' },
                    { key: 'kitchen', label: `Kitchen & Audit (${fullShiftReport.kitchen.totalKots} KOT)`, icon: 'flame-outline' },
                  ] as const
                ).map((t) => {
                  const active = fullReportTab === t.key;
                  return (
                    <TouchableOpacity
                      key={t.key}
                      onPress={() => setFullReportTab(t.key)}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 14,
                        paddingVertical: 11,
                        borderBottomWidth: 2.5,
                        borderBottomColor: active ? '#52171B' : 'transparent',
                      }}
                    >
                      <Ionicons name={t.icon} size={15} color={active ? '#52171B' : '#64748B'} />
                      <Text
                        style={{
                          fontSize: 12.5,
                          fontWeight: active ? '900' : '700',
                          color: active ? '#52171B' : '#64748B',
                        }}
                      >
                        {t.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* SCROLLABLE REPORT BODY */}
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 14 }}>
                {/* TAB 1: OVERVIEW, CASHIERS, FLOORS, EXPENSES */}
                {fullReportTab === 'overview' && (
                  <>
                    {/* 8 KPI CARDS */}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                      {[
                        {
                          label: 'Net Revenue',
                          val: `Rs. ${Math.round(fullShiftReport.netRevenue).toLocaleString()}`,
                          sub: `${fullShiftReport.invoices.length} paid invoices`,
                          bg: '#FDF2F4',
                          border: '#FBCFE8',
                          color: '#52171B',
                        },
                        {
                          label: 'Cash Sales',
                          val: `Rs. ${Math.round(fullShiftReport.cashSales).toLocaleString()}`,
                          sub: 'Cash collected',
                          bg: '#ECFDF5',
                          border: '#A7F3D0',
                          color: '#047857',
                        },
                        {
                          label: 'Card & Online',
                          val: `Rs. ${Math.round(fullShiftReport.cardSales + fullShiftReport.onlineSales).toLocaleString()}`,
                          sub: `Card ${Math.round(fullShiftReport.cardSales).toLocaleString()} • Online ${Math.round(fullShiftReport.onlineSales).toLocaleString()}${fullShiftReport.referenceSales > 0 ? ` • Ref ${Math.round(fullShiftReport.referenceSales).toLocaleString()}` : ''}`,
                          bg: '#EFF6FF',
                          border: '#BFDBFE',
                          color: '#1D4ED8',
                        },
                        {
                          label: 'PRA Tax (Card)',
                          val: `Rs. ${Math.round(fullShiftReport.praTaxTotal || 0).toLocaleString()}`,
                          sub: `${fullShiftReport.praTaxBillsCount || 0} card bill(s) taxed`,
                          bg: '#EEF2FF',
                          border: '#C7D2FE',
                          color: '#3730A3',
                        },
                        {
                          label: 'Service Charge (Dine-In)',
                          val: `Rs. ${Math.round(fullShiftReport.totalServiceCharge || 0).toLocaleString()}`,
                          sub: `${fullShiftReport.serviceChargeBillsCount || 0} dine-in bill(s)`,
                          bg: '#F0FDFA',
                          border: '#99F6E4',
                          color: '#0F766E',
                        },
                        {
                          label: 'Discounts / Returns',
                          val: `Rs. ${Math.round(fullShiftReport.totalDiscounts).toLocaleString()}`,
                          sub: `${fullShiftReport.returnsCount} returns (Rs. ${Math.round(fullShiftReport.returnsTotal).toLocaleString()})`,
                          bg: '#FFFBEB',
                          border: '#FDE68A',
                          color: '#B45309',
                        },
                        {
                          label: 'Total Opening Float',
                          val: `Rs. ${Math.round(fullShiftReport.totalOpeningFloat).toLocaleString()}`,
                          sub: `${fullShiftReport.cashierReport.rows.length || 1} cashier drawer(s)`,
                          bg: '#F8FAFC',
                          border: '#CBD5E1',
                          color: '#0F172A',
                        },
                        {
                          label: 'Cash Expenses',
                          val: `-Rs. ${Math.round(fullShiftReport.cashPayouts).toLocaleString()}`,
                          sub: `${fullShiftReport.cashExpenses.length} cash payout(s)`,
                          bg: '#FEF2F2',
                          border: '#FECACA',
                          color: '#DC2626',
                        },
                        {
                          label: 'Expected Cash',
                          val: `Rs. ${Math.round(fullShiftReport.expectedCash).toLocaleString()}`,
                          sub: 'Float + Cash - Expenses',
                          bg: '#F5F3FF',
                          border: '#DDD6FE',
                          color: '#5B21B6',
                        },
                        {
                          label: 'Counted / Variance',
                          val:
                            fullShiftReport.countedCash !== undefined
                              ? `Rs. ${Math.round(fullShiftReport.countedCash).toLocaleString()}`
                              : 'Shift Still Live',
                          sub:
                            fullShiftReport.variance !== undefined
                              ? fullShiftReport.variance === 0
                                ? 'Balanced (Rs. 0)'
                                : fullShiftReport.variance > 0
                                  ? `Over +Rs. ${Math.round(fullShiftReport.variance).toLocaleString()}`
                                  : `Short -Rs. ${Math.abs(Math.round(fullShiftReport.variance)).toLocaleString()}`
                              : 'Not closed yet',
                          bg:
                            fullShiftReport.variance === undefined
                              ? '#F8FAFC'
                              : fullShiftReport.variance === 0
                                ? '#ECFDF5'
                                : fullShiftReport.variance < 0
                                  ? '#FEF2F2'
                                  : '#EFF6FF',
                          border: '#CBD5E1',
                          color:
                            fullShiftReport.variance === undefined
                              ? '#475569'
                              : fullShiftReport.variance === 0
                                ? '#047857'
                                : fullShiftReport.variance < 0
                                  ? '#DC2626'
                                  : '#1D4ED8',
                        },
                      ].map((k) => (
                        <View
                          key={k.label}
                          style={{
                            flexGrow: 1,
                            minWidth: isMobile ? '46%' : 210,
                            backgroundColor: k.bg,
                            borderWidth: 1,
                            borderColor: k.border,
                            borderRadius: 12,
                            padding: 11,
                          }}
                        >
                          <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#64748B', textTransform: 'uppercase' }}>
                            {k.label}
                          </Text>
                          <Text style={{ fontSize: 16, fontWeight: '900', color: k.color, marginTop: 3 }}>
                            {k.val}
                          </Text>
                          <Text style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>{k.sub}</Text>
                        </View>
                      ))}
                    </View>

                    {/* CASHIER TIP CASH DEDUCTIONS */}
                    {Array.isArray(fullShiftReport.cashierTips) && fullShiftReport.cashierTips.length > 0 && (
                      <View
                        style={{
                          borderWidth: 1,
                          borderColor: '#FDE68A',
                          borderRadius: 12,
                          padding: 13,
                          backgroundColor: '#FFFBEB',
                          gap: 8,
                        }}
                      >
                        <Text style={{ fontSize: 14, fontWeight: '900', color: '#92400E' }}>
                          Cashier Tip Cash ({fullShiftReport.cashierTips.length} Entries • -Rs. {(fullShiftReport.cashTipsTotal || 0).toLocaleString()} Deducted)
                        </Text>
                        {fullShiftReport.cashierTips.map((tip) => (
                          <View
                            key={tip.id}
                            style={{
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              paddingVertical: 6,
                              borderBottomWidth: 1,
                              borderBottomColor: '#FEF3C7',
                            }}
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F172A' }}>
                                {tip.cashierName || 'Cashier'}{tip.invoiceRef ? ` • ${tip.invoiceRef}` : ''}
                              </Text>
                              <Text style={{ fontSize: 11, color: '#64748B' }}>
                                {new Date(tip.createdAt).toLocaleString('en-PK', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                                {tip.note ? ` • ${tip.note}` : ''}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 13, fontWeight: '900', color: '#B45309' }}>
                              -Rs. {Math.round(Number(tip.amount || 0)).toLocaleString()}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}

                    {/* CASHIER-WISE BREAKDOWN */}
                    <View
                      style={{
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        borderRadius: 12,
                        padding: 13,
                        backgroundColor: '#FFFFFF',
                        gap: 8,
                      }}
                    >
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#52171B' }}>
                        Cashier-Wise Performance ({fullShiftReport.cashierReport.rows.length})
                      </Text>
                      {fullShiftReport.cashierReport.rows.length === 0 ? (
                        <Text style={{ fontSize: 12, color: '#64748B' }}>No cashier activity in this shift.</Text>
                      ) : (
                        fullShiftReport.cashierReport.rows.map((r) => (
                          <View
                            key={r.cashierKey}
                            style={{
                              borderWidth: 1,
                              borderColor: '#E2E8F0',
                              borderRadius: 10,
                              padding: 10,
                              backgroundColor: '#F8FAFC',
                              gap: 6,
                            }}
                          >
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A' }}>
                                  {r.cashierName}
                                </Text>
                                <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#92400E' }}>
                                    {r.assignedFloors.length > 0 ? r.assignedFloors.join(', ') : 'All Floors'}
                                  </Text>
                                </View>
                              </View>
                              <Text style={{ fontSize: 12, fontWeight: '800', color: '#475569' }}>
                                {r.ordersCount} invoice(s) • Total Rs. {Math.round(r.totalSales).toLocaleString()}
                              </Text>
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                              <Text style={{ fontSize: 11.5, color: '#334155' }}>
                                Opening: <Text style={{ fontWeight: '800' }}>Rs. {Math.round(r.openingFloat).toLocaleString()}</Text>
                              </Text>
                              <Text style={{ fontSize: 11.5, color: '#047857' }}>
                                Cash: <Text style={{ fontWeight: '800' }}>Rs. {Math.round(r.cashSales).toLocaleString()}</Text>
                              </Text>
                              <Text style={{ fontSize: 11.5, color: '#1D4ED8' }}>
                                Card: <Text style={{ fontWeight: '800' }}>Rs. {Math.round(r.cardSales || 0).toLocaleString()}</Text>
                              </Text>
                              <Text style={{ fontSize: 11.5, color: '#6D28D9' }}>
                                Online: <Text style={{ fontWeight: '800' }}>Rs. {Math.round(r.onlineSales || 0).toLocaleString()}</Text>
                              </Text>
                              <Text style={{ fontSize: 11.5, color: '#52171B' }}>
                                Expected Cash: <Text style={{ fontWeight: '900' }}>Rs. {Math.round(r.expectedCash).toLocaleString()}</Text>
                              </Text>
                              {typeof r.actualCountedCash === 'number' && (
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: '900',
                                    color:
                                      (r.cashVariance || 0) === 0
                                        ? '#047857'
                                        : (r.cashVariance || 0) < 0
                                          ? '#DC2626'
                                          : '#1D4ED8',
                                  }}
                                >
                                  Counted: Rs. {Math.round(r.actualCountedCash).toLocaleString()} (
                                  {(r.cashVariance || 0) === 0
                                    ? 'EXACT MATCH'
                                    : `${(r.cashVariance || 0) > 0 ? '+' : ''}Rs. ${Math.round(r.cashVariance || 0).toLocaleString()}`}
                                  )
                                </Text>
                              )}
                            </View>
                            {hasAnyDenominationCount(r.denominations) && (
                              <DenominationBreakdownPills
                                denominations={r.denominations}
                                theme="light"
                                compact
                                title="Submitted Currency Notes"
                              />
                            )}
                          </View>
                        ))
                      )}
                    </View>

                    {/* FLOOR / CHANNEL BREAKDOWN */}
                    <View
                      style={{
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        borderRadius: 12,
                        padding: 13,
                        backgroundColor: '#FFFFFF',
                        gap: 8,
                      }}
                    >
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#52171B' }}>
                        Floor & Channel Revenue Breakdown
                      </Text>
                      {fullShiftReport.floorBreakdown.length === 0 ? (
                        <Text style={{ fontSize: 12, color: '#64748B' }}>No sales recorded in this shift.</Text>
                      ) : (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                          {fullShiftReport.floorBreakdown.map((fl) => (
                            <View
                              key={fl.label}
                              style={{
                                minWidth: 165,
                                flexGrow: 1,
                                borderWidth: 1,
                                borderColor: '#E2E8F0',
                                borderRadius: 10,
                                padding: 10,
                                backgroundColor: '#F8FAFC',
                              }}
                            >
                              <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>{fl.label}</Text>
                              <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F172A', marginTop: 2 }}>
                                Rs. {Math.round(fl.revenue).toLocaleString()}
                              </Text>
                              <Text style={{ fontSize: 11, color: '#64748B', marginTop: 1 }}>
                                {fl.ordersCount} invoice(s)
                              </Text>
                            </View>
                          ))}
                        </View>
                      )}
                    </View>

                    {/* CASH EXPENSES */}
                    {fullShiftReport.cashExpenses.length > 0 && (
                      <View
                        style={{
                          borderWidth: 1,
                          borderColor: '#FECACA',
                          borderRadius: 12,
                          padding: 13,
                          backgroundColor: '#FEF2F2',
                          gap: 6,
                        }}
                      >
                        <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#991B1B' }}>
                          Cash Expenses & Drawer Payouts ({fullShiftReport.cashExpenses.length} • Rs.{' '}
                          {Math.round(fullShiftReport.cashPayouts).toLocaleString()})
                        </Text>
                        {fullShiftReport.cashExpenses.map((ex) => (
                          <View
                            key={ex.id}
                            style={{
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              backgroundColor: '#FFFFFF',
                              borderRadius: 8,
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                              borderWidth: 1,
                              borderColor: '#FECACA',
                            }}
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A' }}>
                                {ex.category} {ex.note ? `• ${ex.note}` : ''}
                              </Text>
                              <Text style={{ fontSize: 10.5, color: '#64748B' }}>
                                {new Date(ex.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                {ex.paidBy ? ` • By ${ex.paidBy}` : ''}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 13, fontWeight: '900', color: '#DC2626' }}>
                              -Rs. {Math.round(ex.amount).toLocaleString()}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}
                  </>
                )}

                {/* TAB 2: COMPLETE INVOICES LEDGER */}
                {fullReportTab === 'invoices' && (
                  <View style={{ gap: 10 }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                        borderWidth: 1,
                        borderColor: '#CBD5E1',
                        borderRadius: 10,
                        paddingHorizontal: 12,
                        backgroundColor: '#F8FAFC',
                      }}
                    >
                      <Ionicons name="search" size={16} color="#64748B" />
                      <TextInput
                        style={{ flex: 1, paddingVertical: 9, fontSize: 13, color: '#0F172A' }}
                        value={fullReportSearch}
                        onChangeText={setFullReportSearch}
                        placeholder="Search by invoice #, table, cashier, or dish..."
                        placeholderTextColor="#94A3B8"
                      />
                      {fullReportSearch.length > 0 && (
                        <TouchableOpacity onPress={() => setFullReportSearch('')}>
                          <Ionicons name="close-circle" size={16} color="#94A3B8" />
                        </TouchableOpacity>
                      )}
                    </View>

                    {filteredFullReportInvoices.length === 0 ? (
                      <Text style={{ textAlign: 'center', color: '#64748B', paddingVertical: 24 }}>
                        No paid invoices found in this shift.
                      </Text>
                    ) : (
                      filteredFullReportInvoices.map((inv) => {
                        const payText =
                          Array.isArray(inv.payments) && inv.payments.length > 0
                            ? inv.payments
                                .map((p) => `${String(p.type || 'cash').toUpperCase()} Rs.${Math.round(p.amount).toLocaleString()}`)
                                .join(' + ')
                            : 'CASH';
                        const itemsLine = (inv.items || [])
                          .map((it) => `${it.qty}x ${it.name}`)
                          .join(', ');
                        return (
                          <View
                            key={inv.id}
                            style={{
                              borderWidth: 1,
                              borderColor: '#E2E8F0',
                              borderRadius: 10,
                              padding: 11,
                              backgroundColor: '#FFFFFF',
                              gap: 4,
                            }}
                          >
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Text style={{ fontSize: 13, fontWeight: '900', color: '#52171B' }}>
                                  #{inv.dailyInvoiceNumber || inv.id}
                                </Text>
                                <View style={{ backgroundColor: '#F1F5F9', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#334155' }}>
                                    {inv.tableName || inv.orderType || 'POS'}
                                  </Text>
                                </View>
                                <Text style={{ fontSize: 11, color: '#64748B' }}>
                                  {new Date(inv.timeSettled || inv.timePlaced).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </Text>
                              </View>
                              <Text style={{ fontSize: 14, fontWeight: '900', color: '#047857' }}>
                                Rs. {Math.round(inv.total).toLocaleString()}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 11.5, color: '#334155' }} numberOfLines={2}>
                              {itemsLine || '—'}
                            </Text>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                              <Text style={{ fontSize: 11, color: '#64748B' }}>
                                Cashier: <Text style={{ fontWeight: '700', color: '#334155' }}>{inv.cashier || inv.server || '-'}</Text>
                              </Text>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#1D4ED8' }}>
                                {payText}
                                {Number(inv.discount || 0) > 0
                                  ? ` • Disc: Rs.${Math.round(inv.discount).toLocaleString()}`
                                  : ''}
                              </Text>
                            </View>
                          </View>
                        );
                      })
                    )}
                  </View>
                )}

                {/* TAB 3: MOST ORDERED ITEMS & FLOOR-WISE WATER / SOFT DRINKS */}
                {fullReportTab === 'dishes' && (
                  <View style={{ gap: 10 }}>
                    <ItemSalesAndDrinksPanel
                      invoices={fullShiftReport.invoices}
                      tables={tables}
                      floors={floors}
                      scopeLabel={`Shift ${fullShiftReport.shift.id}`}
                      canViewRevenue={!isCashierPrivacy}
                      compact
                      isMobile={isMobile}
                    />
                  </View>
                )}

                {/* TAB 4: KITCHEN OPERATIONS & CANCEL AUDIT */}
                {fullReportTab === 'kitchen' && (
                  <View style={{ gap: 12 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                      {[
                        {
                          label: 'Total KOTs Sent',
                          val: `${fullShiftReport.kitchen.totalKots}`,
                          sub: `Main: ${fullShiftReport.kitchen.mainKots} • Juice: ${fullShiftReport.kitchen.juiceKots} • Add-On: ${fullShiftReport.kitchen.addOnKots}`,
                        },
                        {
                          label: 'Items Prepared',
                          val: `${fullShiftReport.kitchen.totalItemsPrepared}`,
                          sub: `Main: ${fullShiftReport.kitchen.mainItemsPrepared} • Juice: ${fullShiftReport.kitchen.juiceItemsPrepared}`,
                        },
                        {
                          label: 'Avg Prep & BOM Cost',
                          val: `${fullShiftReport.kitchen.avgPrepMins} min`,
                          sub: `Food Cost: Rs. ${fullShiftReport.kitchen.theoreticalFoodCost.toLocaleString()}`,
                        },
                        {
                          label: 'Kitchen Cash / Damage',
                          val: `Rs. ${fullShiftReport.kitchen.kitchenCashSpent.toLocaleString()}`,
                          sub: `Damage Loss: Rs. ${fullShiftReport.kitchen.totalDamageLoss.toLocaleString()} • Manual Adj: ${fullShiftReport.kitchen.manualUsageCount}`,
                        },
                      ].map((k) => (
                        <View
                          key={k.label}
                          style={{
                            flexGrow: 1,
                            minWidth: 200,
                            borderWidth: 1,
                            borderColor: '#E2E8F0',
                            borderRadius: 11,
                            padding: 11,
                            backgroundColor: '#F8FAFC',
                          }}
                        >
                          <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#64748B', textTransform: 'uppercase' }}>
                            {k.label}
                          </Text>
                          <Text style={{ fontSize: 16, fontWeight: '900', color: '#52171B', marginTop: 3 }}>
                            {k.val}
                          </Text>
                          <Text style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>{k.sub}</Text>
                        </View>
                      ))}
                    </View>

                    {/* Open Dedicated Kitchen Reports Shortcut */}
                    {isAdminUser && (
                      <TouchableOpacity
                        onPress={() => {
                          setFullReportShift(null);
                          router.push('/admin/kitchen-reports' as any);
                        }}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          backgroundColor: '#FFFBEB',
                          borderWidth: 1,
                          borderColor: '#F59E0B',
                          borderRadius: 11,
                          paddingHorizontal: 14,
                          paddingVertical: 11,
                        }}
                        activeOpacity={0.85}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <Ionicons name="analytics" size={18} color="#B45309" />
                          <Text style={{ fontSize: 13, fontWeight: '900', color: '#92400E' }}>
                            Open Full Dedicated Kitchen Reports Section
                          </Text>
                        </View>
                        <Ionicons name="arrow-forward" size={16} color="#B45309" />
                      </TouchableOpacity>
                    )}

                    {/* Cancelled Orders / Unpaid Releases Audit */}
                    <View
                      style={{
                        borderWidth: 1,
                        borderColor: '#FECACA',
                        borderRadius: 12,
                        padding: 12,
                        backgroundColor: '#FFFFFF',
                        gap: 8,
                      }}
                    >
                      <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#991B1B' }}>
                        Cancelled Orders / Unpaid Table Releases ({fullShiftReport.kitchen.cancelledLogs.length} • Rs.{' '}
                        {fullShiftReport.kitchen.cancelledAmount.toLocaleString()})
                      </Text>
                      {fullShiftReport.kitchen.cancelledLogs.length === 0 ? (
                        <Text style={{ fontSize: 12, color: '#059669', fontWeight: '700' }}>
                          Zero unpaid cancellations in this shift.
                        </Text>
                      ) : (
                        fullShiftReport.kitchen.cancelledLogs.map((c) => (
                          <View
                            key={c.id}
                            style={{
                              borderWidth: 1,
                              borderColor: '#FEE2E2',
                              backgroundColor: '#FEF2F2',
                              borderRadius: 9,
                              padding: 9,
                              gap: 3,
                            }}
                          >
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                              <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#991B1B' }}>
                                {c.tableName || c.ticketId} • By {c.cancelledBy}
                              </Text>
                              <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#DC2626' }}>
                                Rs. {Math.round(c.totalAmount).toLocaleString()}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 11, color: '#7F1D1D' }}>
                              {new Date(c.cancelledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              {c.reason ? ` • Reason: ${c.reason}` : ''} • {c.totalQty} item(s)
                            </Text>
                          </View>
                        ))
                      )}
                    </View>
                  </View>
                )}
              </ScrollView>
            </View>
          )}
        </View>
      </Modal>

      {/* ======================================================== */}
      {/* PENDING BILLS BLOCKER MODAL (SHIFT CLOSE / NEW DAY)      */}
      {/* ======================================================== */}
      <Modal
        visible={Boolean(pendingBlockerModal)}
        transparent
        animationType="fade"
        onRequestClose={() => setPendingBlockerModal(null)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(15, 23, 42, 0.62)',
            justifyContent: 'center',
            alignItems: 'center',
            padding: 16,
          }}
        >
          {pendingBlockerModal && (
            <View
              style={{
                width: '100%',
                maxWidth: 560,
                maxHeight: '85%',
                backgroundColor: '#FFFFFF',
                borderRadius: 18,
                overflow: 'hidden',
                borderWidth: 1.5,
                borderColor: '#FCA5A5',
              }}
            >
              {/* Header */}
              <View
                style={{
                  backgroundColor: '#991B1B',
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                  <View
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      backgroundColor: 'rgba(255,255,255,0.16)',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name="lock-closed" size={20} color="#FDE68A" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 15, fontWeight: '900', color: '#FFFFFF' }}>
                      {pendingBlockerModal.title}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#FECACA', marginTop: 2 }}>
                      {pendingBlockerModal.items.length} pending bill(s) • Total Rs. {pendingBlockerModal.totalAmount.toLocaleString()}
                    </Text>
                  </View>
                </View>
                <TouchableOpacity onPress={() => setPendingBlockerModal(null)} style={{ padding: 4 }}>
                  <Ionicons name="close" size={22} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              {/* Subtitle */}
              <View style={{ backgroundColor: '#FEF2F2', paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#FECACA' }}>
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#7F1D1D', lineHeight: 18 }}>
                  {pendingBlockerModal.subtitle}
                </Text>
              </View>

              {/* Scrollable List of Pending Bills */}
              <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ padding: 14, gap: 9 }}>
                {pendingBlockerModal.items.map((pb) => (
                  <View
                    key={pb.id}
                    style={{
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                      borderRadius: 11,
                      padding: 11,
                      backgroundColor: '#F8FAFC',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <View style={{ flex: 1, gap: 3 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A' }}>{pb.label}</Text>
                        <View
                          style={{
                            backgroundColor: pb.kind === 'billed_table' ? '#FEF3C7' : '#FEE2E2',
                            paddingHorizontal: 6,
                            paddingVertical: 2,
                            borderRadius: 5,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 9.5,
                              fontWeight: '900',
                              color: pb.kind === 'billed_table' ? '#92400E' : '#B91C1C',
                            }}
                          >
                            {pb.statusLabel}
                          </Text>
                        </View>
                      </View>
                      <Text style={{ fontSize: 11.5, color: '#475569' }}>
                        {pb.floor} • Ref: {pb.invoiceRef} • Server: {pb.server}
                      </Text>
                      {pb.itemsSummary ? (
                        <Text style={{ fontSize: 11, color: '#64748B' }} numberOfLines={1}>
                          {pb.itemsSummary}
                        </Text>
                      ) : null}
                    </View>
                    <View style={{ alignItems: 'flex-end', gap: 6 }}>
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#B91C1C' }}>
                        Rs. {pb.amount.toLocaleString()}
                      </Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <TouchableOpacity
                          onPress={() => setStaffKhataParkTarget(pb)}
                          style={{
                            backgroundColor: '#FFF7ED',
                            borderWidth: 1,
                            borderColor: '#EA580C',
                            paddingHorizontal: 8,
                            paddingVertical: 5,
                            borderRadius: 7,
                          }}
                          activeOpacity={0.85}
                        >
                          <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#9A3412' }}>Staff Khata</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => {
                            setPendingBlockerModal(null);
                            router.push(
                              (pb.tableId
                                ? `${posBaseRoute}?tableId=${encodeURIComponent(pb.tableId)}`
                                : posBaseRoute) as any
                            );
                          }}
                          style={{
                            backgroundColor: '#52171B',
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 7,
                          }}
                          activeOpacity={0.85}
                        >
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#F3D179' }}>Open in POS</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                ))}
              </ScrollView>

              {/* Footer Actions */}
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'flex-end',
                  gap: 10,
                  padding: 14,
                  borderTopWidth: 1,
                  borderColor: '#E2E8F0',
                  backgroundColor: '#FFFFFF',
                }}
              >
                <TouchableOpacity
                  onPress={() => {
                    setPendingBlockerModal(null);
                    router.push(`${invoicesBaseRoute}?tab=pending` as any);
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderRadius: 10,
                    backgroundColor: '#FFFBEB',
                    borderWidth: 1,
                    borderColor: '#F59E0B',
                  }}
                >
                  <Ionicons name="receipt-outline" size={15} color="#B45309" />
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#B45309' }}>View in Invoices</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setPendingBlockerModal(null)}
                  style={{
                    paddingHorizontal: 18,
                    paddingVertical: 10,
                    borderRadius: 10,
                    backgroundColor: '#0F172A',
                  }}
                >
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#FFFFFF' }}>OK, Got It</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>

      <StaffKhataParkModal
        visible={Boolean(staffKhataParkTarget)}
        pendingBill={staffKhataParkTarget}
        onClose={() => setStaffKhataParkTarget(null)}
        onParked={() => {
          const parkedId = staffKhataParkTarget?.id;
          if (parkedId && pendingBlockerModal) {
            const remaining = pendingBlockerModal.items.filter((x) => x.id !== parkedId);
            if (remaining.length === 0) {
              setPendingBlockerModal(null);
            } else {
              setPendingBlockerModal({
                ...pendingBlockerModal,
                items: remaining,
                totalAmount: getPendingBillsTotal(remaining),
              });
            }
          }
          setStaffKhataParkTarget(null);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  keypadToggleChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  keypadToggleChipActive: {
    backgroundColor: '#FEF3C7',
    borderColor: '#FDE68A',
  },
  keypadToggleChipText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748B',
  },
  keypadToggleChipTextActive: {
    color: '#92400E',
  },
  privacyToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  privacyToggleBtnActive: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  privacyToggleText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#059669',
  },
  cashierPrivacyNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    marginTop: 8,
  },
  cashierPrivacyNoticeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: '#065F46',
    lineHeight: 17,
  },
  container: {
    flex: 1,
    backgroundColor: '#F8F9FA',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  headerMobile: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 10,
    paddingHorizontal: 14,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  posBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#D5A943',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  posBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#24050A',
  },
  tabsRow: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    gap: 16,
  },
  tabBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 12,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabBtnActive: {
    borderBottomColor: '#52171B',
  },
  tabBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  tabBtnTextActive: {
    color: '#52171B',
    fontWeight: '800',
  },
  livePulseDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#10B981',
  },
  contentScroll: {
    flex: 1,
  },
  contentContainer: {
    padding: 16,
    maxWidth: 900,
    width: '100%',
    alignSelf: 'center',
  },

  /* EASY START CARD */
  easyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
    gap: 14,
  },
  cardHeaderBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#52171B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  cardSubtitle: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
    marginBottom: -4,
  },
  quickTypeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  quickTypeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    backgroundColor: '#F8FAFC',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  quickTypeBtnActive: {
    backgroundColor: '#52171B',
    borderColor: '#52171B',
  },
  quickTypeBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  quickTypeBtnTextActive: {
    color: '#FFFFFF',
  },
  staffChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  staffChipActive: {
    backgroundColor: '#52171B',
    borderColor: '#52171B',
  },
  staffChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  staffChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  floatInputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 14,
  },
  floatCurrencyPrefix: {
    fontSize: 18,
    fontWeight: '800',
    color: '#52171B',
    marginRight: 6,
  },
  floatTextInput: {
    flex: 1,
    fontSize: 22,
    fontWeight: '800',
    color: '#0F172A',
    paddingVertical: 10,
  },
  quickAmountRow: {
    flexDirection: 'row',
    gap: 8,
  },
  quickAmtBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    backgroundColor: 'rgba(213, 169, 67, 0.12)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(213, 169, 67, 0.35)',
  },
  quickAmtBtnActive: {
    backgroundColor: '#D5A943',
    borderColor: '#D5A943',
  },
  quickAmtBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#52171B',
  },
  quickAmtBtnTextActive: {
    color: '#24050A',
  },
  bigStartBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#059669',
    paddingVertical: 14,
    borderRadius: 10,
    marginTop: 6,
  },
  bigStartBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.5,
  },

  /* ACTIVE HERO CARD */
  heroShiftCard: {
    backgroundColor: '#24050A',
    borderRadius: 14,
    padding: 18,
    borderWidth: 1,
    borderColor: 'rgba(213, 169, 67, 0.35)',
    gap: 12,
  },
  heroShiftTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  heroShiftBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(16, 185, 129, 0.2)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  heroPulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#10B981',
  },
  heroShiftBadgeText: {
    color: '#34D399',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  heroShiftTiming: {
    color: '#F3D179',
    fontSize: 12,
  },
  heroShiftMainRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 12,
  },
  heroLabel: {
    color: '#F3D179',
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  heroExpectedAmount: {
    color: '#FFFFFF',
    fontSize: 32,
    fontWeight: '900',
    marginTop: 2,
  },
  heroFormulaText: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontSize: 11,
    marginTop: 4,
  },
  heroReportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(213, 169, 67, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(213, 169, 67, 0.4)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  heroReportBtnText: {
    color: '#F3D179',
    fontSize: 12,
    fontWeight: '700',
  },

  /* METRICS GRID */
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  metricTile: {
    flex: 1,
    minWidth: 140,
    backgroundColor: '#FFFFFF',
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'flex-start',
  },
  metricIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  metricValue: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0F172A',
  },
  metricLabel: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
    fontWeight: '600',
  },

  /* EASY CLOSE CARD */
  easyCloseCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 12,
  },
  closeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  closeTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  closeSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  countInputRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
  },
  countInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 14,
  },
  countTextInput: {
    flex: 1,
    fontSize: 24,
    fontWeight: '900',
    color: '#0F172A',
    paddingVertical: 10,
  },
  matchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#52171B',
    paddingHorizontal: 12,
    paddingVertical: 14,
    borderRadius: 10,
  },
  matchBtnText: {
    color: '#F3D179',
    fontSize: 12,
    fontWeight: '700',
  },
  diffBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  diffBalanced: {
    backgroundColor: '#ECFDF5',
    borderColor: '#A7F3D0',
  },
  diffShort: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  diffOver: {
    backgroundColor: '#EFF6FF',
    borderColor: '#BFDBFE',
  },
  diffText: {
    fontSize: 13,
    fontWeight: '700',
  },
  denomToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
  },
  denomToggleText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#52171B',
  },
  denomBox: {
    backgroundColor: '#F8FAFC',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  denomGridSmall: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  denomItemSmall: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    width: '48%',
  },
  miniBadge: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
  },
  miniBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  denomStepperRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  denomStepperBtn: {
    width: 28,
    height: 32,
    borderRadius: 6,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniDenomInput: {
    flex: 1,
    minWidth: 40,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 4,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  denomCalcSum: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0F172A',
    textAlign: 'right',
  },
  notesInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 12,
    color: '#0F172A',
  },
  bigCloseBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#52171B',
    paddingVertical: 14,
    borderRadius: 10,
  },
  bigCloseBtnDisabled: {
    backgroundColor: '#94A3B8',
  },
  bigCloseBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.5,
  },

  /* HISTORY TAB */
  historySearchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  historySearchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    padding: 30,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  emptyCardText: {
    color: '#94A3B8',
    fontSize: 13,
  },
  historyItemCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  historyItemTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  historyShiftId: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
  },
  historyStatusPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  statusOpen: {
    backgroundColor: '#ECFDF5',
  },
  statusBalanced: {
    backgroundColor: '#ECFDF5',
  },
  statusShort: {
    backgroundColor: '#FEF2F2',
  },
  statusOver: {
    backgroundColor: '#EFF6FF',
  },
  historyStatusText: {
    fontSize: 10,
    fontWeight: '800',
  },
  historyMeta: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  viewSlipBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(82, 23, 27, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(82, 23, 27, 0.2)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  viewSlipBtnText: {
    color: '#52171B',
    fontSize: 11,
    fontWeight: '800',
  },
  historyFinRow: {
    flexDirection: 'row',
    backgroundColor: '#F8FAFC',
    padding: 8,
    borderRadius: 8,
  },
  historyFinItem: {
    flex: 1,
  },
  finSmallLabel: {
    fontSize: 10,
    color: '#64748B',
  },
  finSmallVal: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0F172A',
    marginTop: 1,
  },

  /* RECEIPT MODAL */
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  receiptPaper: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 20,
    gap: 8,
  },
  receiptHeader: {
    alignItems: 'center',
    gap: 2,
  },
  receiptBrand: {
    fontSize: 16,
    fontWeight: '900',
    color: '#52171B',
    letterSpacing: 1,
  },
  receiptTagline: {
    fontSize: 11,
    color: '#64748B',
  },
  receiptReportType: {
    fontSize: 13,
    fontWeight: '800',
    color: '#D5A943',
    backgroundColor: '#24050A',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 4,
    marginTop: 6,
  },
  receiptDashed: {
    height: 1,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderStyle: 'dashed',
    marginVertical: 4,
  },
  receiptRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  receiptLabel: {
    fontSize: 12,
    color: '#475569',
  },
  receiptVal: {
    fontSize: 12,
    fontWeight: '600',
    color: '#0F172A',
  },
  receiptActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  receiptCloseBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
  },
  receiptCloseBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  receiptPrintBtn: {
    flex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#52171B',
  },
  receiptPrintBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#FFFFFF',
  },
});
