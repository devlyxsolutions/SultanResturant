import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Modal,
  Platform,
  Alert,
  Linking,
  useWindowDimensions,
  Image,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import {
  useOpsStore,
  InventoryItem,
  BeverageStorageMode,
  StorageZone,
  StorageZoneType,
  StockMovement,
  StockMovementType,
  INVENTORY_CATEGORIES,
  STORAGE_LOCATIONS,
  DEFAULT_STORAGE_ZONES,
  CHILLER_FLOORS,
  isChillerBeverageItem,
  isJuiceBarPreparedName,
  getStockLevel,
  getExpiryStatus,
  StockLevel,
  ExpiryStatus,
} from '../store/opsStore';
import { useRestaurantStore, MenuItem } from '../store/restaurantStore';
import { BRAND } from '../constants/brand';
import { money, formatTime, formatDay, toWhatsAppNumber } from '../utils/format';
import { useAuthStore } from '../store/authStore';
import { useRolePermissions } from '../store/roleStore';
import { useSettingsStore } from '../store/settingsStore';
import PaginationControl from '../components/PaginationControl';
import PermissionDeniedScreen from '../components/PermissionDeniedScreen';
import RoyalDropdown from '../components/RoyalDropdown';
import { usePagination } from '../hooks/usePagination';
import { usePortalBase } from '../hooks/usePortalBase';
import { useSyncStatus } from '../hooks/useSyncStatus';
import { broadcastImmediately, getActiveServerHttpUrl, markApplyingRemoteUpdate, pushSupplierAtomicToServer } from '../services/syncService';
import { setUnsavedDraftActive } from '../utils/unsavedDraftGuard';
import SultanLogo from '../components/SultanLogo';
import { SULTAN_LOGO_BASE64 } from '../constants/logoBase64';
import { COMMON_INVENTORY_BY_CATEGORY } from './SuppliersScreen';

const UNITS = ['kg', 'Liters', 'bottles', 'packs', 'grams', 'cylinders', 'pcs', 'cartons', 'crates', 'bags', 'Tins'];
const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function pushInventoryAtomicToServer(payload: {
  items?: InventoryItem[];
  movements?: StockMovement[];
  chillerHandovers?: any[];
  deletedIds?: string[];
  categories?: string[];
}) {
  try {
    const base = getActiveServerHttpUrl().replace(/\/+$/, '');
    if (!base) return;
    fetch(`${base}/api/ops/inventory-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch {}
}

function readWebDraft<T>(storageKey: string): T | null {
  try {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.updatedAt && Date.now() - Number(parsed.updatedAt) > DRAFT_MAX_AGE_MS) {
      window.localStorage.removeItem(storageKey);
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

function writeWebDraft(storageKey: string, payload: Record<string, any>): void {
  try {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(storageKey, JSON.stringify({ ...payload, updatedAt: Date.now() }));
  } catch {
    // ignore quota / storage errors
  }
}

function clearWebDraft(storageKey: string): void {
  try {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(storageKey);
  } catch {
    // ignore
  }
}

/**
 * Isolated sync status pill so incoming POS KOT/table WebSocket broadcasts only re-render
 * this tiny pill instead of re-rendering the entire InventoryScreen and open GRN modals.
 */
const InventorySyncPill = React.memo(function InventorySyncPill({
  onSyncNotice,
}: {
  onSyncNotice: (title: string, msg: string) => void;
}) {
  const { isConnected, isOffline, lastSyncedAt, forceSyncNow } = useSyncStatus();
  const [isManualSyncing, setIsManualSyncing] = useState(false);

  const handleManualSync = async () => {
    try {
      setIsManualSyncing(true);
      await forceSyncNow();
      broadcastImmediately();
      onSyncNotice('Live Sync Complete', 'Inventory and stock records are fully synchronised with the cloud hub.');
    } catch {
      onSyncNotice('Sync Status', 'Synchronisation completed locally.');
    } finally {
      setTimeout(() => setIsManualSyncing(false), 500);
    }
  };

  return (
    <View style={styles.syncStatusGroup}>
      <View
        style={[
          styles.syncStatusPill,
          isConnected
            ? styles.syncStatusPillConnected
            : isOffline
              ? styles.syncStatusPillOffline
              : styles.syncStatusPillConnecting,
        ]}
      >
        <View
          style={[
            styles.syncStatusDot,
            isConnected
              ? styles.syncStatusDotConnected
              : isOffline
                ? styles.syncStatusDotOffline
                : styles.syncStatusDotConnecting,
          ]}
        />
        <Text
          style={[
            styles.syncStatusText,
            isConnected
              ? styles.syncStatusTextConnected
              : isOffline
                ? styles.syncStatusTextOffline
                : styles.syncStatusTextConnecting,
          ]}
        >
          {isConnected
            ? `Cloud Synced${lastSyncedAt ? ` • ${formatTime(lastSyncedAt)}` : ''}`
            : isOffline
              ? 'Offline'
              : 'Syncing...'}
        </Text>
      </View>

      <TouchableOpacity
        style={styles.syncManualBtn}
        onPress={handleManualSync}
        disabled={isManualSyncing}
        activeOpacity={0.75}
      >
        <Ionicons
          name="sync"
          size={13}
          color={BRAND.burgundy}
          style={isManualSyncing ? ({ transform: [{ rotate: '45deg' }] } as any) : undefined}
        />
        <Text style={styles.syncManualBtnText}>
          {isManualSyncing ? '...' : 'Sync'}
        </Text>
      </TouchableOpacity>
    </View>
  );
});

interface Props {
  backRoute?: string;
}

type TabType = 'raw' | 'zones' | 'chillers' | 'beverages' | 'receiving' | 'expiries' | 'lowstock' | 'movements' | 'dishes';

export default function InventoryScreen({ backRoute = '/manager/dashboard' }: Props) {
  const router = useRouter();
  const portalBase = usePortalBase();
  const { width } = useWindowDimensions();
  const isMobile = width < 768;

  const user = useAuthStore((s) => s.user);
  const isMasterAdmin =
    user?.id === 'st-master' ||
    user?.staffId === 'st-master' ||
    user?.username?.toLowerCase() === 'master' ||
    user?.name?.toLowerCase() === 'master admin';
  const {
    can,
    canAddInventory,
    canEditInventory,
    canDeleteInventory,
  } = useRolePermissions();

  const systemSettings = useSettingsStore((s) => s.settings);
  const inventory = useOpsStore((s) => s.inventory);
  const storedZones = useOpsStore((s) => s.storageZones);
  const storedCategories = useOpsStore((s) => s.inventoryCategories);
  const stockMovements = useOpsStore((s) => s.stockMovements);
  const suppliers = useOpsStore((s) => s.suppliers);
  const addInventoryItem = useOpsStore((s) => s.addInventoryItem);
  const updateInventoryItem = useOpsStore((s) => s.updateInventoryItem);
  const deleteInventoryItem = useOpsStore((s) => s.deleteInventoryItem);
  const addInventoryCategory = useOpsStore((s) => s.addInventoryCategory);
  const renameInventoryCategory = useOpsStore((s) => s.renameInventoryCategory);
  const deleteInventoryCategory = useOpsStore((s) => s.deleteInventoryCategory);
  const addStorageZone = useOpsStore((s) => s.addStorageZone);
  const updateStorageZone = useOpsStore((s) => s.updateStorageZone);
  const deleteStorageZone = useOpsStore((s) => s.deleteStorageZone);
  const transferStockBetweenZones = useOpsStore((s) => s.transferStockBetweenZones);
  const recordStockMovement = useOpsStore((s) => s.recordStockMovement);
  const addPurchaseOrder = useOpsStore((s) => s.addPurchaseOrder);
  const chillerHandovers = useOpsStore((s) => s.chillerHandovers || []);
  const handoverBeveragesToFloor = useOpsStore((s) => s.handoverBeveragesToFloor);
  const refillChillerProduct = useOpsStore((s) => s.refillChillerProduct);
  const handoverKitchenStock = useOpsStore((s) => s.handoverKitchenStock);
  const adjustFloorChillerStock = useOpsStore((s) => s.adjustFloorChillerStock);
  const syncMenuBeveragesToInventory = useOpsStore((s) => s.syncMenuBeveragesToInventory);

  const deletedCategories = useOpsStore((s) => s.deletedInventoryCategories);

  const allCategories = useMemo(() => {
    const used = inventory.map((i) => i.category).filter((c): c is string => Boolean(c && c.trim()));
    const usedLower = new Set(used.map((c) => c.trim().toLowerCase()));
    const delSet = new Set((deletedCategories || []).map((c) => c.toLowerCase()));
    const base = Array.isArray(storedCategories)
      ? storedCategories.filter((c) => !delSet.has(c.toLowerCase()) || usedLower.has(c.toLowerCase()))
      : [...INVENTORY_CATEGORIES].filter((c) => !delSet.has(c.toLowerCase()) || usedLower.has(c.toLowerCase()));
    return Array.from(new Set([...base, ...used]));
  }, [storedCategories, deletedCategories, inventory]);

  const activeStorageZones = useMemo(() => {
    const base = Array.isArray(storedZones) && storedZones.length > 0
      ? storedZones
      : [...DEFAULT_STORAGE_ZONES];
    return base;
  }, [storedZones]);

  const allStorageZoneNames = useMemo(() => {
    const fromZones = activeStorageZones.filter((z) => z.isActive !== false).map((z) => z.name);
    const used = inventory.map((i) => i.location).filter((l): l is string => Boolean(l));
    return Array.from(new Set([...fromZones, ...STORAGE_LOCATIONS, ...used]));
  }, [activeStorageZones, inventory]);

  const allChillerFloors = useMemo(() => {
    const customFloors = activeStorageZones
      .filter((z) => z.type === 'floor_chiller' && z.isActive !== false)
      .map((z) => (z.floor || z.name).trim())
      .filter(Boolean);
    return Array.from(new Set([...CHILLER_FLOORS, ...customFloors]));
  }, [activeStorageZones]);

  // Menu items & Staff from restaurant store
  const menuItems = useRestaurantStore((s) => s.menuItems);
  const updateMenuItem = useRestaurantStore((s) => s.updateMenuItem);
  const staffListRaw = useRestaurantStore((s) => s.staff);
  const staffList = useMemo(() => staffListRaw || [], [staffListRaw]);

  // Scoped localStorage draft keys so unsaved Stock-In & Add Item entries survive reloads/interruptions
  const draftUserKey = String(user?.staffId || user?.id || user?.username || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const receiveDraftKey = `@sultan_inv_receive_draft_v1_${draftUserKey}`;
  const addDraftKey = `@sultan_inv_add_draft_v1_${draftUserKey}`;

  // Memoized dropdown options so Receive Goods rows do not rebuild 800+ options on every render
  const supplierDropdownOptions = useMemo(
    () =>
      suppliers.map((s) => ({
        label: s.name,
        value: s.name,
        badge: s.category,
        sublabel: s.phone,
      })),
    [suppliers]
  );

  const staffDropdownOptions = useMemo(
    () =>
      staffList.map((st) => ({
        label: st.name,
        value: st.name,
        badge: st.role,
        sublabel: st.phone || st.shift || 'Staff',
      })),
    [staffList]
  );

  const inventoryDropdownOptions = useMemo(
    () =>
      inventory.map((inv) => ({
        label: `${inv.name} (Stock: ${inv.stock} ${inv.unit})`,
        value: inv.id,
        sublabel: `${inv.category} • ${inv.itemCode || 'SKU'} • Zone: ${inv.location || 'Store'}`,
        badge: `${inv.stock} ${inv.unit}`,
      })),
    [inventory]
  );

  // UI Navigation Tabs
  const [activeTab, setActiveTab] = useState<TabType>('raw');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedLocation, setSelectedLocation] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<StockLevel | 'all'>('all');
  const [expiryFilter, setExpiryFilter] = useState<ExpiryStatus | 'all'>('all');
  const [movementFilter, setMovementFilter] = useState<StockMovementType | 'all'>('all');
  const [viewMode, setViewMode] = useState<'row' | 'grid'>('row');

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [newCategoryInput, setNewCategoryInput] = useState('');
  const [inlineNewCatInput, setInlineNewCatInput] = useState('');
  const [showInlineCatCreator, setShowInlineCatCreator] = useState(false);
  const [editingCatOldName, setEditingCatOldName] = useState<string | null>(null);
  const [editingCatNewName, setEditingCatNewName] = useState('');
  const [showMovementModal, setShowMovementModal] = useState(false);
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [showGrnModal, setShowGrnModal] = useState(false);
  const [selectedItem, setSelectedItem] = useState<InventoryItem | null>(null);
  const [selectedMovement, setSelectedMovement] = useState<StockMovement | null>(null);

  // Add / Edit Form State
  const [formItemCode, setFormItemCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formUrduName, setFormUrduName] = useState('');
  const [formCategory, setFormCategory] = useState<string>(INVENTORY_CATEGORIES[0]);
  const [formLocation, setFormLocation] = useState<string>('Main Central Store');
  const [formBeverageStorageMode, setFormBeverageStorageMode] = useState<BeverageStorageMode>('standard');
  const [showInlineZoneCreator, setShowInlineZoneCreator] = useState(false);
  const [inlineNewZoneInput, setInlineNewZoneInput] = useState('');
  const [formUnit, setFormUnit] = useState('kg');
  const [formStock, setFormStock] = useState('');
  const [formThreshold, setFormThreshold] = useState('');
  const [formCost, setFormCost] = useState('');
  const [formSupplier, setFormSupplier] = useState('');
  const [formSupplierPhone, setFormSupplierPhone] = useState('');
  const [formBatchNumber, setFormBatchNumber] = useState('');
  const [formExpiryDays, setFormExpiryDays] = useState('');
  const [formInvoiceNo, setFormInvoiceNo] = useState('');

  // Multi-Item Batch Inventory Entry Form State
  type BatchInventoryItem = {
    id: string;
    name: string;
    urduName?: string;
    category: string;
    unit: string;
    stock: string;
    cost: string;
    threshold?: string;
  };
  const [addModalMode, setAddModalMode] = useState<'batch' | 'single'>('batch');
  const [batchCategory, setBatchCategory] = useState<string>(INVENTORY_CATEGORIES[0]);
  const [batchItems, setBatchItems] = useState<BatchInventoryItem[]>([]);

  const getCatalogForCategory = (cat: string) => {
    if (COMMON_INVENTORY_BY_CATEGORY[cat]) return COMMON_INVENTORY_BY_CATEGORY[cat];
    const lower = cat.toLowerCase();
    for (const [key, items] of Object.entries(COMMON_INVENTORY_BY_CATEGORY)) {
      if (key.toLowerCase().includes(lower) || lower.includes(key.toLowerCase().slice(0, 4))) {
        return items;
      }
    }
    return [];
  };

  const categoryInventoryCatalog = useMemo(() => {
    return getCatalogForCategory(batchCategory);
  }, [batchCategory]);

  const batchTotalStock = useMemo(() => {
    return batchItems.reduce((sum, item) => sum + (parseFloat(item.stock) || 0), 0);
  }, [batchItems]);

  const batchTotalValue = useMemo(() => {
    return batchItems.reduce((sum, item) => {
      const q = parseFloat(item.stock) || 0;
      const c = parseFloat(item.cost) || 0;
      return sum + q * c;
    }, 0);
  }, [batchItems]);

  const toggleOrAddItemToBatch = (itemName: string, defaultCost: number, defaultUnit: string) => {
    const existingIdx = batchItems.findIndex((it) => it.name.trim().toLowerCase() === itemName.trim().toLowerCase());
    if (existingIdx >= 0) {
      if (batchItems.length > 1) {
        setBatchItems(batchItems.filter((_, idx) => idx !== existingIdx));
      } else {
        setBatchItems([{ ...batchItems[0], name: '' }]);
      }
    } else {
      if (batchItems.length === 1 && !batchItems[0].name.trim() && !batchItems[0].cost.trim()) {
        setBatchItems([
          {
            id: `batch-${Date.now()}-1`,
            name: itemName,
            category: batchCategory,
            unit: defaultUnit || 'kg',
            stock: '10',
            cost: defaultCost ? String(defaultCost) : '',
            threshold: '5',
          },
        ]);
      } else {
        setBatchItems([
          ...batchItems,
          {
            id: `batch-${Date.now()}-${batchItems.length + 1}`,
            name: itemName,
            category: batchCategory,
            unit: defaultUnit || 'kg',
            stock: '10',
            cost: defaultCost ? String(defaultCost) : '',
            threshold: '5',
          },
        ]);
      }
    }
  };

  const addAllCategoryItemsToBatch = (cat: string) => {
    const catItems = getCatalogForCategory(cat);
    if (catItems.length === 0) return;
    const newBatch: BatchInventoryItem[] = catItems.map((c, idx) => {
      const existing = batchItems.find((it) => it.name.trim().toLowerCase() === c.name.trim().toLowerCase());
      return {
        id: existing ? existing.id : `batch-${Date.now()}-${idx + 1}`,
        name: c.name,
        category: cat,
        unit: c.unit || 'kg',
        stock: existing ? existing.stock : '10',
        cost: existing ? existing.cost : String(c.defaultCost),
        threshold: existing ? existing.threshold : '5',
      };
    });
    setBatchItems(newBatch);
  };

  // Quick Movement Form State
  const [movementType, setMovementType] = useState<StockMovementType>('receive');
  const [movementQty, setMovementQty] = useState('');
  const [movementNote, setMovementNote] = useState('');

  // Receiving & Invoicing Multi-Item Form State
  type ReceiveLineItem = {
    rowId: string;
    itemId: string;
    qty: string;
    unit: string;
    unitCost: string;
    expiryDays: string;
    batchNumber: string;
    location: string;
  };
  const [recSupplier, setRecSupplier] = useState('');
  const [recCustomSupplier, setRecCustomSupplier] = useState(false);
  const [recInvoiceNo, setRecInvoiceNo] = useState('');
  const [recReceivedBy, setRecReceivedBy] = useState('');
  const [recNotes, setRecNotes] = useState('');
  const [recLines, setRecLines] = useState<ReceiveLineItem[]>([]);
  const [recPostToKhata, setRecPostToKhata] = useState(true);
  const [recAmountPaidNow, setRecAmountPaidNow] = useState('0');
  const [savedReceiveDraftCount, setSavedReceiveDraftCount] = useState(0);
  const [savedAddDraftCount, setSavedAddDraftCount] = useState(0);
  const [returnToReceiveTarget, setReturnToReceiveTarget] = useState<
    { mode: 'replace'; rowId: string } | { mode: 'smart' } | null
  >(null);
  const addFormBaselineRef = useRef<string>('');

  const buildAddFormSignature = (
    mode: 'batch' | 'single',
    items: BatchInventoryItem[],
    singleName: string,
    singleStock: string,
    singleCost: string
  ) =>
    JSON.stringify({
      mode,
      items: (items || []).map((it) => [
        (it.name || '').trim(),
        (it.stock || '').trim(),
        (it.cost || '').trim(),
      ]),
      singleName: (singleName || '').trim(),
      singleStock: (singleStock || '').trim(),
      singleCost: (singleCost || '').trim(),
    });

  type ReceiveDraftSnapshot = {
    updatedAt: number;
    recSupplier: string;
    recCustomSupplier: boolean;
    recInvoiceNo: string;
    recReceivedBy: string;
    recNotes: string;
    recLines: ReceiveLineItem[];
  };

  type AddDraftSnapshot = {
    updatedAt: number;
    addModalMode: 'batch' | 'single';
    batchCategory: string;
    batchItems: BatchInventoryItem[];
    formItemCode: string;
    formName: string;
    formUrduName: string;
    formCategory: string;
    formLocation: string;
    formBeverageStorageMode: BeverageStorageMode;
    formUnit: string;
    formStock: string;
    formThreshold: string;
    formCost: string;
    formSupplier: string;
    formSupplierPhone: string;
    formBatchNumber: string;
    formExpiryDays: string;
    formInvoiceNo: string;
  };

  const hasMeaningfulReceiveDraft = (lines: ReceiveLineItem[], notes: string) => {
    if (lines.length > 1) return true;
    if (notes.trim().length > 0) return true;
    const invList = inventory.length > 0 ? inventory : useOpsStore.getState().inventory || [];
    return lines.some((l) => {
      if (l.qty?.trim()) return true;
      const trimmedCost = (l.unitCost || '').trim();
      if (!trimmedCost) return false;
      const inv = invList.find((i) => i.id === l.itemId);
      const defaultCost = inv?.costPerUnit ? inv.costPerUnit.toString() : '';
      return trimmedCost !== defaultCost;
    });
  };

  const hasMeaningfulAddDraft = (mode: 'batch' | 'single', items: BatchInventoryItem[], singleName: string) =>
    mode === 'single'
      ? Boolean(singleName.trim())
      : items.some((it) => Boolean(it.name?.trim()));

  // Detect any previously auto-saved drafts on mount (e.g. after browser refresh or update)
  useEffect(() => {
    const recDraft = readWebDraft<ReceiveDraftSnapshot>(receiveDraftKey);
    if (recDraft && Array.isArray(recDraft.recLines) && recDraft.recLines.length > 0 && hasMeaningfulReceiveDraft(recDraft.recLines, recDraft.recNotes || '')) {
      setSavedReceiveDraftCount(recDraft.recLines.length);
    } else {
      if (recDraft) clearWebDraft(receiveDraftKey);
      setSavedReceiveDraftCount(0);
    }
    const addDraft = readWebDraft<AddDraftSnapshot>(addDraftKey);
    if (addDraft && hasMeaningfulAddDraft(addDraft.addModalMode || 'batch', addDraft.batchItems || [], addDraft.formName || '')) {
      const cnt = addDraft.addModalMode === 'single' ? 1 : (addDraft.batchItems || []).filter((i) => i.name?.trim()).length;
      setSavedAddDraftCount(Math.max(1, cnt));
    } else {
      if (addDraft) clearWebDraft(addDraftKey);
      setSavedAddDraftCount(0);
    }
  }, [receiveDraftKey, addDraftKey]);

  // Auto-save Receive Goods modal draft continuously so entries are NEVER lost
  useEffect(() => {
    if (!showReceiveModal) return;
    if (hasMeaningfulReceiveDraft(recLines, recNotes)) {
      writeWebDraft(receiveDraftKey, {
        recSupplier,
        recCustomSupplier,
        recInvoiceNo,
        recReceivedBy,
        recNotes,
        recLines,
      });
      setSavedReceiveDraftCount(recLines.length);
    } else {
      clearWebDraft(receiveDraftKey);
      setSavedReceiveDraftCount(0);
    }
  }, [showReceiveModal, receiveDraftKey, recSupplier, recCustomSupplier, recInvoiceNo, recReceivedBy, recNotes, recLines]);

  // Auto-save Add Item / Batch modal draft continuously (skipped during quick-add from Receive Goods GRN)
  useEffect(() => {
    if (!showAddModal || returnToReceiveTarget !== null) return;
    const currentSig = buildAddFormSignature(addModalMode, batchItems, formName, formStock, formCost);
    if (
      currentSig !== addFormBaselineRef.current &&
      hasMeaningfulAddDraft(addModalMode, batchItems, formName)
    ) {
      writeWebDraft(addDraftKey, {
        addModalMode,
        batchCategory,
        batchItems,
        formItemCode,
        formName,
        formUrduName,
        formCategory,
        formLocation,
        formBeverageStorageMode,
        formUnit,
        formStock,
        formThreshold,
        formCost,
        formSupplier,
        formSupplierPhone,
        formBatchNumber,
        formExpiryDays,
        formInvoiceNo,
      });
      const cnt = addModalMode === 'single' ? 1 : batchItems.filter((i) => i.name?.trim()).length;
      setSavedAddDraftCount(Math.max(1, cnt));
    } else if (currentSig === addFormBaselineRef.current) {
      clearWebDraft(addDraftKey);
      setSavedAddDraftCount(0);
    }
  }, [
    showAddModal,
    returnToReceiveTarget,
    addDraftKey,
    addModalMode,
    batchCategory,
    batchItems,
    formItemCode,
    formName,
    formUrduName,
    formCategory,
    formLocation,
    formBeverageStorageMode,
    formUnit,
    formStock,
    formThreshold,
    formCost,
    formSupplier,
    formSupplierPhone,
    formBatchNumber,
    formExpiryDays,
    formInvoiceNo,
  ]);

  // Tell CentralUpdateHost not to silently auto-reload while any Stock-In / Add Item modal is open
  useEffect(() => {
    setUnsavedDraftActive('inventory_receive_modal', showReceiveModal);
    setUnsavedDraftActive('inventory_add_modal', showAddModal);
    return () => {
      setUnsavedDraftActive('inventory_receive_modal', false);
      setUnsavedDraftActive('inventory_add_modal', false);
    };
  }, [showReceiveModal, showAddModal]);

  // Last Generated Multi-Item GRN State
  const [lastGrn, setLastGrn] = useState<{
    grnNo: string;
    supplier: string;
    invoiceNo: string;
    receivedBy: string;
    notes?: string;
    totalAmount: number;
    at: number;
    items: {
      itemName: string;
      itemCode?: string;
      qty: number;
      unit: string;
      unitCost: number;
      lineTotal: number;
      batchNumber?: string;
      location?: string;
      expiryDate?: number;
    }[];
  } | null>(null);

  // Beverages & Floor Chiller Transfer State
  const [showHandoverModal, setShowHandoverModal] = useState(false);
  const [handoverItemId, setHandoverItemId] = useState('');
  const [handoverQty, setHandoverQty] = useState('');
  const [handoverFloor, setHandoverFloor] = useState<string>(CHILLER_FLOORS[0]);
  const [handoverFromLoc, setHandoverFromLoc] = useState('Beverage Cold Room');
  const [handoverGivenBy, setHandoverGivenBy] = useState(user?.name || 'Inventory Manager');
  const [handoverReceivedBy, setHandoverReceivedBy] = useState('');
  const [handoverNotes, setHandoverNotes] = useState('');
  const [selectedChillerFloorView, setSelectedChillerFloorView] = useState<string>('All');
  const [chillerSubView, setChillerSubView] = useState<'floors' | 'products' | 'separated' | 'kitchen'>('floors');

  // Kitchen / Inter-Zone Multi-Item Stock Transfer & Handover State
  type KitchenHandoverLine = {
    rowId: string;
    itemId: string;
    qty: string;
    fromLocation: string;
  };
  const [showKitchenHandoverModal, setShowKitchenHandoverModal] = useState(false);

  // Prevent silent auto-reload while Multi-Item Kitchen Handover modal is open
  useEffect(() => {
    setUnsavedDraftActive('inventory_kitchen_handover_modal', showKitchenHandoverModal);
    return () => {
      setUnsavedDraftActive('inventory_kitchen_handover_modal', false);
    };
  }, [showKitchenHandoverModal]);
  const [kitchenTransferMode, setKitchenTransferMode] = useState<'move' | 'issue'>('issue');
  const [kitchenLines, setKitchenLines] = useState<KitchenHandoverLine[]>([]);
  const [kitchenFromLoc, setKitchenFromLoc] = useState('Main Central Store');
  const [kitchenToStation, setKitchenToStation] = useState('Cooking Line / Kitchen');
  const [kitchenHandedBy, setKitchenHandedBy] = useState(user?.name || 'Storekeeper');
  const [kitchenReceivedBy, setKitchenReceivedBy] = useState('');
  const [kitchenNotes, setKitchenNotes] = useState('');
  const [selectedStorageZoneFilter, setSelectedStorageZoneFilter] = useState<string>('All');

  const createKitchenHandoverLine = (
    preset?: InventoryItem,
    index = 1,
    fallbackLoc = 'Main Central Store'
  ): KitchenHandoverLine => ({
    rowId: `khl_${Date.now()}_${index}_${Math.floor(100 + Math.random() * 900)}`,
    itemId: preset?.id || '',
    qty: '',
    fromLocation: preset?.location || fallbackLoc,
  });

  const handleOpenKitchenHandoverModal = (opts?: {
    presetItem?: InventoryItem;
    mode?: 'move' | 'issue';
    fromLoc?: string;
    toStation?: string;
  }) => {
    const presetItem = opts?.presetItem;
    const fromLoc = opts?.fromLoc || presetItem?.location || 'Main Central Store';
    const toStation = opts?.toStation || 'Cooking Line / Kitchen';
    setKitchenTransferMode(opts?.mode || 'issue');
    setKitchenFromLoc(fromLoc);
    setKitchenToStation(toStation);
    setKitchenLines([createKitchenHandoverLine(presetItem, 1, fromLoc)]);
    setKitchenNotes('');
    setShowKitchenHandoverModal(true);
  };

  const handleAddKitchenHandoverLine = () => {
    setKitchenLines((prev) => [
      ...prev,
      createKitchenHandoverLine(undefined, prev.length + 1, kitchenFromLoc || 'Main Central Store'),
    ]);
  };

  const handleRemoveKitchenHandoverLine = (rowId: string) => {
    setKitchenLines((prev) => (prev.length > 1 ? prev.filter((l) => l.rowId !== rowId) : prev));
  };

  const handleUpdateKitchenHandoverLine = (rowId: string, patch: Partial<KitchenHandoverLine>) => {
    setKitchenLines((prev) =>
      prev.map((line) => {
        if (line.rowId !== rowId) return line;
        const updated = { ...line, ...patch };
        if (patch.itemId && patch.itemId !== line.itemId) {
          const inv = inventory.find((x) => x.id === patch.itemId);
          if (inv?.location) {
            updated.fromLocation = inv.location;
          }
        }
        return updated;
      })
    );
  };

  const kitchenHandoverSummary = useMemo(() => {
    let validCount = 0;
    let totalValue = 0;
    kitchenLines.forEach((l) => {
      const q = parseFloat(l.qty) || 0;
      const inv = inventory.find((i) => i.id === l.itemId);
      if (inv && q > 0) {
        validCount++;
        totalValue += q * (inv.costPerUnit || 0);
      }
    });
    return { validCount, totalValue };
  }, [kitchenLines, inventory]);

  // Storage Zone Management CRUD Modal State
  const [showZoneManageModal, setShowZoneManageModal] = useState(false);
  const [editingZone, setEditingZone] = useState<StorageZone | null>(null);
  const [zoneFormName, setZoneFormName] = useState('');
  const [zoneFormUrduName, setZoneFormUrduName] = useState('');
  const [zoneFormType, setZoneFormType] = useState<StorageZoneType>('main_store');
  const [zoneFormFloor, setZoneFormFloor] = useState<string>('Ground Floor');
  const [zoneFormInCharge, setZoneFormInCharge] = useState('');
  const [zoneFormCapacity, setZoneFormCapacity] = useState('');
  const [zoneFormDesc, setZoneFormDesc] = useState('');
  const [zoneFormActive, setZoneFormActive] = useState(true);

  // Server Backup & 1-Click Recovery Modal State
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [backupFiles, setBackupFiles] = useState<{
    filename: string;
    size: number;
    mtime: number;
    inventoryCount: number;
    rawInventoryCount: number;
    categoriesCount?: number;
    movementsCount: number;
    suppliersCount: number;
    invoicesCount: number;
  }[]>([]);
  const [isLoadingBackups, setIsLoadingBackups] = useState(false);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);

  const openCreateZoneModal = (presetType: StorageZoneType = 'main_store') => {
    setEditingZone(null);
    setZoneFormName('');
    setZoneFormUrduName('');
    setZoneFormType(presetType);
    setZoneFormFloor('Ground Floor');
    setZoneFormInCharge('');
    setZoneFormCapacity('');
    setZoneFormDesc('');
    setZoneFormActive(true);
    setShowZoneManageModal(true);
  };

  const openEditZoneModal = (zone: StorageZone) => {
    setEditingZone(zone);
    setZoneFormName(zone.name);
    setZoneFormUrduName(zone.urduName || '');
    setZoneFormType(zone.type);
    setZoneFormFloor(zone.floor || 'Ground Floor');
    setZoneFormInCharge(zone.inCharge || '');
    setZoneFormCapacity(zone.capacityNote || '');
    setZoneFormDesc(zone.description || '');
    setZoneFormActive(zone.isActive !== false);
    setShowZoneManageModal(true);
  };

  const handleSaveZoneModal = () => {
    const cleanName = zoneFormName.trim();
    if (!cleanName) {
      alertMsg('Missing Zone Name', 'Please enter a name for the storage zone.');
      return;
    }
    const duplicate = activeStorageZones.some(
      (z) => z.name.toLowerCase() === cleanName.toLowerCase() && z.id !== editingZone?.id
    );
    if (duplicate) {
      alertMsg('Duplicate Zone', `A storage zone named "${cleanName}" already exists.`);
      return;
    }
    if (editingZone) {
      const oldName = editingZone.name;
      updateStorageZone(editingZone.id, {
        name: cleanName,
        urduName: zoneFormUrduName.trim() || undefined,
        type: zoneFormType,
        floor: zoneFormType === 'floor_chiller' ? zoneFormFloor.trim() : (zoneFormFloor.trim() || undefined),
        inCharge: zoneFormInCharge.trim() || undefined,
        capacityNote: zoneFormCapacity.trim() || undefined,
        description: zoneFormDesc.trim() || undefined,
        isActive: zoneFormActive,
      });
      if (selectedStorageZoneFilter === oldName) setSelectedStorageZoneFilter(cleanName);
      if (selectedLocation === oldName) setSelectedLocation(cleanName);
      broadcastImmediately();
      setShowZoneManageModal(false);
      alertMsg('Storage Zone Updated', `"${cleanName}" has been updated across all inventory items.`);
    } else {
      addStorageZone({
        name: cleanName,
        urduName: zoneFormUrduName.trim() || undefined,
        type: zoneFormType,
        floor: zoneFormType === 'floor_chiller' ? zoneFormFloor.trim() : undefined,
        inCharge: zoneFormInCharge.trim() || undefined,
        capacityNote: zoneFormCapacity.trim() || undefined,
        description: zoneFormDesc.trim() || undefined,
        isActive: zoneFormActive,
      });
      broadcastImmediately();
      setShowZoneManageModal(false);
      alertMsg('Storage Zone Added', `"${cleanName}" created and available across all inventory screens.`);
    }
  };

  const handleDeleteZoneConfirm = (zone: StorageZone) => {
    if (zone.isSystem) {
      alertMsg('System Core Zone', `"${zone.name}" is a core restaurant zone. You can edit or rename it instead of deleting.`);
      return;
    }
    const count = inventory.filter((i) => i.location === zone.name).length;
    const msg = count > 0
      ? `Delete "${zone.name}"? Its ${count} item(s) will be safely moved to Main Central Store.`
      : `Are you sure you want to delete storage zone "${zone.name}"?`;
    const runDelete = () => {
      deleteStorageZone(zone.id, 'Main Central Store');
      if (selectedStorageZoneFilter === zone.name) setSelectedStorageZoneFilter('All');
      if (selectedLocation === zone.name) setSelectedLocation('All');
      broadcastImmediately();
    };
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) runDelete();
    } else {
      Alert.alert('Delete Storage Zone', msg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: runDelete },
      ]);
    }
  };

  const handleOpenBackupRestoreModal = async () => {
    if (!isMasterAdmin) return;
    setShowBackupModal(true);
    setIsLoadingBackups(true);
    try {
      const base = getActiveServerHttpUrl();
      const res = await fetch(`${base}/api/admin/backups`);
      const json = await res.json();
      if (json.success && Array.isArray(json.backups)) {
        setBackupFiles(json.backups);
      }
    } catch (_) {
      setBackupFiles([]);
    } finally {
      setIsLoadingBackups(false);
    }
  };

  const handleRestoreFromBackup = async (filename: string) => {
    const confirmText = `Merge & restore missing Inventory, Storage Zones, Stock Movements, Suppliers & Expenses from "${filename}"? (Current live POS orders & invoices remain safe.)`;
    const executeRestore = async () => {
      try {
        setIsRestoringBackup(true);
        const base = getActiveServerHttpUrl();
        const res = await fetch(`${base}/api/admin/backups/restore`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename, mode: 'merge' }),
        });
        const json = await res.json();
        if (json.success && json.state) {
          markApplyingRemoteUpdate(400);
          useOpsStore.getState().syncFromServer(json.state);
          setShowBackupModal(false);
          alertMsg(
            'Inventory Data Restored!',
            `Restored ${json.inventoryCount} inventory items, ${json.movementsCount} stock movements & ${json.suppliersCount} suppliers from ${filename}!`
          );
        } else {
          alertMsg('Restore Failed', json.error || 'Could not restore backup.');
        }
      } catch (e: any) {
        alertMsg('Network Error', e?.message || 'Could not connect to server hub.');
      } finally {
        setIsRestoringBackup(false);
      }
    };
    if (Platform.OS === 'web') {
      if (window.confirm(confirmText)) executeRestore();
    } else {
      Alert.alert('Restore Backup', confirmText, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Restore & Merge', onPress: executeRestore },
      ]);
    }
  };

  const handleCreateManualSnapshot = async () => {
    try {
      setIsRestoringBackup(true);
      const base = getActiveServerHttpUrl();
      const res = await fetch(`${base}/api/admin/backups/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await res.json();
      if (json.success) {
        await handleOpenBackupRestoreModal();
        alertMsg(
          'Vault Snapshot Saved!',
          `Saved "${json.filename}" to both Server Backups and Windows Protected Database Vault (${json.vaultPath || 'LocalAppData'}).`
        );
      } else {
        alertMsg('Backup Error', json.error || 'Could not create backup snapshot.');
      }
    } catch (e: any) {
      alertMsg('Network Error', e?.message || 'Could not connect to server hub.');
    } finally {
      setIsRestoringBackup(false);
    }
  };

  const handleDownloadBackupFile = async () => {
    try {
      const base = getActiveServerHttpUrl();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.open(`${base}/api/admin/backups/export-json`, '_blank');
      } else {
        await handleCreateManualSnapshot();
      }
    } catch (_) {}
  };

  const handleDeepScanBrowserCache = async () => {
    try {
      setIsRestoringBackup(true);
      const base = getActiveServerHttpUrl();
      const res = await fetch(`${base}/api/admin/backups/deep-scan-recover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await res.json();
      if (json.success && json.found && json.state) {
        markApplyingRemoteUpdate(400);
        useOpsStore.getState().syncFromServer(json.state);
        await handleOpenBackupRestoreModal();
        alertMsg(
          'Lost Data Recovered!',
          `Found & restored ${json.recoveredCategories} Categories and ${json.recoveredItems} Inventory Items from ${json.source || 'PC Browser Cache'}!`
        );
      } else {
        alertMsg(
          'Scan Complete — No Cached Data Found',
          json.message || 'No older inventory snapshot was found in Chrome/Edge LevelDB or disk backups on the Server PC. If you entered the data on a different PC/Laptop, run Recover-Lost-Data.bat on that PC!'
        );
      }
    } catch (e: any) {
      alertMsg('Scan Error', e?.message || 'Could not reach server hub.');
    } finally {
      setIsRestoringBackup(false);
    }
  };

  const handleCleanSlateInventoryReset = async (clearDefaultCategories: boolean) => {
    const confirmText = clearDefaultCategories
      ? 'Wipe ALL dummy/old Inventory items AND clear all 9 default categories across Server + Cloud + ALL Tablets so you can add ONLY your own categories & items? (POS orders, Menu, Staff & Invoices remain 100% untouched.)'
      : 'Wipe ALL dummy/old Inventory items across Server + Cloud + ALL Tablets while keeping your current categories?';
    const executeClean = async () => {
      try {
        setIsRestoringBackup(true);
        const base = getActiveServerHttpUrl();
        const res = await fetch(`${base}/api/admin/inventory/clean-reset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clearCategories: clearDefaultCategories }),
        });
        const json = await res.json();
        if (json.success && json.state) {
          markApplyingRemoteUpdate(400);
          useOpsStore.getState().syncFromServer(json.state);
          setSelectedCategory('All');
          setShowBackupModal(false);
          alertMsg(
            'Clean Slate Ready!',
            'All dummy/old inventory records are permanently wiped across Server, Cloud & connected devices. They will NEVER come back on sync!'
          );
        } else {
          alertMsg('Reset Failed', json.error || 'Could not perform clean reset.');
        }
      } catch (e: any) {
        alertMsg('Network Error', e?.message || 'Could not connect to server hub.');
      } finally {
        setIsRestoringBackup(false);
      }
    };
    if (Platform.OS === 'web') {
      if (window.confirm(confirmText)) executeClean();
    } else {
      Alert.alert('Clean Slate Inventory Reset', confirmText, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Yes, Wipe Dummy Data', style: 'destructive', onPress: executeClean },
      ]);
    }
  };

  // Analytics & Summary Metrics
  const metrics = useMemo(() => {
    let totalValuation = 0;
    let lowCount = 0;
    let outCount = 0;
    let expiredCount = 0;
    let criticalExpiryCount = 0;
    let warningExpiryCount = 0;
    let totalShortageValue = 0;

    const fallbackThresh = systemSettings.lowStockAlertThreshold || 10;

    inventory.forEach((item) => {
      const val = (item.stock || 0) * (item.costPerUnit || 0);
      totalValuation += val;

      const effThresh = item.threshold ?? fallbackThresh;
      const level = getStockLevel({ ...item, threshold: effThresh });
      if (level === 'out') outCount++;
      else if (level === 'low' || level === 'critical') lowCount++;

      const exp = getExpiryStatus(item);
      if (exp.status === 'expired') expiredCount++;
      else if (exp.status === 'critical') criticalExpiryCount++;
      else if (exp.status === 'warning') warningExpiryCount++;

      if (item.stock < effThresh) {
        const shortage = Math.max(0, effThresh * 1.5 - item.stock);
        totalShortageValue += shortage * (item.costPerUnit || 0);
      }
    });

    return {
      totalValuation,
      totalItems: inventory.length,
      lowCount,
      outCount,
      expiredCount,
      criticalExpiryCount,
      warningExpiryCount,
      totalShortageValue,
    };
  }, [inventory, systemSettings.lowStockAlertThreshold]);

  // Filtered Raw Materials
  const filteredInventory = useMemo(() => {
    return inventory.filter((item) => {
      const q = searchQuery.toLowerCase().trim();
      const matchSearch =
        !q ||
        item.name.toLowerCase().includes(q) ||
        (item.urduName && item.urduName.toLowerCase().includes(q)) ||
        (item.itemCode && item.itemCode.toLowerCase().includes(q)) ||
        item.category.toLowerCase().includes(q) ||
        (item.location && item.location.toLowerCase().includes(q)) ||
        (item.batchNumber && item.batchNumber.toLowerCase().includes(q)) ||
        (item.supplier && item.supplier.toLowerCase().includes(q));

      const matchCategory = selectedCategory === 'All' || item.category === selectedCategory;
      const matchLocation = selectedLocation === 'All' || item.location === selectedLocation;

      const level = getStockLevel(item);
      const matchStatus =
        statusFilter === 'all' ||
        (statusFilter === 'ok' && level === 'ok') ||
        (statusFilter === 'low' && (level === 'low' || level === 'critical')) ||
        (statusFilter === 'out' && level === 'out');

      return matchSearch && matchCategory && matchLocation && matchStatus;
    });
  }, [inventory, searchQuery, selectedCategory, selectedLocation, statusFilter]);

  // Filtered Expiries
  const filteredExpiries = useMemo(() => {
    return inventory
      .map((item) => ({ item, expiry: getExpiryStatus(item) }))
      .filter(({ item, expiry }) => {
        const q = searchQuery.toLowerCase().trim();
        const matchSearch =
          !q ||
          item.name.toLowerCase().includes(q) ||
          (item.itemCode && item.itemCode.toLowerCase().includes(q)) ||
          item.category.toLowerCase().includes(q);

        const matchFilter =
          expiryFilter === 'all'
            ? expiry.status !== 'none'
            : expiry.status === expiryFilter;

        return matchSearch && matchFilter;
      })
      .sort((a, b) => (a.expiry.daysRemaining ?? 999) - (b.expiry.daysRemaining ?? 999));
  }, [inventory, searchQuery, expiryFilter]);

  // Low Stock & Shortage Reorder Items
  const lowStockItems = useMemo(() => {
    const fallbackThresh = systemSettings.lowStockAlertThreshold || 10;
    return inventory
      .filter((item) => {
        const effThresh = item.threshold ?? fallbackThresh;
        const level = getStockLevel({ ...item, threshold: effThresh });
        const matchSearch =
          !searchQuery ||
          item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          (item.itemCode && item.itemCode.toLowerCase().includes(searchQuery.toLowerCase())) ||
          item.category.toLowerCase().includes(searchQuery.toLowerCase());
        return (level === 'low' || level === 'critical' || level === 'out') && matchSearch;
      })
      .map((item) => {
        const effThresh = item.threshold ?? fallbackThresh;
        const targetStock = Math.ceil(effThresh * 1.5);
        const shortage = Math.max(1, targetStock - item.stock);
        const estCost = shortage * (item.costPerUnit || 0);
        return { item, targetStock, shortage, estCost };
      });
  }, [inventory, searchQuery, systemSettings.lowStockAlertThreshold]);

  // Inward Receiving Logs (Movements of type 'receive')
  const receivingLogs = useMemo(() => {
    return stockMovements
      .filter((m) => m.type === 'receive')
      .filter((m) => {
        const q = searchQuery.toLowerCase().trim();
        return (
          !q ||
          m.itemName.toLowerCase().includes(q) ||
          (m.invoiceNo && m.invoiceNo.toLowerCase().includes(q)) ||
          (m.grnNo && m.grnNo.toLowerCase().includes(q)) ||
          (m.supplier && m.supplier.toLowerCase().includes(q)) ||
          (m.by && m.by.toLowerCase().includes(q)) ||
          (m.batchNumber && m.batchNumber.toLowerCase().includes(q)) ||
          (m.itemCode && m.itemCode.toLowerCase().includes(q))
        );
      });
  }, [stockMovements, searchQuery]);

  // Group multi-item deliveries by GRN / Invoice # so 1 supplier invoice with N items appears as a unified GRN shipment
  const groupedReceivingShipments = useMemo(() => {
    const map = new Map<
      string,
      {
        groupKey: string;
        grnNo: string;
        invoiceNo: string;
        supplier: string;
        receivedBy: string;
        at: number;
        totalAmount: number;
        items: StockMovement[];
      }
    >();

    receivingLogs.forEach((m) => {
      const key = m.grnNo
        ? m.grnNo
        : m.invoiceNo
        ? `inv_${m.invoiceNo}_${Math.floor((m.at || 0) / 60000)}`
        : m.id;
      const existing = map.get(key);
      const lineAmt = (m.qty || 0) * (m.unitCost || 0);
      if (existing) {
        existing.items.push(m);
        existing.totalAmount += lineAmt;
        if ((m.at || 0) > existing.at) existing.at = m.at;
      } else {
        map.set(key, {
          groupKey: key,
          grnNo: m.grnNo || `GRN-${m.id.slice(-6).toUpperCase()}`,
          invoiceNo: m.invoiceNo || 'N/A',
          supplier: m.supplier || 'Direct Vendor',
          receivedBy: m.by || 'Storekeeper',
          at: m.at || Date.now(),
          totalAmount: lineAmt,
          items: [m],
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => b.at - a.at);
  }, [receivingLogs]);

  const receivingStats = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayTs = startOfToday.getTime();
    let totalPurchaseValue = 0;
    let totalLineItems = 0;
    let todayShipments = 0;

    groupedReceivingShipments.forEach((g) => {
      totalPurchaseValue += g.totalAmount;
      totalLineItems += g.items.length;
      if (g.at >= todayTs) todayShipments++;
    });

    return {
      totalShipments: groupedReceivingShipments.length,
      totalLineItems,
      totalPurchaseValue,
      todayShipments,
    };
  }, [groupedReceivingShipments]);

  // All Filtered Stock Movements
  const filteredMovements = useMemo(() => {
    return stockMovements.filter((m) => {
      const matchType = movementFilter === 'all' || m.type === movementFilter;
      const q = searchQuery.toLowerCase().trim();
      const matchSearch =
        !q ||
        m.itemName.toLowerCase().includes(q) ||
        (m.itemCode && m.itemCode.toLowerCase().includes(q)) ||
        (m.note && m.note.toLowerCase().includes(q)) ||
        (m.by && m.by.toLowerCase().includes(q)) ||
        (m.invoiceNo && m.invoiceNo.toLowerCase().includes(q));
      return matchType && matchSearch;
    });
  }, [stockMovements, movementFilter, searchQuery]);

  // STRICT SEPARATION: Floor Chiller Beverages ONLY (Excludes Juice Bar prepared drinks, Menu dishes & Extras Store items!)
  const beverageInventory = useMemo(() => {
    return inventory.filter((item) => {
      if (!isChillerBeverageItem(item)) return false;

      const q = searchQuery.toLowerCase().trim();
      const matchSearch =
        !q ||
        item.name.toLowerCase().includes(q) ||
        (item.itemCode && item.itemCode.toLowerCase().includes(q)) ||
        (item.location && item.location.toLowerCase().includes(q));
      return matchSearch;
    });
  }, [inventory, searchQuery]);

  // Beverages / Extra Drinks stored in Extras Store or Juice Bar Station (Separated from Floor Chillers)
  const extrasStoreBeverages = useMemo(() => {
    return inventory.filter((item) => {
      if (isChillerBeverageItem(item)) return false;
      const cat = (item.category || '').toLowerCase();
      const loc = (item.location || '').toLowerCase();
      return (
        item.beverageStorageMode === 'extras_store' ||
        item.beverageStorageMode === 'juice_bar' ||
        loc.includes('extras') ||
        loc.includes('juice bar') ||
        cat === 'beverages' ||
        cat === 'drinks'
      );
    });
  }, [inventory]);

  // Menu Drinks Prepared Fresh at Juice Bar (e.g. Mint Margarita, Pina Colada, Mojitos, Shakes) — Separated from Chillers!
  const juiceBarPreparedMenuItems = useMemo(() => {
    return (menuItems || []).filter((m) => {
      if (m.beverageHandling === 'chiller_drink' || m.beverageHandling === 'extras_store') return false;
      return (
        m.beverageHandling === 'juice_bar_prepared' ||
        isJuiceBarPreparedName(m.name, m.category) ||
        (m.station === 'juice' && !/coke|coca cola|sprite|fanta|pepsi|7up|dew|mirinda|sting|mineral water|^water$|soft drink/i.test(m.name))
      );
    });
  }, [menuItems]);

  // Floor Chillers Comprehensive Summary (Supports 5 Standard Floors + Any Custom Floor Chiller Zones!)
  const floorChillersSummary = useMemo(() => {
    return allChillerFloors.map((floor) => {
      let totalDrinks = 0;
      const products: { item: InventoryItem; qty: number; isLow: boolean }[] = [];
      beverageInventory.forEach((item) => {
        const qty = Number(item.chillerStock?.[floor] || 0);
        totalDrinks += qty;
        if (qty > 0 || (item.chillerThreshold && qty <= item.chillerThreshold)) {
          products.push({
            item,
            qty,
            isLow: qty <= (item.chillerThreshold || 5),
          });
        }
      });
      return {
        floor,
        totalDrinks,
        products,
        lowStockAlerts: products.filter((p) => p.isLow).length,
      };
    });
  }, [beverageInventory, allChillerFloors]);

  // Storage Zones Breakdown (Dynamic across all configured & custom Storage Zones)
  const storageZoneBreakdown = useMemo(() => {
    const zoneMap: Record<string, { items: InventoryItem[]; count: number; totalValue: number }> = {};
    allStorageZoneNames.forEach((loc) => {
      zoneMap[loc] = { items: [], count: 0, totalValue: 0 };
    });

    inventory.forEach((item) => {
      const loc = item.location || 'Main Central Store';
      if (!zoneMap[loc]) {
        zoneMap[loc] = { items: [], count: 0, totalValue: 0 };
      }
      zoneMap[loc].items.push(item);
      zoneMap[loc].count += item.stock || 0;
      zoneMap[loc].totalValue += (item.stock || 0) * (item.costPerUnit || 0);
    });

    return zoneMap;
  }, [inventory, allStorageZoneNames]);

  // Kitchen Handover Records
  const kitchenHandovers = useMemo(() => {
    return stockMovements.filter(
      (m) =>
        m.type === 'handover' ||
        (m.note && m.note.toLowerCase().includes('kitchen')) ||
        (m.toLocation && m.toLocation.toLowerCase().includes('kitchen'))
    );
  }, [stockMovements]);

  // Live Beverage Order Deductions
  const liveBeverageDeductionLogs = useMemo(() => {
    return stockMovements.filter(
      (m) =>
        m.type === 'usage' &&
        ((m.note && m.note.toLowerCase().includes('chiller')) ||
          (m.fromLocation && m.fromLocation.toLowerCase().includes('chiller')) ||
          (m.fromFloor && m.fromFloor.length > 0))
    );
  }, [stockMovements]);

  // Tracked Dishes in Menu
  const trackedDishes = useMemo(() => {
    return menuItems.filter((m) => {
      const q = searchQuery.toLowerCase().trim();
      return !q || m.name.toLowerCase().includes(q) || m.category.toLowerCase().includes(q);
    });
  }, [menuItems, searchQuery]);

  // Paginations
  const rawPagination = usePagination({
    data: filteredInventory,
    initialPageSize: 12,
  });

  const receivingPagination = usePagination({
    data: groupedReceivingShipments,
    initialPageSize: 10,
  });

  const expiriesPagination = usePagination({
    data: filteredExpiries,
    initialPageSize: 10,
  });

  const movementsPagination = usePagination({
    data: filteredMovements,
    initialPageSize: 15,
  });

  // ---------------- Handlers ----------------

  // Smart Auto-Generated Unique SKU Helper (Never duplicates even after deletions)
  const generateNextSkuCode = (categoryName?: string) => {
    const cleanCat = (categoryName || '').replace(/[^a-zA-Z]/g, '').toUpperCase();
    const prefixMap: Record<string, string> = {
      MEAT: 'MT',
      PRODUCE: 'PR',
      GRAINS: 'GR',
      DAIRY: 'DR',
      PANTRY: 'PN',
      BEVERAGES: 'BV',
      FUEL: 'FL',
      PACKAGING: 'PK',
      SUPPLIES: 'SP',
    };
    const prefix = prefixMap[cleanCat] || (cleanCat.length >= 2 ? cleanCat.slice(0, 2) : 'RM');
    let maxNum = 0;
    const existingCodes = new Set<string>();
    inventory.forEach((it) => {
      if (it.itemCode) {
        existingCodes.add(it.itemCode.toUpperCase());
        const m = it.itemCode.match(/(\d+)$/);
        if (m) {
          const n = parseInt(m[1], 10);
          if (Number.isFinite(n) && n > maxNum) maxNum = n;
        }
      }
    });
    let nextNum = Math.max(maxNum + 1, inventory.length + 1);
    let candidate = `SKU-${prefix}-${String(nextNum).padStart(3, '0')}`;
    while (existingCodes.has(candidate)) {
      nextNum++;
      candidate = `SKU-${prefix}-${String(nextNum).padStart(3, '0')}`;
    }
    return candidate;
  };

  const resetAddFormFresh = () => {
    const defaultCat = allCategories[0] || INVENTORY_CATEGORIES[0];
    const autoSku = generateNextSkuCode(defaultCat);
    const numMatch = autoSku.match(/(\d+)$/);
    const seqStr = numMatch ? numMatch[1] : String(inventory.length + 1).padStart(3, '0');
    setFormItemCode(autoSku);
    setFormName('');
    setFormUrduName('');
    setFormCategory(defaultCat);
    setBatchCategory(defaultCat);
    setAddModalMode('batch');
    // Only pre-fill catalog items not already present in live inventory (prevents accidental duplicate SKU creation)
    const existingNames = new Set(inventory.map((it) => (it.name || '').trim().toLowerCase()));
    const catalog = getCatalogForCategory(defaultCat).filter(
      (c) => !existingNames.has(c.name.trim().toLowerCase())
    );
    const freshBatchItems: BatchInventoryItem[] =
      catalog.length > 0
        ? catalog.map((c, i) => ({
            id: `batch-${Date.now()}-${i + 1}`,
            name: c.name,
            category: defaultCat,
            unit: c.unit || 'kg',
            stock: '10',
            cost: String(c.defaultCost),
            threshold: '5',
          }))
        : [
            {
              id: `batch-${Date.now()}-1`,
              name: '',
              category: defaultCat,
              unit: 'kg',
              stock: '',
              cost: '',
              threshold: '5',
            },
          ];
    setBatchItems(freshBatchItems);
    addFormBaselineRef.current = buildAddFormSignature('batch', freshBatchItems, '', '', '');
    setShowInlineCatCreator(false);
    setInlineNewCatInput('');
    setShowInlineZoneCreator(false);
    setInlineNewZoneInput('');
    setFormBeverageStorageMode('standard');
    setFormLocation(allStorageZoneNames[0] || 'Main Central Store');
    setFormUnit('kg');
    setFormStock('');
    setFormThreshold(String(systemSettings.lowStockAlertThreshold || 10));
    setFormCost('');
    setFormSupplier('');
    setFormSupplierPhone('');
    setFormBatchNumber(`B-${new Date().getFullYear()}-${seqStr}`);
    setFormExpiryDays('30');
    setFormInvoiceNo('');
  };

  const handleDiscardAddDraft = () => {
    const doDiscard = () => {
      clearWebDraft(addDraftKey);
      setSavedAddDraftCount(0);
      resetAddFormFresh();
    };
    if (Platform.OS === 'web') {
      if (window.confirm('Clear unsaved Add Item draft and start fresh?')) doDiscard();
    } else {
      Alert.alert('Discard Draft', 'Clear unsaved Add Item draft and start fresh?', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: doDiscard },
      ]);
    }
  };

  const handleOpenAdd = () => {
    if (!canAddInventory) {
      alertMsg('Permission Denied', 'You do not have permission to add inventory items.');
      return;
    }
    setReturnToReceiveTarget(null);
    const saved = readWebDraft<AddDraftSnapshot>(addDraftKey);
    if (saved && hasMeaningfulAddDraft(saved.addModalMode || 'batch', saved.batchItems || [], saved.formName || '')) {
      addFormBaselineRef.current = '';
      setAddModalMode(saved.addModalMode || 'batch');
      setBatchCategory(saved.batchCategory || allCategories[0] || INVENTORY_CATEGORIES[0]);
      setBatchItems(Array.isArray(saved.batchItems) && saved.batchItems.length > 0 ? saved.batchItems : []);
      setFormItemCode(saved.formItemCode || generateNextSkuCode(saved.formCategory || allCategories[0]));
      setFormName(saved.formName || '');
      setFormUrduName(saved.formUrduName || '');
      setFormCategory(saved.formCategory || allCategories[0] || INVENTORY_CATEGORIES[0]);
      setFormLocation(saved.formLocation || allStorageZoneNames[0] || 'Main Central Store');
      setFormBeverageStorageMode(saved.formBeverageStorageMode || 'standard');
      setFormUnit(saved.formUnit || 'kg');
      setFormStock(saved.formStock || '');
      setFormThreshold(saved.formThreshold || String(systemSettings.lowStockAlertThreshold || 10));
      setFormCost(saved.formCost || '');
      setFormSupplier(saved.formSupplier || '');
      setFormSupplierPhone(saved.formSupplierPhone || '');
      setFormBatchNumber(saved.formBatchNumber || `B-${new Date().getFullYear()}-001`);
      setFormExpiryDays(saved.formExpiryDays || '30');
      setFormInvoiceNo(saved.formInvoiceNo || '');
      setShowInlineCatCreator(false);
      setInlineNewCatInput('');
      setShowInlineZoneCreator(false);
      setInlineNewZoneInput('');
      setShowAddModal(true);
      return;
    }
    resetAddFormFresh();
    setShowAddModal(true);
  };

  const handleOpenEdit = (item: InventoryItem) => {
    if (!canEditInventory) {
      alertMsg('Permission Denied', 'You do not have permission to edit inventory items.');
      return;
    }
    setSelectedItem(item);
    setFormItemCode(item.itemCode || '');
    setFormName(item.name);
    setFormUrduName(item.urduName || '');
    setFormCategory(item.category);
    setFormLocation(item.location || allStorageZoneNames[0] || 'Main Central Store');
    setFormBeverageStorageMode(
      item.beverageStorageMode ||
        (isChillerBeverageItem(item)
          ? 'chiller'
          : (item.location || '').toLowerCase().includes('extras')
          ? 'extras_store'
          : (item.location || '').toLowerCase().includes('juice bar')
          ? 'juice_bar'
          : 'standard')
    );
    setShowInlineZoneCreator(false);
    setInlineNewZoneInput('');
    setFormUnit(item.unit);
    setFormStock(item.stock.toString());
    setFormThreshold(item.threshold.toString());
    setFormCost(item.costPerUnit ? item.costPerUnit.toString() : '');
    setFormSupplier(item.supplier || '');
    setFormSupplierPhone(item.supplierPhone || '');
    setFormBatchNumber(item.batchNumber || '');
    setFormInvoiceNo(item.invoiceNo || '');
    if (item.expiryDate) {
      const days = Math.max(0, Math.ceil((item.expiryDate - Date.now()) / 86400000));
      setFormExpiryDays(days.toString());
    } else {
      setFormExpiryDays('');
    }
    setShowEditModal(true);
  };

  const handleOpenMovement = (item: InventoryItem, defaultType: StockMovementType = 'receive') => {
    const allowed = defaultType === 'receive' ? canAddInventory || canEditInventory : canEditInventory;
    if (!allowed) {
      alertMsg('Permission Denied', 'You do not have permission to adjust inventory stock.');
      return;
    }
    setSelectedItem(item);
    setMovementType(defaultType);
    setMovementQty('');
    setMovementNote('');
    setShowMovementModal(true);
  };

  const createReceiveLine = (preset?: InventoryItem, index = 1): ReceiveLineItem => {
    const yr = new Date().getFullYear();
    const rand = Math.floor(100 + Math.random() * 900);
    return {
      rowId: `rl_${Date.now()}_${index}_${rand}`,
      itemId: preset?.id || '',
      qty: '',
      unit: preset?.unit || 'kg',
      unitCost: preset?.costPerUnit ? preset.costPerUnit.toString() : '',
      expiryDays: '30',
      batchNumber: `B-${yr}-${rand}`,
      location: preset?.location || STORAGE_LOCATIONS[0],
    };
  };

  const resetReceiveFormFresh = (presetItem?: InventoryItem) => {
    const matchedRegistered = presetItem?.supplier
      ? suppliers.find((s) => s.name.trim().toLowerCase() === presetItem.supplier!.trim().toLowerCase())
      : undefined;
    const defaultSup = matchedRegistered?.name || suppliers[0]?.name || presetItem?.supplier || '';
    setRecSupplier(defaultSup);
    setRecCustomSupplier(suppliers.length === 0);
    setRecInvoiceNo(`INV-${Date.now().toString().slice(-4)}`);
    const defaultStaff = user?.name || staffList[0]?.name || 'Storekeeper';
    setRecReceivedBy(defaultStaff);
    setRecNotes('');
    setRecPostToKhata(true);
    setRecAmountPaidNow('0');
    setRecLines([createReceiveLine(presetItem, 1)]);
  };

  const handleDiscardReceiveDraft = () => {
    const doDiscard = () => {
      clearWebDraft(receiveDraftKey);
      setSavedReceiveDraftCount(0);
      resetReceiveFormFresh();
    };
    if (Platform.OS === 'web') {
      if (window.confirm('Discard all unsaved Stock-In / GRN rows and start fresh?')) doDiscard();
    } else {
      Alert.alert('Discard Stock-In Draft', 'Discard all unsaved Stock-In / GRN rows and start fresh?', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: doDiscard },
      ]);
    }
  };

  const handleOpenReceiveModal = (presetItem?: InventoryItem) => {
    if (!canAddInventory && !canEditInventory) {
      alertMsg('Permission Denied', 'You do not have permission to receive inventory stock.');
      return;
    }
    const saved = readWebDraft<ReceiveDraftSnapshot>(receiveDraftKey);
    if (
      saved &&
      Array.isArray(saved.recLines) &&
      saved.recLines.length > 0 &&
      hasMeaningfulReceiveDraft(saved.recLines, saved.recNotes || '')
    ) {
      setRecSupplier(saved.recSupplier || suppliers[0]?.name || '');
      setRecCustomSupplier(Boolean(saved.recCustomSupplier));
      setRecInvoiceNo(saved.recInvoiceNo || `INV-${Date.now().toString().slice(-4)}`);
      setRecReceivedBy(saved.recReceivedBy || user?.name || staffList[0]?.name || 'Storekeeper');
      setRecNotes(saved.recNotes || '');
      let restoredLines = saved.recLines;
      if (presetItem && !restoredLines.some((l) => l.itemId === presetItem.id)) {
        restoredLines = [...restoredLines, createReceiveLine(presetItem, restoredLines.length + 1)];
      }
      setRecLines(restoredLines);
      setShowReceiveModal(true);
      return;
    }
    resetReceiveFormFresh(presetItem);
    setShowReceiveModal(true);
  };

  const handleAddReceiveLine = () => {
    setRecLines((prev) => [...prev, createReceiveLine(undefined, prev.length + 1)]);
  };

  const handleOpenAddFromReceive = (rowId?: string) => {
    if (!canAddInventory) {
      alertMsg('Permission Denied', 'You do not have permission to add inventory items.');
      return;
    }
    setReturnToReceiveTarget(rowId ? { mode: 'replace', rowId } : { mode: 'smart' });
    resetAddFormFresh();
    setAddModalMode('single');
    setFormStock('0');
    setFormSupplier(recSupplier.trim());
    setFormInvoiceNo(recInvoiceNo.trim());
    setShowReceiveModal(false);
    setShowAddModal(true);
  };

  const handleCloseAddModal = () => {
    setShowAddModal(false);
    if (returnToReceiveTarget) {
      setReturnToReceiveTarget(null);
      setShowReceiveModal(true);
    }
  };

  const applyCreatedSkusToReceiveLines = (
    createdItems: InventoryItem[],
    target: { mode: 'replace'; rowId: string } | { mode: 'smart' }
  ) => {
    if (createdItems.length === 0) return;
    setRecLines((prev) => {
      const next = prev.slice();
      const first = createdItems[0];
      const applyItemToRow = (line: ReceiveLineItem, inv: InventoryItem): ReceiveLineItem => ({
        ...line,
        itemId: inv.id,
        unit: inv.unit || line.unit || 'kg',
        unitCost: inv.costPerUnit ? inv.costPerUnit.toString() : '',
        location: inv.location || line.location || STORAGE_LOCATIONS[0],
      });

      if (target.mode === 'replace') {
        const idx = next.findIndex((l) => l.rowId === target.rowId);
        if (idx >= 0) {
          next[idx] = applyItemToRow(next[idx], first);
        } else {
          next.push(createReceiveLine(first, next.length + 1));
        }
      } else {
        const lastIdx = next.length - 1;
        if (lastIdx >= 0 && !next[lastIdx].qty?.trim()) {
          next[lastIdx] = applyItemToRow(next[lastIdx], first);
        } else {
          next.push(createReceiveLine(first, next.length + 1));
        }
      }

      for (let i = 1; i < createdItems.length; i++) {
        next.push(createReceiveLine(createdItems[i], next.length + 1));
      }
      return next;
    });
  };

  const handleRemoveReceiveLine = (rowId: string) => {
    setRecLines((prev) => (prev.length > 1 ? prev.filter((l) => l.rowId !== rowId) : prev));
  };

  const handleUpdateReceiveLine = (rowId: string, patch: Partial<ReceiveLineItem>) => {
    setRecLines((prev) =>
      prev.map((line) => {
        if (line.rowId !== rowId) return line;
        const updated = { ...line, ...patch };
        if (patch.itemId && patch.itemId !== line.itemId) {
          const inv = inventory.find((i) => i.id === patch.itemId);
          if (inv) {
            updated.unit = inv.unit || updated.unit;
            updated.unitCost = inv.costPerUnit ? inv.costPerUnit.toString() : '';
            updated.location = inv.location || updated.location;
          }
        }
        return updated;
      })
    );
  };

  const receiveDraftSummary = useMemo(() => {
    let validCount = 0;
    let totalQty = 0;
    let grandTotal = 0;
    recLines.forEach((l) => {
      const q = parseFloat(l.qty) || 0;
      const c = parseFloat(l.unitCost) || 0;
      if (l.itemId && q > 0) {
        validCount++;
        totalQty += q;
        grandTotal += q * c;
      }
    });
    return { validCount, totalQty, grandTotal };
  }, [recLines]);

  const handleSaveAdd = () => {
    if (!canAddInventory) {
      alertMsg('Permission Denied', 'You do not have permission to add inventory items.');
      return;
    }

    if (addModalMode === 'batch') {
      const validItems = batchItems.filter((it) => it.name.trim());
      if (validItems.length === 0) {
        alertMsg('No Items', 'Please enter at least one inventory item with a valid name.');
        return;
      }
      const prevInvIds = new Set((useOpsStore.getState().inventory || []).map((i) => i.id));
      let totalStockAdded = 0;
      let totalValueAdded = 0;
      const expiryDaysNum = parseInt(formExpiryDays, 10);
      const expiryDate = Number.isFinite(expiryDaysNum) && expiryDaysNum > 0 ? Date.now() + expiryDaysNum * 86400000 : undefined;

      validItems.forEach((it, idx) => {
        const q = parseFloat(it.stock) || 0;
        const c = parseFloat(it.cost) || 0;
        const thresh = parseFloat(it.threshold || '') || (systemSettings.lowStockAlertThreshold || 5);
        const itemSku = generateNextSkuCode(it.category || batchCategory);
        totalStockAdded += q;
        totalValueAdded += q * c;

        const effectiveMode: BeverageStorageMode =
          formBeverageStorageMode !== 'standard'
            ? formBeverageStorageMode
            : (it.category || batchCategory).toLowerCase() === 'beverages' && !isJuiceBarPreparedName(it.name, it.category || batchCategory)
            ? 'extras_store'
            : 'standard';
        const effectiveLoc =
          effectiveMode === 'chiller'
            ? formLocation || 'Beverage Cold Room'
            : effectiveMode === 'extras_store'
            ? (formLocation === 'Beverage Cold Room' ? 'Extras Store' : formLocation || 'Extras Store')
            : effectiveMode === 'juice_bar'
            ? 'Juice Bar Station'
            : formLocation || 'Main Central Store';
        const initialChillers =
          effectiveMode === 'chiller'
            ? allChillerFloors.reduce((acc, fl) => {
                acc[fl] = Math.max(0, Math.floor(q / Math.max(1, allChillerFloors.length)));
                return acc;
              }, {} as Record<string, number>)
            : undefined;

        addInventoryItem({
          itemCode: itemSku,
          name: it.name.trim(),
          urduName: it.urduName?.trim() || undefined,
          category: it.category || batchCategory,
          location: effectiveLoc,
          beverageStorageMode: effectiveMode,
          chillerStock: initialChillers,
          chillerThreshold: effectiveMode === 'chiller' ? 6 : undefined,
          unit: it.unit || 'kg',
          stock: q,
          threshold: thresh,
          costPerUnit: c,
          supplier: formSupplier.trim() || undefined,
          supplierPhone: formSupplierPhone.trim() || undefined,
          batchNumber: formBatchNumber.trim() ? `${formBatchNumber.trim()}-${idx + 1}` : undefined,
          invoiceNo: formInvoiceNo.trim() || undefined,
          expiryDate,
        });
      });

      const latestOpsAfterBulk = useOpsStore.getState();
      const addedNamesLower = new Set(validItems.map((v) => v.name.trim().toLowerCase()));
      const bulkSyncedItems = (latestOpsAfterBulk.inventory || []).filter((i) => i && addedNamesLower.has(i.name.trim().toLowerCase()));
      pushInventoryAtomicToServer({
        items: bulkSyncedItems,
        categories: latestOpsAfterBulk.inventoryCategories,
      });
      broadcastImmediately();
      if (returnToReceiveTarget) {
        const newlyCreatedBulk = (latestOpsAfterBulk.inventory || []).filter((i) => i && !prevInvIds.has(i.id));
        applyCreatedSkusToReceiveLines(
          newlyCreatedBulk.length > 0 ? newlyCreatedBulk : bulkSyncedItems,
          returnToReceiveTarget
        );
        setReturnToReceiveTarget(null);
        setShowAddModal(false);
        setShowReceiveModal(true);
        return;
      }
      clearWebDraft(addDraftKey);
      setSavedAddDraftCount(0);
      setShowAddModal(false);
      alertMsg(
        'Inventory Added',
        `Successfully registered ${validItems.length} items (${totalStockAdded} units).\nTotal Stock Value: Rs. ${totalValueAdded.toLocaleString()}`
      );
      return;
    }

    // ---------------- SINGLE ITEM MODE ----------------
    if (!formName.trim()) {
      alertMsg('Missing Name', 'Please enter the item name.');
      return;
    }
    const prevSingleInvIds = new Set((useOpsStore.getState().inventory || []).map((i) => i.id));
    const stockNum = parseFloat(formStock) || 0;
    const defaultThresh = systemSettings.lowStockAlertThreshold || 10;
    const parsedThresh = parseFloat(formThreshold);
    const threshNum = Number.isFinite(parsedThresh) && parsedThresh > 0 ? parsedThresh : defaultThresh;
    const costNum = parseFloat(formCost) || 0;
    const expiryDaysNum = parseInt(formExpiryDays, 10);

    const singleMode: BeverageStorageMode = formBeverageStorageMode;
    const singleLoc =
      singleMode === 'chiller'
        ? formLocation || 'Beverage Cold Room'
        : singleMode === 'extras_store' && formLocation === 'Beverage Cold Room'
        ? 'Extras Store'
        : singleMode === 'juice_bar' && formLocation === 'Beverage Cold Room'
        ? 'Juice Bar Station'
        : formLocation || 'Main Central Store';
    const singleChillers =
      singleMode === 'chiller'
        ? allChillerFloors.reduce((acc, fl) => {
            acc[fl] = Math.max(0, Math.floor(stockNum / Math.max(1, allChillerFloors.length)));
            return acc;
          }, {} as Record<string, number>)
        : undefined;

    addInventoryItem({
      itemCode: formItemCode.trim() || undefined,
      name: formName.trim(),
      urduName: formUrduName.trim() || undefined,
      category: formCategory,
      location: singleLoc,
      beverageStorageMode: singleMode,
      chillerStock: singleChillers,
      chillerThreshold: singleMode === 'chiller' ? 6 : undefined,
      unit: formUnit,
      stock: stockNum,
      threshold: threshNum,
      costPerUnit: costNum,
      supplier: formSupplier.trim() || undefined,
      supplierPhone: formSupplierPhone.trim() || undefined,
      batchNumber: formBatchNumber.trim() || undefined,
      invoiceNo: formInvoiceNo.trim() || undefined,
      expiryDate: Number.isFinite(expiryDaysNum) && expiryDaysNum > 0 ? Date.now() + expiryDaysNum * 86400000 : undefined,
    });
    const latestOpsAfterSingle = useOpsStore.getState();
    const singleMatched = (latestOpsAfterSingle.inventory || []).filter(
      (i) => i && i.name.trim().toLowerCase() === formName.trim().toLowerCase()
    );
    pushInventoryAtomicToServer({
      items: singleMatched,
      categories: latestOpsAfterSingle.inventoryCategories,
    });
    broadcastImmediately();
    if (returnToReceiveTarget) {
      const latestInv = latestOpsAfterSingle.inventory || [];
      const createdSingle =
        latestInv.find((i) => i && !prevSingleInvIds.has(i.id)) ||
        latestInv.find(
          (i) =>
            i &&
            i.name.trim().toLowerCase() === formName.trim().toLowerCase() &&
            (i.location || '').trim().toLowerCase() === singleLoc.trim().toLowerCase()
        ) ||
        singleMatched[0];
      if (createdSingle) {
        applyCreatedSkusToReceiveLines([createdSingle], returnToReceiveTarget);
      }
      setReturnToReceiveTarget(null);
      setShowAddModal(false);
      setShowReceiveModal(true);
      return;
    }
    clearWebDraft(addDraftKey);
    setSavedAddDraftCount(0);

    setShowAddModal(false);
    alertMsg('Success', `"${formName.trim()}" added to inventory.`);
  };

  const handleSaveEdit = () => {
    if (!canEditInventory) {
      alertMsg('Permission Denied', 'You do not have permission to edit inventory items.');
      return;
    }
    if (!selectedItem) return;
    if (!formName.trim()) {
      alertMsg('Missing Name', 'Please enter the item name.');
      return;
    }

    const stockNum = parseFloat(formStock) || 0;
    const parsedEditThresh = parseFloat(formThreshold);
    const threshNum = Number.isFinite(parsedEditThresh) && parsedEditThresh > 0 ? parsedEditThresh : (systemSettings.lowStockAlertThreshold || 10);
    const costNum = parseFloat(formCost) || 0;
    const expiryDaysNum = parseInt(formExpiryDays, 10);

    const editChillers =
      formBeverageStorageMode === 'chiller'
        ? selectedItem.chillerStock && Object.keys(selectedItem.chillerStock).length > 0
          ? selectedItem.chillerStock
          : allChillerFloors.reduce((acc, fl) => {
              acc[fl] = Math.max(0, Math.floor(stockNum / Math.max(1, allChillerFloors.length)));
              return acc;
            }, {} as Record<string, number>)
        : undefined;

    updateInventoryItem(selectedItem.id, {
      itemCode: formItemCode.trim() || undefined,
      name: formName.trim(),
      urduName: formUrduName.trim() || undefined,
      category: formCategory,
      location: formLocation,
      beverageStorageMode: formBeverageStorageMode,
      chillerStock: editChillers,
      unit: formUnit,
      stock: stockNum,
      threshold: threshNum,
      costPerUnit: costNum,
      supplier: formSupplier.trim() || undefined,
      supplierPhone: formSupplierPhone.trim() || undefined,
      batchNumber: formBatchNumber.trim() || undefined,
      invoiceNo: formInvoiceNo.trim() || undefined,
      expiryDate: Number.isFinite(expiryDaysNum) && expiryDaysNum > 0 ? Date.now() + expiryDaysNum * 86400000 : undefined,
    });
    const editedRec = (useOpsStore.getState().inventory || []).find((i) => i && i.id === selectedItem.id);
    if (editedRec) {
      pushInventoryAtomicToServer({
        items: [editedRec],
        categories: useOpsStore.getState().inventoryCategories,
      });
    }
    broadcastImmediately();

    setShowEditModal(false);
    alertMsg('Updated', `"${formName.trim()}" updated successfully.`);
  };

  const handleSaveMovement = () => {
    const allowed = movementType === 'receive' ? canAddInventory || canEditInventory : canEditInventory;
    if (!allowed) {
      alertMsg('Permission Denied', 'You do not have permission to adjust inventory stock.');
      return;
    }
    if (!selectedItem) return;
    const qtyNum = parseFloat(movementQty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      alertMsg('Invalid Quantity', 'Please enter a valid positive quantity.');
      return;
    }

    recordStockMovement(
      selectedItem.id,
      movementType,
      qtyNum,
      movementNote.trim() || undefined,
      'Staff'
    );
    const opsAfterMv = useOpsStore.getState();
    const mvItem = (opsAfterMv.inventory || []).find((i) => i && i.id === selectedItem.id);
    const mvRec = (opsAfterMv.stockMovements || []).find((m) => m && m.itemId === selectedItem.id);
    pushInventoryAtomicToServer({
      items: mvItem ? [mvItem] : [],
      movements: mvRec ? [mvRec] : [],
    });
    broadcastImmediately();

    setShowMovementModal(false);
    const actionLabel =
      movementType === 'receive'
        ? `Added +${qtyNum} ${selectedItem.unit}`
        : movementType === 'usage'
          ? `Deducted -${qtyNum} ${selectedItem.unit} (Kitchen Usage)`
          : movementType === 'wastage'
            ? `Deducted -${qtyNum} ${selectedItem.unit} (Wastage)`
            : `Adjusted to ${qtyNum} ${selectedItem.unit}`;

    alertMsg('Stock Recorded', `${selectedItem.name}: ${actionLabel}`);
  };

  // Submit Multi-Item Goods Receiving & Invoicing (Updates stock for every item atomically)
  const handleSaveReceive = () => {
    if (!canAddInventory && !canEditInventory) {
      alertMsg('Permission Denied', 'You do not have permission to receive inventory stock.');
      return;
    }
    if (!recSupplier.trim()) {
      alertMsg('Select Supplier', 'Please select or enter a Supplier / Vendor name.');
      return;
    }
    if (!recReceivedBy.trim()) {
      alertMsg('Select Staff', 'Please select the Staff member who received the delivery.');
      return;
    }

    const validEntries: {
      inv: InventoryItem;
      qty: number;
      unit: string;
      unitCost: number;
      expiryDate?: number;
      batchNumber: string;
      location: string;
    }[] = [];

    for (let idx = 0; idx < recLines.length; idx++) {
      const line = recLines[idx];
      const inv = inventory.find((i) => i.id === line.itemId);
      const qtyNum = parseFloat(line.qty);
      if (!inv) {
        alertMsg('Select Item', `Row #${idx + 1}: Please select an inventory item.`);
        return;
      }
      if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
        alertMsg('Invalid Quantity', `Row #${idx + 1} (${inv.name}): Please enter a valid quantity greater than 0.`);
        return;
      }
      const unitCostNum = parseFloat(line.unitCost) || inv.costPerUnit || 0;
      const expiryDaysNum = parseInt(line.expiryDays, 10);
      const expiryDate = Number.isFinite(expiryDaysNum) && expiryDaysNum > 0
        ? Date.now() + expiryDaysNum * 86400000
        : undefined;
      validEntries.push({
        inv,
        qty: qtyNum,
        unit: line.unit || inv.unit || 'kg',
        unitCost: unitCostNum,
        expiryDate,
        batchNumber: line.batchNumber.trim() || `B-${new Date().getFullYear()}-${idx + 1}`,
        location: line.location || inv.location || STORAGE_LOCATIONS[0],
      });
    }

    if (validEntries.length === 0) {
      alertMsg('No Items', 'Please add at least one item to receive.');
      return;
    }

    const grnNo = `GRN-${Date.now().toString().slice(-6)}`;
    const invoiceNum = recInvoiceNo.trim() || `INV-${Date.now().toString().slice(-4)}`;
    const supplierName = recSupplier.trim();
    const staffName = recReceivedBy.trim();
    const now = Date.now();

    let grandTotal = 0;
    const grnItems = validEntries.map((entry) => {
      const lineTotal = entry.qty * entry.unitCost;
      grandTotal += lineTotal;

      recordStockMovement(
        entry.inv.id,
        'receive',
        entry.qty,
        `GRN #${grnNo} • Inv #${invoiceNum} from ${supplierName}${recNotes.trim() ? ` — ${recNotes.trim()}` : ''}`,
        staffName,
        {
          supplier: supplierName,
          invoiceNo: invoiceNum,
          batchNumber: entry.batchNumber,
          unitCost: entry.unitCost,
          expiryDate: entry.expiryDate,
          location: entry.location,
          unit: entry.unit,
          grnNo,
        }
      );

      return {
        itemName: entry.inv.name,
        itemCode: entry.inv.itemCode,
        qty: entry.qty,
        unit: entry.unit,
        unitCost: entry.unitCost,
        lineTotal,
        batchNumber: entry.batchNumber,
        location: entry.location,
        expiryDate: entry.expiryDate,
      };
    });

    const opsAfterGrn = useOpsStore.getState();
    const grnItemIds = new Set(validEntries.map((e) => e.inv.id));
    const updatedGrnItems = (opsAfterGrn.inventory || []).filter((i) => i && grnItemIds.has(i.id));
    const newGrnMoves = (opsAfterGrn.stockMovements || []).filter((m) => m && m.grnNo === grnNo);
    pushInventoryAtomicToServer({
      items: updatedGrnItems,
      movements: newGrnMoves,
    });

    // Auto-post GRN bill to Supplier Khata (Ledger) with autoReceiveToInventory: false so stock is NEVER double-counted!
    const matchedSupplier = suppliers.find(
      (s) => s && s.name.trim().toLowerCase() === supplierName.toLowerCase()
    );
    if (recPostToKhata && matchedSupplier && grandTotal > 0) {
      const paidNowNum = Math.max(0, Math.min(grandTotal, parseFloat(recAmountPaidNow) || 0));
      const balDue = Math.max(0, grandTotal - paidNowNum);
      addPurchaseOrder(
        {
          poNumber: grnNo,
          sourceGrnNo: grnNo,
          supplierId: matchedSupplier.id,
          supplierName: matchedSupplier.name,
          supplierType: matchedSupplier.supplierType || 'inventory',
          invoiceNo: invoiceNum,
          orderDate: now,
          deliveryDate: now,
          status: 'received',
          paymentStatus: balDue <= 0 ? 'paid' : paidNowNum > 0 ? 'partial' : 'unpaid',
          items: validEntries.map((entry) => ({
            itemId: entry.inv.id,
            name: entry.inv.name,
            category: entry.inv.category || 'General',
            unit: entry.unit,
            qtyOrdered: entry.qty,
            qtyReceived: entry.qty,
            unitCost: entry.unitCost,
            totalCost: entry.qty * entry.unitCost,
          })),
          subtotal: grandTotal,
          discount: 0,
          tax: 0,
          freight: 0,
          totalAmount: grandTotal,
          amountPaid: paidNowNum,
          balanceDue: balDue,
          paymentMethod: paidNowNum >= grandTotal ? 'cash' : 'credit',
          receivedBy: staffName,
          notes: recNotes.trim()
            ? `Auto-posted from GRN #${grnNo} • ${recNotes.trim()}`
            : `Auto-posted from Inventory Receiving (GRN #${grnNo})`,
        },
        {
          autoReceiveToInventory: false,
          autoRecordExpense: paidNowNum > 0,
          receivedBy: staffName,
        }
      );
      const opsAfterKhata = useOpsStore.getState();
      const updatedSup = (opsAfterKhata.suppliers || []).find((s) => s && s.id === matchedSupplier.id);
      const createdPo = (opsAfterKhata.purchaseOrders || []).find((p) => p && p.sourceGrnNo === grnNo);
      const createdPay = createdPo
        ? (opsAfterKhata.supplierPayments || []).filter((p) => p && p.purchaseOrderId === createdPo.id)
        : [];
      const createdExp = createdPo
        ? (opsAfterKhata.expenses || []).filter((e) => e && e.sourcePOId === createdPo.id)
        : [];
      pushSupplierAtomicToServer({
        suppliers: updatedSup ? [updatedSup] : [],
        purchaseOrders: createdPo ? [createdPo] : [],
        supplierPayments: createdPay,
        expenses: createdExp,
      });
    } else {
      broadcastImmediately();
    }
    clearWebDraft(receiveDraftKey);
    setSavedReceiveDraftCount(0);

    setLastGrn({
      grnNo,
      supplier: supplierName,
      invoiceNo: invoiceNum,
      receivedBy: staffName,
      notes: recNotes.trim() || undefined,
      totalAmount: grandTotal,
      at: now,
      items: grnItems,
    });

    setShowReceiveModal(false);
    setShowGrnModal(true);
  };

  // Dispose Expired / Spoiled Batch as Wastage
  const handleDisposeWastage = (item: InventoryItem) => {
    if (!canEditInventory && !canDeleteInventory) {
      alertMsg('Permission Denied', 'You do not have permission to dispose inventory wastage.');
      return;
    }
    const confirmMsg = `Dispose entire or partial stock of "${item.name}" (${item.stock} ${item.unit}) as Spoilage / Wastage?`;
    const executeDispose = () => {
      recordStockMovement(
        item.id,
        'wastage',
        item.stock,
        `Disposed expired / spoiled batch ${item.batchNumber || ''}`,
        'Kitchen Supervisor'
      );
      const opsAfterWaste = useOpsStore.getState();
      const wasteItem = (opsAfterWaste.inventory || []).find((i) => i && i.id === item.id);
      const wasteMove = (opsAfterWaste.stockMovements || []).find((m) => m && m.itemId === item.id);
      pushInventoryAtomicToServer({
        items: wasteItem ? [wasteItem] : [],
        movements: wasteMove ? [wasteMove] : [],
      });
      broadcastImmediately();
      alertMsg('Disposed', `${item.stock} ${item.unit} marked as wastage.`);
    };

    if (Platform.OS === 'web') {
      if (window.confirm(confirmMsg)) executeDispose();
    } else {
      Alert.alert('Confirm Wastage Write-Off', confirmMsg, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Write Off (Dispose)', style: 'destructive', onPress: executeDispose },
      ]);
    }
  };

  // Send WhatsApp Reorder to Supplier
  const handleSendWhatsAppReorder = (item: InventoryItem, shortageQty: number) => {
    const phone = item.supplierPhone;
    const cleanNumber = phone ? toWhatsAppNumber(phone) : '';
    const message = `*SULTAN RESTAURANT - PURCHASE REORDER ORDER*
---------------------------------------
Supplier: *${item.supplier || 'Vendor'}*
Date: ${new Date().toLocaleDateString('en-GB')}

Item Name: *${item.name}* ${item.urduName ? `(${item.urduName})` : ''}
Item Code: *${item.itemCode || 'N/A'}*
Current Stock: ${item.stock} ${item.unit} (LOW STOCK ALERT)
Required Quantity: *${shortageQty} ${item.unit}*
Estimated Price: ${item.costPerUnit ? money(item.costPerUnit) : 'As agreed'} / ${item.unit}

Delivery Address: Sultan Restaurant & BBQ, Main Commercial Area
Please confirm delivery schedule and send invoice copy. Shukriya!`;

    const encoded = encodeURIComponent(message);
    if (cleanNumber) {
      Linking.openURL(`https://wa.me/${cleanNumber}?text=${encoded}`);
    } else {
      // Copy to clipboard or open general WA
      Linking.openURL(`https://wa.me/?text=${encoded}`).catch(() => {
        alertMsg('Reorder Message Generated', message);
      });
    }
  };

  const handleDelete = (item: InventoryItem) => {
    if (!canDeleteInventory) {
      alertMsg('Permission Denied', 'You do not have permission to delete inventory items.');
      return;
    }
    const confirmText = `Are you sure you want to delete "${item.name}" from inventory?`;
    const executeDelete = () => {
      deleteInventoryItem(item.id);
      pushInventoryAtomicToServer({ deletedIds: [item.id] });
      broadcastImmediately();
    };
    if (Platform.OS === 'web') {
      if (window.confirm(confirmText)) {
        executeDelete();
      }
    } else {
      Alert.alert('Delete Inventory Item', confirmText, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: executeDelete },
      ]);
    }
  };

  const handleAdjustDishStock = (dish: MenuItem, delta: number) => {
    if (!canEditInventory) {
      alertMsg('Permission Denied', 'You do not have permission to adjust inventory stock.');
      return;
    }
    const current = dish.stockQty || 0;
    const next = Math.max(0, current + delta);
    updateMenuItem(dish.id, {
      trackStock: true,
      stockQty: next,
    });
    broadcastImmediately();
  };

  const alertMsg = (title: string, msg: string) => {
    if (Platform.OS === 'web') {
      window.alert(`${title}: ${msg}`);
    } else {
      Alert.alert(title, msg);
    }
  };

  const getStatusBadge = (item?: InventoryItem | null) => {
    if (!item) {
      return { bg: BRAND.successSoft, text: BRAND.success, label: 'In Stock', icon: 'checkmark-circle' };
    }
    const level = getStockLevel(item);
    switch (level) {
      case 'ok':
        return { bg: BRAND.successSoft, text: BRAND.success, label: 'In Stock', icon: 'checkmark-circle' };
      case 'low':
        return { bg: BRAND.warnSoft, text: BRAND.warn, label: 'Low Stock', icon: 'alert-circle' };
      case 'critical':
      case 'out':
      default:
        return {
          bg: BRAND.dangerSoft,
          text: BRAND.danger,
          label: (item.stock ?? 0) <= 0 ? 'Out of Stock' : 'Critical Low',
          icon: 'close-circle',
        };
    }
  };

  const getMovementConfig = (type?: string) => {
    const t = (type || '').toLowerCase();
    if (t === 'receive' || t === 'in' || t === 'add') {
      return { label: 'Received Stock', color: BRAND.success, bg: BRAND.successSoft, icon: 'arrow-down-circle' };
    }
    if (t === 'usage' || t === 'out' || t === 'used' || t === 'kitchen') {
      return { label: 'Kitchen Usage', color: BRAND.info, bg: BRAND.infoSoft, icon: 'restaurant' };
    }
    if (t === 'wastage' || t === 'waste' || t === 'damage' || t === 'spoilage') {
      return { label: 'Wastage / Spoilage', color: BRAND.danger, bg: BRAND.dangerSoft, icon: 'trash' };
    }
    return { label: 'Manual Adjustment', color: BRAND.purple, bg: BRAND.purpleSoft, icon: 'options' };
  };

  if (user?.role !== 'admin' && !can('canAccessInventory')) {
    return (
      <PermissionDeniedScreen
        moduleName="Inventory & Stock Management"
        urduModuleName="اسٹاک اور انوینٹری"
        requiredPermission="canAccessInventory"
        backRoute={backRoute}
      />
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Top Header */}
      <View style={[styles.header, isMobile && { flexDirection: 'column', alignItems: 'stretch', gap: 10 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => (router.canGoBack() ? router.back() : router.replace(backRoute as any))}
              activeOpacity={0.7}
            >
              <Ionicons name="arrow-back" size={20} color={BRAND.ink} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Text style={[styles.headerTitle, isMobile && { fontSize: 18 }]}>Inventory & Stock</Text>
                {!isMobile && (
                  <View style={styles.headerUrduBadge}>
                    <Text style={styles.headerUrduText}>اسٹاک اور انوینٹری کنٹرول</Text>
                  </View>
                )}
              </View>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                SKU Codes, GRN, Expiry Watch & WhatsApp Reorders
              </Text>
            </View>
          </View>
        </View>

        {/* Action Buttons Strip */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, alignItems: 'center', paddingVertical: 2 }}
        >
          {/* Isolated Live Cloud / LAN Sync Indicator (prevents full screen re-renders on POS broadcasts) */}
          <InventorySyncPill onSyncNotice={alertMsg} />

          <TouchableOpacity
            style={[styles.addBtn, { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: BRAND.border }]}
            onPress={() => router.push(`${portalBase}/suppliers` as any)}
            activeOpacity={0.85}
          >
            <Ionicons name="bus-outline" size={15} color={BRAND.burgundy} style={{ marginRight: 4 }} />
            <Text style={[styles.addBtnText, { color: BRAND.burgundy }]}>Suppliers</Text>
          </TouchableOpacity>

          {isMasterAdmin && (
            <TouchableOpacity
              style={[styles.addBtn, { backgroundColor: '#EEF2FF', borderWidth: 1, borderColor: '#C7D2FE' }]}
              onPress={handleOpenBackupRestoreModal}
              activeOpacity={0.85}
            >
              <Ionicons name="shield-checkmark-outline" size={15} color="#4338CA" style={{ marginRight: 4 }} />
              <Text style={[styles.addBtnText, { color: '#312E81' }]}>Backups & Restore</Text>
            </TouchableOpacity>
          )}

          {(canAddInventory || canEditInventory) && (
            <TouchableOpacity
              style={[styles.addBtn, { backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#6EE7B7' }]}
              onPress={() => openCreateZoneModal('main_store')}
              activeOpacity={0.85}
            >
              <Ionicons name="business-outline" size={15} color="#047857" style={{ marginRight: 4 }} />
              <Text style={[styles.addBtnText, { color: '#065F46' }]}>+ Storage Zone ({activeStorageZones.length})</Text>
            </TouchableOpacity>
          )}

          {(canAddInventory || canEditInventory) && (
            <TouchableOpacity
              style={[styles.addBtn, { backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#D5A943' }]}
              onPress={() => {
                setNewCategoryInput('');
                setEditingCatOldName(null);
                setShowCategoryModal(true);
              }}
              activeOpacity={0.85}
            >
              <Ionicons name="pricetags-outline" size={15} color={BRAND.burgundy} style={{ marginRight: 4 }} />
              <Text style={[styles.addBtnText, { color: BRAND.burgundy }]}>+ Categories ({allCategories.length})</Text>
            </TouchableOpacity>
          )}

          {(canAddInventory || canEditInventory) && (
            <TouchableOpacity
              style={[styles.addBtn, { backgroundColor: BRAND.success }]}
              onPress={() => handleOpenReceiveModal()}
              activeOpacity={0.85}
            >
              <Ionicons name="receipt-outline" size={15} color="#FFFFFF" style={{ marginRight: 4 }} />
              <Text style={styles.addBtnText}>+ Receive (GRN)</Text>
            </TouchableOpacity>
          )}

          {canAddInventory && (
            <TouchableOpacity style={styles.addBtn} onPress={handleOpenAdd} activeOpacity={0.85}>
              <Ionicons name="add" size={18} color="#FFFFFF" />
              <Text style={styles.addBtnText}>+ Add SKU</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      </View>

      {/* Auto-Saved Draft Recovery Banner (Never lose unsaved Stock-In or Add Item entries!) */}
      {(savedReceiveDraftCount > 0 || savedAddDraftCount > 0) && !showReceiveModal && !showAddModal && (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            backgroundColor: '#FFFBEB',
            borderWidth: 1.5,
            borderColor: '#F59E0B',
            borderRadius: 12,
            paddingHorizontal: 14,
            paddingVertical: 10,
            marginBottom: 14,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 220 }}>
            <Ionicons name="save-outline" size={20} color="#B45309" />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: '#78350F' }}>
                Unsaved Draft Protected (Auto-Saved)
              </Text>
              <Text style={{ fontSize: 11.5, color: '#92400E', marginTop: 1 }}>
                {savedReceiveDraftCount > 0
                  ? `Receive Goods (GRN) draft has ${savedReceiveDraftCount} row${savedReceiveDraftCount > 1 ? 's' : ''} saved safely.`
                  : `Add SKU draft has ${savedAddDraftCount} item${savedAddDraftCount > 1 ? 's' : ''} saved safely.`}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {savedReceiveDraftCount > 0 && (
              <>
                <TouchableOpacity
                  style={{
                    backgroundColor: '#D97706',
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                  }}
                  onPress={() => handleOpenReceiveModal()}
                  activeOpacity={0.82}
                >
                  <Ionicons name="play-circle-outline" size={15} color="#FFFFFF" />
                  <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>Resume GRN Draft</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={{
                    backgroundColor: '#FEF2F2',
                    borderWidth: 1,
                    borderColor: '#FECACA',
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                  }}
                  onPress={handleDiscardReceiveDraft}
                  activeOpacity={0.82}
                >
                  <Ionicons name="trash-outline" size={14} color="#DC2626" />
                  <Text style={{ color: '#DC2626', fontSize: 12, fontWeight: '800' }}>Discard</Text>
                </TouchableOpacity>
              </>
            )}
            {savedAddDraftCount > 0 && (
              <>
                <TouchableOpacity
                  style={{
                    backgroundColor: BRAND.burgundy,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                  }}
                  onPress={handleOpenAdd}
                  activeOpacity={0.82}
                >
                  <Ionicons name="play-circle-outline" size={15} color="#FFFFFF" />
                  <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>Resume Add Draft</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={{
                    backgroundColor: '#FEF2F2',
                    borderWidth: 1,
                    borderColor: '#FECACA',
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                  }}
                  onPress={handleDiscardAddDraft}
                  activeOpacity={0.82}
                >
                  <Ionicons name="trash-outline" size={14} color="#DC2626" />
                  <Text style={{ color: '#DC2626', fontSize: 12, fontWeight: '800' }}>Discard</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>
      )}

      {/* KPI Cards Row (Liquid Glass Info Boxes) */}
      <View style={styles.kpiGrid}>
        <View
          style={[styles.kpiCard, styles.kpiCardGold]}
          {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
        >
          <View style={[styles.kpiIconBox, { backgroundColor: 'rgba(212, 175, 55, 0.22)' }]}>
            <Ionicons name="cash" size={20} color="#B8860B" />
          </View>
          <View>
            <Text style={[styles.kpiLabel, { color: '#854D0E' }]}>Total Asset Valuation</Text>
            <Text style={[styles.kpiValue, { color: '#713F12' }]}>{money(metrics.totalValuation)}</Text>
          </View>
        </View>

        <View
          style={[styles.kpiCard, styles.kpiCardSapphire]}
          {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
        >
          <View style={[styles.kpiIconBox, { backgroundColor: 'rgba(2, 132, 199, 0.2)' }]}>
            <Ionicons name="cube" size={20} color="#0284C7" />
          </View>
          <View>
            <Text style={[styles.kpiLabel, { color: '#075985' }]}>Total SKU Items</Text>
            <Text style={[styles.kpiValue, { color: '#0369A1' }]}>{metrics.totalItems} Items</Text>
          </View>
        </View>

        <TouchableOpacity
          style={[styles.kpiCard, styles.kpiCardAmber]}
          onPress={() => setActiveTab('lowstock')}
          activeOpacity={0.75}
          {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
        >
          <View style={[styles.kpiIconBox, { backgroundColor: 'rgba(245, 158, 11, 0.22)' }]}>
            <Ionicons name="alert-circle" size={22} color="#D97706" />
          </View>
          <View>
            <Text style={[styles.kpiLabel, { color: '#92400E' }]}>Low Stock & Out</Text>
            <Text style={[styles.kpiValue, { color: '#B45309' }]}>
              {metrics.lowCount + metrics.outCount} Items
            </Text>
          </View>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.kpiCard, styles.kpiCardRuby]}
          onPress={() => setActiveTab('expiries')}
          activeOpacity={0.75}
          {...(Platform.OS === 'web' ? { className: 'interactive-card' } : {})}
        >
          <View style={[styles.kpiIconBox, { backgroundColor: 'rgba(239, 68, 68, 0.2)' }]}>
            <Ionicons name="timer" size={20} color="#DC2626" />
          </View>
          <View>
            <Text style={[styles.kpiLabel, { color: '#991B1B' }]}>Expiry Alerts</Text>
            <Text style={[styles.kpiValue, { color: '#B91C1C' }]}>
              {metrics.expiredCount + metrics.criticalExpiryCount} Urgencies
            </Text>
          </View>
        </TouchableOpacity>
      </View>

      {/* ========================================================================= */}
      {/* STORAGE ZONES & BEVERAGES LIVE QUICK-ACCESS STATUS BANNER */}
      {/* ========================================================================= */}
      <View
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: 12,
          padding: 12,
          marginBottom: 14,
          borderWidth: 1,
          borderColor: '#E2E8F0',
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              backgroundColor: activeTab === 'zones' ? '#4F46E5' : '#EEF2FF',
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: activeTab === 'zones' ? '#4338CA' : '#C7D2FE',
            }}
            onPress={() => setActiveTab('zones')}
          >
            <Ionicons name="business" size={16} color={activeTab === 'zones' ? '#FFFFFF' : '#4F46E5'} />
            <View>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: activeTab === 'zones' ? '#FFFFFF' : '#312E81' }}>
                🏢 Storage Zones (اسٹوریج زونز)
              </Text>
              <Text style={{ fontSize: 10, color: activeTab === 'zones' ? '#E0E7FF' : '#6366F1' }}>
                Main Store, Kitchen Lines & Freezers
              </Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              backgroundColor: activeTab === 'chillers' || activeTab === 'beverages' ? '#0284C7' : '#F0F9FF',
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: activeTab === 'chillers' || activeTab === 'beverages' ? '#0369A1' : '#BAE6FD',
            }}
            onPress={() => setActiveTab('chillers')}
          >
            <Ionicons name="snow" size={16} color={activeTab === 'chillers' || activeTab === 'beverages' ? '#FFFFFF' : '#0284C7'} />
            <View>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: activeTab === 'chillers' || activeTab === 'beverages' ? '#FFFFFF' : '#075985' }}>
                ❄️ 5 Floor Chillers ({beverageInventory.length} Drinks)
              </Text>
              <Text style={{ fontSize: 10, color: activeTab === 'chillers' || activeTab === 'beverages' ? '#E0F2FE' : '#0284C7' }}>
                🟢 POS Auto-Deduction 100% Synced
              </Text>
            </View>
          </TouchableOpacity>
        </View>

        {/* Quick Action Shortcut Buttons */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              backgroundColor: '#ECFDF5',
              borderColor: '#6EE7B7',
              borderWidth: 1,
              paddingHorizontal: 11,
              paddingVertical: 6,
              borderRadius: 8,
            }}
            onPress={() => {
              const res = syncMenuBeveragesToInventory(menuItems);
              alertMsg('Beverages Synced', `Successfully synced ${res.added + res.updated} drinks with POS Menu! All 5 floor chillers updated with live stock.`);
            }}
          >
            <Ionicons name="sync" size={14} color="#059669" />
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#065F46' }}>
              🔄 Sync Menu Drinks ({beverageInventory.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              backgroundColor: '#0284C7',
              paddingHorizontal: 11,
              paddingVertical: 6,
              borderRadius: 8,
            }}
            onPress={() => {
              if (beverageInventory.length > 0) setHandoverItemId(beverageInventory[0].id);
              setHandoverQty('24');
              setHandoverFloor(CHILLER_FLOORS[0]);
              setShowHandoverModal(true);
            }}
          >
            <Ionicons name="flash-outline" size={14} color="#FFFFFF" />
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' }}>
              ⚡ Refill Chiller
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              backgroundColor: '#10B981',
              paddingHorizontal: 11,
              paddingVertical: 6,
              borderRadius: 8,
            }}
            onPress={() => handleOpenKitchenHandoverModal({ mode: 'issue' })}
          >
            <Ionicons name="restaurant-outline" size={14} color="#FFFFFF" />
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' }}>
              🍳 Kitchen Handover
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Main Navigation Tabs */}
      {isMobile ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 6, paddingVertical: 2, paddingHorizontal: 2 }}
          style={{ marginBottom: 14 }}
        >
          <TouchableOpacity
            style={[styles.tabBtn, { flex: undefined, minWidth: undefined, paddingHorizontal: 14 }, activeTab === 'raw' && styles.tabBtnActive]}
            onPress={() => setActiveTab('raw')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="cube"
              size={15}
              color={activeTab === 'raw' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'raw' && styles.tabBtnTextActive]}>
              Directory ({inventory.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, { flex: undefined, minWidth: undefined, paddingHorizontal: 14 }, activeTab === 'zones' && styles.tabBtnActive]}
            onPress={() => setActiveTab('zones')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="business"
              size={15}
              color={activeTab === 'zones' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'zones' && styles.tabBtnTextActive]}>
              🏢 Storage Zones
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, { flex: undefined, minWidth: undefined, paddingHorizontal: 14 }, (activeTab === 'chillers' || activeTab === 'beverages') && styles.tabBtnActive]}
            onPress={() => setActiveTab('chillers')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="snow"
              size={15}
              color={(activeTab === 'chillers' || activeTab === 'beverages') ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, (activeTab === 'chillers' || activeTab === 'beverages') && styles.tabBtnTextActive]}>
              ❄️ 5 Floor Chillers ({beverageInventory.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, { flex: undefined, minWidth: undefined, paddingHorizontal: 14 }, activeTab === 'receiving' && styles.tabBtnActive]}
            onPress={() => setActiveTab('receiving')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="receipt"
              size={15}
              color={activeTab === 'receiving' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'receiving' && styles.tabBtnTextActive]}>
              Receiving ({receivingLogs.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, { flex: undefined, minWidth: undefined, paddingHorizontal: 14 }, activeTab === 'expiries' && styles.tabBtnActive]}
            onPress={() => setActiveTab('expiries')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="timer"
              size={15}
              color={activeTab === 'expiries' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'expiries' && styles.tabBtnTextActive]}>
              Expiries ({metrics.expiredCount + metrics.criticalExpiryCount + metrics.warningExpiryCount})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, { flex: undefined, minWidth: undefined, paddingHorizontal: 14 }, activeTab === 'lowstock' && styles.tabBtnActive]}
            onPress={() => setActiveTab('lowstock')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="alert-circle"
              size={15}
              color={activeTab === 'lowstock' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'lowstock' && styles.tabBtnTextActive]}>
              Low Stock ({lowStockItems.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, { flex: undefined, minWidth: undefined, paddingHorizontal: 14 }, activeTab === 'movements' && styles.tabBtnActive]}
            onPress={() => setActiveTab('movements')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="swap-horizontal"
              size={15}
              color={activeTab === 'movements' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'movements' && styles.tabBtnTextActive]}>
              Logs ({stockMovements.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, { flex: undefined, minWidth: undefined, paddingHorizontal: 14 }, activeTab === 'dishes' && styles.tabBtnActive]}
            onPress={() => setActiveTab('dishes')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="restaurant"
              size={15}
              color={activeTab === 'dishes' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'dishes' && styles.tabBtnTextActive]}>
              Dishes ({trackedDishes.filter((d) => d.trackStock).length})
            </Text>
          </TouchableOpacity>
        </ScrollView>
      ) : (
        <View style={styles.tabsRow}>
          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'raw' && styles.tabBtnActive]}
            onPress={() => setActiveTab('raw')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="cube"
              size={16}
              color={activeTab === 'raw' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'raw' && styles.tabBtnTextActive]}>
              Items Directory ({inventory.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'zones' && styles.tabBtnActive]}
            onPress={() => setActiveTab('zones')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="business"
              size={16}
              color={activeTab === 'zones' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'zones' && styles.tabBtnTextActive]}>
              🏢 Storage Zones & Kitchen
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, (activeTab === 'chillers' || activeTab === 'beverages') && styles.tabBtnActive]}
            onPress={() => setActiveTab('chillers')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="snow"
              size={16}
              color={(activeTab === 'chillers' || activeTab === 'beverages') ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, (activeTab === 'chillers' || activeTab === 'beverages') && styles.tabBtnTextActive]}>
              ❄️ 5 Floor Chillers & Beverage Sync ({beverageInventory.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'receiving' && styles.tabBtnActive]}
            onPress={() => setActiveTab('receiving')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="receipt"
              size={16}
              color={activeTab === 'receiving' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'receiving' && styles.tabBtnTextActive]}>
              Receiving & Invoicing ({receivingLogs.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'expiries' && styles.tabBtnActive]}
            onPress={() => setActiveTab('expiries')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="timer"
              size={16}
              color={activeTab === 'expiries' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'expiries' && styles.tabBtnTextActive]}>
              Expiries & Shelf-Life ({metrics.expiredCount + metrics.criticalExpiryCount + metrics.warningExpiryCount})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'lowstock' && styles.tabBtnActive]}
            onPress={() => setActiveTab('lowstock')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="alert-circle"
              size={16}
              color={activeTab === 'lowstock' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'lowstock' && styles.tabBtnTextActive]}>
              Low Stock & Reorders ({lowStockItems.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'movements' && styles.tabBtnActive]}
            onPress={() => setActiveTab('movements')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="swap-horizontal"
              size={16}
              color={activeTab === 'movements' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'movements' && styles.tabBtnTextActive]}>
              Movement Log ({stockMovements.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'dishes' && styles.tabBtnActive]}
            onPress={() => setActiveTab('dishes')}
            activeOpacity={0.7}
          >
            <Ionicons
              name="restaurant"
              size={16}
              color={activeTab === 'dishes' ? BRAND.burgundy : BRAND.muted}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.tabBtnText, activeTab === 'dishes' && styles.tabBtnTextActive]}>
              Ready Dishes ({trackedDishes.filter((d) => d.trackStock).length})
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Global Search Bar */}
      <View style={styles.searchSection}>
        <View style={styles.searchBox}>
          <Ionicons name="search" size={20} color={BRAND.muted} style={{ marginRight: 8 }} />
          <TextInput
            style={styles.searchInput}
            placeholder={
              activeTab === 'raw'
                ? 'Search SKU code, item name, Urdu name, location, supplier...'
                : activeTab === 'receiving'
                  ? 'Search invoice #, supplier, batch #, item...'
                  : activeTab === 'expiries'
                    ? 'Search expiring items or batches...'
                    : activeTab === 'lowstock'
                      ? 'Search low stock shortages...'
                      : activeTab === 'movements'
                        ? 'Search movement history, notes, staff...'
                        : 'Search menu dishes...'
            }
            placeholderTextColor={BRAND.muted}
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
          {searchQuery ? (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={18} color={BRAND.muted} />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {/* ========================================================================= */}
      {/* TAB 1: RAW INGREDIENTS & ITEMS DIRECTORY */}
      {/* ========================================================================= */}
      {activeTab === 'raw' && (
        <View>
          {/* Dual Dropdown Filters: Category & Storage Zone */}
          <View style={styles.filterDropdownRow}>
            <View style={{ flex: 1, minWidth: 200 }}>
              <RoyalDropdown
                label="Filter by Category"
                options={[
                  { label: `All Categories (${inventory.length})`, value: 'All', badge: `${inventory.length}` },
                  ...allCategories.map((cat) => ({
                    label: cat,
                    value: cat,
                    badge: `${inventory.filter((i) => i.category === cat).length}`,
                  })),
                ]}
                value={selectedCategory}
                onSelect={(val) => setSelectedCategory(val)}
                icon="grid-outline"
                searchable
              />
            </View>
            <View style={{ flex: 1, minWidth: 200 }}>
              <RoyalDropdown
                label="Filter by Storage Zone"
                options={[
                  { label: 'All Storage Zones', value: 'All', icon: 'location-outline' as const },
                  ...allStorageZoneNames.map((loc) => ({
                    label: loc,
                    value: loc,
                    icon: 'file-tray-full-outline' as const,
                  })),
                ]}
                value={selectedLocation}
                onSelect={(val) => setSelectedLocation(val)}
                icon="location-outline"
                searchable
              />
            </View>
          </View>

          {/* Status Filter Chips + View Mode Switcher */}
          <View style={[styles.statusFilterRow, { justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }]}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {(['all', 'ok', 'low', 'out'] as const).map((st) => (
                <TouchableOpacity
                  key={st}
                  style={[styles.statusFilterBtn, statusFilter === st && styles.statusFilterBtnActive]}
                  onPress={() => setStatusFilter(st)}
                >
                  <Text style={[styles.statusFilterBtnText, statusFilter === st && styles.statusFilterBtnTextActive]}>
                    {st === 'all'
                      ? 'All Stock Levels'
                      : st === 'ok'
                      ? 'In Stock (Safe)'
                      : st === 'low'
                      ? 'Low Stock Warning'
                      : 'Out of Stock'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* View Mode Toggle: Row / Table View (Default) vs Box / Cards View */}
            <View style={styles.viewModeToggleGroup}>
              <TouchableOpacity
                style={[styles.viewModeToggleBtn, viewMode === 'row' && styles.viewModeToggleBtnActive]}
                onPress={() => setViewMode('row')}
                accessibilityLabel="Row / Table View"
                {...(Platform.OS === 'web' ? ({ title: 'Row-wise Table View (1 Row Per Item)' } as any) : {})}
              >
                <Ionicons
                  name="list"
                  size={14}
                  color={viewMode === 'row' ? '#FFFFFF' : '#64748B'}
                  style={{ marginRight: 5 }}
                />
                <Text style={[styles.viewModeToggleText, viewMode === 'row' && styles.viewModeToggleTextActive]}>
                  Row View (ٹیبل)
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.viewModeToggleBtn, viewMode === 'grid' && styles.viewModeToggleBtnActive]}
                onPress={() => setViewMode('grid')}
                accessibilityLabel="Box / Cards View"
                {...(Platform.OS === 'web' ? ({ title: 'Box / Card Grid View' } as any) : {})}
              >
                <Ionicons
                  name="grid"
                  size={13}
                  color={viewMode === 'grid' ? '#FFFFFF' : '#64748B'}
                  style={{ marginRight: 5 }}
                />
                <Text style={[styles.viewModeToggleText, viewMode === 'grid' && styles.viewModeToggleTextActive]}>
                  Box Cards (باکس)
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Items Grid */}
          {filteredInventory.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="cube-outline" size={48} color={BRAND.muted} />
              <Text style={styles.emptyTitle}>No Inventory Items Found</Text>
              <Text style={styles.emptyDesc}>Try adjusting your search query or add a new ingredient.</Text>
              {canAddInventory && (
                <TouchableOpacity style={styles.addBtn} onPress={handleOpenAdd}>
                  <Ionicons name="add" size={18} color="#FFF" />
                  <Text style={styles.addBtnText}>Add First Item</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : viewMode === 'row' ? (
            <>
              {/* 1 ROW-WISE TABLE VIEW (AS REQUESTED) */}
              <View style={styles.tableWrapper}>
                <ScrollView
                  horizontal={!isMobile}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ minWidth: isMobile ? undefined : 1120, width: '100%' }}
                >
                  <View style={{ width: '100%' }}>
                    {/* Desktop / Tablet Column Headers */}
                    {!isMobile && (
                      <View style={styles.stockTableHeader}>
                        <View style={[styles.thCol, { flex: 2.3, minWidth: 190 }]}>
                          <Text style={styles.thColText}>ITEM & CODE</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 1.8, minWidth: 150 }]}>
                          <Text style={styles.thColText}>CATEGORY & STORAGE</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 2.1, minWidth: 170 }]}>
                          <Text style={styles.thColText}>CURRENT STOCK / REORDER</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 1.8, minWidth: 140 }]}>
                          <Text style={styles.thColText}>UNIT COST & VALUE</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 1.7, minWidth: 130 }]}>
                          <Text style={styles.thColText}>SUPPLIER</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 1.6, minWidth: 125 }]}>
                          <Text style={styles.thColText}>STATUS & EXPIRY</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 2.2, minWidth: 185, alignItems: 'flex-end', paddingRight: 6 }]}>
                          <Text style={styles.thColText}>ACTIONS</Text>
                        </View>
                      </View>
                    )}

                    {/* Table Rows (1 Full Row Per Stock Item) */}
                    <View style={{ gap: 6 }}>
                      {rawPagination.paginatedData.map((item) => {
                        const badge = getStatusBadge(item);
                        const expiry = getExpiryStatus(item);
                        const isLow = item.stock <= item.threshold;
                        const totalItemVal = item.stock * (item.costPerUnit || 0);
                        const percentLeft = Math.min(100, Math.round((item.stock / (item.threshold * 2 || 1)) * 100));

                        return (
                          <View
                            key={item.id}
                            style={[
                              styles.stockTableRow,
                              {
                                borderLeftColor: item.stock <= 0 ? BRAND.danger : isLow ? BRAND.warn : BRAND.success,
                              },
                              isMobile && styles.stockTableRowMobile
                            ]}
                            {...(Platform.OS === 'web' ? ({ className: 'interactive-table-row' } as any) : {})}
                          >
                            {/* 1. Item & Code */}
                            <View style={[styles.rowCol, { flex: 2.3, minWidth: 190, gap: 2 }]}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                                {item.itemCode ? (
                                  <View style={styles.skuBadgeCompact}>
                                    <Text style={styles.skuBadgeCompactText}>{item.itemCode}</Text>
                                  </View>
                                ) : null}
                                <Text style={styles.stockRowCategory}>{item.category}</Text>
                              </View>
                              <Text style={styles.stockRowTitle} numberOfLines={1}>
                                {item.name}
                              </Text>
                              {item.urduName ? (
                                <Text style={styles.stockRowUrdu} numberOfLines={1}>
                                  {item.urduName}
                                </Text>
                              ) : null}
                            </View>

                            {/* 2. Category & Storage */}
                            <View style={[styles.rowCol, { flex: 1.8, minWidth: 150, gap: 3 }]}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                <Ionicons name="location" size={12} color={BRAND.burgundy} />
                                <Text style={styles.stockRowLocation} numberOfLines={1}>
                                  {item.location || 'Dry Ration Store'}
                                </Text>
                              </View>
                              {item.batchNumber ? (
                                <Text style={styles.stockRowBatch} numberOfLines={1}>
                                  Batch: #{item.batchNumber}
                                </Text>
                              ) : null}
                            </View>

                            {/* 3. Stock Level & Health Bar */}
                            <View style={[styles.rowCol, { flex: 2.1, minWidth: 170, gap: 4 }]}>
                              <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
                                <Text style={[styles.stockRowQuantity, isLow && { color: badge.text }]}>
                                  {item.stock} <Text style={{ fontSize: 11, fontWeight: '600', color: BRAND.ink }}>{item.unit}</Text>
                                </Text>
                                <Text style={styles.stockRowAlert}>
                                  Alert: {item.threshold} {item.unit}
                                </Text>
                              </View>
                              <View style={styles.stockRowProgressBarBg}>
                                <View
                                  style={[
                                    styles.stockRowProgressBarFill,
                                    {
                                      width: `${percentLeft}%`,
                                      backgroundColor: item.stock <= 0 ? BRAND.danger : isLow ? BRAND.warn : BRAND.success,
                                    },
                                  ]}
                                />
                              </View>
                            </View>

                            {/* 4. Unit Cost & Total Valuation */}
                            <View style={[styles.rowCol, { flex: 1.8, minWidth: 140, gap: 2 }]}>
                              <Text style={styles.stockRowValuation}>{money(totalItemVal)}</Text>
                              <Text style={styles.stockRowCostUnit}>
                                {item.costPerUnit ? money(item.costPerUnit) : 'N/A'}/{item.unit}
                              </Text>
                            </View>

                            {/* 5. Supplier */}
                            <View style={[styles.rowCol, { flex: 1.7, minWidth: 130, gap: 3 }]}>
                              {item.supplier ? (
                                <>
                                  <Text style={styles.stockRowSupplier} numberOfLines={1}>
                                    {item.supplier}
                                  </Text>
                                  {item.supplierPhone ? (
                                    <TouchableOpacity
                                      style={styles.stockRowWhatsAppBtn}
                                      onPress={() => {
                                        const num = toWhatsAppNumber(item.supplierPhone!);
                                        Linking.openURL(`https://wa.me/${num}`);
                                      }}
                                      activeOpacity={0.8}
                                    >
                                      <Ionicons name="logo-whatsapp" size={11} color="#16A34A" />
                                      <Text style={styles.stockRowWhatsAppText}>WhatsApp</Text>
                                    </TouchableOpacity>
                                  ) : null}
                                </>
                              ) : (
                                <Text style={{ fontSize: 11, color: BRAND.muted, fontStyle: 'italic' }}>—</Text>
                              )}
                            </View>

                            {/* 6. Status & Expiry */}
                            <View style={[styles.rowCol, { flex: 1.6, minWidth: 125, gap: 3 }]}>
                              <View style={[styles.stockRowStatusPill, { backgroundColor: badge.bg }]}>
                                <Ionicons name={badge.icon as any} size={11} color={badge.text} style={{ marginRight: 3 }} />
                                <Text style={[styles.stockRowStatusText, { color: badge.text }]}>{badge.label}</Text>
                              </View>
                              {expiry.status !== 'none' ? (
                                <View style={[styles.stockRowExpiryPill, { backgroundColor: expiry.bgColor }]}>
                                  <Text style={[styles.stockRowExpiryText, { color: expiry.color }]}>
                                    {expiry.label}
                                  </Text>
                                </View>
                              ) : null}
                            </View>

                            {/* 7. Action Buttons */}
                            <View style={[styles.rowCol, { flex: 2.2, minWidth: 185, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 5 }]}>
                              {(canAddInventory || canEditInventory) && (
                                <TouchableOpacity
                                  style={styles.stockRowReceiveBtn}
                                  onPress={() => handleOpenReceiveModal(item)}
                                  activeOpacity={0.8}
                                  {...(Platform.OS === 'web' ? ({ title: 'Receive Stock (GRN)' } as any) : {})}
                                >
                                  <Ionicons name="arrow-down-circle" size={13} color="#FFFFFF" style={{ marginRight: 3 }} />
                                  <Text style={styles.stockRowReceiveText}>Receive</Text>
                                </TouchableOpacity>
                              )}

                              {canEditInventory && (
                                <TouchableOpacity
                                  style={styles.stockRowUsageBtn}
                                  onPress={() => handleOpenMovement(item, 'usage')}
                                  activeOpacity={0.8}
                                  {...(Platform.OS === 'web' ? ({ title: 'Record Kitchen Usage' } as any) : {})}
                                >
                                  <Ionicons name="restaurant" size={12} color="#0284C7" style={{ marginRight: 2 }} />
                                  <Text style={styles.stockRowUsageText}>Usage</Text>
                                </TouchableOpacity>
                              )}

                              {canEditInventory && (
                                <TouchableOpacity
                                  style={styles.stockRowIconBtn}
                                  onPress={() => handleOpenMovement(item, 'adjust')}
                                  accessibilityLabel="Adjust Stock"
                                  {...(Platform.OS === 'web' ? ({ title: 'Adjust Stock / Audit' } as any) : {})}
                                >
                                  <Ionicons name="options-outline" size={13} color="#475569" />
                                </TouchableOpacity>
                              )}

                              {canEditInventory && (
                                <TouchableOpacity
                                  style={styles.stockRowIconBtn}
                                  onPress={() => handleOpenEdit(item)}
                                  accessibilityLabel="Edit Item"
                                  {...(Platform.OS === 'web' ? ({ title: 'Edit SKU' } as any) : {})}
                                >
                                  <Ionicons name="pencil-outline" size={13} color="#475569" />
                                </TouchableOpacity>
                              )}

                              {canDeleteInventory && (
                                <TouchableOpacity
                                  style={[styles.stockRowIconBtn, { backgroundColor: '#FEE2E2', borderColor: '#FECACA' }]}
                                  onPress={() => handleDelete(item)}
                                  accessibilityLabel="Delete Item"
                                  {...(Platform.OS === 'web' ? ({ title: 'Delete SKU' } as any) : {})}
                                >
                                  <Ionicons name="trash-outline" size={13} color="#DC2626" />
                                </TouchableOpacity>
                              )}
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  </View>
                </ScrollView>
              </View>

              <PaginationControl
                currentPage={rawPagination.currentPage}
                totalPages={rawPagination.totalPages}
                pageSize={rawPagination.pageSize}
                totalItems={rawPagination.totalItems}
                pageSizeOptions={[12, 24, 48, 96]}
                onPageChange={rawPagination.goToPage}
                onPageSizeChange={rawPagination.setPageSize}
                itemName="inventory items"
              />
            </>
          ) : (
            <>
              {/* BOX / CARD GRID VIEW (ALTERNATIVE VIEW) */}
              <View style={styles.itemsGrid}>
                {rawPagination.paginatedData.map((item) => {
                  const badge = getStatusBadge(item);
                  const expiry = getExpiryStatus(item);
                  const isLow = item.stock <= item.threshold;
                  const totalItemVal = item.stock * (item.costPerUnit || 0);
                  const percentLeft = Math.min(100, Math.round((item.stock / (item.threshold * 2 || 1)) * 100));

                  return (
                    <View key={item.id} style={styles.itemCard}>
                      {/* Item Card Header */}
                      <View style={styles.itemCardHeader}>
                        <View style={{ flex: 1, marginRight: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                            {item.itemCode ? (
                              <View style={styles.skuBadge}>
                                <Text style={styles.skuBadgeText}>{item.itemCode}</Text>
                              </View>
                            ) : null}
                            <Text style={styles.categoryTagText}>{item.category}</Text>
                          </View>
                          <Text style={styles.itemCardTitle}>{item.name}</Text>
                          {item.urduName ? <Text style={styles.urduTitle}>{item.urduName}</Text> : null}
                        </View>

                        <View style={{ alignItems: 'flex-end', gap: 4 }}>
                          <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
                            <Ionicons
                              name={badge.icon as any}
                              size={12}
                              color={badge.text}
                              style={{ marginRight: 4 }}
                            />
                            <Text style={[styles.statusBadgeText, { color: badge.text }]}>{badge.label}</Text>
                          </View>
                          {expiry.status !== 'none' ? (
                            <View style={[styles.expiryMiniBadge, { backgroundColor: expiry.bgColor }]}>
                              <Text style={[styles.expiryMiniBadgeText, { color: expiry.color }]}>
                                {expiry.label}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>

                      {/* Storage Location & Batch Info */}
                      <View style={styles.locationMetaBox}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                          <Ionicons name="location" size={13} color={BRAND.burgundy} />
                          <Text style={styles.locationMetaText}>{item.location || 'Dry Ration Store'}</Text>
                        </View>
                        {item.batchNumber ? (
                          <Text style={styles.batchMetaText}>Batch: #{item.batchNumber}</Text>
                        ) : null}
                      </View>

                      {/* Stock Numbers & Progress Bar */}
                      <View style={styles.stockDetailsBox}>
                        <View style={styles.stockStatRow}>
                          <View>
                            <Text style={styles.stockStatLabel}>Current Stock</Text>
                            <Text style={[styles.stockStatValue, isLow && { color: badge.text }]}>
                              {item.stock} <Text style={{ fontSize: 13, fontWeight: '500' }}>{item.unit}</Text>
                            </Text>
                          </View>
                          <View style={{ alignItems: 'flex-end' }}>
                            <Text style={styles.stockStatLabel}>Reorder Alert Level</Text>
                            <Text style={styles.stockStatValue}>
                              {item.threshold} <Text style={{ fontSize: 13, fontWeight: '500' }}>{item.unit}</Text>
                            </Text>
                          </View>
                        </View>

                        <View style={styles.progressBarBg}>
                          <View
                            style={[
                              styles.progressBarFill,
                              {
                                width: `${percentLeft}%`,
                                backgroundColor: item.stock <= 0 ? BRAND.danger : isLow ? BRAND.warn : BRAND.success,
                              },
                            ]}
                          />
                        </View>
                      </View>

                      {/* Valuation & Cost */}
                      <View style={styles.valuationRow}>
                        <View>
                          <Text style={styles.valLabel}>Unit Purchase Cost</Text>
                          <Text style={styles.valValue}>
                            {item.costPerUnit ? money(item.costPerUnit) : 'N/A'}{' '}
                            <Text style={{ fontSize: 11, color: BRAND.muted }}>/{item.unit}</Text>
                          </Text>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={styles.valLabel}>Stock Valuation</Text>
                          <Text style={[styles.valValue, { color: BRAND.burgundy }]}>{money(totalItemVal)}</Text>
                        </View>
                      </View>

                      {/* Supplier Box */}
                      {item.supplier ? (
                        <View style={styles.supplierRow}>
                          <Ionicons name="business-outline" size={14} color={BRAND.muted} style={{ marginRight: 6 }} />
                          <Text style={styles.supplierName} numberOfLines={1}>
                            {item.supplier}
                          </Text>
                          {item.supplierPhone ? (
                            <TouchableOpacity
                              style={styles.supplierCallBtn}
                              onPress={() => {
                                const num = toWhatsAppNumber(item.supplierPhone!);
                                Linking.openURL(`https://wa.me/${num}`);
                              }}
                            >
                              <Ionicons name="logo-whatsapp" size={13} color="#25D366" />
                              <Text style={styles.supplierCallText}>WhatsApp</Text>
                            </TouchableOpacity>
                          ) : null}
                        </View>
                      ) : null}

                      {/* Action Buttons */}
                      <View style={styles.cardActionsRow}>
                        <TouchableOpacity
                          style={styles.quickMovementBtn}
                          onPress={() => handleOpenReceiveModal(item)}
                        >
                          <Ionicons name="arrow-down-circle" size={16} color={BRAND.success} />
                          <Text style={[styles.quickMovementBtnText, { color: BRAND.success }]}>Receive</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={styles.quickUsageBtn}
                          onPress={() => handleOpenMovement(item, 'usage')}
                        >
                          <Ionicons name="restaurant" size={15} color={BRAND.info} />
                          <Text style={styles.quickUsageBtnText}>Usage (-)</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={[styles.iconActionBtn, { backgroundColor: '#F3F4F6' }]}
                          onPress={() => handleOpenMovement(item, 'adjust')}
                          accessibilityLabel="Adjust Stock"
                        >
                          <Ionicons name="options-outline" size={16} color={BRAND.ink} />
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={styles.iconActionBtn}
                          onPress={() => handleOpenEdit(item)}
                          accessibilityLabel="Edit Item"
                        >
                          <Ionicons name="pencil-outline" size={16} color={BRAND.ink} />
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={[styles.iconActionBtn, { backgroundColor: BRAND.dangerSoft }]}
                          onPress={() => handleDelete(item)}
                          accessibilityLabel="Delete Item"
                        >
                          <Ionicons name="trash-outline" size={16} color={BRAND.danger} />
                        </TouchableOpacity>
                      </View>
                    </View>
                  );
                })}
              </View>
              <PaginationControl
                currentPage={rawPagination.currentPage}
                totalPages={rawPagination.totalPages}
                pageSize={rawPagination.pageSize}
                totalItems={rawPagination.totalItems}
                pageSizeOptions={[12, 24, 48, 96]}
                onPageChange={rawPagination.goToPage}
                onPageSizeChange={rawPagination.setPageSize}
                itemName="inventory items"
              />
            </>
          )}
        </View>
      )}

      {/* ========================================================================= */}
      {/* TAB: RESTAURANT STORAGE ZONES & FULL ZONE MANAGEMENT */}
      {/* ========================================================================= */}
      {activeTab === 'zones' && (
        <View>
          <View style={styles.sectionHeaderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionTitle}>🏢 Storage Zones Management (اسٹوریج زونز کا مکمل انتظام)</Text>
              <Text style={styles.sectionDesc}>
                Add new storage zones, edit/rename zones, manage Main Store, Extras Store, Juice Bar, Kitchen Lines & transfer stock between any zones
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              {(canAddInventory || canEditInventory) && (
                <TouchableOpacity
                  style={[styles.addBtn, { backgroundColor: '#4F46E5', paddingHorizontal: 14 }]}
                  onPress={() => openCreateZoneModal('main_store')}
                >
                  <Ionicons name="add-circle-outline" size={18} color="#FFF" />
                  <Text style={styles.addBtnText}>+ Add New Storage Zone</Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity
                style={[styles.addBtn, { backgroundColor: '#10B981', paddingHorizontal: 14 }]}
                onPress={() =>
                  handleOpenKitchenHandoverModal({
                    mode: 'issue',
                    fromLoc: 'Main Central Store',
                    toStation: 'Cooking Line / Kitchen',
                  })
                }
              >
                <Ionicons name="swap-horizontal-outline" size={18} color="#FFF" />
                <Text style={styles.addBtnText}>⇄ Transfer / Hand Over Stock</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Dynamic Storage Zones Cards Grid (With Full Edit, Delete & Transfer Controls) */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
            {activeStorageZones.map((zone) => {
              const stats = storageZoneBreakdown[zone.name] || { items: [], count: 0, totalValue: 0 };
              const isSelected = selectedStorageZoneFilter === zone.name;
              const typeMeta: Record<StorageZoneType, { label: string; icon: any; color: string; bg: string }> = {
                main_store: { label: 'Main Warehouse', icon: 'business', color: '#4F46E5', bg: '#EEF2FF' },
                extras_store: { label: 'Extras Store', icon: 'archive', color: '#7C3AED', bg: '#F5F3FF' },
                juice_bar: { label: 'Juice Bar Station', icon: 'wine', color: '#059669', bg: '#ECFDF5' },
                kitchen: { label: 'Kitchen Station', icon: 'restaurant', color: '#10B981', bg: '#ECFDF5' },
                cold_room: { label: 'Cold Room', icon: 'thermometer', color: '#0284C7', bg: '#E0F2FE' },
                freezer: { label: 'Deep Freezer', icon: 'snow', color: '#0369A1', bg: '#E0F2FE' },
                floor_chiller: { label: zone.floor ? `${zone.floor} Chiller` : 'Floor Chiller', icon: 'snow-outline', color: '#0284C7', bg: '#F0F9FF' },
                packaging: { label: 'Packaging Store', icon: 'cube', color: '#D97706', bg: '#FEF3C7' },
                custom: { label: 'Custom Zone', icon: 'layers', color: '#475569', bg: '#F1F5F9' },
              };
              const meta = typeMeta[zone.type] || typeMeta.custom;

              return (
                <View
                  key={zone.id}
                  style={{
                    flex: 1,
                    minWidth: isMobile ? '100%' : 270,
                    maxWidth: isMobile ? '100%' : 360,
                    backgroundColor: isSelected ? meta.bg : '#FFFFFF',
                    borderRadius: 12,
                    padding: 15,
                    borderWidth: 1.5,
                    borderColor: isSelected ? meta.color : '#E2E8F0',
                    opacity: zone.isActive === false ? 0.65 : 1,
                  }}
                >
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => setSelectedStorageZoneFilter(isSelected ? 'All' : zone.name)}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <View style={{ width: 34, height: 34, borderRadius: 8, backgroundColor: meta.bg, justifyContent: 'center', alignItems: 'center' }}>
                        <Ionicons name={meta.icon} size={18} color={meta.color} />
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        {zone.isActive === false && (
                          <View style={{ backgroundColor: '#FEE2E2', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                            <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#DC2626' }}>INACTIVE</Text>
                          </View>
                        )}
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color: meta.color, textTransform: 'uppercase' }}>
                          {meta.label}
                        </Text>
                      </View>
                    </View>

                    <Text style={{ fontSize: 15.5, fontWeight: '800', color: '#0F172A', marginTop: 8 }}>
                      {zone.name}{zone.urduName ? ` (${zone.urduName})` : ''}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }} numberOfLines={2}>
                      {zone.description || (zone.inCharge ? `In-Charge: ${zone.inCharge}` : 'Managed inventory storage zone')}
                    </Text>
                    {(zone.inCharge || zone.capacityNote) && (
                      <Text style={{ fontSize: 11, color: '#475569', marginTop: 4, fontWeight: '600' }}>
                        {zone.inCharge ? `👤 ${zone.inCharge}` : ''}{zone.inCharge && zone.capacityNote ? ' • ' : ''}{zone.capacityNote ? `📦 ${zone.capacityNote}` : ''}
                      </Text>
                    )}

                    <View style={{ marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#F1F5F9', flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                        SKUs: <Text style={{ fontWeight: '800', color: '#0F172A' }}>{stats.items.length}</Text>
                      </Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                        Value: <Text style={{ fontWeight: '800', color: meta.color }}>{money(stats.totalValue)}</Text>
                      </Text>
                    </View>
                  </TouchableOpacity>

                  {/* Zone Management Controls Row */}
                  <View style={{ flexDirection: 'row', gap: 6, marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#F1F5F9' }}>
                    <TouchableOpacity
                      style={{ flex: 1, backgroundColor: '#ECFDF5', borderColor: '#A7F3D0', borderWidth: 1, borderRadius: 6, paddingVertical: 5, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 4 }}
                      onPress={() =>
                        handleOpenKitchenHandoverModal({
                          fromLoc: zone.name,
                          toStation: zone.type === 'kitchen' ? 'Main Central Store' : 'Cooking Line / Kitchen',
                          mode: 'move',
                        })
                      }
                    >
                      <Ionicons name="swap-horizontal" size={13} color="#059669" />
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#059669' }}>Transfer</Text>
                    </TouchableOpacity>

                    {(canAddInventory || canEditInventory) && (
                      <TouchableOpacity
                        style={{ backgroundColor: '#F8FAFC', borderColor: '#CBD5E1', borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', gap: 4 }}
                        onPress={() => openEditZoneModal(zone)}
                      >
                        <Ionicons name="pencil-outline" size={13} color="#334155" />
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#334155' }}>Edit</Text>
                      </TouchableOpacity>
                    )}

                    {canDeleteInventory && !zone.isSystem && (
                      <TouchableOpacity
                        style={{ backgroundColor: '#FEE2E2', borderColor: '#FECACA', borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, justifyContent: 'center', alignItems: 'center' }}
                        onPress={() => handleDeleteZoneConfirm(zone)}
                      >
                        <Ionicons name="trash-outline" size={13} color="#DC2626" />
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            })}

            {/* Floor Chillers Network Shortcut Card */}
            <TouchableOpacity
              style={{
                flex: 1,
                minWidth: isMobile ? '100%' : 270,
                maxWidth: isMobile ? '100%' : 360,
                backgroundColor: '#F0F9FF',
                borderRadius: 12,
                padding: 15,
                borderWidth: 1.5,
                borderColor: '#BAE6FD',
                justifyContent: 'space-between',
              }}
              onPress={() => setActiveTab('chillers')}
            >
              <View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <View style={{ width: 34, height: 34, borderRadius: 8, backgroundColor: '#E0F2FE', justifyContent: 'center', alignItems: 'center' }}>
                    <Ionicons name="snow" size={18} color="#0284C7" />
                  </View>
                  <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#0284C7', textTransform: 'uppercase' }}>
                    {allChillerFloors.length} Floors Network
                  </Text>
                </View>
                <Text style={{ fontSize: 15.5, fontWeight: '800', color: '#0F172A', marginTop: 8 }}>
                  Floor Chillers Network (فلور چلرز)
                </Text>
                <Text style={{ fontSize: 11.5, color: '#0369A1', marginTop: 2 }}>
                  Packaged Cold Drinks ONLY (Separated from Menu & Juice Bar)
                </Text>
              </View>
              <View style={{ marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#BAE6FD', flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 11.5, color: '#0369A1' }}>
                  Chiller Units: <Text style={{ fontWeight: '800' }}>{floorChillersSummary.reduce((s, f) => s + f.totalDrinks, 0)}</Text>
                </Text>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0284C7' }}>Manage Chillers ➔</Text>
              </View>
            </TouchableOpacity>
          </View>

          {/* Sub Location Filter Pills */}
          <View style={{ marginBottom: 14 }}>
            <Text style={{ fontSize: 12, fontWeight: '800', color: '#475569', marginBottom: 8, textTransform: 'uppercase' }}>
              Filter Inventory By Storage Location:
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {['All', ...allStorageZoneNames].map((loc) => {
                const count = loc === 'All' ? inventory.length : (storageZoneBreakdown[loc]?.items.length || 0);
                const isSelected = selectedStorageZoneFilter === loc;
                return (
                  <TouchableOpacity
                    key={loc}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 20,
                      backgroundColor: isSelected ? '#4F46E5' : '#F1F5F9',
                      borderWidth: 1,
                      borderColor: isSelected ? '#4338CA' : '#E2E8F0',
                    }}
                    onPress={() => setSelectedStorageZoneFilter(loc)}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: isSelected ? '#FFFFFF' : '#475569' }}>
                      {loc} ({count})
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>

          {/* Storage Zone Items List */}
          <View style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 18 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 15, fontWeight: '800', color: '#0F172A' }}>
                Stock in {selectedStorageZoneFilter === 'All' ? 'All Storage Zones' : selectedStorageZoneFilter}
              </Text>
              <Text style={{ fontSize: 12, color: '#64748B' }}>
                {inventory.filter((i) => selectedStorageZoneFilter === 'All' || (i.location || 'Main Central Store') === selectedStorageZoneFilter).length} Items Listed
              </Text>
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {inventory
                .filter((i) => selectedStorageZoneFilter === 'All' || (i.location || 'Main Central Store') === selectedStorageZoneFilter)
                .slice(0, 24)
                .map((item) => (
                  <View
                    key={item.id}
                    style={{
                      flex: 1,
                      minWidth: isMobile ? '100%' : 260,
                      backgroundColor: '#F8FAFC',
                      borderRadius: 10,
                      padding: 12,
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                    }}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F172A' }}>{item.name}</Text>
                        <Text style={{ fontSize: 11, color: '#64748B' }}>
                          📍 {item.location || 'Main Central Store'} • {item.category}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 14, fontWeight: '900', color: '#0F172A' }}>
                          {item.stock} <Text style={{ fontSize: 11, fontWeight: '600', color: '#64748B' }}>{item.unit}</Text>
                        </Text>
                      </View>
                    </View>

                    <TouchableOpacity
                      style={{
                        marginTop: 8,
                        backgroundColor: '#ECFDF5',
                        borderColor: '#A7F3D0',
                        borderWidth: 1,
                        borderRadius: 6,
                        paddingVertical: 5,
                        alignItems: 'center',
                      }}
                      onPress={() =>
                        handleOpenKitchenHandoverModal({
                          presetItem: item,
                          fromLoc: item.location || 'Main Central Store',
                          mode: 'issue',
                        })
                      }
                    >
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#059669' }}>
                        🍳 Transfer this item to Kitchen Station
                      </Text>
                    </TouchableOpacity>
                  </View>
                ))}
            </View>
          </View>

          {/* Kitchen Handover History */}
          <View style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#E2E8F0' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="restaurant" size={18} color="#10B981" />
                <Text style={{ fontSize: 15, fontWeight: '800', color: '#0F172A' }}>
                  Recent Kitchen Station Handovers (مین اسٹور ➔ کچن ریکارڈ)
                </Text>
              </View>
              <Text style={{ fontSize: 12, color: '#64748B' }}>
                {kitchenHandovers.length} Handover Logs
              </Text>
            </View>

            {kitchenHandovers.length === 0 ? (
              <Text style={{ fontSize: 13, color: '#94A3B8', fontStyle: 'italic', paddingVertical: 10 }}>
                No kitchen handovers recorded yet. Use the "Hand Over to Kitchen" button to issue cooking ingredients.
              </Text>
            ) : (
              <ScrollView style={{ maxHeight: 260 }} showsVerticalScrollIndicator={false}>
                {kitchenHandovers.slice(0, 20).map((kh) => (
                  <View
                    key={kh.id}
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      paddingVertical: 10,
                      borderBottomWidth: 1,
                      borderBottomColor: '#F1F5F9',
                    }}
                  >
                    <View style={{ flex: 1, marginRight: 12 }}>
                      <Text style={{ fontSize: 13.5, fontWeight: '700', color: '#0F172A' }}>
                        {kh.itemName}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                        {kh.note || `Transferred from ${kh.fromLocation || 'Store'} to ${kh.toLocation || 'Kitchen'}`}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#10B981' }}>
                        {kh.qty} {kh.unit || 'units'}
                      </Text>
                      <Text style={{ fontSize: 11, color: '#94A3B8' }}>{formatTime(kh.at)}</Text>
                    </View>
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      )}

      {/* ========================================================================= */}
      {/* TAB: 5 FLOOR CHILLERS & LIVE BEVERAGE SYNC */}
      {/* ========================================================================= */}
      {(activeTab === 'chillers' || activeTab === 'beverages') && (
        <View>
          <View style={styles.sectionHeaderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionTitle}>❄️ 5 Floor Chillers Network & Beverage Sync (فلور چلرز)</Text>
              <Text style={styles.sectionDesc}>
                Ground Floor, 1st, 2nd, 3rd Floor aur Rooftop ke chillers ka live stock aur POS orders ki direct auto-deduction
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <TouchableOpacity
                style={[styles.addBtn, { backgroundColor: '#059669', paddingHorizontal: 14 }]}
                onPress={() => {
                  const res = syncMenuBeveragesToInventory(menuItems);
                  alertMsg('Beverages Synced', `Successfully synced ${res.added + res.updated} drinks with POS Menu! All 5 floor chillers updated with live stock.`);
                }}
              >
                <Ionicons name="sync" size={16} color="#FFF" />
                <Text style={styles.addBtnText}>🔄 Sync Menu Beverages</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.addBtn, { backgroundColor: '#0284C7', paddingHorizontal: 14 }]}
                onPress={() => {
                  if (beverageInventory.length > 0) {
                    setHandoverItemId(beverageInventory[0].id);
                  }
                  setHandoverQty('24');
                  setHandoverFloor(CHILLER_FLOORS[0]);
                  setHandoverFromLoc('Beverage Cold Room');
                  setHandoverGivenBy(user?.name || 'Inventory Manager');
                  setHandoverReceivedBy(`${CHILLER_FLOORS[0]} Chiller`);
                  setHandoverNotes('');
                  setShowHandoverModal(true);
                }}
              >
                <Ionicons name="flash-outline" size={18} color="#FFF" />
                <Text style={styles.addBtnText}>⚡ Refill Chiller</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Direct Floor Order Auto-Deduction Active Banner */}
          <View
            style={{
              backgroundColor: '#ECFDF5',
              borderColor: '#6EE7B7',
              borderWidth: 1,
              borderRadius: 12,
              padding: 12,
              marginBottom: 16,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <Ionicons name="checkmark-circle" size={26} color="#059669" />
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#065F46' }}>
                  🟢 POS ➔ Floor Chillers Live Sync Active (نو فلور مینیجر محتاجی)
                </Text>
                <View style={{ backgroundColor: '#A7F3D0', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 }}>
                  <Text style={{ fontSize: 10, fontWeight: '800', color: '#047857' }}>
                    {beverageInventory.length} Drinks Synced
                  </Text>
                </View>
              </View>
              <Text style={{ fontSize: 12, color: '#047857', marginTop: 2 }}>
                Ground Floor, 1st, 2nd, 3rd Floor ya Rooftop ke kisi bhi table ya waiter order me cold drink shamil hote hi chiller se direct auto-minus ho jati hai!
              </Text>
            </View>
          </View>

          {/* Sub View Toggle Bar */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
            <TouchableOpacity
              style={{
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderRadius: 20,
                backgroundColor: chillerSubView === 'floors' ? '#0284C7' : '#F1F5F9',
                borderWidth: 1,
                borderColor: chillerSubView === 'floors' ? '#0284C7' : '#E2E8F0',
              }}
              onPress={() => setChillerSubView('floors')}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: '700',
                  color: chillerSubView === 'floors' ? '#FFFFFF' : '#475569',
                }}
              >
                🏢 5 Floor Chillers Network ({floorChillersSummary.length} Floors)
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={{
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderRadius: 20,
                backgroundColor: chillerSubView === 'products' ? '#0284C7' : '#F1F5F9',
                borderWidth: 1,
                borderColor: chillerSubView === 'products' ? '#0284C7' : '#E2E8F0',
              }}
              onPress={() => setChillerSubView('products')}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: '700',
                  color: chillerSubView === 'products' ? '#FFFFFF' : '#475569',
                }}
              >
                🥤 All Beverage Products ({beverageInventory.length})
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={{
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderRadius: 20,
                backgroundColor: chillerSubView === 'separated' ? '#7C3AED' : '#F5F3FF',
                borderWidth: 1,
                borderColor: chillerSubView === 'separated' ? '#7C3AED' : '#DDD6FE',
              }}
              onPress={() => setChillerSubView('separated')}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: '700',
                  color: chillerSubView === 'separated' ? '#FFFFFF' : '#6D28D9',
                }}
              >
                📦 Extras Store ({extrasStoreBeverages.length}) & 🍹 Juice Bar ({juiceBarPreparedMenuItems.length})
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={{
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderRadius: 20,
                backgroundColor: chillerSubView === 'kitchen' ? '#0284C7' : '#F1F5F9',
                borderWidth: 1,
                borderColor: chillerSubView === 'kitchen' ? '#0284C7' : '#E2E8F0',
              }}
              onPress={() => setChillerSubView('kitchen')}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: '700',
                  color: chillerSubView === 'kitchen' ? '#FFFFFF' : '#475569',
                }}
              >
                🔴 Live Order Sync Stream ({liveBeverageDeductionLogs.length})
              </Text>
            </TouchableOpacity>
          </View>

          {/* SUB-VIEW: EXTRAS STORE BEVERAGES & JUICE BAR SEPARATION */}
          {chillerSubView === 'separated' && (
            <View style={{ gap: 16 }}>
              {/* 1. Extras / Main Store Beverages */}
              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#DDD6FE' }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 15, fontWeight: '800', color: '#4C1D95' }}>
                      📦 Extras / Main Store Beverages (ایکسٹرا اسٹور مشروبات — چلر سے الگ)
                    </Text>
                    <Text style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                      Reserve cartons & drinks stored in Extras / Main Store — NOT deducted from Floor Chillers until moved to Chillers
                    </Text>
                  </View>
                  {canAddInventory && (
                    <TouchableOpacity
                      style={[styles.addBtn, { backgroundColor: '#7C3AED', paddingHorizontal: 12 }]}
                      onPress={() => {
                        handleOpenAdd();
                        setAddModalMode('single');
                        setFormCategory('Beverages');
                        setFormBeverageStorageMode('extras_store');
                        setFormLocation('Extras Store');
                        setFormUnit('bottles');
                      }}
                    >
                      <Ionicons name="add-circle-outline" size={16} color="#FFF" />
                      <Text style={styles.addBtnText}>+ Add Beverage to Extras Store</Text>
                    </TouchableOpacity>
                  )}
                </View>

                {extrasStoreBeverages.length === 0 ? (
                  <Text style={{ fontSize: 13, color: '#94A3B8', fontStyle: 'italic', paddingVertical: 8 }}>
                    No reserve beverages in Extras Store yet. While adding any beverage, choose "Extras / Main Store" to keep it separate from Floor Chillers.
                  </Text>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    {extrasStoreBeverages.map((item) => (
                      <View
                        key={item.id}
                        style={{
                          flex: 1,
                          minWidth: isMobile ? '100%' : 260,
                          backgroundColor: '#FAF5FF',
                          borderRadius: 10,
                          padding: 12,
                          borderWidth: 1,
                          borderColor: '#E9D5FF',
                        }}
                      >
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#1E293B' }}>{item.name}</Text>
                            <Text style={{ fontSize: 11.5, color: '#6D28D9', marginTop: 2 }}>
                              📍 {item.location || 'Extras Store'}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 15, fontWeight: '900', color: '#4C1D95' }}>
                            {item.stock} {item.unit}
                          </Text>
                        </View>
                        {canEditInventory && (
                          <TouchableOpacity
                            style={{ marginTop: 10, backgroundColor: '#E0F2FE', borderRadius: 6, paddingVertical: 6, alignItems: 'center' }}
                            onPress={() => {
                              const initChillers = allChillerFloors.reduce((acc, fl) => {
                                acc[fl] = Math.floor(item.stock / Math.max(1, allChillerFloors.length));
                                return acc;
                              }, {} as Record<string, number>);
                              updateInventoryItem(item.id, {
                                beverageStorageMode: 'chiller',
                                location: 'Beverage Cold Room',
                                chillerStock: initChillers,
                              });
                              broadcastImmediately();
                              alertMsg('Moved to Floor Chillers', `"${item.name}" is now active on Floor Chillers.`);
                            }}
                          >
                            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0369A1' }}>
                              ❄️ Move to Floor Chillers Network
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ))}
                  </View>
                )}
              </View>

              {/* 2. Juice Bar Freshly Prepared Menu Items (Strictly Separated from Chillers!) */}
              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#A7F3D0' }}>
                <Text style={{ fontSize: 15, fontWeight: '800', color: '#065F46' }}>
                  🍹 Juice Bar Freshly Prepared Menu Items (جوس بار پر تیار ہونے والے مشروبات — چلر سے الگ)
                </Text>
                <Text style={{ fontSize: 12, color: '#047857', marginTop: 2, marginBottom: 12 }}>
                  Mint Margarita, Mocktails, Mojitos, Shakes & Fresh Juices are prepared fresh on order at the Juice Bar — they are NEVER stored in or deducted from Floor Chillers!
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {juiceBarPreparedMenuItems.map((m) => (
                    <View
                      key={m.id}
                      style={{
                        backgroundColor: '#ECFDF5',
                        borderColor: '#A7F3D0',
                        borderWidth: 1,
                        borderRadius: 8,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        minWidth: isMobile ? '47%' : 190,
                      }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#064E3B' }} numberOfLines={1}>
                        🍹 {m.name}
                      </Text>
                      <Text style={{ fontSize: 11, color: '#059669', marginTop: 2 }}>
                        {m.category} • Juice Bar Station
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </View>
          )}

          {/* ================= SUB VIEW 1: 5 FLOOR CHILLERS NETWORK ================= */}
          {chillerSubView === 'floors' && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
              {floorChillersSummary.map((summary) => {
                const floorName = summary.floor;
                return (
                  <View
                    key={floorName}
                    style={{
                      flex: 1,
                      minWidth: isMobile ? '100%' : 340,
                      backgroundColor: '#FFFFFF',
                      borderRadius: 14,
                      padding: 16,
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                      shadowColor: '#000',
                      shadowOpacity: 0.04,
                      shadowRadius: 6,
                      elevation: 2,
                    }}
                  >
                    {/* Chiller Card Header */}
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: '#E0F2FE', justifyContent: 'center', alignItems: 'center' }}>
                          <Ionicons name="snow" size={20} color="#0284C7" />
                        </View>
                        <View>
                          <Text style={{ fontSize: 15, fontWeight: '800', color: '#0F172A' }}>
                            {floorName} Chiller
                          </Text>
                          <Text style={{ fontSize: 11, color: '#64748B' }}>
                            Live Chilled Floor Station
                          </Text>
                        </View>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 18, fontWeight: '900', color: '#0284C7' }}>
                          {summary.totalDrinks} <Text style={{ fontSize: 11, fontWeight: '600', color: '#64748B' }}>Drinks</Text>
                        </Text>
                        {summary.lowStockAlerts > 0 ? (
                          <View style={{ backgroundColor: '#FEE2E2', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, marginTop: 2 }}>
                            <Text style={{ fontSize: 10, fontWeight: '800', color: '#DC2626' }}>
                              ⚠️ {summary.lowStockAlerts} Low Stock
                            </Text>
                          </View>
                        ) : (
                          <View style={{ backgroundColor: '#DCFCE7', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, marginTop: 2 }}>
                            <Text style={{ fontSize: 10, fontWeight: '700', color: '#16A34A' }}>
                              ✓ Sufficient
                            </Text>
                          </View>
                        )}
                      </View>
                    </View>

                    {/* Products in this Chiller */}
                    <View style={{ backgroundColor: '#F8FAFC', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#F1F5F9', minHeight: 120 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569', marginBottom: 6, textTransform: 'uppercase' }}>
                        Product Breakdown ({summary.products.length} Items):
                      </Text>

                      {summary.products.length === 0 ? (
                        <Text style={{ fontSize: 12, color: '#94A3B8', fontStyle: 'italic', paddingVertical: 8 }}>
                          No drinks in this chiller yet. Click Refill below to stock up.
                        </Text>
                      ) : (
                        summary.products.map(({ item, qty, isLow }) => (
                          <View
                            key={item.id}
                            style={{
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              paddingVertical: 5,
                              borderBottomWidth: 1,
                              borderBottomColor: '#F1F5F9',
                            }}
                          >
                            <View style={{ flex: 1, marginRight: 8 }}>
                              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#1E293B' }} numberOfLines={1}>
                                {item.name}
                              </Text>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Text style={{ fontSize: 13, fontWeight: '800', color: isLow ? '#DC2626' : '#0284C7' }}>
                                {qty} {item.unit}
                              </Text>
                              {isLow && (
                                <Text style={{ fontSize: 9, fontWeight: '800', color: '#DC2626' }}>LOW</Text>
                              )}
                              <TouchableOpacity
                                style={{
                                  backgroundColor: '#E0F2FE',
                                  paddingHorizontal: 6,
                                  paddingVertical: 2,
                                  borderRadius: 4,
                                }}
                                onPress={() => {
                                  setHandoverItemId(item.id);
                                  setHandoverFloor(floorName);
                                  setHandoverQty('12');
                                  setHandoverFromLoc('Beverage Cold Room');
                                  setHandoverGivenBy(user?.name || 'Inventory Manager');
                                  setHandoverNotes('');
                                  setShowHandoverModal(true);
                                }}
                              >
                                <Text style={{ fontSize: 10, fontWeight: '700', color: '#0369A1' }}>+ Refill</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                        ))
                      )}
                    </View>

                    {/* Refill Button for this Floor */}
                    <TouchableOpacity
                      style={{
                        marginTop: 12,
                        backgroundColor: '#0284C7',
                        borderRadius: 8,
                        paddingVertical: 9,
                        flexDirection: 'row',
                        justifyContent: 'center',
                        alignItems: 'center',
                        gap: 6,
                      }}
                      onPress={() => {
                        if (beverageInventory.length > 0) {
                          setHandoverItemId(beverageInventory[0].id);
                        }
                        setHandoverFloor(floorName);
                        setHandoverQty('24');
                        setHandoverFromLoc('Beverage Cold Room');
                        setHandoverGivenBy(user?.name || 'Inventory Manager');
                        setHandoverNotes('');
                        setShowHandoverModal(true);
                      }}
                    >
                      <Ionicons name="flash-outline" size={15} color="#FFF" />
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#FFF' }}>
                        ⚡ Refill {floorName} Chiller
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          )}

          {/* ================= SUB VIEW 2: ALL BEVERAGE PRODUCTS ================= */}
          {chillerSubView === 'products' && (
            <View>
              {/* Floor Chiller Filter Selector */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
                {['All', ...CHILLER_FLOORS].map((fl) => (
                  <TouchableOpacity
                    key={fl}
                    onPress={() => setSelectedChillerFloorView(fl)}
                    style={[
                      {
                        paddingHorizontal: 14,
                        paddingVertical: 7,
                        borderRadius: 20,
                        backgroundColor: selectedChillerFloorView === fl ? '#0284C7' : '#F1F5F9',
                        borderWidth: 1,
                        borderColor: selectedChillerFloorView === fl ? '#0284C7' : '#E2E8F0',
                      },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: '700',
                        color: selectedChillerFloorView === fl ? '#FFFFFF' : '#475569',
                      }}
                    >
                      {fl === 'All' ? '🏢 All Floor Chillers' : `❄️ ${fl} Chiller`}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {beverageInventory.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Ionicons name="wine-outline" size={48} color={BRAND.muted} />
                  <Text style={styles.emptyTitle}>No Beverage Items Found</Text>
                  <Text style={styles.emptyDesc}>Add beverages and cold drinks in the directory or click "Sync Menu Beverages".</Text>
                </View>
              ) : (
                <View style={styles.itemsGrid}>
                  {beverageInventory.map((item) => {
                    const totalStock = item.stock || 0;
                    const chillers = item.chillerStock || {};
                    const totalInChillers = Object.values(chillers).reduce((s, v) => s + (Number(v) || 0), 0);
                    const warehouseStock = Math.max(0, totalStock - totalInChillers);

                    return (
                      <View key={item.id} style={styles.itemCard}>
                        <View style={styles.itemCardHeader}>
                          <View style={{ flex: 1 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                              <View style={[styles.skuBadge, { backgroundColor: '#E0F2FE' }]}>
                                <Text style={[styles.skuBadgeText, { color: '#0369A1' }]}>{item.itemCode || 'BEV'}</Text>
                              </View>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#0284C7' }}>
                                {item.category || 'Beverages'}
                              </Text>
                            </View>
                            <Text style={styles.itemCardTitle}>{item.name}</Text>
                            {item.urduName ? <Text style={styles.urduTitle}>{item.urduName}</Text> : null}
                          </View>
                          <View style={{ alignItems: 'flex-end' }}>
                            <Text style={[styles.stockStatValue, { color: totalStock <= 10 ? '#DC2626' : '#0F172A' }]}>
                              {totalStock} <Text style={{ fontSize: 12, fontWeight: '600', color: '#64748B' }}>{item.unit}</Text>
                            </Text>
                            <Text style={{ fontSize: 11, color: '#64748B' }}>Total Balance</Text>
                          </View>
                        </View>

                        {/* Floor Wise Chiller Distribution Grid */}
                        <View
                          style={{
                            backgroundColor: '#F8FAFC',
                            borderRadius: 10,
                            padding: 10,
                            marginTop: 10,
                            borderWidth: 1,
                            borderColor: '#E2E8F0',
                          }}
                        >
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>
                              ❄️ CHILLER STOCK BREAKDOWN:
                            </Text>
                            <Text style={{ fontSize: 11, color: '#64748B' }}>
                              Main Store: <Text style={{ fontWeight: '700', color: '#0F172A' }}>{warehouseStock} {item.unit}</Text>
                            </Text>
                          </View>

                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {CHILLER_FLOORS.map((floor) => {
                              const qty = chillers[floor] || 0;
                              const isLow = qty <= (item.chillerThreshold || 5);
                              const isSelectedFloor = selectedChillerFloorView === floor;

                              if (selectedChillerFloorView !== 'All' && !isSelectedFloor) return null;

                              return (
                                <View
                                  key={floor}
                                  style={{
                                    flex: selectedChillerFloorView === 'All' ? (isMobile ? 1 : undefined) : 1,
                                    minWidth: isMobile ? 100 : 120,
                                    backgroundColor: isLow ? '#FEF2F2' : '#FFFFFF',
                                    borderRadius: 8,
                                    paddingHorizontal: 10,
                                    paddingVertical: 6,
                                    borderWidth: 1,
                                    borderColor: isLow ? '#FCA5A5' : '#E2E8F0',
                                  }}
                                >
                                  <Text style={{ fontSize: 11, fontWeight: '600', color: isLow ? '#991B1B' : '#475569' }} numberOfLines={1}>
                                    {floor}
                                  </Text>
                                  <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 2 }}>
                                    <Text style={{ fontSize: 14, fontWeight: '900', color: isLow ? '#DC2626' : '#0284C7' }}>
                                      {qty} <Text style={{ fontSize: 10, fontWeight: '500', color: '#64748B' }}>{item.unit}</Text>
                                    </Text>
                                    {isLow && (
                                      <Text style={{ fontSize: 9.5, fontWeight: '700', color: '#DC2626' }}>LOW</Text>
                                    )}
                                  </View>
                                </View>
                              );
                            })}
                          </View>
                        </View>

                        {/* Quick Refill Button per item */}
                        <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
                          <TouchableOpacity
                            style={[styles.quickMovementBtn, { flex: 1, backgroundColor: '#E0F2FE', borderColor: '#BAE6FD' }]}
                            onPress={() => {
                              setHandoverItemId(item.id);
                              setHandoverQty('12');
                              setHandoverFloor(CHILLER_FLOORS[0]);
                              setHandoverFromLoc('Beverage Cold Room');
                              setHandoverGivenBy(user?.name || 'Inventory Manager');
                              setHandoverReceivedBy('');
                              setHandoverNotes('');
                              setShowHandoverModal(true);
                            }}
                          >
                            <Ionicons name="flash-outline" size={15} color="#0284C7" />
                            <Text style={[styles.quickMovementBtnText, { color: '#0284C7', fontWeight: '700' }]}>
                              ⚡ Refill into Chiller
                            </Text>
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={[styles.quickMovementBtn, { paddingHorizontal: 12 }]}
                            onPress={() => {
                              setSelectedItem(item);
                              setShowMovementModal(true);
                            }}
                          >
                            <Ionicons name="pencil-outline" size={14} color={BRAND.ink} />
                            <Text style={styles.quickMovementBtnText}>Adjust</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          )}

          {/* ================= SUB VIEW 3: LIVE ORDER SYNC STREAM & REFILL LOGS ================= */}
          {chillerSubView === 'kitchen' && (
            <View>
              {/* Real-time Order Deduction Stream Card */}
              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 16 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Ionicons name="pulse" size={18} color="#DC2626" />
                    <Text style={{ fontSize: 15, fontWeight: '800', color: '#0F172A' }}>
                      🔴 Real-Time POS Floor Beverage Deduction Stream (لائیو آرڈر کٹوتی)
                    </Text>
                  </View>
                  <View style={{ backgroundColor: '#FEE2E2', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 4 }}>
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>
                      Live Stream Active
                    </Text>
                  </View>
                </View>

                {liveBeverageDeductionLogs.length === 0 ? (
                  <Text style={{ fontSize: 13, color: '#94A3B8', fontStyle: 'italic', paddingVertical: 8 }}>
                    No table beverage orders recorded yet. When a table order is placed in POS or Waiter App, live chiller deduction will appear here immediately!
                  </Text>
                ) : (
                  <ScrollView style={{ maxHeight: 240 }} showsVerticalScrollIndicator={false}>
                    {liveBeverageDeductionLogs.slice(0, 20).map((log) => (
                      <View
                        key={log.id}
                        style={{
                          flexDirection: 'row',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          paddingVertical: 10,
                          borderBottomWidth: 1,
                          borderBottomColor: '#F1F5F9',
                        }}
                      >
                        <View style={{ flex: 1, marginRight: 12 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F172A' }}>
                              {log.itemName}
                            </Text>
                            <View style={{ backgroundColor: '#E0F2FE', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#0369A1' }}>
                                ❄️ {log.fromFloor || 'Floor'} Chiller
                              </Text>
                            </View>
                          </View>
                          <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                            {log.note || `Deducted for live table order by ${log.by || 'POS / Waiter'}`}
                          </Text>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={{ fontSize: 14, fontWeight: '900', color: '#DC2626' }}>
                            -{log.qty} {log.unit || 'units'}
                          </Text>
                          <Text style={{ fontSize: 11, color: '#94A3B8' }}>{formatTime(log.at)}</Text>
                        </View>
                      </View>
                    ))}
                  </ScrollView>
                )}
              </View>

              {/* Chiller Refill Logs */}
              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#E2E8F0' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Ionicons name="list" size={18} color="#0284C7" />
                    <Text style={{ fontSize: 15, fontWeight: '800', color: '#0F172A' }}>
                      Floor Chiller Refill Logs (چلرز ری فل ریکارڈ)
                    </Text>
                  </View>
                  <Text style={{ fontSize: 12, color: '#64748B' }}>
                    {chillerHandovers.length} Total Logs
                  </Text>
                </View>

                {chillerHandovers.length === 0 ? (
                  <Text style={{ fontSize: 13, color: '#94A3B8', fontStyle: 'italic', paddingVertical: 8 }}>
                    No chiller refills logged yet. Use the "Refill Chiller" button above to replenish floor stocks.
                  </Text>
                ) : (
                  <ScrollView style={{ maxHeight: 240 }} showsVerticalScrollIndicator={false}>
                    {chillerHandovers.slice(0, 20).map((h) => (
                      <View
                        key={h.id}
                        style={{
                          flexDirection: 'row',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          paddingVertical: 10,
                          borderBottomWidth: 1,
                          borderBottomColor: '#F1F5F9',
                        }}
                      >
                        <View style={{ flex: 1, marginRight: 12 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={{ fontSize: 13.5, fontWeight: '700', color: '#0F172A' }}>
                              {h.itemName}
                            </Text>
                            <View style={{ backgroundColor: '#E0F2FE', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#0369A1' }}>
                                ❄️ {h.toFloor} Chiller
                              </Text>
                            </View>
                          </View>
                          <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                            Issued by: <Text style={{ fontWeight: '600' }}>{h.handedOverBy}</Text>
                            {h.receivedByFloorManager ? ` • Received: ${h.receivedByFloorManager}` : ''}
                            {h.notes ? ` • Note: "${h.notes}"` : ''}
                          </Text>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={{ fontSize: 14, fontWeight: '900', color: '#0284C7' }}>
                            +{h.qty} {h.unit}
                          </Text>
                          <Text style={{ fontSize: 11, color: '#94A3B8' }}>{formatTime(h.at)}</Text>
                        </View>
                      </View>
                    ))}
                  </ScrollView>
                )}
              </View>
            </View>
          )}
        </View>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: RECEIVING & INVOICING MODULE (MULTI-ITEM GRN LEDGER) */}
      {/* ========================================================================= */}
      {activeTab === 'receiving' && (
        <View>
          <View style={styles.sectionHeaderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionTitle}>Goods Receiving & Inward Invoicing (GRN)</Text>
              <Text style={styles.sectionDesc}>
                Receive multiple items on a single supplier invoice, assign receiving staff, track per-item expiry & auto-update stocks.
              </Text>
            </View>
            {(canAddInventory || canEditInventory) && (
              <TouchableOpacity
                style={[styles.addBtn, { backgroundColor: BRAND.success, paddingHorizontal: 16, paddingVertical: 11 }]}
                onPress={() => handleOpenReceiveModal()}
              >
                <Ionicons name="add-circle" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.addBtnText}>+ New Supplier Receiving (Multi-Item GRN)</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Receiving Summary KPI Strip */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
            <View style={{ flex: 1, minWidth: 160, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0', borderLeftWidth: 4, borderLeftColor: BRAND.burgundy }}>
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }}>Total GRN Invoices</Text>
              <Text style={{ fontSize: 22, fontWeight: '900', color: BRAND.burgundy, marginTop: 4 }}>{receivingStats.totalShipments}</Text>
              <Text style={{ fontSize: 11, color: '#94A3B8', marginTop: 2 }}>{receivingStats.todayShipments} received today</Text>
            </View>
            <View style={{ flex: 1, minWidth: 160, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0', borderLeftWidth: 4, borderLeftColor: BRAND.success }}>
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }}>Total Items Received</Text>
              <Text style={{ fontSize: 22, fontWeight: '900', color: BRAND.success, marginTop: 4 }}>{receivingStats.totalLineItems} Lines</Text>
              <Text style={{ fontSize: 11, color: '#94A3B8', marginTop: 2 }}>Auto-added to live stock</Text>
            </View>
            <View style={{ flex: 1, minWidth: 180, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0', borderLeftWidth: 4, borderLeftColor: '#D5A943' }}>
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }}>Total Inward Value</Text>
              <Text style={{ fontSize: 22, fontWeight: '900', color: '#92400E', marginTop: 4 }}>{money(receivingStats.totalPurchaseValue)}</Text>
              <Text style={{ fontSize: 11, color: '#94A3B8', marginTop: 2 }}>Verified supplier invoices</Text>
            </View>
          </View>

          {groupedReceivingShipments.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="receipt-outline" size={48} color={BRAND.muted} />
              <Text style={styles.emptyTitle}>No Inward Deliveries Recorded Yet</Text>
              <Text style={styles.emptyDesc}>
                Click "+ New Supplier Receiving (Multi-Item GRN)" above to receive multiple items from a supplier and update stocks automatically.
              </Text>
              {(canAddInventory || canEditInventory) && (
                <TouchableOpacity
                  style={[styles.addBtn, { backgroundColor: BRAND.success, marginTop: 12 }]}
                  onPress={() => handleOpenReceiveModal()}
                >
                  <Ionicons name="add" size={18} color="#FFF" />
                  <Text style={styles.addBtnText}>Record First Supplier Delivery</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : (
            <>
              <View style={{ gap: 12 }}>
                {receivingPagination.paginatedData.map((ship) => (
                  <View
                    key={ship.groupKey}
                    style={{
                      backgroundColor: '#FFFFFF',
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                      borderLeftWidth: 4,
                      borderLeftColor: BRAND.success,
                      padding: 14,
                      shadowColor: '#000',
                      shadowOffset: { width: 0, height: 1 },
                      shadowOpacity: 0.04,
                      shadowRadius: 4,
                      elevation: 2,
                    }}
                  >
                    {/* Shipment Header */}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }}>
                      <View style={{ flex: 1, minWidth: 220 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                          <View style={[styles.skuBadgeCompact, { backgroundColor: '#DCFCE7', borderColor: '#BBF7D0' }]}>
                            <Text style={[styles.skuBadgeCompactText, { color: '#15803D' }]}>{ship.grnNo}</Text>
                          </View>
                          <View style={[styles.skuBadgeCompact, { backgroundColor: '#EDE9FE', borderColor: '#DDD6FE' }]}>
                            <Text style={[styles.skuBadgeCompactText, { color: '#6D28D9' }]}>Inv: {ship.invoiceNo}</Text>
                          </View>
                          <View style={[styles.skuBadgeCompact, { backgroundColor: '#FEF3C7', borderColor: '#FDE68A' }]}>
                            <Text style={[styles.skuBadgeCompactText, { color: '#92400E' }]}>{ship.items.length} Item{ship.items.length > 1 ? 's' : ''}</Text>
                          </View>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Ionicons name="business" size={15} color={BRAND.burgundy} />
                          <Text style={{ fontSize: 15.5, fontWeight: '800', color: BRAND.ink }}>{ship.supplier}</Text>
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginTop: 4 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            <Ionicons name="person-circle-outline" size={14} color={BRAND.burgundy} />
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>Received By: {ship.receivedBy}</Text>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            <Ionicons name="calendar-outline" size={13} color="#64748B" />
                            <Text style={{ fontSize: 12, color: '#64748B' }}>{formatDay(ship.at)} • {formatTime(ship.at)}</Text>
                          </View>
                        </View>
                      </View>

                      <View style={{ alignItems: 'flex-end', gap: 6 }}>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }}>Invoice Total</Text>
                          <Text style={{ fontSize: 18, fontWeight: '900', color: BRAND.burgundy }}>{money(ship.totalAmount)}</Text>
                        </View>
                        <TouchableOpacity
                          style={styles.receivingRowGrnBtn}
                          onPress={() => {
                            setLastGrn({
                              grnNo: ship.grnNo,
                              supplier: ship.supplier,
                              invoiceNo: ship.invoiceNo,
                              receivedBy: ship.receivedBy,
                              totalAmount: ship.totalAmount,
                              at: ship.at,
                              items: ship.items.map((it) => {
                                const invRef = inventory.find((x) => x.id === it.itemId);
                                return {
                                  itemName: it.itemName,
                                  itemCode: it.itemCode,
                                  qty: it.qty,
                                  unit: it.unit || invRef?.unit || 'units',
                                  unitCost: it.unitCost || 0,
                                  lineTotal: (it.qty || 0) * (it.unitCost || 0),
                                  batchNumber: it.batchNumber,
                                  location: invRef?.location,
                                  expiryDate: it.expiryDate,
                                };
                              }),
                            });
                            setShowGrnModal(true);
                          }}
                          activeOpacity={0.8}
                        >
                          <Ionicons name="print-outline" size={14} color={BRAND.burgundy} style={{ marginRight: 5 }} />
                          <Text style={styles.receivingRowGrnText}>View / Print GRN Slip</Text>
                        </TouchableOpacity>
                      </View>
                    </View>

                    {/* Itemized Table Inside Shipment Card */}
                    <View style={{ marginTop: 10, backgroundColor: '#F8FAFC', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden' }}>
                      <View style={{ flexDirection: 'row', backgroundColor: '#F1F5F9', paddingHorizontal: 10, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }}>
                        <Text style={{ flex: 2.5, fontSize: 10.5, fontWeight: '800', color: '#475569' }}>ITEM</Text>
                        <Text style={{ flex: 1.2, fontSize: 10.5, fontWeight: '800', color: '#475569', textAlign: 'center' }}>QTY & UNIT</Text>
                        <Text style={{ flex: 1.2, fontSize: 10.5, fontWeight: '800', color: '#475569', textAlign: 'right' }}>RATE</Text>
                        <Text style={{ flex: 1.3, fontSize: 10.5, fontWeight: '800', color: '#475569', textAlign: 'center' }}>EXPIRY</Text>
                        <Text style={{ flex: 1.3, fontSize: 10.5, fontWeight: '800', color: '#475569', textAlign: 'right' }}>LINE TOTAL</Text>
                      </View>
                      {ship.items.map((it, idx) => {
                        const invRef = inventory.find((x) => x.id === it.itemId);
                        const unitLabel = it.unit || invRef?.unit || 'units';
                        const lineVal = (it.qty || 0) * (it.unitCost || 0);
                        return (
                          <View
                            key={it.id}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                              borderTopWidth: idx > 0 ? 1 : 0,
                              borderTopColor: '#E2E8F0',
                            }}
                          >
                            <View style={{ flex: 2.5, paddingRight: 6 }}>
                              <Text style={{ fontSize: 12.5, fontWeight: '700', color: BRAND.ink }} numberOfLines={1}>
                                {it.itemName}
                              </Text>
                              {it.batchNumber ? (
                                <Text style={{ fontSize: 10.5, color: '#64748B' }}>Batch: {it.batchNumber}</Text>
                              ) : null}
                            </View>
                            <Text style={{ flex: 1.2, fontSize: 12.5, fontWeight: '800', color: '#15803D', textAlign: 'center' }}>
                              +{it.qty} {unitLabel}
                            </Text>
                            <Text style={{ flex: 1.2, fontSize: 12, color: '#334155', textAlign: 'right' }}>
                              {it.unitCost ? money(it.unitCost) : '—'}
                            </Text>
                            <Text style={{ flex: 1.3, fontSize: 11.5, color: '#475569', textAlign: 'center' }}>
                              {it.expiryDate ? new Date(it.expiryDate).toLocaleDateString('en-GB') : '—'}
                            </Text>
                            <Text style={{ flex: 1.3, fontSize: 12.5, fontWeight: '800', color: BRAND.ink, textAlign: 'right' }}>
                              {lineVal > 0 ? money(lineVal) : '—'}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  </View>
                ))}
              </View>

              <PaginationControl
                currentPage={receivingPagination.currentPage}
                totalPages={receivingPagination.totalPages}
                pageSize={receivingPagination.pageSize}
                totalItems={receivingPagination.totalItems}
                onPageChange={receivingPagination.goToPage}
                onPageSizeChange={receivingPagination.setPageSize}
                itemName="supplier deliveries"
              />
            </>
          )}
        </View>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: EXPIRIES & SHELF-LIFE MANAGEMENT */}
      {/* ========================================================================= */}
      {activeTab === 'expiries' && (
        <View>
          {/* Expiry Header & Filter Chips */}
          <View style={styles.expiryKpiRow}>
            <TouchableOpacity
              style={[
                styles.expiryKpiCard,
                { backgroundColor: '#FEE2E2', borderColor: '#DC2626' },
                expiryFilter === 'expired' && { borderWidth: 2 },
              ]}
              onPress={() => setExpiryFilter(expiryFilter === 'expired' ? 'all' : 'expired')}
            >
              <Text style={[styles.expiryKpiCount, { color: '#DC2626' }]}>{metrics.expiredCount}</Text>
              <Text style={[styles.expiryKpiLabel, { color: '#B91C1C' }]}>Expired (Danger!)</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.expiryKpiCard,
                { backgroundColor: '#FFEDD5', borderColor: '#EA580C' },
                expiryFilter === 'critical' && { borderWidth: 2 },
              ]}
              onPress={() => setExpiryFilter(expiryFilter === 'critical' ? 'all' : 'critical')}
            >
              <Text style={[styles.expiryKpiCount, { color: '#EA580C' }]}>{metrics.criticalExpiryCount}</Text>
              <Text style={[styles.expiryKpiLabel, { color: '#C2410C' }]}>Critical (≤ 3 Days)</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.expiryKpiCard,
                { backgroundColor: '#FEF3C7', borderColor: '#D97706' },
                expiryFilter === 'warning' && { borderWidth: 2 },
              ]}
              onPress={() => setExpiryFilter(expiryFilter === 'warning' ? 'all' : 'warning')}
            >
              <Text style={[styles.expiryKpiCount, { color: '#D97706' }]}>{metrics.warningExpiryCount}</Text>
              <Text style={[styles.expiryKpiLabel, { color: '#B45309' }]}>Warning (≤ 7 Days)</Text>
            </TouchableOpacity>
          </View>

          {/* Filter Bar */}
          <View style={styles.statusFilterRow}>
            {(['all', 'expired', 'critical', 'warning', 'fresh'] as const).map((ef) => (
              <TouchableOpacity
                key={ef}
                style={[styles.statusFilterBtn, expiryFilter === ef && styles.statusFilterBtnActive]}
                onPress={() => setExpiryFilter(ef)}
              >
                <Text style={[styles.statusFilterBtnText, expiryFilter === ef && styles.statusFilterBtnTextActive]}>
                  {ef === 'all'
                    ? 'All Dated Batches'
                    : ef === 'expired'
                    ? 'Expired Only'
                    : ef === 'critical'
                    ? 'Urgent (3d)'
                    : ef === 'warning'
                    ? 'Within 7 Days'
                    : 'Fresh'}                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {filteredExpiries.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="checkmark-circle-outline" size={48} color={BRAND.success} />
              <Text style={styles.emptyTitle}>No Expiry Issues Found</Text>
              <Text style={styles.emptyDesc}>All tracked raw ingredients and batches are fresh and within shelf-life.</Text>
            </View>
          ) : (
            <>
              <View style={styles.tableWrapper}>
                <ScrollView
                  horizontal={!isMobile}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ minWidth: isMobile ? undefined : 1120, width: '100%' }}
                >
                  <View style={{ width: '100%' }}>
                    {/* Desktop / Tablet Column Headers */}
                    {!isMobile && (
                      <View style={styles.stockTableHeader}>
                        <View style={[styles.thCol, { flex: 2.3, minWidth: 190 }]}>
                          <Text style={styles.thColText}>ITEM & CODE</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 2.0, minWidth: 170 }]}>
                          <Text style={styles.thColText}>STORAGE & BATCH</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 1.8, minWidth: 140 }]}>
                          <Text style={styles.thColText}>AT-RISK STOCK</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 2.1, minWidth: 170 }]}>
                          <Text style={styles.thColText}>EXPIRY DATE & STATUS</Text>
                        </View>
                        <View style={[styles.thCol, { flex: 2.4, minWidth: 200, alignItems: 'flex-end', paddingRight: 6 }]}>
                          <Text style={styles.thColText}>ACTIONS</Text>
                        </View>
                      </View>
                    )}

                    {/* Table Rows (1 Full Row Per Expiry Item) */}
                    <View style={{ gap: 6 }}>
                      {expiriesPagination.paginatedData.map(({ item, expiry }) => {
                        const isExpired = expiry.status === 'expired';
                        const isCritical = expiry.status === 'critical';
                        const expiryBorderColor = isExpired ? '#EF4444' : isCritical ? '#F97316' : expiry.status === 'warning' ? '#F59E0B' : '#10B981';

                        return (
                          <View
                            key={item.id}
                            style={[
                              styles.stockTableRow,
                              { borderLeftColor: expiryBorderColor },
                              isMobile && styles.stockTableRowMobile
                            ]}
                            {...(Platform.OS === 'web' ? ({ className: 'interactive-table-row' } as any) : {})}
                          >
                            {/* 1. Item & Code */}
                            <View style={[styles.rowCol, { flex: 2.3, minWidth: 190, gap: 2 }]}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                                {item.itemCode ? (
                                  <View style={styles.skuBadgeCompact}>
                                    <Text style={styles.skuBadgeCompactText}>{item.itemCode}</Text>
                                  </View>
                                ) : null}
                                <Text style={styles.stockRowCategory}>{item.category}</Text>
                              </View>
                              <Text style={styles.stockRowTitle} numberOfLines={1}>
                                {item.name}
                              </Text>
                              {item.urduName ? (
                                <Text style={styles.stockRowUrdu} numberOfLines={1}>
                                  {item.urduName}
                                </Text>
                              ) : null}
                            </View>

                            {/* 2. Storage Location & Batch */}
                            <View style={[styles.rowCol, { flex: 2.0, minWidth: 170, gap: 3 }]}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                <Ionicons name="location" size={12} color={BRAND.burgundy} />
                                <Text style={styles.stockRowLocation} numberOfLines={1}>
                                  {item.location || 'Dry Ration Store'}
                                </Text>
                              </View>
                              {item.batchNumber ? (
                                <Text style={styles.stockRowBatch} numberOfLines={1}>
                                  Batch: #{item.batchNumber}
                                </Text>
                              ) : null}
                            </View>

                            {/* 3. At-Risk Stock */}
                            <View style={[styles.rowCol, { flex: 1.8, minWidth: 140, gap: 2 }]}>
                              <Text style={[styles.stockRowQuantity, isExpired && { color: '#DC2626' }]}>
                                {item.stock} <Text style={{ fontSize: 11, fontWeight: '600', color: BRAND.ink }}>{item.unit}</Text>
                              </Text>
                              <Text style={{ fontSize: 10.5, color: '#64748B' }}>
                                Unit Cost: {item.costPerUnit ? money(item.costPerUnit) : 'N/A'}
                              </Text>
                            </View>

                            {/* 4. Expiry Date & Urgency Badge */}
                            <View style={[styles.rowCol, { flex: 2.1, minWidth: 170, gap: 3 }]}>
                              <View style={[styles.stockRowExpiryPill, { backgroundColor: expiry.bgColor }]}>
                                <Ionicons
                                  name={isExpired ? 'alert-circle' : 'timer'}
                                  size={11}
                                  color={expiry.color}
                                  style={{ marginRight: 3 }}
                                />
                                <Text style={[styles.stockRowExpiryText, { color: expiry.color }]}>
                                  {expiry.label}
                                </Text>
                              </View>
                              {item.expiryDate ? (
                                <Text style={{ fontSize: 11, fontWeight: '600', color: '#475569' }}>
                                  Exp: {new Date(item.expiryDate).toLocaleDateString('en-GB')}
                                </Text>
                              ) : null}
                            </View>

                            {/* 5. Actions */}
                            <View style={[styles.rowCol, { flex: 2.4, minWidth: 200, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }]}>
                              {canEditInventory && (
                                <TouchableOpacity
                                  style={[styles.stockRowUsageBtn, { backgroundColor: '#EDE9FE', borderColor: '#DDD6FE' }]}
                                  onPress={() => handleOpenMovement(item, 'usage')}
                                  activeOpacity={0.8}
                                  {...(Platform.OS === 'web' ? ({ title: 'Use Immediately in Kitchen' } as any) : {})}
                                >
                                  <Ionicons name="restaurant" size={12} color="#6D28D9" style={{ marginRight: 3 }} />
                                  <Text style={[styles.stockRowUsageText, { color: '#6D28D9' }]}>Use Now</Text>
                                </TouchableOpacity>
                              )}

                              {(canEditInventory || canDeleteInventory) && (
                                <TouchableOpacity
                                  style={[styles.stockRowReceiveBtn, { backgroundColor: '#DC2626' }]}
                                  onPress={() => handleDisposeWastage(item)}
                                  activeOpacity={0.8}
                                  {...(Platform.OS === 'web' ? ({ title: 'Write off as Kitchen Spoilage / Wastage' } as any) : {})}
                                >
                                  <Ionicons name="trash-outline" size={12} color="#FFFFFF" style={{ marginRight: 3 }} />
                                  <Text style={styles.stockRowReceiveText}>Dispose</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  </View>
                </ScrollView>
              </View>
            <PaginationControl
              currentPage={expiriesPagination.currentPage}
              totalPages={expiriesPagination.totalPages}
              pageSize={expiriesPagination.pageSize}
              totalItems={expiriesPagination.totalItems}
              pageSizeOptions={[12, 24, 48]}
              onPageChange={expiriesPagination.goToPage}
              onPageSizeChange={expiriesPagination.setPageSize}
              itemName="dated batches"
            />
          </>
        )}
        </View>
      )}

      {/* ========================================================================= */}
      {/* TAB 4: LOW STOCK & AUTOMATED REORDERS */}
      {/* ========================================================================= */}
      {activeTab === 'lowstock' && (
        <View>
          <View style={styles.sectionHeaderRow}>
            <View>
              <Text style={styles.sectionTitle}>Automated Shortage & Reorder Control</Text>
              <Text style={styles.sectionDesc}>
                Items at or below reorder threshold. Generate instant WhatsApp purchase orders or POs.
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={styles.kpiLabel}>Est. Reorder Budget</Text>
              <Text style={[styles.kpiValue, { color: BRAND.burgundy }]}>{money(metrics.totalShortageValue)}</Text>
            </View>
          </View>

          {lowStockItems.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="shield-checkmark-outline" size={48} color={BRAND.success} />
              <Text style={styles.emptyTitle}>All Stocks Healthy</Text>
              <Text style={styles.emptyDesc}>No ingredients are currently below their reorder threshold limit.</Text>
            </View>
          ) : (
            <View style={{ gap: 14 }}>
              {lowStockItems.map(({ item, targetStock, shortage, estCost }) => {
                const isOut = item.stock <= 0;

                return (
                  <View key={item.id} style={[styles.reorderCard, isOut && { borderLeftColor: BRAND.danger }]}>
                    <View style={styles.reorderCardHeader}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                          {item.itemCode ? (
                            <View style={styles.skuBadge}>
                              <Text style={styles.skuBadgeText}>{item.itemCode}</Text>
                            </View>
                          ) : null}
                          <Text style={styles.categoryTagText}>{item.category}</Text>
                        </View>
                        <Text style={styles.itemCardTitle}>{item.name}</Text>
                        {item.urduName ? <Text style={styles.urduTitle}>{item.urduName}</Text> : null}
                      </View>

                      <View
                        style={[
                          styles.statusBadge,
                          { backgroundColor: isOut ? BRAND.dangerSoft : BRAND.warnSoft },
                        ]}
                      >
                        <Ionicons
                          name={isOut ? 'close-circle' : 'alert-circle'}
                          size={13}
                          color={isOut ? BRAND.danger : BRAND.warn}
                          style={{ marginRight: 4 }}
                        />
                        <Text style={[styles.statusBadgeText, { color: isOut ? BRAND.danger : BRAND.warn }]}>
                          {isOut ? 'OUT OF STOCK' : 'LOW STOCK'}
                        </Text>
                      </View>
                    </View>

                    {/* Shortage Calculator Grid */}
                    <View style={styles.shortageGrid}>
                      <View style={styles.shortageCol}>
                        <Text style={styles.shortageLabel}>Current Stock</Text>
                        <Text style={[styles.shortageVal, { color: isOut ? BRAND.danger : BRAND.warn }]}>
                          {item.stock} {item.unit}
                        </Text>
                      </View>

                      <View style={styles.shortageCol}>
                        <Text style={styles.shortageLabel}>Threshold Limit</Text>
                        <Text style={styles.shortageVal}>
                          {item.threshold} {item.unit}
                        </Text>
                      </View>

                      <View style={styles.shortageCol}>
                        <Text style={styles.shortageLabel}>Suggested Reorder</Text>
                        <Text style={[styles.shortageVal, { color: BRAND.burgundy, fontWeight: '800' }]}>
                          +{shortage} {item.unit}
                        </Text>
                      </View>

                      <View style={styles.shortageCol}>
                        <Text style={styles.shortageLabel}>Est. Cost</Text>
                        <Text style={[styles.shortageVal, { color: BRAND.ink }]}>{money(estCost)}</Text>
                      </View>
                    </View>

                    {/* Preferred Supplier Info */}
                    <View style={styles.reorderSupplierRow}>
                      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="bus-outline" size={15} color={BRAND.muted} />
                        <Text style={styles.reorderSupplierText}>
                          Vendor:{' '}
                          <Text style={{ fontWeight: '700', color: BRAND.ink }}>
                            {item.supplier || 'No Vendor Assigned'}
                          </Text>
                        </Text>
                      </View>

                      {/* 1-Tap Actions */}
                      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                        <TouchableOpacity
                          style={styles.reorderWaBtn}
                          onPress={() => handleSendWhatsAppReorder(item, shortage)}
                        >
                          <Ionicons name="logo-whatsapp" size={15} color="#FFF" style={{ marginRight: 4 }} />
                          <Text style={styles.reorderWaBtnText}>WhatsApp Reorder</Text>
                        </TouchableOpacity>

                        {(canAddInventory || canEditInventory) && (
                          <TouchableOpacity
                            style={styles.reorderReceiveBtn}
                            onPress={() => handleOpenReceiveModal(item)}
                          >
                            <Ionicons name="add-circle-outline" size={15} color="#FFF" style={{ marginRight: 4 }} />
                            <Text style={styles.reorderReceiveBtnText}>Receive Now</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      )}

      {/* ========================================================================= */}
      {/* TAB 5: STOCK MOVEMENTS AUDIT LOG */}
      {/* ========================================================================= */}
      {activeTab === 'movements' && (
        <View>
          {/* Movement Filter Chips */}
          <View style={styles.statusFilterRow}>
            {(['all', 'receive', 'usage', 'wastage', 'adjust'] as const).map((mType) => (
              <TouchableOpacity
                key={mType}
                style={[styles.statusFilterBtn, movementFilter === mType && styles.statusFilterBtnActive]}
                onPress={() => setMovementFilter(mType)}
              >
                <Text style={[styles.statusFilterBtnText, movementFilter === mType && styles.statusFilterBtnTextActive]}>
                  {mType === 'all'
                    ? 'All Logs'
                    : mType === 'receive'
                    ? 'Inward Deliveries'
                    : mType === 'usage'
                    ? 'Kitchen Usage'
                    : mType === 'wastage'
                    ? 'Spoilage / Wastage'
                    : 'Physical Adjustments'}                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {filteredMovements.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="time-outline" size={48} color={BRAND.muted} />
              <Text style={styles.emptyTitle}>No Stock Movements Recorded</Text>
              <Text style={styles.emptyDesc}>
                Whenever staff receives goods or kitchen consumes ingredients, audit logs will appear here.
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.movementsList}>
                {movementsPagination.paginatedData.map((m) => {
                  const isPositive = (m.delta ?? 0) > 0;
                  const typeConfig = getMovementConfig(m.type);

                  return (
                    <View key={m.id} style={styles.movementCard}>
                      <View style={[styles.movementIconBox, { backgroundColor: typeConfig.bg }]}>
                        <Ionicons name={typeConfig.icon as any} size={20} color={typeConfig.color} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <View style={styles.movementHeader}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            {m.itemCode ? (
                              <View style={styles.skuBadge}>
                                <Text style={styles.skuBadgeText}>{m.itemCode}</Text>
                              </View>
                            ) : null}
                            <Text style={styles.movementItemName}>{m.itemName}</Text>
                          </View>
                          <Text
                            style={[
                              styles.movementDelta,
                              { color: isPositive ? BRAND.success : m.type === 'wastage' ? BRAND.danger : BRAND.info },
                            ]}
                          >
                            {isPositive ? `+${m.qty}` : `-${m.qty}`}
                          </Text>
                        </View>

                        <View style={styles.movementMetaRow}>
                          <View style={[styles.movementTypeBadge, { backgroundColor: typeConfig.bg }]}>
                            <Text style={[styles.movementTypeBadgeText, { color: typeConfig.color }]}>
                              {typeConfig.label}
                            </Text>
                          </View>
                          {m.invoiceNo ? (
                            <Text style={styles.movementInvoice}>Inv: #{m.invoiceNo}</Text>
                          ) : null}
                          {m.batchNumber ? (
                            <Text style={styles.movementInvoice}>Batch: #{m.batchNumber}</Text>
                          ) : null}
                          <Text style={styles.movementTime}>
                            {formatDay(m.at)} • {formatTime(m.at)}
                          </Text>
                        </View>

                        {m.note ? (
                          <Text style={styles.movementNote}>
                            <Ionicons name="document-text-outline" size={13} color={BRAND.muted} /> {`"${m.note}"`}
                          </Text>
                        ) : null}

                        {m.by ? (
                          <Text style={styles.movementStaff}>
                            Recorded by: <Text style={{ fontWeight: '700', color: BRAND.ink }}>{m.by}</Text>
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </View>
              <PaginationControl
                currentPage={movementsPagination.currentPage}
                totalPages={movementsPagination.totalPages}
                pageSize={movementsPagination.pageSize}
                totalItems={movementsPagination.totalItems}
                pageSizeOptions={[15, 30, 50, 100]}
                onPageChange={movementsPagination.goToPage}
                onPageSizeChange={movementsPagination.setPageSize}
                itemName="movement logs"
              />
            </>
          )}
        </View>
      )}

      {/* ========================================================================= */}
      {/* TAB 6: READY DISHES MENU STOCK */}
      {/* ========================================================================= */}
      {activeTab === 'dishes' && (
        <View>
          <View style={styles.infoBanner}>
            <Ionicons name="information-circle" size={20} color={BRAND.burgundy} style={{ marginRight: 8 }} />
            <Text style={styles.infoBannerText}>
              Keep track of prepared food & limited daily specials. Set ready portions so POS auto-warns when items run low.
            </Text>
          </View>

          <View style={styles.tableWrapper}>
            <ScrollView
              horizontal={!isMobile}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ minWidth: isMobile ? undefined : 1000, width: '100%' }}
            >
              <View style={{ width: '100%' }}>
                {!isMobile && (
                  <View style={styles.stockTableHeader}>
                    <View style={[styles.thCol, { flex: 2.8, minWidth: 200 }]}>
                      <Text style={styles.thColText}>DISH & CATEGORY</Text>
                    </View>
                    <View style={[styles.thCol, { flex: 2.0, minWidth: 160 }]}>
                      <Text style={styles.thColText}>MENU PRICE & MARGIN</Text>
                    </View>
                    <View style={[styles.thCol, { flex: 2.2, minWidth: 180 }]}>
                      <Text style={styles.thColText}>READY PORTIONS AVAILABLE</Text>
                    </View>
                    <View style={[styles.thCol, { flex: 2.0, minWidth: 170, alignItems: 'flex-end', paddingRight: 6 }]}>
                      <Text style={styles.thColText}>QUICK STOCK STEPPER</Text>
                    </View>
                  </View>
                )}

                <View style={{ gap: 6 }}>
                  {trackedDishes.map((dish) => {
                    const isTracked = !!dish.trackStock;
                    const stockQty = dish.stockQty || 0;
                    const cost = dish.costPrice || 0;
                    const margin = dish.price > 0 && cost > 0 ? Math.round(((dish.price - cost) / dish.price) * 100) : null;

                    return (
                      <View
                        key={dish.id}
                        style={[
                          styles.stockTableRow,
                          {
                            borderLeftColor: !isTracked ? '#94A3B8' : stockQty <= 0 ? BRAND.danger : stockQty <= 5 ? BRAND.warn : BRAND.success,
                          },
                          isMobile && styles.stockTableRowMobile
                        ]}
                        {...(Platform.OS === 'web' ? ({ className: 'interactive-table-row' } as any) : {})}
                      >
                        {/* 1. Dish Name & Category */}
                        <View style={[styles.rowCol, { flex: 2.8, minWidth: 200, gap: 2 }]}>
                          <Text style={styles.stockRowTitle} numberOfLines={1}>{dish.name}</Text>
                          <Text style={styles.stockRowCategory}>{dish.category}</Text>
                        </View>

                        {/* 2. Menu Price & Margin */}
                        <View style={[styles.rowCol, { flex: 2.0, minWidth: 160, gap: 2 }]}>
                          <Text style={styles.stockRowValuation}>{money(dish.price)}</Text>
                          {margin !== null ? (
                            <Text style={styles.dishMargin}>{margin}% Margin</Text>
                          ) : null}
                        </View>

                        {/* 3. Ready Portions */}
                        <View style={[styles.rowCol, { flex: 2.2, minWidth: 180, gap: 2 }]}>
                          <Text
                            style={[
                              styles.stockRowQuantity,
                              stockQty <= 0 && isTracked && { color: BRAND.danger },
                              stockQty > 0 && stockQty <= 5 && isTracked && { color: BRAND.warn },
                            ]}
                          >
                            {isTracked ? `${stockQty} Portions Left` : 'Unlimited / Untracked'}
                          </Text>
                        </View>

                        {/* 4. Quick Stepper */}
                        <View style={[styles.rowCol, { flex: 2.0, minWidth: 170, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' }]}>
                          {canEditInventory && (
                            <View style={styles.stepperRow}>
                              <TouchableOpacity
                                style={styles.stepperBtn}
                                onPress={() => handleAdjustDishStock(dish, -1)}
                                {...(Platform.OS === 'web' ? ({ title: 'Deduct 1 Portion' } as any) : {})}
                              >
                                <Ionicons name="remove" size={16} color={BRAND.ink} />
                              </TouchableOpacity>

                              <TouchableOpacity
                                style={[styles.stepperBtn, { backgroundColor: BRAND.burgundy }]}
                                onPress={() => handleAdjustDishStock(dish, 1)}
                                {...(Platform.OS === 'web' ? ({ title: 'Add 1 Portion' } as any) : {})}
                              >
                                <Ionicons name="add" size={16} color="#FFF" />
                              </TouchableOpacity>

                              <TouchableOpacity
                                style={[styles.stepperBtn, { backgroundColor: BRAND.goldSoft }]}
                                onPress={() => handleAdjustDishStock(dish, 5)}
                                {...(Platform.OS === 'web' ? ({ title: 'Add 5 Portions' } as any) : {})}
                              >
                                <Text style={{ fontWeight: '800', color: BRAND.burgundy, fontSize: 12 }}>+5</Text>
                              </TouchableOpacity>
                            </View>
                          )}
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>
            </ScrollView>
          </View>
        </View>
      )}

      {/* ========================================================================= */}
      {/* MODAL 1: ADD NEW RAW MATERIAL (SKU) / MULTI-ITEM BATCH */}
      {/* ========================================================================= */}
      <Modal visible={showAddModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: addModalMode === 'batch' ? 780 : 640 }, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>
                  {addModalMode === 'batch' ? 'Add Inventory Stock (Multi-Item Batch)' : 'Add Raw Material / Single SKU'}
                </Text>
                <Text style={styles.modalSubtitle}>
                  {addModalMode === 'batch'
                    ? 'کیٹیگری منتخب کریں اور سامان کی تعداد (Qty) اور قیمت (Price) درج کریں'
                    : 'Create new tracked ingredient with SKU and storage zone'}
                </Text>
              </View>
              <TouchableOpacity onPress={handleCloseAddModal}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            {returnToReceiveTarget && (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  backgroundColor: '#ECFDF5',
                  borderWidth: 1,
                  borderColor: '#6EE7B7',
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  marginBottom: 10,
                }}
              >
                <Ionicons name="return-down-back-outline" size={16} color="#047857" />
                <Text style={{ flex: 1, fontSize: 11.5, fontWeight: '700', color: '#065F46' }}>
                  Adding New SKU for Receive Goods (GRN): Save will automatically select this item in your GRN. Keep Initial Stock 0 so received quantity is not counted twice.
                </Text>
              </View>
            )}

            {/* Mode Switcher Toggle */}
            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12, backgroundColor: '#F1F5F9', padding: 4, borderRadius: 8 }}>
              <TouchableOpacity
                style={[
                  { flex: 1, paddingVertical: 7, borderRadius: 6, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 },
                  addModalMode === 'batch' && { backgroundColor: BRAND.burgundy },
                ]}
                onPress={() => setAddModalMode('batch')}
                activeOpacity={0.8}
              >
                <Ionicons name="layers" size={15} color={addModalMode === 'batch' ? '#FFFFFF' : '#475569'} />
                <Text style={{ fontSize: 12, fontWeight: '800', color: addModalMode === 'batch' ? '#FFFFFF' : '#475569' }}>
                  Multi-Item Category Batch (ملٹی آئٹمز)
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  { flex: 1, paddingVertical: 7, borderRadius: 6, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 },
                  addModalMode === 'single' && { backgroundColor: BRAND.burgundy },
                ]}
                onPress={() => setAddModalMode('single')}
                activeOpacity={0.8}
              >
                <Ionicons name="cube-outline" size={15} color={addModalMode === 'single' ? '#FFFFFF' : '#475569'} />
                <Text style={{ fontSize: 12, fontWeight: '800', color: addModalMode === 'single' ? '#FFFFFF' : '#475569' }}>
                  Single SKU Item (واحد آئٹم)
                </Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 520 }} showsVerticalScrollIndicator={false}>
              {addModalMode === 'batch' ? (
                /* ==================== MULTI-ITEM BATCH MODE ==================== */
                <View>
                  {/* Category Selector Card */}
                  <View style={{ backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, padding: 10, marginBottom: 12 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: BRAND.burgundy }}>
                        📁 Inventory Category (خام مال کیٹیگری):
                      </Text>
                      {categoryInventoryCatalog.length > 0 && (
                        <TouchableOpacity
                          onPress={() => addAllCategoryItemsToBatch(batchCategory)}
                          style={{
                            backgroundColor: BRAND.burgundy,
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                          }}
                          activeOpacity={0.8}
                        >
                          <Ionicons name="duplicate-outline" size={13} color="#FFFFFF" />
                          <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }}>
                            + Add All ({categoryInventoryCatalog.length}) Items
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>

                    <RoyalDropdown
                      label="Category"
                      options={allCategories}
                      value={batchCategory}
                      onSelect={(val) => {
                        setBatchCategory(val);
                        // Auto-sync items if batch currently empty or category changed
                        const catalog = getCatalogForCategory(val);
                        if (catalog.length > 0) {
                          setBatchItems(
                            catalog.map((c, i) => ({
                              id: `batch-${Date.now()}-${i + 1}`,
                              name: c.name,
                              category: val,
                              unit: c.unit || 'kg',
                              stock: '10',
                              cost: String(c.defaultCost),
                              threshold: '5',
                            }))
                          );
                        }
                      }}
                      icon="pricetag-outline"
                      searchable
                      style={{ marginBottom: 8, zIndex: 40 }}
                    />

                    {/* Category Preset Chips */}
                    {categoryInventoryCatalog.length > 0 && (
                      <View style={{ marginTop: 4 }}>
                        <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#64748B', marginBottom: 4 }}>
                          👇 کلک کر کے شامل کریں (Click to add {batchCategory} items):
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                          {categoryInventoryCatalog.map((preset) => {
                            const isAdded = batchItems.some(
                              (it) => it.name.trim().toLowerCase() === preset.name.trim().toLowerCase()
                            );
                            return (
                              <TouchableOpacity
                                key={preset.name}
                                onPress={() => toggleOrAddItemToBatch(preset.name, preset.defaultCost, preset.unit)}
                                style={[
                                  {
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: 6,
                                    backgroundColor: '#FFFFFF',
                                    borderWidth: 1,
                                    borderColor: '#CBD5E1',
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                  },
                                  isAdded && {
                                    backgroundColor: '#DCFCE7',
                                    borderColor: '#16A34A',
                                  },
                                ]}
                                activeOpacity={0.75}
                              >
                                <Ionicons
                                  name={isAdded ? 'checkmark-circle' : 'add-circle-outline'}
                                  size={13}
                                  color={isAdded ? '#15803D' : BRAND.burgundy}
                                />
                                <Text
                                  style={[
                                    { fontSize: 11, fontWeight: '600', color: '#334155' },
                                    isAdded && { color: '#166534', fontWeight: '800' },
                                  ]}
                                >
                                  {preset.name}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      </View>
                    )}
                  </View>

                  {/* Active Items Table with Qty & Unit Price */}
                  <View style={{ marginBottom: 12 }}>
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: BRAND.ink, marginBottom: 8 }}>
                      Items to Add ({batchItems.filter((i) => i.name.trim()).length}) — Enter Quantity & Purchase Price:
                    </Text>

                    {batchItems.map((item, idx) => {
                      const q = parseFloat(item.stock) || 0;
                      const c = parseFloat(item.cost) || 0;
                      const rowTotal = q * c;

                      return (
                        <View
                          key={item.id}
                          style={{
                            backgroundColor: '#F8FAFC',
                            borderWidth: 1,
                            borderColor: '#E2E8F0',
                            borderRadius: 8,
                            padding: 10,
                            marginBottom: 8,
                          }}
                        >
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <View style={{ backgroundColor: '#E2E8F0', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#475569' }}>#{idx + 1}</Text>
                              </View>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: BRAND.burgundy, backgroundColor: BRAND.burgundySoft, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                {item.category || batchCategory}
                              </Text>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <Text style={{ fontSize: 12, fontWeight: '800', color: BRAND.success }}>
                                Subtotal: {money(rowTotal)}
                              </Text>
                              {batchItems.length > 1 && (
                                <TouchableOpacity
                                  onPress={() => setBatchItems(batchItems.filter((it) => it.id !== item.id))}
                                  style={{ padding: 2 }}
                                >
                                  <Ionicons name="trash-outline" size={15} color={BRAND.danger} />
                                </TouchableOpacity>
                              )}
                            </View>
                          </View>

                          {/* Item Name */}
                          <View style={{ marginBottom: 6 }}>
                            <Text style={styles.inputLabel}>Item Name (English) *</Text>
                            <TextInput
                              style={[styles.input, { marginBottom: 0, paddingVertical: 6, fontSize: 12.5 }]}
                              placeholder="e.g. Boneless Chicken, Rice, Oil"
                              value={item.name}
                              onChangeText={(val) => {
                                setBatchItems(batchItems.map((it) => (it.id === item.id ? { ...it, name: val } : it)));
                              }}
                            />
                          </View>

                          {/* Qty, Unit & Unit Price Row */}
                          <View style={{ flexDirection: 'row', gap: 8 }}>
                            <View style={{ flex: 1.2 }}>
                              <Text style={styles.inputLabel}>Quantity (اسٹاک تعداد) *</Text>
                              <TextInput
                                style={[styles.input, { marginBottom: 0, paddingVertical: 6, fontSize: 12.5 }]}
                                placeholder="10"
                                keyboardType="numeric"
                                value={item.stock}
                                onChangeText={(val) => {
                                  setBatchItems(batchItems.map((it) => (it.id === item.id ? { ...it, stock: val } : it)));
                                }}
                              />
                            </View>

                            <View style={{ flex: 1 }}>
                              <Text style={styles.inputLabel}>Unit</Text>
                              <TextInput
                                style={[styles.input, { marginBottom: 0, paddingVertical: 6, fontSize: 12.5 }]}
                                placeholder="kg"
                                value={item.unit}
                                onChangeText={(val) => {
                                  setBatchItems(batchItems.map((it) => (it.id === item.id ? { ...it, unit: val } : it)));
                                }}
                              />
                            </View>

                            <View style={{ flex: 1.5 }}>
                              <Text style={styles.inputLabel}>Price (قیمت - PKR) *</Text>
                              <TextInput
                                style={[styles.input, { marginBottom: 0, paddingVertical: 6, fontSize: 12.5 }]}
                                placeholder="e.g. 550"
                                keyboardType="numeric"
                                value={item.cost}
                                onChangeText={(val) => {
                                  setBatchItems(batchItems.map((it) => (it.id === item.id ? { ...it, cost: val } : it)));
                                }}
                              />
                            </View>
                          </View>
                        </View>
                      );
                    })}

                    <TouchableOpacity
                      onPress={() => {
                        setBatchItems([
                          ...batchItems,
                          {
                            id: `batch-${Date.now()}-${batchItems.length + 1}`,
                            name: '',
                            category: batchCategory,
                            unit: 'kg',
                            stock: '10',
                            cost: '',
                            threshold: '5',
                          },
                        ]);
                      }}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        paddingVertical: 8,
                        backgroundColor: BRAND.burgundySoft,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: 'rgba(82, 20, 28, 0.2)',
                        borderStyle: 'dashed',
                        marginTop: 4,
                      }}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="add-circle-outline" size={16} color={BRAND.burgundy} />
                      <Text style={{ color: BRAND.burgundy, fontSize: 12, fontWeight: '800' }}>
                        + Add Custom / Unlisted Ingredient
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {/* Summary & Common Batch Properties */}
                  <View style={{ backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#FDE68A', borderRadius: 8, padding: 10, marginBottom: 12 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#92400E' }}>
                        Total Items: {batchItems.filter((i) => i.name.trim()).length} ({batchTotalStock} Units)
                      </Text>
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#B45309' }}>
                        Total Value: {money(batchTotalValue)}
                      </Text>
                    </View>
                  </View>

                  {/* Beverage & Storage Destination Mode (Chillers vs Extras Store vs Juice Bar vs Standard) */}
                  <View style={{ backgroundColor: '#F8FAFC', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12 }}>
                    <Text style={[styles.inputLabel, { marginBottom: 6 }]}>
                      🍹 Storage Mode (Chillers vs Extras Store vs Juice Bar Separation)
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {[
                        { val: 'standard' as const, label: '🏭 Standard Store / Kitchen', color: '#334155', bg: '#F1F5F9' },
                        { val: 'chiller' as const, label: '❄️ Save in Floor Chillers', color: '#0284C7', bg: '#E0F2FE' },
                        { val: 'extras_store' as const, label: '📦 Extras / Main Store (Not Chiller)', color: '#7C3AED', bg: '#F5F3FF' },
                        { val: 'juice_bar' as const, label: '🍹 Juice Bar Station (Not Chiller)', color: '#059669', bg: '#ECFDF5' },
                      ].map((opt) => {
                        const active = formBeverageStorageMode === opt.val;
                        return (
                          <TouchableOpacity
                            key={opt.val}
                            onPress={() => {
                              setFormBeverageStorageMode(opt.val);
                              if (opt.val === 'chiller') setFormLocation('Beverage Cold Room');
                              else if (opt.val === 'extras_store') setFormLocation('Extras Store');
                              else if (opt.val === 'juice_bar') setFormLocation('Juice Bar Station');
                            }}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                              borderRadius: 8,
                              borderWidth: 1.5,
                              borderColor: active ? opt.color : '#CBD5E1',
                              backgroundColor: active ? opt.bg : '#FFFFFF',
                            }}
                          >
                            <Text style={{ fontSize: 11.5, fontWeight: active ? '800' : '600', color: active ? opt.color : '#475569' }}>
                              {opt.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>

                  <View style={styles.formRow2}>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <RoyalDropdown
                        label="Storage Location / Zone"
                        options={allStorageZoneNames}
                        value={formLocation}
                        onSelect={(val) => setFormLocation(val)}
                        icon="location-outline"
                        searchable
                        style={{ marginBottom: 12 }}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.inputLabel}>Preferred Vendor / Supplier</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="e.g. Al-Madina Fresh Poultry"
                        value={formSupplier}
                        onChangeText={setFormSupplier}
                      />
                    </View>
                  </View>
                </View>
              ) : (
                /* ==================== SINGLE ITEM MODE ==================== */
                <View>
                  <View style={styles.formRow2}>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                        <Text style={[styles.inputLabel, { marginBottom: 0 }]}>Item SKU Code</Text>
                        <View style={{ backgroundColor: '#DCFCE7', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                          <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#15803D' }}>AUTO-GENERATED</Text>
                        </View>
                      </View>
                      <TextInput
                        style={[styles.input, { backgroundColor: '#F1F5F9', color: '#334155', fontWeight: '800' }]}
                        value={formItemCode}
                        editable={false}
                        selectTextOnFocus={false}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.inputLabel}>Urdu Name (Optional)</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="e.g. چکن بون لیس"
                        value={formUrduName}
                        onChangeText={setFormUrduName}
                      />
                    </View>
                  </View>

                  <Text style={styles.inputLabel}>Item Name (English) *</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g., Boneless Chicken, Basmati Rice, Cooking Oil"
                    value={formName}
                    onChangeText={setFormName}
                  />

                  <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginBottom: 6 }}>
                    <View style={{ flex: 1 }}>
                      <RoyalDropdown
                        label="Category"
                        options={allCategories}
                        value={formCategory}
                        onSelect={(val) => {
                          setFormCategory(val);
                          setFormItemCode(generateNextSkuCode(val));
                        }}
                        icon="pricetag-outline"
                        searchable
                      />
                    </View>
                    <TouchableOpacity
                      style={{
                        backgroundColor: '#FEF3C7',
                        borderWidth: 1,
                        borderColor: '#D5A943',
                        borderRadius: 10,
                        paddingHorizontal: 12,
                        height: 44,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      onPress={() => setShowInlineCatCreator(!showInlineCatCreator)}
                    >
                      <Ionicons name="add-circle" size={16} color={BRAND.burgundy} style={{ marginRight: 4 }} />
                      <Text style={{ fontSize: 12, fontWeight: '800', color: BRAND.burgundy }}>+ New Category</Text>
                    </TouchableOpacity>
                  </View>

                  {/* Preset chips for this category */}
                  {(() => {
                    const catItems = getCatalogForCategory(formCategory);
                    if (catItems.length === 0) return null;
                    return (
                      <View style={{ marginBottom: 8 }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: BRAND.burgundy, marginBottom: 4 }}>
                          👇 {formCategory} کے عام اشیاء (Click to pick name):
                        </Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                          <View style={{ flexDirection: 'row', gap: 6, paddingVertical: 2 }}>
                            {catItems.map((c) => (
                              <TouchableOpacity
                                key={c.name}
                                style={{
                                  backgroundColor: formName === c.name ? '#FEF3C7' : '#F1F5F9',
                                  borderColor: formName === c.name ? '#F59E0B' : '#CBD5E1',
                                  borderWidth: 1,
                                  paddingHorizontal: 8,
                                  paddingVertical: 3,
                                  borderRadius: 6,
                                }}
                                onPress={() => {
                                  setFormName(c.name);
                                  if (c.defaultCost) setFormCost(String(c.defaultCost));
                                  if (c.unit) setFormUnit(c.unit);
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11,
                                    fontWeight: formName === c.name ? '800' : '600',
                                    color: formName === c.name ? '#92400E' : '#334155',
                                  }}
                                >
                                  {c.name}
                                </Text>
                              </TouchableOpacity>
                            ))}
                          </View>
                        </ScrollView>
                      </View>
                    );
                  })()}

                  {/* Multi-Item Assistant Banner */}
                  <View
                    style={{
                      backgroundColor: '#FEF3C7',
                      borderWidth: 1,
                      borderColor: '#FDE68A',
                      borderRadius: 8,
                      padding: 10,
                      marginBottom: 10,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: '#92400E' }}>
                        📦 Multiple items in {formCategory}?
                      </Text>
                      <Text style={{ fontSize: 10.5, color: '#78350F', marginTop: 1 }}>
                        اس کیٹیگری کے سب سامان کی تعداد (Qty) اور قیمت (Price) ایک ساتھ درج کریں
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={{
                        backgroundColor: '#B45309',
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 6,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                      }}
                      onPress={() => {
                        setBatchCategory(formCategory);
                        addAllCategoryItemsToBatch(formCategory);
                        setAddModalMode('batch');
                      }}
                      activeOpacity={0.85}
                    >
                      <Ionicons name="layers" size={13} color="#FFFFFF" />
                      <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }}>
                        + Add All Items
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {showInlineCatCreator && (
                    <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14, backgroundColor: '#FFFBEB', padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#FDE68A' }}>
                      <TextInput
                        style={[styles.input, { flex: 1, marginBottom: 0, backgroundColor: '#FFFFFF' }]}
                        placeholder="Type new category name (e.g. Spices, Frozen, Sauces)..."
                        value={inlineNewCatInput}
                        onChangeText={setInlineNewCatInput}
                      />
                      <TouchableOpacity
                        style={{ backgroundColor: BRAND.burgundy, paddingHorizontal: 14, borderRadius: 8, justifyContent: 'center', alignItems: 'center' }}
                        onPress={() => {
                          const clean = inlineNewCatInput.trim();
                          if (!clean) return;
                          addInventoryCategory(clean);
                          setFormCategory(clean);
                          setInlineNewCatInput('');
                          setShowInlineCatCreator(false);
                          broadcastImmediately();
                        }}
                      >
                        <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 12.5 }}>Add & Select</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {/* Beverage & Storage Destination Mode (Single Item) */}
                  <View style={{ backgroundColor: '#F8FAFC', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12 }}>
                    <Text style={[styles.inputLabel, { marginBottom: 6 }]}>
                      🍹 Beverage & Storage Handling (Chiller vs Extras Store vs Juice Bar)
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {[
                        { val: 'standard' as const, label: '🏭 Standard Store / Kitchen', color: '#334155', bg: '#F1F5F9' },
                        { val: 'chiller' as const, label: '❄️ Save in Floor Chillers', color: '#0284C7', bg: '#E0F2FE' },
                        { val: 'extras_store' as const, label: '📦 Extras Store (Not Chiller)', color: '#7C3AED', bg: '#F5F3FF' },
                        { val: 'juice_bar' as const, label: '🍹 Juice Bar (Not Chiller)', color: '#059669', bg: '#ECFDF5' },
                      ].map((opt) => {
                        const active = formBeverageStorageMode === opt.val;
                        return (
                          <TouchableOpacity
                            key={opt.val}
                            onPress={() => {
                              setFormBeverageStorageMode(opt.val);
                              if (opt.val === 'chiller') setFormLocation('Beverage Cold Room');
                              else if (opt.val === 'extras_store') setFormLocation('Extras Store');
                              else if (opt.val === 'juice_bar') setFormLocation('Juice Bar Station');
                            }}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                              borderRadius: 8,
                              borderWidth: 1.5,
                              borderColor: active ? opt.color : '#CBD5E1',
                              backgroundColor: active ? opt.bg : '#FFFFFF',
                            }}
                          >
                            <Text style={{ fontSize: 11.5, fontWeight: active ? '800' : '600', color: active ? opt.color : '#475569' }}>
                              {opt.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginBottom: 12 }}>
                    <View style={{ flex: 1 }}>
                      <RoyalDropdown
                        label="Storage Location / Zone"
                        options={allStorageZoneNames}
                        value={formLocation}
                        onSelect={(val) => setFormLocation(val)}
                        icon="location-outline"
                        searchable
                      />
                    </View>
                    <TouchableOpacity
                      style={{
                        backgroundColor: '#ECFDF5',
                        borderWidth: 1,
                        borderColor: '#6EE7B7',
                        borderRadius: 10,
                        paddingHorizontal: 12,
                        height: 44,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      onPress={() => setShowInlineZoneCreator(!showInlineZoneCreator)}
                    >
                      <Ionicons name="add-circle" size={16} color="#047857" style={{ marginRight: 4 }} />
                      <Text style={{ fontSize: 12, fontWeight: '800', color: '#065F46' }}>+ New Zone</Text>
                    </TouchableOpacity>
                  </View>

                  {showInlineZoneCreator && (
                    <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14, backgroundColor: '#ECFDF5', padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#A7F3D0' }}>
                      <TextInput
                        style={[styles.input, { flex: 1, marginBottom: 0, backgroundColor: '#FFFFFF' }]}
                        placeholder="New Storage Zone (e.g. Extras Store 2, Basement Store)..."
                        value={inlineNewZoneInput}
                        onChangeText={setInlineNewZoneInput}
                      />
                      <TouchableOpacity
                        style={{ backgroundColor: '#059669', paddingHorizontal: 14, borderRadius: 8, justifyContent: 'center', alignItems: 'center' }}
                        onPress={() => {
                          const clean = inlineNewZoneInput.trim();
                          if (!clean) return;
                          addStorageZone({ name: clean, type: 'custom', isActive: true });
                          setFormLocation(clean);
                          setInlineNewZoneInput('');
                          setShowInlineZoneCreator(false);
                          broadcastImmediately();
                        }}
                      >
                        <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 12.5 }}>Add Zone</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  <RoyalDropdown
                    label="Measurement Unit"
                    options={UNITS}
                    value={formUnit}
                    onSelect={(val) => setFormUnit(val)}
                    icon="scale-outline"
                    searchable
                    style={{ marginBottom: 12 }}
                  />

                  <View style={styles.formRow2}>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.inputLabel}>Initial Stock ({formUnit})</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="e.g. 25"
                        keyboardType="numeric"
                        value={formStock}
                        onChangeText={setFormStock}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.inputLabel}>Low Stock Alert ({formUnit}) *</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="e.g. 10"
                        keyboardType="numeric"
                        value={formThreshold}
                        onChangeText={setFormThreshold}
                      />
                    </View>
                  </View>

                  <View style={styles.formRow2}>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.inputLabel}>Unit Cost (Rs. per {formUnit})</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="e.g. 780"
                        keyboardType="numeric"
                        value={formCost}
                        onChangeText={setFormCost}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.inputLabel}>Shelf Life (Days from Receipt)</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="e.g. 30"
                        keyboardType="numeric"
                        value={formExpiryDays}
                        onChangeText={setFormExpiryDays}
                      />
                    </View>
                  </View>

                  <View style={styles.formRow2}>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.inputLabel}>Preferred Vendor / Supplier</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="e.g. Al-Madina Fresh Poultry"
                        value={formSupplier}
                        onChangeText={setFormSupplier}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.inputLabel}>Supplier WhatsApp Phone</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="e.g. 03001234567"
                        keyboardType="phone-pad"
                        value={formSupplierPhone}
                        onChangeText={setFormSupplierPhone}
                      />
                    </View>
                  </View>
                </View>
              )}
            </ScrollView>

            <View style={styles.modalFooter}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TouchableOpacity style={styles.modalCancelBtn} onPress={handleCloseAddModal}>
                  <Text style={styles.modalCancelBtnText}>
                    {returnToReceiveTarget
                      ? '← Back to Receive (GRN)'
                      : savedAddDraftCount > 0
                      ? 'Close (Keep Draft)'
                      : 'Close'}
                  </Text>
                </TouchableOpacity>
                {!returnToReceiveTarget && savedAddDraftCount > 0 && (
                  <TouchableOpacity
                    style={[styles.modalCancelBtn, { backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA' }]}
                    onPress={handleDiscardAddDraft}
                  >
                    <Text style={[styles.modalCancelBtnText, { color: '#DC2626' }]}>Clear Draft</Text>
                  </TouchableOpacity>
                )}
              </View>
              <TouchableOpacity style={styles.modalSaveBtn} onPress={handleSaveAdd}>
                <Ionicons name="checkmark-circle" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalSaveBtnText}>
                  {returnToReceiveTarget
                    ? addModalMode === 'batch'
                      ? `Save ${batchItems.filter((i) => i.name.trim()).length} & Return to GRN`
                      : 'Save SKU & Select in GRN'
                    : addModalMode === 'batch'
                    ? `Save ${batchItems.filter((i) => i.name.trim()).length} Inventory Items`
                    : 'Save SKU Item'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL 2: MULTI-ITEM GOODS RECEIVING & INVOICING MODAL */}
      {/* ========================================================================= */}
      <Modal visible={showReceiveModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 820, width: '96%' }, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Text style={styles.modalTitle}>Receive Goods & Supplier Invoice (Multi-Item GRN)</Text>
                  <View style={{ backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#6EE7B7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 }}>
                    <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#047857' }}>Auto-Save Protected</Text>
                  </View>
                </View>
                <Text style={styles.modalSubtitle}>
                  Receive multiple items from 1 supplier, pick receiving staff from directory, set per-item unit & expiry, and auto-update stocks
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowReceiveModal(false)}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 540 }} showsVerticalScrollIndicator={false}>
              {/* SECTION 1: SUPPLIER, STAFF & INVOICE DETAILS */}
              <View style={{ backgroundColor: '#F8FAFC', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 14 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: BRAND.burgundy, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 10 }}>
                  1. Supplier, Staff & Invoice Information
                </Text>

                <View style={styles.formRow2}>
                  <View style={{ flex: 1.2, minWidth: 210 }}>
                    {!recCustomSupplier && suppliers.length > 0 ? (
                      <View>
                        <RoyalDropdown
                          label="Supplier / Vendor *"
                          placeholder="Search & select supplier..."
                          options={supplierDropdownOptions}
                          value={recSupplier}
                          onSelect={(val) => setRecSupplier(val)}
                          icon="business-outline"
                          searchable
                          searchPlaceholder="Search supplier by name..."
                        />
                        <TouchableOpacity onPress={() => setRecCustomSupplier(true)} style={{ marginTop: 4 }}>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: BRAND.burgundy }}>+ Type custom / walk-in vendor instead</Text>
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <View>
                        <Text style={styles.inputLabel}>Supplier / Vendor Name *</Text>
                        <TextInput
                          style={[styles.input, { marginBottom: 4 }]}
                          placeholder="e.g. Al-Madina Fresh Poultry"
                          value={recSupplier}
                          onChangeText={setRecSupplier}
                        />
                        {suppliers.length > 0 && (
                          <TouchableOpacity onPress={() => setRecCustomSupplier(false)}>
                            <Text style={{ fontSize: 11, fontWeight: '700', color: BRAND.burgundy }}>← Pick from registered suppliers list</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    )}
                  </View>

                  <View style={{ flex: 1.2, minWidth: 210 }}>
                    {staffList.length > 0 ? (
                      <RoyalDropdown
                        label="Received By Staff *"
                        placeholder="Search & select staff member..."
                        options={staffDropdownOptions}
                        value={recReceivedBy}
                        onSelect={(val) => setRecReceivedBy(val)}
                        icon="person-outline"
                        searchable
                        searchPlaceholder="Search staff by name or role..."
                      />
                    ) : (
                      <View>
                        <Text style={styles.inputLabel}>Received By Staff *</Text>
                        <TextInput
                          style={styles.input}
                          placeholder="e.g. Storekeeper / Chef"
                          value={recReceivedBy}
                          onChangeText={setRecReceivedBy}
                        />
                      </View>
                    )}
                  </View>
                </View>

                <View style={[styles.formRow2, { marginTop: 10 }]}>
                  <View style={{ flex: 1, minWidth: 160 }}>
                    <Text style={styles.inputLabel}>Supplier Invoice No. *</Text>
                    <TextInput
                      style={[styles.input, { marginBottom: 0 }]}
                      placeholder="e.g. INV-8821"
                      value={recInvoiceNo}
                      onChangeText={setRecInvoiceNo}
                    />
                  </View>
                  <View style={{ flex: 1.5, minWidth: 200 }}>
                    <Text style={styles.inputLabel}>Delivery Remarks / Inspection Note</Text>
                    <TextInput
                      style={[styles.input, { marginBottom: 0 }]}
                      placeholder="e.g. Chilled van verified, quality approved"
                      value={recNotes}
                      onChangeText={setRecNotes}
                    />
                  </View>
                </View>
              </View>

              {/* SECTION 2: MULTIPLE ITEMS LIST */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                <View style={{ flex: 1, minWidth: 200 }}>
                  <Text style={{ fontSize: 13, fontWeight: '800', color: BRAND.burgundy, textTransform: 'uppercase', letterSpacing: 0.4 }}>
                    2. Received Items ({recLines.length} Item{recLines.length > 1 ? 's' : ''})
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                    Add all items delivered on this invoice with individual qty, unit, cost & expiry
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {canAddInventory && (
                    <TouchableOpacity
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        backgroundColor: BRAND.burgundy,
                        borderWidth: 1,
                        borderColor: BRAND.burgundy,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 8,
                      }}
                      onPress={() => handleOpenAddFromReceive()}
                      activeOpacity={0.82}
                    >
                      <Ionicons name="add-circle-outline" size={16} color="#FFFFFF" style={{ marginRight: 5 }} />
                      <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#FFFFFF' }}>+ Add SKU</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      backgroundColor: '#FEF3C7',
                      borderWidth: 1,
                      borderColor: '#D5A943',
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 8,
                    }}
                    onPress={handleAddReceiveLine}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="add-circle" size={16} color={BRAND.burgundy} style={{ marginRight: 5 }} />
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: BRAND.burgundy }}>+ Add Another Item</Text>
                  </TouchableOpacity>
                </View>
              </View>

              <View style={{ gap: 10, marginBottom: 12 }}>
                {recLines.map((line, index) => {
                  const lineTotal = (parseFloat(line.qty) || 0) * (parseFloat(line.unitCost) || 0);
                  return (
                    <View
                      key={line.rowId}
                      style={{
                        backgroundColor: '#FFFFFF',
                        borderRadius: 12,
                        borderWidth: 1.5,
                        borderColor: '#E2E8F0',
                        padding: 12,
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <View style={{ backgroundColor: BRAND.burgundy, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                            <Text style={{ color: '#FFF', fontSize: 11, fontWeight: '800' }}>Item #{index + 1}</Text>
                          </View>
                          {lineTotal > 0 && (
                            <View style={{ backgroundColor: '#DCFCE7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                              <Text style={{ color: '#15803D', fontSize: 11.5, fontWeight: '800' }}>Subtotal: {money(lineTotal)}</Text>
                            </View>
                          )}
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          {canAddInventory && (
                            <TouchableOpacity
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                backgroundColor: '#FDF2F8',
                                borderWidth: 1,
                                borderColor: '#FBCFE8',
                                paddingHorizontal: 8,
                                paddingVertical: 4,
                                borderRadius: 6,
                              }}
                              onPress={() => handleOpenAddFromReceive(line.rowId)}
                              activeOpacity={0.8}
                            >
                              <Ionicons name="cube-outline" size={13} color={BRAND.burgundy} />
                              <Text style={{ fontSize: 11, fontWeight: '800', color: BRAND.burgundy }}>+ New SKU</Text>
                            </TouchableOpacity>
                          )}
                          {recLines.length > 1 && (
                            <TouchableOpacity
                              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEE2E2', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}
                              onPress={() => handleRemoveReceiveLine(line.rowId)}
                            >
                              <Ionicons name="trash-outline" size={13} color="#DC2626" />
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#DC2626' }}>Remove</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      </View>

                      {/* Item Picker */}
                      <RoyalDropdown
                        label="Select Inventory Item / Material *"
                        placeholder="Search & choose item..."
                        options={inventoryDropdownOptions}
                        value={line.itemId}
                        onSelect={(val) => handleUpdateReceiveLine(line.rowId, { itemId: val })}
                        searchable
                        searchPlaceholder="Search inventory item by name..."
                        icon="cube-outline"
                        style={{ marginBottom: 10 }}
                      />

                      {/* Qty, Unit, Cost, Expiry */}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                        <View style={{ flex: 1, minWidth: 105 }}>
                          <Text style={styles.inputLabel}>Quantity *</Text>
                          <TextInput
                            style={[styles.input, { marginBottom: 0, fontWeight: '800', fontSize: 15 }]}
                            placeholder="e.g. 25"
                            keyboardType="numeric"
                            value={line.qty}
                            onChangeText={(t) => handleUpdateReceiveLine(line.rowId, { qty: t })}
                          />
                        </View>
                        <View style={{ flex: 1.1, minWidth: 120 }}>
                          <RoyalDropdown
                            label="Unit *"
                            options={UNITS}
                            value={line.unit}
                            onSelect={(val) => handleUpdateReceiveLine(line.rowId, { unit: val })}
                            icon="scale-outline"
                            searchable
                          />
                        </View>
                        <View style={{ flex: 1.1, minWidth: 115 }}>
                          <Text style={styles.inputLabel}>Unit Cost (PKR)</Text>
                          <TextInput
                            style={[styles.input, { marginBottom: 0, fontWeight: '700' }]}
                            placeholder="e.g. 780"
                            keyboardType="numeric"
                            value={line.unitCost}
                            onChangeText={(t) => handleUpdateReceiveLine(line.rowId, { unitCost: t })}
                          />
                        </View>
                        <View style={{ flex: 1, minWidth: 105 }}>
                          <Text style={styles.inputLabel}>Expiry (Days)</Text>
                          <TextInput
                            style={[styles.input, { marginBottom: 0 }]}
                            placeholder="e.g. 30"
                            keyboardType="numeric"
                            value={line.expiryDays}
                            onChangeText={(t) => handleUpdateReceiveLine(line.rowId, { expiryDays: t })}
                          />
                        </View>
                      </View>

                      {/* Storage Zone & Batch */}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flex: 1.3, minWidth: 160 }}>
                          <RoyalDropdown
                            label="Storage Zone"
                            options={allStorageZoneNames}
                            value={line.location}
                            onSelect={(val) => handleUpdateReceiveLine(line.rowId, { location: val })}
                            icon="location-outline"
                            searchable
                          />
                        </View>
                        <View style={{ flex: 1, minWidth: 140 }}>
                          <Text style={styles.inputLabel}>Batch / Lot #</Text>
                          <TextInput
                            style={[styles.input, { marginBottom: 0 }]}
                            placeholder="e.g. B-2026-101"
                            value={line.batchNumber}
                            onChangeText={(t) => handleUpdateReceiveLine(line.rowId, { batchNumber: t })}
                          />
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>

              {/* Bottom Add Another Item Quick Bar */}
              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingVertical: 10,
                  borderRadius: 10,
                  borderWidth: 1.5,
                  borderStyle: 'dashed',
                  borderColor: '#D5A943',
                  backgroundColor: '#FFFBEB',
                  marginBottom: 12,
                }}
                onPress={handleAddReceiveLine}
              >
                <Ionicons name="add-circle-outline" size={18} color={BRAND.burgundy} style={{ marginRight: 6 }} />
                <Text style={{ fontSize: 13, fontWeight: '800', color: BRAND.burgundy }}>+ Add Another Item from Same Supplier</Text>
              </TouchableOpacity>

              {/* Supplier Khata (Ledger) Auto-Post Bar */}
              {(() => {
                const matchedSup = suppliers.find(
                  (s) => s && s.name.trim().toLowerCase() === recSupplier.trim().toLowerCase()
                );
                if (!matchedSup) return null;
                return (
                  <View
                    style={{
                      backgroundColor: recPostToKhata ? '#ECFDF5' : '#F8FAFC',
                      borderWidth: 1,
                      borderColor: recPostToKhata ? '#6EE7B7' : '#CBD5E1',
                      borderRadius: 10,
                      padding: 10,
                      marginBottom: 10,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <TouchableOpacity
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 220 }}
                        onPress={() => setRecPostToKhata(!recPostToKhata)}
                        activeOpacity={0.8}
                      >
                        <Ionicons
                          name={recPostToKhata ? 'checkbox' : 'square-outline'}
                          size={20}
                          color={recPostToKhata ? '#047857' : '#64748B'}
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 12, fontWeight: '800', color: recPostToKhata ? '#065F46' : '#334155' }}>
                            Auto-Post Bill to Supplier Khata ({matchedSup.name})
                          </Text>
                          <Text style={{ fontSize: 10.5, color: '#64748B' }}>
                            Adds this invoice directly to Supplier Ledger (no stock double-count)
                          </Text>
                        </View>
                      </TouchableOpacity>

                      {recPostToKhata && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#065F46' }}>Cash Paid Now (Rs.):</Text>
                          <TextInput
                            style={{
                              width: 100,
                              backgroundColor: '#FFFFFF',
                              borderWidth: 1,
                              borderColor: '#6EE7B7',
                              borderRadius: 6,
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              fontSize: 12.5,
                              fontWeight: '800',
                              color: '#0F172A',
                              textAlign: 'right',
                            }}
                            keyboardType="numeric"
                            placeholder="0 (Credit)"
                            value={recAmountPaidNow}
                            onChangeText={setRecAmountPaidNow}
                          />
                        </View>
                      )}
                    </View>
                  </View>
                );
              })()}

              {/* Grand Total Summary Banner */}
              <View style={[styles.impactBox, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 14 }]}>
                <View>
                  <Text style={styles.impactLabel}>Invoice Summary ({receiveDraftSummary.validCount} ready items)</Text>
                  <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                    All selected items will be added directly to live Inventory Stock
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }}>Grand Total</Text>
                  <Text style={[styles.impactValue, { fontSize: 20 }]}>{money(receiveDraftSummary.grandTotal)}</Text>
                </View>
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowReceiveModal(false)}>
                  <Text style={styles.modalCancelBtnText}>
                    {savedReceiveDraftCount > 0 ? 'Close (Keep Draft)' : 'Close'}
                  </Text>
                </TouchableOpacity>
                {savedReceiveDraftCount > 0 && (
                  <TouchableOpacity
                    style={[styles.modalCancelBtn, { backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA' }]}
                    onPress={handleDiscardReceiveDraft}
                  >
                    <Text style={[styles.modalCancelBtnText, { color: '#DC2626' }]}>Discard Draft</Text>
                  </TouchableOpacity>
                )}
              </View>
              <TouchableOpacity
                style={[styles.modalSaveBtn, { backgroundColor: BRAND.success, paddingHorizontal: 18 }]}
                onPress={handleSaveReceive}
              >
                <Ionicons name="checkmark-done-circle" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalSaveBtnText}>
                  Confirm & Update {recLines.length} Stock{recLines.length > 1 ? 's' : ''}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL: REFILL FLOOR CHILLER (PRODUCT-WISE REFILL) */}
      {/* ========================================================================= */}
      <Modal visible={showHandoverModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>⚡ Refill Floor Chiller (چلرز پروڈکٹ ری فل)</Text>
                <Text style={styles.modalSubtitle}>
                  Main Store ya Cold Room se floor chiller mein cold drinks refill karein
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowHandoverModal(false)}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 500 }} showsVerticalScrollIndicator={false}>
              {/* Destination Floor Chiller */}
              <Text style={styles.inputLabel}>Destination Floor Chiller (منزل کا چلر) *</Text>
              <RoyalDropdown
                options={allChillerFloors.map((fl) => ({
                  label: `❄️ ${fl} Chiller`,
                  value: fl,
                }))}
                value={handoverFloor}
                onSelect={(val) => setHandoverFloor(val)}
                icon="snow-outline"
                style={{ marginBottom: 12 }}
              />

              {/* Beverage Item Selection */}
              <Text style={styles.inputLabel}>Select Beverage / Drink (مشروب منتخب کریں) *</Text>
              <RoyalDropdown
                options={beverageInventory.map((i) => ({
                  label: `${i.name} (Store Balance: ${i.stock} ${i.unit})`,
                  value: i.id,
                }))}
                value={handoverItemId}
                onSelect={(val) => setHandoverItemId(val)}
                icon="wine-outline"
                searchable
                style={{ marginBottom: 12 }}
              />

              {/* Quantity */}
              <View style={styles.formRow2}>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={styles.inputLabel}>Refill Quantity (تعداد) *</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. 24"
                    keyboardType="numeric"
                    value={handoverQty}
                    onChangeText={setHandoverQty}
                  />
                </View>
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={styles.inputLabel}>From Storage Source (گودام کا مقام)</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Beverage Cold Room"
                    value={handoverFromLoc}
                    onChangeText={setHandoverFromLoc}
                  />
                </View>
              </View>

              {/* Refilled By & Recipient */}
              <View style={styles.formRow2}>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={styles.inputLabel}>Refilled By (عملہ / مینیجر)</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Inventory Manager"
                    value={handoverGivenBy}
                    onChangeText={setHandoverGivenBy}
                  />
                </View>
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={styles.inputLabel}>Floor Note / Recipient (اختیاری)</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Direct Refill / Self"
                    value={handoverReceivedBy}
                    onChangeText={setHandoverReceivedBy}
                  />
                </View>
              </View>

              {/* Notes */}
              <Text style={styles.inputLabel}>Refill Notes / Batch Details (Optional)</Text>
              <TextInput
                style={[styles.input, { height: 60, textAlignVertical: 'top' }]}
                multiline
                placeholder="e.g. 1 Crate (24 Cans) refilled, chilled & ready for service"
                value={handoverNotes}
                onChangeText={setHandoverNotes}
              />
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowHandoverModal(false)}>
                <Text style={styles.modalCancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalSaveBtn, { backgroundColor: '#0284C7' }]}
                onPress={() => {
                  const numQty = Number(handoverQty);
                  if (!handoverItemId) {
                    alertMsg('Select Item', 'Please select a beverage item to refill.');
                    return;
                  }
                  if (!numQty || numQty <= 0) {
                    alertMsg('Invalid Quantity', 'Please enter a valid positive refill quantity.');
                    return;
                  }

                  const ok = refillChillerProduct({
                    itemId: handoverItemId,
                    qty: numQty,
                    floor: handoverFloor,
                    fromLocation: handoverFromLoc.trim() || 'Beverage Cold Room',
                    by: handoverGivenBy.trim() || user?.name || 'Inventory Manager',
                    notes: handoverNotes.trim() || `Refilled into ${handoverFloor} Chiller`,
                  });

                  if (ok) {
                    const opsAfterRefill = useOpsStore.getState();
                    const refilledItem = (opsAfterRefill.inventory || []).find((i) => i && i.id === handoverItemId);
                    const latestMove = (opsAfterRefill.stockMovements || []).find((m) => m && m.itemId === handoverItemId);
                    const latestChillerHnd = (opsAfterRefill.chillerHandovers || []).find((h) => h && h.itemId === handoverItemId);
                    pushInventoryAtomicToServer({
                      items: refilledItem ? [refilledItem] : [],
                      movements: latestMove ? [latestMove] : [],
                      chillerHandovers: latestChillerHnd ? [latestChillerHnd] : [],
                    });
                    broadcastImmediately();
                    setShowHandoverModal(false);
                    setHandoverQty('');
                    setHandoverNotes('');
                    alertMsg(
                      'Chiller Refill Complete',
                      `Successfully refilled ${numQty} units into ${handoverFloor} Chiller. Live orders will now auto-deduct from this stock!`
                    );
                  } else {
                    alertMsg('Error', 'Failed to execute chiller refill.');
                  }
                }}
              >
                <Ionicons name="flash-outline" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalSaveBtnText}>Confirm Chiller Refill</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL: MULTI-ITEM INTER-ZONE TRANSFER & STATION HANDOVER */}
      {/* ========================================================================= */}
      <Modal visible={showKitchenHandoverModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 780, width: '96%' }, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>⇄ Multi-Item Zone Transfer & Kitchen Handover</Text>
                <Text style={styles.modalSubtitle}>
                  Issue or move multiple inventory items to Kitchen / Juice Bar / Storage Zones in a single handover
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowKitchenHandoverModal(false)}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 540 }} showsVerticalScrollIndicator={false}>
              {/* Transfer Mode Toggle */}
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
                <TouchableOpacity
                  style={{
                    flex: 1,
                    paddingVertical: 10,
                    paddingHorizontal: 10,
                    borderRadius: 10,
                    borderWidth: 1.5,
                    borderColor: kitchenTransferMode === 'move' ? '#4F46E5' : '#CBD5E1',
                    backgroundColor: kitchenTransferMode === 'move' ? '#EEF2FF' : '#F8FAFC',
                    alignItems: 'center',
                  }}
                  onPress={() => setKitchenTransferMode('move')}
                >
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: kitchenTransferMode === 'move' ? '#4338CA' : '#475569' }}>
                    📦 Move / Relocate to Zone
                  </Text>
                  <Text style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>
                    Moves stock into destination zone
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={{
                    flex: 1,
                    paddingVertical: 10,
                    paddingHorizontal: 10,
                    borderRadius: 10,
                    borderWidth: 1.5,
                    borderColor: kitchenTransferMode === 'issue' ? '#10B981' : '#CBD5E1',
                    backgroundColor: kitchenTransferMode === 'issue' ? '#ECFDF5' : '#F8FAFC',
                    alignItems: 'center',
                  }}
                  onPress={() => setKitchenTransferMode('issue')}
                >
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: kitchenTransferMode === 'issue' ? '#047857' : '#475569' }}>
                    🍳 Issue for Consumption (-)
                  </Text>
                  <Text style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>
                    Deducts stock for Kitchen / Juice Bar
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Destination, Staff & Notes Card */}
              <View style={{ backgroundColor: '#F8FAFC', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 14 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: BRAND.burgundy, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
                  1. Destination Station & Staff Details
                </Text>

                <View style={styles.formRow2}>
                  <View style={{ flex: 1, minWidth: 180 }}>
                    <RoyalDropdown
                      label="Default Source Zone"
                      options={allStorageZoneNames}
                      value={kitchenFromLoc}
                      onSelect={(val) => setKitchenFromLoc(val)}
                      icon="location-outline"
                      searchable
                      style={{ marginBottom: 10 }}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 180 }}>
                    <RoyalDropdown
                      label="To Destination Zone / Station *"
                      options={allStorageZoneNames}
                      value={kitchenToStation}
                      onSelect={(val) => setKitchenToStation(val)}
                      icon="navigate-outline"
                      searchable
                      style={{ marginBottom: 10 }}
                    />
                  </View>
                </View>

                <View style={styles.formRow2}>
                  <View style={{ flex: 1, minWidth: 160 }}>
                    <Text style={styles.inputLabel}>Handed Over By (اسٹور انچارج)</Text>
                    <TextInput
                      style={[styles.input, { marginBottom: 8 }]}
                      placeholder="Storekeeper / Manager"
                      value={kitchenHandedBy}
                      onChangeText={setKitchenHandedBy}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 160 }}>
                    <Text style={styles.inputLabel}>Received By (وصول کنندہ)</Text>
                    <TextInput
                      style={[styles.input, { marginBottom: 8 }]}
                      placeholder="e.g. Head Chef / Juice Bar Master"
                      value={kitchenReceivedBy}
                      onChangeText={setKitchenReceivedBy}
                    />
                  </View>
                </View>

                <Text style={styles.inputLabel}>Transfer / Handover Notes (Optional)</Text>
                <TextInput
                  style={[styles.input, { marginBottom: 0 }]}
                  placeholder="e.g. Dinner service handover / moved to Kitchen Station"
                  value={kitchenNotes}
                  onChangeText={setKitchenNotes}
                />
              </View>

              {/* SECTION 2: MULTIPLE ITEMS LIST */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                <View style={{ flex: 1, minWidth: 200 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: BRAND.burgundy, textTransform: 'uppercase', letterSpacing: 0.4 }}>
                    2. Items to Hand Over ({kitchenLines.length} Item{kitchenLines.length > 1 ? 's' : ''})
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                    Add multiple items to hand over or transfer together in one batch
                  </Text>
                </View>
                <TouchableOpacity
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: '#FEF3C7',
                    borderWidth: 1,
                    borderColor: '#D5A943',
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                  }}
                  onPress={handleAddKitchenHandoverLine}
                  activeOpacity={0.82}
                >
                  <Ionicons name="add-circle" size={16} color={BRAND.burgundy} style={{ marginRight: 5 }} />
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: BRAND.burgundy }}>+ Add Another Item</Text>
                </TouchableOpacity>
              </View>

              <View style={{ gap: 10, marginBottom: 12 }}>
                {kitchenLines.map((line, index) => {
                  const inv = inventory.find((x) => x.id === line.itemId);
                  const qtyNum = parseFloat(line.qty) || 0;
                  const avail = Number(inv?.stock || 0);
                  const isOver = Boolean(inv) && qtyNum > avail + 0.0001;
                  const lineVal = inv && qtyNum > 0 ? qtyNum * (inv.costPerUnit || 0) : 0;

                  return (
                    <View
                      key={line.rowId}
                      style={{
                        backgroundColor: isOver ? '#FEF2F2' : '#FFFFFF',
                        borderRadius: 12,
                        borderWidth: 1.5,
                        borderColor: isOver ? '#FCA5A5' : '#E2E8F0',
                        padding: 12,
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <View style={{ backgroundColor: BRAND.burgundy, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                            <Text style={{ color: '#FFF', fontSize: 11, fontWeight: '800' }}>Item #{index + 1}</Text>
                          </View>
                          {inv && (
                            <View style={{ backgroundColor: avail > 0 ? '#ECFDF5' : '#FEE2E2', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                              <Text style={{ color: avail > 0 ? '#047857' : '#DC2626', fontSize: 11, fontWeight: '800' }}>
                                Available: {avail} {inv.unit}
                              </Text>
                            </View>
                          )}
                          {lineVal > 0 && (
                            <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                              <Text style={{ color: '#92400E', fontSize: 11, fontWeight: '800' }}>
                                Value: {money(lineVal)}
                              </Text>
                            </View>
                          )}
                        </View>
                        {kitchenLines.length > 1 && (
                          <TouchableOpacity
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEE2E2', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}
                            onPress={() => handleRemoveKitchenHandoverLine(line.rowId)}
                          >
                            <Ionicons name="trash-outline" size={13} color="#DC2626" />
                            <Text style={{ fontSize: 11, fontWeight: '700', color: '#DC2626' }}>Remove</Text>
                          </TouchableOpacity>
                        )}
                      </View>

                      <RoyalDropdown
                        label="Select Item / Ingredient (سامان منتخب کریں) *"
                        placeholder="Search & choose item..."
                        options={inventory.map((i) => ({
                          label: `${i.name} [${i.location || 'Main Store'}] • Balance: ${i.stock} ${i.unit}`,
                          value: i.id,
                          badge: `${i.stock} ${i.unit}`,
                        }))}
                        value={line.itemId}
                        onSelect={(val) => handleUpdateKitchenHandoverLine(line.rowId, { itemId: val })}
                        icon="cube-outline"
                        searchable
                        searchPlaceholder="Search item by name..."
                        style={{ marginBottom: 10 }}
                      />

                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 130 }}>
                          <Text style={styles.inputLabel}>
                            Quantity ({inv?.unit || 'units'}) *
                          </Text>
                          <TextInput
                            style={[
                              styles.input,
                              { marginBottom: 0, fontWeight: '800', fontSize: 15 },
                              isOver && { borderColor: '#DC2626', backgroundColor: '#FFFFFF' },
                            ]}
                            placeholder="e.g. 5"
                            keyboardType="numeric"
                            value={line.qty}
                            onChangeText={(t) => handleUpdateKitchenHandoverLine(line.rowId, { qty: t })}
                          />
                          {isOver && (
                            <Text style={{ fontSize: 11, fontWeight: '700', color: '#DC2626', marginTop: 3 }}>
                              Only {avail} {inv?.unit} available in stock!
                            </Text>
                          )}
                        </View>

                        <View style={{ flex: 1.4, minWidth: 170 }}>
                          <RoyalDropdown
                            label="From Zone"
                            options={allStorageZoneNames}
                            value={line.fromLocation}
                            onSelect={(val) => handleUpdateKitchenHandoverLine(line.rowId, { fromLocation: val })}
                            icon="location-outline"
                            searchable
                          />
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>

              {/* Quick Bottom Add Another Item Bar */}
              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingVertical: 10,
                  borderRadius: 10,
                  borderWidth: 1.5,
                  borderStyle: 'dashed',
                  borderColor: '#D5A943',
                  backgroundColor: '#FFFBEB',
                  marginBottom: 12,
                }}
                onPress={handleAddKitchenHandoverLine}
              >
                <Ionicons name="add-circle-outline" size={18} color={BRAND.burgundy} style={{ marginRight: 6 }} />
                <Text style={{ fontSize: 13, fontWeight: '800', color: BRAND.burgundy }}>
                  + Add Another Item to This Handover
                </Text>
              </TouchableOpacity>

              {/* Handover Summary Banner */}
              <View style={[styles.impactBox, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 14 }]}>
                <View>
                  <Text style={styles.impactLabel}>
                    Handover Summary ({kitchenHandoverSummary.validCount} of {kitchenLines.length} item{kitchenLines.length > 1 ? 's' : ''} ready)
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                    {kitchenTransferMode === 'move'
                      ? `Moves selected items to "${kitchenToStation}"`
                      : `Deducts selected items from store & logs handover to "${kitchenToStation}"`}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }}>Est. Value</Text>
                  <Text style={[styles.impactValue, { fontSize: 18 }]}>{money(kitchenHandoverSummary.totalValue)}</Text>
                </View>
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowKitchenHandoverModal(false)}>
                <Text style={styles.modalCancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalSaveBtn, { backgroundColor: kitchenTransferMode === 'move' ? '#4F46E5' : '#10B981', paddingHorizontal: 18 }]}
                onPress={() => {
                  const destZone = kitchenToStation.trim() || 'Cooking Line / Kitchen';
                  const currentInv = useOpsStore.getState().inventory || [];
                  const validated: {
                    item: InventoryItem;
                    qty: number;
                    fromLocation: string;
                  }[] = [];
                  const requestedPerItem = new Map<string, number>();

                  for (let idx = 0; idx < kitchenLines.length; idx++) {
                    const line = kitchenLines[idx];
                    const inv = currentInv.find((i) => i && i.id === line.itemId);
                    const numQty = parseFloat(line.qty);
                    if (!inv) {
                      alertMsg('Select Item', `Item #${idx + 1}: Please select an inventory item.`);
                      return;
                    }
                    if (!Number.isFinite(numQty) || numQty <= 0) {
                      alertMsg('Invalid Quantity', `Item #${idx + 1} (${inv.name}): Please enter a valid quantity greater than 0.`);
                      return;
                    }
                    const fromZone = (line.fromLocation || inv.location || kitchenFromLoc || 'Main Central Store').trim();
                    if (kitchenTransferMode === 'move' && fromZone.toLowerCase() === destZone.toLowerCase()) {
                      alertMsg(
                        'Same Source & Destination',
                        `Item #${idx + 1} (${inv.name}): Source zone and destination zone cannot be the same ("${destZone}") in Move mode.`
                      );
                      return;
                    }
                    const combinedQty = (requestedPerItem.get(inv.id) || 0) + numQty;
                    if (combinedQty > Number(inv.stock || 0) + 0.0001) {
                      alertMsg(
                        'Insufficient Stock',
                        `Store mein sirf ${inv.stock} ${inv.unit} "${inv.name}" available hai (total requested: ${combinedQty}).`
                      );
                      return;
                    }
                    requestedPerItem.set(inv.id, combinedQty);
                    validated.push({ item: inv, qty: numQty, fromLocation: fromZone });
                  }

                  if (validated.length === 0) {
                    alertMsg('No Items', 'Please add at least one item to hand over.');
                    return;
                  }

                  const opsBefore = useOpsStore.getState();
                  const prevMoveIds = new Set((opsBefore.stockMovements || []).map((m) => m.id));
                  const prevDelCount = (opsBefore.deletedInventoryIds || []).length;
                  const affectedIds = new Set<string>();
                  const affectedNamesLower = new Set<string>();
                  let succeeded = 0;

                  validated.forEach((entry) => {
                    const ok = transferStockBetweenZones({
                      itemId: entry.item.id,
                      qty: entry.qty,
                      fromLocation: entry.fromLocation,
                      toLocation: destZone,
                      mode: kitchenTransferMode,
                      by: kitchenHandedBy.trim() || user?.name || 'Storekeeper',
                      receivedBy: kitchenReceivedBy.trim() || undefined,
                      notes: kitchenNotes.trim(),
                    });
                    if (ok) {
                      succeeded++;
                      affectedIds.add(entry.item.id);
                      affectedNamesLower.add(entry.item.name.trim().toLowerCase());
                    }
                  });

                  if (succeeded > 0) {
                    const opsAfterTransfer = useOpsStore.getState();
                    const affectedItems = (opsAfterTransfer.inventory || []).filter(
                      (i) => i && (affectedIds.has(i.id) || affectedNamesLower.has(i.name.trim().toLowerCase()))
                    );
                    const newMoves = (opsAfterTransfer.stockMovements || []).filter((m) => m && !prevMoveIds.has(m.id));
                    const newlyDeletedIds = (opsAfterTransfer.deletedInventoryIds || []).slice(prevDelCount);
                    pushInventoryAtomicToServer({
                      items: affectedItems,
                      movements: newMoves,
                      deletedIds: newlyDeletedIds,
                    });
                    broadcastImmediately();
                    setShowKitchenHandoverModal(false);
                    setKitchenLines([]);
                    setKitchenNotes('');
                    alertMsg(
                      kitchenTransferMode === 'move' ? 'Zone Transfer Complete' : 'Kitchen Handover Complete',
                      `Successfully ${kitchenTransferMode === 'move' ? 'moved' : 'handed over'} ${succeeded} item${succeeded > 1 ? 's' : ''} to ${destZone}.`
                    );
                  } else {
                    alertMsg(
                      'Transfer Failed',
                      'Could not complete handover. Please verify stock availability and zone selections.'
                    );
                  }
                }}
              >
                <Ionicons name="checkmark-done-circle" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalSaveBtnText}>
                  {kitchenTransferMode === 'move'
                    ? `Confirm Move (${kitchenLines.length} Item${kitchenLines.length > 1 ? 's' : ''})`
                    : `Confirm Handover (${kitchenLines.length} Item${kitchenLines.length > 1 ? 's' : ''})`}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>


      {/* ========================================================================= */}
      {/* MODAL 3: MULTI-ITEM GOODS RECEIPT NOTE (GRN) VOUCHER SLIP */}
      {/* ========================================================================= */}
      <Modal visible={showGrnModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 560 }]}>
            <ScrollView style={{ maxHeight: 540 }} showsVerticalScrollIndicator={false}>
              <View style={styles.grnVoucherHeader}>
                <Image
                  source={{ uri: SULTAN_LOGO_BASE64 }}
                  style={{ width: 125, height: 115, alignSelf: 'center', marginBottom: 4 }}
                  resizeMode="contain"
                />
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#000', textAlign: 'center', marginBottom: 2 }}>
                  جہاں ہر مہمان ہے سلطان
                </Text>
                <Text style={styles.grnVoucherTitle}>OFFICIAL GOODS RECEIPT NOTE (GRN)</Text>
                <Text style={styles.grnVoucherNo}>GRN #{lastGrn?.grnNo}</Text>
              </View>

              <View style={styles.grnDetailsBox}>
                <View style={styles.grnRow}>
                  <Text style={styles.grnLabel}>Date & Time:</Text>
                  <Text style={styles.grnValue}>
                    {lastGrn?.at ? `${formatDay(lastGrn.at)} ${formatTime(lastGrn.at)}` : ''}
                  </Text>
                </View>
                <View style={styles.grnRow}>
                  <Text style={styles.grnLabel}>Supplier / Vendor:</Text>
                  <Text style={[styles.grnValue, { fontWeight: '800' }]}>{lastGrn?.supplier}</Text>
                </View>
                <View style={styles.grnRow}>
                  <Text style={styles.grnLabel}>Supplier Invoice #:</Text>
                  <Text style={styles.grnValue}>{lastGrn?.invoiceNo}</Text>
                </View>
                <View style={styles.grnRow}>
                  <Text style={styles.grnLabel}>Received & Verified By:</Text>
                  <Text style={[styles.grnValue, { fontWeight: '800', color: BRAND.burgundy }]}>{lastGrn?.receivedBy}</Text>
                </View>

                <View style={styles.grnDivider} />

                <Text style={{ fontSize: 11.5, fontWeight: '800', color: BRAND.burgundy, marginBottom: 6 }}>
                  RECEIVED ITEMS ({lastGrn?.items?.length || 0}):
                </Text>
                {(lastGrn?.items || []).map((it, idx) => (
                  <View
                    key={idx}
                    style={{
                      paddingVertical: 6,
                      borderBottomWidth: idx < (lastGrn?.items?.length || 0) - 1 ? 1 : 0,
                      borderBottomColor: '#E2E8F0',
                    }}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: BRAND.ink, flex: 1 }}>
                        {idx + 1}. {it.itemName}
                      </Text>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: BRAND.success }}>
                        +{it.qty} {it.unit}
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 }}>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>
                        Rate: {money(it.unitCost)}/{it.unit}
                        {it.expiryDate ? ` • Exp: ${new Date(it.expiryDate).toLocaleDateString('en-GB')}` : ''}
                      </Text>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BRAND.ink }}>{money(it.lineTotal)}</Text>
                    </View>
                  </View>
                ))}

                <View style={styles.grnDivider} />

                <View style={[styles.grnRow, { marginTop: 4 }]}>
                  <Text style={[styles.grnLabel, { fontWeight: '800', color: BRAND.ink }]}>GRAND TOTAL VALUE:</Text>
                  <Text style={[styles.grnValue, { fontSize: 18, color: BRAND.burgundy, fontWeight: '900' }]}>
                    {lastGrn ? money(lastGrn.totalAmount) : ''}
                  </Text>
                </View>
                <Text style={{ textAlign: 'center', fontSize: 10, fontWeight: '700', color: '#475569', marginTop: 10 }}>
                  Powered & Designed by Nizaam Digital Solution
                </Text>
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setShowGrnModal(false)}
              >
                <Text style={styles.modalCancelBtnText}>Close</Text>
              </TouchableOpacity>
              {Platform.OS === 'web' && (
                <TouchableOpacity
                  style={[styles.modalSaveBtn, { backgroundColor: '#D5A943' }]}
                  onPress={() => {
                    if (!lastGrn || typeof window === 'undefined') return;
                    const itemsHtml = (lastGrn.items || [])
                      .map(
                        (it) => `
                          <div class="item-block">
                            <div class="row"><span class="bold">${it.itemName}</span><span class="bold">${money(it.lineTotal)}</span></div>
                            <div class="row" style="font-size:9.5px;"><span>+${it.qty} ${it.unit} @ ${money(it.unitCost)}</span><span>${it.expiryDate ? `Exp: ${new Date(it.expiryDate).toLocaleDateString('en-GB')}` : ''}</span></div>
                          </div>
                        `
                      )
                      .join('');
                    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>GRN #${lastGrn.grnNo}</title><style>
                      @page { size: 72mm auto; margin: 0mm !important; }
                      * { box-sizing: border-box; margin: 0; padding: 0; color: #000 !important; }
                      html, body { margin: 0 !important; padding: 1.5mm 1.5mm 4mm 1mm !important; width: 66mm !important; max-width: 66mm !important; background: #fff !important; font-family: Arial, sans-serif; font-size: 11px; }
                      .center { text-align: center; }
                      .logo-img { width: 130px; height: 120px; object-fit: contain; display: block; margin: 0 auto 4px auto; }
                      .sub { font-size: 11px; font-weight: 900; margin-bottom: 3px; }
                      .line { border-top: 1.5px dashed #000; margin: 5px 0; }
                      .row { display: flex; justify-content: space-between; margin: 2px 0; font-size: 10.5px; }
                      .item-block { padding: 3px 0; border-bottom: 1px dotted #444; }
                      .bold { font-weight: 800; }
                    </style></head><body>
                      <div class="center">
                        <img src="${SULTAN_LOGO_BASE64}" alt="Sultan Logo" class="logo-img" />
                        <div style="font-size:13px;font-weight:700;margin:2px 0;">جہاں ہر مہمان ہے سلطان</div>
                        <div class="sub">OFFICIAL GOODS RECEIPT (GRN)</div>
                        <div class="bold">GRN #${lastGrn.grnNo}</div>
                      </div>
                      <div class="line"></div>
                      <div class="row"><span>Date:</span><span>${lastGrn.at ? `${formatDay(lastGrn.at)} ${formatTime(lastGrn.at)}` : ''}</span></div>
                      <div class="row"><span>Supplier:</span><span class="bold">${lastGrn.supplier}</span></div>
                      <div class="row"><span>Invoice #:</span><span>${lastGrn.invoiceNo}</span></div>
                      <div class="row"><span>Received By:</span><span class="bold">${lastGrn.receivedBy}</span></div>
                      <div class="line"></div>
                      <div class="bold" style="margin-bottom:3px;">ITEMS RECEIVED (${(lastGrn.items || []).length}):</div>
                      ${itemsHtml}
                      <div class="line"></div>
                      <div class="row" style="font-size:13px;"><span class="bold">GRAND TOTAL:</span><span class="bold">${money(lastGrn.totalAmount)}</span></div>
                      <div class="line"></div>
                      <div class="center" style="font-size:9.5px;font-weight:700;margin-top:4px;">Powered & Designed by Nizaam Digital Solution</div>
                    </body></html>`;
                    const old = document.getElementById('grn-print-frame');
                    if (old) old.remove();
                    const iframe = document.createElement('iframe');
                    iframe.id = 'grn-print-frame';
                    iframe.style.position = 'fixed';
                    iframe.style.top = '-9999px';
                    iframe.style.left = '-9999px';
                    iframe.style.width = '66mm';
                    iframe.style.height = '600px';
                    document.body.appendChild(iframe);
                    const doc = iframe.contentWindow?.document;
                    if (doc) {
                      doc.open();
                      doc.write(html);
                      doc.close();
                      setTimeout(() => {
                        iframe.contentWindow?.focus();
                        iframe.contentWindow?.print();
                      }, 180);
                    }
                  }}
                >
                  <Ionicons name="print" size={18} color="#4a121a" style={{ marginRight: 6 }} />
                  <Text style={[styles.modalSaveBtnText, { color: '#4a121a' }]}>Print GRN Slip</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[styles.modalSaveBtn, { backgroundColor: BRAND.burgundy }]}
                onPress={() => {
                  setShowGrnModal(false);
                }}
              >
                <Ionicons name="checkmark-circle" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalSaveBtnText}>Done</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL 4: QUICK STOCK MOVEMENT (USAGE / WASTAGE / ADJUST) */}
      {/* ========================================================================= */}
      <Modal visible={showMovementModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Record Stock Movement</Text>
                <Text style={styles.modalSubtitle}>
                  {selectedItem?.name} (Current: {selectedItem?.stock} {selectedItem?.unit})
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowMovementModal(false)}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            <View style={styles.movementTypeSelector}>
              <TouchableOpacity
                style={[styles.typeSelectBtn, movementType === 'receive' && styles.typeSelectBtnReceive]}
                onPress={() => setMovementType('receive')}
              >
                <Ionicons
                  name="arrow-down-circle"
                  size={18}
                  color={movementType === 'receive' ? '#FFF' : BRAND.success}
                />
                <Text style={[styles.typeSelectText, movementType === 'receive' && styles.typeSelectTextActive]}>
                  Receive (+)
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.typeSelectBtn, movementType === 'usage' && styles.typeSelectBtnUsage]}
                onPress={() => setMovementType('usage')}
              >
                <Ionicons name="restaurant" size={18} color={movementType === 'usage' ? '#FFF' : BRAND.info} />
                <Text style={[styles.typeSelectText, movementType === 'usage' && styles.typeSelectTextActive]}>
                  Usage (-)
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.typeSelectBtn, movementType === 'wastage' && styles.typeSelectBtnWastage]}
                onPress={() => setMovementType('wastage')}
              >
                <Ionicons name="trash" size={18} color={movementType === 'wastage' ? '#FFF' : BRAND.danger} />
                <Text style={[styles.typeSelectText, movementType === 'wastage' && styles.typeSelectTextActive]}>
                  Wastage (-)
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.typeSelectBtn, movementType === 'adjust' && styles.typeSelectBtnAdjust]}
                onPress={() => setMovementType('adjust')}
              >
                <Ionicons name="options" size={18} color={movementType === 'adjust' ? '#FFF' : BRAND.purple} />
                <Text style={[styles.typeSelectText, movementType === 'adjust' && styles.typeSelectTextActive]}>
                  Adjust (=)
                </Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.inputLabel}>
              {movementType === 'adjust'
                ? `New Total Stock Count (${selectedItem?.unit}) *`
                : `Quantity (${selectedItem?.unit}) *`}
            </Text>
            <TextInput
              style={[styles.input, { fontSize: 20, fontWeight: '700' }]}
              placeholder="e.g. 10"
              keyboardType="numeric"
              autoFocus
              value={movementQty}
              onChangeText={setMovementQty}
            />

            <Text style={styles.inputLabel}>Reason / Remarks (Optional)</Text>
            <TextInput
              style={styles.input}
              placeholder={
                movementType === 'receive'
                  ? 'e.g. Morning delivery invoice #402'
                  : movementType === 'usage'
                    ? 'e.g. Dinner Karahi prep'
                    : movementType === 'wastage'
                      ? 'e.g. Expired batch or spillage'
                      : 'e.g. Weekly physical inventory audit'
              }
              value={movementNote}
              onChangeText={setMovementNote}
            />

            {selectedItem && movementQty ? (
              <View style={styles.impactBox}>
                <Text style={styles.impactLabel}>Resulting Stock After Update:</Text>
                <Text style={styles.impactValue}>
                  {movementType === 'receive'
                    ? `${selectedItem.stock + (parseFloat(movementQty) || 0)} ${selectedItem.unit}`
                    : movementType === 'adjust'
                      ? `${parseFloat(movementQty) || 0} ${selectedItem.unit}`
                      : `${Math.max(0, selectedItem.stock - (parseFloat(movementQty) || 0))} ${selectedItem.unit}`}
                </Text>
              </View>
            ) : null}

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowMovementModal(false)}>
                <Text style={styles.modalCancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalSaveBtn} onPress={handleSaveMovement}>
                <Ionicons name="save-outline" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalSaveBtnText}>Confirm Movement</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL 5: EDIT INVENTORY ITEM */}
      {/* ========================================================================= */}
      <Modal visible={showEditModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Edit SKU Details</Text>
                <Text style={styles.modalSubtitle}>{selectedItem?.name}</Text>
              </View>
              <TouchableOpacity onPress={() => setShowEditModal(false)}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 500 }} showsVerticalScrollIndicator={false}>
              <View style={styles.formRow2}>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <Text style={[styles.inputLabel, { marginBottom: 0 }]}>Item SKU Code</Text>
                    <View style={{ backgroundColor: '#DCFCE7', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                      <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#15803D' }}>AUTO</Text>
                    </View>
                  </View>
                  <TextInput
                    style={[styles.input, { backgroundColor: '#F1F5F9', color: '#334155', fontWeight: '800' }]}
                    value={formItemCode}
                    editable={false}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Urdu Name</Text>
                  <TextInput style={styles.input} value={formUrduName} onChangeText={setFormUrduName} />
                </View>
              </View>

              <Text style={styles.inputLabel}>Item Name (English) *</Text>
              <TextInput style={styles.input} value={formName} onChangeText={setFormName} />

              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginBottom: 12 }}>
                <View style={{ flex: 1 }}>
                  <RoyalDropdown
                    label="Category"
                    options={allCategories}
                    value={formCategory}
                    onSelect={(val) => setFormCategory(val)}
                    icon="pricetag-outline"
                    searchable
                  />
                </View>
                <TouchableOpacity
                  style={{
                    backgroundColor: '#FEF3C7',
                    borderWidth: 1,
                    borderColor: '#D5A943',
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    height: 44,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                  onPress={() => setShowInlineCatCreator(!showInlineCatCreator)}
                >
                  <Ionicons name="add-circle" size={16} color={BRAND.burgundy} style={{ marginRight: 4 }} />
                  <Text style={{ fontSize: 12, fontWeight: '800', color: BRAND.burgundy }}>+ New Category</Text>
                </TouchableOpacity>
              </View>

              {showInlineCatCreator && (
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14, backgroundColor: '#FFFBEB', padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#FDE68A' }}>
                  <TextInput
                    style={[styles.input, { flex: 1, marginBottom: 0, backgroundColor: '#FFFFFF' }]}
                    placeholder="Type new category name (e.g. Spices, Frozen, Sauces)..."
                    value={inlineNewCatInput}
                    onChangeText={setInlineNewCatInput}
                  />
                  <TouchableOpacity
                    style={{ backgroundColor: BRAND.burgundy, paddingHorizontal: 14, borderRadius: 8, justifyContent: 'center', alignItems: 'center' }}
                    onPress={() => {
                      const clean = inlineNewCatInput.trim();
                      if (!clean) return;
                      addInventoryCategory(clean);
                      setFormCategory(clean);
                      setInlineNewCatInput('');
                      setShowInlineCatCreator(false);
                      broadcastImmediately();
                    }}
                  >
                    <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 12.5 }}>Add & Select</Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* Beverage & Storage Destination Mode (Edit SKU) */}
              <View style={{ backgroundColor: '#F8FAFC', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12 }}>
                <Text style={[styles.inputLabel, { marginBottom: 6 }]}>
                  🍹 Storage Handling (Chillers vs Extras Store vs Juice Bar)
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {[
                    { val: 'standard' as const, label: '🏭 Standard Zone', color: '#334155', bg: '#F1F5F9' },
                    { val: 'chiller' as const, label: '❄️ Floor Chillers', color: '#0284C7', bg: '#E0F2FE' },
                    { val: 'extras_store' as const, label: '📦 Extras Store', color: '#7C3AED', bg: '#F5F3FF' },
                    { val: 'juice_bar' as const, label: '🍹 Juice Bar', color: '#059669', bg: '#ECFDF5' },
                  ].map((opt) => {
                    const active = formBeverageStorageMode === opt.val;
                    return (
                      <TouchableOpacity
                        key={opt.val}
                        onPress={() => {
                          setFormBeverageStorageMode(opt.val);
                          if (opt.val === 'chiller' && formLocation === 'Extras Store') setFormLocation('Beverage Cold Room');
                          else if (opt.val === 'extras_store') setFormLocation('Extras Store');
                          else if (opt.val === 'juice_bar') setFormLocation('Juice Bar Station');
                        }}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          borderRadius: 8,
                          borderWidth: 1.5,
                          borderColor: active ? opt.color : '#CBD5E1',
                          backgroundColor: active ? opt.bg : '#FFFFFF',
                        }}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: active ? '800' : '600', color: active ? opt.color : '#475569' }}>
                          {opt.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <RoyalDropdown
                label="Storage Location / Zone"
                options={allStorageZoneNames}
                value={formLocation}
                onSelect={(val) => setFormLocation(val)}
                icon="location-outline"
                searchable
                style={{ marginBottom: 12 }}
              />

              <View style={styles.formRow2}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Current Stock ({formUnit})</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="numeric"
                    value={formStock}
                    onChangeText={setFormStock}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Low Stock Alert ({formUnit})</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="numeric"
                    value={formThreshold}
                    onChangeText={setFormThreshold}
                  />
                </View>
              </View>

              <View style={styles.formRow2}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Unit Purchase Cost (PKR)</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="numeric"
                    value={formCost}
                    onChangeText={setFormCost}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Shelf Life (Days Remaining)</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="numeric"
                    value={formExpiryDays}
                    onChangeText={setFormExpiryDays}
                  />
                </View>
              </View>

              <View style={styles.formRow2}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Batch Number</Text>
                  <TextInput style={styles.input} value={formBatchNumber} onChangeText={setFormBatchNumber} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Last Inward Invoice #</Text>
                  <TextInput style={styles.input} value={formInvoiceNo} onChangeText={setFormInvoiceNo} />
                </View>
              </View>

              <View style={styles.formRow2}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Supplier Name</Text>
                  <TextInput style={styles.input} value={formSupplier} onChangeText={setFormSupplier} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Supplier WhatsApp</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="phone-pad"
                    value={formSupplierPhone}
                    onChangeText={setFormSupplierPhone}
                  />
                </View>
              </View>
            </ScrollView>

              <View style={styles.modalFooter}>
                <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowEditModal(false)}>
                  <Text style={styles.modalCancelBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.modalSaveBtn} onPress={handleSaveEdit}>
                  <Ionicons name="checkmark-circle" size={18} color="#FFF" style={{ marginRight: 6 }} />
                  <Text style={styles.modalSaveBtnText}>Update SKU Details</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

      {/* ========================================================================= */}
      {/* MODAL 6: MANAGE INVENTORY CATEGORIES (ADD / RENAME / DELETE) */}
      {/* ========================================================================= */}
      <Modal visible={showCategoryModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Inventory Categories • انوینٹری کیٹیگریز</Text>
                <Text style={styles.modalSubtitle}>
                  Add new inventory categories, rename existing ones, or remove unused categories
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowCategoryModal(false)}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            {/* Add New Category Bar */}
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
              <TextInput
                style={[styles.input, { flex: 1, marginBottom: 0 }]}
                placeholder="Enter new category name (e.g. Spices, Frozen, Disposables)..."
                value={newCategoryInput}
                onChangeText={setNewCategoryInput}
              />
              <TouchableOpacity
                style={[styles.modalSaveBtn, { paddingHorizontal: 16 }]}
                onPress={() => {
                  const clean = newCategoryInput.trim();
                  if (!clean) {
                    alertMsg('Missing Name', 'Please type a category name.');
                    return;
                  }
                  if (allCategories.some((c) => c.toLowerCase() === clean.toLowerCase())) {
                    alertMsg('Already Exists', `"${clean}" is already in your categories list.`);
                    return;
                  }
                  addInventoryCategory(clean);
                  setNewCategoryInput('');
                  broadcastImmediately();
                }}
              >
                <Ionicons name="add-circle" size={18} color="#FFF" style={{ marginRight: 5 }} />
                <Text style={styles.modalSaveBtnText}>Add Category</Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 380 }} showsVerticalScrollIndicator={false}>
              <View style={{ gap: 8 }}>
                {allCategories.map((cat) => {
                  const itemCount = inventory.filter((i) => i.category === cat).length;
                  const isEditingThis = editingCatOldName === cat;

                  return (
                    <View
                      key={cat}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        backgroundColor: '#F8FAFC',
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        borderRadius: 10,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        gap: 8,
                      }}
                    >
                      {isEditingThis ? (
                        <View style={{ flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                          <TextInput
                            style={[styles.input, { flex: 1, marginBottom: 0, height: 38, paddingVertical: 4 }]}
                            value={editingCatNewName}
                            onChangeText={setEditingCatNewName}
                            autoFocus
                          />
                          <TouchableOpacity
                            style={{ backgroundColor: BRAND.success, paddingHorizontal: 12, height: 36, borderRadius: 8, justifyContent: 'center' }}
                            onPress={() => {
                              const cleanNew = editingCatNewName.trim();
                              if (cleanNew && cleanNew !== cat) {
                                renameInventoryCategory(cat, cleanNew);
                                if (selectedCategory === cat) setSelectedCategory(cleanNew);
                                if (formCategory === cat) setFormCategory(cleanNew);
                                broadcastImmediately();
                              }
                              setEditingCatOldName(null);
                            }}
                          >
                            <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Save</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={{ backgroundColor: '#E2E8F0', paddingHorizontal: 10, height: 36, borderRadius: 8, justifyContent: 'center' }}
                            onPress={() => setEditingCatOldName(null)}
                          >
                            <Text style={{ color: '#475569', fontWeight: '700', fontSize: 12 }}>Cancel</Text>
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                            <Ionicons name="pricetag" size={15} color={BRAND.burgundy} />
                            <Text style={{ fontSize: 14, fontWeight: '800', color: BRAND.ink }}>{cat}</Text>
                            <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12 }}>
                              <Text style={{ fontSize: 11, fontWeight: '800', color: '#92400E' }}>{itemCount} items</Text>
                            </View>
                          </View>

                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <TouchableOpacity
                              style={styles.stockRowIconBtn}
                              onPress={() => {
                                setEditingCatOldName(cat);
                                setEditingCatNewName(cat);
                              }}
                            >
                              <Ionicons name="pencil-outline" size={14} color="#475569" />
                            </TouchableOpacity>

                            <TouchableOpacity
                              style={[styles.stockRowIconBtn, { backgroundColor: '#FEE2E2', borderColor: '#FECACA' }]}
                              onPress={() => {
                                if (itemCount > 0) {
                                  alertMsg('Category in Use', `"${cat}" has ${itemCount} inventory item(s). Please move or rename those items first.`);
                                  return;
                                }
                                deleteInventoryCategory(cat);
                                if (selectedCategory === cat) setSelectedCategory('All');
                                broadcastImmediately();
                              }}
                            >
                              <Ionicons name="trash-outline" size={14} color="#DC2626" />
                            </TouchableOpacity>
                          </View>
                        </>
                      )}
                    </View>
                  );
                })}
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.modalSaveBtn} onPress={() => setShowCategoryModal(false)}>
                <Ionicons name="checkmark-circle" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalSaveBtnText}>Done</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL 7: ADD / EDIT STORAGE ZONE (FULL STORAGE ZONE MANAGEMENT) */}
      {/* ========================================================================= */}
      <Modal visible={showZoneManageModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>
                  {editingZone ? `✏️ Edit Storage Zone: ${editingZone.name}` : '🏢 Add New Storage Zone (نیا اسٹوریج زون)'}
                </Text>
                <Text style={styles.modalSubtitle}>
                  Configure warehouse, extras store, kitchen station, juice bar, cold room, or custom floor chiller
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowZoneManageModal(false)}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 500 }} showsVerticalScrollIndicator={false}>
              <View style={styles.formRow2}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Zone Name (English) *</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Extras Store 2, Basement Cold Room, Bakery Store"
                    value={zoneFormName}
                    onChangeText={setZoneFormName}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Urdu Name (اختیاری)</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. تہہ خانہ گودام"
                    value={zoneFormUrduName}
                    onChangeText={setZoneFormUrduName}
                  />
                </View>
              </View>

              <Text style={styles.inputLabel}>Storage Zone Type *</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
                {([
                  { val: 'main_store', label: '🏢 Main Warehouse' },
                  { val: 'extras_store', label: '📦 Extras Store' },
                  { val: 'juice_bar', label: '🍹 Juice Bar Station' },
                  { val: 'kitchen', label: '🍳 Kitchen Station' },
                  { val: 'cold_room', label: '❄️ Cold Room' },
                  { val: 'freezer', label: '🧊 Deep Freezer' },
                  { val: 'floor_chiller', label: '🥤 Floor Chiller' },
                  { val: 'packaging', label: '🛍️ Packaging Store' },
                  { val: 'custom', label: '⚙️ Custom Zone' },
                ] as { val: StorageZoneType; label: string }[]).map((t) => {
                  const active = zoneFormType === t.val;
                  return (
                    <TouchableOpacity
                      key={t.val}
                      onPress={() => setZoneFormType(t.val)}
                      style={{
                        paddingHorizontal: 11,
                        paddingVertical: 7,
                        borderRadius: 8,
                        borderWidth: 1.5,
                        borderColor: active ? '#4F46E5' : '#CBD5E1',
                        backgroundColor: active ? '#EEF2FF' : '#FFFFFF',
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: active ? '800' : '600', color: active ? '#312E81' : '#475569' }}>
                        {t.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {zoneFormType === 'floor_chiller' && (
                <View style={{ marginBottom: 12 }}>
                  <Text style={styles.inputLabel}>Chiller Floor Name (for Floor Order Auto-Deduction) *</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Ground Floor, 1st Floor, VIP Hall, Basement"
                    value={zoneFormFloor}
                    onChangeText={setZoneFormFloor}
                  />
                </View>
              )}

              <View style={styles.formRow2}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Zone In-Charge / Storekeeper</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Zahid (Store Keeper)"
                    value={zoneFormInCharge}
                    onChangeText={setZoneFormInCharge}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Capacity / Rack Note</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. 500 Crates / 4 Racks"
                    value={zoneFormCapacity}
                    onChangeText={setZoneFormCapacity}
                  />
                </View>
              </View>

              <Text style={styles.inputLabel}>Zone Description / Purpose</Text>
              <TextInput
                style={[styles.input, { height: 60, textAlignVertical: 'top' }]}
                multiline
                placeholder="Describe what items are stored in this zone..."
                value={zoneFormDesc}
                onChangeText={setZoneFormDesc}
              />

              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  backgroundColor: zoneFormActive ? '#ECFDF5' : '#FEF2F2',
                  borderWidth: 1,
                  borderColor: zoneFormActive ? '#A7F3D0' : '#FECACA',
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 8,
                }}
                onPress={() => setZoneFormActive(!zoneFormActive)}
              >
                <View>
                  <Text style={{ fontSize: 13, fontWeight: '800', color: zoneFormActive ? '#065F46' : '#991B1B' }}>
                    {zoneFormActive ? '🟢 Zone Active (Available in Dropdowns)' : '🔴 Zone Inactive (Hidden from New Entries)'}
                  </Text>
                  <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                    Tap to toggle zone availability
                  </Text>
                </View>
                <Ionicons
                  name={zoneFormActive ? 'checkmark-circle' : 'pause-circle'}
                  size={24}
                  color={zoneFormActive ? '#059669' : '#DC2626'}
                />
              </TouchableOpacity>
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowZoneManageModal(false)}>
                <Text style={styles.modalCancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalSaveBtn, { backgroundColor: '#4F46E5' }]}
                onPress={handleSaveZoneModal}
              >
                <Ionicons name="checkmark-circle" size={18} color="#FFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalSaveBtnText}>{editingZone ? 'Save Zone Changes' : 'Create Storage Zone'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ========================================================================= */}
      {/* MODAL 8: SERVER BACKUPS & 1-CLICK INVENTORY RECOVERY (MASTER ID ONLY) */}
      {/* ========================================================================= */}
      <Modal visible={showBackupModal && isMasterAdmin} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, isMobile && styles.modalCardMobile]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>🛡️ Server Database Backups & 1-Click Recovery</Text>
                <Text style={styles.modalSubtitle}>
                  Safely merge & restore missing Inventory, Storage Zones, Suppliers & Movements without losing live POS bills
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowBackupModal(false)}>
                <Ionicons name="close" size={24} color={BRAND.ink} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 480 }} showsVerticalScrollIndicator={false}>
              {/* 0. Permanent Vault Snapshot & 1-Click JSON Download */}
              <View
                style={{
                  backgroundColor: '#EEF2FF',
                  borderWidth: 1,
                  borderColor: '#C7D2FE',
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 10,
                  gap: 8,
                }}
              >
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#312E81' }}>
                  🔒 Permanent Windows Vault Protection (Safe Across All Git & EXE Updates)
                </Text>
                <Text style={{ fontSize: 11.5, color: '#4338CA' }}>
                  Every category, SKU, supplier, purchase order & expense is automatically mirrored outside Git in Windows AppData Vault (`%LOCALAPPDATA%\SultanRestaurant\DatabaseVault`). You can also lock an instant manual snapshot or download a `.json` backup file anytime:
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <TouchableOpacity
                    disabled={isRestoringBackup}
                    style={{
                      backgroundColor: '#4F46E5',
                      paddingVertical: 8,
                      paddingHorizontal: 14,
                      borderRadius: 8,
                      opacity: isRestoringBackup ? 0.6 : 1,
                    }}
                    onPress={handleCreateManualSnapshot}
                  >
                    <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>
                      💾 Lock Instant Backup Snapshot Now
                    </Text>
                  </TouchableOpacity>
                  {Platform.OS === 'web' && (
                    <TouchableOpacity
                      style={{
                        backgroundColor: '#FFFFFF',
                        borderWidth: 1,
                        borderColor: '#4F46E5',
                        paddingVertical: 8,
                        paddingHorizontal: 14,
                        borderRadius: 8,
                      }}
                      onPress={handleDownloadBackupFile}
                    >
                      <Text style={{ color: '#4F46E5', fontSize: 12, fontWeight: '800' }}>
                        ⬇️ Download Full Backup (.json)
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>

              {/* 1. Deep Scan Browser Cache + Clean Slate Controls */}
              <View
                style={{
                  backgroundColor: '#ECFDF5',
                  borderWidth: 1,
                  borderColor: '#6EE7B7',
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 10,
                  gap: 8,
                }}
              >
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#065F46' }}>
                  🔍 Step 1: Deep Scan PC Browser Cache (Recover Lost Categories & Items)
                </Text>
                <Text style={{ fontSize: 11.5, color: '#047857' }}>
                  Scans Chrome, Edge & Brave local storage LevelDB blocks and disk backups on the Server PC to recover overwritten categories & inventory items.
                </Text>
                <TouchableOpacity
                  disabled={isRestoringBackup}
                  style={{
                    backgroundColor: '#059669',
                    paddingVertical: 9,
                    paddingHorizontal: 14,
                    borderRadius: 8,
                    alignSelf: 'flex-start',
                    opacity: isRestoringBackup ? 0.6 : 1,
                  }}
                  onPress={handleDeepScanBrowserCache}
                >
                  <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>
                    {isRestoringBackup ? 'Scanning PC Cache...' : '🔍 Deep Scan Browser Cache & Recover'}
                  </Text>
                </TouchableOpacity>
              </View>

              <View
                style={{
                  backgroundColor: '#FEF2F2',
                  borderWidth: 1,
                  borderColor: '#FECACA',
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 14,
                  gap: 8,
                }}
              >
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#991B1B' }}>
                  🧹 Clean Slate Reset (Permanently Block All Dummy Data Across Sync)
                </Text>
                <Text style={{ fontSize: 11.5, color: '#B91C1C' }}>
                  Wipes all preloaded/dummy inventory items across Server, Cloud & ALL Tablets with a new Sync Epoch so old dummy items or deleted categories NEVER come back!
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <TouchableOpacity
                    disabled={isRestoringBackup}
                    style={{
                      backgroundColor: '#DC2626',
                      paddingVertical: 8,
                      paddingHorizontal: 12,
                      borderRadius: 8,
                      opacity: isRestoringBackup ? 0.6 : 1,
                    }}
                    onPress={() => handleCleanSlateInventoryReset(true)}
                  >
                    <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>
                      🧹 Wipe Dummy Items + Clear Default Categories
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={isRestoringBackup}
                    style={{
                      backgroundColor: '#FFF',
                      borderWidth: 1,
                      borderColor: '#DC2626',
                      paddingVertical: 8,
                      paddingHorizontal: 12,
                      borderRadius: 8,
                      opacity: isRestoringBackup ? 0.6 : 1,
                    }}
                    onPress={() => handleCleanSlateInventoryReset(false)}
                  >
                    <Text style={{ color: '#DC2626', fontSize: 12, fontWeight: '800' }}>
                      Wipe Items Only (Keep Current Categories)
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {isLoadingBackups ? (
                <Text style={{ fontSize: 13, color: '#64748B', paddingVertical: 20, textAlign: 'center' }}>
                  Scanning server backups folder...
                </Text>
              ) : backupFiles.length === 0 ? (
                <Text style={{ fontSize: 13, color: '#94A3B8', paddingVertical: 20, textAlign: 'center' }}>
                  No backup snapshots found on the connected server hub yet.
                </Text>
              ) : (
                <View style={{ gap: 10 }}>
                  {backupFiles.map((bf) => (
                    <View
                      key={bf.filename}
                      style={{
                        backgroundColor: '#F8FAFC',
                        borderRadius: 10,
                        padding: 12,
                        borderWidth: 1,
                        borderColor: bf.rawInventoryCount > 0 ? '#A7F3D0' : '#E2E8F0',
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 200 }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F172A' }}>{bf.filename}</Text>
                        <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                          🏷️ {bf.categoriesCount ?? 9} Categories • 📦 {bf.inventoryCount} SKUs ({bf.rawInventoryCount} Raw) • 🔄 {bf.movementsCount} Movements • 🧾 {bf.invoicesCount} Bills
                        </Text>
                        <Text style={{ fontSize: 11, color: '#94A3B8', marginTop: 2 }}>
                          Saved: {new Date(bf.mtime).toLocaleString()} ({Math.round(bf.size / 1024)} KB)
                        </Text>
                      </View>
                      <TouchableOpacity
                        disabled={isRestoringBackup}
                        style={{
                          backgroundColor: '#059669',
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                          borderRadius: 8,
                          opacity: isRestoringBackup ? 0.6 : 1,
                        }}
                        onPress={() => handleRestoreFromBackup(bf.filename)}
                      >
                        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>
                          {isRestoringBackup ? 'Restoring...' : 'Restore & Merge'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              )}
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowBackupModal(false)}>
                <Text style={styles.modalCancelBtnText}>Close</Text>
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
    backgroundColor: '#F8F9FA',
  },
  content: {
    width: '100%',
    paddingHorizontal: 24,
    paddingVertical: 18,
    paddingBottom: 80,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
    flexWrap: 'wrap',
    gap: 12,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EFEFF4',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: BRAND.ink,
  },
  headerSubtitle: {
    fontSize: 12,
    color: BRAND.muted,
    marginTop: 2,
  },
  headerUrduBadge: {
    backgroundColor: 'rgba(212, 175, 55, 0.12)',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.35)',
  },
  headerUrduText: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.burgundy,
  },
  syncStatusGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFFFFF',
    padding: 3,
    paddingLeft: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 2,
    elevation: 1,
  },
  syncStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 7,
  },
  syncStatusPillConnected: {
    backgroundColor: '#F0FDF4',
  },
  syncStatusPillConnecting: {
    backgroundColor: '#FFFBEB',
  },
  syncStatusPillOffline: {
    backgroundColor: '#FEF2F2',
  },
  syncStatusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  syncStatusDotConnected: {
    backgroundColor: '#16A34A',
  },
  syncStatusDotConnecting: {
    backgroundColor: '#D97706',
  },
  syncStatusDotOffline: {
    backgroundColor: '#DC2626',
  },
  syncStatusText: {
    fontSize: 11,
    fontWeight: '700',
  },
  syncStatusTextConnected: {
    color: '#15803D',
  },
  syncStatusTextConnecting: {
    color: '#B45309',
  },
  syncStatusTextOffline: {
    color: '#B91C1C',
  },
  syncManualBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(212, 175, 55, 0.12)',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.35)',
  },
  syncManualBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: BRAND.burgundy,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.burgundy,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 9,
    shadowColor: BRAND.burgundy,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 2,
  },
  addBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13,
    marginLeft: 4,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 18,
  },
  kpiCard: {
    flex: 1,
    minWidth: 140,
    backgroundColor: 'rgba(255, 255, 255, 0.9)',
    padding: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#EFEFF4',
    borderLeftWidth: 4.5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    ...Platform.select({
      web: {
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.05)',
      } as any,
    }),
    elevation: 2,
  },
  kpiCardGold: {
    backgroundColor: 'rgba(254, 249, 235, 0.9)',
    borderColor: 'rgba(212, 175, 55, 0.35)',
    borderLeftColor: '#D4AF37',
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
  kpiIconBox: {
    width: 40,
    height: 40,
    borderRadius: 9,
    backgroundColor: BRAND.goldSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: BRAND.muted,
    marginBottom: 2,
  },
  kpiValue: {
    fontSize: 16,
    fontWeight: '800',
    color: BRAND.ink,
  },
  tabsRow: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 4,
    borderWidth: 1,
    borderColor: '#EFEFF4',
    marginBottom: 14,
    flexWrap: 'wrap',
    gap: 4,
  },
  tabBtn: {
    flex: 1,
    minWidth: 140,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  tabBtnActive: {
    backgroundColor: BRAND.goldSoft,
  },
  tabBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: BRAND.muted,
  },
  tabBtnTextActive: {
    color: BRAND.burgundy,
    fontWeight: '800',
  },
  searchSection: {
    marginBottom: 12,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#EFEFF4',
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: BRAND.ink,
  },
  categoriesScroll: {
    marginBottom: 10,
  },
  categoriesContent: {
    gap: 6,
    paddingVertical: 2,
  },
  categoryChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E5EA',
  },
  categoryChipActive: {
    backgroundColor: BRAND.burgundy,
    borderColor: BRAND.burgundy,
  },
  categoryChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: BRAND.text,
  },
  categoryChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  locationChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E5EA',
  },
  locationChipActive: {
    backgroundColor: '#4B5563',
    borderColor: '#4B5563',
  },
  locationChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: BRAND.muted,
  },
  filterDropdownRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 14,
    zIndex: 10,
  },
  statusFilterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 14,
  },
  statusFilterBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E5EA',
  },
  statusFilterBtnActive: {
    backgroundColor: BRAND.burgundySoft,
    borderColor: BRAND.burgundy,
  },
  statusFilterBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: BRAND.text,
  },
  statusFilterBtnTextActive: {
    color: BRAND.burgundy,
    fontWeight: '800',
  },
  viewModeToggleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    borderRadius: 8,
    padding: 3,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  viewModeToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 6,
  },
  viewModeToggleBtnActive: {
    backgroundColor: BRAND.burgundy,
    shadowColor: BRAND.burgundy,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 2,
  },
  viewModeToggleText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#64748B',
  },
  viewModeToggleTextActive: {
    color: '#FFFFFF',
  },
  tableWrapper: {
    width: '100%',
    backgroundColor: 'transparent',
    marginBottom: 16,
  },
  stockTableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  thCol: {
    paddingHorizontal: 4,
  },
  thColText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
    letterSpacing: 0.5,
  },
  stockTableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderLeftWidth: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 3,
    elevation: 1,
  },
  stockTableRowMobile: {
    minWidth: 980,
  },
  rowCol: {
    paddingHorizontal: 4,
  },
  skuBadgeCompact: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  skuBadgeCompactText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#1D4ED8',
    letterSpacing: 0.3,
  },
  stockRowCategory: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748B',
  },
  stockRowTitle: {
    fontSize: 14.5,
    fontWeight: '800',
    color: '#1E293B',
  },
  stockRowUrdu: {
    fontSize: 12,
    color: '#92400E',
    fontWeight: '600',
    marginTop: 1,
  },
  stockRowLocation: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  stockRowBatch: {
    fontSize: 10.5,
    fontWeight: '600',
    color: '#64748B',
  },
  stockRowQuantity: {
    fontSize: 14.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  stockRowAlert: {
    fontSize: 10.5,
    fontWeight: '600',
    color: '#64748B',
  },
  stockRowProgressBarBg: {
    height: 5,
    backgroundColor: '#E2E8F0',
    borderRadius: 3,
    overflow: 'hidden',
    width: '100%',
  },
  stockRowProgressBarFill: {
    height: '100%',
    borderRadius: 3,
  },
  stockRowValuation: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  stockRowCostUnit: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  stockRowSupplier: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  stockRowWhatsAppBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#DCFCE7',
    borderWidth: 1,
    borderColor: '#86EFAC',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    alignSelf: 'flex-start',
  },
  stockRowWhatsAppText: {
    fontSize: 9.5,
    fontWeight: '800',
    color: '#15803D',
  },
  stockRowStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 6,
    alignSelf: 'flex-start',
  },
  stockRowStatusText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  stockRowExpiryPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
    alignSelf: 'flex-start',
  },
  stockRowExpiryText: {
    fontSize: 9.5,
    fontWeight: '700',
  },
  stockRowReceiveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#16A34A',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  stockRowReceiveText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  stockRowUsageBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#E0F2FE',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    paddingHorizontal: 7,
    paddingVertical: 4.5,
    borderRadius: 6,
  },
  stockRowUsageText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#0284C7',
  },
  stockRowIconBtn: {
    width: 28,
    height: 28,
    borderRadius: 6,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  receivingTableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderLeftWidth: 4,
    borderLeftColor: '#10B981',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 3,
    elevation: 1,
  },
  receivingTableRowMobile: {
    minWidth: 980,
  },
  receivingRowNote: {
    fontSize: 11,
    color: '#64748B',
    fontStyle: 'italic',
    marginTop: 1,
  },
  receivingRowDate: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  receivingRowTime: {
    fontSize: 10.5,
    fontWeight: '600',
    color: '#64748B',
  },
  receivingRowStaff: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  receivingRowQty: {
    fontSize: 14.5,
    fontWeight: '800',
    color: '#15803D',
  },
  receivingRowTotal: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  receivingRowGrnBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 9,
    paddingVertical: 5.5,
    borderRadius: 7,
  },
  receivingRowGrnText: {
    fontSize: 11,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  itemsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  itemCard: {
    flex: 1,
    minWidth: 280,
    maxWidth: 600,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#EFEFF4',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.03,
    shadowRadius: 4,
    elevation: 1,
  },
  itemCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  itemCardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: BRAND.ink,
  },
  urduTitle: {
    fontSize: 13,
    color: BRAND.muted,
    fontWeight: '500',
    marginTop: 1,
  },
  skuBadge: {
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  skuBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#1D4ED8',
  },
  categoryTagText: {
    fontSize: 11,
    color: BRAND.muted,
    fontWeight: '600',
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  expiryMiniBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 10,
  },
  expiryMiniBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  locationMetaBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#F8F9FA',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    marginBottom: 8,
  },
  locationMetaText: {
    fontSize: 11,
    color: BRAND.text,
    fontWeight: '600',
  },
  batchMetaText: {
    fontSize: 11,
    color: BRAND.muted,
    fontWeight: '600',
  },
  stockDetailsBox: {
    backgroundColor: '#FAFAFC',
    padding: 10,
    borderRadius: 8,
    marginBottom: 8,
  },
  stockStatRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  stockStatLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: BRAND.textSecondary,
    textTransform: 'uppercase',
  },
  stockStatValue: {
    fontSize: 17,
    fontWeight: '900',
    color: BRAND.ink,
    marginTop: 1,
  },
  progressBarBg: {
    height: 6,
    backgroundColor: '#E5E5EA',
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressBarFill: {
    height: '100%',
    borderRadius: 3,
  },
  valuationRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#F2F2F7',
    marginBottom: 8,
  },
  valLabel: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
    fontWeight: '600',
  },
  valValue: {
    fontSize: 14.5,
    fontWeight: '800',
    color: BRAND.ink,
  },
  supplierRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  supplierName: {
    fontSize: 13,
    color: BRAND.ink,
    fontWeight: '600',
    flex: 1,
  },
  supplierCallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    gap: 4,
  },
  supplierCallText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  cardActionsRow: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
  },
  quickMovementBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#86EFAC',
    paddingVertical: 8,
    borderRadius: 7,
    gap: 4,
  },
  quickMovementBtnText: {
    fontSize: 13,
    fontWeight: '800',
  },
  quickUsageBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: BRAND.infoSoft,
    borderWidth: 1,
    borderColor: '#93C5FD',
    paddingVertical: 8,
    borderRadius: 7,
    gap: 4,
  },
  quickUsageBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND.info,
  },
  iconActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 7,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Section Headers
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    flexWrap: 'wrap',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 19,
    fontWeight: '800',
    color: BRAND.ink,
  },
  sectionDesc: {
    fontSize: 13.5,
    color: BRAND.textSecondary,
    marginTop: 2,
  },
  // Receiving Card
  receivingCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#EFEFF4',
  },
  receivingCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 10,
  },
  receivingItemName: {
    fontSize: 17,
    fontWeight: '800',
    color: BRAND.ink,
  },
  receivingSupplierText: {
    fontSize: 13.5,
    color: BRAND.textSecondary,
    marginTop: 2,
  },
  receivingQtyText: {
    fontSize: 19,
    fontWeight: '900',
    color: BRAND.success,
  },
  receivingValText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.burgundy,
    marginTop: 1,
  },
  receivingDetailsGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#F8F9FA',
    padding: 10,
    borderRadius: 8,
    marginBottom: 8,
    flexWrap: 'wrap',
    gap: 10,
  },
  receivingMetaLabel: {
    fontSize: 12,
    color: BRAND.textSecondary,
    fontWeight: '700',
    marginBottom: 2,
  },
  receivingMetaValue: {
    fontSize: 13.5,
    fontWeight: '700',
    color: BRAND.ink,
  },
  receivingNoteText: {
    fontSize: 12.5,
    color: BRAND.muted,
    fontStyle: 'italic',
    marginBottom: 8,
  },
  receivingActionRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  grnBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: BRAND.goldSoft,
  },
  grnBtnText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.burgundy,
  },
  // Expiry KPI Row
  expiryKpiRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 14,
    flexWrap: 'wrap',
  },
  expiryKpiCard: {
    flex: 1,
    minWidth: 140,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  expiryKpiCount: {
    fontSize: 22,
    fontWeight: '900',
  },
  expiryKpiLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    marginTop: 2,
  },
  expiryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
  },
  expiryPillText: {
    fontSize: 12,
    fontWeight: '800',
  },
  expiryDetailsBox: {
    backgroundColor: '#FAFAFC',
    padding: 10,
    borderRadius: 8,
    marginBottom: 10,
  },
  // Reorder Card
  reorderCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#EFEFF4',
    borderLeftWidth: 4,
    borderLeftColor: BRAND.warn,
  },
  reorderCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 10,
  },
  shortageGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#F8F9FA',
    padding: 10,
    borderRadius: 8,
    marginBottom: 10,
    flexWrap: 'wrap',
    gap: 8,
  },
  shortageCol: {
    minWidth: 90,
  },
  shortageLabel: {
    fontSize: 12,
    color: BRAND.textSecondary,
    fontWeight: '700',
    marginBottom: 2,
  },
  shortageVal: {
    fontSize: 15.5,
    fontWeight: '800',
    color: BRAND.ink,
  },
  reorderSupplierRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  reorderSupplierText: {
    fontSize: 13.5,
    color: BRAND.textSecondary,
  },
  reorderWaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#25D366',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 7,
  },
  reorderWaBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#FFF',
  },
  reorderReceiveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.burgundy,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 7,
  },
  reorderReceiveBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#FFF',
  },
  // Movement History List
  movementsList: {
    gap: 10,
  },
  movementCard: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#EFEFF4',
    gap: 10,
  },
  movementIconBox: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  movementHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  movementItemName: {
    fontSize: 15.5,
    fontWeight: '800',
    color: BRAND.ink,
  },
  movementDelta: {
    fontSize: 17,
    fontWeight: '900',
  },
  movementMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
    flexWrap: 'wrap',
  },
  movementTypeBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  movementTypeBadgeText: {
    fontSize: 12,
    fontWeight: '800',
  },
  movementInvoice: {
    fontSize: 12,
    fontWeight: '800',
    color: '#6D28D9',
  },
  movementTime: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
  },
  movementNote: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
    marginTop: 4,
    fontStyle: 'italic',
  },
  movementStaff: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
    marginTop: 2,
  },
  // Dishes
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.goldSoft,
    padding: 12,
    borderRadius: 10,
    marginBottom: 14,
  },
  infoBannerText: {
    flex: 1,
    fontSize: 13.5,
    color: BRAND.burgundy,
    fontWeight: '700',
  },
  dishCard: {
    flex: 1,
    minWidth: 280,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#EFEFF4',
  },
  dishCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 10,
  },
  dishTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: BRAND.ink,
  },
  dishCategory: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
    marginTop: 1,
    fontWeight: '600',
  },
  dishPriceBox: {
    alignItems: 'flex-end',
  },
  dishPrice: {
    fontSize: 16,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  dishMargin: {
    fontSize: 12,
    color: BRAND.success,
    fontWeight: '800',
  },
  dishStockControlRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#F2F2F7',
    flexWrap: 'wrap',
    gap: 8,
  },
  dishStockLabel: {
    fontSize: 12,
    color: BRAND.textSecondary,
    fontWeight: '600',
  },
  dishStockValue: {
    fontSize: 14.5,
    fontWeight: '800',
    color: BRAND.ink,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepperBtn: {
    width: 32,
    height: 32,
    borderRadius: 6,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    padding: 30,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#EFEFF4',
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: BRAND.ink,
    marginTop: 10,
  },
  emptyDesc: {
    fontSize: 13.5,
    color: BRAND.textSecondary,
    textAlign: 'center',
    marginTop: 4,
    marginBottom: 14,
    maxWidth: 360,
  },
  // Modal Base
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 580,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 18,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 8,
  },
  modalCardMobile: {
    padding: 14,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#F2F2F7',
    paddingBottom: 10,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: BRAND.ink,
  },
  modalSubtitle: {
    fontSize: 13.5,
    color: BRAND.textSecondary,
    marginTop: 1,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND.text,
    marginBottom: 5,
    marginTop: 2,
  },
  input: {
    backgroundColor: '#F8F9FA',
    borderWidth: 1,
    borderColor: '#E5E5EA',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 14.5,
    color: BRAND.ink,
    marginBottom: 10,
  },
  formRow2: {
    flexDirection: 'row',
    gap: 10,
    flexWrap: 'wrap',
  },
  formChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: '#F2F2F7',
    marginRight: 6,
  },
  formChipActive: {
    backgroundColor: BRAND.burgundy,
  },
  formChipText: {
    fontSize: 12.5,
    color: BRAND.text,
    fontWeight: '700',
  },
  formChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  smallChip: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 5,
    backgroundColor: '#F3F4F6',
    marginRight: 6,
  },
  smallChipActive: {
    backgroundColor: BRAND.burgundy,
  },
  smallChipText: {
    fontSize: 12,
    color: BRAND.text,
    fontWeight: '700',
  },
  smallChipTextActive: {
    color: '#FFF',
  },
  movementTypeSelector: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 14,
    flexWrap: 'wrap',
  },
  typeSelectBtn: {
    flex: 1,
    minWidth: 90,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    backgroundColor: '#FFF',
    gap: 4,
  },
  typeSelectBtnReceive: {
    backgroundColor: BRAND.success,
    borderColor: BRAND.success,
  },
  typeSelectBtnUsage: {
    backgroundColor: BRAND.info,
    borderColor: BRAND.info,
  },
  typeSelectBtnWastage: {
    backgroundColor: BRAND.danger,
    borderColor: BRAND.danger,
  },
  typeSelectBtnAdjust: {
    backgroundColor: BRAND.purple,
    borderColor: BRAND.purple,
  },
  typeSelectText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.ink,
  },
  typeSelectTextActive: {
    color: '#FFF',
  },
  impactBox: {
    backgroundColor: '#F8F9FA',
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    marginBottom: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  impactLabel: {
    fontSize: 12.5,
    color: BRAND.textSecondary,
    fontWeight: '700',
  },
  impactValue: {
    fontSize: 16,
    fontWeight: '900',
    color: BRAND.burgundy,
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#F2F2F7',
    paddingTop: 10,
    flexWrap: 'wrap',
  },
  modalCancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 7,
  },
  modalCancelBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: BRAND.muted,
  },
  modalSaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.burgundy,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 7,
  },
  modalSaveBtnText: {
    color: '#FFF',
    fontSize: 13.5,
    fontWeight: '800',
  },
  // GRN Slip
  grnVoucherHeader: {
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: BRAND.gold,
    paddingBottom: 10,
    marginBottom: 12,
  },
  grnVoucherBrand: {
    fontSize: 17,
    fontWeight: '900',
    color: BRAND.burgundy,
    letterSpacing: 1,
  },
  grnVoucherTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: BRAND.ink,
    marginTop: 2,
  },
  grnVoucherNo: {
    fontSize: 12.5,
    fontWeight: '800',
    color: BRAND.gold,
    marginTop: 2,
  },
  grnDetailsBox: {
    backgroundColor: '#FAFAFC',
    borderRadius: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: '#EFEFF4',
  },
  grnRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  grnLabel: {
    fontSize: 13,
    color: BRAND.textSecondary,
    fontWeight: '600',
  },
  grnValue: {
    fontSize: 13.5,
    fontWeight: '700',
    color: BRAND.ink,
  },
  grnDivider: {
    height: 1,
    backgroundColor: '#E5E5EA',
    marginVertical: 8,
  },
});
