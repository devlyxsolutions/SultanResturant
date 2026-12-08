import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Image,
  Modal,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
  ViewStyle,
} from 'react-native';
import { formatInvoiceKotDisplay, formatStaffWithExactRole, printInvoiceReceipt } from '../components/Invoice';
import { getTableFloor } from '../constants/floors';
import { SULTAN_LOGO_BASE64 } from '../constants/logoBase64';
import PaginationControl from '../components/PaginationControl';
import PermissionDeniedScreen from '../components/PermissionDeniedScreen';
import RoyalDropdown from '../components/RoyalDropdown';
import SultanLogo from '../components/SultanLogo';
import { CancellationPasswordModal, useCancellationGate } from '../components/CancellationPasswordModal';
import { recordSystemLog } from '../services/auditLogService';
import { isCancellationPasswordRequired, verifyCancellationPassword } from '../utils/cancellationGuard';
import { findClosedShiftForInvoice } from '../utils/billingGuards';
import { usePagination } from '../hooks/usePagination';
import { broadcastImmediately } from '../services/syncService';
import { useAuthStore } from '../store/authStore';
import { Invoice, OrderItem, Payment, ReferenceHead, useRestaurantStore } from '../store/restaurantStore';
import { useRoleStore, useRolePermissions } from '../store/roleStore';
import { useSettingsStore } from '../store/settingsStore';
import { useShiftStore } from '../store/shiftStore';
import { findActiveStaffMember } from '../utils/orderTakerScope';
import {
  collectPendingBills,
  getPendingBillsTotal,
  PendingBillItem,
} from '../utils/pendingBillsHelper';
import {
  buildCashierIdentityKeys,
  buildInvoicesLedgerPrintHtml,
  doesInvoiceBelongToCashier,
  doesInvoiceBelongToShift,
  downloadHtmlAsPdf,
  getEffectiveBusinessDayStart,
  getOperationalDayDescriptor,
  isDedicatedCashierStaff,
  printHtmlDocument,
} from '../utils/shiftReportHelpers';
import { matchesDateAndTimeBounds } from '../utils/invoiceFilterHelpers';

interface InvoicesScreenProps {
  userRole: 'admin' | 'manager';
  targetRoleOverride?: string;
  backRoute?: string;
}

export default function InvoicesScreen({ userRole, targetRoleOverride, backRoute = '/admin/dashboard' }: InvoicesScreenProps) {
  const router = useRouter();
  const routeParams = useLocalSearchParams<{ tab?: string }>();
  const { width } = useWindowDimensions();
  const isMobile = width < 1060;
  const isSmallMobile = width < 480;

  const user = useAuthStore((s) => s.user);
  const isActualAdmin = user?.role === 'admin' || userRole === 'admin';
  const effectiveRoleTarget = isActualAdmin ? undefined : (targetRoleOverride || (userRole === 'manager' ? 'manager' : undefined));
  const { can, canViewRevenue, canVoidInvoice, canProcessReturns, canExportReports, roleName } = useRolePermissions(effectiveRoleTarget);

  const kpiCardResponsiveStyle = useMemo<ViewStyle>(() => {
    if (width < 380) {
      return { width: '100%', minWidth: '100%' };
    }
    if (width < 768) {
      return { width: '47%', minWidth: 140 };
    }
    if (width < 1024) {
      return { width: '48%', minWidth: 180 };
    }
    return { flex: 1, minWidth: 200 };
  }, [width]);

  const metaColResponsiveStyle = useMemo<ViewStyle>(() => {
    if (isSmallMobile) {
      return { width: '100%' };
    }
    if (isMobile) {
      return { width: '47%' };
    }
    return { minWidth: 140 };
  }, [isSmallMobile, isMobile]);

  const systemSettings = useSettingsStore((state) => state.settings);
  const allRoles = useRoleStore((state) => state.roles) || [];
  const rawInvoices = useRestaurantStore((state) => state.invoices);
  const operationalDayStartAt = useRestaurantStore((state) => state.operationalDayStartAt) || 0;
  const staff = useRestaurantStore((state) => state.staff) || [];
  const activeStaffRecord = useMemo(() => findActiveStaffMember(user, staff), [user, staff]);
  const isDedicatedCashier = useMemo(
    () => !isActualAdmin && isDedicatedCashierStaff(activeStaffRecord, user, allRoles),
    [isActualAdmin, activeStaffRecord, user, allRoles]
  );
  const myCashierKeys = useMemo(
    () => buildCashierIdentityKeys(user, activeStaffRecord),
    [user, activeStaffRecord]
  );
  const allUnscopedInvoices = useMemo(() => rawInvoices || [], [rawInvoices]);
  const invoices = useMemo(() => {
    if (!isDedicatedCashier) return allUnscopedInvoices;
    return allUnscopedInvoices.filter((inv) => doesInvoiceBelongToCashier(inv, myCashierKeys));
  }, [isDedicatedCashier, allUnscopedInvoices, myCashierKeys]);
  const tables = useRestaurantStore((state) => state.tables) || [];
  const pendingTakeaways = useRestaurantStore((state) => state.pendingTakeaways) || [];
  const tickets = useRestaurantStore((state) => state.tickets) || [];
  const menuItems = useRestaurantStore((state) => state.menuItems) || [];
  const voidInvoice = useRestaurantStore((state) => state.voidInvoice);
  const updateInvoice = useRestaurantStore((state) => state.updateInvoice);
  const rawReferenceHeads = useRestaurantStore((state) => state.referenceHeads);
  const referenceHeads = useMemo(() => rawReferenceHeads || [], [rawReferenceHeads]);
  const addReferenceHead = useRestaurantStore((state) => state.addReferenceHead);
  const updateReferenceHead = useRestaurantStore((state) => state.updateReferenceHead);
  const deleteReferenceHead = useRestaurantStore((state) => state.deleteReferenceHead);
  const markReferenceInvoicePaid = useRestaurantStore((state) => state.markReferenceInvoicePaid);
  const markReferenceInvoicePending = useRestaurantStore((state) => state.markReferenceInvoicePending);
  const shifts = useShiftStore((state) => state.shifts) || [];
  const activeShiftId = useShiftStore((state) => state.activeShiftId);

  // Filter States
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | 'yesterday' | 'week' | 'month' | 'custom'>('all');
  const [customFromDate, setCustomFromDate] = useState('');
  const [customFromTime, setCustomFromTime] = useState('');
  const [customToDate, setCustomToDate] = useState('');
  const [customToTime, setCustomToTime] = useState('');
  const [selectedShiftId, setSelectedShiftId] = useState<string>('');
  const [floorFilter, setFloorFilter] = useState<string>('all');
  const [orderTypeFilter, setOrderTypeFilter] = useState<'all' | 'dine-in' | 'takeaway' | 'delivery'>('all');
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'cash' | 'card' | 'online' | 'staff_khata' | 'reference'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'reference' | 'settled' | 'voided' | 'refunded'>(
    routeParams?.tab === 'pending' ? 'pending' : routeParams?.tab === 'reference' ? 'reference' : 'all'
  );
  // Reference Heads Management & Settlement Modal State
  const [selectedRefHeadFilter, setSelectedRefHeadFilter] = useState<string>('all');
  const [refSubStatusFilter, setRefSubStatusFilter] = useState<'all' | 'pending' | 'paid'>('all');
  const [refHeadModalVisible, setRefHeadModalVisible] = useState(false);
  const [editingRefHead, setEditingRefHead] = useState<ReferenceHead | null>(null);
  const [refHeadNameInput, setRefHeadNameInput] = useState('');
  const [refHeadRoleInput, setRefHeadRoleInput] = useState('Owner');
  const [refHeadPhoneInput, setRefHeadPhoneInput] = useState('');
  const [refHeadNotesInput, setRefHeadNotesInput] = useState('');
  const [refHeadActiveInput, setRefHeadActiveInput] = useState(true);
  const [markPaidInvoice, setMarkPaidInvoice] = useState<Invoice | null>(null);
  const [markPaidMethod, setMarkPaidMethod] = useState<'cash' | 'card' | 'online' | 'adjustment'>('cash');
  const [markPaidNote, setMarkPaidNote] = useState('');
  const [selectedPendingBill, setSelectedPendingBill] = useState<PendingBillItem | null>(null);
  const [pendingPanelExpanded, setPendingPanelExpanded] = useState(true);
  const [selectedCashiers, setSelectedCashiers] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'amount_high' | 'amount_low'>('newest');
  const [isSavingPdf, setIsSavingPdf] = useState(false);
  const [actionToast, setActionToast] = useState<string | null>(null);

  useEffect(() => {
    if (routeParams?.tab === 'pending') {
      setStatusFilter('pending');
      setPendingPanelExpanded(true);
    } else if (routeParams?.tab === 'reference') {
      setStatusFilter('reference');
    }
  }, [routeParams?.tab]);

  // Reference Accounts & Ledger Summary (all non-voided Reference invoices across all time)
  const isInvoiceReference = (inv?: Invoice | null) =>
    Boolean(
      inv &&
      (inv.referenceHeadId ||
        inv.referenceHeadName ||
        (Array.isArray(inv.payments) && inv.payments.some((p) => p?.type === 'reference')))
    );

  const referenceSummary = useMemo(() => {
    const validRefInvoices = invoices.filter(
      (inv) => inv && inv.status !== 'voided' && inv.status !== 'refunded' && isInvoiceReference(inv)
    );
    let totalAmount = 0;
    let pendingAmount = 0;
    let paidAmount = 0;
    let pendingCount = 0;
    let paidCount = 0;

    const headStatsMap = new Map<
      string,
      {
        id: string;
        name: string;
        roleOrRelation?: string;
        phone?: string;
        notes?: string;
        isActive: boolean;
        headObj?: ReferenceHead;
        totalCount: number;
        totalAmount: number;
        pendingCount: number;
        pendingAmount: number;
        paidCount: number;
        paidAmount: number;
      }
    >();

    for (const h of referenceHeads) {
      if (!h || !h.id) continue;
      headStatsMap.set(h.id, {
        id: h.id,
        name: h.name,
        roleOrRelation: h.roleOrRelation,
        phone: h.phone,
        notes: h.notes,
        isActive: h.isActive !== false,
        headObj: h,
        totalCount: 0,
        totalAmount: 0,
        pendingCount: 0,
        pendingAmount: 0,
        paidCount: 0,
        paidAmount: 0,
      });
    }

    for (const inv of validRefInvoices) {
      const amt = Number(inv.total || 0);
      const isPaid = inv.referencePaymentStatus === 'paid';
      totalAmount += amt;
      if (isPaid) {
        paidAmount += amt;
        paidCount += 1;
      } else {
        pendingAmount += amt;
        pendingCount += 1;
      }
      const key = inv.referenceHeadId || `name:${(inv.referenceHeadName || 'Reference').trim().toLowerCase()}`;
      let entry = headStatsMap.get(key);
      if (!entry) {
        entry = {
          id: key,
          name: inv.referenceHeadName || 'Reference Account',
          isActive: true,
          totalCount: 0,
          totalAmount: 0,
          pendingCount: 0,
          pendingAmount: 0,
          paidCount: 0,
          paidAmount: 0,
        };
        headStatsMap.set(key, entry);
      }
      entry.totalCount += 1;
      entry.totalAmount += amt;
      if (isPaid) {
        entry.paidCount += 1;
        entry.paidAmount += amt;
      } else {
        entry.pendingCount += 1;
        entry.pendingAmount += amt;
      }
    }

    const heads = Array.from(headStatsMap.values()).sort(
      (a, b) => b.pendingAmount - a.pendingAmount || b.totalAmount - a.totalAmount || a.name.localeCompare(b.name)
    );

    return {
      totalCount: validRefInvoices.length,
      totalAmount,
      pendingCount,
      pendingAmount,
      paidCount,
      paidAmount,
      heads,
    };
  }, [invoices, referenceHeads]);

  const handleOpenAddRefHead = () => {
    setEditingRefHead(null);
    setRefHeadNameInput('');
    setRefHeadRoleInput('Owner');
    setRefHeadPhoneInput('');
    setRefHeadNotesInput('');
    setRefHeadActiveInput(true);
    setRefHeadModalVisible(true);
  };

  const handleOpenEditRefHead = (head: ReferenceHead) => {
    setEditingRefHead(head);
    setRefHeadNameInput(head.name || '');
    setRefHeadRoleInput(head.roleOrRelation || 'Owner');
    setRefHeadPhoneInput(head.phone || '');
    setRefHeadNotesInput(head.notes || '');
    setRefHeadActiveInput(head.isActive !== false);
    setRefHeadModalVisible(true);
  };

  const handleSaveRefHead = () => {
    const cleanName = refHeadNameInput.trim();
    if (!cleanName) {
      if (Platform.OS === 'web') window.alert('Please enter a Reference Head name (e.g. Malik Sahib, Owner Family).');
      else Alert.alert('Required', 'Please enter a Reference Head name.');
      return;
    }
    if (editingRefHead) {
      updateReferenceHead(editingRefHead.id, {
        name: cleanName,
        roleOrRelation: refHeadRoleInput.trim() || undefined,
        phone: refHeadPhoneInput.trim() || undefined,
        notes: refHeadNotesInput.trim() || undefined,
        isActive: refHeadActiveInput,
      });
      showToast(`✅ Reference Head "${cleanName}" updated!`);
    } else {
      addReferenceHead({
        name: cleanName,
        roleOrRelation: refHeadRoleInput.trim() || undefined,
        phone: refHeadPhoneInput.trim() || undefined,
        notes: refHeadNotesInput.trim() || undefined,
        isActive: refHeadActiveInput,
        createdBy: user?.name || 'Master Admin',
      });
      showToast(`✅ Reference Head "${cleanName}" added!`);
    }
    broadcastImmediately();
    setRefHeadModalVisible(false);
  };

  const handleDeleteRefHead = (head: ReferenceHead) => {
    const confirmMsg = `Delete Reference Head "${head.name}"?\n\nPast invoices linked to this head will remain safe in the ledger, and this head will no longer appear for new POS bills.`;
    const executeDelete = () => {
      deleteReferenceHead(head.id);
      if (selectedRefHeadFilter === head.id) setSelectedRefHeadFilter('all');
      broadcastImmediately();
      showToast(`🗑️ Reference Head "${head.name}" removed.`);
    };
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) executeDelete();
    } else {
      Alert.alert('Delete Reference Head', confirmMsg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: executeDelete },
      ]);
    }
  };

  const handleOpenMarkRefPaid = (inv: Invoice) => {
    setMarkPaidInvoice(inv);
    setMarkPaidMethod('cash');
    setMarkPaidNote('');
  };

  const handleConfirmMarkRefPaid = () => {
    if (!markPaidInvoice) return;
    const actorName = user?.name || 'Master Admin';
    const updated = markReferenceInvoicePaid(markPaidInvoice.id, {
      paidMethod: markPaidMethod,
      paidNote: markPaidNote.trim() || undefined,
      paidBy: actorName,
    });
    if (updated) {
      try {
        recordSystemLog({
          actorOverride: {
            id: user?.id || 'admin',
            name: actorName,
            role: user?.role || 'Admin',
          },
          page: '/admin/invoices',
          module: 'INVOICES_BILLING',
          action: 'MARK_REFERENCE_INVOICE_PAID',
          actionType: 'UPDATE',
          severity: 'info',
          entityType: 'Invoice',
          entityId: updated.id,
          entityName: `${updated.dailyInvoiceNumber || updated.id} (${updated.referenceHeadName || 'Reference'})`,
          amount: Number(updated.total || 0),
          summary: `Marked Reference Invoice #${updated.dailyInvoiceNumber || updated.id} (${updated.referenceHeadName || 'Reference'}) as PAID via ${markPaidMethod.toUpperCase()} — Rs. ${Math.round(updated.total || 0).toLocaleString()}`,
          details: {
            invoiceId: updated.id,
            referenceHeadId: updated.referenceHeadId,
            referenceHeadName: updated.referenceHeadName,
            paidMethod: markPaidMethod,
            paidNote: markPaidNote.trim() || undefined,
          },
        });
      } catch { }
      if (selectedInvoice && selectedInvoice.id === updated.id) {
        setSelectedInvoice(updated);
      }
      broadcastImmediately();
      showToast(`✅ Reference Invoice #${updated.dailyInvoiceNumber || updated.id} marked PAID!`);
    }
    setMarkPaidInvoice(null);
  };

  const handleRevertRefPending = (inv: Invoice) => {
    const actorName = user?.name || 'Master Admin';
    const confirmMsg = `Mark Reference Invoice #${inv.dailyInvoiceNumber || inv.id} (${inv.referenceHeadName || 'Reference'}) back as PENDING?`;
    const exec = () => {
      const updated = markReferenceInvoicePending(inv.id, actorName);
      if (updated) {
        if (selectedInvoice && selectedInvoice.id === updated.id) {
          setSelectedInvoice(updated);
        }
        broadcastImmediately();
        showToast(`⏳ Reference Invoice #${updated.dailyInvoiceNumber || updated.id} set back to PENDING.`);
      }
    };
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) exec();
    } else {
      Alert.alert('Revert to Pending', confirmMsg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Set Pending', onPress: exec },
      ]);
    }
  };

  const posBaseRoute = userRole === 'admin' ? '/admin/pos' : '/manager/pos';

  // Live Pending Bills (Billed tables, Running tables, Unsettled Takeaways, Unpaid Invoices)
  const allPendingBills = useMemo(
    () => collectPendingBills({ tables, pendingTakeaways, tickets, invoices: allUnscopedInvoices }),
    [tables, pendingTakeaways, tickets, allUnscopedInvoices]
  );
  const pendingBillsTotal = useMemo(() => getPendingBillsTotal(allPendingBills), [allPendingBills]);

  const filteredPendingBills = useMemo(() => {
    let list = [...allPendingBills];
    if (floorFilter !== 'all') {
      list = list.filter((pb) => pb.floor.toLowerCase() === floorFilter.toLowerCase());
    }
    if (orderTypeFilter !== 'all') {
      list = list.filter((pb) => pb.orderType === orderTypeFilter);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (pb) =>
          pb.label.toLowerCase().includes(q) ||
          pb.invoiceRef.toLowerCase().includes(q) ||
          pb.floor.toLowerCase().includes(q) ||
          pb.server.toLowerCase().includes(q) ||
          (pb.customerName || '').toLowerCase().includes(q) ||
          (pb.customerPhone || '').includes(q) ||
          pb.itemsSummary.toLowerCase().includes(q)
      );
    }
    return list;
  }, [allPendingBills, floorFilter, orderTypeFilter, searchQuery]);

  const showToast = (msg: string) => {
    setActionToast(msg);
    setTimeout(() => setActionToast((prev) => (prev === msg ? null : prev)), 4500);
  };

  // Admin Edit Invoice Modal State
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null);
  const [editItems, setEditItems] = useState<OrderItem[]>([]);
  const [editDiscount, setEditDiscount] = useState('0');
  const [editTax, setEditTax] = useState('0');
  const [editServiceCharge, setEditServiceCharge] = useState('0');
  const [editExtraCharge, setEditExtraCharge] = useState('0');
  const [editExtraReason, setEditExtraReason] = useState('');
  const [editPayMode, setEditPayMode] = useState<'cash' | 'card' | 'online' | 'staff_khata' | 'reference'>('cash');
  const [editOrderType, setEditOrderType] = useState<'dine-in' | 'takeaway' | 'delivery'>('dine-in');
  const [editTableName, setEditTableName] = useState('');
  const [editCashier, setEditCashier] = useState('');
  const [editServer, setEditServer] = useState('');
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editCustomerPhone, setEditCustomerPhone] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editMenuSearch, setEditMenuSearch] = useState('');

  const normalizeCashierName = (raw?: string): string => {
    if (!raw) return '';
    return String(raw)
      .replace(/\s*\((cashier|admin|manager|floor manager|order taker|waiter|pos|staff)\)\s*$/i, '')
      .trim();
  };

  const getInvoiceCashierKey = (inv: Invoice): string => {
    const clean = normalizeCashierName(inv.cashier || inv.server || '');
    return clean.toLowerCase();
  };

  const toggleCashierFilter = (key: string) => {
    setSelectedCashiers((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  // Selected Invoice for Details Modal
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [detailsTab, setDetailsTab] = useState<'breakdown' | 'thermal'>('breakdown');

  // Void Reason Modal
  const [voidModalVisible, setVoidModalVisible] = useState(false);
  const [invoiceToVoid, setInvoiceToVoid] = useState<Invoice | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [customVoidReason, setCustomVoidReason] = useState('');
  const [voidPinInput, setVoidPinInput] = useState('');
  const [voidPinError, setVoidPinError] = useState('');
  const {
    promptConfig: cancelPromptConfig,
    isPromptOpen: isCancelAuthOpen,
    requestAuthorization: requestCancellationAuth,
    closePrompt: closeCancelPrompt,
    handleVerified: handleCancelAuthVerified,
  } = useCancellationGate();

  // Date Boundaries (Midnight Cross-Over Safe: stays inside open shift after 12 AM, resets to Rs. 0 once shift closes!)
  const activeOpenShift = useMemo(
    () => shifts.find((s) => s && s.id === activeShiftId && s.status === 'open') || shifts.find((s) => s && s.status === 'open') || null,
    [shifts, activeShiftId]
  );

  const operationalDayInfo = useMemo(
    () =>
      getOperationalDayDescriptor({
        activeShift: activeOpenShift,
        shifts,
        operationalDayStartAt,
      }),
    [activeOpenShift, shifts, operationalDayStartAt]
  );

  const dateRanges = useMemo(() => {
    const now = new Date();

    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const effectiveToday = operationalDayInfo.startAt;
    const startOfYesterday = operationalDayInfo.yesterdayStart;
    const endOfYesterday = operationalDayInfo.yesterdayEnd;
    const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;
    const startOfMonth = startOfToday - 29 * 24 * 60 * 60 * 1000;

    return {
      today: effectiveToday,
      yesterdayStart: startOfYesterday,
      yesterdayEnd: endOfYesterday,
      week: startOfWeek,
      month: startOfMonth,
    };
  }, [operationalDayInfo]);

  // Floor lookup map (tableId / tableName -> Floor name)
  const floorLookup = useMemo(() => {
    const byId = new Map<string, string>();
    const byName = new Map<string, string>();
    const floorSet = new Set<string>();
    (tables || []).forEach((t) => {
      if (!t) return;
      const fl = getTableFloor(t);
      if (fl) floorSet.add(fl);
      if (t.id) byId.set(t.id, fl);
      if (t.name) byName.set(t.name.trim().toLowerCase(), fl);
    });
    return { byId, byName, floors: Array.from(floorSet).sort() };
  }, [tables]);

  const getInvoiceFloor = (inv: Invoice): string => {
    if (inv.orderType === 'takeaway') return 'Takeaway';
    if (inv.orderType === 'delivery') return 'Delivery';
    const fl =
      (inv.tableId ? floorLookup.byId.get(inv.tableId) : undefined) ||
      (inv.tableName ? floorLookup.byName.get(inv.tableName.trim().toLowerCase()) : undefined);
    return fl || 'Dine-In';
  };

  // Shift-wise summaries (Admin / Master Shift View)
  const shiftSummaries = useMemo(() => {
    return (shifts || []).slice(0, 20).map((sh) => {
      const startAt = Number(sh.openedAt || 0);
      const endAt = Number(sh.closedAt || Number.MAX_SAFE_INTEGER);
      let paidCount = 0;
      let voidedCount = 0;
      let totalSales = 0;
      let cashSales = 0;
      let digitalSales = 0;
      for (const inv of invoices) {
        if (!inv) continue;
        const ts = Number(inv.timeSettled || inv.timePlaced || 0);
        const matchesShift = inv.shiftId ? inv.shiftId === sh.id : (ts >= startAt && ts <= endAt);
        if (!matchesShift) continue;
        if (inv.status === 'voided') {
          voidedCount += 1;
          continue;
        }
        if (inv.isUnpaidBill || inv.status === 'unpaid') continue;
        paidCount += 1;
        totalSales += Number(inv.total || 0);
        if (Array.isArray(inv.payments) && inv.payments.length > 0) {
          for (const p of inv.payments) {
            if (p.type === 'cash') cashSales += Number(p.amount || 0);
            else digitalSales += Number(p.amount || 0);
          }
        } else {
          cashSales += Number(inv.total || 0);
        }
      }
      return {
        shift: sh,
        isLive: sh.id === activeShiftId && sh.status === 'open',
        paidCount,
        voidedCount,
        totalSales,
        cashSales,
        digitalSales,
      };
    });
  }, [shifts, activeShiftId, invoices]);

  const activeSelectedShift = useMemo(
    () => (selectedShiftId ? shifts.find((s) => s.id === selectedShiftId) || null : null),
    [selectedShiftId, shifts]
  );

  // Base invoices after Shift/Date/Floor/OrderType/Payment/Status filters (used to show live counts per Cashier/User pill)
  const baseFilteredInvoices = useMemo(() => {
    let result = [...invoices];

    // Shift Filter (takes priority over date preset when selected)
    if (activeSelectedShift) {
      const sStart = Number(activeSelectedShift.openedAt || 0);
      const sEnd = Number(activeSelectedShift.closedAt || Number.MAX_SAFE_INTEGER);
      result = result.filter((inv) => {
        if (inv.shiftId) return inv.shiftId === activeSelectedShift.id;
        const t = Number(inv.timeSettled || inv.timePlaced || 0);
        return t >= sStart && t <= sEnd;
      });
    } else if (dateFilter === 'custom' && (customFromDate.trim() || customToDate.trim() || customFromTime.trim() || customToTime.trim())) {
      result = result.filter((inv) => {
        const t = Number(inv.timeSettled || inv.timePlaced || 0);
        return matchesDateAndTimeBounds(t, {
          fromDate: customFromDate,
          fromTime: customFromTime,
          toDate: customToDate,
          toTime: customToTime,
        });
      });
    } else if (dateFilter === 'today') {
      result = result.filter((inv) =>
        activeOpenShift
          ? (inv.shiftId ? inv.shiftId === activeOpenShift.id : doesInvoiceBelongToShift(inv, activeOpenShift) || (inv.status === 'voided' && Number(inv.timeSettled || inv.timePlaced || 0) >= Number(activeOpenShift.openedAt || 0)))
          : (inv.timeSettled || inv.timePlaced) >= dateRanges.today
      );
    } else if (dateFilter === 'yesterday') {
      result = result.filter((inv) => {
        const t = inv.timeSettled || inv.timePlaced;
        return t >= dateRanges.yesterdayStart && t <= dateRanges.yesterdayEnd;
      });
    } else if (dateFilter === 'week') {
      result = result.filter((inv) => (inv.timeSettled || inv.timePlaced) >= dateRanges.week);
    } else if (dateFilter === 'month') {
      result = result.filter((inv) => (inv.timeSettled || inv.timePlaced) >= dateRanges.month);
    }

    // Optional Time-of-Day Filter (combines seamlessly with Today / Shift / Week / All Time!)
    if ((customFromTime.trim() || customToTime.trim()) && dateFilter !== 'custom') {
      result = result.filter((inv) => {
        const t = Number(inv.timeSettled || inv.timePlaced || 0);
        return matchesDateAndTimeBounds(t, {
          fromTime: customFromTime,
          toTime: customToTime,
        });
      });
    }

    // Floor Filter
    if (floorFilter !== 'all') {
      result = result.filter((inv) => {
        const fl =
          (inv.tableId ? floorLookup.byId.get(inv.tableId) : undefined) ||
          (inv.tableName ? floorLookup.byName.get(inv.tableName.trim().toLowerCase()) : undefined) ||
          (inv.orderType === 'takeaway' ? 'Takeaway' : inv.orderType === 'delivery' ? 'Delivery' : 'Dine-In');
        return fl.toLowerCase() === floorFilter.toLowerCase();
      });
    }

    // Order Type Filter
    if (orderTypeFilter !== 'all') {
      result = result.filter((inv) => inv.orderType === orderTypeFilter);
    }

    // Payment Filter
    if (paymentFilter !== 'all') {
      result = result.filter((inv) =>
        inv.payments?.some((p) => p.type?.toLowerCase() === paymentFilter)
      );
    }

    // Status Filter
    if (statusFilter === 'pending') {
      return [];
    } else if (statusFilter === 'reference') {
      result = result.filter((inv) => {
        if (inv.status === 'voided') return false;
        if (!isInvoiceReference(inv)) return false;
        if (selectedRefHeadFilter !== 'all') {
          const headKey = inv.referenceHeadId || `name:${(inv.referenceHeadName || 'Reference').trim().toLowerCase()}`;
          if (headKey !== selectedRefHeadFilter) return false;
        }
        if (refSubStatusFilter === 'pending') {
          return inv.referencePaymentStatus !== 'paid';
        }
        if (refSubStatusFilter === 'paid') {
          return inv.referencePaymentStatus === 'paid';
        }
        return true;
      });
    } else if (statusFilter === 'settled') {
      result = result.filter((inv) => inv.status !== 'voided' && inv.status !== 'refunded' && inv.status !== 'unpaid' && !inv.isUnpaidBill);
    } else if (statusFilter === 'voided') {
      result = result.filter((inv) => inv.status === 'voided');
    } else if (statusFilter === 'refunded') {
      result = result.filter((inv) => inv.status === 'refunded' || inv.returnStatus === 'full' || inv.returnStatus === 'partial');
    }

    return result;
  }, [
    invoices,
    activeSelectedShift,
    dateFilter,
    customFromDate,
    customFromTime,
    customToDate,
    customToTime,
    floorFilter,
    floorLookup,
    orderTypeFilter,
    paymentFilter,
    statusFilter,
    selectedRefHeadFilter,
    refSubStatusFilter,
    dateRanges,
  ]);

  // Multi-select Cashier / User filter chips (always includes Cashiers/Admins/Managers + anyone who billed an invoice)
  const cashierFilterOptions = useMemo(() => {
    const map = new Map<string, { key: string; label: string; roleTag?: string; count: number; total: number }>();

    // 1. Seed billing-capable staff so Cashiers (Sharjeel, Tanveer, cashier 2, Master Admin, etc.) are always 1 tap away
    (staff || []).forEach((s) => {
      if (!s || !s.name || s.hasSystemAccess === false) return;
      const roleStr = String(s.role || '').toLowerCase();
      const customStr = String(s.customRoleId || '').toLowerCase();
      const isBillingRole =
        roleStr.includes('cashier') ||
        roleStr.includes('admin') ||
        roleStr.includes('manager') ||
        customStr.includes('cashier') ||
        customStr.includes('admin') ||
        customStr.includes('manager');
      if (!isBillingRole) return;
      const cleanName = normalizeCashierName(s.name);
      const key = cleanName.toLowerCase();
      if (!key || map.has(key)) return;
      map.set(key, { key, label: cleanName, roleTag: s.role, count: 0, total: 0 });
    });

    // 2. Count bills & sales from baseFilteredInvoices (respecting Period/Type/Payment/Status)
    baseFilteredInvoices.forEach((inv) => {
      const cleanName = normalizeCashierName(inv.cashier || inv.server || '');
      const key = cleanName.toLowerCase();
      if (!key) return;
      const prev = map.get(key) || { key, label: cleanName, count: 0, total: 0 };
      prev.count += 1;
      if (inv.status !== 'voided') prev.total += Number(inv.total || 0);
      map.set(key, prev);
    });

    return Array.from(map.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.label.localeCompare(b.label);
    });
  }, [staff, baseFilteredInvoices]);

  // Filtered & Sorted Invoices
  const filteredInvoices = useMemo(() => {
    let result = [...baseFilteredInvoices];

    // Multi-Select Cashier / User Filter
    if (selectedCashiers.length > 0) {
      const selectedSet = new Set(selectedCashiers);
      result = result.filter((inv) => {
        const cashierKey = getInvoiceCashierKey(inv);
        const serverKey = normalizeCashierName(inv.server || '').toLowerCase();
        return selectedSet.has(cashierKey) || (!inv.cashier && selectedSet.has(serverKey));
      });
    }

    // Search Query (Invoice ID, Table, Server, Cashier, Customer Name/Phone, or Items)
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter((inv) => {
        const displayId = (inv.dailyInvoiceNumber || inv.id || '').toLowerCase();
        const idMatch = inv.id?.toLowerCase().includes(q) || displayId.includes(q);
        const tableMatch = inv.tableName?.toLowerCase().includes(q);
        const serverMatch = inv.server?.toLowerCase().includes(q);
        const cashierMatch = inv.cashier?.toLowerCase().includes(q);
        const customerMatch =
          inv.customer?.name?.toLowerCase().includes(q) ||
          inv.customer?.phone?.includes(q);
        const refMatch =
          inv.staffAccountName?.toLowerCase().includes(q) ||
          inv.referenceHeadName?.toLowerCase().includes(q) ||
          inv.referenceNote?.toLowerCase().includes(q);
        const itemMatch = inv.items?.some((it) => it.name?.toLowerCase().includes(q));

        return idMatch || tableMatch || serverMatch || cashierMatch || customerMatch || refMatch || itemMatch;
      });
    }

    // Sorting
    result.sort((a, b) => {
      const timeA = a.timeSettled || a.timePlaced || 0;
      const timeB = b.timeSettled || b.timePlaced || 0;
      if (sortBy === 'newest') return timeB - timeA;
      if (sortBy === 'oldest') return timeA - timeB;
      if (sortBy === 'amount_high') return (b.total || 0) - (a.total || 0);
      if (sortBy === 'amount_low') return (a.total || 0) - (b.total || 0);
      return 0;
    });

    return result;
  }, [baseFilteredInvoices, selectedCashiers, searchQuery, sortBy]);

  // Pagination for Invoices List
  const invoicePagination = usePagination({
    data: filteredInvoices,
    initialPageSize: 10,
  });

  // Financial KPI Metrics
  const metrics = useMemo(() => {
    const validInvoices = filteredInvoices.filter((inv) => inv.status !== 'voided');
    const voidedInvoices = filteredInvoices.filter((inv) => inv.status === 'voided');

    const totalSales = validInvoices.reduce((sum, inv) => sum + (inv.total || 0), 0);
    const totalTax = validInvoices.reduce((sum, inv) => sum + (inv.tax || 0), 0);
    const totalDiscount = validInvoices.reduce((sum, inv) => sum + (inv.discount || 0), 0);
    const aov = validInvoices.length > 0 ? Math.round(totalSales / validInvoices.length) : 0;

    let cashTotal = 0;
    let digitalTotal = 0;
    let referenceTotal = 0;

    validInvoices.forEach((inv) => {
      if (inv.payments && inv.payments.length > 0) {
        inv.payments.forEach((p) => {
          if (p.type === 'cash') cashTotal += p.amount || 0;
          else if (p.type === 'reference' || p.type === 'staff_khata') referenceTotal += p.amount || 0;
          else digitalTotal += p.amount || 0;
        });
      } else if (inv.referenceHeadId || inv.staffAccountId) {
        referenceTotal += inv.total || 0;
      } else {
        cashTotal += inv.total || 0;
      }
    });

    return {
      count: validInvoices.length,
      voidedCount: voidedInvoices.length,
      totalSales,
      totalTax,
      totalDiscount,
      aov,
      cashTotal,
      digitalTotal,
      referenceTotal,
    };
  }, [filteredInvoices]);

  // Format Date and Time
  const formatDateTime = (timestamp: number) => {
    if (!timestamp) return 'N/A';
    const date = new Date(timestamp);
    return date.toLocaleDateString('en-PK', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  };

  // Void Action Trigger (with Phase 1 #3 Closed-Shift Invoice Lock)
  const handleOpenVoidModal = (invoice: Invoice) => {
    const closedShift = findClosedShiftForInvoice(invoice, shifts);
    if (closedShift && !isActualAdmin) {
      const msg = `🔒 Closed Shift Lock:\n\nInvoice #${invoice.dailyInvoiceNumber || invoice.id} band ho chuki Shift (${closedShift.id}) ka hissa hai.\n\nZ-Report aur closing cash record ki integrity ke liye non-Admin staff isay Void nahi kar sakta. Sirf Master Admin hi unlock kar sakte hain.`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Closed Shift Locked', msg);
      return;
    }
    setInvoiceToVoid(invoice);
    setVoidReason('Wrong order punched');
    setCustomVoidReason('');
    setVoidPinInput('');
    setVoidPinError('');
    setVoidModalVisible(true);
  };

  const handleConfirmVoid = () => {
    if (!invoiceToVoid) return;
    const closedShift = findClosedShiftForInvoice(invoiceToVoid, shifts);
    if (closedShift && !isActualAdmin) {
      setVoidPinError(`Locked: Shift ${closedShift.id} is already closed. Only Master Admin can void.`);
      return;
    }
    if (closedShift && isActualAdmin && Platform.OS === 'web') {
      const okUnlock = window.confirm(
        `🔒 MASTER ADMIN CLOSED-SHIFT OVERRIDE\n\nInvoice #${invoiceToVoid.dailyInvoiceNumber || invoiceToVoid.id} (Rs. ${Math.round(invoiceToVoid.total || 0).toLocaleString()}) CLOSED Shift "${closedShift.id}" ka hai.\n\nIska adjustment aaj ki date (${new Date().toISOString().slice(0, 10)}) ke Security Audit Log mein record hoga. Kya aap waqai unlock kar ke VOID karna chahte hain?`
      );
      if (!okUnlock) return;
    }
    if (isCancellationPasswordRequired(systemSettings)) {
      const check = verifyCancellationPassword(voidPinInput, systemSettings, staff);
      if (!check.ok) {
        setVoidPinError(check.error || 'Incorrect Cancellation Password.');
        try {
          recordSystemLog({
            module: 'ROLES_SECURITY',
            action: 'Invoice Void Password Rejected',
            actionType: 'SECURITY',
            severity: 'warning',
            summary: `Failed Cancellation Password while attempting to void invoice ${invoiceToVoid.dailyInvoiceNumber || invoiceToVoid.id}`,
          });
        } catch {}
        return;
      }
      try {
        recordSystemLog({
          module: 'ROLES_SECURITY',
          action: 'Invoice Void Authorized',
          actionType: 'SECURITY',
          severity: 'info',
          summary: `Verified Cancellation Password to void invoice ${invoiceToVoid.dailyInvoiceNumber || invoiceToVoid.id} (Rs. ${Math.round(invoiceToVoid.total || 0).toLocaleString()})`,
        });
      } catch {}
    } else if (systemSettings.requirePinForVoid) {
      const enteredPin = voidPinInput.trim();
      if (!enteredPin) {
        setVoidPinError('Admin / Manager PIN is required to void an invoice.');
        return;
      }
      const currentStaff = staff.find(
        (s) =>
          (user?.staffId && s.id === user.staffId) ||
          (user?.name && s.name.trim().toLowerCase() === user.name.trim().toLowerCase())
      );
      const adminOrManagerWithPin = staff.filter(
        (s) =>
          (s.role?.toLowerCase() === 'admin' || s.role?.toLowerCase() === 'manager') &&
          Boolean(s.pin?.trim())
      );
      const isValidPin =
        Boolean(currentStaff?.pin && currentStaff.pin.trim() === enteredPin) ||
        adminOrManagerWithPin.some((s) => s.pin!.trim() === enteredPin) ||
        (adminOrManagerWithPin.length === 0 && enteredPin === '1234');
      if (!isValidPin) {
        setVoidPinError('Invalid Admin or Manager PIN.');
        return;
      }
    }
    const finalReason = voidReason === 'Other' ? (customVoidReason || 'Voided by authorized manager') : voidReason;
    const closedShiftOverride = closedShift && isActualAdmin
      ? {
          authorized: true,
          by: user?.name ? `${user.name} (Master Admin)` : 'Master Admin',
          originalShiftId: closedShift.id,
          adjustmentDate: new Date().toISOString().slice(0, 10),
        }
      : undefined;

    if (closedShiftOverride) {
      try {
        recordSystemLog({
          module: 'ROLES_SECURITY',
          action: 'Closed-Shift Invoice Voided (Master Override)',
          actionType: 'SECURITY',
          severity: 'warning',
          summary: `Master Admin (${closedShiftOverride.by}) voided closed-shift invoice ${invoiceToVoid.dailyInvoiceNumber || invoiceToVoid.id} from Shift ${closedShiftOverride.originalShiftId} on ${closedShiftOverride.adjustmentDate}. Reason: ${finalReason}`,
        });
      } catch {}
    }

    voidInvoice(
      invoiceToVoid.id,
      closedShiftOverride ? `[Closed Shift ${closedShiftOverride.originalShiftId} Override • Adj ${closedShiftOverride.adjustmentDate}] ${finalReason}` : finalReason,
      userRole === 'admin' ? 'Admin' : 'Manager',
      closedShiftOverride
    );
    broadcastImmediately();

    setVoidModalVisible(false);
    if (selectedInvoice && selectedInvoice.id === invoiceToVoid.id) {
      setSelectedInvoice({
        ...selectedInvoice,
        status: 'voided',
        voidReason: finalReason,
        voidedAt: Date.now(),
        voidedBy: userRole === 'admin' ? 'Admin' : 'Manager',
      });
    }
    setInvoiceToVoid(null);

    if (Platform.OS === 'web') {
      window.alert(`Invoice ${invoiceToVoid.id} has been marked as VOID.`);
    } else {
      Alert.alert('Invoice Voided', `Invoice ${invoiceToVoid.id} has been marked as VOID.`);
    }
  };

  // Plain Text Thermal Slip Generator (Used for Share, WhatsApp & Mobile Print)
  const generateReceiptText = (inv: Invoice) => {
    const pad = (str: string, length: number) => (str + ' '.repeat(length)).slice(0, length);
    const padRight = (str: string, length: number) => (' '.repeat(length) + str).slice(-length);

    let text = '';
    text += '================================\n';
    text += '       SULTAN RESTAURANT        \n';
    text += '   Luxury Dining & Culinary Art \n';
    text += '     Food Street, Lahore, PK    \n';
    text += '       Phone: 0300-1234567      \n';
    text += '================================\n';
    text += `Invoice #: ${inv.dailyInvoiceNumber || inv.id}\n`;
    text += `Date: ${formatDateTime(inv.timeSettled || inv.timePlaced)}\n`;
    text += `Order Type: ${inv.orderType.toUpperCase()}\n`;
    if (inv.tableName) text += `Table: ${inv.tableName}\n`;

    const rawCreator = inv.orderTakenBy || (inv.server && !inv.server.toLowerCase().includes('pos') ? inv.server : '');
    const rawCashier = inv.cashier || inv.server || 'Cashier';
    const cashierName = formatStaffWithExactRole(rawCashier, 'Cashier');
    const orderCreator = rawCreator ? formatStaffWithExactRole(rawCreator, 'Order Taker') : cashierName;
    const invKotDisplay = formatInvoiceKotDisplay(inv);
    if (invKotDisplay) {
      text += `KOT #: ${invKotDisplay}\n`;
    }
    if (orderCreator === cashierName) {
      text += `Billed By: ${cashierName}\n`;
    } else {
      text += `Order Taken By: ${orderCreator}\n`;
      text += `Billed By: ${cashierName}\n`;
    }

    if (inv.customer) {
      text += `Customer: ${inv.customer.name} (${inv.customer.phone})\n`;
      if (inv.customer.address) text += `Address: ${inv.customer.address}\n`;
    }
    if (inv.status === 'voided') {
      text += '*** STATUS: VOIDED / CANCELLED ***\n';
      if (inv.voidReason) text += `Reason: ${inv.voidReason}\n`;
    }
    text += '--------------------------------\n';
    text += 'Item             Qty  Price   Total\n';
    text += '--------------------------------\n';
    inv.items?.forEach((item) => {
      const name = item.name.length > 16 ? item.name.substring(0, 14) + '..' : item.name;
      const nameStr = pad(name, 17);
      const qtyStr = pad(`${item.qty}x`, 4);
      const rateStr = padRight(`${(item.price || 0).toLocaleString()}`, 6);
      const amtStr = padRight(`${((item.price || 0) * item.qty).toLocaleString()}`, 8);
      text += `${nameStr}${qtyStr}${rateStr}${amtStr}\n`;
    });
    text += '--------------------------------\n';
    text += `${pad('Subtotal:', 20)}${padRight(`Rs. ${(inv.subTotal || 0).toLocaleString()}`, 12)}\n`;
    if ((inv.discount || 0) > 0) {
      text += `${pad('Discount:', 20)}${padRight(`- Rs. ${(inv.discount || 0).toLocaleString()}`, 12)}\n`;
    }
    if ((inv.extraCharge || 0) > 0) {
      const label = inv.extraChargeReason ? `Extra (${inv.extraChargeReason}):` : 'Extra Charge:';
      text += `${pad(label.substring(0, 19), 20)}${padRight(`+ Rs. ${(inv.extraCharge || 0).toLocaleString()}`, 12)}\n`;
    }
    text += `${pad('GST Tax (16%):', 20)}${padRight(`Rs. ${(inv.tax || 0).toLocaleString()}`, 12)}\n`;
    text += '================================\n';
    text += `${pad('NET TOTAL:', 20)}${padRight(`Rs. ${(inv.total || 0).toLocaleString()}`, 12)}\n`;
    text += '================================\n';
    if (inv.payments && inv.payments.length > 0) {
      text += 'Payment Details:\n';
      inv.payments.forEach((p) => {
        text += `  • ${p.type.toUpperCase()}: Rs. ${(p.amount || 0).toLocaleString()}\n`;
      });
    }
    text += '--------------------------------\n';
    text += ' Thank you for dining at Sultan!\n';
    text += '   Please visit us again soon!  \n';
    text += '================================\n';
    return text;
  };

  // Print or Share Receipt
  const handlePrintOrShare = async (inv: Invoice) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      setSelectedInvoice(inv);
      printInvoiceReceipt(inv);
    } else {
      const receiptText = generateReceiptText(inv);
      try {
        await Share.share({
          message: receiptText,
          title: `Invoice #${inv.dailyInvoiceNumber || inv.id} - Sultan Restaurant`,
        });
      } catch {
        Alert.alert('Invoice', receiptText);
      }
    }
  };

  const buildActiveFilterSubtitle = () => {
    const parts: string[] = [];
    if (activeSelectedShift) {
      parts.push(`Shift: ${activeSelectedShift.id} (${activeSelectedShift.shiftType})`);
    } else if (dateFilter === 'custom' && (customFromDate || customToDate)) {
      parts.push(`Dates: ${customFromDate || 'Start'} to ${customToDate || 'Now'}`);
    } else {
      parts.push(`Period: ${dateFilter.toUpperCase()}`);
    }
    if (floorFilter !== 'all') parts.push(`Floor: ${floorFilter}`);
    if (orderTypeFilter !== 'all') parts.push(`Type: ${orderTypeFilter}`);
    if (paymentFilter !== 'all') parts.push(`Payment: ${paymentFilter}`);
    if (statusFilter !== 'all') parts.push(`Status: ${statusFilter}`);
    if (selectedCashiers.length > 0) parts.push(`Cashiers: ${selectedCashiers.join(', ')}`);
    return parts.join(' • ');
  };

  const handleSaveInvoicesPdf = async () => {
    if (filteredInvoices.length === 0) {
      const msg = 'No invoices found matching current filter criteria.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Export Notice', msg);
      return;
    }
    if (isSavingPdf) return;
    setIsSavingPdf(true);
    try {
      const html = buildInvoicesLedgerPrintHtml({
        title: activeSelectedShift
          ? `SULTAN INVOICES — SHIFT ${activeSelectedShift.id}`
          : 'SULTAN RESTAURANT — INVOICES & ORDERS LEDGER',
        subtitle: buildActiveFilterSubtitle(),
        invoices: filteredInvoices,
        totalRevenue: metrics.totalSales,
        cashTotal: metrics.cashTotal,
        digitalTotal: metrics.digitalTotal,
        totalDiscount: metrics.totalDiscount,
        totalTax: metrics.totalTax,
        voidedCount: metrics.voidedCount,
      });
      const slug = activeSelectedShift
        ? activeSelectedShift.id
        : dateFilter === 'custom'
          ? `${customFromDate || 'start'}_to_${customToDate || 'end'}`
          : dateFilter;
      const res = await downloadHtmlAsPdf(
        html,
        `Sultan_Invoices_${slug}_${new Date().toISOString().slice(0, 10)}`
      );
      showToast(res.message);
    } finally {
      setIsSavingPdf(false);
    }
  };

  const handlePrintInvoicesA4 = () => {
    if (filteredInvoices.length === 0) {
      const msg = 'No invoices found matching current filter criteria.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Print Notice', msg);
      return;
    }
    const html = buildInvoicesLedgerPrintHtml({
      title: activeSelectedShift
        ? `SULTAN INVOICES — SHIFT ${activeSelectedShift.id}`
        : 'SULTAN RESTAURANT — INVOICES & ORDERS LEDGER',
      subtitle: buildActiveFilterSubtitle(),
      invoices: filteredInvoices,
      totalRevenue: metrics.totalSales,
      cashTotal: metrics.cashTotal,
      digitalTotal: metrics.digitalTotal,
      totalDiscount: metrics.totalDiscount,
      totalTax: metrics.totalTax,
      voidedCount: metrics.voidedCount,
    });
    const res = printHtmlDocument(html, 'sultan-invoices-ledger-print');
    if (!res.ok) Alert.alert('Print Notice', res.message);
  };

  // Admin Edit Invoice Handlers (with Phase 1 #3 Closed-Shift Invoice Lock)
  const handleOpenEditInvoiceModal = (inv: Invoice) => {
    const closedShift = findClosedShiftForInvoice(inv, shifts);
    if (closedShift && !isActualAdmin) {
      const msg = `🔒 Closed Shift Lock:\n\nInvoice #${inv.dailyInvoiceNumber || inv.id} closed Shift (${closedShift.id}) ka hai. Sirf Master Admin hi isay unlock kar sakta hai.`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Closed Shift Locked', msg);
      return;
    }
    setEditingInvoice(inv);
    setEditItems((inv.items || []).map((it) => ({ ...it })));
    setEditDiscount(String(inv.discount || 0));
    setEditTax(String(inv.tax || 0));
    setEditServiceCharge(String(inv.serviceCharge || 0));
    setEditExtraCharge(String(inv.extraCharge || 0));
    setEditExtraReason(inv.extraChargeReason || '');
    const firstPayType = inv.payments?.[0]?.type;
    setEditPayMode(
      firstPayType === 'card' || firstPayType === 'online' || firstPayType === 'staff_khata' || firstPayType === 'reference'
        ? firstPayType
        : inv.staffAccountId
          ? 'staff_khata'
          : inv.referenceHeadId
            ? 'reference'
            : 'cash'
    );
    setEditOrderType(inv.orderType || 'dine-in');
    setEditTableName(inv.tableName || '');
    setEditCashier(inv.cashier || inv.server || '');
    setEditServer(inv.orderTakenBy || inv.server || '');
    setEditCustomerName(inv.customer?.name || '');
    setEditCustomerPhone(inv.customer?.phone || '');
    setEditNotes(inv.notes || '');
    setEditReason('');
    setEditMenuSearch('');
  };

  const editComputedSubTotal = useMemo(
    () => editItems.reduce((sum, it) => sum + Number(it.price || 0) * Number(it.qty || 1), 0),
    [editItems]
  );

  const editComputedTotal = useMemo(() => {
    const disc = Math.max(0, Number(editDiscount) || 0);
    const tx = Math.max(0, Number(editTax) || 0);
    const svc = Math.max(0, Number(editServiceCharge) || 0);
    const ext = Math.max(0, Number(editExtraCharge) || 0);
    return Math.max(0, Math.round(editComputedSubTotal - disc + tx + svc + ext));
  }, [editComputedSubTotal, editDiscount, editTax, editServiceCharge, editExtraCharge]);

  const editFilteredMenu = useMemo(() => {
    const q = editMenuSearch.trim().toLowerCase();
    if (!q) return [];
    return (menuItems || [])
      .filter((m) => m && m.name && m.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [menuItems, editMenuSearch]);

  const handleSaveEditedInvoice = () => {
    if (!editingInvoice) return;
    if (editItems.length === 0) {
      const msg = 'Invoice must have at least 1 item. Use Void/Cancel if removing the full bill.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Validation', msg);
      return;
    }

    const closedShiftForEdit = findClosedShiftForInvoice(editingInvoice, shifts);
    if (closedShiftForEdit && !isActualAdmin) {
      const msg = `🔒 Closed Shift Lock: Invoice belongs to closed Shift ${closedShiftForEdit.id}. Only Master Admin can modify it.`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Closed Shift Locked', msg);
      return;
    }
    if (closedShiftForEdit && !editReason.trim()) {
      const msg = `This invoice belongs to CLOSED Shift ${closedShiftForEdit.id}. Please enter an explicit Edit Reason for the audit ledger.`;
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Reason Required', msg);
      return;
    }

    const executeSaveEdit = () => {
      const closedShiftOverride = closedShiftForEdit && isActualAdmin
        ? {
            authorized: true,
            by: user?.name ? `${user.name} (Master Admin)` : 'Master Admin',
            originalShiftId: closedShiftForEdit.id,
            adjustmentDate: new Date().toISOString().slice(0, 10),
          }
        : undefined;
      if (closedShiftOverride) {
        try {
          recordSystemLog({
            module: 'ROLES_SECURITY',
            action: 'Closed-Shift Invoice Edited (Master Override)',
            actionType: 'SECURITY',
            severity: 'warning',
            summary: `Master Admin (${closedShiftOverride.by}) edited closed-shift invoice ${editingInvoice.dailyInvoiceNumber || editingInvoice.id} (Shift ${closedShiftOverride.originalShiftId}) on ${closedShiftOverride.adjustmentDate}: Rs. ${Math.round(editingInvoice.total || 0)} -> Rs. ${Math.round(editComputedTotal)}. Reason: ${editReason.trim()}`,
          });
        } catch {}
      }
      const nextPayments: Payment[] = [{ type: editPayMode, amount: editComputedTotal }];
      const nextCustomer =
        editCustomerName.trim() || editCustomerPhone.trim()
          ? {
              ...(editingInvoice.customer || { id: `cust_${Date.now()}`, totalOrders: 1, totalSpent: editComputedTotal }),
              name: editCustomerName.trim() || editingInvoice.customer?.name || 'Guest',
              phone: editCustomerPhone.trim() || editingInvoice.customer?.phone || '',
            }
          : editingInvoice.customer;

      const updated = updateInvoice(
        editingInvoice.id,
        {
          items: editItems,
          discount: Math.max(0, Number(editDiscount) || 0),
          tax: Math.max(0, Number(editTax) || 0),
          serviceCharge: Math.max(0, Number(editServiceCharge) || 0),
          extraCharge: Math.max(0, Number(editExtraCharge) || 0),
          extraChargeReason: editExtraReason.trim(),
          payments: nextPayments,
          orderType: editOrderType,
          tableName: editOrderType === 'dine-in' ? editTableName.trim() || editingInvoice.tableName : undefined,
          cashier: editCashier.trim() || editingInvoice.cashier,
          server: editServer.trim() || editingInvoice.server,
          orderTakenBy: editServer.trim() || editingInvoice.orderTakenBy,
          notes: editNotes.trim(),
          customer: nextCustomer,
          editReason: closedShiftOverride
            ? `[Closed Shift ${closedShiftOverride.originalShiftId} Override • Adj ${closedShiftOverride.adjustmentDate}] ${editReason.trim()}`
            : (editReason.trim() || 'Edited by Admin'),
          closedShiftOverride,
        },
        user?.name ? `${user.name} (Admin)` : 'Master Admin'
      );

      if (updated) {
        broadcastImmediately();
        if (selectedInvoice && selectedInvoice.id === updated.id) {
          setSelectedInvoice(updated);
        }
        setEditingInvoice(null);
        showToast(
          `Invoice #${updated.dailyInvoiceNumber || updated.id} updated (Rs. ${updated.total.toLocaleString()}) & synced!`
        );
      }
    };

    const origQtyByKey = new Map<string, number>();
    (editingInvoice.items || []).forEach((it) => {
      if (!it) return;
      const k = `${String(it.id || it.name).toLowerCase()}::${Number(it.price || 0)}`;
      origQtyByKey.set(k, (origQtyByKey.get(k) || 0) + Number(it.qty || 0));
    });
    const nextQtyByKey = new Map<string, number>();
    (editItems || []).forEach((it) => {
      if (!it) return;
      const k = `${String(it.id || it.name).toLowerCase()}::${Number(it.price || 0)}`;
      nextQtyByKey.set(k, (nextQtyByKey.get(k) || 0) + Number(it.qty || 0));
    });
    let removedOrReducedItem = false;
    origQtyByKey.forEach((origQty, k) => {
      if ((nextQtyByKey.get(k) || 0) < origQty) removedOrReducedItem = true;
    });
    const reducedTotal = editComputedTotal < Number(editingInvoice.total || 0);

    if ((removedOrReducedItem || reducedTotal) && isCancellationPasswordRequired(systemSettings)) {
      requestCancellationAuth(
        {
          title: 'Authorize Invoice Item Cancellation / Reduction',
          actionSummary: `Invoice ${editingInvoice.dailyInvoiceNumber || editingInvoice.id}: Rs. ${Math.round(editingInvoice.total || 0).toLocaleString()} -> Rs. ${Math.round(editComputedTotal).toLocaleString()}`,
          confirmLabel: 'Verify & Save Invoice',
        },
        executeSaveEdit
      );
      return;
    }

    executeSaveEdit();
  };

  // Export Filtered Invoices to CSV
  const handleExportCSV = () => {
    if (filteredInvoices.length === 0) {
      const msg = 'No invoices found matching current filter criteria.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Export Notice', msg);
      return;
    }

    const headers = 'Invoice ID,Date,Status,Order Type,Table,Server,Customer Name,Customer Phone,Items Summary,Subtotal,Discount,Extra Charge,Extra Reason,Tax,Total,Payments\n';
    const rows = filteredInvoices
      .map((inv) => {
        const itemsStr = (inv.items || []).map((it) => `${it.qty}x ${it.name}`).join(' | ');
        const paymentsStr = (inv.payments || []).map((p) => `${p.type}: Rs.${p.amount}`).join('; ');
        const dateStr = formatDateTime(inv.timeSettled || inv.timePlaced);
        return `"${inv.dailyInvoiceNumber || inv.id}","${dateStr}","${inv.status || 'settled'}","${inv.orderType}","${inv.tableName || 'N/A'}","${inv.server || 'N/A'}","${inv.customer?.name || 'Walk-in'}","${inv.customer?.phone || 'N/A'}","${itemsStr}","${inv.subTotal || 0}","${inv.discount || 0}","${inv.extraCharge || 0}","${inv.extraChargeReason || ''}","${inv.tax || 0}","${inv.total || 0}","${paymentsStr}"`;
      })
      .join('\n');

    const csvContent = headers + rows;

    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `sultan_invoices_${Date.now()}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } else {
      Share.share({
        message: csvContent,
        title: `Sultan_Invoices_Export_${Date.now()}.csv`,
      });
    }
  };

  if (!isActualAdmin && !can('canAccessInvoices')) {
    return (
      <PermissionDeniedScreen
        moduleName="Invoices & Order History"
        urduModuleName="انوائسز اور آرڈر ہسٹری"
        requiredPermission="canAccessInvoices"
        backRoute={backRoute}
      />
    );
  }

  return (
    <View style={styles.container}>
      {/* Top Header */}
      <View style={[styles.header, isMobile && styles.headerMobile, isSmallMobile && styles.headerSmallMobile]}>
        <View style={styles.headerLeft}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => router.push(backRoute as any)}
            activeOpacity={0.7}
          >
            <Ionicons name="arrow-back" size={22} color="#FFFFFF" />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text style={[styles.headerTitle, isSmallMobile && { fontSize: 17 }]}>Order Invoices & Billing</Text>
              <View style={styles.roleBadge}>
                <Text style={styles.roleBadgeText}>
                  {(userRole === 'admin'
                    ? 'ADMIN'
                    : isDedicatedCashier
                      ? 'CASHIER'
                      : roleName || userRole || 'MANAGER'
                  ).toUpperCase()}
                </Text>
              </View>
            </View>
            <Text style={[styles.headerSubtitle, isSmallMobile && { fontSize: 11 }]} numberOfLines={1}>
              Live order history, customer bills & audit
            </Text>
          </View>
        </View>

        <View style={styles.headerRight}>
          {canExportReports && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <TouchableOpacity
                style={[
                  styles.exportBtn,
                  { backgroundColor: '#10B981', opacity: isSavingPdf ? 0.65 : 1 },
                  isSmallMobile && { paddingHorizontal: 9, paddingVertical: 6 },
                ]}
                onPress={() => void handleSaveInvoicesPdf()}
                disabled={isSavingPdf}
                activeOpacity={0.85}
              >
                <Ionicons name="document-text-outline" size={16} color="#FFFFFF" style={{ marginRight: 4 }} />
                <Text style={[styles.exportBtnText, { color: '#FFFFFF' }]}>
                  {isSavingPdf ? 'Saving...' : 'Save PDF'}
                </Text>
              </TouchableOpacity>
              {!isSmallMobile && (
                <TouchableOpacity
                  style={[styles.exportBtn, { backgroundColor: 'rgba(255,255,255,0.16)', borderWidth: 1, borderColor: 'rgba(243,209,121,0.5)' }]}
                  onPress={handlePrintInvoicesA4}
                  activeOpacity={0.8}
                >
                  <Ionicons name="print-outline" size={16} color="#F3D179" style={{ marginRight: 4 }} />
                  <Text style={[styles.exportBtnText, { color: '#F3D179' }]}>Print A4</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[styles.exportBtn, isSmallMobile && { paddingHorizontal: 10, paddingVertical: 6 }]}
                onPress={handleExportCSV}
                activeOpacity={0.8}
              >
                <Ionicons name="download-outline" size={17} color="#4a121a" style={{ marginRight: isSmallMobile ? 3 : 5 }} />
                <Text style={styles.exportBtnText}>{isMobile ? 'CSV' : 'Export CSV'}</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>

      {actionToast && (
        <View
          style={{
            backgroundColor: '#ECFDF5',
            borderBottomWidth: 1,
            borderBottomColor: '#A7F3D0',
            paddingHorizontal: 18,
            paddingVertical: 9,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Ionicons name="checkmark-circle" size={17} color="#059669" />
          <Text style={{ flex: 1, fontSize: 12.5, fontWeight: '800', color: '#065F46' }}>{actionToast}</Text>
          <TouchableOpacity onPress={() => setActionToast(null)}>
            <Ionicons name="close" size={16} color="#065F46" />
          </TouchableOpacity>
        </View>
      )}

      <ScrollView style={styles.contentScroll} showsVerticalScrollIndicator={false}>
        {/* KPI Financial Overview */}
        {/* KPI Financial Overview (Liquid Glass Info Boxes) */}
        <View style={styles.kpiContainer}>
          <View
            style={[styles.kpiCard, styles.kpiCardEmerald, kpiCardResponsiveStyle]}
            {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
          >
            <View style={[styles.kpiIconWrap, { backgroundColor: 'rgba(16, 185, 129, 0.18)' }]}>
              <Ionicons name="cash" size={20} color="#059669" />
            </View>
            <View>
              <Text style={[styles.kpiLabel, { color: '#065F46' }, isSmallMobile && { fontSize: 10 }]}>
                {isDedicatedCashier ? 'My Sales Revenue' : 'Total Revenue'}
              </Text>
              <Text style={[styles.kpiValue, { color: '#047857' }, isSmallMobile && { fontSize: 16 }]}>
                {canViewRevenue ? `Rs. ${metrics.totalSales.toLocaleString()}` : '••••••••'}
              </Text>
              <Text style={[styles.kpiSub, { color: '#065F46' }, isSmallMobile && { fontSize: 10 }]}>From {metrics.count} settled bills</Text>
            </View>
          </View>

          <View
            style={[styles.kpiCard, styles.kpiCardSapphire, kpiCardResponsiveStyle]}
            {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
          >
            <View style={[styles.kpiIconWrap, { backgroundColor: 'rgba(2, 132, 199, 0.18)' }]}>
              <Ionicons name="receipt" size={20} color="#0284C7" />
            </View>
            <View>
              <Text style={[styles.kpiLabel, { color: '#075985' }, isSmallMobile && { fontSize: 10 }]}>Settled Invoices</Text>
              <Text style={[styles.kpiValue, { color: '#0369A1' }, isSmallMobile && { fontSize: 16 }]}>{metrics.count} Bills</Text>
              <Text style={[styles.kpiSub, { color: '#075985' }, isSmallMobile && { fontSize: 10 }]}>
                Avg: {canViewRevenue ? `Rs. ${metrics.aov.toLocaleString()}` : '••••'} / bill
              </Text>
            </View>
          </View>

          <View
            style={[styles.kpiCard, styles.kpiCardAmber, kpiCardResponsiveStyle]}
            {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
          >
            <View style={[styles.kpiIconWrap, { backgroundColor: 'rgba(245, 158, 11, 0.18)' }]}>
              <Ionicons name="wallet" size={20} color="#D97706" />
            </View>
            <View>
              <Text style={[styles.kpiLabel, { color: '#92400E' }, isSmallMobile && { fontSize: 10 }]}>Cash vs Digital</Text>
              <Text style={[styles.kpiValue, { color: '#B45309' }, isSmallMobile && { fontSize: 16 }]}>
                {canViewRevenue ? `Rs. ${metrics.cashTotal.toLocaleString()}` : '••••••••'}
              </Text>
              <Text style={[styles.kpiSub, { color: '#92400E' }, isSmallMobile && { fontSize: 10 }]}>
                Card/Online: {canViewRevenue ? `Rs. ${metrics.digitalTotal.toLocaleString()}` : '••••••••'}
              </Text>
            </View>
          </View>

          <View
            style={[styles.kpiCard, styles.kpiCardRuby, kpiCardResponsiveStyle]}
            {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
          >
            <View style={[styles.kpiIconWrap, { backgroundColor: 'rgba(239, 68, 68, 0.18)' }]}>
              <Ionicons name="close-circle" size={20} color="#DC2626" />
            </View>
            <View>
              <Text style={[styles.kpiLabel, { color: '#991B1B' }, isSmallMobile && { fontSize: 10 }]}>Voided / Cancelled</Text>
              <Text style={[styles.kpiValue, { color: '#DC2626' }, isSmallMobile && { fontSize: 16 }]}>{metrics.voidedCount}</Text>
              <Text style={[styles.kpiSub, { color: '#991B1B' }, isSmallMobile && { fontSize: 10 }]}>Tax: Rs. {metrics.totalTax.toLocaleString()}</Text>
            </View>
          </View>

          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => {
              setStatusFilter((prev) => (prev === 'pending' ? 'all' : 'pending'));
              setPendingPanelExpanded(true);
            }}
            style={[
              styles.kpiCard,
              kpiCardResponsiveStyle,
              {
                backgroundColor: allPendingBills.length > 0 ? '#FFF7ED' : '#F0FDF4',
                borderColor:
                  statusFilter === 'pending'
                    ? '#EA580C'
                    : allPendingBills.length > 0
                      ? '#FDBA74'
                      : '#BBF7D0',
                borderWidth: statusFilter === 'pending' ? 2 : 1.5,
              },
            ]}
            {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
          >
            <View
              style={[
                styles.kpiIconWrap,
                { backgroundColor: allPendingBills.length > 0 ? 'rgba(234, 88, 12, 0.16)' : 'rgba(16, 185, 129, 0.16)' },
              ]}
            >
              <Ionicons
                name={allPendingBills.length > 0 ? 'hourglass' : 'checkmark-done-circle'}
                size={20}
                color={allPendingBills.length > 0 ? '#EA580C' : '#059669'}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.kpiLabel,
                  { color: allPendingBills.length > 0 ? '#9A3412' : '#065F46' },
                  isSmallMobile && { fontSize: 10 },
                ]}
              >
                Pending Bills (Live)
              </Text>
              <Text
                style={[
                  styles.kpiValue,
                  { color: allPendingBills.length > 0 ? '#C2410C' : '#047857' },
                  isSmallMobile && { fontSize: 16 },
                ]}
              >
                {allPendingBills.length > 0
                  ? `${allPendingBills.length} Open`
                  : '0 Pending'}
              </Text>
              <Text
                style={[
                  styles.kpiSub,
                  { color: allPendingBills.length > 0 ? '#9A3412' : '#065F46' },
                  isSmallMobile && { fontSize: 10 },
                ]}
              >
                {allPendingBills.length > 0
                  ? `Rs. ${pendingBillsTotal.toLocaleString()} • Tap to view`
                  : 'All bills settled'}
              </Text>
            </View>
          </TouchableOpacity>
        </View>

        {/* QUICK VIEW PILLS: ALL BILLS | LIVE PENDING BILLS | REFERENCE ACCOUNTS | SETTLED */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 16,
            marginBottom: 10,
            flexWrap: 'wrap',
          }}
        >
          {(
            [
              { key: 'all', label: `All Invoices (${invoices.length})`, icon: 'layers-outline' as const },
              {
                key: 'pending',
                label: `Pending Bills (${allPendingBills.length})`,
                icon: 'hourglass-outline' as const,
                badgeAmount: allPendingBills.length > 0 ? `Rs. ${pendingBillsTotal.toLocaleString()}` : undefined,
              },
              {
                key: 'reference',
                label: `Reference Bills (${referenceSummary.totalCount})`,
                icon: 'ribbon-outline' as const,
                badgeAmount:
                  referenceSummary.pendingCount > 0
                    ? `${referenceSummary.pendingCount} Pending • Rs. ${Math.round(referenceSummary.pendingAmount).toLocaleString()}`
                    : `${referenceHeads.length} Heads`,
              },
              { key: 'settled', label: 'Settled / Paid', icon: 'checkmark-circle-outline' as const },
            ] as const
          ).map((tab) => {
            const active = statusFilter === tab.key;
            const isPendingTab = tab.key === 'pending';
            const isRefTab = tab.key === 'reference';
            return (
              <TouchableOpacity
                key={tab.key}
                onPress={() => {
                  setStatusFilter(tab.key);
                  if (isPendingTab) setPendingPanelExpanded(true);
                }}
                activeOpacity={0.85}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingHorizontal: 13,
                  paddingVertical: 8,
                  borderRadius: 999,
                  backgroundColor: active
                    ? isPendingTab
                      ? '#C2410C'
                      : isRefTab
                        ? '#B45309'
                        : '#52141C'
                    : isPendingTab && allPendingBills.length > 0
                      ? '#FFF7ED'
                      : isRefTab && referenceSummary.pendingCount > 0
                        ? '#FFFBEB'
                        : '#FFFFFF',
                  borderWidth: 1.5,
                  borderColor: active
                    ? isPendingTab
                      ? '#C2410C'
                      : isRefTab
                        ? '#B45309'
                        : '#52141C'
                    : isPendingTab && allPendingBills.length > 0
                      ? '#FB923C'
                      : isRefTab && referenceSummary.pendingCount > 0
                        ? '#F59E0B'
                        : '#CBD5E1',
                }}
              >
                <Ionicons
                  name={tab.icon}
                  size={14}
                  color={
                    active
                      ? '#FFFFFF'
                      : isPendingTab && allPendingBills.length > 0
                        ? '#C2410C'
                        : isRefTab
                          ? '#B45309'
                          : '#475569'
                  }
                />
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: '900',
                    color: active
                      ? '#FFFFFF'
                      : isPendingTab && allPendingBills.length > 0
                        ? '#9A3412'
                        : isRefTab
                          ? '#92400E'
                          : '#334155',
                  }}
                >
                  {tab.label}
                </Text>
                {'badgeAmount' in tab && tab.badgeAmount ? (
                  <View
                    style={{
                      backgroundColor: active ? 'rgba(255,255,255,0.22)' : isRefTab ? '#FEF3C7' : '#FFEDD5',
                      paddingHorizontal: 7,
                      paddingVertical: 1.5,
                      borderRadius: 999,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: '900',
                        color: active ? '#FEF3C7' : isRefTab ? '#B45309' : '#C2410C',
                      }}
                    >
                      {tab.badgeAmount}
                    </Text>
                  </View>
                ) : null}
              </TouchableOpacity>
            );
          })}
        </View>

        {/* REFERENCE HEADS & ACCOUNTS LEDGER PANEL (SHOWN ON 'REFERENCE' TAB) */}
        {statusFilter === 'reference' && (
          <View
            style={{
              marginHorizontal: 16,
              marginBottom: 14,
              backgroundColor: '#FFFFFF',
              borderRadius: 15,
              borderWidth: 1.5,
              borderColor: '#F59E0B',
              overflow: 'hidden',
              shadowColor: '#000',
              shadowOffset: { width: 0, height: 2 },
              shadowOpacity: 0.06,
              shadowRadius: 6,
              elevation: 2,
            }}
          >
            {/* Reference Panel Header */}
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                paddingHorizontal: 14,
                paddingVertical: 12,
                backgroundColor: '#FFFBEB',
                borderBottomWidth: 1,
                borderBottomColor: '#FDE68A',
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 220 }}>
                <View
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 10,
                    backgroundColor: '#FEF3C7',
                    borderWidth: 1,
                    borderColor: '#F59E0B',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Ionicons name="ribbon" size={19} color="#B45309" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14.5, fontWeight: '900', color: '#78350F' }}>
                    Reference Heads & Owner Accounts Ledger
                  </Text>
                  <Text style={{ fontSize: 11.5, fontWeight: '600', color: '#92400E', marginTop: 1 }}>
                    Included in Total Sales • Stays Pending until Admin / Master marks Paid
                  </Text>
                </View>
              </View>

              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <View style={{ backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 }}>
                  <Text style={{ fontSize: 10, fontWeight: '800', color: '#991B1B' }}>PENDING ({referenceSummary.pendingCount})</Text>
                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#DC2626' }}>
                    Rs. {Math.round(referenceSummary.pendingAmount).toLocaleString()}
                  </Text>
                </View>
                <View style={{ backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 }}>
                  <Text style={{ fontSize: 10, fontWeight: '800', color: '#065F46' }}>PAID ({referenceSummary.paidCount})</Text>
                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#059669' }}>
                    Rs. {Math.round(referenceSummary.paidAmount).toLocaleString()}
                  </Text>
                </View>
                {isActualAdmin && (
                  <TouchableOpacity
                    onPress={handleOpenAddRefHead}
                    activeOpacity={0.85}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      backgroundColor: '#52141C',
                      paddingHorizontal: 13,
                      paddingVertical: 9,
                      borderRadius: 9,
                      borderWidth: 1,
                      borderColor: '#D4AF37',
                    }}
                  >
                    <Ionicons name="add-circle" size={16} color="#F3D179" />
                    <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#F3D179' }}>
                      Add Reference Head
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>

            {/* Reference Heads Cards Strip */}
            <View style={{ padding: 12, gap: 10 }}>
              {/* Sub-status filter row */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                  {(
                    [
                      { key: 'all', label: `All Ref Bills (${referenceSummary.totalCount})` },
                      { key: 'pending', label: `Pending Only (${referenceSummary.pendingCount})` },
                      { key: 'paid', label: `Paid Only (${referenceSummary.paidCount})` },
                    ] as const
                  ).map((st) => {
                    const active = refSubStatusFilter === st.key;
                    return (
                      <TouchableOpacity
                        key={st.key}
                        onPress={() => setRefSubStatusFilter(st.key)}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 8,
                          backgroundColor: active
                            ? st.key === 'pending'
                              ? '#DC2626'
                              : st.key === 'paid'
                                ? '#059669'
                                : '#52141C'
                            : '#F8FAFC',
                          borderWidth: 1,
                          borderColor: active
                            ? 'transparent'
                            : '#CBD5E1',
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            fontWeight: '800',
                            color: active ? '#FFFFFF' : '#334155',
                          }}
                        >
                          {st.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {selectedRefHeadFilter !== 'all' && (
                  <TouchableOpacity
                    onPress={() => setSelectedRefHeadFilter('all')}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 7, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5' }}
                  >
                    <Ionicons name="close-circle" size={13} color="#DC2626" />
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>Show All Heads</Text>
                  </TouchableOpacity>
                )}
              </View>

              {referenceSummary.heads.length === 0 ? (
                <View style={{ padding: 16, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' }}>
                  <Ionicons name="people-outline" size={26} color="#94A3B8" />
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#334155', marginTop: 6 }}>
                    No Reference Heads Configured Yet
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2, textAlign: 'center' }}>
                    {isActualAdmin
                      ? 'Click "Add Reference Head" above to add Owner, Partner, or VIP reference accounts for POS billing.'
                      : 'Ask Master / Admin to add Reference Heads so cashiers can bill under them.'}
                  </Text>
                </View>
              ) : (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  {referenceSummary.heads.map((h) => {
                    const isSelected = selectedRefHeadFilter === h.id;
                    return (
                      <TouchableOpacity
                        key={h.id}
                        activeOpacity={0.85}
                        onPress={() => setSelectedRefHeadFilter(isSelected ? 'all' : h.id)}
                        style={{
                          minWidth: 215,
                          flexGrow: 1,
                          maxWidth: 320,
                          backgroundColor: isSelected ? '#FFFBEB' : '#F8FAFC',
                          borderRadius: 11,
                          padding: 11,
                          borderWidth: isSelected ? 2 : 1,
                          borderColor: isSelected ? '#B45309' : h.pendingAmount > 0 ? '#FDE68A' : '#E2E8F0',
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <View style={{ flex: 1 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                              <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A' }} numberOfLines={1}>
                                {h.name}
                              </Text>
                              {h.roleOrRelation ? (
                                <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5 }}>
                                  <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#92400E' }}>
                                    {h.roleOrRelation}
                                  </Text>
                                </View>
                              ) : null}
                              {!h.isActive && (
                                <View style={{ backgroundColor: '#E2E8F0', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 }}>
                                  <Text style={{ fontSize: 9, fontWeight: '800', color: '#475569' }}>INACTIVE</Text>
                                </View>
                              )}
                            </View>
                            <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '600', marginTop: 2 }}>
                              {h.totalCount} bill(s) • Total Sale: Rs. {Math.round(h.totalAmount).toLocaleString()}
                            </Text>
                          </View>

                          {isActualAdmin && h.headObj && (
                            <View style={{ flexDirection: 'row', gap: 4 }}>
                              <TouchableOpacity
                                onPress={() => handleOpenEditRefHead(h.headObj!)}
                                style={{ padding: 5, borderRadius: 6, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1' }}
                              >
                                <Ionicons name="create-outline" size={13} color="#334155" />
                              </TouchableOpacity>
                              <TouchableOpacity
                                onPress={() => handleDeleteRefHead(h.headObj!)}
                                style={{ padding: 5, borderRadius: 6, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA' }}
                              >
                                <Ionicons name="trash-outline" size={13} color="#DC2626" />
                              </TouchableOpacity>
                            </View>
                          )}
                        </View>

                        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                          <View style={{ flex: 1, backgroundColor: '#FEF2F2', borderRadius: 7, padding: 6, borderWidth: 1, borderColor: '#FECACA' }}>
                            <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#991B1B' }}>
                              PENDING ({h.pendingCount})
                            </Text>
                            <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#DC2626' }}>
                              Rs. {Math.round(h.pendingAmount).toLocaleString()}
                            </Text>
                          </View>
                          <View style={{ flex: 1, backgroundColor: '#ECFDF5', borderRadius: 7, padding: 6, borderWidth: 1, borderColor: '#A7F3D0' }}>
                            <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#065F46' }}>
                              PAID ({h.paidCount})
                            </Text>
                            <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#059669' }}>
                              Rs. {Math.round(h.paidAmount).toLocaleString()}
                            </Text>
                          </View>
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </View>
          </View>
        )}

        {/* LIVE PENDING BILLS PANEL (ALWAYS SHOWN ON 'PENDING' TAB OR WHEN PENDING BILLS EXIST ON 'ALL') */}
        {(statusFilter === 'pending' || (statusFilter === 'all' && filteredPendingBills.length > 0)) && (
          <View
            style={{
              marginHorizontal: 16,
              marginBottom: 14,
              backgroundColor: '#FFFFFF',
              borderRadius: 15,
              borderWidth: 1.5,
              borderColor: filteredPendingBills.length > 0 ? '#FDBA74' : '#BBF7D0',
              overflow: 'hidden',
            }}
          >
            {/* Panel Header */}
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => {
                if (statusFilter !== 'pending') setPendingPanelExpanded((p) => !p);
              }}
              style={{
                backgroundColor: filteredPendingBills.length > 0 ? '#FFF7ED' : '#F0FDF4',
                paddingHorizontal: 14,
                paddingVertical: 11,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                borderBottomWidth: pendingPanelExpanded || statusFilter === 'pending' ? 1 : 0,
                borderBottomColor: filteredPendingBills.length > 0 ? '#FED7AA' : '#BBF7D0',
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                <View
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 9,
                    backgroundColor: filteredPendingBills.length > 0 ? '#FFEDD5' : '#DCFCE7',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Ionicons
                    name={filteredPendingBills.length > 0 ? 'hourglass' : 'checkmark-circle'}
                    size={18}
                    color={filteredPendingBills.length > 0 ? '#C2410C' : '#059669'}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: '900',
                      color: filteredPendingBills.length > 0 ? '#9A3412' : '#065F46',
                    }}
                  >
                    Live Pending Bills • پینڈنگ بلز ({filteredPendingBills.length})
                  </Text>
                  <Text
                    style={{
                      fontSize: 11.5,
                      color: filteredPendingBills.length > 0 ? '#C2410C' : '#047857',
                      fontWeight: '700',
                    }}
                  >
                    {filteredPendingBills.length > 0
                      ? `Unsettled Total: Rs. ${getPendingBillsTotal(filteredPendingBills).toLocaleString()} • Shift close se pehle in sab ko settle karein`
                      : 'All tables & takeaways settled — Zero pending bills!'}
                  </Text>
                </View>
              </View>

              {statusFilter !== 'pending' && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#9A3412' }}>
                    {pendingPanelExpanded ? 'Hide' : 'Show'}
                  </Text>
                  <Ionicons
                    name={pendingPanelExpanded ? 'chevron-up' : 'chevron-down'}
                    size={16}
                    color="#9A3412"
                  />
                </View>
              )}
            </TouchableOpacity>

            {/* Panel Body */}
            {(statusFilter === 'pending' || pendingPanelExpanded) && (
              <View style={{ padding: 12, gap: 9 }}>
                {filteredPendingBills.length === 0 ? (
                  <View style={{ alignItems: 'center', paddingVertical: 24, gap: 6 }}>
                    <Ionicons name="checkmark-done-circle" size={44} color="#10B981" />
                    <Text style={{ fontSize: 15, fontWeight: '900', color: '#065F46' }}>
                      Zero Pending Bills! • تمام بل کلیئر ہیں
                    </Text>
                    <Text style={{ fontSize: 12, color: '#64748B', textAlign: 'center' }}>
                      Koi bhi unpaid table, running order, ya pending takeaway baqi nahi hai.
                    </Text>
                  </View>
                ) : (
                  filteredPendingBills.map((pb) => {
                    const isBilled = pb.kind === 'billed_table' || pb.kind === 'unpaid_invoice';
                    const isTakeaway = pb.kind === 'pending_takeaway';
                    const badgeBg = pb.waiterCollected
                      ? '#DBEAFE'
                      : isBilled
                        ? '#FEF3C7'
                        : isTakeaway
                          ? '#F3E8FF'
                          : '#FEE2E2';
                    const badgeColor = pb.waiterCollected
                      ? '#1D4ED8'
                      : isBilled
                        ? '#92400E'
                        : isTakeaway
                          ? '#6B21A8'
                          : '#B91C1C';
                    const minsAgo = Math.max(0, Math.round((Date.now() - pb.openedAt) / 60000));
                    const elapsedLabel =
                      minsAgo < 60
                        ? `${minsAgo}m ago`
                        : `${Math.floor(minsAgo / 60)}h ${minsAgo % 60}m ago`;

                    return (
                      <View
                        key={pb.id}
                        style={{
                          borderWidth: 1,
                          borderColor: isBilled ? '#FDE68A' : '#E2E8F0',
                          backgroundColor: isBilled ? '#FFFBEB' : '#F8FAFC',
                          borderRadius: 12,
                          padding: 12,
                          flexDirection: isMobile ? 'column' : 'row',
                          alignItems: isMobile ? 'stretch' : 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                        }}
                      >
                        <View style={{ flex: 1, gap: 4 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <View
                              style={{
                                backgroundColor: badgeBg,
                                paddingHorizontal: 7,
                                paddingVertical: 2,
                                borderRadius: 6,
                              }}
                            >
                              <Text style={{ fontSize: 10, fontWeight: '900', color: badgeColor }}>
                                {pb.statusLabel}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 14.5, fontWeight: '900', color: '#0F172A' }}>
                              {pb.label}
                            </Text>
                            <View
                              style={{
                                backgroundColor: '#EFF6FF',
                                borderWidth: 1,
                                borderColor: '#BFDBFE',
                                paddingHorizontal: 7,
                                paddingVertical: 1.5,
                                borderRadius: 6,
                              }}
                            >
                              <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#1E40AF' }}>
                                {pb.floor}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B' }}>
                              Ref: {pb.invoiceRef}
                            </Text>
                          </View>

                          <Text style={{ fontSize: 12, color: '#334155', fontWeight: '600' }} numberOfLines={2}>
                            {pb.itemsCount} item(s): {pb.itemsSummary}
                          </Text>

                          <Text style={{ fontSize: 11, color: '#64748B' }}>
                            Server: <Text style={{ fontWeight: '800', color: '#334155' }}>{pb.server}</Text>
                            {pb.customerName ? ` • Guest: ${pb.customerName}` : ''}
                            {' • '}Open since {formatDateTime(pb.openedAt)} ({elapsedLabel})
                          </Text>

                          {pb.waiterCollected && (
                            <Text style={{ fontSize: 11, fontWeight: '800', color: '#1D4ED8' }}>
                              Waiter {pb.waiterCollectedBy} collected Rs. {Math.round(Number(pb.waiterCollectedAmount || pb.amount)).toLocaleString()} — Cashier handover pending
                            </Text>
                          )}
                        </View>

                        <View
                          style={{
                            flexDirection: isMobile ? 'row' : 'column',
                            alignItems: isMobile ? 'center' : 'flex-end',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <View style={{ alignItems: isMobile ? 'flex-start' : 'flex-end' }}>
                            <Text style={{ fontSize: 10, fontWeight: '800', color: '#9A3412' }}>PENDING AMOUNT</Text>
                            <Text style={{ fontSize: 17, fontWeight: '900', color: '#C2410C' }}>
                              Rs. {pb.amount.toLocaleString()}
                            </Text>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                            <TouchableOpacity
                              onPress={() => setSelectedPendingBill(pb)}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                backgroundColor: '#FFFFFF',
                                borderWidth: 1,
                                borderColor: '#CBD5E1',
                                paddingHorizontal: 10,
                                paddingVertical: 7,
                                borderRadius: 8,
                              }}
                              activeOpacity={0.8}
                            >
                              <Ionicons name="eye-outline" size={14} color="#334155" />
                              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>Details</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              onPress={() =>
                                router.push(
                                  (pb.tableId
                                    ? `${posBaseRoute}?tableId=${encodeURIComponent(pb.tableId)}`
                                    : posBaseRoute) as any
                                )
                              }
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 5,
                                backgroundColor: '#52141C',
                                paddingHorizontal: 12,
                                paddingVertical: 7,
                                borderRadius: 8,
                              }}
                              activeOpacity={0.85}
                            >
                              <Ionicons name="cash-outline" size={14} color="#F3D179" />
                              <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#F3D179' }}>
                                Settle in POS
                              </Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>
                    );
                  })
                )}
              </View>
            )}
          </View>
        )}

        {/* ADMIN / MASTER SHIFT-WISE DATA PANEL */}
        {isActualAdmin && shiftSummaries.length > 0 && (
          <View
            style={{
              marginHorizontal: 16,
              marginBottom: 12,
              backgroundColor: '#FFFFFF',
              borderRadius: 14,
              borderWidth: 1,
              borderColor: '#E2E8F0',
              padding: 13,
              gap: 9,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <Ionicons name="time" size={17} color="#52141C" />
                <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A' }}>
                  Shift-Wise Invoices & Sales (Admin / Master View) • شفٹ وائز ڈیٹا
                </Text>
              </View>
              {selectedShiftId ? (
                <TouchableOpacity
                  onPress={() => setSelectedShiftId('')}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    backgroundColor: '#FEF2F2',
                    borderWidth: 1,
                    borderColor: '#FECACA',
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 7,
                  }}
                >
                  <Ionicons name="close-circle" size={13} color="#DC2626" />
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>
                    Clear Shift ({selectedShiftId})
                  </Text>
                </TouchableOpacity>
              ) : (
                <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '700' }}>
                  Tap any shift to inspect its exact bills
                </Text>
              )}
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 9 }}>
              <TouchableOpacity
                onPress={() => setSelectedShiftId('')}
                style={{
                  minWidth: 125,
                  borderRadius: 11,
                  borderWidth: 1.5,
                  borderColor: !selectedShiftId ? '#52141C' : '#E2E8F0',
                  backgroundColor: !selectedShiftId ? '#52141C' : '#F8FAFC',
                  padding: 10,
                  justifyContent: 'center',
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: '900', color: !selectedShiftId ? '#F3D179' : '#0F172A' }}>
                  All Shifts
                </Text>
                <Text style={{ fontSize: 11, color: !selectedShiftId ? '#E2E8F0' : '#64748B', marginTop: 2 }}>
                  {invoices.length} total bills
                </Text>
              </TouchableOpacity>

              {shiftSummaries.map((item) => {
                const isSelected = selectedShiftId === item.shift.id;
                return (
                  <TouchableOpacity
                    key={item.shift.id}
                    onPress={() => setSelectedShiftId(isSelected ? '' : item.shift.id)}
                    style={{
                      minWidth: 215,
                      borderRadius: 11,
                      borderWidth: 1.5,
                      borderColor: isSelected ? '#D4AF37' : item.isLive ? '#10B981' : '#E2E8F0',
                      backgroundColor: isSelected ? '#52141C' : item.isLive ? '#ECFDF5' : '#F8FAFC',
                      padding: 10,
                      gap: 3,
                    }}
                    activeOpacity={0.85}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '900', color: isSelected ? '#F3D179' : '#0F172A' }}>
                        {item.shift.id}
                      </Text>
                      <View
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 1.5,
                          borderRadius: 5,
                          backgroundColor: item.isLive ? '#059669' : isSelected ? 'rgba(255,255,255,0.18)' : '#E2E8F0',
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 9.5,
                            fontWeight: '900',
                            color: item.isLive || isSelected ? '#FFFFFF' : '#475569',
                          }}
                        >
                          {item.isLive ? '● LIVE' : item.shift.shiftType.toUpperCase()}
                        </Text>
                      </View>
                    </View>
                    <Text style={{ fontSize: 11, color: isSelected ? '#E2E8F0' : '#475569' }} numberOfLines={1}>
                      {isDedicatedCashier ? myCashierKeys.displayName : item.shift.cashierName} • {new Date(item.shift.openedAt).toLocaleDateString('en-PK', { day: '2-digit', month: 'short' })}
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 }}>
                      <Text style={{ fontSize: 13.5, fontWeight: '900', color: isSelected ? '#FFFFFF' : '#047857' }}>
                        {canViewRevenue ? `Rs. ${Math.round(item.totalSales).toLocaleString()}` : '••••••'}
                      </Text>
                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: isSelected ? '#F3D179' : '#64748B' }}>
                        {item.paidCount} bills{item.voidedCount > 0 ? ` (${item.voidedCount} void)` : ''}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* Search & Filter Control Bar */}
        <View style={styles.filterSection}>
          {/* Search Box */}
          <View style={[styles.searchRow, isSmallMobile && { flexDirection: 'column', alignItems: 'stretch' }]}>
            <View style={[styles.searchBox, isSmallMobile && { minWidth: '100%' }]}>
              <Ionicons name="search" size={19} color="#8E8E93" style={{ marginRight: 8 }} />
              <TextInput
                style={styles.searchInput}
                placeholder={isSmallMobile ? "Search invoices..." : "Search by Invoice ID, Table, Server, Customer, or Item..."}
                placeholderTextColor="#8E8E93"
                value={searchQuery}
                onChangeText={setSearchQuery}
              />
              {searchQuery.length > 0 && (
                <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                  <Ionicons name="close-circle" size={18} color="#C7C7CC" />
                </TouchableOpacity>
              )}
            </View>

            {/* Sort Selector */}
            <View style={[styles.sortContainer, isSmallMobile && { alignSelf: 'flex-start' }]}>
              <Ionicons name="swap-vertical" size={16} color="#4a121a" style={{ marginRight: 4 }} />
              <TouchableOpacity
                onPress={() => {
                  if (sortBy === 'newest') setSortBy('oldest');
                  else if (sortBy === 'oldest') setSortBy('amount_high');
                  else if (sortBy === 'amount_high') setSortBy('amount_low');
                  else setSortBy('newest');
                }}
                style={styles.sortBtn}
              >
                <Text style={styles.sortBtnText}>
                  {sortBy === 'newest' && 'Newest First'}
                  {sortBy === 'oldest' && 'Oldest First'}
                  {sortBy === 'amount_high' && 'Highest Bill'}
                  {sortBy === 'amount_low' && 'Lowest Bill'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Filter Dropdowns Grid */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
            <View style={{ flex: 1, minWidth: 140 }}>
              <RoyalDropdown
                label="Period"
                options={[
                  { label: 'All Time', value: 'all', icon: 'calendar-outline' as const },
                  { label: operationalDayInfo.todayChipLabel, value: 'today', icon: 'today-outline' as const },
                  { label: operationalDayInfo.spansMidnight ? 'Previous Op. Day' : 'Yesterday', value: 'yesterday', icon: 'time-outline' as const },
                  { label: 'Past 7 Days', value: 'week', icon: 'calendar-clear-outline' as const },
                  { label: 'Past 30 Days', value: 'month', icon: 'calendar-number-outline' as const },
                  { label: 'Custom Date Range', value: 'custom', icon: 'calendar' as const },
                ]}
                value={dateFilter}
                onSelect={(val) => {
                  setSelectedShiftId('');
                  setDateFilter(val as any);
                }}
                icon="calendar-outline"
              />
            </View>

            <View style={{ flex: 1, minWidth: 140 }}>
              <RoyalDropdown
                label="Floor / Zone"
                options={[
                  { label: 'All Floors', value: 'all' },
                  ...floorLookup.floors.map((f) => ({ label: f, value: f })),
                  { label: 'Takeaway', value: 'Takeaway' },
                  { label: 'Delivery', value: 'Delivery' },
                ]}
                value={floorFilter}
                onSelect={(val) => setFloorFilter(String(val))}
                icon="business-outline"
              />
            </View>

            <View style={{ flex: 1, minWidth: 140 }}>
              <RoyalDropdown
                label="Order Type"
                options={[
                  { label: 'All Orders', value: 'all' },
                  { label: 'Dine-In', value: 'dine-in' },
                  { label: 'Takeaway', value: 'takeaway' },
                  { label: 'Delivery', value: 'delivery' },
                ]}
                value={orderTypeFilter}
                onSelect={(val) => setOrderTypeFilter(val as any)}
                icon="restaurant-outline"
              />
            </View>

            <View style={{ flex: 1, minWidth: 140 }}>
              <RoyalDropdown
                label="Payment Method"
                options={[
                  { label: 'All Payments', value: 'all' },
                  { label: 'Cash', value: 'cash' },
                  { label: 'Card', value: 'card' },
                  { label: 'Online', value: 'online' },
                  { label: 'Staff Khata', value: 'staff_khata' },
                  { label: 'Reference (Legacy)', value: 'reference' },
                ]}
                value={paymentFilter}
                onSelect={(val) => setPaymentFilter(val as any)}
                icon="wallet-outline"
              />
            </View>

            <View style={{ flex: 1, minWidth: 140 }}>
              <RoyalDropdown
                label="Invoice Status"
                options={[
                  { label: 'All Statuses', value: 'all' },
                  { label: `Pending Bills (${allPendingBills.length})`, value: 'pending' },
                  { label: `Reference Bills (${referenceSummary.totalCount})`, value: 'reference' },
                  { label: 'Settled', value: 'settled' },
                  { label: 'Refunded', value: 'refunded' },
                  { label: 'Voided', value: 'voided' },
                ]}
                value={statusFilter}
                onSelect={(val) => setStatusFilter(val as any)}
                icon="checkmark-circle-outline"
              />
            </View>
          </View>

          {/* Direct Date & Time Range Filter Bar */}
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 10,
              marginTop: 10,
              padding: 10,
              borderRadius: 10,
              backgroundColor: '#F8FAFC',
              borderWidth: 1,
              borderColor: '#E2E8F0',
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <Ionicons name="time" size={15} color="#52141C" />
              <Text style={{ fontSize: 12, fontWeight: '900', color: '#52141C' }}>Date & Time Window:</Text>
            </View>

            {/* From Date + From Time */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#475569' }}>From</Text>
              {Platform.OS === 'web' ? (
                <>
                  <input
                    type="date"
                    value={customFromDate}
                    onChange={(e: any) => {
                      const v = e?.target?.value || '';
                      setSelectedShiftId('');
                      setCustomFromDate(v);
                      if (v || customToDate) setDateFilter('custom');
                    }}
                    style={{
                      border: '1px solid #CBD5E1',
                      borderRadius: 8,
                      padding: '5px 8px',
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#0F172A',
                      backgroundColor: '#FFFFFF',
                    }}
                  />
                  <input
                    type="time"
                    value={customFromTime}
                    onChange={(e: any) => {
                      setCustomFromTime(e?.target?.value || '');
                    }}
                    style={{
                      border: '1px solid #CBD5E1',
                      borderRadius: 8,
                      padding: '5px 8px',
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#52141C',
                      backgroundColor: '#FFFFFF',
                    }}
                  />
                </>
              ) : (
                <>
                  <TextInput
                    style={{
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                      borderRadius: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      fontSize: 12,
                      minWidth: 104,
                      backgroundColor: '#FFFFFF',
                      color: '#0F172A',
                    }}
                    value={customFromDate}
                    onChangeText={(v) => {
                      setSelectedShiftId('');
                      setCustomFromDate(v);
                      if (v || customToDate) setDateFilter('custom');
                    }}
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor="#94A3B8"
                  />
                  <TextInput
                    style={{
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                      borderRadius: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      fontSize: 12,
                      minWidth: 68,
                      backgroundColor: '#FFFFFF',
                      color: '#52141C',
                    }}
                    value={customFromTime}
                    onChangeText={setCustomFromTime}
                    placeholder="HH:MM"
                    placeholderTextColor="#94A3B8"
                  />
                </>
              )}
            </View>

            {/* To Date + To Time */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#475569' }}>To</Text>
              {Platform.OS === 'web' ? (
                <>
                  <input
                    type="date"
                    value={customToDate}
                    onChange={(e: any) => {
                      const v = e?.target?.value || '';
                      setSelectedShiftId('');
                      setCustomToDate(v);
                      if (v || customFromDate) setDateFilter('custom');
                    }}
                    style={{
                      border: '1px solid #CBD5E1',
                      borderRadius: 8,
                      padding: '5px 8px',
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#0F172A',
                      backgroundColor: '#FFFFFF',
                    }}
                  />
                  <input
                    type="time"
                    value={customToTime}
                    onChange={(e: any) => {
                      setCustomToTime(e?.target?.value || '');
                    }}
                    style={{
                      border: '1px solid #CBD5E1',
                      borderRadius: 8,
                      padding: '5px 8px',
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#52141C',
                      backgroundColor: '#FFFFFF',
                    }}
                  />
                </>
              ) : (
                <>
                  <TextInput
                    style={{
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                      borderRadius: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      fontSize: 12,
                      minWidth: 104,
                      backgroundColor: '#FFFFFF',
                      color: '#0F172A',
                    }}
                    value={customToDate}
                    onChangeText={(v) => {
                      setSelectedShiftId('');
                      setCustomToDate(v);
                      if (v || customFromDate) setDateFilter('custom');
                    }}
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor="#94A3B8"
                  />
                  <TextInput
                    style={{
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                      borderRadius: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      fontSize: 12,
                      minWidth: 68,
                      backgroundColor: '#FFFFFF',
                      color: '#52141C',
                    }}
                    value={customToTime}
                    onChangeText={setCustomToTime}
                    placeholder="HH:MM"
                    placeholderTextColor="#94A3B8"
                  />
                </>
              )}
            </View>

            {/* Quick Shift Time Presets */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {[
                { label: 'Afternoon (12–18)', from: '12:00', to: '18:00' },
                { label: 'Dinner (18–00)', from: '18:00', to: '23:59' },
                { label: 'Late Night (00–03)', from: '00:00', to: '03:00' },
              ].map((tp) => {
                const isActive = customFromTime === tp.from && customToTime === tp.to;
                return (
                  <TouchableOpacity
                    key={tp.label}
                    onPress={() => {
                      if (isActive) {
                        setCustomFromTime('');
                        setCustomToTime('');
                      } else {
                        setCustomFromTime(tp.from);
                        setCustomToTime(tp.to);
                      }
                    }}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: 6,
                      backgroundColor: isActive ? '#52141C' : '#FFFFFF',
                      borderWidth: 1,
                      borderColor: isActive ? '#D4AF37' : '#CBD5E1',
                    }}
                  >
                    <Text style={{ fontSize: 10.5, fontWeight: '800', color: isActive ? '#F3D179' : '#475569' }}>
                      {tp.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}

              {(customFromDate || customToDate || customFromTime || customToTime) && (
                <TouchableOpacity
                  onPress={() => {
                    setCustomFromDate('');
                    setCustomFromTime('');
                    setCustomToDate('');
                    setCustomToTime('');
                    if (dateFilter === 'custom') setDateFilter('all');
                  }}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 6,
                    backgroundColor: '#FEF2F2',
                    borderWidth: 1,
                    borderColor: '#FECACA',
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>Clear Date/Time</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>

          {/* Multi-Select Cashier / User Filter Bar (hidden for dedicated Cashiers scoped strictly to their own bills) */}
          {!isDedicatedCashier && cashierFilterOptions.length > 0 && (
            <View style={{ marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#F1F5F9', gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="people-outline" size={15} color="#52141C" />
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>
                    Filter by Cashier / User (Select 1 or Multiple)
                  </Text>
                </View>
                {selectedCashiers.length > 0 && (
                  <TouchableOpacity
                    onPress={() => setSelectedCashiers([])}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                      backgroundColor: '#FEF2F2',
                      borderWidth: 1,
                      borderColor: '#FECACA',
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: 6,
                    }}
                  >
                    <Ionicons name="close-circle" size={13} color="#DC2626" />
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>
                      Clear Users ({selectedCashiers.length})
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <TouchableOpacity
                  onPress={() => setSelectedCashiers([])}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                    paddingHorizontal: 11,
                    paddingVertical: 6,
                    borderRadius: 999,
                    backgroundColor: selectedCashiers.length === 0 ? '#52141C' : '#F8FAFC',
                    borderWidth: 1,
                    borderColor: selectedCashiers.length === 0 ? '#52141C' : '#CBD5E1',
                  }}
                >
                  <Ionicons
                    name={selectedCashiers.length === 0 ? 'checkmark-circle' : 'ellipse-outline'}
                    size={14}
                    color={selectedCashiers.length === 0 ? '#F3D179' : '#64748B'}
                  />
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: '800',
                      color: selectedCashiers.length === 0 ? '#F3D179' : '#334155',
                    }}
                  >
                    All Users ({baseFilteredInvoices.length})
                  </Text>
                </TouchableOpacity>

                {cashierFilterOptions.map((opt) => {
                  const isSelected = selectedCashiers.includes(opt.key);
                  return (
                    <TouchableOpacity
                      key={opt.key}
                      onPress={() => toggleCashierFilter(opt.key)}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 11,
                        paddingVertical: 6,
                        borderRadius: 999,
                        backgroundColor: isSelected ? '#52141C' : '#FFFFFF',
                        borderWidth: 1.5,
                        borderColor: isSelected ? '#D4AF37' : '#CBD5E1',
                      }}
                    >
                      <Ionicons
                        name={isSelected ? 'checkbox' : 'square-outline'}
                        size={14}
                        color={isSelected ? '#F3D179' : '#64748B'}
                      />
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: '800',
                          color: isSelected ? '#FFFFFF' : '#1E293B',
                        }}
                      >
                        {opt.label}
                      </Text>
                      <View
                        style={{
                          backgroundColor: isSelected ? 'rgba(243, 209, 121, 0.22)' : '#F1F5F9',
                          paddingHorizontal: 6,
                          paddingVertical: 1,
                          borderRadius: 999,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: '900',
                            color: isSelected ? '#F3D179' : '#475569',
                          }}
                        >
                          {opt.count}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}
        </View>

        {/* Results Counter */}
        <View style={styles.resultsCounterRow}>
          <Text style={styles.resultsCountText}>
            Showing <Text style={{ fontWeight: '800', color: '#1C1C1E' }}>{filteredInvoices.length}</Text> invoice(s)
            {activeSelectedShift && (
              <Text style={{ fontWeight: '800', color: '#047857' }}>
                {' '}• Shift: {activeSelectedShift.id} ({activeSelectedShift.shiftType})
              </Text>
            )}
            {!activeSelectedShift && (customFromDate || customToDate || customFromTime || customToTime) && (
              <Text style={{ fontWeight: '800', color: '#1D4ED8' }}>
                {' '}• Window: {customFromDate || 'Any Date'} {customFromTime || '00:00'} → {customToDate || 'Now'} {customToTime || '23:59'}
              </Text>
            )}
            {floorFilter !== 'all' && (
              <Text style={{ fontWeight: '800', color: '#B45309' }}>
                {' '}• Floor: {floorFilter}
              </Text>
            )}
            {selectedCashiers.length > 0 && (
              <Text style={{ fontWeight: '800', color: '#52141C' }}>
                {' '}• Users: {cashierFilterOptions.filter((o) => selectedCashiers.includes(o.key)).map((o) => o.label).join(' + ')}
              </Text>
            )}
          </Text>
          {(searchQuery || dateFilter !== 'all' || customFromDate || customFromTime || customToDate || customToTime || selectedShiftId || floorFilter !== 'all' || orderTypeFilter !== 'all' || paymentFilter !== 'all' || statusFilter !== 'all' || selectedCashiers.length > 0) && (
            <TouchableOpacity
              onPress={() => {
                setSearchQuery('');
                setDateFilter('all');
                setCustomFromDate('');
                setCustomFromTime('');
                setCustomToDate('');
                setCustomToTime('');
                setSelectedShiftId('');
                setFloorFilter('all');
                setOrderTypeFilter('all');
                setPaymentFilter('all');
                setStatusFilter('all');
                setSelectedRefHeadFilter('all');
                setRefSubStatusFilter('all');
                setSelectedCashiers([]);
              }}
              style={styles.clearFilterBtn}
            >
              <Ionicons name="refresh" size={14} color="#D84315" style={{ marginRight: 4 }} />
              <Text style={styles.clearFilterText}>Reset Filters</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Invoices List (hidden when viewing ONLY Live Pending Bills above) */}
        {statusFilter === 'pending' ? null : filteredInvoices.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Ionicons name="receipt-outline" size={54} color="#C7C7CC" />
            <Text style={styles.emptyTitle}>No Invoices Found</Text>
            <Text style={styles.emptySubtitle}>
              No billing records match your current search and filters.
            </Text>
          </View>
        ) : (
          <>
            {/* Desktop Table Column Header */}
            {!isMobile && (
              <View style={styles.tableHeaderRow}>
                <View style={[styles.thCol, { flex: 2.0, minWidth: 0 }]}>
                  <Text style={styles.thText}>INVOICE & STATUS</Text>
                </View>
                <View style={[styles.thCol, { flex: 1.5, minWidth: 0 }]}>
                  <Text style={styles.thText}>DATE & TIME</Text>
                </View>
                <View style={[styles.thCol, { flex: 1.8, minWidth: 0 }]}>
                  <Text style={styles.thText}>STAFF & CASHIER</Text>
                </View>
                <View style={[styles.thCol, { flex: 1.6, minWidth: 0 }]}>
                  <Text style={styles.thText}>ITEMS</Text>
                </View>
                <View style={[styles.thCol, { flex: 1.5, minWidth: 0, alignItems: 'flex-end', paddingRight: 8 }]}>
                  <Text style={styles.thText}>TOTAL BILL</Text>
                </View>
                <View style={[styles.thCol, { flex: 2.6, minWidth: 230, alignItems: 'flex-end' }]}>
                  <Text style={styles.thText}>ACTIONS</Text>
                </View>
              </View>
            )}

            <View style={styles.invoicesList}>
              {invoicePagination.paginatedData.map((inv) => {
                const isVoided = inv.status === 'voided';
                const isRefunded = inv.status === 'refunded' || inv.returnStatus === 'full';
                const isPartialReturn = inv.returnStatus === 'partial';
                const isRefBill = isInvoiceReference(inv);
                const isRefPending = isRefBill && inv.referencePaymentStatus !== 'paid' && !isVoided && !isRefunded;
                const isRefPaid = isRefBill && inv.referencePaymentStatus === 'paid' && !isVoided && !isRefunded;
                const isClosedShiftLocked = Boolean(findClosedShiftForInvoice(inv, shifts));
                const highRiskFraudFlags = (Array.isArray(inv.fraudFlags) ? inv.fraudFlags : []).filter(
                  (f) => f === 'TEMP_BILL_REDUCED' || f === 'HEAVY_DISCOUNT' || f === 'HEAVY_NEGATIVE_ROUNDOFF'
                );
                const itemsCount = inv.items?.reduce((sum, it) => sum + (it.qty || 1), 0) || 0;
                const itemsPreview = (inv.items || [])
                  .slice(0, 3)
                  .map((it) => `${it.qty}x ${it.name}`)
                  .join(', ');
                const hasMoreItems = (inv.items || []).length > 3;

                if (isMobile) {
                  return (
                    <View
                      key={inv.id}
                      style={[
                        styles.mobileInvoiceCard,
                        isVoided && styles.invoiceRowVoided,
                        isRefunded && styles.invoiceRowRefunded,
                        isPartialReturn && styles.invoiceRowPartial,
                      ]}
                    >
                      {/* Top Row: Left ID & Status; Right Total & Pay Mode */}
                      <View style={styles.mobileCardTopRow}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1 }}>
                          {isVoided ? (
                            <View style={[styles.statusBadge, styles.statusBadgeVoided]}>
                              <Ionicons name="close-circle" size={10} color="#DC2626" />
                              <Text style={[styles.statusBadgeText, styles.statusBadgeTextVoided]}>VOIDED</Text>
                            </View>
                          ) : isRefunded ? (
                            <View style={[styles.statusBadge, styles.statusBadgeRefunded]}>
                              <Ionicons name="return-down-back" size={10} color="#7C3AED" />
                              <Text style={[styles.statusBadgeText, styles.statusBadgeTextRefunded]}>REFUNDED</Text>
                            </View>
                          ) : isPartialReturn ? (
                            <View style={[styles.statusBadge, styles.statusBadgePartial]}>
                              <Ionicons name="alert-circle" size={10} color="#EA580C" />
                              <Text style={[styles.statusBadgeText, styles.statusBadgeTextPartial]}>PARTIAL</Text>
                            </View>
                          ) : isRefPending ? (
                            <View style={[styles.statusBadge, { backgroundColor: '#FEF3C7', borderColor: '#F59E0B' }]}>
                              <Ionicons name="time" size={10} color="#B45309" />
                              <Text style={[styles.statusBadgeText, { color: '#92400E' }]}>REF PENDING</Text>
                            </View>
                          ) : isRefPaid ? (
                            <View style={[styles.statusBadge, styles.statusBadgeSettled]}>
                              <Ionicons name="checkmark-done-circle" size={10} color="#059669" />
                              <Text style={[styles.statusBadgeText, styles.statusBadgeTextSettled]}>REF PAID</Text>
                            </View>
                          ) : (
                            <View style={[styles.statusBadge, styles.statusBadgeSettled]}>
                              <Ionicons name="checkmark-circle" size={10} color="#059669" />
                              <Text style={[styles.statusBadgeText, styles.statusBadgeTextSettled]}>PAID</Text>
                            </View>
                          )}

                          <Text style={styles.rowInvoiceIdText}>#{inv.dailyInvoiceNumber || inv.id}</Text>

                          {(inv.staffAccountId || inv.staffAccountName || inv.payments?.some((p) => p?.type === 'staff_khata')) && (
                            <View style={{ backgroundColor: '#FFEDD5', borderWidth: 1, borderColor: '#EA580C', paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 5 }}>
                              <Text style={{ fontSize: 9.5, fontWeight: '900', color: '#9A3412' }}>
                                KHATA: {inv.staffAccountName || 'Staff'}
                              </Text>
                            </View>
                          )}

                          {isRefBill && (
                            <View style={{ backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#F59E0B', paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 5 }}>
                              <Text style={{ fontSize: 9.5, fontWeight: '900', color: '#92400E' }}>
                                REF: {inv.referenceHeadName || 'Account'}
                              </Text>
                            </View>
                          )}

                          {Boolean(inv.editedAt) && (
                            <View style={{ backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 }}>
                              <Text style={{ fontSize: 9, fontWeight: '900', color: '#92400E' }}>EDITED</Text>
                            </View>
                          )}
                          {isClosedShiftLocked && (
                            <View style={{ backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#94A3B8', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 }}>
                              <Text style={{ fontSize: 8.5, fontWeight: '900', color: '#475569' }}>🔒 CLOSED SHIFT</Text>
                            </View>
                          )}
                          {highRiskFraudFlags.length > 0 && (
                            <View style={{ backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#EF4444', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 }}>
                              <Text style={{ fontSize: 8.5, fontWeight: '900', color: '#B91C1C' }}>
                                ⚠️ {highRiskFraudFlags.includes('TEMP_BILL_REDUCED') ? 'TEMP DROP' : 'HIGH DISC'}
                              </Text>
                            </View>
                          )}

                          <View style={[styles.typeBadgeCompact, {
                            backgroundColor: inv.orderType === 'dine-in' ? '#EFF6FF' : inv.orderType === 'takeaway' ? '#FFFBEB' : '#F5F3FF',
                            borderColor: inv.orderType === 'dine-in' ? '#BFDBFE' : inv.orderType === 'takeaway' ? '#FDE68A' : '#DDD6FE',
                          }]}>
                            <Text style={[styles.typeBadgeCompactText, {
                              color: inv.orderType === 'dine-in' ? '#1E40AF' : inv.orderType === 'takeaway' ? '#B45309' : '#6D28D9',
                            }]}>
                              {inv.orderType === 'dine-in' ? `${inv.tableName || 'Dine-In'} • ${getInvoiceFloor(inv)}` : inv.orderType.toUpperCase()}
                            </Text>
                          </View>
                        </View>

                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={[styles.mobileTotalText, isVoided && styles.rowTotalAmountVoided]}>
                            {canViewRevenue ? `Rs. ${(inv.total || 0).toLocaleString()}` : '••••••'}
                          </Text>
                          <View style={{ flexDirection: 'row', gap: 4, marginTop: 2 }}>
                            {inv.payments?.map((p, idx) => (
                              <View key={idx} style={styles.rowPayModeBadge}>
                                <Text style={styles.rowPayModeText}>{p.type?.toUpperCase()}</Text>
                              </View>
                            ))}
                          </View>
                        </View>
                      </View>

                      {/* Middle Row: Date, Items Count, Staff */}
                      <View style={styles.mobileCardMidRow}>
                        <Text style={styles.mobileMetaText}>
                          {formatDateTime(inv.timeSettled || inv.timePlaced)} • {itemsCount} items
                        </Text>
                        <Text style={styles.mobileMetaSubText} numberOfLines={1}>
                          Server: {formatStaffWithExactRole(inv.orderTakenBy || (inv.server && !inv.server.toLowerCase().includes('pos') ? inv.server : inv.cashier || 'Staff'), 'Order Taker')} • Cashier: {formatStaffWithExactRole(inv.cashier || inv.server || 'Cashier', 'Cashier')}
                          {inv.customer ? ` • ${inv.customer.name}` : ''}
                        </Text>
                      </View>

                      {/* Bottom Row: Actions */}
                      <View style={styles.mobileCardActionRow}>
                        <TouchableOpacity
                          style={styles.mobileActionBtnView}
                          onPress={() => {
                            setSelectedInvoice(inv);
                            setDetailsTab('breakdown');
                          }}
                          activeOpacity={0.8}
                        >
                          <Ionicons name="eye" size={13} color="#52141C" />
                          <Text style={styles.actionBtnViewText}>View Details</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={styles.mobileActionBtnReceipt}
                          onPress={() => handlePrintOrShare(inv)}
                          activeOpacity={0.8}
                        >
                          <Ionicons name="print-outline" size={13} color="#FFFFFF" />
                          <Text style={styles.actionBtnReceiptText}>Receipt</Text>
                        </TouchableOpacity>

                        {isActualAdmin && isRefPending && (
                          <TouchableOpacity
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 4,
                              paddingHorizontal: 9,
                              paddingVertical: 6,
                              borderRadius: 8,
                              backgroundColor: '#059669',
                            }}
                            onPress={() => handleOpenMarkRefPaid(inv)}
                            activeOpacity={0.8}
                          >
                            <Ionicons name="checkmark-circle" size={13} color="#FFFFFF" />
                            <Text style={{ fontSize: 11, fontWeight: '900', color: '#FFFFFF' }}>Mark Paid</Text>
                          </TouchableOpacity>
                        )}

                        {isActualAdmin && !isVoided && (
                          <TouchableOpacity
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 4,
                              paddingHorizontal: 9,
                              paddingVertical: 6,
                              borderRadius: 8,
                              backgroundColor: '#FFFBEB',
                              borderWidth: 1,
                              borderColor: '#F59E0B',
                            }}
                            onPress={() => handleOpenEditInvoiceModal(inv)}
                            activeOpacity={0.8}
                          >
                            <Ionicons name="create-outline" size={13} color="#B45309" />
                            <Text style={{ fontSize: 11, fontWeight: '800', color: '#B45309' }}>Edit</Text>
                          </TouchableOpacity>
                        )}

                        <TouchableOpacity
                          style={styles.actionBtnReview}
                          onPress={() => router.push(`/feedback?invoiceId=${encodeURIComponent(inv.id)}` as any)}
                          activeOpacity={0.8}
                        >
                          <Ionicons name="star" size={12} color="#B45309" />
                          <Text style={styles.actionBtnReviewText}>
                            {inv.feedbackSubmitted ? 'Review' : 'QR Review'}
                          </Text>
                        </TouchableOpacity>

                        {!isVoided && !isRefunded && canProcessReturns && systemSettings.enableReturnsModule !== false && (
                          <TouchableOpacity
                            style={styles.actionBtnReturn}
                            onPress={() => {
                              const targetPath = userRole === 'admin' ? '/admin/returns' : '/manager/returns';
                              router.push(targetPath as any);
                            }}
                            activeOpacity={0.8}
                          >
                            <Ionicons name="return-down-back-outline" size={13} color="#D84315" />
                            <Text style={styles.actionBtnReturnText}>Return</Text>
                          </TouchableOpacity>
                        )}

                        {!isVoided && canVoidInvoice && (
                          <TouchableOpacity
                            style={[styles.actionBtnVoid, { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, width: 'auto' }]}
                            onPress={() => handleOpenVoidModal(inv)}
                            activeOpacity={0.8}
                          >
                            <Ionicons name="close-circle-outline" size={12} color="#DC2626" />
                            <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#DC2626' }}>Cancel</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  );
                }

                // Desktop / Tablet Horizontal Data Strip
                return (
                  <View
                    key={inv.id}
                    style={[
                      styles.invoiceRowCard,
                      isVoided && styles.invoiceRowVoided,
                      isRefunded && styles.invoiceRowRefunded,
                      isPartialReturn && styles.invoiceRowPartial,
                    ]}
                    {...(Platform.OS === 'web' ? ({ className: 'interactive-table-row' } as any) : {})}
                  >
                    {/* 1. Invoice & Status */}
                    <View style={[styles.rowCol, { flex: 2.0, minWidth: 0 }]}>
                      <View style={styles.idAndStatusWrap}>
                        {isVoided ? (
                          <View style={[styles.statusBadge, styles.statusBadgeVoided]}>
                            <Ionicons name="close-circle" size={11} color="#DC2626" />
                            <Text style={[styles.statusBadgeText, styles.statusBadgeTextVoided]}>VOIDED</Text>
                          </View>
                        ) : isRefunded ? (
                          <View style={[styles.statusBadge, styles.statusBadgeRefunded]}>
                            <Ionicons name="return-down-back" size={11} color="#7C3AED" />
                            <Text style={[styles.statusBadgeText, styles.statusBadgeTextRefunded]}>REFUNDED</Text>
                          </View>
                        ) : isPartialReturn ? (
                          <View style={[styles.statusBadge, styles.statusBadgePartial]}>
                            <Ionicons name="alert-circle" size={11} color="#EA580C" />
                            <Text style={[styles.statusBadgeText, styles.statusBadgeTextPartial]}>PARTIAL</Text>
                          </View>
                        ) : isRefPending ? (
                          <View style={[styles.statusBadge, { backgroundColor: '#FEF3C7', borderColor: '#F59E0B' }]}>
                            <Ionicons name="time" size={11} color="#B45309" />
                            <Text style={[styles.statusBadgeText, { color: '#92400E' }]}>REF PENDING</Text>
                          </View>
                        ) : isRefPaid ? (
                          <View style={[styles.statusBadge, styles.statusBadgeSettled]}>
                            <Ionicons name="checkmark-done-circle" size={11} color="#059669" />
                            <Text style={[styles.statusBadgeText, styles.statusBadgeTextSettled]}>REF PAID</Text>
                          </View>
                        ) : (
                          <View style={[styles.statusBadge, styles.statusBadgeSettled]}>
                            <Ionicons name="checkmark-circle" size={11} color="#059669" />
                            <Text style={[styles.statusBadgeText, styles.statusBadgeTextSettled]}>PAID</Text>
                          </View>
                        )}

                        <Text style={styles.rowInvoiceIdText}>#{inv.dailyInvoiceNumber || inv.id}</Text>
                        {Boolean(inv.editedAt) && (
                          <View style={{ backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 }}>
                            <Text style={{ fontSize: 9, fontWeight: '900', color: '#92400E' }}>EDITED</Text>
                          </View>
                        )}
                        {isClosedShiftLocked && (
                          <View style={{ backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#94A3B8', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 }}>
                            <Text style={{ fontSize: 8.5, fontWeight: '900', color: '#475569' }}>🔒 CLOSED SHIFT</Text>
                          </View>
                        )}
                        {highRiskFraudFlags.length > 0 && (
                          <View style={{ backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#EF4444', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 }}>
                            <Text style={{ fontSize: 8.5, fontWeight: '900', color: '#B91C1C' }}>
                              ⚠️ {highRiskFraudFlags.includes('TEMP_BILL_REDUCED') ? 'TEMP DROP' : 'HIGH DISC'}
                            </Text>
                          </View>
                        )}
                      </View>

                      <View style={styles.tableChipRow}>
                        {isRefBill && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#F59E0B', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                            <Ionicons name="ribbon" size={10} color="#B45309" />
                            <Text style={{ fontSize: 10, fontWeight: '900', color: '#92400E' }}>
                              {inv.referenceHeadName || 'Reference'}
                            </Text>
                          </View>
                        )}
                        <View style={[styles.typeBadgeCompact, {
                          backgroundColor: inv.orderType === 'dine-in' ? '#EFF6FF' : inv.orderType === 'takeaway' ? '#FFFBEB' : '#F5F3FF',
                          borderColor: inv.orderType === 'dine-in' ? '#BFDBFE' : inv.orderType === 'takeaway' ? '#FDE68A' : '#DDD6FE',
                        }]}>
                          <Ionicons
                            name={inv.orderType === 'dine-in' ? 'restaurant-outline' : inv.orderType === 'takeaway' ? 'bag-handle-outline' : 'bicycle-outline'}
                            size={11}
                            color={inv.orderType === 'dine-in' ? '#2563EB' : inv.orderType === 'takeaway' ? '#D97706' : '#7C3AED'}
                          />
                          <Text style={[styles.typeBadgeCompactText, {
                            color: inv.orderType === 'dine-in' ? '#1E40AF' : inv.orderType === 'takeaway' ? '#B45309' : '#6D28D9',
                          }]}>
                            {inv.orderType === 'dine-in' ? `${inv.tableName || 'Dine-In'} • ${getInvoiceFloor(inv)}` : inv.orderType.toUpperCase()}
                          </Text>
                        </View>

                        {(inv.feedbackSubmitted || inv.feedback) && (
                          <View style={styles.reviewChipCompact}>
                            <Ionicons name="star" size={10} color="#D97706" />
                            <Text style={styles.reviewChipText}>{inv.feedback?.overallRating || 5}★</Text>
                          </View>
                        )}
                      </View>
                    </View>

                    {/* 2. Date & Time */}
                    <View style={[styles.rowCol, { flex: 1.5, minWidth: 0 }]}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <Ionicons name="calendar-outline" size={12} color="#64748B" />
                        <Text style={styles.rowDateText}>
                          {formatDateTime(inv.timeSettled || inv.timePlaced)}
                        </Text>
                      </View>
                    </View>

                    {/* 3. Staff & Customer */}
                    <View style={[styles.rowCol, { flex: 1.8, minWidth: 0 }]}>
                      <View style={{ gap: 2 }}>
                        <Text style={styles.rowStaffText} numberOfLines={1}>
                          <Text style={styles.rowStaffLabel}>Server: </Text>
                          {formatStaffWithExactRole(inv.orderTakenBy || (inv.server && !inv.server.toLowerCase().includes('pos') ? inv.server : inv.cashier || 'Staff'), 'Order Taker')}
                        </Text>
                        <Text style={styles.rowStaffText} numberOfLines={1}>
                          <Text style={styles.rowStaffLabel}>Cashier: </Text>
                          {formatStaffWithExactRole(inv.cashier || inv.server || 'Cashier', 'Cashier')}
                        </Text>
                        {inv.customer && (
                          <Text style={styles.rowCustomerText} numberOfLines={1}>
                            {inv.customer.name} ({inv.customer.phone})
                          </Text>
                        )}
                      </View>
                    </View>

                    {/* 4. Items */}
                    <View style={[styles.rowCol, { flex: 1.6, minWidth: 0 }]}>
                      <View style={styles.itemsSummaryBadge}>
                        <Ionicons name="fast-food-outline" size={12} color="#52141C" />
                        <Text style={styles.itemsSummaryCount}>{itemsCount} {itemsCount === 1 ? 'item' : 'items'}</Text>
                      </View>
                      <Text style={styles.itemsSummaryPreview} numberOfLines={1}>
                        {itemsPreview}{hasMoreItems ? '...' : ''}
                      </Text>
                    </View>

                    {/* 5. Total & Payment */}
                    <View style={[styles.rowCol, { flex: 1.5, minWidth: 0, alignItems: 'flex-end', paddingRight: 8 }]}>
                      <Text style={[styles.rowTotalAmount, isVoided && styles.rowTotalAmountVoided]}>
                        {canViewRevenue ? `Rs. ${(inv.total || 0).toLocaleString()}` : '••••••'}
                      </Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 5, marginTop: 2 }}>
                        {inv.payments?.map((p, idx) => (
                          <View key={idx} style={styles.rowPayModeBadge}>
                            <Text style={styles.rowPayModeText}>{p.type?.toUpperCase()}</Text>
                          </View>
                        ))}
                        <Text style={styles.rowTaxHint}>
                          {canViewRevenue ? `Tax: Rs. ${(inv.tax || 0).toLocaleString()}` : ''}
                        </Text>
                      </View>
                    </View>

                    {/* 6. Action Buttons */}
                    <View style={[styles.rowCol, styles.desktopActionsCol, { flex: 2.6, minWidth: 230 }]}>
                      {/* View Details Button */}
                      <TouchableOpacity
                        style={styles.actionBtnView}
                        onPress={() => {
                          setSelectedInvoice(inv);
                          setDetailsTab('breakdown');
                        }}
                        activeOpacity={0.75}
                        {...(Platform.OS === 'web' ? ({ className: 'interactive-btn', title: 'View Full Order Details & Items' } as any) : {})}
                      >
                        <Ionicons name="eye" size={14} color="#52141C" />
                        <Text style={styles.actionBtnViewText}>View</Text>
                      </TouchableOpacity>

                      {/* Receipt Button */}
                      <TouchableOpacity
                        style={styles.actionBtnReceipt}
                        onPress={() => handlePrintOrShare(inv)}
                        activeOpacity={0.75}
                        {...(Platform.OS === 'web' ? ({ className: 'interactive-btn', title: 'Print Receipt Slip' } as any) : {})}
                      >
                        <Ionicons name="print-outline" size={13} color="#FFFFFF" />
                        <Text style={styles.actionBtnReceiptText}>Receipt</Text>
                      </TouchableOpacity>

                      {/* Admin Mark Reference Paid Button */}
                      {isActualAdmin && isRefPending && (
                        <TouchableOpacity
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            paddingHorizontal: 9,
                            paddingVertical: 6,
                            borderRadius: 7,
                            backgroundColor: '#059669',
                          }}
                          onPress={() => handleOpenMarkRefPaid(inv)}
                          activeOpacity={0.75}
                          {...(Platform.OS === 'web' ? ({ className: 'interactive-btn', title: 'Mark Reference Bill as Paid (Admin)' } as any) : {})}
                        >
                          <Ionicons name="checkmark-circle" size={13} color="#FFFFFF" />
                          <Text style={{ fontSize: 11, fontWeight: '900', color: '#FFFFFF' }}>Mark Paid</Text>
                        </TouchableOpacity>
                      )}

                      {/* Admin Edit Button */}
                      {isActualAdmin && !isVoided && (
                        <TouchableOpacity
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            paddingHorizontal: 8,
                            paddingVertical: 6,
                            borderRadius: 7,
                            backgroundColor: '#FFFBEB',
                            borderWidth: 1,
                            borderColor: '#F59E0B',
                          }}
                          onPress={() => handleOpenEditInvoiceModal(inv)}
                          activeOpacity={0.75}
                          {...(Platform.OS === 'web' ? ({ className: 'interactive-btn', title: 'Edit Invoice Items, Payment or Discount (Admin)' } as any) : {})}
                        >
                          <Ionicons name="create-outline" size={13} color="#B45309" />
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#B45309' }}>Edit</Text>
                        </TouchableOpacity>
                      )}

                      {/* QR Review Button */}
                      <TouchableOpacity
                        style={styles.actionBtnReview}
                        onPress={() => router.push(`/feedback?invoiceId=${encodeURIComponent(inv.id)}` as any)}
                        activeOpacity={0.75}
                        {...(Platform.OS === 'web' ? ({ className: 'interactive-btn', title: 'Customer Feedback & Review' } as any) : {})}
                      >
                        <Ionicons name="star" size={12} color="#B45309" />
                      </TouchableOpacity>

                      {/* Return Button */}
                      {!isVoided && !isRefunded && canProcessReturns && systemSettings.enableReturnsModule !== false && (
                        <TouchableOpacity
                          style={styles.actionBtnReturn}
                          onPress={() => {
                            const targetPath = userRole === 'admin' ? '/admin/returns' : '/manager/returns';
                            router.push(targetPath as any);
                          }}
                          activeOpacity={0.75}
                          {...(Platform.OS === 'web' ? ({ className: 'interactive-btn', title: 'Process Sales Return / Refund' } as any) : {})}
                        >
                          <Ionicons name="return-down-back-outline" size={13} color="#D84315" />
                        </TouchableOpacity>
                      )}

                      {/* Void / Cancel Button */}
                      {!isVoided && canVoidInvoice && (
                        <TouchableOpacity
                          style={[styles.actionBtnVoid, { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 8, width: 'auto' }]}
                          onPress={() => handleOpenVoidModal(inv)}
                          activeOpacity={0.75}
                          {...(Platform.OS === 'web' ? ({ className: 'interactive-btn', title: 'Cancel / Void Invoice' } as any) : {})}
                        >
                          <Ionicons name="close-circle-outline" size={12} color="#DC2626" />
                          <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#DC2626' }}>Cancel</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>

            <PaginationControl
              currentPage={invoicePagination.currentPage}
              totalPages={invoicePagination.totalPages}
              totalItems={invoicePagination.totalItems}
              pageSize={invoicePagination.pageSize}
              pageSizeOptions={[10, 25, 50, 100]}
              onPageChange={invoicePagination.goToPage}
              onPageSizeChange={invoicePagination.setPageSize}
              itemName="invoices"
            />
          </>
        )}

        <View style={{ height: 60 }} />
      </ScrollView>

      {/* FULL INVOICE DETAILS & THERMAL RECEIPT MODAL */}
      <Modal visible={!!selectedInvoice} transparent animationType="fade">
        <View style={[styles.modalBackdrop, isSmallMobile && { padding: 6 }]}>
          <View style={[styles.modalSheet, isMobile && styles.modalSheetMobile, isSmallMobile && styles.modalSheetSmallMobile]}>
            {selectedInvoice && (
              <>
                {/* Modal Header */}
                <View style={styles.modalTopBar}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <SultanLogo size="xs" variant="circle" width={22} height={22} />
                    <View>
                      <Text style={[styles.modalInvoiceTitle, isSmallMobile && { fontSize: 14 }]}>Invoice #{selectedInvoice.dailyInvoiceNumber || selectedInvoice.id}</Text>
                      <Text style={[styles.modalInvoiceSubtitle, isSmallMobile && { fontSize: 10 }]}>
                        {formatDateTime(selectedInvoice.timeSettled || selectedInvoice.timePlaced)}
                      </Text>
                    </View>
                  </View>

                  <TouchableOpacity
                    onPress={() => setSelectedInvoice(null)}
                    style={styles.modalCloseBtn}
                  >
                    <Ionicons name="close" size={22} color="#1C1C1E" />
                  </TouchableOpacity>
                </View>

                {/* Tab Switcher */}
                <View style={styles.modalTabBar}>
                  <TouchableOpacity
                    style={[styles.modalTabBtn, detailsTab === 'breakdown' && styles.modalTabBtnActive]}
                    onPress={() => setDetailsTab('breakdown')}
                  >
                    <Ionicons
                      name="list-outline"
                      size={16}
                      color={detailsTab === 'breakdown' ? '#4a121a' : '#8E8E93'}
                      style={{ marginRight: 6 }}
                    />
                    <Text style={[styles.modalTabText, detailsTab === 'breakdown' && styles.modalTabTextActive]}>
                      Order Breakdown
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.modalTabBtn, detailsTab === 'thermal' && styles.modalTabBtnActive]}
                    onPress={() => setDetailsTab('thermal')}
                  >
                    <Ionicons
                      name="receipt-outline"
                      size={16}
                      color={detailsTab === 'thermal' ? '#4a121a' : '#8E8E93'}
                      style={{ marginRight: 6 }}
                    />
                    <Text style={[styles.modalTabText, detailsTab === 'thermal' && styles.modalTabTextActive]}>
                      Thermal Slip (80mm)
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Tab Content */}
                <ScrollView style={styles.modalBodyScroll} showsVerticalScrollIndicator={false}>
                  {detailsTab === 'breakdown' ? (
                    <View style={{ gap: 16 }}>
                      {/* Status Banner */}
                      {selectedInvoice.status === 'voided' ? (
                        <View style={styles.voidBannerModal}>
                          <Ionicons name="warning" size={20} color="#C62828" style={{ marginRight: 8 }} />
                          <View style={{ flex: 1 }}>
                            <Text style={styles.voidBannerTitle}>THIS INVOICE WAS VOIDED</Text>
                            <Text style={styles.voidBannerDesc}>
                              Reason: {selectedInvoice.voidReason || 'Cancelled by manager'}
                              {selectedInvoice.voidedBy ? ` • By ${selectedInvoice.voidedBy}` : ''}
                            </Text>
                          </View>
                        </View>
                      ) : (
                        <View style={styles.paidBannerModal}>
                          <Ionicons name="checkmark-circle" size={20} color="#2E7D32" style={{ marginRight: 8 }} />
                          <View style={{ flex: 1 }}>
                            <Text style={styles.paidBannerTitle}>PAYMENT SETTLED & RECORDED</Text>
                            <Text style={styles.paidBannerDesc}>
                              Order fully finalized and synced with central server.
                            </Text>
                          </View>
                        </View>
                      )}

                      {/* Order Context Grid */}
                      <View style={styles.metaDetailCard}>
                        <View style={styles.metaDetailRow}>
                          <Text style={styles.metaDetailKey}>Order Type</Text>
                          <Text style={styles.metaDetailVal}>{selectedInvoice.orderType.toUpperCase()}</Text>
                        </View>
                        {selectedInvoice.tableName && (
                          <View style={styles.metaDetailRow}>
                            <Text style={styles.metaDetailKey}>Table / Zone</Text>
                            <Text style={styles.metaDetailVal}>{selectedInvoice.tableName}</Text>
                          </View>
                        )}
                        {formatInvoiceKotDisplay(selectedInvoice) ? (
                          <View style={styles.metaDetailRow}>
                            <Text style={styles.metaDetailKey}>KOT #</Text>
                            <Text style={styles.metaDetailVal}>{formatInvoiceKotDisplay(selectedInvoice)}</Text>
                          </View>
                        ) : null}
                        <View style={styles.metaDetailRow}>
                          <Text style={styles.metaDetailKey}>Order Taken By</Text>
                          <Text style={styles.metaDetailVal}>
                            {formatStaffWithExactRole(selectedInvoice.orderTakenBy || (selectedInvoice.server && !selectedInvoice.server.toLowerCase().includes('pos') ? selectedInvoice.server : selectedInvoice.cashier || 'Staff'), 'Order Taker')}
                          </Text>
                        </View>
                        <View style={styles.metaDetailRow}>
                          <Text style={styles.metaDetailKey}>Billed By</Text>
                          <Text style={styles.metaDetailVal}>
                            {formatStaffWithExactRole(selectedInvoice.cashier || selectedInvoice.server || 'Cashier', 'Cashier')}
                          </Text>
                        </View>
                        {selectedInvoice.customer && (
                          <>
                            <View style={styles.metaDetailRow}>
                              <Text style={styles.metaDetailKey}>Customer Name</Text>
                              <Text style={styles.metaDetailVal}>{selectedInvoice.customer.name}</Text>
                            </View>
                            <View style={styles.metaDetailRow}>
                              <Text style={styles.metaDetailKey}>Customer Phone</Text>
                              <Text style={styles.metaDetailVal}>{selectedInvoice.customer.phone}</Text>
                            </View>
                            {selectedInvoice.customer.address && (
                              <View style={styles.metaDetailRow}>
                                <Text style={styles.metaDetailKey}>Delivery Address</Text>
                                <Text style={[styles.metaDetailVal, { maxWidth: '60%' }]}>
                                  {selectedInvoice.customer.address}
                                </Text>
                              </View>
                            )}
                          </>
                        )}
                      </View>

                      {/* Itemized Order Table */}
                      <View style={styles.itemizedBox}>
                        <Text style={styles.itemizedBoxTitle}>Order Items Details</Text>
                        <View style={styles.itemizedHeaderRow}>
                          <Text style={[styles.itemizedColText, isSmallMobile && { fontSize: 10 }, { flex: isSmallMobile ? 2.5 : 3 }]}>Item</Text>
                          <Text style={[styles.itemizedColText, isSmallMobile && { fontSize: 10 }, { flex: isSmallMobile ? 0.8 : 1, textAlign: 'center' }]}>Qty</Text>
                          <Text style={[styles.itemizedColText, isSmallMobile && { fontSize: 10 }, { flex: isSmallMobile ? 1.3 : 1.5, textAlign: 'right' }]}>Price</Text>
                          <Text style={[styles.itemizedColText, isSmallMobile && { fontSize: 10 }, { flex: isSmallMobile ? 1.4 : 1.5, textAlign: 'right' }]}>Total</Text>
                        </View>

                        {selectedInvoice.items?.map((item, idx) => (
                          <View key={idx} style={styles.itemizedDataRow}>
                            <View style={{ flex: isSmallMobile ? 2.5 : 3 }}>
                              <Text style={[styles.itemizedItemName, isSmallMobile && { fontSize: 12 }]}>{item.name}</Text>
                              {item.notes ? (
                                <Text style={styles.itemizedItemNotes}>Note: {item.notes}</Text>
                              ) : null}
                            </View>
                            <Text style={[styles.itemizedItemQty, isSmallMobile && { fontSize: 12 }, { flex: isSmallMobile ? 0.8 : 1, textAlign: 'center' }]}>
                              {item.qty}
                            </Text>
                            <Text style={[styles.itemizedItemPrice, isSmallMobile && { fontSize: 11 }, { flex: isSmallMobile ? 1.3 : 1.5, textAlign: 'right' }]}>
                              Rs. {item.price.toLocaleString()}
                            </Text>
                            <Text style={[styles.itemizedItemTotal, isSmallMobile && { fontSize: 12 }, { flex: isSmallMobile ? 1.4 : 1.5, textAlign: 'right' }]}>
                              Rs. {(item.price * item.qty).toLocaleString()}
                            </Text>
                          </View>
                        ))}
                      </View>

                      {/* Financial Bill Calculation */}
                      <View style={styles.calculationCard}>
                        <View style={styles.calcRow}>
                          <Text style={styles.calcKey}>Subtotal</Text>
                          <Text style={styles.calcVal}>Rs. {(selectedInvoice.subTotal || 0).toLocaleString()}</Text>
                        </View>
                        {(selectedInvoice.discount || 0) > 0 && (
                          <View style={styles.calcRow}>
                            <Text style={[styles.calcKey, { color: '#E74C3C' }]}>Discount Given</Text>
                            <Text style={[styles.calcVal, { color: '#E74C3C' }]}>
                              - Rs. {(selectedInvoice.discount || 0).toLocaleString()}
                            </Text>
                          </View>
                        )}
                        {(selectedInvoice.extraCharge || 0) > 0 && (
                          <View style={styles.calcRow}>
                            <Text style={[styles.calcKey, { color: '#B45309' }]}>
                              Extra{selectedInvoice.extraChargeReason ? ` (${selectedInvoice.extraChargeReason})` : ''}
                            </Text>
                            <Text style={[styles.calcVal, { color: '#B45309' }]}>
                              + Rs. {(selectedInvoice.extraCharge || 0).toLocaleString()}
                            </Text>
                          </View>
                        )}
                        <View style={styles.calcRow}>
                          <Text style={styles.calcKey}>GST Tax (16%)</Text>
                          <Text style={styles.calcVal}>Rs. {(selectedInvoice.tax || 0).toLocaleString()}</Text>
                        </View>
                        {Number(selectedInvoice.roundOff || 0) !== 0 && (
                          <View style={styles.calcRow}>
                            <Text style={[styles.calcKey, { color: Number(selectedInvoice.roundOff || 0) < 0 ? '#059669' : '#B45309' }]}>
                              Round Off
                            </Text>
                            <Text style={[styles.calcVal, { color: Number(selectedInvoice.roundOff || 0) < 0 ? '#059669' : '#B45309' }]}>
                              {Number(selectedInvoice.roundOff || 0) < 0 ? '- ' : '+ '}Rs. {Math.abs(Number(selectedInvoice.roundOff || 0)).toLocaleString()}
                            </Text>
                          </View>
                        )}
                        <View style={[styles.calcRow, styles.calcGrandRow]}>
                          <Text style={[styles.calcGrandKey, isSmallMobile && { fontSize: 14 }]}>TOTAL AMOUNT</Text>
                          <Text style={[styles.calcGrandVal, isSmallMobile && { fontSize: 16 }]}>Rs. {(selectedInvoice.total || 0).toLocaleString()}</Text>
                        </View>
                      </View>

                      {/* Reference Account Status Box */}
                      {isInvoiceReference(selectedInvoice) && (
                        <View
                          style={{
                            marginBottom: 14,
                            padding: 12,
                            borderRadius: 12,
                            backgroundColor: selectedInvoice.referencePaymentStatus === 'paid' ? '#ECFDF5' : '#FFFBEB',
                            borderWidth: 1.5,
                            borderColor: selectedInvoice.referencePaymentStatus === 'paid' ? '#10B981' : '#F59E0B',
                            gap: 6,
                          }}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Ionicons
                                name="ribbon"
                                size={17}
                                color={selectedInvoice.referencePaymentStatus === 'paid' ? '#047857' : '#B45309'}
                              />
                              <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A' }}>
                                Reference Head: {selectedInvoice.referenceHeadName || 'Reference Account'}
                              </Text>
                            </View>
                            <View
                              style={{
                                paddingHorizontal: 9,
                                paddingVertical: 3,
                                borderRadius: 999,
                                backgroundColor: selectedInvoice.referencePaymentStatus === 'paid' ? '#059669' : '#D97706',
                              }}
                            >
                              <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#FFFFFF' }}>
                                {selectedInvoice.referencePaymentStatus === 'paid' ? 'PAID / SETTLED' : 'PENDING PAYMENT'}
                              </Text>
                            </View>
                          </View>

                          {selectedInvoice.referenceNote ? (
                            <Text style={{ fontSize: 12, color: '#475569', fontWeight: '600' }}>
                              Ref Note: {selectedInvoice.referenceNote}
                            </Text>
                          ) : null}

                          {selectedInvoice.referencePaymentStatus === 'paid' && (
                            <Text style={{ fontSize: 11.5, color: '#065F46', fontWeight: '700' }}>
                              Settled via {(selectedInvoice.referencePaidMethod || 'cash').toUpperCase()}
                              {selectedInvoice.referencePaidBy ? ` by ${selectedInvoice.referencePaidBy}` : ''}
                              {selectedInvoice.referencePaidAt ? ` on ${formatDateTime(selectedInvoice.referencePaidAt)}` : ''}
                              {selectedInvoice.referencePaidNote ? ` • ${selectedInvoice.referencePaidNote}` : ''}
                            </Text>
                          )}

                          {isActualAdmin && selectedInvoice.status !== 'voided' && (
                            <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                              {selectedInvoice.referencePaymentStatus !== 'paid' ? (
                                <TouchableOpacity
                                  onPress={() => handleOpenMarkRefPaid(selectedInvoice)}
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 6,
                                    backgroundColor: '#059669',
                                    paddingHorizontal: 14,
                                    paddingVertical: 8,
                                    borderRadius: 8,
                                  }}
                                >
                                  <Ionicons name="checkmark-circle" size={15} color="#FFFFFF" />
                                  <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#FFFFFF' }}>
                                    Mark Reference Bill as Paid
                                  </Text>
                                </TouchableOpacity>
                              ) : (
                                <TouchableOpacity
                                  onPress={() => handleRevertRefPending(selectedInvoice)}
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    backgroundColor: '#FFFFFF',
                                    borderWidth: 1,
                                    borderColor: '#F59E0B',
                                    paddingHorizontal: 12,
                                    paddingVertical: 7,
                                    borderRadius: 8,
                                  }}
                                >
                                  <Ionicons name="refresh-outline" size={14} color="#B45309" />
                                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#B45309' }}>
                                    Revert to Pending
                                  </Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          )}
                        </View>
                      )}

                      {/* Payment Receipts Section */}
                      <View style={styles.paymentsSection}>
                        <Text style={styles.itemizedBoxTitle}>Payment Breakdown</Text>
                        {selectedInvoice.payments?.map((p, idx) => (
                          <View key={idx} style={styles.paymentDetailRow}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Ionicons
                                name={
                                  p.type === 'cash'
                                    ? 'cash-outline'
                                    : p.type === 'card'
                                      ? 'card-outline'
                                      : p.type === 'staff_khata'
                                        ? 'person-circle-outline'
                                        : p.type === 'reference'
                                          ? 'ribbon-outline'
                                          : 'phone-portrait-outline'
                                }
                                size={18}
                                color={p.type === 'reference' || p.type === 'staff_khata' ? '#B45309' : '#4a121a'}
                              />
                              <Text style={[styles.paymentMethodName, isSmallMobile && { fontSize: 12 }]}>
                                {p.type === 'staff_khata'
                                  ? `STAFF KHATA (${selectedInvoice.staffAccountName || 'STAFF'})`
                                  : p.type === 'reference'
                                    ? `REFERENCE (${selectedInvoice.referenceHeadName || 'ACCOUNT'})`
                                    : `${p.type.toUpperCase()} PAYMENT`}
                              </Text>
                            </View>
                            <Text style={[styles.paymentAmountVal, isSmallMobile && { fontSize: 13 }]}>Rs. {(p.amount || 0).toLocaleString()}</Text>
                          </View>
                        ))}
                      </View>
                    </View>
                  ) : (
                    /* THERMAL 80MM RECEIPT PREVIEW */
                    <View style={styles.thermalContainer}>
                      {Platform.OS === 'web' && (
                        <style dangerouslySetInnerHTML={{
                          __html: `
                          @media print {
                            body * {
                              visibility: hidden !important;
                            }
                            #thermal-printable-receipt, #thermal-printable-receipt * {
                              visibility: visible !important;
                            }
                            #thermal-printable-receipt {
                              position: fixed !important;
                              left: 0 !important;
                              top: 0 !important;
                              width: 66mm !important;
                              max-width: 66mm !important;
                              margin: 0 !important;
                              padding: 1.5mm 1.5mm 4mm 1mm !important;
                              box-shadow: none !important;
                              border: none !important;
                              background: #fff !important;
                            }
                          }
                        `}} />
                      )}

                      <View nativeID="thermal-printable-receipt" style={[styles.thermalPaper, isSmallMobile && styles.thermalPaperSmallMobile]}>
                        <View style={styles.thermalHeader}>
                          <Image
                            source={{ uri: SULTAN_LOGO_BASE64 }}
                            style={{ width: 145, height: 135, alignSelf: 'center', marginBottom: 4 }}
                            resizeMode="contain"
                          />
                          <Text style={{ fontSize: 14, fontWeight: '700', color: '#000', textAlign: 'center', marginVertical: 2 }}>
                            جہاں ہر مہمان ہے سلطان
                          </Text>
                          <Text style={styles.thermalBrandSub}>{systemSettings.tagline || 'LUXURY DINING & BANQUET'}</Text>
                          {Boolean(systemSettings.address) && <Text style={styles.thermalContactText}>{systemSettings.address}</Text>}
                          {(Boolean(systemSettings.phone) || (Boolean(systemSettings.ntnOrTaxId) && systemSettings.ntnOrTaxId !== '8943120-4')) && (
                            <Text style={styles.thermalContactText}>
                              {systemSettings.phone ? `Tel: ${systemSettings.phone}` : ''}{systemSettings.phone && systemSettings.ntnOrTaxId && systemSettings.ntnOrTaxId !== '8943120-4' ? ' • ' : ''}{systemSettings.ntnOrTaxId && systemSettings.ntnOrTaxId !== '8943120-4' ? `NTN: ${systemSettings.ntnOrTaxId}` : ''}
                            </Text>
                          )}
                        </View>

                        <Text style={[styles.thermalDashedLine, isSmallMobile && { fontSize: 10 }]}>- - - - - - - - - - - - - - - - - - - -</Text>

                        <View style={styles.thermalMetaRow}>
                          <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>INV: #{selectedInvoice.dailyInvoiceNumber || selectedInvoice.id}</Text>
                          <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>
                            {new Date(selectedInvoice.timeSettled || selectedInvoice.timePlaced).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </Text>
                        </View>
                        <View style={styles.thermalMetaRow}>
                          <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>Type: {selectedInvoice.orderType.toUpperCase()}</Text>
                          <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>
                            Date: {new Date(selectedInvoice.timeSettled || selectedInvoice.timePlaced).toLocaleDateString()}
                          </Text>
                        </View>
                        {selectedInvoice.tableName && (
                          <View style={styles.thermalMetaRow}>
                            <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>Table: {selectedInvoice.tableName}</Text>
                          </View>
                        )}
                        {formatInvoiceKotDisplay(selectedInvoice) ? (
                          <View style={styles.thermalMetaRow}>
                            <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>KOT #:</Text>
                            <Text style={[styles.thermalMetaText, { fontWeight: 'bold' }, isSmallMobile && { fontSize: 10 }]}>
                              {formatInvoiceKotDisplay(selectedInvoice)}
                            </Text>
                          </View>
                        ) : null}

                        {/* Order Creator & Cashier Display */}
                        {(() => {
                          const rawCreator = selectedInvoice.orderTakenBy || (selectedInvoice.server && !selectedInvoice.server.toLowerCase().includes('pos') ? selectedInvoice.server : '');
                          const rawCashier = selectedInvoice.cashier || selectedInvoice.server || 'Cashier';
                          const cashierName = formatStaffWithExactRole(rawCashier, 'Cashier');
                          const orderCreator = rawCreator ? formatStaffWithExactRole(rawCreator, 'Order Taker') : cashierName;
                          const isSame = orderCreator === cashierName;

                          if (isSame) {
                            return (
                              <View style={styles.thermalMetaRow}>
                                <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>Billed By:</Text>
                                <Text style={[styles.thermalMetaText, { fontWeight: 'bold' }, isSmallMobile && { fontSize: 10 }]}>{cashierName}</Text>
                              </View>
                            );
                          }
                          return (
                            <>
                              <View style={styles.thermalMetaRow}>
                                <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>Order Taken By:</Text>
                                <Text style={[styles.thermalMetaText, { fontWeight: 'bold' }, isSmallMobile && { fontSize: 10 }]}>{orderCreator}</Text>
                              </View>
                              <View style={styles.thermalMetaRow}>
                                <Text style={[styles.thermalMetaText, isSmallMobile && { fontSize: 10 }]}>Billed By:</Text>
                                <Text style={[styles.thermalMetaText, { fontWeight: 'bold' }, isSmallMobile && { fontSize: 10 }]}>{cashierName}</Text>
                              </View>
                            </>
                          );
                        })()}
                        {selectedInvoice.customer && (
                          <View style={{ marginTop: 4 }}>
                            <Text style={styles.thermalMetaText}>Guest: {selectedInvoice.customer.name}</Text>
                            <Text style={styles.thermalMetaText}>Phone: {selectedInvoice.customer.phone}</Text>
                          </View>
                        )}

                        {selectedInvoice.status === 'voided' && (
                          <View style={{ marginVertical: 6, alignItems: 'center' }}>
                            <Text style={styles.thermalVoidNotice}>*** BILL VOIDED / CANCELLED ***</Text>
                          </View>
                        )}

                        <Text style={[styles.thermalDashedLine, isSmallMobile && { fontSize: 10 }]}>- - - - - - - - - - - - - - - - - - - -</Text>

                        {/* Items Header */}
                        <View style={styles.thermalItemHeader}>
                          <Text style={[styles.thermalCol, isSmallMobile && { fontSize: 10 }, { width: '43%' }]}>Item</Text>
                          <Text style={[styles.thermalCol, isSmallMobile && { fontSize: 10 }, { width: '13%', textAlign: 'center' }]}>Qty</Text>
                          <Text style={[styles.thermalCol, isSmallMobile && { fontSize: 10 }, { width: '21%', textAlign: 'right' }]}>Price</Text>
                          <Text style={[styles.thermalCol, isSmallMobile && { fontSize: 10 }, { width: '23%', textAlign: 'right' }]}>Total</Text>
                        </View>

                        {selectedInvoice.items?.map((item, idx) => (
                          <View key={idx} style={styles.thermalItemRow}>
                            <Text style={[styles.thermalCol, isSmallMobile && { fontSize: 10 }, { width: '43%' }]}>{item.name}</Text>
                            <Text style={[styles.thermalCol, isSmallMobile && { fontSize: 10 }, { width: '13%', textAlign: 'center' }]}>{item.qty}x</Text>
                            <Text style={[styles.thermalCol, isSmallMobile && { fontSize: 10 }, { width: '21%', textAlign: 'right' }]}>
                              {(item.price || 0).toLocaleString()}
                            </Text>
                            <Text style={[styles.thermalCol, isSmallMobile && { fontSize: 10 }, { width: '23%', textAlign: 'right' }]}>
                              {((item.price || 0) * item.qty).toLocaleString()}
                            </Text>
                          </View>
                        ))}

                        <Text style={[styles.thermalDashedLine, isSmallMobile && { fontSize: 10 }]}>- - - - - - - - - - - - - - - - - - - -</Text>

                        <View style={styles.thermalSummaryRow}>
                          <Text style={[styles.thermalSummaryKey, isSmallMobile && { fontSize: 10 }]}>Sub Total:</Text>
                          <Text style={[styles.thermalSummaryVal, isSmallMobile && { fontSize: 10 }]}>Rs. {(selectedInvoice.subTotal || 0).toLocaleString()}</Text>
                        </View>
                        {(selectedInvoice.discount || 0) > 0 && (
                          <View style={styles.thermalSummaryRow}>
                            <Text style={[styles.thermalSummaryKey, isSmallMobile && { fontSize: 10 }]}>Discount:</Text>
                            <Text style={[styles.thermalSummaryVal, isSmallMobile && { fontSize: 10 }]}>- Rs. {(selectedInvoice.discount || 0).toLocaleString()}</Text>
                          </View>
                        )}
                        {(selectedInvoice.extraCharge || 0) > 0 && (
                          <View style={styles.thermalSummaryRow}>
                            <Text style={[styles.thermalSummaryKey, isSmallMobile && { fontSize: 10 }]}>
                              Extra{selectedInvoice.extraChargeReason ? ` (${selectedInvoice.extraChargeReason})` : ''}:
                            </Text>
                            <Text style={[styles.thermalSummaryVal, isSmallMobile && { fontSize: 10 }]}>+ Rs. {(selectedInvoice.extraCharge || 0).toLocaleString()}</Text>
                          </View>
                        )}
                        {(selectedInvoice.tax || 0) > 0 && (
                          <View style={styles.thermalSummaryRow}>
                            <Text style={[styles.thermalSummaryKey, isSmallMobile && { fontSize: 10 }]}>{systemSettings.taxLabel || 'GST Tax'}:</Text>
                            <Text style={[styles.thermalSummaryVal, isSmallMobile && { fontSize: 10 }]}>Rs. {(selectedInvoice.tax || 0).toLocaleString()}</Text>
                          </View>
                        )}

                        <Text style={[styles.thermalDashedLine, isSmallMobile && { fontSize: 10 }]}>================================</Text>

                        <View style={styles.thermalGrandRow}>
                          <Text style={[styles.thermalGrandKey, isSmallMobile && { fontSize: 13 }]}>NET PAYABLE:</Text>
                          <Text style={[styles.thermalGrandVal, isSmallMobile && { fontSize: 14 }]}>Rs. {(selectedInvoice.total || 0).toLocaleString()}</Text>
                        </View>

                        <Text style={[styles.thermalDashedLine, isSmallMobile && { fontSize: 10 }]}>================================</Text>

                        {selectedInvoice.payments?.map((p, idx) => (
                          <View key={idx} style={styles.thermalSummaryRow}>
                            <Text style={[styles.thermalSummaryKey, isSmallMobile && { fontSize: 10 }]}>Paid via {p.type.toUpperCase()}:</Text>
                            <Text style={[styles.thermalSummaryVal, isSmallMobile && { fontSize: 10 }]}>Rs. {(p.amount || 0).toLocaleString()}</Text>
                          </View>
                        ))}

                        <View style={styles.thermalFooter}>
                          <Text style={[styles.thermalFooterText, isSmallMobile && { fontSize: 10 }]}>{systemSettings.footerMessage || 'Thank you for dining with Sultan!'}</Text>
                          <Text style={[styles.thermalFooterSub, isSmallMobile && { fontSize: 8 }]}>We look forward to serving you again.</Text>
                          <Text style={[styles.thermalFooterSub, { fontWeight: '700' }, isSmallMobile && { fontSize: 8 }]}>Powered & Designed by Nizaam Digital Solution</Text>
                        </View>
                      </View>
                    </View>
                  )}
                </ScrollView>

                {/* Modal Action Bar */}
                <View style={[styles.modalActionBar, { flexWrap: 'wrap' }, isSmallMobile && { padding: 10, gap: 8 }]}>
                  <TouchableOpacity
                    style={[styles.modalPrintBtn, isSmallMobile && { paddingVertical: 10 }]}
                    onPress={() => handlePrintOrShare(selectedInvoice)}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="print" size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
                    <Text style={[styles.modalPrintBtnText, isSmallMobile && { fontSize: 13 }]}>Print / Share Receipt</Text>
                  </TouchableOpacity>

                  {isActualAdmin && selectedInvoice.status !== 'voided' && (
                    <TouchableOpacity
                      style={[
                        styles.modalReturnBtn,
                        { backgroundColor: '#FFFBEB', borderColor: '#F59E0B' },
                        isSmallMobile && { paddingVertical: 10, paddingHorizontal: 12 },
                      ]}
                      onPress={() => handleOpenEditInvoiceModal(selectedInvoice)}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="create-outline" size={18} color="#B45309" style={{ marginRight: 4 }} />
                      <Text style={[styles.modalReturnBtnText, { color: '#B45309' }, isSmallMobile && { fontSize: 12 }]}>
                        Edit Invoice
                      </Text>
                    </TouchableOpacity>
                  )}

                  {selectedInvoice.status !== 'voided' && selectedInvoice.status !== 'refunded' && canProcessReturns && systemSettings.enableReturnsModule !== false && (
                    <TouchableOpacity
                      style={[styles.modalReturnBtn, isSmallMobile && { paddingVertical: 10, paddingHorizontal: 12 }]}
                      onPress={() => {
                        setSelectedInvoice(null);
                        const targetPath = userRole === 'admin' ? '/admin/returns' : '/manager/returns';
                        router.push(targetPath as any);
                      }}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="return-down-back" size={18} color="#D84315" style={{ marginRight: 4 }} />
                      <Text style={[styles.modalReturnBtnText, isSmallMobile && { fontSize: 12 }]}>Return / Refund</Text>
                    </TouchableOpacity>
                  )}

                  {selectedInvoice.status !== 'voided' && canVoidInvoice && (
                    <TouchableOpacity
                      style={[styles.modalVoidBtn, isSmallMobile && { paddingVertical: 10, paddingHorizontal: 12 }]}
                      onPress={() => handleOpenVoidModal(selectedInvoice)}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="close-circle-outline" size={18} color="#E74C3C" style={{ marginRight: 4 }} />
                      <Text style={[styles.modalVoidBtnText, isSmallMobile && { fontSize: 12 }]}>Void</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>

      {/* VOID CONFIRMATION MODAL */}
      <Modal visible={voidModalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.voidModalCard}>
            <View style={styles.voidModalHeader}>
              <View style={styles.voidIconWrap}>
                <Ionicons name="warning" size={24} color="#C62828" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.voidModalTitle}>Confirm Void Invoice</Text>
                <Text style={styles.voidModalSub}>
                  Invoice #{invoiceToVoid?.id} • Total: Rs. {(invoiceToVoid?.total || 0).toLocaleString()}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setVoidModalVisible(false)}>
                <Ionicons name="close" size={20} color="#8E8E93" />
              </TouchableOpacity>
            </View>

            <Text style={styles.voidPromptText}>Select or specify reason for voiding this invoice:</Text>

            <View style={styles.reasonPresets}>
              {[
                'Wrong order punched',
                'Guest walked out / cancelled',
                'Duplicate billing entry',
                'Food return / customer dispute',
                'Other',
              ].map((reason) => (
                <TouchableOpacity
                  key={reason}
                  style={[styles.reasonChip, voidReason === reason && styles.reasonChipActive]}
                  onPress={() => setVoidReason(reason)}
                >
                  <Text style={[styles.reasonChipText, voidReason === reason && styles.reasonChipTextActive]}>
                    {reason}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {voidReason === 'Other' && (
              <TextInput
                style={styles.customReasonInput}
                placeholder="Enter specific reason..."
                placeholderTextColor="#8E8E93"
                value={customVoidReason}
                onChangeText={setCustomVoidReason}
              />
            )}

            {(isCancellationPasswordRequired(systemSettings) || systemSettings.requirePinForVoid) && (
              <View style={{ marginTop: 10 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#4a121a', marginBottom: 4 }}>
                  {isCancellationPasswordRequired(systemSettings)
                    ? 'Cancellation Password Required *'
                    : 'Admin / Manager PIN Required *'}
                </Text>
                <TextInput
                  style={[styles.customReasonInput, { marginTop: 0 }]}
                  placeholder={
                    isCancellationPasswordRequired(systemSettings)
                      ? 'Enter Master Cancellation Password (not login PIN)'
                      : 'Enter Admin or Manager PIN'
                  }
                  placeholderTextColor="#8E8E93"
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType={isCancellationPasswordRequired(systemSettings) ? 'default' : 'numeric'}
                  value={voidPinInput}
                  onChangeText={(t) => {
                    setVoidPinInput(t);
                    if (voidPinError) setVoidPinError('');
                  }}
                />
                {Boolean(voidPinError) && (
                  <Text style={{ fontSize: 11.5, color: '#DC2626', fontWeight: '600', marginTop: 4 }}>
                    {voidPinError}
                  </Text>
                )}
              </View>
            )}

            <View style={styles.voidActionRow}>
              <TouchableOpacity
                style={styles.cancelVoidBtn}
                onPress={() => setVoidModalVisible(false)}
              >
                <Text style={styles.cancelVoidBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.confirmVoidBtn}
                onPress={handleConfirmVoid}
              >
                <Text style={styles.confirmVoidBtnText}>Confirm Void</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ======================================================== */}
      {/* ADMIN EDIT INVOICE MODAL (ITEMS, TOTALS, PAYMENT, META)  */}
      {/* ======================================================== */}
      <Modal
        visible={Boolean(editingInvoice)}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingInvoice(null)}
      >
        <View style={styles.modalBackdrop}>
          {editingInvoice && (
            <View
              style={{
                width: isMobile ? '96%' : '90%',
                maxWidth: 780,
                maxHeight: '92%',
                backgroundColor: '#FFFFFF',
                borderRadius: 16,
                overflow: 'hidden',
                borderWidth: 1.5,
                borderColor: '#D4AF37',
              }}
            >
              {/* Header */}
              <View
                style={{
                  backgroundColor: '#4a121a',
                  paddingHorizontal: 18,
                  paddingVertical: 14,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ color: '#F3D179', fontSize: 16, fontWeight: '900' }}>
                    Edit Invoice #{editingInvoice.dailyInvoiceNumber || editingInvoice.id} (Admin)
                  </Text>
                  <Text style={{ color: '#E2E8F0', fontSize: 11.5, marginTop: 2 }}>
                    Original Total: Rs. {Math.round(editingInvoice.total || 0).toLocaleString()} → New Total: Rs.{' '}
                    {editComputedTotal.toLocaleString()}
                  </Text>
                </View>
                <TouchableOpacity onPress={() => setEditingInvoice(null)} style={{ padding: 6 }}>
                  <Ionicons name="close" size={22} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 14 }}>
                {/* 1. ITEMS EDITOR */}
                <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, padding: 12, gap: 9 }}>
                  <Text style={{ fontSize: 13, fontWeight: '900', color: '#4a121a' }}>
                    1. Invoice Items ({editItems.length})
                  </Text>

                  {editItems.map((it, idx) => (
                    <View
                      key={`${it.id || it.name}_${idx}`}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        borderRadius: 9,
                        padding: 8,
                        backgroundColor: '#F8FAFC',
                        flexWrap: 'wrap',
                      }}
                    >
                      <Text style={{ flex: 1, minWidth: 150, fontSize: 12.5, fontWeight: '800', color: '#0F172A' }}>
                        {it.name}
                      </Text>

                      {/* Qty Stepper */}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <TouchableOpacity
                          onPress={() =>
                            setEditItems((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, qty: Math.max(1, Number(item.qty || 1) - 1) } : item
                              )
                            )
                          }
                          style={{
                            width: 26,
                            height: 26,
                            borderRadius: 6,
                            backgroundColor: '#FFFFFF',
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Ionicons name="remove" size={14} color="#334155" />
                        </TouchableOpacity>
                        <Text style={{ minWidth: 26, textAlign: 'center', fontWeight: '900', fontSize: 13, color: '#0F172A' }}>
                          {it.qty}
                        </Text>
                        <TouchableOpacity
                          onPress={() =>
                            setEditItems((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, qty: Number(item.qty || 1) + 1 } : item
                              )
                            )
                          }
                          style={{
                            width: 26,
                            height: 26,
                            borderRadius: 6,
                            backgroundColor: '#FFFFFF',
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Ionicons name="add" size={14} color="#334155" />
                        </TouchableOpacity>
                      </View>

                      {/* Editable Price */}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '700' }}>Rs.</Text>
                        <TextInput
                          style={{
                            width: 72,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            borderRadius: 7,
                            paddingHorizontal: 7,
                            paddingVertical: 4,
                            fontSize: 12.5,
                            fontWeight: '800',
                            color: '#0F172A',
                            backgroundColor: '#FFFFFF',
                            textAlign: 'right',
                          }}
                          keyboardType="numeric"
                          value={String(it.price ?? 0)}
                          onChangeText={(txt) => {
                            const num = Math.max(0, Number(txt.replace(/[^0-9.]/g, '')) || 0);
                            setEditItems((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, price: num } : item))
                            );
                          }}
                        />
                      </View>

                      <Text style={{ minWidth: 74, textAlign: 'right', fontSize: 12.5, fontWeight: '900', color: '#4a121a' }}>
                        Rs. {Math.round(Number(it.price || 0) * Number(it.qty || 1)).toLocaleString()}
                      </Text>

                      <TouchableOpacity
                        onPress={() => setEditItems((prev) => prev.filter((_, i) => i !== idx))}
                        style={{ padding: 5 }}
                      >
                        <Ionicons name="trash-outline" size={16} color="#DC2626" />
                      </TouchableOpacity>
                    </View>
                  ))}

                  {/* Quick Add Menu Item */}
                  <View style={{ gap: 6, marginTop: 4 }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        borderWidth: 1,
                        borderColor: '#CBD5E1',
                        borderRadius: 9,
                        paddingHorizontal: 10,
                        backgroundColor: '#FFFFFF',
                      }}
                    >
                      <Ionicons name="add-circle-outline" size={16} color="#059669" />
                      <TextInput
                        style={{ flex: 1, paddingVertical: 8, fontSize: 12.5, color: '#0F172A' }}
                        value={editMenuSearch}
                        onChangeText={setEditMenuSearch}
                        placeholder="Add item from menu (type dish name)..."
                        placeholderTextColor="#94A3B8"
                      />
                    </View>
                    {editFilteredMenu.length > 0 && (
                      <View
                        style={{
                          borderWidth: 1,
                          borderColor: '#E2E8F0',
                          borderRadius: 9,
                          backgroundColor: '#FFFFFF',
                          overflow: 'hidden',
                        }}
                      >
                        {editFilteredMenu.map((m) => (
                          <TouchableOpacity
                            key={m.id}
                            onPress={() => {
                              setEditItems((prev) => [
                                ...prev,
                                {
                                  id: `${m.id}_${Date.now()}`,
                                  menuItemId: m.id,
                                  name: m.name,
                                  price: Number(m.price || 0),
                                  qty: 1,
                                  station: m.station || 'main',
                                  completed: true,
                                },
                              ]);
                              setEditMenuSearch('');
                            }}
                            style={{
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              paddingHorizontal: 10,
                              paddingVertical: 8,
                              borderBottomWidth: 1,
                              borderBottomColor: '#F1F5F9',
                            }}
                          >
                            <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A' }}>{m.name}</Text>
                            <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#047857' }}>
                              + Rs. {Number(m.price || 0).toLocaleString()}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    )}
                  </View>
                </View>

                {/* 2. CHARGES & PAYMENT */}
                <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, padding: 12, gap: 10 }}>
                  <Text style={{ fontSize: 13, fontWeight: '900', color: '#4a121a' }}>
                    2. Charges, Discount & Payment Method
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {[
                      { label: 'Discount (Rs.)', val: editDiscount, set: setEditDiscount },
                      { label: 'Tax / GST (Rs.)', val: editTax, set: setEditTax },
                      { label: 'Service Charge', val: editServiceCharge, set: setEditServiceCharge },
                      { label: 'Extra Charge', val: editExtraCharge, set: setEditExtraCharge },
                    ].map((f) => (
                      <View key={f.label} style={{ flex: 1, minWidth: 140, gap: 4 }}>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>{f.label}</Text>
                        <TextInput
                          style={{
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            borderRadius: 8,
                            paddingHorizontal: 10,
                            paddingVertical: 7,
                            fontSize: 13,
                            fontWeight: '800',
                            color: '#0F172A',
                            backgroundColor: '#F8FAFC',
                          }}
                          keyboardType="numeric"
                          value={f.val}
                          onChangeText={(t) => f.set(t.replace(/[^0-9.]/g, ''))}
                        />
                      </View>
                    ))}
                  </View>

                  <View style={{ gap: 5 }}>
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Payment Method</Text>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {(['cash', 'card', 'online', 'staff_khata', 'reference'] as const).map((pm) => {
                        const active = editPayMode === pm;
                        return (
                          <TouchableOpacity
                            key={pm}
                            onPress={() => setEditPayMode(pm)}
                            style={{
                              flex: 1,
                              paddingVertical: 9,
                              borderRadius: 9,
                              alignItems: 'center',
                              backgroundColor: active ? '#4a121a' : '#F8FAFC',
                              borderWidth: 1.5,
                              borderColor: active ? '#D4AF37' : '#CBD5E1',
                            }}
                          >
                            <Text style={{ fontSize: 12, fontWeight: '900', color: active ? '#F3D179' : '#334155', textTransform: 'uppercase' }}>
                              {pm}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>

                  {/* Live Totals Bar */}
                  <View
                    style={{
                      backgroundColor: '#FDF2F4',
                      borderWidth: 1,
                      borderColor: '#FBCFE8',
                      borderRadius: 10,
                      padding: 11,
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#4a121a' }}>
                      Subtotal: Rs. {Math.round(editComputedSubTotal).toLocaleString()}
                    </Text>
                    <Text style={{ fontSize: 16, fontWeight: '900', color: '#4a121a' }}>
                      New Total: Rs. {editComputedTotal.toLocaleString()}
                    </Text>
                  </View>
                </View>

                {/* 3. METADATA & AUDIT REASON */}
                <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, padding: 12, gap: 10 }}>
                  <Text style={{ fontSize: 13, fontWeight: '900', color: '#4a121a' }}>
                    3. Order Details & Edit Audit Reason
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {(['dine-in', 'takeaway', 'delivery'] as const).map((ot) => {
                      const active = editOrderType === ot;
                      return (
                        <TouchableOpacity
                          key={ot}
                          onPress={() => setEditOrderType(ot)}
                          style={{
                            flex: 1,
                            paddingVertical: 7,
                            borderRadius: 8,
                            alignItems: 'center',
                            backgroundColor: active ? '#4a121a' : '#F8FAFC',
                            borderWidth: 1,
                            borderColor: active ? '#4a121a' : '#CBD5E1',
                          }}
                        >
                          <Text style={{ fontSize: 11.5, fontWeight: '800', color: active ? '#FFFFFF' : '#475569', textTransform: 'uppercase' }}>
                            {ot}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 150, gap: 4 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Table Name</Text>
                      <TextInput
                        style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12.5, color: '#0F172A' }}
                        value={editTableName}
                        onChangeText={setEditTableName}
                        placeholder="e.g. F-02"
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 150, gap: 4 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Cashier</Text>
                      <TextInput
                        style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12.5, color: '#0F172A' }}
                        value={editCashier}
                        onChangeText={setEditCashier}
                        placeholder="Cashier name"
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 150, gap: 4 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Server / Order Taker</Text>
                      <TextInput
                        style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12.5, color: '#0F172A' }}
                        value={editServer}
                        onChangeText={setEditServer}
                        placeholder="Waiter / Staff"
                      />
                    </View>
                  </View>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 150, gap: 4 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Customer Name</Text>
                      <TextInput
                        style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12.5, color: '#0F172A' }}
                        value={editCustomerName}
                        onChangeText={setEditCustomerName}
                        placeholder="Optional"
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 150, gap: 4 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Customer Phone</Text>
                      <TextInput
                        style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12.5, color: '#0F172A' }}
                        value={editCustomerPhone}
                        onChangeText={setEditCustomerPhone}
                        placeholder="Optional"
                      />
                    </View>
                  </View>

                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Extra Charge Reason / Notes</Text>
                    <TextInput
                      style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12.5, color: '#0F172A' }}
                      value={editNotes}
                      onChangeText={setEditNotes}
                      placeholder="Optional invoice notes"
                    />
                  </View>

                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#B45309' }}>Edit Reason (Saved in Audit Trail)</Text>
                    <TextInput
                      style={{ borderWidth: 1.5, borderColor: '#F59E0B', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12.5, color: '#0F172A', backgroundColor: '#FFFBEB' }}
                      value={editReason}
                      onChangeText={setEditReason}
                      placeholder="e.g. Discount adjusted / Payment mode changed from Cash to Online"
                    />
                  </View>
                </View>

                {/* Existing Edit Audit History (if previously edited) */}
                {Array.isArray(editingInvoice.editHistory) && editingInvoice.editHistory.length > 0 && (
                  <View style={{ borderWidth: 1, borderColor: '#FDE68A', backgroundColor: '#FFFBEB', borderRadius: 10, padding: 10, gap: 4 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#92400E' }}>
                      Previous Edit History ({editingInvoice.editHistory.length})
                    </Text>
                    {editingInvoice.editHistory.map((h, i) => (
                      <Text key={i} style={{ fontSize: 11, color: '#78350F' }}>
                        • {formatDateTime(h.editedAt)} — {h.editedBy}: Rs. {Math.round(h.prevTotal).toLocaleString()} → Rs. {Math.round(h.nextTotal).toLocaleString()}
                        {h.reason ? ` (${h.reason})` : ''}
                      </Text>
                    ))}
                  </View>
                )}
              </ScrollView>

              {/* Footer Buttons */}
              <View
                style={{
                  flexDirection: 'row',
                  gap: 10,
                  padding: 14,
                  borderTopWidth: 1,
                  borderTopColor: '#E2E8F0',
                  backgroundColor: '#F8FAFC',
                }}
              >
                <TouchableOpacity
                  onPress={() => setEditingInvoice(null)}
                  style={{
                    flex: 1,
                    paddingVertical: 11,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: '#CBD5E1',
                    backgroundColor: '#FFFFFF',
                    alignItems: 'center',
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#475569' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleSaveEditedInvoice}
                  style={{
                    flex: 1.6,
                    paddingVertical: 11,
                    borderRadius: 10,
                    backgroundColor: '#15803D',
                    alignItems: 'center',
                    flexDirection: 'row',
                    justifyContent: 'center',
                    gap: 6,
                  }}
                >
                  <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#FFFFFF' }}>
                    Save Invoice Changes
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>

      {/* PENDING BILL QUICK DETAILS MODAL */}
      <Modal
        visible={Boolean(selectedPendingBill)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedPendingBill(null)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(15, 23, 42, 0.58)',
            justifyContent: 'center',
            alignItems: 'center',
            padding: 16,
          }}
        >
          {selectedPendingBill && (
            <View
              style={{
                width: '100%',
                maxWidth: 500,
                maxHeight: '84%',
                backgroundColor: '#FFFFFF',
                borderRadius: 18,
                overflow: 'hidden',
                borderWidth: 1.5,
                borderColor: '#FDBA74',
              }}
            >
              <View
                style={{
                  backgroundColor: '#52141C',
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15.5, fontWeight: '900', color: '#F3D179' }}>
                    {selectedPendingBill.label} • {selectedPendingBill.statusLabel}
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#E2E8F0', marginTop: 2 }}>
                    {selectedPendingBill.floor} • Ref: {selectedPendingBill.invoiceRef} • Server: {selectedPendingBill.server}
                  </Text>
                </View>
                <TouchableOpacity onPress={() => setSelectedPendingBill(null)} style={{ padding: 4 }}>
                  <Ionicons name="close" size={22} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ padding: 14, gap: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#64748B' }}>
                  OPENED: {formatDateTime(selectedPendingBill.openedAt)}
                </Text>
                {selectedPendingBill.items.length === 0 ? (
                  <Text style={{ fontSize: 12.5, color: '#64748B', paddingVertical: 12 }}>
                    No item breakdown attached yet. Open in POS to inspect or settle.
                  </Text>
                ) : (
                  selectedPendingBill.items.map((it, idx) => (
                    <View
                      key={`${it.id}_${idx}`}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingVertical: 7,
                        borderBottomWidth: 1,
                        borderBottomColor: '#F1F5F9',
                        gap: 8,
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F172A' }}>
                          {it.qty}x {it.name}
                        </Text>
                        {it.notes ? (
                          <Text style={{ fontSize: 11, color: '#64748B' }}>Note: {it.notes}</Text>
                        ) : null}
                      </View>
                      <Text style={{ fontSize: 13, fontWeight: '900', color: '#334155' }}>
                        Rs. {Math.round(Number(it.price || 0) * Number(it.qty || 0)).toLocaleString()}
                      </Text>
                    </View>
                  ))
                )}
              </ScrollView>

              <View
                style={{
                  padding: 14,
                  backgroundColor: '#FFF7ED',
                  borderTopWidth: 1,
                  borderTopColor: '#FED7AA',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <View>
                  <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#9A3412' }}>TOTAL PENDING</Text>
                  <Text style={{ fontSize: 18, fontWeight: '900', color: '#C2410C' }}>
                    Rs. {selectedPendingBill.amount.toLocaleString()}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TouchableOpacity
                    onPress={() => setSelectedPendingBill(null)}
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 9,
                      borderRadius: 9,
                      backgroundColor: '#FFFFFF',
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                    }}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#334155' }}>Close</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => {
                      const targetUrl = selectedPendingBill.tableId
                        ? `${posBaseRoute}?tableId=${encodeURIComponent(selectedPendingBill.tableId)}`
                        : posBaseRoute;
                      setSelectedPendingBill(null);
                      router.push(targetUrl as any);
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      paddingHorizontal: 14,
                      paddingVertical: 9,
                      borderRadius: 9,
                      backgroundColor: '#52141C',
                    }}
                  >
                    <Ionicons name="cash-outline" size={15} color="#F3D179" />
                    <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#F3D179' }}>Settle in POS</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          )}
        </View>
      </Modal>
      {/* ADD / EDIT REFERENCE HEAD MODAL (ADMIN / MASTER) */}
      <Modal
        visible={refHeadModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setRefHeadModalVisible(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(15, 23, 42, 0.58)',
            justifyContent: 'center',
            alignItems: 'center',
            padding: 16,
          }}
        >
          <View
            style={{
              width: '100%',
              maxWidth: 480,
              backgroundColor: '#FFFFFF',
              borderRadius: 16,
              overflow: 'hidden',
              borderWidth: 1.5,
              borderColor: '#D4AF37',
            }}
          >
            <View
              style={{
                backgroundColor: '#52141C',
                paddingHorizontal: 18,
                paddingVertical: 14,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="ribbon" size={20} color="#F3D179" />
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#FFFFFF' }}>
                  {editingRefHead ? 'Edit Reference Head' : 'Add Reference Head'}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setRefHeadModalVisible(false)}>
                <Ionicons name="close" size={22} color="#F3D179" />
              </TouchableOpacity>
            </View>

            <View style={{ padding: 16, gap: 12 }}>
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Reference Head Name *</Text>
                <TextInput
                  style={{
                    borderWidth: 1.5,
                    borderColor: '#CBD5E1',
                    borderRadius: 9,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    fontSize: 14,
                    fontWeight: '700',
                    color: '#0F172A',
                    backgroundColor: '#F8FAFC',
                  }}
                  value={refHeadNameInput}
                  onChangeText={setRefHeadNameInput}
                  placeholder="e.g. Malik Sahib, Haji Sahib, Owner Family"
                  placeholderTextColor="#94A3B8"
                />
              </View>

              <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Category / Relation</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {['Owner', 'Partner', 'Management', 'VIP Guest', 'Corporate'].map((preset) => {
                    const active = refHeadRoleInput.trim().toLowerCase() === preset.toLowerCase();
                    return (
                      <TouchableOpacity
                        key={preset}
                        onPress={() => setRefHeadRoleInput(preset)}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 8,
                          backgroundColor: active ? '#52141C' : '#F1F5F9',
                          borderWidth: 1,
                          borderColor: active ? '#D4AF37' : '#CBD5E1',
                        }}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: active ? '#F3D179' : '#334155' }}>
                          {preset}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <TextInput
                  style={{
                    borderWidth: 1,
                    borderColor: '#CBD5E1',
                    borderRadius: 9,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    fontSize: 13,
                    color: '#0F172A',
                  }}
                  value={refHeadRoleInput}
                  onChangeText={setRefHeadRoleInput}
                  placeholder="Custom label (optional)..."
                  placeholderTextColor="#94A3B8"
                />
              </View>

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Phone (Optional)</Text>
                  <TextInput
                    style={{
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                      borderRadius: 9,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      fontSize: 13,
                      color: '#0F172A',
                    }}
                    value={refHeadPhoneInput}
                    onChangeText={setRefHeadPhoneInput}
                    placeholder="03XX-XXXXXXX"
                    placeholderTextColor="#94A3B8"
                  />
                </View>
                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>POS Status</Text>
                  <TouchableOpacity
                    onPress={() => setRefHeadActiveInput((v) => !v)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 9,
                      borderRadius: 9,
                      backgroundColor: refHeadActiveInput ? '#ECFDF5' : '#F1F5F9',
                      borderWidth: 1.5,
                      borderColor: refHeadActiveInput ? '#10B981' : '#94A3B8',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <Ionicons
                      name={refHeadActiveInput ? 'checkmark-circle' : 'pause-circle'}
                      size={15}
                      color={refHeadActiveInput ? '#059669' : '#64748B'}
                    />
                    <Text style={{ fontSize: 12, fontWeight: '900', color: refHeadActiveInput ? '#047857' : '#475569' }}>
                      {refHeadActiveInput ? 'Active' : 'Inactive'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Notes (Optional)</Text>
                <TextInput
                  style={{
                    borderWidth: 1,
                    borderColor: '#CBD5E1',
                    borderRadius: 9,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    fontSize: 13,
                    color: '#0F172A',
                  }}
                  value={refHeadNotesInput}
                  onChangeText={setRefHeadNotesInput}
                  placeholder="Monthly settlement / Owner family reference..."
                  placeholderTextColor="#94A3B8"
                />
              </View>

              <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
                <TouchableOpacity
                  onPress={() => setRefHeadModalVisible(false)}
                  style={{
                    flex: 1,
                    paddingVertical: 11,
                    borderRadius: 10,
                    backgroundColor: '#F1F5F9',
                    alignItems: 'center',
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#475569' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleSaveRefHead}
                  style={{
                    flex: 1.5,
                    paddingVertical: 11,
                    borderRadius: 10,
                    backgroundColor: '#52141C',
                    borderWidth: 1,
                    borderColor: '#D4AF37',
                    alignItems: 'center',
                  }}
                >
                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#F3D179' }}>
                    {editingRefHead ? 'Save Changes' : 'Create Reference Head'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* MARK REFERENCE INVOICE PAID MODAL (ADMIN / MASTER) */}
      <Modal
        visible={Boolean(markPaidInvoice)}
        transparent
        animationType="fade"
        onRequestClose={() => setMarkPaidInvoice(null)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(15, 23, 42, 0.58)',
            justifyContent: 'center',
            alignItems: 'center',
            padding: 16,
          }}
        >
          {markPaidInvoice && (
            <View
              style={{
                width: '100%',
                maxWidth: 460,
                backgroundColor: '#FFFFFF',
                borderRadius: 16,
                overflow: 'hidden',
                borderWidth: 1.5,
                borderColor: '#10B981',
              }}
            >
              <View
                style={{
                  backgroundColor: '#065F46',
                  paddingHorizontal: 18,
                  paddingVertical: 14,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="checkmark-done-circle" size={20} color="#A7F3D0" />
                  <Text style={{ fontSize: 15.5, fontWeight: '900', color: '#FFFFFF' }}>
                    Mark Reference Bill Paid
                  </Text>
                </View>
                <TouchableOpacity onPress={() => setMarkPaidInvoice(null)}>
                  <Ionicons name="close" size={22} color="#A7F3D0" />
                </TouchableOpacity>
              </View>

              <View style={{ padding: 16, gap: 12 }}>
                <View style={{ backgroundColor: '#FFFBEB', borderRadius: 10, padding: 11, borderWidth: 1, borderColor: '#FDE68A' }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#92400E' }}>
                    Invoice #{markPaidInvoice.dailyInvoiceNumber || markPaidInvoice.id} • {markPaidInvoice.referenceHeadName || 'Reference'}
                  </Text>
                  <Text style={{ fontSize: 20, fontWeight: '900', color: '#0F172A', marginTop: 2 }}>
                    Rs. {Math.round(markPaidInvoice.total || 0).toLocaleString()}
                  </Text>
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Payment Received Mode</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
                    {(
                      [
                        { key: 'cash', label: 'Cash Received', icon: 'cash-outline' as const },
                        { key: 'online', label: 'Bank / Online', icon: 'phone-portrait-outline' as const },
                        { key: 'card', label: 'Card', icon: 'card-outline' as const },
                        { key: 'adjustment', label: 'Owner Adjustment', icon: 'ribbon-outline' as const },
                      ] as const
                    ).map((m) => {
                      const active = markPaidMethod === m.key;
                      return (
                        <TouchableOpacity
                          key={m.key}
                          onPress={() => setMarkPaidMethod(m.key)}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            paddingHorizontal: 11,
                            paddingVertical: 8,
                            borderRadius: 8,
                            backgroundColor: active ? '#059669' : '#F8FAFC',
                            borderWidth: 1.5,
                            borderColor: active ? '#059669' : '#CBD5E1',
                          }}
                        >
                          <Ionicons name={m.icon} size={14} color={active ? '#FFFFFF' : '#475569'} />
                          <Text style={{ fontSize: 12, fontWeight: '800', color: active ? '#FFFFFF' : '#334155' }}>
                            {m.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>

                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Settlement Note (Optional)</Text>
                  <TextInput
                    style={{
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                      borderRadius: 9,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      fontSize: 13,
                      color: '#0F172A',
                    }}
                    value={markPaidNote}
                    onChangeText={setMarkPaidNote}
                    placeholder="e.g. Paid by Malik Sahib in office / Bank ref #..."
                    placeholderTextColor="#94A3B8"
                  />
                </View>

                <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                  <TouchableOpacity
                    onPress={() => setMarkPaidInvoice(null)}
                    style={{
                      flex: 1,
                      paddingVertical: 11,
                      borderRadius: 10,
                      backgroundColor: '#F1F5F9',
                      alignItems: 'center',
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#475569' }}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={handleConfirmMarkRefPaid}
                    style={{
                      flex: 1.5,
                      paddingVertical: 11,
                      borderRadius: 10,
                      backgroundColor: '#059669',
                      alignItems: 'center',
                      flexDirection: 'row',
                      justifyContent: 'center',
                      gap: 6,
                    }}
                  >
                    <Ionicons name="checkmark-circle" size={17} color="#FFFFFF" />
                    <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#FFFFFF' }}>
                      Confirm Paid
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          )}
        </View>
      </Modal>

      <CancellationPasswordModal
        visible={isCancelAuthOpen}
        title={cancelPromptConfig?.title || 'Authorize Invoice Cancellation'}
        actionSummary={cancelPromptConfig?.actionSummary}
        confirmLabel={cancelPromptConfig?.confirmLabel}
        onCancel={closeCancelPrompt}
        onVerified={handleCancelAuthVerified}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8F9FA',
  },
  header: {
    backgroundColor: '#4a121a',
    paddingHorizontal: 20,
    paddingVertical: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 5,
    elevation: 4,
  },
  headerMobile: {
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  headerSmallMobile: {
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  backBtn: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    width: 38,
    height: 38,
    borderRadius: 19,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  roleBadge: {
    backgroundColor: '#D5A943',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  roleBadgeText: {
    color: '#4a121a',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  headerSubtitle: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 12,
    marginTop: 2,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  exportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#D5A943',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
  },
  exportBtnText: {
    color: '#4a121a',
    fontWeight: '800',
    fontSize: 13,
  },
  contentScroll: {
    flex: 1,
    padding: 16,
  },
  kpiContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 16,
  },
  kpiCard: {
    flex: 1,
    minWidth: 160,
    backgroundColor: 'rgba(255, 255, 255, 0.9)',
    borderRadius: 14,
    padding: 15,
    borderLeftWidth: 4.5,
    borderWidth: 1.5,
    borderColor: '#E5E5EA',
    ...Platform.select({
      web: {
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.05)',
      } as any,
    }),
    elevation: 3,
  },
  kpiCardEmerald: {
    backgroundColor: 'rgba(236, 253, 245, 0.9)',
    borderColor: 'rgba(16, 185, 129, 0.35)',
    borderLeftColor: '#10B981',
  },
  kpiCardSapphire: {
    backgroundColor: 'rgba(240, 249, 255, 0.9)',
    borderColor: 'rgba(2, 132, 199, 0.35)',
    borderLeftColor: '#0284C7',
  },
  kpiCardAmber: {
    backgroundColor: 'rgba(254, 243, 199, 0.9)',
    borderColor: 'rgba(245, 158, 11, 0.35)',
    borderLeftColor: '#F59E0B',
  },
  kpiCardRuby: {
    backgroundColor: 'rgba(254, 226, 226, 0.9)',
    borderColor: 'rgba(239, 68, 68, 0.35)',
    borderLeftColor: '#EF4444',
  },
  kpiIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  kpiLabel: {
    fontSize: 11,
    color: '#8E8E93',
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  kpiValue: {
    fontSize: 18,
    fontWeight: '800',
    color: '#1C1C1E',
    marginTop: 2,
  },
  kpiSub: {
    fontSize: 11,
    color: '#636366',
    marginTop: 3,
  },
  filterSection: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    marginBottom: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 2,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
    flexWrap: 'wrap',
  },
  searchBox: {
    flex: 1,
    minWidth: 260,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F2F2F7',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 42,
    borderWidth: 1,
    borderColor: '#E5E5EA',
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: '#1C1C1E',
    paddingVertical: 0,
  },
  sortContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF8E1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: '#FFE082',
  },
  sortBtn: {},
  sortBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4a121a',
  },
  filterChipsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  filterLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#8E8E93',
    marginLeft: 4,
  },
  filterChip: {
    backgroundColor: '#F2F2F7',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#E5E5EA',
  },
  filterChipActive: {
    backgroundColor: '#4a121a',
    borderColor: '#4a121a',
  },
  filterChipVoidActive: {
    backgroundColor: '#C62828',
    borderColor: '#C62828',
  },
  filterChipRefundActive: {
    backgroundColor: '#6A1B9A',
    borderColor: '#6A1B9A',
  },
  filterChipText: {
    fontSize: 12,
    color: '#3A3A3C',
    fontWeight: '600',
  },
  filterChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  filterChipVoidTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  filterDivider: {
    width: 1,
    height: 20,
    backgroundColor: '#E5E5EA',
    marginHorizontal: 6,
  },
  resultsCounterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  resultsCountText: {
    fontSize: 13,
    color: '#636366',
  },
  clearFilterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  clearFilterText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#D84315',
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
    padding: 40,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    marginTop: 20,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#1C1C1E',
    marginTop: 12,
  },
  emptySubtitle: {
    fontSize: 13,
    color: '#8E8E93',
    marginTop: 6,
    textAlign: 'center',
  },
  tableHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#52141C',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 10,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#D4AF37',
  },
  thCol: {
    justifyContent: 'center',
    flexShrink: 1,
  },
  thText: {
    fontSize: 10.5,
    fontWeight: '900',
    color: '#F3D179',
    letterSpacing: 0.6,
  },
  invoicesList: {
    gap: 9,
  },
  invoiceRowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderLeftWidth: 4,
    borderLeftColor: '#10B981',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 1,
    ...Platform.select({
      web: {
        transition: 'all 0.15s ease',
      } as any,
    }),
  },
  invoiceRowVoided: {
    borderLeftColor: '#EF4444',
    backgroundColor: '#FEF2F2',
  },
  invoiceRowRefunded: {
    borderLeftColor: '#8B5CF6',
    backgroundColor: '#F5F3FF',
  },
  invoiceRowPartial: {
    borderLeftColor: '#F59E0B',
    backgroundColor: '#FFFBEB',
  },
  rowCol: {
    justifyContent: 'center',
    flexShrink: 1,
  },
  desktopActionsCol: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 6,
    rowGap: 6,
    flexShrink: 0,
  },
  idAndStatusWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 6,
  },
  statusBadgeSettled: {
    backgroundColor: '#DCFCE7',
  },
  statusBadgeVoided: {
    backgroundColor: '#FEE2E2',
  },
  statusBadgeRefunded: {
    backgroundColor: '#EDE9FE',
  },
  statusBadgePartial: {
    backgroundColor: '#FEF3C7',
  },
  statusBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  statusBadgeTextSettled: {
    color: '#059669',
  },
  statusBadgeTextVoided: {
    color: '#DC2626',
  },
  statusBadgeTextRefunded: {
    color: '#7C3AED',
  },
  statusBadgeTextPartial: {
    color: '#D97706',
  },
  rowInvoiceIdText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  tableChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  typeBadgeCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  typeBadgeCompactText: {
    fontSize: 11,
    fontWeight: '700',
  },
  reviewChipCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  reviewChipText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#B45309',
  },
  rowDateText: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  rowStaffText: {
    fontSize: 11.5,
    color: '#334155',
    fontWeight: '600',
  },
  rowStaffLabel: {
    color: '#94A3B8',
    fontWeight: '700',
  },
  rowCustomerText: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '600',
  },
  itemsSummaryBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(82, 20, 28, 0.06)',
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 6,
    alignSelf: 'flex-start',
  },
  itemsSummaryCount: {
    fontSize: 11,
    fontWeight: '700',
    color: '#52141C',
  },
  itemsSummaryPreview: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  rowTotalAmount: {
    fontSize: 15,
    fontWeight: '900',
    color: '#52141C',
  },
  rowTotalAmountVoided: {
    textDecorationLine: 'line-through',
    color: '#EF4444',
  },
  rowPayModeBadge: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 0.8,
    borderColor: '#CBD5E1',
  },
  rowPayModeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#475569',
  },
  rowTaxHint: {
    fontSize: 10,
    color: '#94A3B8',
    fontWeight: '600',
  },
  actionBtnView: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 9,
    paddingVertical: 5.5,
    borderRadius: 7,
    ...Platform.select({
      web: { cursor: 'pointer' } as any,
    }),
  },
  actionBtnViewText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#52141C',
  },
  actionBtnReceipt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#52141C',
    paddingHorizontal: 9,
    paddingVertical: 5.5,
    borderRadius: 7,
    ...Platform.select({
      web: { cursor: 'pointer' } as any,
    }),
  },
  actionBtnReceiptText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  actionBtnReview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 7,
    paddingVertical: 5.5,
    borderRadius: 7,
    ...Platform.select({
      web: { cursor: 'pointer' } as any,
    }),
  },
  actionBtnReviewText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#B45309',
  },
  actionBtnReturn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FFF1F2',
    borderWidth: 1,
    borderColor: '#FECDD3',
    paddingHorizontal: 7,
    paddingVertical: 5.5,
    borderRadius: 7,
    ...Platform.select({
      web: { cursor: 'pointer' } as any,
    }),
  },
  actionBtnReturnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#BE123C',
  },
  actionBtnVoid: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FEE2E2',
    paddingHorizontal: 7,
    paddingVertical: 5.5,
    borderRadius: 7,
    justifyContent: 'center',
    alignItems: 'center',
    ...Platform.select({
      web: { cursor: 'pointer' } as any,
    }),
  },

  /* Mobile card styles */
  mobileInvoiceCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderLeftWidth: 4,
    borderLeftColor: '#10B981',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 2,
    elevation: 1,
  },
  mobileCardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  mobileTotalText: {
    fontSize: 15,
    fontWeight: '900',
    color: '#52141C',
  },
  mobileCardMidRow: {
    gap: 3,
    borderTopWidth: 0.8,
    borderBottomWidth: 0.8,
    borderColor: '#F1F5F9',
    paddingVertical: 5,
  },
  mobileMetaText: {
    fontSize: 11.5,
    color: '#475569',
    fontWeight: '600',
  },
  mobileMetaSubText: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '500',
  },
  mobileCardActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  mobileActionBtnView: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    flex: 1,
    justifyContent: 'center',
  },
  mobileActionBtnReceipt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#52141C',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    flex: 1,
    justifyContent: 'center',
  },

  /* MODAL STYLES */
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalSheet: {
    backgroundColor: '#FFFFFF',
    width: '100%',
    maxWidth: 620,
    maxHeight: '90%',
    borderRadius: 18,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 8,
  },
  modalSheetMobile: {
    maxWidth: '100%',
    maxHeight: '95%',
  },
  modalSheetSmallMobile: {
    maxHeight: '98%',
    borderRadius: 12,
  },
  modalTopBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E5EA',
  },
  modalInvoiceTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: '#1C1C1E',
  },
  modalInvoiceSubtitle: {
    fontSize: 13,
    color: '#64748B',
    fontWeight: '600',
  },
  modalCloseBtn: {
    padding: 4,
  },
  modalTabBar: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E5EA',
    backgroundColor: '#F8F9FA',
  },
  modalTabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  modalTabBtnActive: {
    borderBottomColor: '#4a121a',
    backgroundColor: '#FFFFFF',
  },
  modalTabText: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#64748B',
  },
  modalTabTextActive: {
    color: '#4a121a',
    fontWeight: '800',
  },
  modalBodyScroll: {
    padding: 18,
  },
  voidBannerModal: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFEBEE',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#FFCDD2',
  },
  voidBannerTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#C62828',
  },
  voidBannerDesc: {
    fontSize: 12.5,
    color: '#B71C1C',
    marginTop: 2,
  },
  paidBannerModal: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#E8F5E9',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#C8E6C9',
  },
  paidBannerTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#2E7D32',
  },
  paidBannerDesc: {
    fontSize: 12.5,
    color: '#1B5E20',
    marginTop: 2,
  },
  metaDetailCard: {
    backgroundColor: '#F9FAFB',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    gap: 8,
  },
  metaDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  metaDetailKey: {
    fontSize: 13.5,
    color: '#475569',
    fontWeight: '600',
  },
  metaDetailVal: {
    fontSize: 13.5,
    color: '#1C1C1E',
    fontWeight: '800',
  },
  itemizedBox: {
    borderWidth: 1,
    borderColor: '#E5E5EA',
    borderRadius: 10,
    overflow: 'hidden',
  },
  itemizedBoxTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#1C1C1E',
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  itemizedHeaderRow: {
    flexDirection: 'row',
    backgroundColor: '#F2F2F7',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: '#E5E5EA',
  },
  itemizedColText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#475569',
  },
  itemizedDataRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F2F2F7',
  },
  itemizedItemName: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#1C1C1E',
  },
  itemizedItemNotes: {
    fontSize: 12.5,
    color: '#64748B',
    fontStyle: 'italic',
    marginTop: 2,
  },
  itemizedItemQty: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#1C1C1E',
  },
  itemizedItemPrice: {
    fontSize: 13.5,
    color: '#475569',
  },
  itemizedItemTotal: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#1C1C1E',
  },
  calculationCard: {
    backgroundColor: '#FDFBF7',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#F0E6D2',
    gap: 8,
  },
  calcRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  calcKey: {
    fontSize: 14,
    color: '#475569',
  },
  calcVal: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1C1C1E',
  },
  calcGrandRow: {
    borderTopWidth: 1,
    borderTopColor: '#E0D4BE',
    paddingTop: 8,
    marginTop: 4,
  },
  calcGrandKey: {
    fontSize: 16,
    fontWeight: '800',
    color: '#4a121a',
  },
  calcGrandVal: {
    fontSize: 22,
    fontWeight: '900',
    color: '#4a121a',
  },
  paymentsSection: {
    borderWidth: 1,
    borderColor: '#E5E5EA',
    borderRadius: 10,
    padding: 12,
    gap: 8,
  },
  paymentDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  paymentMethodName: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#1C1C1E',
  },
  paymentAmountVal: {
    fontSize: 16,
    fontWeight: '900',
    color: '#27AE60',
  },

  /* THERMAL PAPER RECEIPT PREVIEW */
  thermalContainer: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  thermalPaper: {
    backgroundColor: '#FFFFFF',
    width: '100%',
    maxWidth: 380,
    padding: 20,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 3,
  },
  thermalPaperSmallMobile: {
    padding: 12,
    borderRadius: 6,
    maxWidth: '100%',
  },
  thermalHeader: {
    alignItems: 'center',
    marginBottom: 8,
  },
  thermalBrandTitle: {
    fontSize: 20,
    fontWeight: '900',
    color: '#1C1C1E',
    letterSpacing: 2,
    textAlign: 'center',
  },
  thermalBrandSub: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748B',
    letterSpacing: 1.5,
    marginTop: 2,
  },
  thermalContactText: {
    fontSize: 12,
    color: '#475569',
    textAlign: 'center',
    marginTop: 2,
  },
  thermalDashedLine: {
    fontSize: 11,
    color: '#8E8E93',
    textAlign: 'center',
    marginVertical: 4,
    letterSpacing: 1,
  },
  thermalMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginVertical: 2,
  },
  thermalMetaText: {
    fontSize: 12.5,
    color: '#1E293B',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  thermalVoidNotice: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#C62828',
    letterSpacing: 1,
  },
  thermalItemHeader: {
    flexDirection: 'row',
    marginVertical: 4,
    paddingBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#EEE',
  },
  thermalItemRow: {
    flexDirection: 'row',
    marginVertical: 2,
  },
  thermalCol: {
    fontSize: 12.5,
    color: '#1E293B',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  thermalSummaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginVertical: 2,
  },
  thermalSummaryKey: {
    fontSize: 12.5,
    color: '#334155',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  thermalSummaryVal: {
    fontSize: 12.5,
    fontWeight: 'bold',
    color: '#0F172A',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  thermalGrandRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginVertical: 4,
  },
  thermalGrandKey: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#111111',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  thermalGrandVal: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#111111',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  thermalFooter: {
    alignItems: 'center',
    marginTop: 16,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#EEE',
  },
  thermalFooterText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#333333',
    textAlign: 'center',
  },
  thermalFooterSub: {
    fontSize: 11,
    color: '#64748B',
    textAlign: 'center',
    marginTop: 3,
  },

  /* MODAL ACTION BAR */
  modalActionBar: {
    flexDirection: 'row',
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: '#E5E5EA',
    backgroundColor: '#FFFFFF',
    gap: 12,
  },
  modalPrintBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#4a121a',
    paddingVertical: 12,
    borderRadius: 10,
  },
  modalPrintBtnText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 14,
  },
  modalVoidBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFEBEE',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#FFCDD2',
  },
  modalVoidBtnText: {
    color: '#C62828',
    fontWeight: '700',
    fontSize: 13,
  },
  modalReturnBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFF3E0',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#FFE0B2',
  },
  modalReturnBtnText: {
    color: '#D84315',
    fontWeight: '700',
    fontSize: 13,
  },

  /* VOID MODAL */
  voidModalCard: {
    backgroundColor: '#FFFFFF',
    width: '100%',
    maxWidth: 440,
    borderRadius: 16,
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 6,
  },
  voidModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 14,
  },
  voidIconWrap: {
    backgroundColor: '#FFEBEE',
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
  },
  voidModalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#1C1C1E',
  },
  voidModalSub: {
    fontSize: 12,
    color: '#8E8E93',
    marginTop: 2,
  },
  voidPromptText: {
    fontSize: 13,
    color: '#3A3A3C',
    fontWeight: '600',
    marginBottom: 10,
  },
  reasonPresets: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 14,
  },
  reasonChip: {
    backgroundColor: '#F2F2F7',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E5E5EA',
  },
  reasonChipActive: {
    backgroundColor: '#FFEBEE',
    borderColor: '#C62828',
  },
  reasonChipText: {
    fontSize: 12,
    color: '#3A3A3C',
    fontWeight: '600',
  },
  reasonChipTextActive: {
    color: '#C62828',
    fontWeight: '700',
  },
  customReasonInput: {
    backgroundColor: '#F9FAFB',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    padding: 10,
    fontSize: 13,
    color: '#1C1C1E',
    marginBottom: 16,
  },
  voidActionRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 10,
  },
  cancelVoidBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#F2F2F7',
  },
  cancelVoidBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#636366',
  },
  confirmVoidBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#C62828',
  },
  confirmVoidBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#FFFFFF',
  },
});
