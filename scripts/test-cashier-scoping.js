/**
 * Automated verification for strict Cashier-level scoping of sales stats & drawer rows.
 * Loads src/utils/shiftReportHelpers.ts directly via TypeScript transpile (no live writes).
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
  const fn = new vm.Script(transpiled.outputText, { filename: fullPath });
  const localRequire = (spec) => {
    if (spec.startsWith('.')) {
      const base = path.resolve(path.dirname(fullPath), spec);
      if (fs.existsSync(base + '.ts')) return loadTsModule(path.relative(ROOT_DIR, base + '.ts'));
      if (fs.existsSync(base + '.tsx')) return loadTsModule(path.relative(ROOT_DIR, base + '.tsx'));
      if (fs.existsSync(base)) return loadTsModule(path.relative(ROOT_DIR, base));
      return {};
    }
    try {
      return require(spec);
    } catch {
      return {};
    }
  };
  fn.runInThisContext()(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

// Inject minimal CJS wrapper
function loadShiftHelpers() {
  const fullPath = path.join(ROOT_DIR, 'src/utils/shiftReportHelpers.ts');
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
  const compiledFn = vm.runInThisContext(wrapper, { filename: fullPath });
  const stubRequire = (spec) => {
    if (spec.includes('print') || spec.includes('pdf') || spec.includes('react-native') || spec.includes('expo')) {
      return {};
    }
    return {};
  };
  compiledFn(mod.exports, stubRequire, mod, fullPath, path.dirname(fullPath));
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

const helpers = loadShiftHelpers();
const {
  isDedicatedCashierStaff,
  buildCashierIdentityKeys,
  doesInvoiceBelongToCashier,
  doesCashierRowMatchIdentity,
  computeCashierWiseShiftReport,
} = helpers;

console.log('1. Testing role classification (Cashier vs Manager/Admin/Administration)...');
const roles = [
  { id: 'role-cashier', name: 'Cashier', baseRole: 'manager' },
  { id: 'role-manager', name: 'Manager', baseRole: 'manager' },
  { id: 'role-admin', name: 'Admin', baseRole: 'admin' },
  { id: 'role-custom-admin', name: 'Administration', baseRole: 'manager' },
];

const sharjeel = { id: 'st-emp-f16', name: 'Sharjeel', username: 'sharjeel', role: 'Cashier', status: 'Active' };
const tanveer = { id: 'st-emp-f25', name: 'Tanveer', username: 'tanveerroof', role: 'Cashier', status: 'Active' };
const manager = { id: 'st-emp-f01', name: 'Shakeel', username: 'shakeel', role: 'Manager', status: 'Active' };
const masterAdmin = { id: 'st-master', name: 'Master Admin', username: 'master', role: 'Admin', status: 'Active' };
const adminStaff = { id: 'st-emp-f05', name: 'Mubashir', username: 'mubashir', role: 'Administration', customRoleId: 'role-custom-admin', status: 'Active' };

assert(isDedicatedCashierStaff(sharjeel, { role: 'manager', customRoleId: 'role-cashier' }, roles) === true, 'Sharjeel detected as dedicated Cashier');
assert(isDedicatedCashierStaff(tanveer, { role: 'manager', customRoleId: 'role-cashier' }, roles) === true, 'Tanveer detected as dedicated Cashier');
assert(isDedicatedCashierStaff(manager, { role: 'manager', customRoleId: 'role-manager' }, roles) === false, 'Manager NOT treated as Cashier');
assert(isDedicatedCashierStaff(masterAdmin, { role: 'admin' }, roles) === false, 'Master Admin NOT treated as Cashier');
assert(isDedicatedCashierStaff(adminStaff, { role: 'manager', customRoleId: 'role-custom-admin' }, roles) === false, 'Administration NOT treated as Cashier');

console.log('2. Testing invoice & drawer scoping between Sharjeel and Tanveer...');
const sharjeelKeys = buildCashierIdentityKeys({ id: 'st-emp-f16', name: 'Sharjeel', username: 'sharjeel', staffId: 'st-emp-f16' }, sharjeel);
const tanveerKeys = buildCashierIdentityKeys({ id: 'st-emp-f25', name: 'Tanveer', username: 'tanveerroof', staffId: 'st-emp-f25' }, tanveer);

const shift = {
  id: 'SH-TEST-1',
  status: 'open',
  openedAt: 1000,
  cashierId: 'st-emp-f16',
  cashierName: 'Sharjeel',
  openingFloat: 20000,
  cashierDrawers: [
    { cashierId: 'st-emp-f16', cashierName: 'Sharjeel', username: 'sharjeel', openingFloat: 20000, status: 'open', openedAt: 1000 },
    { cashierId: 'st-emp-f25', cashierName: 'Tanveer', username: 'tanveerroof', openingFloat: 15000, status: 'open', openedAt: 1000 },
  ],
};

const sampleInvoices = [
  { id: 'INV-1', shiftId: 'SH-TEST-1', cashier: 'Sharjeel (Cashier)', server: 'Qasim (Order Taker)', total: 2500, payments: [{ type: 'cash', amount: 2500 }], timeSettled: 2000 },
  { id: 'INV-2', shiftId: 'SH-TEST-1', cashier: 'Tanveer (Cashier)', server: 'Ahsan (Order Taker)', total: 4200, payments: [{ type: 'card', amount: 4200 }], timeSettled: 3000 },
  { id: 'INV-3', shiftId: 'SH-TEST-1', cashier: 'Sharjeel (Cashier)', server: 'Bilal (Waiter)', total: 1300, payments: [{ type: 'online', amount: 1300 }], timeSettled: 4000 },
  { id: 'INV-4', shiftId: 'SH-TEST-1', cashier: 'Master Admin (Admin)', server: 'Master Admin', total: 9000, payments: [{ type: 'cash', amount: 9000 }], timeSettled: 5000 },
];

const sharjeelInvs = sampleInvoices.filter((inv) => doesInvoiceBelongToCashier(inv, sharjeelKeys, shift.cashierName));
const tanveerInvs = sampleInvoices.filter((inv) => doesInvoiceBelongToCashier(inv, tanveerKeys, shift.cashierName));

assert(sharjeelInvs.length === 2 && sharjeelInvs.reduce((s, i) => s + i.total, 0) === 3800, 'Sharjeel sees ONLY Sharjeel bills (Rs. 3,800, 2 bills)');
assert(tanveerInvs.length === 1 && tanveerInvs[0].total === 4200, 'Tanveer sees ONLY Tanveer bills (Rs. 4,200, 1 bill)');
assert(!sharjeelInvs.some((i) => i.id === 'INV-2' || i.id === 'INV-4'), 'Sharjeel never sees Tanveer or Master Admin bills');
assert(!tanveerInvs.some((i) => i.id === 'INV-1' || i.id === 'INV-4'), 'Tanveer never sees Sharjeel or Master Admin bills');

const rep = computeCashierWiseShiftReport(shift, sampleInvoices, [sharjeel, tanveer]);
const visibleForSharjeel = rep.rows.filter((r) => doesCashierRowMatchIdentity(r, sharjeelKeys));
const visibleForTanveer = rep.rows.filter((r) => doesCashierRowMatchIdentity(r, tanveerKeys));

assert(rep.rows.length === 3, 'Unscoped shift report has all 3 rows (Sharjeel, Tanveer, Master Admin)');
assert(visibleForSharjeel.length === 1 && visibleForSharjeel[0].totalSales === 3800 && visibleForSharjeel[0].openingFloat === 20000, 'Sharjeel dashboard drawer list shows ONLY Sharjeel row');
assert(visibleForTanveer.length === 1 && visibleForTanveer[0].totalSales === 4200 && visibleForTanveer[0].openingFloat === 15000, 'Tanveer dashboard drawer list shows ONLY Tanveer row');

const liveDataPath = 'C:\\SultanRestaurant\\server-data.json';
if (fs.existsSync(liveDataPath)) {
  console.log('3. Read-only check against latest multi-cashier shift in live server-data.json...');
  const live = JSON.parse(fs.readFileSync(liveDataPath, 'utf8'));
  const liveShifts = Array.isArray(live.shifts) ? live.shifts : [];
  const liveStaff = live.staff || [];
  const liveRoles = live.roles || [];
  const liveShiftWithSales = liveShifts.find((sh) => {
    if (!sh) return false;
    const invs = (live.invoices || []).filter((i) => i && i.shiftId === sh.id && i.status !== 'voided' && !i.isUnpaidBill);
    const repCheck = computeCashierWiseShiftReport(sh, invs, liveStaff);
    return invs.length > 0 && repCheck.rows.filter((r) => r.totalSales > 0).length >= 2;
  });
  if (liveShiftWithSales) {
    const liveInvs = (live.invoices || []).filter((i) => i && i.shiftId === liveShiftWithSales.id && i.status !== 'voided' && !i.isUnpaidBill);
    const sStaff = liveStaff.find((s) => s.username === 'sharjeel');
    const tStaff = liveStaff.find((s) => s.username === 'tanveerroof');
    const sKeys = buildCashierIdentityKeys({ id: sStaff?.id, staffId: sStaff?.id, name: sStaff?.name, username: sStaff?.username }, sStaff);
    const tKeys = buildCashierIdentityKeys({ id: tStaff?.id, staffId: tStaff?.id, name: tStaff?.name, username: tStaff?.username }, tStaff);
    const sRows = computeCashierWiseShiftReport(liveShiftWithSales, liveInvs, liveStaff).rows;
    const sOnly = sRows.filter((r) => doesCashierRowMatchIdentity(r, sKeys));
    const tOnly = sRows.filter((r) => doesCashierRowMatchIdentity(r, tKeys));
    const sInvTotal = liveInvs.filter((i) => doesInvoiceBelongToCashier(i, sKeys, liveShiftWithSales.cashierName)).reduce((sum, i) => sum + Number(i.total || 0), 0);
    const tInvTotal = liveInvs.filter((i) => doesInvoiceBelongToCashier(i, tKeys, liveShiftWithSales.cashierName)).reduce((sum, i) => sum + Number(i.total || 0), 0);
    const allTotal = liveInvs.reduce((sum, i) => sum + Number(i.total || 0), 0);

    assert(isDedicatedCashierStaff(sStaff, { role: 'manager', customRoleId: 'role-cashier' }, liveRoles) === true, `Live Sharjeel role-cashier detected (${liveShiftWithSales.id})`);
    assert(isDedicatedCashierStaff(tStaff, { role: 'manager', customRoleId: 'role-cashier' }, liveRoles) === true, `Live Tanveer role-cashier detected (${liveShiftWithSales.id})`);
    assert(sOnly.length === 1 && Math.round(sOnly[0].totalSales) === Math.round(sInvTotal), `Live Sharjeel drawer & invoice total match (${Math.round(sInvTotal)} vs global ${Math.round(allTotal)})`);
    assert(tOnly.length === 1 && Math.round(tOnly[0].totalSales) === Math.round(tInvTotal), `Live Tanveer drawer & invoice total match (${Math.round(tInvTotal)} vs global ${Math.round(allTotal)})`);
    assert(sInvTotal > 0 && tInvTotal > 0 && sInvTotal < allTotal && tInvTotal < allTotal, 'Neither cashier sees full restaurant shift total');
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
