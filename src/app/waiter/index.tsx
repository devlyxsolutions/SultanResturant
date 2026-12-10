import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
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
import { SafeAreaView } from 'react-native-safe-area-context';
import SyncStatusBadge from '../../components/SyncStatusBadge';
import { getTableFloor, sortFloors } from '../../constants/floors';
import { forceSyncNow, getActiveServerHttpUrl } from '../../services/syncService';
import { useAuthStore, useRestaurantStore } from '../../store';
import type { Table } from '../../store/restaurantStore';
import { useShiftStore } from '../../store/shiftStore';
import { findActiveStaffMember } from '../../utils/orderTakerScope';
import { formatOrderClockTime, resolveTableOrderTakenAt } from '../../utils/tableOrderTime';

const FLOOR_CHANGE_PRESETS = [
  { id: 'floor_manager', label: 'Floor Manager ke kehne pe', short: 'Floor Manager', icon: 'person-circle-outline' as const },
  { id: 'general_manager', label: 'G. Manager ke kehne pe', short: 'G. Manager', icon: 'briefcase-outline' as const },
  { id: 'admin', label: 'Admin ke kehne pe', short: 'Admin', icon: 'shield-checkmark-outline' as const },
  { id: 'owner', label: 'Owner ke kehne pe', short: 'Owner', icon: 'ribbon-outline' as const },
];

type MinimalStatusFilter = 'all' | 'available' | 'occupied';

interface TableCardItem {
  table: Table;
  isOccupied: boolean;
  isBilled: boolean;
  billAmount: number;
  itemsCount: number;
  orderTimeText: string;
}

const CleanTableCard = memo(function CleanTableCard({
  item,
  onPress,
}: {
  item: TableCardItem;
  onPress: (tableId: string) => void;
}) {
  const { table, isOccupied, isBilled, billAmount, itemsCount, orderTimeText } = item;

  const accentColor = isBilled ? '#D97706' : isOccupied ? '#52171B' : '#059669';
  const cardBg = isBilled ? '#FFFBEB' : isOccupied ? '#FDF2F4' : '#FFFFFF';
  const borderColor = isBilled ? '#F59E0B' : isOccupied ? '#E9A8B3' : '#BBF7D0';
  const badgeBg = isBilled ? '#FEF3C7' : isOccupied ? '#FCE7EB' : '#DCFCE7';
  const badgeTextColor = isBilled ? '#B45309' : isOccupied ? '#7F1D1D' : '#166534';
  const statusLabel = isBilled ? 'Bill Ready' : isOccupied ? 'Occupied' : 'Available';

  return (
    <TouchableOpacity
      style={[styles.tableCard, { backgroundColor: cardBg, borderColor }]}
      onPress={() => onPress(table.id)}
      activeOpacity={0.78}
    >
      <View style={[styles.tableCardAccent, { backgroundColor: accentColor }]} />

      <View style={styles.tableCardBody}>
        <Text style={styles.tableNameText} numberOfLines={1}>
          {table.name}
        </Text>

        <View style={[styles.statusPill, { backgroundColor: badgeBg }]}>
          <View style={[styles.statusDot, { backgroundColor: accentColor }]} />
          <Text style={[styles.statusPillText, { color: badgeTextColor }]}>{statusLabel}</Text>
        </View>

        {isOccupied || isBilled ? (
          <View style={styles.billReadOnlyBox}>
            <Text style={styles.billReadOnlyAmount} numberOfLines={1}>
              Rs. {Math.round(billAmount).toLocaleString()}
            </Text>
            {itemsCount > 0 && (
              <Text style={styles.billReadOnlyItems}>
                {itemsCount} {itemsCount === 1 ? 'item' : 'items'}
              </Text>
            )}
            {orderTimeText ? (
              <View style={[styles.orderTimePill, isBilled && styles.orderTimePillBilled]}>
                <Ionicons
                  name="time-outline"
                  size={12}
                  color={isBilled ? '#B45309' : '#7F1D1D'}
                />
                <Text
                  style={[styles.orderTimePillText, isBilled && styles.orderTimePillTextBilled]}
                  numberOfLines={1}
                >
                  Order: {orderTimeText}
                </Text>
              </View>
            ) : null}
          </View>
        ) : (
          <Text style={styles.tapToOrderText}>Tap to Order</Text>
        )}
      </View>
    </TouchableOpacity>
  );
});

export default function OrderTakerScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const numColumns = width < 480 ? 2 : width < 760 ? 3 : width < 1080 ? 4 : 5;

  // Lightweight targeted store subscriptions
  const tables = useRestaurantStore((s) => s.tables);
  const tickets = useRestaurantStore((s) => s.tickets);
  const staff = useRestaurantStore((s) => s.staff);
  const dynamicFloors = useRestaurantStore((s) => s.floors);
  const operationalDayStartAt = useRestaurantStore((s) => s.operationalDayStartAt) || 0;
  const activeShiftId = useShiftStore((s) => s.activeShiftId);
  const shifts = useShiftStore((s) => s.shifts);
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  const handleLogoutPress = () => {
    const doLogout = () => {
      logout();
      router.replace('/' as any);
    };
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm('Logout karna chahte hain?')) {
        doLogout();
      }
      return;
    }
    Alert.alert('Logout • لاگ آؤٹ', 'Kya aap logout karna chahte hain?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Logout', style: 'destructive', onPress: doLogout },
    ]);
  };

  const currentStaff = useMemo(() => findActiveStaffMember(user, staff || []), [user, staff]);
  const staffDisplayName = currentStaff?.name || user?.name || 'Order Taker';
  const staffStorageKey = currentStaff?.id || user?.staffId || user?.username || user?.id || 'waiter';

  // Active shift record & scope key (changes whenever a new shift starts!)
  const activeShift = useMemo(
    () => (shifts || []).find((sh) => sh && sh.id === activeShiftId && sh.status === 'open') || null,
    [shifts, activeShiftId]
  );

  const todayKey = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }, []);

  const shiftScopeId = activeShiftId || (operationalDayStartAt ? `day_${operationalDayStartAt}` : `date_${todayKey}`);
  const floorStorageKey = `@sultan_ot_shift_floor::${staffStorageKey}::${shiftScopeId}`;

  // Available floors from store/tables
  const allFloors = useMemo(() => {
    const configured = (dynamicFloors || []).map((f) => String(f?.name || '').trim()).filter(Boolean);
    if (configured.length > 0) return sortFloors(Array.from(new Set(configured)));
    const discovered = Array.from(new Set((tables || []).map((t) => getTableFloor(t)).filter(Boolean)));
    return sortFloors(discovered);
  }, [dynamicFloors, tables]);

  // Floor table counts for clear selection UI
  const floorCounts = useMemo(() => {
    const map: Record<string, { total: number; occupied: number }> = {};
    for (const t of tables || []) {
      if (!t) continue;
      const fl = getTableFloor(t);
      if (!map[fl]) map[fl] = { total: 0, occupied: 0 };
      map[fl].total += 1;
      if (t.status === 'occupied' || t.status === 'billed') map[fl].occupied += 1;
    }
    return map;
  }, [tables]);

  // Selected floor for THIS shift
  const [selectedFloor, setSelectedFloor] = useState<string>('');
  const [floorHydratedKey, setFloorHydratedKey] = useState<string>('');
  const [showShiftFloorModal, setShowShiftFloorModal] = useState(false);

  // Floor Change Reason Modal
  const [showChangeFloorModal, setShowChangeFloorModal] = useState(false);
  const [changeTargetFloor, setChangeTargetFloor] = useState<string>('');
  const [changeReasonPreset, setChangeReasonPreset] = useState<string>('');
  const [changeReasonText, setChangeReasonText] = useState<string>('');
  const [changeReasonError, setChangeReasonError] = useState<string>('');

  // Minimal filters: ONLY All / Available / Occupied + simple table search
  const [statusFilter, setStatusFilter] = useState<MinimalStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Hydrate selected floor per shift — if new shift started, automatically ask Order Taker to select floor!
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(floorStorageKey)
      .then((saved) => {
        if (cancelled) return;
        const cleanSaved = String(saved || '').trim();
        if (cleanSaved && (allFloors.length === 0 || allFloors.some((f) => f.toLowerCase() === cleanSaved.toLowerCase()))) {
          const matched = allFloors.find((f) => f.toLowerCase() === cleanSaved.toLowerCase()) || cleanSaved;
          setSelectedFloor(matched);
          setShowShiftFloorModal(false);
        } else {
          setSelectedFloor('');
          setShowShiftFloorModal(true);
        }
        setFloorHydratedKey(floorStorageKey);
      })
      .catch(() => {
        if (!cancelled) {
          setSelectedFloor('');
          setShowShiftFloorModal(true);
          setFloorHydratedKey(floorStorageKey);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [floorStorageKey, allFloors]);

  const handleSelectInitialShiftFloor = async (floorName: string) => {
    setSelectedFloor(floorName);
    setShowShiftFloorModal(false);
    try {
      await AsyncStorage.setItem(floorStorageKey, floorName);
    } catch {}
  };

  const handleOpenChangeFloorModal = () => {
    const otherFloor = allFloors.find((f) => f.toLowerCase() !== selectedFloor.toLowerCase()) || '';
    setChangeTargetFloor(otherFloor);
    setChangeReasonPreset('');
    setChangeReasonText('');
    setChangeReasonError('');
    setShowChangeFloorModal(true);
  };

  const handleConfirmFloorChange = async () => {
    if (!changeTargetFloor) {
      setChangeReasonError('Pehle naya floor select karein.');
      return;
    }
    const presetObj = FLOOR_CHANGE_PRESETS.find((p) => p.id === changeReasonPreset);
    const customTxt = changeReasonText.trim();
    if (!presetObj && !customTxt) {
      setChangeReasonError('Floor change karne ki wajah select karein ya neeche likhein.');
      return;
    }

    const combinedReason = [presetObj?.label || '', customTxt].filter(Boolean).join(' — ');
    const previousFloor = selectedFloor || 'Unassigned';

    setSelectedFloor(changeTargetFloor);
    setShowChangeFloorModal(false);
    try {
      await AsyncStorage.setItem(floorStorageKey, changeTargetFloor);
    } catch {}

    // Fire-and-forget lightweight audit log to Master LAN Server (non-blocking)
    try {
      const base = getActiveServerHttpUrl().replace(/\/+$/, '');
      if (base) {
        fetch(`${base}/api/system-logs/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            logs: [
              {
                id: `flchg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                timestamp: Date.now(),
                category: 'STAFF',
                action: 'WAITER_FLOOR_CHANGE',
                actorName: staffDisplayName,
                actorRole: user?.role || 'waiter',
                summary: `${staffDisplayName} changed floor: ${previousFloor} -> ${changeTargetFloor} (${combinedReason})`,
                details: {
                  shiftId: shiftScopeId,
                  fromFloor: previousFloor,
                  toFloor: changeTargetFloor,
                  requestedBy: presetObj?.short || 'Custom',
                  reason: combinedReason,
                },
              },
            ],
          }),
        }).catch(() => {});
      }
    } catch {}
  };

  // Pre-compute active ticket items/totals + earliest KOT order timestamp per table in O(N) once
  const activeTicketTotalsByTable = useMemo(() => {
    const map = new Map<string, { total: number; itemsCount: number; earliestTimePlaced: number }>();
    for (const tk of tickets || []) {
      if (!tk || tk.isSettled || !tk.tableId) continue;
      if (tk.tableId === 'SETTLED-HISTORY' || tk.tableId === 'SETTLED-ORDER') continue;
      if (tk.isMinusKot || tk.kotType === 'MINUS') continue;
      const prev = map.get(tk.tableId) || { total: 0, itemsCount: 0, earliestTimePlaced: 0 };
      const tkTime = Number(tk.timePlaced || 0);
      if (Number.isFinite(tkTime) && tkTime > 0 && (prev.earliestTimePlaced === 0 || tkTime < prev.earliestTimePlaced)) {
        prev.earliestTimePlaced = tkTime;
      }
      for (const it of tk.items || []) {
        if (!it) continue;
        const q = Math.max(0, Number(it.qty || 1));
        prev.itemsCount += q;
        prev.total += q * Number(it.price || 0);
      }
      map.set(tk.tableId, prev);
    }
    return map;
  }, [tickets]);

  // Tables strictly belonging to the active selected floor
  const floorTables = useMemo<TableCardItem[]>(() => {
    if (!selectedFloor) return [];
    const targetLower = selectedFloor.toLowerCase();
    return (tables || [])
      .filter((t) => t && getTableFloor(t).toLowerCase() === targetLower)
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true }))
      .map((t) => {
        const tkInfo = activeTicketTotalsByTable.get(t.id);
        const orderItemsCount = Array.isArray(t.orders)
          ? t.orders.reduce((s, it) => s + Math.max(0, Number(it?.qty || 1)), 0)
          : 0;
        const orderSubTotal = Array.isArray(t.orders)
          ? t.orders.reduce((s, it) => s + Number(it?.price || 0) * Math.max(0, Number(it?.qty || 1)), 0)
          : 0;
        const isBilled = t.status === 'billed';
        const isOccupied = t.status === 'occupied' || isBilled || (tkInfo ? tkInfo.itemsCount > 0 : false) || orderItemsCount > 0;
        const billAmount = Math.max(Number(t.billTotal || 0), orderSubTotal, tkInfo?.total || 0);
        const itemsCount = Math.max(orderItemsCount, tkInfo?.itemsCount || 0);
        const orderTakenAt = isOccupied ? resolveTableOrderTakenAt(t, tkInfo?.earliestTimePlaced) : null;
        const orderTimeText = orderTakenAt ? formatOrderClockTime(orderTakenAt) : '';
        return { table: t, isOccupied, isBilled, billAmount, itemsCount, orderTimeText };
      });
  }, [tables, selectedFloor, activeTicketTotalsByTable]);

  const counts = useMemo(() => {
    let available = 0;
    let occupied = 0;
    for (const item of floorTables) {
      if (item.isOccupied) occupied += 1;
      else available += 1;
    }
    return { all: floorTables.length, available, occupied };
  }, [floorTables]);

  const visibleTables = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return floorTables.filter((item) => {
      if (statusFilter === 'available' && item.isOccupied) return false;
      if (statusFilter === 'occupied' && !item.isOccupied) return false;
      if (q && !String(item.table.name || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [floorTables, statusFilter, searchQuery]);

  const handleOpenTable = useCallback(
    (tableId: string) => {
      router.push(`/waiter/order/${tableId}` as any);
    },
    [router]
  );

  const handleManualRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await forceSyncNow();
    } finally {
      setTimeout(() => setIsRefreshing(false), 350);
    }
  };

  const renderTableCard = useCallback(
    ({ item }: { item: TableCardItem }) => <CleanTableCard item={item} onPress={handleOpenTable} />,
    [handleOpenTable]
  );

  const keyExtractor = useCallback((item: TableCardItem) => item.table.id, []);

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      {/* TOP BAR */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={styles.avatarBadge}>
            <Ionicons name="person" size={18} color="#F3D179" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.staffName} numberOfLines={1}>
              {staffDisplayName}
            </Text>
            <Text style={styles.shiftSub} numberOfLines={1}>
              {activeShift ? `${activeShift.shiftType} Shift` : 'Order Taker'}
            </Text>
          </View>
        </View>

        <View style={styles.headerRight}>
          {/* Active Floor Switcher Pill */}
          <TouchableOpacity
            style={styles.floorBadgeBtn}
            onPress={selectedFloor ? handleOpenChangeFloorModal : () => setShowShiftFloorModal(true)}
            activeOpacity={0.8}
          >
            <Ionicons name="business" size={15} color="#24050A" />
            <Text style={styles.floorBadgeText} numberOfLines={1}>
              {selectedFloor || 'Select Floor'}
            </Text>
            <Ionicons name="swap-horizontal" size={14} color="#24050A" />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.refreshBtn}
            onPress={() => void handleManualRefresh()}
            disabled={isRefreshing}
            activeOpacity={0.75}
          >
            {isRefreshing ? (
              <ActivityIndicator size="small" color="#F3D179" />
            ) : (
              <Ionicons name="refresh" size={18} color="#F3D179" />
            )}
          </TouchableOpacity>

          <SyncStatusBadge compact />

          <TouchableOpacity
            style={styles.logoutHeaderBtn}
            onPress={handleLogoutPress}
            activeOpacity={0.8}
          >
            <Ionicons name="log-out-outline" size={17} color="#FCA5A5" />
            {width >= 480 && <Text style={styles.logoutHeaderText}>Logout</Text>}
          </TouchableOpacity>
        </View>
      </View>

      {/* MINIMAL FILTERS BAR: ONLY ALL / AVAILABLE / OCCUPIED + SEARCH */}
      <View style={styles.filterBar}>
        <View style={styles.filterPillsRow}>
          {(
            [
              { key: 'all', label: `All (${counts.all})`, activeBg: '#52171B', activeTxt: '#F3D179' },
              { key: 'available', label: `Available (${counts.available})`, activeBg: '#059669', activeTxt: '#FFFFFF' },
              { key: 'occupied', label: `Occupied (${counts.occupied})`, activeBg: '#B45309', activeTxt: '#FFFFFF' },
            ] as const
          ).map((f) => {
            const active = statusFilter === f.key;
            return (
              <TouchableOpacity
                key={f.key}
                style={[
                  styles.filterPill,
                  active && { backgroundColor: f.activeBg, borderColor: f.activeBg },
                ]}
                onPress={() => setStatusFilter(f.key)}
                activeOpacity={0.8}
              >
                <Text style={[styles.filterPillText, active && { color: f.activeTxt }]}>
                  {f.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View style={styles.searchWrap}>
          <Ionicons name="search" size={16} color="#64748B" />
          <TextInput
            style={styles.searchInput}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search table #..."
            placeholderTextColor="#94A3B8"
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={17} color="#94A3B8" />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* CLEAN TABLES GRID */}
      {floorHydratedKey !== floorStorageKey ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color="#52171B" />
        </View>
      ) : !selectedFloor ? (
        <View style={styles.centerBox}>
          <Ionicons name="business-outline" size={46} color="#94A3B8" />
          <Text style={styles.emptyTitle}>Select Your Floor</Text>
          <TouchableOpacity
            style={styles.primaryGoldBtn}
            onPress={() => setShowShiftFloorModal(true)}
          >
            <Text style={styles.primaryGoldBtnText}>Choose Floor Now</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          key={`cols_${numColumns}`}
          data={visibleTables}
          renderItem={renderTableCard}
          keyExtractor={keyExtractor}
          numColumns={numColumns}
          contentContainerStyle={styles.gridContent}
          columnWrapperStyle={styles.gridRow}
          showsVerticalScrollIndicator={false}
          removeClippedSubviews={Platform.OS === 'android'}
          initialNumToRender={16}
          maxToRenderPerBatch={12}
          windowSize={5}
          ListEmptyComponent={
            <View style={styles.centerBox}>
              <Ionicons name="grid-outline" size={44} color="#CBD5E1" />
              <Text style={styles.emptyTitle}>No tables match filter</Text>
            </View>
          }
        />
      )}

      {/* ============================================================ */}
      {/* MODAL 1: NEW SHIFT FLOOR SELECTION (ON LOGIN / NEW SHIFT)    */}
      {/* ============================================================ */}
      <Modal
        visible={showShiftFloorModal && allFloors.length > 0}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (selectedFloor) setShowShiftFloorModal(false);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Ionicons name="business" size={24} color="#F3D179" />
              <View style={{ flex: 1 }}>
                <Text style={styles.modalHeaderTitle}>Select Your Floor</Text>
                <Text style={styles.modalHeaderSub}>
                  Apni shift ka floor select karein • اپنا فلور منتخب کریں
                </Text>
              </View>
            </View>

            <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ padding: 16, gap: 10 }}>
              {allFloors.map((fl) => {
                const stat = floorCounts[fl] || { total: 0, occupied: 0 };
                return (
                  <TouchableOpacity
                    key={fl}
                    style={styles.floorSelectOption}
                    onPress={() => void handleSelectInitialShiftFloor(fl)}
                    activeOpacity={0.8}
                  >
                    <View style={styles.floorSelectIconWrap}>
                      <Ionicons name="layers" size={22} color="#52171B" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.floorSelectTitle}>{fl}</Text>
                      <Text style={styles.floorSelectMeta}>
                        {stat.total} Tables • {stat.occupied} Occupied
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={22} color="#52171B" />
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ============================================================ */}
      {/* MODAL 2: FLOOR CHANGE REASON POPUP (4 ROLE BUTTONS + INPUT)  */}
      {/* ============================================================ */}
      <Modal
        visible={showChangeFloorModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowChangeFloorModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 500 }]}>
            <View style={styles.modalHeader}>
              <Ionicons name="swap-horizontal" size={22} color="#F3D179" />
              <View style={{ flex: 1 }}>
                <Text style={styles.modalHeaderTitle}>Change Floor • فلور تبدیل کریں</Text>
                <Text style={styles.modalHeaderSub}>
                  Current: {selectedFloor || 'None'} — Reason select kar ke confirm karein
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowChangeFloorModal(false)} style={{ padding: 4 }}>
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 500 }} contentContainerStyle={{ padding: 16, gap: 14 }}>
              {/* Step 1: Target Floor */}
              <View style={{ gap: 8 }}>
                <Text style={styles.fieldLabel}>1. Select New Floor (نیا فلور منتخب کریں)</Text>
                <View style={styles.chipGrid}>
                  {allFloors.map((fl) => {
                    const isCurrent = fl.toLowerCase() === selectedFloor.toLowerCase();
                    const isPicked = changeTargetFloor === fl;
                    return (
                      <TouchableOpacity
                        key={fl}
                        disabled={isCurrent}
                        onPress={() => {
                          setChangeTargetFloor(fl);
                          setChangeReasonError('');
                        }}
                        style={[
                          styles.choiceChip,
                          isPicked && styles.choiceChipActive,
                          isCurrent && { opacity: 0.45 },
                        ]}
                      >
                        <Text
                          style={[
                            styles.choiceChipText,
                            isPicked && styles.choiceChipTextActive,
                          ]}
                        >
                          {fl}{isCurrent ? ' (Current)' : ''}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* Step 2: Quick Reason Role Buttons */}
              <View style={{ gap: 8 }}>
                <Text style={styles.fieldLabel}>2. Kis ke kehne par floor change kar rahe hain?</Text>
                <View style={styles.reasonBtnGrid}>
                  {FLOOR_CHANGE_PRESETS.map((preset) => {
                    const active = changeReasonPreset === preset.id;
                    return (
                      <TouchableOpacity
                        key={preset.id}
                        onPress={() => {
                          setChangeReasonPreset(active ? '' : preset.id);
                          setChangeReasonError('');
                        }}
                        style={[styles.reasonBtn, active && styles.reasonBtnActive]}
                        activeOpacity={0.8}
                      >
                        <Ionicons
                          name={preset.icon}
                          size={18}
                          color={active ? '#F3D179' : '#52171B'}
                        />
                        <Text style={[styles.reasonBtnText, active && styles.reasonBtnTextActive]}>
                          {preset.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* Step 3: Text Box below quick buttons */}
              <View style={{ gap: 6 }}>
                <Text style={styles.fieldLabel}>3. Reason / Note (وجہ لکھیں)</Text>
                <TextInput
                  style={styles.reasonTextInput}
                  value={changeReasonText}
                  onChangeText={(txt) => {
                    setChangeReasonText(txt);
                    setChangeReasonError('');
                  }}
                  placeholder="Floor change karne ki wajah ya detail likhein..."
                  placeholderTextColor="#94A3B8"
                  multiline
                  numberOfLines={3}
                  textAlignVertical="top"
                />
              </View>

              {changeReasonError ? (
                <Text style={styles.errorText}>{changeReasonError}</Text>
              ) : null}

              <View style={styles.modalFooterRow}>
                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={() => setShowChangeFloorModal(false)}
                >
                  <Text style={styles.cancelBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.confirmBtn}
                  onPress={() => void handleConfirmFloorChange()}
                  activeOpacity={0.85}
                >
                  <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                  <Text style={styles.confirmBtnText}>Confirm Floor Change</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F3F5F8' },
  header: {
    backgroundColor: '#3A0F12',
    paddingHorizontal: 14,
    paddingTop: Platform.OS === 'android' ? 24 : 11,
    paddingBottom: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  avatarBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(243, 209, 121, 0.16)',
    borderWidth: 1,
    borderColor: '#D4AF37',
    alignItems: 'center',
    justifyContent: 'center',
  },
  staffName: { color: '#FFFFFF', fontSize: 15, fontWeight: '900' },
  shiftSub: { color: '#F3D179', fontSize: 11.5, fontWeight: '700' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  floorBadgeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F3D179',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    maxWidth: 180,
  },
  floorBadgeText: { color: '#24050A', fontSize: 13, fontWeight: '900' },
  refreshBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoutHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(220, 38, 38, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(252, 165, 165, 0.45)',
    justifyContent: 'center',
  },
  logoutHeaderText: { color: '#FECACA', fontSize: 12.5, fontWeight: '900' },
  filterBar: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    gap: 10,
  },
  filterPillsRow: { flexDirection: 'row', gap: 8 },
  filterPill: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    alignItems: 'center',
  },
  filterPillText: { fontSize: 13.5, fontWeight: '900', color: '#334155' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 40,
  },
  searchInput: { flex: 1, fontSize: 14, fontWeight: '700', color: '#0F172A' },
  gridContent: { padding: 12, paddingBottom: 24, gap: 12 },
  gridRow: { gap: 12 },
  tableCard: {
    flex: 1,
    minHeight: 126,
    borderRadius: 16,
    borderWidth: 2,
    overflow: 'hidden',
    elevation: 2,
  },
  tableCardAccent: { height: 7, width: '100%' },
  tableCardBody: {
    flex: 1,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  tableNameText: { fontSize: 22, fontWeight: '900', color: '#0F172A', letterSpacing: 0.3 },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusPillText: { fontSize: 12, fontWeight: '900' },
  billReadOnlyBox: { alignItems: 'center', marginTop: 2 },
  billReadOnlyAmount: { fontSize: 16, fontWeight: '900', color: '#52171B' },
  billReadOnlyItems: { fontSize: 11.5, fontWeight: '700', color: '#64748B', marginTop: 1 },
  orderTimePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FCE7EB',
    borderWidth: 1,
    borderColor: '#E9A8B3',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    marginTop: 5,
  },
  orderTimePillBilled: {
    backgroundColor: '#FEF3C7',
    borderColor: '#F59E0B',
  },
  orderTimePillText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#7F1D1D',
  },
  orderTimePillTextBilled: {
    color: '#B45309',
  },
  tapToOrderText: { fontSize: 12, fontWeight: '700', color: '#64748B', marginTop: 2 },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  emptyTitle: { fontSize: 16, fontWeight: '800', color: '#475569' },
  primaryGoldBtn: {
    backgroundColor: '#52171B',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 10,
  },
  primaryGoldBtnText: { color: '#F3D179', fontSize: 14, fontWeight: '900' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#D4AF37',
  },
  modalHeader: {
    backgroundColor: '#3A0F12',
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  modalHeaderTitle: { color: '#F3D179', fontSize: 16.5, fontWeight: '900' },
  modalHeaderSub: { color: '#E2E8F0', fontSize: 12, marginTop: 2 },
  floorSelectOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 14,
    padding: 14,
  },
  floorSelectIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  floorSelectTitle: { fontSize: 17, fontWeight: '900', color: '#0F172A' },
  floorSelectMeta: { fontSize: 12.5, fontWeight: '700', color: '#64748B', marginTop: 2 },
  fieldLabel: { fontSize: 13, fontWeight: '900', color: '#1E293B' },
  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choiceChip: {
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
  },
  choiceChipActive: { backgroundColor: '#52171B', borderColor: '#D4AF37' },
  choiceChipText: { fontSize: 13, fontWeight: '800', color: '#334155' },
  choiceChipTextActive: { color: '#F3D179' },
  reasonBtnGrid: { gap: 8 },
  reasonBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 11,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
  },
  reasonBtnActive: { backgroundColor: '#52171B', borderColor: '#D4AF37' },
  reasonBtnText: { fontSize: 13.5, fontWeight: '800', color: '#0F172A' },
  reasonBtnTextActive: { color: '#FFFFFF' },
  reasonTextInput: {
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: '#0F172A',
    backgroundColor: '#F8FAFC',
    minHeight: 74,
  },
  errorText: { fontSize: 12.5, fontWeight: '800', color: '#DC2626' },
  modalFooterRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  cancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
  },
  cancelBtnText: { fontSize: 13.5, fontWeight: '800', color: '#475569' },
  confirmBtn: {
    flex: 1.7,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 11,
    backgroundColor: '#059669',
  },
  confirmBtnText: { fontSize: 13.5, fontWeight: '900', color: '#FFFFFF' },
});
