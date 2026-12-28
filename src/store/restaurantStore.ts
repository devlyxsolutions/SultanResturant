import { Platform } from 'react-native';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { SULTAN_DEFAULT_CATEGORIES, SULTAN_DEFAULT_MENU, SULTAN_DEFAULT_REGIONS } from '../constants/defaultMenu';
import { getTableFloor, getTableSeatingType } from '../constants/floors';
import type { SalesReturn } from '../types/returns';
import { normalizeMenuItemImage } from '../utils/menuImage';
import { resolveMenuCatalogStation } from '../utils/stationRouting';
import { resolveCurrentSittingTempBillTotal, scrubStaleTableTempBill } from '../utils/billingGuards';
import { buildMovedOutSourceMap } from '../utils/tableMoveReconcile';
import type { RolePermissions } from './roleStore';
import { useSettingsStore } from './settingsStore';
import { appStorage } from './storage';

export type WaiterPaymentCollection = {
  id: string;
  tableId: string;
  tableName: string;
  floor?: string;
  collectedByWaiter: string;
  collectedByWaiterId?: string;
  subTotal: number;
  tax: number;
  serviceCharge: number;
  totalAmount: number;
  tenderedAmount: number;
  changeReturned: number;
  paymentMethod: 'cash' | 'card' | 'online';
  notes?: string;
  collectedAt: number;
  status: 'pending_cashier';
};

export type Table = {
  id: string;
  name: string;
  floor?: string;
  zone: string;
  seatingType?: 'tables' | 'couches' | 'majlis';
  cabinNumber?: string;
  seats: number;
  status: 'available' | 'occupied' | 'billed' | 'reserved';
  server?: string;
  serverId?: string;
  billTotal?: number;
  orders?: OrderItem[];
  extraCharge?: number;
  extraChargeReason?: string;
  isPaid?: boolean;
  lastInvoiceId?: string;
  billedAt?: number;
  /** Highest provisional/temp bill total handed to customer in this sitting (anti-leakage guard). */
  tempBillPrintedTotal?: number;
  tempBillPrintedAt?: number;
  tempBillPrintedBy?: string;
  tempBillPrintCount?: number;
  /** Number of partial/split bills already settled in this sitting. */
  splitBillCount?: number;
  occupiedSince?: number;
  lastSettledAt?: number;
  /** Original client-side payment timestamp of the latest settled bill (protects new offline orders after delayed settle sync). */
  lastSettledInvoiceClientTs?: number;
  ordersUpdatedAt?: number;
  reservationId?: string;
  /** If set, an Order Taker has collected payment from the guest and it is pending handover/receipt by the Cashier. */
  waiterPaymentCollection?: WaiterPaymentCollection | null;
  /** If set, this table is physically joined to the given primary table (merged reservation / big party). */
  mergedInto?: string;
  /** Optional audit trail when an active order was moved here from another table. */
  lastMoveNote?: string;
  lastMovedFrom?: string;
  lastMovedAt?: number;
  lastMovedBy?: string;
  x?: number;
  y?: number;
  shape?: 'square' | 'round' | 'rectangle';
};

export type OrderItem = {
  id: string;
  name: string;
  price: number;
  qty: number;
  notes?: string;
  completed: boolean;
  station?: 'main' | 'juice';
  prepTimeMin?: number;
  itemStatus?: 'pending' | 'cooking' | 'ready' | 'served';
  readyAt?: number;
  servedAt?: number;
};

export type StationKotDeliveryInfo = {
  status: 'queued' | 'sent_to_agent' | 'printed' | 'retrying' | 'failed';
  ackAt?: number;
  printer?: string;
  pcName?: string;
  error?: string;
  updatedAt?: number;
};

export type TicketKotDelivery = {
  serverAckAt?: number;
  main?: StationKotDeliveryInfo;
  juice?: StationKotDeliveryInfo;
};

export type StationStatusMap = {
  main?: 'pending' | 'cooking' | 'ready' | 'served';
  juice?: 'pending' | 'cooking' | 'ready' | 'served';
};

export type FoodReadyAlert = {
  id: string;
  ticketId: string;
  tableId: string;
  tableName: string;
  server?: string;
  serverId?: string;
  station: 'main' | 'juice' | 'all';
  stationLabel: string;
  itemsSummary: string;
  time: number;
  type?: 'ready' | 'cooking_started' | 'item_ready';
  singleItemName?: string;
  estimatedMinutes?: number;
};

export type PendingFloorOrderAlert = {
  id: string;
  orderId: string;
  orderNumber: string;
  floor: string;
  tableId: string;
  tableName: string;
  customerName: string;
  customerPhone: string;
  total: number;
  itemsCount: number;
  itemsSummary: string;
  time: number;
};

export type BeverageOrderAlert = {
  id: string;
  tableId: string;
  tableName: string;
  floor: string;
  server?: string;
  items: { name: string; qty: number; menuItemId?: string }[];
  itemsSummary: string;
  time: number;
  status: 'pending' | 'served' | 'dismissed';
};

export type TableMoveLog = {
  id: string;
  fromTableId: string;
  fromTableName: string;
  fromFloor?: string;
  toTableId: string;
  toTableName: string;
  toFloor?: string;
  note: string;
  movedBy: string;
  movedByRole?: string;
  server?: string;
  activeTicketsCount: number;
  ticketIds?: string[];
  itemsCount: number;
  billTotal: number;
  timestamp: number;
};

export type TableMoveAlert = {
  id: string;
  logId: string;
  fromTableId: string;
  fromTableName: string;
  fromFloor?: string;
  toTableId: string;
  toTableName: string;
  toFloor?: string;
  note: string;
  movedBy: string;
  movedByRole?: string;
  activeTicketsCount: number;
  itemsCount: number;
  billTotal: number;
  time: number;
};

export type CancelledOrderItem = {
  id: string;
  name: string;
  qty: number;
  price: number;
  lineTotal: number;
  station?: 'main' | 'juice';
  notes?: string;
  itemStatus?: string;
};

export type CancelledOrderLog = {
  id: string;
  ticketId: string;
  orderNumber?: string;
  tableId: string;
  tableName: string;
  floor?: string;
  orderType: 'dine-in' | 'takeaway' | 'delivery';
  server: string;
  cancelledBy: string;
  cancelledByRole?: string;
  reason: string;
  source:
  | 'cancel_ticket'
  | 'cancel_item'
  | 'order_taker_cancel'
  | 'pos_cart_remove'
  | 'release_table'
  | 'purge_all'
  | 'removed_at_billing'
  | 'void_invoice'
  | 'sales_return'
  | 'online_order_cancel';
  roundNumber?: number;
  isAddOn?: boolean;
  ticketStatusAtCancel?: string;
  items: CancelledOrderItem[];
  totalQty: number;
  totalAmount: number;
  timePlaced: number;
  cancelledAt: number;
};

export type OrderCancelledAlert = {
  id: string;
  logId: string;
  ticketId: string;
  tableId: string;
  tableName: string;
  floor?: string;
  cancelledBy: string;
  cancelledByRole?: string;
  reason: string;
  source: CancelledOrderLog['source'];
  itemsSummary: string;
  totalQty: number;
  totalAmount: number;
  time: number;
};

export type TicketCancelOptions = {
  reason?: string;
  cancelledBy?: string;
  cancelledByRole?: string;
  source?: CancelledOrderLog['source'];
  isSettlementCleanup?: boolean;
};

export type OnlineOrderItem = {
  id: string;
  name: string;
  unitPrice: number;
  price?: number;
  qty: number;
  quantity?: number;
  totalPrice?: number;
  selectedVariant?: string;
  station?: string;
  notes?: string;
};

export type OnlineOrder = {
  id: string;
  orderNumber: string;
  source?: 'mobile_app' | 'digital_menu' | 'pos' | string;
  orderType: 'dine_in' | 'takeaway' | 'delivery';
  status: 'PENDING' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'READY_FOR_PICKUP' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'SERVED' | 'CANCELLED';
  floor?: string;
  seatingType?: string;
  tableId?: string;
  tableName?: string;
  cabinNumber?: string;
  roundNumber?: number;
  isAddOn?: boolean;
  assignedWaiter?: string;
  managerNotes?: string;
  customer?: {
    id?: string;
    name: string;
    phone: string;
    address?: string;
  };
  items: OnlineOrderItem[];
  subtotal: number;
  deliveryFee?: number;
  tax?: number;
  total: number;
  paymentMethod?: string;
  riderName?: string;
  riderPhone?: string;
  estimatedDeliveryMinutes?: number;
  createdAt?: number;
  updatedAt?: number;
};

export type Ticket = {
  id: string;
  orderId?: string;
  orderNumber?: string;
  tableId: string;
  tableName: string;
  server: string;
  serverId?: string;
  orderTakenBy?: string;
  invoiceNumber?: string;
  timePlaced: number;
  cookingStartedAt?: number;
  readyAt?: number;
  estimatedPrepTime?: number;
  status: 'pending' | 'cooking' | 'ready' | 'served';
  items: OrderItem[];
  isAddOn?: boolean;
  roundNumber?: number;
  notes?: string;
  stationStatuses?: StationStatusMap;
  lastMovedAt?: number;
  movedFromTableId?: string;
  itemsUpdatedAt?: number;
  isMinusKot?: boolean;
  kotType?: 'NEW' | 'ADD' | 'MINUS';
  isSettled?: boolean;
  settledAt?: number;
  settledTableId?: string;
  unifiedOrderSeq?: number;
  kitchenKotSeq?: number;
  juiceKotSeq?: number;
  kotShiftId?: string;
  kotDelivery?: TicketKotDelivery;
};

export type PendingTakeawayOrder = {
  id: string;
  orderSeq?: number;
  customerName: string;
  customerPhone?: string;
  customerId?: string;
  items: OrderItem[];
  subTotal: number;
  discount: number;
  extraCharge?: number;
  extraChargeReason?: string;
  tax: number;
  /** Card-only PRA Tax portion included in `tax` & `total` (e.g. 8% on Card payment). */
  praTax?: number;
  praTaxRate?: number;
  praTaxLabel?: string;
  serviceCharge?: number;
  total: number;
  notes?: string;
  server?: string;
  cashier?: string;
  status: 'kot_pending' | 'billed' | 'settled' | 'cancelled';
  hasKotSent: boolean;
  isBillPrinted: boolean;
  pendingBillId?: string;
  ticketIds: string[];
  createdAt: number;
  updatedAt: number;
  settledAt?: number;
  settledInvoiceId?: string;
};

export type MenuVariant = {
  name: string;
  price: number;
};

export type ComboItem = {
  menuItemId: string;
  name: string;
  qty: number;
  price?: number;
  variantName?: string;
};

export type MenuItemBeverageHandling = 'juice_bar_prepared' | 'chiller_drink' | 'extras_store' | 'kitchen_dish';

export type MenuItem = {
  id: string;
  name: string;
  urduName?: string;
  price: number;
  category: string;
  region?: string;
  variants?: MenuVariant[];
  station?: 'main' | 'juice';
  /** Separates Juice Bar prepared drinks (e.g. Mint Margarita) from Floor Chiller cold drinks & Extras Store */
  beverageHandling?: MenuItemBeverageHandling;
  prepTimeMin?: number; // Cooking / preparation time in minutes
  available?: boolean;
  stock?: number;
  // Option 3: Image & Visuals
  imageUri?: string;
  description?: string;
  badge?: string; // e.g., 'Chef Special', 'Best Seller', 'Family Deal', 'Discount 20%'
  // Option 4: Inventory, Cost & Profit Margin Tracking
  costPrice?: number;
  trackStock?: boolean;
  stockQty?: number;
  lowStockThreshold?: number;
  // Option 5: Deals & Combo Packs
  isDeal?: boolean;
  dealItems?: ComboItem[];
  dealOriginalPrice?: number;
};

export type CustomerTier = 'Regular' | 'Silver' | 'Gold' | 'VIP';

export type Customer = {
  id: string;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  tier?: CustomerTier;
  notes?: string;
  tags?: string[];
  totalOrders: number;
  totalSpent: number;
  loyaltyPoints?: number;
  firstVisit?: number;
  lastVisit?: number;
  favoriteDishes?: string[];
  createdAt?: number;
  updatedAt?: number;
};

export type ItemFeedback = {
  itemId: string;
  itemName: string;
  rating: number; // 1 to 5 stars
  tags?: string[]; // e.g. ['Delicious', 'Served Hot', 'Too Spicy', etc.]
  comment?: string;
};

export type InvoiceFeedback = {
  id: string;
  invoiceId: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  overallRating: number; // 1 to 5 stars
  serviceRating?: number; // 1 to 5 stars
  ambianceRating?: number; // 1 to 5 stars
  items: ItemFeedback[];
  generalComments?: string;
  createdAt: number;
  status?: 'published' | 'reviewed';
};

export type ReferenceHead = {
  id: string;
  name: string;
  roleOrRelation?: string;
  phone?: string;
  notes?: string;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
  createdBy?: string;
};

export type Payment = {
  type: 'cash' | 'card' | 'online' | 'reference' | 'staff_khata' | 'supplier_khata' | 'customer_khata';
  amount: number;
  tendered?: number;
  change?: number;
};

export * from '../types/returns';

export type Invoice = {
  id: string;
  shiftId?: string;
  invoiceSeq?: number;
  dailyInvoiceNumber?: string;
  kotNumbers?: string[];
  kotNumber?: string;
  orderType: 'dine-in' | 'takeaway' | 'delivery';
  tableId?: string;
  tableName?: string;
  customer?: Customer;
  server: string;
  orderTakenBy?: string;
  cashier?: string;
  timePlaced: number;
  timeSettled: number;
  items: OrderItem[];
  subTotal: number;
  discount: number;
  discountEventId?: string;
  discountEventTitle?: string;
  tax: number;
  /** Card-only PRA Tax portion included in `tax` & `total` (e.g. 8% on Card payment). */
  praTax?: number;
  praTaxRate?: number;
  praTaxLabel?: string;
  serviceCharge?: number;
  extraCharge?: number;
  extraChargeReason?: string;
  roundOff?: number;
  total: number;
  payments: Payment[];
  tenderedAmount?: number;
  changeReturned?: number;
  status?: 'settled' | 'voided' | 'refunded' | 'unpaid';
  isUnpaidBill?: boolean;
  /** Sitting anchor timestamp from table.occupiedSince (used for server-side double-settle lock). */
  tableOccupiedSince?: number;
  /** Waiter handover collection ID if collected by Order Taker before cashier receive. */
  waiterPayId?: string;
  /** Split bill markers when a single table sitting produces multiple partial invoices. */
  isSplitBill?: boolean;
  splitBillPart?: number;
  /** Anti-fraud telemetry captured when bill was finalized. */
  tempBillPrintedTotal?: number;
  fraudFlags?: string[];
  fraudAuthBy?: string;
  /** Master Admin explicit override audit metadata when modifying a closed-shift invoice. */
  closedShiftOverrideAuthorized?: boolean;
  closedShiftOverrideBy?: string;
  closedShiftOverrideAt?: number;
  closedShiftAdjustmentDate?: string;
  closedShiftOriginalId?: string;
  // Staff Khata / Employee Purchase Account billing (included in sales, debited directly to Staff Ledger)
  staffAccountId?: string;
  staffAccountName?: string;
  staffAccountRole?: string;
  staffAccountNote?: string;
  // Supplier Khata / Contra Food Adjustment (deducted from Supplier Payable, zero Drawer Cash impact)
  supplierAccountId?: string;
  supplierAccountName?: string;
  supplierAccountNote?: string;
  // Customer Khata / Udhaar Receivable (added to Customer Ledger Due, zero Drawer Cash impact)
  customerKhataId?: string;
  customerKhataName?: string;
  customerKhataPhone?: string;
  customerKhataNote?: string;
  // Reference / Owner / Management Account billing (legacy archival — pending until Admin marks paid)
  referenceHeadId?: string;
  referenceHeadName?: string;
  referencePaymentStatus?: 'pending' | 'paid';
  referenceNote?: string;
  referencePaidAt?: number;
  referencePaidBy?: string;
  referencePaidMethod?: 'cash' | 'card' | 'online' | 'adjustment';
  referencePaidNote?: string;
  voidReason?: string;
  voidedAt?: number;
  voidedBy?: string;
  notes?: string;
  packagingNotes?: string;
  refundAmount?: number;
  returnStatus?: 'none' | 'partial' | 'full';
  returnIds?: string[];
  feedback?: InvoiceFeedback;
  feedbackSubmitted?: boolean;
  pendingTakeawayId?: string;
  updatedAt?: number;
  editedAt?: number;
  editedBy?: string;
  editReason?: string;
  editHistory?: {
    editedAt: number;
    editedBy: string;
    reason?: string;
    prevTotal: number;
    nextTotal: number;
  }[];
};

export type StaffRole = 'Admin' | 'Manager' | 'Floor Manager' | 'Cashier' | 'cashier' | 'Waiter' | 'Kitchen' | 'JuiceBar' | 'Playland' | string;
export type StaffShift = 'Morning' | 'Evening' | 'Night';
export type StaffStatus = 'Active' | 'On Leave' | 'Inactive';

export type StaffAttendanceStatus = 'Present' | 'Absent' | 'Late' | 'Half Day' | 'On Leave';

export type AttendanceRecord = {
  id: string;
  staffId: string;
  staffName: string;
  date: string; // YYYY-MM-DD
  checkIn?: string; // e.g. "09:00 AM"
  checkOut?: string; // e.g. "06:00 PM"
  status: StaffAttendanceStatus;
  overtimeHours?: number; // e.g. 2
  lateMinutes?: number; // e.g. 15
  notes?: string;
  recordedAt: number;
};

export type SalaryPayment = {
  id: string;
  staffId: string;
  staffName: string;
  month: string; // e.g. "2026-10"
  paymentDate: string; // YYYY-MM-DD
  baseSalary: number;
  bonusAmount: number;
  deductionAmount: number;
  advanceDeduction: number;
  overtimeAmount: number;
  netPaid: number;
  paymentMethod: 'cash' | 'bank' | 'online';
  status: 'Paid' | 'Pending';
  notes?: string;
  voucherNumber?: string;
  paidAt: number;
};

export type StaffLedgerEntryType =
  | 'advance'
  | 'staff_purchase'
  | 'bonus'
  | 'fine_deduction'
  | 'advance_repayment'
  | 'salary_paid'
  | 'salary_advance_adjusted';

export type StaffLedgerEntry = {
  id: string;
  staffId: string;
  staffName: string;
  entryType: StaffLedgerEntryType;
  amount: number;
  paymentMethod: 'cash' | 'bank' | 'online';
  entryDate: string; // YYYY-MM-DD
  entryTime?: string; // HH:mm
  month: string; // YYYY-MM
  note?: string;
  recordedBy?: string;
  voucherNumber?: string;
  linkedSalaryId?: string;
  linkedExpenseId?: string;
  linkedInvoiceId?: string;
  itemsSummary?: string;
  createdAt: number;
  updatedAt?: number;
};

export type StaffMember = {
  id: string;
  /** Timestamp of latest profile edit so newer name/username/PIN/role edits always win over stale client syncs */
  updatedAt?: number;
  /** Whether this employee is allowed to sign in to the POS / System (false for HR/Attendance-only staff like sweepers, helpers, dishwashers). */
  hasSystemAccess?: boolean;
  /** Unique Login ID / Username for independent per-account sign-in (e.g. "master", "ordertaker1"). */
  username?: string;
  name: string;
  phone: string;
  role: StaffRole;
  pin: string;
  status: StaffStatus;
  shift: StaffShift;
  joinedDate?: string;
  assignedZone?: string;
  assignedZones?: string[];
  customRoleId?: string;
  /** Per-staff / per-cashier individual permission overrides (layered on top of assigned role). */
  permissionOverrides?: Partial<RolePermissions>;
  // Detailed Employee & Payroll Profiles
  cnic?: string;
  designation?: string;
  monthlySalary?: number;
  hourlyRate?: number;
  emergencyContact?: string;
  address?: string;
  bankAccountDetails?: string;
  /** Per-account max concurrent devices override. Leave undefined or 0 to follow Global Settings default (1). */
  maxConcurrentDevices?: number;
};

export type StaffSession = {
  sessionId: string;
  staffId: string;
  username?: string;
  staffName: string;
  role: string;
  deviceId: string;
  deviceName?: string;
  platform: string;
  loginTime: number;
  lastActiveTime: number;
};

export type RevokedSessionRecord = {
  sessionId: string;
  deviceId: string;
  staffId: string;
  staffName: string;
  timestamp: number;
  reason: string;
};

export type Reservation = {
  id: string;
  tableId: string;
  tableName: string;
  /** Floor where this reservation / group arrangement is hosted (e.g. "Rooftop"). */
  floor?: string;
  /** Extra available tables merged with the primary table for large parties. */
  linkedTableIds?: string[];
  bookingType?: 'regular' | 'group_event';
  occasion?: string;
  arrangementStyle?: string;
  advanceDeposit?: number;
  perHeadBudget?: number;
  extraChairsNeeded?: number;
  isFullFloor?: boolean;
  customerName: string;
  phone: string;
  guestsCount: number;
  reservationDate: string; // YYYY-MM-DD
  timeSlot: string; // e.g. "08:00 PM"
  status: 'confirmed' | 'seated' | 'completed' | 'cancelled';
  notes?: string;
  createdAt: number;
  updatedAt?: number;
  seatedAt?: number;
};

export type Floor = {
  id: string;
  name: string;
  shortCode: string;
  prefix: string;
  color: string;
  icon: string;
  description?: string;
  order?: number;
};

type RestaurantState = {
  tables: Table[];
  deletedTableIds?: string[];
  deletedFloorIds?: string[];
  tickets: Ticket[];
  deletedTicketIds?: string[];
  invoices: Invoice[];
  customers: Customer[];
  staff: StaffMember[];
  menuItems: MenuItem[];
  hasClearedLegacyDummyMenu?: boolean;
  dummyPurgeVersion?: number;
  staffSeedVersion?: number;
  categories: string[];
  regions: string[];
  zones: string[];
  floors: Floor[];
  reservations: Reservation[];
  onlineOrders: OnlineOrder[];
  pendingFloorOrderAlert?: PendingFloorOrderAlert | null;
  lastBeverageOrderAlert?: BeverageOrderAlert | null;
  lastBillPaidAlert?: { id?: string; tableId: string; tableName: string; billTotal: number; time: number } | null;
  lastFoodReadyAlert?: FoodReadyAlert | null;
  foodReadyAlerts?: FoodReadyAlert[];
  tableMoveLogs: TableMoveLog[];
  cancelledOrderLogs: CancelledOrderLog[];
  lastTableMoveAlert?: TableMoveAlert | null;
  lastOrderCancelledAlert?: OrderCancelledAlert | null;

  confirmOnlineOrder: (orderId: string, assignedWaiter?: string) => Promise<void>;
  rejectOnlineOrder: (orderId: string, reason?: string) => Promise<void>;
  clearPendingFloorOrderAlert: (orderId?: string) => void;
  clearBeverageOrderAlert: (alertId?: string) => void;
  clearTableMoveAlert: (alertId?: string) => void;
  clearOrderCancelledAlert: (alertId?: string) => void;

  placeOrder: (
    tableId: string,
    serverName: string,
    items: { item: MenuItem; qty: number; notes?: string }[],
    isAddOn?: boolean,
    serverId?: string,
    orderNotes?: string,
    customTableName?: string,
    options?: {
      explicitTicketId?: string;
      unifiedOrderSeq?: number;
      orderTakenBy?: string;
      invoiceNumber?: string;
      exactTableOrders?: OrderItem[];
      exactTableSubTotal?: number;
      skipSync?: boolean;
    }
  ) => void;
  pendingTakeaways: PendingTakeawayOrder[];
  upsertPendingTakeaway: (entry: PendingTakeawayOrder, options?: { skipSync?: boolean }) => void;
  settlePendingTakeaway: (id: string, invoiceId?: string) => void;
  cancelPendingTakeaway: (id: string) => void;
  startCookingTicket: (ticketId: string, station?: 'main' | 'juice') => void;
  markItemReady: (ticketId: string, itemId: string, station?: 'main' | 'juice') => void;
  markItemServed: (ticketId: string, itemId: string, station?: 'main' | 'juice') => void;
  toggleTicketItem: (ticketId: string, itemId: string) => void;
  bumpTicket: (ticketId: string, station?: 'main' | 'juice') => void;
  updateTicketStatus: (ticketId: string, status: Ticket['status'], station?: 'main' | 'juice') => void;
  serveTableTickets: (tableId: string) => void;
  markTableBilled: (
    tableId: string,
    invoiceId?: string,
    updatedOrders?: OrderItem[],
    updatedBillTotal?: number,
    extraCharge?: number,
    extraChargeReason?: string
  ) => void;
  reconcileTableCartItems: (
    tableId: string,
    finalCart: OrderItem[],
    finalSubTotal: number,
    minusItems?: { id: string; name: string; qty: number }[],
    options?: { skipSync?: boolean }
  ) => void;
  recordWaiterPaymentCollection: (payload: Omit<WaiterPaymentCollection, 'id' | 'collectedAt' | 'status'>) => void;
  cancelWaiterPaymentCollection: (tableId: string) => void;
  clearBillPaidAlert: (tableIdOrName?: string) => void;
  clearFoodReadyAlert: (alertIdOrTableId?: string) => void;
  settleBill: (tableId: string) => void;
  dismissTicket: (ticketId: string, options?: TicketCancelOptions) => void;
  cancelTicketItem: (ticketId: string, itemId: string, options?: TicketCancelOptions & { qty?: number }) => void;
  clearTableTickets: (tableId: string, options?: TicketCancelOptions) => void;
  clearAllOldTickets: (options?: TicketCancelOptions) => void;
  logCancelledPunchedItems: (entry: Omit<CancelledOrderLog, 'id' | 'cancelledAt'>) => void;
  transferTable: (fromTableId: string, toTableId: string, note?: string, movedBy?: string) => void;
  mergeTables: (primaryTableId: string, secondaryTableId: string) => void;
  assignTableServer: (tableId: string, serverName: string) => void;
  addReservation: (res: Omit<Reservation, 'id' | 'createdAt' | 'status'> & { status?: Reservation['status'] }) => void;
  updateReservation: (id: string, updates: Partial<Reservation>) => void;
  cancelReservation: (id: string) => void;
  seatReservation: (reservationId: string) => void;
  addMenuItem: (item: Omit<MenuItem, 'id'>) => void;
  updateMenuItem: (id: string, item: Partial<Omit<MenuItem, 'id'>>) => void;
  deleteMenuItem: (id: string) => void;
  adjustMenuItemStock: (id: string, deltaOrQuantity: number, mode?: 'set' | 'add') => void;
  addCategory: (categoryName: string) => void;
  deleteCategory: (categoryName: string) => void;
  addRegion: (regionName: string) => void;
  updateRegion: (oldName: string, newName: string) => void;
  deleteRegion: (regionName: string) => void;
  restoreDefaultRestaurantMenu: () => void;
  addTable: (table: Omit<Table, 'id' | 'status'> & { status?: Table['status'] }) => void;
  addTablesBulk: (tables: (Omit<Table, 'id' | 'status'> & { status?: Table['status'] })[]) => void;
  updateTable: (id: string, table: Partial<Omit<Table, 'id'>>, options?: { skipSync?: boolean }) => void;
  deleteTable: (id: string) => void;
  addFloor: (floor: Omit<Floor, 'id'>) => void;
  updateFloor: (id: string, updates: Partial<Omit<Floor, 'id'>>) => void;
  deleteFloor: (id: string, cascadeDeleteTables?: boolean) => void;
  addZone: (zoneName: string) => void;
  deleteZone: (zoneName: string) => void;
  salesReturns: SalesReturn[];
  saveInvoice: (invoice: Invoice) => void;
  updateInvoice: (
    invoiceId: string,
    patch: {
      items?: OrderItem[];
      discount?: number;
      tax?: number;
      serviceCharge?: number;
      extraCharge?: number;
      extraChargeReason?: string;
      payments?: Payment[];
      tableName?: string;
      orderType?: 'dine-in' | 'takeaway' | 'delivery';
      cashier?: string;
      server?: string;
      orderTakenBy?: string;
      notes?: string;
      customer?: Customer;
      status?: 'settled' | 'voided' | 'refunded' | 'unpaid';
      isUnpaidBill?: boolean;
      timeSettled?: number;
      staffAccountId?: string;
      staffAccountName?: string;
      staffAccountRole?: string;
      staffAccountNote?: string;
      editReason?: string;
      closedShiftOverride?: {
        authorized: boolean;
        by: string;
        originalShiftId: string;
        adjustmentDate: string;
      };
    },
    editedBy?: string
  ) => Invoice | null;
  voidInvoice: (
    invoiceId: string,
    reason?: string,
    voidedBy?: string,
    closedShiftOverride?: {
      authorized: boolean;
      by: string;
      originalShiftId: string;
      adjustmentDate: string;
    }
  ) => void;
  deleteInvoice: (invoiceId: string) => void;
  /** Removes a locally optimistic duplicate invoice rejected by the server double-settle lock. */
  removeRejectedInvoice: (invoiceId: string) => void;
  processSalesReturn: (input: Omit<SalesReturn, 'id' | 'returnedAt' | 'status'> & { id?: string }) => { ok: true; id: string } | { ok: false; error: string };
  cancelSalesReturn: (returnId: string, by: string) => void;
  addCustomer: (customer: Omit<Customer, 'id' | 'totalOrders' | 'totalSpent'>) => void;
  updateCustomer: (id: string, customer: Partial<Customer>) => void;
  deleteCustomer: (id: string) => void;
  // Reference Heads (Owner / Partner / VIP Reference Accounts)
  referenceHeads: ReferenceHead[];
  addReferenceHead: (head: { name: string; roleOrRelation?: string; phone?: string; notes?: string; isActive?: boolean; createdBy?: string }) => ReferenceHead;
  updateReferenceHead: (id: string, patch: Partial<Omit<ReferenceHead, 'id' | 'createdAt'>>) => void;
  deleteReferenceHead: (id: string) => void;
  markReferenceInvoicePaid: (
    invoiceId: string,
    opts?: {
      paidMethod?: 'cash' | 'card' | 'online' | 'adjustment';
      paidNote?: string;
      paidBy?: string;
    }
  ) => Invoice | null;
  markReferenceInvoicePending: (invoiceId: string, by?: string) => Invoice | null;
  feedbacks: InvoiceFeedback[];
  addFeedback: (feedback: Omit<InvoiceFeedback, 'id' | 'createdAt'>) => void;
  deleteFeedback: (id: string) => void;
  addStaff: (staff: Omit<StaffMember, 'id'>) => StaffMember;
  updateStaff: (id: string, staff: Partial<Omit<StaffMember, 'id'>>) => void;
  deleteStaff: (id: string) => void;
  // Attendance & Payroll
  attendance: AttendanceRecord[];
  salaryPayments: SalaryPayment[];
  staffLedgerEntries: StaffLedgerEntry[];
  markAttendance: (recordOrList: Omit<AttendanceRecord, 'id' | 'recordedAt'> | Omit<AttendanceRecord, 'id' | 'recordedAt'>[]) => void;
  deleteAttendanceRecord: (id: string) => void;
  recordSalaryPayment: (payment: Omit<SalaryPayment, 'id' | 'paidAt' | 'voucherNumber'>) => SalaryPayment;
  deleteSalaryPayment: (id: string) => void;
  recordStaffLedgerEntry: (
    entry: Omit<StaffLedgerEntry, 'id' | 'createdAt' | 'updatedAt' | 'month' | 'voucherNumber'> & {
      month?: string;
      voucherNumber?: string;
      skipAutoExpense?: boolean;
    }
  ) => StaffLedgerEntry;
  deleteStaffLedgerEntry: (id: string) => void;
  onlineFeedbackUrl?: string;
  setOnlineFeedbackUrl: (url: string) => void;
  activeStaffSessions: StaffSession[];
  revokedSessions?: Record<string, RevokedSessionRecord>;
  revokedDeviceIds?: Record<string, { sessionId?: string; staffId?: string; staffName: string; timestamp: number; reason: string }>;
  forceLogoutAll?: { timestamp: number; exceptSessionId?: string; exceptDeviceId?: string; reason: string } | null;
  operationalDayStartAt?: number;
  invoiceSequenceState?: {
    dayStartAt: number;
    lastSeq: number;
    lastPendingSeq?: number;
    pendingByTableId: Record<string, number>;
  };
  allocateNextInvoiceSeq: (opts?: { tableId?: string; isPendingBill?: boolean; isKot?: boolean; preferredSeq?: number }) => {
    seq: number;
    dailyInvoiceNumber: string;
    id: string;
  };
  startNewDayReset: (dayStartAt?: number) => number;
  registerStaffSession: (
    session: Omit<StaffSession, 'loginTime' | 'lastActiveTime'>,
    maxAllowed?: number,
    autoKick?: boolean
  ) => { allowed: boolean; kickedCount: number; kickedSessions: StaffSession[]; activeDevices?: StaffSession[] };
  unregisterStaffSession: (sessionId?: string, deviceId?: string) => void;
  terminateStaffSession: (sessionId: string, reason?: string) => void;
  terminateAllStaffSessions: (exceptSessionId?: string, exceptDeviceId?: string, reason?: string) => number;
  clearStaffSessions: (staffId?: string) => void;
  syncFromServer: (remoteState: Partial<RestaurantState>) => void;
};

export const INITIAL_FLOORS: Floor[] = [
  {
    id: 'fl-gf',
    name: 'Ground Floor',
    shortCode: 'GF',
    prefix: 'GF-',
    color: '#1976D2',
    icon: 'restaurant-outline',
    description: '',
    order: 1,
  },
  {
    id: 'fl-rt',
    name: 'Rooftop',
    shortCode: 'RT',
    prefix: 'R',
    color: '#E65100',
    icon: 'moon-outline',
    description: 'Open-air BBQ & Sky Majlis',
    order: 2,
  },
  {
    id: 'fl-1795684812562-f3w',
    name: 'Family Floor',
    shortCode: 'FA',
    prefix: 'FA',
    color: '#1976D2',
    icon: 'business-outline',
    description: '',
    order: 3,
  },
  {
    id: 'fl-1795685577395-254',
    name: 'Party Hall',
    shortCode: 'PA',
    prefix: 'PA',
    color: '#6A1B9A',
    icon: 'restaurant-outline',
    description: '',
    order: 4,
  },
];

// Canonical Sultan Restaurant 4-Floor, 63-Unit Seating Layout
const INITIAL_TABLES: Table[] = [
  // Rooftop (16 Units: R-M-01..R-M-06 Majlis, R-07..R-16 Tables)
  { id: 't-1795680804698-0-e3uz', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'majlis', cabinNumber: 'R-M-01', name: 'R-M-01', seats: 6, status: 'available' },
  { id: 't-1795680804698-1-dpau', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'majlis', cabinNumber: 'R-M-02', name: 'R-M-02', seats: 6, status: 'available' },
  { id: 't-1795680804698-2-iiig', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'majlis', cabinNumber: 'R-M-03', name: 'R-M-03', seats: 6, status: 'available' },
  { id: 't-1795680804698-3-hlck', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'majlis', cabinNumber: 'R-M-04', name: 'R-M-04', seats: 6, status: 'available' },
  { id: 't-1795680804698-4-10tx', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'majlis', cabinNumber: 'R-M-05', name: 'R-M-05', seats: 6, status: 'available' },
  { id: 't-1795680804698-5-1ven', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'majlis', cabinNumber: 'R-M-06', name: 'R-M-06', seats: 10, status: 'available' },
  { id: 't-1795680864962-0-pte7', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-07', seats: 4, status: 'available' },
  { id: 't-1795680864962-1-ltml', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-08', seats: 4, status: 'available' },
  { id: 't-1795680864962-2-ip4r', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-09', seats: 4, status: 'available' },
  { id: 't-1795680864962-3-zekl', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-10', seats: 4, status: 'available' },
  { id: 't-1795680864962-4-jcbg', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-11', seats: 4, status: 'available' },
  { id: 't-1795680864962-5-4aq3', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-12', seats: 4, status: 'available' },
  { id: 't-1795680864962-6-2e2r', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-13', seats: 4, status: 'available' },
  { id: 't-1795680864962-7-buur', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-14', seats: 4, status: 'available' },
  { id: 't-1795680864962-8-jp45', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-15', seats: 4, status: 'available' },
  { id: 't-1795680864962-9-m3is', floor: 'Rooftop', zone: 'Rooftop', seatingType: 'tables', name: 'R-16', seats: 4, status: 'available' },

  // Ground Floor (16 Units: G-01..G-05 Sofas, G-06..G-10 Tables, G-M-11..G-M-16 Majlis)
  { id: 't-1795682315689-0-oeje', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'couches', name: 'G-01', seats: 4, status: 'available' },
  { id: 't-1795682315689-1-tkdo', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'couches', name: 'G-02', seats: 4, status: 'available' },
  { id: 't-1795682315689-2-q7m0', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'couches', name: 'G-03', seats: 4, status: 'available' },
  { id: 't-1795682315689-3-qcb4', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'couches', name: 'G-04', seats: 4, status: 'available' },
  { id: 't-1795682315689-4-mdeb', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'couches', name: 'G-05', seats: 4, status: 'available' },
  { id: 't-1795682315689-5-n98v', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'tables', name: 'G-06', seats: 4, status: 'available' },
  { id: 't-1795682315689-6-0a82', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'tables', name: 'G-07', seats: 4, status: 'available' },
  { id: 't-1795682315689-7-io4e', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'tables', name: 'G-08', seats: 4, status: 'available' },
  { id: 't-1795682315689-8-3xft', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'tables', name: 'G-09', seats: 4, status: 'available' },
  { id: 't-1795682315689-9-zz7k', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'tables', name: 'G-10', seats: 4, status: 'available' },
  { id: 't-1795682315689-10-beqw', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'majlis', cabinNumber: 'G-M-11', name: 'G-M-11', seats: 6, status: 'available' },
  { id: 't-1795682315689-11-dm4u', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'majlis', cabinNumber: 'G-M-12', name: 'G-M-12', seats: 6, status: 'available' },
  { id: 't-1795682315689-12-fcgs', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'majlis', cabinNumber: 'G-M-13', name: 'G-M-13', seats: 6, status: 'available' },
  { id: 't-1795682315689-13-k088', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'majlis', cabinNumber: 'G-M-14', name: 'G-M-14', seats: 6, status: 'available' },
  { id: 't-1795682315689-14-22rh', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'majlis', cabinNumber: 'G-M-15', name: 'G-M-15', seats: 6, status: 'available' },
  { id: 't-1795682315689-15-cwiq', floor: 'Ground Floor', zone: 'Ground Floor', seatingType: 'majlis', cabinNumber: 'G-M-16', name: 'G-M-16', seats: 6, status: 'available' },

  // Family Floor (25 Units: F-01..F-05 Sofas, F-06..F-10 Tables, F-C-11..F-C-17 2-Seater Tables, F-M-18..F-M-25 Majlis)
  { id: 't-1795684898082-0-c43f', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'couches', name: 'F-01', seats: 4, status: 'available' },
  { id: 't-1795684898082-1-8y57', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'couches', name: 'F-02', seats: 4, status: 'available' },
  { id: 't-1795684898082-2-71c8', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'couches', name: 'F-03', seats: 4, status: 'available' },
  { id: 't-1795684898082-3-7u0o', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'couches', name: 'F-04', seats: 4, status: 'available' },
  { id: 't-1795684898082-4-q748', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'couches', name: 'F-05', seats: 4, status: 'available' },
  { id: 't-1795684898082-5-n92t', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-06', seats: 4, status: 'available' },
  { id: 't-1795684898082-6-6w27', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-07', seats: 4, status: 'available' },
  { id: 't-1795684898082-7-fo87', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-08', seats: 4, status: 'available' },
  { id: 't-1795684898082-8-1jyb', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-09', seats: 4, status: 'available' },
  { id: 't-1795684898082-9-w035', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-10', seats: 4, status: 'available' },
  { id: 't-1795684898082-10-0ajv', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-C-11', seats: 2, status: 'available' },
  { id: 't-1795684898082-11-5vkm', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-C-12', seats: 2, status: 'available' },
  { id: 't-1795684898082-12-3bz7', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-C-13', seats: 2, status: 'available' },
  { id: 't-1795684898082-13-9xn2', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-C-14', seats: 2, status: 'available' },
  { id: 't-1795684898082-14-8mw4', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-C-15', seats: 2, status: 'available' },
  { id: 't-1795684898082-15-x35d', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-C-16', seats: 2, status: 'available' },
  { id: 't-1795684898082-16-v3ca', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'tables', name: 'F-C-17', seats: 2, status: 'available' },
  { id: 't-1795684898082-17-oy96', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'majlis', cabinNumber: 'F-M-18', name: 'F-M-18', seats: 6, status: 'available' },
  { id: 't-1795684898082-18-cg1e', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'majlis', cabinNumber: 'F-M-19', name: 'F-M-19', seats: 6, status: 'available' },
  { id: 't-1795684898082-19-p5uj', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'majlis', cabinNumber: 'F-M-20', name: 'F-M-20', seats: 6, status: 'available' },
  { id: 't-1795684898082-20-gxcn', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'majlis', cabinNumber: 'F-M-21', name: 'F-M-21', seats: 6, status: 'available' },
  { id: 't-1795684898082-21-1w0l', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'majlis', cabinNumber: 'F-M-22', name: 'F-M-22', seats: 6, status: 'available' },
  { id: 't-1795684898082-22-xk9k', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'majlis', cabinNumber: 'F-M-23', name: 'F-M-23', seats: 6, status: 'available' },
  { id: 't-1795684898082-23-pfw8', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'majlis', cabinNumber: 'F-M-24', name: 'F-M-24', seats: 6, status: 'available' },
  { id: 't-1795684898082-24-ihzu', floor: 'Family Floor', zone: 'Family Floor', seatingType: 'majlis', cabinNumber: 'F-M-25', name: 'F-M-25', seats: 6, status: 'available' },

  // Party Hall (6 Units: P-01..P-06 Tables)
  { id: 't-1795685616203-0-kx93', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-01', seats: 4, status: 'available' },
  { id: 't-1795685616203-1-7o3e', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-02', seats: 4, status: 'available' },
  { id: 't-1795685616203-2-vpqh', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-03', seats: 4, status: 'available' },
  { id: 't-1795685616203-3-layw', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-04', seats: 4, status: 'available' },
  { id: 't-1795685616203-4-2g0w', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-05', seats: 4, status: 'available' },
  { id: 't-1795685616203-5-05me', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-06', seats: 4, status: 'available' },
];

const INITIAL_RESERVATIONS: Reservation[] = [];

const INITIAL_CUSTOMERS: Customer[] = [];

const INITIAL_FEEDBACKS: InvoiceFeedback[] = [];

export const LEGACY_DUMMY_TABLE_IDS = new Set<string>([
  '1','2','3','4','5',
  't1791104164902','t1791106748755','t1791106748755_g02','t1791106748756','tGF04','tGF05','tGF06','t1791106748757','tGF08','tGF09','tGF10',
  't1791106748758','tF102','tF103','tF104','t1791106748759','tF106','tF107','tF108','t1791106748760','tF110',
  'tF201','tF202','tF203','t1791106748761','tF205','tF206','tF207','t1791106748762',
  'tF301','tF302','tF303','t1791106748763','tF305','tF306',
  'f1-t1','f1-t2','f1-c1','f1-c2','f1-m1','f1-m2','f1-m3','f1-m4',
  'f2-t1','f2-c1','f2-m1','f3-t1','f3-c1','f3-m1',
  'rt-1','rt-2','rt-3',
  't1795334746673','t1795334778313','t1795334856073','t1795334998297',
  't1795158237847','t1795159429043-2t7b6','t1795159429046-z2vez',
  't-1795517837788-0-terq','t-1795517837788-1-tikf','t-1795517837788-2-caho','t-1795517837788-3-l21n','t-1795517837788-4-hhqq','t-1795517837788-5-myy6','t-1795517837788-6-19k3'
]);
export const LEGACY_DUMMY_FLOOR_IDS = new Set<string>(['fl-1f', 'fl-2f', 'fl-3f']);
export const LEGACY_DUMMY_FLOOR_NAMES = new Set<string>(['1st floor', '2nd floor', '3rd floor']);

export function isLegacyDummyFloor(f: any): boolean {
  if (!f) return true;
  if (f.id && LEGACY_DUMMY_FLOOR_IDS.has(String(f.id).trim())) return true;
  const nm = String(f.name || f || '').trim().toLowerCase();
  return LEGACY_DUMMY_FLOOR_NAMES.has(nm);
}

export function isLegacyDummyTable(t: any): boolean {
  if (!t || !t.id) return true;
  if (LEGACY_DUMMY_TABLE_IDS.has(String(t.id).trim())) return true;
  const fl = String(t.floor || t.zone || '').trim().toLowerCase();
  if (LEGACY_DUMMY_FLOOR_NAMES.has(fl)) return true;
  return false;
}

const LEGACY_DUMMY_CUSTOMER_IDS = new Set(['c1', 'c2', 'c3', 'c4', 'c5']);
const LEGACY_DUMMY_FEEDBACK_IDS = new Set(['fb-1', 'fb-2']);
const LEGACY_DUMMY_RESERVATION_IDS = new Set(['res-1']);
const LEGACY_DUMMY_ATTENDANCE_IDS = new Set([
  'att-1', 'att-2', 'att-3', 'att-4', 'att-5', 'att-6', 'att-7', 'att-8', 'att-9', 'att-10', 'att-11',
]);
const LEGACY_DUMMY_SALARY_IDS = new Set(['sal-101', 'sal-102', 'sal-103']);

export const INITIAL_MENU: MenuItem[] = SULTAN_DEFAULT_MENU;
export const INITIAL_CATEGORIES: string[] = SULTAN_DEFAULT_CATEGORIES;
export const INITIAL_REGIONS: string[] = SULTAN_DEFAULT_REGIONS;

export const LEGACY_DUMMY_IDS = new Set([
  'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10',
  'm11', 'm12', 'm13', 'm14', 'm15', 'm16', 'm17', 'm18', 'm19',
  'deal1', 'deal2', 'm-zain', 'm-shahi-handi', 'm-beef-karahi', 'm-chicken-cheese'
]);
export const LEGACY_DUMMY_NAMES = new Set([
  'sultan seekh kebab', 'desi murgh karahi', 'hummus with warm pita', 'royal turkish kunafa',
  'fresh mint margarita', 'fajita supreme pizza', 'smoked mutton ribs', 'sultan dum biryani',
  'grand sultan angus burger', 'cheesy truffle fries', 'choco molten lava cake', 'mango kulfa shake',
  'sultan special roghni naan', 'mutton shinwari karahi', 'chicken manchurian & egg fried rice',
  'chicken chowmein classic', 'hot & sour chicken soup', 'grilled chicken alfredo pasta',
  'crispy fish & chips', 'sultan family feast (4-5 persons)', 'royal couple platter (2 persons)',
  'zain dish', 'sultan shahi handi', 'beef karahii', 'chicken cheese'
]);
export function isLegacyDummyDish(m: any): boolean {
  if (!m) return true;
  const id = String(m.id || '').trim().toLowerCase();
  if (id && (LEGACY_DUMMY_IDS.has(id) || id.startsWith('kf-'))) return true;
  return false;
}

export const LEGACY_DUMMY_STAFF_IDS = new Set([
  'st1',
  'st2',
  'st3',
  'st4',
  'st5',
  'st6',
  'st7',
  'st-ot1',
  'st-ot2',
  'st-ot3',
  'st-ot4',
  'st-fm1',
  'st-fm2',
  'st-c1',
  'st-c2',
  'st1794730033364',
]);

export const LEGACY_DUMMY_STAFF_NAMES = new Set([
  'junaid ahsan',
  'ali khan',
  'chef omar',
  'order taker 1',
  'order taker 2',
  'order taker 3',
  'order taker 4',
  'sara ahmed',
  'hamza malik',
  'ali raza',
  'tariq juice master',
  'rashid mehmood',
  'tariq javed',
  'usman tariq',
  'bilal hassan',
  'rohan ali',
]);

export function isLegacyDummyStaff(s: any): boolean {
  if (!s || typeof s !== 'object') return true;
  const sid = String(s.id || '').trim();
  if (sid === 'st-master') return false;
  if (sid && LEGACY_DUMMY_STAFF_IDS.has(sid)) return true;
  const normName = String(s.name || '').trim().toLowerCase();
  if (normName && LEGACY_DUMMY_STAFF_NAMES.has(normName)) return true;
  return false;
}

export const INITIAL_STAFF: StaffMember[] = [
  // ── Master System Account & Kitchen KDS Terminal ──
  {
    id: 'st-master',
    hasSystemAccess: true,
    username: 'master',
    name: 'Master Admin',
    phone: '+92 300 0000001',
    role: 'Admin',
    customRoleId: 'role-admin',
    pin: '0000',
    status: 'Active',
    shift: 'Morning',
    joinedDate: '2025-01-01',
    designation: 'Master System Owner (Independent)',
  },
  {
    id: 'st-kds',
    hasSystemAccess: true,
    username: 'kds',
    name: 'KDS',
    phone: '',
    role: 'Kitchen',
    customRoleId: 'role-kitchen',
    pin: '1113',
    status: 'Active',
    shift: 'Morning',
    joinedDate: '2026-01-01',
    designation: 'Kitchen Display System (KDS)',
  },

  // ── Kitchen & Production Staff (23 Employees — HR/Payroll registered, System Access: No) ──
  { id: 'st-emp-k01', hasSystemAccess: false, name: 'Fateh Sher', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Head Chef' },
  { id: 'st-emp-k02', hasSystemAccess: false, name: 'Sajid', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'CDP' },
  { id: 'st-emp-k03', hasSystemAccess: false, name: 'Arslan', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'CDP' },
  { id: 'st-emp-k04', hasSystemAccess: false, name: 'Babar', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'CDP' },
  { id: 'st-emp-k05', hasSystemAccess: false, name: 'Majid', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Bakery' },
  { id: 'st-emp-k06', hasSystemAccess: false, name: 'Shahzaib', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'BBQ' },
  { id: 'st-emp-k07', hasSystemAccess: false, name: 'Jafar', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Pakistani Food' },
  { id: 'st-emp-k08', hasSystemAccess: false, name: 'Bilal', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'Pakistani Food' },
  { id: 'st-emp-k09', hasSystemAccess: false, name: 'Qasim', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Fast Food' },
  { id: 'st-emp-k10', hasSystemAccess: false, name: 'Hammad', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'Fast Food' },
  { id: 'st-emp-k11', hasSystemAccess: false, name: 'Ahsan', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Continental' },
  { id: 'st-emp-k12', hasSystemAccess: false, name: 'Saiful', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Chinese' },
  { id: 'st-emp-k13', hasSystemAccess: false, name: 'Asad', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'Fast Food' },
  { id: 'st-emp-k14', hasSystemAccess: false, name: 'Muzamil', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Kitchen Staff' },
  { id: 'st-emp-k15', hasSystemAccess: false, name: 'Talha', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'Chinese' },
  { id: 'st-emp-k16', hasSystemAccess: false, name: 'Huzaifa', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Kitchen Staff' },
  { id: 'st-emp-k17', hasSystemAccess: false, name: 'Kamran', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'GK' },
  { id: 'st-emp-k18', hasSystemAccess: false, name: 'Sajid Dry Cleaner', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Dish Washer' },
  { id: 'st-emp-k19', hasSystemAccess: false, name: 'Haider', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'BBQ' },
  { id: 'st-emp-k20', hasSystemAccess: false, name: 'Sarim', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'Chinese' },
  { id: 'st-emp-k21', hasSystemAccess: false, name: 'Darshan', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Dish Washer' },
  { id: 'st-emp-k22', hasSystemAccess: false, name: 'Khan muhammad', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'Dish Washer' },
  { id: 'st-emp-k23', hasSystemAccess: false, name: 'Din Muhammad', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'Dish Washer' },

  // ── Management, Floor, Service & Bar Staff (30 Employees — 12 with Active Logins, 18 HR-Only) ──
  { id: 'st-emp-f01', hasSystemAccess: true, username: 'shakeel', name: 'Shakeel', phone: '', role: 'Manager', customRoleId: 'role-manager', pin: '1101', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'G. Manager' },
  { id: 'st-emp-f02', hasSystemAccess: true, username: 'nadeem', name: 'Nadeem', phone: '', role: 'Floor Manager', customRoleId: 'role-floor-manager', pin: '1102', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'Ground Floor', assignedZones: ['Ground Floor'], designation: 'F. Manager' },
  { id: 'st-emp-f03', hasSystemAccess: true, username: 'adil', name: 'Adil Shah', phone: '', role: 'Floor Manager', customRoleId: 'role-floor-manager', pin: '1103', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: '1st Floor', assignedZones: ['1st Floor'], designation: 'F. Manager' },
  { id: 'st-emp-f04', hasSystemAccess: true, username: 'zulfiqar', name: 'Zulfiqar', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '1104', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Order Taker' },
  { id: 'st-emp-f05', hasSystemAccess: false, name: 'Mubashir', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f06', hasSystemAccess: false, name: 'Aetsham', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f07', hasSystemAccess: false, name: 'Usama', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f08', hasSystemAccess: false, name: 'Najeeb', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f09', hasSystemAccess: false, name: 'Ashir', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f10', hasSystemAccess: false, name: 'Tasleema', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter (F)' },
  { id: 'st-emp-f11', hasSystemAccess: true, username: 'bilal', name: 'Bilal', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '1105', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Order Taker' },
  { id: 'st-emp-f12', hasSystemAccess: false, name: 'Tayab', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f13', hasSystemAccess: false, name: 'Fahad', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f14', hasSystemAccess: false, name: 'Shafaqat', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f15', hasSystemAccess: false, name: 'Mohib', phone: '', role: 'JuiceBar', customRoleId: 'role-juicebar', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Bar Helper' },
  { id: 'st-emp-f16', hasSystemAccess: true, username: 'sharjeel', name: 'Sharjeel', phone: '', role: 'Cashier', customRoleId: 'role-cashier', pin: '1106', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Cashier' },
  { id: 'st-emp-f17', hasSystemAccess: false, name: 'Misbah', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter (F)' },
  { id: 'st-emp-f18', hasSystemAccess: false, name: 'Firyal', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter (F)' },
  { id: 'st-emp-f19', hasSystemAccess: true, username: 'sheroz', name: 'Sheroz', phone: '', role: 'JuiceBar', customRoleId: 'role-juicebar', pin: '1107', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Barman' },
  { id: 'st-emp-f20', hasSystemAccess: false, name: 'Qasim', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Food Runner' },
  { id: 'st-emp-f21', hasSystemAccess: true, username: 'tehreem', name: 'Tehreem', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '1108', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'GRO - (F)' },
  { id: 'st-emp-f22', hasSystemAccess: true, username: 'madhia', name: 'Madhia', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '1109', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'GRO - (F)' },
  { id: 'st-emp-f23', hasSystemAccess: true, username: 'tahir', name: 'Tahir', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '1110', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Houseman' },
  { id: 'st-emp-f24', hasSystemAccess: true, username: 'zahid', name: 'Zahid', phone: '', role: 'Manager', customRoleId: 'role-manager', pin: '1111', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Store Keeper' },
  { id: 'st-emp-f25', hasSystemAccess: true, username: 'tanveerroof', name: 'Tanveer', phone: '', role: 'Cashier', customRoleId: 'role-cashier', pin: '1112', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', designation: 'Cashier', maxConcurrentDevices: 999 },
  { id: 'st-emp-f26', hasSystemAccess: false, name: 'Shameer', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f27', hasSystemAccess: false, name: 'Bilal', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f28', hasSystemAccess: false, name: 'Mohson', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st-emp-f29', hasSystemAccess: false, name: 'Ali Abid', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Food Helper' },
  { id: 'st-emp-f30', hasSystemAccess: false, name: 'Umar', phone: '', role: 'Waiter', customRoleId: 'role-waiter', pin: '', status: 'Active', shift: 'Evening', joinedDate: '2026-01-01', assignedZone: 'All Floors', assignedZones: ['All Floors'], designation: 'Waiter' },
  { id: 'st_mwyvrzf5_75ao', hasSystemAccess: true, username: 'asim1', name: 'asim1', phone: '', role: 'Order Taker', customRoleId: 'role-waiter', pin: '1149', status: 'Active', shift: 'Morning', joinedDate: '2026-11-27', assignedZone: 'All Floors', assignedZones: ['All Floors'], monthlySalary: 30000, hourlyRate: 150 },
  { id: 'st_mwzt2c0t_d2gp', hasSystemAccess: true, username: 'cashier2', name: 'cashier 2', phone: '', role: 'Cashier', customRoleId: 'role-cashier', pin: '4830', status: 'Active', shift: 'Morning', joinedDate: '2026-11-28', designation: 'cashier 2', monthlySalary: 30000, hourlyRate: 150, maxConcurrentDevices: 1 },
  { id: 'st_mwz27g8m_l5qs', hasSystemAccess: true, username: 'order1', name: 'order1', phone: '', role: 'Order Taker', customRoleId: 'role-waiter', pin: '1475', status: 'Active', shift: 'Morning', joinedDate: '2026-11-27', assignedZone: 'All Floors', assignedZones: ['All Floors'], monthlySalary: 30000, hourlyRate: 150 },
];

const INITIAL_ATTENDANCE: AttendanceRecord[] = [];

const INITIAL_SALARY_PAYMENTS: SalaryPayment[] = [];

/**
 * Reconciles tables with active tickets:
 * If a table has active tickets (cooking, ready, or unbilled served orders),
 * its status MUST be 'occupied' with its active bill and server preserved,
 * preventing any race condition where a table displays as 'available' while food is in progress.
 */
/** True only while an Order Taker collection is still waiting for the cashier (not voided by a later settlement). */
export function isWaiterPaymentPending(
  t: { waiterPaymentCollection?: WaiterPaymentCollection | null; lastSettledAt?: number; status?: string } | null | undefined
): boolean {
  const col = t?.waiterPaymentCollection;
  if (!col || col.status !== 'pending_cashier') return false;
  if (t?.status === 'available') return false;
  return (t?.lastSettledAt || 0) < (col.collectedAt || 0);
}

export function reconcileTablesWithTickets(
  tables: Table[],
  tickets: Ticket[],
  operationalDayStartAt = 0,
  invoices: Invoice[] = []
): Table[] {
  if (!tables || !Array.isArray(tables)) return [];
  const safeTickets = Array.isArray(tickets) ? tickets : [];
  const safeInvoices = Array.isArray(invoices) ? invoices : [];

  const paidInvoiceById = new Map<string, Invoice>();
  const latestPaidTsByTableId = new Map<string, number>();
  const putPaidIfNewer = (key: string, inv: Invoice, invTs: number) => {
    const prev = paidInvoiceById.get(key);
    const prevTs = prev ? Number(prev.timeSettled || prev.timePlaced || 0) : -1;
    if (!prev || invTs >= prevTs) {
      paidInvoiceById.set(key, inv);
    }
  };
  for (const inv of safeInvoices) {
    if (!inv || inv.isUnpaidBill || inv.status === 'unpaid' || inv.status === 'voided') continue;
    const invTs = Number(inv.timeSettled || inv.timePlaced || 0);
    if (inv.id) putPaidIfNewer(String(inv.id), inv, invTs);
    if (inv.dailyInvoiceNumber) putPaidIfNewer(String(inv.dailyInvoiceNumber), inv, invTs);
    if (inv.tableId) {
      const prevTs = latestPaidTsByTableId.get(inv.tableId) || 0;
      if (invTs > prevTs) latestPaidTsByTableId.set(inv.tableId, invTs);
      if (inv.dailyInvoiceNumber) {
        putPaidIfNewer(`${inv.tableId}::${inv.dailyInvoiceNumber}`, inv, invTs);
      }
    }
  }

  // Build map of active unsettled tickets that were explicitly moved away from a source table,
  // so a ghost copy can NEVER remain on the vacated source table alongside the destination table.
  const movedOutMaxAtBySource = buildMovedOutSourceMap(tables, safeTickets);

  // Guarantee every table has a unique ID across the application and strip any legacy dummy seed tables
  const seenIds = new Map<string, number>();
  const sanitizedTables = tables.filter((t) => t && !isLegacyDummyTable(t)).map((t, idx) => {
    const rawId = t.id || `t_${idx}`;
    const count = seenIds.get(rawId) || 0;
    seenIds.set(rawId, count + 1);
    if (count > 0) {
      return { ...t, id: `${rawId}_${count + 1}` };
    }
    return { ...t, id: rawId };
  });

  return sanitizedTables.map(table => {
    const latestPaidTs = latestPaidTsByTableId.get(table.id) || 0;
    const rawTableTickets = safeTickets.filter(
      t =>
        t &&
        !t.isSettled &&
        !t.isMinusKot &&
        t.kotType !== 'MINUS' &&
        !String(t.id || '').toUpperCase().startsWith('MINUS') &&
        !String(t.id || '').toUpperCase().startsWith('CANCEL') &&
        (operationalDayStartAt <= 0 || Number(t.timePlaced || 0) >= operationalDayStartAt) &&
        t.tableId === table.id &&
        t.tableId !== 'SETTLED-HISTORY' &&
        t.tableId !== 'SETTLED-ORDER'
    );
    // Midnight / Offline-Tablet Protection: ignore stale pre-payment KOT tickets placed BEFORE
    // this table's latest paid invoice settlement so an offline tablet syncing after 12:00 AM can
    // NEVER resurrect an already-paid bill back into Occupied/Pending!
    const tableTickets = rawTableTickets.filter(t => {
      if (latestPaidTs <= 0) return true;
      const tkPlaced = Number(t.timePlaced || 0);
      if (tkPlaced > 0 && tkPlaced <= latestPaidTs) {
        const hasNewerSitting =
          (table.status === 'occupied' || table.status === 'billed') &&
          Number(table.occupiedSince || 0) > latestPaidTs;
        if (!hasNewerSitting) return false;
      }
      return true;
    });

    const movedOutAt = movedOutMaxAtBySource.get(table.id) || 0;
    const srcOrdersTs = Number(table.ordersUpdatedAt || table.occupiedSince || 0);
    if (
      (table.status === 'occupied' || table.status === 'billed') &&
      tableTickets.length === 0 &&
      movedOutAt > 0 &&
      (srcOrdersTs === 0 || movedOutAt >= srcOrdersTs)
    ) {
      return {
        ...table,
        status: 'available',
        billTotal: 0,
        orders: [],
        server: undefined,
        serverId: undefined,
        isPaid: false,
        lastInvoiceId: undefined,
        billedAt: undefined,
        occupiedSince: undefined,
        ordersUpdatedAt: undefined,
        tempBillPrintedTotal: undefined,
        tempBillPrintedAt: undefined,
        tempBillPrintedBy: undefined,
        tempBillPrintCount: undefined,
        splitBillCount: undefined,
        reservationId: undefined,
        waiterPaymentCollection: null,
        lastMoveNote: undefined,
        lastMovedFrom: undefined,
        lastMovedBy: undefined,
        lastMovedAt: movedOutAt,
        lastSettledAt: Math.max(Number(table.lastSettledAt || 0), movedOutAt),
      };
    }

    // If table is marked 'billed' (Pending Bill), verify it is NOT already in Paid Invoices!
    if (table.status === 'billed') {
      if (tableTickets.length === 0) {
        const billAnchorTs = Math.max(Number(table.billedAt || 0), Number(table.occupiedSince || 0));
        const lastPaidTs = latestPaidTsByTableId.get(table.id) || 0;
        const invRef = table.lastInvoiceId ? String(table.lastInvoiceId).trim() : '';
        const matchedInv = invRef ? (paidInvoiceById.get(invRef) || paidInvoiceById.get(`${table.id}::${invRef}`)) : undefined;
        const isAlreadyPaid =
          (billAnchorTs > 0 && lastPaidTs >= billAnchorTs) ||
          Boolean(matchedInv && (!billAnchorTs || Math.abs(Number(matchedInv.timeSettled || matchedInv.timePlaced || 0) - billAnchorTs) < 24 * 3600 * 1000));
        if (isAlreadyPaid) {
          return {
            ...table,
            status: 'available',
            billTotal: 0,
            orders: [],
            extraCharge: undefined,
            extraChargeReason: undefined,
            server: undefined,
            serverId: undefined,
            isPaid: false,
            lastInvoiceId: undefined,
            occupiedSince: undefined,
            billedAt: undefined,
            ordersUpdatedAt: undefined,
            lastSettledAt: Math.max(Number(table.lastSettledAt || 0), lastPaidTs, billAnchorTs + 1, Date.now()),
          };
        }
      }
      return table;
    }
    const activeCookingOrReady = tableTickets.filter(t => t.status === 'pending' || t.status === 'cooking' || t.status === 'ready');
    const hasUnbilledTickets = tableTickets.some(t => t.status === 'pending' || t.status === 'cooking' || t.status === 'ready' || t.status === 'served');

    if (activeCookingOrReady.length > 0 || (hasUnbilledTickets && !table.isPaid)) {
      const ticketTotal = tableTickets.reduce((sum, t) =>
        sum + (t.items || []).reduce((itemSum, item) => itemSum + ((item.price || 0) * (item.qty || 1)), 0),
        0
      );

      const ticketOrders: OrderItem[] = [];
      tableTickets.forEach(t => {
        (t.items || []).forEach(i => {
          const norm = (i.name || '').trim().toLowerCase();
          const existing = ticketOrders.find(
            o => o.id === i.id || (norm && (o.name || '').trim().toLowerCase() === norm)
          );
          if (existing) {
            existing.qty += i.qty || 1;
          } else {
            ticketOrders.push({ ...i });
          }
        });
      });
      const hasAuthoritativeOrders =
        Number(table.ordersUpdatedAt || 0) > 0 && Array.isArray(table.orders) && table.orders.length > 0;
      const orders: OrderItem[] = hasAuthoritativeOrders
        ? (table.orders || [])
        : (table.orders && table.orders.length >= ticketOrders.length && table.orders.length > 0)
          ? table.orders
          : ticketOrders;
      const resolvedBillTotal = hasAuthoritativeOrders
        ? (typeof table.billTotal === 'number' && table.billTotal > 0
          ? table.billTotal
          : orders.reduce((s, it) => s + ((Number(it?.price) || 0) * (Number(it?.qty) || 1)), 0))
        : Math.max(table.billTotal || 0, ticketTotal);

      const serverName = table.server || (tableTickets.length > 0 ? tableTickets[tableTickets.length - 1].server : undefined);

      return {
        ...table,
        status: 'occupied',
        billTotal: resolvedBillTotal,
        orders,
        server: serverName || table.server,
        isPaid: false,
      };
    }

    // If a table is marked 'occupied' but has ZERO active tickets left (e.g. tickets were cleared or cancelled),
    // release it to 'available' — UNLESS it still has unpaid orders/billTotal, is a seated reservation,
    // merged group primary, or has pending waiter cash handover.
    const hasMergedChildren = sanitizedTables.some((other) => other.mergedInto === table.id);
    const hasPendingWaiterCash = isWaiterPaymentPending(table);
    const hasUnpaidTableOrders =
      !table.isPaid && ((Array.isArray(table.orders) && table.orders.length > 0) || (table.billTotal || 0) > 0);
    if (
      table.status === 'occupied' &&
      tableTickets.length === 0 &&
      !hasUnpaidTableOrders &&
      !table.mergedInto &&
      !table.reservationId &&
      !hasMergedChildren &&
      !hasPendingWaiterCash
    ) {
      return {
        ...table,
        status: 'available',
        billTotal: 0,
        orders: [],
        server: undefined,
        isPaid: false,
        lastInvoiceId: undefined,
        occupiedSince: undefined,
        lastSettledAt: table.lastSettledAt || Date.now(),
        waiterPaymentCollection: null,
      };
    }

    return table;
  });
}

function archiveTicketForSettlement(tk: Ticket, now: number): Ticket {
  const mainActive = tk.stationStatuses?.main === 'pending' || tk.stationStatuses?.main === 'cooking';
  const juiceActive = tk.stationStatuses?.juice === 'pending' || tk.stationStatuses?.juice === 'cooking';
  const hasUnservedPrep =
    tk.status === 'pending' ||
    tk.status === 'cooking' ||
    mainActive ||
    juiceActive;
  const settledTableId =
    tk.settledTableId ||
    (tk.tableId && tk.tableId !== 'SETTLED-HISTORY' && tk.tableId !== 'SETTLED-ORDER' ? tk.tableId : undefined);

  if (hasUnservedPrep) {
    return {
      ...tk,
      isSettled: true,
      settledAt: tk.settledAt || now,
      settledTableId,
      tableId: 'SETTLED-ORDER',
    };
  }

  const items = Array.isArray(tk.items) ? tk.items : [];
  const hasMain = items.some(i => (i.station || 'main') === 'main');
  const hasJuice = items.some(i => i.station === 'juice');
  return {
    ...tk,
    status: 'served',
    stationStatuses: {
      main: hasMain ? 'served' : undefined,
      juice: hasJuice ? 'served' : undefined,
    },
    items: items.map(i => ({
      ...i,
      completed: true,
      itemStatus: 'served' as const,
      servedAt: i.servedAt || now,
    })),
    isSettled: true,
    settledAt: tk.settledAt || now,
    settledTableId,
    tableId: 'SETTLED-HISTORY',
  };
}

function capTicketsWithHistory(tickets: Ticket[], maxHistory = 500): Ticket[] {
  const active: Ticket[] = [];
  const history: Ticket[] = [];
  for (const tk of tickets) {
    if (!tk || !tk.id) continue;
    if (tk.isSettled && tk.status === 'served') {
      history.push(tk);
    } else {
      active.push(tk);
    }
  }
  history.sort((a, b) => (b.timePlaced || 0) - (a.timePlaced || 0));
  return [...active, ...history.slice(0, maxHistory)];
}

const localTableMutationAt = new Map<string, number>();
function markLocalTableMutated(tableId?: string) {
  if (!tableId || tableId === 'SETTLED-HISTORY' || tableId === 'SETTLED-ORDER') return;
  localTableMutationAt.set(tableId, Date.now());
  if (localTableMutationAt.size > 300) {
    const oldest = localTableMutationAt.keys().next().value;
    if (oldest) localTableMutationAt.delete(oldest);
  }
}

let isNotifyPending = false;
function notifySync() {
  if (isNotifyPending) return;
  isNotifyPending = true;
  setTimeout(() => {
    isNotifyPending = false;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { broadcastImmediately } = require('../services/syncService');
      if (typeof broadcastImmediately === 'function') {
        broadcastImmediately();
      }
    } catch { }
  }, 0);
}

let lastSyncFromServerPushAt = 0;
function notifySyncFromServerThrottled() {
  const now = Date.now();
  if (now - lastSyncFromServerPushAt < 15000) return;
  lastSyncFromServerPushAt = now;
  notifySync();
}

function resolveCurrentAuthActor(): { name: string; role: string } {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useAuthStore } = require('./authStore');
    const u = useAuthStore?.getState()?.user;
    if (u) {
      const roleLabel =
        u.customRoleId === 'role-cashier'
          ? 'Cashier'
          : u.customRoleId === 'role-waiter'
            ? 'Order Taker'
            : u.customRoleId === 'role-floor-manager'
              ? 'Floor Manager'
              : String(u.role || 'Staff');
      return { name: String(u.name || 'Staff'), role: roleLabel };
    }
  } catch { }
  return { name: 'Staff', role: 'Staff' };
}

function buildCancelledItemsList(items: OrderItem[] | undefined): CancelledOrderItem[] {
  return (items || []).map((it) => {
    const qty = Number(it.qty || 1);
    const price = Number(it.price || 0);
    return {
      id: it.id,
      name: it.name,
      qty,
      price,
      lineTotal: price * qty,
      station: it.station,
      notes: it.notes,
      itemStatus: it.itemStatus,
    };
  });
}

function summarizeCancelledItems(items: CancelledOrderItem[]): string {
  if (!items.length) return 'No items';
  const head = items
    .slice(0, 3)
    .map((i) => `${i.qty}x ${i.name}`)
    .join(', ');
  return items.length > 3 ? `${head} +${items.length - 3} more` : head;
}

export const useRestaurantStore = create<RestaurantState>()(
  persist(
    (set, get) => ({
      tables: INITIAL_TABLES,
      deletedTableIds: [],
      deletedFloorIds: [],
      invoices: [],
      salesReturns: [],
      customers: INITIAL_CUSTOMERS,
      referenceHeads: [],
      feedbacks: INITIAL_FEEDBACKS,
      staff: INITIAL_STAFF,
      activeStaffSessions: [],
      revokedSessions: {},
      revokedDeviceIds: {},
      forceLogoutAll: null,
      operationalDayStartAt: 0,
      invoiceSequenceState: { dayStartAt: 0, lastSeq: 0, pendingByTableId: {} },
      attendance: INITIAL_ATTENDANCE,
      salaryPayments: INITIAL_SALARY_PAYMENTS,
      staffLedgerEntries: [],
      reservations: INITIAL_RESERVATIONS,
      onlineOrders: [],
      pendingFloorOrderAlert: null,
      tableMoveLogs: [],
      cancelledOrderLogs: [],
      lastTableMoveAlert: null,
      lastOrderCancelledAlert: null,
      deletedTicketIds: [],
      tickets: [],
      pendingTakeaways: [],
      menuItems: INITIAL_MENU,
      hasClearedLegacyDummyMenu: true,
      dummyPurgeVersion: 1,
      staffSeedVersion: 2,
      categories: INITIAL_CATEGORIES,
      regions: INITIAL_REGIONS,
      zones: INITIAL_FLOORS.map(f => f.name),
      floors: INITIAL_FLOORS,

      confirmOnlineOrder: async (orderId: string, assignedWaiter?: string) => {
        let apiBase = 'http://192.168.100.3:5050';
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getActiveServerHttpUrl } = require('../services/syncService');
          if (typeof getActiveServerHttpUrl === 'function') {
            apiBase = getActiveServerHttpUrl();
          }
        } catch (_) { }
        let serverTicket: Ticket | null = null;
        try {
          const res = await fetch(`${apiBase}/api/public/orders/${orderId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'CONFIRMED', assignedWaiter })
          });
          if (res.ok) {
            const data = await res.json();
            if (data && data.ticket) {
              serverTicket = data.ticket;
            }
          }
        } catch (_) { }

        set((state) => {
          const order = (state.onlineOrders || []).find(o => o.id === orderId || o.orderNumber === orderId);
          const updatedOrders = (state.onlineOrders || []).map(o => {
            if (o.id === orderId || o.orderNumber === orderId) {
              return { ...o, status: 'CONFIRMED' as const, assignedWaiter: assignedWaiter || o.assignedWaiter };
            }
            return o;
          });

          let updatedTickets = [...state.tickets];
          let updatedTables = [...state.tables];
          let updatedAlert = state.pendingFloorOrderAlert;
          if (updatedAlert && (updatedAlert.orderId === orderId || updatedAlert.orderNumber === orderId)) {
            updatedAlert = null;
          }

          if (order) {
            const existingTicket = updatedTickets.find(t =>
              (order.id && (t.orderId === order.id || t.id.includes(order.id))) ||
              (order.orderNumber && (t.orderNumber === order.orderNumber || t.id.includes(order.orderNumber.replace(/\D/g, ''))))
            );

            if (!existingTicket) {
              const autoRouteBevOnline = useSettingsStore.getState().settings.kdsAutoRouteBeverages !== false;
              const resolvedOnlineItems = (order.items || []).map(it => ({
                id: it.id,
                name: it.name,
                price: it.unitPrice || it.price || 0,
                qty: it.qty || it.quantity || 1,
                notes: it.notes,
                station: resolveMenuCatalogStation(it as any, state.menuItems, autoRouteBevOnline),
                itemStatus: 'pending' as const,
                completed: false
              }));
              const onlineHasMain = resolvedOnlineItems.some(i => i.station === 'main');
              const onlineHasJuice = resolvedOnlineItems.some(i => i.station === 'juice');
              const onlDt = new Date();
              const onlYmd = `${onlDt.getFullYear()}${String(onlDt.getMonth() + 1).padStart(2, '0')}${String(onlDt.getDate()).padStart(2, '0')}`;
              const onlNum = (order.orderNumber || order.id).replace(/\D/g, '') || Date.now().toString().slice(-4);
              const onlUid = Math.random().toString(36).slice(2, 6).toUpperCase();
              const kotTicket: Ticket = serverTicket || {
                id: `KOT-${onlYmd}-ONL-${onlNum}-${onlUid}`,
                orderId: order.id,
                orderNumber: order.orderNumber,
                tableId: order.tableId || 'DINE-IN-APP',
                tableName: order.tableName || 'Dine-In',
                server: assignedWaiter || order.assignedWaiter || 'Floor Manager Confirmed',
                timePlaced: Date.now(),
                status: 'pending',
                roundNumber: order.roundNumber || 1,
                isAddOn: order.isAddOn || false,
                stationStatuses: {
                  main: onlineHasMain ? 'pending' : undefined,
                  juice: onlineHasJuice ? 'pending' : undefined,
                },
                items: resolvedOnlineItems,
              };
              updatedTickets.unshift(kotTicket);
            } else if (serverTicket) {
              updatedTickets = updatedTickets.map(t => t.id === existingTicket.id ? { ...t, ...serverTicket } : t);
            }

            if (order.tableId && order.tableId !== 'DINE-IN-APP') {
              updatedTables = updatedTables.map(t => {
                if (t.id === order.tableId || t.name.toLowerCase() === (order.tableName || '').toLowerCase()) {
                  const alreadyHasOrder = (t.orders || []).some(o => (o as any).orderId === order.id);
                  if (alreadyHasOrder) {
                    return {
                      ...t,
                      status: 'occupied' as const,
                      server: assignedWaiter || t.server || 'Floor Waiter',
                    };
                  }
                  return {
                    ...t,
                    status: 'occupied' as const,
                    server: assignedWaiter || t.server || 'Floor Waiter',
                    billTotal: (t.billTotal || 0) + (order.total || 0),
                    orders: [
                      ...(t.orders || []),
                      ...(order.items || []).map(it => ({
                        id: it.id,
                        orderId: order.id,
                        name: it.name,
                        price: it.unitPrice || it.price || 0,
                        qty: it.qty || it.quantity || 1,
                        completed: false
                      }))
                    ]
                  };
                }
                return t;
              });
            }
          }

          return {
            onlineOrders: updatedOrders,
            tickets: updatedTickets,
            tables: updatedTables,
            pendingFloorOrderAlert: updatedAlert
          };
        });
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
          syncCloudOrderStatus(orderId, {
            status: 'CONFIRMED',
            assignedWaiter: assignedWaiter || 'Floor Manager Confirmed',
          });
        } catch (_) { }
        notifySync();
      },

      rejectOnlineOrder: async (orderId: string, reason?: string) => {
        let apiBase = 'http://192.168.100.3:5050';
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getActiveServerHttpUrl } = require('../services/syncService');
          if (typeof getActiveServerHttpUrl === 'function') {
            apiBase = getActiveServerHttpUrl();
          }
        } catch (_) { }
        try {
          await fetch(`${apiBase}/api/public/orders/${orderId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'CANCELLED', managerNotes: reason || 'Rejected by Floor Manager' })
          });
        } catch (_) { }

        set((state) => {
          const targetOrd = (state.onlineOrders || []).find(o => o.id === orderId || o.orderNumber === orderId);
          const updatedOrders = (state.onlineOrders || []).map(o => {
            if (o.id === orderId || o.orderNumber === orderId) {
              return { ...o, status: 'CANCELLED' as const, managerNotes: reason };
            }
            return o;
          });
          let updatedAlert = state.pendingFloorOrderAlert;
          if (updatedAlert && (updatedAlert.orderId === orderId || updatedAlert.orderNumber === orderId)) {
            updatedAlert = null;
          }
          let nextCancelledLogs = state.cancelledOrderLogs || [];
          let nextCancelledAlert = state.lastOrderCancelledAlert || null;
          if (targetOrd) {
            const now = Date.now();
            const actor = resolveCurrentAuthActor();
            const cItems: CancelledOrderItem[] = (targetOrd.items || []).map((it, idx) => {
              const q = Number(it.qty || it.quantity || 1);
              const p = Number(it.unitPrice || it.price || 0);
              return {
                id: it.id || `itm_${idx}`,
                name: it.name,
                qty: q,
                price: p,
                lineTotal: Number(it.totalPrice || p * q),
                notes: it.notes,
              };
            });
            const totalQty = cItems.reduce((s, i) => s + i.qty, 0);
            const totalAmount = Number(targetOrd.total || cItems.reduce((s, i) => s + i.lineTotal, 0));
            const logId = `cncl_${now}_onl_${Math.random().toString(36).substring(2, 6)}`;
            const cleanReason = (reason || '').trim() || 'Online/QR order cancelled';
            const entry: CancelledOrderLog = {
              id: logId,
              ticketId: targetOrd.orderNumber || targetOrd.id,
              orderNumber: targetOrd.orderNumber,
              tableId: targetOrd.tableId || targetOrd.orderType || 'online',
              tableName: targetOrd.tableName || (targetOrd.orderType === 'delivery' ? 'Online Delivery' : 'Online Order'),
              floor: targetOrd.floor,
              orderType: targetOrd.orderType === 'dine_in' ? 'dine-in' : targetOrd.orderType,
              server: targetOrd.assignedWaiter || 'Online Portal',
              cancelledBy: actor.name,
              cancelledByRole: actor.role,
              reason: cleanReason,
              source: 'online_order_cancel',
              items: cItems,
              totalQty,
              totalAmount,
              timePlaced: targetOrd.createdAt || now,
              cancelledAt: now,
            };
            nextCancelledLogs = [entry, ...nextCancelledLogs].slice(0, 1500);
            nextCancelledAlert = {
              id: `alert_${logId}`,
              logId,
              ticketId: entry.ticketId,
              tableId: entry.tableId,
              tableName: entry.tableName,
              floor: entry.floor,
              cancelledBy: entry.cancelledBy,
              cancelledByRole: entry.cancelledByRole,
              reason: cleanReason,
              source: 'online_order_cancel',
              itemsSummary: summarizeCancelledItems(cItems),
              totalQty,
              totalAmount,
              time: now,
            };
          }
          return {
            onlineOrders: updatedOrders,
            pendingFloorOrderAlert: updatedAlert,
            cancelledOrderLogs: nextCancelledLogs,
            lastOrderCancelledAlert: nextCancelledAlert,
          };
        });
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
          syncCloudOrderStatus(orderId, {
            status: 'CANCELLED',
            managerNotes: reason || 'Rejected by Floor Manager',
          });
        } catch (_) { }
        notifySync();
      },

      clearPendingFloorOrderAlert: (orderId?: string) => set((state) => {
        if (!orderId || state.pendingFloorOrderAlert?.orderId === orderId || state.pendingFloorOrderAlert?.orderNumber === orderId) {
          return { pendingFloorOrderAlert: null };
        }
        return state;
      }),

      clearBeverageOrderAlert: (alertId?: string) => set((state) => {
        if (!alertId || state.lastBeverageOrderAlert?.id === alertId) {
          return { lastBeverageOrderAlert: null };
        }
        return state;
      }),

      clearTableMoveAlert: (alertId?: string) => set((state) => {
        if (!alertId || state.lastTableMoveAlert?.id === alertId) {
          notifySync();
          return { lastTableMoveAlert: null };
        }
        return state;
      }),

      clearOrderCancelledAlert: (alertId?: string) => set((state) => {
        if (!alertId || state.lastOrderCancelledAlert?.id === alertId) {
          notifySync();
          return { lastOrderCancelledAlert: null };
        }
        return state;
      }),

      placeOrder: (tableId, serverName, orderItems, isAddOn, serverId, orderNotes, customTableName, options) => {
        const sysSettings = useSettingsStore.getState().settings;
        const targetMainPrep = sysSettings.kdsTargetPrepMinutes || 15;
        let resolvedServerId = serverId;
        if (!resolvedServerId) {
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { useAuthStore } = require('./authStore');
            const activeUser = useAuthStore?.getState()?.user;
            if (activeUser && (!serverName || activeUser.name?.trim().toLowerCase() === serverName.trim().toLowerCase())) {
              resolvedServerId = activeUser.staffId || activeUser.id;
            }
          } catch { }
        }
        set((state) => {
          markLocalTableMutated(tableId);
          const table = state.tables.find(t => t.id === tableId);
          const existingTickets = state.tickets.filter(t => !t.isSettled && t.tableId === tableId);
          const isActuallyAddOn = isAddOn !== undefined ? isAddOn : existingTickets.length > 0;
          const roundNumber = existingTickets.length + 1;

          const existingIdSet = new Set([
            ...(state.tickets || []).map(t => t.id),
            ...(state.deletedTicketIds || []),
          ]);
          const nowKt = new Date();
          const kotYmd = `${nowKt.getFullYear()}${String(nowKt.getMonth() + 1).padStart(2, '0')}${String(nowKt.getDate()).padStart(2, '0')}`;
          const mkUid4 = () => Math.random().toString(36).slice(2, 6);
          const uSeq = Number(options?.unifiedOrderSeq || 0);
          // Globally unique date-scoped Ticket ID prevents cross-day collisions (e.g. Dec 3 KOT-124 vs Dec 5 KOT-124),
          // while thermal slips & KDS continue displaying clean #124 via unifiedOrderSeq / kitchenKotSeq!
          let newTicketId = options?.explicitTicketId && !existingIdSet.has(options.explicitTicketId)
            ? options.explicitTicketId
            : uSeq > 0
              ? `KOT-${kotYmd}-${uSeq}-R${roundNumber}-${mkUid4()}`
              : `KOT-${kotYmd}-${Date.now().toString(36).slice(-4)}-${mkUid4()}`;
          let attempts = 0;
          while (existingIdSet.has(newTicketId) && attempts < 50) {
            attempts++;
            newTicketId = uSeq > 0
              ? `KOT-${kotYmd}-${uSeq}-R${roundNumber}-${mkUid4()}`
              : `KOT-${kotYmd}-${Date.now().toString(36).slice(-4)}-${mkUid4()}`;
          }
          if (existingIdSet.has(newTicketId)) {
            newTicketId = `KOT-${kotYmd}-${Date.now().toString(36)}-${mkUid4()}`;
          }
          const itemsTotal = orderItems.reduce((sum, i) => sum + (i.item.price * i.qty), 0);

          const resolveStation = (item: MenuItem): 'main' | 'juice' => {
            return resolveMenuCatalogStation(item, state.menuItems, true);
          };

          const hasMain = orderItems.some(oi => resolveStation(oi.item) === 'main');
          const hasJuice = orderItems.some(oi => resolveStation(oi.item) === 'juice');

          const maxPrepTime = Math.max(
            ...orderItems.map(oi => oi.item.prepTimeMin || (resolveStation(oi.item) === 'juice' ? 5 : targetMainPrep)),
            10
          );

          const finalServerId = resolvedServerId || table?.serverId;
          const safeOrderTs = Math.max(Date.now(), table?.lastSettledAt ? Number(table.lastSettledAt) + 1000 : 0);

          const customNonTableLabel = customTableName?.trim()
            ? customTableName.trim()
            : (tableId === 'delivery' ? 'Delivery' : 'Takeaway');

          const newTicket: Ticket = {
            id: newTicketId,
            tableId, // can be dummy like 'takeaway', 'TW-...', or actual tableId
            tableName: table
              ? (isActuallyAddOn ? `${table.name} (Add-on #${roundNumber})` : table.name)
              : (isActuallyAddOn ? `${customNonTableLabel} (Add-on #${roundNumber})` : customNonTableLabel),
            server: serverName,
            serverId: finalServerId,
            orderTakenBy: options?.orderTakenBy || serverName,
            invoiceNumber: options?.invoiceNumber || (uSeq > 0 ? `INV-${uSeq}` : undefined),
            timePlaced: safeOrderTs,
            cookingStartedAt: undefined,
            estimatedPrepTime: maxPrepTime,
            status: 'pending',
            isAddOn: isActuallyAddOn,
            roundNumber: isActuallyAddOn ? roundNumber : 1,
            notes: orderNotes?.trim() || undefined,
            unifiedOrderSeq: uSeq > 0 ? uSeq : undefined,
            kitchenKotSeq: uSeq > 0 && hasMain ? uSeq : undefined,
            juiceKotSeq: uSeq > 0 && hasJuice ? uSeq : undefined,
            stationStatuses: {
              main: hasMain ? 'pending' : undefined,
              juice: hasJuice ? 'pending' : undefined,
            },
            items: orderItems.map(oi => {
              const st = resolveStation(oi.item);
              return {
                id: oi.item.id,
                name: oi.item.name,
                price: oi.item.price,
                qty: oi.qty,
                notes: oi.notes,
                completed: false,
                station: st,
                prepTimeMin: oi.item.prepTimeMin || (st === 'juice' ? 5 : targetMainPrep),
                itemStatus: 'pending',
              };
            })
          };

          const updatedMenuItems = state.menuItems.map(m => {
            if (!m.trackStock || typeof m.stockQty !== 'number') return m;
            const matchingQty = orderItems
              .filter(oi => oi.item.id === m.id || oi.item.id.startsWith(`${m.id}-`))
              .reduce((sum, oi) => sum + oi.qty, 0);

            if (matchingQty > 0) {
              return { ...m, stockQty: Math.max(0, m.stockQty - matchingQty) };
            }
            return m;
          });

          // Detect beverages for Chiller Stock Auto-Deduction across floors
          const beverageItems = orderItems.filter((oi) => {
            const cat = (oi.item.category || '').toLowerCase();
            const nm = (oi.item.name || '').toLowerCase();
            const st = (oi.item.station || '').toLowerCase();
            return (
              cat === 'drinks' ||
              cat === 'beverages' ||
              cat.includes('drink') ||
              cat.includes('beverage') ||
              cat.includes('juice') ||
              cat.includes('soda') ||
              st === 'juice' ||
              st === 'bar' ||
              nm.includes('water') ||
              nm.includes('pepsi') ||
              nm.includes('coke') ||
              nm.includes('cola') ||
              nm.includes('sprite') ||
              nm.includes('fanta') ||
              nm.includes('7up') ||
              nm.includes('dew') ||
              nm.includes('marinda') ||
              nm.includes('mirinda') ||
              nm.includes('sting') ||
              nm.includes('soda') ||
              nm.includes('pakola') ||
              nm.includes('juice') ||
              nm.includes('shake') ||
              nm.includes('lassi') ||
              nm.includes('lemonade') ||
              nm.includes('rooh afza') ||
              nm.includes('red bull') ||
              nm.includes('tin') ||
              nm.includes('can') ||
              nm.includes('cold drink')
            );
          });

          let newBeverageAlert: BeverageOrderAlert | null = null;
          if (beverageItems.length > 0) {
            const rawFloor = table ? (table.floor || table.zone || 'Ground Floor').trim() : 'Ground Floor';
            const itemsSummary = beverageItems.map((b) => `${b.qty}x ${b.item.name}`).join(', ');
            newBeverageAlert = {
              id: `bev-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              tableId: table ? table.id : (tableId || 'counter'),
              tableName: table ? table.name : (customTableName?.trim() || (tableId === 'delivery' ? 'Delivery' : 'Takeaway / Counter')),
              floor: rawFloor,
              server: serverName,
              items: beverageItems.map((b) => ({
                name: b.item.name,
                qty: b.qty,
                menuItemId: b.item.id,
              })),
              itemsSummary,
              time: Date.now(),
              status: 'pending',
            };

            // Trigger opsStore floor chiller deduction ONLY for packaged chiller beverages (NEVER Juice Bar prepared drinks like Mint Margarita or Extras Store items!)
            try {
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              const { useOpsStore, normalizeChillerFloor, isJuiceBarPreparedName } = require('./opsStore');
              if (useOpsStore && typeof useOpsStore.getState === 'function') {
                const chillerOnlyItems = beverageItems.filter((b) => {
                  const handling = b.item.beverageHandling;
                  if (handling === 'juice_bar_prepared' || handling === 'extras_store' || handling === 'kitchen_dish') {
                    return false;
                  }
                  if (typeof isJuiceBarPreparedName === 'function' && isJuiceBarPreparedName(b.item.name, b.item.category) && handling !== 'chiller_drink') {
                    return false;
                  }
                  return true;
                });
                if (chillerOnlyItems.length > 0) {
                  const normFloor = typeof normalizeChillerFloor === 'function' ? normalizeChillerFloor(rawFloor) : rawFloor;
                  useOpsStore.getState().deductFloorBeverageUsage({
                    floor: normFloor,
                    items: chillerOnlyItems.map((b) => ({
                      menuItemId: b.item.id,
                      name: b.item.name,
                      qty: b.qty,
                    })),
                    tableId: table?.id,
                    tableName: table ? table.name : (tableId === 'delivery' ? 'Delivery' : 'Takeaway / Counter'),
                    by: serverName,
                  });
                }
              }
            } catch (_) { }
          }

          return {
            tickets: [newTicket, ...state.tickets],
            menuItems: updatedMenuItems,
            lastBeverageOrderAlert: newBeverageAlert || state.lastBeverageOrderAlert,
            tables: table
              ? state.tables.map(t => {
                if (t.id !== tableId) return t;
                if (Array.isArray(options?.exactTableOrders)) {
                  const exactOrders = options!.exactTableOrders!.map(o => ({ ...o }));
                  const exactTotal = typeof options?.exactTableSubTotal === 'number'
                    ? options!.exactTableSubTotal!
                    : exactOrders.reduce((s, it) => s + (it.price * it.qty), 0);
                  const existingOcc = Number(t.occupiedSince || 0);
                  const settledTs = Number(t.lastSettledAt || 0);
                  const nextOccupiedSince = existingOcc > 0 && existingOcc > settledTs
                    ? existingOcc
                    : Math.max(safeOrderTs, settledTs > 0 ? settledTs + 1000 : 0);
                  return {
                    ...t,
                    status: t.status === 'billed' ? 'billed' : 'occupied',
                    occupiedSince: nextOccupiedSince,
                    ordersUpdatedAt: safeOrderTs,
                    isPaid: false,
                    server: serverName,
                    serverId: finalServerId,
                    billTotal: exactTotal,
                    orders: exactOrders,
                  };
                }
                const existingOrders = t.orders || [];
                const mergedOrders = existingOrders.map(o => ({ ...o }));
                orderItems.forEach(oi => {
                  const found = mergedOrders.find(m => m.id === oi.item.id);
                  if (found) {
                    found.qty += oi.qty;
                    if (oi.notes?.trim()) {
                      const parts = [found.notes, oi.notes.trim()].filter(Boolean) as string[];
                      found.notes = Array.from(new Set(parts)).join(' • ');
                    }
                  } else {
                    mergedOrders.push({
                      id: oi.item.id,
                      name: oi.item.name,
                      price: oi.item.price,
                      qty: oi.qty,
                      notes: oi.notes,
                      completed: false,
                      prepTimeMin: oi.item.prepTimeMin || 15,
                      itemStatus: 'pending'
                    });
                  }
                });
                const existingOcc2 = Number(t.occupiedSince || 0);
                const settledTs2 = Number(t.lastSettledAt || 0);
                const nextOccupiedSince2 = existingOcc2 > 0 && existingOcc2 > settledTs2
                  ? existingOcc2
                  : Math.max(safeOrderTs, settledTs2 > 0 ? settledTs2 + 1000 : 0);
                return {
                  ...t,
                  status: 'occupied',
                  occupiedSince: nextOccupiedSince2,
                  ordersUpdatedAt: safeOrderTs,
                  isPaid: false,
                  server: serverName,
                  serverId: finalServerId,
                  billTotal: (t.billTotal || 0) + itemsTotal,
                  orders: mergedOrders
                };
              })
              : state.tables
          };
        });
        if (!options?.skipSync) {
          notifySync();
        }
      },

      startCookingTicket: (ticketId, station) => set((state) => {
        const ticket = state.tickets.find(t => t.id === ticketId);
        if (!ticket) return state;

        const now = Date.now();
        const currentStationStatuses: StationStatusMap = {
          main: ticket.items.some(i => (i.station || 'main') === 'main')
            ? (ticket.stationStatuses?.main || ticket.status)
            : undefined,
          juice: ticket.items.some(i => (i.station || 'main') === 'juice')
            ? (ticket.stationStatuses?.juice || ticket.status)
            : undefined,
        };

        if (station) {
          currentStationStatuses[station] = 'cooking';
        } else {
          if (currentStationStatuses.main) currentStationStatuses.main = 'cooking';
          if (currentStationStatuses.juice) currentStationStatuses.juice = 'cooking';
        }

        const updatedItems: OrderItem[] = ticket.items.map(i => {
          if (!station || (i.station || 'main') === station) {
            const nextStatus: OrderItem['itemStatus'] = (i.itemStatus === 'ready' || i.itemStatus === 'served') ? i.itemStatus : 'cooking';
            return {
              ...i,
              itemStatus: nextStatus
            };
          }
          return i;
        });

        const activeStatuses = Object.values(currentStationStatuses).filter(Boolean) as ('pending' | 'cooking' | 'ready' | 'served')[];
        let overallStatus: Ticket['status'] = 'cooking';
        if (activeStatuses.every(s => s === 'served')) overallStatus = 'served';
        else if (activeStatuses.every(s => s === 'ready' || s === 'served')) overallStatus = 'ready';
        else if (activeStatuses.some(s => s === 'cooking')) overallStatus = 'cooking';
        else if (activeStatuses.every(s => s === 'pending')) overallStatus = 'pending';

        const stationLabel = station === 'juice' ? 'Juice Bar' : (station === 'main' ? 'Kitchen' : 'Kitchen & Bar');
        const stationItems = ticket.items.filter(i => !station || (i.station || 'main') === station);
        const maxPrep = Math.max(...stationItems.map(i => i.prepTimeMin || (station === 'juice' ? 5 : 15)), 10);

        const cookingAlert: FoodReadyAlert = {
          id: `cook_${ticket.id}_${station || 'all'}_${now}`,
          ticketId: ticket.id,
          tableId: ticket.tableId,
          tableName: ticket.tableName,
          server: ticket.server,
          serverId: ticket.serverId,
          station: station || 'all',
          stationLabel,
          itemsSummary: `Cooking started! (Timer: ${maxPrep} mins)`,
          type: 'cooking_started',
          estimatedMinutes: maxPrep,
          time: now,
        };

        const targetOrdId = ticket.orderId || ticket.orderNumber;
        const updatedOnlineOrders = targetOrdId
          ? (state.onlineOrders || []).map(o => {
            if (o.id === targetOrdId || o.orderNumber === targetOrdId) {
              return { ...o, status: 'PREPARING' as const };
            }
            return o;
          })
          : state.onlineOrders;

        if (targetOrdId) {
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { getActiveServerHttpUrl } = require('../services/syncService');
            const baseHttpUrl = getActiveServerHttpUrl();
            fetch(`${baseHttpUrl}/api/public/orders/${targetOrdId}/status`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ status: 'PREPARING' })
            }).catch(() => { });
          } catch (_) { }
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
            syncCloudOrderStatus(targetOrdId, { status: 'PREPARING', estimatedDeliveryMinutes: maxPrep });
          } catch (_) { }
        }

        notifySync();
        const prevAlerts = (state.foodReadyAlerts || []).filter(a => a && a.id !== cookingAlert.id && now - a.time < 30 * 60 * 1000);
        return {
          tickets: state.tickets.map(t => t.id === ticketId ? {
            ...t,
            cookingStartedAt: t.cookingStartedAt || now,
            status: overallStatus,
            stationStatuses: currentStationStatuses,
            items: updatedItems,
          } : t),
          onlineOrders: updatedOnlineOrders,
          lastFoodReadyAlert: cookingAlert,
          foodReadyAlerts: [cookingAlert, ...prevAlerts].slice(0, 25),
        };
      }),

      markItemReady: (ticketId, itemId, station) => set((state) => {
        const ticket = state.tickets.find(t => t.id === ticketId);
        if (!ticket) return state;

        const targetItem = ticket.items.find(i => i.id === itemId);
        if (!targetItem) return state;

        const itemStation = (targetItem.station || 'main') as 'main' | 'juice';
        const now = Date.now();

        const updatedItems: OrderItem[] = ticket.items.map(i => {
          if (i.id === itemId) {
            return {
              ...i,
              itemStatus: 'ready' as const,
              completed: true,
              readyAt: now,
            };
          }
          return i;
        });

        const stationItems = updatedItems.filter(i => (i.station || 'main') === itemStation);
        const allStationItemsReadyOrServed = stationItems.length > 0 && stationItems.every(i => i.itemStatus === 'ready' || i.itemStatus === 'served' || i.completed);

        const currentStationStatuses: StationStatusMap = {
          main: ticket.items.some(i => (i.station || 'main') === 'main')
            ? (ticket.stationStatuses?.main || ticket.status)
            : undefined,
          juice: ticket.items.some(i => (i.station || 'main') === 'juice')
            ? (ticket.stationStatuses?.juice || ticket.status)
            : undefined,
        };

        if (allStationItemsReadyOrServed) {
          currentStationStatuses[itemStation] = 'ready';
        }

        const activeStatuses = Object.values(currentStationStatuses).filter(Boolean) as ('pending' | 'cooking' | 'ready' | 'served')[];
        let overallStatus: Ticket['status'] = ticket.status;
        if (activeStatuses.every(s => s === 'served')) overallStatus = 'served';
        else if (activeStatuses.every(s => s === 'ready' || s === 'served')) overallStatus = 'ready';

        const alert: FoodReadyAlert = {
          id: `item_ready_${ticket.id}_${itemId}_${now}`,
          ticketId: ticket.id,
          tableId: ticket.tableId,
          tableName: ticket.tableName,
          server: ticket.server,
          serverId: ticket.serverId,
          station: itemStation,
          stationLabel: itemStation === 'juice' ? 'Juice Bar' : 'Kitchen',
          itemsSummary: `${targetItem.qty}x ${targetItem.name} (Ready to Serve Now!)`,
          type: 'item_ready',
          singleItemName: targetItem.name,
          time: now,
        };

        notifySync();
        const prevAlerts = (state.foodReadyAlerts || []).filter(a => a && a.id !== alert.id && now - a.time < 30 * 60 * 1000);
        return {
          tickets: state.tickets.map(t => t.id === ticketId ? {
            ...t,
            items: updatedItems,
            status: overallStatus,
            stationStatuses: currentStationStatuses,
          } : t),
          lastFoodReadyAlert: alert,
          foodReadyAlerts: [alert, ...prevAlerts].slice(0, 25),
        };
      }),

      markItemServed: (ticketId, itemId, station) => set((state) => {
        const ticket = state.tickets.find(t => t.id === ticketId);
        if (!ticket) return state;

        const targetItem = ticket.items.find(i => i.id === itemId);
        if (!targetItem) return state;

        const itemStation = (targetItem.station || 'main') as 'main' | 'juice';
        const now = Date.now();

        const updatedItems: OrderItem[] = ticket.items.map(i => {
          if (i.id === itemId) {
            return {
              ...i,
              itemStatus: 'served' as const,
              completed: true,
              servedAt: now,
            };
          }
          return i;
        });

        const stationItems = updatedItems.filter(i => (i.station || 'main') === itemStation);
        const allStationItemsServed = stationItems.length > 0 && stationItems.every(i => i.itemStatus === 'served');

        const currentStationStatuses: StationStatusMap = {
          main: ticket.items.some(i => (i.station || 'main') === 'main')
            ? (ticket.stationStatuses?.main || ticket.status)
            : undefined,
          juice: ticket.items.some(i => (i.station || 'main') === 'juice')
            ? (ticket.stationStatuses?.juice || ticket.status)
            : undefined,
        };

        if (allStationItemsServed) {
          currentStationStatuses[itemStation] = 'served';
        }

        const allItemsServed = updatedItems.every(i => i.itemStatus === 'served' || i.completed);
        const activeStatuses = Object.values(currentStationStatuses).filter(Boolean) as ('pending' | 'cooking' | 'ready' | 'served')[];
        let overallStatus: Ticket['status'] = ticket.status;
        if (allItemsServed || activeStatuses.every(s => s === 'served')) {
          overallStatus = 'served';
        }

        notifySync();
        return {
          tickets: state.tickets.map(t => t.id === ticketId ? {
            ...t,
            items: updatedItems,
            status: overallStatus,
            stationStatuses: currentStationStatuses,
            tableId: (t.isSettled && overallStatus === 'served') ? 'SETTLED-HISTORY' : t.tableId,
          } : t),
        };
      }),

      toggleTicketItem: (ticketId, itemId) => set((state) => {
        let updatedAlert: FoodReadyAlert | null = state.lastFoodReadyAlert || null;

        const updatedTickets = state.tickets.map(t => {
          if (t.id === ticketId) {
            const targetItem = t.items.find(i => i.id === itemId);
            const itemStation = (targetItem?.station || 'main') as 'main' | 'juice';

            const updatedItems = t.items.map(i => i.id === itemId ? { ...i, completed: !i.completed } : i);

            const currentStationStatuses: StationStatusMap = {
              main: t.items.some(i => (i.station || 'main') === 'main')
                ? (t.stationStatuses?.main || t.status)
                : undefined,
              juice: t.items.some(i => (i.station || 'main') === 'juice')
                ? (t.stationStatuses?.juice || t.status)
                : undefined,
            };

            const stationItems = updatedItems.filter(i => (i.station || 'main') === itemStation);
            const allStationCompleted = stationItems.length > 0 && stationItems.every(i => i.completed);

            if (allStationCompleted && currentStationStatuses[itemStation] === 'cooking') {
              currentStationStatuses[itemStation] = 'ready';
              const summary = stationItems.map(i => `${i.qty}x ${i.name}`).join(', ');
              updatedAlert = {
                id: `ready_${t.id}_${itemStation}_${Date.now()}`,
                ticketId: t.id,
                tableId: t.tableId,
                tableName: t.tableName,
                server: t.server,
                serverId: t.serverId,
                station: itemStation,
                stationLabel: itemStation === 'juice' ? 'Juice Bar' : 'Kitchen',
                itemsSummary: summary || 'Items Ready for Pickup',
                type: 'ready',
                time: Date.now(),
              };
            } else if (!allStationCompleted && currentStationStatuses[itemStation] === 'ready') {
              currentStationStatuses[itemStation] = 'cooking';
            }

            const activeStatuses = Object.values(currentStationStatuses).filter(Boolean) as ('cooking' | 'ready' | 'served')[];
            let overallStatus: Ticket['status'] = t.status;
            if (activeStatuses.length > 0) {
              if (activeStatuses.every(s => s === 'served')) {
                overallStatus = 'served';
              } else if (activeStatuses.every(s => s === 'ready' || s === 'served')) {
                overallStatus = 'ready';
              } else {
                overallStatus = 'cooking';
              }
            }

            return {
              ...t,
              items: updatedItems,
              stationStatuses: currentStationStatuses,
              status: overallStatus,
              readyAt: (status === 'ready' || overallStatus === 'ready') ? (t.readyAt || Date.now()) : t.readyAt,
              tableId: (t.isSettled && overallStatus === 'served') ? 'SETTLED-HISTORY' : t.tableId,
            };
          }
          return t;
        });

        notifySync();
        const nextAlertsList =
          updatedAlert && updatedAlert.id !== state.lastFoodReadyAlert?.id
            ? [updatedAlert, ...(state.foodReadyAlerts || []).filter(a => a && a.id !== updatedAlert!.id && Date.now() - a.time < 30 * 60 * 1000)].slice(0, 25)
            : (state.foodReadyAlerts || []);
        return {
          tickets: updatedTickets,
          lastFoodReadyAlert: updatedAlert,
          foodReadyAlerts: nextAlertsList,
        };
      }),

      bumpTicket: (ticketId, station) => set((state) => {
        const ticket = state.tickets.find(t => t.id === ticketId);
        if (!ticket) return state;

        let updatedAlert = state.lastFoodReadyAlert;
        if (updatedAlert && updatedAlert.ticketId === ticketId && (!station || updatedAlert.station === station || updatedAlert.station === 'all')) {
          updatedAlert = null;
        }

        if (station) {
          const now = Date.now();
          const updatedItems = ticket.items.map(item => {
            const itemSt = resolveMenuCatalogStation(item, state.menuItems, useSettingsStore.getState().settings.kdsAutoRouteBeverages !== false);
            if ((item.station || itemSt) === station || itemSt === station) {
              return { ...item, station: itemSt, itemStatus: 'served' as const, completed: true, servedAt: item.servedAt || now };
            }
            return { ...item, station: item.station || itemSt };
          });

          const hasMainItems = updatedItems.some(i => (i.station || 'main') === 'main');
          const hasJuiceItems = updatedItems.some(i => i.station === 'juice');
          const currentStationStatuses: StationStatusMap = {
            main: hasMainItems
              ? (station === 'main' ? 'served' : (ticket.stationStatuses?.main || (updatedItems.filter(i => (i.station || 'main') === 'main').every(i => i.itemStatus === 'served') ? 'served' : updatedItems.filter(i => (i.station || 'main') === 'main').every(i => i.itemStatus === 'ready' || i.itemStatus === 'served' || i.completed) ? 'ready' : ticket.status)))
              : undefined,
            juice: hasJuiceItems
              ? (station === 'juice' ? 'served' : (ticket.stationStatuses?.juice || (updatedItems.filter(i => i.station === 'juice').every(i => i.itemStatus === 'served') ? 'served' : updatedItems.filter(i => i.station === 'juice').every(i => i.itemStatus === 'ready' || i.itemStatus === 'served' || i.completed) ? 'ready' : ticket.status)))
              : undefined,
          };
          currentStationStatuses[station] = 'served';

          const activeStatuses = Object.values(currentStationStatuses).filter(Boolean) as ('pending' | 'cooking' | 'ready' | 'served')[];
          const allItemsServed = updatedItems.length > 0 && updatedItems.every(i => i.itemStatus === 'served');
          const overallStatus: Ticket['status'] = (allItemsServed || (activeStatuses.length > 0 && activeStatuses.every(s => s === 'served')))
            ? 'served'
            : (activeStatuses.every(s => s === 'ready' || s === 'served') ? 'ready' : 'cooking');

          notifySync();
          return {
            tickets: state.tickets.map(t => t.id === ticketId ? {
              ...t,
              items: updatedItems,
              stationStatuses: currentStationStatuses,
              status: overallStatus,
              tableId: (t.isSettled && overallStatus === 'served') ? 'SETTLED-HISTORY' : t.tableId,
            } : t),
            lastFoodReadyAlert: updatedAlert
          };
        }

        const allServedStatuses: StationStatusMap = {
          main: ticket.items.some(i => (i.station || 'main') === 'main') ? 'served' : undefined,
          juice: ticket.items.some(i => (i.station || 'main') === 'juice') ? 'served' : undefined,
        };

        notifySync();
        return {
          tickets: state.tickets.map(t => t.id === ticketId ? {
            ...t,
            status: 'served',
            items: t.items.map(i => ({ ...i, itemStatus: 'served' as const, completed: true })),
            stationStatuses: allServedStatuses,
            tableId: t.isSettled ? 'SETTLED-HISTORY' : t.tableId,
          } : t),
          lastFoodReadyAlert: updatedAlert
        };
      }),

      updateTicketStatus: (ticketId, status, station) => set((state) => {
        let updatedAlert: FoodReadyAlert | null = state.lastFoodReadyAlert || null;

        const updatedTickets = state.tickets.map(t => {
          if (t.id !== ticketId) return t;

          if (station) {
            const now = Date.now();
            const autoRouteBev = useSettingsStore.getState().settings.kdsAutoRouteBeverages !== false;
            const updatedItems = t.items.map(item => {
              const itemSt = resolveMenuCatalogStation(item, state.menuItems, autoRouteBev);
              if ((item.station || itemSt) === station || itemSt === station) {
                if (status === 'served') {
                  return { ...item, station: itemSt, itemStatus: 'served' as const, completed: true, servedAt: item.servedAt || now };
                } else if (status === 'ready') {
                  return { ...item, station: itemSt, itemStatus: 'ready' as const, completed: true, readyAt: item.readyAt || now };
                } else if (status === 'cooking') {
                  return { ...item, station: itemSt, itemStatus: 'cooking' as const, completed: false };
                }
              }
              return { ...item, station: item.station || itemSt };
            });

            const hasMainItems = updatedItems.some(i => (i.station || 'main') === 'main');
            const hasJuiceItems = updatedItems.some(i => i.station === 'juice');
            const currentStationStatuses: StationStatusMap = {
              main: hasMainItems
                ? (station === 'main' ? status : (t.stationStatuses?.main || t.status))
                : undefined,
              juice: hasJuiceItems
                ? (station === 'juice' ? status : (t.stationStatuses?.juice || t.status))
                : undefined,
            };
            currentStationStatuses[station] = status;

            const activeStatuses = Object.values(currentStationStatuses).filter(Boolean) as ('pending' | 'cooking' | 'ready' | 'served')[];
            let overallStatus: Ticket['status'] = t.status;
            if (activeStatuses.length > 0) {
              if (activeStatuses.every(s => s === 'served')) {
                overallStatus = 'served';
              } else if (activeStatuses.every(s => s === 'ready' || s === 'served')) {
                overallStatus = 'ready';
              } else if (activeStatuses.some(s => s === 'cooking' || s === 'ready' || s === 'served')) {
                overallStatus = 'cooking';
              } else {
                overallStatus = 'pending';
              }
            } else {
              overallStatus = status;
            }

            if (status === 'ready') {
              const stationItems = t.items
                .filter(i => (i.station || 'main') === station)
                .map(i => `${i.qty}x ${i.name}`)
                .join(', ');
              updatedAlert = {
                id: `ready_${t.id}_${station}_${Date.now()}`,
                ticketId: t.id,
                tableId: t.tableId,
                tableName: t.tableName,
                server: t.server,
                serverId: t.serverId,
                station,
                stationLabel: station === 'juice' ? 'Juice Bar' : 'Kitchen',
                itemsSummary: stationItems || 'Items Ready for Pickup',
                type: 'ready',
                time: Date.now(),
              };
              if (t.orderId) {
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
                  syncCloudOrderStatus(t.orderId, { status: 'READY' });
                } catch (_) { }
              }
            } else if (status === 'cooking') {
              const stationItems = t.items
                .filter(i => (i.station || 'main') === station)
                .map(i => `${i.qty}x ${i.name}`)
                .join(', ');
              updatedAlert = {
                id: `cook_${t.id}_${station}_${Date.now()}`,
                ticketId: t.id,
                tableId: t.tableId,
                tableName: t.tableName,
                server: t.server,
                serverId: t.serverId,
                station,
                stationLabel: station === 'juice' ? 'Juice Bar' : 'Kitchen',
                itemsSummary: stationItems ? `Cooking: ${stationItems}` : 'Cooking started in KDS',
                type: 'cooking_started',
                time: Date.now(),
              };
              if (t.orderId) {
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
                  syncCloudOrderStatus(t.orderId, { status: 'PREPARING' });
                } catch (_) { }
              }
            } else if (status === 'served') {
              if (updatedAlert && updatedAlert.ticketId === t.id && (updatedAlert.station === station || updatedAlert.station === 'all')) {
                updatedAlert = null;
              }
              if (t.orderId) {
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
                  syncCloudOrderStatus(t.orderId, { status: 'SERVED' });
                } catch (_) { }
              }
            }

            return {
              ...t,
              items: updatedItems,
              stationStatuses: currentStationStatuses,
              status: overallStatus,
              readyAt: (status === 'ready' || overallStatus === 'ready') ? (t.readyAt || Date.now()) : t.readyAt,
              tableId: (t.isSettled && overallStatus === 'served') ? 'SETTLED-HISTORY' : t.tableId,
            };
          }

          const fallbackStationStatuses: StationStatusMap = {
            main: t.items.some(i => (i.station || 'main') === 'main') ? status : undefined,
            juice: t.items.some(i => (i.station || 'main') === 'juice') ? status : undefined,
          };

          if (status === 'ready') {
            const allItemsSummary = t.items.map(i => `${i.qty}x ${i.name}`).join(', ');
            updatedAlert = {
              id: `ready_${t.id}_all_${Date.now()}`,
              ticketId: t.id,
              tableId: t.tableId,
              tableName: t.tableName,
              server: t.server,
              serverId: t.serverId,
              station: 'all',
              stationLabel: 'Kitchen',
              itemsSummary: allItemsSummary || 'Order Ready for Pickup',
              type: 'ready',
              time: Date.now(),
            };
            if (t.orderId) {
              try {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
                syncCloudOrderStatus(t.orderId, { status: 'READY' });
              } catch (_) { }
            }
          } else if (status === 'cooking') {
            const allItemsSummary = t.items.map(i => `${i.qty}x ${i.name}`).join(', ');
            updatedAlert = {
              id: `cook_${t.id}_all_${Date.now()}`,
              ticketId: t.id,
              tableId: t.tableId,
              tableName: t.tableName,
              server: t.server,
              serverId: t.serverId,
              station: 'all',
              stationLabel: 'Kitchen',
              itemsSummary: allItemsSummary ? `Cooking: ${allItemsSummary}` : 'Cooking started in KDS',
              type: 'cooking_started',
              time: Date.now(),
            };
            if (t.orderId) {
              try {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
                syncCloudOrderStatus(t.orderId, { status: 'PREPARING' });
              } catch (_) { }
            }
          } else if (status === 'served') {
            if (updatedAlert && updatedAlert.ticketId === t.id) {
              updatedAlert = null;
            }
            if (t.orderId) {
              try {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const { syncCloudOrderStatus } = require('../services/cloudMenuBridge');
                syncCloudOrderStatus(t.orderId, { status: 'SERVED' });
              } catch (_) { }
            }
          }

          return {
            ...t,
            status,
            items: t.items.map(i => ({
              ...i,
              itemStatus: status,
              completed: status === 'ready' || status === 'served',
              readyAt: status === 'ready' ? (i.readyAt || Date.now()) : i.readyAt,
            })),
            stationStatuses: fallbackStationStatuses,
            readyAt: status === 'ready' ? (t.readyAt || Date.now()) : t.readyAt,
            tableId: (t.isSettled && status === 'served') ? 'SETTLED-HISTORY' : t.tableId,
          };
        });

        notifySync();
        const nextAlertsList =
          updatedAlert && updatedAlert.id !== state.lastFoodReadyAlert?.id
            ? [updatedAlert, ...(state.foodReadyAlerts || []).filter(a => a && a.id !== updatedAlert!.id && Date.now() - a.time < 30 * 60 * 1000)].slice(0, 25)
            : (state.foodReadyAlerts || []);
        return {
          tickets: updatedTickets,
          lastFoodReadyAlert: updatedAlert,
          foodReadyAlerts: nextAlertsList,
        };
      }),

      serveTableTickets: (tableId) => set((state) => {
        markLocalTableMutated(tableId);
        const isTicketReady = (t: Ticket) =>
          t.tableId === tableId &&
          (t.status === 'ready' ||
            t.stationStatuses?.main === 'ready' ||
            t.stationStatuses?.juice === 'ready' ||
            (Array.isArray(t.items) && t.items.some(i => i.itemStatus === 'ready')));

        const hasReady = state.tickets.some(isTicketReady);
        if (!hasReady) return state;

        const updatedTickets = state.tickets.map(t => {
          if (isTicketReady(t)) {
            const servedStatuses: StationStatusMap = {
              main: t.items.some(i => (i.station || 'main') === 'main') ? 'served' : undefined,
              juice: t.items.some(i => (i.station || 'main') === 'juice') ? 'served' : undefined,
            };
            return {
              ...t,
              status: 'served' as const,
              items: t.items.map(i => ({ ...i, itemStatus: 'served' as const, completed: true })),
              stationStatuses: servedStatuses
            };
          }
          return t;
        });

        let updatedAlert = state.lastFoodReadyAlert;
        if (updatedAlert && updatedAlert.tableId === tableId) {
          updatedAlert = null;
        }

        notifySync();
        return {
          tickets: updatedTickets,
          tables: state.tables.map(t =>
            t.id === tableId && t.status !== 'billed' ? { ...t, status: 'occupied' } : t
          ),
          lastFoodReadyAlert: updatedAlert
        };
      }),

      markTableBilled: (tableId, invoiceId, updatedOrders, updatedBillTotal, extraCharge, extraChargeReason) => set((state) => {
        markLocalTableMutated(tableId);
        const now = Date.now();

        notifySync();
        return {
          tables: state.tables.map(t => {
            if (t.id !== tableId) return t;
            const nextOrders = Array.isArray(updatedOrders) ? updatedOrders.map(i => ({ ...i })) : t.orders;
            const nextBillTotal =
              typeof updatedBillTotal === 'number'
                ? updatedBillTotal
                : Array.isArray(updatedOrders)
                  ? updatedOrders.reduce((s, it) => s + (it.price || 0) * (it.qty || 1), 0)
                  : (t.billTotal || 0);
            const hasExtraArg = typeof extraCharge === 'number';
            const resolvedExtra = hasExtraArg ? Math.max(0, Number(extraCharge) || 0) : (t.extraCharge || 0);
            const resolvedReason = hasExtraArg
              ? (resolvedExtra > 0 ? String(extraChargeReason || '').trim() || undefined : undefined)
              : t.extraChargeReason;
            return {
              ...t,
              status: 'billed' as const,
              isPaid: false,
              lastInvoiceId: invoiceId,
              occupiedSince: Math.max(Number(t.occupiedSince || 0), Number(t.lastSettledAt || 0) + 1000) || now,
              billedAt: now,
              tempBillPrintedTotal: Math.max(resolveCurrentSittingTempBillTotal(t), Number(nextBillTotal || 0)),
              tempBillPrintedAt: now,
              tempBillPrintCount: Number(t.tempBillPrintCount || 0) + 1,
              orders: nextOrders,
              billTotal: nextBillTotal,
              extraCharge: resolvedExtra > 0 ? resolvedExtra : undefined,
              extraChargeReason: resolvedReason,
              ordersUpdatedAt: Array.isArray(updatedOrders) ? now : (t.ordersUpdatedAt || now),
            };
          }),
        };
      }),

      reconcileTableCartItems: (tableId, finalCart, finalSubTotal, minusItems, options) => set((state) => {
        markLocalTableMutated(tableId);
        const now = Date.now();
        const remainingMinus = new Map<string, { id: string; name: string; qty: number }>();
        (minusItems || []).forEach((m) => {
          if (m && m.qty > 0) {
            const key = String(m.id || m.name);
            const prev = remainingMinus.get(key);
            if (prev) prev.qty += m.qty;
            else remainingMinus.set(key, { ...m });
          }
        });

        const nextDeletedIds: string[] = [];
        const updatedTickets: Ticket[] = [];
        // Walk tickets newest-first when deducting minus quantities
        for (const tk of state.tickets || []) {
          if (tk.isSettled || tk.tableId !== tableId || remainingMinus.size === 0) {
            updatedTickets.push(tk);
            continue;
          }

          let tkChanged = false;
          const nextTkItems: OrderItem[] = [];
          for (const it of tk.items || []) {
            const matchKey =
              remainingMinus.has(it.id)
                ? it.id
                : Array.from(remainingMinus.keys()).find((k) => {
                  const m = remainingMinus.get(k);
                  return m && m.name.trim().toLowerCase() === (it.name || '').trim().toLowerCase();
                });

            if (matchKey) {
              const rem = remainingMinus.get(matchKey)!;
              if (rem.qty > 0 && it.qty > 0) {
                const deduct = Math.min(it.qty, rem.qty);
                rem.qty -= deduct;
                if (rem.qty <= 0) remainingMinus.delete(matchKey);
                tkChanged = true;
                const leftQty = it.qty - deduct;
                if (leftQty > 0) {
                  const prevNote = (it.notes || '').trim();
                  const tag = `[CANCELLED -${deduct}x]`;
                  nextTkItems.push({
                    ...it,
                    qty: leftQty,
                    notes: prevNote ? `${prevNote} • ${tag}` : tag,
                  });
                }
                continue;
              }
            }
            nextTkItems.push(it);
          }

          if (tkChanged) {
            if (nextTkItems.length === 0) {
              nextDeletedIds.push(tk.id);
              continue;
            }
            updatedTickets.push({
              ...tk,
              items: nextTkItems,
              itemsUpdatedAt: now,
            });
          } else {
            updatedTickets.push(tk);
          }
        }

        const updatedTables = state.tables.map((t) => {
          if (t.id !== tableId) return t;
          return {
            ...t,
            orders: finalCart.map((i) => ({ ...i })),
            billTotal: finalSubTotal,
            ordersUpdatedAt: now,
          };
        });

        if (!options?.skipSync) {
          notifySync();
        }
        return {
          tables: updatedTables,
          tickets: updatedTickets,
          ...(nextDeletedIds.length > 0
            ? {
              deletedTicketIds: Array.from(
                new Set([...(state.deletedTicketIds || []), ...nextDeletedIds])
              ).slice(-400),
            }
            : {}),
        };
      }),

      recordWaiterPaymentCollection: (payload) => set((state) => {
        markLocalTableMutated(payload.tableId);
        const now = Date.now();
        const collection: WaiterPaymentCollection = {
          ...payload,
          id: `wpay_${payload.tableId}_${now}`,
          collectedAt: now,
          status: 'pending_cashier',
        };
        notifySync();
        return {
          tables: state.tables.map((t) =>
            t.id === payload.tableId
              ? {
                ...t,
                status: 'occupied',
                isPaid: false,
                billTotal: payload.totalAmount || t.billTotal || 0,
                server: payload.collectedByWaiter || t.server,
                serverId: payload.collectedByWaiterId || t.serverId,
                occupiedSince: t.occupiedSince || now,
                waiterPaymentCollection: collection,
              }
              : t
          ),
        };
      }),

      cancelWaiterPaymentCollection: (tableId) => set((state) => {
        markLocalTableMutated(tableId);
        notifySync();
        return {
          tables: state.tables.map((t) =>
            t.id === tableId
              ? {
                ...t,
                waiterPaymentCollection: null,
              }
              : t
          ),
        };
      }),

      clearBillPaidAlert: (tableIdOrName?: string) => set((state) => {
        if (!tableIdOrName) {
          notifySync();
          return { lastBillPaidAlert: null };
        }
        const alert = state.lastBillPaidAlert;
        if (!alert) return { lastBillPaidAlert: null };
        const query = tableIdOrName.trim().toLowerCase();
        const matches =
          (alert.id && alert.id.toLowerCase() === query) ||
          alert.tableId.toLowerCase() === query ||
          alert.tableName.trim().toLowerCase() === query;
        notifySync();
        return { lastBillPaidAlert: matches ? null : alert };
      }),

      clearFoodReadyAlert: (alertIdOrTableId?: string) => set((state) => {
        if (!alertIdOrTableId) {
          notifySync();
          return { lastFoodReadyAlert: null };
        }
        const query = alertIdOrTableId.trim().toLowerCase();
        const matchesAlert = (a: FoodReadyAlert) =>
          a.id === alertIdOrTableId ||
          a.ticketId === alertIdOrTableId ||
          a.tableId.trim().toLowerCase() === query ||
          a.tableName.trim().toLowerCase() === query;

        const current = state.lastFoodReadyAlert;
        const nextLast = current && matchesAlert(current) ? null : current;
        const nextList = (state.foodReadyAlerts || []).filter((a) => !matchesAlert(a));
        notifySync();
        return { lastFoodReadyAlert: nextLast, foodReadyAlerts: nextList };
      }),

      upsertPendingTakeaway: (entry, options) => set((state) => {
        if (!entry || !entry.id) return state;
        const now = Date.now();
        const existingList = Array.isArray(state.pendingTakeaways) ? state.pendingTakeaways : [];
        const existing = existingList.find((p) => p && p.id === entry.id);
        const mergedTicketIds = Array.from(
          new Set([
            ...(existing?.ticketIds || []),
            ...(Array.isArray(entry.ticketIds) ? entry.ticketIds : []),
          ].filter(Boolean))
        );
        const nextRec: PendingTakeawayOrder = {
          ...(existing || {}),
          ...entry,
          customerName: String(entry.customerName || existing?.customerName || 'Guest').trim(),
          items: Array.isArray(entry.items) ? entry.items.map((i) => ({ ...i })) : (existing?.items || []),
          hasKotSent: Boolean(entry.hasKotSent || existing?.hasKotSent),
          isBillPrinted: Boolean(entry.isBillPrinted || existing?.isBillPrinted),
          pendingBillId: entry.pendingBillId || existing?.pendingBillId,
          ticketIds: mergedTicketIds,
          createdAt: existing?.createdAt || entry.createdAt || now,
          updatedAt: Math.max(now, Number(existing?.updatedAt || 0) + 1),
        };
        const others = existingList.filter((p) => p && p.id !== entry.id);
        const active = [nextRec, ...others].filter((p) => p.status !== 'settled' && p.status !== 'cancelled');
        const archived = [nextRec, ...others]
          .filter((p) => p.status === 'settled' || p.status === 'cancelled')
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
          .slice(0, 80);
        if (!options?.skipSync) {
          notifySync();
        }
        return {
          pendingTakeaways: [...active, ...archived],
        };
      }),

      settlePendingTakeaway: (id, invoiceId) => set((state) => {
        if (!id) return state;
        const now = Date.now();
        const existingList = Array.isArray(state.pendingTakeaways) ? state.pendingTakeaways : [];
        const target = existingList.find((p) => p && p.id === id);
        const ticketIdSet = new Set(target?.ticketIds || []);
        const nextList = existingList.map((p) =>
          p && p.id === id
            ? {
              ...p,
              status: 'settled' as const,
              settledAt: now,
              updatedAt: Math.max(now, Number(p.updatedAt || 0) + 1),
              settledInvoiceId: invoiceId || p.settledInvoiceId,
            }
            : p
        );
        const archivedTickets = capTicketsWithHistory(
          (state.tickets || []).map((t) =>
            t && !t.isSettled && (t.tableId === id || ticketIdSet.has(t.id))
              ? archiveTicketForSettlement(t, now)
              : t
          )
        );
        const nextPendingByTable = { ...(state.invoiceSequenceState?.pendingByTableId || {}) };
        if (nextPendingByTable[id]) delete nextPendingByTable[id];
        notifySync();
        return {
          pendingTakeaways: nextList,
          tickets: archivedTickets,
          ...(state.invoiceSequenceState
            ? {
              invoiceSequenceState: {
                ...state.invoiceSequenceState,
                pendingByTableId: nextPendingByTable,
              },
            }
            : {}),
        };
      }),

      cancelPendingTakeaway: (id) => set((state) => {
        if (!id) return state;
        const now = Date.now();
        const existingList = Array.isArray(state.pendingTakeaways) ? state.pendingTakeaways : [];
        const target = existingList.find((p) => p && p.id === id);
        const linkedIds = new Set(target?.ticketIds || []);
        const removedTicketIds: string[] = [];
        const remainingTickets = (state.tickets || []).filter((t) => {
          if (!t) return false;
          if (!t.isSettled && (t.tableId === id || linkedIds.has(t.id))) {
            removedTicketIds.push(t.id);
            return false;
          }
          return true;
        });
        const nextPendingByTable = { ...(state.invoiceSequenceState?.pendingByTableId || {}) };
        if (nextPendingByTable[id]) delete nextPendingByTable[id];
        notifySync();
        return {
          pendingTakeaways: existingList.map((p) =>
            p && p.id === id
              ? {
                ...p,
                status: 'cancelled' as const,
                updatedAt: Math.max(now, Number(p.updatedAt || 0) + 1),
              }
              : p
          ),
          tickets: remainingTickets,
          deletedTicketIds: Array.from(new Set([...(state.deletedTicketIds || []), ...removedTicketIds])).slice(-400),
          ...(state.invoiceSequenceState
            ? {
              invoiceSequenceState: {
                ...state.invoiceSequenceState,
                pendingByTableId: nextPendingByTable,
              },
            }
            : {}),
        };
      }),

      settleBill: (tableId) => set((state) => {
        markLocalTableMutated(tableId);
        const targetTable = state.tables.find(t => t.id === tableId);
        const targetTableName = targetTable?.name;
        const alert = state.lastBillPaidAlert;
        const matchesAlert = alert && (
          alert.tableId === tableId ||
          (targetTableName && alert.tableName.trim().toLowerCase() === targetTableName.trim().toLowerCase())
        );

        const foodAlert = state.lastFoodReadyAlert;
        const matchesFoodAlert = foodAlert && (
          foodAlert.tableId === tableId ||
          (targetTableName && foodAlert.tableName.trim().toLowerCase() === targetTableName.trim().toLowerCase())
        );

        const now = Date.now();
        const linkedReservationId = targetTable?.reservationId;

        // Phase 4 #13B: Merged Child Table Guard — if releasing a secondary joined table while its primary
        // table is still active, rescue any stray items/tickets onto the primary table instead of orphaning them!
        if (targetTable?.mergedInto) {
          const primaryTbl = state.tables.find(
            (t) => t && t.id === targetTable.mergedInto && (t.status === 'occupied' || t.status === 'billed')
          );
          if (primaryTbl) {
            const rescuedOrders = (primaryTbl.orders || []).map((o) => ({ ...o }));
            (targetTable.orders || []).forEach((childIt) => {
              if (!childIt || Number(childIt.qty || 0) <= 0) return;
              const same = rescuedOrders.find(
                (o) => o.id === childIt.id && Math.round(Number(o.price || 0)) === Math.round(Number(childIt.price || 0))
              );
              if (same) same.qty += childIt.qty;
              else rescuedOrders.push({ ...childIt });
            });
            const rescuedBill = rescuedOrders.reduce((s, it) => s + Number(it.price || 0) * Number(it.qty || 1), 0);
            notifySync();
            return {
              tables: state.tables.map((t) => {
                if (t.id === primaryTbl.id) {
                  return { ...t, orders: rescuedOrders, billTotal: Math.max(Number(t.billTotal || 0), rescuedBill), ordersUpdatedAt: now };
                }
                if (t.id === tableId) {
                  return { ...t, status: 'available' as const, orders: [], billTotal: 0, mergedInto: undefined, lastSettledAt: now };
                }
                return t;
              }),
              tickets: (state.tickets || []).map((tk) =>
                tk && !tk.isSettled && tk.tableId === tableId
                  ? { ...tk, tableId: primaryTbl.id, tableName: `${primaryTbl.name} (From ${targetTable.name})` }
                  : tk
              ),
            };
          }
        }

        const archivedTickets = capTicketsWithHistory(
          (state.tickets || []).map(t =>
            (t.tableId === tableId || (t.settledTableId === tableId && !t.isSettled))
              ? archiveTicketForSettlement(t, now)
              : t
          )
        );

        const nextPendingByTable = { ...(state.invoiceSequenceState?.pendingByTableId || {}) };
        if (nextPendingByTable[tableId]) {
          delete nextPendingByTable[tableId];
        }

        notifySync();
        return {
          ...(state.invoiceSequenceState
            ? {
              invoiceSequenceState: {
                ...state.invoiceSequenceState,
                pendingByTableId: nextPendingByTable,
              },
            }
            : {}),
          tables: state.tables.map(t =>
            (t.id === tableId || t.mergedInto === tableId) ? {
              ...t,
              status: 'available',
              billTotal: 0,
              server: undefined,
              serverId: undefined,
              orders: [],
              extraCharge: undefined,
              extraChargeReason: undefined,
              isPaid: false,
              lastInvoiceId: undefined,
              occupiedSince: undefined,
              billedAt: undefined,
              tempBillPrintedTotal: undefined,
              tempBillPrintedAt: undefined,
              tempBillPrintedBy: undefined,
              tempBillPrintCount: undefined,
              splitBillCount: undefined,
              ordersUpdatedAt: undefined,
              lastSettledAt: Math.max(
                now,
                Number(t.lastSettledAt || 0) + 1,
                Number(t.billedAt || 0) + 1,
                Number(t.ordersUpdatedAt || 0) + 1,
                Number(t.occupiedSince || 0) + 1
              ),
              mergedInto: undefined,
              reservationId: undefined,
              waiterPaymentCollection: null,
              lastMoveNote: undefined,
              lastMovedFrom: undefined,
              lastMovedAt: undefined,
              lastMovedBy: undefined,
            } : t
          ),
          reservations: (state.reservations || []).map(r => {
            if (r.status === 'seated' && (r.id === linkedReservationId || r.tableId === tableId)) {
              return { ...r, status: 'completed' as const, updatedAt: now };
            }
            return r;
          }),
          tickets: archivedTickets,
          lastBillPaidAlert: matchesAlert ? null : state.lastBillPaidAlert,
          lastFoodReadyAlert: matchesFoodAlert ? null : state.lastFoodReadyAlert
        };
      }),

      dismissTicket: (ticketId, options) => set((state) => {
        const target = (state.tickets || []).find(t => t.id === ticketId);
        if (target?.tableId) markLocalTableMutated(target.tableId);
        const now = Date.now();
        const isSettlement = Boolean(options?.isSettlementCleanup);
        const remainingTickets = isSettlement
          ? capTicketsWithHistory((state.tickets || []).map(t => (t.id === ticketId ? archiveTicketForSettlement(t, now) : t)))
          : (state.tickets || []).filter(t => t.id !== ticketId);
        let updatedTables = state.tables;
        const targetTable = target && target.tableId ? state.tables.find(t => t.id === target.tableId) : undefined;
        if (target && target.tableId) {
          const tableRemaining = remainingTickets.filter(t => !t.isSettled && t.tableId === target.tableId);
          updatedTables = state.tables.map(t => {
            if (t.id !== target.tableId) return t;
            if (tableRemaining.length === 0 && t.status !== 'billed') {
              return {
                ...t,
                status: 'available',
                billTotal: 0,
                server: undefined,
                orders: [],
                isPaid: false,
                lastInvoiceId: undefined,
                occupiedSince: undefined,
                lastSettledAt: now,
                lastMoveNote: undefined,
                lastMovedFrom: undefined,
                lastMovedAt: undefined,
                lastMovedBy: undefined,
              };
            }
            if (tableRemaining.length > 0) {
              const newOrders = tableRemaining.flatMap(tk => (tk.items || []).map(i => ({ ...i })));
              const newTotal = tableRemaining.reduce(
                (sum, tk) => sum + (tk.items || []).reduce((s, it) => s + ((it.price || 0) * (it.qty || 1)), 0),
                0
              );
              return {
                ...t,
                billTotal: newTotal,
                orders: newOrders,
              };
            }
            return t;
          });
        }

        let nextCancelledLogs = state.cancelledOrderLogs || [];
        let nextCancelledAlert = state.lastOrderCancelledAlert || null;

        if (!options?.isSettlementCleanup && target) {
          const actor = resolveCurrentAuthActor();
          const cancelledItems = buildCancelledItemsList(target.items);
          const totalQty = cancelledItems.reduce((s, i) => s + i.qty, 0);
          const totalAmount = cancelledItems.reduce((s, i) => s + i.lineTotal, 0);
          const orderType: 'dine-in' | 'takeaway' | 'delivery' =
            target.tableId === 'delivery'
              ? 'delivery'
              : target.tableId === 'takeaway'
                ? 'takeaway'
                : 'dine-in';
          const cleanReason = (options?.reason || '').trim() || 'Cancelled from POS Running Orders';
          const cancelledBy = (options?.cancelledBy || '').trim() || actor.name;
          const cancelledByRole = (options?.cancelledByRole || '').trim() || actor.role;
          const floor = targetTable ? getTableFloor(targetTable) : undefined;
          const logId = `cncl_${now}_${Math.random().toString(36).substring(2, 6)}`;
          const logEntry: CancelledOrderLog = {
            id: logId,
            ticketId: target.id,
            orderNumber: target.orderNumber,
            tableId: target.tableId,
            tableName: targetTable?.name || target.tableName || target.tableId,
            floor,
            orderType,
            server: target.server || targetTable?.server || 'Staff',
            cancelledBy,
            cancelledByRole,
            reason: cleanReason,
            source: options?.source || 'cancel_ticket',
            roundNumber: target.roundNumber,
            isAddOn: target.isAddOn,
            ticketStatusAtCancel: target.status,
            items: cancelledItems,
            totalQty,
            totalAmount,
            timePlaced: target.timePlaced || now,
            cancelledAt: now,
          };
          nextCancelledLogs = [logEntry, ...nextCancelledLogs].slice(0, 1500);
          nextCancelledAlert = {
            id: `alert_${logId}`,
            logId,
            ticketId: target.id,
            tableId: target.tableId,
            tableName: logEntry.tableName,
            floor,
            cancelledBy,
            cancelledByRole,
            reason: cleanReason,
            source: logEntry.source,
            itemsSummary: summarizeCancelledItems(cancelledItems),
            totalQty,
            totalAmount,
            time: now,
          };
        }

        notifySync();
        return {
          tables: updatedTables,
          tickets: remainingTickets,
          ...(isSettlement
            ? {}
            : { deletedTicketIds: Array.from(new Set([...(state.deletedTicketIds || []), ticketId])).slice(-400) }),
          cancelledOrderLogs: nextCancelledLogs,
          lastOrderCancelledAlert: nextCancelledAlert,
        };
      }),

      cancelTicketItem: (ticketId, itemId, options) => set((state) => {
        const target = (state.tickets || []).find((t) => t.id === ticketId);
        if (!target) return state;
        if (target.tableId) markLocalTableMutated(target.tableId);
        const targetItem = (target.items || []).find((i) => i.id === itemId);
        if (!targetItem) return state;

        const now = Date.now();
        const actor = resolveCurrentAuthActor();
        const cancelQty = options?.qty && options.qty > 0 && options.qty < targetItem.qty ? options.qty : targetItem.qty;
        const remainingItemQty = targetItem.qty - cancelQty;

        const nextTicketItems =
          remainingItemQty > 0
            ? target.items.map((i) => (i.id === itemId ? { ...i, qty: remainingItemQty } : i))
            : target.items.filter((i) => i.id !== itemId);

        const ticketEmptied = nextTicketItems.length === 0;
        const nextTickets = ticketEmptied
          ? (state.tickets || []).filter((t) => t.id !== ticketId)
          : (state.tickets || []).map((t) => (t.id === ticketId ? { ...t, items: nextTicketItems } : t));

        const targetTable = state.tables.find((t) => t.id === target.tableId);
        let updatedTables = state.tables;
        if (target.tableId && target.tableId !== 'takeaway' && target.tableId !== 'delivery') {
          const tableRemaining = nextTickets.filter((t) => t.tableId === target.tableId);
          updatedTables = state.tables.map((t) => {
            if (t.id !== target.tableId) return t;
            if (tableRemaining.length === 0 && t.status !== 'billed') {
              return {
                ...t,
                status: 'available' as const,
                billTotal: 0,
                server: undefined,
                orders: [],
                isPaid: false,
                lastInvoiceId: undefined,
                occupiedSince: undefined,
                lastSettledAt: now,
                waiterPaymentCollection: null,
              };
            }
            const newOrders = tableRemaining.flatMap((tk) => (tk.items || []).map((i) => ({ ...i })));
            const newTotal = tableRemaining.reduce(
              (sum, tk) => sum + (tk.items || []).reduce((s, it) => s + (it.price || 0) * (it.qty || 1), 0),
              0
            );
            return {
              ...t,
              billTotal: newTotal,
              orders: newOrders,
            };
          });
        }

        const cancelledItems: CancelledOrderItem[] = [
          {
            id: targetItem.id,
            name: targetItem.name,
            qty: cancelQty,
            price: targetItem.price || 0,
            lineTotal: (targetItem.price || 0) * cancelQty,
            station: targetItem.station,
            notes: targetItem.notes,
            itemStatus: targetItem.itemStatus || target.status,
          },
        ];
        const totalAmount = (targetItem.price || 0) * cancelQty;
        const orderType: 'dine-in' | 'takeaway' | 'delivery' =
          target.tableId === 'delivery' ? 'delivery' : target.tableId === 'takeaway' ? 'takeaway' : 'dine-in';
        const cleanReason = (options?.reason || '').trim() || 'Item cancelled from Running KOT';
        const cancelledBy = (options?.cancelledBy || '').trim() || actor.name;
        const cancelledByRole = (options?.cancelledByRole || '').trim() || actor.role;
        const floor = targetTable ? getTableFloor(targetTable) : undefined;
        const logId = `cncl_${now}_kitem_${Math.random().toString(36).substring(2, 6)}`;
        const logEntry: CancelledOrderLog = {
          id: logId,
          ticketId: target.id,
          orderNumber: target.orderNumber,
          tableId: target.tableId,
          tableName: targetTable?.name || target.tableName || target.tableId,
          floor,
          orderType,
          server: target.server || targetTable?.server || 'Staff',
          cancelledBy,
          cancelledByRole,
          reason: cleanReason,
          source: options?.source || 'cancel_item',
          roundNumber: target.roundNumber,
          isAddOn: target.isAddOn,
          ticketStatusAtCancel: targetItem.itemStatus || target.status,
          items: cancelledItems,
          totalQty: cancelQty,
          totalAmount,
          timePlaced: target.timePlaced || now,
          cancelledAt: now,
        };
        const nextCancelledAlert: OrderCancelledAlert = {
          id: `alert_${logId}`,
          logId,
          ticketId: target.id,
          tableId: target.tableId,
          tableName: logEntry.tableName,
          floor,
          cancelledBy,
          cancelledByRole,
          reason: cleanReason,
          source: logEntry.source,
          itemsSummary: summarizeCancelledItems(cancelledItems),
          totalQty: cancelQty,
          totalAmount,
          time: now,
        };

        notifySync();
        return {
          tables: updatedTables,
          tickets: nextTickets,
          ...(ticketEmptied
            ? { deletedTicketIds: Array.from(new Set([...(state.deletedTicketIds || []), ticketId])).slice(-400) }
            : {}),
          cancelledOrderLogs: [logEntry, ...(state.cancelledOrderLogs || [])].slice(0, 1500),
          lastOrderCancelledAlert: nextCancelledAlert,
        };
      }),

      clearTableTickets: (tableId, options) => set((state) => {
        markLocalTableMutated(tableId);
        const removedTickets = (state.tickets || []).filter(t => t.tableId === tableId);
        const removedIds = removedTickets.map(t => t.id);
        const targetTable = state.tables.find(t => t.id === tableId);
        const now = Date.now();

        let nextCancelledLogs = state.cancelledOrderLogs || [];
        let nextCancelledAlert = state.lastOrderCancelledAlert || null;

        if (!options?.isSettlementCleanup) {
          const actor = resolveCurrentAuthActor();
          const cleanReason = (options?.reason || '').trim() || 'Table released without billing';
          const cancelledBy = (options?.cancelledBy || '').trim() || actor.name;
          const cancelledByRole = (options?.cancelledByRole || '').trim() || actor.role;
          const floor = targetTable ? getTableFloor(targetTable) : undefined;
          const orderType: 'dine-in' | 'takeaway' | 'delivery' =
            tableId === 'delivery' ? 'delivery' : tableId === 'takeaway' ? 'takeaway' : 'dine-in';

          const newEntries: CancelledOrderLog[] = [];
          if (removedTickets.length > 0) {
            removedTickets.forEach((tk, idx) => {
              const items = buildCancelledItemsList(tk.items);
              const totalQty = items.reduce((s, i) => s + i.qty, 0);
              const totalAmount = items.reduce((s, i) => s + i.lineTotal, 0);
              newEntries.push({
                id: `cncl_${now}_${idx}_${Math.random().toString(36).substring(2, 6)}`,
                ticketId: tk.id,
                orderNumber: tk.orderNumber,
                tableId: tk.tableId,
                tableName: targetTable?.name || tk.tableName || tableId,
                floor,
                orderType,
                server: tk.server || targetTable?.server || 'Staff',
                cancelledBy,
                cancelledByRole,
                reason: cleanReason,
                source: options?.source || 'release_table',
                roundNumber: tk.roundNumber,
                isAddOn: tk.isAddOn,
                ticketStatusAtCancel: tk.status,
                items,
                totalQty,
                totalAmount,
                timePlaced: tk.timePlaced || now,
                cancelledAt: now,
              });
            });
          } else if (targetTable && !targetTable.isPaid && Array.isArray(targetTable.orders) && targetTable.orders.length > 0) {
            const items = buildCancelledItemsList(targetTable.orders);
            const totalQty = items.reduce((s, i) => s + i.qty, 0);
            const totalAmount = items.reduce((s, i) => s + i.lineTotal, 0);
            newEntries.push({
              id: `cncl_${now}_tbl_${Math.random().toString(36).substring(2, 6)}`,
              ticketId: `TBL-${targetTable.name.replace(/\s+/g, '')}`,
              tableId: targetTable.id,
              tableName: targetTable.name,
              floor,
              orderType: 'dine-in',
              server: targetTable.server || 'Staff',
              cancelledBy,
              cancelledByRole,
              reason: cleanReason,
              source: options?.source || 'release_table',
              items,
              totalQty,
              totalAmount,
              timePlaced: targetTable.occupiedSince || now,
              cancelledAt: now,
            });
          }

          if (newEntries.length > 0) {
            nextCancelledLogs = [...newEntries, ...nextCancelledLogs].slice(0, 1500);
            const allItems = newEntries.flatMap((e) => e.items);
            const combinedQty = allItems.reduce((s, i) => s + i.qty, 0);
            const combinedAmt = allItems.reduce((s, i) => s + i.lineTotal, 0);
            nextCancelledAlert = {
              id: `alert_${newEntries[0].id}`,
              logId: newEntries[0].id,
              ticketId: newEntries.length === 1 ? newEntries[0].ticketId : `${newEntries.length} KOTs`,
              tableId,
              tableName: targetTable?.name || newEntries[0].tableName,
              floor,
              cancelledBy,
              cancelledByRole,
              reason: cleanReason,
              source: options?.source || 'release_table',
              itemsSummary: summarizeCancelledItems(allItems),
              totalQty: combinedQty,
              totalAmount: combinedAmt,
              time: now,
            };
          }
        }

        notifySync();
        const isSettlement = Boolean(options?.isSettlementCleanup);
        const nextTickets = isSettlement
          ? capTicketsWithHistory((state.tickets || []).map(t => (t.tableId === tableId ? archiveTicketForSettlement(t, now) : t)))
          : (state.tickets || []).filter(t => t.tableId !== tableId);
        return {
          tables: state.tables.map(t =>
            t.id === tableId && (t.status !== 'billed' || !isSettlement)
              ? {
                ...t,
                status: 'available',
                billTotal: 0,
                server: undefined,
                serverId: undefined,
                orders: [],
                extraCharge: undefined,
                extraChargeReason: undefined,
                isPaid: false,
                lastInvoiceId: undefined,
                occupiedSince: undefined,
                billedAt: undefined,
                ordersUpdatedAt: undefined,
                tempBillPrintedTotal: undefined,
                tempBillPrintedAt: undefined,
                tempBillPrintedBy: undefined,
                tempBillPrintCount: undefined,
                splitBillCount: undefined,
                lastSettledAt: Math.max(
                  now,
                  Number(t.lastSettledAt || 0) + 1,
                  Number(t.billedAt || 0) + 1,
                  Number(t.ordersUpdatedAt || 0) + 1,
                  Number(t.occupiedSince || 0) + 1
                ),
                waiterPaymentCollection: null,
                lastMoveNote: undefined,
                lastMovedFrom: undefined,
                lastMovedAt: undefined,
                lastMovedBy: undefined,
              }
              : t
          ),
          tickets: nextTickets,
          ...(isSettlement
            ? {}
            : { deletedTicketIds: Array.from(new Set([...(state.deletedTicketIds || []), ...removedIds])).slice(-400) }),
          cancelledOrderLogs: nextCancelledLogs,
          lastOrderCancelledAlert: nextCancelledAlert,
        };
      }),

      clearAllOldTickets: (options) => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getActiveServerHttpUrl } = require('../services/syncService');
          const apiBase = typeof getActiveServerHttpUrl === 'function' ? getActiveServerHttpUrl() : 'http://192.168.100.3:5050';
          fetch(`${apiBase}/api/pos/clear-all`, { method: 'POST' }).catch(() => { });
        } catch { }
        set((state) => {
          const allTickets = (state.tickets || []).filter(t => t && t.status !== 'served');
          const preservedServedHistory = capTicketsWithHistory(
            (state.tickets || [])
              .filter(t => t && t.status === 'served')
              .map(t => archiveTicketForSettlement(t, Date.now()))
          );
          const removedIds = allTickets.map(t => t.id);
          const now = Date.now();

          let nextCancelledLogs = state.cancelledOrderLogs || [];
          let nextCancelledAlert = state.lastOrderCancelledAlert || null;

          if (!options?.isSettlementCleanup && allTickets.length > 0) {
            const actor = resolveCurrentAuthActor();
            const cleanReason = (options?.reason || '').trim() || 'Purged all active running orders';
            const cancelledBy = (options?.cancelledBy || '').trim() || actor.name;
            const cancelledByRole = (options?.cancelledByRole || '').trim() || actor.role;

            const newEntries: CancelledOrderLog[] = allTickets.map((tk, idx) => {
              const tbl = state.tables.find(t => t.id === tk.tableId);
              const items = buildCancelledItemsList(tk.items);
              const totalQty = items.reduce((s, i) => s + i.qty, 0);
              const totalAmount = items.reduce((s, i) => s + i.lineTotal, 0);
              const orderType: 'dine-in' | 'takeaway' | 'delivery' =
                tk.tableId === 'delivery' ? 'delivery' : tk.tableId === 'takeaway' ? 'takeaway' : 'dine-in';
              return {
                id: `cncl_${now}_all_${idx}_${Math.random().toString(36).substring(2, 6)}`,
                ticketId: tk.id,
                orderNumber: tk.orderNumber,
                tableId: tk.tableId,
                tableName: tbl?.name || tk.tableName || tk.tableId,
                floor: tbl ? getTableFloor(tbl) : undefined,
                orderType,
                server: tk.server || tbl?.server || 'Staff',
                cancelledBy,
                cancelledByRole,
                reason: cleanReason,
                source: options?.source || 'purge_all',
                roundNumber: tk.roundNumber,
                isAddOn: tk.isAddOn,
                ticketStatusAtCancel: tk.status,
                items,
                totalQty,
                totalAmount,
                timePlaced: tk.timePlaced || now,
                cancelledAt: now,
              };
            });

            nextCancelledLogs = [...newEntries, ...nextCancelledLogs].slice(0, 1500);
            const allItems = newEntries.flatMap((e) => e.items);
            const combinedQty = allItems.reduce((s, i) => s + i.qty, 0);
            const combinedAmt = allItems.reduce((s, i) => s + i.lineTotal, 0);
            nextCancelledAlert = {
              id: `alert_${newEntries[0].id}`,
              logId: newEntries[0].id,
              ticketId: `${newEntries.length} Active KOTs`,
              tableId: 'all',
              tableName: `${newEntries.length} Running Orders`,
              cancelledBy,
              cancelledByRole,
              reason: cleanReason,
              source: 'purge_all',
              itemsSummary: summarizeCancelledItems(allItems),
              totalQty: combinedQty,
              totalAmount: combinedAmt,
              time: now,
            };
          }

          notifySync();
          return {
            tables: state.tables.map(t =>
              t.status === 'occupied' || t.status === 'billed'
                ? {
                  ...t,
                  status: 'available',
                  billTotal: 0,
                  server: undefined,
                  orders: [],
                  isPaid: false,
                  lastInvoiceId: undefined,
                  occupiedSince: undefined,
                  lastSettledAt: now,
                  mergedInto: undefined,
                  reservationId: undefined,
                  lastMoveNote: undefined,
                  lastMovedFrom: undefined,
                  lastMovedAt: undefined,
                  lastMovedBy: undefined,
                }
                : t
            ),
            tickets: preservedServedHistory,
            deletedTicketIds: Array.from(new Set([...(state.deletedTicketIds || []), 'KOT-1042', ...removedIds])).slice(-400),
            lastBillPaidAlert: null,
            lastFoodReadyAlert: null,
            cancelledOrderLogs: nextCancelledLogs,
            lastOrderCancelledAlert: nextCancelledAlert,
          };
        });
      },

      startNewDayReset: (dayStartAt) => {
        const ts = Number(dayStartAt || Date.now());
        localTableMutationAt.clear();
        const currentTickets = get().tickets || [];
        const activeCount = currentTickets.filter((t) => t && !t.isSettled && t.status !== 'served').length;
        set((state) => {
          const removedIds: string[] = [];
          const archivedServed: Ticket[] = [];
          for (const tk of state.tickets || []) {
            if (!tk || !tk.id) continue;
            if (tk.status === 'served') {
              archivedServed.push({
                ...tk,
                isSettled: true,
                settledAt: tk.settledAt || tk.timePlaced || ts,
                tableId: 'SETTLED-HISTORY',
              });
            } else {
              removedIds.push(tk.id);
            }
          }
          return {
            operationalDayStartAt: Math.max(state.operationalDayStartAt || 0, ts),
            invoiceSequenceState: { dayStartAt: ts, lastSeq: 0, lastPendingSeq: 0, pendingByTableId: {} },
            pendingTakeaways: [],
            tables: (state.tables || []).map((t) => ({
              ...t,
              status: 'available' as const,
              billTotal: 0,
              orders: [],
              extraCharge: undefined,
              extraChargeReason: undefined,
              server: undefined,
              isPaid: false,
              lastInvoiceId: undefined,
              occupiedSince: undefined,
              ordersUpdatedAt: undefined,
              lastSettledAt: ts,
              mergedInto: undefined,
              reservationId: undefined,
              waiterPaymentCollection: null,
              lastMoveNote: undefined,
              lastMovedFrom: undefined,
              lastMovedAt: undefined,
              lastMovedBy: undefined,
            })),
            tickets: capTicketsWithHistory(archivedServed),
            deletedTicketIds: Array.from(new Set([...(state.deletedTicketIds || []), 'KOT-1042', ...removedIds])).slice(-500),
            lastBillPaidAlert: null,
            lastFoodReadyAlert: null,
            pendingFloorOrderAlert: null,
            lastTableMoveAlert: null,
            lastOrderCancelledAlert: null,
            foodReadyAlerts: [],
          };
        });
        return activeCount;
      },

      logCancelledPunchedItems: (entry) => set((state) => {
        const now = Date.now();
        const actor = resolveCurrentAuthActor();
        const logId = `cncl_${now}_itm_${Math.random().toString(36).substring(2, 6)}`;
        const fullEntry: CancelledOrderLog = {
          ...entry,
          id: logId,
          cancelledBy: entry.cancelledBy || actor.name,
          cancelledByRole: entry.cancelledByRole || actor.role,
          cancelledAt: now,
        };
        const alert: OrderCancelledAlert = {
          id: `alert_${logId}`,
          logId,
          ticketId: fullEntry.ticketId,
          tableId: fullEntry.tableId,
          tableName: fullEntry.tableName,
          floor: fullEntry.floor,
          cancelledBy: fullEntry.cancelledBy,
          cancelledByRole: fullEntry.cancelledByRole,
          reason: fullEntry.reason,
          source: fullEntry.source,
          itemsSummary: summarizeCancelledItems(fullEntry.items),
          totalQty: fullEntry.totalQty,
          totalAmount: fullEntry.totalAmount,
          time: now,
        };
        notifySync();
        return {
          cancelledOrderLogs: [fullEntry, ...(state.cancelledOrderLogs || [])].slice(0, 1500),
          lastOrderCancelledAlert: alert,
        };
      }),

      transferTable: (fromTableId, toTableId, note, movedBy) => {
        const cleanNote = (note || '').trim();
        const now = Date.now();
        const actor = resolveCurrentAuthActor();
        markLocalTableMutated(fromTableId);
        markLocalTableMutated(toTableId);
        set((state) => {
          const fromTable = state.tables.find(t => t.id === fromTableId);
          const toTable = state.tables.find(t => t.id === toTableId);
          if (!fromTable || !toTable || toTable.status === 'occupied' || toTable.status === 'billed') {
            return state;
          }

          const resolvedMover = (movedBy || '').trim() || actor.name || fromTable.server || 'Staff';
          const resolvedRole = actor.role || 'Staff';
          const affectedTickets = (state.tickets || []).filter(tk => !tk.isSettled && tk.tableId === fromTableId);
          const itemsFromTickets = affectedTickets.reduce(
            (sum, tk) => sum + (tk.items || []).reduce((s, it) => s + Number(it.qty || 1), 0),
            0
          );
          const itemsFromOrders = (fromTable.orders || []).reduce((s, it) => s + Number(it.qty || 1), 0);
          const itemsCount = Math.max(itemsFromTickets, itemsFromOrders);
          const ticketBillSum = affectedTickets.reduce(
            (sum, tk) => sum + (tk.items || []).reduce((s, it) => s + Number(it.price || 0) * Number(it.qty || 1), 0),
            0
          );
          const effectiveBillTotal = Math.max(Number(fromTable.billTotal || 0), ticketBillSum);
          const fromFloor = getTableFloor(fromTable);
          const toFloor = getTableFloor(toTable);

          const updatedTables = state.tables.map(t => {
            if (t.id === toTableId) {
              return {
                ...t,
                status: fromTable.status,
                billTotal: effectiveBillTotal,
                orders: fromTable.orders ? [...fromTable.orders] : [],
                extraCharge: fromTable.extraCharge,
                extraChargeReason: fromTable.extraChargeReason,
                tempBillPrintedTotal: fromTable.tempBillPrintedTotal,
                tempBillPrintedAt: fromTable.tempBillPrintedAt,
                tempBillPrintedBy: fromTable.tempBillPrintedBy,
                tempBillPrintCount: fromTable.tempBillPrintCount,
                splitBillCount: fromTable.splitBillCount,
                ordersUpdatedAt: now,
                server: fromTable.server,
                serverId: fromTable.serverId,
                isPaid: fromTable.isPaid,
                lastInvoiceId: fromTable.lastInvoiceId,
                billedAt: fromTable.status === 'billed' ? (fromTable.billedAt || now) : undefined,
                occupiedSince: fromTable.occupiedSince || now,
                reservationId: fromTable.reservationId,
                waiterPaymentCollection: fromTable.waiterPaymentCollection,
                lastMoveNote: cleanNote || undefined,
                lastMovedFrom: fromTable.name,
                lastMovedAt: now,
                lastMovedBy: resolvedMover,
              };
            }
            if (t.id === fromTableId) {
              return {
                ...t,
                status: 'available' as const,
                billTotal: 0,
                orders: [],
                extraCharge: undefined,
                extraChargeReason: undefined,
                ordersUpdatedAt: undefined,
                server: undefined,
                serverId: undefined,
                isPaid: false,
                lastInvoiceId: undefined,
                billedAt: undefined,
                occupiedSince: undefined,
                tempBillPrintedTotal: undefined,
                tempBillPrintedAt: undefined,
                tempBillPrintedBy: undefined,
                tempBillPrintCount: undefined,
                splitBillCount: undefined,
                lastSettledAt: now,
                reservationId: undefined,
                waiterPaymentCollection: null,
                lastMoveNote: undefined,
                lastMovedFrom: undefined,
                lastMovedAt: now,
                lastMovedBy: undefined,
              };
            }
            if (t.mergedInto === fromTableId) {
              return {
                ...t,
                mergedInto: toTableId,
              };
            }
            return t;
          });

          const moveBannerNote = cleanNote
            ? `[Moved from ${fromTable.name}: ${cleanNote}]`
            : `[Moved from ${fromTable.name}]`;

          const updatedTickets = state.tickets.map(tk => {
            if (!tk.isSettled && tk.tableId === fromTableId) {
              const prevNotes = (tk.notes || '').trim();
              return {
                ...tk,
                tableId: toTableId,
                tableName: `${toTable.name} (from ${fromTable.name})`,
                notes: prevNotes ? `${prevNotes} • ${moveBannerNote}` : moveBannerNote,
                lastMovedAt: now,
                movedFromTableId: fromTableId,
              };
            }
            return tk;
          });

          let updatedAlert = state.lastBillPaidAlert;
          if (updatedAlert && updatedAlert.tableId === fromTableId) {
            updatedAlert = {
              ...updatedAlert,
              tableId: toTableId,
              tableName: toTable.name
            };
          }

          const moveLogId = `tmove_${now}_${Math.random().toString(36).substring(2, 6)}`;
          const moveLog: TableMoveLog = {
            id: moveLogId,
            fromTableId,
            fromTableName: fromTable.name,
            fromFloor,
            toTableId,
            toTableName: toTable.name,
            toFloor,
            note: cleanNote || 'Table shifted',
            movedBy: resolvedMover,
            movedByRole: resolvedRole,
            server: fromTable.server,
            activeTicketsCount: affectedTickets.length,
            ticketIds: affectedTickets.map(tk => tk.id),
            itemsCount,
            billTotal: effectiveBillTotal,
            timestamp: now,
          };

          const moveAlert: TableMoveAlert = {
            id: `alert_${moveLogId}`,
            logId: moveLogId,
            fromTableId,
            fromTableName: fromTable.name,
            fromFloor,
            toTableId,
            toTableName: toTable.name,
            toFloor,
            note: cleanNote || 'Table shifted',
            movedBy: resolvedMover,
            movedByRole: resolvedRole,
            activeTicketsCount: affectedTickets.length,
            itemsCount,
            billTotal: effectiveBillTotal,
            time: now,
          };

          const nextPendingByTable = { ...(state.invoiceSequenceState?.pendingByTableId || {}) };
          const movedTicketSeq = affectedTickets
            .map((tk) => Number(tk?.unifiedOrderSeq || 0))
            .find((n) => n > 0 && n < 10000);
          const transferredSeq = Number(nextPendingByTable[fromTableId] || movedTicketSeq || 0);
          if (transferredSeq > 0 && !nextPendingByTable[toTableId]) {
            nextPendingByTable[toTableId] = transferredSeq;
          }
          if (nextPendingByTable[fromTableId]) {
            delete nextPendingByTable[fromTableId];
          }

          return {
            tables: updatedTables,
            tickets: updatedTickets,
            lastBillPaidAlert: updatedAlert,
            invoiceSequenceState: state.invoiceSequenceState
              ? { ...state.invoiceSequenceState, pendingByTableId: nextPendingByTable }
              : state.invoiceSequenceState,
            tableMoveLogs: [moveLog, ...(state.tableMoveLogs || [])].slice(0, 1500),
            lastTableMoveAlert: moveAlert,
          };
        });
        try {
          const movedState = useRestaurantStore.getState();
          const movedToTbl = movedState.tables.find(t => t.id === toTableId);
          const movedLog = (movedState.tableMoveLogs || [])[0];
          const movedAlert = movedState.lastTableMoveAlert;
          const { getActiveServerHttpUrl } = require('../services/syncService');
          const apiBase = typeof getActiveServerHttpUrl === 'function' ? getActiveServerHttpUrl() : '';
          if (apiBase && typeof fetch === 'function' && movedToTbl) {
            fetch(`${apiBase.replace(/\/+$/, '')}/api/pos/move-table`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                fromTableId,
                toTableId,
                movedAt: now,
                note: cleanNote || 'Table shifted',
                movedBy: movedLog?.movedBy || movedBy || 'Staff',
                movedByRole: movedLog?.movedByRole || 'Staff',
                orders: movedToTbl.orders || [],
                billTotal: movedToTbl.billTotal || 0,
                occupiedSince: movedToTbl.occupiedSince || now,
                ticketIds: movedLog?.ticketIds || [],
                moveLog: movedLog,
                moveAlert: movedAlert,
              }),
            }).catch(() => { });
          }
        } catch { }
        notifySync();
      },

      mergeTables: (primaryTableId, secondaryTableId) => {
        const now = Date.now();
        markLocalTableMutated(primaryTableId);
        markLocalTableMutated(secondaryTableId);
        set((state) => {
          const primary = state.tables.find(t => t.id === primaryTableId);
          const secondary = state.tables.find(t => t.id === secondaryTableId);
          if (!primary || !secondary) return state;

          // Combine orders — Phase 4 #11: preserve punch-time price lock (never overwrite an existing item's earlier price!)
          const combinedOrders = (primary.orders || []).map(o => ({ ...o }));
          (secondary.orders || []).forEach(secItem => {
            const found = combinedOrders.find(
              o => o.id === secItem.id && Math.round(Number(o.price || 0)) === Math.round(Number(secItem.price || 0))
            );
            if (found) {
              found.qty += secItem.qty;
            } else {
              combinedOrders.push({
                ...secItem,
                id: combinedOrders.some(o => o.id === secItem.id)
                  ? `${secItem.id}::p${Math.round(Number(secItem.price || 0))}`
                  : secItem.id,
              });
            }
          });

          const newBillTotal = (primary.billTotal || 0) + (secondary.billTotal || 0);

          const updatedTables = state.tables.map(t => {
            if (t.id === primaryTableId) {
              return {
                ...t,
                orders: combinedOrders,
                billTotal: newBillTotal,
                status: (primary.status === 'billed' && secondary.status === 'billed') ? 'billed' as const : 'occupied' as const,
              };
            }
            if (t.id === secondaryTableId) {
              return {
                ...t,
                status: 'available' as const,
                billTotal: 0,
                orders: [],
                server: undefined,
                serverId: undefined,
                isPaid: false,
                lastInvoiceId: undefined,
                occupiedSince: undefined,
                lastSettledAt: now,
                mergedInto: undefined,
                reservationId: undefined,
              };
            }
            return t;
          });

          const updatedTickets = state.tickets.map(tk => {
            if (tk.tableId === secondaryTableId) {
              return {
                ...tk,
                tableId: primaryTableId,
                tableName: `${primary.name} (Merged ${secondary.name})`
              };
            }
            return tk;
          });

          return {
            tables: updatedTables,
            tickets: updatedTickets
          };
        });
        notifySync();
      },

      assignTableServer: (tableId, serverName) => {
        set((state) => ({
          tables: state.tables.map(t => t.id === tableId ? { ...t, server: serverName } : t)
        }));
        notifySync();
      },

      addReservation: (res) => {
        set((state) => {
          const now = Date.now();
          const newId = `res-${now}-${Math.random().toString(36).slice(2, 6)}`;
          const linked = (res.linkedTableIds || []).filter(id => id !== res.tableId);
          const primaryTable = state.tables.find(t => t.id === res.tableId);
          const inferredFloor = res.floor || (primaryTable ? getTableFloor(primaryTable) : undefined);
          const newReservation: Reservation = {
            ...res,
            floor: inferredFloor,
            bookingType: res.bookingType || (res.guestsCount >= 10 || linked.length > 0 ? 'group_event' : 'regular'),
            linkedTableIds: linked,
            id: newId,
            status: res.status || 'confirmed',
            createdAt: now,
            updatedAt: now,
          };

          const updatedTables = state.tables.map(t => {
            if (t.id === res.tableId) {
              return { ...t, status: 'reserved' as const, reservationId: newId, mergedInto: undefined };
            }
            if (linked.includes(t.id)) {
              return { ...t, status: 'reserved' as const, reservationId: newId, mergedInto: res.tableId };
            }
            return t;
          });

          return {
            reservations: [newReservation, ...(state.reservations || [])],
            tables: updatedTables
          };
        });
        notifySync();
      },

      updateReservation: (id, updates) => {
        set((state) => {
          const targetRes = (state.reservations || []).find(r => r.id === id);
          if (!targetRes) return state;

          const now = Date.now();
          markLocalTableMutated(targetRes.tableId);
          markLocalTableMutated(updates.tableId);
          const updatedRes: Reservation = { ...targetRes, ...updates, updatedAt: now };
          updatedRes.linkedTableIds = (updatedRes.linkedTableIds || []).filter(tid => tid !== updatedRes.tableId);

          const prevAllIds = [targetRes.tableId, ...(targetRes.linkedTableIds || [])];
          const tablesChanged = updates.tableId !== undefined || updates.linkedTableIds !== undefined;
          let updatedTables = state.tables;
          if (tablesChanged && targetRes.status === 'confirmed') {
            // Release all previously held tables for this reservation, then reserve the new set
            updatedTables = updatedTables.map(t => {
              if ((t.reservationId === id || prevAllIds.includes(t.id)) && t.status === 'reserved') {
                return { ...t, status: 'available' as const, billTotal: 0, orders: [], occupiedSince: undefined, lastSettledAt: now, reservationId: undefined, mergedInto: undefined };
              }
              return t;
            }).map(t => {
              if (t.id === updatedRes.tableId) {
                return { ...t, status: 'reserved' as const, reservationId: id, mergedInto: undefined };
              }
              if (updatedRes.linkedTableIds!.includes(t.id)) {
                return { ...t, status: 'reserved' as const, reservationId: id, mergedInto: updatedRes.tableId };
              }
              return t;
            });
          }

          return {
            reservations: (state.reservations || []).map(r => r.id === id ? updatedRes : r),
            tables: updatedTables
          };
        });
        notifySync();
      },

      cancelReservation: (id) => {
        set((state) => {
          const targetRes = (state.reservations || []).find(r => r.id === id);
          if (!targetRes) return state;
          const now = Date.now();
          const allIds = [targetRes.tableId, ...(targetRes.linkedTableIds || [])];
          allIds.forEach(tid => markLocalTableMutated(tid));

          const updatedTables = state.tables.map(t => {
            if ((allIds.includes(t.id) || t.reservationId === id) && t.status === 'reserved') {
              return { ...t, status: 'available' as const, billTotal: 0, orders: [], occupiedSince: undefined, lastSettledAt: now, reservationId: undefined, mergedInto: undefined };
            }
            return t;
          });

          return {
            reservations: (state.reservations || []).map(r => r.id === id ? { ...r, status: 'cancelled' as const, updatedAt: now } : r),
            tables: updatedTables
          };
        });
        notifySync();
      },

      seatReservation: (reservationId) => {
        set((state) => {
          const targetRes = (state.reservations || []).find(r => r.id === reservationId);
          if (!targetRes) return state;
          const linked = targetRes.linkedTableIds || [];
          const now = Date.now();
          markLocalTableMutated(targetRes.tableId);
          linked.forEach(tid => markLocalTableMutated(tid));

          const updatedTables = state.tables.map(t => {
            if (t.id === targetRes.tableId) {
              // Keep reservationId so POS, Waiter, Floor Manager & Blueprint know this seated table belongs to the Group/Reservation
              return { ...t, status: 'occupied' as const, occupiedSince: now, reservationId: targetRes.id, mergedInto: undefined };
            }
            if (linked.includes(t.id)) {
              // Linked tables stay blocked as part of the primary table's party
              return { ...t, status: 'occupied' as const, occupiedSince: now, reservationId: targetRes.id, mergedInto: targetRes.tableId };
            }
            return t;
          });

          return {
            reservations: (state.reservations || []).map(r =>
              r.id === reservationId ? { ...r, status: 'seated' as const, seatedAt: now, updatedAt: now } : r
            ),
            tables: updatedTables
          };
        });
        notifySync();
      },

      allocateNextInvoiceSeq: (opts) => {
        const state = get();
        const now = Date.now();
        const d = new Date(now);
        const startOfToday = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        // Midnight Cross-Over Continuity:
        // 1) While a shift is OPEN (even past 12:00 AM), stay anchored to that shift's openedAt.
        // 2) If operating irregular late hours (00:00-04:59 AM) before opening/closing a shift and tables are active
        //    or bills settled in <6h, preserve previous business day's sequence cycle instead of resetting to #1 mid-service.
        let openShiftStart = 0;
        let activeOpenShiftId = '';
        let latestClosedAfterMidnight = 0;
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useShiftStore } = require('./shiftStore');
          const shiftsArr = useShiftStore?.getState?.()?.shifts || [];
          const openSh = Array.isArray(shiftsArr) ? shiftsArr.find((s: any) => s && s.status === 'open') : null;
          if (openSh && Number(openSh.openedAt || 0) > 0) {
            openShiftStart = Number(openSh.openedAt);
            activeOpenShiftId = String(openSh.id || '');
          } else if (Array.isArray(shiftsArr)) {
            for (const s of shiftsArr) {
              if (!s || s.status === 'open') continue;
              const cAt = Number(s.closedAt || 0);
              if (cAt >= startOfToday && cAt > latestClosedAfterMidnight) {
                latestClosedAfterMidnight = cAt + 1;
              }
            }
          }
        } catch { }
        const curSeqState = state.invoiceSequenceState;
        let dayStartAt = openShiftStart > 0
          ? openShiftStart
          : Math.max(startOfToday, state.operationalDayStartAt || 0, latestClosedAfterMidnight);
        if (
          openShiftStart === 0 &&
          latestClosedAfterMidnight === 0 &&
          Number(state.operationalDayStartAt || 0) < startOfToday &&
          d.getHours() < 5
        ) {
          const curSeqDay = Number(curSeqState?.dayStartAt || 0);
          if (curSeqDay > 0 && curSeqDay < startOfToday && now - curSeqDay < 24 * 3600 * 1000) {
            const hasLateAct =
              (state.tables || []).some((t) => t && (t.status === 'occupied' || t.status === 'billed')) ||
              (state.invoices || []).some((inv) => {
                if (!inv || inv.status === 'voided' || inv.status === 'refunded' || inv.isUnpaidBill || inv.status === 'unpaid') return false;
                const ts = Number(inv.timeSettled || inv.timePlaced || 0);
                return ts >= curSeqDay && now - ts <= 6 * 3600 * 1000;
              });
            if (hasLateAct) {
              dayStartAt = curSeqDay;
            }
          }
        }
        const isSameCycle = curSeqState && Math.abs(Number(curSeqState.dayStartAt || 0) - dayStartAt) <= 600000;
        const baseLastPaidSeq = isSameCycle ? Number(curSeqState.lastSeq || 0) : 0;
        const baseLastPendingSeq = isSameCycle ? Number(curSeqState.lastPendingSeq || 0) : 0;
        // Even across midnight rollover without an open shift, preserve pendingByTableId for still-occupied tables
        const rawPending = curSeqState?.pendingByTableId || {};

        let maxExistingPaidSeq = 0;
        const settledPaidSeqs = new Set<number>();
        const existingIds = new Set<string>();
        for (const inv of state.invoices || []) {
          if (!inv || !inv.id) continue;
          existingIds.add(inv.id);
          if (inv.isUnpaidBill || inv.status === 'unpaid') continue;
          if (activeOpenShiftId && inv.shiftId && inv.shiftId !== activeOpenShiftId) continue;
          const invTime = Number(inv.timeSettled || inv.timePlaced || 0);
          if (invTime >= dayStartAt) {
            let s = typeof inv.invoiceSeq === 'number' ? inv.invoiceSeq : 0;
            if (!s && inv.dailyInvoiceNumber) {
              const m = String(inv.dailyInvoiceNumber).match(/^INV-(\d+)$/i);
              if (m) s = Number(m[1]);
            }
            if (s > 0 && s < 10000) {
              settledPaidSeqs.add(s);
              if (s > maxExistingPaidSeq) maxExistingPaidSeq = s;
            }
          }
        }

        const liveTableStatus = new Map((state.tables || []).filter(Boolean).map((tbl) => [tbl.id, tbl.status]));
        const activeTwMap = new Map(
          (state.pendingTakeaways || [])
            .filter((tw) => tw && tw.status !== 'settled' && tw.status !== 'cancelled')
            .map((tw) => [tw.id, tw])
        );
        const activeTicketTables = new Set(
          (state.tickets || [])
            .filter((tk) => tk && !tk.isSettled && tk.tableId)
            .map((tk) => tk.tableId)
        );

        const pendingMap: Record<string, number> = {};
        for (const [k, v] of Object.entries(rawPending)) {
          const n = typeof v === 'object' && v ? Number((v as any).seq || 0) : Number(v || 0);
          if (!k || !(n > 0 && n < 10000) || settledPaidSeqs.has(n)) continue;
          const st = liveTableStatus.get(k);
          if (
            (st && st !== 'available') ||
            activeTwMap.has(k) ||
            activeTicketTables.has(k) ||
            k.startsWith('ORD-')
          ) {
            pendingMap[k] = n;
          }
        }

        const ownerKey = opts?.tableId && opts.tableId !== 'takeaway' && opts.tableId !== 'delivery'
          ? String(opts.tableId)
          : '';
        const isPendingBill = Boolean(opts?.isPendingBill);
        const isKot = Boolean(opts?.isKot);
        const isFinalSettlement = !isPendingBill && !isKot;

        let maxTicketUnifiedSeq = 0;
        let activeOwnerTicketSeq = 0;
        for (const tk of state.tickets || []) {
          if (!tk) continue;
          const tkTime = Number(tk.timePlaced || 0);
          if (tkTime >= dayStartAt) {
            const uSeq = Number(tk.unifiedOrderSeq || 0);
            if (uSeq > 0 && uSeq < 10000 && uSeq > maxTicketUnifiedSeq) {
              maxTicketUnifiedSeq = uSeq;
            }
            if (ownerKey && !tk.isSettled && tk.tableId === ownerKey && uSeq > 0 && !settledPaidSeqs.has(uSeq)) {
              activeOwnerTicketSeq = uSeq;
            }
          }
        }

        let maxPending = baseLastPendingSeq;
        for (const v of Object.values(pendingMap)) {
          if (Number(v) > maxPending) maxPending = Number(v);
        }

        const highWater = Math.max(baseLastPaidSeq, maxPending, maxExistingPaidSeq, maxTicketUnifiedSeq);
        const existingOwnerSeq = ownerKey
          ? Number(pendingMap[ownerKey] || activeOwnerTicketSeq || activeTwMap.get(ownerKey)?.orderSeq || 0)
          : 0;
        const usedByOther = (cand: number) =>
          Object.entries(pendingMap).some(([k, v]) => k !== ownerKey && Number(v) === cand);

        let seq = 0;
        const preferred = Number(opts?.preferredSeq || 0);
        if (preferred > 0 && preferred < 10000 && !settledPaidSeqs.has(preferred) && !usedByOther(preferred)) {
          seq = preferred;
        } else if (existingOwnerSeq > 0 && !settledPaidSeqs.has(existingOwnerSeq) && !usedByOther(existingOwnerSeq)) {
          seq = existingOwnerSeq;
        } else {
          seq = highWater + 1;
        }

        if (isFinalSettlement) {
          if (ownerKey && pendingMap[ownerKey]) {
            delete pendingMap[ownerKey];
          }
        } else if (ownerKey) {
          pendingMap[ownerKey] = seq;
        }

        const nextHigh = Math.max(highWater, seq);
        set({
          invoiceSequenceState: {
            dayStartAt: isSameCycle && curSeqState?.dayStartAt ? curSeqState.dayStartAt : dayStartAt,
            lastSeq: nextHigh,
            lastPendingSeq: nextHigh,
            pendingByTableId: pendingMap,
          },
        });

        const dailyInvoiceNumber = `INV-${seq}`;
        if (isPendingBill || isKot) {
          return { seq, dailyInvoiceNumber, id: dailyInvoiceNumber };
        }
        const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        let uniqueId = `INV-${ymd}-${seq}`;
        if (existingIds.has(uniqueId)) {
          let guard = 0;
          do {
            guard += 1;
            uniqueId = `INV-${ymd}-${seq}-${Math.random().toString(36).slice(2, 5)}`;
          } while (existingIds.has(uniqueId) && guard < 20);
        }
        return { seq, dailyInvoiceNumber, id: uniqueId };
      },

      saveInvoice: (invoice) => set((state) => {
        let updatedCustomers = state.customers;
        if (invoice.customer && (invoice.customer.id || invoice.customer.phone)) {
          const custPhone = (invoice.customer.phone || '').replace(/\D/g, '');
          updatedCustomers = state.customers.map(c => {
            const isMatch = (invoice.customer?.id && c.id === invoice.customer.id) ||
              (custPhone && c.phone && c.phone.replace(/\D/g, '').endsWith(custPhone));
            if (isMatch) {
              const newOrders = (c.totalOrders || 0) + 1;
              const newSpent = (c.totalSpent || 0) + (invoice.total || 0);
              const pointsEarned = Math.round((invoice.total || 0) * 0.01);
              let tier: CustomerTier = c.tier || 'Regular';
              if (newSpent >= 50000 || newOrders >= 15) tier = 'VIP';
              else if (newSpent >= 25000 || newOrders >= 8) tier = 'Gold';
              else if (newSpent >= 10000 || newOrders >= 3) tier = 'Silver';

              return {
                ...c,
                totalOrders: newOrders,
                totalSpent: newSpent,
                loyaltyPoints: (c.loyaltyPoints || 0) + pointsEarned,
                lastVisit: Date.now(),
                tier,
              };
            }
            return c;
          });
        }

        notifySync();
        return {
          invoices: [invoice, ...state.invoices],
          customers: updatedCustomers,
        };
      }),

      updateInvoice: (invoiceId, patch, editedBy) => {
        let updatedResult: Invoice | null = null;
        set((state) => {
          const now = Date.now();
          const actor = resolveCurrentAuthActor();
          const editorName = (editedBy || '').trim() || actor.name || 'Admin';
          const idx = (state.invoices || []).findIndex((inv) => inv.id === invoiceId);
          if (idx === -1) return state;

          const existing = state.invoices[idx];
          const nextItems = Array.isArray(patch.items) ? patch.items : existing.items || [];
          const computedSubTotal = nextItems.reduce(
            (sum, it) => sum + Number(it?.price || 0) * Number(it?.qty || 1),
            0
          );
          const nextDiscount =
            patch.discount !== undefined ? Math.max(0, Number(patch.discount) || 0) : Number(existing.discount || 0);
          const nextTax =
            patch.tax !== undefined ? Math.max(0, Number(patch.tax) || 0) : Number(existing.tax || 0);
          const nextServiceCharge =
            patch.serviceCharge !== undefined
              ? Math.max(0, Number(patch.serviceCharge) || 0)
              : Number(existing.serviceCharge || 0);
          const nextExtraCharge =
            patch.extraCharge !== undefined
              ? Math.max(0, Number(patch.extraCharge) || 0)
              : Number(existing.extraCharge || 0);
          const nextTotal = Math.max(
            0,
            Math.round(computedSubTotal - nextDiscount + nextTax + nextServiceCharge + nextExtraCharge)
          );

          let nextPayments = Array.isArray(patch.payments) && patch.payments.length > 0
            ? patch.payments.map((p) => ({ ...p, amount: Math.max(0, Math.round(Number(p.amount) || 0)) }))
            : existing.payments && existing.payments.length > 0
              ? existing.payments.map((p, i, arr) =>
                  arr.length === 1 ? { ...p, amount: nextTotal } : { ...p }
                )
              : [{ type: 'cash' as const, amount: nextTotal }];

          // Ensure payment sum matches nextTotal when single payment or user didn't pass explicit split
          if (!patch.payments && nextPayments.length > 1) {
            const sumPay = nextPayments.reduce((s, p) => s + Number(p.amount || 0), 0);
            if (sumPay !== nextTotal) {
              const diff = nextTotal - sumPay;
              nextPayments = nextPayments.map((p, i) =>
                i === 0 ? { ...p, amount: Math.max(0, p.amount + diff) } : p
              );
            }
          }

          const cleanReason = (patch.editReason || '').trim() || undefined;
          const prevHistory = Array.isArray(existing.editHistory) ? existing.editHistory : [];
          const nextHistory = [
            ...prevHistory,
            {
              editedAt: now,
              editedBy: editorName,
              ...(cleanReason ? { reason: cleanReason } : {}),
              prevTotal: Number(existing.total || 0),
              nextTotal,
            },
          ].slice(-25);

          const hasNextStaffKhata = Array.isArray(nextPayments) && nextPayments.some((p) => p?.type === 'staff_khata' && Number(p?.amount || 0) > 0);
          const hasNextSupplierKhata = Array.isArray(nextPayments) && nextPayments.some((p) => p?.type === 'supplier_khata' && Number(p?.amount || 0) > 0);
          const hasNextCustomerKhata = Array.isArray(nextPayments) && nextPayments.some((p) => p?.type === 'customer_khata' && Number(p?.amount || 0) > 0);
          const clearedStaffKhata = Boolean((existing.staffAccountId || existing.staffAccountName) && patch.payments !== undefined && !hasNextStaffKhata);
          const clearedSupplierKhata = Boolean((existing.supplierAccountId || existing.supplierAccountName) && patch.payments !== undefined && !hasNextSupplierKhata);
          const clearedCustomerKhata = Boolean((existing.customerKhataId || existing.customerKhataName) && patch.payments !== undefined && !hasNextCustomerKhata);

          const nextInv: Invoice = {
            ...existing,
            items: nextItems,
            subTotal: computedSubTotal,
            discount: nextDiscount,
            tax: nextTax,
            serviceCharge: nextServiceCharge,
            extraCharge: nextExtraCharge,
            ...(patch.extraChargeReason !== undefined ? { extraChargeReason: patch.extraChargeReason } : {}),
            total: nextTotal,
            payments: nextPayments,
            ...(patch.tableName !== undefined ? { tableName: patch.tableName } : {}),
            ...(patch.orderType !== undefined ? { orderType: patch.orderType } : {}),
            ...(patch.cashier !== undefined ? { cashier: patch.cashier } : {}),
            ...(patch.server !== undefined ? { server: patch.server } : {}),
            ...(patch.orderTakenBy !== undefined ? { orderTakenBy: patch.orderTakenBy } : {}),
            ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
            ...(patch.customer !== undefined ? { customer: patch.customer } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.isUnpaidBill !== undefined ? { isUnpaidBill: patch.isUnpaidBill } : {}),
            ...(patch.timeSettled !== undefined ? { timeSettled: patch.timeSettled } : {}),
            ...(clearedStaffKhata
              ? { staffAccountId: '', staffAccountName: '', staffAccountRole: '', staffAccountNote: '' }
              : {
                  ...(patch.staffAccountId !== undefined ? { staffAccountId: patch.staffAccountId || undefined } : {}),
                  ...(patch.staffAccountName !== undefined ? { staffAccountName: patch.staffAccountName || undefined } : {}),
                  ...(patch.staffAccountRole !== undefined ? { staffAccountRole: patch.staffAccountRole || undefined } : {}),
                  ...(patch.staffAccountNote !== undefined ? { staffAccountNote: patch.staffAccountNote || undefined } : {}),
                }),
            ...(clearedSupplierKhata
              ? { supplierAccountId: '', supplierAccountName: '', supplierAccountNote: '' }
              : {}),
            ...(clearedCustomerKhata
              ? { customerKhataId: '', customerKhataName: '', customerKhataPhone: '', customerKhataNote: '' }
              : {}),
            updatedAt: now,
            editedAt: now,
            editedBy: editorName,
            ...(cleanReason ? { editReason: cleanReason } : {}),
            ...(patch.closedShiftOverride?.authorized
              ? {
                  closedShiftOverrideAuthorized: true,
                  closedShiftOverrideBy: patch.closedShiftOverride.by,
                  closedShiftOverrideAt: now,
                  closedShiftAdjustmentDate: patch.closedShiftOverride.adjustmentDate,
                  closedShiftOriginalId: patch.closedShiftOverride.originalShiftId,
                }
              : {}),
            editHistory: nextHistory,
          };

          // Auto-clean linked Staff Khata purchase ledger entry when payment is edited away from Staff Khata (e.g. to Cash/Card/Online)
          let nextStaffLedger = state.staffLedgerEntries || [];
          if (clearedStaffKhata) {
            const orphanIds = nextStaffLedger
              .filter((e) => e && e.linkedInvoiceId === existing.id && e.entryType === 'staff_purchase')
              .map((e) => e.id);
            if (orphanIds.length > 0) {
              const orphanSet = new Set(orphanIds);
              nextStaffLedger = nextStaffLedger.filter((e) => !e || !orphanSet.has(e.id));
              try {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const { useOpsStore } = require('./opsStore');
                useOpsStore.getState()?.markRecordsDeleted?.(orphanIds);
              } catch { }
            }
          }

          updatedResult = nextInv;
          const nextInvoices = state.invoices.slice();
          nextInvoices[idx] = nextInv;
          notifySync();
          return {
            invoices: nextInvoices,
            ...(clearedStaffKhata ? { staffLedgerEntries: nextStaffLedger } : {}),
          };
        });
        return updatedResult;
      },

      voidInvoice: (invoiceId, reason, voidedBy, closedShiftOverride) => set((state) => {
        const now = Date.now();
        const actor = resolveCurrentAuthActor();
        const targetInv = (state.invoices || []).find(inv => inv.id === invoiceId);
        let nextCancelledLogs = state.cancelledOrderLogs || [];
        let nextCancelledAlert = state.lastOrderCancelledAlert || null;

        if (targetInv) {
          const cancelledItems = buildCancelledItemsList(targetInv.items || []);
          const totalQty = cancelledItems.reduce((s, i) => s + i.qty, 0);
          const totalAmount = Number(targetInv.total || cancelledItems.reduce((s, i) => s + i.lineTotal, 0));
          const cleanReason = (reason || '').trim() || 'Invoice voided by authorized manager';
          const cancelledBy = (voidedBy || '').trim() || actor.name;
          const logId = `cncl_${now}_vinv_${Math.random().toString(36).substring(2, 6)}`;
          const tbl = targetInv.tableId ? state.tables.find(t => t.id === targetInv.tableId) : undefined;
          const floor = tbl ? getTableFloor(tbl) : undefined;
          const logEntry: CancelledOrderLog = {
            id: logId,
            ticketId: targetInv.id,
            orderNumber: targetInv.id,
            tableId: targetInv.tableId || targetInv.orderType || 'invoice',
            tableName: targetInv.tableName || (targetInv.orderType ? targetInv.orderType.toUpperCase() : `Invoice #${targetInv.id}`),
            floor,
            orderType: targetInv.orderType || 'dine-in',
            server: targetInv.orderTakenBy || targetInv.server || 'Staff',
            cancelledBy,
            cancelledByRole: actor.role,
            reason: cleanReason,
            source: 'void_invoice',
            ticketStatusAtCancel: 'voided',
            items: cancelledItems,
            totalQty,
            totalAmount,
            timePlaced: targetInv.timePlaced || targetInv.timeSettled || now,
            cancelledAt: now,
          };
          nextCancelledLogs = [logEntry, ...nextCancelledLogs].slice(0, 1500);
          nextCancelledAlert = {
            id: `alert_${logId}`,
            logId,
            ticketId: targetInv.id,
            tableId: logEntry.tableId,
            tableName: logEntry.tableName,
            floor,
            cancelledBy,
            cancelledByRole: actor.role,
            reason: cleanReason,
            source: 'void_invoice',
            itemsSummary: summarizeCancelledItems(cancelledItems),
            totalQty,
            totalAmount,
            time: now,
          };
        }

        const removedKhataIds = (state.staffLedgerEntries || [])
          .filter((e) => e && e.linkedInvoiceId === invoiceId)
          .map((e) => e.id);
        if (removedKhataIds.length > 0) {
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { useOpsStore } = require('./opsStore');
            useOpsStore.getState()?.markRecordsDeleted?.(removedKhataIds);
          } catch { }
        }

        notifySync();
        return {
          invoices: state.invoices.map(inv =>
            inv.id === invoiceId
              ? {
                ...inv,
                status: 'voided' as const,
                voidReason: reason || 'Voided by authorized manager',
                voidedAt: now,
                voidedBy: voidedBy || actor.name || 'Staff',
                ...(closedShiftOverride?.authorized
                  ? {
                      closedShiftOverrideAuthorized: true,
                      closedShiftOverrideBy: closedShiftOverride.by,
                      closedShiftOverrideAt: now,
                      closedShiftAdjustmentDate: closedShiftOverride.adjustmentDate,
                      closedShiftOriginalId: closedShiftOverride.originalShiftId,
                    }
                  : {}),
                updatedAt: now,
              }
              : inv
          ),
          staffLedgerEntries: removedKhataIds.length > 0
            ? (state.staffLedgerEntries || []).filter((e) => e && e.linkedInvoiceId !== invoiceId)
            : state.staffLedgerEntries,
          cancelledOrderLogs: nextCancelledLogs,
          lastOrderCancelledAlert: nextCancelledAlert,
        };
      }),

      deleteInvoice: (invoiceId) => {
        set((state) => ({
          invoices: state.invoices.filter(inv => inv.id !== invoiceId)
        }));
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          useOpsStore?.getState?.()?.markRecordsDeleted?.([invoiceId]);
        } catch { }
        notifySync();
      },

      removeRejectedInvoice: (invoiceId) => set((state) => ({
        invoices: (state.invoices || []).filter((inv) => inv && inv.id !== invoiceId),
      })),

      addReferenceHead: (input) => {
        const now = Date.now();
        const actor = resolveCurrentAuthActor();
        const created: ReferenceHead = {
          id: `refh_${now}_${Math.random().toString(36).slice(2, 6)}`,
          name: String(input.name || '').trim(),
          roleOrRelation: input.roleOrRelation ? String(input.roleOrRelation).trim() : undefined,
          phone: input.phone ? String(input.phone).trim() : undefined,
          notes: input.notes ? String(input.notes).trim() : undefined,
          isActive: input.isActive !== false,
          createdAt: now,
          updatedAt: now,
          createdBy: (input.createdBy || actor.name || 'Admin').trim(),
        };
        set((state) => ({
          referenceHeads: [created, ...(state.referenceHeads || [])],
        }));
        notifySync();
        return created;
      },

      updateReferenceHead: (id, patch) => {
        const now = Date.now();
        set((state) => ({
          referenceHeads: (state.referenceHeads || []).map((h) =>
            h.id === id
              ? {
                ...h,
                ...patch,
                ...(patch.name !== undefined ? { name: String(patch.name).trim() } : {}),
                ...(patch.roleOrRelation !== undefined ? { roleOrRelation: String(patch.roleOrRelation).trim() || undefined } : {}),
                ...(patch.phone !== undefined ? { phone: String(patch.phone).trim() || undefined } : {}),
                ...(patch.notes !== undefined ? { notes: String(patch.notes).trim() || undefined } : {}),
                updatedAt: now,
              }
              : h
          ),
        }));
        notifySync();
      },

      deleteReferenceHead: (id) => {
        set((state) => ({
          referenceHeads: (state.referenceHeads || []).filter((h) => h.id !== id),
        }));
        try {
          // Record deletion tombstone in opsStore so LAN/Cloud peers never resurrect deleted Reference Heads
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          if (useOpsStore && typeof useOpsStore.setState === 'function') {
            useOpsStore.setState((ops: any) => ({
              deletedRecordIds: Array.from(new Set([...(ops.deletedRecordIds || []), id])).slice(-800),
            }));
          }
        } catch { }
        notifySync();
      },

      markReferenceInvoicePaid: (invoiceId, opts) => {
        let updated: Invoice | null = null;
        const now = Date.now();
        const actor = resolveCurrentAuthActor();
        set((state) => {
          const idx = (state.invoices || []).findIndex((inv) => inv.id === invoiceId);
          if (idx === -1) return state;
          const prev = state.invoices[idx];
          const nextInv: Invoice = {
            ...prev,
            referencePaymentStatus: 'paid',
            referencePaidAt: now,
            referencePaidBy: (opts?.paidBy || actor.name || 'Admin').trim(),
            referencePaidMethod: opts?.paidMethod || 'cash',
            referencePaidNote: opts?.paidNote ? String(opts.paidNote).trim() : prev.referencePaidNote,
            updatedAt: now,
          };
          updated = nextInv;
          const nextInvoices = state.invoices.slice();
          nextInvoices[idx] = nextInv;
          return { invoices: nextInvoices };
        });
        if (updated) {
          notifySync();
        }
        return updated;
      },

      markReferenceInvoicePending: (invoiceId, by) => {
        let updated: Invoice | null = null;
        const now = Date.now();
        set((state) => {
          const idx = (state.invoices || []).findIndex((inv) => inv.id === invoiceId);
          if (idx === -1) return state;
          const prev = state.invoices[idx];
          const nextInv: Invoice = {
            ...prev,
            referencePaymentStatus: 'pending',
            referencePaidAt: undefined,
            referencePaidBy: undefined,
            referencePaidMethod: undefined,
            referencePaidNote: by ? `Reopened as pending by ${by}` : undefined,
            updatedAt: now,
          };
          updated = nextInv;
          const nextInvoices = state.invoices.slice();
          nextInvoices[idx] = nextInv;
          return { invoices: nextInvoices };
        });
        if (updated) {
          notifySync();
        }
        return updated;
      },

      processSalesReturn: (input) => {
        const returnId = input.id || `RET-${Math.floor(10000 + Math.random() * 90000)}`;
        let success = false;
        let errorMessage = '';

        set((state) => {
          const invoice = state.invoices.find(inv => inv.id === input.invoiceId);
          if (!invoice) {
            errorMessage = 'Original invoice not found.';
            return state;
          }

          const now = Date.now();
          const refundAmt = Math.max(0, input.refundAmount);

          const newReturn: SalesReturn = {
            ...input,
            id: returnId,
            returnedAt: now,
            status: 'completed',
            refundAmount: refundAmt,
          };

          const existingRefund = invoice.refundAmount || 0;
          const newTotalRefund = existingRefund + refundAmt;
          const isFullRefund = input.returnType === 'full' || newTotalRefund >= invoice.total;

          const updatedInvoices = state.invoices.map(inv => {
            if (inv.id !== invoice.id) return inv;
            return {
              ...inv,
              status: isFullRefund ? ('refunded' as const) : inv.status,
              returnStatus: isFullRefund ? ('full' as const) : ('partial' as const),
              refundAmount: newTotalRefund,
              returnIds: [...(inv.returnIds || []), returnId],
            };
          });

          // Adjust customer spent if customer linked
          let updatedCustomers = state.customers;
          if (invoice.customer?.id) {
            updatedCustomers = state.customers.map(c => {
              if (c.id === invoice.customer!.id) {
                return {
                  ...c,
                  totalSpent: Math.max(0, c.totalSpent - refundAmt),
                };
              }
              return c;
            });
          }

          // Restock items marked 'restock'
          let updatedMenuItems = state.menuItems;
          input.items.forEach(retItem => {
            if (retItem.condition === 'restock' && retItem.quantityReturned > 0) {
              updatedMenuItems = updatedMenuItems.map(m => {
                if (m.id === retItem.itemId || retItem.itemId.startsWith(`${m.id}-`)) {
                  if (m.trackStock && typeof m.stockQty === 'number') {
                    return { ...m, stockQty: m.stockQty + retItem.quantityReturned };
                  }
                }
                return m;
              });
            }
          });

          const actor = resolveCurrentAuthActor();
          const cItems: CancelledOrderItem[] = (input.items || []).map((ri) => ({
            id: ri.itemId,
            name: ri.name,
            qty: ri.quantityReturned,
            price: ri.price,
            lineTotal: ri.refundAmount,
          }));
          const totalQty = cItems.reduce((s, i) => s + i.qty, 0);
          const logId = `cncl_${now}_sret_${Math.random().toString(36).substring(2, 6)}`;
          const tbl = invoice.tableId ? state.tables.find(t => t.id === invoice.tableId) : undefined;
          const floor = tbl ? getTableFloor(tbl) : undefined;
          const cleanReason = `${input.returnType === 'full' ? 'Full' : 'Partial'} Sales Return (${input.reasonCategory || 'Return'})${input.reasonNotes ? ` - ${input.reasonNotes}` : ''}${input.notes ? ` - ${input.notes}` : ''}`;
          const retLogEntry: CancelledOrderLog = {
            id: logId,
            ticketId: `${returnId} (${invoice.id})`,
            orderNumber: invoice.id,
            tableId: invoice.tableId || invoice.orderType || 'invoice',
            tableName: invoice.tableName || (invoice.orderType ? invoice.orderType.toUpperCase() : `Invoice #${invoice.id}`),
            floor,
            orderType: invoice.orderType || 'dine-in',
            server: invoice.orderTakenBy || invoice.server || 'Staff',
            cancelledBy: input.processedBy || actor.name,
            cancelledByRole: actor.role,
            reason: cleanReason,
            source: 'sales_return',
            ticketStatusAtCancel: isFullRefund ? 'refunded' : 'partial_return',
            items: cItems,
            totalQty,
            totalAmount: refundAmt,
            timePlaced: invoice.timeSettled || invoice.timePlaced || now,
            cancelledAt: now,
          };
          const retAlert: OrderCancelledAlert = {
            id: `alert_${logId}`,
            logId,
            ticketId: retLogEntry.ticketId,
            tableId: retLogEntry.tableId,
            tableName: retLogEntry.tableName,
            floor,
            cancelledBy: retLogEntry.cancelledBy,
            cancelledByRole: actor.role,
            reason: cleanReason,
            source: 'sales_return',
            itemsSummary: summarizeCancelledItems(cItems),
            totalQty,
            totalAmount: refundAmt,
            time: now,
          };

          success = true;
          notifySync();
          return {
            salesReturns: [newReturn, ...(state.salesReturns || [])],
            invoices: updatedInvoices,
            customers: updatedCustomers,
            menuItems: updatedMenuItems,
            cancelledOrderLogs: [retLogEntry, ...(state.cancelledOrderLogs || [])].slice(0, 1500),
            lastOrderCancelledAlert: retAlert,
          };
        });

        if (!success) return { ok: false, error: errorMessage || 'Failed to process return.' };
        return { ok: true, id: returnId };
      },

      cancelSalesReturn: (returnId, by) => set((state) => ({
        salesReturns: (state.salesReturns || []).map(r =>
          r.id === returnId ? { ...r, status: 'cancelled' as const, notes: `${r.notes ? r.notes + ' | ' : ''}Cancelled by ${by}` } : r
        )
      })),

      addCustomer: (customer) => set((state) => ({
        customers: [
          ...state.customers,
          {
            ...customer,
            id: `c${Date.now()}`,
            totalOrders: 0,
            totalSpent: 0,
            loyaltyPoints: 50,
            firstVisit: Date.now(),
            lastVisit: Date.now(),
            tier: customer.tier || 'Regular',
          }
        ]
      })),

      updateCustomer: (id, customer) => set((state) => ({
        customers: state.customers.map(c => c.id === id ? { ...c, ...customer } : c)
      })),

      deleteCustomer: (id) => {
        set((state) => ({
          customers: state.customers.filter(c => c.id !== id)
        }));
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          useOpsStore?.getState?.()?.markRecordsDeleted?.([id]);
        } catch { }
        notifySync();
      },

      addFeedback: (feedbackData) => set((state) => {
        const newFeedback: InvoiceFeedback = {
          ...feedbackData,
          id: `fb-${Date.now()}`,
          createdAt: Date.now(),
          status: 'published'
        };

        const updatedInvoices = state.invoices.map(inv => {
          if (inv.id === feedbackData.invoiceId) {
            return {
              ...inv,
              feedback: newFeedback,
              feedbackSubmitted: true
            };
          }
          return inv;
        });

        let updatedCustomers = state.customers;
        const targetPhone = (feedbackData.customerPhone || '').replace(/\D/g, '');
        if (targetPhone || feedbackData.customerId) {
          updatedCustomers = state.customers.map(cust => {
            const custPhone = (cust.phone || '').replace(/\D/g, '');
            const isMatch = (feedbackData.customerId && cust.id === feedbackData.customerId) ||
              (targetPhone && custPhone && (custPhone.endsWith(targetPhone) || targetPhone.endsWith(custPhone)));

            if (isMatch) {
              const currentPoints = cust.loyaltyPoints || 0;
              return {
                ...cust,
                loyaltyPoints: currentPoints + 50,
              };
            }
            return cust;
          });
        }

        return {
          feedbacks: [newFeedback, ...(state.feedbacks || [])],
          invoices: updatedInvoices,
          customers: updatedCustomers,
        };
      }),

      deleteFeedback: (id) => {
        set((state) => ({
          feedbacks: (state.feedbacks || []).filter(f => f.id !== id)
        }));
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          useOpsStore?.getState?.()?.markRecordsDeleted?.([id]);
        } catch { }
        notifySync();
      },

      onlineFeedbackUrl: 'https://sultanrestaurant.com.pk',

      setOnlineFeedbackUrl: (url) => {
        const clean = (url || '').trim().replace(/\/+$/, '');
        const lower = clean.toLowerCase();
        let validHost = false;
        try {
          if (lower.startsWith('http://') || lower.startsWith('https://')) {
            const host = (new URL(lower).hostname || '').toLowerCase();
            validHost =
              host.length > 0 &&
              !host.includes('sultan-resturant.web.app') &&
              !host.includes('sultanresturant092.netlify.app') &&
              !host.endsWith('.lhr.life');
          }
        } catch {
          validHost = false;
        }
        set({
          onlineFeedbackUrl: validHost ? clean : 'https://sultanrestaurant.com.pk'
        });
      },

      addMenuItem: (item) => {
        set((state) => {
          const newCategories = (item.category && !state.categories.includes(item.category))
            ? [...state.categories, item.category]
            : state.categories;
          const newRegions = (item.region && !state.regions?.includes(item.region))
            ? [...(state.regions || []), item.region]
            : (state.regions || []);
          return {
            menuItems: [...state.menuItems, { ...item, id: `m${Date.now()}` }],
            categories: newCategories,
            regions: newRegions,
          };
        });
        notifySync();
      },

      updateMenuItem: (id, item) => {
        set((state) => {
          const newCategories = (item.category && !state.categories.includes(item.category))
            ? [...state.categories, item.category]
            : state.categories;
          const newRegions = (item.region && !state.regions?.includes(item.region))
            ? [...(state.regions || []), item.region]
            : (state.regions || []);
          return {
            menuItems: state.menuItems.map(m => m.id === id ? { ...m, ...item } : m),
            categories: newCategories,
            regions: newRegions,
          };
        });
        notifySync();
      },

      deleteMenuItem: (id) => {
        set((state) => ({
          menuItems: state.menuItems.filter(m => m.id !== id)
        }));
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          useOpsStore?.getState?.()?.markRecordsDeleted?.([id]);
        } catch { }
        notifySync();
      },

      adjustMenuItemStock: (id, deltaOrQuantity, mode = 'add') => {
        set((state) => ({
          menuItems: state.menuItems.map(m => {
            if (m.id !== id) return m;
            const current = typeof m.stockQty === 'number' ? m.stockQty : 0;
            const newQty = mode === 'set' ? Math.max(0, deltaOrQuantity) : Math.max(0, current + deltaOrQuantity);
            return { ...m, trackStock: true, stockQty: newQty };
          })
        }));
        notifySync();
      },

      addCategory: (categoryName) => {
        set((state) => ({
          categories: state.categories.includes(categoryName) ? state.categories : [...state.categories, categoryName]
        }));
        notifySync();
      },

      deleteCategory: (categoryName) => {
        set((state) => ({
          categories: state.categories.filter(c => c !== categoryName)
        }));
        notifySync();
      },

      addRegion: (regionName) => {
        const trimmed = regionName.trim();
        if (!trimmed) return;
        set((state) => ({
          regions: (state.regions || []).includes(trimmed) ? (state.regions || []) : [...(state.regions || []), trimmed]
        }));
        notifySync();
      },

      updateRegion: (oldName, newName) => {
        const trimmedOld = oldName.trim();
        const trimmedNew = newName.trim();
        if (!trimmedNew || trimmedOld === trimmedNew) return;
        set((state) => {
          const currentRegions = state.regions || [];
          const updatedRegions = currentRegions.map(r => r === trimmedOld ? trimmedNew : r);
          const finalRegions = Array.from(new Set(updatedRegions));
          const updatedMenuItems = (state.menuItems || []).map(m =>
            m.region === trimmedOld ? { ...m, region: trimmedNew } : m
          );
          return {
            regions: finalRegions,
            menuItems: updatedMenuItems,
          };
        });
        notifySync();
      },

      deleteRegion: (regionName) => {
        const trimmed = regionName.trim();
        set((state) => {
          const currentRegions = state.regions || [];
          const updatedRegions = currentRegions.filter(r => r !== trimmed);
          const updatedMenuItems = (state.menuItems || []).map(m =>
            m.region === trimmed ? { ...m, region: undefined } : m
          );
          return {
            regions: updatedRegions,
            menuItems: updatedMenuItems,
          };
        });
        notifySync();
      },

      restoreDefaultRestaurantMenu: () => {
        set(() => ({
          menuItems: SULTAN_DEFAULT_MENU,
          categories: SULTAN_DEFAULT_CATEGORIES,
          regions: SULTAN_DEFAULT_REGIONS,
        }));
        notifySync();
      },

      addTable: (table) => {
        set((state) => ({
          tables: [
            ...state.tables,
            {
              ...table,
              status: table.status || 'available',
              id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            },
          ],
        }));
        notifySync();
      },

      addTablesBulk: (newTables) => {
        if (!Array.isArray(newTables) || newTables.length === 0) return;
        const baseTs = Date.now();
        set((state) => {
          const existingKeys = new Set(
            (state.tables || []).map(
              (t) => `${String(t.floor || t.zone || '').trim().toLowerCase()}::${String(t.name || '').trim().toLowerCase()}`
            )
          );
          const uniqueToAdd = newTables.filter((table) => {
            const key = `${String(table.floor || table.zone || '').trim().toLowerCase()}::${String(table.name || '').trim().toLowerCase()}`;
            if (existingKeys.has(key)) return false;
            existingKeys.add(key);
            return true;
          });
          if (uniqueToAdd.length === 0) return state;
          return {
            tables: [
              ...state.tables,
              ...uniqueToAdd.map((table, idx) => ({
                ...table,
                status: table.status || 'available',
                id: `t-${baseTs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
              })),
            ],
          };
        });
        notifySync();
      },

      updateTable: (id, updatedTable, options) => {
        markLocalTableMutated(id);
        const now = Date.now();
        set((state) => {
          let alert = state.lastBillPaidAlert;
          if (updatedTable.status === 'available' && alert) {
            const targetTable = state.tables.find(t => t.id === id);
            if (
              alert.tableId === id ||
              (targetTable && alert.tableName.trim().toLowerCase() === targetTable.name.trim().toLowerCase())
            ) {
              alert = null;
            }
          }
          return {
            tables: state.tables.map(t => {
              if (t.id !== id) return t;
              const nextStatus = updatedTable.status || t.status;
              if (updatedTable.status === 'available') {
                return {
                  ...t,
                  ...updatedTable,
                  status: 'available',
                  billTotal: 0,
                  orders: [],
                  isPaid: false,
                  occupiedSince: undefined,
                  lastSettledAt: updatedTable.lastSettledAt || now,
                };
              }
              if (updatedTable.status === 'occupied') {
                return {
                  ...t,
                  ...updatedTable,
                  status: 'occupied',
                  occupiedSince: Math.max(t.occupiedSince || 0, (t.lastSettledAt || 0) + 1, updatedTable.occupiedSince || 0, now),
                };
              }
              return { ...t, ...updatedTable, status: nextStatus };
            }),
            lastBillPaidAlert: alert
          };
        });
        if (!options?.skipSync) notifySync();
      },

      deleteTable: (id) => {
        set((state) => ({
          tables: state.tables.filter(t => t.id !== id),
          deletedTableIds: Array.from(new Set([...(state.deletedTableIds || []), id])).slice(-500),
        }));
        notifySync();
      },

      addFloor: (floor) => {
        set((state) => {
          const now = Date.now();
          const newId = `fl-${now}-${Math.random().toString(36).slice(2, 5)}`;
          const newFloor: Floor = {
            ...floor,
            id: newId,
            order: (state.floors || []).length + 1,
            updatedAt: now,
          } as any;
          const currentFloors = Array.isArray(state.floors) ? state.floors : INITIAL_FLOORS;
          const updatedFloors = [...currentFloors, newFloor];
          const updatedZones = state.zones.includes(floor.name) ? state.zones : [...state.zones, floor.name];
          return {
            floors: updatedFloors,
            zones: updatedZones,
          };
        });
        notifySync();
      },

      updateFloor: (id, updates) => {
        set((state) => {
          const now = Date.now();
          const currentFloors = Array.isArray(state.floors) ? state.floors : INITIAL_FLOORS;
          const target = currentFloors.find((f) => f.id === id);
          if (!target) return state;

          const oldName = target.name;
          const newName = updates.name ? updates.name.trim() : oldName;
          const nameChanged = newName && newName.toLowerCase() !== oldName.toLowerCase();

          const updatedFloors = currentFloors.map((f) =>
            f.id === id ? ({ ...f, ...updates, name: newName, updatedAt: now } as any) : f
          );

          // Cascade floor name rename to tables, zones, reservations, and staff assignedZones
          const updatedTables = nameChanged
            ? state.tables.map((t) => {
              const matchesFloor = (t.floor && t.floor.toLowerCase() === oldName.toLowerCase()) ||
                (t.zone && t.zone.toLowerCase() === oldName.toLowerCase());
              if (matchesFloor) {
                return {
                  ...t,
                  floor: newName,
                  zone: newName,
                };
              }
              return t;
            })
            : state.tables;

          const updatedZones = nameChanged
            ? state.zones.map((z) => (z.toLowerCase() === oldName.toLowerCase() ? newName : z))
            : state.zones;

          const updatedReservations = nameChanged
            ? (state.reservations || []).map((r) =>
              r.floor && r.floor.toLowerCase() === oldName.toLowerCase() ? { ...r, floor: newName } : r
            )
            : state.reservations;

          const updatedStaff = nameChanged
            ? (state.staff || []).map((s) => ({
              ...s,
              assignedZone: s.assignedZone && s.assignedZone.toLowerCase() === oldName.toLowerCase() ? newName : s.assignedZone,
              assignedZones: (s.assignedZones || []).map((z) => (z.toLowerCase() === oldName.toLowerCase() ? newName : z)),
            }))
            : state.staff;

          return {
            floors: updatedFloors,
            tables: updatedTables,
            zones: updatedZones,
            reservations: updatedReservations,
            staff: updatedStaff,
          };
        });
        notifySync();
      },

      deleteFloor: (id, cascadeDeleteTables = false) => {
        set((state) => {
          const currentFloors = Array.isArray(state.floors) ? state.floors : INITIAL_FLOORS;
          const target = currentFloors.find((f) => f.id === id);
          if (!target) return state;

          const floorName = target.name.toLowerCase();
          const updatedFloors = currentFloors.filter((f) => f.id !== id);
          const updatedZones = state.zones.filter((z) => z.toLowerCase() !== floorName);

          const removedTableIds: string[] = [];
          const updatedTables = cascadeDeleteTables
            ? state.tables.filter((t) => {
              const tFloor = getTableFloor(t).toLowerCase();
              const rawFloor = (t.floor || t.zone || '').toLowerCase();
              if (tFloor === floorName || rawFloor === floorName) {
                removedTableIds.push(t.id);
                return false;
              }
              return true;
            })
            : state.tables;

          return {
            floors: updatedFloors,
            zones: updatedZones,
            tables: updatedTables,
            deletedFloorIds: Array.from(new Set([...(state.deletedFloorIds || []), id])).slice(-200),
            deletedTableIds: Array.from(new Set([...(state.deletedTableIds || []), ...removedTableIds])).slice(-500),
          };
        });
        notifySync();
      },

      addZone: (zoneName) => {
        set((state) => ({
          zones: [...state.zones, zoneName]
        }));
        notifySync();
      },

      deleteZone: (zoneName) => {
        set((state) => ({
          zones: state.zones.filter(z => z !== zoneName)
        }));
        notifySync();
      },

      addStaff: (newStaff) => {
        let createdMember!: StaffMember;
        set((state) => {
          const existingList = state.staff || [];
          const existingStaffIds = new Set(existingList.map((s) => s?.id).filter(Boolean));
          const now = Date.now();
          let uniqueId = `st_${now.toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
          while (existingStaffIds.has(uniqueId)) {
            uniqueId = `st_${now.toString(36)}_${Math.random().toString(36).substring(2, 8)}`;
          }
          let autoUsername = (newStaff.username || '').trim().toLowerCase().replace(/\s+/g, '');
          if (autoUsername && existingList.some((s) => (s.username || '').trim().toLowerCase() === autoUsername)) {
            let suffix = 2;
            const baseU = autoUsername;
            while (existingList.some((s) => (s.username || '').trim().toLowerCase() === `${baseU}${suffix}`)) {
              suffix++;
            }
            autoUsername = `${baseU}${suffix}`;
          }
          if (!autoUsername && newStaff.hasSystemAccess !== false && newStaff.name) {
            const baseSlug = newStaff.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
            if (baseSlug) {
              let candidate = baseSlug;
              let n = 2;
              while (existingList.some((s) => (s.username || '').trim().toLowerCase() === candidate)) {
                candidate = `${baseSlug}${n++}`;
              }
              autoUsername = candidate;
            }
          }
          createdMember = { ...newStaff, id: uniqueId, username: autoUsername || undefined, updatedAt: now };
          return {
            staff: [...existingList, createdMember],
          };
        });
        notifySync();
        return createdMember;
      },

      updateStaff: (id, staffUpdates) => {
        const now = Date.now();
        set((state) => ({
          staff: (state.staff || []).map(s => s.id === id ? { ...s, ...staffUpdates, updatedAt: now } : s)
        }));
        notifySync();
      },

      deleteStaff: (id) => {
        if (!id || id === 'st-master') return;
        set((state) => ({
          staff: (state.staff || []).filter(s => s.id !== id),
          activeStaffSessions: (state.activeStaffSessions || []).filter((sess) => sess && sess.staffId !== id),
        }));
        try {
          // Record deletion tombstone in opsStore so Master Server & peers permanently remove this staff member!
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          useOpsStore?.getState?.()?.markRecordsDeleted?.([id]);
        } catch { }
        notifySync();
      },

      registerStaffSession: (sessionData, maxAllowed = 1, autoKick = true) => {
        const now = Date.now();
        const maxDevices = Math.max(1, maxAllowed || 1);
        const currentSessions = (get().activeStaffSessions || []).filter(
          (s) => s && now - (s.lastActiveTime || s.loginTime || 0) < 24 * 60 * 60 * 1000
        );

        const normStaffId = (sessionData.staffId || '').toLowerCase().trim();
        // STRICT per-account isolation: match ONLY this exact staffId (never affect other accounts or roles!)
        const isSameAccount = (s: StaffSession) => {
          const sid = (s.staffId || '').toLowerCase().trim();
          return Boolean(normStaffId && sid && sid === normStaffId);
        };

        const sameAccountSessions = currentSessions.filter(isSameAccount);
        let otherDeviceSessions = sameAccountSessions.filter((s) => s.deviceId !== sessionData.deviceId);

        const excess = otherDeviceSessions.length + 1 - maxDevices;
        if (excess > 0 && !autoKick) {
          return {
            allowed: false,
            kickedCount: 0,
            kickedSessions: [],
            activeDevices: otherDeviceSessions,
          };
        }

        const kickedSessions: StaffSession[] = [];
        const newRevokedSessions: Record<string, RevokedSessionRecord> = {
          ...(get().revokedSessions || {}),
        };
        const newRevokedDevices: Record<string, { sessionId?: string; staffId?: string; staffName: string; timestamp: number; reason: string }> = {
          ...(get().revokedDeviceIds || {}),
        };

        // Clean up expired revocations older than 1 hour
        for (const sKey in newRevokedSessions) {
          if (now - (newRevokedSessions[sKey]?.timestamp || 0) > 60 * 60 * 1000) {
            delete newRevokedSessions[sKey];
          }
        }
        for (const devId in newRevokedDevices) {
          if (now - (newRevokedDevices[devId]?.timestamp || 0) > 60 * 60 * 1000) {
            delete newRevokedDevices[devId];
          }
        }

        // Clear any stale device-level revocation for the device now performing a fresh valid login
        if (newRevokedDevices[sessionData.deviceId]) {
          delete newRevokedDevices[sessionData.deviceId];
        }

        if (excess > 0) {
          otherDeviceSessions.sort((a, b) => (a.loginTime || 0) - (b.loginTime || 0));
          const toKick = otherDeviceSessions.slice(0, excess);
          for (const kicked of toKick) {
            kickedSessions.push(kicked);
            const reasonText = `Doosri device (${sessionData.deviceName || 'New Device'}) par login kiya gaya hai`;
            newRevokedSessions[kicked.sessionId] = {
              sessionId: kicked.sessionId,
              deviceId: kicked.deviceId,
              staffId: kicked.staffId,
              staffName: kicked.staffName,
              timestamp: now,
              reason: reasonText,
            };
            newRevokedDevices[kicked.deviceId] = {
              sessionId: kicked.sessionId,
              staffId: kicked.staffId,
              staffName: kicked.staffName,
              timestamp: now,
              reason: reasonText,
            };
          }
          otherDeviceSessions = otherDeviceSessions.slice(excess);
        }

        const newSession: StaffSession = {
          ...sessionData,
          loginTime: now,
          lastActiveTime: now,
        };

        // Preserve every other user account's sessions 100% untouched (also clear any prior session on THIS device for another account)
        const otherAccountSessions = currentSessions.filter(
          (s) => !isSameAccount(s) && s.deviceId !== sessionData.deviceId
        );
        const updatedSessions = [...otherAccountSessions, ...otherDeviceSessions, newSession];

        set({
          activeStaffSessions: updatedSessions,
          revokedSessions: newRevokedSessions,
          revokedDeviceIds: newRevokedDevices,
        });

        return { allowed: true, kickedCount: kickedSessions.length, kickedSessions };
      },

      unregisterStaffSession: (sessionId, deviceId) => {
        if (!sessionId && !deviceId) return;
        set((s) => ({
          activeStaffSessions: (s.activeStaffSessions || []).filter((sess) => {
            if (sessionId && sess.sessionId === sessionId) return false;
            if (!sessionId && deviceId && sess.deviceId === deviceId) return false;
            return true;
          }),
        }));
      },

      terminateStaffSession: (sessionId, reason) => {
        const now = Date.now();
        const sessionToTerminate = (get().activeStaffSessions || []).find((s) => s.sessionId === sessionId);
        const newRevokedSessions = { ...(get().revokedSessions || {}) };
        const newRevokedDevices = { ...(get().revokedDeviceIds || {}) };
        if (sessionToTerminate) {
          const reasonText = reason || 'Admin ne session terminate kar diya hai';
          newRevokedSessions[sessionToTerminate.sessionId] = {
            sessionId: sessionToTerminate.sessionId,
            deviceId: sessionToTerminate.deviceId,
            staffId: sessionToTerminate.staffId,
            staffName: sessionToTerminate.staffName,
            timestamp: now,
            reason: reasonText,
          };
          newRevokedDevices[sessionToTerminate.deviceId] = {
            sessionId: sessionToTerminate.sessionId,
            staffId: sessionToTerminate.staffId,
            staffName: sessionToTerminate.staffName,
            timestamp: now,
            reason: reasonText,
          };
        }
        set((s) => ({
          activeStaffSessions: (s.activeStaffSessions || []).filter((sess) => sess.sessionId !== sessionId),
          revokedSessions: newRevokedSessions,
          revokedDeviceIds: newRevokedDevices,
        }));
      },

      terminateAllStaffSessions: (exceptSessionId, exceptDeviceId, reason) => {
        const now = Date.now();
        const reasonText = reason || 'Master Admin نے تمام صارفین کو لاگ آؤٹ کر دیا ہے';
        const currentSessions = get().activeStaffSessions || [];
        const newRevokedSessions = { ...(get().revokedSessions || {}) };
        const newRevokedDevices = { ...(get().revokedDeviceIds || {}) };
        const keptSessions: StaffSession[] = [];
        let kickedCount = 0;

        for (const sess of currentSessions) {
          if (!sess) continue;
          const isExempt = Boolean(
            (exceptSessionId && sess.sessionId === exceptSessionId) ||
            (!exceptSessionId && exceptDeviceId && sess.deviceId === exceptDeviceId)
          );
          if (isExempt) {
            keptSessions.push(sess);
            continue;
          }
          kickedCount++;
          newRevokedSessions[sess.sessionId] = {
            sessionId: sess.sessionId,
            deviceId: sess.deviceId,
            staffId: sess.staffId,
            staffName: sess.staffName,
            timestamp: now,
            reason: reasonText,
          };
          if (sess.deviceId) {
            newRevokedDevices[sess.deviceId] = {
              sessionId: sess.sessionId,
              staffId: sess.staffId,
              staffName: sess.staffName,
              timestamp: now,
              reason: reasonText,
            };
          }
        }

        set({
          activeStaffSessions: keptSessions,
          revokedSessions: newRevokedSessions,
          revokedDeviceIds: newRevokedDevices,
          forceLogoutAll: {
            timestamp: now,
            exceptSessionId: exceptSessionId || undefined,
            exceptDeviceId: exceptDeviceId || undefined,
            reason: reasonText,
          },
        });
        return kickedCount;
      },

      clearStaffSessions: (staffId) => {
        if (!staffId) {
          set({ activeStaffSessions: [] });
        } else {
          set((s) => ({
            activeStaffSessions: (s.activeStaffSessions || []).filter((sess) => sess.staffId !== staffId),
          }));
        }
      },

      markAttendance: (recordOrList) => set((state) => {
        const recordsToSave = Array.isArray(recordOrList) ? recordOrList : [recordOrList];
        const existingAttendance = [...(state.attendance || [])];

        recordsToSave.forEach((rec) => {
          const existingIdx = existingAttendance.findIndex(
            (a) => a.staffId === rec.staffId && a.date === rec.date
          );
          if (existingIdx >= 0) {
            existingAttendance[existingIdx] = {
              ...existingAttendance[existingIdx],
              ...rec,
              recordedAt: Date.now(),
            };
          } else {
            existingAttendance.unshift({
              ...rec,
              id: `att_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
              recordedAt: Date.now(),
            });
          }
        });

        notifySync();
        return { attendance: existingAttendance };
      }),

      deleteAttendanceRecord: (id) => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          useOpsStore?.getState?.()?.markRecordsDeleted?.([id]);
        } catch { }
        set((state) => {
          notifySync();
          return {
            attendance: (state.attendance || []).filter((a) => a.id !== id),
          };
        });
      },

      recordSalaryPayment: (payment) => {
        const now = Date.now();
        const salId = `sal_${now}_${Math.floor(Math.random() * 1000)}`;
        const voucherNumber = `VCH-${new Date(now).getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
        const createdPayment: SalaryPayment = {
          ...payment,
          id: salId,
          voucherNumber,
          paidAt: now,
        };
        const timeNow = new Date(now).toTimeString().slice(0, 5);
        const autoLedgerEntries: StaffLedgerEntry[] = [];
        let linkedExpId: string | undefined;

        try {
          if (createdPayment.netPaid > 0) {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { useOpsStore } = require('./opsStore');
            const opsState = useOpsStore.getState();
            if (typeof opsState?.addExpense === 'function') {
              const exp = opsState.addExpense({
                category: 'Staff Salary / Advance',
                amount: Math.round(createdPayment.netPaid),
                note: `Salary Paid to ${createdPayment.staffName} (${createdPayment.month}) • ${voucherNumber}`,
                method: createdPayment.paymentMethod === 'cash' ? 'cash' : 'online',
                paidBy: 'Admin Payroll',
                at: now,
                sourceSalaryId: salId,
                isCapEx: false,
                headType: 'opex',
              });
              linkedExpId = exp?.id;
            }
          }
        } catch { }

        if (createdPayment.netPaid > 0) {
          autoLedgerEntries.push({
            id: `sled_${now}_${Math.floor(Math.random() * 1000)}a`,
            staffId: createdPayment.staffId,
            staffName: createdPayment.staffName,
            entryType: 'salary_paid',
            amount: Math.round(createdPayment.netPaid),
            paymentMethod: createdPayment.paymentMethod,
            entryDate: createdPayment.paymentDate || new Date(now).toISOString().split('T')[0],
            entryTime: timeNow,
            month: createdPayment.month,
            note: createdPayment.notes || `Monthly salary disbursed (${createdPayment.month})`,
            recordedBy: 'Admin Payroll',
            voucherNumber,
            linkedSalaryId: salId,
            linkedExpenseId: linkedExpId,
            createdAt: now,
            updatedAt: now,
          });
        }
        if ((createdPayment.advanceDeduction || 0) > 0) {
          autoLedgerEntries.push({
            id: `sled_${now}_${Math.floor(Math.random() * 1000)}b`,
            staffId: createdPayment.staffId,
            staffName: createdPayment.staffName,
            entryType: 'salary_advance_adjusted',
            amount: Math.round(createdPayment.advanceDeduction),
            paymentMethod: createdPayment.paymentMethod,
            entryDate: createdPayment.paymentDate || new Date(now).toISOString().split('T')[0],
            entryTime: timeNow,
            month: createdPayment.month,
            note: `Advance deducted from ${createdPayment.month} salary (${voucherNumber})`,
            recordedBy: 'Admin Payroll',
            voucherNumber,
            linkedSalaryId: salId,
            createdAt: now + 1,
            updatedAt: now + 1,
          });
        }

        set((state) => {
          notifySync();
          return {
            salaryPayments: [createdPayment, ...(state.salaryPayments || [])],
            staffLedgerEntries: [...autoLedgerEntries, ...(state.staffLedgerEntries || [])],
          };
        });
        return createdPayment;
      },

      deleteSalaryPayment: (id) => {
        const currEntries = useRestaurantStore.getState().staffLedgerEntries || [];
        const linkedLedgerIds = currEntries.filter((e) => e && e.linkedSalaryId === id).map((e) => e.id);
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          const opsState = useOpsStore.getState();
          opsState?.removeExpensesBySource?.({ sourceSalaryId: id });
          opsState?.markRecordsDeleted?.([id, ...linkedLedgerIds]);
        } catch { }
        set((state) => {
          notifySync();
          return {
            salaryPayments: (state.salaryPayments || []).filter((p) => p.id !== id),
            staffLedgerEntries: (state.staffLedgerEntries || []).filter((e) => e.linkedSalaryId !== id),
          };
        });
      },

      recordStaffLedgerEntry: (entry) => {
        const now = Date.now();
        const id = `sled_${now}_${Math.floor(Math.random() * 1000)}`;
        const entryDate = entry.entryDate || new Date(now).toISOString().split('T')[0];
        const entryTime = entry.entryTime || new Date(now).toTimeString().slice(0, 5);
        const month = entry.month || entryDate.slice(0, 7);
        const prefix =
          entry.entryType === 'advance'
            ? 'ADV'
            : entry.entryType === 'staff_purchase'
              ? 'SKH'
              : entry.entryType === 'bonus'
                ? 'BNS'
                : 'KHT';
        const voucherNumber = entry.voucherNumber || `${prefix}-${new Date(now).getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
        const safeAmt = Math.max(0, Math.round(Number(entry.amount || 0)));

        let linkedExpenseId: string | undefined;
        // Post cash/bank cashflow for Advances & Bonuses into Expenses ('Staff Salary / Advance') so Cash Drawer & Accounts stay synchronized
        const postsExpense =
          !entry.skipAutoExpense &&
          safeAmt > 0 &&
          (entry.entryType === 'advance' || entry.entryType === 'bonus');
        if (postsExpense) {
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { useOpsStore } = require('./opsStore');
            const opsState = useOpsStore.getState();
            if (typeof opsState?.addExpense === 'function') {
              const label = entry.entryType === 'advance' ? 'Staff Advance' : 'Staff Bonus';
              const exp = opsState.addExpense({
                category: 'Staff Salary / Advance',
                amount: safeAmt,
                note: `${label}: ${entry.staffName} (${entryDate}${entryTime ? ` ${entryTime}` : ''})${entry.note ? ` • ${entry.note}` : ''}`,
                method: entry.paymentMethod === 'cash' ? 'cash' : 'online',
                paidBy: entry.recordedBy || 'Admin',
                at: now,
                sourceStaffLedgerId: id,
                isCapEx: false,
                headType: 'opex',
              });
              linkedExpenseId = exp?.id;
            }
          } catch { }
        }

        const created: StaffLedgerEntry = {
          id,
          staffId: entry.staffId,
          staffName: entry.staffName,
          entryType: entry.entryType,
          amount: safeAmt,
          paymentMethod: entry.paymentMethod || 'cash',
          entryDate,
          entryTime,
          month,
          note: entry.note?.trim() || undefined,
          recordedBy: entry.recordedBy || 'Admin',
          voucherNumber,
          linkedSalaryId: entry.linkedSalaryId,
          linkedExpenseId,
          linkedInvoiceId: entry.linkedInvoiceId,
          itemsSummary: entry.itemsSummary,
          createdAt: now,
          updatedAt: now,
        };

        set((state) => {
          notifySync();
          return {
            staffLedgerEntries: [created, ...(state.staffLedgerEntries || [])],
          };
        });
        return created;
      },

      deleteStaffLedgerEntry: (id) => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { useOpsStore } = require('./opsStore');
          const opsState = useOpsStore.getState();
          opsState?.removeExpensesBySource?.({ sourceStaffLedgerId: id });
          opsState?.markRecordsDeleted?.([id]);
        } catch { }
        set((state) => {
          notifySync();
          return {
            staffLedgerEntries: (state.staffLedgerEntries || []).filter((e) => e.id !== id),
          };
        });
      },

      syncFromServer: (remoteState) => {
        try {
          // Suppress store-subscription echo broadcasts whenever syncFromServer is called directly (e.g. from KDS or AppOrders polling)
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { markApplyingRemoteUpdate } = require('../services/syncService');
          if (typeof markApplyingRemoteUpdate === 'function') {
            markApplyingRemoteUpdate(350);
          }
        } catch { }

        set((state) => {
          const STATUS_RANK: Record<string, number> = { pending: 0, cooking: 1, ready: 2, served: 3 };
          const mergedDeletedIds = Array.from(
            new Set([
              ...(state.deletedTicketIds || []),
              ...(Array.isArray(remoteState.deletedTicketIds) ? remoteState.deletedTicketIds : []),
            ])
          ).slice(-400);
          const deletedSet = new Set(mergedDeletedIds);

          let mergedTickets = remoteState.tickets;
          if (remoteState.tickets) {
            const remoteList = Array.isArray(remoteState.tickets) ? remoteState.tickets : [];
            const normalizedRemote = remoteList
              .filter((rt) => !!rt && typeof rt === 'object' && !!rt.id && !deletedSet.has(rt.id))
              .map((rt) => {
                const local = (state.tickets || []).find((lt) => lt && lt.id === rt.id);
                // Prevent stale remote packets from reverting forward KDS progress (e.g. served/ready/cooking -> pending)
                const localRank = local ? (STATUS_RANK[local.status] ?? 0) : -1;
                const remoteRank = STATUS_RANK[rt.status] ?? 0;

                // Merge stationStatuses station by station with highest rank
                const mergedStationStatuses: StationStatusMap = {
                  ...(local?.stationStatuses || {}),
                  ...(rt.stationStatuses || {}),
                };
                for (const st of ['main', 'juice'] as const) {
                  const localStRank = local?.stationStatuses?.[st] ? (STATUS_RANK[local.stationStatuses[st]!] ?? 0) : -1;
                  const remoteStRank = rt.stationStatuses?.[st] ? (STATUS_RANK[rt.stationStatuses[st]!] ?? 0) : -1;
                  if (localStRank >= 0 || remoteStRank >= 0) {
                    mergedStationStatuses[st] = localStRank >= remoteStRank
                      ? local!.stationStatuses![st]!
                      : rt.stationStatuses![st]!;
                  }
                }

                let finalTicket = localRank > remoteRank
                  ? { ...local!, items: Array.isArray(local!.items) ? local!.items : [] }
                  : { ...rt, items: Array.isArray(rt.items) ? rt.items : [] };

                // Preserve whichever side has the latest Move Table relocation regardless of KDS status rank
                const localMovedAt = Number(local?.lastMovedAt || 0);
                const remoteMovedAt = Number(rt.lastMovedAt || 0);
                if (localMovedAt > remoteMovedAt && local) {
                  finalTicket.tableId = local.tableId;
                  finalTicket.tableName = local.tableName;
                  finalTicket.notes = local.notes;
                  finalTicket.lastMovedAt = localMovedAt;
                  finalTicket.movedFromTableId = local.movedFromTableId || rt.tableId;
                } else if (remoteMovedAt > localMovedAt) {
                  finalTicket.tableId = rt.tableId;
                  finalTicket.tableName = rt.tableName;
                  finalTicket.notes = rt.notes;
                  finalTicket.lastMovedAt = remoteMovedAt;
                  finalTicket.movedFromTableId = rt.movedFromTableId || local?.tableId;
                }

                finalTicket.stationStatuses = mergedStationStatuses;
                if ((rt.unifiedOrderSeq ?? local?.unifiedOrderSeq) !== undefined) {
                  finalTicket.unifiedOrderSeq = rt.unifiedOrderSeq ?? local?.unifiedOrderSeq;
                }
                if ((rt.kitchenKotSeq ?? local?.kitchenKotSeq) !== undefined) {
                  finalTicket.kitchenKotSeq = rt.kitchenKotSeq ?? local?.kitchenKotSeq;
                }
                if ((rt.juiceKotSeq ?? local?.juiceKotSeq) !== undefined) {
                  finalTicket.juiceKotSeq = rt.juiceKotSeq ?? local?.juiceKotSeq;
                }
                if (rt.kotShiftId || local?.kotShiftId) {
                  finalTicket.kotShiftId = rt.kotShiftId || local?.kotShiftId;
                }
                if (rt.orderTakenBy || local?.orderTakenBy) {
                  finalTicket.orderTakenBy = rt.orderTakenBy || local?.orderTakenBy;
                }
                if (rt.invoiceNumber || local?.invoiceNumber) {
                  finalTicket.invoiceNumber = rt.invoiceNumber || local?.invoiceNumber;
                }
                if (rt.kotDelivery || local?.kotDelivery) {
                  const ld = local?.kotDelivery || {};
                  const rd = rt.kotDelivery || {};
                  const pickSt = (st: 'main' | 'juice') => {
                    const a = ld[st];
                    const b = rd[st];
                    if (!a) return b;
                    if (!b) return a;
                    if (b.status === 'printed') return b;
                    if (a.status === 'printed') return a;
                    return Number(b.updatedAt || 0) >= Number(a.updatedAt || 0) ? b : a;
                  };
                  finalTicket.kotDelivery = {
                    serverAckAt: rd.serverAckAt || ld.serverAckAt,
                    ...(pickSt('main') ? { main: pickSt('main') } : {}),
                    ...(pickSt('juice') ? { juice: pickSt('juice') } : {}),
                  };
                }

                // Respect newer itemsUpdatedAt (e.g. POS item cancel / reconciliation) regardless of status rank
                const localItemsAt = Number(local?.itemsUpdatedAt || 0);
                const remoteItemsAt = Number(rt.itemsUpdatedAt || 0);
                if (remoteItemsAt > localItemsAt) {
                  finalTicket.items = Array.isArray(rt.items) ? rt.items : [];
                  finalTicket.itemsUpdatedAt = remoteItemsAt;
                } else if (localItemsAt > remoteItemsAt && local) {
                  finalTicket.items = Array.isArray(local.items) ? local.items : [];
                  finalTicket.itemsUpdatedAt = localItemsAt;
                }

                // Merge items to preserve item-level 'ready' or 'served' status
                if (local && Array.isArray(local.items) && Array.isArray(rt.items)) {
                  const itemRank: Record<string, number> = { pending: 0, cooking: 1, ready: 2, served: 3 };
                  const mergedItems = (finalTicket.items || []).map((curItem, idx) => {
                    const localItem = local.items.find((li, lIdx) => li.id === curItem.id && (lIdx === idx || !local.items.some((x, xIdx) => xIdx !== lIdx && x.id === curItem.id))) || local.items.find((li) => li.id === curItem.id);
                    const remoteItem = rt.items.find((ri, rIdx) => ri.id === curItem.id && (rIdx === idx || !rt.items.some((x, xIdx) => xIdx !== rIdx && x.id === curItem.id))) || rt.items.find((ri) => ri.id === curItem.id);
                    const lRank = localItem?.itemStatus ? itemRank[localItem.itemStatus] ?? 0 : (localItem?.completed ? 2 : 0);
                    const rRank = remoteItem?.itemStatus ? itemRank[remoteItem.itemStatus] ?? 0 : (remoteItem?.completed ? 2 : 0);
                    if (lRank > rRank && localItem) {
                      return { ...curItem, station: localItem.station || curItem.station, itemStatus: localItem.itemStatus, completed: localItem.completed, readyAt: localItem.readyAt || curItem.readyAt, servedAt: localItem.servedAt || curItem.servedAt };
                    } else if (remoteItem) {
                      return { ...curItem, station: remoteItem.station || curItem.station, itemStatus: remoteItem.itemStatus, completed: remoteItem.completed, readyAt: remoteItem.readyAt || curItem.readyAt, servedAt: remoteItem.servedAt || curItem.servedAt };
                    }
                    return curItem;
                  });
                  finalTicket.items = mergedItems;
                }

                // Ensure station-level 'served' or 'ready' propagates to all items of that station
                if (Array.isArray(finalTicket.items)) {
                  finalTicket.items = finalTicket.items.map((it) => {
                    const st = (it.station || 'main') as 'main' | 'juice';
                    const stStatus = mergedStationStatuses[st];
                    if (stStatus === 'served') {
                      return { ...it, itemStatus: 'served' as const, completed: true };
                    }
                    if (stStatus === 'ready' && it.itemStatus !== 'served') {
                      return { ...it, itemStatus: 'ready' as const, completed: true, readyAt: it.readyAt || finalTicket.readyAt || Date.now() };
                    }
                    return it;
                  });
                }

                // Only evaluate active station statuses for stations that actually have items on this ticket
                const hasMainOnTicket = Array.isArray(finalTicket.items) && finalTicket.items.some((it) => (it.station || 'main') === 'main');
                const hasJuiceOnTicket = Array.isArray(finalTicket.items) && finalTicket.items.some((it) => it.station === 'juice');
                if (!hasMainOnTicket) delete mergedStationStatuses.main;
                if (!hasJuiceOnTicket) delete mergedStationStatuses.juice;
                finalTicket.stationStatuses = mergedStationStatuses;

                // If station statuses indicate served/ready, reflect on overall status
                const activeStVals = Object.values(mergedStationStatuses).filter(Boolean) as ('pending' | 'cooking' | 'ready' | 'served')[];
                if (activeStVals.length > 0) {
                  if (activeStVals.every((s) => s === 'served')) {
                    finalTicket.status = 'served';
                  } else if (activeStVals.every((s) => s === 'ready' || s === 'served')) {
                    finalTicket.status = 'ready';
                  } else if (activeStVals.some((s) => s === 'cooking' || s === 'ready' || s === 'served')) {
                    finalTicket.status = 'cooking';
                  }
                }

                if (finalTicket.status === 'served' && Array.isArray(finalTicket.items)) {
                  finalTicket.items = finalTicket.items.map((it) => ({
                    ...it,
                    itemStatus: 'served' as const,
                    completed: true,
                  }));
                }

                if (local?.isSettled || rt.isSettled) {
                  finalTicket.isSettled = true;
                  finalTicket.settledAt = local?.settledAt || rt.settledAt || Date.now();
                  finalTicket.settledTableId =
                    local?.settledTableId ||
                    rt.settledTableId ||
                    (local?.tableId && local.tableId !== 'SETTLED-HISTORY' && local.tableId !== 'SETTLED-ORDER'
                      ? local.tableId
                      : rt.tableId && rt.tableId !== 'SETTLED-HISTORY' && rt.tableId !== 'SETTLED-ORDER'
                        ? rt.tableId
                        : undefined);
                  finalTicket.tableId = finalTicket.status === 'served' ? 'SETTLED-HISTORY' : 'SETTLED-ORDER';
                }
                return finalTicket;
              });

            // Preserve ALL local tickets not yet on the server that have not been deleted/billed/settled
            const remoteIds = new Set(normalizedRemote.map((rt) => rt.id));
            const remoteSettledIds = new Set<string>(
              Array.isArray((remoteState as any).settledTicketIds) ? (remoteState as any).settledTicketIds : []
            );
            const remoteOrderIds = new Set(normalizedRemote.map((rt) => rt.orderId).filter(Boolean));
            const remoteTableMap = new Map((remoteState.tables || []).map((t) => [t.id, t]));
            const localTableMapForTickets = new Map((state.tables || []).map((t) => [t.id, t]));
            const freshLocalOnly = (state.tickets || []).filter((lt) => {
              if (!lt || !lt.id || remoteIds.has(lt.id) || deletedSet.has(lt.id) || remoteSettledIds.has(lt.id) || lt.isSettled) return false;
              if (lt.orderId && remoteOrderIds.has(lt.orderId)) return false;
              const rTable = remoteTableMap.get(lt.tableId);
              const lTable = localTableMapForTickets.get(lt.tableId);
              const locallyReoccupied = Boolean(
                lTable &&
                (lTable.status === 'occupied' || lTable.status === 'billed') &&
                Number(lTable.occupiedSince || 0) > Number(rTable?.lastSettledAt || 0)
              );
              if (rTable && rTable.lastSettledAt && (!lt.timePlaced || lt.timePlaced <= rTable.lastSettledAt) && !locallyReoccupied) {
                return false;
              }
              return true;
            });
            mergedTickets = capTicketsWithHistory([...freshLocalOnly, ...normalizedRemote]);
            if (freshLocalOnly.length > 0) {
              // Ensure offline-punched tickets are pushed to the server without causing echo floods
              notifySyncFromServerThrottled();
            }
          }

          const remoteDeletedTableSet = new Set<string>(
            Array.isArray((remoteState as any).deletedTableIds) ? (remoteState as any).deletedTableIds : []
          );
          const remoteActiveTableIds = new Set<string>(
            Array.isArray(remoteState.tables)
              ? remoteState.tables.filter((t) => t && t.id && !remoteDeletedTableSet.has(t.id)).map((t) => t.id)
              : []
          );
          // Never allow a client's stale local deletedTableIds to hide a table that is actively alive on the Master Server!
          const mergedDeletedTableIds = Array.from(
            new Set([...(state.deletedTableIds || []), ...Array.from(remoteDeletedTableSet)])
          )
            .filter((id) => !remoteActiveTableIds.has(id))
            .slice(-500);
          const deletedTableSet = new Set(mergedDeletedTableIds);

          const remoteDeletedFloorSet = new Set<string>(
            Array.isArray((remoteState as any).deletedFloorIds) ? (remoteState as any).deletedFloorIds : []
          );
          const remoteActiveFloorIds = new Set<string>(
            Array.isArray(remoteState.floors)
              ? remoteState.floors.filter((f) => f && f.id && !remoteDeletedFloorSet.has(f.id)).map((f) => f.id)
              : []
          );
          const mergedDeletedFloorIds = Array.from(
            new Set([...(state.deletedFloorIds || []), ...Array.from(remoteDeletedFloorSet)])
          )
            .filter((id) => !remoteActiveFloorIds.has(id))
            .slice(-200);
          const deletedFloorSet = new Set(mergedDeletedFloorIds);

          let rawTables = (state.tables || []).filter((t) => t && !deletedTableSet.has(t.id));
          if (Array.isArray(remoteState.tables) && remoteState.tables.length > 0) {
            const localTableMap = new Map((state.tables || []).map((t) => [t.id, t]));
            const remoteCleaned = remoteState.tables
              .filter((rt) => rt && rt.id && !deletedTableSet.has(rt.id))
              .map((rawRt) => {
                // A waiter collection older than the last settlement is stale — drop it, and scrub stale temp-bill leftovers
                const cleanedRt = scrubStaleTableTempBill(rawRt);
                const rt =
                  cleanedRt.waiterPaymentCollection && !isWaiterPaymentPending(cleanedRt)
                    ? { ...cleanedRt, waiterPaymentCollection: null }
                    : cleanedRt;
                const lt = localTableMap.get(rt.id);
                if (!lt) return rt;
                const localMutatedAt = localTableMutationAt.get(rt.id) || 0;
                const isRecentLocalMutation = Date.now() - localMutatedAt < 12000;
                const remoteReleaseTs = Math.max(rt.lastSettledAt || 0, (rt.status === 'available' && !rt.lastMovedFrom) ? (rt.lastMovedAt || 0) : 0);
                const localOccTs = Math.max(lt.occupiedSince || 0, lt.ordersUpdatedAt || 0, lt.billedAt || 0, lt.lastMovedAt || 0);
                if (
                  isRecentLocalMutation &&
                  (lt.status === 'occupied' || lt.status === 'billed') &&
                  rt.status === 'available' &&
                  localOccTs > remoteReleaseTs
                ) {
                  return lt;
                }
                if (
                  isRecentLocalMutation &&
                  lt.status === 'billed' &&
                  rt.status === 'occupied' &&
                  Number(lt.billedAt || localMutatedAt) >= Number(rt.ordersUpdatedAt || 0)
                ) {
                  return lt;
                }
                // Protect newer local item reconciliation / cancellation (reconcileTableCartItems) from being overwritten
                // by an older in-flight SERVER_BROADCAST while /api/pos/send-kot or print dialog is completing!
                if (
                  isRecentLocalMutation &&
                  (lt.status === 'occupied' || lt.status === 'billed') &&
                  (rt.status === 'occupied' || rt.status === 'billed') &&
                  Number(lt.ordersUpdatedAt || 0) > Number(rt.ordersUpdatedAt || 0) &&
                  Array.isArray(lt.orders)
                ) {
                  return {
                    ...rt,
                    orders: lt.orders,
                    billTotal: lt.billTotal,
                    ordersUpdatedAt: lt.ordersUpdatedAt,
                  };
                }
                const localReleaseTs = Math.max(lt.lastSettledAt || 0, (lt.status === 'available' && !lt.lastMovedFrom) ? (lt.lastMovedAt || 0) : 0);
                const remoteOccTs = Math.max(rt.occupiedSince || 0, rt.ordersUpdatedAt || 0, rt.billedAt || 0, rt.lastMovedAt || 0);
                let pendingOutboxSettle = false;
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { hasPendingPosSettleForTable } = require('../services/syncService');
                  pendingOutboxSettle = typeof hasPendingPosSettleForTable === 'function' && hasPendingPosSettleForTable(rt.id, remoteOccTs);
                } catch { }
                if (
                  lt.status === 'available' &&
                  rt.status !== 'available' &&
                  (pendingOutboxSettle ||
                    (localReleaseTs > 0 &&
                      localReleaseTs >= remoteOccTs &&
                      localReleaseTs > remoteReleaseTs))
                ) {
                  return lt;
                }
                return rt;
              });
            // Deduplicate by floor::name so the exact server table layout (e.g. 16 Rooftop, 16 Ground, 25 Family, 6 Party Hall) is identical on every device
            const seenTableIds = new Set<string>();
            const seenFloorNames = new Set<string>();
            const deduplicatedRemoteTables: Table[] = [];
            for (const rt of remoteCleaned) {
              const fnKey = `${String(rt.floor || rt.zone || '').trim().toLowerCase()}::${String(rt.name || '').trim().toLowerCase()}`;
              if (!seenTableIds.has(rt.id) && !seenFloorNames.has(fnKey)) {
                seenTableIds.add(rt.id);
                seenFloorNames.add(fnKey);
                deduplicatedRemoteTables.push(rt);
              }
            }
            rawTables = deduplicatedRemoteTables;
          }
          const remoteDayStart = Number((remoteState as any).operationalDayStartAt || 0);
          const nextOperationalDayStart = remoteDayStart > 0 ? remoteDayStart : (state.operationalDayStartAt || 0);
          if (remoteDayStart > (state.operationalDayStartAt || 0)) {
            localTableMutationAt.clear();
          }

          const finalTickets = mergedTickets || state.tickets || [];
          let outboxPendingInvoices: Invoice[] = [];
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { getPendingPosSettleJobs } = require('../services/syncService');
            if (typeof getPendingPosSettleJobs === 'function') {
              outboxPendingInvoices = getPendingPosSettleJobs()
                .map((j: any) => j?.payload?.invoice)
                .filter((inv: any) => inv && inv.id);
            }
          } catch { }
          const combinedInvoicesForReconcile = [
            ...outboxPendingInvoices,
            ...(Array.isArray(remoteState.invoices) ? remoteState.invoices : []),
            ...(state.invoices || []),
          ];
          const reconciledTables = reconcileTablesWithTickets(
            rawTables,
            finalTickets,
            nextOperationalDayStart,
            combinedInvoicesForReconcile
          );

          return {
            ...state,
            operationalDayStartAt: nextOperationalDayStart,
            ...(((remoteState as any).invoiceSequenceState || remoteDayStart > (state.operationalDayStartAt || 0)) ? {
              invoiceSequenceState: (() => {
                const rSeq = (remoteState as any).invoiceSequenceState;
                const lSeq = state.invoiceSequenceState;
                if (remoteDayStart > (state.operationalDayStartAt || 0) && (!rSeq || Number(rSeq.dayStartAt || 0) >= remoteDayStart)) {
                  return rSeq || { dayStartAt: nextOperationalDayStart, lastSeq: 0, pendingByTableId: {} };
                }
                if (rSeq && (!lSeq || Number(rSeq.dayStartAt || 0) > Number(lSeq.dayStartAt || 0))) {
                  return rSeq;
                }
                if (rSeq && lSeq && Math.abs(Number(rSeq.dayStartAt || 0) - Number(lSeq.dayStartAt || 0)) <= 600000) {
                  const statusMap = new Map(reconciledTables.filter(Boolean).map((tbl) => [tbl.id, tbl.status]));
                  const activeTwIds = new Set(
                    (Array.isArray(remoteState.pendingTakeaways) ? remoteState.pendingTakeaways : (state.pendingTakeaways || []))
                      .filter((tw) => tw && tw.status !== 'settled' && tw.status !== 'cancelled')
                      .map((tw) => tw.id)
                  );
                  const settledSeqSet = new Set<number>();
                  for (const inv of (remoteState.invoices || state.invoices || [])) {
                    if (!inv || inv.isUnpaidBill || inv.status === 'unpaid') continue;
                    const ts = Number(inv.timeSettled || inv.timePlaced || 0);
                    if (ts >= Number(rSeq.dayStartAt || 0) - 600000 && typeof inv.invoiceSeq === 'number') {
                      settledSeqSet.add(inv.invoiceSeq);
                    }
                  }
                  const rHigh = Math.max(Number(rSeq.lastSeq || 0), Number(rSeq.lastPendingSeq || 0));
                  const lHigh = Math.max(Number(lSeq.lastSeq || 0), Number(lSeq.lastPendingSeq || 0));
                  // Server is authoritative: never let a stale local browser sequence >5 ahead of server poison the sequence!
                  const allowLocalBump = rHigh === 0 ? lHigh <= 5 : lHigh <= rHigh + 5;
                  const mergedPending: Record<string, number> = {};
                  const basePendingSrc = allowLocalBump
                    ? { ...(lSeq.pendingByTableId || {}), ...(rSeq.pendingByTableId || {}) }
                    : { ...(rSeq.pendingByTableId || {}) };
                  for (const [k, v] of Object.entries(basePendingSrc)) {
                    const n = typeof v === 'object' && v ? Number((v as any).seq || 0) : Number(v || 0);
                    if (!k || !(n > 0 && n < 10000) || settledSeqSet.has(n)) continue;
                    if (!allowLocalBump && rHigh > 0 && n > rHigh + 5) continue;
                    const st = statusMap.get(k);
                    if ((st && st !== 'available') || activeTwIds.has(k) || k.startsWith('ORD-')) {
                      mergedPending[k] = n;
                    }
                  }
                  const nextHigh = allowLocalBump ? Math.max(rHigh, lHigh) : rHigh;
                  return {
                    dayStartAt: Number(rSeq.dayStartAt || lSeq.dayStartAt || 0),
                    lastSeq: nextHigh,
                    lastPendingSeq: nextHigh,
                    pendingByTableId: mergedPending,
                  };
                }
                return lSeq || rSeq;
              })(),
            } : {}),
            tables: reconciledTables,
            deletedTableIds: mergedDeletedTableIds,
            deletedFloorIds: mergedDeletedFloorIds,
            deletedTicketIds: mergedDeletedIds,
            ...(mergedTickets ? { tickets: mergedTickets } : {}),
            ...(remoteState.invoices ? {
              invoices: (() => {
                const deletedRecSet = new Set<string>([
                  ...(Array.isArray((remoteState as any).deletedRecordIds) ? (remoteState as any).deletedRecordIds : []),
                  ...(Array.isArray((remoteState as any).rejectedDuplicateInvoiceIds) ? (remoteState as any).rejectedDuplicateInvoiceIds : []),
                ]);
                const getInvTs = (i: any) => Number(i?.timeSettled || i?.timePlaced || i?.updatedAt || 0);
                const isInvUnpaid = (i: any) => Boolean(i && (i.isUnpaidBill === true || i.status === 'unpaid'));
                const isInvPaidFinal = (i: any) => Boolean(i && !isInvUnpaid(i) && i.status !== 'voided' && i.status !== 'refunded');
                const localMap = new Map(state.invoices.filter((i) => i && i.id).map((i) => [i.id, i]));
                let hasLocallyNewerEdit = false;
                const remoteList = (remoteState.invoices || [])
                  .filter((i) => i && i.id && !deletedRecSet.has(i.id))
                  .map((rem) => {
                    const loc = localMap.get(rem.id);
                    if (!loc) return rem;
                    // Strict Paid-Invoice Monotonic Guard: a paid invoice NEVER reverts to unpaid via stale sync!
                    if (isInvPaidFinal(loc) && isInvUnpaid(rem)) return loc;
                    if (isInvPaidFinal(rem) && isInvUnpaid(loc)) return rem;
                    if (Number(loc.updatedAt || 0) > Number(rem.updatedAt || 0)) {
                      hasLocallyNewerEdit = true;
                      return loc;
                    }
                    return rem;
                  });
                const remoteMap = new Map(remoteList.map(i => [i.id, i]));
                const localUnsyncedMap = new Map<string, Invoice>();
                for (const i of state.invoices) {
                  if (i && i.id && !remoteMap.has(i.id) && !deletedRecSet.has(i.id)) {
                    localUnsyncedMap.set(i.id, i);
                  }
                }
                for (const outInv of outboxPendingInvoices) {
                  if (outInv && outInv.id && !remoteMap.has(outInv.id) && !deletedRecSet.has(outInv.id) && !localUnsyncedMap.has(outInv.id)) {
                    localUnsyncedMap.set(outInv.id, outInv);
                  }
                }
                const localUnsynced = Array.from(localUnsyncedMap.values());
                // Cloud Firestore sends the newest 350 invoices (slim window). Old local archived bills older
                // than remoteOldestTs are NOT unsynced new orders — never echo them back over live cloud state!
                const remoteOldestTs = remoteList.reduce((mn, i) => {
                  const ts = getInvTs(i);
                  return ts > 0 ? Math.min(mn, ts) : mn;
                }, Infinity);
                const isSlimWindow =
                  (Boolean((remoteState as any).isSlimInvoiceWindow) || remoteList.length >= 250) &&
                  Number.isFinite(remoteOldestTs);
                const genuinelyUnsynced = localUnsynced.filter((i) => !isSlimWindow || getInvTs(i) > remoteOldestTs);
                if (genuinelyUnsynced.length > 0 || hasLocallyNewerEdit) {
                  notifySyncFromServerThrottled();
                }
                return [...localUnsynced, ...remoteList].sort((a, b) => getInvTs(b) - getInvTs(a));
              })()
            } : {}),
            ...(remoteState.menuItems !== undefined ? {
              menuItems: (Array.isArray(remoteState.menuItems) ? remoteState.menuItems : [])
                .filter((m) => !isLegacyDummyDish(m))
                .map(normalizeMenuItemImage)
            } : {}),
            ...(remoteState.categories ? {
              categories: (() => {
                const activeItems = (remoteState.menuItems !== undefined
                  ? (Array.isArray(remoteState.menuItems) ? remoteState.menuItems : [])
                  : (state.menuItems || [])
                ).filter((m: any) => !isLegacyDummyDish(m));
                const usedCats = new Set(activeItems.map((m: any) => m?.category).filter(Boolean));
                return Array.from(new Set(['All', ...Array.from(usedCats)]));
              })()
            } : {}),
            ...(remoteState.regions ? {
              regions: Array.from(new Set([...(state.regions || SULTAN_DEFAULT_REGIONS), ...remoteState.regions]))
            } : {}),
            ...(remoteState.zones ? { zones: remoteState.zones } : {}),
            ...(Array.isArray(remoteState.floors) && remoteState.floors.length > 0
              ? {
                floors: (() => {
                  const byName = new Map<string, Floor>();
                  for (const rf of remoteState.floors) {
                    if (!rf || !rf.id || deletedFloorSet.has(rf.id) || isLegacyDummyFloor(rf)) continue;
                    const nmKey = String(rf.name || '').trim().toLowerCase();
                    if (!nmKey) continue;
                    byName.set(nmKey, rf);
                  }
                  return Array.from(byName.values()).sort((a, b) => (a.order || 99) - (b.order || 99));
                })(),
              }
              : {}),
            ...(remoteState.staff ? {
              staff: (() => {
                let localDelIds: string[] = [];
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { useOpsStore } = require('./opsStore');
                  localDelIds = Array.isArray(useOpsStore?.getState?.()?.deletedRecordIds)
                    ? useOpsStore.getState().deletedRecordIds
                    : [];
                } catch { }
                const deletedRecSet = new Set<string>([
                  ...localDelIds,
                  ...(Array.isArray((remoteState as any).deletedRecordIds) ? (remoteState as any).deletedRecordIds : []),
                ]);
                const isDeletedStaff = (sid?: string) => Boolean(sid && sid !== 'st-master' && deletedRecSet.has(sid));
                const cleanRemote = (Array.isArray(remoteState.staff) ? remoteState.staff : []).filter(
                  (s) => s && s.id && !isLegacyDummyStaff(s) && !isDeletedStaff(s.id)
                );
                const localMap = new Map<string, StaffMember>(
                  (state.staff || []).filter(s => s && s.id && !isLegacyDummyStaff(s) && !isDeletedStaff(s.id)).map(s => [s.id, s])
                );
                const sMap = new Map<string, StaffMember>();
                for (const initS of INITIAL_STAFF) {
                  if (!isDeletedStaff(initS.id)) {
                    sMap.set(initS.id, { ...initS });
                  }
                }
                let hasLocallyNewerOrUnsyncedStaff = false;
                for (const rem of cleanRemote) {
                  const base = sMap.get(rem.id);
                  const local = localMap.get(rem.id);
                  if (local && (local.updatedAt || 0) > (rem.updatedAt || 0)) {
                    sMap.set(rem.id, { ...(base || {}), ...rem, ...local });
                    hasLocallyNewerOrUnsyncedStaff = true;
                    continue;
                  }
                  const merged: StaffMember = {
                    ...(base || {}),
                    ...rem,
                  };
                  if (rem.id === 'st-emp-f25' && (!rem.username || rem.username === 'tanveer') && (local?.username === 'tanveerroof' || base?.username === 'tanveerroof')) {
                    merged.username = 'tanveerroof';
                  }
                  if (base?.hasSystemAccess && rem.hasSystemAccess !== false && !rem.pin) {
                    merged.hasSystemAccess = true;
                    merged.username = rem.username || base.username;
                    merged.pin = rem.pin || base.pin;
                  }
                  sMap.set(rem.id, merged);
                }
                // Permanent additive union: preserve any local non-deleted staff not yet present in remote snapshot
                // AND auto-push them up to the Master Server so they never stay trapped on one browser!
                for (const loc of localMap.values()) {
                  if (!sMap.has(loc.id)) {
                    sMap.set(loc.id, loc);
                    hasLocallyNewerOrUnsyncedStaff = true;
                  }
                }
                if (hasLocallyNewerOrUnsyncedStaff) {
                  notifySyncFromServerThrottled();
                }
                return Array.from(sMap.values());
              })()
            } : {}),
            ...(remoteState.attendance ? {
              attendance: (() => {
                let localDelIds: string[] = [];
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { useOpsStore } = require('./opsStore');
                  localDelIds = Array.isArray(useOpsStore?.getState?.()?.deletedRecordIds)
                    ? useOpsStore.getState().deletedRecordIds
                    : [];
                } catch { }
                const delSet = new Set<string>([
                  ...localDelIds,
                  ...(Array.isArray((remoteState as any).deletedRecordIds) ? (remoteState as any).deletedRecordIds : []),
                ]);
                return (Array.isArray(remoteState.attendance) ? remoteState.attendance : []).filter((a) => a && (!a.id || !delSet.has(a.id)));
              })()
            } : {}),
            ...(Array.isArray(remoteState.salaryPayments) ? {
              salaryPayments: (() => {
                let localDelIds: string[] = [];
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { useOpsStore } = require('./opsStore');
                  localDelIds = Array.isArray(useOpsStore?.getState?.()?.deletedRecordIds)
                    ? useOpsStore.getState().deletedRecordIds
                    : [];
                } catch { }
                const deletedRecSet = new Set<string>([
                  ...localDelIds,
                  ...(Array.isArray((remoteState as any).deletedRecordIds) ? (remoteState as any).deletedRecordIds : []),
                ]);
                const pMap = new Map<string, SalaryPayment>();
                for (const loc of (state.salaryPayments || [])) {
                  if (loc && loc.id && !deletedRecSet.has(loc.id)) pMap.set(loc.id, loc);
                }
                for (const rem of remoteState.salaryPayments) {
                  if (!rem || !rem.id || deletedRecSet.has(rem.id)) continue;
                  const prev = pMap.get(rem.id);
                  if (!prev || Number(rem.paidAt || 0) >= Number(prev.paidAt || 0)) {
                    pMap.set(rem.id, rem);
                  }
                }
                return Array.from(pMap.values()).sort((a, b) => (b.paidAt || 0) - (a.paidAt || 0));
              })(),
            } : {}),
            ...(Array.isArray((remoteState as any).staffLedgerEntries) ? {
              staffLedgerEntries: (() => {
                let localDelIds: string[] = [];
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { useOpsStore } = require('./opsStore');
                  localDelIds = Array.isArray(useOpsStore?.getState?.()?.deletedRecordIds)
                    ? useOpsStore.getState().deletedRecordIds
                    : [];
                } catch { }
                const deletedRecSet = new Set<string>([
                  ...localDelIds,
                  ...(Array.isArray((remoteState as any).deletedRecordIds) ? (remoteState as any).deletedRecordIds : []),
                ]);
                const lMap = new Map<string, StaffLedgerEntry>();
                for (const loc of (state.staffLedgerEntries || [])) {
                  if (loc && loc.id && !deletedRecSet.has(loc.id)) lMap.set(loc.id, loc);
                }
                for (const rem of (remoteState as any).staffLedgerEntries) {
                  if (!rem || !rem.id || deletedRecSet.has(rem.id)) continue;
                  const prev = lMap.get(rem.id);
                  if (!prev || Number(rem.updatedAt || rem.createdAt || 0) >= Number(prev.updatedAt || prev.createdAt || 0)) {
                    lMap.set(rem.id, rem);
                  }
                }
                return Array.from(lMap.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
              })(),
            } : {}),
            ...(remoteState.customers ? {
              customers: (() => {
                let localDelIds: string[] = [];
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { useOpsStore } = require('./opsStore');
                  localDelIds = Array.isArray(useOpsStore?.getState?.()?.deletedRecordIds)
                    ? useOpsStore.getState().deletedRecordIds
                    : [];
                } catch { }
                const delSet = new Set<string>([
                  ...localDelIds,
                  ...(Array.isArray((remoteState as any).deletedRecordIds) ? (remoteState as any).deletedRecordIds : []),
                ]);
                return (Array.isArray(remoteState.customers) ? remoteState.customers : []).filter((c) => c && (!c.id || !delSet.has(c.id)));
              })()
            } : {}),
            ...(Array.isArray(remoteState.referenceHeads) ? {
              referenceHeads: (() => {
                let localDelIds: string[] = [];
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { useOpsStore } = require('./opsStore');
                  localDelIds = Array.isArray(useOpsStore?.getState?.()?.deletedRecordIds)
                    ? useOpsStore.getState().deletedRecordIds
                    : [];
                } catch { }
                const deletedRecSet = new Set<string>([
                  ...localDelIds,
                  ...(Array.isArray((remoteState as any).deletedRecordIds) ? (remoteState as any).deletedRecordIds : []),
                ]);
                const hMap = new Map<string, ReferenceHead>();
                for (const loc of (state.referenceHeads || [])) {
                  if (loc && loc.id && !deletedRecSet.has(loc.id)) hMap.set(loc.id, loc);
                }
                for (const rem of remoteState.referenceHeads) {
                  if (!rem || !rem.id || deletedRecSet.has(rem.id)) continue;
                  const prev = hMap.get(rem.id);
                  if (!prev || Number(rem.updatedAt || rem.createdAt || 0) >= Number(prev.updatedAt || prev.createdAt || 0)) {
                    hMap.set(rem.id, rem);
                  }
                }
                return Array.from(hMap.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
              })()
            } : {}),
            ...(Array.isArray(remoteState.reservations) ? {
              reservations: (() => {
                const resMap = new Map<string, Reservation>();
                for (const localR of (state.reservations || [])) {
                  if (localR && localR.id) resMap.set(localR.id, localR);
                }
                for (const remR of remoteState.reservations) {
                  if (!remR || !remR.id) continue;
                  const prev = resMap.get(remR.id);
                  if (!prev || (remR.updatedAt || remR.createdAt || 0) >= (prev.updatedAt || prev.createdAt || 0)) {
                    resMap.set(remR.id, remR);
                  }
                }
                return Array.from(resMap.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
              })()
            } : {}),
            ...(Array.isArray(remoteState.onlineOrders) ? { onlineOrders: remoteState.onlineOrders } : {}),
            ...(Array.isArray(remoteState.pendingTakeaways) ? {
              pendingTakeaways: (() => {
                const isTerminal = (s?: string) => s === 'settled' || s === 'cancelled';
                const twMap = new Map<string, PendingTakeawayOrder>();
                for (const loc of (state.pendingTakeaways || [])) {
                  if (loc && loc.id) twMap.set(loc.id, loc);
                }
                for (const rem of remoteState.pendingTakeaways) {
                  if (!rem || !rem.id) continue;
                  const prev = twMap.get(rem.id);
                  if (!prev) {
                    twMap.set(rem.id, rem);
                    continue;
                  }
                  if (isTerminal(prev.status) && !isTerminal(rem.status)) continue;
                  if (isTerminal(rem.status) && !isTerminal(prev.status)) {
                    twMap.set(rem.id, {
                      ...prev,
                      ...rem,
                      ticketIds: Array.from(new Set([...(prev.ticketIds || []), ...(rem.ticketIds || [])])),
                    });
                    continue;
                  }
                  const remTs = Number(rem.updatedAt || rem.createdAt || 0);
                  const prevTs = Number(prev.updatedAt || prev.createdAt || 0);
                  const newer = remTs >= prevTs ? rem : prev;
                  const older = remTs >= prevTs ? prev : rem;
                  twMap.set(rem.id, {
                    ...older,
                    ...newer,
                    hasKotSent: Boolean(newer.hasKotSent || older.hasKotSent),
                    isBillPrinted: Boolean(newer.isBillPrinted || older.isBillPrinted),
                    pendingBillId: newer.pendingBillId || older.pendingBillId,
                    ticketIds: Array.from(new Set([...(older.ticketIds || []), ...(newer.ticketIds || [])])),
                  });
                }
                const all = Array.from(twMap.values());
                const active = all.filter((p) => !isTerminal(p.status)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
                const archived = all.filter((p) => isTerminal(p.status)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 80);
                return [...active, ...archived];
              })()
            } : {}),
            ...(remoteState.pendingFloorOrderAlert !== undefined ? { pendingFloorOrderAlert: remoteState.pendingFloorOrderAlert } : {}),
            ...(remoteState.lastBeverageOrderAlert !== undefined ? { lastBeverageOrderAlert: remoteState.lastBeverageOrderAlert } : {}),
            ...(remoteState.salesReturns ? { salesReturns: remoteState.salesReturns } : {}),
            ...(remoteState.feedbacks ? { feedbacks: remoteState.feedbacks } : {}),
            ...(Array.isArray(remoteState.activeStaffSessions) ? {
              activeStaffSessions: (() => {
                const incoming = remoteState.activeStaffSessions as StaffSession[];
                try {
                  // eslint-disable-next-line @typescript-eslint/no-require-imports
                  const { useAuthStore } = require('./authStore');
                  const currentUser = useAuthStore?.getState?.()?.user;
                  const mySid = currentUser?.sessionId;
                  if (mySid && !incoming.some((s) => s && s.sessionId === mySid)) {
                    const mergedRev = {
                      ...(state.revokedSessions || {}),
                      ...(remoteState.revokedSessions || {}),
                    };
                    const fla = remoteState.forceLogoutAll || state.forceLogoutAll;
                    const kickedByFla = Boolean(
                      fla &&
                      fla.timestamp &&
                      Date.now() - fla.timestamp < 24 * 60 * 60 * 1000 &&
                      fla.exceptSessionId !== mySid &&
                      (!currentUser.loginTime || currentUser.loginTime <= fla.timestamp)
                    );
                    if (!mergedRev[mySid] && !kickedByFla) {
                      const localMine = (state.activeStaffSessions || []).find((s) => s && s.sessionId === mySid);
                      if (localMine) {
                        return [...incoming, localMine];
                      }
                    }
                  }
                } catch {}
                return incoming;
              })(),
            } : {}),
            ...(remoteState.revokedSessions ? {
              revokedSessions: {
                ...(state.revokedSessions || {}),
                ...remoteState.revokedSessions,
              }
            } : {}),
            ...(remoteState.revokedDeviceIds ? {
              revokedDeviceIds: (() => {
                const merged = {
                  ...(state.revokedDeviceIds || {}),
                  ...remoteState.revokedDeviceIds,
                };
                const nowClean = Date.now();
                const clean: typeof merged = {};
                for (const k of Object.keys(merged)) {
                  const entry = merged[k];
                  if (entry && entry.sessionId && nowClean - (entry.timestamp || 0) < 60 * 60 * 1000) {
                    clean[k] = entry;
                  }
                }
                return clean;
              })()
            } : {}),
            ...(remoteState.forceLogoutAll && typeof remoteState.forceLogoutAll === 'object' ? {
              forceLogoutAll:
                !state.forceLogoutAll || (remoteState.forceLogoutAll.timestamp || 0) >= (state.forceLogoutAll.timestamp || 0)
                  ? remoteState.forceLogoutAll
                  : state.forceLogoutAll,
            } : {}),
            ...(remoteState.lastBillPaidAlert !== undefined ? {
              lastBillPaidAlert: (() => {
                const incoming = remoteState.lastBillPaidAlert;
                if (!incoming) return null;
                // Validate that table still exists and is currently billed / paid
                const matchingTable = reconciledTables.find(
                  t => t.id === incoming.tableId || t.name.trim().toLowerCase() === incoming.tableName.trim().toLowerCase()
                );
                if (!matchingTable || (matchingTable.status !== 'billed' && !matchingTable.isPaid)) {
                  return null;
                }
                // If alert is older than 30 minutes (with skew buffer), discard
                if (incoming.time && Math.abs(Date.now() - incoming.time) > 30 * 60 * 1000) {
                  return null;
                }
                return incoming;
              })()
            } : (
              state.lastBillPaidAlert ? {
                lastBillPaidAlert: (() => {
                  const local = state.lastBillPaidAlert;
                  const matchingTable = reconciledTables.find(
                    t => t.id === local.tableId || t.name.trim().toLowerCase() === local.tableName.trim().toLowerCase()
                  );
                  if (!matchingTable || (matchingTable.status !== 'billed' && !matchingTable.isPaid) || (local.time && Math.abs(Date.now() - local.time) > 30 * 60 * 1000)) {
                    return null;
                  }
                  return local;
                })()
              } : {}
            )),
            ...(remoteState.lastFoodReadyAlert !== undefined ? {
              lastFoodReadyAlert: (() => {
                const incoming = remoteState.lastFoodReadyAlert;
                if (!incoming) return null;
                const isNonTable = incoming.tableId === 'takeaway' || incoming.tableId === 'delivery';
                if (!isNonTable) {
                  const matchingTable = reconciledTables.find(
                    t => t.id === incoming.tableId || t.name.trim().toLowerCase() === incoming.tableName.trim().toLowerCase()
                  );
                  const hasActiveTicket = finalTickets.some(
                    tk => tk.tableId === incoming.tableId && tk.status !== 'served'
                  );
                  if ((!matchingTable || matchingTable.status === 'available') && !hasActiveTicket) {
                    return null;
                  }
                }
                if (incoming.time && Math.abs(Date.now() - incoming.time) > 30 * 60 * 1000) {
                  return null;
                }
                return incoming;
              })()
            } : (
              state.lastFoodReadyAlert ? {
                lastFoodReadyAlert: (() => {
                  const local = state.lastFoodReadyAlert;
                  const isNonTable = local.tableId === 'takeaway' || local.tableId === 'delivery';
                  if (!isNonTable) {
                    const matchingTable = reconciledTables.find(
                      t => t.id === local.tableId || t.name.trim().toLowerCase() === local.tableName.trim().toLowerCase()
                    );
                    const hasActiveTicket = finalTickets.some(
                      tk => tk.tableId === local.tableId && tk.status !== 'served'
                    );
                    if ((!matchingTable || matchingTable.status === 'available') && !hasActiveTicket) {
                      return null;
                    }
                  }
                  if (local.time && Math.abs(Date.now() - local.time) > 30 * 60 * 1000) {
                    return null;
                  }
                  return local;
                })()
              } : {}
            )),
            foodReadyAlerts: (() => {
              const combined = [
                ...(Array.isArray(remoteState.foodReadyAlerts) ? remoteState.foodReadyAlerts : []),
                ...(remoteState.lastFoodReadyAlert ? [remoteState.lastFoodReadyAlert] : []),
                ...(Array.isArray(state.foodReadyAlerts) ? state.foodReadyAlerts : []),
                ...(state.lastFoodReadyAlert ? [state.lastFoodReadyAlert] : []),
              ];
              const map = new Map<string, FoodReadyAlert>();
              const nowMs = Date.now();
              for (const a of combined) {
                if (!a || !a.id) continue;
                if (a.time && Math.abs(nowMs - a.time) > 30 * 60 * 1000) continue;
                if (!map.has(a.id)) map.set(a.id, a);
              }
              return Array.from(map.values())
                .sort((a, b) => (b.time || 0) - (a.time || 0))
                .slice(0, 25);
            })(),
            ...(Array.isArray(remoteState.tableMoveLogs) ? {
              tableMoveLogs: (() => {
                const mMap = new Map<string, TableMoveLog>();
                for (const l of (state.tableMoveLogs || [])) {
                  if (l && l.id) mMap.set(l.id, l);
                }
                for (const r of remoteState.tableMoveLogs) {
                  if (r && r.id) mMap.set(r.id, r);
                }
                return Array.from(mMap.values())
                  .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
                  .slice(0, 1500);
              })()
            } : {}),
            ...(Array.isArray(remoteState.cancelledOrderLogs) ? {
              cancelledOrderLogs: (() => {
                const allInvoices = remoteState.invoices || state.invoices || [];
                const isBogusSettlementCancel = (c: CancelledOrderLog | null | undefined) => {
                  if (!c || c.reason !== 'Table released without billing') return false;
                  const cTime = c.cancelledAt || 0;
                  return allInvoices.some(
                    (inv: any) =>
                      inv &&
                      (inv.tableId === c.tableId || inv.tableName === c.tableName) &&
                      Math.abs((inv.timeSettled || inv.timePlaced || 0) - cTime) <= 15000
                  );
                };
                const cMap = new Map<string, CancelledOrderLog>();
                for (const l of (state.cancelledOrderLogs || [])) {
                  if (l && l.id && !isBogusSettlementCancel(l)) cMap.set(l.id, l);
                }
                for (const r of remoteState.cancelledOrderLogs) {
                  if (r && r.id && !isBogusSettlementCancel(r)) cMap.set(r.id, r);
                }
                return Array.from(cMap.values())
                  .sort((a, b) => (b.cancelledAt || 0) - (a.cancelledAt || 0))
                  .slice(0, 1500);
              })()
            } : {}),
            ...(remoteState.lastTableMoveAlert !== undefined ? {
              lastTableMoveAlert: (() => {
                const inc = remoteState.lastTableMoveAlert;
                if (!inc) return null;
                if (inc.time && Math.abs(Date.now() - inc.time) > 20 * 60 * 1000) return null;
                const loc = state.lastTableMoveAlert;
                if (loc && (loc.time || 0) > (inc.time || 0)) return loc;
                return inc;
              })()
            } : {}),
            ...(remoteState.lastOrderCancelledAlert !== undefined ? {
              lastOrderCancelledAlert: (() => {
                const inc = remoteState.lastOrderCancelledAlert;
                if (!inc) return null;
                if (inc.time && Math.abs(Date.now() - inc.time) > 20 * 60 * 1000) return null;
                const allInvoices = remoteState.invoices || state.invoices || [];
                if (
                  inc.reason === 'Table released without billing' &&
                  allInvoices.some(
                    (inv: any) =>
                      inv &&
                      (inv.tableId === inc.tableId || inv.tableName === inc.tableName) &&
                      Math.abs((inv.timeSettled || inv.timePlaced || 0) - (inc.time || 0)) <= 15000
                  )
                ) {
                  return null;
                }
                const loc = state.lastOrderCancelledAlert;
                if (loc && (loc.time || 0) > (inc.time || 0)) return loc;
                return inc;
              })()
            } : {}),
          };
        });
      },
    }),
    {
      name: 'restaurant-storage',
      storage: appStorage,
      // Keep browser localStorage well below Chromium's 5 MB quota (prevents QuotaExceededError & UI stringify freezes at 120+ bills!)
      // Full 100% historical archive stays authoritative on Master Server & loads on-demand for Admin Reports/Invoices.
      partialize: (state) => {
        const allInvs = Array.isArray(state.invoices) ? state.invoices : [];
        let slimInvs = allInvs;
        if (allInvs.length > 400) {
          const recent = allInvs.slice(0, 400);
          const recentIds = new Set(recent.map((i) => i && i.id).filter(Boolean));
          const extraPinned = allInvs.filter(
            (i) =>
              i &&
              i.id &&
              !recentIds.has(i.id) &&
              (i.isUnpaidBill === true ||
                i.status === 'unpaid' ||
                (i.status !== 'voided' && i.status !== 'refunded' && (i as any).referencePaymentStatus === 'pending'))
          );
          slimInvs = extraPinned.length > 0 ? [...recent, ...extraPinned] : recent;
        }
        const allTix = Array.isArray(state.tickets) ? state.tickets : [];
        const activeTix = allTix.filter(
          (t) => t && !t.isSettled && t.tableId !== 'SETTLED-HISTORY' && t.tableId !== 'SETTLED-ORDER'
        );
        const settledTix = allTix
          .filter((t) => t && (t.isSettled || t.tableId === 'SETTLED-HISTORY' || t.tableId === 'SETTLED-ORDER'))
          .slice(0, 300);
        return {
          ...state,
          invoices: slimInvs,
          tickets: [...activeTix, ...settledTix],
          tableMoveLogs: Array.isArray(state.tableMoveLogs) ? state.tableMoveLogs.slice(0, 150) : [],
          cancelledOrderLogs: Array.isArray(state.cancelledOrderLogs) ? state.cancelledOrderLogs.slice(0, 150) : [],
        };
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          if (!Array.isArray(state.tableMoveLogs)) {
            state.tableMoveLogs = [];
          }
          if (!Array.isArray(state.cancelledOrderLogs)) {
            state.cancelledOrderLogs = [];
          } else {
            const allInvoices = state.invoices || [];
            state.cancelledOrderLogs = state.cancelledOrderLogs.filter((c) => {
              if (!c || c.reason !== 'Table released without billing') return true;
              return !allInvoices.some(
                (inv: any) =>
                  inv &&
                  (inv.tableId === c.tableId || inv.tableName === c.tableName) &&
                  Math.abs((inv.timeSettled || inv.timePlaced || 0) - (c.cancelledAt || 0)) <= 15000
              );
            });
          }
          if (
            state.lastOrderCancelledAlert &&
            state.lastOrderCancelledAlert.reason === 'Table released without billing' &&
            (state.invoices || []).some(
              (inv: any) =>
                inv &&
                (inv.tableId === state.lastOrderCancelledAlert?.tableId ||
                  inv.tableName === state.lastOrderCancelledAlert?.tableName) &&
                Math.abs((inv.timeSettled || inv.timePlaced || 0) - (state.lastOrderCancelledAlert?.time || 0)) <= 15000
            )
          ) {
            state.lastOrderCancelledAlert = null;
          }
          if (Array.isArray(state.tickets)) {
            state.tickets = state.tickets
              .filter((t) => !!t && typeof t === 'object' && !!t.id)
              .map((t) => ({
                ...t,
                items: Array.isArray(t.items) ? t.items : [],
              }));
          } else {
            state.tickets = [];
          }
          if (!Array.isArray(state.onlineOrders)) {
            state.onlineOrders = [];
          }
          // Sanitize onlineFeedbackUrl on boot so dead hosts or old netlify URLs auto-upgrade to official sultanrestaurant.com.pk
          const isValidOnlineUrl = (candidate: string): boolean => {
            const c = candidate.trim().toLowerCase();
            if (!c || (!c.startsWith('http://') && !c.startsWith('https://'))) return false;
            if (
              c.includes('sultan-resturant.web.app') ||
              c.includes('sultanresturant092.netlify.app') ||
              c.includes('sultanrestaurant092.netlify.app') ||
              c.includes('.lhr.life')
            ) {
              return false;
            }
            try {
              const host = (new URL(c).hostname || '').toLowerCase();
              return host.length > 0;
            } catch {
              return false;
            }
          };
          if (!isValidOnlineUrl(String(state.onlineFeedbackUrl || ''))) {
            state.onlineFeedbackUrl = 'https://sultanrestaurant.com.pk';
          }
          if (Platform.OS === 'web' && typeof window !== 'undefined') {
            try {
              const storedUrl = window.localStorage.getItem('sultan_feedback_online_url') || '';
              if (storedUrl && !isValidOnlineUrl(storedUrl)) {
                window.localStorage.removeItem('sultan_feedback_online_url');
              }
            } catch { }
          }
          state.tables = reconcileTablesWithTickets(state.tables, state.tickets, state.operationalDayStartAt || 0, state.invoices || []);
          if (!Array.isArray(state.floors) || state.floors.length === 0) {
            state.floors = INITIAL_FLOORS;
          } else {
            state.floors = state.floors.filter((f) => f && !isLegacyDummyFloor(f));
            if (state.floors.length === 0) state.floors = INITIAL_FLOORS;
          }
          state.zones = state.floors.map((f) => f.name).filter(Boolean);
          if (!Array.isArray(state.attendance)) {
            state.attendance = [];
          }
          if (!Array.isArray(state.salaryPayments)) {
            state.salaryPayments = [];
          }
          if (!Array.isArray(state.staffLedgerEntries)) {
            state.staffLedgerEntries = [];
          }
          if ((state.dummyPurgeVersion || 0) < 1) {
            state.customers = (state.customers || []).filter((c) => c && !LEGACY_DUMMY_CUSTOMER_IDS.has(c.id));
            state.feedbacks = (state.feedbacks || []).filter((f) => f && !LEGACY_DUMMY_FEEDBACK_IDS.has(f.id));
            state.reservations = (state.reservations || []).filter((r) => r && !LEGACY_DUMMY_RESERVATION_IDS.has(r.id));
            state.attendance = (state.attendance || []).filter((a) => a && !LEGACY_DUMMY_ATTENDANCE_IDS.has(a.id));
            state.salaryPayments = (state.salaryPayments || []).filter((p) => p && !LEGACY_DUMMY_SALARY_IDS.has(p.id));
            state.dummyPurgeVersion = 1;
          }
          if (!state.regions || !Array.isArray(state.regions) || state.regions.length === 0) {
            state.regions = INITIAL_REGIONS;
          }

          // Guarantee real Sultan Restaurant menu items on storage rehydration
          if (!Array.isArray(state.menuItems) || state.menuItems.length === 0) {
            state.menuItems = SULTAN_DEFAULT_MENU.map(normalizeMenuItemImage);
          } else {
            state.menuItems = state.menuItems
              .filter((m) => !isLegacyDummyDish(m))
              .map(normalizeMenuItemImage);
            if (state.menuItems.length === 0) {
              state.menuItems = SULTAN_DEFAULT_MENU.map(normalizeMenuItemImage);
            }
          }
          const activeDishCats = new Set((state.menuItems || []).map((m: any) => m?.category).filter(Boolean));
          state.categories = Array.from(new Set(['All', ...Array.from(activeDishCats)]));
          state.regions = Array.from(new Set([...(state.regions || SULTAN_DEFAULT_REGIONS), ...SULTAN_DEFAULT_REGIONS]));

          // Reconcile staff on storage rehydration: purge legacy dummy accounts and seed real restaurant staff
          const existingCleanStaff = (state.staff || []).filter(
            (s) => s && s.id && !isLegacyDummyStaff(s)
          );
          const staffMap = new Map<string, StaffMember>();
          for (const initS of INITIAL_STAFF) {
            staffMap.set(initS.id, { ...initS });
          }
          state.staffSeedVersion = 4;
          for (const existing of existingCleanStaff) {
            const base = staffMap.get(existing.id);
            const merged: StaffMember = {
              ...(base || {}),
              ...existing,
            };
            if (base?.hasSystemAccess && (!existing.pin || existing.hasSystemAccess === false)) {
              merged.hasSystemAccess = true;
              merged.username = existing.username || base.username;
              merged.pin = existing.pin || base.pin;
            }
            staffMap.set(existing.id, merged);
          }
          state.staff = Array.from(staffMap.values());

          // Normalize and assign true floor and seatingType to any table that has legacy or missing attributes
          state.tables = (state.tables || []).map(t => {
            const inferredFloor = getTableFloor(t);
            const inferredType = getTableSeatingType(t);
            const isLegacyZone = !t.floor || t.floor.toLowerCase().includes('main hall') || (t.zone && t.zone.toLowerCase().includes('main hall'));
            const normalizedName =
              typeof t.name === 'string' && /\bcouch\b/i.test(t.name)
                ? t.name.replace(/\bcouch\b/gi, 'Sofa')
                : t.name;
            return {
              ...t,
              name: normalizedName,
              floor: isLegacyZone ? inferredFloor : (t.floor || inferredFloor),
              zone: isLegacyZone ? inferredFloor : (t.zone || inferredFloor),
              seatingType: t.seatingType || inferredType,
              cabinNumber: (t.seatingType === 'majlis' || inferredType === 'majlis') ? (t.cabinNumber || normalizedName) : t.cabinNumber,
            };
          });
          if (Array.isArray(state.floors)) {
            state.floors = state.floors.map((fl) =>
              fl && typeof fl.description === 'string' && /\bcouches?\b/i.test(fl.description)
                ? { ...fl, description: fl.description.replace(/\bcouches\b/gi, 'Sofas').replace(/\bcouch\b/gi, 'Sofa') }
                : fl
            );
          }

          // Guarantee zones strictly match the configured floors, eliminating any ghost zones
          const validFloorNames = (state.floors || INITIAL_FLOORS).map((f) => f.name);
          state.zones = validFloorNames;

          // Stale Browser Cache Guard (24h): if a browser was left closed for days/weeks (e.g. 13 Dec cache opened on 26 Dec),
          // NEVER flash ancient occupied/billed tables, unsettled KOTs, or pending takeaways on startup before Master Server syncs!
          const STALE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
          const nowRehydrate = Date.now();
          if (Array.isArray(state.tables)) {
            state.tables = state.tables.map((t) => {
              if (!t || (t.status !== 'occupied' && t.status !== 'billed')) return t;
              const latestTblTs = Math.max(
                Number(t.ordersUpdatedAt || 0),
                Number(t.billedAt || 0),
                Number(t.occupiedSince || 0)
              );
              if (latestTblTs > 0 && nowRehydrate - latestTblTs > STALE_CACHE_MAX_AGE_MS) {
                return {
                  ...t,
                  status: 'available',
                  billTotal: 0,
                  orders: [],
                  isPaid: false,
                  server: undefined,
                  serverId: undefined,
                  lastInvoiceId: undefined,
                  occupiedSince: undefined,
                  billedAt: undefined,
                  tempBillPrintedTotal: undefined,
                  tempBillPrintedAt: undefined,
                  tempBillPrintedBy: undefined,
                  tempBillPrintCount: undefined,
                  extraCharge: undefined,
                  extraChargeReason: undefined,
                };
              }
              return t;
            });
          }
          if (Array.isArray(state.tickets)) {
            state.tickets = state.tickets.filter((tk) => {
              if (!tk || tk.isSettled) return true;
              const tkTs = Number(tk.timePlaced || 0);
              return !(tkTs > 0 && nowRehydrate - tkTs > STALE_CACHE_MAX_AGE_MS);
            });
          }
          if (Array.isArray(state.pendingTakeaways)) {
            state.pendingTakeaways = state.pendingTakeaways.filter((pt) => {
              if (!pt || pt.status === 'settled' || pt.status === 'cancelled') return true;
              const ptTs = Number(pt.updatedAt || pt.createdAt || 0);
              return !(ptTs > 0 && nowRehydrate - ptTs > STALE_CACHE_MAX_AGE_MS);
            });
          }

          // Purge stale or already-available bill paid alerts on rehydration
          if (state.lastBillPaidAlert) {
            const matchingTable = state.tables.find(
              (t) =>
                t.id === state.lastBillPaidAlert?.tableId ||
                t.name.trim().toLowerCase() === state.lastBillPaidAlert?.tableName.trim().toLowerCase()
            );
            if (
              !matchingTable ||
              matchingTable.status !== 'billed' ||
              (state.lastBillPaidAlert.time && Date.now() - state.lastBillPaidAlert.time > 30 * 60 * 1000)
            ) {
              state.lastBillPaidAlert = null;
            }
          }

          // Purge stale or already-available food ready alerts on rehydration
          if (state.lastFoodReadyAlert) {
            const matchingTable = state.tables.find(
              (t) =>
                t.id === state.lastFoodReadyAlert?.tableId ||
                t.name.trim().toLowerCase() === state.lastFoodReadyAlert?.tableName.trim().toLowerCase()
            );
            if (
              !matchingTable ||
              matchingTable.status === 'available' ||
              (state.lastFoodReadyAlert.time && Date.now() - state.lastFoodReadyAlert.time > 30 * 60 * 1000)
            ) {
              state.lastFoodReadyAlert = null;
            }
          }
        }
      },
    }
  )
);

