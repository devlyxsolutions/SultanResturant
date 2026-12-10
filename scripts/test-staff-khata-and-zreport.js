/**
 * Automated verification for:
 *  - Phase 1: computeShiftSlipSummary (Total Sale, Card, Online, Discounts, Balance Cash)
 *  - Phase 2: evaluateBillFraudTriggers with hasStaffKhataPayment (no password, on-spot discount allowed)
 *  - Phase 3: computeEmployeeKhata & buildEmployeeKhataPrintHtml with staff_purchase debits + recoveries
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const ROOT_DIR = path.resolve(__dirname, '..');

function loadTsModule(relPath) {
  const fullPath = path.join(ROOT_DIR, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const wrapper = `(function(exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`;
  const fn = vm.runInThisContext(wrapper, { filename: fullPath });
  const stubRequire = (modPath) => {
    if (String(modPath).includes('floors')) {
      return { getTableFloor: (t) => t?.floor || t?.zone || 'Dine-In' };
    }
    return {};
  };
  fn(mod.exports, stubRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

let passed = 0;
let failed = 0;
function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS: ${label}`);
  } else {
    failed++;
    console.error(`  FAIL: ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const shiftHelpers = loadTsModule('src/utils/shiftReportHelpers.ts');
const khataHelpers = loadTsModule('src/utils/payrollLedgerHelpers.ts');
const billingGuards = loadTsModule('src/utils/billingGuards.ts');
const pendingHelpers = loadTsModule('src/utils/pendingBillsHelper.ts');

console.log('1. Verifying Z-Report Slip Summary (Total Sale, Card, Online, Discounts, Balance Cash)...');
const mockShift = {
  id: 'SH-TEST-115',
  status: 'open',
  openedAt: 1000,
  cashierId: 'st-emp-f16',
  cashierName: 'Sharjeel',
  openingFloat: 20000,
  cashPayouts: 1500,
  cashierDrawers: [
    { cashierId: 'st-emp-f16', cashierName: 'Sharjeel', openingFloat: 20000, status: 'open', openedAt: 1000 },
    { cashierId: 'st-emp-f25', cashierName: 'Tanveer', openingFloat: 10000, status: 'open', openedAt: 1000 },
  ],
};

const mockInvoices = [
  { id: 'INV-1', shiftId: 'SH-TEST-115', total: 5000, discount: 200, payments: [{ type: 'cash', amount: 5000 }], timeSettled: 2000 },
  { id: 'INV-2', shiftId: 'SH-TEST-115', total: 3200, discount: 150, payments: [{ type: 'card', amount: 3200 }], timeSettled: 3000 },
  { id: 'INV-3', shiftId: 'SH-TEST-115', total: 4800, discount: 0, payments: [{ type: 'online', amount: 4800 }], timeSettled: 4000 },
  { id: 'INV-4', shiftId: 'SH-TEST-115', total: 900, discount: 100, staffAccountId: 'st-emp-f22', staffAccountName: 'Qasim', payments: [{ type: 'staff_khata', amount: 900 }], timeSettled: 5000 },
  { id: 'INV-VOID', shiftId: 'SH-TEST-115', status: 'voided', total: 9999, discount: 500, payments: [{ type: 'cash', amount: 9999 }], timeSettled: 6000 },
];

const slip = shiftHelpers.computeShiftSlipSummary(mockShift, mockInvoices);
assert(slip.totalSale === 13900, `Total Sale = Rs. 13,900 (got ${slip.totalSale})`);
assert(slip.cashSales === 5000, `Cash Sales excludes Staff Khata & Voided = Rs. 5,000 (got ${slip.cashSales})`);
assert(slip.cardSales === 3200, `Total Card = Rs. 3,200 (got ${slip.cardSales})`);
assert(slip.onlineSales === 4800, `Total Online = Rs. 4,800 (got ${slip.onlineSales})`);
assert(slip.referenceSales === 900, `Staff Khata tracked separately = Rs. 900 (got ${slip.referenceSales})`);
assert(slip.totalDiscounts === 450, `Total Discounts = Rs. 450 (got ${slip.totalDiscounts})`);
assert(slip.openingFloat === 30000, `Total Opening Float = Rs. 30,000 (got ${slip.openingFloat})`);
assert(slip.balanceCash === 33500, `Balance Cash (30000 + 5000 - 1500) = Rs. 33,500 (got ${slip.balanceCash})`);

console.log('2. Verifying Staff Khata checkout guard (No Password + Spot Discount allowed)...');
const khataCheck = billingGuards.evaluateBillFraudTriggers({
  subTotal: 1500,
  total: 1000,
  discountVal: 500,
  roundOffAmount: 0,
  hasReferencePayment: false,
  hasStaffKhataPayment: true,
  settings: { fraudGuardEnabled: true, maxDiscountWithoutAuthAmount: 200, maxDiscountWithoutAuthPercent: 5, requireAuthOnReferenceCheckout: true },
});
assert(khataCheck.requiresAuth === false, 'Staff Khata with Rs. 500 (33%) on-spot discount requires NO password');
assert(khataCheck.flags.includes('STAFF_KHATA_BILL'), 'Staff Khata tagged with audit flag STAFF_KHATA_BILL');

const normalCheck = billingGuards.evaluateBillFraudTriggers({
  subTotal: 1500,
  total: 1000,
  discountVal: 500,
  roundOffAmount: 0,
  hasReferencePayment: false,
  hasStaffKhataPayment: false,
  settings: { fraudGuardEnabled: true, maxDiscountWithoutAuthAmount: 200, maxDiscountWithoutAuthPercent: 5 },
});
assert(normalCheck.requiresAuth === true, 'Regular Cash/Card heavy discount still protected by fraud guard');

console.log('3. Verifying Employee Khata running ledger with POS Purchases + Advances + Recoveries...');
const ledgerEntries = [
  { id: '1', staffId: 'st-emp-f22', staffName: 'Qasim', entryType: 'advance', amount: 3000, paymentMethod: 'cash', entryDate: '2026-12-05', entryTime: '14:00', month: '2026-12', createdAt: 1000 },
  { id: '2', staffId: 'st-emp-f22', staffName: 'Qasim', entryType: 'staff_purchase', amount: 900, paymentMethod: 'cash', entryDate: '2026-12-08', entryTime: '13:30', month: '2026-12', voucherNumber: 'INV-20261208-12', linkedInvoiceId: 'INV-20261208-12', itemsSummary: '1x Biryani, 1x Chai', createdAt: 2000 },
  { id: '3', staffId: 'st-emp-f22', staffName: 'Qasim', entryType: 'advance_repayment', amount: 1500, paymentMethod: 'cash', entryDate: '2026-12-08', entryTime: '15:00', month: '2026-12', note: 'Cash returned', createdAt: 3000 },
];
const khata = khataHelpers.computeEmployeeKhata('st-emp-f22', ledgerEntries, '2026-12', 'Qasim');
assert(khata.totalPurchasesAllTime === 900, `Total POS Purchases = Rs. 900 (got ${khata.totalPurchasesAllTime})`);
assert(khata.totalAdvancesAllTime === 3000, `Total Advances = Rs. 3,000 (got ${khata.totalAdvancesAllTime})`);
assert(khata.totalRecoveredAllTime === 1500, `Total Recovered = Rs. 1,500 (got ${khata.totalRecoveredAllTime})`);
assert(khata.outstandingAdvanceBalance === 2400, `Net Balance Due (3000 + 900 - 1500) = Rs. 2,400 (got ${khata.outstandingAdvanceBalance})`);
const html = khataHelpers.buildEmployeeKhataPrintHtml({
  member: { id: 'st-emp-f22', name: 'Qasim', role: 'Waiter', status: 'Active' },
  summary: khata,
  monthLabel: '2026-12',
});
assert(html.includes('POS Purchases (Khata)') && html.includes('1x Biryani, 1x Chai'), 'Printable Khata HTML contains POS Purchases & itemsSummary');

console.log('4. Verifying monthlySalary: 0 Owner Khata profile prints Rs. 0 (not Rs. 30,000)...');
const ownerKhataHtml = khataHelpers.buildEmployeeKhataPrintHtml({
  member: { id: 'st_khata_muzamil', name: 'MUZAMIL SB', role: 'Owner', designation: 'Owner (Management)', monthlySalary: 0, hasSystemAccess: false, status: 'Active' },
  summary: khataHelpers.computeEmployeeKhata('st_khata_muzamil', [], '2026-12', 'MUZAMIL SB'),
  monthLabel: '2026-12',
});
assert(ownerKhataHtml.includes('Base Salary: Rs. 0'), 'Owner Khata with monthlySalary: 0 renders Base Salary: Rs. 0 instead of Rs. 30,000');

console.log('5. Verifying Staff Khata pending invoices allow Shift Close & track remaining balance in Staff Ledger...');
const mixedPendingInvoices = [
  {
    id: 'INV-STAFF-PEND-1',
    dailyInvoiceNumber: 'INV-88',
    orderType: 'dine-in',
    tableName: 'F-03',
    total: 1450,
    isUnpaidBill: true,
    status: 'unpaid',
    staffAccountId: 'st-emp-f22',
    staffAccountName: 'Qasim',
    payments: [{ type: 'staff_khata', amount: 1450 }],
    items: [{ id: 'm1', name: 'Chicken Biryani', price: 1450, qty: 1 }],
    timePlaced: 10000,
    timeSettled: 10000,
  },
  {
    id: 'INV-GUEST-PEND-1',
    dailyInvoiceNumber: 'INV-89',
    orderType: 'dine-in',
    tableName: 'R-05',
    total: 3200,
    isUnpaidBill: true,
    status: 'unpaid',
    payments: [],
    items: [{ id: 'm2', name: 'Mutton Karahi', price: 3200, qty: 1 }],
    timePlaced: 11000,
    timeSettled: 11000,
  },
];
const collectedAll = pendingHelpers.collectPendingBills({
  tables: [{ id: 't-r5', name: 'R-05', status: 'available' }],
  invoices: mixedPendingInvoices,
});
const staffOnlyPending = pendingHelpers.filterStaffKhataPendingBills(collectedAll);
const blockingPending = pendingHelpers.filterShiftBlockingPendingBills(collectedAll);
assert(collectedAll.length === 2, `Total pending items collected = 2 (got ${collectedAll.length})`);
assert(staffOnlyPending.length === 1 && staffOnlyPending[0].invoiceId === 'INV-STAFF-PEND-1', 'Staff Khata unpaid bill tagged as non-blocking Staff Khata pending');
assert(blockingPending.length === 1 && blockingPending[0].invoiceId === 'INV-GUEST-PEND-1', 'Guest unpaid bill STILL blocks Shift Close while Staff Khata bill does not');

const onlyStaffCollected = pendingHelpers.collectPendingBills({
  tables: [],
  invoices: [mixedPendingInvoices[0]],
});
assert(pendingHelpers.filterShiftBlockingPendingBills(onlyStaffCollected).length === 0, 'Shift Close unblocked when ONLY Staff Khata bills are pending');

const khataWithPending = khataHelpers.computeEmployeeKhata(
  'st-emp-f22',
  ledgerEntries,
  '2026-12',
  'Qasim',
  mixedPendingInvoices
);
assert(khataWithPending.totalPurchasesAllTime === 2350, `POS Purchases include unlinked pending Staff Bill (900 + 1450 = 2350, got ${khataWithPending.totalPurchasesAllTime})`);
assert(khataWithPending.outstandingAdvanceBalance === 3850, `Remaining balance due reflects pending Staff Bill (2400 + 1450 = 3850, got ${khataWithPending.outstandingAdvanceBalance})`);

const khataNoDouble = khataHelpers.computeEmployeeKhata(
  'st-emp-f22',
  [
    ...ledgerEntries,
    { id: '4', staffId: 'st-emp-f22', staffName: 'Qasim', entryType: 'staff_purchase', amount: 1450, paymentMethod: 'cash', entryDate: '2026-12-09', month: '2026-12', voucherNumber: 'INV-88', linkedInvoiceId: 'INV-STAFF-PEND-1', createdAt: 10500 },
  ],
  '2026-12',
  'Qasim',
  mixedPendingInvoices
);
assert(khataNoDouble.outstandingAdvanceBalance === 3850, `Already-linked Staff Khata pending invoice is NEVER double-counted (expected 3850, got ${khataNoDouble.outstandingAdvanceBalance})`);

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
