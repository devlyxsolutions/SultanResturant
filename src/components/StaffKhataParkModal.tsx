import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { recordSystemLog } from '../services/auditLogService';
import { broadcastImmediately } from '../services/syncService';
import { useAuthStore } from '../store/authStore';
import { Invoice, StaffMember, useRestaurantStore } from '../store/restaurantStore';
import { computeEmployeeKhata } from '../utils/payrollLedgerHelpers';
import type { PendingBillItem } from '../utils/pendingBillsHelper';

interface StaffKhataParkModalProps {
  visible: boolean;
  pendingBill: PendingBillItem | null;
  onClose: () => void;
  onParked?: (info: { staffName: string; invoiceId: string; amount: number }) => void;
}

/**
 * Shared modal to transfer a pending table, takeaway, or unpaid bill into a Staff Member's Khata
 * as an unpaid pending staff invoice + Staff Ledger debit so Shift Close can proceed immediately
 * while the staff member's remaining balance due stays tracked in their ledger.
 */
export default function StaffKhataParkModal({
  visible,
  pendingBill,
  onClose,
  onParked,
}: StaffKhataParkModalProps) {
  const user = useAuthStore((s) => s.user);
  const staff = useRestaurantStore((s) => s.staff) || [];
  const invoices = useRestaurantStore((s) => s.invoices) || [];
  const staffLedgerEntries = useRestaurantStore((s) => s.staffLedgerEntries) || [];
  const allocateNextInvoiceSeq = useRestaurantStore((s) => s.allocateNextInvoiceSeq);
  const saveInvoice = useRestaurantStore((s) => s.saveInvoice);
  const updateInvoice = useRestaurantStore((s) => s.updateInvoice);
  const settleBill = useRestaurantStore((s) => s.settleBill);
  const settlePendingTakeaway = useRestaurantStore((s) => s.settlePendingTakeaway);
  const clearTableTickets = useRestaurantStore((s) => s.clearTableTickets);
  const recordStaffLedgerEntry = useRestaurantStore((s) => s.recordStaffLedgerEntry);

  const [search, setSearch] = useState('');
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [note, setNote] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (visible && pendingBill) {
      setSearch('');
      setSelectedStaffId(pendingBill.staffAccountId || '');
      setNote('');
      setErrorMsg('');
    }
  }, [visible, pendingBill]);

  const activeStaff = useMemo(
    () =>
      (staff || [])
        .filter((s) => s && s.id && s.status !== 'Inactive')
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [staff]
  );

  const balanceByStaffId = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of activeStaff) {
      map.set(
        s.id,
        computeEmployeeKhata(s.id, staffLedgerEntries, undefined, s.name, invoices).outstandingAdvanceBalance
      );
    }
    return map;
  }, [activeStaff, staffLedgerEntries, invoices]);

  const filteredStaff = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return activeStaff;
    return activeStaff.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        String(s.designation || s.role || '').toLowerCase().includes(q) ||
        String(s.phone || '').toLowerCase().includes(q)
    );
  }, [activeStaff, search]);

  const chosenStaff: StaffMember | undefined = useMemo(
    () => activeStaff.find((s) => s.id === selectedStaffId),
    [activeStaff, selectedStaffId]
  );

  const handleConfirm = () => {
    if (!pendingBill) return;
    if (!chosenStaff) {
      setErrorMsg('Please select a staff member for this Staff Khata bill.');
      return;
    }

    const now = Date.now();
    const actorName = user?.name ? `${user.name} (${user.role || 'Staff'})` : 'Cashier';
    const amt = Math.max(0, Math.round(Number(pendingBill.amount || 0)));
    const items = Array.isArray(pendingBill.items) ? pendingBill.items : [];
    const subTotal = Math.round(
      items.reduce((sum, it) => sum + Math.max(0, Number(it?.price || 0)) * Math.max(0, Number(it?.qty || 0)), 0)
    ) || amt;
    const itemLine = items
      .map((it) => `${it.qty}x ${it.name}`)
      .join(', ')
      .slice(0, 140);

    let savedInvoiceId = pendingBill.invoiceId || '';

    if (pendingBill.kind === 'unpaid_invoice' && pendingBill.invoiceId) {
      const updated = updateInvoice(
        pendingBill.invoiceId,
        {
          payments: [{ type: 'staff_khata', amount: amt }],
          status: 'unpaid',
          isUnpaidBill: true,
          staffAccountId: chosenStaff.id,
          staffAccountName: chosenStaff.name,
          staffAccountRole: chosenStaff.designation || chosenStaff.role,
          staffAccountNote: note.trim() || undefined,
          editReason: `Moved to Staff Khata (${chosenStaff.name})`,
        },
        actorName
      );
      savedInvoiceId = updated?.id || pendingBill.invoiceId;
    } else {
      const ownerKey = pendingBill.tableId || pendingBill.takeawayId || undefined;
      const alloc = allocateNextInvoiceSeq({
        tableId: ownerKey,
      });
      const existingInv = pendingBill.invoiceId
        ? invoices.find((inv) => inv && inv.id === pendingBill.invoiceId)
        : undefined;

      if (existingInv) {
        const updated = updateInvoice(
          existingInv.id,
          {
            items: items.length > 0 ? items : existingInv.items,
            payments: [{ type: 'staff_khata', amount: amt }],
            status: 'unpaid',
            isUnpaidBill: true,
            staffAccountId: chosenStaff.id,
            staffAccountName: chosenStaff.name,
            staffAccountRole: chosenStaff.designation || chosenStaff.role,
            staffAccountNote: note.trim() || undefined,
            editReason: `Moved pending bill to Staff Khata (${chosenStaff.name})`,
          },
          actorName
        );
        savedInvoiceId = updated?.id || existingInv.id;
      } else {
        const newInv: Invoice = {
          id: alloc.id,
          invoiceSeq: alloc.seq,
          dailyInvoiceNumber: alloc.dailyInvoiceNumber,
          orderType: pendingBill.orderType || 'dine-in',
          tableId: pendingBill.tableId,
          tableName: pendingBill.label,
          server: pendingBill.server || actorName,
          orderTakenBy: pendingBill.server || actorName,
          cashier: actorName,
          timePlaced: pendingBill.openedAt || now,
          timeSettled: now,
          items,
          subTotal,
          discount: 0,
          tax: 0,
          total: amt,
          payments: [{ type: 'staff_khata', amount: amt }],
          status: 'unpaid',
          isUnpaidBill: true,
          staffAccountId: chosenStaff.id,
          staffAccountName: chosenStaff.name,
          staffAccountRole: chosenStaff.designation || chosenStaff.role,
          staffAccountNote: note.trim() || undefined,
          notes: [note.trim(), `Pending Staff Khata Bill (${pendingBill.label})`].filter(Boolean).join(' • '),
          updatedAt: now,
        };
        saveInvoice(newInv);
        savedInvoiceId = newInv.id;
      }

      if (pendingBill.tableId) {
        clearTableTickets(pendingBill.tableId, { isSettlementCleanup: true });
        settleBill(pendingBill.tableId);
      }
      if (pendingBill.takeawayId) {
        clearTableTickets(pendingBill.takeawayId, { isSettlementCleanup: true });
        settlePendingTakeaway(pendingBill.takeawayId, savedInvoiceId);
      }
    }

    const alreadyLinked = staffLedgerEntries.some(
      (e) =>
        e &&
        e.staffId === chosenStaff.id &&
        e.linkedInvoiceId &&
        e.linkedInvoiceId === savedInvoiceId
    );
    if (!alreadyLinked && amt > 0) {
      const pktDate = new Date(now + 5 * 60 * 60 * 1000).toISOString().split('T')[0];
      recordStaffLedgerEntry({
        staffId: chosenStaff.id,
        staffName: chosenStaff.name,
        entryType: 'staff_purchase',
        amount: amt,
        paymentMethod: 'cash',
        entryDate: pktDate,
        note: [note.trim(), pendingBill.label, 'Pending Staff Bill'].filter(Boolean).join(' • '),
        recordedBy: actorName,
        voucherNumber: savedInvoiceId,
        linkedInvoiceId: savedInvoiceId,
        itemsSummary: itemLine || pendingBill.itemsSummary,
        skipAutoExpense: true,
      });
    }

    try {
      recordSystemLog({
        actorOverride: { id: user?.id || 'staff', name: actorName, role: user?.role || 'Cashier' },
        page: '/admin/shift',
        module: 'INVOICES_BILLING',
        action: 'PENDING_BILL_MOVED_TO_STAFF_KHATA',
        actionType: 'UPDATE',
        severity: 'info',
        entityType: 'Invoice',
        entityId: savedInvoiceId,
        entityName: `${pendingBill.label} -> ${chosenStaff.name}`,
        amount: amt,
        summary: `Moved pending bill ${pendingBill.label} (Rs. ${amt.toLocaleString()}) to ${chosenStaff.name}'s Staff Khata (Pending)`,
      });
    } catch { }

    broadcastImmediately();
    onParked?.({ staffName: chosenStaff.name, invoiceId: savedInvoiceId, amount: amt });
    onClose();
  };

  if (!pendingBill) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Move Bill to Staff Khata • اسٹاف کھاتہ</Text>
              <Text style={styles.subtitle}>
                {pendingBill.label} • Rs. {pendingBill.amount.toLocaleString()} (Pending rahega aur shift close ho jayegi)
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={{ padding: 4 }}>
              <Ionicons name="close" size={22} color="#FFFFFF" />
            </TouchableOpacity>
          </View>

          <View style={{ padding: 14, gap: 10 }}>
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Search staff member name or role..."
              placeholderTextColor="#94A3B8"
              style={styles.input}
            />

            <ScrollView style={{ maxHeight: 240 }} contentContainerStyle={{ gap: 6 }}>
              {filteredStaff.map((s) => {
                const isSelected = s.id === selectedStaffId;
                const bal = balanceByStaffId.get(s.id) || 0;
                return (
                  <TouchableOpacity
                    key={s.id}
                    onPress={() => {
                      setSelectedStaffId(s.id);
                      setErrorMsg('');
                    }}
                    style={[styles.staffRow, isSelected && styles.staffRowActive]}
                    activeOpacity={0.8}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F172A' }}>{s.name}</Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>
                        {s.designation || s.role || 'Staff'}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#64748B' }}>REMAINING BAL</Text>
                      <Text style={{ fontSize: 12.5, fontWeight: '900', color: bal > 0 ? '#DC2626' : '#059669' }}>
                        Rs. {Math.round(bal).toLocaleString()}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Optional note / remarks (e.g. Tea / Lunch / Pending recovery)..."
              placeholderTextColor="#94A3B8"
              style={styles.input}
            />

            {Boolean(errorMsg) && (
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#DC2626' }}>{errorMsg}</Text>
            )}

            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <TouchableOpacity onPress={onClose} style={styles.cancelBtn}>
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#475569' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleConfirm} style={styles.confirmBtn}>
                <Ionicons name="checkmark-circle" size={16} color="#FFFFFF" />
                <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#FFFFFF' }}>
                  Save to Staff Khata
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#FDBA74',
  },
  header: {
    backgroundColor: '#9A3412',
    paddingHorizontal: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  title: {
    fontSize: 14.5,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  subtitle: {
    fontSize: 11.5,
    color: '#FFEDD5',
    marginTop: 2,
  },
  input: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0F172A',
    backgroundColor: '#F8FAFC',
  },
  staffRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  staffRowActive: {
    borderColor: '#C2410C',
    borderWidth: 2,
    backgroundColor: '#FFF7ED',
  },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#F1F5F9',
  },
  confirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 15,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#9A3412',
  },
});
