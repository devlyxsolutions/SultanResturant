import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { BRAND } from '../constants/brand';
import PermissionDeniedScreen from '../components/PermissionDeniedScreen';
import { PaginationBar } from '../components/PaginationBar';
import RoyalDropdown from '../components/RoyalDropdown';
import { broadcastImmediately, getActiveServerHttpUrl } from '../services/syncService';
import { useAuthStore } from '../store/authStore';
import {
  AccountClass,
  ChartAccount,
  JournalEntry,
  JournalEntryKind,
  JournalEntryLine,
  useOpsStore,
} from '../store/opsStore';
import { getJournalEntryLines, printJournalVoucher } from '../utils/journalVoucherPrint';
import { usePlaylandStore } from '../store/playlandStore';
import { useRestaurantStore } from '../store/restaurantStore';
import { useRolePermissions } from '../store/roleStore';
import { useShiftStore } from '../store/shiftStore';
import {
  computeAccountingSnapshot,
  ComputedChartAccountRow,
} from '../utils/accountingEngine';
import {
  buildEmployeeKhataPrintHtml,
  computeEmployeeKhata,
  getEntryTypeDisplay,
} from '../utils/payrollLedgerHelpers';
import { getEffectiveBusinessDayStart, printHtmlDocument } from '../utils/shiftReportHelpers';

type AccountsTab = 'coa' | 'cashbook' | 'vouchers' | 'statements' | 'subledgers';
type PeriodPreset = 'all' | 'today' | 'month';

const CLASS_META: Record<
  AccountClass,
  { title: string; urdu: string; accent: string; bg: string; icon: keyof typeof Ionicons.glyphMap }
> = {
  asset: { title: 'Cash, Bank & Business Assets', urdu: 'کیش، بینک اور اثاثہ جات', accent: '#047857', bg: '#ECFDF5', icon: 'wallet-outline' },
  liability: { title: 'Payables & Pending Dues', urdu: 'واجب الادا قرضے / سپلائرز', accent: '#B45309', bg: '#FFFBEB', icon: 'business-outline' },
  equity: { title: 'Capital & Business Surplus', urdu: 'سرمایہ اور خالص بچت', accent: '#4338CA', bg: '#EEF2FF', icon: 'shield-checkmark-outline' },
  revenue: { title: 'Sales & Revenue Income', urdu: 'سیلز اور آمدنی', accent: '#0369A1', bg: '#F0F9FF', icon: 'trending-up-outline' },
  expense: { title: 'Purchases & Operating Expenses', urdu: 'خریداری اور روزمرہ اخراجات', accent: '#BE123C', bg: '#FFF1F2', icon: 'receipt-outline' },
};

function getAccountIconAndTag(row: ComputedChartAccountRow): {
  icon: keyof typeof Ionicons.glyphMap;
  tagLabel: string;
} {
  if (row.code === '1010') return { icon: 'cash-outline', tagLabel: 'Cash Drawer Balance' };
  if (row.code === '1020') return { icon: 'card-outline', tagLabel: 'Bank / Digital Balance' };
  if (row.code === '1110') return { icon: 'ribbon-outline', tagLabel: 'Pending Receivable' };
  if (row.code === '1120') return { icon: 'people-outline', tagLabel: 'Staff Advance Due' };
  if (row.code === '1210') return { icon: 'cube-outline', tagLabel: 'Stock Value' };
  if (row.code === '1310') return { icon: 'construct-outline', tagLabel: 'Assets Value' };
  if (row.code === '2010') return { icon: 'bus-outline', tagLabel: 'Vendor Payable' };
  if (row.code === '3010') return { icon: 'briefcase-outline', tagLabel: 'Capital Seed' };
  if (row.code === '3020') return { icon: 'sparkles-outline', tagLabel: 'Net Surplus' };
  if (row.code === '4010') return { icon: 'restaurant-outline', tagLabel: 'Restaurant Revenue' };
  if (row.code === '4020') return { icon: 'happy-outline', tagLabel: 'Playland Revenue' };
  if (row.code === '4910') return { icon: 'return-down-back-outline', tagLabel: 'Refunds Deducted' };
  if (row.code === '5010') return { icon: 'cart-outline', tagLabel: 'Procurement Cost' };
  if (row.code === '5200') return { icon: 'alert-circle-outline', tagLabel: 'Breakage Loss' };
  if (row.accountClass === 'expense') return { icon: 'pricetag-outline', tagLabel: 'Expense Total' };
  if (row.accountClass === 'revenue') return { icon: 'cash-outline', tagLabel: 'Income' };
  if (row.accountClass === 'liability') return { icon: 'swap-vertical-outline', tagLabel: 'Payable' };
  return { icon: 'wallet-outline', tagLabel: 'Current Balance' };
}

function mergeByIdPreferLocal<T extends { id?: string }>(serverArr: T[], localArr: T[]): T[] {
  const map = new Map<string, T>();
  for (const s of serverArr || []) {
    if (s?.id) map.set(s.id, s);
  }
  for (const l of localArr || []) {
    if (l?.id && !map.has(l.id)) map.set(l.id, l);
  }
  return Array.from(map.values());
}

export default function AccountsScreen({ backRoute = '/admin/dashboard' }: { backRoute?: string }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isMobile = width < 820;

  const user = useAuthStore((s) => s.user);
  const { can, canViewRevenue } = useRolePermissions();

  // Local Stores
  const localInvoices = useRestaurantStore((s) => s.invoices) || [];
  const localSalesReturns = useRestaurantStore((s) => s.salesReturns) || [];
  const localReferenceHeads = useRestaurantStore((s) => s.referenceHeads) || [];
  const localSalaryPayments = useRestaurantStore((s) => s.salaryPayments) || [];
  const localStaffLedgerEntries = useRestaurantStore((s) => s.staffLedgerEntries) || [];
  const localStaff = useRestaurantStore((s) => s.staff) || [];
  const recordStaffLedgerEntry = useRestaurantStore((s) => s.recordStaffLedgerEntry);
  const localOperationalDayStartAt = useRestaurantStore((s) => s.operationalDayStartAt) || 0;

  const localPlaylandTickets = usePlaylandStore((s) => s.tickets) || [];
  const syncPlaylandFromServer = usePlaylandStore((s) => s.syncFromServer);
  const localShifts = useShiftStore((s) => s.shifts) || [];
  const activeShift = useMemo(() => localShifts.find((sh) => sh && sh.status === 'open') || null, [localShifts]);

  const localExpenses = useOpsStore((s) => s.expenses) || [];
  const localExpenseCategories = useOpsStore((s) => s.expenseCategories) || [];
  const localSuppliers = useOpsStore((s) => s.suppliers) || [];
  const localPurchaseOrders = useOpsStore((s) => s.purchaseOrders) || [];
  const localSupplierPayments = useOpsStore((s) => s.supplierPayments) || [];
  const localCustomerLedgerEntries = useOpsStore((s) => s.customerLedgerEntries) || [];
  const localInventory = useOpsStore((s) => s.inventory) || [];
  const localAssets = useOpsStore((s) => s.assets) || [];
  const localDamageRecords = useOpsStore((s) => s.damageRecords) || [];
  const localJournalEntries = useOpsStore((s) => s.journalEntries) || [];
  const localCustomChartAccounts = useOpsStore((s) => s.customChartAccounts) || [];

  const addJournalEntry = useOpsStore((s) => s.addJournalEntry);
  const deleteJournalEntry = useOpsStore((s) => s.deleteJournalEntry);
  const addChartAccount = useOpsStore((s) => s.addChartAccount);
  const deleteChartAccount = useOpsStore((s) => s.deleteChartAccount);

  // Authoritative Full Server Dataset (prevents 350-invoice / Playland slicing discrepancies!)
  const [serverFullData, setServerFullData] = useState<any>(null);
  const [isSyncingFull, setIsSyncingFull] = useState(false);
  const [lastFullSyncAt, setLastFullSyncAt] = useState<number>(0);

  const fetchFullAccountsData = useCallback(async () => {
    const baseUrl = getActiveServerHttpUrl();
    if (!baseUrl) return;
    setIsSyncingFull(true);
    try {
      const [res] = await Promise.all([
        fetch(`${baseUrl}/api/accounts/full-data?t=${Date.now()}`, { cache: 'no-store' }),
        syncPlaylandFromServer().catch(() => false),
      ]);
      if (res.ok) {
        const json = await res.json();
        if (json && json.success) {
          setServerFullData(json);
          setLastFullSyncAt(Number(json.fetchedAt || Date.now()));
        }
      }
    } catch {
      // Fallback gracefully to local store data if offline
    } finally {
      setIsSyncingFull(false);
    }
  }, [syncPlaylandFromServer]);

  useEffect(() => {
    void fetchFullAccountsData();
  }, [fetchFullAccountsData, localJournalEntries.length, localExpenses.length, localStaffLedgerEntries.length, localSalaryPayments.length, localInvoices.length]);

  // Unified datasets (Authoritative Full Server + any unsynced local additions)
  const mergedData = useMemo(() => {
    if (!serverFullData) {
      return {
        invoices: localInvoices,
        salesReturns: localSalesReturns,
        playlandTickets: localPlaylandTickets,
        shifts: localShifts,
        expenses: localExpenses,
        expenseCategories: localExpenseCategories,
        suppliers: localSuppliers,
        purchaseOrders: localPurchaseOrders,
        supplierPayments: localSupplierPayments,
        customerLedgerEntries: localCustomerLedgerEntries,
        salaryPayments: localSalaryPayments,
        staffLedgerEntries: localStaffLedgerEntries,
        staff: localStaff,
        referenceHeads: localReferenceHeads,
        inventory: localInventory,
        assets: localAssets,
        damageRecords: localDamageRecords,
        journalEntries: localJournalEntries,
        customChartAccounts: localCustomChartAccounts,
        operationalDayStartAt: localOperationalDayStartAt,
      };
    }
    return {
      invoices: mergeByIdPreferLocal(serverFullData.invoices || [], localInvoices),
      salesReturns: mergeByIdPreferLocal(serverFullData.salesReturns || [], localSalesReturns),
      playlandTickets: mergeByIdPreferLocal(serverFullData.playlandTickets || [], localPlaylandTickets),
      shifts: mergeByIdPreferLocal(serverFullData.shifts || [], localShifts),
      expenses: mergeByIdPreferLocal(serverFullData.expenses || [], localExpenses),
      expenseCategories: Array.from(new Set([...(serverFullData.expenseCategories || []), ...localExpenseCategories])),
      suppliers: mergeByIdPreferLocal(serverFullData.suppliers || [], localSuppliers),
      purchaseOrders: mergeByIdPreferLocal(serverFullData.purchaseOrders || [], localPurchaseOrders),
      supplierPayments: mergeByIdPreferLocal(serverFullData.supplierPayments || [], localSupplierPayments),
      customerLedgerEntries: mergeByIdPreferLocal(serverFullData.customerLedgerEntries || [], localCustomerLedgerEntries),
      salaryPayments: mergeByIdPreferLocal(serverFullData.salaryPayments || [], localSalaryPayments),
      staffLedgerEntries: mergeByIdPreferLocal(serverFullData.staffLedgerEntries || [], localStaffLedgerEntries),
      staff: mergeByIdPreferLocal(serverFullData.staff || [], localStaff),
      referenceHeads: mergeByIdPreferLocal(serverFullData.referenceHeads || [], localReferenceHeads),
      inventory: mergeByIdPreferLocal(serverFullData.inventory || [], localInventory),
      assets: mergeByIdPreferLocal(serverFullData.assets || [], localAssets),
      damageRecords: mergeByIdPreferLocal(serverFullData.damageRecords || [], localDamageRecords),
      journalEntries: mergeByIdPreferLocal(serverFullData.journalEntries || [], localJournalEntries),
      customChartAccounts: mergeByIdPreferLocal(serverFullData.customChartAccounts || [], localCustomChartAccounts),
      operationalDayStartAt: Math.max(Number(serverFullData.operationalDayStartAt || 0), localOperationalDayStartAt),
    };
  }, [
    serverFullData,
    localInvoices,
    localSalesReturns,
    localPlaylandTickets,
    localShifts,
    localExpenses,
    localExpenseCategories,
    localSuppliers,
    localPurchaseOrders,
    localSupplierPayments,
    localCustomerLedgerEntries,
    localSalaryPayments,
    localStaffLedgerEntries,
    localStaff,
    localReferenceHeads,
    localInventory,
    localAssets,
    localDamageRecords,
    localJournalEntries,
    localCustomChartAccounts,
    localOperationalDayStartAt,
  ]);

  // UI State
  const [activeTab, setActiveTab] = useState<AccountsTab>('coa');
  const [period, setPeriod] = useState<PeriodPreset>('all');
  const [coaSearch, setCoaSearch] = useState('');
  const [showZeroAccounts, setShowZeroAccounts] = useState(false);
  const [cashbookFilter, setCashbookFilter] = useState<'all' | '1010' | '1020'>('all');
  const [cashbookSearch, setCashbookSearch] = useState('');

  // Journal Voucher Modal (Simple + Multi-Line JV)
  const [jvModalOpen, setJvModalOpen] = useState(false);
  const [jvMode, setJvMode] = useState<'simple' | 'multiline'>('simple');
  const [jvKind, setJvKind] = useState<JournalEntryKind>('cash_to_bank');
  const [jvDebitCode, setJvDebitCode] = useState('1020');
  const [jvCreditCode, setJvCreditCode] = useState('1010');
  const [jvAmount, setJvAmount] = useState('');
  const [jvDate, setJvDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [jvTime, setJvTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [jvDesc, setJvDesc] = useState('');
  const [jvRef, setJvRef] = useState('');
  const [jvError, setJvError] = useState('');
  const [jvLines, setJvLines] = useState<
    { id: string; accountCode: string; debit: string; credit: string; memo: string }[]
  >([
    { id: 'ln-1', accountCode: '1020', debit: '', credit: '', memo: '' },
    { id: 'ln-2', accountCode: '1010', debit: '', credit: '', memo: '' },
  ]);

  // Dedicated Journal Vouchers Tab State
  const [jvSearch, setJvSearch] = useState('');
  const [jvTypeFilter, setJvTypeFilter] = useState<
    'all' | 'transfers' | 'capital' | 'manual' | 'multiline'
  >('all');
  const [jvPage, setJvPage] = useState(1);
  const [jvPageSize, setJvPageSize] = useState(10);

  // New Custom Account Head Modal
  const [coaModalOpen, setCoaModalOpen] = useState(false);
  const [coaName, setCoaName] = useState('');
  const [coaUrdu, setCoaUrdu] = useState('');
  const [coaClass, setCoaClass] = useState<AccountClass>('asset');
  const [coaOpening, setCoaOpening] = useState('0');
  const [coaDesc, setCoaDesc] = useState('');
  const [coaError, setCoaError] = useState('');

  // Staff Khata Ledger Search & Modal State
  const [staffKhataSearch, setStaffKhataSearch] = useState('');
  const [staffKhataFilter, setStaffKhataFilter] = useState<'activity' | 'due' | 'all'>('activity');
  const [staffKhataPage, setStaffKhataPage] = useState(1);
  const [staffKhataPageSize, setStaffKhataPageSize] = useState(15);
  const [cashbookPage, setCashbookPage] = useState(1);
  const [cashbookPageSize, setCashbookPageSize] = useState(20);
  const [selectedKhataStaffId, setSelectedKhataStaffId] = useState<string | null>(null);
  const [khataEntryType, setKhataEntryType] = useState<'advance_repayment' | 'advance' | 'staff_purchase' | 'fine_deduction'>('advance_repayment');
  const [khataAmountInput, setKhataAmountInput] = useState('');
  const [khataMethod, setKhataMethod] = useState<'cash' | 'online'>('cash');
  const [khataNoteInput, setKhataNoteInput] = useState('');
  const [khataFormError, setKhataFormError] = useState('');
  const [khataModalFilter, setKhataModalFilter] = useState<'all' | 'purchases' | 'payments' | 'advances'>('all');
  const [khataModalSearch, setKhataModalSearch] = useState('');

  const [clockTick, setClockTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setClockTick(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const { fromTs, toTs } = useMemo(() => {
    const now = clockTick;
    if (period === 'today') {
      const start = getEffectiveBusinessDayStart({
        activeShift,
        shifts: mergedData.shifts,
        operationalDayStartAt: mergedData.operationalDayStartAt,
        now,
      });
      return { fromTs: start, toTs: Number.MAX_SAFE_INTEGER };
    }
    if (period === 'month') {
      const d = new Date(now);
      const start = new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0).getTime();
      return { fromTs: start, toTs: Number.MAX_SAFE_INTEGER };
    }
    return { fromTs: 0, toTs: Number.MAX_SAFE_INTEGER };
  }, [period, activeShift, mergedData.shifts, mergedData.operationalDayStartAt, clockTick]);

  const snapshot = useMemo(
    () =>
      computeAccountingSnapshot({
        ...mergedData,
        fromTs,
        toTs,
      }),
    [mergedData, fromTs, toTs]
  );

  const staffAdvanceRows = useMemo(() => {
    const q = staffKhataSearch.trim().toLowerCase();
    return mergedData.staff
      .filter((st) => st && st.status !== 'Inactive')
      .map((st) => ({
        staff: st,
        khata: computeEmployeeKhata(st.id, mergedData.staffLedgerEntries, undefined, st.name, mergedData.invoices),
      }))
      .filter((x) => {
        if (q) {
          const hit =
            x.staff.name.toLowerCase().includes(q) ||
            String(x.staff.designation || x.staff.role || '').toLowerCase().includes(q);
          if (!hit) return false;
        }
        if (staffKhataFilter === 'due') return x.khata.outstandingAdvanceBalance > 0;
        if (staffKhataFilter === 'all') return true;
        return x.khata.outstandingAdvanceBalance > 0 || x.khata.entriesNewestFirst.length > 0;
      })
      .sort((a, b) => b.khata.outstandingAdvanceBalance - a.khata.outstandingAdvanceBalance || a.staff.name.localeCompare(b.staff.name));
  }, [mergedData.staff, mergedData.staffLedgerEntries, mergedData.invoices, staffKhataSearch, staffKhataFilter]);

  const staffKhataTotals = useMemo(() => {
    const allRows = mergedData.staff
      .filter((st) => st && st.status !== 'Inactive')
      .map((st) => computeEmployeeKhata(st.id, mergedData.staffLedgerEntries, undefined, st.name, mergedData.invoices));
    return {
      purchases: allRows.reduce((s, r) => s + r.totalPurchasesAllTime, 0),
      advances: allRows.reduce((s, r) => s + r.totalAdvancesAllTime, 0),
      recovered: allRows.reduce((s, r) => s + r.totalRecoveredAllTime, 0),
      due: allRows.reduce((s, r) => s + r.outstandingAdvanceBalance, 0),
    };
  }, [mergedData.staff, mergedData.staffLedgerEntries, mergedData.invoices]);

  const selectedKhataStaffData = useMemo(() => {
    if (!selectedKhataStaffId) return null;
    const member = mergedData.staff.find((s) => s && s.id === selectedKhataStaffId);
    if (!member) return null;
    const khata = computeEmployeeKhata(member.id, mergedData.staffLedgerEntries, undefined, member.name, mergedData.invoices);
    return { member, khata };
  }, [selectedKhataStaffId, mergedData.staff, mergedData.staffLedgerEntries, mergedData.invoices]);

  const handleSaveKhataEntry = () => {
    if (!selectedKhataStaffData) return;
    const amt = Math.round(Number(khataAmountInput || 0));
    if (!amt || amt <= 0) {
      setKhataFormError('Valid amount (Rs. > 0) darj karein.');
      return;
    }
    setKhataFormError('');
    const todayDate = new Date().toISOString().split('T')[0];
    recordStaffLedgerEntry({
      staffId: selectedKhataStaffData.member.id,
      staffName: selectedKhataStaffData.member.name,
      entryType: khataEntryType,
      amount: amt,
      paymentMethod: khataMethod,
      entryDate: todayDate,
      note: khataNoteInput.trim() || undefined,
      recordedBy: user?.name || 'Admin',
      skipAutoExpense: khataEntryType === 'staff_purchase' || khataEntryType === 'advance_repayment' || khataEntryType === 'fine_deduction',
    });
    setKhataAmountInput('');
    setKhataNoteInput('');
    broadcastImmediately();
    setTimeout(() => void fetchFullAccountsData(), 300);
  };

  const handlePrintAllStaffKhata = () => {
    const allNonZero = mergedData.staff
      .filter((st) => st && st.status !== 'Inactive')
      .map((st) => ({ st, k: computeEmployeeKhata(st.id, mergedData.staffLedgerEntries, undefined, st.name, mergedData.invoices) }))
      .filter((x) => x.k.outstandingAdvanceBalance > 0 || x.k.entriesNewestFirst.length > 0)
      .sort((a, b) => b.k.outstandingAdvanceBalance - a.k.outstandingAdvanceBalance);
    const fmt = (n: number) => `Rs. ${Math.round(n || 0).toLocaleString()}`;
    const rows = allNonZero
      .map(
        ({ st, k }) => `<tr>
          <td><b>${st.name}</b><div style="font-size:10px;color:#64748B;">${st.designation || st.role}</div></td>
          <td class="num">${fmt(k.totalPurchasesAllTime)}</td>
          <td class="num">${fmt(k.totalAdvancesAllTime)}</td>
          <td class="num">${fmt(k.totalRecoveredAllTime)}</td>
          <td class="num"><b>${fmt(k.outstandingAdvanceBalance)}</b></td>
        </tr>`
      )
      .join('');
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sultan Staff Khata Report</title><style>
      body{font-family:Arial,sans-serif;padding:20px;color:#0F172A;font-size:12px;}
      h1{color:#52141C;margin:0 0 4px 0;font-size:18px;}
      .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:12px 0;}
      .card{border:1px solid #CBD5E1;border-radius:8px;padding:10px;background:#F8FAFC;}
      .lbl{font-size:10px;color:#64748B;font-weight:700;text-transform:uppercase;}
      .val{font-size:15px;font-weight:900;margin-top:3px;}
      table{width:100%;border-collapse:collapse;margin-top:10px;}
      th{background:#52141C;color:#F3D179;padding:8px;text-align:left;font-size:11px;}
      td{border-bottom:1px solid #E2E8F0;padding:8px;}
      .num{text-align:right;}
    </style></head><body>
      <h1>SULTAN RESTAURANT — HOTEL STAFF KHATA REPORT</h1>
      <div>Generated: ${new Date().toLocaleString()}</div>
      <div class="grid">
        <div class="card"><div class="lbl">POS Purchases</div><div class="val" style="color:#9A3412;">${fmt(staffKhataTotals.purchases)}</div></div>
        <div class="card"><div class="lbl">Cash Advances</div><div class="val">${fmt(staffKhataTotals.advances)}</div></div>
        <div class="card"><div class="lbl">Recovered / Salary Adj</div><div class="val" style="color:#047857;">${fmt(staffKhataTotals.recovered)}</div></div>
        <div class="card"><div class="lbl">Total Staff Balance Due</div><div class="val" style="color:#B45309;">${fmt(staffKhataTotals.due)}</div></div>
      </div>
      <table><thead><tr><th>Employee</th><th class="num">POS Purchases</th><th class="num">Advances</th><th class="num">Recovered</th><th class="num">Balance Due</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" style="text-align:center;color:#64748B;">No staff khata records yet.</td></tr>'}</tbody></table>
    </body></html>`;
    const res = printHtmlDocument(html, 'sultan-all-staff-khata-print');
    if (!res.ok && Platform.OS === 'web') window.alert(res.message);
  };

  const filteredCashBook = useMemo(() => {
    let rows = snapshot.cashBankLedger;
    if (cashbookFilter !== 'all') {
      rows = rows.filter((r) => r.accountCode === cashbookFilter);
    }
    const q = cashbookSearch.trim().toLowerCase();
    if (q) {
      rows = rows.filter(
        (r) =>
          r.description.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q) ||
          (r.voucherRef || '').toLowerCase().includes(q) ||
          (r.by || '').toLowerCase().includes(q)
      );
    }
    return rows.slice(0, 150);
  }, [snapshot.cashBankLedger, cashbookFilter, cashbookSearch]);

  const accountDropdownOptions = useMemo(
    () =>
      snapshot.coaRows.map((a) => ({
        label: a.name,
        value: a.code,
      })),
    [snapshot.coaRows]
  );

  const applyJournalPreset = (kind: JournalEntryKind) => {
    setJvKind(kind);
    if (kind === 'cash_to_bank') {
      setJvDebitCode('1020');
      setJvCreditCode('1010');
      setJvDesc('Cash deposited into Bank Account');
    } else if (kind === 'bank_to_cash') {
      setJvDebitCode('1010');
      setJvCreditCode('1020');
      setJvDesc('Cash withdrawn from Bank for Counter Float');
    } else if (kind === 'owner_capital') {
      setJvDebitCode('1010');
      setJvCreditCode('3010');
      setJvDesc('Owner Capital Investment into Business');
    } else if (kind === 'owner_drawing') {
      setJvDebitCode('3010');
      setJvCreditCode('1010');
      setJvDesc('Owner Drawing / Personal Withdrawal');
    } else {
      setJvDesc('');
    }
  };

  const jvMultiTotals = useMemo(() => {
    let debit = 0;
    let credit = 0;
    for (const ln of jvLines) {
      debit += Math.max(0, Math.round(parseFloat(ln.debit) || 0));
      credit += Math.max(0, Math.round(parseFloat(ln.credit) || 0));
    }
    return { debit, credit, diff: debit - credit, balanced: debit > 0 && debit === credit };
  }, [jvLines]);

  const filteredJournalVouchers = useMemo(() => {
    const q = jvSearch.trim().toLowerCase();
    return (mergedData.journalEntries || []).filter((je: JournalEntry) => {
      if (!je) return false;
      if (jvTypeFilter === 'transfers' && je.entryKind !== 'cash_to_bank' && je.entryKind !== 'bank_to_cash') {
        return false;
      }
      if (jvTypeFilter === 'capital' && je.entryKind !== 'owner_capital' && je.entryKind !== 'owner_drawing') {
        return false;
      }
      if (
        jvTypeFilter === 'manual' &&
        je.entryKind !== 'manual_journal' &&
        je.entryKind !== 'adjustment' &&
        je.entryKind !== 'opening_balance'
      ) {
        return false;
      }
      if (jvTypeFilter === 'multiline' && !(Array.isArray(je.lines) && je.lines.length > 2)) {
        return false;
      }
      if (!q) return true;
      const linesTxt = (je.lines || []).map((l) => `${l.accountCode} ${l.accountName} ${l.memo || ''}`).join(' ');
      const hay = `${je.voucherNo} ${je.entryDate} ${je.debitAccountName} ${je.creditAccountName} ${je.description} ${je.reference || ''} ${je.createdBy || ''} ${linesTxt}`.toLowerCase();
      return hay.includes(q);
    });
  }, [mergedData.journalEntries, jvSearch, jvTypeFilter]);

  const jvTotalPages = Math.max(1, Math.ceil(filteredJournalVouchers.length / jvPageSize));
  const pagedJournalVouchers = useMemo(() => {
    const safePage = Math.min(jvPage, jvTotalPages);
    const start = (safePage - 1) * jvPageSize;
    return filteredJournalVouchers.slice(start, start + jvPageSize);
  }, [filteredJournalVouchers, jvPage, jvPageSize, jvTotalPages]);

  const jvSummaryTotals = useMemo(() => {
    let totalAmount = 0;
    let transfersCount = 0;
    let multiCount = 0;
    for (const je of filteredJournalVouchers) {
      totalAmount += Math.max(0, Number(je.amount || 0));
      if (je.entryKind === 'cash_to_bank' || je.entryKind === 'bank_to_cash') transfersCount += 1;
      if (Array.isArray(je.lines) && je.lines.length > 2) multiCount += 1;
    }
    return { count: filteredJournalVouchers.length, totalAmount, transfersCount, multiCount };
  }, [filteredJournalVouchers]);

  const handleSaveJournal = () => {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(jvDate.trim());
    const tm = /^(\d{1,2}):(\d{2})$/.exec(jvTime.trim());
    const at = dm
      ? new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), tm ? Number(tm[1]) : 12, tm ? Number(tm[2]) : 0, 0).getTime()
      : Date.now();

    if (jvMode === 'multiline') {
      const cleanedLines: JournalEntryLine[] = [];
      for (const ln of jvLines) {
        const dr = Math.max(0, Math.round(parseFloat(ln.debit) || 0));
        const cr = Math.max(0, Math.round(parseFloat(ln.credit) || 0));
        if (dr <= 0 && cr <= 0) continue;
        if (dr > 0 && cr > 0) {
          setJvError('Each line must have either Debit OR Credit (not both).');
          return;
        }
        const acc = snapshot.coaRows.find((a) => a.code === ln.accountCode);
        if (!acc) {
          setJvError('Please select a valid account for every line.');
          return;
        }
        cleanedLines.push({
          accountCode: acc.code,
          accountName: acc.name,
          debit: dr,
          credit: cr,
          memo: ln.memo.trim() || undefined,
        });
      }
      if (cleanedLines.length < 2) {
        setJvError('Multi-line voucher requires at least 2 active lines.');
        return;
      }
      const sumDr = cleanedLines.reduce((s, l) => s + l.debit, 0);
      const sumCr = cleanedLines.reduce((s, l) => s + l.credit, 0);
      if (sumDr <= 0 || sumDr !== sumCr) {
        setJvError(`Debit (Rs. ${sumDr.toLocaleString()}) and Credit (Rs. ${sumCr.toLocaleString()}) must be equal.`);
        return;
      }
      const firstDr = cleanedLines.find((l) => l.debit > 0) || cleanedLines[0];
      const firstCr = cleanedLines.find((l) => l.credit > 0) || cleanedLines[cleanedLines.length - 1];
      const drCount = cleanedLines.filter((l) => l.debit > 0).length;
      const crCount = cleanedLines.filter((l) => l.credit > 0).length;

      addJournalEntry({
        entryDate: jvDate.trim() || new Date().toISOString().split('T')[0],
        entryTime: jvTime.trim() || new Date().toTimeString().slice(0, 5),
        at: Number.isFinite(at) ? at : Date.now(),
        entryKind: jvKind === 'cash_to_bank' || jvKind === 'bank_to_cash' ? 'manual_journal' : jvKind,
        debitAccountCode: firstDr.accountCode,
        debitAccountName: drCount > 1 ? `${firstDr.accountName} (+${drCount - 1} more)` : firstDr.accountName,
        creditAccountCode: firstCr.accountCode,
        creditAccountName: crCount > 1 ? `${firstCr.accountName} (+${crCount - 1} more)` : firstCr.accountName,
        amount: sumDr,
        lines: cleanedLines,
        description: jvDesc.trim() || `Multi-line Journal Voucher (${cleanedLines.length} lines)`,
        reference: jvRef.trim() || undefined,
        createdBy: user?.name || 'Admin',
      });
      broadcastImmediately();
      setJvModalOpen(false);
      setJvLines([
        { id: `ln-${Date.now()}-1`, accountCode: '1020', debit: '', credit: '', memo: '' },
        { id: `ln-${Date.now()}-2`, accountCode: '1010', debit: '', credit: '', memo: '' },
      ]);
      setJvDesc('');
      setJvRef('');
      setJvError('');
      return;
    }

    const amt = Math.round(parseFloat(jvAmount) || 0);
    if (amt <= 0) {
      setJvError('Please enter an amount greater than 0.');
      return;
    }
    if (!jvDebitCode || !jvCreditCode || jvDebitCode === jvCreditCode) {
      setJvError('Receiving and Source accounts must be different.');
      return;
    }
    const drAcc = snapshot.coaRows.find((a) => a.code === jvDebitCode);
    const crAcc = snapshot.coaRows.find((a) => a.code === jvCreditCode);
    if (!drAcc || !crAcc) {
      setJvError('Please select valid accounts.');
      return;
    }

    addJournalEntry({
      entryDate: jvDate.trim() || new Date().toISOString().split('T')[0],
      entryTime: jvTime.trim() || new Date().toTimeString().slice(0, 5),
      at: Number.isFinite(at) ? at : Date.now(),
      entryKind: jvKind,
      debitAccountCode: drAcc.code,
      debitAccountName: drAcc.name,
      creditAccountCode: crAcc.code,
      creditAccountName: crAcc.name,
      amount: amt,
      description: jvDesc.trim() || `${crAcc.name} → ${drAcc.name}`,
      reference: jvRef.trim() || undefined,
      createdBy: user?.name || 'Admin',
    });
    broadcastImmediately();
    setJvModalOpen(false);
    setJvAmount('');
    setJvRef('');
    setJvError('');
  };

  const handleSaveCustomCoa = () => {
    const name = coaName.trim();
    if (!name) {
      setCoaError('Account Name is required.');
      return;
    }
    // Auto-generate clean internal code based on class so owner never has to memorize numbers
    const prefix = coaClass === 'asset' ? '15' : coaClass === 'liability' ? '25' : coaClass === 'equity' ? '35' : coaClass === 'revenue' ? '45' : '55';
    let autoCode = `${prefix}${String(Math.floor(10 + Math.random() * 89))}`;
    while (snapshot.coaRows.some((r) => r.code === autoCode)) {
      autoCode = `${prefix}${String(Math.floor(10 + Math.random() * 89))}`;
    }
    const normalSide: 'debit' | 'credit' =
      coaClass === 'asset' || coaClass === 'expense' ? 'debit' : 'credit';

    addChartAccount({
      code: autoCode,
      name,
      urduName: coaUrdu.trim() || undefined,
      accountClass: coaClass,
      normalSide,
      openingBalance: Math.round(parseFloat(coaOpening) || 0),
      description: coaDesc.trim() || undefined,
      isSystem: false,
      isActive: true,
    });
    broadcastImmediately();
    setCoaModalOpen(false);
    setCoaName('');
    setCoaUrdu('');
    setCoaOpening('0');
    setCoaDesc('');
    setCoaError('');
  };

  const handlePrintStatements = () => {
    const fmt = (n: number) => `Rs. ${Math.round(n || 0).toLocaleString()}`;
    const visibleRows = snapshot.coaRows.filter((r) => showZeroAccounts || r.balance !== 0);
    const coaTrs = visibleRows
      .map(
        (r) => `<tr>
          <td><strong>${r.name}</strong><div style="font-size:10px;color:#64748B;">${r.urduName}</div></td>
          <td>${CLASS_META[r.accountClass].title}</td>
          <td style="text-align:right;font-weight:900;">${fmt(r.balance)}</td>
        </tr>`
      )
      .join('');

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Sultan Accounts Summary</title>
<style>
  * { box-sizing: border-box; font-family: Arial, sans-serif; color: #0F172A; }
  body { padding: 24px; max-width: 920px; margin: 0 auto; }
  h1 { color: #52141C; margin: 0 0 4px; font-size: 20px; }
  .sub { color: #475569; font-size: 12px; margin-bottom: 16px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 18px; }
  .card { border: 1px solid #CBD5E1; border-radius: 8px; padding: 10px; background: #F8FAFC; }
  .lbl { font-size: 10px; font-weight: 800; color: #64748B; text-transform: uppercase; }
  .val { font-size: 16px; font-weight: 900; color: #52141C; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { background: #52141C; color: #F3D179; text-align: left; padding: 8px; }
  td { border-bottom: 1px solid #E2E8F0; padding: 8px; }
</style></head><body>
  <h1>SULTAN RESTAURANT — ACCOUNTS & BALANCES REPORT</h1>
  <div class="sub">Scope: ${period.toUpperCase()} • Bills Synced: ${mergedData.invoices.length} • Generated: ${new Date().toLocaleString()}</div>
  <div class="grid">
    <div class="card"><div class="lbl">Cash + Bank Balance</div><div class="val">${fmt(snapshot.balances.liquidFunds)}</div></div>
    <div class="card"><div class="lbl">Net Operating Profit</div><div class="val">${fmt(snapshot.pnl.netOperatingProfit)}</div></div>
    <div class="card"><div class="lbl">Receivables (Ref + Staff)</div><div class="val">${fmt(snapshot.balances.accountsReceivableRef + snapshot.balances.staffAdvancesReceivable)}</div></div>
    <div class="card"><div class="lbl">Supplier Payables</div><div class="val">${fmt(snapshot.balances.supplierPayables)}</div></div>
  </div>
  <table>
    <thead><tr><th>Account Head</th><th>Category</th><th style="text-align:right;">Balance</th></tr></thead>
    <tbody>${coaTrs}</tbody>
  </table>
</body></html>`;
    printHtmlDocument(html, `Sultan_Accounts_${period}`);
  };

  if (user?.role !== 'admin' && (!can('canAccessExpenses') && !can('canAccessReports'))) {
    return (
      <PermissionDeniedScreen
        moduleName="Accounts & Ledger"
        urduModuleName="اکاؤنٹس اور کھاتہ"
        requiredPermission="canAccessExpenses"
        backRoute={backRoute}
      />
    );
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, isMobile && { padding: 12 }]}
      showsVerticalScrollIndicator={false}
    >
      {/* Top Executive Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace(backRoute as any))}
        >
          <Ionicons name="arrow-back" size={20} color={BRAND.ink} />
        </TouchableOpacity>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text style={styles.title}>Accounts & Khata • اکاؤنٹس کھاتہ</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3, flexWrap: 'wrap' }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                backgroundColor: serverFullData ? '#ECFDF5' : '#FEF3C7',
                borderWidth: 1,
                borderColor: serverFullData ? '#A7F3D0' : '#FDE68A',
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: 999,
              }}
            >
              {isSyncingFull ? (
                <ActivityIndicator size="small" color="#047857" />
              ) : (
                <Ionicons name={serverFullData ? 'checkmark-circle' : 'cloud-offline-outline'} size={12} color={serverFullData ? '#047857' : '#B45309'} />
              )}
              <Text style={{ fontSize: 10.5, fontWeight: '800', color: serverFullData ? '#065F46' : '#92400E' }}>
                {serverFullData ? 'Full Server Synced' : 'Local Mode'} • {mergedData.invoices.length.toLocaleString()} Bills • {mergedData.playlandTickets.length} Playland • {mergedData.shifts.length} Shifts
                {lastFullSyncAt ? ` • ${new Date(lastFullSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
              </Text>
            </View>
          </View>
        </View>
        <View style={styles.headerBtns}>
          <TouchableOpacity
            style={styles.refreshBtn}
            onPress={() => void fetchFullAccountsData()}
            disabled={isSyncingFull}
          >
            <Ionicons name="sync-outline" size={15} color="#047857" />
            <Text style={styles.refreshBtnText}>{isSyncingFull ? 'Syncing...' : 'Sync Server'}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.primaryGoldBtn}
            onPress={() => {
              applyJournalPreset('cash_to_bank');
              setJvError('');
              setJvModalOpen(true);
            }}
          >
            <Ionicons name="swap-horizontal" size={16} color="#24050A" />
            <Text style={styles.primaryGoldBtnText}>+ Transfer / Capital</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.secondaryBurgundyBtn}
            onPress={() => {
              setCoaError('');
              setCoaModalOpen(true);
            }}
          >
            <Ionicons name="add-circle-outline" size={16} color="#F3D179" />
            <Text style={styles.secondaryBurgundyBtnText}>+ Account Head</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.printBtn} onPress={handlePrintStatements}>
            <Ionicons name="print-outline" size={16} color="#52141C" />
            <Text style={styles.printBtnText}>Print</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Period Selector */}
      <View style={styles.periodBar}>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {[
              { id: 'all', label: 'All Time (Full Khata)' },
              { id: 'month', label: 'Current Month' },
              { id: 'today', label: 'Today / Active Shift' },
            ].map((p) => {
              const active = period === p.id;
              return (
                <TouchableOpacity
                  key={p.id}
                  onPress={() => setPeriod(p.id as PeriodPreset)}
                  style={[styles.periodPill, active && styles.periodPillActive]}
                >
                  <Text style={[styles.periodPillText, active && styles.periodPillTextActive]}>{p.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {activeTab === 'coa' && (
            <TouchableOpacity
              onPress={() => setShowZeroAccounts((p) => !p)}
              style={[styles.periodPill, showZeroAccounts && { backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#F59E0B' }]}
            >
              <Text style={[styles.periodPillText, showZeroAccounts && { color: '#92400E' }]}>
                {showZeroAccounts ? 'Showing All (Including Rs. 0)' : 'Show Empty Rs. 0 Accounts'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* 4 Financial Position KPIs */}
      <View style={styles.kpiGrid}>
        <View style={[styles.kpiCard, { borderLeftColor: '#059669' }]}>
          <Text style={styles.kpiLbl}>CASH IN HAND + DRAWERS</Text>
          <Text style={[styles.kpiVal, { color: '#047857' }]}>
            {canViewRevenue ? `Rs. ${snapshot.balances.cashInHand.toLocaleString()}` : '••••••'}
          </Text>
          <Text style={styles.kpiHint}>
            Bank / Card / Online: {canViewRevenue ? `Rs. ${snapshot.balances.bankAndDigital.toLocaleString()}` : '••••••'}
          </Text>
        </View>

        <View style={[styles.kpiCard, { borderLeftColor: '#0369A1' }]}>
          <Text style={styles.kpiLbl}>RECEIVABLES (REF + STAFF)</Text>
          <Text style={[styles.kpiVal, { color: '#0369A1' }]}>
            {canViewRevenue
              ? `Rs. ${(snapshot.balances.accountsReceivableRef + snapshot.balances.staffAdvancesReceivable).toLocaleString()}`
              : '••••••'}
          </Text>
          <Text style={styles.kpiHint}>
            Reference: Rs. {snapshot.balances.accountsReceivableRef.toLocaleString()} • Staff Adv: Rs. {snapshot.balances.staffAdvancesReceivable.toLocaleString()}
          </Text>
        </View>

        <View style={[styles.kpiCard, { borderLeftColor: '#D97706' }]}>
          <Text style={styles.kpiLbl}>SUPPLIERS PAYABLE</Text>
          <Text style={[styles.kpiVal, { color: '#B45309' }]}>
            {canViewRevenue ? `Rs. ${snapshot.balances.supplierPayables.toLocaleString()}` : '••••••'}
          </Text>
          <Text style={styles.kpiHint}>
            Stock Valuation: Rs. {snapshot.balances.inventoryValuation.toLocaleString()}
          </Text>
        </View>

        <View style={[styles.kpiCard, { borderLeftColor: snapshot.pnl.netOperatingProfit >= 0 ? '#52141C' : '#DC2626' }]}>
          <Text style={styles.kpiLbl}>NET OPERATING PROFIT</Text>
          <Text style={[styles.kpiVal, { color: snapshot.pnl.netOperatingProfit >= 0 ? '#52141C' : '#DC2626' }]}>
            {canViewRevenue ? `Rs. ${snapshot.pnl.netOperatingProfit.toLocaleString()}` : '••••••'}
          </Text>
          <Text style={styles.kpiHint}>
            Revenue: Rs. {snapshot.pnl.netRevenue.toLocaleString()} • Expenses: Rs. {snapshot.pnl.opexTotal.toLocaleString()}
          </Text>
        </View>
      </View>

      {/* Main Module Tabs */}
      <View style={styles.tabBar}>
        {[
          { key: 'coa', label: '1. Account Heads', icon: 'list-outline' },
          { key: 'cashbook', label: `2. Cash & Bank Book (${filteredCashBook.length})`, icon: 'book-outline' },
          { key: 'vouchers', label: `3. Journal Vouchers (${mergedData.journalEntries.length})`, icon: 'document-text-outline' },
          { key: 'statements', label: '4. Profit & Balance Sheet', icon: 'stats-chart-outline' },
          { key: 'subledgers', label: '5. Staff Khata & Ledgers', icon: 'people-outline' },
        ].map((t) => {
          const active = activeTab === t.key;
          return (
            <TouchableOpacity
              key={t.key}
              onPress={() => setActiveTab(t.key as AccountsTab)}
              style={[styles.tabBtn, active && styles.tabBtnActive]}
            >
              <Ionicons name={t.icon as any} size={16} color={active ? '#F3D179' : '#475569'} />
              <Text style={[styles.tabBtnText, active && styles.tabBtnTextActive]}>{t.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* ================================================================ */}
      {/* TAB 1: CLEAN ACCOUNT HEADS (NO ROBOTIC CODE NUMBERS OR JARGON!) */}
      {/* ================================================================ */}
      {activeTab === 'coa' && (
        <View style={{ gap: 14 }}>
          <View style={styles.searchBox}>
            <Ionicons name="search" size={17} color="#64748B" />
            <TextInput
              style={{ flex: 1, fontSize: 13, fontWeight: '600', color: '#0F172A' }}
              value={coaSearch}
              onChangeText={setCoaSearch}
              placeholder="Search any Account Head (e.g. Cash, Bank, Reference, Groceries, Salary)..."
              placeholderTextColor="#94A3B8"
            />
            {coaSearch.length > 0 && (
              <TouchableOpacity onPress={() => setCoaSearch('')}>
                <Ionicons name="close-circle" size={17} color="#94A3B8" />
              </TouchableOpacity>
            )}
          </View>

          {(['asset', 'liability', 'equity', 'revenue', 'expense'] as AccountClass[]).map((cls) => {
            const meta = CLASS_META[cls];
            const q = coaSearch.trim().toLowerCase();
            const rows = snapshot.byClass[cls].filter((r) => {
              if (!showZeroAccounts && !q && r.balance === 0) return false;
              if (!q) return true;
              return (
                r.name.toLowerCase().includes(q) ||
                r.urduName.toLowerCase().includes(q) ||
                r.subGroup.toLowerCase().includes(q) ||
                (r.description || '').toLowerCase().includes(q)
              );
            });
            if (rows.length === 0) return null;

            return (
              <View key={cls} style={styles.card}>
                <View style={[styles.coaClassHeader, { backgroundColor: meta.bg }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Ionicons name={meta.icon} size={17} color={meta.accent} />
                    <Text style={[styles.coaClassTitle, { color: meta.accent }]}>
                      {meta.title} • {meta.urdu}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: meta.accent }}>
                    {rows.length} {rows.length === 1 ? 'Head' : 'Heads'}
                  </Text>
                </View>

                {rows.map((r: ComputedChartAccountRow) => {
                  const rowMeta = getAccountIconAndTag(r);
                  return (
                    <View key={r.code} style={styles.coaRow}>
                      <View style={[styles.accIconOrb, { backgroundColor: meta.bg, borderColor: meta.accent }]}>
                        <Ionicons name={rowMeta.icon} size={18} color={meta.accent} />
                      </View>

                      <View style={{ flex: 1, minWidth: 200, alignItems: 'flex-start' }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Text style={styles.coaAccName}>{r.name}</Text>
                          {Boolean(r.urduName) && (
                            <Text style={{ fontSize: 11.5, fontWeight: '700', color: meta.accent }}>
                              ({r.urduName})
                            </Text>
                          )}
                        </View>
                        {Boolean(r.description) && (
                          <Text style={styles.coaAccSub} numberOfLines={2}>
                            {r.description}
                          </Text>
                        )}
                      </View>

                      <View style={{ alignItems: 'flex-end', minWidth: 135 }}>
                        <Text style={[styles.coaBalVal, { color: r.balance < 0 ? '#DC2626' : '#0F172A' }]}>
                          {canViewRevenue ? `Rs. ${r.balance.toLocaleString()}` : '••••••'}
                        </Text>
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color: meta.accent }}>
                          {rowMeta.tagLabel}
                        </Text>
                      </View>

                      {!r.isSystem && r.customId && (
                        <TouchableOpacity
                          onPress={() => {
                            const msg = `Delete custom account "${r.name}"?`;
                            if (Platform.OS === 'web' ? window.confirm(msg) : true) {
                              deleteChartAccount(r.customId!);
                              broadcastImmediately();
                            }
                          }}
                          style={{ padding: 6 }}
                        >
                          <Ionicons name="trash-outline" size={16} color="#EF4444" />
                        </TouchableOpacity>
                      )}
                    </View>
                  );
                })}
              </View>
            );
          })}
        </View>
      )}

      {/* ================================================================ */}
      {/* TAB 2: CASH & BANK BOOK + JOURNAL VOUCHERS */}
      {/* ================================================================ */}
      {activeTab === 'cashbook' && (
        <View style={{ gap: 14 }}>
          {mergedData.journalEntries.length > 0 && (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>Posted Fund Transfers & Capital Vouchers ({mergedData.journalEntries.length})</Text>
              </View>
              {mergedData.journalEntries.slice(0, 25).map((je: JournalEntry) => (
                <View key={je.id} style={styles.ledgerRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#52141C' }}>
                      {je.voucherNo} • {je.entryDate}{je.entryTime ? ` ${je.entryTime}` : ''}
                    </Text>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F172A', marginTop: 2 }}>
                      From: {je.creditAccountName} → To: {je.debitAccountName}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#64748B', marginTop: 1 }}>{je.description}</Text>
                  </View>
                  <Text style={{ fontSize: 14, fontWeight: '900', color: '#047857' }}>
                    Rs. {je.amount.toLocaleString()}
                  </Text>
                  <TouchableOpacity
                    onPress={() => printJournalVoucher(je)}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      borderRadius: 6,
                      backgroundColor: '#FEF3C7',
                      borderWidth: 1,
                      borderColor: '#D97706',
                      marginLeft: 6,
                    }}
                  >
                    <Ionicons name="print-outline" size={15} color="#92400E" />
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => {
                      const msg = `Remove transfer/journal voucher ${je.voucherNo}?`;
                      if (Platform.OS === 'web') {
                        if (window.confirm(msg)) {
                          deleteJournalEntry(je.id);
                          broadcastImmediately();
                        }
                      } else {
                        Alert.alert('Delete Voucher', msg, [
                          { text: 'Cancel', style: 'cancel' },
                          { text: 'Delete', style: 'destructive', onPress: () => { deleteJournalEntry(je.id); broadcastImmediately(); } },
                        ]);
                      }
                    }}
                    style={{ padding: 6 }}
                  >
                    <Ionicons name="trash-outline" size={16} color="#EF4444" />
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          )}

          {/* Unified Cash & Bank Register */}
          <View style={styles.card}>
            <View style={[styles.cardHeader, { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }]}>
              <View>
                <Text style={styles.cardTitle}>Cash In Hand & Bank Register</Text>
                <Text style={{ fontSize: 11, color: '#64748B' }}>Chronological money inflows & outflows across all bills, expenses & salaries (latest 150 shown)</Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {[
                  { id: 'all', label: 'All Funds' },
                  { id: '1010', label: 'Cash Drawer' },
                  { id: '1020', label: 'Bank / Card / Online' },
                ].map((f) => (
                  <TouchableOpacity
                    key={f.id}
                    onPress={() => setCashbookFilter(f.id as any)}
                    style={[styles.filterChip, cashbookFilter === f.id && styles.filterChipActive]}
                  >
                    <Text style={[styles.filterChipText, cashbookFilter === f.id && styles.filterChipTextActive]}>
                      {f.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            <View style={{ padding: 12, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }}>
              <TextInput
                style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12.5, backgroundColor: '#F8FAFC' }}
                value={cashbookSearch}
                onChangeText={setCashbookSearch}
                placeholder="Search by Invoice #, Supplier, Staff, Category, or Voucher..."
                placeholderTextColor="#94A3B8"
              />
            </View>

            {(() => {
              const totalCbPages = Math.max(1, Math.ceil(filteredCashBook.length / cashbookPageSize));
              const safeCbPage = Math.min(cashbookPage, totalCbPages);
              const pagedCashBook = filteredCashBook.slice((safeCbPage - 1) * cashbookPageSize, safeCbPage * cashbookPageSize);
              return (
              <>
            {pagedCashBook.map((row) => (
              <View key={row.id} style={styles.ledgerRow}>
                <View
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 6,
                    backgroundColor: row.direction === 'in' ? '#ECFDF5' : '#FEF2F2',
                    borderWidth: 1,
                    borderColor: row.direction === 'in' ? '#A7F3D0' : '#FECACA',
                  }}
                >
                  <Text style={{ fontSize: 10, fontWeight: '900', color: row.direction === 'in' ? '#047857' : '#DC2626' }}>
                    {row.direction === 'in' ? 'INFLOW ▲' : 'OUTFLOW ▼'}
                  </Text>
                </View>

                <View style={{ flex: 1, minWidth: 170 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F172A' }}>{row.description}</Text>
                  <Text style={{ fontSize: 11, color: '#64748B', marginTop: 1 }}>
                    {row.dateStr} • {row.accountLabel} • {row.category}
                    {row.by ? ` • By: ${row.by}` : ''}
                  </Text>
                </View>

                <Text
                  style={{
                    fontSize: 13.5,
                    fontWeight: '900',
                    color: row.direction === 'in' ? '#047857' : '#DC2626',
                  }}
                >
                  {canViewRevenue ? `${row.direction === 'in' ? '+' : '-'}Rs. ${row.amount.toLocaleString()}` : '••••••'}
                </Text>
              </View>
            ))}
            <PaginationBar
              currentPage={safeCbPage}
              totalItems={filteredCashBook.length}
              pageSize={cashbookPageSize}
              onPageChange={setCashbookPage}
              onPageSizeChange={(sz) => {
                setCashbookPageSize(sz);
                setCashbookPage(1);
              }}
              pageSizeOptions={[15, 20, 50]}
              itemLabel="entries"
            />
              </>
              );
            })()}
          </View>
        </View>
      )}

      {/* ================================================================ */}
      {/* TAB 3: DEDICATED JOURNAL VOUCHERS (SEARCH, MULTI-LINE & PDF PRINT) */}
      {/* ================================================================ */}
      {activeTab === 'vouchers' && (
        <View style={{ gap: 14 }}>
          <View style={styles.card}>
            <View style={[styles.cardHeader, { flexWrap: 'wrap', gap: 10 }]}>
              <View>
                <Text style={styles.cardTitle}>Journal Vouchers Register ({jvSummaryTotals.count})</Text>
                <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                  Total Posted Value: Rs. {jvSummaryTotals.totalAmount.toLocaleString()} • Transfers: {jvSummaryTotals.transfersCount} • Multi-Line: {jvSummaryTotals.multiCount}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                <TouchableOpacity
                  onPress={() => {
                    setJvMode('simple');
                    setJvError('');
                    setJvModalOpen(true);
                  }}
                  style={[styles.saveBtn, { paddingVertical: 8, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6 }]}
                >
                  <Ionicons name="add-circle-outline" size={16} color="#F3D179" />
                  <Text style={{ fontWeight: '900', color: '#F3D179', fontSize: 12.5 }}>+ New Voucher</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => {
                    setJvMode('multiline');
                    setJvKind('manual_journal');
                    setJvError('');
                    setJvModalOpen(true);
                  }}
                  style={{
                    paddingVertical: 8,
                    paddingHorizontal: 14,
                    borderRadius: 8,
                    backgroundColor: '#FEF3C7',
                    borderWidth: 1,
                    borderColor: '#D97706',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Ionicons name="layers-outline" size={15} color="#92400E" />
                  <Text style={{ fontWeight: '900', color: '#92400E', fontSize: 12.5 }}>+ Multi-Line JV</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Search & Type Filter Bar */}
            <View style={{ flexDirection: isMobile ? 'column' : 'row', gap: 10, marginBottom: 12, alignItems: isMobile ? 'stretch' : 'center' }}>
              <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, paddingHorizontal: 10 }}>
                <Ionicons name="search-outline" size={16} color="#64748B" />
                <TextInput
                  style={{ flex: 1, paddingVertical: 8, paddingHorizontal: 8, fontSize: 13, color: '#0F172A' }}
                  placeholder="Search voucher no, account head, remarks, reference..."
                  placeholderTextColor="#94A3B8"
                  value={jvSearch}
                  onChangeText={(t) => {
                    setJvSearch(t);
                    setJvPage(1);
                  }}
                />
                {jvSearch ? (
                  <TouchableOpacity onPress={() => { setJvSearch(''); setJvPage(1); }}>
                    <Ionicons name="close-circle" size={16} color="#94A3B8" />
                  </TouchableOpacity>
                ) : null}
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {(
                  [
                    { k: 'all', l: 'All' },
                    { k: 'transfers', l: 'Cash / Bank' },
                    { k: 'capital', l: 'Capital / Drawing' },
                    { k: 'manual', l: 'Adjustments' },
                    { k: 'multiline', l: 'Multi-Line' },
                  ] as const
                ).map((f) => (
                  <TouchableOpacity
                    key={f.k}
                    onPress={() => {
                      setJvTypeFilter(f.k);
                      setJvPage(1);
                    }}
                    style={[styles.filterChip, jvTypeFilter === f.k && styles.filterChipActive]}
                  >
                    <Text style={[styles.filterChipText, jvTypeFilter === f.k && styles.filterChipTextActive]}>{f.l}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {pagedJournalVouchers.length === 0 ? (
              <View style={{ paddingVertical: 32, alignItems: 'center' }}>
                <Ionicons name="document-text-outline" size={34} color="#CBD5E1" />
                <Text style={{ fontSize: 14, fontWeight: '800', color: '#475569', marginTop: 8 }}>
                  No Journal Vouchers Found
                </Text>
                <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 3 }}>
                  Click &quot;+ New Voucher&quot; or &quot;+ Multi-Line JV&quot; to post a balanced double-entry voucher.
                </Text>
              </View>
            ) : (
              <View style={{ gap: 10 }}>
                {pagedJournalVouchers.map((je: JournalEntry) => {
                  const lines = getJournalEntryLines(je);
                  const isMulti = Array.isArray(je.lines) && je.lines.length > 2;
                  return (
                    <View
                      key={je.id}
                      style={{
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        borderRadius: 12,
                        backgroundColor: '#FFFFFF',
                        overflow: 'hidden',
                      }}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                          paddingHorizontal: 14,
                          paddingVertical: 10,
                          backgroundColor: '#FFFBF2',
                          borderBottomWidth: 1,
                          borderBottomColor: '#F1F5F9',
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Text style={{ fontSize: 13, fontWeight: '900', color: '#52141C' }}>{je.voucherNo}</Text>
                          <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B' }}>
                            {je.entryDate}{je.entryTime ? ` • ${je.entryTime}` : ''}
                          </Text>
                          {isMulti && (
                            <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 99, backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B' }}>
                              <Text style={{ fontSize: 10, fontWeight: '800', color: '#92400E' }}>MULTI-LINE ({lines.length})</Text>
                            </View>
                          )}
                          {je.reference ? (
                            <Text style={{ fontSize: 11, color: '#0369A1', fontWeight: '700' }}>Ref: {je.reference}</Text>
                          ) : null}
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <Text style={{ fontSize: 14, fontWeight: '900', color: '#047857' }}>
                            Rs. {Math.round(je.amount || 0).toLocaleString()}
                          </Text>
                          <TouchableOpacity
                            onPress={() => printJournalVoucher(je)}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 4,
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 7,
                              backgroundColor: '#52141C',
                            }}
                          >
                            <Ionicons name="print-outline" size={14} color="#F3D179" />
                            <Text style={{ fontSize: 11, fontWeight: '800', color: '#F3D179' }}>Print / PDF</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            onPress={() => {
                              const msg = `Remove journal voucher ${je.voucherNo}?`;
                              if (Platform.OS === 'web') {
                                if (window.confirm(msg)) {
                                  deleteJournalEntry(je.id);
                                  broadcastImmediately();
                                }
                              } else {
                                Alert.alert('Delete Voucher', msg, [
                                  { text: 'Cancel', style: 'cancel' },
                                  { text: 'Delete', style: 'destructive', onPress: () => { deleteJournalEntry(je.id); broadcastImmediately(); } },
                                ]);
                              }
                            }}
                            style={{ padding: 6 }}
                          >
                            <Ionicons name="trash-outline" size={16} color="#EF4444" />
                          </TouchableOpacity>
                        </View>
                      </View>

                      <View style={{ paddingHorizontal: 14, paddingVertical: 8, gap: 4 }}>
                        {lines.map((ln, lIdx) => (
                          <View
                            key={`${je.id}-ln-${lIdx}`}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              paddingVertical: 3,
                              borderBottomWidth: lIdx < lines.length - 1 ? 1 : 0,
                              borderBottomColor: '#F8FAFC',
                            }}
                          >
                            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <Text style={{ fontSize: 11, fontWeight: '800', color: ln.debit > 0 ? '#047857' : '#B91C1C', width: 24 }}>
                                {ln.debit > 0 ? 'DR' : 'CR'}
                              </Text>
                              <Text style={{ fontSize: 11, color: '#64748B', fontFamily: Platform.OS === 'web' ? 'monospace' : undefined }}>
                                {ln.accountCode}
                              </Text>
                              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A', flex: 1 }} numberOfLines={1}>
                                {ln.accountName}{ln.memo ? ` — ${ln.memo}` : ''}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 12.5, fontWeight: '800', color: ln.debit > 0 ? '#047857' : '#B91C1C' }}>
                              Rs. {Math.round(ln.debit > 0 ? ln.debit : ln.credit).toLocaleString()}
                            </Text>
                          </View>
                        ))}
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4, paddingTop: 4, borderTopWidth: 1, borderTopColor: '#F1F5F9' }}>
                          <Text style={{ fontSize: 11.5, color: '#475569', flex: 1 }} numberOfLines={2}>
                            {je.description}
                          </Text>
                          <Text style={{ fontSize: 11, color: '#94A3B8', marginLeft: 8 }}>
                            By: {je.createdBy || 'Admin'}
                          </Text>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}

            {filteredJournalVouchers.length > 0 && (
              <View style={{ marginTop: 12 }}>
                <PaginationBar
                  currentPage={Math.min(jvPage, jvTotalPages)}
                  totalItems={filteredJournalVouchers.length}
                  pageSize={jvPageSize}
                  onPageChange={setJvPage}
                  onPageSizeChange={(sz) => {
                    setJvPageSize(sz);
                    setJvPage(1);
                  }}
                  pageSizeOptions={[10, 20, 50]}
                  itemLabel="vouchers"
                />
              </View>
            )}
          </View>
        </View>
      )}

      {/* ================================================================ */}
      {/* TAB 4: PROFIT & LOSS + BALANCE SHEET */}
      {/* ================================================================ */}
      {activeTab === 'statements' && (
        <View style={{ flexDirection: isMobile ? 'column' : 'row', gap: 14 }}>
          {/* P&L Statement */}
          <View style={[styles.card, { flex: 1 }]}>
            <View style={[styles.coaClassHeader, { backgroundColor: '#52141C' }]}>
              <Text style={{ fontSize: 14, fontWeight: '900', color: '#F3D179' }}>
                PROFIT & LOSS SUMMARY (نفع و نقصان)
              </Text>
            </View>
            <View style={{ padding: 14, gap: 8 }}>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Restaurant Food Sales</Text><Text style={styles.stmtVal}>Rs. {snapshot.pnl.foodRevenue.toLocaleString()}</Text></View>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Playland & Massage Revenue</Text><Text style={styles.stmtVal}>Rs. {snapshot.pnl.playlandRevenue.toLocaleString()}</Text></View>
              {snapshot.pnl.returnsAndVoidAdjustments > 0 && (
                <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Less: Sales Returns & Refunds</Text><Text style={[styles.stmtVal, { color: '#DC2626' }]}>-Rs. {snapshot.pnl.returnsAndVoidAdjustments.toLocaleString()}</Text></View>
              )}
              <View style={styles.stmtTotalRow}><Text style={styles.stmtTotalLbl}>Net Operating Revenue</Text><Text style={styles.stmtTotalVal}>Rs. {snapshot.pnl.netRevenue.toLocaleString()}</Text></View>

              {snapshot.pnl.cogs > 0 && (
                <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Less: Procurement Purchases</Text><Text style={[styles.stmtVal, { color: '#B45309' }]}>-Rs. {snapshot.pnl.cogs.toLocaleString()}</Text></View>
              )}
              <View style={styles.stmtTotalRow}><Text style={styles.stmtTotalLbl}>Gross Profit</Text><Text style={[styles.stmtTotalVal, { color: '#047857' }]}>Rs. {snapshot.pnl.grossProfit.toLocaleString()}</Text></View>

              {snapshot.pnl.opexByCategory.filter((c) => c.amount > 0).map((cat) => (
                <View key={cat.category} style={styles.stmtRow}>
                  <Text style={styles.stmtLbl}>  • {cat.category}</Text>
                  <Text style={styles.stmtVal}>Rs. {cat.amount.toLocaleString()}</Text>
                </View>
              ))}
              {snapshot.pnl.breakageLoss > 0 && (
                <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Damage & Breakage Losses</Text><Text style={styles.stmtVal}>Rs. {snapshot.pnl.breakageLoss.toLocaleString()}</Text></View>
              )}

              <View style={[styles.stmtTotalRow, { backgroundColor: '#FFFBEB', padding: 10, borderRadius: 8 }]}>
                <Text style={[styles.stmtTotalLbl, { color: '#52141C' }]}>NET OPERATING PROFIT</Text>
                <Text style={[styles.stmtTotalVal, { fontSize: 17, color: snapshot.pnl.netOperatingProfit >= 0 ? '#047857' : '#DC2626' }]}>
                  Rs. {snapshot.pnl.netOperatingProfit.toLocaleString()}
                </Text>
              </View>
              {snapshot.pnl.capexOutflow > 0 && (
                <Text style={{ fontSize: 11, color: '#64748B' }}>
                  Capital Purchases (Assets): Rs. {snapshot.pnl.capexOutflow.toLocaleString()} (shown under Assets, excluded from daily expenses).
                </Text>
              )}
            </View>
          </View>

          {/* Financial Position Summary */}
          <View style={[styles.card, { flex: 1 }]}>
            <View style={[styles.coaClassHeader, { backgroundColor: '#1E293B' }]}>
              <Text style={{ fontSize: 14, fontWeight: '900', color: '#F3D179' }}>
                BUSINESS POSITION (اثاثہ جات و واجبات)
              </Text>
            </View>
            <View style={{ padding: 14, gap: 8 }}>
              <Text style={{ fontSize: 11, fontWeight: '900', color: '#047857' }}>AVAILABLE CASH & ASSETS</Text>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Cash In Hand & Counter Drawers</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.cashInHand.toLocaleString()}</Text></View>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Bank, Card & Digital Wallets</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.bankAndDigital.toLocaleString()}</Text></View>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Reference Heads Receivable</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.accountsReceivableRef.toLocaleString()}</Text></View>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Staff Advances Receivable</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.staffAdvancesReceivable.toLocaleString()}</Text></View>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Store Inventory Valuation</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.inventoryValuation.toLocaleString()}</Text></View>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Equipment & CapEx Assets</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.fixedAndCapexAssets.toLocaleString()}</Text></View>
              <View style={styles.stmtTotalRow}><Text style={styles.stmtTotalLbl}>TOTAL ASSETS</Text><Text style={[styles.stmtTotalVal, { color: '#047857' }]}>Rs. {snapshot.balances.totalAssets.toLocaleString()}</Text></View>

              <Text style={{ fontSize: 11, fontWeight: '900', color: '#B45309', marginTop: 8 }}>PAYABLES & CAPITAL</Text>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Suppliers Accounts Payable</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.supplierPayables.toLocaleString()}</Text></View>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Owner Capital & Counter Floats</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.ownerCapitalNet.toLocaleString()}</Text></View>
              <View style={styles.stmtRow}><Text style={styles.stmtLbl}>Net Operating Profit</Text><Text style={styles.stmtVal}>Rs. {snapshot.balances.netProfit.toLocaleString()}</Text></View>
              <View style={styles.stmtTotalRow}><Text style={styles.stmtTotalLbl}>TOTAL PAYABLES + EQUITY</Text><Text style={styles.stmtTotalVal}>Rs. {(snapshot.balances.totalLiabilities + snapshot.balances.totalEquity).toLocaleString()}</Text></View>
            </View>
          </View>
        </View>
      )}

      {/* ================================================================ */}
      {/* TAB 4: SUB-LEDGERS (REFERENCE RECEIVABLES, STAFF ADVANCES, SUPPLIERS) */}
      {/* ================================================================ */}
      {activeTab === 'subledgers' && (
        <View style={{ gap: 14 }}>
          <View style={styles.card}>
            <View style={[styles.cardHeader, { flexWrap: 'wrap', gap: 10 }]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>Hotel Staff Khata &amp; Purchase Ledger • اسٹاف کھاتہ</Text>
                <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                  Employee POS khata bills, cash advances, recoveries &amp; net balances
                </Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                {(
                  [
                    { k: 'activity', l: 'With Activity' },
                    { k: 'due', l: 'Due Only' },
                    { k: 'all', l: 'All Staff' },
                  ] as const
                ).map((f) => (
                  <TouchableOpacity
                    key={f.k}
                    onPress={() => setStaffKhataFilter(f.k)}
                    style={[styles.filterChip, staffKhataFilter === f.k && styles.filterChipActive]}
                  >
                    <Text style={[styles.filterChipText, staffKhataFilter === f.k && styles.filterChipTextActive]}>
                      {f.l}
                    </Text>
                  </TouchableOpacity>
                ))}
                <TouchableOpacity
                  onPress={handlePrintAllStaffKhata}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#52141C', paddingHorizontal: 11, paddingVertical: 6, borderRadius: 8 }}
                >
                  <Ionicons name="print-outline" size={14} color="#F3D179" />
                  <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#F3D179' }}>Print Report</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* 4 Clean Summary KPI Boxes */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 14, paddingTop: 12 }}>
              <View style={{ flex: 1, minWidth: 150, backgroundColor: '#FFF7ED', borderWidth: 1, borderColor: '#FED7AA', borderRadius: 10, padding: 10 }}>
                <Text style={{ fontSize: 10, fontWeight: '800', color: '#9A3412', textTransform: 'uppercase' }}>POS Khata Bills</Text>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#9A3412', marginTop: 2 }}>Rs. {staffKhataTotals.purchases.toLocaleString()}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 150, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FDE68A', borderRadius: 10, padding: 10 }}>
                <Text style={{ fontSize: 10, fontWeight: '800', color: '#B45309', textTransform: 'uppercase' }}>Cash Advances</Text>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#B45309', marginTop: 2 }}>Rs. {staffKhataTotals.advances.toLocaleString()}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 150, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 10, padding: 10 }}>
                <Text style={{ fontSize: 10, fontWeight: '800', color: '#047857', textTransform: 'uppercase' }}>Paid / Recovered</Text>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#047857', marginTop: 2 }}>Rs. {staffKhataTotals.recovered.toLocaleString()}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 150, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA', borderRadius: 10, padding: 10 }}>
                <Text style={{ fontSize: 10, fontWeight: '800', color: '#52141C', textTransform: 'uppercase' }}>Net Balance Due</Text>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#52141C', marginTop: 2 }}>Rs. {staffKhataTotals.due.toLocaleString()}</Text>
              </View>
            </View>

            <View style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8 }}>
              <TextInput
                style={styles.input}
                value={staffKhataSearch}
                onChangeText={setStaffKhataSearch}
                placeholder="Search employee name or role..."
                placeholderTextColor="#94A3B8"
              />
            </View>

            {/* Desktop/Tablet Table Header */}
            {!isMobile && staffAdvanceRows.length > 0 && (
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 8, backgroundColor: '#F8FAFC', borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
                <Text style={{ flex: 2.2, fontSize: 10.5, fontWeight: '900', color: '#64748B', textTransform: 'uppercase' }}>Employee &amp; Role</Text>
                <Text style={{ flex: 1, fontSize: 10.5, fontWeight: '900', color: '#64748B', textAlign: 'right', textTransform: 'uppercase' }}>POS Bills</Text>
                <Text style={{ flex: 1, fontSize: 10.5, fontWeight: '900', color: '#64748B', textAlign: 'right', textTransform: 'uppercase' }}>Advances</Text>
                <Text style={{ flex: 1, fontSize: 10.5, fontWeight: '900', color: '#64748B', textAlign: 'right', textTransform: 'uppercase' }}>Paid / Jama</Text>
                <Text style={{ flex: 1.1, fontSize: 10.5, fontWeight: '900', color: '#64748B', textAlign: 'right', textTransform: 'uppercase' }}>Balance Due</Text>
                <Text style={{ width: 110, fontSize: 10.5, fontWeight: '900', color: '#64748B', textAlign: 'right', textTransform: 'uppercase' }}>Statement</Text>
              </View>
            )}

            {staffAdvanceRows.length === 0 ? (
              <Text style={{ padding: 18, textAlign: 'center', color: '#64748B', fontSize: 12.5 }}>
                Koi matching Staff Khata record nahi mila. Filter &quot;All Staff&quot; ya search clear karein.
              </Text>
            ) : (
              (() => {
                const totalSkPages = Math.max(1, Math.ceil(staffAdvanceRows.length / staffKhataPageSize));
                const safeSkPage = Math.min(staffKhataPage, totalSkPages);
                const pagedStaffAdvance = staffAdvanceRows.slice((safeSkPage - 1) * staffKhataPageSize, safeSkPage * staffKhataPageSize);
                return (
                <>
              {pagedStaffAdvance.map((item) => {
                const openStaffModal = () => {
                  setSelectedKhataStaffId(item.staff.id);
                  setKhataEntryType('advance_repayment');
                  setKhataAmountInput('');
                  setKhataNoteInput('');
                  setKhataFormError('');
                  setKhataModalFilter('all');
                  setKhataModalSearch('');
                };
                const dueAmt = item.khata.outstandingAdvanceBalance;
                if (isMobile) {
                  return (
                    <TouchableOpacity key={item.staff.id} style={styles.ledgerRow} onPress={openStaffModal} activeOpacity={0.75}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A' }}>
                          {item.staff.name} <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B' }}>({item.staff.designation || item.staff.role})</Text>
                        </Text>
                        <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                          Bills: Rs. {item.khata.totalPurchasesAllTime.toLocaleString()} • Paid: Rs. {item.khata.totalRecoveredAllTime.toLocaleString()} • {item.khata.entriesNewestFirst.length} entries
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 3 }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '900', color: dueAmt > 0 ? '#B45309' : '#047857' }}>
                          {dueAmt > 0 ? `Due: Rs. ${dueAmt.toLocaleString()}` : 'Settled ✓'}
                        </Text>
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#52141C' }}>Open Khata →</Text>
                      </View>
                    </TouchableOpacity>
                  );
                }
                return (
                  <TouchableOpacity
                    key={item.staff.id}
                    onPress={openStaffModal}
                    activeOpacity={0.75}
                    style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }}
                  >
                    <View style={{ flex: 2.2, flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: 8 }}>
                      <View style={{ width: 32, height: 32, borderRadius: 9, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA', alignItems: 'center', justifyContent: 'center' }}>
                        <Text style={{ fontSize: 12, fontWeight: '900', color: '#52141C' }}>
                          {String(item.staff.name || '?').trim().slice(0, 2).toUpperCase()}
                        </Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F172A' }}>{item.staff.name}</Text>
                        <Text style={{ fontSize: 11, color: '#64748B', marginTop: 1 }}>
                          {item.staff.designation || item.staff.role} • {item.khata.entriesNewestFirst.length} entries
                        </Text>
                      </View>
                    </View>
                    <Text style={{ flex: 1, fontSize: 12.5, fontWeight: '700', color: '#334155', textAlign: 'right' }}>
                      Rs. {item.khata.totalPurchasesAllTime.toLocaleString()}
                    </Text>
                    <Text style={{ flex: 1, fontSize: 12.5, fontWeight: '700', color: '#B45309', textAlign: 'right' }}>
                      Rs. {item.khata.totalAdvancesAllTime.toLocaleString()}
                    </Text>
                    <Text style={{ flex: 1, fontSize: 12.5, fontWeight: '800', color: '#047857', textAlign: 'right' }}>
                      Rs. {item.khata.totalRecoveredAllTime.toLocaleString()}
                    </Text>
                    <View style={{ flex: 1.1, alignItems: 'flex-end' }}>
                      <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: dueAmt > 0 ? '#FEF3C7' : '#ECFDF5', borderWidth: 1, borderColor: dueAmt > 0 ? '#FDE68A' : '#A7F3D0' }}>
                        <Text style={{ fontSize: 12, fontWeight: '900', color: dueAmt > 0 ? '#B45309' : '#047857' }}>
                          {dueAmt > 0 ? `Rs. ${dueAmt.toLocaleString()}` : 'Settled ✓'}
                        </Text>
                      </View>
                    </View>
                    <View style={{ width: 110, alignItems: 'flex-end' }}>
                      <View style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }}>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#52141C' }}>Open Khata →</Text>
                      </View>
                    </View>
                  </TouchableOpacity>
                );
              })}
              <PaginationBar
                currentPage={safeSkPage}
                totalItems={staffAdvanceRows.length}
                pageSize={staffKhataPageSize}
                onPageChange={setStaffKhataPage}
                onPageSizeChange={(sz) => {
                  setStaffKhataPageSize(sz);
                  setStaffKhataPage(1);
                }}
                itemLabel="staff"
              />
                </>
                );
              })()
            )}
          </View>

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>Supplier Accounts Payable</Text>
            </View>
            {mergedData.suppliers.length === 0 ? (
              <Text style={{ padding: 14, color: '#64748B', fontSize: 12.5 }}>No suppliers registered.</Text>
            ) : (
              mergedData.suppliers.map((sup) => (
                <View key={sup.id} style={styles.ledgerRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '900', color: '#0F172A' }}>{sup.name}</Text>
                    <Text style={{ fontSize: 11, color: '#64748B' }}>{sup.category} • {sup.phone}</Text>
                  </View>
                  <Text style={{ fontSize: 13.5, fontWeight: '900', color: (sup.currentBalance || 0) > 0 ? '#DC2626' : '#047857' }}>
                    Payable: Rs. {(sup.currentBalance || 0).toLocaleString()}
                  </Text>
                </View>
              ))
            )}
          </View>
        </View>
      )}

      {/* ================================================================ */}
      {/* MODAL: EMPLOYEE FULL KHATA STATEMENT & RECOVERY ENTRY            */}
      {/* ================================================================ */}
      <Modal
        visible={Boolean(selectedKhataStaffData)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedKhataStaffId(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { maxWidth: 940, maxHeight: '92%', width: '96%' }]}>
            {selectedKhataStaffData && (() => {
              const kh = selectedKhataStaffData.khata;
              const qm = khataModalSearch.trim().toLowerCase();
              const filteredModalEntries = kh.entriesNewestFirst.filter((row) => {
                if (khataModalFilter === 'purchases' && row.entryType !== 'staff_purchase') return false;
                if (khataModalFilter === 'payments' && row.entryType !== 'advance_repayment' && row.entryType !== 'salary_advance_adjusted') return false;
                if (khataModalFilter === 'advances' && row.entryType !== 'advance') return false;
                if (qm) {
                  const hay = `${row.voucherNumber || ''} ${row.itemsSummary || ''} ${row.note || ''} ${row.entryDate || ''}`.toLowerCase();
                  if (!hay.includes(qm)) return false;
                }
                return true;
              });
              return (
              <>
                <View style={styles.modalHdr}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.modalTitle}>
                      {selectedKhataStaffData.member.name} — Staff Khata Statement
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                      {selectedKhataStaffData.member.designation || selectedKhataStaffData.member.role} • {kh.entriesNewestFirst.length} Total Entries
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => {
                      const html = buildEmployeeKhataPrintHtml({
                        member: selectedKhataStaffData.member,
                        summary: kh,
                        monthLabel: 'All Time Statement',
                      });
                      const res = printHtmlDocument(html, 'sultan-staff-khata-statement');
                      if (!res.ok && Platform.OS === 'web') window.alert(res.message);
                    }}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#52141C', paddingHorizontal: 11, paddingVertical: 7, borderRadius: 8, marginRight: 8 }}
                  >
                    <Ionicons name="print-outline" size={14} color="#F3D179" />
                    <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#F3D179' }}>Print Statement</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setSelectedKhataStaffId(null)}>
                    <Ionicons name="close" size={22} color="#64748B" />
                  </TouchableOpacity>
                </View>

                {/* 4 Employee KPI Cards */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                  <View style={{ flex: 1, minWidth: 120, backgroundColor: '#FFF7ED', borderWidth: 1, borderColor: '#FED7AA', borderRadius: 9, padding: 8 }}>
                    <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#9A3412', textTransform: 'uppercase' }}>POS Bills (+)</Text>
                    <Text style={{ fontSize: 14, fontWeight: '900', color: '#9A3412', marginTop: 2 }}>Rs. {kh.totalPurchasesAllTime.toLocaleString()}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 120, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FDE68A', borderRadius: 9, padding: 8 }}>
                    <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#B45309', textTransform: 'uppercase' }}>Advances (+)</Text>
                    <Text style={{ fontSize: 14, fontWeight: '900', color: '#B45309', marginTop: 2 }}>Rs. {kh.totalAdvancesAllTime.toLocaleString()}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 120, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 9, padding: 8 }}>
                    <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#047857', textTransform: 'uppercase' }}>Paid / Jama (-)</Text>
                    <Text style={{ fontSize: 14, fontWeight: '900', color: '#047857', marginTop: 2 }}>Rs. {kh.totalRecoveredAllTime.toLocaleString()}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 120, backgroundColor: kh.outstandingAdvanceBalance > 0 ? '#FEF2F2' : '#ECFDF5', borderWidth: 1, borderColor: kh.outstandingAdvanceBalance > 0 ? '#FECACA' : '#A7F3D0', borderRadius: 9, padding: 8 }}>
                    <Text style={{ fontSize: 9.5, fontWeight: '800', color: kh.outstandingAdvanceBalance > 0 ? '#52141C' : '#047857', textTransform: 'uppercase' }}>Net Balance Due</Text>
                    <Text style={{ fontSize: 15, fontWeight: '900', color: kh.outstandingAdvanceBalance > 0 ? '#52141C' : '#047857', marginTop: 2 }}>Rs. {kh.outstandingAdvanceBalance.toLocaleString()}</Text>
                  </View>
                </View>

                {/* Quick Entry Form inside Employee Statement */}
                {(() => {
                  const previewAmt = Math.round(Number(khataAmountInput || 0));
                  const curDue = kh.outstandingAdvanceBalance;
                  const isJama = khataEntryType === 'advance_repayment';
                  const isDebitAdd = khataEntryType === 'staff_purchase' || khataEntryType === 'advance';
                  const nextDue = isJama ? Math.max(0, curDue - previewAmt) : isDebitAdd ? curDue + previewAmt : curDue;
                  const saveBtnLabel =
                    khataEntryType === 'advance_repayment'
                      ? 'Save Jama (-)'
                      : khataEntryType === 'staff_purchase'
                      ? 'Save Purchase (+)'
                      : khataEntryType === 'advance'
                      ? 'Save Advance (+)'
                      : 'Save Fine';
                  return (
                <View style={{ backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, padding: 11, marginBottom: 10, gap: 9 }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', justifyContent: 'space-between' }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {(
                        [
                          { k: 'advance_repayment', l: 'Cash Return / Jama (-)' },
                          { k: 'staff_purchase', l: 'Manual Purchase (+)' },
                          { k: 'advance', l: 'Cash Advance (+)' },
                          { k: 'fine_deduction', l: 'Fine / Penalty' },
                        ] as const
                      ).map((opt) => (
                        <TouchableOpacity
                          key={opt.k}
                          onPress={() => setKhataEntryType(opt.k)}
                          style={[styles.filterChip, khataEntryType === opt.k && styles.filterChipActive]}
                        >
                          <Text style={[styles.filterChipText, khataEntryType === opt.k && styles.filterChipTextActive]}>
                            {opt.l}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    {isJama && curDue > 0 && (
                      <TouchableOpacity
                        onPress={() => setKhataAmountInput(String(curDue))}
                        style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#6EE7B7' }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '900', color: '#047857' }}>
                          Fill Full Due (Rs. {curDue.toLocaleString()})
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {khataFormError ? <Text style={styles.errTxt}>{khataFormError}</Text> : null}

                  <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                    <View style={{ width: 155 }}>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#475569', marginBottom: 3, textTransform: 'uppercase' }}>
                        Amount (PKR) *
                      </Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, backgroundColor: '#FFFFFF', paddingHorizontal: 9 }}>
                        <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#64748B', marginRight: 5 }}>Rs.</Text>
                        <TextInput
                          style={{ flex: 1, paddingVertical: 7, fontSize: 14, fontWeight: '900', color: '#0F172A' }}
                          keyboardType="numeric"
                          value={khataAmountInput}
                          onChangeText={(t) => setKhataAmountInput(t.replace(/[^0-9]/g, ''))}
                          placeholder="0"
                          placeholderTextColor="#94A3B8"
                        />
                      </View>
                    </View>

                    <View>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#475569', marginBottom: 3, textTransform: 'uppercase' }}>
                        Payment Mode
                      </Text>
                      <View style={{ flexDirection: 'row', gap: 4, backgroundColor: '#E2E8F0', padding: 3, borderRadius: 8 }}>
                        <TouchableOpacity
                          onPress={() => setKhataMethod('cash')}
                          style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: khataMethod === 'cash' ? '#52141C' : 'transparent' }}
                        >
                          <Text style={{ fontSize: 11.5, fontWeight: '900', color: khataMethod === 'cash' ? '#F3D179' : '#475569' }}>Cash</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => setKhataMethod('online')}
                          style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: khataMethod === 'online' ? '#52141C' : 'transparent' }}
                        >
                          <Text style={{ fontSize: 11.5, fontWeight: '900', color: khataMethod === 'online' ? '#F3D179' : '#475569' }}>Online</Text>
                        </TouchableOpacity>
                      </View>
                    </View>

                    <View style={{ flex: 1, minWidth: 180 }}>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#475569', marginBottom: 3, textTransform: 'uppercase' }}>
                        Note / Remarks
                      </Text>
                      <TextInput
                        style={[styles.input, { backgroundColor: '#FFFFFF', paddingVertical: 7 }]}
                        value={khataNoteInput}
                        onChangeText={setKhataNoteInput}
                        placeholder="e.g. Cash received by Admin..."
                        placeholderTextColor="#94A3B8"
                      />
                    </View>

                    <TouchableOpacity style={[styles.saveBtn, { paddingVertical: 9, paddingHorizontal: 16 }]} onPress={handleSaveKhataEntry}>
                      <Text style={{ color: '#F3D179', fontWeight: '900', fontSize: 12.5 }}>{saveBtnLabel}</Text>
                    </TouchableOpacity>
                  </View>

                  {previewAmt > 0 && (
                    <View
                      style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 7,
                        backgroundColor: isJama ? '#ECFDF5' : isDebitAdd ? '#FFF7ED' : '#FEF2F2',
                        borderWidth: 1,
                        borderColor: isJama ? '#A7F3D0' : isDebitAdd ? '#FED7AA' : '#FECACA',
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: isJama ? '#047857' : isDebitAdd ? '#9A3412' : '#DC2626' }}>
                        {isJama
                          ? `Jama / Deduction (-Rs. ${previewAmt.toLocaleString()} via ${khataMethod.toUpperCase()})`
                          : isDebitAdd
                          ? `Add to Khata (+Rs. ${previewAmt.toLocaleString()} via ${khataMethod.toUpperCase()})`
                          : `Fine / Penalty Recorded (Rs. ${previewAmt.toLocaleString()})`}
                      </Text>
                      {khataEntryType !== 'fine_deduction' && (
                        <Text style={{ fontSize: 12, fontWeight: '900', color: '#0F172A' }}>
                          New Due Balance: Rs. {nextDue.toLocaleString()}
                        </Text>
                      )}
                    </View>
                  )}
                </View>
                  );
                })()}

                {/* Filter & Search Bar for Statement */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                    {(
                      [
                        { k: 'all', l: 'All Entries' },
                        { k: 'purchases', l: 'POS Bills' },
                        { k: 'payments', l: 'Paid / Jama' },
                        { k: 'advances', l: 'Advances' },
                      ] as const
                    ).map((f) => (
                      <TouchableOpacity
                        key={f.k}
                        onPress={() => setKhataModalFilter(f.k)}
                        style={[styles.filterChip, khataModalFilter === f.k && styles.filterChipActive]}
                      >
                        <Text style={[styles.filterChipText, khataModalFilter === f.k && styles.filterChipTextActive]}>{f.l}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <TextInput
                    style={[styles.input, { flex: 1, minWidth: 160, paddingVertical: 6 }]}
                    value={khataModalSearch}
                    onChangeText={setKhataModalSearch}
                    placeholder="Filter by INV#, item, date..."
                    placeholderTextColor="#94A3B8"
                  />
                </View>

                {/* Proper Accounting Columns Header (Desktop/Tablet) */}
                {!isMobile && filteredModalEntries.length > 0 && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 7, backgroundColor: '#52141C', borderTopLeftRadius: 8, borderTopRightRadius: 8 }}>
                    <Text style={{ width: 105, fontSize: 10, fontWeight: '900', color: '#F3D179', textTransform: 'uppercase' }}>Date &amp; Time</Text>
                    <Text style={{ flex: 2.2, fontSize: 10, fontWeight: '900', color: '#F3D179', textTransform: 'uppercase' }}>Particulars / Invoice</Text>
                    <Text style={{ width: 95, fontSize: 10, fontWeight: '900', color: '#F3D179', textAlign: 'right', textTransform: 'uppercase' }}>Debit (+)</Text>
                    <Text style={{ width: 95, fontSize: 10, fontWeight: '900', color: '#F3D179', textAlign: 'right', textTransform: 'uppercase' }}>Credit (-)</Text>
                    <Text style={{ width: 105, fontSize: 10, fontWeight: '900', color: '#F3D179', textAlign: 'right', textTransform: 'uppercase' }}>Balance</Text>
                  </View>
                )}

                <ScrollView style={{ maxHeight: 330, borderWidth: 1, borderColor: '#E2E8F0', borderBottomLeftRadius: 8, borderBottomRightRadius: 8 }}>
                  {filteredModalEntries.length === 0 ? (
                    <Text style={{ padding: 20, textAlign: 'center', color: '#64748B', fontSize: 12.5 }}>
                      Koi matching ledger entry nahi mili.
                    </Text>
                  ) : (
                    filteredModalEntries.map((row, idx) => {
                      const meta = getEntryTypeDisplay(row.entryType);
                      const isDebit = meta.sign === '+';
                      const isCredit = meta.sign === '-';
                      const particulars = [row.itemsSummary, row.note].filter(Boolean).join(' — ') || 'Staff Ledger';
                      if (isMobile) {
                        return (
                          <View key={row.id} style={[styles.ledgerRow, { backgroundColor: idx % 2 === 1 ? '#F8FAFC' : '#FFFFFF' }]}>
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 12.5, fontWeight: '800', color: meta.color }}>
                                {meta.label} {row.voucherNumber ? `• ${row.voucherNumber}` : ''}
                              </Text>
                              <Text style={{ fontSize: 11, color: '#475569' }}>
                                {row.entryDate} {row.entryTime || ''} • {particulars}
                              </Text>
                            </View>
                            <View style={{ alignItems: 'flex-end' }}>
                              <Text style={{ fontSize: 13, fontWeight: '900', color: meta.color }}>
                                {meta.sign}Rs. {row.amount.toLocaleString()}
                              </Text>
                              <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#64748B' }}>
                                Bal: Rs. {row.runningAdvanceBalance.toLocaleString()}
                              </Text>
                            </View>
                          </View>
                        );
                      }
                      return (
                        <View
                          key={row.id}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            paddingHorizontal: 10,
                            paddingVertical: 9,
                            backgroundColor: idx % 2 === 1 ? '#F8FAFC' : '#FFFFFF',
                            borderBottomWidth: 1,
                            borderBottomColor: '#F1F5F9',
                          }}
                        >
                          <View style={{ width: 105, paddingRight: 6 }}>
                            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0F172A' }}>{row.entryDate}</Text>
                            <Text style={{ fontSize: 10.5, color: '#64748B' }}>{row.entryTime || '—'}</Text>
                          </View>
                          <View style={{ flex: 2.2, paddingRight: 10 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: meta.bg }}>
                                <Text style={{ fontSize: 10, fontWeight: '900', color: meta.color }}>{meta.label}</Text>
                              </View>
                              {row.voucherNumber ? (
                                <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#0F172A' }}>{row.voucherNumber}</Text>
                              ) : null}
                            </View>
                            <Text style={{ fontSize: 11, color: '#475569', marginTop: 2 }}>{particulars}</Text>
                          </View>
                          <Text style={{ width: 95, fontSize: 12.5, fontWeight: '900', color: isDebit ? '#9A3412' : '#CBD5E1', textAlign: 'right' }}>
                            {isDebit ? `+Rs. ${row.amount.toLocaleString()}` : '—'}
                          </Text>
                          <Text style={{ width: 95, fontSize: 12.5, fontWeight: '900', color: isCredit ? '#047857' : '#CBD5E1', textAlign: 'right' }}>
                            {isCredit ? `-Rs. ${row.amount.toLocaleString()}` : '—'}
                          </Text>
                          <Text style={{ width: 105, fontSize: 12.5, fontWeight: '900', color: '#0F172A', textAlign: 'right' }}>
                            Rs. {row.runningAdvanceBalance.toLocaleString()}
                          </Text>
                        </View>
                      );
                    })
                  )}
                </ScrollView>
              </>
              );
            })()}
          </View>
        </View>
      </Modal>

      {/* ================================================================ */}
      {/* MODAL: NEW FUND TRANSFER / CAPITAL / JOURNAL VOUCHER */}
      {/* ================================================================ */}
      <Modal visible={jvModalOpen} transparent animationType="fade" onRequestClose={() => setJvModalOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, isMobile && { width: '95%' }, jvMode === 'multiline' && !isMobile && { width: 680, maxWidth: '94%' }]}>
            <View style={styles.modalHdr}>
              <Text style={styles.modalTitle}>
                {jvMode === 'multiline' ? 'Post Multi-Line Journal Voucher (JV)' : 'Post Journal Voucher / Transfer'}
              </Text>
              <TouchableOpacity onPress={() => setJvModalOpen(false)}>
                <Ionicons name="close" size={22} color="#64748B" />
              </TouchableOpacity>
            </View>

            {/* Mode Switcher: Simple vs Multi-Line */}
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
              <TouchableOpacity
                onPress={() => { setJvMode('simple'); setJvError(''); }}
                style={[styles.filterChip, { flex: 1, alignItems: 'center', paddingVertical: 8 }, jvMode === 'simple' && styles.filterChipActive]}
              >
                <Text style={[styles.filterChipText, jvMode === 'simple' && styles.filterChipTextActive]}>
                  Simple (Dr / Cr)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => { setJvMode('multiline'); setJvError(''); }}
                style={[styles.filterChip, { flex: 1, alignItems: 'center', paddingVertical: 8 }, jvMode === 'multiline' && styles.filterChipActive]}
              >
                <Text style={[styles.filterChipText, jvMode === 'multiline' && styles.filterChipTextActive]}>
                  Multi-Line JV ({jvLines.length} lines)
                </Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 460 }} showsVerticalScrollIndicator={false}>
              {jvError ? <Text style={styles.errTxt}>{jvError}</Text> : null}

              {jvMode === 'simple' ? (
                <>
                  <Text style={styles.fieldLbl}>Transaction Type</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                    {[
                      { k: 'cash_to_bank', l: 'Cash → Bank Deposit' },
                      { k: 'bank_to_cash', l: 'Bank → Cash Withdrawal' },
                      { k: 'owner_capital', l: 'Owner Capital (+)' },
                      { k: 'owner_drawing', l: 'Owner Drawing (-)' },
                      { k: 'manual_journal', l: 'Custom Transfer' },
                      { k: 'adjustment', l: 'Adjustment' },
                    ].map((t) => (
                      <TouchableOpacity
                        key={t.k}
                        onPress={() => applyJournalPreset(t.k as JournalEntryKind)}
                        style={[styles.filterChip, jvKind === t.k && styles.filterChipActive]}
                      >
                        <Text style={[styles.filterChipText, jvKind === t.k && styles.filterChipTextActive]}>{t.l}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <View style={{ gap: 10 }}>
                    <RoyalDropdown
                      label="Debit / Receiving Account (Dr)"
                      options={accountDropdownOptions}
                      value={jvDebitCode}
                      onSelect={(v) => setJvDebitCode(String(v))}
                    />
                    <RoyalDropdown
                      label="Credit / Source Account (Cr)"
                      options={accountDropdownOptions}
                      value={jvCreditCode}
                      onSelect={(v) => setJvCreditCode(String(v))}
                    />
                  </View>

                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.fieldLbl}>Amount (Rs.) *</Text>
                      <TextInput
                        style={[styles.input, { fontSize: 16, fontWeight: '900' }]}
                        keyboardType="numeric"
                        value={jvAmount}
                        onChangeText={(t) => setJvAmount(t.replace(/[^0-9]/g, ''))}
                        placeholder="0"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.fieldLbl}>Date</Text>
                      <TextInput style={styles.input} value={jvDate} onChangeText={setJvDate} placeholder="YYYY-MM-DD" />
                    </View>
                    <View style={{ flex: 0.7 }}>
                      <Text style={styles.fieldLbl}>Time</Text>
                      <TextInput style={styles.input} value={jvTime} onChangeText={setJvTime} placeholder="HH:MM" />
                    </View>
                  </View>
                </>
              ) : (
                <>
                  <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.fieldLbl}>Date</Text>
                      <TextInput style={styles.input} value={jvDate} onChangeText={setJvDate} placeholder="YYYY-MM-DD" />
                    </View>
                    <View style={{ flex: 0.7 }}>
                      <Text style={styles.fieldLbl}>Time</Text>
                      <TextInput style={styles.input} value={jvTime} onChangeText={setJvTime} placeholder="HH:MM" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.fieldLbl}>Voucher Type</Text>
                      <View style={{ flexDirection: 'row', gap: 4, marginTop: 2 }}>
                        {([
                          { k: 'manual_journal', l: 'JV' },
                          { k: 'adjustment', l: 'Adj' },
                          { k: 'opening_balance', l: 'Open' },
                        ] as const).map((t) => (
                          <TouchableOpacity
                            key={t.k}
                            onPress={() => setJvKind(t.k)}
                            style={[styles.filterChip, { paddingHorizontal: 8 }, jvKind === t.k && styles.filterChipActive]}
                          >
                            <Text style={[styles.filterChipText, jvKind === t.k && styles.filterChipTextActive]}>{t.l}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>
                  </View>

                  <View style={{ gap: 8 }}>
                    {jvLines.map((ln, idx) => (
                      <View
                        key={ln.id}
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          backgroundColor: '#F8FAFC',
                          borderWidth: 1,
                          borderColor: '#E2E8F0',
                          gap: 8,
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#52141C' }}>Line #{idx + 1}</Text>
                          {jvLines.length > 2 && (
                            <TouchableOpacity
                              onPress={() => setJvLines((prev) => prev.filter((x) => x.id !== ln.id))}
                            >
                              <Ionicons name="trash-outline" size={15} color="#EF4444" />
                            </TouchableOpacity>
                          )}
                        </View>
                        <RoyalDropdown
                          label="Account Head"
                          options={accountDropdownOptions}
                          value={ln.accountCode}
                          onSelect={(v) =>
                            setJvLines((prev) =>
                              prev.map((x) => (x.id === ln.id ? { ...x, accountCode: String(v) } : x))
                            )
                          }
                        />
                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.fieldLbl}>Debit (Dr)</Text>
                            <TextInput
                              style={[styles.input, { fontWeight: '800', color: '#047857' }]}
                              keyboardType="numeric"
                              value={ln.debit}
                              placeholder="0"
                              onChangeText={(t) => {
                                const clean = t.replace(/[^0-9]/g, '');
                                setJvLines((prev) =>
                                  prev.map((x) => (x.id === ln.id ? { ...x, debit: clean, credit: clean ? '' : x.credit } : x))
                                );
                              }}
                            />
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.fieldLbl}>Credit (Cr)</Text>
                            <TextInput
                              style={[styles.input, { fontWeight: '800', color: '#B91C1C' }]}
                              keyboardType="numeric"
                              value={ln.credit}
                              placeholder="0"
                              onChangeText={(t) => {
                                const clean = t.replace(/[^0-9]/g, '');
                                setJvLines((prev) =>
                                  prev.map((x) => (x.id === ln.id ? { ...x, credit: clean, debit: clean ? '' : x.debit } : x))
                                );
                              }}
                            />
                          </View>
                          <View style={{ flex: 1.3 }}>
                            <Text style={styles.fieldLbl}>Line Note</Text>
                            <TextInput
                              style={styles.input}
                              value={ln.memo}
                              placeholder="Optional memo"
                              onChangeText={(t) =>
                                setJvLines((prev) =>
                                  prev.map((x) => (x.id === ln.id ? { ...x, memo: t } : x))
                                )
                              }
                            />
                          </View>
                        </View>
                      </View>
                    ))}
                  </View>

                  <TouchableOpacity
                    onPress={() =>
                      setJvLines((prev) => [
                        ...prev,
                        { id: `ln-${Date.now()}-${prev.length + 1}`, accountCode: '1010', debit: '', credit: '', memo: '' },
                      ])
                    }
                    style={{
                      marginTop: 8,
                      paddingVertical: 8,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderStyle: 'dashed',
                      borderColor: '#52141C',
                      alignItems: 'center',
                      flexDirection: 'row',
                      justifyContent: 'center',
                      gap: 6,
                    }}
                  >
                    <Ionicons name="add-outline" size={16} color="#52141C" />
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#52141C' }}>Add Another Line</Text>
                  </TouchableOpacity>

                  {/* Live Balance Indicator */}
                  <View
                    style={{
                      marginTop: 10,
                      padding: 10,
                      borderRadius: 10,
                      backgroundColor: jvMultiTotals.balanced ? '#ECFDF5' : '#FEF2F2',
                      borderWidth: 1,
                      borderColor: jvMultiTotals.balanced ? '#10B981' : '#EF4444',
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 6,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#047857' }}>
                      Total Dr: Rs. {jvMultiTotals.debit.toLocaleString()}
                    </Text>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#B91C1C' }}>
                      Total Cr: Rs. {jvMultiTotals.credit.toLocaleString()}
                    </Text>
                    <Text
                      style={{
                        fontSize: 11.5,
                        fontWeight: '900',
                        color: jvMultiTotals.balanced ? '#047857' : '#DC2626',
                      }}
                    >
                      {jvMultiTotals.balanced
                        ? 'BALANCED ✓'
                        : `Diff: Rs. ${Math.abs(jvMultiTotals.diff).toLocaleString()}`}
                    </Text>
                  </View>
                </>
              )}

              <Text style={[styles.fieldLbl, { marginTop: 10 }]}>Narration / Description</Text>
              <TextInput style={styles.input} value={jvDesc} onChangeText={setJvDesc} placeholder="e.g. Monthly rent & utility adjustment" />

              <Text style={[styles.fieldLbl, { marginTop: 10 }]}>Slip / Cheque Ref (Optional)</Text>
              <TextInput style={styles.input} value={jvRef} onChangeText={setJvRef} placeholder="e.g. SLIP-4410" />
            </ScrollView>

            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 14 }}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setJvModalOpen(false)}>
                <Text style={{ fontWeight: '700', color: '#475569' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.saveBtn,
                  jvMode === 'multiline' && !jvMultiTotals.balanced && { opacity: 0.5 },
                ]}
                onPress={handleSaveJournal}
              >
                <Text style={{ fontWeight: '900', color: '#F3D179' }}>Post Voucher</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ================================================================ */}
      {/* MODAL: ADD CUSTOM ACCOUNT HEAD (NO MANUAL CODE NEEDED!) */}
      {/* ================================================================ */}
      <Modal visible={coaModalOpen} transparent animationType="fade" onRequestClose={() => setCoaModalOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, isMobile && { width: '95%' }]}>
            <View style={styles.modalHdr}>
              <Text style={styles.modalTitle}>Create New Account Head</Text>
              <TouchableOpacity onPress={() => setCoaModalOpen(false)}>
                <Ionicons name="close" size={22} color="#64748B" />
              </TouchableOpacity>
            </View>
            {coaError ? <Text style={styles.errTxt}>{coaError}</Text> : null}

            <Text style={styles.fieldLbl}>Account Category</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {(['asset', 'liability', 'equity', 'revenue', 'expense'] as AccountClass[]).map((c) => (
                <TouchableOpacity
                  key={c}
                  onPress={() => setCoaClass(c)}
                  style={[styles.filterChip, coaClass === c && styles.filterChipActive]}
                >
                  <Text style={[styles.filterChipText, coaClass === c && styles.filterChipTextActive]}>
                    {CLASS_META[c].title.split(' ')[0]}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.fieldLbl}>Account Head Name *</Text>
            <TextInput style={styles.input} value={coaName} onChangeText={setCoaName} placeholder="e.g. Meezan Bank Main A/C" />

            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLbl}>Urdu Title (Optional)</Text>
                <TextInput style={styles.input} value={coaUrdu} onChangeText={setCoaUrdu} placeholder="میزان بینک" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLbl}>Opening Balance (Rs.)</Text>
                <TextInput style={styles.input} keyboardType="numeric" value={coaOpening} onChangeText={setCoaOpening} placeholder="0" />
              </View>
            </View>

            <Text style={[styles.fieldLbl, { marginTop: 10 }]}>Description (Optional)</Text>
            <TextInput style={styles.input} value={coaDesc} onChangeText={setCoaDesc} placeholder="Purpose / account details" />

            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setCoaModalOpen(false)}>
                <Text style={{ fontWeight: '700', color: '#475569' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveBtn} onPress={handleSaveCustomCoa}>
                <Text style={{ fontWeight: '900', color: '#F3D179' }}>Add Account</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  content: { padding: 20, gap: 14, paddingBottom: 44 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 20, fontWeight: '900', color: '#52141C' },
  headerBtns: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 9,
  },
  refreshBtnText: { fontSize: 12, fontWeight: '800', color: '#047857' },
  primaryGoldBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#D4AF37',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  primaryGoldBtnText: { fontSize: 12, fontWeight: '900', color: '#24050A' },
  secondaryBurgundyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#52141C',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  secondaryBurgundyBtnText: { fontSize: 12, fontWeight: '800', color: '#F3D179' },
  printBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  printBtnText: { fontSize: 12, fontWeight: '800', color: '#52141C' },
  periodBar: {
    backgroundColor: '#FFFFFF',
    padding: 10,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  periodPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
  },
  periodPillActive: { backgroundColor: '#52141C' },
  periodPillText: { fontSize: 12, fontWeight: '800', color: '#475569' },
  periodPillTextActive: { color: '#F3D179' },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCard: {
    flex: 1,
    minWidth: 210,
    backgroundColor: '#FFFFFF',
    borderRadius: 11,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderLeftWidth: 4,
    padding: 13,
    gap: 3,
  },
  kpiLbl: { fontSize: 10.5, fontWeight: '800', color: '#64748B' },
  kpiVal: { fontSize: 19, fontWeight: '900' },
  kpiHint: { fontSize: 11, color: '#475569', fontWeight: '600' },
  tabBar: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tabBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  tabBtnActive: { backgroundColor: '#52141C', borderColor: '#D4AF37' },
  tabBtnText: { fontSize: 12.5, fontWeight: '800', color: '#475569' },
  tabBtnTextActive: { color: '#F3D179' },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    overflow: 'hidden',
  },
  cardHeader: { padding: 13, borderBottomWidth: 1, borderBottomColor: '#E2E8F0', backgroundColor: '#F8FAFC' },
  cardTitle: { fontSize: 13.5, fontWeight: '900', color: '#0F172A' },
  coaClassHeader: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  coaClassTitle: { fontSize: 13.5, fontWeight: '900' },
  coaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  accIconOrb: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coaAccName: { fontSize: 14, fontWeight: '800', color: '#0F172A', textAlign: 'left' },
  coaAccSub: { fontSize: 11.5, color: '#64748B', marginTop: 2, textAlign: 'left' },
  coaBalVal: { fontSize: 15, fontWeight: '900' },
  ledgerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  filterChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  filterChipActive: { backgroundColor: '#52141C', borderColor: '#D4AF37' },
  filterChipText: { fontSize: 11.5, fontWeight: '800', color: '#475569' },
  filterChipTextActive: { color: '#F3D179' },
  stmtRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  stmtLbl: { fontSize: 12.5, color: '#334155', fontWeight: '600' },
  stmtVal: { fontSize: 12.5, color: '#0F172A', fontWeight: '800' },
  stmtTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 7,
    borderBottomWidth: 1.5,
    borderBottomColor: '#CBD5E1',
  },
  stmtTotalLbl: { fontSize: 13.5, fontWeight: '900', color: '#0F172A' },
  stmtTotalVal: { fontSize: 14, fontWeight: '900', color: '#0F172A' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 520,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 18,
  },
  modalHdr: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  modalTitle: { fontSize: 16, fontWeight: '900', color: '#52141C' },
  errTxt: { color: '#DC2626', fontSize: 12, fontWeight: '800', marginBottom: 8 },
  fieldLbl: { fontSize: 11.5, fontWeight: '800', color: '#334155', marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0F172A',
    backgroundColor: '#F8FAFC',
  },
  cancelBtn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, backgroundColor: '#F1F5F9' },
  saveBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 8, backgroundColor: '#52141C' },
});
