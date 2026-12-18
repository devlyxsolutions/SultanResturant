import React, { useEffect, useMemo, useState } from 'react';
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
  useWindowDimensions,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  getEffectiveBillStatus,
  getTicketBillingMode,
  PlaylandBillingMode,
  PlaylandPaymentMethod,
  PlaylandTicket,
  useAuthStore,
  usePlaylandStore,
  useRestaurantStore,
  useShiftStore,
} from '../store';
import {
  doesPlaylandTicketBelongToShift,
  getEffectiveBusinessDayStart,
} from '../utils/shiftReportHelpers';
import { SULTAN_LOGO_BASE64 } from '../constants/logoBase64';

const BRAND = {
  bg: '#F8FAFC',
  cardBg: '#FFFFFF',
  border: '#E2E8F0',
  burgundy: '#52141C',
  burgundyDark: '#24050A',
  burgundyLight: '#FDF2F4',
  gold: '#D4AF37',
  goldLight: '#F3D179',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#64748B',
  emerald: '#059669',
  emeraldLight: '#ECFDF5',
  amber: '#D97706',
  amberLight: '#FFFBEB',
  rose: '#DC2626',
  roseLight: '#FEF2F2',
};

function escapeHtml(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatRemainingSession(ticket: PlaylandTicket, nowTs: number): string {
  if (ticket.status !== 'active') return 'Completed';
  if (!ticket.sessionEndsAt) return 'Active';
  const diffMins = Math.ceil((ticket.sessionEndsAt - nowTs) / 60000);
  if (diffMins <= 0) return 'Time Over';
  return `${diffMins}m left`;
}

export function printPlaylandTicketSlip(ticket: PlaylandTicket) {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') {
    Alert.alert(
      'Thermal Print',
      `Ticket ${ticket.ticketCode} — Rs. ${Math.round(ticket.totalAmount || 0).toLocaleString()}`
    );
    return;
  }

  const itemsRows = (ticket.items || [])
    .map(
      (it) =>
        `<div class="row"><span>${escapeHtml(it.name)}${it.variantName ? ` (${escapeHtml(it.variantName)})` : ''} x${it.qty}</span><span class="bold">Rs. ${Math.round((it.price || 0) * (it.qty || 1)).toLocaleString()}</span></div>`
    )
    .join('');

  const billStatus = getEffectiveBillStatus(ticket);
  const billingMode = getTicketBillingMode(ticket);
  const ro = Number(ticket.roundOff || 0);
  const subTotal = Number(ticket.subTotal ?? ticket.totalAmount ?? 0);
  const isRef =
    billStatus === 'paid' &&
    (ticket.paymentMethod === 'reference' || Boolean(ticket.referenceHeadId || ticket.referenceHeadName));

  let statusBoxHtml = '';
  if (billStatus === 'refunded') {
    statusBoxHtml = `<div class="status-box">STATUS: REFUNDED / VOID</div>`;
  } else if (billStatus === 'pending') {
    statusBoxHtml = `<div class="status-box">
      <div style="font-size:12px;font-weight:900;">STATUS: PENDING BILL (UNPAID)</div>
      <div style="font-size:9.5px;margin-top:2px;">Please settle bill at Playland Counter</div>
    </div>`;
  } else if (isRef) {
    statusBoxHtml = `<div class="status-box">
      <div style="font-size:11px;font-weight:900;">REFERENCE ACCOUNT: ${escapeHtml(ticket.referenceHeadName || 'Reference')}</div>
      <div style="font-size:10px;font-weight:800;margin-top:2px;">STATUS: ${
        ticket.referencePaymentStatus === 'paid'
          ? `PAID${ticket.referencePaidMethod ? ` (${escapeHtml(String(ticket.referencePaidMethod).toUpperCase())})` : ''}`
          : 'REFERENCE PENDING (UNPAID)'
      }</div>
      ${ticket.referenceNote ? `<div style="font-size:9.5px;margin-top:2px;">Note: ${escapeHtml(ticket.referenceNote)}</div>` : ''}
    </div>`;
  } else {
    statusBoxHtml = `<div class="status-box">STATUS: PAID (${escapeHtml((ticket.paymentMethod || 'CASH').toUpperCase())})</div>`;
  }

  const billingRowHtml =
    billingMode === 'dine_in'
      ? `<div class="row"><span>BILLING:</span><span class="bold">DINE-IN (${escapeHtml(ticket.linkedTableName || 'Table')}${ticket.linkedFloor ? ` • ${escapeHtml(ticket.linkedFloor)}` : ''})</span></div>`
      : `<div class="row"><span>BILLING:</span><span class="bold">SEPARATE PLAYLAND BILL</span></div>`;

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Playland Slip ${escapeHtml(ticket.ticketCode)}</title><style>
    @page { size: 72mm auto; margin: 0mm !important; }
    * { box-sizing: border-box; margin: 0; padding: 0; color: #000 !important; }
    html, body { margin: 0 !important; padding: 1.5mm 1.5mm 4mm 1mm !important; width: 66mm !important; max-width: 66mm !important; background: #fff !important; font-family: Arial, sans-serif; font-size: 11px; }
    .center { text-align: center; }
    .title { font-size: 14.5px; font-weight: 900; }
    .sub { font-size: 10px; font-weight: 700; margin-bottom: 4px; }
    .line { border-top: 1.5px dashed #000; margin: 5px 0; }
    .row { display: flex; justify-content: space-between; margin: 2px 0; font-size: 11px; gap: 6px; }
    .bold { font-weight: 800; }
    .total { font-size: 14px; font-weight: 900; margin: 4px 0; }
    .status-box { border: 1.5px solid #000; padding: 4px 6px; margin: 5px 0; text-align: center; font-weight: 900; font-size: 11px; }
    .logo-img { width: 116px; height: 104px; object-fit: contain; display: block; margin: 0 auto 4px auto; }
  </style></head><body>
    <div class="center">
      <img src="${SULTAN_LOGO_BASE64}" alt="Sultan Logo" class="logo-img" />
      <div style="font-size:13px;font-weight:700;margin:2px 0;">جہاں ہر مہمان ہے سلطان</div>
      <div class="title">SULTAN PLAY AREA &amp; MASSAGE</div>
      <div class="sub">Play Area &amp; Luxury Massage Chairs Ticket</div>
    </div>
    <div class="line"></div>
    <div class="row"><span>TICKET #:</span><span class="bold">${escapeHtml(ticket.ticketCode)}</span></div>
    <div class="row"><span>DATE:</span><span>${escapeHtml(new Date(ticket.issuedAt).toLocaleString('en-PK'))}</span></div>
    ${billingRowHtml}
    <div class="row"><span>GUEST:</span><span class="bold">${escapeHtml(ticket.childName || 'Guest')}</span></div>
    ${ticket.parentPhone && ticket.parentPhone !== 'N/A' ? `<div class="row"><span>PHONE:</span><span>${escapeHtml(ticket.parentPhone)}</span></div>` : ''}
    ${ticket.notes ? `<div class="row"><span>NOTES:</span><span>${escapeHtml(ticket.notes)}</span></div>` : ''}
    <div class="row"><span>COUNTER:</span><span>${escapeHtml(ticket.issuedBy || 'Staff')}</span></div>
    <div class="line"></div>
    <div class="bold" style="margin-bottom:3px;">SELECTED SERVICES:</div>
    ${itemsRows}
    <div class="line"></div>
    ${ro !== 0 ? `<div class="row"><span>SUB TOTAL:</span><span class="bold">Rs. ${Math.round(subTotal).toLocaleString()}</span></div>` : ''}
    ${ro !== 0 ? `<div class="row"><span>ROUND OFF:</span><span class="bold">${ro < 0 ? '- ' : '+ '}Rs. ${Math.abs(ro).toLocaleString()}</span></div>` : ''}
    <div class="row total"><span>TOTAL PAYABLE:</span><span>Rs. ${Math.round(ticket.totalAmount || 0).toLocaleString()}</span></div>
    ${statusBoxHtml}
    <div class="line"></div>
    <div class="center" style="font-size:9.5px;margin-top:4px;">Valid for date of issue only. Thank you for visiting Sultan!</div>
    <div class="center" style="font-size:9px;font-weight:700;margin-top:3px;">Powered &amp; Designed by Nizaam Digital Solution</div>
  </body></html>`;

  const old = document.getElementById('playland-print-frame');
  if (old) old.remove();
  const iframe = document.createElement('iframe');
  iframe.id = 'playland-print-frame';
  iframe.style.position = 'fixed';
  iframe.style.top = '-9999px';
  iframe.style.left = '-9999px';
  iframe.style.width = '66mm';
  iframe.style.height = '600px';
  iframe.style.border = 'none';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch { }
    }, 180);
  }
}

export function PlaylandReceiptModal({
  ticket,
  onClose,
  title,
}: {
  ticket: PlaylandTicket | null;
  onClose: () => void;
  title?: string;
}) {
  if (!ticket) return null;
  const billStatus = getEffectiveBillStatus(ticket);
  const billingMode = getTicketBillingMode(ticket);
  const ro = Number(ticket.roundOff || 0);
  const isRef =
    billStatus === 'paid' &&
    (ticket.paymentMethod === 'reference' || Boolean(ticket.referenceHeadId || ticket.referenceHeadName));

  return (
    <Modal visible={Boolean(ticket)} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons
                name={billStatus === 'pending' ? 'time' : 'checkmark-circle'}
                size={20}
                color={billStatus === 'pending' ? '#FDE68A' : '#6EE7B7'}
              />
              <Text style={styles.modalHeaderTitle}>
                {title || (billStatus === 'pending' ? 'Pending Bill Saved' : 'Playland Ticket Receipt')}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose}>
              <Ionicons name="close" size={22} color={BRAND.goldLight} />
            </TouchableOpacity>
          </View>

          <ScrollView style={{ maxHeight: 450, padding: 16 }} showsVerticalScrollIndicator={false}>
            <View style={styles.thermalPaper}>
              <Image
                source={{ uri: SULTAN_LOGO_BASE64 }}
                style={{ width: 92, height: 84, alignSelf: 'center', marginBottom: 4 }}
                resizeMode="contain"
              />
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#000', textAlign: 'center', marginBottom: 2 }}>
                جہاں ہر مہمان ہے سلطان
              </Text>
              <Text style={styles.thermalBrand}>SULTAN PLAY AREA &amp; MASSAGE</Text>
              <Text style={styles.thermalSub}>Play Area &amp; Luxury Massage Chairs</Text>
              <View style={styles.thermalDivider} />

              <View style={styles.thermalRow}>
                <Text style={styles.thermalLbl}>TICKET #:</Text>
                <Text style={styles.thermalValBold}>{ticket.ticketCode}</Text>
              </View>
              <View style={styles.thermalRow}>
                <Text style={styles.thermalLbl}>DATE &amp; TIME:</Text>
                <Text style={styles.thermalVal}>{new Date(ticket.issuedAt).toLocaleString('en-PK')}</Text>
              </View>
              <View style={styles.thermalRow}>
                <Text style={styles.thermalLbl}>BILLING:</Text>
                <Text style={styles.thermalValBold}>
                  {billingMode === 'dine_in'
                    ? `DINE-IN (${ticket.linkedTableName || 'Table'})`
                    : 'SEPARATE BILL'}
                </Text>
              </View>
              <View style={styles.thermalRow}>
                <Text style={styles.thermalLbl}>GUEST:</Text>
                <Text style={styles.thermalValBold}>{ticket.childName || 'Guest'}</Text>
              </View>
              {ticket.parentPhone && ticket.parentPhone !== 'N/A' && (
                <View style={styles.thermalRow}>
                  <Text style={styles.thermalLbl}>PHONE:</Text>
                  <Text style={styles.thermalVal}>{ticket.parentPhone}</Text>
                </View>
              )}
              <View style={styles.thermalRow}>
                <Text style={styles.thermalLbl}>COUNTER:</Text>
                <Text style={styles.thermalVal}>{ticket.issuedBy || 'Staff'}</Text>
              </View>

              <View style={styles.thermalDivider} />
              <Text style={styles.thermalSectionTitle}>SELECTED SERVICES:</Text>
              {(ticket.items || []).map((it, idx) => (
                <View key={idx} style={styles.thermalRow}>
                  <Text style={styles.thermalVal}>
                    {it.name} {it.variantName ? `(${it.variantName})` : ''} x{it.qty}
                  </Text>
                  <Text style={styles.thermalValBold}>
                    Rs. {Math.round((it.price || 0) * (it.qty || 1)).toLocaleString()}
                  </Text>
                </View>
              ))}

              <View style={styles.thermalDivider} />
              {ro !== 0 && (
                <>
                  <View style={styles.thermalRow}>
                    <Text style={styles.thermalLbl}>SUB TOTAL:</Text>
                    <Text style={styles.thermalVal}>
                      Rs. {Math.round(ticket.subTotal ?? ticket.totalAmount ?? 0).toLocaleString()}
                    </Text>
                  </View>
                  <View style={styles.thermalRow}>
                    <Text style={styles.thermalLbl}>ROUND OFF:</Text>
                    <Text style={styles.thermalValBold}>
                      {ro < 0 ? '- ' : '+ '}Rs. {Math.abs(ro).toLocaleString()}
                    </Text>
                  </View>
                </>
              )}

              <View style={styles.thermalRow}>
                <Text style={styles.thermalTotal}>TOTAL PAYABLE:</Text>
                <Text style={styles.thermalTotal}>Rs. {Math.round(ticket.totalAmount || 0).toLocaleString()}</Text>
              </View>

              {billStatus === 'pending' && (
                <View style={styles.thermalStatusPending}>
                  <Text style={{ fontSize: 12, fontWeight: '900', color: '#92400E' }}>
                    STATUS: PENDING BILL (UNPAID)
                  </Text>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: '#B45309', marginTop: 2 }}>
                    Settle anytime from Pending Bills
                  </Text>
                </View>
              )}

              {billStatus === 'paid' && !isRef && (
                <View style={styles.thermalStatusPaid}>
                  <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#065F46' }}>
                    STATUS: PAID ({(ticket.paymentMethod || 'CASH').toUpperCase()})
                  </Text>
                </View>
              )}

              {isRef && (
                <View style={styles.thermalStatusPending}>
                  <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#78350F' }}>
                    REFERENCE: {ticket.referenceHeadName || 'Account'}
                  </Text>
                  <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#B45309', marginTop: 2 }}>
                    STATUS: {ticket.referencePaymentStatus === 'paid' ? 'PAID' : 'REFERENCE PENDING (UNPAID)'}
                  </Text>
                </View>
              )}

              {ticket.sessionState === 'queued' && (
                <View style={{ backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B', borderRadius: 6, padding: 6, marginVertical: 4, alignItems: 'center' }}>
                  <Text style={{ fontSize: 11, fontWeight: '900', color: '#92400E' }}>
                    ⏳ IN WAITING QUEUE (Timer starts when turn begins)
                  </Text>
                </View>
              )}

              {billStatus === 'refunded' && (
                <View style={styles.thermalStatusRefund}>
                  <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#991B1B' }}>
                    STATUS: REFUNDED / VOID
                  </Text>
                </View>
              )}

              <View style={styles.thermalDivider} />
              <Text style={styles.thermalFooter}>
                Valid for date of issue only. Thank you for visiting Sultan!
              </Text>
            </View>
          </ScrollView>

          <View style={styles.modalFooter}>
            <TouchableOpacity
              style={styles.btnGold}
              onPress={() => {
                printPlaylandTicketSlip(ticket);
                onClose();
              }}
            >
              <Ionicons name="print" size={16} color="#24050A" />
              <Text style={styles.btnGoldText}>Print Thermal Slip</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.btnMuted} onPress={onClose}>
              <Text style={styles.btnMutedText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export function PlaylandCollectPaymentModal({
  ticket,
  onClose,
  onCollected,
}: {
  ticket: PlaylandTicket | null;
  onClose: () => void;
  onCollected?: (paidTicket: PlaylandTicket) => void;
}) {
  const user = useAuthStore((s) => s.user);
  const rawRefHeads = useRestaurantStore((s) => s.referenceHeads);
  const activeReferenceHeads = useMemo(
    () => (rawRefHeads || []).filter((h) => h && h.isActive !== false),
    [rawRefHeads]
  );
  const collectPendingTicketPayment = usePlaylandStore((s) => s.collectPendingTicketPayment);

  const [payMethod, setPayMethod] = useState<PlaylandPaymentMethod>('cash');
  const [selectedRefHeadId, setSelectedRefHeadId] = useState('');
  const [refNote, setRefNote] = useState('');
  const [paidNote, setPaidNote] = useState('');
  const [roundOff, setRoundOff] = useState(0);

  if (!ticket) return null;
  const subTotal = Number(ticket.subTotal ?? ticket.totalAmount ?? 0);
  const effectiveRoundOff = roundOff;
  const finalTotal = Math.max(0, subTotal + effectiveRoundOff);

  const applyRoundOff = (mode: 'to10' | 'down10' | 'down50' | 'down100' | 'clear') => {
    if (mode === 'clear' || subTotal <= 0) {
      setRoundOff(0);
      return;
    }
    let target = subTotal;
    if (mode === 'to10') target = Math.round(subTotal / 10) * 10;
    else if (mode === 'down10') target = Math.floor(subTotal / 10) * 10;
    else if (mode === 'down50') target = Math.floor(subTotal / 50) * 50;
    else if (mode === 'down100') target = Math.floor(subTotal / 100) * 100;
    setRoundOff(Math.round(target - subTotal));
  };

  const handleConfirm = () => {
    if (payMethod === 'reference' && !selectedRefHeadId) {
      Alert.alert('Select Reference Head', 'Please choose a Reference Head before saving.');
      return;
    }
    const chosenRef = activeReferenceHeads.find((h) => h.id === selectedRefHeadId);
    const updated = collectPendingTicketPayment(ticket.id, {
      paymentMethod: payMethod,
      roundOff: effectiveRoundOff,
      referenceHeadId: chosenRef?.id,
      referenceHeadName: chosenRef?.name,
      referenceNote: refNote.trim() || undefined,
      paidBy: user?.name || 'Playland Counter',
      paidNote: paidNote.trim() || undefined,
    });
    setPayMethod('cash');
    setSelectedRefHeadId('');
    setRefNote('');
    setPaidNote('');
    setRoundOff(0);
    onClose();
    if (updated && onCollected) onCollected(updated);
  };

  return (
    <Modal visible={Boolean(ticket)} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons name="cash" size={19} color="#6EE7B7" />
              <Text style={styles.modalHeaderTitle}>Collect Pending Playland Bill</Text>
            </View>
            <TouchableOpacity onPress={onClose}>
              <Ionicons name="close" size={22} color={BRAND.goldLight} />
            </TouchableOpacity>
          </View>

          <ScrollView style={{ maxHeight: 460, padding: 16 }} showsVerticalScrollIndicator={false}>
            <View style={styles.collectSummaryBox}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#92400E' }}>
                  {ticket.ticketCode} • {ticket.childName || 'Guest'}
                </Text>
                {getTicketBillingMode(ticket) === 'dine_in' && (
                  <View style={styles.dineInPill}>
                    <Text style={styles.dineInPillText}>{ticket.linkedTableName || 'Dine-In'}</Text>
                  </View>
                )}
              </View>
              <Text style={{ fontSize: 22, fontWeight: '900', color: BRAND.burgundy, marginTop: 4 }}>
                Rs. {Math.round(finalTotal).toLocaleString()}
              </Text>
              <Text style={{ fontSize: 11.5, color: BRAND.textSecondary, marginTop: 2 }}>
                {(ticket.items || []).map((i) => `${i.name} (${i.variantName}) x${i.qty}`).join(', ')}
              </Text>
            </View>

            <Text style={styles.fieldLabel}>Payment Method</Text>
            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12 }}>
              {(['cash', 'card', 'online', 'reference'] as const).map((m) => {
                const active = payMethod === m;
                const isRef = m === 'reference';
                return (
                  <TouchableOpacity
                    key={m}
                    style={[
                      styles.payModeBtn,
                      active && styles.payModeBtnActive,
                      isRef && active && { backgroundColor: '#B45309', borderColor: '#B45309' },
                    ]}
                    onPress={() => {
                      setPayMethod(m);
                      if (isRef && !selectedRefHeadId && activeReferenceHeads.length > 0) {
                        setSelectedRefHeadId(activeReferenceHeads[0].id);
                      }
                    }}
                  >
                    <Text
                      style={[
                        styles.payModeBtnText,
                        isRef && !active && { color: '#B45309' },
                        active && { color: '#FFFFFF' },
                      ]}
                    >
                      {isRef ? 'REF' : m.toUpperCase()}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {payMethod === 'reference' && (
              <View style={styles.refPickerBox}>
                <Text style={{ fontSize: 12, fontWeight: '900', color: '#78350F', marginBottom: 6 }}>
                  Select Reference Head (Pending until Admin settles)
                </Text>
                {activeReferenceHeads.length === 0 ? (
                  <Text style={{ fontSize: 11.5, color: '#9A3412' }}>
                    No active Reference Heads found. Add heads in Admin Invoices → Reference Bills.
                  </Text>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    {activeReferenceHeads.map((h) => {
                      const sel = selectedRefHeadId === h.id;
                      return (
                        <TouchableOpacity
                          key={h.id}
                          style={[styles.refChip, sel && styles.refChipActive]}
                          onPress={() => setSelectedRefHeadId(h.id)}
                        >
                          <Text style={[styles.refChipText, sel && { color: BRAND.goldLight }]}>{h.name}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}
                <TextInput
                  style={styles.textInput}
                  placeholder="Reference note (optional)..."
                  placeholderTextColor="#94A3B8"
                  value={refNote}
                  onChangeText={setRefNote}
                />
              </View>
            )}

            {/* Quick Round Off */}
            <Text style={styles.fieldLabel}>
              Round Off {effectiveRoundOff !== 0 ? `(${effectiveRoundOff < 0 ? '-' : '+'}Rs. ${Math.abs(effectiveRoundOff)})` : '(Optional)'}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {[
                { key: 'to10' as const, label: 'Nearest 10' },
                { key: 'down10' as const, label: 'Down 10' },
                { key: 'down50' as const, label: 'Down 50' },
                { key: 'down100' as const, label: 'Down 100' },
                { key: 'clear' as const, label: 'Reset' },
              ].map((opt) => (
                <TouchableOpacity key={opt.key} style={styles.chipBtn} onPress={() => applyRoundOff(opt.key)}>
                  <Text style={styles.chipBtnText}>{opt.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.fieldLabel}>Collection Note (Optional)</Text>
            <TextInput
              style={styles.textInput}
              placeholder="e.g. Paid at counter with Table G-04 guest..."
              placeholderTextColor="#94A3B8"
              value={paidNote}
              onChangeText={setPaidNote}
            />
          </ScrollView>

          <View style={styles.modalFooter}>
            <TouchableOpacity style={styles.btnMuted} onPress={onClose}>
              <Text style={styles.btnMutedText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.btnEmerald} onPress={handleConfirm}>
              <Ionicons name="checkmark-circle" size={16} color="#FFFFFF" />
              <Text style={styles.btnEmeraldText}>
                Confirm Paid (Rs. {Math.round(finalTotal).toLocaleString()})
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

interface PlaylandBillsPanelProps {
  mode: 'pending' | 'paid';
  canMarkRefPaid?: boolean;
  onSwitchToCounter?: () => void;
}

export default function PlaylandBillsPanel({
  mode,
  canMarkRefPaid = true,
  onSwitchToCounter,
}: PlaylandBillsPanelProps) {
  const { width } = useWindowDimensions();
  const isMobile = width < 768;

  const user = useAuthStore((s) => s.user);
  const tickets = usePlaylandStore((s) => s.tickets);
  const tables = useRestaurantStore((s) => s.tables);
  const shifts = useShiftStore((s) => s.shifts) || [];
  const activeShiftId = useShiftStore((s) => s.activeShiftId);
  const operationalDayStartAt = useRestaurantStore((s) => s.operationalDayStartAt) || 0;
  const activeShift = useMemo(
    () =>
      (activeShiftId ? shifts.find((s) => s && s.id === activeShiftId && s.status === 'open') : null) ||
      shifts.find((s) => s && s.status === 'open') ||
      null,
    [shifts, activeShiftId]
  );
  const completeTicketSession = usePlaylandStore((s) => s.completeTicketSession);
  const updateTicketBillingLink = usePlaylandStore((s) => s.updateTicketBillingLink);
  const refundTicket = usePlaylandStore((s) => s.refundTicket);
  const markPlaylandReferencePaid = usePlaylandStore((s) => s.markPlaylandReferencePaid);

  const [searchQuery, setSearchQuery] = useState('');
  const [billingFilter, setBillingFilter] = useState<'all' | 'separate' | 'dine_in' | 'ref_pending' | 'refunded'>('all');
  const [dateFilter, setDateFilter] = useState<'today' | 'week' | 'all'>('today');

  const [collectTarget, setCollectTarget] = useState<PlaylandTicket | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<PlaylandTicket | null>(null);
  const [linkTarget, setLinkTarget] = useState<PlaylandTicket | null>(null);
  const [linkMode, setLinkMode] = useState<PlaylandBillingMode>('separate');
  const [linkTableId, setLinkTableId] = useState('');
  const [linkTableName, setLinkTableName] = useState('');
  const [linkFloor, setLinkFloor] = useState('');

  const [markRefTarget, setMarkRefTarget] = useState<PlaylandTicket | null>(null);
  const [markRefMethod, setMarkRefMethod] = useState<'cash' | 'card' | 'online' | 'adjustment'>('cash');
  const [markRefNote, setMarkRefNote] = useState('');
  const [nowTs, setNowTs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowTs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const occupiedTables = useMemo(
    () =>
      (tables || []).filter(
        (t) => t && (t.status === 'occupied' || t.status === 'billed') && !t.mergedInto
      ),
    [tables]
  );

  const safeTickets = useMemo(() => tickets || [], [tickets]);

  const baseTickets = useMemo(() => {
    const effectiveTodayStart = getEffectiveBusinessDayStart({
      activeShift,
      shifts,
      operationalDayStartAt,
      now: nowTs,
    });
    const weekStart = nowTs - 7 * 24 * 60 * 60 * 1000;

    return safeTickets.filter((t) => {
      if (!t) return false;
      const effStatus = getEffectiveBillStatus(t);
      if (mode === 'pending') {
        if (effStatus !== 'pending') return false;
      } else {
        if (billingFilter === 'refunded') {
          if (effStatus !== 'refunded') return false;
        } else if (effStatus === 'pending') {
          return false;
        }
        const ticketTs = Number(t.paidAt || t.issuedAt || 0);
        if (dateFilter === 'today') {
          if (activeShift && effStatus === 'paid') {
            if (!doesPlaylandTicketBelongToShift(t, activeShift)) return false;
          } else if (ticketTs < effectiveTodayStart) {
            return false;
          }
        }
        if (dateFilter === 'week' && ticketTs < weekStart) return false;
      }

      const bMode = getTicketBillingMode(t);
      if (billingFilter === 'separate' && bMode !== 'separate') return false;
      if (billingFilter === 'dine_in' && bMode !== 'dine_in') return false;
      if (billingFilter === 'ref_pending') {
        const isRef = t.paymentMethod === 'reference' || Boolean(t.referenceHeadId || t.referenceHeadName);
        if (!isRef || t.referencePaymentStatus === 'paid' || effStatus === 'refunded') return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const match =
          (t.ticketCode || '').toLowerCase().includes(q) ||
          (t.childName || '').toLowerCase().includes(q) ||
          (t.parentPhone || '').toLowerCase().includes(q) ||
          (t.linkedTableName || '').toLowerCase().includes(q) ||
          (t.referenceHeadName || '').toLowerCase().includes(q) ||
          (t.issuedBy || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [safeTickets, mode, billingFilter, dateFilter, searchQuery, nowTs, activeShift, shifts, operationalDayStartAt]);

  const summary = useMemo(() => {
    const valid = baseTickets.filter((t) => getEffectiveBillStatus(t) !== 'refunded');
    const totalAmount = valid.reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const separateCount = valid.filter((t) => getTicketBillingMode(t) === 'separate').length;
    const dineInCount = valid.filter((t) => getTicketBillingMode(t) === 'dine_in').length;
    const cashAmt = valid.filter((t) => t.paymentMethod === 'cash').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const cardAmt = valid.filter((t) => t.paymentMethod === 'card').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const onlineAmt = valid.filter((t) => t.paymentMethod === 'online').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const refAmt = valid.filter((t) => t.paymentMethod === 'reference').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    return { count: valid.length, totalAmount, separateCount, dineInCount, cashAmt, cardAmt, onlineAmt, refAmt };
  }, [baseTickets]);

  const handleOpenLinkModal = (t: PlaylandTicket) => {
    setLinkTarget(t);
    setLinkMode(getTicketBillingMode(t));
    setLinkTableId(t.linkedTableId || '');
    setLinkTableName(t.linkedTableName || '');
    setLinkFloor(t.linkedFloor || '');
  };

  const handleSaveLink = () => {
    if (!linkTarget) return;
    if (linkMode === 'dine_in' && !linkTableName.trim()) {
      Alert.alert('Select Table', 'Please select an active Dine-In Table or enter a table name.');
      return;
    }
    updateTicketBillingLink(linkTarget.id, {
      billingMode: linkMode,
      linkedTableId: linkMode === 'dine_in' ? linkTableId : undefined,
      linkedTableName: linkMode === 'dine_in' ? linkTableName.trim() : undefined,
      linkedFloor: linkMode === 'dine_in' ? linkFloor : undefined,
    });
    setLinkTarget(null);
  };

  const handleRefundConfirm = (t: PlaylandTicket) => {
    // Guard closed-shift Playland tickets so historical Z-Reports cannot be accidentally altered by non-admin staff
    const ticketClosedShift = shifts.find((sh) => {
      if (!sh || sh.status === 'open') return false;
      if (t.shiftId) return t.shiftId === sh.id;
      const ts = Number(t.paidAt || t.issuedAt || 0);
      return ts > 0 && ts >= Number(sh.openedAt || 0) && ts <= Number(sh.closedAt || 0);
    });
    const isAdminUser = String(user?.role || '').toLowerCase() === 'admin';
    if (ticketClosedShift && !isAdminUser) {
      const lockMsg = `🔒 Closed Shift Lock: Ticket ${t.ticketCode} band ho chuki Shift (${ticketClosedShift.id}) ka hissa hai. Sirf Master Admin hi isay refund kar sakte hain.`;
      if (Platform.OS === 'web') window.alert(lockMsg);
      else Alert.alert('Closed Shift Lock', lockMsg);
      return;
    }
    const msg = ticketClosedShift
      ? `⚠️ Closed Shift (${ticketClosedShift.id}) Warning:\n\nVoid / Refund ticket ${t.ticketCode} (Rs. ${Math.round(t.totalAmount || 0).toLocaleString()})?`
      : `Void / Refund ticket ${t.ticketCode} (Rs. ${Math.round(t.totalAmount || 0).toLocaleString()})?`;
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) refundTicket(t.id);
    } else {
      Alert.alert('Confirm Refund / Void', msg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Refund', style: 'destructive', onPress: () => refundTicket(t.id) },
      ]);
    }
  };

  return (
    <View style={styles.panelWrap}>
      {/* Summary Banner */}
      <View style={[styles.summaryStrip, mode === 'pending' ? styles.summaryStripPending : styles.summaryStripPaid]}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.summaryStripTitle, { color: mode === 'pending' ? '#92400E' : '#065F46' }]}>
            {mode === 'pending' ? 'PENDING PLAYLAND & MASSAGE BILLS' : 'PAID PLAYLAND & MASSAGE BILLS'}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginTop: 2 }}>
            <Text style={styles.summaryStripAmount}>
              Rs. {Math.round(summary.totalAmount).toLocaleString()}
            </Text>
            <Text style={styles.summaryStripSub}>
              {summary.count} {summary.count === 1 ? 'bill' : 'bills'} • Separate: {summary.separateCount} • Dine-In Tagged: {summary.dineInCount}
            </Text>
          </View>
        </View>

        {mode === 'paid' && (
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            <View style={styles.miniStatPill}>
              <Text style={styles.miniStatText}>Cash: Rs. {Math.round(summary.cashAmt).toLocaleString()}</Text>
            </View>
            {summary.cardAmt > 0 && (
              <View style={styles.miniStatPill}>
                <Text style={styles.miniStatText}>Card: Rs. {Math.round(summary.cardAmt).toLocaleString()}</Text>
              </View>
            )}
            {summary.onlineAmt > 0 && (
              <View style={styles.miniStatPill}>
                <Text style={styles.miniStatText}>Online: Rs. {Math.round(summary.onlineAmt).toLocaleString()}</Text>
              </View>
            )}
            {summary.refAmt > 0 && (
              <View style={[styles.miniStatPill, { backgroundColor: '#FFFBEB', borderColor: '#FDE68A' }]}>
                <Text style={[styles.miniStatText, { color: '#92400E' }]}>
                  Ref: Rs. {Math.round(summary.refAmt).toLocaleString()}
                </Text>
              </View>
            )}
          </View>
        )}
      </View>

      {/* Filters & Search Bar */}
      <View style={[styles.filterBar, isMobile && { flexDirection: 'column', alignItems: 'stretch' }]}>
        <View style={styles.searchBox}>
          <Ionicons name="search-outline" size={16} color={BRAND.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search ticket #, guest, phone, table #..."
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

        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {(mode === 'pending'
            ? ([
                { key: 'all', label: 'All Pending' },
                { key: 'separate', label: 'Separate Bill' },
                { key: 'dine_in', label: 'Dine-In Table' },
              ] as const)
            : ([
                { key: 'all', label: 'All Paid' },
                { key: 'separate', label: 'Separate' },
                { key: 'dine_in', label: 'Dine-In Table' },
                { key: 'ref_pending', label: 'Ref Pending' },
                { key: 'refunded', label: 'Refunded' },
              ] as const)
          ).map((f) => {
            const active = billingFilter === f.key;
            return (
              <TouchableOpacity
                key={f.key}
                style={[styles.filterPill, active && styles.filterPillActive]}
                onPress={() => setBillingFilter(f.key)}
              >
                <Text style={[styles.filterPillText, active && styles.filterPillTextActive]}>{f.label}</Text>
              </TouchableOpacity>
            );
          })}

          {mode === 'paid' && (
            <View style={styles.dateGroup}>
              {(['today', 'week', 'all'] as const).map((df) => (
                <TouchableOpacity
                  key={df}
                  style={[styles.dateBtn, dateFilter === df && styles.dateBtnActive]}
                  onPress={() => setDateFilter(df)}
                >
                  <Text style={[styles.dateBtnText, dateFilter === df && styles.dateBtnTextActive]}>
                    {df === 'today' ? 'Today' : df === 'week' ? '7 Days' : 'All'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>
      </View>

      {/* Bills List */}
      {baseTickets.length === 0 ? (
        <View style={styles.emptyBox}>
          <Ionicons
            name={mode === 'pending' ? 'checkmark-done-circle-outline' : 'receipt-outline'}
            size={38}
            color={mode === 'pending' ? BRAND.emerald : BRAND.burgundy}
          />
          <Text style={styles.emptyTitle}>
            {mode === 'pending' ? 'No Pending Playland Bills' : 'No Paid Playland Bills Found'}
          </Text>
          <Text style={styles.emptySub}>
            {mode === 'pending'
              ? 'All Play Area & Massage Chair tickets are settled. Issue a Pending ticket from the Counter anytime.'
              : 'Paid Play Area & Massage Chair bills will appear here with Cash, Card, Online & Reference records.'}
          </Text>
          {onSwitchToCounter && (
            <TouchableOpacity style={[styles.btnGold, { marginTop: 12 }]} onPress={onSwitchToCounter}>
              <Ionicons name="ticket-outline" size={15} color="#24050A" />
              <Text style={styles.btnGoldText}>Go to Ticketing Counter</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          {baseTickets.map((ticket) => {
            const effStatus = getEffectiveBillStatus(ticket);
            const bMode = getTicketBillingMode(ticket);
            const isRefunded = effStatus === 'refunded';
            const isPending = effStatus === 'pending';
            const isRefTicket =
              !isPending &&
              (ticket.paymentMethod === 'reference' || Boolean(ticket.referenceHeadId || ticket.referenceHeadName));
            const isRefPending = isRefTicket && ticket.referencePaymentStatus !== 'paid' && !isRefunded;
            const dateStr = new Date(ticket.issuedAt).toLocaleString('en-PK', {
              day: '2-digit',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            });

            return (
              <View
                key={ticket.id}
                style={[
                  styles.billCard,
                  isPending && styles.billCardPending,
                  isRefunded && styles.billCardRefunded,
                ]}
              >
                {/* Header Row */}
                <View style={styles.billCardTop}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap', flex: 1 }}>
                    <View style={styles.codePill}>
                      <Ionicons name="ticket" size={13} color="#B45309" />
                      <Text style={styles.codePillText}>{ticket.ticketCode}</Text>
                    </View>

                    {bMode === 'dine_in' ? (
                      <View style={styles.dineInPill}>
                        <Ionicons name="restaurant" size={11} color="#1D4ED8" />
                        <Text style={styles.dineInPillText}>
                          Dine-In: {ticket.linkedTableName || 'Table'}
                          {ticket.linkedFloor ? ` (${ticket.linkedFloor})` : ''}
                        </Text>
                      </View>
                    ) : (
                      <View style={styles.separatePill}>
                        <Ionicons name="person" size={11} color="#475569" />
                        <Text style={styles.separatePillText}>Separate Bill</Text>
                      </View>
                    )}

                    {isRefTicket && (
                      <View style={styles.refBadge}>
                        <Ionicons name="ribbon" size={11} color="#B45309" />
                        <Text style={styles.refBadgeText}>
                          REF: {ticket.referenceHeadName || 'Account'} ({ticket.referencePaymentStatus === 'paid' ? 'PAID' : 'PENDING'})
                        </Text>
                      </View>
                    )}

                    <Text style={styles.billTime}>{dateStr}</Text>
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {/* Session live badge */}
                    {!isRefunded && (
                      <View
                        style={[
                          styles.sessionBadge,
                          ticket.status === 'active' ? styles.sessionBadgeActive : styles.sessionBadgeDone,
                        ]}
                      >
                        <Text
                          style={[
                            styles.sessionBadgeText,
                            ticket.status === 'active' ? { color: '#047857' } : { color: '#475569' },
                          ]}
                        >
                          {ticket.status === 'active' ? `IN USE • ${formatRemainingSession(ticket, nowTs)}` : 'SESSION ENDED'}
                        </Text>
                      </View>
                    )}

                    {/* Bill Status badge */}
                    <View
                      style={[
                        styles.billStatusBadge,
                        isPending
                          ? styles.billStatusPending
                          : isRefunded
                            ? styles.billStatusRefunded
                            : styles.billStatusPaid,
                      ]}
                    >
                      <Text
                        style={[
                          styles.billStatusText,
                          isPending
                            ? { color: '#92400E' }
                            : isRefunded
                              ? { color: '#991B1B' }
                              : { color: '#065F46' },
                        ]}
                      >
                        {isPending
                          ? 'PENDING BILL'
                          : isRefunded
                            ? 'REFUNDED'
                            : `PAID • ${(ticket.paymentMethod || 'CASH').toUpperCase()}`}
                      </Text>
                    </View>
                  </View>
                </View>

                {/* Guest Info Row */}
                <View style={styles.guestRow}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    <Ionicons name="person-circle-outline" size={15} color={BRAND.burgundy} />
                    <Text style={styles.guestName}>{ticket.childName || 'Guest'}</Text>
                  </View>
                  {ticket.parentPhone && ticket.parentPhone !== 'N/A' && (
                    <Text style={styles.guestMeta}>• {ticket.parentPhone}</Text>
                  )}
                  {ticket.notes ? <Text style={styles.guestMeta}>• {ticket.notes}</Text> : null}
                  <Text style={[styles.guestMeta, { marginLeft: 'auto' }]}>
                    Issued by: {ticket.issuedBy || 'Counter'}
                    {ticket.paidBy && !isPending ? ` • Paid by: ${ticket.paidBy}` : ''}
                  </Text>
                </View>

                {/* Items List */}
                <View style={styles.itemsBox}>
                  {(ticket.items || []).map((item, idx) => (
                    <View key={idx} style={styles.itemLine}>
                      <Text style={styles.itemTitle}>
                        <Text style={{ fontWeight: '900', color: BRAND.burgundy }}>{item.qty}x </Text>
                        {item.name}
                        {item.variantName ? ` (${item.variantName})` : ''}
                      </Text>
                      <Text style={styles.itemPrice}>
                        Rs. {Math.round((item.price || 0) * (item.qty || 1)).toLocaleString()}
                      </Text>
                    </View>
                  ))}
                </View>

                {/* Footer & Actions */}
                <View style={styles.billFooter}>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
                    <Text style={styles.totalLbl}>{isPending ? 'Pending Amount:' : 'Total Paid:'}</Text>
                    <Text style={[styles.totalAmt, isRefunded && { textDecorationLine: 'line-through', color: BRAND.rose }]}>
                      Rs. {Math.round(ticket.totalAmount || 0).toLocaleString()}
                    </Text>
                    {Number(ticket.roundOff || 0) !== 0 && (
                      <Text style={{ fontSize: 11, fontWeight: '700', color: Number(ticket.roundOff) < 0 ? '#059669' : '#B45309' }}>
                        (Round Off: {Number(ticket.roundOff) < 0 ? '-' : '+'}Rs. {Math.abs(Number(ticket.roundOff)).toLocaleString()})
                      </Text>
                    )}
                  </View>

                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                    {isPending && (
                      <TouchableOpacity
                        style={styles.actionCollectBtn}
                        onPress={() => setCollectTarget(ticket)}
                      >
                        <Ionicons name="cash" size={14} color="#FFFFFF" />
                        <Text style={styles.actionCollectText}>Collect &amp; Mark Paid</Text>
                      </TouchableOpacity>
                    )}

                    {canMarkRefPaid && isRefPending && (
                      <TouchableOpacity
                        style={styles.actionCollectBtn}
                        onPress={() => {
                          setMarkRefTarget(ticket);
                          setMarkRefMethod('cash');
                          setMarkRefNote('');
                        }}
                      >
                        <Ionicons name="checkmark-circle" size={14} color="#FFFFFF" />
                        <Text style={styles.actionCollectText}>Mark Ref Paid</Text>
                      </TouchableOpacity>
                    )}

                    {!isRefunded && ticket.status === 'active' && (
                      <TouchableOpacity
                        style={styles.actionOutlineBtn}
                        onPress={() => completeTicketSession(ticket.id)}
                      >
                        <Ionicons name="checkmark-done-outline" size={14} color="#047857" />
                        <Text style={[styles.actionOutlineText, { color: '#047857' }]}>End Session</Text>
                      </TouchableOpacity>
                    )}

                    {!isRefunded && (
                      <TouchableOpacity
                        style={styles.actionOutlineBtn}
                        onPress={() => handleOpenLinkModal(ticket)}
                      >
                        <Ionicons name="swap-horizontal-outline" size={14} color="#1D4ED8" />
                        <Text style={[styles.actionOutlineText, { color: '#1D4ED8' }]}>
                          {bMode === 'dine_in' ? 'Change Table' : 'Tag Table'}
                        </Text>
                      </TouchableOpacity>
                    )}

                    <TouchableOpacity
                      style={styles.actionOutlineBtn}
                      onPress={() => setReceiptTarget(ticket)}
                    >
                      <Ionicons name="print-outline" size={14} color={BRAND.burgundy} />
                      <Text style={styles.actionOutlineText}>Receipt</Text>
                    </TouchableOpacity>

                    {!isRefunded && (
                      <TouchableOpacity
                        style={styles.actionDangerBtn}
                        onPress={() => handleRefundConfirm(ticket)}
                      >
                        <Ionicons name="arrow-undo-outline" size={14} color={BRAND.rose} />
                        <Text style={styles.actionDangerText}>Void</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              </View>
            );
          })}
        </View>
      )}

      {/* Modals */}
      <PlaylandCollectPaymentModal
        ticket={collectTarget}
        onClose={() => setCollectTarget(null)}
        onCollected={(paidTicket) => setReceiptTarget(paidTicket)}
      />

      <PlaylandReceiptModal
        ticket={receiptTarget}
        onClose={() => setReceiptTarget(null)}
      />

      {/* Modal: Switch Billing Link (Separate <-> Dine-In Table Tag) */}
      <Modal visible={Boolean(linkTarget)} transparent animationType="fade" onRequestClose={() => setLinkTarget(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="restaurant-outline" size={18} color={BRAND.goldLight} />
                <Text style={styles.modalHeaderTitle}>Billing Tag (Separate vs Dine-In)</Text>
              </View>
              <TouchableOpacity onPress={() => setLinkTarget(null)}>
                <Ionicons name="close" size={22} color={BRAND.goldLight} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 420, padding: 16 }}>
              <Text style={{ fontSize: 12, color: BRAND.textSecondary, marginBottom: 10 }}>
                Playland bills stay in their own ledger and never disturb running Restaurant POS / Kitchen KOTs.
              </Text>

              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
                <TouchableOpacity
                  style={[styles.modeToggleBtn, linkMode === 'separate' && styles.modeToggleBtnActive]}
                  onPress={() => setLinkMode('separate')}
                >
                  <Ionicons name="person-outline" size={15} color={linkMode === 'separate' ? BRAND.goldLight : BRAND.textPrimary} />
                  <Text style={[styles.modeToggleText, linkMode === 'separate' && { color: BRAND.goldLight }]}>
                    Separate Bill
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modeToggleBtn, linkMode === 'dine_in' && styles.modeToggleBtnActive]}
                  onPress={() => setLinkMode('dine_in')}
                >
                  <Ionicons name="restaurant-outline" size={15} color={linkMode === 'dine_in' ? BRAND.goldLight : BRAND.textPrimary} />
                  <Text style={[styles.modeToggleText, linkMode === 'dine_in' && { color: BRAND.goldLight }]}>
                    Dine-In Table Tag
                  </Text>
                </TouchableOpacity>
              </View>

              {linkMode === 'dine_in' && (
                <View style={{ gap: 10 }}>
                  <Text style={styles.fieldLabel}>Active Dine-In Tables ({occupiedTables.length})</Text>
                  {occupiedTables.length > 0 ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {occupiedTables.map((tb) => {
                        const sel = linkTableId === tb.id || linkTableName === tb.name;
                        return (
                          <TouchableOpacity
                            key={tb.id}
                            style={[styles.tableChip, sel && styles.tableChipActive]}
                            onPress={() => {
                              setLinkTableId(tb.id);
                              setLinkTableName(tb.name);
                              setLinkFloor(tb.floor || tb.zone || '');
                            }}
                          >
                            <Text style={[styles.tableChipText, sel && { color: '#FFFFFF' }]}>
                              {tb.name}
                            </Text>
                            {tb.floor ? (
                              <Text style={[styles.tableChipSub, sel && { color: '#DBEAFE' }]}>
                                {tb.floor}
                              </Text>
                            ) : null}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ) : (
                    <Text style={{ fontSize: 11.5, color: BRAND.textMuted }}>
                      No currently occupied tables found — type a Table / Cabin name below.
                    </Text>
                  )}

                  <Text style={styles.fieldLabel}>Table / Cabin Label</Text>
                  <TextInput
                    style={styles.textInput}
                    placeholder="e.g. GF-04, R-M-02, Cabin 1"
                    placeholderTextColor="#94A3B8"
                    value={linkTableName}
                    onChangeText={(txt) => {
                      setLinkTableName(txt);
                      setLinkTableId('');
                    }}
                  />
                </View>
              )}
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.btnMuted} onPress={() => setLinkTarget(null)}>
                <Text style={styles.btnMutedText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.btnGold} onPress={handleSaveLink}>
                <Ionicons name="checkmark" size={16} color="#24050A" />
                <Text style={styles.btnGoldText}>Save Billing Tag</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal: Mark Reference Ticket Paid (Admin) */}
      <Modal visible={Boolean(markRefTarget)} transparent animationType="fade" onRequestClose={() => setMarkRefTarget(null)}>
        <View style={styles.modalBackdrop}>
          {markRefTarget && (
            <View style={styles.modalCard}>
              <View style={styles.modalHeader}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="checkmark-done-circle" size={19} color="#6EE7B7" />
                  <Text style={styles.modalHeaderTitle}>Mark Reference Ticket Paid</Text>
                </View>
                <TouchableOpacity onPress={() => setMarkRefTarget(null)}>
                  <Ionicons name="close" size={22} color={BRAND.goldLight} />
                </TouchableOpacity>
              </View>

              <View style={{ padding: 16, gap: 12 }}>
                <View style={styles.collectSummaryBox}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#92400E' }}>
                    {markRefTarget.ticketCode} • {markRefTarget.referenceHeadName || 'Reference'}
                  </Text>
                  <Text style={{ fontSize: 20, fontWeight: '900', color: BRAND.textPrimary, marginTop: 2 }}>
                    Rs. {Math.round(markRefTarget.totalAmount || 0).toLocaleString()}
                  </Text>
                </View>

                <Text style={styles.fieldLabel}>Payment Received Mode</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {(
                    [
                      { key: 'cash', label: 'Cash' },
                      { key: 'online', label: 'Bank / Online' },
                      { key: 'card', label: 'Card' },
                      { key: 'adjustment', label: 'Owner Adjustment' },
                    ] as const
                  ).map((m) => (
                    <TouchableOpacity
                      key={m.key}
                      onPress={() => setMarkRefMethod(m.key)}
                      style={[
                        styles.chipBtn,
                        markRefMethod === m.key && { backgroundColor: '#059669', borderColor: '#059669' },
                      ]}
                    >
                      <Text style={[styles.chipBtnText, markRefMethod === m.key && { color: '#FFFFFF' }]}>
                        {m.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <TextInput
                  style={styles.textInput}
                  placeholder="Settlement note (optional)..."
                  placeholderTextColor="#94A3B8"
                  value={markRefNote}
                  onChangeText={setMarkRefNote}
                />
              </View>

              <View style={styles.modalFooter}>
                <TouchableOpacity style={styles.btnMuted} onPress={() => setMarkRefTarget(null)}>
                  <Text style={styles.btnMutedText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.btnEmerald}
                  onPress={() => {
                    markPlaylandReferencePaid(markRefTarget.id, {
                      paidMethod: markRefMethod,
                      paidNote: markRefNote.trim() || undefined,
                      paidBy: user?.name || 'Master Admin',
                    });
                    setMarkRefTarget(null);
                  }}
                >
                  <Ionicons name="checkmark-circle" size={16} color="#FFFFFF" />
                  <Text style={styles.btnEmeraldText}>Confirm Ref Paid</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  panelWrap: {
    gap: 12,
  },
  summaryStrip: {
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
  },
  summaryStripPending: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FCD34D',
  },
  summaryStripPaid: {
    backgroundColor: '#ECFDF5',
    borderColor: '#6EE7B7',
  },
  summaryStripTitle: {
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  summaryStripAmount: {
    fontSize: 22,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  summaryStripSub: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  miniStatPill: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#D1FAE5',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  miniStatText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#065F46',
  },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  searchBox: {
    flex: 1,
    minWidth: 220,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 10,
    paddingHorizontal: 11,
    height: 38,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: BRAND.textPrimary,
  },
  filterPill: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: BRAND.border,
  },
  filterPillActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  filterPillTextActive: {
    color: BRAND.goldLight,
  },
  dateGroup: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 9,
    padding: 3,
    gap: 3,
  },
  dateBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
  },
  dateBtnActive: {
    backgroundColor: '#FFFFFF',
  },
  dateBtnText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  dateBtnTextActive: {
    color: BRAND.burgundy,
    fontWeight: '900',
  },
  emptyBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: BRAND.border,
    padding: 28,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: BRAND.textPrimary,
    marginTop: 4,
  },
  emptySub: {
    fontSize: 12.5,
    color: BRAND.textMuted,
    textAlign: 'center',
    maxWidth: 420,
  },
  billCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: BRAND.border,
    padding: 14,
    gap: 10,
  },
  billCardPending: {
    borderColor: '#F59E0B',
    borderLeftWidth: 4,
    borderLeftColor: '#D97706',
  },
  billCardRefunded: {
    opacity: 0.72,
    borderColor: '#FCA5A5',
  },
  billCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  codePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
  },
  codePillText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#92400E',
  },
  dineInPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#93C5FD',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
  },
  dineInPillText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#1D4ED8',
  },
  separatePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
  },
  separatePillText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
  },
  refBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#F59E0B',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
  },
  refBadgeText: {
    fontSize: 10.5,
    fontWeight: '900',
    color: '#92400E',
  },
  billTime: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  sessionBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
    borderWidth: 1,
  },
  sessionBadgeActive: {
    backgroundColor: '#ECFDF5',
    borderColor: '#6EE7B7',
  },
  sessionBadgeDone: {
    backgroundColor: '#F1F5F9',
    borderColor: '#CBD5E1',
  },
  sessionBadgeText: {
    fontSize: 10.5,
    fontWeight: '900',
  },
  billStatusBadge: {
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 7,
    borderWidth: 1,
  },
  billStatusPending: {
    backgroundColor: '#FEF3C7',
    borderColor: '#F59E0B',
  },
  billStatusPaid: {
    backgroundColor: '#D1FAE5',
    borderColor: '#34D399',
  },
  billStatusRefunded: {
    backgroundColor: '#FEE2E2',
    borderColor: '#FCA5A5',
  },
  billStatusText: {
    fontSize: 10.5,
    fontWeight: '900',
  },
  guestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  guestName: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  guestMeta: {
    fontSize: 12,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  itemsBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 10,
    gap: 5,
  },
  itemLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  itemTitle: {
    fontSize: 12.5,
    fontWeight: '700',
    color: BRAND.textPrimary,
    flex: 1,
  },
  itemPrice: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  billFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  totalLbl: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  totalAmt: {
    fontSize: 17,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  actionCollectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: BRAND.emerald,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
  },
  actionCollectText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  actionOutlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: BRAND.border,
    paddingHorizontal: 10,
    paddingVertical: 6.5,
    borderRadius: 8,
  },
  actionOutlineText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  actionDangerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: BRAND.roseLight,
    borderWidth: 1,
    borderColor: '#FECACA',
    paddingHorizontal: 9,
    paddingVertical: 6.5,
    borderRadius: 8,
  },
  actionDangerText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.rose,
  },
  // Modals
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  modalHeader: {
    backgroundColor: BRAND.burgundyDark,
    paddingHorizontal: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalHeaderTitle: {
    fontSize: 14.5,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  btnGold: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: BRAND.gold,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 9,
  },
  btnGoldText: {
    fontSize: 13,
    fontWeight: '900',
    color: '#24050A',
  },
  btnEmerald: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: BRAND.emerald,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 9,
  },
  btnEmeraldText: {
    fontSize: 13,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  btnMuted: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#E2E8F0',
  },
  btnMutedText: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  collectSummaryBox: {
    backgroundColor: '#FFFBEB',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#FDE68A',
    marginBottom: 14,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.textSecondary,
    marginBottom: 6,
  },
  payModeBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
  },
  payModeBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  payModeBtnText: {
    fontSize: 12,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  refPickerBox: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  refChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  refChipActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  refChipText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400E',
  },
  chipBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  chipBtnText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  textInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
    fontSize: 13,
    color: BRAND.textPrimary,
  },
  modeToggleBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
  },
  modeToggleBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  modeToggleText: {
    fontSize: 12.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  tableChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#93C5FD',
  },
  tableChipActive: {
    backgroundColor: '#1D4ED8',
    borderColor: '#1D4ED8',
  },
  tableChipText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#1E40AF',
  },
  tableChipSub: {
    fontSize: 10,
    fontWeight: '600',
    color: '#3B82F6',
  },
  // Thermal Preview
  thermalPaper: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    padding: 14,
  },
  thermalBrand: {
    fontSize: 14.5,
    fontWeight: '900',
    color: '#000',
    textAlign: 'center',
  },
  thermalSub: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#334155',
    textAlign: 'center',
    marginBottom: 4,
  },
  thermalDivider: {
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#94A3B8',
    marginVertical: 7,
  },
  thermalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
    marginVertical: 2,
  },
  thermalLbl: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  thermalVal: {
    fontSize: 11,
    color: '#0F172A',
    flexShrink: 1,
    textAlign: 'right',
  },
  thermalValBold: {
    fontSize: 11.5,
    fontWeight: '900',
    color: '#0F172A',
    flexShrink: 1,
    textAlign: 'right',
  },
  thermalSectionTitle: {
    fontSize: 11,
    fontWeight: '900',
    color: '#0F172A',
    marginBottom: 4,
  },
  thermalTotal: {
    fontSize: 14,
    fontWeight: '900',
    color: '#000',
  },
  thermalStatusPending: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1.5,
    borderColor: '#F59E0B',
    borderRadius: 8,
    padding: 8,
    marginTop: 8,
    alignItems: 'center',
  },
  thermalStatusPaid: {
    backgroundColor: '#ECFDF5',
    borderWidth: 1.5,
    borderColor: '#10B981',
    borderRadius: 8,
    padding: 7,
    marginTop: 8,
    alignItems: 'center',
  },
  thermalStatusRefund: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1.5,
    borderColor: '#EF4444',
    borderRadius: 8,
    padding: 7,
    marginTop: 8,
    alignItems: 'center',
  },
  thermalFooter: {
    fontSize: 10,
    color: '#475569',
    textAlign: 'center',
    fontWeight: '600',
  },
});
