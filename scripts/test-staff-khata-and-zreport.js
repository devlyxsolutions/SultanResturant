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
  const stubRequire = () => ({});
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

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
