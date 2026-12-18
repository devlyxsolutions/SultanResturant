import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  Modal,
  Platform,
  Alert,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  Invoice,
  useRestaurantStore,
  StaffMember,
  SalaryPayment,
  StaffLedgerEntry,
  StaffLedgerEntryType,
} from '../../store/restaurantStore';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { broadcastImmediately } from '../../services/syncService';
import {
  buildEmployeeKhataPrintHtml,
  computeEmployeeKhata,
  getEntryTypeDisplay,
} from '../../utils/payrollLedgerHelpers';
import { downloadHtmlAsPdf, printHtmlDocument } from '../../utils/shiftReportHelpers';
import { printInvoiceReceipt } from '../Invoice';
import { PaginationBar } from '../PaginationBar';
import SalaryVoucherModal from './SalaryVoucherModal';

interface PayrollTabProps {
  canViewSalaries?: boolean;
}

export default function PayrollTab({ canViewSalaries = true }: PayrollTabProps) {
  const { width } = useWindowDimensions();
  const isMobile = width < 768;

  const systemSettings = useSettingsStore((state) => state.settings);
  const currentUser = useAuthStore((state) => state.user);
  const staff = useRestaurantStore((state) => state.staff) || [];
  const attendance = useRestaurantStore((state) => state.attendance) || [];
  const salaryPayments = useRestaurantStore((state) => state.salaryPayments) || [];
  const staffLedgerEntries = useRestaurantStore((state) => state.staffLedgerEntries) || [];
  const invoices = useRestaurantStore((state) => state.invoices) || [];
  const recordSalaryPayment = useRestaurantStore((state) => state.recordSalaryPayment);
  const deleteSalaryPayment = useRestaurantStore((state) => state.deleteSalaryPayment);
  const recordStaffLedgerEntry = useRestaurantStore((state) => state.recordStaffLedgerEntry);
  const deleteStaffLedgerEntry = useRestaurantStore((state) => state.deleteStaffLedgerEntry);
  const [staffSearch, setStaffSearch] = useState('');

  // Month state in YYYY-MM format
  const [selectedMonth, setSelectedMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });

  // Modal States
  const [payModalVisible, setPayModalVisible] = useState(false);
  const [targetStaff, setTargetStaff] = useState<StaffMember | null>(null);

  // Pay Form State
  const [payBase, setPayBase] = useState('0');
  const [payBonus, setPayBonus] = useState('0');
  const [payOvertime, setPayOvertime] = useState('0');
  const [payDeductions, setPayDeductions] = useState('0');
  const [payAdvance, setPayAdvance] = useState('0');
  const [payMethod, setPayMethod] = useState<'cash' | 'bank' | 'online'>('cash');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [payNotes, setPayNotes] = useState('');
  const [formError, setFormError] = useState('');

  // Voucher Viewer State
  const [activeVoucher, setActiveVoucher] = useState<SalaryPayment | null>(null);
  const [voucherModalVisible, setVoucherModalVisible] = useState(false);

  // Employee Khata / Advance Entry Modal State
  const [khataEntryModalOpen, setKhataEntryModalOpen] = useState(false);
  const [khataTargetStaff, setKhataTargetStaff] = useState<StaffMember | null>(null);
  const [khataEntryType, setKhataEntryType] = useState<Extract<StaffLedgerEntryType, 'advance' | 'advance_repayment' | 'bonus' | 'fine_deduction'>>('advance');
  const [khataAmount, setKhataAmount] = useState('');
  const [khataMethod, setKhataMethod] = useState<'cash' | 'bank' | 'online'>('cash');
  const [khataDate, setKhataDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [khataTime, setKhataTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [khataNote, setKhataNote] = useState('');
  const [khataError, setKhataError] = useState('');

  // Individual Employee Ledger (Khata Viewer Modal)
  const [viewingKhataStaff, setViewingKhataStaff] = useState<StaffMember | null>(null);
  const [khataMonthScope, setKhataMonthScope] = useState<'all' | 'month'>('all');
  const [payrollPage, setPayrollPage] = useState(1);
  const [payrollPageSize, setPayrollPageSize] = useState(15);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(10);
  const [inlineKhataType, setInlineKhataType] = useState<'advance_repayment' | 'advance' | 'staff_purchase' | 'fine_deduction'>('advance_repayment');
  const [inlineKhataAmount, setInlineKhataAmount] = useState('');
  const [inlineKhataMethod, setInlineKhataMethod] = useState<'cash' | 'online'>('cash');
  const [inlineKhataNote, setInlineKhataNote] = useState('');
  const [inlineKhataError, setInlineKhataError] = useState('');
  const [isSavingKhataPdf, setIsSavingKhataPdf] = useState(false);
  const [viewingKhataInvoice, setViewingKhataInvoice] = useState<Invoice | null>(null);

  // Change Month
  const changeMonth = (delta: number) => {
    const [yearStr, monthStr] = selectedMonth.split('-');
    let year = parseInt(yearStr, 10);
    let month = parseInt(monthStr, 10) + delta;
    if (month > 12) {
      month = 1;
      year++;
    } else if (month < 1) {
      month = 12;
      year--;
    }
    setSelectedMonth(`${year}-${String(month).padStart(2, '0')}`);
  };

  const formattedMonthTitle = useMemo(() => {
    try {
      const [y, m] = selectedMonth.split('-');
      const d = new Date(parseInt(y, 10), parseInt(m, 10) - 1, 1);
      return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    } catch {
      return selectedMonth;
    }
  }, [selectedMonth]);

  // Aggregate monthly payroll stats per staff member
  const staffPayrollRows = useMemo(() => {
    const stdHours = systemSettings.standardShiftHours || 8;
    return staff.map((member) => {
      const baseSalary = typeof member.monthlySalary === 'number' ? member.monthlySalary : 30000;
      const hourlyRate =
        typeof member.hourlyRate === 'number'
          ? member.hourlyRate
          : baseSalary > 0
            ? Math.round(baseSalary / (30 * stdHours))
            : 0;

      // Attendance records for this member in selectedMonth
      const monthAttendance = attendance.filter((a) => {
        return a.staffId === member.id && a.date.startsWith(selectedMonth);
      });

      let presentDays = 0;
      let absentDays = 0;
      let lateDays = 0;
      let leaveDays = 0;
      let totalOvertimeHours = 0;

      monthAttendance.forEach((rec) => {
        if (rec.status === 'Present') presentDays++;
        else if (rec.status === 'Late') {
          presentDays++;
          lateDays++;
        } else if (rec.status === 'Half Day') {
          presentDays += 0.5;
          absentDays += 0.5;
        } else if (rec.status === 'Absent') absentDays++;
        else if (rec.status === 'On Leave') leaveDays++;

        if (rec.overtimeHours) {
          totalOvertimeHours += rec.overtimeHours;
        }
      });

      // Auto deductions & overtime calculation
      const absentDeduction = Math.round((baseSalary / 30) * absentDays);
      const overtimeAmount = Math.round(totalOvertimeHours * hourlyRate);
      const estimatedNet = Math.max(0, baseSalary + overtimeAmount - absentDeduction);

      // Check if already paid for this month
      const existingPayment = salaryPayments.find(
        (p) => p.staffId === member.id && p.month === selectedMonth
      );

      // Compute Employee Khata / Advance + POS Khata Remaining Balance
      const khata = computeEmployeeKhata(member.id, staffLedgerEntries, selectedMonth, member.name, invoices);

      return {
        member,
        baseSalary,
        hourlyRate,
        presentDays,
        absentDays,
        lateDays,
        leaveDays,
        totalOvertimeHours,
        absentDeduction,
        overtimeAmount,
        estimatedNet: Math.max(0, baseSalary + overtimeAmount - absentDeduction - Math.min(khata.outstandingAdvanceBalance, baseSalary + overtimeAmount - absentDeduction)),
        grossBeforeAdvance: estimatedNet,
        khata,
        existingPayment,
        isPaid: !!existingPayment,
      };
    });
  }, [staff, attendance, salaryPayments, staffLedgerEntries, invoices, selectedMonth, systemSettings.standardShiftHours]);

  const visiblePayrollRows = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    if (!q) return staffPayrollRows;
    return staffPayrollRows.filter((r) =>
      r.member.name.toLowerCase().includes(q) ||
      String(r.member.designation || r.member.role || '').toLowerCase().includes(q) ||
      String(r.member.phone || '').toLowerCase().includes(q)
    );
  }, [staffPayrollRows, staffSearch]);

  // KPI Totals
  const payrollKPIs = useMemo(() => {
    let totalBudget = 0;
    let totalDisbursed = 0;
    let paidCount = 0;
    let totalOutstandingAdvances = 0;
    let monthAdvancesTotal = 0;

    staffPayrollRows.forEach((row) => {
      totalBudget += row.baseSalary;
      totalOutstandingAdvances += row.khata.outstandingAdvanceBalance;
      monthAdvancesTotal += row.khata.monthAdvancesTotal;
      if (row.existingPayment) {
        totalDisbursed += row.existingPayment.netPaid || 0;
        paidCount++;
      }
    });

    const totalPending = Math.max(0, totalBudget - totalDisbursed);
    return {
      totalBudget,
      totalDisbursed,
      totalPending,
      paidCount,
      totalStaff: staff.length,
      totalOutstandingAdvances,
      monthAdvancesTotal,
    };
  }, [staffPayrollRows, staff.length]);

  const openKhataEntryModal = (
    member: StaffMember,
    defaultType: Extract<StaffLedgerEntryType, 'advance' | 'advance_repayment' | 'bonus' | 'fine_deduction'> = 'advance'
  ) => {
    setKhataTargetStaff(member);
    setKhataEntryType(defaultType);
    setKhataAmount('');
    setKhataMethod('cash');
    const nowD = new Date();
    setKhataDate(nowD.toISOString().split('T')[0]);
    setKhataTime(nowD.toTimeString().slice(0, 5));
    setKhataNote('');
    setKhataError('');
    setKhataEntryModalOpen(true);
  };

  const handleSaveKhataEntry = () => {
    if (!khataTargetStaff) return;
    const num = Math.round(parseFloat(khataAmount) || 0);
    if (num <= 0) {
      setKhataError('Please enter a valid amount greater than 0.');
      return;
    }
    recordStaffLedgerEntry({
      staffId: khataTargetStaff.id,
      staffName: khataTargetStaff.name,
      entryType: khataEntryType,
      amount: num,
      paymentMethod: khataMethod,
      entryDate: khataDate.trim() || new Date().toISOString().split('T')[0],
      entryTime: khataTime.trim() || new Date().toTimeString().slice(0, 5),
      note: khataNote.trim(),
      recordedBy: currentUser?.name || 'Admin',
    });
    broadcastImmediately();
    setKhataEntryModalOpen(false);
  };

  const handleSaveInlineKhataEntry = () => {
    if (!viewingKhataStaff) return;
    const num = Math.round(Number(inlineKhataAmount || 0));
    if (!num || num <= 0) {
      setInlineKhataError('Valid amount (Rs. > 0) darj karein.');
      return;
    }
    setInlineKhataError('');
    const nowD = new Date();
    recordStaffLedgerEntry({
      staffId: viewingKhataStaff.id,
      staffName: viewingKhataStaff.name,
      entryType: inlineKhataType,
      amount: num,
      paymentMethod: inlineKhataMethod,
      entryDate: nowD.toISOString().split('T')[0],
      entryTime: nowD.toTimeString().slice(0, 5),
      note: inlineKhataNote.trim() || undefined,
      recordedBy: currentUser?.name || 'Admin',
      skipAutoExpense: inlineKhataType === 'staff_purchase' || inlineKhataType === 'advance_repayment' || inlineKhataType === 'fine_deduction',
    });
    setInlineKhataAmount('');
    setInlineKhataNote('');
    broadcastImmediately();
  };

  const handleDeleteKhataEntry = (entry: StaffLedgerEntry) => {
    const meta = getEntryTypeDisplay(entry.entryType);
    const msg = `Remove "${meta.label}" entry of Rs. ${entry.amount.toLocaleString()} for ${entry.staffName}?`;
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(msg)) {
        deleteStaffLedgerEntry(entry.id);
        broadcastImmediately();
      }
    } else {
      Alert.alert('Remove Khata Entry', msg, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            deleteStaffLedgerEntry(entry.id);
            broadcastImmediately();
          },
        },
      ]);
    }
  };

  // Open Pay Modal (auto-applies employee's outstanding Advance Balance!)
  const openPaySalaryModal = (row: (typeof staffPayrollRows)[0]) => {
    const gross = row.grossBeforeAdvance;
    const advDue = Math.min(row.khata.outstandingAdvanceBalance, gross);
    setTargetStaff(row.member);
    setPayBase(row.baseSalary.toString());
    setPayBonus(row.khata.monthBonusTotal > 0 ? String(row.khata.monthBonusTotal) : '0');
    setPayOvertime(row.overtimeAmount.toString());
    setPayDeductions(String(row.absentDeduction + row.khata.monthFinesTotal));
    setPayAdvance(String(advDue));
    setPayMethod('cash');
    setPayDate(new Date().toISOString().split('T')[0]);
    setPayNotes(`Monthly salary for ${formattedMonthTitle}${advDue > 0 ? ` (Advance Rs. ${advDue.toLocaleString()} settled)` : ''}`);
    setFormError('');
    setPayModalVisible(true);
  };

  // Live Reactive Net Total in Modal
  const modalNetTotal = useMemo(() => {
    const b = parseFloat(payBase) || 0;
    const bon = parseFloat(payBonus) || 0;
    const ot = parseFloat(payOvertime) || 0;
    const ded = parseFloat(payDeductions) || 0;
    const adv = parseFloat(payAdvance) || 0;
    return Math.max(0, b + bon + ot - ded - adv);
  }, [payBase, payBonus, payOvertime, payDeductions, payAdvance]);

  // Record Salary Payment
  const handleConfirmPayment = () => {
    if (!targetStaff) return;
    const baseNum = parseFloat(payBase) || 0;
    if (baseNum <= 0) {
      setFormError('Please enter a valid base salary');
      return;
    }

    const newPayment = recordSalaryPayment({
      staffId: targetStaff.id,
      staffName: targetStaff.name,
      month: selectedMonth,
      paymentDate: payDate,
      baseSalary: baseNum,
      bonusAmount: parseFloat(payBonus) || 0,
      overtimeAmount: parseFloat(payOvertime) || 0,
      deductionAmount: parseFloat(payDeductions) || 0,
      advanceDeduction: parseFloat(payAdvance) || 0,
      netPaid: modalNetTotal,
      paymentMethod: payMethod,
      status: 'Paid',
      notes: payNotes.trim(),
    });

    broadcastImmediately();
    setPayModalVisible(false);

    // Open Royal Voucher view automatically
    setActiveVoucher(newPayment);
    setVoucherModalVisible(true);
  };

  // Open Voucher Viewer
  const openVoucher = (payment: SalaryPayment, member?: StaffMember) => {
    setActiveVoucher(payment);
    setTargetStaff(member || staff.find((s) => s.id === payment.staffId) || null);
    setVoucherModalVisible(true);
  };

  // Delete Voucher
  const handleDeleteVoucher = (pId: string, empName: string) => {
    const msg = `Are you sure you want to delete and void salary voucher for ${empName}?`;
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(msg)) {
        deleteSalaryPayment(pId);
        broadcastImmediately();
      }
    } else {
      Alert.alert('Void Voucher', msg, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            deleteSalaryPayment(pId);
            broadcastImmediately();
          },
        },
      ]);
    }
  };

  return (
    <View style={styles.container}>
      {/* Month Control Bar */}
      <View style={styles.monthBar}>
        <View style={styles.monthNavGroup}>
          <TouchableOpacity
            style={styles.monthArrowBtn}
            onPress={() => changeMonth(-1)}
            activeOpacity={0.7}
          >
            <Ionicons name="chevron-back" size={18} color="#52171B" />
          </TouchableOpacity>

          <View style={styles.monthTitleBox}>
            <Ionicons name="calendar-outline" size={18} color="#52171B" />
            <Text style={styles.monthTitleText}>{formattedMonthTitle}</Text>
          </View>

          <TouchableOpacity
            style={styles.monthArrowBtn}
            onPress={() => changeMonth(1)}
            activeOpacity={0.7}
          >
            <Ionicons name="chevron-forward" size={18} color="#52171B" />
          </TouchableOpacity>
        </View>

        <View style={styles.monthRightBadge}>
          <Text style={styles.monthBadgeText}>
            PAID: {payrollKPIs.paidCount} / {payrollKPIs.totalStaff} EMPLOYEES
          </Text>
        </View>
      </View>

      {/* KPI Cards Row */}
      <View style={styles.kpiRow}>
        <View style={[styles.kpiCard, { backgroundColor: '#F8FAFC', borderColor: '#E2E8F0' }]}>
          <View style={[styles.kpiIconOrb, { backgroundColor: '#E2E8F0' }]}>
            <Ionicons name="briefcase-outline" size={20} color="#334155" />
          </View>
          <View>
            <Text style={[styles.kpiValue, { color: '#0F172A' }]}>
              {canViewSalaries ? `Rs. ${payrollKPIs.totalBudget.toLocaleString()}` : '••••••'}
            </Text>
            <Text style={styles.kpiLabel}>Total Monthly Payroll</Text>
          </View>
        </View>

        <View style={[styles.kpiCard, { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }]}>
          <View style={[styles.kpiIconOrb, { backgroundColor: '#D1FAE5' }]}>
            <Ionicons name="checkmark-done-circle" size={20} color="#059669" />
          </View>
          <View>
            <Text style={[styles.kpiValue, { color: '#065F46' }]}>
              {canViewSalaries ? `Rs. ${payrollKPIs.totalDisbursed.toLocaleString()}` : '••••••'}
            </Text>
            <Text style={styles.kpiLabel}>Disbursed / Paid (ادا شدہ)</Text>
          </View>
        </View>

        <View style={[styles.kpiCard, { backgroundColor: '#FEF3C7', borderColor: '#FDE68A' }]}>
          <View style={[styles.kpiIconOrb, { backgroundColor: '#FDE68A' }]}>
            <Ionicons name="hourglass-outline" size={20} color="#D97706" />
          </View>
          <View>
            <Text style={[styles.kpiValue, { color: '#92400E' }]}>
              {canViewSalaries ? `Rs. ${payrollKPIs.totalPending.toLocaleString()}` : '••••••'}
            </Text>
            <Text style={styles.kpiLabel}>Pending Balance (بقایا)</Text>
          </View>
        </View>

        <View style={[styles.kpiCard, { backgroundColor: '#FFFBEB', borderColor: '#FCD34D' }]}>
          <View style={[styles.kpiIconOrb, { backgroundColor: '#FDE68A' }]}>
            <Ionicons name="wallet-outline" size={20} color="#B45309" />
          </View>
          <View>
            <Text style={[styles.kpiValue, { color: '#92400E' }]}>
              {canViewSalaries ? `Rs. ${payrollKPIs.totalOutstandingAdvances.toLocaleString()}` : '••••••'}
            </Text>
            <Text style={styles.kpiLabel}>Active Advances Khata ({formattedMonthTitle}: Rs. {payrollKPIs.monthAdvancesTotal.toLocaleString()})</Text>
          </View>
        </View>
      </View>

      {/* Employee Search Filter */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#FFFFFF', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', paddingHorizontal: 12, paddingVertical: 8, marginBottom: 12 }}>
        <Ionicons name="search" size={16} color="#64748B" />
        <TextInput
          style={{ flex: 1, fontSize: 13, fontWeight: '600', color: '#0F172A', paddingVertical: 2 }}
          value={staffSearch}
          onChangeText={setStaffSearch}
          placeholder="Search employee by name, role or phone for Payroll / Advance Khata..."
          placeholderTextColor="#94A3B8"
        />
        {staffSearch.length > 0 && (
          <TouchableOpacity onPress={() => setStaffSearch('')}>
            <Ionicons name="close-circle" size={16} color="#94A3B8" />
          </TouchableOpacity>
        )}
      </View>

      {/* Employee Payroll Table (Desktop) / Cards (Mobile) */}
      <View style={styles.payrollCard}>
        <View style={styles.payrollHeaderRow}>
          <Text style={styles.payrollTableTitle}>
            Monthly Payroll & Attendance Sheet ({formattedMonthTitle})
          </Text>
          <Text style={styles.payrollTableSub}>
            Auto-calculates absent deductions and overtime based on attendance records
          </Text>
        </View>

        {(() => {
          const totalPayPages = Math.max(1, Math.ceil(visiblePayrollRows.length / payrollPageSize));
          const safePayPage = Math.min(payrollPage, totalPayPages);
          const pagedPayRows = visiblePayrollRows.slice((safePayPage - 1) * payrollPageSize, safePayPage * payrollPageSize);
          return isMobile ? (
          <View style={{ padding: 12, gap: 12 }}>
            {pagedPayRows.map((row) => (
              <View key={row.member.id} style={styles.mobileRowCard}>
                <View style={styles.mobileRowTop}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.staffName}>{row.member.name}</Text>
                    <Text style={styles.staffRole}>
                      {row.member.designation || row.member.role} • {row.member.cnic || 'No CNIC'}
                    </Text>
                  </View>

                  {row.isPaid ? (
                    <View style={styles.paidBadge}>
                      <Ionicons name="checkmark-circle" size={13} color="#059669" />
                      <Text style={styles.paidBadgeText}>PAID</Text>
                    </View>
                  ) : (
                    <View style={styles.pendingBadge}>
                      <Ionicons name="time" size={13} color="#D97706" />
                      <Text style={styles.pendingBadgeText}>PENDING</Text>
                    </View>
                  )}
                </View>

                {/* Financial Summary Grid */}
                <View style={styles.mobileFinGrid}>
                  <View style={styles.finCol}>
                    <Text style={styles.finLabel}>Base Salary:</Text>
                    <Text style={styles.finVal}>
                      {canViewSalaries ? `Rs. ${row.baseSalary.toLocaleString()}` : '••••••'}
                    </Text>
                  </View>
                  <View style={styles.finCol}>
                    <Text style={styles.finLabel}>Advance Due (کھاتہ):</Text>
                    <Text style={[styles.finVal, { color: row.khata.outstandingAdvanceBalance > 0 ? '#B45309' : '#047857' }]}>
                      {canViewSalaries ? `Rs. ${row.khata.outstandingAdvanceBalance.toLocaleString()}` : '••••••'}
                    </Text>
                  </View>
                  <View style={styles.finCol}>
                    <Text style={styles.finLabel}>Net Payable:</Text>
                    <Text style={[styles.finVal, { color: '#52171B', fontWeight: '900' }]}>
                      {canViewSalaries
                        ? `Rs. ${(row.existingPayment ? row.existingPayment.netPaid : row.estimatedNet).toLocaleString()}`
                        : '••••••'}
                    </Text>
                  </View>
                </View>

                {/* Card Actions: Khata + Give Advance + Pay Salary */}
                <View style={[styles.mobileActionBox, { flexDirection: 'row', flexWrap: 'wrap', gap: 6 }]}>
                  <TouchableOpacity
                    style={[styles.khataMiniBtn, { flex: 1, minWidth: 95, justifyContent: 'center' }]}
                    onPress={() => openKhataEntryModal(row.member, 'advance')}
                  >
                    <Ionicons name="add-circle-outline" size={14} color="#92400E" />
                    <Text style={styles.khataMiniBtnText}>+ Advance</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.khataViewBtn, { flex: 1, minWidth: 95, justifyContent: 'center' }]}
                    onPress={() => setViewingKhataStaff(row.member)}
                  >
                    <Ionicons name="book-outline" size={14} color="#1E40AF" />
                    <Text style={styles.khataViewBtnText}>Khata ({row.khata.entriesNewestFirst.length})</Text>
                  </TouchableOpacity>
                  {row.isPaid ? (
                    <TouchableOpacity
                      style={[styles.viewVoucherBtn, { flex: 1.3, minWidth: 130, justifyContent: 'center' }]}
                      onPress={() => openVoucher(row.existingPayment!, row.member)}
                    >
                      <Ionicons name="receipt-outline" size={14} color="#52171B" />
                      <Text style={styles.viewVoucherText}>
                        Slip ({row.existingPayment?.voucherNumber})
                      </Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={[styles.paySalaryBtn, { flex: 1.3, minWidth: 130, justifyContent: 'center' }]}
                      onPress={() => openPaySalaryModal(row)}
                    >
                      <Ionicons name="cash-outline" size={15} color="#FFFFFF" />
                      <Text style={styles.paySalaryText}>Pay Salary</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            ))}
            <PaginationBar
              currentPage={safePayPage}
              totalItems={visiblePayrollRows.length}
              pageSize={payrollPageSize}
              onPageChange={setPayrollPage}
              onPageSizeChange={(sz) => {
                setPayrollPageSize(sz);
                setPayrollPage(1);
              }}
              itemLabel="employees"
            />
          </View>
        ) : (
          /* Desktop Table View */
          <View style={styles.table}>
            <View style={styles.thRow}>
              <Text style={[styles.th, { flex: 1.9 }]}>EMPLOYEE & CNIC</Text>
              <Text style={[styles.th, { flex: 1.2 }]}>BASE SALARY</Text>
              <Text style={[styles.th, { flex: 1.5 }]}>ATTENDANCE (P/A/OT)</Text>
              <Text style={[styles.th, { flex: 1.3 }]}>ADVANCE KHATA</Text>
              <Text style={[styles.th, { flex: 1.2 }]}>NET PAYABLE</Text>
              <Text style={[styles.th, { flex: 1.0 }]}>STATUS</Text>
              <Text style={[styles.th, { flex: 2.3, textAlign: 'right' }]}>ACTIONS & KHATA</Text>
            </View>

            {pagedPayRows.map((row) => (
              <View key={row.member.id} style={styles.tr}>
                {/* Employee */}
                <View style={[styles.td, { flex: 1.9 }]}>
                  <Text style={styles.staffName}>{row.member.name}</Text>
                  <Text style={styles.staffRole}>
                    {row.member.designation || row.member.role} • {row.member.cnic || 'No CNIC'}
                  </Text>
                </View>

                {/* Base Salary */}
                <View style={[styles.td, { flex: 1.2 }]}>
                  <Text style={styles.tdBold}>
                    {canViewSalaries ? `Rs. ${row.baseSalary.toLocaleString()}` : '••••••'}
                  </Text>
                </View>

                {/* Attendance */}
                <View style={[styles.td, { flex: 1.5 }]}>
                  <Text style={styles.tdText}>
                    <Text style={{ color: '#059669', fontWeight: '800' }}>{row.presentDays}P</Text>
                    {row.absentDays > 0 ? (
                      <Text style={{ color: '#DC2626', fontWeight: '800' }}> • {row.absentDays}A (-Rs.{row.absentDeduction.toLocaleString()})</Text>
                    ) : null}
                  </Text>
                  {row.totalOvertimeHours > 0 ? (
                    <Text style={{ fontSize: 11, color: '#059669', fontWeight: '700', marginTop: 2 }}>
                      +{row.totalOvertimeHours}h OT (+Rs.{row.overtimeAmount.toLocaleString()})
                    </Text>
                  ) : null}
                </View>

                {/* Advance Khata Balance */}
                <View style={[styles.td, { flex: 1.3 }]}>
                  <Text
                    style={[
                      styles.tdBold,
                      { color: row.khata.outstandingAdvanceBalance > 0 ? '#B45309' : '#047857' },
                    ]}
                  >
                    {canViewSalaries
                      ? row.khata.outstandingAdvanceBalance > 0
                        ? `Due: Rs. ${row.khata.outstandingAdvanceBalance.toLocaleString()}`
                        : 'Clear (Rs. 0)'
                      : '••••••'}
                  </Text>
                  {row.khata.monthAdvancesTotal > 0 && canViewSalaries && (
                    <Text style={{ fontSize: 10.5, color: '#64748B', fontWeight: '600', marginTop: 1 }}>
                      This mo: +Rs. {row.khata.monthAdvancesTotal.toLocaleString()}
                    </Text>
                  )}
                </View>

                {/* Net Payable */}
                <View style={[styles.td, { flex: 1.2 }]}>
                  <Text style={[styles.tdBold, { color: '#52171B', fontSize: 13.5 }]}>
                    {canViewSalaries
                      ? `Rs. ${(row.existingPayment ? row.existingPayment.netPaid : row.estimatedNet).toLocaleString()}`
                      : '••••••'}
                  </Text>
                </View>

                {/* Status */}
                <View style={[styles.td, { flex: 1.0 }]}>
                  {row.isPaid ? (
                    <View style={styles.paidBadge}>
                      <Ionicons name="checkmark-circle" size={12} color="#059669" />
                      <Text style={styles.paidBadgeText}>PAID</Text>
                    </View>
                  ) : (
                    <View style={styles.pendingBadge}>
                      <Ionicons name="time" size={12} color="#D97706" />
                      <Text style={styles.pendingBadgeText}>PENDING</Text>
                    </View>
                  )}
                </View>

                {/* Actions: + Advance, Khata, Pay Salary */}
                <View style={[styles.td, { flex: 2.3, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }]}>
                  <TouchableOpacity
                    style={styles.khataMiniBtn}
                    onPress={() => openKhataEntryModal(row.member, 'advance')}
                  >
                    <Ionicons name="add-circle-outline" size={13} color="#92400E" />
                    <Text style={styles.khataMiniBtnText}>Advance</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.khataViewBtn}
                    onPress={() => setViewingKhataStaff(row.member)}
                  >
                    <Ionicons name="book-outline" size={13} color="#1E40AF" />
                    <Text style={styles.khataViewBtnText}>Khata ({row.khata.entriesNewestFirst.length})</Text>
                  </TouchableOpacity>
                  {row.isPaid ? (
                    <TouchableOpacity
                      style={styles.viewVoucherBtn}
                      onPress={() => openVoucher(row.existingPayment!, row.member)}
                    >
                      <Ionicons name="receipt-outline" size={13} color="#52171B" />
                      <Text style={styles.viewVoucherText}>Slip</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={styles.paySalaryBtn}
                      onPress={() => openPaySalaryModal(row)}
                    >
                      <Ionicons name="cash-outline" size={13} color="#FFFFFF" />
                      <Text style={styles.paySalaryText}>Pay Salary</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            ))}
            <PaginationBar
              currentPage={safePayPage}
              totalItems={visiblePayrollRows.length}
              pageSize={payrollPageSize}
              onPageChange={setPayrollPage}
              onPageSizeChange={(sz) => {
                setPayrollPageSize(sz);
                setPayrollPage(1);
              }}
              itemLabel="employees"
            />
          </View>
        );
        })()}
      </View>

      {/* Disbursed History Log */}
      <View style={[styles.payrollCard, { marginTop: 20 }]}>
        <View style={styles.payrollHeaderRow}>
          <Text style={styles.payrollTableTitle}>Disbursed Salary History & Receipts</Text>
          <Text style={styles.payrollTableSub}>
            Historical salary payment vouchers recorded in Sultan Restaurant system
          </Text>
        </View>

        {salaryPayments.length === 0 ? (
          <View style={{ padding: 24, alignItems: 'center' }}>
            <Ionicons name="receipt-outline" size={36} color="#CBD5E1" />
            <Text style={{ marginTop: 8, fontSize: 13, color: '#94A3B8' }}>
              No salary payments recorded yet.
            </Text>
          </View>
        ) : (
          (() => {
            const totalHistPages = Math.max(1, Math.ceil(salaryPayments.length / historyPageSize));
            const safeHistPage = Math.min(historyPage, totalHistPages);
            const pagedPayments = salaryPayments.slice((safeHistPage - 1) * historyPageSize, safeHistPage * historyPageSize);
            return (
          <View>
            <View style={{ padding: 12 }}>
              {pagedPayments.map((p) => (
                <View key={p.id} style={styles.historyRow}>
                  <View style={{ flex: 1.8, minWidth: 120 }}>
                    <Text style={styles.histVoucher}>{p.voucherNumber || p.id}</Text>
                    <Text style={styles.histStaff}>{p.staffName}</Text>
                  </View>

                  <View style={{ flex: 1.2, minWidth: 100 }}>
                    <Text style={styles.histDate}>{p.paymentDate}</Text>
                    <Text style={styles.histMonth}>Month: {p.month}</Text>
                  </View>

                  <View style={{ flex: 1.4, minWidth: 100 }}>
                    <Text style={styles.histAmount}>
                      {canViewSalaries ? `Rs. ${p.netPaid.toLocaleString()}` : '••••••'}
                    </Text>
                    <Text style={styles.histMethod}>Via {p.paymentMethod?.toUpperCase()}</Text>
                  </View>

                  <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <TouchableOpacity
                      style={styles.viewVoucherSmall}
                      onPress={() => openVoucher(p)}
                    >
                      <Ionicons name="document-text-outline" size={15} color="#52171B" />
                      <Text style={styles.viewVoucherSmallText}>Slip</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.delVoucherSmall}
                      onPress={() => handleDeleteVoucher(p.id, p.staffName)}
                    >
                      <Ionicons name="trash-outline" size={15} color="#EF4444" />
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </View>
            <PaginationBar
              currentPage={safeHistPage}
              totalItems={salaryPayments.length}
              pageSize={historyPageSize}
              onPageChange={setHistoryPage}
              onPageSizeChange={(sz) => {
                setHistoryPageSize(sz);
                setHistoryPage(1);
              }}
              pageSizeOptions={[10, 20, 50]}
              itemLabel="vouchers"
            />
          </View>
            );
          })()
        )}
      </View>

      {/* ========================================================================= */}
      {/* MODAL: PAY SALARY / GENERATE VOUCHER */}
      {/* ========================================================================= */}
      <Modal visible={payModalVisible} transparent animationType="fade" onRequestClose={() => setPayModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, isMobile && { width: '95%', maxHeight: '92%', padding: 16 }]}>
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={styles.modalIconBox}>
                  <Ionicons name="cash" size={20} color="#52171B" />
                </View>
                <View>
                  <Text style={styles.modalTitle}>Disburse Salary</Text>
                  <Text style={styles.modalSub}>
                    {targetStaff?.name} ({targetStaff?.designation || targetStaff?.role}) • {formattedMonthTitle}
                  </Text>
                </View>
              </View>
              <TouchableOpacity onPress={() => setPayModalVisible(false)}>
                <Ionicons name="close" size={24} color="#8E8E93" />
              </TouchableOpacity>
            </View>

            {formError ? (
              <View style={styles.errorAlert}>
                <Ionicons name="alert-circle" size={18} color="#FF3B30" />
                <Text style={styles.errorAlertText}>{formError}</Text>
              </View>
            ) : null}

            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 460 }}>
              {/* Grand Total Display */}
              <View style={styles.netCalculationCard}>
                <View>
                  <Text style={styles.netCalcLabel}>NET DISBURSED AMOUNT</Text>
                  <Text style={styles.netCalcUrdu}>خالص ادا شدہ رقم</Text>
                </View>
                <Text style={styles.netCalcValue}>Rs. {modalNetTotal.toLocaleString()}</Text>
              </View>

              {/* Base Salary Input */}
              <View style={styles.formRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Basic Monthly Salary *</Text>
                  <TextInput
                    style={styles.fieldInput}
                    keyboardType="numeric"
                    value={payBase}
                    onChangeText={setPayBase}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Payment Date *</Text>
                  <TextInput
                    style={styles.fieldInput}
                    value={payDate}
                    placeholder="YYYY-MM-DD"
                    onChangeText={setPayDate}
                  />
                </View>
              </View>

              {/* Overtime & Bonus */}
              <View style={styles.formRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Overtime Pay (+)</Text>
                  <TextInput
                    style={[styles.fieldInput, { color: '#059669', fontWeight: '800' }]}
                    keyboardType="numeric"
                    value={payOvertime}
                    onChangeText={setPayOvertime}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Bonus / Allowance (+)</Text>
                  <TextInput
                    style={[styles.fieldInput, { color: '#059669', fontWeight: '800' }]}
                    keyboardType="numeric"
                    value={payBonus}
                    onChangeText={setPayBonus}
                  />
                </View>
              </View>

              {/* Absent & Advance Deductions */}
              <View style={styles.formRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Absent Deductions (-)</Text>
                  <TextInput
                    style={[styles.fieldInput, { color: '#DC2626', fontWeight: '800' }]}
                    keyboardType="numeric"
                    value={payDeductions}
                    onChangeText={setPayDeductions}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Advance / Loan Recovery (-)</Text>
                  <TextInput
                    style={[styles.fieldInput, { color: '#DC2626', fontWeight: '800' }]}
                    keyboardType="numeric"
                    value={payAdvance}
                    onChangeText={setPayAdvance}
                  />
                </View>
              </View>

              {/* Payment Method */}
              <View style={{ marginBottom: 12 }}>
                <Text style={styles.fieldLabel}>Payment Mode</Text>
                <View style={styles.payMethodsRow}>
                  {[
                    { key: 'cash', label: 'Cash In Hand' },
                    { key: 'bank', label: 'Bank Transfer' },
                    { key: 'online', label: 'JazzCash / EasyPaisa' },
                  ].map((m) => {
                    const isSelected = payMethod === m.key;
                    return (
                      <TouchableOpacity
                        key={m.key}
                        style={[styles.payMethodPill, isSelected && styles.payMethodPillActive]}
                        onPress={() => setPayMethod(m.key as any)}
                      >
                        <Text style={[styles.payMethodText, isSelected && styles.payMethodTextActive]}>
                          {m.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* Remarks */}
              <View style={{ marginBottom: 16 }}>
                <Text style={styles.fieldLabel}>Notes / Remarks (Optional)</Text>
                <TextInput
                  style={styles.fieldInput}
                  placeholder="e.g. October 2026 salary with Eid bonus..."
                  value={payNotes}
                  onChangeText={setPayNotes}
                />
              </View>
            </ScrollView>

            {/* Modal Actions */}
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setPayModalVisible(false)}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.confirmBtn}
                onPress={handleConfirmPayment}
              >
                <Ionicons name="checkmark-circle" size={17} color="#FFFFFF" />
                <Text style={styles.confirmBtnText}>Confirm & Print Voucher</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL: GIVE ADVANCE / RECORD EMPLOYEE KHATA ENTRY */}
      {/* ========================================================================= */}
      <Modal visible={khataEntryModalOpen} transparent animationType="fade" onRequestClose={() => setKhataEntryModalOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, isMobile && { width: '95%', maxHeight: '92%', padding: 16 }]}>
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={[styles.modalIconBox, { backgroundColor: '#FEF3C7' }]}>
                  <Ionicons name="wallet" size={20} color="#B45309" />
                </View>
                <View>
                  <Text style={styles.modalTitle}>Employee Advance & Khata Entry</Text>
                  <Text style={styles.modalSub}>
                    {khataTargetStaff?.name} ({khataTargetStaff?.designation || khataTargetStaff?.role})
                  </Text>
                </View>
              </View>
              <TouchableOpacity onPress={() => setKhataEntryModalOpen(false)}>
                <Ionicons name="close" size={24} color="#8E8E93" />
              </TouchableOpacity>
            </View>

            {khataError ? (
              <View style={styles.errorAlert}>
                <Ionicons name="alert-circle" size={18} color="#FF3B30" />
                <Text style={styles.errorAlertText}>{khataError}</Text>
              </View>
            ) : null}

            {khataTargetStaff && (() => {
              const curKhata = computeEmployeeKhata(khataTargetStaff.id, staffLedgerEntries, selectedMonth, khataTargetStaff.name);
              const parsedAmt = Math.max(0, Math.round(parseFloat(khataAmount) || 0));
              const projectedBal =
                khataEntryType === 'advance'
                  ? curKhata.outstandingAdvanceBalance + parsedAmt
                  : khataEntryType === 'advance_repayment'
                    ? Math.max(0, curKhata.outstandingAdvanceBalance - parsedAmt)
                    : curKhata.outstandingAdvanceBalance;
              return (
                <View style={{ backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FCD34D', borderRadius: 10, padding: 12, marginBottom: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <View>
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#92400E' }}>CURRENT ADVANCE KHATA</Text>
                    <Text style={{ fontSize: 16, fontWeight: '900', color: '#B45309' }}>Rs. {curKhata.outstandingAdvanceBalance.toLocaleString()}</Text>
                  </View>
                  {parsedAmt > 0 && (
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#047857' }}>AFTER THIS ENTRY</Text>
                      <Text style={{ fontSize: 16, fontWeight: '900', color: '#065F46' }}>Rs. {projectedBal.toLocaleString()}</Text>
                    </View>
                  )}
                </View>
              );
            })()}

            <Text style={styles.fieldLabel}>Transaction Type *</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {[
                { key: 'advance', label: 'Advance Payment (+)', color: '#B45309', bg: '#FEF3C7' },
                { key: 'advance_repayment', label: 'Cash Returned (-)', color: '#047857', bg: '#ECFDF5' },
                { key: 'bonus', label: 'Bonus / Reward', color: '#7C3AED', bg: '#F5F3FF' },
                { key: 'fine_deduction', label: 'Fine / Deduction', color: '#DC2626', bg: '#FEF2F2' },
              ].map((t) => {
                const active = khataEntryType === t.key;
                return (
                  <TouchableOpacity
                    key={t.key}
                    onPress={() => setKhataEntryType(t.key as any)}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 8,
                      borderWidth: 1.5,
                      borderColor: active ? t.color : '#E2E8F0',
                      backgroundColor: active ? t.bg : '#F8FAFC',
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '800', color: active ? t.color : '#475569' }}>{t.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.formRow}>
              <View style={{ flex: 1.2 }}>
                <Text style={styles.fieldLabel}>Amount (Rs.) *</Text>
                <TextInput
                  style={[styles.fieldInput, { fontSize: 17, fontWeight: '900', color: '#52171B' }]}
                  keyboardType="numeric"
                  value={khataAmount}
                  onChangeText={(t) => setKhataAmount(t.replace(/[^0-9]/g, ''))}
                  placeholder="e.g. 5000"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>Date *</Text>
                <TextInput
                  style={styles.fieldInput}
                  value={khataDate}
                  onChangeText={setKhataDate}
                  placeholder="YYYY-MM-DD"
                />
              </View>
              <View style={{ flex: 0.7 }}>
                <Text style={styles.fieldLabel}>Time</Text>
                <TextInput
                  style={styles.fieldInput}
                  value={khataTime}
                  onChangeText={setKhataTime}
                  placeholder="HH:MM"
                />
              </View>
            </View>

            <View style={{ marginBottom: 12 }}>
              <Text style={styles.fieldLabel}>Payment Mode</Text>
              <View style={styles.payMethodsRow}>
                {[
                  { key: 'cash', label: 'Cash Drawer' },
                  { key: 'bank', label: 'Bank Account' },
                  { key: 'online', label: 'EasyPaisa / JazzCash' },
                ].map((m) => {
                  const isSelected = khataMethod === m.key;
                  return (
                    <TouchableOpacity
                      key={m.key}
                      style={[styles.payMethodPill, isSelected && styles.payMethodPillActive]}
                      onPress={() => setKhataMethod(m.key as any)}
                    >
                      <Text style={[styles.payMethodText, isSelected && styles.payMethodTextActive]}>{m.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <View style={{ marginBottom: 14 }}>
              <Text style={styles.fieldLabel}>Reason / Remarks</Text>
              <TextInput
                style={styles.fieldInput}
                value={khataNote}
                onChangeText={setKhataNote}
                placeholder="e.g. Mid-month family advance via Sharjeel"
              />
            </View>

            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setKhataEntryModalOpen(false)}>
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.confirmBtn} onPress={handleSaveKhataEntry}>
                <Ionicons name="checkmark-circle" size={17} color="#FFFFFF" />
                <Text style={styles.confirmBtnText}>Save Khata Entry</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL: VIEW EMPLOYEE INDIVIDUAL KHATA / LEDGER STATEMENT */}
      {/* ========================================================================= */}
      <Modal visible={Boolean(viewingKhataStaff)} transparent animationType="fade" onRequestClose={() => setViewingKhataStaff(null)}>
        <View style={styles.modalOverlay}>
          {viewingKhataStaff && (() => {
            const khataSum = computeEmployeeKhata(
              viewingKhataStaff.id,
              staffLedgerEntries,
              khataMonthScope === 'month' ? selectedMonth : undefined,
              viewingKhataStaff.name,
              invoices
            );
            const shownRows = khataMonthScope === 'month'
              ? khataSum.entriesNewestFirst.filter((r) => (r.month || String(r.entryDate || '').slice(0, 7)) === selectedMonth)
              : khataSum.entriesNewestFirst;

            return (
              <View style={[styles.modalContent, { maxWidth: 880, width: '96%', maxHeight: '92%' }, isMobile && { width: '96%', padding: 14 }]}>
                <View style={styles.modalHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.modalTitle}>Employee Khata • {viewingKhataStaff.name}</Text>
                    <Text style={styles.modalSub}>
                      {viewingKhataStaff.designation || viewingKhataStaff.role} • Base Salary: Rs. {(viewingKhataStaff.monthlySalary || 30000).toLocaleString()}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <TouchableOpacity
                      style={[
                        styles.viewVoucherBtn,
                        { paddingVertical: 6, backgroundColor: '#15803D', borderColor: '#166534' },
                        isSavingKhataPdf && { opacity: 0.6 },
                      ]}
                      disabled={isSavingKhataPdf}
                      onPress={async () => {
                        if (isSavingKhataPdf) return;
                        setIsSavingKhataPdf(true);
                        try {
                          const html = buildEmployeeKhataPrintHtml({
                            member: viewingKhataStaff,
                            summary: khataSum,
                            monthLabel: khataMonthScope === 'month' ? formattedMonthTitle : 'All History',
                            salaryPayments,
                          });
                          const slug = String(viewingKhataStaff.name || 'Employee').replace(/[^a-zA-Z0-9_-]+/g, '_');
                          const res = await downloadHtmlAsPdf(
                            html,
                            `Khata_${slug}_${new Date().toISOString().slice(0, 10)}`
                          );
                          if (!res.ok) {
                            if (Platform.OS === 'web') window.alert(res.message);
                            else Alert.alert('Save PDF', res.message);
                          }
                        } finally {
                          setIsSavingKhataPdf(false);
                        }
                      }}
                    >
                      <Ionicons name="document-text-outline" size={14} color="#FFFFFF" />
                      <Text style={[styles.viewVoucherText, { color: '#FFFFFF' }]}>
                        {isSavingKhataPdf ? 'Saving...' : 'Save PDF'}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.viewVoucherBtn, { paddingVertical: 6 }]}
                      onPress={() => {
                        const html = buildEmployeeKhataPrintHtml({
                          member: viewingKhataStaff,
                          summary: khataSum,
                          monthLabel: khataMonthScope === 'month' ? formattedMonthTitle : 'All History',
                          salaryPayments,
                        });
                        printHtmlDocument(html, `Khata_${viewingKhataStaff.name}`);
                      }}
                    >
                      <Ionicons name="print-outline" size={14} color="#52171B" />
                      <Text style={styles.viewVoucherText}>Print Khata</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => setViewingKhataStaff(null)} style={{ padding: 4 }}>
                      <Ionicons name="close" size={22} color="#64748B" />
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Khata KPI Cards */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                  <View style={{ flex: 1, minWidth: 140, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FDE68A', borderRadius: 9, padding: 10 }}>
                    <Text style={{ fontSize: 10, fontWeight: '800', color: '#92400E' }}>REMAINING BALANCE DUE</Text>
                    <Text style={{ fontSize: 16, fontWeight: '900', color: '#B45309', marginTop: 2 }}>
                      Rs. {khataSum.outstandingAdvanceBalance.toLocaleString()}
                    </Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 140, backgroundColor: '#FFF7ED', borderWidth: 1, borderColor: '#FDBA74', borderRadius: 9, padding: 10 }}>
                    <Text style={{ fontSize: 10, fontWeight: '800', color: '#9A3412' }}>POS KHATA BILLS</Text>
                    <Text style={{ fontSize: 16, fontWeight: '900', color: '#C2410C', marginTop: 2 }}>
                      Rs. {khataSum.totalPurchasesAllTime.toLocaleString()}
                    </Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 140, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 9, padding: 10 }}>
                    <Text style={{ fontSize: 10, fontWeight: '800', color: '#475569' }}>ALL-TIME ADVANCES</Text>
                    <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F172A', marginTop: 2 }}>
                      Rs. {khataSum.totalAdvancesAllTime.toLocaleString()}
                    </Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 140, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 9, padding: 10 }}>
                    <Text style={{ fontSize: 10, fontWeight: '800', color: '#065F46' }}>REPAID / DEDUCTED</Text>
                    <Text style={{ fontSize: 16, fontWeight: '900', color: '#047857', marginTop: 2 }}>
                      Rs. {khataSum.totalRecoveredAllTime.toLocaleString()}
                    </Text>
                  </View>
                </View>

                {/* Inline Payment / Khata Entry Form */}
                {(() => {
                  const previewAmt = Math.round(Number(inlineKhataAmount || 0));
                  const curDue = khataSum.outstandingAdvanceBalance;
                  const isJama = inlineKhataType === 'advance_repayment';
                  const isDebitAdd = inlineKhataType === 'staff_purchase' || inlineKhataType === 'advance';
                  const nextDue = isJama ? Math.max(0, curDue - previewAmt) : isDebitAdd ? curDue + previewAmt : curDue;
                  const saveLabel =
                    inlineKhataType === 'advance_repayment'
                      ? 'Save Jama (-)'
                      : inlineKhataType === 'staff_purchase'
                      ? 'Save Purchase (+)'
                      : inlineKhataType === 'advance'
                      ? 'Save Advance (+)'
                      : 'Save Fine';
                  return (
                    <View style={{ backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, padding: 10, marginBottom: 10, gap: 8 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', justifyContent: 'space-between' }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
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
                              onPress={() => setInlineKhataType(opt.k)}
                              style={{
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 7,
                                borderWidth: 1,
                                backgroundColor: inlineKhataType === opt.k ? '#52171B' : '#FFFFFF',
                                borderColor: inlineKhataType === opt.k ? '#D4AF37' : '#CBD5E1',
                              }}
                            >
                              <Text style={{ fontSize: 11, fontWeight: '800', color: inlineKhataType === opt.k ? '#F3D179' : '#475569' }}>
                                {opt.l}
                              </Text>
                            </TouchableOpacity>
                          ))}
                        </View>
                        {isJama && curDue > 0 && (
                          <TouchableOpacity
                            onPress={() => setInlineKhataAmount(String(curDue))}
                            style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: 6, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#6EE7B7' }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '900', color: '#047857' }}>
                              Fill Full Due (Rs. {curDue.toLocaleString()})
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>

                      {inlineKhataError ? (
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#DC2626' }}>{inlineKhataError}</Text>
                      ) : null}

                      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <View style={{ width: 145 }}>
                          <Text style={{ fontSize: 10, fontWeight: '800', color: '#475569', marginBottom: 3, textTransform: 'uppercase' }}>
                            Amount (PKR) *
                          </Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, backgroundColor: '#FFFFFF', paddingHorizontal: 8 }}>
                            <Text style={{ fontSize: 12, fontWeight: '900', color: '#64748B', marginRight: 4 }}>Rs.</Text>
                            <TextInput
                              style={{ flex: 1, paddingVertical: 6, fontSize: 13.5, fontWeight: '900', color: '#0F172A' }}
                              keyboardType="numeric"
                              value={inlineKhataAmount}
                              onChangeText={(t) => setInlineKhataAmount(t.replace(/[^0-9]/g, ''))}
                              placeholder="0"
                              placeholderTextColor="#94A3B8"
                            />
                          </View>
                        </View>

                        <View>
                          <Text style={{ fontSize: 10, fontWeight: '800', color: '#475569', marginBottom: 3, textTransform: 'uppercase' }}>
                            Payment Mode
                          </Text>
                          <View style={{ flexDirection: 'row', gap: 3, backgroundColor: '#E2E8F0', padding: 3, borderRadius: 8 }}>
                            <TouchableOpacity
                              onPress={() => setInlineKhataMethod('cash')}
                              style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: inlineKhataMethod === 'cash' ? '#52171B' : 'transparent' }}
                            >
                              <Text style={{ fontSize: 11, fontWeight: '900', color: inlineKhataMethod === 'cash' ? '#F3D179' : '#475569' }}>Cash</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              onPress={() => setInlineKhataMethod('online')}
                              style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: inlineKhataMethod === 'online' ? '#52171B' : 'transparent' }}
                            >
                              <Text style={{ fontSize: 11, fontWeight: '900', color: inlineKhataMethod === 'online' ? '#F3D179' : '#475569' }}>Online</Text>
                            </TouchableOpacity>
                          </View>
                        </View>

                        <View style={{ flex: 1, minWidth: 160 }}>
                          <Text style={{ fontSize: 10, fontWeight: '800', color: '#475569', marginBottom: 3, textTransform: 'uppercase' }}>
                            Note / Remarks
                          </Text>
                          <TextInput
                            style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, backgroundColor: '#FFFFFF', paddingHorizontal: 10, paddingVertical: 6, fontSize: 12.5, color: '#0F172A' }}
                            value={inlineKhataNote}
                            onChangeText={setInlineKhataNote}
                            placeholder="e.g. Cash received by Admin..."
                            placeholderTextColor="#94A3B8"
                          />
                        </View>

                        <TouchableOpacity
                          onPress={handleSaveInlineKhataEntry}
                          style={{ backgroundColor: '#52171B', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 }}
                        >
                          <Text style={{ color: '#F3D179', fontWeight: '900', fontSize: 12 }}>{saveLabel}</Text>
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
                            paddingVertical: 5,
                            borderRadius: 7,
                            backgroundColor: isJama ? '#ECFDF5' : isDebitAdd ? '#FFF7ED' : '#FEF2F2',
                            borderWidth: 1,
                            borderColor: isJama ? '#A7F3D0' : isDebitAdd ? '#FED7AA' : '#FECACA',
                          }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: '800', color: isJama ? '#047857' : isDebitAdd ? '#9A3412' : '#DC2626' }}>
                            {isJama
                              ? `Jama / Deduction (-Rs. ${previewAmt.toLocaleString()} via ${inlineKhataMethod.toUpperCase()})`
                              : isDebitAdd
                              ? `Add to Khata (+Rs. ${previewAmt.toLocaleString()} via ${inlineKhataMethod.toUpperCase()})`
                              : `Fine / Penalty Recorded (Rs. ${previewAmt.toLocaleString()})`}
                          </Text>
                          {inlineKhataType !== 'fine_deduction' && (
                            <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#0F172A' }}>
                              New Due Balance: Rs. {nextDue.toLocaleString()}
                            </Text>
                          )}
                        </View>
                      )}
                    </View>
                  );
                })()}

                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                  {(['all', 'month'] as const).map((sc) => (
                    <TouchableOpacity
                      key={sc}
                      onPress={() => setKhataMonthScope(sc)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 8,
                        backgroundColor: khataMonthScope === sc ? '#52171B' : '#F1F5F9',
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '800', color: khataMonthScope === sc ? '#F3D179' : '#475569' }}>
                        {sc === 'all' ? `All History (${khataSum.entriesNewestFirst.length})` : `${formattedMonthTitle} Only`}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <ScrollView style={{ maxHeight: 380 }} contentContainerStyle={{ gap: 8 }}>
                  {shownRows.length === 0 ? (
                    <View style={{ alignItems: 'center', paddingVertical: 30 }}>
                      <Ionicons name="book-outline" size={38} color="#CBD5E1" />
                      <Text style={{ fontSize: 13, color: '#64748B', marginTop: 8 }}>
                        Is employee ka koi Advance ya Khata entry abhi darj nahi hai.
                      </Text>
                    </View>
                  ) : (
                    shownRows.map((entry) => {
                      const meta = getEntryTypeDisplay(entry.entryType);
                      const matchedInvoice =
                        entry.entryType === 'staff_purchase'
                          ? invoices.find(
                              (inv) =>
                                inv &&
                                ((entry.id?.startsWith('pos_inv_') && inv.id === entry.id.replace(/^pos_inv_/, '')) ||
                                  (entry.voucherNumber &&
                                    (inv.dailyInvoiceNumber === entry.voucherNumber || inv.id === entry.voucherNumber)))
                            ) || null
                          : null;
                      return (
                        <View
                          key={entry.id}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            backgroundColor: '#FFFFFF',
                            borderWidth: 1,
                            borderColor: '#E2E8F0',
                            borderLeftWidth: 4,
                            borderLeftColor: meta.color,
                            borderRadius: 10,
                            padding: 11,
                          }}
                        >
                          <View style={{ flex: 1 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <View style={{ backgroundColor: meta.bg, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                                <Text style={{ fontSize: 11, fontWeight: '900', color: meta.color }}>{meta.label}</Text>
                              </View>
                              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>
                                {entry.entryDate}{entry.entryTime ? ` • ${entry.entryTime}` : ''}
                              </Text>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B' }}>
                                Via {String(entry.paymentMethod || 'cash').toUpperCase()} {entry.voucherNumber ? `• ${entry.voucherNumber}` : ''}
                              </Text>
                            </View>
                            {Boolean(entry.note) && (
                              <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 3 }}>{entry.note}</Text>
                            )}
                          </View>

                          {matchedInvoice && (
                            <TouchableOpacity
                              onPress={() => setViewingKhataInvoice(matchedInvoice)}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 9,
                                paddingVertical: 6,
                                borderRadius: 7,
                                backgroundColor: '#F8F4EE',
                                borderWidth: 1,
                                borderColor: '#E2D6C8',
                              }}
                            >
                              <Ionicons name="eye-outline" size={14} color="#52171B" />
                              <Text style={{ fontSize: 11, fontWeight: '900', color: '#52171B' }}>View INV</Text>
                            </TouchableOpacity>
                          )}

                          <View style={{ alignItems: 'flex-end', gap: 2 }}>
                            <Text style={{ fontSize: 14, fontWeight: '900', color: meta.color }}>
                              {meta.sign === '+' ? '+' : meta.sign === '-' ? '-' : ''}Rs. {entry.amount.toLocaleString()}
                            </Text>
                            <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#64748B' }}>
                              Advance Bal: Rs. {entry.runningAdvanceBalance.toLocaleString()}
                            </Text>
                          </View>

                          {!entry.linkedSalaryId && (
                            <TouchableOpacity onPress={() => handleDeleteKhataEntry(entry)} style={{ padding: 6 }}>
                              <Ionicons name="trash-outline" size={16} color="#EF4444" />
                            </TouchableOpacity>
                          )}
                        </View>
                      );
                    })
                  )}
                </ScrollView>
              </View>
            );
          })()}
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL: VIEW LINKED POS INVOICE FROM EMPLOYEE KHATA */}
      {/* ========================================================================= */}
      <Modal
        visible={Boolean(viewingKhataInvoice)}
        transparent
        animationType="fade"
        onRequestClose={() => setViewingKhataInvoice(null)}
      >
        <View style={styles.modalOverlay}>
          {viewingKhataInvoice && (
            <View style={[styles.modalContent, { maxWidth: 520, width: '95%', maxHeight: '88%' }]}>
              <View style={styles.modalHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.modalTitle}>
                    Invoice #{viewingKhataInvoice.dailyInvoiceNumber || viewingKhataInvoice.id}
                  </Text>
                  <Text style={styles.modalSub}>
                    {viewingKhataInvoice.tableName || viewingKhataInvoice.orderType?.toUpperCase() || 'POS'} •{' '}
                    {new Date(viewingKhataInvoice.timeSettled || viewingKhataInvoice.timePlaced || Date.now()).toLocaleString('en-PK')}
                  </Text>
                </View>
                <TouchableOpacity onPress={() => setViewingKhataInvoice(null)} style={{ padding: 4 }}>
                  <Ionicons name="close" size={22} color="#64748B" />
                </TouchableOpacity>
              </View>

              <View style={{ backgroundColor: '#F8FAFC', borderRadius: 9, padding: 10, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 10, gap: 3 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>
                  Server / Order Taker: <Text style={{ fontWeight: '900', color: '#0F172A' }}>{viewingKhataInvoice.orderTakenBy || viewingKhataInvoice.server || 'Staff'}</Text>
                </Text>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>
                  Cashier: <Text style={{ fontWeight: '900', color: '#0F172A' }}>{viewingKhataInvoice.cashier || 'Cashier'}</Text>
                </Text>
                {viewingKhataInvoice.staffAccountName ? (
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#9A3412' }}>
                    Staff Khata: <Text style={{ fontWeight: '900' }}>{viewingKhataInvoice.staffAccountName}</Text>
                  </Text>
                ) : null}
              </View>

              <ScrollView style={{ maxHeight: 280, borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 9, marginBottom: 12 }}>
                {(viewingKhataInvoice.items || []).map((it, idx) => (
                  <View
                    key={`${it.id || idx}-${idx}`}
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      paddingHorizontal: 12,
                      paddingVertical: 9,
                      borderBottomWidth: 1,
                      borderBottomColor: '#F1F5F9',
                    }}
                  >
                    <View style={{ flex: 1, paddingRight: 8 }}>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F172A' }}>
                        {it.qty}× {it.name}
                      </Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>@ Rs. {Number(it.price || 0).toLocaleString()}</Text>
                    </View>
                    <Text style={{ fontSize: 13, fontWeight: '900', color: '#0F172A' }}>
                      Rs. {((it.qty || 1) * (it.price || 0)).toLocaleString()}
                    </Text>
                  </View>
                ))}
              </ScrollView>

              <View style={{ gap: 4, paddingTop: 4, borderTopWidth: 1, borderTopColor: '#E2E8F0', marginBottom: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '700' }}>Subtotal</Text>
                  <Text style={{ fontSize: 12.5, color: '#0F172A', fontWeight: '800' }}>
                    Rs. {Number(viewingKhataInvoice.subTotal || viewingKhataInvoice.total || 0).toLocaleString()}
                  </Text>
                </View>
                {Number(viewingKhataInvoice.discount || 0) > 0 && (
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '700' }}>Discount</Text>
                    <Text style={{ fontSize: 12.5, color: '#DC2626', fontWeight: '800' }}>
                      -Rs. {Number(viewingKhataInvoice.discount || 0).toLocaleString()}
                    </Text>
                  </View>
                )}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 }}>
                  <Text style={{ fontSize: 14, color: '#52171B', fontWeight: '900' }}>Total Bill</Text>
                  <Text style={{ fontSize: 16, color: '#52171B', fontWeight: '900' }}>
                    Rs. {Number(viewingKhataInvoice.total || 0).toLocaleString()}
                  </Text>
                </View>
              </View>

              <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
                <TouchableOpacity
                  onPress={() => printInvoiceReceipt(viewingKhataInvoice)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#52171B', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 }}
                >
                  <Ionicons name="print-outline" size={15} color="#F3D179" />
                  <Text style={{ fontSize: 12, fontWeight: '900', color: '#F3D179' }}>Print Receipt</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setViewingKhataInvoice(null)}
                  style={{ backgroundColor: '#F1F5F9', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>Close</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* ROYAL SALARY VOUCHER MODAL */}
      {/* ========================================================================= */}
      <SalaryVoucherModal
        visible={voucherModalVisible}
        onClose={() => setVoucherModalVisible(false)}
        payment={activeVoucher}
        staffMember={targetStaff}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingBottom: 40,
  },
  monthBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
    backgroundColor: '#FFFFFF',
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 16,
  },
  monthNavGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  monthArrowBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthTitleBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF9F5',
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#FED7AA',
  },
  monthTitleText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#52171B',
  },
  monthRightBadge: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  monthBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
  },
  kpiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 16,
  },
  kpiCard: {
    flex: 1,
    minWidth: 150,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
  },
  kpiIconOrb: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kpiValue: {
    fontSize: 18,
    fontWeight: '900',
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748B',
    marginTop: 2,
  },
  payrollCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    overflow: 'hidden',
  },
  payrollHeaderRow: {
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    backgroundColor: '#FAFAFC',
  },
  payrollTableTitle: {
    fontSize: 14,
    fontWeight: '900',
    color: '#1E293B',
  },
  payrollTableSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  table: {
    width: '100%',
  },
  thRow: {
    flexDirection: 'row',
    backgroundColor: '#F8FAFC',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  th: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748B',
    letterSpacing: 0.5,
  },
  tr: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  td: {
    paddingHorizontal: 4,
  },
  tdBold: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1E293B',
  },
  tdText: {
    fontSize: 12,
    color: '#334155',
  },
  staffName: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1E293B',
  },
  staffRole: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 1,
  },
  paidBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    alignSelf: 'flex-start',
  },
  paidBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#059669',
  },
  pendingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    alignSelf: 'flex-start',
  },
  pendingBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#D97706',
  },
  paySalaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#52171B',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 6,
  },
  paySalaryText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  viewVoucherBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 6,
  },
  viewVoucherText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#52171B',
  },
  mobileRowCard: {
    backgroundColor: '#FAFAFC',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 12,
    gap: 8,
  },
  mobileRowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  mobileFinGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  finCol: {
    alignItems: 'center',
  },
  finLabel: {
    fontSize: 9,
    fontWeight: '700',
    color: '#64748B',
  },
  finVal: {
    fontSize: 11,
    fontWeight: '800',
    color: '#1E293B',
    marginTop: 2,
  },
  mobileActionBox: {
    alignItems: 'flex-end',
    marginTop: 4,
  },
  historyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  histVoucher: {
    fontSize: 12,
    fontWeight: '800',
    color: '#52171B',
  },
  histStaff: {
    fontSize: 11,
    color: '#64748B',
  },
  histDate: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1E293B',
  },
  histMonth: {
    fontSize: 10,
    color: '#94A3B8',
  },
  histAmount: {
    fontSize: 13,
    fontWeight: '800',
    color: '#059669',
  },
  histMethod: {
    fontSize: 10,
    color: '#64748B',
  },
  viewVoucherSmall: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  viewVoucherSmallText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#52171B',
  },
  delVoucherSmall: {
    padding: 5,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalContent: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    width: 550,
    maxHeight: '90%',
    padding: 24,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  modalIconBox: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#52171B',
  },
  modalSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  errorAlert: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEE2E2',
    padding: 10,
    borderRadius: 8,
    marginBottom: 12,
  },
  errorAlertText: {
    fontSize: 12,
    color: '#DC2626',
    fontWeight: '700',
  },
  netCalculationCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    backgroundColor: '#52171B',
    padding: 16,
    borderRadius: 12,
    marginBottom: 16,
  },
  netCalcLabel: {
    fontSize: 11,
    fontWeight: '900',
    color: '#FDE68A',
    letterSpacing: 0.5,
  },
  netCalcUrdu: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
    marginTop: 2,
  },
  netCalcValue: {
    fontSize: 22,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  formRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 12,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#334155',
    marginBottom: 4,
  },
  fieldInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    color: '#0F172A',
  },
  payMethodsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  payMethodPill: {
    flex: 1,
    minWidth: 110,
    backgroundColor: '#F1F5F9',
    paddingVertical: 9,
    alignItems: 'center',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  payMethodPillActive: {
    backgroundColor: '#FEF3C7',
    borderColor: '#B48214',
  },
  payMethodText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  payMethodTextActive: {
    color: '#52171B',
    fontWeight: '800',
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  confirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#059669',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
  },
  confirmBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  khataMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FCD34D',
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 7,
  },
  khataMiniBtnText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#92400E',
  },
  khataViewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 7,
  },
  khataViewBtnText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#1E40AF',
  },
});
