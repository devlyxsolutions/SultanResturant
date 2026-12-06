import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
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
import PlaylandBillsPanel from '../../components/PlaylandBillsPanel';
import PlaylandCounterView from '../../components/PlaylandCounterView';
import SultanLogo from '../../components/SultanLogo';
import {
  getEffectiveBillStatus,
  getStationActiveTickets,
  getTicketBillingMode,
  PlaylandRide,
  PlaylandRideVariant,
  RideCategory,
  usePlaylandStore,
} from '../../store/playlandStore';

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

const SERVICE_CATEGORIES: { label: string; value: RideCategory; icon: keyof typeof Ionicons.glyphMap }[] = [
  { label: 'Play Area', value: 'playarea', icon: 'happy-outline' },
  { label: 'Massage Chair', value: 'massage', icon: 'sparkles-outline' },
  { label: 'Special Service', value: 'service', icon: 'star-outline' },
];

const AVAILABLE_ICONS: (keyof typeof Ionicons.glyphMap)[] = [
  'happy-outline',
  'sparkles-outline',
  'star-outline',
  'heart-outline',
  'time-outline',
  'ribbon-outline',
];

const THEME_COLORS = ['#D4AF37', '#52141C', '#0D9488', '#2563EB', '#D97706', '#059669'];

export default function AdminPlaylandManagement() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isMobile = width < 768;

  const rawRides = usePlaylandStore((state) => state.rides);
  const rawTickets = usePlaylandStore((state) => state.tickets);
  const rides = useMemo(() => rawRides || [], [rawRides]);
  const tickets = useMemo(() => rawTickets || [], [rawTickets]);

  const toggleRideStatus = usePlaylandStore((state) => state.toggleRideStatus);
  const addNewRide = usePlaylandStore((state) => state.addNewRide);
  const updateRide = usePlaylandStore((state) => state.updateRide);
  const deleteRide = usePlaylandStore((state) => state.deleteRide);
  const redeemTicket = usePlaylandStore((state) => state.redeemTicket);
  const syncFromServer = usePlaylandStore((state) => state.syncFromServer);

  const [activeTab, setActiveTab] = useState<'counter' | 'pending' | 'paid' | 'services' | 'verify'>('counter');
  const [isSyncing, setIsSyncing] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Verify / Punch Ticket Tab State
  const [verifyCodeInput, setVerifyCodeInput] = useState('');
  const [verifyFeedback, setVerifyFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // Modal State for Editing / Adding Service (Play Area / Massage Chair)
  const [isServiceModalOpen, setIsServiceModalOpen] = useState(false);
  const [editingServiceId, setEditingServiceId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState<RideCategory>('playarea');
  const [formIcon, setFormIcon] = useState<string>('happy-outline');
  const [formSubtitle, setFormSubtitle] = useState('Kids & Families');
  const [formColor, setFormColor] = useState('#D4AF37');
  const [formVariants, setFormVariants] = useState<
    { id: string; name: string; durationMinutes?: number; price: number }[]
  >([
    { id: 'v1', name: '60 Mins (1 Hour)', durationMinutes: 60, price: 300 },
    { id: 'v2', name: '120 Mins (2 Hours)', durationMinutes: 120, price: 500 },
  ]);

  useEffect(() => {
    syncFromServer().catch(() => { });
    const syncTimer = setInterval(() => {
      syncFromServer().catch(() => { });
    }, 25000);
    const clockTimer = setInterval(() => {
      setNowTick(Date.now());
    }, 30000);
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

  // Summary KPIs
  const metrics = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStart = today.getTime();

    const paidAll = tickets.filter((t) => t && getEffectiveBillStatus(t) === 'paid');
    const paidToday = paidAll.filter((t) => t.issuedAt >= todayStart);
    const pendingAll = tickets.filter((t) => t && getEffectiveBillStatus(t) === 'pending');

    const todayPaidSales = paidToday.reduce((sum, t) => sum + Number(t.totalAmount || 0), 0);
    const todayCash = paidToday.filter((t) => t.paymentMethod === 'cash').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const todayCard = paidToday.filter((t) => t.paymentMethod === 'card').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const todayOnline = paidToday.filter((t) => t.paymentMethod === 'online').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const todayRef = paidToday.filter((t) => t.paymentMethod === 'reference').reduce((s, t) => s + Number(t.totalAmount || 0), 0);
    const allTimePaid = paidAll.reduce((sum, t) => sum + Number(t.totalAmount || 0), 0);

    const pendingAmount = pendingAll.reduce((sum, t) => sum + Number(t.totalAmount || 0), 0);
    const pendingSeparate = pendingAll.filter((t) => getTicketBillingMode(t) === 'separate').length;
    const pendingDineIn = pendingAll.filter((t) => getTicketBillingMode(t) === 'dine_in').length;

    const playAreaActive = getStationActiveTickets(tickets, 'PL-PLAY-AREA', nowTick).length;
    const chair1Busy = getStationActiveTickets(tickets, 'PL-CHAIR-1', nowTick).length > 0;
    const chair2Busy = getStationActiveTickets(tickets, 'PL-CHAIR-2', nowTick).length > 0;

    return {
      todayPaidSales,
      todayCash,
      todayCard,
      todayOnline,
      todayRef,
      allTimePaid,
      paidCount: paidAll.length,
      pendingCount: pendingAll.length,
      pendingAmount,
      pendingSeparate,
      pendingDineIn,
      playAreaActive,
      chair1Busy,
      chair2Busy,
    };
  }, [tickets, nowTick]);

  const handleOpenAddService = () => {
    setEditingServiceId(null);
    setFormName('');
    setFormCategory('service');
    setFormIcon('sparkles-outline');
    setFormSubtitle('Playland Service');
    setFormColor('#D4AF37');
    setFormVariants([
      { id: `v-${Date.now()}-1`, name: '60 Mins (1 Hour)', durationMinutes: 60, price: 300 },
      { id: `v-${Date.now()}-2`, name: '120 Mins (2 Hours)', durationMinutes: 120, price: 500 },
    ]);
    setIsServiceModalOpen(true);
  };

  const handleOpenEditService = (srv: PlaylandRide) => {
    setEditingServiceId(srv.id);
    setFormName(srv.name);
    setFormCategory(srv.category);
    setFormIcon(srv.icon || 'happy-outline');
    setFormSubtitle(srv.minAge || 'All Ages');
    setFormColor(srv.color || '#D4AF37');
    setFormVariants(
      srv.variants && srv.variants.length > 0
        ? srv.variants.map((v) => ({ ...v }))
        : [{ id: `v-${Date.now()}`, name: '60 Mins (1 Hour)', durationMinutes: 60, price: srv.price || 300 }]
    );
    setIsServiceModalOpen(true);
  };

  const handleAddVariantRow = () => {
    setFormVariants((prev) => [
      ...prev,
      { id: `v-${Date.now()}-${prev.length}`, name: '', durationMinutes: 60, price: 300 },
    ]);
  };

  const handleRemoveVariantRow = (idx: number) => {
    if (formVariants.length <= 1) {
      Alert.alert('Pricing Required', 'At least one duration/pricing option is required.');
      return;
    }
    setFormVariants((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUpdateVariantRow = (idx: number, field: 'name' | 'price' | 'durationMinutes', val: string) => {
    setFormVariants((prev) =>
      prev.map((v, i) => {
        if (i !== idx) return v;
        if (field === 'price') return { ...v, price: parseInt(val.replace(/[^0-9]/g, ''), 10) || 0 };
        if (field === 'durationMinutes') return { ...v, durationMinutes: parseInt(val.replace(/[^0-9]/g, ''), 10) || 60 };
        return { ...v, name: val };
      })
    );
  };

  const handleSaveService = () => {
    if (!formName.trim()) {
      Alert.alert('Missing Name', 'Please enter the service or station name.');
      return;
    }
    const cleanVariants: PlaylandRideVariant[] = formVariants
      .filter((v) => v.name.trim() !== '' && v.price > 0)
      .map((v, idx) => ({
        id: v.id || `var-${Date.now()}-${idx}`,
        name: v.name.trim(),
        durationMinutes: v.durationMinutes || 60,
        price: v.price,
      }));

    if (cleanVariants.length === 0) {
      Alert.alert('Invalid Pricing', 'Add at least one valid duration label and price greater than 0.');
      return;
    }

    const basePrice = Math.min(...cleanVariants.map((v) => v.price));
    if (editingServiceId) {
      updateRide(editingServiceId, {
        name: formName.trim(),
        category: formCategory,
        icon: formIcon,
        minAge: formSubtitle.trim() || 'All Ages',
        color: formColor,
        price: basePrice,
        variants: cleanVariants,
        duration: cleanVariants.map((v) => v.name).join(' / '),
      });
    } else {
      addNewRide({
        name: formName.trim(),
        category: formCategory,
        icon: formIcon,
        minAge: formSubtitle.trim() || 'All Ages',
        color: formColor,
        price: basePrice,
        variants: cleanVariants,
        duration: cleanVariants.map((v) => v.name).join(' / '),
        capacity: formCategory === 'massage' ? 1 : 40,
        isActive: true,
      });
    }
    setIsServiceModalOpen(false);
  };

  const handleDeleteConfirm = (srv: PlaylandRide) => {
    const msg = `Remove "${srv.name}" from Play Area & Massage services?`;
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) deleteRide(srv.id);
    } else {
      Alert.alert('Remove Service', msg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: () => deleteRide(srv.id) },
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
      {/* 1. Executive Header Card */}
      <View style={styles.execHeaderCard}>
        <View style={styles.execHeaderLeft}>
          <View style={styles.logoBadgeWrap}>
            <SultanLogo size="sm" width={36} height={36} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.pageHeading}>Play Area &amp; Massage Hub</Text>
            <Text style={styles.pageSubheading}>
              1 Kids Play Area • 2 Luxury Massage Chairs • Separate &amp; Dine-In Pending/Paid Bills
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
            <Ionicons name="expand-outline" size={15} color="#92400E" />
            <Text style={styles.syncPillText}>Full-Screen Counter</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* 2. Royal Jewel KPI Cards */}
      <View style={styles.kpiGrid}>
        {/* Card 1: Today's Paid Sales */}
        <View style={[styles.jewelCard, styles.jewelBurgundy]}>
          <View style={styles.jewelTopRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={styles.jewelLabel}>TODAY&apos;S PAID REVENUE</Text>
              <View style={styles.jewelPill}>
                <Text style={styles.jewelPillText}>SETTLED</Text>
              </View>
            </View>
            <View style={styles.jewelIconWrap}>
              <Ionicons name="cash-outline" size={18} color={BRAND.goldLight} />
            </View>
          </View>

          <Text style={styles.jewelBigVal}>Rs. {Math.round(metrics.todayPaidSales).toLocaleString()}</Text>

          <View style={styles.frostedRow}>
            <View style={styles.frostedChip}>
              <Text style={styles.frostedText}>Cash: Rs. {Math.round(metrics.todayCash).toLocaleString()}</Text>
            </View>
            <View style={styles.frostedChip}>
              <Text style={styles.frostedText}>Card: Rs. {Math.round(metrics.todayCard).toLocaleString()}</Text>
            </View>
            {metrics.todayOnline > 0 && (
              <View style={styles.frostedChip}>
                <Text style={styles.frostedText}>Online: Rs. {Math.round(metrics.todayOnline).toLocaleString()}</Text>
              </View>
            )}
            {metrics.todayRef > 0 && (
              <View style={styles.frostedChip}>
                <Text style={styles.frostedText}>Ref: Rs. {Math.round(metrics.todayRef).toLocaleString()}</Text>
              </View>
            )}
          </View>

          <Text style={styles.jewelFooterText}>
            All-time paid: Rs. {Math.round(metrics.allTimePaid).toLocaleString()} ({metrics.paidCount} bills)
          </Text>
        </View>

        {/* Card 2: Pending Bills (Unpaid) */}
        <View style={[styles.jewelCard, styles.jewelAmber]}>
          <View style={styles.jewelTopRow}>
            <Text style={styles.jewelLabel}>PENDING BILLS (UNPAID)</Text>
            <View style={styles.jewelIconWrap}>
              <Ionicons name="time-outline" size={18} color="#FDE68A" />
            </View>
          </View>

          <Text style={styles.jewelBigVal}>
            Rs. {Math.round(metrics.pendingAmount).toLocaleString()}{' '}
            <Text style={styles.jewelBigUnit}>({metrics.pendingCount})</Text>
          </Text>

          <View style={styles.frostedRow}>
            <View style={styles.frostedChip}>
              <Text style={styles.frostedText}>Separate: {metrics.pendingSeparate}</Text>
            </View>
            <View style={styles.frostedChip}>
              <Text style={styles.frostedText}>Dine-In Tagged: {metrics.pendingDineIn}</Text>
            </View>
          </View>

          <TouchableOpacity onPress={() => setActiveTab('pending')}>
            <Text style={styles.jewelFooterLink}>Manage &amp; Collect Pending Bills →</Text>
          </TouchableOpacity>
        </View>

        {/* Card 3: Live 3-Station Status */}
        <View style={[styles.jewelCard, styles.jewelEmerald]}>
          <View style={styles.jewelTopRow}>
            <Text style={styles.jewelLabel}>LIVE ZONE STATUS</Text>
            <View style={styles.jewelIconWrap}>
              <Ionicons name="sparkles-outline" size={18} color="#6EE7B7" />
            </View>
          </View>

          <Text style={styles.jewelBigVal}>
            {metrics.playAreaActive}{' '}
            <Text style={styles.jewelBigUnit}>Active in Play Area</Text>
          </Text>

          <View style={styles.frostedRow}>
            <View style={styles.frostedChip}>
              <Text style={styles.frostedText}>
                Chair 1: {metrics.chair1Busy ? 'IN USE' : 'FREE'}
              </Text>
            </View>
            <View style={styles.frostedChip}>
              <Text style={styles.frostedText}>
                Chair 2: {metrics.chair2Busy ? 'IN USE' : 'FREE'}
              </Text>
            </View>
          </View>

          <TouchableOpacity onPress={() => setActiveTab('services')}>
            <Text style={styles.jewelFooterLink}>Edit Rates &amp; Durations →</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* 3. Royal Pill Tab Switcher */}
      <View style={styles.tabPillsRow}>
        {(
          [
            { key: 'counter', label: 'Ticketing Counter', icon: 'ticket-outline' as const, badge: 0 },
            { key: 'pending', label: 'Pending Bills', icon: 'time-outline' as const, badge: metrics.pendingCount },
            { key: 'paid', label: 'Paid Bills', icon: 'checkmark-done-outline' as const, badge: metrics.paidCount },
            { key: 'services', label: `Services & Pricing (${rides.length})`, icon: 'pricetag-outline' as const, badge: 0 },
            { key: 'verify', label: 'Verify Ticket', icon: 'qr-code-outline' as const, badge: 0 },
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
              {tab.badge > 0 && (
                <View
                  style={[
                    styles.tabBadge,
                    tab.key === 'pending' && { backgroundColor: '#F59E0B' },
                    tab.key === 'paid' && { backgroundColor: '#10B981' },
                  ]}
                >
                  <Text style={styles.tabBadgeText}>{tab.badge}</Text>
                </View>
              )}
            </TouchableOpacity>
          );
        })}
      </View>

      {/* TAB 1: Embedded Counter (Keeps Admin Left Sidebar!) */}
      {activeTab === 'counter' && (
        <PlaylandCounterView
          embeddedInAdmin={true}
          onJumpToPendingTab={() => setActiveTab('pending')}
        />
      )}

      {/* TAB 2: Pending Bills Management */}
      {activeTab === 'pending' && (
        <PlaylandBillsPanel
          mode="pending"
          canMarkRefPaid={true}
          onSwitchToCounter={() => setActiveTab('counter')}
        />
      )}

      {/* TAB 3: Paid Bills & Reference Management */}
      {activeTab === 'paid' && (
        <PlaylandBillsPanel
          mode="paid"
          canMarkRefPaid={true}
          onSwitchToCounter={() => setActiveTab('counter')}
        />
      )}

      {/* TAB 4: Services & Pricing (Play Area + 2 Massage Chairs) */}
      {activeTab === 'services' && (
        <View style={styles.sectionContainer}>
          <View style={styles.servicesHeaderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionTitle}>Play Area &amp; Massage Chairs Pricing</Text>
              <Text style={styles.sectionSub}>
                Edit 60 Mins / 120 Mins rates, add new time packages, or pause any chair temporarily.
              </Text>
            </View>
            <TouchableOpacity style={styles.openPosBtn} onPress={handleOpenAddService}>
              <Ionicons name="add" size={16} color="#24050A" />
              <Text style={styles.openPosBtnText}>Add Custom Service</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.servicesGrid}>
            {rides.map((srv) => {
              const accent = srv.color || BRAND.gold;
              const isCore =
                srv.id === 'PL-PLAY-AREA' || srv.id === 'PL-CHAIR-1' || srv.id === 'PL-CHAIR-2';
              return (
                <View key={srv.id} style={[styles.serviceCard, !srv.isActive && { opacity: 0.65 }]}>
                  <View style={[styles.serviceCardStripe, { backgroundColor: accent }]} />
                  <View style={styles.serviceCardTop}>
                    <View style={[styles.serviceIconCircle, { backgroundColor: `${accent}18` }]}>
                      <Ionicons
                        name={(srv.icon || 'sparkles-outline') as keyof typeof Ionicons.glyphMap}
                        size={22}
                        color={accent}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.serviceName}>{srv.name}</Text>
                      <Text style={styles.serviceMeta}>{srv.minAge || 'Playland Zone'}</Text>
                    </View>
                    <Switch
                      value={srv.isActive}
                      onValueChange={() => toggleRideStatus(srv.id)}
                      trackColor={{ false: '#CBD5E1', true: '#10B981' }}
                    />
                  </View>

                  <View style={{ gap: 6 }}>
                    {(srv.variants || []).map((v) => (
                      <View key={v.id} style={styles.variantPriceRow}>
                        <Text style={styles.variantPriceLbl}>{v.name}</Text>
                        <Text style={styles.variantPriceVal}>Rs. {Math.round(v.price || 0).toLocaleString()}</Text>
                      </View>
                    ))}
                  </View>

                  <View style={styles.serviceCardActions}>
                    <TouchableOpacity
                      style={styles.editBtn}
                      onPress={() => handleOpenEditService(srv)}
                    >
                      <Ionicons name="create-outline" size={15} color={BRAND.burgundy} />
                      <Text style={styles.editBtnText}>Edit Pricing</Text>
                    </TouchableOpacity>
                    {!isCore && (
                      <TouchableOpacity
                        style={styles.deleteBtn}
                        onPress={() => handleDeleteConfirm(srv)}
                      >
                        <Ionicons name="trash-outline" size={15} color={BRAND.rose} />
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      )}

      {/* TAB 5: Verify / End Ticket Session */}
      {activeTab === 'verify' && (
        <View style={styles.verifyCard}>
          <View style={styles.verifyIconCircle}>
            <Ionicons name="qr-code-outline" size={32} color={BRAND.burgundy} />
          </View>
          <Text style={styles.verifyTitle}>Verify Ticket &amp; Complete Session</Text>
          <Text style={styles.verifySub}>
            Enter a ticket code (e.g. SLT-PL-123456) to verify validity or punch/complete the session.
          </Text>

          <View style={styles.verifyInputRow}>
            <TextInput
              style={styles.verifyInput}
              placeholder="Enter Ticket # (e.g. SLT-PL-...)"
              placeholderTextColor="#94A3B8"
              value={verifyCodeInput}
              onChangeText={setVerifyCodeInput}
              autoCapitalize="characters"
            />
            <TouchableOpacity style={styles.openPosBtn} onPress={handleVerifyAndPunch}>
              <Ionicons name="checkmark-done" size={16} color="#24050A" />
              <Text style={styles.openPosBtnText}>Verify &amp; Punch</Text>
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
                color={verifyFeedback.ok ? '#059669' : '#DC2626'}
              />
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: '800',
                  color: verifyFeedback.ok ? '#065F46' : '#991B1B',
                  flex: 1,
                }}
              >
                {verifyFeedback.msg}
              </Text>
            </View>
          )}
        </View>
      )}

      {/* Modal: Edit / Add Service Pricing */}
      <Modal
        visible={isServiceModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setIsServiceModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, isMobile && { width: '94%' }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {editingServiceId ? 'Edit Service & Pricing' : 'Add New Playland Service'}
              </Text>
              <TouchableOpacity onPress={() => setIsServiceModalOpen(false)}>
                <Ionicons name="close" size={22} color={BRAND.goldLight} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 460, padding: 16 }} showsVerticalScrollIndicator={false}>
              <View style={styles.formGroup}>
                <Text style={styles.formLabel}>Service / Station Name *</Text>
                <TextInput
                  style={styles.formInput}
                  placeholder="e.g. Kids Play Area / Massage Chair 1"
                  value={formName}
                  onChangeText={setFormName}
                  placeholderTextColor="#94A3B8"
                />
              </View>

              <View style={styles.formGroup}>
                <Text style={styles.formLabel}>Subtitle / Zone Label</Text>
                <TextInput
                  style={styles.formInput}
                  placeholder="e.g. Chair #1 • Luxury Massage"
                  value={formSubtitle}
                  onChangeText={setFormSubtitle}
                  placeholderTextColor="#94A3B8"
                />
              </View>

              <View style={styles.formGroup}>
                <Text style={styles.formLabel}>Category</Text>
                <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                  {SERVICE_CATEGORIES.map((c) => {
                    const active = formCategory === c.value;
                    return (
                      <TouchableOpacity
                        key={c.value}
                        style={[styles.catChip, active && styles.catChipActive]}
                        onPress={() => setFormCategory(c.value)}
                      >
                        <Ionicons name={c.icon} size={14} color={active ? BRAND.goldLight : BRAND.textSecondary} />
                        <Text style={[styles.catChipText, active && { color: BRAND.goldLight }]}>{c.label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <View style={styles.formGroup}>
                <Text style={styles.formLabel}>Accent Color &amp; Icon</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <View style={{ flexDirection: 'row', gap: 7 }}>
                    {THEME_COLORS.map((clr) => (
                      <TouchableOpacity
                        key={clr}
                        style={[
                          styles.colorDot,
                          { backgroundColor: clr },
                          formColor === clr && styles.colorDotActive,
                        ]}
                        onPress={() => setFormColor(clr)}
                      />
                    ))}
                  </View>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    {AVAILABLE_ICONS.map((ic) => (
                      <TouchableOpacity
                        key={ic}
                        style={[styles.iconChip, formIcon === ic && styles.iconChipActive]}
                        onPress={() => setFormIcon(ic)}
                      >
                        <Ionicons name={ic} size={16} color={formIcon === ic ? BRAND.goldLight : BRAND.burgundy} />
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              </View>

              <View style={styles.variantsBox}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <Text style={styles.formLabel}>Time Slots &amp; Pricing</Text>
                  <TouchableOpacity style={styles.addSlotBtn} onPress={handleAddVariantRow}>
                    <Ionicons name="add" size={14} color="#24050A" />
                    <Text style={styles.addSlotBtnText}>Add Slot</Text>
                  </TouchableOpacity>
                </View>

                <View style={{ gap: 8 }}>
                  {formVariants.map((v, idx) => (
                    <View key={v.id || idx} style={styles.slotRow}>
                      <TextInput
                        style={[styles.formInputSmall, { flex: 1.6 }]}
                        placeholder="Label (e.g. 60 Mins)"
                        placeholderTextColor="#94A3B8"
                        value={v.name}
                        onChangeText={(val) => handleUpdateVariantRow(idx, 'name', val)}
                      />
                      <TextInput
                        style={[styles.formInputSmall, { width: 66 }]}
                        placeholder="Mins"
                        placeholderTextColor="#94A3B8"
                        keyboardType="numeric"
                        value={v.durationMinutes ? String(v.durationMinutes) : ''}
                        onChangeText={(val) => handleUpdateVariantRow(idx, 'durationMinutes', val)}
                      />
                      <TextInput
                        style={[styles.formInputSmall, { width: 82 }]}
                        placeholder="Rs."
                        placeholderTextColor="#94A3B8"
                        keyboardType="numeric"
                        value={v.price ? String(v.price) : ''}
                        onChangeText={(val) => handleUpdateVariantRow(idx, 'price', val)}
                      />
                      <TouchableOpacity onPress={() => handleRemoveVariantRow(idx)} style={{ padding: 4 }}>
                        <Ionicons name="trash-outline" size={17} color={BRAND.rose} />
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setIsServiceModalOpen(false)}>
                <Text style={styles.modalCancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalSaveBtn} onPress={handleSaveService}>
                <Ionicons name="checkmark-circle" size={16} color={BRAND.goldLight} />
                <Text style={styles.modalSaveBtnText}>Save Pricing</Text>
              </TouchableOpacity>
            </View>
          </View>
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
    padding: 18,
    paddingBottom: 42,
    gap: 16,
  },
  contentMobile: {
    padding: 12,
  },
  execHeaderCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
    padding: 15,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
  },
  execHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    minWidth: 240,
  },
  logoBadgeWrap: {
    width: 46,
    height: 46,
    borderRadius: 12,
    backgroundColor: BRAND.burgundyDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageHeading: {
    fontSize: 19,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  pageSubheading: {
    fontSize: 12,
    color: BRAND.textMuted,
    fontWeight: '600',
    marginTop: 2,
  },
  execHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  syncPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 11,
    paddingVertical: 8.5,
    borderRadius: 10,
  },
  syncPillText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#92400E',
  },
  openPosBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: BRAND.gold,
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 10,
  },
  openPosBtnText: {
    fontSize: 12.5,
    fontWeight: '900',
    color: '#24050A',
  },
  // KPI Jewel Cards
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  jewelCard: {
    flex: 1,
    minWidth: 250,
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  jewelBurgundy: {
    backgroundColor: '#3D0E16',
  },
  jewelAmber: {
    backgroundColor: '#451A03',
  },
  jewelEmerald: {
    backgroundColor: '#063729',
  },
  jewelTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  jewelLabel: {
    fontSize: 11,
    fontWeight: '900',
    color: 'rgba(255,255,255,0.78)',
    letterSpacing: 0.6,
  },
  jewelPill: {
    backgroundColor: 'rgba(212,175,55,0.22)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  jewelPillText: {
    fontSize: 9.5,
    fontWeight: '900',
    color: BRAND.goldLight,
  },
  jewelIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  jewelBigVal: {
    fontSize: 25,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  jewelBigUnit: {
    fontSize: 14,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.8)',
  },
  frostedRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  frostedChip: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
  },
  frostedText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  jewelFooterText: {
    fontSize: 11.5,
    color: 'rgba(255,255,255,0.72)',
    fontWeight: '600',
  },
  jewelFooterLink: {
    fontSize: 12,
    color: BRAND.goldLight,
    fontWeight: '900',
  },
  // Tabs
  tabPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 9.5,
    borderRadius: 11,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
  },
  tabPillActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  tabPillText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.textSecondary,
  },
  tabPillTextActive: {
    color: BRAND.goldLight,
  },
  tabBadge: {
    backgroundColor: BRAND.burgundy,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    minWidth: 20,
    alignItems: 'center',
  },
  tabBadgeText: {
    fontSize: 10.5,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  // Services Tab
  sectionContainer: {
    gap: 14,
  },
  servicesHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
    padding: 14,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  sectionSub: {
    fontSize: 12,
    color: BRAND.textMuted,
    marginTop: 2,
  },
  servicesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  serviceCard: {
    flex: 1,
    minWidth: 280,
    backgroundColor: '#FFFFFF',
    borderRadius: 15,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
    padding: 15,
    overflow: 'hidden',
    gap: 12,
  },
  serviceCardStripe: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 4,
  },
  serviceCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 2,
  },
  serviceIconCircle: {
    width: 42,
    height: 42,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serviceName: {
    fontSize: 15.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  serviceMeta: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  variantPriceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  variantPriceLbl: {
    fontSize: 12.5,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  variantPriceVal: {
    fontSize: 14,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  serviceCardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  editBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: BRAND.burgundyLight,
    borderWidth: 1,
    borderColor: '#F3D1D8',
    paddingVertical: 8.5,
    borderRadius: 9,
  },
  editBtnText: {
    fontSize: 12.5,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  deleteBtn: {
    padding: 8.5,
    borderRadius: 9,
    backgroundColor: BRAND.roseLight,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  // Verify Tab
  verifyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BRAND.cardBorder,
    padding: 24,
    alignItems: 'center',
    gap: 10,
    maxWidth: 560,
    alignSelf: 'center',
    width: '100%',
  },
  verifyIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: BRAND.burgundyLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  verifyTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  verifySub: {
    fontSize: 12.5,
    color: BRAND.textMuted,
    textAlign: 'center',
  },
  verifyInputRow: {
    flexDirection: 'row',
    gap: 8,
    width: '100%',
    marginTop: 6,
  },
  verifyInput: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
    color: BRAND.textPrimary,
  },
  verifyFeedbackBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
    marginTop: 6,
  },
  verifyFeedbackOk: {
    backgroundColor: '#ECFDF5',
    borderColor: '#6EE7B7',
  },
  verifyFeedbackErr: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FCA5A5',
  },
  // Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.56)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 500,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    overflow: 'hidden',
  },
  modalHeader: {
    backgroundColor: BRAND.burgundyDark,
    paddingHorizontal: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  formGroup: {
    marginBottom: 12,
  },
  formLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.textSecondary,
    marginBottom: 5,
  },
  formInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 8.5,
    fontSize: 13,
    color: BRAND.textPrimary,
  },
  formInputSmall: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 12.5,
    color: BRAND.textPrimary,
  },
  catChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  catChipActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  catChipText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.textSecondary,
  },
  colorDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
  },
  colorDotActive: {
    borderWidth: 3,
    borderColor: '#0F172A',
  },
  iconChip: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: BRAND.burgundyLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconChipActive: {
    backgroundColor: BRAND.burgundy,
  },
  variantsBox: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 12,
  },
  addSlotBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: BRAND.gold,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
  },
  addSlotBtnText: {
    fontSize: 11.5,
    fontWeight: '900',
    color: '#24050A',
  },
  slotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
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
  modalCancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#E2E8F0',
  },
  modalCancelBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  modalSaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: BRAND.burgundy,
    paddingHorizontal: 15,
    paddingVertical: 9,
    borderRadius: 9,
  },
  modalSaveBtnText: {
    fontSize: 13,
    fontWeight: '900',
    color: BRAND.goldLight,
  },
});
