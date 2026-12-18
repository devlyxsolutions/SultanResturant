import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import {
  getEffectiveBillStatus,
  getStationActiveTickets,
  getStationQueuedTickets,
  getTicketBillingMode,
  PlaylandBillingMode,
  PlaylandCustomer,
  PlaylandPaymentMethod,
  PlaylandRide,
  PlaylandRideVariant,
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
import { useSettingsStore } from '../store/settingsStore';
import PlaylandBillsPanel, {
  formatRemainingSession,
  PlaylandCollectPaymentModal,
  PlaylandReceiptModal,
  printPlaylandTicketSlip,
} from './PlaylandBillsPanel';

export { printPlaylandTicketSlip };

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
  blue: '#1D4ED8',
  blueLight: '#EFF6FF',
};

interface PlaylandCounterViewProps {
  embeddedInAdmin?: boolean;
  portalMode?: 'admin' | 'manager' | 'standalone';
  onJumpToPendingTab?: () => void;
}

export default function PlaylandCounterView({
  embeddedInAdmin = false,
  portalMode = 'standalone',
  onJumpToPendingTab,
}: PlaylandCounterViewProps) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 980;
  const isWideChairs = width >= (embeddedInAdmin ? 1160 : 960);

  const user = useAuthStore((s) => s.user);
  const canReturnToAdminHub = !embeddedInAdmin && user?.role === 'admin' && portalMode !== 'manager';
  const canReturnToManagerPos = !embeddedInAdmin && (portalMode === 'manager' || user?.role === 'manager');
  const systemSettings = useSettingsStore((s) => s.settings);

  // Read-only lookups from restaurantStore (ZERO mutation to restaurant POS/KOTs/Tables!)
  const rawReferenceHeads = useRestaurantStore((s) => s.referenceHeads);
  const rawTables = useRestaurantStore((s) => s.tables);

  const activeReferenceHeads = useMemo(
    () => (rawReferenceHeads || []).filter((h) => h && h.isActive !== false),
    [rawReferenceHeads]
  );

  const occupiedTables = useMemo(
    () =>
      (rawTables || []).filter(
        (t) => t && (t.status === 'occupied' || t.status === 'billed') && !t.mergedInto
      ),
    [rawTables]
  );

  // Playland isolated store
  const rawRides = usePlaylandStore((s) => s.rides);
  const rawCart = usePlaylandStore((s) => s.cart);
  const rawTickets = usePlaylandStore((s) => s.tickets);
  const rawCustomers = usePlaylandStore((s) => s.customers);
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

  const rides = useMemo(() => rawRides || [], [rawRides]);
  const cart = useMemo(() => rawCart || [], [rawCart]);
  const tickets = useMemo(() => rawTickets || [], [rawTickets]);
  const customers = useMemo(() => rawCustomers || [], [rawCustomers]);

  const addToCart = usePlaylandStore((s) => s.addToCart);
  const updateQty = usePlaylandStore((s) => s.updateQty);
  const removeFromCart = usePlaylandStore((s) => s.removeFromCart);
  const clearCart = usePlaylandStore((s) => s.clearCart);
  const issueTicket = usePlaylandStore((s) => s.issueTicket);
  const completeTicketSession = usePlaylandStore((s) => s.completeTicketSession);
  const startQueuedTicketSession = usePlaylandStore((s) => s.startQueuedTicketSession);
  const extendTicketSession = usePlaylandStore((s) => s.extendTicketSession);
  const syncFromServer = usePlaylandStore((s) => s.syncFromServer);

  // Full-Screen top workspace tabs
  const [activeView, setActiveView] = useState<'counter' | 'pending' | 'paid' | 'families'>('counter');
  const [isSyncing, setIsSyncing] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [overduePulse, setOverduePulse] = useState(false);
  const alertedOverdueTicketIdsRef = useRef<Set<string>>(new Set());

  // Billing Mode & Table Tag (Separate vs Dine-In Table Tag)
  const [billingMode, setBillingMode] = useState<PlaylandBillingMode>('separate');
  const [linkedTableId, setLinkedTableId] = useState('');
  const [linkedTableName, setLinkedTableName] = useState('');
  const [linkedFloor, setLinkedFloor] = useState('');

  // Guest Details
  const [childName, setChildName] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [showPhoneSuggestions, setShowPhoneSuggestions] = useState(false);

  // Settlement Mode (Pay Now vs Save Pending Bill)
  const [settlementChoice, setSettlementChoice] = useState<'paid' | 'pending'>('paid');
  const [paymentMethod, setPaymentMethod] = useState<PlaylandPaymentMethod>('cash');
  const [selectedRefHeadId, setSelectedRefHeadId] = useState('');
  const [referenceNote, setReferenceNote] = useState('');

  // Round Off
  const [roundOffAmount, setRoundOffAmount] = useState(0);
  const [roundOffExpanded, setRoundOffExpanded] = useState(false);

  // Modals
  const [completedTicket, setCompletedTicket] = useState<PlaylandTicket | null>(null);
  const [quickCollectTicket, setQuickCollectTicket] = useState<PlaylandTicket | null>(null);

  // Background isolated sync + 10s live session timer tick (Phase 6 #16: instant Time-Over detection!)
  useEffect(() => {
    syncFromServer().catch(() => { });
    const syncTimer = setInterval(() => {
      syncFromServer().catch(() => { });
    }, 25000);
    const clockTimer = setInterval(() => {
      setNowTick(Date.now());
    }, 10000);
    return () => {
      clearInterval(syncTimer);
      clearInterval(clockTimer);
    };
  }, [syncFromServer]);

  const handleManualSync = async () => {
    setIsSyncing(true);
    await syncFromServer();
    setTimeout(() => setIsSyncing(false), 350);
  };

  // Active stations categorized cleanly
  const activeServices = useMemo(() => rides.filter((r) => r && r.isActive), [rides]);
  const playAreaService = useMemo(
    () => activeServices.find((r) => r.id === 'PL-PLAY-AREA' || r.category === 'playarea'),
    [activeServices]
  );
  const chairServices = useMemo(
    () =>
      activeServices.filter(
        (r) => r.id === 'PL-CHAIR-1' || r.id === 'PL-CHAIR-2' || r.category === 'massage'
      ),
    [activeServices]
  );
  const extraCustomServices = useMemo(
    () =>
      activeServices.filter(
        (r) =>
          r.id !== playAreaService?.id &&
          !chairServices.some((c) => c.id === r.id)
      ),
    [activeServices, playAreaService, chairServices]
  );

  // Live station occupancy & counts
  const playAreaActiveTickets = useMemo(
    () => (playAreaService ? getStationActiveTickets(tickets, playAreaService.id, nowTick) : []),
    [tickets, playAreaService, nowTick]
  );

  const chairOccupancyMap = useMemo(() => {
    const map: Record<string, PlaylandTicket[]> = {};
    for (const ch of chairServices) {
      map[ch.id] = getStationActiveTickets(tickets, ch.id, nowTick);
    }
    return map;
  }, [tickets, chairServices, nowTick]);

  const chairQueueMap = useMemo(() => {
    const map: Record<string, PlaylandTicket[]> = {};
    for (const ch of chairServices) {
      map[ch.id] = getStationQueuedTickets(tickets, ch.id, nowTick);
    }
    return map;
  }, [tickets, chairServices, nowTick]);

  // Phase 6 #16: Detect overdue Massage Chair sessions & fire gentle 1-time chime + flashing visual pulse
  const overdueChairTickets = useMemo(() => {
    const list: { chairName: string; ticket: PlaylandTicket; overdueMins: number }[] = [];
    for (const ch of chairServices) {
      const primary = (chairOccupancyMap[ch.id] || [])[0];
      if (primary && primary.sessionEndsAt && nowTick >= primary.sessionEndsAt) {
        list.push({
          chairName: ch.name,
          ticket: primary,
          overdueMins: Math.max(1, Math.floor((nowTick - primary.sessionEndsAt) / 60000)),
        });
      }
    }
    return list;
  }, [chairServices, chairOccupancyMap, nowTick]);

  useEffect(() => {
    if (overdueChairTickets.length === 0) return;
    const pulseTimer = setInterval(() => setOverduePulse((p) => !p), 900);
    // Subtle one-time chime when a chair first becomes overdue
    let hasNewOverdue = false;
    for (const item of overdueChairTickets) {
      if (!alertedOverdueTicketIdsRef.current.has(item.ticket.id)) {
        alertedOverdueTicketIdsRef.current.add(item.ticket.id);
        hasNewOverdue = true;
      }
    }
    if (hasNewOverdue && Platform.OS === 'web' && typeof window !== 'undefined') {
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(880, ctx.currentTime);
          osc.frequency.setValueAtTime(1174, ctx.currentTime + 0.16);
          gain.gain.setValueAtTime(0.18, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(ctx.currentTime);
          osc.stop(ctx.currentTime + 0.45);
        }
      } catch { }
    }
    return () => clearInterval(pulseTimer);
  }, [overdueChairTickets]);

  // Pending & Paid counters
  const pendingTickets = useMemo(
    () => tickets.filter((t) => t && getEffectiveBillStatus(t) === 'pending'),
    [tickets]
  );
  const paidTicketsToday = useMemo(() => {
    const effectiveStart = getEffectiveBusinessDayStart({
      activeShift,
      shifts,
      operationalDayStartAt,
      now: nowTick,
    });
    return tickets.filter((t) => {
      if (!t || getEffectiveBillStatus(t) !== 'paid') return false;
      if (activeShift) return doesPlaylandTicketBelongToShift(t, activeShift);
      return Number(t.paidAt || t.issuedAt || 0) >= effectiveStart;
    });
  }, [tickets, activeShift, shifts, operationalDayStartAt, nowTick]);

  const todayPaidRevenue = useMemo(
    () => paidTicketsToday.reduce((sum, t) => sum + Number(t.totalAmount || 0), 0),
    [paidTicketsToday]
  );
  const totalPendingAmount = useMemo(
    () => pendingTickets.reduce((sum, t) => sum + Number(t.totalAmount || 0), 0),
    [pendingTickets]
  );

  // Cart totals (derive effective roundOff without useEffect setState!)
  const cartSubTotal = useMemo(
    () => cart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 1), 0),
    [cart]
  );
  const effectiveRoundOff = cartSubTotal > 0 ? roundOffAmount : 0;
  const cartTotal = Math.max(0, cartSubTotal + effectiveRoundOff);

  const applyRoundOffMode = (mode: 'smart' | 'to10' | 'down10' | 'down50' | 'down100' | 'clear') => {
    if (mode === 'clear' || cartSubTotal <= 0) {
      setRoundOffAmount(0);
      return;
    }
    let target = cartSubTotal;
    if (mode === 'smart') {
      const rem10 = cartSubTotal % 10;
      if (rem10 !== 0) {
        target = Math.round(cartSubTotal / 10) * 10;
      } else {
        const rem50 = cartSubTotal % 50;
        target = rem50 !== 0 ? Math.floor(cartSubTotal / 50) * 50 : Math.floor(cartSubTotal / 100) * 100;
      }
    } else if (mode === 'to10') {
      target = Math.round(cartSubTotal / 10) * 10;
    } else if (mode === 'down10') {
      target = Math.floor(cartSubTotal / 10) * 10;
    } else if (mode === 'down50') {
      target = Math.floor(cartSubTotal / 50) * 50;
    } else if (mode === 'down100') {
      target = Math.floor(cartSubTotal / 100) * 100;
    }
    setRoundOffAmount(Math.round(target - cartSubTotal));
  };

  const phoneSuggestions = useMemo(() => {
    if (!parentPhone.trim() || parentPhone.length < 3) return [];
    const q = parentPhone.trim().toLowerCase();
    return customers
      .filter(
        (c) =>
          (c.parentPhone || '').toLowerCase().includes(q) ||
          (c.childName || '').toLowerCase().includes(q)
      )
      .slice(0, 5);
  }, [parentPhone, customers]);

  const handleSelectCustomer = (cust: PlaylandCustomer) => {
    setChildName(cust.childName || '');
    setParentPhone(cust.parentPhone || '');
    setShowPhoneSuggestions(false);
  };

  const handleSelectBillingMode = (mode: PlaylandBillingMode) => {
    setBillingMode(mode);
    if (mode === 'dine_in') {
      // Suggest Pending Bill when tagging a Dine-In table (cashier can switch to Pay Now anytime!)
      setSettlementChoice('pending');
    } else {
      setLinkedTableId('');
      setLinkedTableName('');
      setLinkedFloor('');
    }
  };

  const handleSelectPayMode = (mode: PlaylandPaymentMethod) => {
    setPaymentMethod(mode);
    if (mode === 'reference' && !selectedRefHeadId && activeReferenceHeads.length > 0) {
      setSelectedRefHeadId(activeReferenceHeads[0].id);
    }
  };

  const handleIssueTicket = () => {
    if (cart.length === 0) {
      Alert.alert('Select a Service', 'Tap Play Area or Massage Chair 1 / 2 duration to add a ticket.');
      return;
    }

    if (billingMode === 'dine_in' && !linkedTableName.trim()) {
      Alert.alert('Select Dine-In Table', 'Please pick a Dine-In Table or enter a table/cabin number.');
      return;
    }

    const isPending = settlementChoice === 'pending';
    let chosenRefHead: { id: string; name: string } | undefined;
    if (!isPending && paymentMethod === 'reference') {
      chosenRefHead = activeReferenceHeads.find((h) => h.id === selectedRefHeadId);
      if (!chosenRefHead) {
        Alert.alert('Select Reference Head', 'Please select a Reference Head before issuing a Reference ticket.');
        return;
      }
    }

    const ticket = issueTicket({
      childName: childName.trim() || undefined,
      parentPhone: parentPhone.trim() || undefined,
      notes: notes.trim() || undefined,
      billingMode,
      linkedTableId: billingMode === 'dine_in' ? linkedTableId : undefined,
      linkedTableName: billingMode === 'dine_in' ? linkedTableName.trim() : undefined,
      linkedFloor: billingMode === 'dine_in' ? linkedFloor : undefined,
      billStatus: isPending ? 'pending' : 'paid',
      roundOff: effectiveRoundOff,
      paymentMethod: isPending ? undefined : paymentMethod,
      referenceHeadId: chosenRefHead?.id,
      referenceHeadName: chosenRefHead?.name,
      referenceNote: referenceNote.trim() || undefined,
      issuedBy: user?.name || 'Playland Counter',
    });

    setCompletedTicket(ticket);
    setChildName('');
    setParentPhone('');
    setNotes('');
    setLinkedTableId('');
    setLinkedTableName('');
    setLinkedFloor('');
    setBillingMode('separate');
    setSettlementChoice('paid');
    setPaymentMethod('cash');
    setSelectedRefHeadId('');
    setReferenceNote('');
    setRoundOffAmount(0);
    setRoundOffExpanded(false);
  };

  const renderServiceCard = (service: PlaylandRide, isChair: boolean) => {
    const activeList = isChair ? chairOccupancyMap[service.id] || [] : playAreaActiveTickets;
    const queuedList = isChair ? chairQueueMap[service.id] || [] : [];
    const isOccupiedChair = isChair && activeList.length > 0;
    const primaryActive = activeList[0];
    const variants: PlaylandRideVariant[] =
      service.variants && service.variants.length > 0
        ? service.variants
        : [{ id: 'std', name: service.duration || '60 Mins', durationMinutes: 60, price: service.price }];

    const accent = service.color || BRAND.gold;
    const isOverdueChair = Boolean(
      isOccupiedChair && primaryActive && primaryActive.sessionEndsAt && nowTick >= primaryActive.sessionEndsAt
    );
    const overdueMins =
      isOverdueChair && primaryActive?.sessionEndsAt
        ? Math.max(1, Math.floor((nowTick - primaryActive.sessionEndsAt) / 60000))
        : 0;
    const isPendingChairBill = Boolean(primaryActive && getEffectiveBillStatus(primaryActive) === 'pending');

    return (
      <View
        key={service.id}
        style={[
          styles.stationCard,
          isChair && isWideChairs && { flex: 1, minWidth: 260 },
          isOccupiedChair && styles.stationCardOccupied,
          isOverdueChair && {
            borderColor: overduePulse ? '#DC2626' : '#FCA5A5',
            borderWidth: 2,
            backgroundColor: overduePulse ? '#FEF2F2' : '#FFFFFF',
          },
        ]}
      >
        <View style={[styles.stationTopAccent, { backgroundColor: isOverdueChair ? '#DC2626' : accent }]} />

        <View style={styles.stationCardHeader}>
          <View style={[styles.stationIconBox, { backgroundColor: `${accent}18`, borderColor: `${accent}40` }]}>
            <Ionicons
              name={(service.icon || (isChair ? 'sparkles-outline' : 'happy-outline')) as keyof typeof Ionicons.glyphMap}
              size={22}
              color={isOverdueChair ? '#DC2626' : accent}
            />
          </View>

          <View style={{ flex: 1 }}>
            <Text style={styles.stationTitle}>{service.name}</Text>
            <Text style={styles.stationSub}>
              {service.minAge || (isChair ? 'Luxury Massage Chair' : 'Kids & Family Play Zone')}
            </Text>
          </View>

          {/* Live Status Pill */}
          {isChair ? (
            <View
              style={[
                styles.liveStatusPill,
                isOverdueChair
                  ? { backgroundColor: '#DC2626', borderColor: '#991B1B' }
                  : isOccupiedChair
                    ? styles.livePillBusy
                    : styles.livePillFree,
              ]}
            >
              <View style={[styles.liveDot, { backgroundColor: isOverdueChair ? '#FFFFFF' : isOccupiedChair ? '#D97706' : '#059669' }]} />
              <Text style={[styles.liveStatusText, { color: isOverdueChair ? '#FFFFFF' : isOccupiedChair ? '#92400E' : '#065F46' }]}>
                {isOverdueChair
                  ? `⏰ TIME OVER (+${overdueMins}m)`
                  : isOccupiedChair
                    ? `IN USE • ${formatRemainingSession(primaryActive, nowTick)}`
                    : 'AVAILABLE'}
              </Text>
            </View>
          ) : (
            <View style={[styles.liveStatusPill, activeList.length > 0 ? styles.livePillGold : styles.livePillFree]}>
              <View style={[styles.liveDot, { backgroundColor: activeList.length > 0 ? '#D97706' : '#059669' }]} />
              <Text style={[styles.liveStatusText, { color: activeList.length > 0 ? '#92400E' : '#065F46' }]}>
                {activeList.length > 0 ? `${activeList.length} ACTIVE INSIDE` : 'OPEN & READY'}
              </Text>
            </View>
          )}
        </View>

        {/* Active chair occupant strip with Time-Over Extend, Pending Collect & Free Chair actions */}
        {isOccupiedChair && primaryActive && (
          <View
            style={[
              styles.occupantBar,
              isOverdueChair && { backgroundColor: '#FEE2E2', borderColor: '#FCA5A5', flexWrap: 'wrap', gap: 6 },
            ]}
          >
            <View style={{ flex: 1, minWidth: 130 }}>
              <Text style={[styles.occupantText, isOverdueChair && { color: '#991B1B' }]} numberOfLines={1}>
                {isOverdueChair ? `⏰ OVERDUE +${overdueMins}m • ` : ''}
                Guest: {primaryActive.childName || 'Guest'}
                {getTicketBillingMode(primaryActive) === 'dine_in' && primaryActive.linkedTableName
                  ? ` • ${primaryActive.linkedTableName}`
                  : ''}
                {isPendingChairBill ? ` (Pending Rs. ${Math.round(primaryActive.totalAmount || 0)})` : ' (Paid)'}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              {isPendingChairBill && (
                <TouchableOpacity
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 3,
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    borderRadius: 7,
                    backgroundColor: '#DC2626',
                  }}
                  onPress={() => setQuickCollectTicket(primaryActive)}
                >
                  <Ionicons name="cash-outline" size={12} color="#FFFFFF" />
                  <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#FFFFFF' }}>Collect</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 3,
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderRadius: 7,
                  backgroundColor: '#FFFBEB',
                  borderWidth: 1,
                  borderColor: '#F59E0B',
                }}
                onPress={() => extendTicketSession(primaryActive.id, 30, 150)}
              >
                <Ionicons name="time-outline" size={12} color="#B45309" />
                <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#92400E' }}>+30m</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.freeChairBtn}
                onPress={() => {
                  if (isPendingChairBill) {
                    const warnMsg = `⚠️ ${service.name} bill (Rs. ${Math.round(primaryActive.totalAmount || 0).toLocaleString()}) is still PENDING!\n\nFree chair anyway? (Pending bill will remain in Pending Bills tab to collect.)`;
                    if (Platform.OS === 'web') {
                      if (!window.confirm(warnMsg)) return;
                    }
                  }
                  completeTicketSession(primaryActive.id);
                }}
              >
                <Ionicons name="checkmark-done" size={13} color="#065F46" />
                <Text style={styles.freeChairBtnText}>Free Chair</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Waiting Queue List for Occupied Massage Chair */}
        {isChair && queuedList.length > 0 && (
          <View
            style={{
              backgroundColor: '#FFFBEB',
              borderWidth: 1,
              borderColor: '#FDE68A',
              borderRadius: 9,
              padding: 8,
              marginBottom: 8,
              gap: 5,
            }}
          >
            <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#92400E', textTransform: 'uppercase' }}>
              ⏳ Waiting Queue ({queuedList.length})
            </Text>
            {queuedList.map((qt, qIdx) => (
              <View
                key={qt.id}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  backgroundColor: '#FFFFFF',
                  borderRadius: 7,
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderWidth: 1,
                  borderColor: '#FDE68A',
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0F172A' }} numberOfLines={1}>
                    #{qIdx + 1} • {qt.childName || 'Guest'} • {qt.ticketCode}
                  </Text>
                  <Text style={{ fontSize: 10, color: '#64748B' }}>
                    {qt.sessionDurationMins || 60} Mins • {getEffectiveBillStatus(qt) === 'pending' ? 'Pending' : 'Paid'}
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => startQueuedTicketSession(qt.id)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 3,
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                    borderRadius: 6,
                    backgroundColor: isOccupiedChair ? '#D97706' : '#059669',
                  }}
                >
                  <Ionicons name="play" size={11} color="#FFFFFF" />
                  <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#FFFFFF' }}>Start Turn</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}

        {/* Duration / Pricing Buttons */}
        <View style={styles.variantsGrid}>
          {variants.map((v) => (
            <TouchableOpacity
              key={v.id}
              style={styles.variantTapBtn}
              onPress={() => addToCart(service, v, 1)}
              activeOpacity={0.78}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.variantTapName}>{v.name}</Text>
                <Text style={styles.variantTapPrice}>Rs. {Math.round(v.price || 0).toLocaleString()}</Text>
              </View>
              <View style={styles.variantPlusCircle}>
                <Ionicons name="add" size={16} color="#24050A" />
              </View>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    );
  };

  const renderLeftWorkspace = () => (
    <View style={{ gap: 14 }}>
      {/* Live 3-Station Quick Status Bar */}
      <View style={styles.statusSummaryRow}>
        <View style={styles.statusSummaryChip}>
          <Ionicons name="happy" size={15} color="#B45309" />
          <Text style={styles.statusSummaryLbl}>Play Area:</Text>
          <Text style={styles.statusSummaryVal}>{playAreaActiveTickets.length} Active</Text>
        </View>

        {chairServices.map((ch) => {
          const activeTk = (chairOccupancyMap[ch.id] || [])[0];
          const busy = Boolean(activeTk);
          const overdue = Boolean(activeTk && activeTk.sessionEndsAt && nowTick >= activeTk.sessionEndsAt);
          return (
            <View
              key={ch.id}
              style={[
                styles.statusSummaryChip,
                overdue
                  ? { backgroundColor: '#FEF2F2', borderColor: '#DC2626' }
                  : busy
                    ? { backgroundColor: '#FFFBEB', borderColor: '#FCD34D' }
                    : { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
              ]}
            >
              <View style={[styles.liveDot, { backgroundColor: overdue ? '#DC2626' : busy ? '#D97706' : '#059669' }]} />
              <Text style={styles.statusSummaryLbl}>{ch.name}:</Text>
              <Text style={[styles.statusSummaryVal, { color: overdue ? '#DC2626' : busy ? '#92400E' : '#065F46' }]}>
                {overdue
                  ? `TIME OVER (+${Math.max(1, Math.floor((nowTick - (activeTk?.sessionEndsAt || nowTick)) / 60000))}m)`
                  : busy
                    ? formatRemainingSession(activeTk, nowTick)
                    : 'Free'}
              </Text>
            </View>
          );
        })}
      </View>

      {/* Featured Play Area Card */}
      {playAreaService && renderServiceCard(playAreaService, false)}

      {/* 2 Massage Chairs Side-by-Side */}
      {chairServices.length > 0 && (
        <View style={[styles.chairsRow, !isWideChairs && { flexDirection: 'column' }]}>
          {chairServices.map((ch) => renderServiceCard(ch, true))}
        </View>
      )}

      {/* Any Extra Custom Service added by Admin */}
      {extraCustomServices.length > 0 && (
        <View style={{ gap: 10 }}>
          {extraCustomServices.map((srv) => renderServiceCard(srv, false))}
        </View>
      )}

      {/* Quick Pending Bills Dock (visible when there are pending bills) */}
      {pendingTickets.length > 0 && (
        <View style={styles.pendingDock}>
          <View style={styles.pendingDockHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <Ionicons name="time" size={17} color="#B45309" />
              <Text style={styles.pendingDockTitle}>
                Pending Bills ({pendingTickets.length}) • Rs. {Math.round(totalPendingAmount).toLocaleString()}
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                if (embeddedInAdmin && onJumpToPendingTab) onJumpToPendingTab();
                else setActiveView('pending');
              }}
            >
              <Text style={styles.pendingDockLink}>Manage All Pending →</Text>
            </TouchableOpacity>
          </View>

          <View style={{ gap: 7 }}>
            {pendingTickets.slice(0, 4).map((pt) => {
              const isDineIn = getTicketBillingMode(pt) === 'dine_in';
              return (
                <View key={pt.id} style={styles.pendingMiniRow}>
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <Text style={styles.pendingMiniCode}>{pt.ticketCode}</Text>
                      <Text style={styles.pendingMiniGuest}>{pt.childName || 'Guest'}</Text>
                      {isDineIn ? (
                        <View style={styles.miniDineInTag}>
                          <Text style={styles.miniDineInTagText}>{pt.linkedTableName || 'Dine-In'}</Text>
                        </View>
                      ) : (
                        <View style={styles.miniSeparateTag}>
                          <Text style={styles.miniSeparateTagText}>Separate</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.pendingMiniItems} numberOfLines={1}>
                      {(pt.items || []).map((i) => `${i.name} (${i.variantName}) x${i.qty}`).join(', ')}
                    </Text>
                  </View>

                  <Text style={styles.pendingMiniAmt}>Rs. {Math.round(pt.totalAmount || 0).toLocaleString()}</Text>

                  <TouchableOpacity
                    style={styles.miniCollectBtn}
                    onPress={() => setQuickCollectTicket(pt)}
                  >
                    <Ionicons name="cash-outline" size={13} color="#FFFFFF" />
                    <Text style={styles.miniCollectBtnText}>Collect</Text>
                  </TouchableOpacity>
                </View>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );

  const renderRightBillingPanel = () => (
    <View style={{ gap: 12 }}>
      {/* 1. Billing Type: Separate Playland Bill vs Dine-In Table Tag */}
      <View style={styles.rightCard}>
        <View style={styles.rightCardHead}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name="receipt-outline" size={16} color={BRAND.burgundy} />
            <Text style={styles.rightCardTitle}>Billing Type</Text>
          </View>
          <Text style={styles.rightCardHint}>Separate Ledger</Text>
        </View>

        <View style={styles.modeSwitcherRow}>
          <TouchableOpacity
            style={[styles.modeBtn, billingMode === 'separate' && styles.modeBtnActive]}
            onPress={() => handleSelectBillingMode('separate')}
          >
            <Ionicons
              name="person-outline"
              size={14}
              color={billingMode === 'separate' ? BRAND.goldLight : BRAND.textSecondary}
            />
            <Text style={[styles.modeBtnText, billingMode === 'separate' && styles.modeBtnTextActive]}>
              Separate Bill
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.modeBtn, billingMode === 'dine_in' && styles.modeBtnActiveBlue]}
            onPress={() => handleSelectBillingMode('dine_in')}
          >
            <Ionicons
              name="restaurant-outline"
              size={14}
              color={billingMode === 'dine_in' ? '#FFFFFF' : BRAND.blue}
            />
            <Text style={[styles.modeBtnText, billingMode === 'dine_in' && { color: '#FFFFFF' }]}>
              Dine-In Table Tag
            </Text>
          </TouchableOpacity>
        </View>

        {billingMode === 'dine_in' && (
          <View style={styles.dineInPickerBox}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#1E3A8A' }}>
                Select Running Dine-In Table ({occupiedTables.length})
              </Text>
              <Text style={{ fontSize: 10, fontWeight: '700', color: '#3B82F6' }}>POS untouched</Text>
            </View>

            {occupiedTables.length > 0 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
                {occupiedTables.slice(0, 14).map((tb) => {
                  const sel = linkedTableId === tb.id || linkedTableName === tb.name;
                  return (
                    <TouchableOpacity
                      key={tb.id}
                      style={[styles.tableChip, sel && styles.tableChipActive]}
                      onPress={() => {
                        setLinkedTableId(tb.id);
                        setLinkedTableName(tb.name);
                        setLinkedFloor(tb.floor || tb.zone || '');
                      }}
                    >
                      <Text style={[styles.tableChipText, sel && { color: '#FFFFFF' }]}>{tb.name}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : (
              <Text style={{ fontSize: 11, color: '#475569', marginBottom: 6 }}>
                Type Table / Cabin name below (e.g. GF-04, Cabin 2).
              </Text>
            )}

            <TextInput
              style={styles.cleanInput}
              placeholder="Or type Table / Cabin # (e.g. GF-04)..."
              placeholderTextColor="#94A3B8"
              value={linkedTableName}
              onChangeText={(txt) => {
                setLinkedTableName(txt);
                setLinkedTableId('');
              }}
            />
          </View>
        )}

        {/* Compact Guest Info */}
        <View style={{ gap: 7, marginTop: 10 }}>
          <View style={{ flexDirection: 'row', gap: 7 }}>
            <TextInput
              style={[styles.cleanInput, { flex: 1 }]}
              placeholder="Guest / Child Name (optional)"
              placeholderTextColor="#94A3B8"
              value={childName}
              onChangeText={setChildName}
            />
            <TextInput
              style={[styles.cleanInput, { flex: 1 }]}
              placeholder="Phone (optional)"
              placeholderTextColor="#94A3B8"
              keyboardType="phone-pad"
              value={parentPhone}
              onChangeText={(val) => {
                setParentPhone(val);
                setShowPhoneSuggestions(true);
              }}
            />
          </View>

          {showPhoneSuggestions && phoneSuggestions.length > 0 && (
            <View style={styles.suggestionBox}>
              {phoneSuggestions.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  style={styles.suggestionItem}
                  onPress={() => handleSelectCustomer(c)}
                >
                  <Text style={{ fontSize: 12, fontWeight: '800', color: BRAND.textPrimary }}>{c.childName}</Text>
                  <Text style={{ fontSize: 11, color: BRAND.textMuted }}>{c.parentPhone}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          <TextInput
            style={styles.cleanInput}
            placeholder="Quick note (e.g. 2 kids, relax mode)..."
            placeholderTextColor="#94A3B8"
            value={notes}
            onChangeText={setNotes}
          />
        </View>
      </View>

      {/* 2. Ticket Cart & Settlement Card */}
      <View style={styles.rightCard}>
        <View style={styles.rightCardHead}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name="ticket-outline" size={16} color={BRAND.burgundy} />
            <Text style={styles.rightCardTitle}>Ticket Cart ({cart.reduce((s, i) => s + i.qty, 0)})</Text>
          </View>
          {cart.length > 0 && (
            <TouchableOpacity
              onPress={() => {
                clearCart();
                setRoundOffAmount(0);
                setRoundOffExpanded(false);
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#DC2626' }}>Clear</Text>
            </TouchableOpacity>
          )}
        </View>

        {cart.length === 0 ? (
          <View style={styles.emptyCartBox}>
            <Ionicons name="sparkles-outline" size={26} color="#CBD5E1" />
            <Text style={styles.emptyCartTitle}>No Service Selected</Text>
            <Text style={styles.emptyCartSub}>Tap 60 Mins or 120 Mins on Play Area or Massage Chair 1 / 2</Text>
          </View>
        ) : (
          <View style={{ gap: 6, marginVertical: 4 }}>
            {cart.map((item) => (
              <View key={item.cartItemId} style={styles.cartItemRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cartItemTitle}>{item.name}</Text>
                  <Text style={styles.cartItemSub}>
                    {item.variantName} • Rs. {Math.round(item.price || 0).toLocaleString()}
                  </Text>
                </View>

                <View style={styles.stepper}>
                  <TouchableOpacity style={styles.stepBtn} onPress={() => updateQty(item.cartItemId, -1)}>
                    <Ionicons name="remove" size={13} color={BRAND.textPrimary} />
                  </TouchableOpacity>
                  <Text style={styles.stepVal}>{item.qty}</Text>
                  <TouchableOpacity style={styles.stepBtn} onPress={() => updateQty(item.cartItemId, 1)}>
                    <Ionicons name="add" size={13} color={BRAND.textPrimary} />
                  </TouchableOpacity>
                </View>

                <Text style={styles.cartItemAmt}>
                  Rs. {Math.round((item.price || 0) * (item.qty || 1)).toLocaleString()}
                </Text>

                <TouchableOpacity onPress={() => removeFromCart(item.cartItemId)}>
                  <Ionicons name="close-circle" size={18} color="#DC2626" />
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}

        <View style={styles.checkoutDivider} />

        {/* Bill Status Switch: Pay Now (Paid) vs Save Pending Bill */}
        <Text style={styles.sectionMiniLbl}>Bill Settlement</Text>
        <View style={styles.modeSwitcherRow}>
          <TouchableOpacity
            style={[styles.settleModeBtn, settlementChoice === 'paid' && styles.settleModePaidActive]}
            onPress={() => setSettlementChoice('paid')}
          >
            <Ionicons
              name="checkmark-circle"
              size={14}
              color={settlementChoice === 'paid' ? '#FFFFFF' : BRAND.emerald}
            />
            <Text style={[styles.settleModeText, settlementChoice === 'paid' && { color: '#FFFFFF' }]}>
              Pay Now (Paid)
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.settleModeBtn, settlementChoice === 'pending' && styles.settleModePendingActive]}
            onPress={() => setSettlementChoice('pending')}
          >
            <Ionicons
              name="time"
              size={14}
              color={settlementChoice === 'pending' ? '#FFFFFF' : '#B45309'}
            />
            <Text style={[styles.settleModeText, settlementChoice === 'pending' && { color: '#FFFFFF' }]}>
              Pending Bill
            </Text>
          </TouchableOpacity>
        </View>

        {settlementChoice === 'pending' ? (
          <View style={styles.pendingInfoBox}>
            <Ionicons name="information-circle" size={16} color="#B45309" />
            <Text style={styles.pendingInfoText}>
              Ticket will be saved in <Text style={{ fontWeight: '900' }}>Pending Bills (Unpaid)</Text>. You can collect Cash, Card, Online or Reference payment anytime later.
            </Text>
          </View>
        ) : (
          <View style={{ marginTop: 8 }}>
            <Text style={styles.sectionMiniLbl}>Payment Method</Text>
            <View style={styles.payRow}>
              {(['cash', 'card', 'online', 'reference'] as const).map((mode) => {
                const active = paymentMethod === mode;
                const isRef = mode === 'reference';
                return (
                  <TouchableOpacity
                    key={mode}
                    style={[
                      styles.payBtn,
                      active && styles.payBtnActive,
                      isRef && active && { backgroundColor: '#B45309', borderColor: '#B45309' },
                    ]}
                    onPress={() => handleSelectPayMode(mode)}
                  >
                    <Text
                      style={[
                        styles.payBtnText,
                        isRef && !active && { color: '#B45309' },
                        active && { color: '#FFFFFF' },
                      ]}
                    >
                      {isRef ? 'REF' : mode.toUpperCase()}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {paymentMethod === 'reference' && (
              <View style={styles.referenceBox}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#78350F' }}>Select Reference Head</Text>
                  <Text style={{ fontSize: 10, fontWeight: '800', color: '#92400E' }}>PENDING UNTIL PAID</Text>
                </View>

                {activeReferenceHeads.length === 0 ? (
                  <Text style={{ fontSize: 11.5, color: '#9A3412', fontWeight: '700' }}>
                    No active Reference Heads found. Add heads in Invoices → Reference Bills.
                  </Text>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 7 }}>
                    {activeReferenceHeads.map((head) => {
                      const sel = selectedRefHeadId === head.id;
                      return (
                        <TouchableOpacity
                          key={head.id}
                          style={[styles.refChip, sel && styles.refChipActive]}
                          onPress={() => setSelectedRefHeadId(head.id)}
                        >
                          <Text style={[styles.refChipText, sel && { color: BRAND.goldLight }]}>{head.name}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}

                <TextInput
                  style={[styles.cleanInput, { backgroundColor: '#FFFFFF', fontSize: 12 }]}
                  placeholder="Reference note (e.g. Owner guest)..."
                  placeholderTextColor="#94A3B8"
                  value={referenceNote}
                  onChangeText={setReferenceNote}
                />
              </View>
            )}
          </View>
        )}

        {/* Round Off Row (always visible!) */}
        <View style={{ gap: 5, marginTop: 10 }}>
          {effectiveRoundOff !== 0 && cartSubTotal > 0 && (
            <View style={styles.summaryLine}>
              <Text style={styles.summaryLbl}>Sub Total</Text>
              <Text style={styles.summaryVal}>Rs. {Math.round(cartSubTotal).toLocaleString()}</Text>
            </View>
          )}

          <View style={styles.summaryLine}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text style={styles.summaryLbl}>Round Off</Text>
              <TouchableOpacity
                style={[
                  styles.roundOffBtn,
                  effectiveRoundOff !== 0 && styles.roundOffBtnActive,
                  cartSubTotal <= 0 && { opacity: 0.45 },
                ]}
                disabled={cartSubTotal <= 0}
                onPress={() => {
                  if (cartSubTotal <= 0) return;
                  if (effectiveRoundOff === 0) {
                    applyRoundOffMode('smart');
                    setRoundOffExpanded(true);
                  } else {
                    setRoundOffExpanded((v) => !v);
                  }
                }}
              >
                <Ionicons
                  name="swap-vertical-outline"
                  size={11}
                  color={effectiveRoundOff !== 0 ? '#FFFFFF' : BRAND.burgundy}
                />
                <Text style={[styles.roundOffBtnText, effectiveRoundOff !== 0 && { color: '#FFFFFF' }]}>
                  {effectiveRoundOff !== 0 ? 'Adjust' : 'Round Off'}
                </Text>
              </TouchableOpacity>
              {effectiveRoundOff !== 0 && (
                <TouchableOpacity
                  style={styles.roundOffClearMini}
                  onPress={() => {
                    applyRoundOffMode('clear');
                    setRoundOffExpanded(false);
                  }}
                >
                  <Ionicons name="close" size={11} color="#DC2626" />
                </TouchableOpacity>
              )}
            </View>
            <Text
              style={[
                styles.summaryVal,
                effectiveRoundOff < 0 && { color: BRAND.emerald },
                effectiveRoundOff > 0 && { color: '#B45309' },
              ]}
            >
              {effectiveRoundOff === 0
                ? 'Rs. 0'
                : `${effectiveRoundOff < 0 ? '- ' : '+ '}Rs. ${Math.abs(effectiveRoundOff).toLocaleString()}`}
            </Text>
          </View>

          {roundOffExpanded && cartSubTotal > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
              {[
                { key: 'to10' as const, label: 'Nearest 10' },
                { key: 'down10' as const, label: 'Down 10' },
                { key: 'down50' as const, label: 'Down 50' },
                { key: 'down100' as const, label: 'Down 100' },
              ].map((opt) => (
                <TouchableOpacity
                  key={opt.key}
                  style={styles.roundOffChip}
                  onPress={() => applyRoundOffMode(opt.key)}
                >
                  <Text style={styles.roundOffChipText}>{opt.label}</Text>
                </TouchableOpacity>
              ))}
              {effectiveRoundOff !== 0 && (
                <TouchableOpacity
                  style={[styles.roundOffChip, { backgroundColor: '#FEE2E2', borderColor: '#FCA5A5' }]}
                  onPress={() => {
                    applyRoundOffMode('clear');
                    setRoundOffExpanded(false);
                  }}
                >
                  <Text style={[styles.roundOffChipText, { color: '#DC2626' }]}>Undo</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>

        <View style={styles.grandTotalRow}>
          <Text style={styles.grandTotalLabel}>TOTAL PAYABLE</Text>
          <Text style={styles.grandTotalAmt}>Rs. {Math.round(cartTotal).toLocaleString()}</Text>
        </View>

        <TouchableOpacity
          style={[
            styles.issueBtn,
            settlementChoice === 'pending' && styles.issueBtnPending,
            (cart.length === 0 ||
              (settlementChoice === 'paid' && paymentMethod === 'reference' && !selectedRefHeadId)) &&
              styles.issueBtnDisabled,
          ]}
          disabled={cart.length === 0}
          onPress={handleIssueTicket}
          activeOpacity={0.86}
        >
          <Ionicons
            name={
              settlementChoice === 'pending'
                ? 'time'
                : paymentMethod === 'reference'
                  ? 'ribbon'
                  : 'print'
            }
            size={17}
            color={settlementChoice === 'pending' ? '#FFFFFF' : '#24050A'}
          />
          <Text
            style={[
              styles.issueBtnText,
              settlementChoice === 'pending' && { color: '#FFFFFF' },
            ]}
          >
            {cart.length === 0
              ? 'Select Play Area or Massage Chair'
              : settlementChoice === 'pending'
                ? `Save Pending Ticket & Print (Rs. ${Math.round(cartTotal).toLocaleString()})`
                : paymentMethod === 'reference'
                  ? `Save Reference Ticket (Rs. ${Math.round(cartTotal).toLocaleString()})`
                  : `Issue Paid Ticket & Print (Rs. ${Math.round(cartTotal).toLocaleString()})`}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  if (systemSettings.enablePlayland === false) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
        <Ionicons name="lock-closed-outline" size={48} color="#B45309" style={{ marginBottom: 10 }} />
        <Text style={{ fontSize: 19, fontWeight: '900', color: BRAND.burgundy, textAlign: 'center', marginBottom: 5 }}>
          Play Area &amp; Massage Module Disabled
        </Text>
        <Text style={{ fontSize: 13, color: BRAND.textMuted, textAlign: 'center', maxWidth: 420 }}>
          Enable Playland Module in Admin Settings to activate Play Area &amp; Massage Chair ticketing.
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, embeddedInAdmin && styles.containerEmbedded]}>
      {/* Full-Screen Standalone Executive Control Bar (Hidden when embedded in Admin Hub!) */}
      {!embeddedInAdmin && (
        <View style={styles.standaloneBar}>
          <View style={styles.standaloneLeft}>
            {canReturnToAdminHub ? (
              <TouchableOpacity
                style={styles.backHubBtn}
                onPress={() => router.push('/admin/playland')}
                activeOpacity={0.8}
              >
                <Ionicons name="arrow-back" size={14} color={BRAND.burgundy} />
                <Text style={styles.backHubBtnText}>Admin Hub</Text>
              </TouchableOpacity>
            ) : canReturnToManagerPos ? (
              <TouchableOpacity
                style={styles.backHubBtn}
                onPress={() => router.push('/manager/pos')}
                activeOpacity={0.8}
              >
                <Ionicons name="calculator-outline" size={14} color={BRAND.burgundy} />
                <Text style={styles.backHubBtnText}>POS Terminal</Text>
              </TouchableOpacity>
            ) : null}
            <View>
              <Text style={styles.standaloneTitle}>Play Area &amp; Massage Counter</Text>
              <Text style={styles.standaloneSub}>1 Play Area • 2 Massage Chairs • Separate &amp; Dine-In Bills</Text>
            </View>
          </View>

          {/* Built-in Full-Screen Workspace Tabs */}
          <View style={styles.fullScreenTabs}>
            {(
              [
                { key: 'counter', label: 'Counter', icon: 'ticket-outline' as const, badge: 0 },
                { key: 'pending', label: 'Pending Bills', icon: 'time-outline' as const, badge: pendingTickets.length },
                { key: 'paid', label: 'Paid Bills', icon: 'checkmark-done-outline' as const, badge: paidTicketsToday.length },
                { key: 'families', label: 'Families', icon: 'people-outline' as const, badge: customers.length },
              ] as const
            ).map((tab) => {
              const active = activeView === tab.key;
              return (
                <TouchableOpacity
                  key={tab.key}
                  style={[styles.fsTabBtn, active && styles.fsTabBtnActive]}
                  onPress={() => setActiveView(tab.key)}
                >
                  <Ionicons
                    name={tab.icon}
                    size={14}
                    color={active ? BRAND.goldLight : BRAND.textSecondary}
                  />
                  <Text style={[styles.fsTabText, active && styles.fsTabTextActive]}>{tab.label}</Text>
                  {tab.badge > 0 && (
                    <View
                      style={[
                        styles.fsTabBadge,
                        tab.key === 'pending' && { backgroundColor: '#F59E0B' },
                        tab.key === 'paid' && { backgroundColor: '#10B981' },
                      ]}
                    >
                      <Text style={styles.fsTabBadgeText}>{tab.badge}</Text>
                    </View>
                  )}
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={styles.standaloneRight}>
            <View style={styles.todayPill}>
              <Ionicons name="cash-outline" size={14} color="#047857" />
              <Text style={styles.todayPillText}>
                Paid Today: <Text style={{ fontWeight: '900', color: '#065F46' }}>Rs. {Math.round(todayPaidRevenue).toLocaleString()}</Text>
              </Text>
            </View>

            <TouchableOpacity style={styles.syncMiniBtn} onPress={handleManualSync}>
              <Ionicons name={isSyncing ? 'sync' : 'cloud-done-outline'} size={14} color="#92400E" />
              <Text style={styles.syncMiniText}>{isSyncing ? 'Syncing' : 'Sync'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Full-Screen Sub-Views (Pending / Paid / Families) */}
      {!embeddedInAdmin && activeView === 'pending' && (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.subViewContent}>
          <PlaylandBillsPanel
            mode="pending"
            canMarkRefPaid={canReturnToAdminHub}
            onSwitchToCounter={() => setActiveView('counter')}
          />
        </ScrollView>
      )}

      {!embeddedInAdmin && activeView === 'paid' && (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.subViewContent}>
          <PlaylandBillsPanel
            mode="paid"
            canMarkRefPaid={canReturnToAdminHub}
            onSwitchToCounter={() => setActiveView('counter')}
          />
        </ScrollView>
      )}

      {!embeddedInAdmin && activeView === 'families' && (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.subViewContent}>
          <View style={styles.familiesCard}>
            <Text style={{ fontSize: 16, fontWeight: '900', color: BRAND.textPrimary, marginBottom: 10 }}>
              Returning Guests &amp; Families ({customers.length})
            </Text>
            {customers.length === 0 ? (
              <Text style={{ fontSize: 13, color: BRAND.textMuted }}>
                Guests with a phone number are automatically saved here for quick repeat ticketing.
              </Text>
            ) : (
              <View style={{ gap: 8 }}>
                {customers.map((c) => (
                  <TouchableOpacity
                    key={c.id}
                    style={styles.familyRow}
                    onPress={() => {
                      handleSelectCustomer(c);
                      setActiveView('counter');
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 13.5, fontWeight: '800', color: BRAND.textPrimary }}>
                        {c.childName}
                      </Text>
                      <Text style={{ fontSize: 12, color: BRAND.textMuted }}>
                        {c.parentPhone} • Last visit: {new Date(c.lastVisited).toLocaleDateString('en-PK')}
                      </Text>
                    </View>
                    <View style={styles.visitsPill}>
                      <Text style={styles.visitsPillText}>{c.totalVisits} Visits • Select →</Text>
                    </View>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>
        </ScrollView>
      )}

      {/* Main Counter View (always shown when embeddedInAdmin, or when activeView === 'counter') */}
      {(embeddedInAdmin || activeView === 'counter') && (
        <>
          {isDesktop ? (
            <View style={[styles.splitDesktop, embeddedInAdmin && styles.splitDesktopEmbedded]}>
              <View style={styles.leftColWrap}>
                {embeddedInAdmin ? (
                  <View>{renderLeftWorkspace()}</View>
                ) : (
                  <ScrollView
                    style={{ flex: 1 }}
                    contentContainerStyle={styles.colScrollContent}
                    showsVerticalScrollIndicator
                  >
                    {renderLeftWorkspace()}
                  </ScrollView>
                )}
              </View>

              <View style={styles.rightColWrap}>
                {embeddedInAdmin ? (
                  <View>{renderRightBillingPanel()}</View>
                ) : (
                  <ScrollView
                    style={{ flex: 1 }}
                    contentContainerStyle={styles.colScrollContent}
                    showsVerticalScrollIndicator
                  >
                    {renderRightBillingPanel()}
                  </ScrollView>
                )}
              </View>
            </View>
          ) : embeddedInAdmin ? (
            <View style={{ gap: 14 }}>
              {renderLeftWorkspace()}
              {renderRightBillingPanel()}
            </View>
          ) : (
            <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.subViewContent}>
              {renderLeftWorkspace()}
              <View style={{ marginTop: 14 }}>{renderRightBillingPanel()}</View>
            </ScrollView>
          )}
        </>
      )}

      {/* Modals */}
      <PlaylandReceiptModal
        ticket={completedTicket}
        onClose={() => setCompletedTicket(null)}
      />

      <PlaylandCollectPaymentModal
        ticket={quickCollectTicket}
        onClose={() => setQuickCollectTicket(null)}
        onCollected={(paidTk) => setCompletedTicket(paidTk)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: BRAND.bg,
  },
  containerEmbedded: {
    flex: undefined,
    backgroundColor: 'transparent',
  },
  standaloneBar: {
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: BRAND.border,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
  },
  standaloneLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  backHubBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: BRAND.burgundyLight,
    borderWidth: 1,
    borderColor: '#F3D1D8',
    paddingHorizontal: 10,
    paddingVertical: 6.5,
    borderRadius: 9,
  },
  backHubBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  standaloneTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  standaloneSub: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  fullScreenTabs: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  fsTabBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: BRAND.border,
  },
  fsTabBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  fsTabText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.textSecondary,
  },
  fsTabTextActive: {
    color: BRAND.goldLight,
  },
  fsTabBadge: {
    backgroundColor: BRAND.burgundy,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 1,
    minWidth: 18,
    alignItems: 'center',
  },
  fsTabBadgeText: {
    fontSize: 10,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  standaloneRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  todayPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
  },
  todayPillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#047857',
  },
  syncMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
  },
  syncMiniText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400E',
  },
  subViewContent: {
    padding: 16,
    paddingBottom: 32,
  },
  splitDesktop: {
    flex: 1,
    flexDirection: 'row',
  },
  splitDesktopEmbedded: {
    flex: undefined,
    gap: 14,
    alignItems: 'flex-start',
  },
  leftColWrap: {
    flex: 1.45,
  },
  rightColWrap: {
    flex: 1,
    maxWidth: 460,
    minWidth: 340,
  },
  colScrollContent: {
    padding: 16,
    paddingBottom: 28,
  },
  // Station Status Bar
  statusSummaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  statusSummaryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  statusSummaryLbl: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  statusSummaryVal: {
    fontSize: 12,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  // Station Cards
  chairsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  stationCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BRAND.border,
    padding: 15,
    overflow: 'hidden',
    gap: 12,
  },
  stationCardOccupied: {
    borderColor: '#F59E0B',
  },
  stationTopAccent: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 4,
  },
  stationCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    marginTop: 2,
  },
  stationIconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stationTitle: {
    fontSize: 16.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  stationSub: {
    fontSize: 12,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  liveStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4.5,
    borderRadius: 999,
    borderWidth: 1,
  },
  livePillFree: {
    backgroundColor: '#ECFDF5',
    borderColor: '#6EE7B7',
  },
  livePillBusy: {
    backgroundColor: '#FEF3C7',
    borderColor: '#F59E0B',
  },
  livePillGold: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FCD34D',
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  liveStatusText: {
    fontSize: 10.5,
    fontWeight: '900',
  },
  occupantBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  occupantText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400E',
  },
  freeChairBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#D1FAE5',
    borderWidth: 1,
    borderColor: '#34D399',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
  },
  freeChairBtnText: {
    fontSize: 11,
    fontWeight: '900',
    color: '#065F46',
  },
  variantsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 9,
  },
  variantTapBtn: {
    flex: 1,
    minWidth: 155,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 11,
  },
  variantTapName: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.textSecondary,
  },
  variantTapPrice: {
    fontSize: 16,
    fontWeight: '900',
    color: BRAND.burgundy,
    marginTop: 2,
  },
  variantPlusCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: BRAND.gold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Quick Pending Dock
  pendingDock: {
    backgroundColor: '#FFFBEB',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#FCD34D',
    padding: 13,
    gap: 9,
  },
  pendingDockHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  pendingDockTitle: {
    fontSize: 13,
    fontWeight: '900',
    color: '#92400E',
  },
  pendingDockLink: {
    fontSize: 12,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  pendingMiniRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  pendingMiniCode: {
    fontSize: 11.5,
    fontWeight: '900',
    color: '#92400E',
  },
  pendingMiniGuest: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  pendingMiniItems: {
    fontSize: 11,
    color: BRAND.textMuted,
    marginTop: 2,
  },
  pendingMiniAmt: {
    fontSize: 13.5,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  miniDineInTag: {
    backgroundColor: '#EFF6FF',
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  miniDineInTagText: {
    fontSize: 10,
    fontWeight: '900',
    color: '#1D4ED8',
  },
  miniSeparateTag: {
    backgroundColor: '#F1F5F9',
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  miniSeparateTagText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#475569',
  },
  miniCollectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: BRAND.emerald,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
  },
  miniCollectBtnText: {
    fontSize: 11.5,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  // Right Panel Cards
  rightCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 15,
    borderWidth: 1,
    borderColor: BRAND.border,
    padding: 14,
  },
  rightCardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  rightCardTitle: {
    fontSize: 14,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  rightCardHint: {
    fontSize: 11,
    fontWeight: '700',
    color: BRAND.textMuted,
  },
  modeSwitcherRow: {
    flexDirection: 'row',
    gap: 7,
  },
  modeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
  },
  modeBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  modeBtnActiveBlue: {
    backgroundColor: BRAND.blue,
    borderColor: BRAND.blue,
  },
  modeBtnText: {
    fontSize: 12,
    fontWeight: '900',
    color: BRAND.textSecondary,
  },
  modeBtnTextActive: {
    color: BRAND.goldLight,
  },
  dineInPickerBox: {
    marginTop: 9,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: 10,
    padding: 10,
  },
  tableChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#93C5FD',
  },
  tableChipActive: {
    backgroundColor: BRAND.blue,
    borderColor: BRAND.blue,
  },
  tableChipText: {
    fontSize: 11.5,
    fontWeight: '900',
    color: '#1E40AF',
  },
  cleanInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 7.5,
    fontSize: 12.5,
    color: BRAND.textPrimary,
  },
  suggestionBox: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    overflow: 'hidden',
  },
  suggestionItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  emptyCartBox: {
    alignItems: 'center',
    paddingVertical: 18,
    gap: 4,
  },
  emptyCartTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.textSecondary,
  },
  emptyCartSub: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    textAlign: 'center',
  },
  cartItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  cartItemTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  cartItemSub: {
    fontSize: 11,
    color: BRAND.textMuted,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  stepBtn: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepVal: {
    fontSize: 12,
    fontWeight: '900',
    color: BRAND.textPrimary,
    minWidth: 16,
    textAlign: 'center',
  },
  cartItemAmt: {
    fontSize: 12.5,
    fontWeight: '900',
    color: BRAND.burgundy,
    minWidth: 58,
    textAlign: 'right',
  },
  checkoutDivider: {
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    marginVertical: 10,
  },
  sectionMiniLbl: {
    fontSize: 11.5,
    fontWeight: '800',
    color: BRAND.textSecondary,
    marginBottom: 6,
  },
  settleModeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8.5,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
  },
  settleModePaidActive: {
    backgroundColor: BRAND.emerald,
    borderColor: BRAND.emerald,
  },
  settleModePendingActive: {
    backgroundColor: '#D97706',
    borderColor: '#D97706',
  },
  settleModeText: {
    fontSize: 12,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  pendingInfoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 10,
    padding: 9,
    marginTop: 8,
  },
  pendingInfoText: {
    flex: 1,
    fontSize: 11.5,
    color: '#92400E',
    lineHeight: 16,
  },
  payRow: {
    flexDirection: 'row',
    gap: 6,
  },
  payBtn: {
    flex: 1,
    paddingVertical: 8.5,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
  },
  payBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  payBtnText: {
    fontSize: 11.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  referenceBox: {
    marginTop: 8,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 10,
    padding: 9,
  },
  refChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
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
    fontSize: 11.5,
    fontWeight: '800',
    color: '#92400E',
  },
  summaryLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  summaryLbl: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  summaryVal: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  roundOffBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: 7,
    backgroundColor: BRAND.burgundyLight,
    borderWidth: 1,
    borderColor: '#E9C5CC',
  },
  roundOffBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  roundOffBtnText: {
    fontSize: 11,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  roundOffClearMini: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundOffChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  roundOffChipText: {
    fontSize: 11,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  grandTotalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  grandTotalLabel: {
    fontSize: 13,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  grandTotalAmt: {
    fontSize: 21,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  issueBtn: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: BRAND.gold,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 11,
  },
  issueBtnPending: {
    backgroundColor: '#D97706',
  },
  issueBtnDisabled: {
    opacity: 0.45,
  },
  issueBtnText: {
    fontSize: 13.5,
    fontWeight: '900',
    color: '#24050A',
  },
  // Families view
  familiesCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 15,
    borderWidth: 1,
    borderColor: BRAND.border,
    padding: 16,
  },
  familyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 11,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  visitsPill: {
    backgroundColor: BRAND.burgundyLight,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  visitsPillText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
});
