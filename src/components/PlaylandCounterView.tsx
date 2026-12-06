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
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import {
  PlaylandCustomer,
  PlaylandRide,
  PlaylandRideVariant,
  PlaylandTicket,
  RideCategory,
  useAuthStore,
  usePlaylandStore,
  useRestaurantStore,
} from '../store';
import { useSettingsStore } from '../store/settingsStore';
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
};

const WRISTBAND_COLORS = [
  { name: 'Gold', hex: '#D4AF37' },
  { name: 'Sky Blue', hex: '#2563EB' },
  { name: 'Pink', hex: '#EC4899' },
  { name: 'Green', hex: '#10B981' },
  { name: 'Purple', hex: '#7C3AED' },
];

const RIDE_CATEGORIES: { label: string; value: RideCategory | 'all'; icon: keyof typeof Ionicons.glyphMap }[] = [
  { label: 'All Rides', value: 'all', icon: 'apps-outline' },
  { label: 'Jhoolay', value: 'jhoola', icon: 'color-palette-outline' },
  { label: 'Soft Play', value: 'softplay', icon: 'happy-outline' },
  { label: '9D VR', value: 'vr', icon: 'glasses-outline' },
  { label: 'Arcade', value: 'arcade', icon: 'game-controller-outline' },
  { label: 'Passes', value: 'pass', icon: 'ribbon-outline' },
];

function escapeHtml(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function printPlaylandTicketSlip(ticket: PlaylandTicket) {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') {
    Alert.alert('Thermal Print', `Ticket ${ticket.ticketCode} — Rs. ${Math.round(ticket.totalAmount || 0).toLocaleString()}`);
    return;
  }

  const itemsRows = (ticket.items || [])
    .map(
      (it) =>
        `<div class="row"><span>${escapeHtml(it.name)}${it.variantName ? ` (${escapeHtml(it.variantName)})` : ''} x${it.qty}</span><span class="bold">Rs. ${Math.round((it.price || 0) * (it.qty || 1)).toLocaleString()}</span></div>`
    )
    .join('');

  const ro = Number(ticket.roundOff || 0);
  const subTotal = Number(ticket.subTotal ?? ticket.totalAmount ?? 0);
  const isRef = ticket.paymentMethod === 'reference' || Boolean(ticket.referenceHeadId || ticket.referenceHeadName);
  const refBlock = isRef
    ? `<div style="border:1.5px solid #000;padding:4px 6px;margin:5px 0;text-align:center;">
         <div style="font-size:11px;font-weight:900;">REFERENCE ACCOUNT: ${escapeHtml(ticket.referenceHeadName || 'Reference')}</div>
         <div style="font-size:10px;font-weight:800;margin-top:2px;">STATUS: ${ticket.referencePaymentStatus === 'paid' ? `PAID${ticket.referencePaidMethod ? ` (${escapeHtml(String(ticket.referencePaidMethod).toUpperCase())})` : ''}` : 'REFERENCE PENDING (UNPAID)'}</div>
         ${ticket.referenceNote ? `<div style="font-size:9.5px;margin-top:2px;">Note: ${escapeHtml(ticket.referenceNote)}</div>` : ''}
       </div>`
    : '';

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Playland Slip ${escapeHtml(ticket.ticketCode)}</title><style>
    @page { size: 72mm auto; margin: 0mm !important; }
    * { box-sizing: border-box; margin: 0; padding: 0; color: #000 !important; }
    html, body { margin: 0 !important; padding: 1.5mm 1.5mm 4mm 1mm !important; width: 66mm !important; max-width: 66mm !important; background: #fff !important; font-family: Arial, sans-serif; font-size: 11px; }
    .center { text-align: center; }
    .title { font-size: 15px; font-weight: 900; }
    .sub { font-size: 10px; font-weight: 700; margin-bottom: 4px; }
    .line { border-top: 1.5px dashed #000; margin: 5px 0; }
    .row { display: flex; justify-content: space-between; margin: 2px 0; font-size: 11px; gap: 6px; }
    .bold { font-weight: 800; }
    .total { font-size: 14px; font-weight: 900; margin: 4px 0; }
    .logo-img { width: 120px; height: 110px; object-fit: contain; display: block; margin: 0 auto 4px auto; }
  </style></head><body>
    <div class="center">
      <img src="${SULTAN_LOGO_BASE64}" alt="Sultan Logo" class="logo-img" />
      <div style="font-size:13px;font-weight:700;margin:2px 0;">جہاں ہر مہمان ہے سلطان</div>
      <div class="title">SULTAN PLAYLAND HUB</div>
      <div class="sub">Official Kids & Rides Ticket</div>
    </div>
    <div class="line"></div>
    <div class="row"><span>TICKET #:</span><span class="bold">${escapeHtml(ticket.ticketCode)}</span></div>
    <div class="row"><span>DATE:</span><span>${escapeHtml(new Date(ticket.issuedAt).toLocaleString('en-PK'))}</span></div>
    <div class="row"><span>CHILD:</span><span class="bold">${escapeHtml(ticket.childName || 'Guest')}</span></div>
    ${ticket.parentPhone && ticket.parentPhone !== 'N/A' ? `<div class="row"><span>PHONE:</span><span>${escapeHtml(ticket.parentPhone)}</span></div>` : ''}
    <div class="row"><span>WRISTBAND:</span><span>${escapeHtml(ticket.wristbandColor || 'Gold')}</span></div>
    <div class="row"><span>CASHIER:</span><span>${escapeHtml(ticket.issuedBy || 'Staff')}</span></div>
    <div class="line"></div>
    <div class="bold" style="margin-bottom:3px;">PURCHASED RIDES:</div>
    ${itemsRows}
    <div class="line"></div>
    ${ro !== 0 ? `<div class="row"><span>SUB TOTAL:</span><span class="bold">Rs. ${Math.round(subTotal).toLocaleString()}</span></div>` : ''}
    ${ro !== 0 ? `<div class="row"><span>ROUND OFF:</span><span class="bold">${ro < 0 ? '- ' : '+ '}Rs. ${Math.abs(ro).toLocaleString()}</span></div>` : ''}
    <div class="row total"><span>TOTAL PAYABLE:</span><span>Rs. ${Math.round(ticket.totalAmount || 0).toLocaleString()}</span></div>
    <div class="row"><span>PAYMENT:</span><span class="bold">${escapeHtml(isRef ? `REFERENCE (${ticket.referenceHeadName || 'Account'})` : (ticket.paymentMethod || 'CASH').toUpperCase())}</span></div>
    ${refBlock}
    ${ticket.status === 'refunded' ? `<div class="center bold" style="margin-top:4px;border:1.5px solid #000;padding:3px;">STATUS: REFUNDED</div>` : ''}
    <div class="line"></div>
    <div class="center" style="font-size:9.5px;margin-top:4px;">Please wear wristband at all times. Valid for today only.</div>
    <div class="center" style="font-size:9px;font-weight:700;margin-top:3px;">Powered & Designed by Nizaam Digital Solution</div>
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

interface PlaylandCounterViewProps {
  embeddedInAdmin?: boolean;
}

export default function PlaylandCounterView({ embeddedInAdmin = false }: PlaylandCounterViewProps) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 960;
  const isTwoColRides = width >= (embeddedInAdmin ? 1260 : 1180);

  const user = useAuthStore((state) => state.user);
  const canReturnToAdminHub = !embeddedInAdmin && (user?.role === 'admin' || user?.role === 'manager');
  const systemSettings = useSettingsStore((state) => state.settings);

  // Read-only reference heads from shared store (zero mutation to restaurantStore!)
  const rawReferenceHeads = useRestaurantStore((state) => state.referenceHeads);
  const activeReferenceHeads = useMemo(
    () => (rawReferenceHeads || []).filter((h) => h && h.isActive !== false),
    [rawReferenceHeads]
  );

  const rides = usePlaylandStore((state) => state.rides) || [];
  const cart = usePlaylandStore((state) => state.cart) || [];
  const tickets = usePlaylandStore((state) => state.tickets) || [];
  const customers = usePlaylandStore((state) => state.customers) || [];
  const addToCart = usePlaylandStore((state) => state.addToCart);
  const updateQty = usePlaylandStore((state) => state.updateQty);
  const removeFromCart = usePlaylandStore((state) => state.removeFromCart);
  const clearCart = usePlaylandStore((state) => state.clearCart);
  const issueTicket = usePlaylandStore((state) => state.issueTicket);
  const syncFromServer = usePlaylandStore((state) => state.syncFromServer);

  // Catalog Filters
  const [rideCategory, setRideCategory] = useState<RideCategory | 'all'>('all');
  const [rideSearch, setRideSearch] = useState('');

  // Customer & Billing Form State
  const [childName, setChildName] = useState('');
  const [parentName, setParentName] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [childAge, setChildAge] = useState('');
  const [wristbandColor, setWristbandColor] = useState('Gold');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'online' | 'reference'>('cash');
  const [selectedRefHeadId, setSelectedRefHeadId] = useState('');
  const [referenceNote, setReferenceNote] = useState('');
  const [roundOffAmount, setRoundOffAmount] = useState<number>(0);
  const [roundOffExpanded, setRoundOffExpanded] = useState(false);
  const [notes, setNotes] = useState('');
  const [showCustSuggestions, setShowCustSuggestions] = useState(false);

  // Modals
  const [completedTicket, setCompletedTicket] = useState<PlaylandTicket | null>(null);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showCustomersModal, setShowCustomersModal] = useState(false);

  useEffect(() => {
    if (embeddedInAdmin) return;
    syncFromServer().catch(() => { });
    const timer = setInterval(() => {
      syncFromServer().catch(() => { });
    }, 25000);
    return () => clearInterval(timer);
  }, [syncFromServer, embeddedInAdmin]);

  const activeRides = useMemo(() => {
    const q = rideSearch.trim().toLowerCase();
    return rides.filter((r) => {
      if (!r || !r.isActive) return false;
      if (rideCategory !== 'all' && r.category !== rideCategory) return false;
      if (q && !r.name.toLowerCase().includes(q) && !r.category.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rides, rideCategory, rideSearch]);

  const cartSubTotal = useMemo(
    () => cart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 1), 0),
    [cart]
  );

  const cartTotal = useMemo(
    () => Math.max(0, cartSubTotal + roundOffAmount),
    [cartSubTotal, roundOffAmount]
  );

  const cartTotalItems = useMemo(
    () => cart.reduce((sum, item) => sum + Number(item.qty || 1), 0),
    [cart]
  );

  useEffect(() => {
    if (cart.length === 0 && roundOffAmount !== 0) {
      setRoundOffAmount(0);
      setRoundOffExpanded(false);
    }
  }, [cart.length, roundOffAmount]);

  const applyRoundOffMode = (mode: 'smart' | 'to10' | 'down10' | 'down50' | 'down100' | 'clear') => {
    if (mode === 'clear' || cartSubTotal <= 0) {
      setRoundOffAmount(0);
      return;
    }
    const base = Math.round(cartSubTotal);
    let delta = 0;
    if (mode === 'smart') {
      const rem10 = base % 10;
      if (rem10 >= 8) delta = 10 - rem10;
      else if (rem10 > 0) delta = -rem10;
      else {
        const rem50 = base % 50;
        if (rem50 > 0) delta = -rem50;
        else {
          const rem100 = base % 100;
          if (rem100 > 0 && base > 100) delta = -rem100;
        }
      }
    } else if (mode === 'to10') {
      const rem = base % 10;
      delta = rem === 0 ? 0 : rem >= 5 ? 10 - rem : -rem;
    } else if (mode === 'down10') {
      const rem = base % 10;
      delta = rem > 0 ? -rem : 0;
    } else if (mode === 'down50') {
      const rem = base % 50;
      delta = rem > 0 ? -rem : 0;
    } else if (mode === 'down100') {
      const rem = base % 100;
      delta = rem > 0 && base > 100 ? -rem : 0;
    }
    setRoundOffAmount(delta);
  };

  const todayMetrics = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStart = today.getTime();
    const todayTickets = tickets.filter((t) => t && t.issuedAt >= todayStart && t.status !== 'refunded');
    return {
      todaySales: todayTickets.reduce((sum, t) => sum + Number(t.totalAmount || 0), 0),
      todayCount: todayTickets.length,
    };
  }, [tickets]);

  const customerSuggestions = useMemo(() => {
    if (!parentPhone.trim() && !childName.trim()) return [];
    const qPhone = parentPhone.toLowerCase().trim();
    const qName = childName.toLowerCase().trim();
    return customers
      .filter((c) => {
        if (qPhone && (c.parentPhone || '').toLowerCase().includes(qPhone)) return true;
        if (qName && (c.childName || '').toLowerCase().includes(qName)) return true;
        return false;
      })
      .slice(0, 3);
  }, [customers, parentPhone, childName]);

  const handleSelectCustomer = (cust: PlaylandCustomer) => {
    setChildName(cust.childName);
    setParentName(cust.parentName || '');
    setParentPhone(cust.parentPhone);
    setShowCustSuggestions(false);
  };

  const handleSelectVariant = (ride: PlaylandRide, variant: PlaylandRideVariant) => {
    addToCart(ride, variant, 1);
  };

  const handleSelectPayMode = (mode: 'cash' | 'card' | 'online' | 'reference') => {
    setPaymentMethod(mode);
    if (mode === 'reference' && !selectedRefHeadId && activeReferenceHeads.length === 1) {
      setSelectedRefHeadId(activeReferenceHeads[0].id);
    }
  };

  const handleIssueTicket = () => {
    if (cart.length === 0) return;

    const chosenRefHead =
      paymentMethod === 'reference'
        ? activeReferenceHeads.find((h) => h.id === selectedRefHeadId)
        : undefined;

    if (paymentMethod === 'reference' && !chosenRefHead) {
      const msg = 'Please select a Reference Head before issuing a Reference Playland ticket.';
      if (Platform.OS === 'web') window.alert(msg);
      else Alert.alert('Select Reference Head', msg);
      return;
    }

    const newTicket = issueTicket({
      childName: childName.trim() || 'Young Sultan Guest',
      parentName: parentName.trim() || undefined,
      parentPhone: parentPhone.trim() || undefined,
      childAge: childAge.trim() || undefined,
      wristbandColor,
      notes: notes.trim() || undefined,
      roundOff: roundOffAmount,
      paymentMethod,
      referenceHeadId: chosenRefHead?.id,
      referenceHeadName: chosenRefHead?.name,
      referenceNote: chosenRefHead ? referenceNote.trim() || undefined : undefined,
      issuedBy: user?.name || 'Playland Cashier',
    });

    setCompletedTicket(newTicket);
    setChildName('');
    setParentName('');
    setParentPhone('');
    setChildAge('');
    setNotes('');
    setRoundOffAmount(0);
    setRoundOffExpanded(false);
    setSelectedRefHeadId('');
    setReferenceNote('');
    setPaymentMethod('cash');
  };

  const renderServicesSection = () => (
    <>
      <View style={styles.catalogFilterCard}>
        <View style={styles.searchBar}>
          <Ionicons name="search-outline" size={16} color={BRAND.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search rides, jhoolay, VR, passes..."
            placeholderTextColor="#94A3B8"
            value={rideSearch}
            onChangeText={setRideSearch}
          />
          {rideSearch.length > 0 && (
            <TouchableOpacity onPress={() => setRideSearch('')}>
              <Ionicons name="close-circle" size={16} color="#94A3B8" />
            </TouchableOpacity>
          )}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={{ flexDirection: 'row', gap: 7, paddingVertical: 2 }}>
            {RIDE_CATEGORIES.map((cat) => {
              const active = rideCategory === cat.value;
              return (
                <TouchableOpacity
                  key={cat.value}
                  style={[styles.catTabPill, active && styles.catTabPillActive]}
                  onPress={() => setRideCategory(cat.value)}
                >
                  <Ionicons name={cat.icon} size={13} color={active ? BRAND.goldLight : BRAND.burgundy} />
                  <Text style={[styles.catTabText, active && styles.catTabTextActive]}>{cat.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>
      </View>

      {activeRides.length === 0 ? (
        <View style={styles.emptyCatalogCard}>
          <Ionicons name="happy-outline" size={34} color={BRAND.textMuted} />
          <Text style={{ fontSize: 15, fontWeight: '800', color: BRAND.textPrimary, marginTop: 8 }}>
            No Matching Rides Found
          </Text>
          <Text style={{ fontSize: 12.5, color: BRAND.textMuted, marginTop: 2 }}>
            Try another category or clear search filter.
          </Text>
        </View>
      ) : (
        <View style={styles.servicesGrid}>
          {activeRides.map((ride) => {
            const defaultSessionMins = systemSettings.playlandDefaultSessionMins || 60;
            const variants =
              ride.variants && ride.variants.length > 0
                ? ride.variants
                : [{ id: `v-${ride.id}`, name: ride.duration || `${defaultSessionMins} Mins`, durationMinutes: defaultSessionMins, price: ride.price }];

            return (
              <View key={ride.id} style={[styles.serviceCard, isTwoColRides && styles.serviceCardTwoCol]}>
                <View style={styles.cardTopRow}>
                  <View style={[styles.serviceIconCircle, { backgroundColor: ride.color || BRAND.burgundy }]}>
                    <Ionicons name={(ride.icon as any) || 'color-palette-outline'} size={19} color="#FFFFFF" />
                  </View>
                  <View style={{ flex: 1, marginLeft: 10 }}>
                    <Text style={styles.serviceCardTitle} numberOfLines={1}>
                      {ride.name}
                    </Text>
                    <View style={styles.serviceMetaRow}>
                      <View style={styles.categoryBadge}>
                        <Text style={styles.categoryBadgeText}>{ride.category.toUpperCase()}</Text>
                      </View>
                      {ride.minAge ? <Text style={styles.ageText}>Age: {ride.minAge}</Text> : null}
                    </View>
                  </View>
                </View>

                <View style={styles.variantsRow}>
                  {variants.map((v) => {
                    const cartItemId = `${ride.id}_${v.id}`;
                    const inCart = cart.find((c) => c.cartItemId === cartItemId);
                    return (
                      <TouchableOpacity
                        key={v.id}
                        style={[styles.variantButton, inCart && styles.variantButtonSelected]}
                        onPress={() => handleSelectVariant(ride, v)}
                        activeOpacity={0.8}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.vName, inCart && styles.vNameSelected]} numberOfLines={1}>
                            {v.name}
                          </Text>
                          <Text style={[styles.vPrice, inCart && styles.vPriceSelected]}>
                            Rs. {Math.round(v.price || 0).toLocaleString()}
                          </Text>
                        </View>
                        {inCart ? (
                          <View style={styles.vBadgeCount}>
                            <Text style={styles.vBadgeCountText}>{inCart.qty}</Text>
                          </View>
                        ) : (
                          <View style={styles.vAddCircle}>
                            <Ionicons name="add" size={14} color="#24050A" />
                          </View>
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            );
          })}
        </View>
      )}
    </>
  );

  const renderCustomerPanel = () => (
    <View style={styles.whitePanel}>
      <View style={styles.panelHeaderRow}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="person-add" size={16} color={BRAND.burgundy} />
          <Text style={styles.panelTitle}>Child & Family Details</Text>
        </View>
        <Text style={styles.panelOptional}>Optional</Text>
      </View>

      <View style={styles.inputRow}>
        <View style={{ flex: 1.4 }}>
          <TextInput
            style={styles.cleanInput}
            placeholder="Child Name (e.g. Ayan / Zain)"
            value={childName}
            onChangeText={(t) => {
              setChildName(t);
              setShowCustSuggestions(true);
            }}
            placeholderTextColor="#94A3B8"
          />
        </View>
        <View style={{ width: 76 }}>
          <TextInput
            style={styles.cleanInput}
            placeholder="Age"
            value={childAge}
            onChangeText={setChildAge}
            placeholderTextColor="#94A3B8"
          />
        </View>
      </View>

      <View style={[styles.inputRow, { marginTop: 7 }]}>
        <View style={{ flex: 1.2 }}>
          <TextInput
            style={styles.cleanInput}
            placeholder="Parent Phone (0300-XXXXXXX)"
            keyboardType="phone-pad"
            value={parentPhone}
            onChangeText={(t) => {
              setParentPhone(t);
              setShowCustSuggestions(true);
            }}
            placeholderTextColor="#94A3B8"
          />
        </View>
        <View style={{ flex: 1 }}>
          <TextInput
            style={styles.cleanInput}
            placeholder="Parent Name"
            value={parentName}
            onChangeText={setParentName}
            placeholderTextColor="#94A3B8"
          />
        </View>
      </View>

      {showCustSuggestions && customerSuggestions.length > 0 && (
        <View style={styles.suggestionsCard}>
          <Text style={styles.suggestionsHeading}>Returning Family Found:</Text>
          {customerSuggestions.map((c) => (
            <TouchableOpacity key={c.id} style={styles.suggestionRow} onPress={() => handleSelectCustomer(c)}>
              <Ionicons name="person-circle" size={16} color={BRAND.burgundy} />
              <Text style={styles.suggestionMainText}>
                {c.childName} ({c.parentPhone})
              </Text>
              <Text style={styles.suggestionVisitsText}>{c.totalVisits} Visits</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      <View style={styles.wristbandSelectorRow}>
        <Text style={styles.wristbandLabel}>Wristband ({wristbandColor}):</Text>
        <View style={styles.colorDotsWrap}>
          {WRISTBAND_COLORS.map((clr) => (
            <TouchableOpacity
              key={clr.name}
              style={[
                styles.colorCircle,
                { backgroundColor: clr.hex },
                wristbandColor === clr.name && styles.colorCircleActive,
              ]}
              onPress={() => setWristbandColor(clr.name)}
            />
          ))}
        </View>
      </View>
    </View>
  );

  const renderTicketBillPanel = () => (
    <View style={styles.whitePanel}>
      <View style={styles.panelHeaderRow}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="receipt-outline" size={16} color={BRAND.burgundy} />
          <Text style={styles.panelTitle}>
            Ticket Cart {cartTotalItems > 0 ? `(${cartTotalItems})` : ''}
          </Text>
        </View>
        {cart.length > 0 && (
          <TouchableOpacity
            onPress={() => {
              clearCart();
              setRoundOffAmount(0);
              setRoundOffExpanded(false);
            }}
          >
            <Text style={styles.clearBtnText}>Clear Cart</Text>
          </TouchableOpacity>
        )}
      </View>

      {cart.length === 0 ? (
        <View style={styles.emptyBillBox}>
          <Ionicons name="ticket-outline" size={32} color="#CBD5E1" />
          <Text style={styles.emptyBillHeader}>No Rides Selected</Text>
          <Text style={styles.emptyBillText}>Tap any ride duration button to add to ticket bill</Text>
        </View>
      ) : (
        <View style={{ gap: 6, marginVertical: 4 }}>
          {cart.map((item) => (
            <View key={item.cartItemId} style={styles.billItemCard}>
              <View style={{ flex: 1 }}>
                <Text style={styles.billItemTitle}>{item.name}</Text>
                <Text style={styles.billItemSub}>
                  {item.variantName ? `${item.variantName} • ` : ''}Rs. {Math.round(item.price || 0).toLocaleString()} each
                </Text>
              </View>

              <View style={styles.stepperWrap}>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => updateQty(item.cartItemId, -1)}>
                  <Ionicons name="remove" size={13} color={BRAND.textPrimary} />
                </TouchableOpacity>
                <Text style={styles.stepperValue}>{item.qty}</Text>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => updateQty(item.cartItemId, 1)}>
                  <Ionicons name="add" size={13} color={BRAND.textPrimary} />
                </TouchableOpacity>
              </View>

              <Text style={styles.billItemTotal}>
                Rs. {Math.round((item.price || 0) * (item.qty || 1)).toLocaleString()}
              </Text>

              <TouchableOpacity onPress={() => removeFromCart(item.cartItemId)}>
                <Ionicons name="close-circle" size={18} color="#DC2626" />
              </TouchableOpacity>
            </View>
          ))}
        </View>
      )}

      <View style={styles.checkoutFooter}>
        {/* Payment Method (Cash / Card / Online / Reference) */}
        <Text style={styles.payOptionLabel}>Payment Method</Text>
        <View style={styles.paymentButtonGroup}>
          {(['cash', 'card', 'online', 'reference'] as const).map((mode) => {
            const active = paymentMethod === mode;
            const isRef = mode === 'reference';
            return (
              <TouchableOpacity
                key={mode}
                style={[
                  styles.payMethodBtn,
                  active && styles.payMethodBtnActive,
                  isRef && active && { backgroundColor: '#B45309', borderColor: '#B45309' },
                ]}
                onPress={() => handleSelectPayMode(mode)}
              >
                <Text
                  style={[
                    styles.payMethodText,
                    isRef && !active && { color: '#B45309' },
                    active && styles.payMethodTextActive,
                  ]}
                >
                  {isRef ? 'REF' : mode.toUpperCase()}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Reference Head Selector (when REF selected) */}
        {paymentMethod === 'reference' && (
          <View style={styles.referenceBox}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                <Ionicons name="ribbon" size={14} color="#B45309" />
                <Text style={{ fontSize: 12, fontWeight: '900', color: '#78350F' }}>
                  Select Reference Head
                </Text>
              </View>
              <Text style={{ fontSize: 10, fontWeight: '800', color: '#92400E' }}>PENDING UNTIL PAID</Text>
            </View>

            {activeReferenceHeads.length === 0 ? (
              <Text style={{ fontSize: 11.5, color: '#9A3412', fontWeight: '700' }}>
                No active Reference Heads found. Admin can add heads in Invoices → Reference Bills.
              </Text>
            ) : (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 7 }}>
                {activeReferenceHeads.map((head) => {
                  const selected = selectedRefHeadId === head.id;
                  return (
                    <TouchableOpacity
                      key={head.id}
                      style={[styles.refChip, selected && styles.refChipActive]}
                      onPress={() => setSelectedRefHeadId(head.id)}
                    >
                      <Text style={[styles.refChipText, selected && { color: BRAND.goldLight }]}>
                        {head.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            <TextInput
              style={[styles.cleanInput, { backgroundColor: '#FFFFFF', fontSize: 12 }]}
              placeholder="Reference note (e.g. Owner family, VIP guest)..."
              placeholderTextColor="#94A3B8"
              value={referenceNote}
              onChangeText={setReferenceNote}
            />
          </View>
        )}

        {/* Sub Total & Round Off Control (always visible for quick counter access) */}
        <View style={{ gap: 5, marginBottom: 8 }}>
          {roundOffAmount !== 0 && cartSubTotal > 0 && (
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
                  roundOffAmount !== 0 && styles.roundOffBtnActive,
                  cartSubTotal <= 0 && { opacity: 0.45 },
                ]}
                disabled={cartSubTotal <= 0}
                onPress={() => {
                  if (cartSubTotal <= 0) return;
                  if (roundOffAmount === 0) {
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
                  color={roundOffAmount !== 0 ? '#FFFFFF' : BRAND.burgundy}
                />
                <Text style={[styles.roundOffBtnText, roundOffAmount !== 0 && { color: '#FFFFFF' }]}>
                  {roundOffAmount !== 0 ? 'Adjust' : 'Round Off'}
                </Text>
              </TouchableOpacity>
              {roundOffAmount !== 0 && (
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
                roundOffAmount < 0 && { color: '#059669' },
                roundOffAmount > 0 && { color: '#B45309' },
              ]}
            >
              {roundOffAmount === 0
                ? 'Rs. 0'
                : `${roundOffAmount < 0 ? '- ' : '+ '}Rs. ${Math.abs(roundOffAmount).toLocaleString()}`}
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
              {roundOffAmount !== 0 && (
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
          <Text style={styles.grandTotalAmount}>Rs. {Math.round(cartTotal).toLocaleString()}</Text>
        </View>

        <TouchableOpacity
          style={[
            styles.issueTicketBtn,
            (cart.length === 0 || (paymentMethod === 'reference' && !selectedRefHeadId)) && styles.issueTicketBtnDisabled,
          ]}
          onPress={handleIssueTicket}
          disabled={cart.length === 0}
          activeOpacity={0.88}
        >
          <Ionicons name={paymentMethod === 'reference' ? 'ribbon' : 'print'} size={17} color="#24050A" />
          <Text style={styles.issueTicketBtnText}>
            {cart.length === 0
              ? 'Select Rides to Issue Ticket'
              : paymentMethod === 'reference'
                ? `Save Reference Ticket (Rs. ${Math.round(cartTotal).toLocaleString()})`
                : `Issue Ticket & Print (Rs. ${Math.round(cartTotal).toLocaleString()})`}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  if (systemSettings.enablePlayland === false) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
        <Ionicons name="lock-closed-outline" size={52} color="#B45309" style={{ marginBottom: 12 }} />
        <Text style={{ fontSize: 20, fontWeight: '900', color: BRAND.burgundy, textAlign: 'center', marginBottom: 6 }}>
          Playland Hub Disabled
        </Text>
        <Text style={{ fontSize: 13.5, color: BRAND.textMuted, textAlign: 'center', maxWidth: 420 }}>
          Enable &quot;Playland Hub Module&quot; in Admin Settings to activate Playland ticketing.
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, embeddedInAdmin && styles.containerEmbedded]}>
      {/* Standalone Counter Compact Sub-Bar (Hidden when embedded inside Admin Hub to avoid double header!) */}
      {!embeddedInAdmin && (
        <View style={styles.standaloneSubBar}>
          <View style={styles.bannerLeft}>
            {canReturnToAdminHub && (
              <TouchableOpacity
                style={styles.backHubBtn}
                onPress={() => router.push('/admin/playland')}
                activeOpacity={0.8}
              >
                <Ionicons name="arrow-back" size={14} color={BRAND.burgundy} />
                <Text style={styles.backHubBtnText}>Admin Hub</Text>
              </TouchableOpacity>
            )}
            <View>
              <Text style={styles.standaloneTitle}>Playland Ticketing Counter</Text>
              <Text style={styles.standaloneSub}>Sultan Wonder Land • Rides, VR & Kids Zone POS</Text>
            </View>
          </View>

          <View style={styles.bannerRight}>
            <View style={styles.todayPillLight}>
              <Ionicons name="sparkles" size={14} color="#B45309" />
              <Text style={styles.todayPillLightText}>
                Today: <Text style={{ color: BRAND.burgundy, fontWeight: '900' }}>Rs. {Math.round(todayMetrics.todaySales).toLocaleString()}</Text> ({todayMetrics.todayCount})
              </Text>
            </View>

            <TouchableOpacity style={styles.actionBtnGold} onPress={() => setShowHistoryModal(true)} activeOpacity={0.85}>
              <Ionicons name="receipt-outline" size={15} color="#24050A" />
              <Text style={styles.actionBtnGoldText}>Tickets ({tickets.length})</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.actionBtnLight} onPress={() => setShowCustomersModal(true)} activeOpacity={0.85}>
              <Ionicons name="people-outline" size={15} color={BRAND.burgundy} />
              <Text style={styles.actionBtnLightText}>Families ({customers.length})</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Main Responsive Split Layout */}
      {isDesktop ? (
        <View style={[styles.layoutDesktop, embeddedInAdmin && styles.layoutDesktopEmbedded]}>
          <View style={styles.leftColumnWrap}>
            {embeddedInAdmin ? (
              <View style={styles.embeddedColumnInner}>{renderServicesSection()}</View>
            ) : (
              <ScrollView style={styles.leftColumn} contentContainerStyle={styles.leftColumnContent} showsVerticalScrollIndicator>
                {renderServicesSection()}
              </ScrollView>
            )}
          </View>

          <View style={[styles.rightColumnWrap, embeddedInAdmin && { backgroundColor: 'transparent' }]}>
            {embeddedInAdmin ? (
              <View style={{ gap: 12 }}>
                {renderCustomerPanel()}
                {renderTicketBillPanel()}
              </View>
            ) : (
              <ScrollView style={styles.rightColumn} contentContainerStyle={styles.rightColumnContent} showsVerticalScrollIndicator>
                {renderCustomerPanel()}
                {renderTicketBillPanel()}
              </ScrollView>
            )}
          </View>
        </View>
      ) : (
        <View style={embeddedInAdmin ? { gap: 12 } : undefined}>
          {embeddedInAdmin ? (
            <>
              <View style={{ gap: 12 }}>{renderServicesSection()}</View>
              <View style={{ gap: 12 }}>
                {renderCustomerPanel()}
                {renderTicketBillPanel()}
              </View>
            </>
          ) : (
            <ScrollView style={styles.layoutMobileScroll} contentContainerStyle={styles.layoutMobileContent} showsVerticalScrollIndicator>
              <View style={styles.leftColumnMobile}>{renderServicesSection()}</View>
              <View style={styles.rightColumnMobile}>
                {renderCustomerPanel()}
                {renderTicketBillPanel()}
              </View>
            </ScrollView>
          )}
        </View>
      )}

      {/* Modal: Scrollable Thermal Ticket Receipt */}
      {completedTicket && (
        <Modal visible={!!completedTicket} transparent animationType="fade" onRequestClose={() => setCompletedTicket(null)}>
          <View style={styles.modalBackdrop}>
            <View style={styles.receiptCardModal}>
              <View style={styles.modalHeaderBar}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="checkmark-circle" size={21} color="#6EE7B7" />
                  <Text style={styles.modalHeaderTitle}>Ticket Issued Successfully!</Text>
                </View>
                <TouchableOpacity onPress={() => setCompletedTicket(null)}>
                  <Ionicons name="close" size={22} color={BRAND.goldLight} />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 440, padding: 16 }} showsVerticalScrollIndicator={false}>
                <View style={styles.thermalPaper}>
                  <Image
                    source={{ uri: SULTAN_LOGO_BASE64 }}
                    style={{ width: 96, height: 88, alignSelf: 'center', marginBottom: 4 }}
                    resizeMode="contain"
                  />
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#000', textAlign: 'center', marginBottom: 2 }}>
                    جہاں ہر مہمان ہے سلطان
                  </Text>
                  <Text style={styles.thermalBrandName}>SULTAN PLAYLAND HUB</Text>
                  <Text style={styles.thermalBrandSub}>Official Kids & Rides Ticket</Text>
                  <View style={styles.thermalDivider} />

                  <View style={styles.thermalLine}>
                    <Text style={styles.thermalLabelText}>TICKET #:</Text>
                    <Text style={styles.thermalValueBold}>{completedTicket.ticketCode}</Text>
                  </View>
                  <View style={styles.thermalLine}>
                    <Text style={styles.thermalLabelText}>DATE & TIME:</Text>
                    <Text style={styles.thermalValueText}>
                      {new Date(completedTicket.issuedAt).toLocaleString('en-PK')}
                    </Text>
                  </View>
                  <View style={styles.thermalLine}>
                    <Text style={styles.thermalLabelText}>CHILD / GUEST:</Text>
                    <Text style={styles.thermalValueBold}>
                      {completedTicket.childName} {completedTicket.childAge ? `(${completedTicket.childAge})` : ''}
                    </Text>
                  </View>
                  {completedTicket.parentPhone && completedTicket.parentPhone !== 'N/A' && (
                    <View style={styles.thermalLine}>
                      <Text style={styles.thermalLabelText}>PHONE:</Text>
                      <Text style={styles.thermalValueText}>{completedTicket.parentPhone}</Text>
                    </View>
                  )}
                  <View style={styles.thermalLine}>
                    <Text style={styles.thermalLabelText}>WRISTBAND:</Text>
                    <Text style={styles.thermalValueText}>{completedTicket.wristbandColor || 'Gold'}</Text>
                  </View>
                  <View style={styles.thermalLine}>
                    <Text style={styles.thermalLabelText}>CASHIER:</Text>
                    <Text style={styles.thermalValueText}>{completedTicket.issuedBy}</Text>
                  </View>

                  <View style={styles.thermalDivider} />
                  <Text style={styles.thermalSectionTitle}>PURCHASED RIDES & SERVICES:</Text>

                  {(completedTicket.items || []).map((it, idx) => (
                    <View key={idx} style={styles.thermalLine}>
                      <Text style={styles.thermalValueText}>
                        {it.name} {it.variantName ? `(${it.variantName})` : ''} x{it.qty}
                      </Text>
                      <Text style={styles.thermalValueBold}>
                        Rs. {Math.round((it.price || 0) * (it.qty || 1)).toLocaleString()}
                      </Text>
                    </View>
                  ))}

                  <View style={styles.thermalDivider} />
                  {Number(completedTicket.roundOff || 0) !== 0 && (
                    <>
                      <View style={styles.thermalLine}>
                        <Text style={styles.thermalLabelText}>SUB TOTAL:</Text>
                        <Text style={styles.thermalValueText}>
                          Rs. {Math.round(completedTicket.subTotal || completedTicket.totalAmount || 0).toLocaleString()}
                        </Text>
                      </View>
                      <View style={styles.thermalLine}>
                        <Text style={styles.thermalLabelText}>ROUND OFF:</Text>
                        <Text style={styles.thermalValueBold}>
                          {Number(completedTicket.roundOff || 0) < 0 ? '- ' : '+ '}Rs. {Math.abs(Number(completedTicket.roundOff || 0)).toLocaleString()}
                        </Text>
                      </View>
                    </>
                  )}
                  <View style={styles.thermalLine}>
                    <Text style={styles.thermalTotalTitle}>TOTAL PAYABLE:</Text>
                    <Text style={styles.thermalTotalTitle}>
                      Rs. {Math.round(completedTicket.totalAmount || 0).toLocaleString()}
                    </Text>
                  </View>
                  <View style={styles.thermalLine}>
                    <Text style={styles.thermalLabelText}>PAYMENT METHOD:</Text>
                    <Text style={styles.thermalValueBold}>
                      {completedTicket.paymentMethod === 'reference'
                        ? `REFERENCE (${completedTicket.referenceHeadName || 'Account'})`
                        : (completedTicket.paymentMethod || 'cash').toUpperCase()}
                    </Text>
                  </View>

                  {completedTicket.referenceHeadName && (
                    <View style={styles.thermalRefBox}>
                      <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#78350F' }}>
                        REFERENCE: {completedTicket.referenceHeadName}
                      </Text>
                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#B45309', marginTop: 2 }}>
                        STATUS: {completedTicket.referencePaymentStatus === 'paid' ? 'PAID' : 'REFERENCE PENDING (UNPAID)'}
                      </Text>
                    </View>
                  )}

                  <View style={styles.thermalDivider} />
                  <Text style={styles.thermalFooterNote}>
                    Please wear wristband at all times. Valid for today only at Sultan Playland.
                  </Text>
                </View>
              </ScrollView>

              <View style={styles.receiptModalActions}>
                <TouchableOpacity style={styles.printReceiptBtn} onPress={() => printPlaylandTicketSlip(completedTicket)}>
                  <Ionicons name="print" size={17} color="#24050A" />
                  <Text style={styles.printReceiptBtnText}>Print Thermal Slip</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.nextCustomerBtn} onPress={() => setCompletedTicket(null)}>
                  <Text style={styles.nextCustomerBtnText}>Next Family</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      )}

      {/* Modal: Recent Tickets */}
      {showHistoryModal && (
        <Modal visible={showHistoryModal} transparent animationType="fade" onRequestClose={() => setShowHistoryModal(false)}>
          <View style={styles.modalBackdrop}>
            <View style={styles.whitePopupCard}>
              <View style={styles.modalHeaderBar}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="receipt" size={18} color={BRAND.goldLight} />
                  <Text style={styles.modalHeaderTitle}>Recent Playland Tickets ({tickets.length})</Text>
                </View>
                <TouchableOpacity onPress={() => setShowHistoryModal(false)}>
                  <Ionicons name="close" size={22} color={BRAND.goldLight} />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 450, padding: 14 }}>
                {tickets.length === 0 ? (
                  <Text style={{ textAlign: 'center', color: BRAND.textMuted, paddingVertical: 24 }}>
                    No tickets issued yet.
                  </Text>
                ) : (
                  tickets.map((t) => (
                    <View key={t.id} style={styles.historyCardItem}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Text style={styles.hCode}>{t.ticketCode}</Text>
                          <Text style={styles.hTime}>
                            {new Date(t.issuedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </Text>
                          {(t.paymentMethod === 'reference' || t.referenceHeadName) && (
                            <View style={{ backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#F59E0B', borderRadius: 5, paddingHorizontal: 6, paddingVertical: 1.5 }}>
                              <Text style={{ fontSize: 10, fontWeight: '900', color: '#92400E' }}>
                                REF: {t.referenceHeadName || 'Account'} ({t.referencePaymentStatus === 'paid' ? 'PAID' : 'PENDING'})
                              </Text>
                            </View>
                          )}
                        </View>
                        <Text style={styles.hChild}>
                          {t.childName} ({t.parentPhone || 'No Phone'})
                        </Text>
                        <Text style={styles.hItems}>
                          {(t.items || []).map((it) => `${it.name} (${it.variantName || 'Std'}) x${it.qty}`).join(', ')}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 5 }}>
                        <Text style={styles.hAmount}>Rs. {Math.round(t.totalAmount || 0).toLocaleString()}</Text>
                        <TouchableOpacity
                          style={styles.reprintPill}
                          onPress={() => {
                            setShowHistoryModal(false);
                            setCompletedTicket(t);
                          }}
                        >
                          <Ionicons name="print-outline" size={13} color="#24050A" />
                          <Text style={styles.reprintPillText}>Reprint</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ))
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}

      {/* Modal: Families CRM */}
      {showCustomersModal && (
        <Modal visible={showCustomersModal} transparent animationType="fade" onRequestClose={() => setShowCustomersModal(false)}>
          <View style={styles.modalBackdrop}>
            <View style={styles.whitePopupCard}>
              <View style={styles.modalHeaderBar}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="people" size={18} color={BRAND.goldLight} />
                  <Text style={styles.modalHeaderTitle}>Registered Families ({customers.length})</Text>
                </View>
                <TouchableOpacity onPress={() => setShowCustomersModal(false)}>
                  <Ionicons name="close" size={22} color={BRAND.goldLight} />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 450, padding: 14 }}>
                {customers.length === 0 ? (
                  <Text style={{ textAlign: 'center', color: BRAND.textMuted, paddingVertical: 24 }}>
                    No registered families yet. Enter a parent phone when issuing a ticket to auto-save.
                  </Text>
                ) : (
                  customers.map((c) => (
                    <TouchableOpacity
                      key={c.id}
                      style={styles.customerRowItem}
                      onPress={() => {
                        handleSelectCustomer(c);
                        setShowCustomersModal(false);
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.cName}>{c.childName}</Text>
                        <Text style={styles.cPhone}>
                          Parent: {c.parentName ? `${c.parentName} • ` : ''}
                          {c.parentPhone}
                        </Text>
                      </View>
                      <View style={styles.cVisitsBadge}>
                        <Text style={styles.cVisitsText}>{c.totalVisits} Visits</Text>
                      </View>
                    </TouchableOpacity>
                  ))
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}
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
  standaloneSubBar: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderColor: BRAND.border,
    flexWrap: 'wrap',
    gap: 10,
  },
  bannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  backHubBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: BRAND.burgundyLight,
    borderWidth: 1,
    borderColor: '#FBCFE8',
  },
  backHubBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  standaloneTitle: {
    fontSize: 17,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  standaloneSub: {
    fontSize: 11.5,
    color: BRAND.textSecondary,
    fontWeight: '600',
  },
  bannerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  todayPillLight: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    gap: 5,
  },
  todayPillLightText: {
    color: '#92400E',
    fontSize: 12,
    fontWeight: '700',
  },
  actionBtnGold: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: BRAND.gold,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  actionBtnGoldText: {
    color: '#24050A',
    fontSize: 12,
    fontWeight: '900',
  },
  actionBtnLight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  actionBtnLightText: {
    color: BRAND.burgundy,
    fontSize: 12,
    fontWeight: '800',
  },
  layoutDesktop: {
    flex: 1,
    flexDirection: 'row',
    overflow: 'hidden',
  },
  layoutDesktopEmbedded: {
    flex: undefined,
    overflow: 'visible',
    gap: 14,
    alignItems: 'flex-start',
  },
  leftColumnWrap: {
    flex: 1.5,
  },
  rightColumnWrap: {
    flex: 1,
    maxWidth: 440,
    minWidth: 320,
    backgroundColor: '#F1F5F9',
  },
  embeddedColumnInner: {
    gap: 12,
  },
  leftColumn: {
    flex: 1,
    borderRightWidth: 1,
    borderRightColor: BRAND.border,
    backgroundColor: BRAND.bg,
  },
  leftColumnContent: {
    padding: 16,
    paddingBottom: 40,
    gap: 12,
  },
  rightColumn: {
    flex: 1,
  },
  rightColumnContent: {
    padding: 14,
    paddingBottom: 40,
    gap: 12,
  },
  layoutMobileScroll: {
    flex: 1,
    backgroundColor: BRAND.bg,
  },
  layoutMobileContent: {
    paddingBottom: 36,
  },
  leftColumnMobile: {
    padding: 12,
    gap: 12,
  },
  rightColumnMobile: {
    padding: 12,
    gap: 12,
  },
  catalogFilterCard: {
    backgroundColor: BRAND.cardBg,
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: BRAND.border,
    gap: 9,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: BRAND.textPrimary,
    padding: 0,
  },
  catTabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  catTabPillActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.gold,
  },
  catTabText: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.burgundy,
  },
  catTabTextActive: {
    color: BRAND.goldLight,
    fontWeight: '800',
  },
  emptyCatalogCard: {
    backgroundColor: BRAND.cardBg,
    borderRadius: 12,
    padding: 32,
    borderWidth: 1,
    borderColor: BRAND.border,
    alignItems: 'center',
  },
  servicesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  serviceCard: {
    width: '100%',
    backgroundColor: BRAND.cardBg,
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 13,
    padding: 13,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
  serviceCardTwoCol: {
    width: '48.6%',
    flexGrow: 1,
    minWidth: 260,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  serviceIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serviceCardTitle: {
    fontSize: 15,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  serviceMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 3,
  },
  categoryBadge: {
    backgroundColor: BRAND.burgundyLight,
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  categoryBadgeText: {
    fontSize: 9.5,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  ageText: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    fontWeight: '600',
  },
  variantsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  variantButton: {
    flex: 1,
    minWidth: 115,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 9,
  },
  variantButtonSelected: {
    backgroundColor: '#FFFBEB',
    borderColor: BRAND.gold,
  },
  vName: {
    fontSize: 11.5,
    fontWeight: '700',
    color: BRAND.textSecondary,
  },
  vNameSelected: {
    color: BRAND.burgundy,
    fontWeight: '800',
  },
  vPrice: {
    fontSize: 13.5,
    fontWeight: '900',
    color: BRAND.burgundy,
    marginTop: 1,
  },
  vPriceSelected: {
    color: '#B45309',
  },
  vAddCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: BRAND.gold,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 6,
  },
  vBadgeCount: {
    backgroundColor: BRAND.burgundy,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 8,
    marginLeft: 6,
  },
  vBadgeCountText: {
    color: BRAND.goldLight,
    fontSize: 11.5,
    fontWeight: '900',
  },
  whitePanel: {
    backgroundColor: BRAND.cardBg,
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 13,
    padding: 13,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
  panelHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 9,
  },
  panelTitle: {
    fontSize: 14.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  panelOptional: {
    fontSize: 11,
    color: BRAND.textMuted,
    fontWeight: '700',
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
  },
  cleanInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12.5,
    color: BRAND.textPrimary,
  },
  suggestionsCard: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: BRAND.gold,
    borderRadius: 8,
    padding: 8,
    marginTop: 6,
  },
  suggestionsHeading: {
    fontSize: 11,
    fontWeight: '800',
    color: '#92400E',
    marginBottom: 4,
  },
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
    gap: 6,
  },
  suggestionMainText: {
    fontSize: 12.5,
    color: BRAND.textPrimary,
    fontWeight: '700',
    flex: 1,
  },
  suggestionVisitsText: {
    fontSize: 11,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  wristbandSelectorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 9,
    paddingTop: 9,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    flexWrap: 'wrap',
    gap: 6,
  },
  wristbandLabel: {
    fontSize: 12,
    color: BRAND.textSecondary,
    fontWeight: '700',
  },
  colorDotsWrap: {
    flexDirection: 'row',
    gap: 8,
  },
  colorCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
  },
  colorCircleActive: {
    borderWidth: 3,
    borderColor: BRAND.textPrimary,
  },
  clearBtnText: {
    color: '#DC2626',
    fontSize: 12,
    fontWeight: '800',
  },
  emptyBillBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 20,
  },
  emptyBillHeader: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.textSecondary,
    marginTop: 6,
  },
  emptyBillText: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    textAlign: 'center',
    marginTop: 2,
    maxWidth: 240,
  },
  billItemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 8,
    padding: 8,
    gap: 8,
  },
  billItemTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  billItemSub: {
    fontSize: 11,
    color: BRAND.textMuted,
    marginTop: 1,
  },
  stepperWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#E2E8F0',
    borderRadius: 6,
  },
  stepperBtn: {
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  stepperValue: {
    fontSize: 12.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
    paddingHorizontal: 4,
  },
  billItemTotal: {
    fontSize: 13.5,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  checkoutFooter: {
    borderTopWidth: 1,
    borderTopColor: BRAND.border,
    paddingTop: 10,
    marginTop: 6,
  },
  payOptionLabel: {
    fontSize: 11.5,
    fontWeight: '800',
    color: BRAND.textSecondary,
    marginBottom: 6,
  },
  paymentButtonGroup: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 10,
  },
  payMethodBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  payMethodBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.gold,
  },
  payMethodText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: BRAND.textSecondary,
  },
  payMethodTextActive: {
    color: BRAND.goldLight,
  },
  referenceBox: {
    backgroundColor: '#FFFBEB',
    borderRadius: 10,
    padding: 9,
    borderWidth: 1.5,
    borderColor: '#F59E0B',
    marginBottom: 10,
  },
  refChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  refChipActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.gold,
  },
  refChipText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  summaryLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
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
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  roundOffBtnActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  roundOffBtnText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  roundOffClearMini: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundOffChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  roundOffChipText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#334155',
  },
  grandTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  grandTotalLabel: {
    fontSize: 13.5,
    fontWeight: '900',
    color: BRAND.textPrimary,
  },
  grandTotalAmount: {
    fontSize: 21,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  issueTicketBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: BRAND.gold,
    paddingVertical: 13,
    borderRadius: 10,
    shadowColor: BRAND.gold,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  issueTicketBtnDisabled: {
    opacity: 0.45,
  },
  issueTicketBtnText: {
    fontSize: 14,
    fontWeight: '900',
    color: '#24050A',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  receiptCardModal: {
    width: '100%',
    maxWidth: 430,
    maxHeight: '90%',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: BRAND.gold,
    overflow: 'hidden',
  },
  whitePopupCard: {
    width: '100%',
    maxWidth: 540,
    maxHeight: '88%',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: BRAND.gold,
    overflow: 'hidden',
  },
  modalHeaderBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 13,
    backgroundColor: BRAND.burgundy,
  },
  modalHeaderTitle: {
    fontSize: 15.5,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  thermalPaper: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    padding: 16,
  },
  thermalBrandName: {
    fontSize: 16,
    fontWeight: '900',
    textAlign: 'center',
    color: BRAND.burgundy,
  },
  thermalBrandSub: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    textAlign: 'center',
    marginTop: 2,
    fontWeight: '600',
  },
  thermalDivider: {
    height: 1,
    backgroundColor: '#CBD5E1',
    marginVertical: 9,
  },
  thermalLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
    gap: 8,
  },
  thermalLabelText: {
    fontSize: 11.5,
    color: BRAND.textMuted,
    fontWeight: '700',
  },
  thermalValueText: {
    fontSize: 12,
    color: BRAND.textPrimary,
  },
  thermalValueBold: {
    fontSize: 12,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  thermalSectionTitle: {
    fontSize: 11.5,
    fontWeight: '900',
    color: BRAND.burgundy,
    marginBottom: 6,
  },
  thermalTotalTitle: {
    fontSize: 16.5,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  thermalRefBox: {
    marginTop: 6,
    padding: 7,
    borderRadius: 7,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#F59E0B',
    alignItems: 'center',
  },
  thermalFooterNote: {
    fontSize: 11,
    color: BRAND.textMuted,
    textAlign: 'center',
    marginTop: 4,
  },
  receiptModalActions: {
    flexDirection: 'row',
    gap: 10,
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: BRAND.border,
    backgroundColor: '#F8FAFC',
  },
  printReceiptBtn: {
    flex: 1.2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: BRAND.gold,
    paddingVertical: 12,
    borderRadius: 9,
  },
  printReceiptBtnText: {
    fontSize: 13.5,
    fontWeight: '900',
    color: '#24050A',
  },
  nextCustomerBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E2E8F0',
    paddingVertical: 12,
    borderRadius: 9,
  },
  nextCustomerBtnText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  historyCardItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 10,
    padding: 11,
    marginBottom: 9,
    gap: 10,
  },
  hCode: {
    fontSize: 14,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  hTime: {
    fontSize: 12,
    color: BRAND.textMuted,
  },
  hChild: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
    marginTop: 2,
  },
  hItems: {
    fontSize: 12,
    color: BRAND.textSecondary,
    marginTop: 2,
  },
  hAmount: {
    fontSize: 15,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  reprintPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.gold,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    gap: 4,
  },
  reprintPillText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#24050A',
  },
  customerRowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: BRAND.border,
    borderRadius: 10,
    padding: 12,
    marginBottom: 9,
  },
  cName: {
    fontSize: 14.5,
    fontWeight: '800',
    color: BRAND.textPrimary,
  },
  cPhone: {
    fontSize: 12,
    color: BRAND.textSecondary,
    marginTop: 2,
  },
  cVisitsBadge: {
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 7,
  },
  cVisitsText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400E',
  },
});
