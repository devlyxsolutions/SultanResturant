import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import SultanLogo from '../../components/SultanLogo';
import PlaylandCounterView, { printPlaylandTicketSlip } from '../../components/PlaylandCounterView';
import { SULTAN_LOGO_BASE64 } from '../../constants/logoBase64';
import { useAuthStore } from '../../store/authStore';
import {
  PlaylandRide,
  PlaylandRideVariant,
  PlaylandTicket,
  RideCategory,
  usePlaylandStore,
} from '../../store/playlandStore';
import { useSettingsStore } from '../../store/settingsStore';

const BRAND = {
  bg: '#F8FAFC',
  cardBg: '#FFFFFF',
  cardBorder: '#E2E8F0',
  burgundy: '#52141C',
  burgundyDark: '#24050A',
  burgundyLight: '#FDF2F4',
  gold: '#D4AF37',
  goldLight: '#F3D179',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#64748B',
  emerald: '#10B981',
  emeraldLight: '#ECFDF5',
  emeraldDark: '#047857',
  amber: '#D97706',
  amberLight: '#FFFBEB',
  rose: '#DC2626',
  roseLight: '#FEF2F2',
};

const CATEGORIES: { label: string; value: RideCategory; icon: keyof typeof Ionicons.glyphMap }[] = [
  { label: 'Jhoolay & Rides', value: 'jhoola', icon: 'color-palette-outline' },
  { label: 'Soft Play Zone', value: 'softplay', icon: 'happy-outline' },
  { label: '9D VR Gaming', value: 'vr', icon: 'glasses-outline' },
  { label: 'Arcade Zone', value: 'arcade', icon: 'game-controller-outline' },
  { label: 'Super Passes', value: 'pass', icon: 'ribbon-outline' },
  { label: 'Special Service', value: 'service', icon: 'sparkles-outline' },
];

const AVAILABLE_ICONS: (keyof typeof Ionicons.glyphMap)[] = [
  'color-palette-outline',
  'rocket-outline',
  'car-sport-outline',
  'train-outline',
  'planet-outline',
  'happy-outline',
  'glasses-outline',
  'game-controller-outline',
  'ribbon-outline',
  'gift-outline',
  'sparkles-outline',
  'bicycle-outline',
  'boat-outline',
  'trophy-outline',
];

const THEME_COLORS = ['#D4AF37', '#E11D48', '#2563EB', '#059669', '#D97706', '#EA580C', '#7C3AED', '#0D9488'];

export default function AdminPlaylandManagement() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isMobile = width < 768;

  const user = useAuthStore((state) => state.user);
  const systemSettings = useSettingsStore((state) => state.settings);
  const defaultSessionMins = systemSettings.playlandDefaultSessionMins || 60;
  const rides = usePlaylandStore((state) => state.rides) || [];
  const tickets = usePlaylandStore((state) => state.tickets) || [];
  const toggleRideStatus = usePlaylandStore((state) => state.toggleRideStatus);
  const addNewRide = usePlaylandStore((state) => state.addNewRide);
  const updateRide = usePlaylandStore((state) => state.updateRide);
  const deleteRide = usePlaylandStore((state) => state.deleteRide);
  const refundTicket = usePlaylandStore((state) => state.refundTicket);
  const redeemTicket = usePlaylandStore((state) => state.redeemTicket);
  const markPlaylandReferencePaid = usePlaylandStore((state) => state.markPlaylandReferencePaid);
  const syncFromServer = usePlaylandStore((state) => state.syncFromServer);

  const [activeTab, setActiveTab] = useState<'counter' | 'invoices' | 'rides' | 'verify'>('counter');
  const [isSyncing, setIsSyncing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<'today' | 'week' | 'all'>('today');
  const [categoryFilter, setCategoryFilter] = useState<RideCategory | 'all'>('all');
  const [markPaidTicket, setMarkPaidTicket] = useState<PlaylandTicket | null>(null);
  const [markPaidMethod, setMarkPaidMethod] = useState<'cash' | 'card' | 'online' | 'adjustment'>('cash');
  const [markPaidNote, setMarkPaidNote] = useState('');

  // Verify / Punch Ticket Tab State
  const [verifyCodeInput, setVerifyCodeInput] = useState('');
  const [verifyFeedback, setVerifyFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // Modal States
  const [isRideModalOpen, setIsRideModalOpen] = useState(false);
  const [editingRideId, setEditingRideId] = useState<string | null>(null);
  const [selectedTicketForModal, setSelectedTicketForModal] = useState<PlaylandTicket | null>(null);

  // Form State for Adding / Editing Ride
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState<RideCategory>('jhoola');
  const [formIcon, setFormIcon] = useState<string>('color-palette-outline');
  const [formMinAge, setFormMinAge] = useState('3+ yrs');
  const [formColor, setFormColor] = useState('#D4AF37');
  const [formVariants, setFormVariants] = useState<
    { id: string; name: string; durationMinutes?: number; price: number }[]
  >([
    { id: 'v1', name: `${defaultSessionMins} Mins`, durationMinutes: defaultSessionMins, price: 300 },
  ]);

  // Isolated background sync with /api/playland/state while viewing Playland Hub
  useEffect(() => {
    syncFromServer().catch(() => { });
    const timer = setInterval(() => {
      syncFromServer().catch(() => { });
    }, 25000);
    return () => clearInterval(timer);
  }, [syncFromServer]);

  const handleManualSync = async () => {
    setIsSyncing(true);
    await syncFromServer();
    setTimeout(() => setIsSyncing(false), 350);
  };

  // Summary Metrics
  const metrics = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayTimestamp = today.getTime();

    const todayInvoices = tickets.filter((t) => t && t.issuedAt >= todayTimestamp);
    const validToday = todayInvoices.filter((t) => t.status !== 'refunded');
    const todaySales = validToday.reduce((sum, t) => sum + Number(t.totalAmount || 0), 0);
    const todayCash = validToday.filter((t) => t.paymentMethod === 'cash').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const todayCard = validToday.filter((t) => t.paymentMethod === 'card').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const todayOnline = validToday.filter((t) => t.paymentMethod === 'online').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const todayReference = validToday.filter((t) => t.paymentMethod === 'reference').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const totalSales = tickets.reduce((sum, t) => sum + (t && t.status !== 'refunded' ? Number(t.totalAmount || 0) : 0), 0);
    const activeRidesCount = rides.filter((r) => r && r.isActive).length;
    const activeTodayCount = todayInvoices.filter((t) => t.status === 'active').length;
    const usedTodayCount = todayInvoices.filter((t) => t.status === 'used').length;

    return {
      todaySales,
      todayCash,
      todayCard,
      todayOnline,
      todayReference,
      totalSales,
      todayTicketsCount: todayInvoices.length,
      activeTodayCount,
      usedTodayCount,
      totalTicketsCount: tickets.length,
      activeRidesCount,
      totalRidesCount: rides.length,
    };
  }, [tickets, rides]);

  // Filtered Invoices
  const filteredTickets = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStart = today.getTime();
    const weekStart = todayStart - 7 * 24 * 60 * 60 * 1000;

    return tickets.filter((t) => {
      if (!t) return false;
      if (dateFilter === 'today' && t.issuedAt < todayStart) return false;
      if (dateFilter === 'week' && t.issuedAt < weekStart) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchCode = (t.ticketCode || '').toLowerCase().includes(q);
        const matchName = (t.childName || '').toLowerCase().includes(q);
        const matchPhone = (t.parentPhone || '').toLowerCase().includes(q);
        const matchIssuer = (t.issuedBy || '').toLowerCase().includes(q);
        if (!matchCode && !matchName && !matchPhone && !matchIssuer) return false;
      }
      return true;
    });
  }, [tickets, dateFilter, searchQuery]);

  // Filtered Rides
  const filteredRides = useMemo(() => {
    return rides.filter((r) => {
      if (!r) return false;
      if (categoryFilter !== 'all' && r.category !== categoryFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        return r.name.toLowerCase().includes(q) || r.category.toLowerCase().includes(q);
      }
      return true;
    });
  }, [rides, categoryFilter, searchQuery]);

  const handleOpenAddRide = () => {
    setEditingRideId(null);
    setFormName('');
    setFormCategory('jhoola');
    setFormIcon('color-palette-outline');
    setFormMinAge('3+ yrs');
    setFormColor('#D4AF37');
    setFormVariants([
      { id: `v-${Date.now()}-1`, name: `${defaultSessionMins} Mins`, durationMinutes: defaultSessionMins, price: 300 },
      { id: `v-${Date.now()}-2`, name: `${defaultSessionMins * 2} Mins`, durationMinutes: defaultSessionMins * 2, price: 500 },
    ]);
    setIsRideModalOpen(true);
  };

  const handleOpenEditRide = (ride: PlaylandRide) => {
    setEditingRideId(ride.id);
    setFormName(ride.name);
    setFormCategory(ride.category);
    setFormIcon(ride.icon || 'color-palette-outline');
    setFormMinAge(ride.minAge || '3+ yrs');
    setFormColor(ride.color || '#D4AF37');
    setFormVariants(
      ride.variants && ride.variants.length > 0
        ? ride.variants.map((v) => ({ ...v }))
        : [{ id: `v-${ride.id}-1`, name: ride.duration || 'Standard', price: ride.price || 200 }]
    );
    setIsRideModalOpen(true);
  };

  const handleAddVariantRow = () => {
    const newNum = formVariants.length + 1;
    setFormVariants([
      ...formVariants,
      {
        id: `v-custom-${Date.now()}-${newNum}`,
        name: `${newNum * 5} Mins`,
        durationMinutes: newNum * 5,
        price: 250,
      },
    ]);
  };

  const handleUpdateVariantRow = (index: number, key: 'name' | 'price' | 'durationMinutes', val: any) => {
    const updated = [...formVariants];
    updated[index] = { ...updated[index], [key]: val };
    setFormVariants(updated);
  };

  const handleRemoveVariantRow = (index: number) => {
    if (formVariants.length <= 1) {
      if (Platform.OS === 'web') window.alert('At least one pricing variant is required.');
      else Alert.alert('Required', 'At least one pricing variant is required.');
      return;
    }
    setFormVariants(formVariants.filter((_, i) => i !== index));
  };

  const handleSaveRide = () => {
    if (!formName.trim()) {
      if (Platform.OS === 'web') window.alert('Please enter a ride or attraction name.');
      else Alert.alert('Required', 'Please enter a ride or attraction name.');
      return;
    }
    if (formVariants.length === 0) {
      if (Platform.OS === 'web') window.alert('Please specify at least one pricing variant.');
      else Alert.alert('Required', 'Please specify at least one pricing variant.');
      return;
    }

    const cleanVariants: PlaylandRideVariant[] = formVariants.map((v, i) => ({
      id: v.id || `v-${Date.now()}-${i}`,
      name: v.name.trim() || `Option ${i + 1}`,
      durationMinutes: v.durationMinutes ? Number(v.durationMinutes) : undefined,
      price: Math.max(0, Number(v.price) || 0),
    }));

    const basePrice = cleanVariants[0]?.price || 200;

    if (editingRideId) {
      updateRide(editingRideId, {
        name: formName.trim(),
        category: formCategory,
        icon: formIcon,
        minAge: formMinAge.trim() || 'All Ages',
        color: formColor,
        price: basePrice,
        variants: cleanVariants,
        duration: cleanVariants[0]?.name || 'Standard',
      });
    } else {
      addNewRide({
        name: formName.trim(),
        category: formCategory,
        icon: formIcon,
        minAge: formMinAge.trim() || 'All Ages',
        color: formColor,
        price: basePrice,
        variants: cleanVariants,
        duration: cleanVariants[0]?.name || 'Standard',
        isActive: true,
      });
    }

    setIsRideModalOpen(false);
  };

  const handleDeleteRideConfirm = (rideId: string, rideName: string) => {
    const msg = `Delete "${rideName}" from Playland attractions?`;
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) deleteRide(rideId);
    } else {
      Alert.alert('Delete Attraction', msg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => deleteRide(rideId) },
      ]);
    }
  };

  const handleRefundConfirm = (ticket: PlaylandTicket) => {
    const msg = `Refund Playland ticket ${ticket.ticketCode} (Rs. ${Math.round(ticket.totalAmount || 0).toLocaleString()})?`;
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) refundTicket(ticket.id);
    } else {
      Alert.alert('Confirm Refund', msg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Refund Ticket', style: 'destructive', onPress: () => refundTicket(ticket.id) },
      ]);
    }
  };

  const handleVerifyAndPunch = () => {
    if (!verifyCodeInput.trim()) return;
    const res = redeemTicket(verifyCodeInput.trim());
    setVerifyFeedback({ ok: res.success, msg: res.message });
    if (res.success) setVerifyCodeInput('');
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, isMobile && styles.contentMobile]}
      showsVerticalScrollIndicator={false}
    >
      {/* ================= 1. EXECUTIVE HEADER CARD (MATCHING SULTAN ADMIN) ================= */}
      <View style={styles.execHeaderCard}>
        <View style={styles.execHeaderLeft}>
          <View style={styles.logoBadgeWrap}>
            <SultanLogo size="sm" width={36} height={36} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.pageHeading}>Playland & Wonder Land Hub</Text>
            <Text style={styles.pageSubheading}>
              Rides catalog, multi-duration pricing, wristband verification & ticket sales
            </Text>
          </View>
        </View>

        <View style={styles.execHeaderRight}>
          <TouchableOpacity style={styles.syncPillBtn} onPress={handleManualSync} activeOpacity={0.8}>
            <Ionicons name={isSyncing ? 'sync' : 'cloud-done-outline'} size={15} color="#92400E" />
            <Text style={styles.syncPillText}>{isSyncing ? 'Syncing...' : 'Live Sync'}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.openPosBtn}
            onPress={() => setActiveTab('counter')}
            activeOpacity={0.85}
          >
            <Ionicons name="ticket-outline" size={16} color="#24050A" />
            <Text style={styles.openPosBtnText}>Ticketing Counter</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.syncPillBtn}
            onPress={() => router.push('/playland')}
            activeOpacity={0.8}
          >
            <Ionicons name="open-outline" size={15} color="#92400E" />
            <Text style={styles.syncPillText}>Full-Screen Counter</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* ================= 2. ROYAL JEWEL KPI CARDS (MATCHING EXECUTIVE DASHBOARD) ================= */}
      <View style={styles.kpiGrid}>
        {/* Card 1: Today's Playland Revenue */}
        <View style={[styles.jewelCard, styles.jewelBurgundy]}>
          <View style={styles.jewelTopRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={styles.jewelLabel}>TODAY&apos;S PLAYLAND SALES</Text>
              <View style={styles.jewelPill}>
                <Text style={styles.jewelPillText}>LIVE</Text>
              </View>
            </View>
            <View style={styles.jewelIconWrap}>
              <Ionicons name="cash-outline" size={18} color={BRAND.goldLight} />
            </View>
          </View>

          <Text style={styles.jewelBigVal}>Rs. {Math.round(metrics.todaySales).toLocaleString()}</Text>

          <View style={styles.frostedRow}>
            <View style={styles.frostedChip}>
              <Ionicons name="cash-outline" size={11} color="#F3D179" />
              <Text style={styles.frostedText}>Cash: Rs. {Math.round(metrics.todayCash).toLocaleString()}</Text>
            </View>
            <View style={styles.frostedChip}>
              <Ionicons name="card-outline" size={11} color="#93C5FD" />
              <Text style={styles.frostedText}>Card: Rs. {Math.round(metrics.todayCard).toLocaleString()}</Text>
            </View>
            {metrics.todayOnline > 0 && (
              <View style={styles.frostedChip}>
                <Ionicons name="phone-portrait-outline" size={11} color="#6EE7B7" />
                <Text style={styles.frostedText}>Online: Rs. {Math.round(metrics.todayOnline).toLocaleString()}</Text>
              </View>
            )}
            {metrics.todayReference > 0 && (
              <View style={styles.frostedChip}>
                <Ionicons name="ribbon-outline" size={11} color="#FDE68A" />
                <Text style={styles.frostedText}>Ref: Rs. {Math.round(metrics.todayReference).toLocaleString()}</Text>
              </View>
            )}
          </View>

          <Text style={styles.jewelFooterText}>
            All-time revenue: Rs. {Math.round(metrics.totalSales).toLocaleString()}
          </Text>
        </View>

        {/* Card 2: Tickets Issued Today */}
        <View style={[styles.jewelCard, styles.jewelAmber]}>
          <View style={styles.jewelTopRow}>
            <Text style={styles.jewelLabel}>TICKETS ISSUED TODAY</Text>
            <View style={styles.jewelIconWrap}>
              <Ionicons name="receipt-outline" size={18} color="#FDE68A" />
            </View>
          </View>

          <Text style={styles.jewelBigVal}>
            {metrics.todayTicketsCount} <Text style={styles.jewelBigUnit}>Tickets</Text>
          </Text>

          <View style={styles.frostedRow}>
            <View style={styles.frostedChip}>
              <Ionicons name="checkmark-circle-outline" size={11} color="#6EE7B7" />
              <Text style={styles.frostedText}>Active: {metrics.activeTodayCount}</Text>
            </View>
            <View style={styles.frostedChip}>
              <Ionicons name="ribbon-outline" size={11} color="#FDE68A" />
              <Text style={styles.frostedText}>Redeemed: {metrics.usedTodayCount}</Text>
            </View>
          </View>

          <Text style={styles.jewelFooterText}>
            Total saved tickets: {metrics.totalTicketsCount}
          </Text>
        </View>

        {/* Card 3: Active Rides & Attractions */}
        <View style={[styles.jewelCard, styles.jewelEmerald]}>
          <View style={styles.jewelTopRow}>
            <Text style={styles.jewelLabel}>ACTIVE RIDES & JHOOLEY</Text>
            <View style={styles.jewelIconWrap}>
              <Ionicons name="happy-outline" size={18} color="#6EE7B7" />
            </View>
          </View>

          <Text style={styles.jewelBigVal}>
            {metrics.activeRidesCount}{' '}
            <Text style={styles.jewelBigUnit}>/ {metrics.totalRidesCount} Active</Text>
          </Text>

          <View style={styles.frostedRow}>
            <View style={styles.frostedChip}>
              <Ionicons name="time-outline" size={11} color="#A7F3D0" />
              <Text style={styles.frostedText}>Default Session: {defaultSessionMins} mins</Text>
            </View>
          </View>

          <TouchableOpacity
            onPress={() => {
              setActiveTab('rides');
              handleOpenAddRide();
            }}
          >
            <Text style={styles.jewelFooterLink}>+ Add New Ride / Attraction →</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* ================= 3. ROYAL PILL TAB SWITCHER ================= */}
      <View style={styles.tabPillsRow}>
        {(
          [
            { key: 'counter', label: 'Ticketing Counter (POS)', icon: 'ticket-outline' as const },
            { key: 'invoices', label: `Ticket Invoices (${tickets.length})`, icon: 'receipt-outline' as const },
            { key: 'rides', label: `Rides & Pricing (${rides.length})`, icon: 'color-palette-outline' as const },
            { key: 'verify', label: 'Verify / Punch Ticket', icon: 'qr-code-outline' as const },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              style={[styles.tabPill, active && styles.tabPillActive]}
              onPress={() => setActiveTab(tab.key)}
              activeOpacity={0.85}
            >
              <Ionicons
                name={tab.icon}
                size={15}
                color={active ? BRAND.goldLight : BRAND.textSecondary}
              />
              <Text style={[styles.tabPillText, active && styles.tabPillTextActive]}>
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* ================= TAB 0: EMBEDDED TICKETING COUNTER (KEEPS ADMIN SIDEBAR!) ================= */}
      {activeTab === 'counter' && (
        <PlaylandCounterView embeddedInAdmin={true} />
      )}

      {/* ================= TAB 1: TICKET INVOICES & SALES HISTORY ================= */}
      {activeTab === 'invoices' && (
        <View style={styles.sectionContainer}>
          <View style={styles.filterBar}>
            <View style={styles.searchBox}>
              <Ionicons name="search-outline" size={17} color={BRAND.textMuted} />
              <TextInput
                style={styles.searchInput}
                placeholder="Search by ticket #, child name, parent phone, or cashier..."
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholderTextColor="#94A3B8"
              />
              {searchQuery.length > 0 && (
                <TouchableOpacity onPress={() => setSearchQuery('')}>
                  <Ionicons name="close-circle" size={16} color="#94A3B8" />
                </TouchableOpacity>
              )}
            </View>

            <View style={styles.dateFilterGroup}>
              {(
                [
                  { key: 'today', label: 'Today' },
                  { key: 'week', label: 'This Week' },
                  { key: 'all', label: 'All Time' },
                ] as const
              ).map((df) => {
                const active = dateFilter === df.key;
                return (
                  <TouchableOpacity
                    key={df.key}
                    style={[styles.dateFilterBtn, active && styles.dateFilterBtnActive]}
                    onPress={() => setDateFilter(df.key)}
                  >
                    <Text style={[styles.dateFilterText, active && styles.dateFilterTextActive]}>
                      {df.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {filteredTickets.length === 0 ? (
            <View style={styles.emptyState}>
              <View style={styles.emptyIconWrap}>
                <Ionicons name="ticket-outline" size={34} color={BRAND.burgundy} />
              </View>
              <Text style={styles.emptyTitle}>No Playland Tickets Found</Text>
              <Text style={styles.emptySubtitle}>
                {searchQuery
                  ? 'No tickets match your search. Try a different ticket code or name.'
                  : 'Tickets issued from the Playland Ticketing Counter will appear here automatically.'}
              </Text>
              <TouchableOpacity
                style={[styles.openPosBtn, { marginTop: 14 }]}
                onPress={() => setActiveTab('counter')}
              >
                <Ionicons name="ticket-outline" size={15} color="#24050A" />
                <Text style={styles.openPosBtnText}>Issue First Ticket</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.invoicesList}>
              {filteredTickets.map((ticket) => {
                const dateStr = new Date(ticket.issuedAt).toLocaleString('en-PK', {
                  day: '2-digit',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                });
                const isRefunded = ticket.status === 'refunded';
                const isRefTicket = ticket.paymentMethod === 'reference' || Boolean(ticket.referenceHeadId || ticket.referenceHeadName);
                const isRefPending = isRefTicket && ticket.referencePaymentStatus !== 'paid' && !isRefunded;
                const totalRidesQty = (ticket.items || []).reduce((s, it) => s + Number(it.qty || 1), 0);

                return (
                  <View key={ticket.id} style={[styles.invoiceCard, isRefunded && styles.invoiceCardRefunded]}>
                    <View style={styles.invoiceHeader}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <View style={styles.ticketBadge}>
                          <Ionicons name="ticket" size={14} color="#B45309" />
                          <Text style={styles.ticketBadgeCode}>{ticket.ticketCode}</Text>
                        </View>
                        <Text style={styles.invoiceTime}>{dateStr}</Text>
                        {isRefTicket && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#F59E0B', paddingHorizontal: 8, paddingVertical: 2.5, borderRadius: 6 }}>
                            <Ionicons name="ribbon" size={11} color="#B45309" />
                            <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#92400E' }}>
                              REF: {ticket.referenceHeadName || 'Account'} ({ticket.referencePaymentStatus === 'paid' ? 'PAID' : 'PENDING'})
                            </Text>
                          </View>
                        )}
                        {ticket.wristbandColor ? (
                          <View style={styles.wristbandPill}>
                            <Text style={styles.wristbandPillText}>Band: {ticket.wristbandColor}</Text>
                          </View>
                        ) : null}
                      </View>

                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                        <View
                          style={[
                            styles.statusPill,
                            isRefunded
                              ? styles.statusRefunded
                              : ticket.status === 'used'
                                ? styles.statusUsed
                                : styles.statusActive,
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusPillText,
                              isRefunded
                                ? styles.statusRefundedText
                                : ticket.status === 'used'
                                  ? styles.statusUsedText
                                  : styles.statusActiveText,
                            ]}
                          >
                            {ticket.status === 'active'
                              ? `ACTIVE (${ticket.redeemedRidesCount || 0}/${totalRidesQty})`
                              : ticket.status.toUpperCase()}
                          </Text>
                        </View>

                        <View style={styles.payBadge}>
                          <Text style={styles.payBadgeText}>{(ticket.paymentMethod || 'cash').toUpperCase()}</Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.customerRow}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="person" size={14} color={BRAND.burgundy} />
                        <Text style={styles.childName}>
                          {ticket.childName || 'Young Sultan Guest'}
                          {ticket.childAge ? ` (${ticket.childAge})` : ''}
                        </Text>
                      </View>
                      {ticket.parentPhone && ticket.parentPhone !== 'N/A' && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                          <Ionicons name="call-outline" size={13} color={BRAND.textMuted} />
                          <Text style={styles.metaText}>{ticket.parentPhone}</Text>
                        </View>
                      )}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginLeft: 'auto' }}>
                        <Ionicons name="person-circle-outline" size={14} color={BRAND.textMuted} />
                        <Text style={styles.metaText}>Cashier: {ticket.issuedBy}</Text>
                      </View>
                    </View>

                    <View style={styles.itemsBreakdown}>
                      {(ticket.items || []).map((item, idx) => (
                        <View key={idx} style={styles.itemRow}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                            <Text style={styles.itemQty}>{item.qty}x</Text>
                            <Text style={styles.itemName}>
                              {item.name}
                              {item.variantName ? ` (${item.variantName})` : ''}
                            </Text>
                          </View>
                          <Text style={styles.itemPrice}>
                            Rs. {Math.round((item.price || 0) * (item.qty || 1)).toLocaleString()}
                          </Text>
                        </View>
                      ))}
                    </View>

                    <View style={styles.invoiceFooter}>
                      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
                        <Text style={styles.totalLabel}>Total Bill:</Text>
                        <Text style={[styles.totalValue, isRefunded && { textDecorationLine: 'line-through', color: BRAND.rose }]}>
                          Rs. {Math.round(ticket.totalAmount || 0).toLocaleString()}
                        </Text>
                        {Number(ticket.roundOff || 0) !== 0 && (
                          <Text style={{ fontSize: 11, fontWeight: '700', color: Number(ticket.roundOff) < 0 ? '#059669' : '#B45309' }}>
                            (Round Off: {Number(ticket.roundOff) < 0 ? '-' : '+'}Rs. {Math.abs(Number(ticket.roundOff)).toLocaleString()})
                          </Text>
                        )}
                      </View>

                      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                        {isRefPending && (
                          <TouchableOpacity
                            style={styles.actionBtnPunch}
                            onPress={() => {
                              setMarkPaidTicket(ticket);
                              setMarkPaidMethod('cash');
                              setMarkPaidNote('');
                            }}
                          >
                            <Ionicons name="checkmark-circle" size={14} color="#FFFFFF" />
                            <Text style={styles.actionBtnPunchText}>Mark Ref Paid</Text>
                          </TouchableOpacity>
                        )}
                        {!isRefunded && ticket.status === 'active' && (
                          <TouchableOpacity
                            style={styles.actionBtnPunch}
                            onPress={() => redeemTicket(ticket.id)}
                          >
                            <Ionicons name="checkmark-done" size={14} color="#FFFFFF" />
                            <Text style={styles.actionBtnPunchText}>Punch Ride</Text>
                          </TouchableOpacity>
                        )}
                        {!isRefunded && (
                          <TouchableOpacity
                            style={styles.actionBtnDanger}
                            onPress={() => handleRefundConfirm(ticket)}
                          >
                            <Ionicons name="arrow-undo-outline" size={14} color={BRAND.rose} />
                            <Text style={styles.actionBtnDangerText}>Refund</Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity
                          style={styles.actionBtnView}
                          onPress={() => setSelectedTicketForModal(ticket)}
                        >
                          <Ionicons name="print-outline" size={14} color={BRAND.burgundy} />
                          <Text style={styles.actionBtnViewText}>Receipt</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      )}

      {/* ================= TAB 2: RIDES & PRICING MANAGER ================= */}
      {activeTab === 'rides' && (
        <View style={styles.sectionContainer}>
          <View style={styles.ridesControlRow}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 1 }}>
              <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 2 }}>
                <TouchableOpacity
                  style={[styles.categoryPill, categoryFilter === 'all' && styles.categoryPillActive]}
                  onPress={() => setCategoryFilter('all')}
                >
                  <Text style={[styles.categoryPillText, categoryFilter === 'all' && styles.categoryPillTextActive]}>
                    All ({rides.length})
                  </Text>
                </TouchableOpacity>
                {CATEGORIES.map((cat) => {
                  const count = rides.filter((r) => r.category === cat.value).length;
                  const active = categoryFilter === cat.value;
                  return (
                    <TouchableOpacity
                      key={cat.value}
                      style={[styles.categoryPill, active && styles.categoryPillActive]}
                      onPress={() => setCategoryFilter(cat.value)}
                    >
                      <Ionicons
                        name={cat.icon}
                        size={14}
                        color={active ? BRAND.goldLight : BRAND.burgundy}
                      />
                      <Text style={[styles.categoryPillText, active && styles.categoryPillTextActive]}>
                        {cat.label} ({count})
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>

            <TouchableOpacity style={styles.openPosBtn} onPress={handleOpenAddRide} activeOpacity={0.85}>
              <Ionicons name="add-circle" size={17} color="#24050A" />
              <Text style={styles.openPosBtnText}>Add Ride / Jhoola</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.ridesGrid}>
            {filteredRides.map((ride) => (
              <View
                key={ride.id}
                style={[
                  styles.rideCard,
                  !ride.isActive && styles.rideCardInactive,
                  isMobile && styles.rideCardMobile,
                ]}
              >
                <View style={styles.rideCardHeader}>
                  <View style={[styles.rideIconCircle, { backgroundColor: ride.color || BRAND.gold }]}>
                    <Ionicons name={(ride.icon as any) || 'color-palette-outline'} size={21} color="#FFFFFF" />
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={[styles.statusText, { color: ride.isActive ? BRAND.emeraldDark : BRAND.textMuted }]}>
                      {ride.isActive ? 'Active' : 'Disabled'}
                    </Text>
                    <Switch
                      value={ride.isActive}
                      onValueChange={() => toggleRideStatus(ride.id)}
                      trackColor={{ false: '#CBD5E1', true: BRAND.gold }}
                      thumbColor={ride.isActive ? BRAND.burgundy : '#F8FAFC'}
                    />
                  </View>
                </View>

                <Text style={styles.rideCardTitle}>{ride.name}</Text>
                <View style={styles.rideMetaRow}>
                  <View style={styles.categoryBadge}>
                    <Text style={styles.categoryBadgeText}>{ride.category.toUpperCase()}</Text>
                  </View>
                  {ride.minAge ? (
                    <Text style={styles.rideAgeText}>Age: {ride.minAge}</Text>
                  ) : null}
                </View>

                <View style={styles.variantsBox}>
                  <Text style={styles.variantsTitle}>Duration & Pricing Variants</Text>
                  <View style={styles.variantsList}>
                    {(ride.variants && ride.variants.length > 0
                      ? ride.variants
                      : [{ id: '1', name: ride.duration || 'Standard', price: ride.price }]
                    ).map((v) => (
                      <View key={v.id} style={styles.variantBadge}>
                        <Ionicons name="time-outline" size={12} color={BRAND.burgundy} />
                        <Text style={styles.variantBadgeName}>{v.name}</Text>
                        <Text style={styles.variantBadgePrice}>Rs. {Math.round(v.price || 0).toLocaleString()}</Text>
                      </View>
                    ))}
                  </View>
                </View>

                <View style={styles.rideCardFooter}>
                  <TouchableOpacity
                    style={styles.rideEditBtn}
                    onPress={() => handleOpenEditRide(ride)}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="create-outline" size={15} color={BRAND.burgundy} />
                    <Text style={styles.rideEditBtnText}>Edit Pricing</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.rideDeleteBtn}
                    onPress={() => handleDeleteRideConfirm(ride.id, ride.name)}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="trash-outline" size={16} color={BRAND.rose} />
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </View>
        </View>
      )}

      {/* ================= TAB 3: QUICK VERIFY / PUNCH TICKET ================= */}
      {activeTab === 'verify' && (
        <View style={styles.verifyCard}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <View style={[styles.rideIconCircle, { backgroundColor: BRAND.burgundy }]}>
              <Ionicons name="qr-code-outline" size={22} color={BRAND.goldLight} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.verifyTitle}>Verify & Punch Playland Ticket</Text>
              <Text style={styles.verifySub}>
                Enter ticket code (e.g. SLT-PL-123456) to validate wristband & record ride entry
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
            <TextInput
              style={[styles.formInput, { flex: 1, minWidth: 220, backgroundColor: '#F8FAFC' }]}
              placeholder="Enter Ticket Code (e.g. SLT-PL-...)"
              placeholderTextColor="#94A3B8"
              value={verifyCodeInput}
              onChangeText={setVerifyCodeInput}
              autoCapitalize="characters"
              onSubmitEditing={handleVerifyAndPunch}
            />
            <TouchableOpacity style={styles.verifyBtn} onPress={handleVerifyAndPunch} activeOpacity={0.85}>
              <Ionicons name="checkmark-circle" size={18} color={BRAND.goldLight} />
              <Text style={styles.verifyBtnText}>Verify & Punch</Text>
            </TouchableOpacity>
          </View>

          {verifyFeedback && (
            <View
              style={[
                styles.verifyFeedbackBox,
                verifyFeedback.ok ? styles.verifyFeedbackOk : styles.verifyFeedbackErr,
              ]}
            >
              <Ionicons
                name={verifyFeedback.ok ? 'checkmark-circle' : 'alert-circle'}
                size={18}
                color={verifyFeedback.ok ? BRAND.emeraldDark : BRAND.rose}
              />
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: '800',
                  color: verifyFeedback.ok ? BRAND.emeraldDark : BRAND.rose,
                  flex: 1,
                }}
              >
                {verifyFeedback.msg}
              </Text>
            </View>
          )}
        </View>
      )}

      {/* ================= MODAL: ADD / EDIT RIDE ================= */}
      <Modal visible={isRideModalOpen} transparent animationType="fade" onRequestClose={() => setIsRideModalOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={styles.modalHeaderIcon}>
                  <Ionicons name="color-palette" size={19} color={BRAND.goldLight} />
                </View>
                <View>
                  <Text style={styles.modalTitle}>
                    {editingRideId ? 'Edit Ride / Attraction' : 'Add New Ride / Attraction'}
                  </Text>
                  <Text style={styles.modalSubtitle}>Configure name, category & duration pricing</Text>
                </View>
              </View>
              <TouchableOpacity onPress={() => setIsRideModalOpen(false)}>
                <Ionicons name="close" size={23} color={BRAND.goldLight} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.modalBody} showsVerticalScrollIndicator={false}>
              <View style={styles.formGroup}>
                <Text style={styles.formLabel}>Ride / Attraction Name *</Text>
                <TextInput
                  style={styles.formInput}
                  placeholder="e.g. Sultan Giant Wheel, 9D VR Cinema, Toddler Soft Play"
                  value={formName}
                  onChangeText={setFormName}
                  placeholderTextColor="#94A3B8"
                />
              </View>

              <View style={styles.formGroup}>
                <Text style={styles.formLabel}>Category</Text>
                <View style={styles.categorySelectRow}>
                  {CATEGORIES.map((cat) => (
                    <TouchableOpacity
                      key={cat.value}
                      style={[
                        styles.categorySelectBtn,
                        formCategory === cat.value && styles.categorySelectBtnActive,
                      ]}
                      onPress={() => setFormCategory(cat.value)}
                    >
                      <Text
                        style={[
                          styles.categorySelectText,
                          formCategory === cat.value && styles.categorySelectTextActive,
                        ]}
                      >
                        {cat.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              <View style={styles.formRow}>
                <View style={[styles.formGroup, { flex: 1 }]}>
                  <Text style={styles.formLabel}>Suitable Age</Text>
                  <TextInput
                    style={styles.formInput}
                    placeholder="e.g. 3+ yrs, All Ages"
                    value={formMinAge}
                    onChangeText={setFormMinAge}
                    placeholderTextColor="#94A3B8"
                  />
                </View>

                <View style={[styles.formGroup, { flex: 1 }]}>
                  <Text style={styles.formLabel}>Accent Color</Text>
                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                    {THEME_COLORS.map((clr) => (
                      <TouchableOpacity
                        key={clr}
                        style={[
                          styles.colorOption,
                          { backgroundColor: clr },
                          formColor === clr && styles.colorOptionActive,
                        ]}
                        onPress={() => setFormColor(clr)}
                      />
                    ))}
                  </View>
                </View>
              </View>

              <View style={styles.formGroup}>
                <Text style={styles.formLabel}>Icon</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ paddingVertical: 4 }}>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {AVAILABLE_ICONS.map((ic) => (
                      <TouchableOpacity
                        key={ic}
                        style={[styles.iconSelectBtn, formIcon === ic && styles.iconSelectBtnActive]}
                        onPress={() => setFormIcon(ic)}
                      >
                        <Ionicons name={ic} size={19} color={formIcon === ic ? BRAND.goldLight : BRAND.burgundy} />
                      </TouchableOpacity>
                    ))}
                  </View>
                </ScrollView>
              </View>

              <View style={styles.variantsSection}>
                <View style={styles.variantsSectionHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.variantsSectionTitle}>Duration & Pricing Variants</Text>
                    <Text style={styles.variantsSectionSubtitle}>e.g. 5 Mins, 10 Mins, 1 Hour, Full Day</Text>
                  </View>
                  <TouchableOpacity style={styles.addVariantBtn} onPress={handleAddVariantRow}>
                    <Ionicons name="add" size={15} color="#24050A" />
                    <Text style={styles.addVariantBtnText}>Add Option</Text>
                  </TouchableOpacity>
                </View>

                <View style={{ gap: 8 }}>
                  {formVariants.map((variant, idx) => (
                    <View key={variant.id || idx} style={styles.variantInputRow}>
                      <View style={{ flex: 2 }}>
                        <Text style={styles.miniLabel}>Duration / Label</Text>
                        <TextInput
                          style={styles.formInputSmall}
                          placeholder="e.g. 10 Mins"
                          value={variant.name}
                          onChangeText={(val) => handleUpdateVariantRow(idx, 'name', val)}
                          placeholderTextColor="#94A3B8"
                        />
                      </View>
                      <View style={{ flex: 1.2 }}>
                        <Text style={styles.miniLabel}>Price (Rs.) *</Text>
                        <TextInput
                          style={styles.formInputSmall}
                          placeholder="300"
                          keyboardType="numeric"
                          value={variant.price ? String(variant.price) : ''}
                          onChangeText={(val) => handleUpdateVariantRow(idx, 'price', val)}
                          placeholderTextColor="#94A3B8"
                        />
                      </View>
                      <TouchableOpacity style={styles.removeVariantBtn} onPress={() => handleRemoveVariantRow(idx)}>
                        <Ionicons name="trash-outline" size={17} color={BRAND.rose} />
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setIsRideModalOpen(false)}>
                <Text style={styles.modalCancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalSaveBtn} onPress={handleSaveRide} activeOpacity={0.88}>
                <Ionicons name="checkmark-circle" size={17} color={BRAND.goldLight} />
                <Text style={styles.modalSaveBtnText}>
                  {editingRideId ? 'Update Ride' : 'Save Ride'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ================= MODAL: THERMAL TICKET RECEIPT ================= */}
      {selectedTicketForModal && (
        <Modal
          visible={!!selectedTicketForModal}
          transparent
          animationType="fade"
          onRequestClose={() => setSelectedTicketForModal(null)}
        >
          <View style={styles.modalOverlay}>
            <View style={[styles.receiptModalCard, isMobile && { width: '94%' }]}>
              <View style={styles.modalHeader}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="ticket" size={19} color={BRAND.goldLight} />
                  <Text style={styles.modalTitle}>Playland Ticket Receipt</Text>
                </View>
                <TouchableOpacity onPress={() => setSelectedTicketForModal(null)}>
                  <Ionicons name="close" size={22} color={BRAND.goldLight} />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 460, padding: 16 }} showsVerticalScrollIndicator={false}>
                <View style={styles.thermalSlip}>
                  <Image
                    source={{ uri: SULTAN_LOGO_BASE64 }}
                    style={{ width: 96, height: 88, alignSelf: 'center', marginBottom: 4 }}
                    resizeMode="contain"
                  />
                  <Text style={styles.slipBrand}>SULTAN PLAYLAND HUB</Text>
                  <Text style={styles.slipSub}>Rides, Jhooley & Kids Zone Ticket</Text>
                  <View style={styles.slipDivider} />

                  <View style={styles.slipRow}>
                    <Text style={styles.slipLabel}>TICKET #:</Text>
                    <Text style={styles.slipValueBold}>{selectedTicketForModal.ticketCode}</Text>
                  </View>
                  <View style={styles.slipRow}>
                    <Text style={styles.slipLabel}>DATE & TIME:</Text>
                    <Text style={styles.slipValue}>
                      {new Date(selectedTicketForModal.issuedAt).toLocaleString('en-PK')}
                    </Text>
                  </View>
                  <View style={styles.slipRow}>
                    <Text style={styles.slipLabel}>CHILD NAME:</Text>
                    <Text style={styles.slipValueBold}>{selectedTicketForModal.childName || 'Guest'}</Text>
                  </View>
                  <View style={styles.slipRow}>
                    <Text style={styles.slipLabel}>WRISTBAND:</Text>
                    <Text style={styles.slipValue}>{selectedTicketForModal.wristbandColor || 'Gold'}</Text>
                  </View>
                  <View style={styles.slipRow}>
                    <Text style={styles.slipLabel}>CASHIER:</Text>
                    <Text style={styles.slipValue}>{selectedTicketForModal.issuedBy}</Text>
                  </View>

                  <View style={styles.slipDivider} />
                  <Text style={styles.slipSectionTitle}>PURCHASED RIDES / SERVICES:</Text>

                  {(selectedTicketForModal.items || []).map((item, idx) => (
                    <View key={idx} style={styles.slipItemRow}>
                      <Text style={styles.slipItemName}>
                        {item.name} {item.variantName ? `(${item.variantName})` : ''} x{item.qty}
                      </Text>
                      <Text style={styles.slipItemPrice}>
                        Rs. {Math.round((item.price || 0) * (item.qty || 1)).toLocaleString()}
                      </Text>
                    </View>
                  ))}

                  <View style={styles.slipDivider} />
                  {Number(selectedTicketForModal.roundOff || 0) !== 0 && (
                    <>
                      <View style={styles.slipRow}>
                        <Text style={styles.slipLabel}>SUB TOTAL:</Text>
                        <Text style={styles.slipValue}>
                          Rs. {Math.round(selectedTicketForModal.subTotal || selectedTicketForModal.totalAmount || 0).toLocaleString()}
                        </Text>
                      </View>
                      <View style={styles.slipRow}>
                        <Text style={styles.slipLabel}>ROUND OFF:</Text>
                        <Text style={styles.slipValueBold}>
                          {Number(selectedTicketForModal.roundOff || 0) < 0 ? '- ' : '+ '}Rs. {Math.abs(Number(selectedTicketForModal.roundOff || 0)).toLocaleString()}
                        </Text>
                      </View>
                    </>
                  )}
                  <View style={styles.slipTotalRow}>
                    <Text style={styles.slipTotalText}>TOTAL AMOUNT:</Text>
                    <Text style={styles.slipTotalAmount}>
                      Rs. {Math.round(selectedTicketForModal.totalAmount || 0).toLocaleString()}
                    </Text>
                  </View>
                  <View style={styles.slipRow}>
                    <Text style={styles.slipLabel}>PAYMENT METHOD:</Text>
                    <Text style={styles.slipValueBold}>
                      {selectedTicketForModal.paymentMethod === 'reference'
                        ? `REFERENCE (${selectedTicketForModal.referenceHeadName || 'Account'})`
                        : (selectedTicketForModal.paymentMethod || 'cash').toUpperCase()}
                    </Text>
                  </View>
                  {selectedTicketForModal.referenceHeadName && (
                    <View style={{ borderWidth: 1, borderColor: '#F59E0B', backgroundColor: '#FFFBEB', borderRadius: 6, padding: 6, marginTop: 4, alignItems: 'center' }}>
                      <Text style={{ fontSize: 11, fontWeight: '900', color: '#78350F' }}>
                        REFERENCE: {selectedTicketForModal.referenceHeadName}
                      </Text>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#B45309', marginTop: 1 }}>
                        STATUS: {selectedTicketForModal.referencePaymentStatus === 'paid' ? 'PAID' : 'REFERENCE PENDING (UNPAID)'}
                      </Text>
                    </View>
                  )}

                  <View style={styles.slipDivider} />
                  <Text style={styles.slipFooterNotice}>
                    Please wear wristband at all times. Valid on date of issue only.
                  </Text>
                </View>
              </ScrollView>

              <View style={styles.modalFooter}>
                <TouchableOpacity
                  style={styles.modalCancelBtn}
                  onPress={() => setSelectedTicketForModal(null)}
                >
                  <Text style={styles.modalCancelBtnText}>Close</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.openPosBtn}
                  onPress={() => printPlaylandTicketSlip(selectedTicketForModal)}
                >
                  <Ionicons name="print" size={16} color="#24050A" />
                  <Text style={styles.openPosBtnText}>Print Thermal Slip</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      )}

      {/* ================= MODAL: MARK PLAYLAND REFERENCE TICKET PAID ================= */}
      <Modal
        visible={Boolean(markPaidTicket)}
        transparent
        animationType="fade"
        onRequestClose={() => setMarkPaidTicket(null)}
      >
        <View style={styles.modalOverlay}>
          {markPaidTicket && (
            <View style={styles.receiptModalCard}>
              <View style={styles.modalHeader}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="checkmark-done-circle" size={20} color="#6EE7B7" />
                  <Text style={styles.modalTitle}>Mark Reference Ticket Paid</Text>
                </View>
                <TouchableOpacity onPress={() => setMarkPaidTicket(null)}>
                  <Ionicons name="close" size={22} color={BRAND.goldLight} />
                </TouchableOpacity>
              </View>

              <View style={{ padding: 16, gap: 12 }}>
                <View style={{ backgroundColor: '#FFFBEB', borderRadius: 10, padding: 11, borderWidth: 1, borderColor: '#FDE68A' }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#92400E' }}>
                    Ticket {markPaidTicket.ticketCode} • {markPaidTicket.referenceHeadName || 'Reference'}
                  </Text>
                  <Text style={{ fontSize: 20, fontWeight: '900', color: BRAND.textPrimary, marginTop: 2 }}>
                    Rs. {Math.round(markPaidTicket.totalAmount || 0).toLocaleString()}
                  </Text>
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={styles.formLabel}>Payment Received Mode</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {(
                      [
                        { key: 'cash', label: 'Cash' },
                        { key: 'online', label: 'Bank / Online' },
                        { key: 'card', label: 'Card' },
                        { key: 'adjustment', label: 'Owner Adjustment' },
                      ] as const
                    ).map((m) => {
                      const active = markPaidMethod === m.key;
                      return (
                        <TouchableOpacity
                          key={m.key}
                          onPress={() => setMarkPaidMethod(m.key)}
                          style={{
                            paddingHorizontal: 11,
                            paddingVertical: 7,
                            borderRadius: 8,
                            backgroundColor: active ? '#059669' : '#F1F5F9',
                            borderWidth: 1,
                            borderColor: active ? '#059669' : '#CBD5E1',
                          }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '800', color: active ? '#FFFFFF' : BRAND.textPrimary }}>
                            {m.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>

                <TextInput
                  style={styles.formInput}
                  placeholder="Settlement note (optional)..."
                  placeholderTextColor="#94A3B8"
                  value={markPaidNote}
                  onChangeText={setMarkPaidNote}
                />
              </View>

              <View style={styles.modalFooter}>
                <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setMarkPaidTicket(null)}>
                  <Text style={styles.modalCancelBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.actionBtnPunch}
                  onPress={() => {
                    markPlaylandReferencePaid(markPaidTicket.id, {
                      paidMethod: markPaidMethod,
                      paidNote: markPaidNote.trim() || undefined,
                      paidBy: user?.name || 'Master Admin',
                    });
                    setMarkPaidTicket(null);
                  }}
                >
                  <Ionicons name="checkmark-circle" size={16} color="#FFFFFF" />
                  <Text style={[styles.actionBtnPunchText, { fontSize: 13 }]}>Confirm Paid</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: BRAND.bg,
  },
  content: {
    padding: 20,
    paddingBottom: 44,
    gap: 18,
  },
  contentMobile: {
    padding: 12,
    gap: 14,
  },
  execHeaderCard: {
    backgroundColor: BRAND.cardBg,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  execHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    minWidth: 240,
  },
  logoBadgeWrap: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: '#FFFBEB',
    borderWidth: 1.5,
    borderColor: '#FDE68A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageHeading: {
    fontSize: 20,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  pageSubheading: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
    marginTop: 2,
    fontWeight: '500',
  },
  execHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  syncPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  syncPillText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#92400E',
  },
  openPosBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: BRAND.gold,
    paddingHorizontal: 15,
    paddingVertical: 10,
    borderRadius: 10,
    shadowColor: BRAND.gold,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  openPosBtnText: {
    color: '#24050A',
    fontWeight: '900',
    fontSize: 13,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  jewelCard: {
    flex: 1,
    minWidth: 260,
    borderRadius: 16,
    padding: 18,
    gap: 10,
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.28)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.14,
    shadowRadius: 10,
    elevation: 4,
  },
  jewelBurgundy: {
    backgroundColor: '#2D070D',
    ...Platform.select({
      web: { backgroundImage: 'linear-gradient(135deg, #430C15 0%, #200408 100%)' },
    }),
  },
  jewelAmber: {
    backgroundColor: '#2E1605',
    ...Platform.select({
      web: { backgroundImage: 'linear-gradient(135deg, #4A2308 0%, #1F0E03 100%)' },
    }),
  },
  jewelEmerald: {
    backgroundColor: '#062D1F',
    ...Platform.select({
      web: { backgroundImage: 'linear-gradient(135deg, #08442E 0%, #031B12 100%)' },
    }),
  },
  jewelTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  jewelLabel: {
    fontSize: 11,
    fontWeight: '900',
    color: 'rgba(255,255,255,0.72)',
    letterSpacing: 0.7,
  },
  jewelPill: {
    backgroundColor: 'rgba(212, 175, 55, 0.22)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.45)',
  },
  jewelPillText: {
    fontSize: 9.5,
    fontWeight: '900',
    color: BRAND.goldLight,
  },
  jewelIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  jewelBigVal: {
    fontSize: 28,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  jewelBigUnit: {
    fontSize: 15,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.7)',
  },
  frostedRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  frostedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.09)',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  frostedText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  jewelFooterText: {
    fontSize: 11.5,
    color: 'rgba(255,255,255,0.65)',
    fontWeight: '600',
    marginTop: 2,
  },
  jewelFooterLink: {
    fontSize: 12,
    color: BRAND.goldLight,
    fontWeight: '900',
    marginTop: 2,
  },
  tabPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 15,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: BRAND.cardBg,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
  },
  tabPillActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.gold,
  },
  tabPillText: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND.textSecondary,
  },
  tabPillTextActive: {
    color: BRAND.goldLight,
  },
  sectionContainer: {
    gap: 14,
  },
  filterBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    backgroundColor: BRAND.cardBg,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
  },
  searchBox: {
    flex: 1,
    minWidth: 240,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    color: BRAND.textPrimary,
    padding: 0,
  },
  dateFilterGroup: {
    flexDirection: 'row',
    gap: 6,
  },
  dateFilterBtn: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  dateFilterBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  dateFilterText: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
    fontWeight: '700',
  },
  dateFilterTextActive: {
    color: BRAND.goldLight,
    fontWeight: '800',
  },
  invoicesList: {
    gap: 12,
  },
  invoiceCard: {
    backgroundColor: BRAND.cardBg,
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 4,
    elevation: 1,
  },
  invoiceCardRefunded: {
    opacity: 0.72,
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  invoiceHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
    flexWrap: 'wrap',
    gap: 8,
  },
  ticketBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    gap: 5,
  },
  ticketBadgeCode: {
    fontSize: 13,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  invoiceTime: {
    fontSize: 12,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  wristbandPill: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  wristbandPillText: {
    fontSize: 11,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  statusPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusPillText: {
    fontSize: 10.5,
    fontWeight: '900',
  },
  statusActive: {
    backgroundColor: BRAND.emeraldLight,
    borderColor: '#A7F3D0',
  },
  statusActiveText: {
    color: BRAND.emeraldDark,
  },
  statusUsed: {
    backgroundColor: '#F1F5F9',
    borderColor: '#CBD5E1',
  },
  statusUsedText: {
    color: BRAND.textSecondary,
  },
  statusRefunded: {
    backgroundColor: BRAND.roseLight,
    borderColor: '#FCA5A5',
  },
  statusRefundedText: {
    color: BRAND.rose,
  },
  payBadge: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  payBadgeText: {
    fontSize: 10.5,
    color: BRAND.textPrimary,
    fontWeight: '800',
  },
  customerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 14,
    marginBottom: 10,
    paddingBottom: 9,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  childName: {
    fontSize: 14,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  metaText: {
    fontSize: 12.5,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  itemsBreakdown: {
    gap: 6,
    marginBottom: 10,
  },
  itemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  itemQty: {
    fontSize: 13,
    fontWeight: '900',
    color: '#B45309',
    width: 28,
  },
  itemName: {
    fontSize: 13,
    color: BRAND.textPrimary,
    fontWeight: '600',
  },
  itemPrice: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  invoiceFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  totalLabel: {
    fontSize: 13,
    color: BRAND.textMuted,
    fontWeight: '700',
  },
  totalValue: {
    fontSize: 17,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  actionBtnPunch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#059669',
  },
  actionBtnPunchText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  actionBtnDanger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: BRAND.roseLight,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  actionBtnDangerText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.rose,
  },
  actionBtnView: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: BRAND.gold,
  },
  actionBtnViewText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  ridesControlRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
  },
  categoryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: BRAND.cardBg,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  categoryPillActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  categoryPillText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: BRAND.burgundy,
  },
  categoryPillTextActive: {
    color: BRAND.goldLight,
    fontWeight: '800',
  },
  ridesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  rideCard: {
    flexGrow: 1,
    flexBasis: '31%',
    minWidth: 280,
    backgroundColor: BRAND.cardBg,
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
  rideCardMobile: {
    flexBasis: '100%',
    minWidth: '100%',
  },
  rideCardInactive: {
    opacity: 0.62,
    backgroundColor: '#F8FAFC',
  },
  rideCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  rideIconCircle: {
    width: 42,
    height: 42,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusText: {
    fontSize: 12,
    fontWeight: '800',
  },
  rideCardTitle: {
    fontSize: 16.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
    marginBottom: 5,
  },
  rideMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  categoryBadge: {
    backgroundColor: BRAND.burgundyLight,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: '#FBCFE8',
  },
  categoryBadgeText: {
    fontSize: 10,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  rideAgeText: {
    fontSize: 12,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  variantsBox: {
    backgroundColor: '#F8FAFC',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 12,
  },
  variantsTitle: {
    fontSize: 10.5,
    fontWeight: '800',
    color: BRAND.textMuted,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  variantsList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  variantBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    gap: 5,
  },
  variantBadgeName: {
    fontSize: 11.5,
    fontWeight: '700',
    color: BRAND.textPrimary,
  },
  variantBadgePrice: {
    fontSize: 11.5,
    fontWeight: '900',
    color: '#B45309',
  },
  rideCardFooter: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  rideEditBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFBEB',
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: BRAND.gold,
    gap: 5,
  },
  rideEditBtnText: {
    color: BRAND.burgundy,
    fontWeight: '800',
    fontSize: 12.5,
  },
  rideDeleteBtn: {
    padding: 9,
    backgroundColor: BRAND.roseLight,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  verifyCard: {
    backgroundColor: BRAND.cardBg,
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
  },
  verifyTitle: {
    fontSize: 17,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  verifySub: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
    marginTop: 2,
  },
  verifyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: BRAND.burgundy,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BRAND.gold,
  },
  verifyBtnText: {
    fontSize: 13.5,
    fontWeight: '900',
    color: BRAND.goldLight,
  },
  verifyFeedbackBox: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1.5,
  },
  verifyFeedbackOk: {
    backgroundColor: BRAND.emeraldLight,
    borderColor: '#6EE7B7',
  },
  verifyFeedbackErr: {
    backgroundColor: BRAND.roseLight,
    borderColor: '#FCA5A5',
  },
  emptyState: {
    backgroundColor: BRAND.cardBg,
    padding: 36,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 18,
    backgroundColor: BRAND.burgundyLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: {
    fontSize: 16.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
    marginTop: 12,
  },
  emptySubtitle: {
    fontSize: 13,
    color: BRAND.textMuted,
    marginTop: 4,
    textAlign: 'center',
    maxWidth: 420,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 620,
    maxHeight: '90%',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: BRAND.gold,
    overflow: 'hidden',
  },
  modalCardMobile: {
    maxWidth: '100%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: BRAND.burgundy,
  },
  modalHeaderIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: 'rgba(212, 175, 55, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalTitle: {
    fontSize: 16.5,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  modalSubtitle: {
    fontSize: 11.5,
    color: 'rgba(255,255,255,0.72)',
  },
  modalBody: {
    padding: 18,
  },
  formGroup: {
    marginBottom: 14,
  },
  formRow: {
    flexDirection: 'row',
    gap: 12,
    flexWrap: 'wrap',
  },
  formLabel: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
    marginBottom: 6,
  },
  formInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: BRAND.textPrimary,
  },
  categorySelectRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  categorySelectBtn: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  categorySelectBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  categorySelectText: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textPrimary,
  },
  categorySelectTextActive: {
    color: BRAND.goldLight,
    fontWeight: '800',
  },
  colorOption: {
    width: 26,
    height: 26,
    borderRadius: 13,
  },
  colorOptionActive: {
    borderWidth: 3,
    borderColor: BRAND.textPrimary,
  },
  iconSelectBtn: {
    width: 38,
    height: 38,
    borderRadius: 9,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconSelectBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.gold,
  },
  variantsSection: {
    backgroundColor: '#F8FAFC',
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  variantsSectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  variantsSectionTitle: {
    fontSize: 13.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  variantsSectionSubtitle: {
    fontSize: 11,
    color: BRAND.textMuted,
  },
  addVariantBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.gold,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    gap: 4,
  },
  addVariantBtnText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#24050A',
  },
  variantInputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    backgroundColor: '#FFFFFF',
    padding: 8,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  miniLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    color: BRAND.textMuted,
    marginBottom: 4,
  },
  formInputSmall: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 13,
    color: BRAND.textPrimary,
  },
  removeVariantBtn: {
    padding: 8,
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  modalCancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 9,
    backgroundColor: '#E2E8F0',
  },
  modalCancelBtnText: {
    color: BRAND.textPrimary,
    fontWeight: '800',
    fontSize: 13,
  },
  modalSaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: BRAND.burgundy,
    borderWidth: 1,
    borderColor: BRAND.gold,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 9,
  },
  modalSaveBtnText: {
    color: BRAND.goldLight,
    fontWeight: '900',
    fontSize: 13.5,
  },
  receiptModalCard: {
    width: '100%',
    maxWidth: 430,
    maxHeight: '90%',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: BRAND.gold,
    overflow: 'hidden',
  },
  thermalSlip: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    padding: 16,
  },
  slipBrand: {
    fontSize: 15,
    fontWeight: '900',
    textAlign: 'center',
    color: BRAND.burgundy,
    letterSpacing: 0.4,
  },
  slipSub: {
    fontSize: 11,
    color: BRAND.textMuted,
    textAlign: 'center',
    marginTop: 2,
  },
  slipDivider: {
    height: 1,
    backgroundColor: '#CBD5E1',
    marginVertical: 9,
  },
  slipRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  slipLabel: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    fontWeight: '700',
  },
  slipValue: {
    fontSize: 12,
    color: BRAND.textPrimary,
    fontWeight: '600',
  },
  slipValueBold: {
    fontSize: 12,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  slipSectionTitle: {
    fontSize: 11,
    fontWeight: '900',
    color: BRAND.burgundy,
    marginBottom: 6,
  },
  slipItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  slipItemName: {
    fontSize: 12,
    color: BRAND.textPrimary,
    flex: 1,
    paddingRight: 8,
  },
  slipItemPrice: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  slipTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 4,
  },
  slipTotalText: {
    fontSize: 13,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  slipTotalAmount: {
    fontSize: 17,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  slipFooterNotice: {
    fontSize: 10.5,
    color: BRAND.textMuted,
    textAlign: 'center',
    lineHeight: 15,
  },
});
