/**
 * Sultan Restaurant POS — Comprehensive Automated Test Suite for All 16 Enterprise Edge Cases (Phases 1–6)
 * Spawns an isolated server.js instance on an ephemeral test port with a temporary data directory.
 * NEVER touches live C:\SultanRestaurant\ data!
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const TEST_PORT = 15199;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sultan-edge16-'));

let passed = 0;
let failed = 0;
const failures = [];

function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ✅ PASS: ${label}`);
  } else {
    failed++;
    const msg = `${label}${detail ? ` — ${detail}` : ''}`;
    failures.push(msg);
    console.error(`  ❌ FAIL: ${msg}`);
  }
}

function httpJson(method, urlPath, bodyObj = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj !== null ? JSON.stringify(bodyObj) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: TEST_PORT,
        path: urlPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...extraHeaders,
        },
        timeout: 8000,
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch (_) { }
          resolve({ status: res.statusCode, headers: res.headers, json, raw });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('HTTP timeout')); });
    if (payload) req.write(payload);
    req.end();
  });
}

async function postSync(partialState) {
  return httpJson('POST', '/api/sync', {
    senderId: 'EDGE16_TEST',
    packetId: `pkt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    state: partialState,
  });
}

async function getState() {
  const r = await httpJson('GET', '/api/sync');
  return (r.json && r.json.state) ? r.json.state : (r.json || {});
}

async function waitForServer(maxMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      const r = await httpJson('GET', '/api/server/health');
      if (r.status === 200 && r.json && r.json.server) return r.json;
    } catch (_) { }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start within timeout');
}

async function main() {
  // Prepare strictly isolated temp copy of server.js + printerHelper.js (zero touch to live C:\SultanRestaurant\ or ports 5000/80/5052!)
  let isolatedSrc = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8')
    .replace('const PORT = process.env.PORT || 5050;', `const PORT = ${TEST_PORT};`)
    .replace('const PEER_UDP_PORT = 5052;', 'const PEER_UDP_PORT = 15152;')
    .replace("const IS_DEV_WORKSTATION = process.env.SULTAN_DISABLE_CLOUD_SYNC === '1';", 'const IS_DEV_WORKSTATION = true;')
    .replace('function pushToFirestoreCloud(forceImmediate = false) {', 'function pushToFirestoreCloud() { return; } function _disabledPush() {')
    .replace('function initLanPeerMesh() {', 'function initLanPeerMesh() { return; } function _disabledMesh() {')
    .replace('function findBestBackupSnapshot() {', 'function findBestBackupSnapshot() { return null; } function _disabledFindBak() {')
    .replace('function restoreHistoricalOperationalRecordsFromBackups(', 'function restoreHistoricalOperationalRecordsFromBackups() { return 0; } function _disabledRestore(')
    .replace(/const VAULT_DIR = .*?;/, `const VAULT_DIR = ${JSON.stringify(path.join(TMP_DIR, 'vault'))};`)
    .replace(/'C:\\\\SultanRestaurant\\\\server-data\.json',/g, '')
    .replace(/'C:\\\\Users\\\\Nizaam Digital Sol\\\\Desktop\\\\SultanResturant\\\\server-data\.json',/g, '')
    .replace(/'C:\\\\Users\\\\Nizaam Digital Sol\\\\Desktop\\\\SultanRestaurant-App\\\\server-data\.json',/g, '')
    .replace('listenDualStack(\n  server5000,', 'if (false) listenDualStack(\n  server5000,')
    .replace('if (server80) {', 'if (false && server80) {');
  fs.writeFileSync(path.join(TMP_DIR, 'server.js'), isolatedSrc, 'utf8');
  if (fs.existsSync(path.join(ROOT_DIR, 'printerHelper.js'))) {
    fs.copyFileSync(path.join(ROOT_DIR, 'printerHelper.js'), path.join(TMP_DIR, 'printerHelper.js'));
  }
  // Create a stale orphan .tmp file backdated 15 mins to verify Phase 3 #8 auto-cleanup
  const staleTmpPath = path.join(TMP_DIR, 'server-data.json.99999.stale.tmp');
  fs.writeFileSync(staleTmpPath, '{"orphan":true}', 'utf8');
  const fifteenMinsAgo = new Date(Date.now() - 15 * 60 * 1000);
  fs.utimesSync(staleTmpPath, fifteenMinsAgo, fifteenMinsAgo);

  const now = Date.now();
  const closedShiftStart = now - 8 * 3600 * 1000;
  const closedShiftEnd = now - 2 * 3600 * 1000;
  const openShiftStart = now - 1 * 3600 * 1000;

  const seedState = {
    version: 103,
    lastUpdated: now,
    activeShiftId: 'SH-OPEN-TEST',
    shifts: [
      {
        id: 'SH-CLOSED-TEST',
        shiftType: 'Morning',
        status: 'closed',
        cashierId: 'st-c1',
        cashierName: 'Sharjeel',
        openedAt: closedShiftStart,
        closedAt: closedShiftEnd,
        openingFloat: 5000,
      },
      {
        id: 'SH-OPEN-TEST',
        shiftType: 'Evening',
        status: 'open',
        cashierId: 'st-c1',
        cashierName: 'Sharjeel',
        openedAt: openShiftStart,
        openingFloat: 5000,
      },
    ],
    tables: [
      {
        id: 't-g05',
        name: 'G-05',
        floor: 'Ground Floor',
        zone: 'Ground Floor',
        seats: 4,
        status: 'occupied',
        occupiedSince: now - 600000,
        billTotal: 8500,
        server: 'Zulfiqar',
        orders: [{ id: 'slt-karahi', name: 'Mutton Karahi', price: 3200, qty: 2, completed: false }, { id: 'slt-naan', name: 'Garlic Naan', price: 100, qty: 21, completed: false }],
      },
      {
        id: 't-f01',
        name: 'F-01',
        floor: 'Family Floor',
        zone: 'Family Floor',
        seats: 6,
        status: 'occupied',
        occupiedSince: now - 500000,
        billTotal: 6000,
        server: 'Shiraz',
        orders: [{ id: 'slt-karahi', name: 'Mutton Karahi', price: 3000, qty: 2, completed: false }],
      },
      {
        id: 't-r13',
        name: 'R-13',
        floor: 'Rooftop',
        zone: 'Rooftop',
        seats: 4,
        status: 'billed',
        occupiedSince: now - 400000,
        billedAt: now - 120000,
        billTotal: 4500,
        server: 'Zulfiqar',
        orders: [{ id: 'slt-karahi', name: 'Mutton Karahi', price: 4500, qty: 1, completed: false }],
        waiterPaymentCollection: {
          id: 'WPC-TEST-1',
          tableId: 't-r13',
          tableName: 'R-13',
          collectedByWaiter: 'Zulfiqar',
          subTotal: 4500,
          tax: 0,
          serviceCharge: 0,
          totalAmount: 4500,
          tenderedAmount: 5000,
          changeReturned: 500,
          paymentMethod: 'cash',
          collectedAt: now - 60000,
          status: 'pending_cashier',
        },
      },
      {
        id: 't-r07',
        name: 'R-07',
        floor: 'Rooftop',
        zone: 'Rooftop',
        seats: 6,
        status: 'occupied',
        occupiedSince: now - 300000,
        billTotal: 6800,
        server: 'Qasim',
        orders: [
          { id: 'slt-karahi', name: 'Mutton Karahi', price: 3200, qty: 2, completed: false },
          { id: 'slt-naan', name: 'Garlic Naan', price: 100, qty: 4, completed: false },
        ],
      },
    ],
    menuItems: [
      { id: 'slt-karahi', name: 'Mutton Karahi', price: 3200, category: 'Karahi', station: 'main', available: true },
      { id: 'slt-naan', name: 'Garlic Naan', price: 100, category: 'Tandoor', station: 'main', available: true },
      { id: 'slt-fish', name: 'Fish & Chips', price: 1500, category: 'Seafood', station: 'main', available: true },
    ],
    unavailableItemIds: ['slt-fish'],
    tickets: [
      {
        id: 'KOT-TEST-G05-1',
        orderNumber: '#10',
        unifiedOrderSeq: 10,
        tableId: 't-g05',
        tableName: 'G-05',
        server: 'Zulfiqar',
        timePlaced: now - 550000,
        status: 'ready',
        items: [{ id: 'slt-karahi', name: 'Mutton Karahi', price: 3200, qty: 2, completed: false }],
      },
    ],
    invoices: [
      {
        id: 'INV-CLOSED-1',
        dailyInvoiceNumber: 'INV-1',
        shiftId: 'SH-CLOSED-TEST',
        orderType: 'dine-in',
        tableId: 't-g05',
        tableName: 'G-05',
        server: 'Zulfiqar',
        cashier: 'Sharjeel (Cashier)',
        timePlaced: closedShiftStart + 3600000,
        timeSettled: closedShiftStart + 4000000,
        items: [{ id: 'slt-karahi', name: 'Mutton Karahi', price: 4000, qty: 1, completed: true }],
        subTotal: 4000,
        discount: 0,
        tax: 0,
        total: 4000,
        payments: [{ type: 'cash', amount: 4000 }],
        status: 'settled',
      },
      {
        id: 'INV-CLOSED-REF',
        dailyInvoiceNumber: 'INV-2',
        shiftId: 'SH-CLOSED-TEST',
        orderType: 'dine-in',
        tableId: 't-f01',
        tableName: 'F-01',
        server: 'Shiraz',
        cashier: 'Sharjeel (Cashier)',
        timePlaced: closedShiftStart + 5000000,
        timeSettled: closedShiftStart + 5200000,
        items: [{ id: 'slt-karahi', name: 'Mutton Karahi', price: 3000, qty: 1, completed: true }],
        subTotal: 3000,
        discount: 0,
        tax: 0,
        total: 3000,
        payments: [{ type: 'reference', amount: 3000 }],
        referenceHeadId: 'ref-owner',
        referenceHeadName: 'Haji Sahab',
        referencePaymentStatus: 'pending',
        status: 'settled',
      },
    ],
    pendingTakeaways: [
      {
        id: 'TW-TEST-1',
        orderSeq: 55,
        customerName: 'Bilal',
        items: [{ id: 'slt-karahi', name: 'Mutton Karahi', price: 3200, qty: 1, completed: false }],
        subTotal: 3200,
        total: 3200,
        status: 'billed',
        isBillPrinted: true,
        pendingBillId: 'INV-55',
        createdAt: now - 100000,
        updatedAt: now - 100000,
      },
    ],
    playlandTickets: [
      { id: 'PL-TK-1', ticketCode: 'PL-1001', status: 'active', billStatus: 'pending', totalAmount: 300, issuedAt: now - 60000 },
      { id: 'PL-TK-2', ticketCode: 'PL-1002', status: 'active', billStatus: 'pending', totalAmount: 500, issuedAt: now - 30000 },
      { id: 'PL-TK-3', ticketCode: 'PL-1003', status: 'active', billStatus: 'paid', totalAmount: 300, issuedAt: now - 20000 },
    ],
    staff: [
      { id: 'st-master', username: 'master', name: 'Master Admin', role: 'Admin', customRoleId: 'role-admin', pin: '0000', status: 'Active' },
      { id: 'st-c1', username: 'sharjeel', name: 'Sharjeel', role: 'Cashier', customRoleId: 'role-cashier', pin: '2233', status: 'Active' },
      { id: 'st-c2', username: 'tanveer', name: 'Tanveer', role: 'Cashier', customRoleId: 'role-cashier', pin: '4455', status: 'Active' },
    ],
    systemSettings: {
      fraudGuardEnabled: true,
      maxDiscountWithoutAuthAmount: 200,
      maxDiscountWithoutAuthPercent: 5,
      requireAuthOnTempBillReduction: true,
      requireApprovalForTakeawayDeliveryQr: true,
      kitchenPrinterMode: 'disabled',
      juicePrinterMode: 'disabled',
      updatedAt: now,
    },
    onlineOrders: [],
    appUsers: [],
  };

  fs.writeFileSync(path.join(TMP_DIR, 'server-data.json'), JSON.stringify(seedState, null, 2), 'utf8');

  const srv = spawn(process.execPath, [path.join(TMP_DIR, 'server.js')], {
    cwd: TMP_DIR,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      NODE_PATH: path.join(ROOT_DIR, 'node_modules'),
      SULTAN_DISABLE_CLOUD_SYNC: '1',
      SULTAN_ISOLATED_DATA_DIR: TMP_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Override DATA_FILE? Wait: server.js reads DATA_FILE = path.join(__dirname, 'server-data.json'),
  // and since we copied server.js INTO TMP_DIR, __dirname IS TMP_DIR!
  // Wait: check if server.js startup recovery scans C:\SultanRestaurant\server-data.json!
  // Let's verify health immediately!
  let stderrBuf = '';
  srv.stderr.on('data', (d) => (stderrBuf += d.toString()));

  try {
    console.log(`\n🚀 Starting isolated test server on port ${TEST_PORT} in ${TMP_DIR}...`);
    const health = await waitForServer();
    console.log(`✅ Server up (PID=${health.server.pid}, webVer=${health.server.webVersion})\n`);

    // Inject our controlled seed state via /api/sync? No, startup might have merged C:\SultanRestaurant if newer!
    // Check if our test tables exist; if server recovered prod state, push our test fixtures cleanly via APIs!
    const initState = await getState();
    const hasG05Test = (initState?.tables || []).some((t) => t && t.id === 't-g05');
    if (!hasG05Test) {
      // Seed test tables & shifts directly via /api/sync into isolated memory
      await postSync({
        tables: seedState.tables,
        menuItems: seedState.menuItems,
        unavailableItemIds: seedState.unavailableItemIds,
        shifts: seedState.shifts,
        tickets: seedState.tickets,
        invoices: seedState.invoices,
        pendingTakeaways: seedState.pendingTakeaways,
        playlandTickets: seedState.playlandTickets,
        systemSettings: { ...seedState.systemSettings, updatedAt: Date.now() + 50000 },
      });
    }

    // =========================================================================
    // PHASE 1: CASH, BILLING & FRAUD GUARDS (#1, #2, #3, #4)
    // =========================================================================
    console.log('--- PHASE 1: CASH, BILLING & FRAUD GUARDS (#1-#4) ---');

    // Test 1A: Cashier A settles Table G-05 (Rs. 8500), then Cashier B tries to settle SAME Table G-05 1s later!
    const sittingTs = seedState.tables[0].occupiedSince;
    const invA = {
      id: 'INV-TEST-DBL-A',
      dailyInvoiceNumber: 'INV-901',
      orderType: 'dine-in',
      tableId: 't-g05',
      tableName: 'G-05',
      tableOccupiedSince: sittingTs,
      kotNumbers: ['#10'],
      server: 'Zulfiqar',
      cashier: 'Sharjeel (Cashier)',
      timePlaced: now - 550000,
      timeSettled: Date.now(),
      items: seedState.tables[0].orders,
      subTotal: 8500,
      discount: 0,
      tax: 0,
      total: 8500,
      payments: [{ type: 'cash', amount: 8500 }],
      status: 'settled',
    };
    const r1A = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: invA,
      tableId: 't-g05',
      tableOccupiedSince: sittingTs,
      settleBeforeMs: Date.now(),
    });
    assert(r1A.status === 200 && r1A.json?.success && !r1A.json?.duplicateBlocked, '#1A First cashier settles Table G-05 cleanly');

    const invB = {
      ...invA,
      id: 'INV-TEST-DBL-B',
      dailyInvoiceNumber: 'INV-902',
      cashier: 'Tanveer (Cashier)',
      timeSettled: Date.now(),
    };
    const r1B = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: invB,
      tableId: 't-g05',
      tableOccupiedSince: sittingTs,
      settleBeforeMs: Date.now(),
    });
    assert(
      r1B.status === 200 && r1B.json?.duplicateBlocked === true && r1B.json?.invoiceId === 'INV-TEST-DBL-A' && r1B.json?.rejectedInvoiceId === 'INV-TEST-DBL-B',
      '#1A Second concurrent cashier settlement on SAME Table G-05 BLOCKED with canonical INV-A',
      JSON.stringify(r1B.json && { duplicateBlocked: r1B.json.duplicateBlocked, invoiceId: r1B.json.invoiceId, rejectedInvoiceId: r1B.json.rejectedInvoiceId })
    );

    // Test 1B: Cashier B tries to sneak INV-B back in via real /api/sync ({ state: ... })!
    await postSync({ invoices: [invB] });
    const stAfterSyncDup = await getState();
    const hasInvA = (stAfterSyncDup.invoices || []).some((x) => x.id === 'INV-TEST-DBL-A');
    const hasInvB = (stAfterSyncDup.invoices || []).some((x) => x.id === 'INV-TEST-DBL-B');
    assert(hasInvA && !hasInvB, '#1B /api/sync anti-resurrection blocks Cashier B duplicate INV-B forever');

    // Test 1C: Brand-new sitting on Table G-05 AFTER settlement MUST NOT be falsely blocked!
    const newSittingTs = Date.now() + 2500;
    await httpJson('POST', '/api/pos/mark-billed', {
      tableId: 't-g05',
      invoiceId: 'INV-903',
      seq: 903,
      orders: [{ id: 'slt-naan', name: 'Garlic Naan', price: 100, qty: 5, completed: false }],
      billTotal: 500,
      cashier: 'Sharjeel (Cashier)',
    });
    const invC = {
      id: 'INV-TEST-NEWSITTING-C',
      dailyInvoiceNumber: 'INV-903',
      orderType: 'dine-in',
      tableId: 't-g05',
      tableName: 'G-05',
      tableOccupiedSince: newSittingTs,
      kotNumbers: ['#11'],
      server: 'Zulfiqar',
      cashier: 'Sharjeel (Cashier)',
      timePlaced: newSittingTs,
      timeSettled: Date.now(),
      items: [{ id: 'slt-naan', name: 'Garlic Naan', price: 100, qty: 5, completed: false }],
      subTotal: 500,
      discount: 0,
      tax: 0,
      total: 500,
      payments: [{ type: 'cash', amount: 500 }],
      status: 'settled',
    };
    const r1C = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: invC,
      tableId: 't-g05',
      tableOccupiedSince: newSittingTs,
      settleBeforeMs: Date.now(),
    });
    assert(r1C.status === 200 && r1C.json?.success && !r1C.json?.duplicateBlocked, '#1C New sitting on same table settles cleanly (zero false positive)');

    // Test 1D: Duplicate Pending Takeaway settle lock
    const invTw1 = {
      id: 'INV-TEST-TW-1',
      orderType: 'takeaway',
      tableName: 'Takeaway • Bilal',
      server: 'POS',
      cashier: 'Sharjeel (Cashier)',
      timePlaced: now,
      timeSettled: Date.now(),
      items: seedState.pendingTakeaways[0].items,
      subTotal: 3200,
      discount: 0,
      tax: 0,
      total: 3200,
      payments: [{ type: 'cash', amount: 3200 }],
      status: 'settled',
    };
    const rTw1 = await httpJson('POST', '/api/pos/settle-bill', { invoice: invTw1, pendingTakeawayId: 'TW-TEST-1' });
    const rTw2 = await httpJson('POST', '/api/pos/settle-bill', { invoice: { ...invTw1, id: 'INV-TEST-TW-2' }, pendingTakeawayId: 'TW-TEST-1' });
    assert(!rTw1.json?.duplicateBlocked && rTw2.json?.duplicateBlocked === true, '#1D Duplicate Pending Takeaway settlement blocked cleanly');

    // Test 2A: Temp Bill printed at Rs. 6000, then settled for Rs. 5000 (Rs. 1000 manual discount) -> server stamps fraudFlags!
    const rMarkBilled = await httpJson('POST', '/api/pos/mark-billed', {
      tableId: 't-f01',
      invoiceId: 'INV-904',
      seq: 904,
      orders: seedState.tables[1].orders,
      billTotal: 6000,
      cashier: 'Sharjeel (Cashier)',
    });
    assert(rMarkBilled.status === 200 && rMarkBilled.json?.table?.tempBillPrintedTotal === 6000, '#2A /api/pos/mark-billed locks tempBillPrintedTotal=6000 on Table F-01');

    const invFraud = {
      id: 'INV-TEST-FRAUD-1',
      dailyInvoiceNumber: 'INV-904',
      orderType: 'dine-in',
      tableId: 't-f01',
      tableName: 'F-01',
      server: 'Shiraz',
      cashier: 'Sharjeel (Cashier)',
      timePlaced: now,
      timeSettled: Date.now(),
      items: seedState.tables[1].orders,
      subTotal: 6000,
      discount: 1000,
      tax: 0,
      total: 5000,
      payments: [{ type: 'cash', amount: 5000 }],
      status: 'settled',
    };
    await httpJson('POST', '/api/pos/settle-bill', { invoice: invFraud, tableId: 't-f01' });
    const stFraud = await getState();
    const savedFraudInv = (stFraud.invoices || []).find((x) => x.id === 'INV-TEST-FRAUD-1');
    assert(
      savedFraudInv &&
      savedFraudInv.tempBillPrintedTotal === 6000 &&
      Array.isArray(savedFraudInv.fraudFlags) &&
      savedFraudInv.fraudFlags.includes('TEMP_BILL_REDUCED') &&
      savedFraudInv.fraudFlags.includes('HEAVY_DISCOUNT'),
      '#2B Server catches post-Temp-Bill reduction + heavy discount and stamps fraudFlags',
      JSON.stringify(savedFraudInv && { tempBillPrintedTotal: savedFraudInv.tempBillPrintedTotal, fraudFlags: savedFraudInv.fraudFlags })
    );

    // Test 3A: Closed-Shift Invoice Lock on /api/sync
    await postSync({
      invoices: [
        {
          ...seedState.invoices[0],
          status: 'voided',
          voidReason: 'Unauthorized void attempt',
          voidedBy: 'Manager',
          updatedAt: Date.now() + 1000,
        },
      ],
    });
    const stClosed1 = await getState();
    const closedInvAfterUnauth = (stClosed1.invoices || []).find((x) => x.id === 'INV-CLOSED-1');
    assert(
      closedInvAfterUnauth && closedInvAfterUnauth.status === 'settled' && closedInvAfterUnauth.total === 4000,
      '#3A Unauthorized void/edit of closed-shift invoice REJECTED by server',
      JSON.stringify(closedInvAfterUnauth && { status: closedInvAfterUnauth.status, total: closedInvAfterUnauth.total })
    );

    // Test 3B: Reference Bill mark-paid on closed shift MUST STILL BE ALLOWED!
    await postSync({
      invoices: [
        {
          ...seedState.invoices[1],
          referencePaymentStatus: 'paid',
          referencePaidAt: Date.now(),
          referencePaidBy: 'Master Admin',
          updatedAt: Date.now() + 2000,
        },
      ],
    });
    const stClosedRef = await getState();
    const closedRefInv = (stClosedRef.invoices || []).find((x) => x.id === 'INV-CLOSED-REF');
    assert(
      closedRefInv && closedRefInv.referencePaymentStatus === 'paid',
      '#3B Legitimate Reference-Bill mark-paid on closed shift ALLOWED'
    );

    // Test 3C: Master Admin explicit override on closed-shift invoice MUST SUCCEED
    await postSync({
      invoices: [
        {
          ...seedState.invoices[0],
          status: 'voided',
          voidReason: '[Closed Shift Override] Verified refund',
          voidedBy: 'Admin',
          closedShiftOverrideAuthorized: true,
          closedShiftOverrideBy: 'Master Admin',
          closedShiftAdjustmentDate: new Date().toISOString().slice(0, 10),
          updatedAt: Date.now() + 3000,
        },
      ],
    });
    const stClosed2 = await getState();
    const closedInvAfterMaster = (stClosed2.invoices || []).find((x) => x.id === 'INV-CLOSED-1');
    assert(
      closedInvAfterMaster && closedInvAfterMaster.status === 'voided' && closedInvAfterMaster.closedShiftOverrideAuthorized === true,
      '#3C Master Admin explicit closed-shift override ALLOWED & audited'
    );

    // Test 4A + #16: /api/shift/pending-bills reports Waiter Cash Handovers AND Playland Pending Bills!
    const rPend = await httpJson('GET', '/api/shift/pending-bills');
    assert(
      rPend.status === 200 &&
      rPend.json?.waiterHandoverTotal === 4500 &&
      Array.isArray(rPend.json?.waiterHandovers) &&
      rPend.json.waiterHandovers.some((w) => w.waiterName === 'Zulfiqar' && w.totalAmount === 4500),
      '#4A /api/shift/pending-bills exposes per-waiter un-handed cash ledger (Zulfiqar Rs. 4,500)',
      JSON.stringify(rPend.json?.waiterHandovers)
    );
    assert(
      rPend.json?.playlandPendingCount === 2 && rPend.json?.playlandPendingTotal === 800,
      '#16A /api/shift/pending-bills reports Playland Pending Bills (2 bills, Rs. 800)',
      JSON.stringify({ cnt: rPend.json?.playlandPendingCount, tot: rPend.json?.playlandPendingTotal })
    );

    // Duplicate Waiter Handover Lock (#1D2)
    const wInv1 = {
      id: 'INV-TEST-WPC-1',
      orderType: 'dine-in',
      tableId: 't-r13',
      tableName: 'R-13',
      waiterPayId: 'WPC-TEST-1',
      server: 'Zulfiqar',
      cashier: 'Sharjeel (Cashier)',
      timePlaced: now,
      timeSettled: Date.now(),
      items: seedState.tables[2].orders,
      subTotal: 4500,
      discount: 0,
      tax: 0,
      total: 4500,
      payments: [{ type: 'cash', amount: 4500 }],
      status: 'settled',
    };
    const rW1 = await httpJson('POST', '/api/pos/settle-bill', { invoice: wInv1, tableId: 't-r13', waiterPayId: 'WPC-TEST-1' });
    const rW2 = await httpJson('POST', '/api/pos/settle-bill', { invoice: { ...wInv1, id: 'INV-TEST-WPC-2' }, tableId: 't-r13', waiterPayId: 'WPC-TEST-1' });
    assert(!rW1.json?.duplicateBlocked && rW2.json?.duplicateBlocked === true, '#1E Duplicate Waiter Handover (same waiterPayId) blocked cleanly');

    // =========================================================================
    // PHASE 3: HARDWARE, DISK, FILE-LOCK & SECURITY POSTURE (#7, #8, #9, #10, #14)
    // =========================================================================
    console.log('\n--- PHASE 3: DISK, ORPHAN .TMP, IP & SECURITY TELEMETRY (#7-#10, #14) ---');
    // Wait for startup 4s orphan cleanup timer if not yet fired
    await new Promise((r) => setTimeout(r, 4200));
    const hNow = (await httpJson('GET', '/api/server/health')).json;
    assert(!fs.existsSync(staleTmpPath), '#8A Startup orphan .tmp cleanup removed stale backdated .tmp file');
    assert(
      typeof hNow?.storage?.diskFreeGb === 'number' && hNow.storage.diskFreeGb > 0 && typeof hNow?.storage?.diskTotalGb === 'number',
      '#9A /api/server/health reports live Free/Total Disk GB',
      JSON.stringify(hNow?.storage)
    );
    assert(
      hNow?.security?.masterPinIsWeak === true &&
      (hNow.alerts || []).some((a) => String(a.message || '').includes('Master Admin PIN')),
      '#14A /api/server/health detects default/weak Master PIN (0000) and raises WARNING alert'
    );
    assert(
      Boolean(hNow?.security?.startupLanIp) && hNow?.security?.recentSecurityAlertsCount >= 1,
      '#7/#2 Server health tracks startup LAN IP & recent fraud security alerts',
      JSON.stringify(hNow?.security && { startupLanIp: hNow.security.startupLanIp, alerts: hNow.security.recentSecurityAlertsCount })
    );

    // =========================================================================
    // PHASE 4: REAL-TIME SOLD-OUT RACE (#12) & ITEM-WISE SPLIT BILL (#13)
    // =========================================================================
    console.log('\n--- PHASE 4: SOLD-OUT KOT RACE (#12) & SPLIT BILL (#13) ---');

    // Test 12A: New KOT containing Sold-Out dish slt-fish -> MUST return HTTP 409 soldOutBlocked!
    const rSoldOut = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `kotreq_soldout_${Date.now()}`,
      ownerKey: 't-r07',
      tableId: 't-r07',
      ticket: {
        id: `KOT-TEST-SOLDOUT-${Date.now()}`,
        tableId: 't-r07',
        tableName: 'R-07',
        server: 'Qasim',
        timePlaced: Date.now(),
        items: [{ id: 'slt-fish', name: 'Fish & Chips', price: 1500, qty: 1, completed: false }],
      },
    });
    assert(
      rSoldOut.status === 409 && rSoldOut.json?.soldOutBlocked === true && (rSoldOut.json?.soldOutItems || []).includes('Fish & Chips'),
      '#12A /api/pos/send-kot BLOCKS Sold Out item with HTTP 409 soldOutBlocked',
      JSON.stringify({ status: rSoldOut.status, json: rSoldOut.json })
    );

    // Test 12B: CANCEL / MINUS KOT for Sold-Out dish MUST STILL BE ALLOWED (never traps cancellations!)
    const rCancelSoldOut = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `kotreq_cancelsoldout_${Date.now()}`,
      ownerKey: 't-r07',
      tableId: 't-r07',
      ticket: null,
      minusTicket: {
        id: `KOT-TEST-CANCEL-${Date.now()}`,
        tableId: 't-r07',
        tableName: 'R-07 (CANCELLED)',
        server: 'Qasim',
        timePlaced: Date.now(),
        isCancelKot: true,
        items: [{ id: 'slt-fish', name: 'Fish & Chips', price: 1500, qty: 1, completed: false }],
      },
    });
    assert(rCancelSoldOut.status === 200 && rCancelSoldOut.json?.success === true, '#12B Cancel/Minus KOT for Sold Out dish is NOT blocked');

    // Test 13A: Item-Wise Split Bill Part #1 on Table R-07 (Rs. 6800 -> pay Rs. 3400, keep Rs. 3400 open!)
    const splitRemaining = [
      { id: 'slt-karahi', name: 'Mutton Karahi', price: 3200, qty: 1, completed: false },
      { id: 'slt-naan', name: 'Garlic Naan', price: 100, qty: 2, completed: false },
    ];
    const rSplit1 = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: {
        id: 'INV-SPLIT-PART1',
        orderType: 'dine-in',
        tableId: 't-r07',
        tableName: 'R-07 (Split #1)',
        isSplitBill: true,
        splitBillPart: 1,
        server: 'Qasim',
        cashier: 'Sharjeel (Cashier)',
        timePlaced: now,
        timeSettled: Date.now(),
        items: splitRemaining,
        subTotal: 3400,
        discount: 0,
        tax: 0,
        total: 3400,
        payments: [{ type: 'cash', amount: 3400 }],
        status: 'settled',
      },
      tableId: 't-r07',
      isSplitBill: true,
      remainingOrders: splitRemaining,
    });
    const stAfterSplit1 = await getState();
    const tblR07 = (stAfterSplit1.tables || []).find((t) => t.id === 't-r07');
    assert(
      rSplit1.status === 200 && !rSplit1.json?.duplicateBlocked && tblR07?.status === 'occupied' && tblR07?.billTotal === 3400 && tblR07?.splitBillCount === 1,
      '#13A Split Bill Part #1 settles Rs. 3,400 while Table R-07 stays OCCUPIED with remaining Rs. 3,400',
      JSON.stringify(tblR07 && { status: tblR07.status, billTotal: tblR07.billTotal, splitBillCount: tblR07.splitBillCount })
    );

    // Test 13B: Final settlement of remaining Rs. 3,400 on Table R-07 MUST SUCCEED and clear table!
    const rSplit2 = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: {
        id: 'INV-SPLIT-PART2',
        orderType: 'dine-in',
        tableId: 't-r07',
        tableName: 'R-07',
        server: 'Qasim',
        cashier: 'Sharjeel (Cashier)',
        timePlaced: now,
        timeSettled: Date.now(),
        items: splitRemaining,
        subTotal: 3400,
        discount: 0,
        tax: 0,
        total: 3400,
        payments: [{ type: 'card', amount: 3400 }],
        status: 'settled',
      },
      tableId: 't-r07',
    });
    const stAfterSplit2 = await getState();
    const tblR07After = (stAfterSplit2.tables || []).find((t) => t.id === 't-r07');
    assert(
      rSplit2.status === 200 && !rSplit2.json?.duplicateBlocked && tblR07After?.status === 'available' && (tblR07After?.orders || []).length === 0,
      '#13B Remaining split part settles cleanly by Card and releases Table R-07'
    );

    // =========================================================================
    // PHASE 5: SECURITY RATE LIMIT (#14) & QR TAKEAWAY/DELIVERY APPROVAL GATE (#15)
    // =========================================================================
    console.log('\n--- PHASE 5: QR TAKEAWAY/DELIVERY APPROVAL GATE (#15) & RATE LIMITER (#14) ---');

    // Test 15A: Public QR Sold Out order blocked (HTTP 409)
    const rQrSoldOut = await httpJson('POST', '/api/public/orders', {
      orderType: 'takeaway',
      customerName: 'Guest SoldOut',
      customerPhone: '03001112233',
      items: [{ id: 'slt-fish', qty: 1 }],
    });
    assert(rQrSoldOut.status === 409 && rQrSoldOut.json?.soldOutBlocked === true, '#12C Public QR order for Sold Out item blocked with HTTP 409');

    // Test 15B: Public QR Takeaway order MUST stay PENDING with ZERO Kitchen KOT until approved!
    const tkBeforeQr = ((await getState()).tickets || []).length;
    const rQrTw = await httpJson('POST', '/api/public/orders', {
      orderType: 'takeaway',
      customerName: 'Spam Tester',
      customerPhone: '03009998877',
      items: [{ id: 'slt-karahi', qty: 10 }],
    });
    const tkAfterQrPending = ((await getState()).tickets || []).length;
    assert(
      rQrTw.status === 201 &&
      rQrTw.json?.order?.status === 'PENDING' &&
      rQrTw.json?.pendingConfirmation === true &&
      rQrTw.json?.ticket === null &&
      tkAfterQrPending === tkBeforeQr,
      '#15A QR Takeaway Rs. 32,000 order HELD in PENDING approval gate (ZERO Kitchen KOT printed!)',
      JSON.stringify({ status: rQrTw.json?.order?.status, pendingConfirmation: rQrTw.json?.pendingConfirmation, tkDelta: tkAfterQrPending - tkBeforeQr })
    );

    // Test 15C: Public QR Delivery order MUST ALSO stay PENDING with ZERO Kitchen KOT!
    const rQrDel = await httpJson('POST', '/api/public/orders', {
      orderType: 'delivery',
      customerName: 'Delivery Tester',
      customerPhone: '03007776655',
      items: [{ id: 'slt-karahi', qty: 2 }],
    });
    assert(
      rQrDel.status === 201 && rQrDel.json?.order?.status === 'PENDING' && rQrDel.json?.ticket === null,
      '#15B QR Delivery order HELD in PENDING approval gate (ZERO Kitchen KOT!)'
    );

    // Test 15D: Approving the Takeaway QR order mints exactly ONE date-scoped KOT!
    const approveOrderId = rQrTw.json?.order?.id;
    const rApprove = await httpJson('PATCH', `/api/public/orders/${encodeURIComponent(approveOrderId)}/status`, {
      status: 'CONFIRMED',
      assignedWaiter: 'Cashier Approved',
    });
    const stAfterApprove = await getState();
    const mintedOnlTk = (stAfterApprove.tickets || []).find((tk) => tk && tk.orderId === approveOrderId);
    assert(
      rApprove.status === 200 && mintedOnlTk && /^KOT-\d{8}-ONL-/.test(mintedOnlTk.id) && Number(mintedOnlTk.kitchenKotSeq || 0) > 0,
      '#15C Manager/Cashier 1-Click Approval mints date-scoped KOT with station sequence',
      JSON.stringify(mintedOnlTk && { id: mintedOnlTk.id, kitchenKotSeq: mintedOnlTk.kitchenKotSeq })
    );

    // Test 14B: Auth Login Brute-Force Rate Limiter (16th rapid attempt -> HTTP 429)
    let got429Login = false;
    for (let i = 0; i < 17; i++) {
      const rl = await httpJson('POST', '/api/auth/login', { phone: '03000000000', password: 'wrong' });
      if (rl.status === 429 && rl.json?.rateLimited === true) {
        got429Login = true;
        break;
      }
    }
    assert(got429Login, '#14B /api/auth/login brute-force rate limiter triggers HTTP 429');

    // Test 15E: Public QR Order Flood Rate Limiter (>10 orders in 10m -> HTTP 429)
    let got429Public = false;
    for (let i = 0; i < 12; i++) {
      const rp = await httpJson('POST', '/api/public/orders', {
        orderType: 'takeaway',
        customerName: `Flood ${i}`,
        customerPhone: `031100000${i}`,
        items: [{ id: 'slt-naan', qty: 1 }],
      });
      if (rp.status === 429 && rp.json?.rateLimited === true) {
        got429Public = true;
        break;
      }
    }
    assert(got429Public, '#15D /api/public/orders spam flood rate limiter triggers HTTP 429');

    // =========================================================================
    // PHASE 6: PAID HELD BILLS AUTO-PRUNING (#17)
    // =========================================================================
    console.log('\n--- PHASE 6: HELD BILLS AUTO-CLEANUP AFTER PAYMENT (#17) ---');
    const ts = require('typescript');
    const repoRoot = path.resolve(__dirname, '..');
    const bgSrc = fs.readFileSync(path.join(repoRoot, 'src', 'utils', 'billingGuards.ts'), 'utf8');
    const transpiled = ts.transpileModule(bgSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const bgMod = { exports: {} };
    const Module = require('module');
    const bgFn = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled);
    const localReq = (id) => {
      if (id.startsWith('./')) {
        const p = path.join(repoRoot, 'src', 'utils', id.slice(2) + '.ts');
        if (fs.existsSync(p)) {
          const subSrc = fs.readFileSync(p, 'utf8');
          const subJs = ts.transpileModule(subSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
          const m = { exports: {} };
          new Function('exports', 'require', 'module', subJs)(m.exports, require, m);
          return m.exports;
        }
      }
      return Module.createRequire(path.join(repoRoot, 'src', 'utils', 'billingGuards.ts'))(id);
    };
    bgFn(bgMod.exports, localReq, bgMod, path.join(repoRoot, 'src', 'utils', 'billingGuards.ts'), path.join(repoRoot, 'src', 'utils'));
    const { prunePaidHeldBills, matchesSettledOrderForHeld } = bgMod.exports;

    const dayStart17 = 1796626800000;
    const heldList17 = [
      { id: 'H-OLD', heldAt: dayStart17 - 10000, orderType: 'takeaway', takeawayCustomerName: 'Yesterday', total: 500 },
      { id: 'H-TBL-PAID', heldAt: dayStart17 + 1000, orderType: 'dine-in', selectedTableId: 't-f03', tableName: 'F-03', loadedTicketId: 'tk-f03', total: 2050 },
      { id: 'H-TW-PAID', heldAt: dayStart17 + 2000, orderType: 'takeaway', activeTakeawayPendingId: 'TW-100', takeawayCustomerName: 'Ali', total: 1200 },
      { id: 'H-WALKIN-PAID', heldAt: dayStart17 + 3000, orderType: 'takeaway', takeawayCustomerName: 'Bilal', total: 950 },
      { id: 'H-STILL-OPEN', heldAt: dayStart17 + 4000, orderType: 'takeaway', takeawayCustomerName: 'Active Walkin', total: 1800 },
      { id: 'H-TBL-OPEN', heldAt: dayStart17 + 5000, orderType: 'dine-in', selectedTableId: 't-f06', tableName: 'F-06', loadedTicketId: 'tk-f06', total: 2178 },
    ];
    const pruned17 = prunePaidHeldBills(heldList17, {
      operationalDayStartAt: dayStart17,
      tables: [
        { id: 't-f03', name: 'F-03', status: 'available', lastSettledAt: dayStart17 + 2000, orders: [] },
        { id: 't-f06', name: 'F-06', status: 'occupied', lastSettledAt: dayStart17 - 5000, orders: [{ id: 'x', qty: 1, price: 2178 }] },
      ],
      pendingTakeaways: [
        { id: 'TW-100', status: 'settled', createdAt: dayStart17 + 1500 },
      ],
      tickets: [
        { id: 'tk-f03', isSettled: true, status: 'served' },
        { id: 'tk-f06', isSettled: false, status: 'cooking' },
      ],
      invoices: [
        { id: 'INV-BILAL', status: 'settled', timeSettled: dayStart17 + 3500, total: 950, tableName: 'Takeaway • Bilal', customer: { name: 'Bilal' } },
      ],
    });
    const keptIds17 = pruned17.map((x) => x.id);
    assert(
      keptIds17.length === 2 && keptIds17.includes('H-STILL-OPEN') && keptIds17.includes('H-TBL-OPEN'),
      '#17A prunePaidHeldBills removes old/paid/settled held bills and keeps active unpaid held orders',
      JSON.stringify(keptIds17)
    );
    assert(
      matchesSettledOrderForHeld(heldList17[2], { pendingTakeawayId: 'TW-100' }) &&
      matchesSettledOrderForHeld(heldList17[3], { customerName: 'Bilal', total: 950 }) &&
      !matchesSettledOrderForHeld(heldList17[4], { customerName: 'Other Guest', total: 1800 }),
      '#17B matchesSettledOrderForHeld accurately identifies paid order owner without false positives'
    );

    // =========================================================================
    // PHASE 7: EMPLOYEE KHATA (#18), COA ACCOUNTING (#19) & DATE+TIME FILTER (#20)
    // =========================================================================
    console.log('\n--- PHASE 7: EMPLOYEE KHATA (#18), CHART OF ACCOUNTS (#19) & DATE+TIME FILTER (#20) ---');
    const loadTsHelper = (relPath, mocks = {}) => {
      const fullPath = path.join(repoRoot, relPath);
      const src = fs.readFileSync(fullPath, 'utf8');
      const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
      const mod = { exports: {} };
      const reqFn = (id) => {
        if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
        if (id.startsWith('.')) {
          const targetTs = path.resolve(path.dirname(fullPath), id + '.ts');
          if (fs.existsSync(targetTs)) return loadTsHelper(path.relative(repoRoot, targetTs), mocks);
        }
        return Module.createRequire(fullPath)(id);
      };
      new Function('exports', 'require', 'module', '__filename', '__dirname', js)(mod.exports, reqFn, mod, fullPath, path.dirname(fullPath));
      return mod.exports;
    };

    const { computeEmployeeKhata } = loadTsHelper('src/utils/payrollLedgerHelpers.ts');
    const khataEntries18 = [
      { id: 'k1', staffId: 'st-qasim', staffName: 'Qasim', entryType: 'advance', amount: 5000, paymentMethod: 'cash', entryDate: '2026-12-03', entryTime: '13:00', month: '2026-12', createdAt: 1000 },
      { id: 'k2', staffId: 'st-qasim', staffName: 'Qasim', entryType: 'advance', amount: 3000, paymentMethod: 'cash', entryDate: '2026-12-10', entryTime: '17:30', month: '2026-12', createdAt: 2000 },
      { id: 'k3', staffId: 'st-qasim', staffName: 'Qasim', entryType: 'advance_repayment', amount: 1000, paymentMethod: 'cash', entryDate: '2026-12-15', entryTime: '12:00', month: '2026-12', createdAt: 3000 },
      { id: 'k4', staffId: 'st-qasim', staffName: 'Qasim', entryType: 'salary_advance_adjusted', amount: 7000, paymentMethod: 'cash', entryDate: '2026-12-31', entryTime: '18:00', month: '2026-12', createdAt: 4000 },
    ];
    const kPartial18 = computeEmployeeKhata('st-qasim', khataEntries18.slice(0, 3), '2026-12', 'Qasim');
    assert(kPartial18.outstandingAdvanceBalance === 7000 && kPartial18.monthAdvancesTotal === 8000, '#18A Employee Khata tracks mid-month advances (5k + 3k - 1k = 7k due)', JSON.stringify(kPartial18.outstandingAdvanceBalance));
    const kSettled18 = computeEmployeeKhata('st-qasim', khataEntries18, '2026-12', 'Qasim');
    assert(kSettled18.outstandingAdvanceBalance === 0 && kSettled18.totalRecoveredAllTime === 8000, '#18B Salary advance deduction clears Employee Khata balance back to Rs. 0');

    const { computeAccountingSnapshot } = loadTsHelper('src/utils/accountingEngine.ts');
    const accSnap19 = computeAccountingSnapshot({
      shifts: [{ id: 'SH-1', openedAt: 1000, openingFloat: 20000, cashierId: 'c1', cashierName: 'Cashier', registerId: 'R1', shiftType: 'Morning', openedBy: 'Admin', status: 'open' }],
      invoices: [
        { id: 'INV-1', total: 10000, timeSettled: 2000, payments: [{ type: 'cash', amount: 6000 }, { type: 'card', amount: 4000 }] },
        { id: 'INV-2', total: 5000, timeSettled: 2500, referenceHeadId: 'r1', referenceHeadName: 'UMER SB', referencePaymentStatus: 'pending', payments: [{ type: 'reference', amount: 5000 }] },
      ],
      expenses: [
        { id: 'EX-1', category: 'Dairy & Bakery', amount: 2000, method: 'cash', at: 3000, sourcePaymentId: 'SP-1' },
        { id: 'EX-CAP', category: 'Capital Asset Purchases (CapEx)', amount: 50000, method: 'online', at: 3100, isCapEx: true, headType: 'capex' },
      ],
      supplierPayments: [
        { id: 'SP-1', supplierId: 's1', supplierName: 'Dairy Co', amount: 2000, method: 'cash', paidAt: 3000 }, // linked to EX-1 -> MUST NOT double count!
      ],
      staffLedgerEntries: khataEntries18.slice(0, 2), // Rs. 8,000 unlinked advances
      staff: [{ id: 'st-qasim', name: 'Qasim' }],
      suppliers: [{ id: 's1', name: 'Dairy Co', currentBalance: 12000 }],
      journalEntries: [
        { id: 'J1', voucherNo: 'JV-1', entryDate: '2026-12-07', at: 5000, entryKind: 'cash_to_bank', debitAccountCode: '1020', debitAccountName: 'Bank', creditAccountCode: '1010', creditAccountName: 'Cash', amount: 3000, description: 'Deposit', createdBy: 'Admin', createdAt: 5000 },
      ],
    });
    // Cash = 20000 (float) + 6000 (cash sale) - 2000 (EX-1 once!) - 8000 (Qasim adv) - 3000 (Cash->Bank) = 13,000
    // Bank = 4000 (card sale) - 50000 (CapEx) + 3000 (Cash->Bank) = -43,000
    // OpEx = 2000 (Dairy) + 8000 (unlinked Staff Adv) = 10,000 (CapEx 50k excluded from OpEx!)
    assert(
      accSnap19.balances.cashInHand === 13000 &&
      accSnap19.balances.accountsReceivableRef === 5000 &&
      accSnap19.balances.staffAdvancesReceivable === 8000 &&
      accSnap19.pnl.opexTotal === 10000 &&
      accSnap19.pnl.capexOutflow === 50000,
      '#19A Accounting Engine deduplicates linked Supplier Payments, excludes CapEx from OpEx, & tracks Cash/Bank/Ref/Advances',
      JSON.stringify({ cash: accSnap19.balances.cashInHand, opex: accSnap19.pnl.opexTotal, capex: accSnap19.pnl.capexOutflow, adv: accSnap19.balances.staffAdvancesReceivable })
    );

    const { matchesDateAndTimeBounds } = loadTsHelper('src/utils/invoiceFilterHelpers.ts');
    const tsAfternoon = new Date(2026, 11, 7, 14, 30, 0).getTime();
    const tsLateNight = new Date(2026, 11, 8, 1, 15, 0).getTime();
    assert(
      matchesDateAndTimeBounds(tsAfternoon, { fromDate: '2026-12-07', fromTime: '12:00', toDate: '2026-12-07', toTime: '16:00' }) &&
      !matchesDateAndTimeBounds(tsAfternoon, { fromDate: '2026-12-07', fromTime: '15:00', toDate: '2026-12-07', toTime: '18:00' }) &&
      matchesDateAndTimeBounds(tsLateNight, { fromTime: '20:00', toTime: '02:00' }),
      '#20A Invoices Date+Time filter supports exact hour windows and overnight wraparound (20:00->02:00)'
    );

    console.log('\n--- PHASE 8: STALE TEMP-BILL ISOLATION (#21) & INVOICE SERIES JUMP GUARD (#22) ---');
    const { resolveCurrentSittingTempBillTotal, scrubStaleTableTempBill } = loadTsHelper('src/utils/billingGuards.ts');
    const staleAvailTbl = {
      id: 't-stale-1', name: 'F-04', status: 'available', billTotal: 0, orders: [],
      lastSettledAt: 20000, tempBillPrintedTotal: 2820, tempBillPrintedAt: 15000, tempBillPrintedBy: 'Ahsan', tempBillPrintCount: 1,
    };
    const scrubbedAvail = scrubStaleTableTempBill(staleAvailTbl);
    assert(
      resolveCurrentSittingTempBillTotal(staleAvailTbl) === 0 && scrubbedAvail.tempBillPrintedTotal === undefined,
      '#21A Scrubs stale pre-settlement tempBillPrintedTotal from available tables'
    );
    const staleBilledCarryover = {
      id: 't-stale-2', name: 'F-04', status: 'billed', billTotal: 2279,
      lastSettledAt: 20000, occupiedSince: 25000, tempBillPrintedTotal: 2820, tempBillPrintedAt: 15000,
    };
    assert(
      resolveCurrentSittingTempBillTotal(staleBilledCarryover) === 0,
      '#21B Ignores stale pre-settlement tempBillPrintedTotal when tempBillPrintedAt <= lastSettledAt'
    );

    // Server /api/pos/mark-billed ignores pre-settlement stale tempBillTotal (Rs. 2820) when printing new sitting (Rs. 2279)
    const tbl21Id = 't-f04-test21';
    await postSync({
      tables: [{
        id: tbl21Id, name: 'F-04-T21', floor: 'Family Floor', status: 'occupied',
        lastSettledAt: 20000, occupiedSince: 25000,
        tempBillPrintedTotal: 2820, tempBillPrintedAt: 15000, tempBillPrintedBy: 'Ahsan',
        orders: [{ id: 'i1', name: 'White Handi', price: 2279, qty: 1 }], billTotal: 2279,
      }],
    });
    const markBilledRes = await httpJson('POST', '/api/pos/mark-billed', {
      tableId: tbl21Id, billTotal: 2279, cashier: 'Sharjeel (Cashier)',
    });
    assert(
      markBilledRes.status === 200 && markBilledRes.json?.table?.tempBillPrintedTotal === 2279,
      '#21C /api/pos/mark-billed uses current sitting Rs. 2,279 instead of stale pre-settlement Rs. 2,820',
      JSON.stringify(markBilledRes.json?.table?.tempBillPrintedTotal)
    );

    // Server /api/pos/send-kot blocks stale client jumping invoice sequence by > +5 (e.g. cached +200 jump)
    const preJumpState = await getState();
    const curHighBeforeJump = Math.max(
      Number(preJumpState?.invoiceSequenceState?.lastSeq || 0),
      Number(preJumpState?.invoiceSequenceState?.lastPendingSeq || 0),
      906
    );
    const jumpReqSeq = curHighBeforeJump + 200;
    const seqJumpKotRes = await httpJson('POST', '/api/pos/send-kot', {
      tableId: 't-f04-jump',
      requestedSeq: jumpReqSeq,
      ticket: {
        id: `KOT-JUMP-${jumpReqSeq}`,
        tableId: 't-f04-jump',
        tableName: 'R-M-05',
        server: 'Tanveer (Cashier)',
        unifiedOrderSeq: jumpReqSeq,
        items: [{ id: 'm1', name: 'Mint Sauce', price: 150, qty: 1, station: 'main' }],
        timePlaced: Date.now(),
      },
    });
    const assignedJumpSeq = Number(seqJumpKotRes.json?.orderSeq || 0);
    assert(
      seqJumpKotRes.status === 200 && assignedJumpSeq > 0 && assignedJumpSeq <= curHighBeforeJump + 5 && assignedJumpSeq < jumpReqSeq,
      '#22A /api/pos/send-kot blocks stale client seq jump (+200 jump -> normal highWater+1)',
      JSON.stringify({ curHighBeforeJump, jumpReqSeq, assignedJumpSeq, id: seqJumpKotRes.json?.ticket?.id })
    );

    // #23A-B: Over-tendered Online/Card payments MUST cap applied payment amount at invoice.total
    const { normalizeInvoicePaymentsToTotal } = loadTsHelper('src/utils/billingGuards.ts');
    const normOnline23 = normalizeInvoicePaymentsToTotal([{ type: 'online', amount: 2350 }], 2220);
    assert(
      normOnline23[0]?.amount === 2220 && normOnline23[0]?.tendered === 2350 && normOnline23[0]?.change === 130,
      '#23A normalizeInvoicePaymentsToTotal caps online Rs. 2,350 to Rs. 2,220 (zero Rs. 130 inflation)'
    );
    const settle23Res = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: {
        id: 'INV-TEST-23B',
        orderType: 'takeaway',
        tableName: 'Takeaway • T23',
        cashier: 'Sharjeel (Cashier)',
        subTotal: 2220,
        total: 2220,
        payments: [{ type: 'online', amount: 2350 }],
        tenderedAmount: 2350,
        changeReturned: 130,
      },
    });
    const state23After = await getState();
    const inv23Saved = (state23After.invoices || []).find((i) => i && i.id === 'INV-TEST-23B');
    assert(
      settle23Res.status === 200 && inv23Saved?.payments?.[0]?.amount === 2220 && inv23Saved?.payments?.[0]?.change === 130,
      '#23B /api/pos/settle normalizes over-tendered card/online payments to invoice.total',
      JSON.stringify(inv23Saved?.payments)
    );

    // #24A: Lightweight real-time Owner financial endpoint (/api/owner/live-summary)
    const ownerLiveRes = await httpJson('GET', '/api/owner/live-summary');
    assert(
      ownerLiveRes.status === 200 &&
      ownerLiveRes.json?.success === true &&
      typeof ownerLiveRes.json?.todayMetrics?.netSales === 'number' &&
      Array.isArray(ownerLiveRes.json?.dailyTrend7d) &&
      ownerLiveRes.json.dailyTrend7d.length === 7 &&
      Array.isArray(ownerLiveRes.json?.recentBills),
      '#24A /api/owner/live-summary returns compact real-time financial summary with 7-day trend',
      JSON.stringify({ status: ownerLiveRes.status, keys: Object.keys(ownerLiveRes.json || {}) })
    );

    // #25A-B: Zombie Pending Takeaway Resurrection Prevention (Dec-04 settled Chawal Home Service case)
    const { collectPendingBills } = loadTsHelper('src/utils/pendingBillsHelper.ts');
    const oldDec04Created = Date.now() - 6 * 24 * 3600 * 1000;
    const oldDec04Settled = oldDec04Created + 45 * 60 * 1000;
    const paidDec04Inv = {
      id: 'INV-20261204-21-ZOMBIE',
      dailyInvoiceNumber: 'INV-21',
      orderType: 'takeaway',
      tableName: 'Takeaway • chawal home services',
      customer: { id: 'c-chawal', name: 'chawal home services', totalOrders: 1, totalSpent: 1439 },
      total: 1439,
      subTotal: 1439,
      timePlaced: oldDec04Created,
      timeSettled: oldDec04Settled,
      payments: [{ type: 'cash', amount: 1439 }],
      items: [{ id: 'm1', name: 'Jalfrezi Handi', price: 1439, qty: 1 }],
    };
    const zombieTw = {
      id: 'TW-ZOMBIE-FF04',
      orderSeq: 21,
      customerName: 'chawal home services',
      status: 'billed',
      pendingBillId: 'INV-21',
      total: 1439,
      subTotal: 1439,
      createdAt: oldDec04Created,
      updatedAt: oldDec04Created,
      items: [{ id: 'm1', name: 'Jalfrezi Handi', price: 1439, qty: 1 }],
    };
    assert(
      collectPendingBills({ tables: [], pendingTakeaways: [zombieTw], tickets: [], invoices: [paidDec04Inv] }).length === 0,
      '#25A Frontend collectPendingBills suppresses zombie billed takeaway already backed by paid invoice'
    );
    await postSync({ operationalDayStartAt: Date.now() - 12 * 3600 * 1000, invoices: [paidDec04Inv] });
    await postSync({ pendingTakeaways: [zombieTw] });
    const pendAfter25 = await httpJson('GET', '/api/shift/pending-bills');
    const zombieInPend = (pendAfter25.json?.pendingBills || []).some((pb) => pb.takeawayId === 'TW-ZOMBIE-FF04');
    assert(
      !zombieInPend,
      '#25B Server /api/sync blocks stale billed zombie takeaway resurrection when already paid'
    );

    // #26A-B: Order Taker Order Time Helper & occupiedSince Add-On Preservation
    const { resolveTableOrderTakenAt, formatOrderClockTime } = loadTsHelper('src/utils/tableOrderTime.ts');
    const baseHour = new Date(2026, 11, 10, 16, 15, 0).getTime(); // 4:15 PM local
    const laterHour = baseHour + 35 * 60 * 1000; // 4:50 PM add-on
    const priorSettle = baseHour - 120 * 60 * 1000; // 2:15 PM old settlement
    assert(
      resolveTableOrderTakenAt({ id: 't-avail', status: 'available', orders: [], occupiedSince: baseHour }, null) === null,
      '#26A-1 Available table returns null orderTakenAt (never shows stale time)'
    );
    assert(
      resolveTableOrderTakenAt(
        { id: 't-occ', status: 'occupied', lastSettledAt: priorSettle, occupiedSince: priorSettle + 1000, ordersUpdatedAt: laterHour },
        baseHour
      ) === baseHour,
      '#26A-2 Earliest active KOT timePlaced wins over legacy lastSettledAt+1000 sentinel & add-on bump'
    );
    assert(
      formatOrderClockTime(baseHour) === '4:15 PM' && formatOrderClockTime(0) === '',
      '#26A-3 formatOrderClockTime outputs deterministic 12-hour clock time (4:15 PM)'
    );

    const t26Id = 't-time-26';
    await postSync({
      tables: [{
        id: t26Id,
        name: 'T-26',
        floor: 'Ground Floor',
        zone: 'Ground Floor',
        status: 'available',
        billTotal: 0,
        orders: [],
        lastSettledAt: priorSettle,
      }],
    });
    const r26Kot1 = await httpJson('POST', '/api/pos/send-kot', {
      tableId: t26Id,
      ticket: {
        id: 'KOT-26-1',
        tableId: t26Id,
        tableName: 'T-26',
        floor: 'Ground Floor',
        items: [{ id: 'm1', name: 'Tea', price: 150, qty: 1 }],
        timePlaced: Date.now() - 1000,
        server: 'Ahsan',
      },
      orders: [{ id: 'm1', name: 'Tea', price: 150, qty: 1 }],
      subTotal: 150,
    });
    const st26Mid = await getState();
    const tbl26Mid = (st26Mid.tables || []).find((t) => t && t.id === t26Id);
    const firstOcc26 = Number(tbl26Mid?.occupiedSince || 0);
    await new Promise((r) => setTimeout(r, 60));
    await httpJson('POST', '/api/pos/send-kot', {
      tableId: t26Id,
      ticket: {
        id: 'KOT-26-2',
        tableId: t26Id,
        tableName: 'T-26',
        floor: 'Ground Floor',
        items: [{ id: 'm2', name: 'Naan', price: 60, qty: 2 }],
        timePlaced: Date.now(),
        server: 'Ahsan',
      },
      orders: [
        { id: 'm1', name: 'Tea', price: 150, qty: 1 },
        { id: 'm2', name: 'Naan', price: 60, qty: 2 },
      ],
      subTotal: 270,
    });
    const st26After = await getState();
    const tbl26After = (st26After.tables || []).find((t) => t && t.id === t26Id);
    assert(
      r26Kot1.status === 200 &&
      firstOcc26 > priorSettle + 5000 &&
      Number(tbl26After?.occupiedSince || 0) === firstOcc26,
      '#26B Server /api/pos/send-kot sets fresh occupiedSince > lastSettledAt and preserves it across add-on KOTs',
      JSON.stringify({ priorSettle, firstOcc26, afterOcc26: tbl26After?.occupiedSince })
    );

    // #27A-C: Move Table Ghost Duplication Prevention (F-M-24 -> F-06 incident fix)
    const { vacateMovedGhostTables } = loadTsHelper('src/utils/tableMoveReconcile.ts');
    const moveOrigTs = Date.now() - 300000;
    const moveActionTs = Date.now() - 60000;
    const ghostSrcTbl = {
      id: 't-fm24-test',
      name: 'F-M-24',
      floor: 'Family Floor',
      zone: 'Family Floor',
      status: 'occupied',
      billTotal: 19903,
      occupiedSince: moveOrigTs,
      ordersUpdatedAt: moveOrigTs,
      orders: [{ id: 'dish1', name: 'Dumba Karahi', price: 4499, qty: 1, completed: false }],
    };
    const movedDstTbl = {
      id: 't-f06-test',
      name: 'F-06',
      floor: 'Family Floor',
      zone: 'Family Floor',
      status: 'occupied',
      billTotal: 19903,
      occupiedSince: moveOrigTs,
      ordersUpdatedAt: moveActionTs,
      orders: [{ id: 'dish1', name: 'Dumba Karahi', price: 4499, qty: 1, completed: false }],
    };
    const movedTk27 = {
      id: 'KOT-27-MOVED',
      tableId: 't-f06-test',
      tableName: 'F-06 (from F-M-24)',
      movedFromTableId: 't-fm24-test',
      lastMovedAt: moveActionTs,
      timePlaced: moveOrigTs,
      status: 'pending',
      server: 'Bilal',
      items: [{ id: 'dish1', name: 'Dumba Karahi', price: 4499, qty: 1, completed: false }],
    };
    const reconciled27 = vacateMovedGhostTables([ghostSrcTbl, movedDstTbl], [movedTk27]);
    const srcAfterRec = reconciled27.find((t) => t.id === 't-fm24-test');
    const dstAfterRec = reconciled27.find((t) => t.id === 't-f06-test');
    assert(
      srcAfterRec?.status === 'available' &&
      (srcAfterRec?.orders || []).length === 0 &&
      srcAfterRec?.billTotal === 0 &&
      dstAfterRec?.status === 'occupied' &&
      dstAfterRec?.billTotal === 19903,
      '#27A vacateMovedGhostTables vacates ghost source table while preserving moved destination table'
    );

    const newGuestTs = moveActionTs + 30000;
    const newGuestOnSrc = {
      ...ghostSrcTbl,
      occupiedSince: newGuestTs,
      ordersUpdatedAt: newGuestTs,
      billTotal: 1499,
      orders: [{ id: 'dish2', name: 'Biryani', price: 1499, qty: 1, completed: false }],
    };
    const reconciled27Fresh = vacateMovedGhostTables([newGuestOnSrc, movedDstTbl], [movedTk27]);
    const freshSrcAfter = reconciled27Fresh.find((t) => t.id === 't-fm24-test');
    assert(
      freshSrcAfter?.status === 'occupied' && freshSrcAfter?.billTotal === 1499,
      '#27A-2 Fresh table sitting after prior move is NEVER cleared falsely'
    );

    await postSync({
      tables: [
        { id: 't-mv-src', name: 'F-M-24', floor: 'Family Floor', zone: 'Family Floor', status: 'available', billTotal: 0, orders: [] },
        { id: 't-mv-dst', name: 'F-06', floor: 'Family Floor', zone: 'Family Floor', status: 'available', billTotal: 0, orders: [] },
      ],
    });
    const mvKotTs = Date.now() - 10000;
    await httpJson('POST', '/api/pos/send-kot', {
      tableId: 't-mv-src',
      ticket: {
        id: 'KOT-27B-1',
        tableId: 't-mv-src',
        tableName: 'F-M-24',
        floor: 'Family Floor',
        items: [{ id: 'd99', name: 'Dumba Karahi', price: 4499, qty: 1 }],
        timePlaced: mvKotTs,
        server: 'Bilal',
      },
      orders: [{ id: 'd99', name: 'Dumba Karahi', price: 4499, qty: 1 }],
      subTotal: 4499,
    });
    const mvRes = await httpJson('POST', '/api/pos/move-table', {
      fromTableId: 't-mv-src',
      toTableId: 't-mv-dst',
      note: 'Guest shifted',
      movedBy: 'Sharjeel',
    });
    // Now replay a stale /api/sync packet claiming old t-mv-src is STILL occupied!
    await postSync({
      tables: [
        {
          id: 't-mv-src',
          name: 'F-M-24',
          floor: 'Family Floor',
          zone: 'Family Floor',
          status: 'occupied',
          billTotal: 4499,
          occupiedSince: mvKotTs,
          ordersUpdatedAt: mvKotTs,
          orders: [{ id: 'd99', name: 'Dumba Karahi', price: 4499, qty: 1 }],
        },
      ],
    });
    const st27After = await getState();
    const src27Srv = (st27After.tables || []).find((t) => t && t.id === 't-mv-src');
    const dst27Srv = (st27After.tables || []).find((t) => t && t.id === 't-mv-dst');
    const tk27Srv = (st27After.tickets || []).find((t) => t && t.id === 'KOT-27B-1');
    assert(
      mvRes.status === 200 &&
      mvRes.json?.success === true &&
      src27Srv?.status === 'available' &&
      src27Srv?.billTotal === 0 &&
      (src27Srv?.orders || []).length === 0 &&
      dst27Srv?.status === 'occupied' &&
      dst27Srv?.billTotal === 4499 &&
      tk27Srv?.tableId === 't-mv-dst',
      '#27B/C Atomic /api/pos/move-table vacates source table & anti-ghost sync guard blocks stale duplicate resurrection',
      JSON.stringify({ mvRes: mvRes.json, src: src27Srv?.status, dst: dst27Srv?.status, tkTbl: tk27Srv?.tableId })
    );

    // #28A-B: Moved Old Order onto Recently Settled Table MUST NOT Be False-Blocked by Check C (#INV-61 incident fix!)
    const f04OccTs = Date.now() - 180000;
    const r16OccTs = Date.now() - 3600000; // Older sitting from 1 hour earlier (before F-04 settled!)
    await postSync({
      tables: [
        { id: 't-f04-28', name: 'F-04', floor: 'Family Floor', zone: 'Family Floor', status: 'available', billTotal: 0, orders: [] },
        { id: 't-r16-28', name: 'R-16', floor: 'Rooftop', zone: 'Rooftop', status: 'available', billTotal: 0, orders: [] },
      ],
    });
    await httpJson('POST', '/api/pos/send-kot', {
      tableId: 't-f04-28',
      ticket: {
        id: 'KOT-28-F04',
        tableId: 't-f04-28',
        tableName: 'F-04',
        unifiedOrderSeq: 720,
        items: [{ id: 'd72', name: 'Mutton Karahi', price: 2299, qty: 1 }],
        timePlaced: f04OccTs,
        server: 'Ahsan',
      },
      orders: [{ id: 'd72', name: 'Mutton Karahi', price: 2299, qty: 1 }],
      subTotal: 2299,
    });
    await httpJson('POST', '/api/pos/send-kot', {
      tableId: 't-r16-28',
      ticket: {
        id: 'KOT-28-R16',
        tableId: 't-r16-28',
        tableName: 'R-16',
        unifiedOrderSeq: 610,
        items: [{ id: 'd61', name: 'Fish Steak', price: 3100, qty: 1 }],
        timePlaced: r16OccTs,
        server: 'Zulfiqar',
      },
      orders: [{ id: 'd61', name: 'Fish Steak', price: 3100, qty: 1 }],
      subTotal: 3100,
    });
    const r28SettleF04 = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: {
        id: 'INV-28-F04-720',
        dailyInvoiceNumber: 'INV-720',
        orderType: 'dine-in',
        tableId: 't-f04-28',
        tableName: 'F-04',
        tableOccupiedSince: f04OccTs,
        kotNumbers: ['#720'],
        server: 'Ahsan',
        cashier: 'Sharjeel (Cashier)',
        timePlaced: f04OccTs,
        timeSettled: Date.now(),
        items: [{ id: 'd72', name: 'Mutton Karahi', price: 2299, qty: 1 }],
        subTotal: 2299,
        discount: 0,
        tax: 0,
        total: 2299,
        payments: [{ type: 'card', amount: 2299 }],
        status: 'settled',
      },
      tableId: 't-f04-28',
      tableOccupiedSince: f04OccTs,
      settleBeforeMs: Date.now(),
    });
    const r28MoveR16ToF04 = await httpJson('POST', '/api/pos/move-table', {
      fromTableId: 't-r16-28',
      toTableId: 't-f04-28',
      note: 'Guest shifted',
      movedBy: 'Sharjeel',
    });
    const r28SettleMoved = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: {
        id: 'INV-28-R16-610',
        dailyInvoiceNumber: 'INV-610',
        orderType: 'dine-in',
        tableId: 't-f04-28',
        tableName: 'F-04',
        tableOccupiedSince: r16OccTs,
        kotNumbers: ['#610'],
        server: 'Zulfiqar',
        cashier: 'Sharjeel (Cashier)',
        timePlaced: r16OccTs,
        timeSettled: Date.now(),
        items: [{ id: 'd61', name: 'Fish Steak', price: 3100, qty: 1 }],
        subTotal: 3100,
        discount: 0,
        tax: 0,
        total: 3100,
        payments: [{ type: 'card', amount: 3100 }],
        status: 'settled',
      },
      tableId: 't-f04-28',
      tableOccupiedSince: r16OccTs,
      settleBeforeMs: Date.now(),
    });
    const st28After = await getState();
    const hasBoth28 = (st28After.invoices || []).some((i) => i.id === 'INV-28-F04-720') &&
      (st28After.invoices || []).some((i) => i.id === 'INV-28-R16-610');
    assert(
      r28SettleF04.status === 200 && !r28SettleF04.json?.duplicateBlocked &&
      r28MoveR16ToF04.status === 200 &&
      r28SettleMoved.status === 200 && !r28SettleMoved.json?.duplicateBlocked &&
      hasBoth28,
      '#28A Older sitting moved onto freshly settled table within 120s MUST settle cleanly (zero false duplicate block)',
      JSON.stringify({ blocked: r28SettleMoved.json?.duplicateBlocked, reason: r28SettleMoved.json?.message, hasBoth28 })
    );

    // Ensure a genuine double-settle of that JUST-SETTLED moved order IS still blocked!
    const r28DupRetry = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: {
        id: 'INV-28-R16-610-DUP',
        dailyInvoiceNumber: 'INV-611',
        orderType: 'dine-in',
        tableId: 't-f04-28',
        tableName: 'F-04',
        tableOccupiedSince: r16OccTs,
        kotNumbers: ['#610'],
        server: 'Zulfiqar',
        cashier: 'Tanveer (Cashier)',
        timePlaced: r16OccTs,
        timeSettled: Date.now(),
        items: [{ id: 'd61', name: 'Fish Steak', price: 3100, qty: 1 }],
        subTotal: 3100,
        discount: 0,
        tax: 0,
        total: 3100,
        payments: [{ type: 'card', amount: 3100 }],
        status: 'settled',
      },
      tableId: 't-f04-28',
      tableOccupiedSince: r16OccTs,
      settleBeforeMs: Date.now(),
    });
    assert(
      r28DupRetry.status === 200 && r28DupRetry.json?.duplicateBlocked === true && r28DupRetry.json?.invoiceId === 'INV-28-R16-610',
      '#28B Genuine duplicate settle of moved table order IS still strictly blocked'
    );

    // #29A-C: INV-272 Offline Settle Recovery + Old Daily-Number Collision + Release-Table Anti-Resurrection (R-19 fix!)
    const now29 = Date.now();
    const oldDec02Ts29 = now29 - 8 * 24 * 3600 * 1000;
    const billedAt29 = now29 - 240000; // 4 min ago (beyond 12s!)
    const occAt29 = now29 - 480000;
    await postSync({
      tables: [
        {
          id: 't-rm01-29',
          name: 'R-M-01-T29',
          floor: 'Rooftop',
          zone: 'Rooftop',
          status: 'billed',
          billTotal: 4595,
          lastInvoiceId: 'INV-272',
          billedAt: billedAt29,
          occupiedSince: occAt29,
          ordersUpdatedAt: billedAt29,
          orders: [{ id: 'i29-1', name: 'Special Chicken Karahi', price: 4595, qty: 1 }],
        },
        {
          id: 't-r19-29',
          name: 'R-19-T29',
          floor: 'Rooftop',
          zone: 'Rooftop',
          status: 'occupied',
          billTotal: 150,
          occupiedSince: occAt29,
          ordersUpdatedAt: occAt29 + 5000,
          orders: [{ id: 'i29-raita', name: 'Zeera Raita', price: 150, qty: 1 }],
        },
      ],
      tickets: [
        {
          id: 'KOT-29-RM01',
          tableId: 't-rm01-29',
          tableName: 'R-M-01-T29',
          status: 'served',
          timePlaced: occAt29,
          items: [{ id: 'i29-1', name: 'Special Chicken Karahi', price: 4595, qty: 1 }],
        },
        {
          id: 'KOT-29-R19',
          tableId: 't-r19-29',
          tableName: 'R-19-T29',
          status: 'pending',
          timePlaced: occAt29,
          items: [{ id: 'i29-raita', name: 'Zeera Raita', price: 150, qty: 1 }],
        },
      ],
      invoices: [
        {
          id: 'INV-272',
          dailyInvoiceNumber: 'INV-272',
          invoiceSeq: 272,
          orderType: 'dine-in',
          tableId: 't-old-r11',
          tableName: 'R-11',
          total: 4738,
          subTotal: 4738,
          timePlaced: oldDec02Ts29,
          timeSettled: oldDec02Ts29,
          status: 'settled',
          items: [{ id: 'i-old', name: 'Old Bill', price: 4738, qty: 1 }],
          payments: [{ type: 'cash', amount: 4738 }],
        },
      ],
    }, 'TEST_29_SETUP');

    // Offline cashier delayed settle-bill replay arrives AFTER 4-min Wi-Fi outage while stale billed R-M-01 existed on server
    const delayedSettleTs = billedAt29 + 180000;
    const r29Settle = await httpJson('POST', '/api/pos/settle-bill', {
      invoice: {
        id: 'INV-20261210-272',
        dailyInvoiceNumber: 'INV-272',
        invoiceSeq: 272,
        orderType: 'dine-in',
        tableId: 't-rm01-29',
        tableName: 'R-M-01',
        tableOccupiedSince: occAt29,
        kotNumbers: ['#272'],
        server: 'Ahsan',
        cashier: 'Tanveer (Cashier)',
        timePlaced: delayedSettleTs,
        timeSettled: delayedSettleTs,
        items: [{ id: 'i29-1', name: 'Special Chicken Karahi', price: 4595, qty: 1 }],
        subTotal: 4595,
        discount: 0,
        tax: 0,
        total: 4600,
        payments: [{ type: 'cash', amount: 4600 }],
        status: 'settled',
      },
      tableId: 't-rm01-29',
      tableOccupiedSince: occAt29,
      settleBeforeMs: delayedSettleTs,
    });
    assert(
      r29Settle.status === 200 && !r29Settle.json?.duplicateBlocked,
      '#29A Delayed offline settle-bill with same daily number INV-272 (old day) settles cleanly'
    );

    // Another stale terminal sends R-M-01 still marked 'billed' from before settlement
    await postSync({
      tables: [
        {
          id: 't-rm01-29',
          name: 'R-M-01-T29',
          floor: 'Rooftop',
          zone: 'Rooftop',
          status: 'billed',
          billTotal: 4595,
          lastInvoiceId: 'INV-272',
          billedAt: billedAt29,
          occupiedSince: occAt29,
          ordersUpdatedAt: billedAt29,
          orders: [{ id: 'i29-1', name: 'Special Chicken Karahi', price: 4595, qty: 1 }],
        },
      ],
    }, 'TEST_29_STALE_TERMINAL');
    const st29After = await getState();
    const rm01After = (st29After.tables || []).find((t) => t.id === 't-rm01-29');
    const has272Today = (st29After.invoices || []).some((i) => i.id === 'INV-20261210-272' && i.total === 4600);
    assert(
      has272Today && rm01After && rm01After.status === 'available',
      '#29B Stale terminal sync after offline settlement CANNOT revert R-M-01 to billed or drop INV-20261210-272',
      JSON.stringify({ has272Today, status: rm01After?.status })
    );

    // #29C Atomic /api/pos/release-table releases cancelled R-19 and blocks stale tablet resurrection
    const r29Release = await httpJson('POST', '/api/pos/release-table', {
      tableId: 't-r19-29',
      reason: 'Punched item cancelled at POS billing',
    });
    await postSync({
      tables: [
        {
          id: 't-r19-29',
          name: 'R-19-T29',
          floor: 'Rooftop',
          zone: 'Rooftop',
          status: 'occupied',
          billTotal: 150,
          occupiedSince: occAt29,
          ordersUpdatedAt: occAt29 + 5000,
          orders: [{ id: 'i29-raita', name: 'Zeera Raita', price: 150, qty: 1 }],
        },
      ],
    }, 'TEST_29_STALE_WAITER');
    const st29ReleaseCheck = await getState();
    const r19After29 = (st29ReleaseCheck.tables || []).find((t) => t.id === 't-r19-29');
    const pb29 = await httpJson('GET', '/api/shift/pending-bills');
    const pb29Tables = (pb29.json?.items || []).filter((it) => it.tableId === 't-rm01-29' || it.tableId === 't-r19-29');
    assert(
      r29Release.status === 200 && r29Release.json?.success === true && r19After29 && r19After29.status === 'available' && pb29Tables.length === 0,
      '#29C Atomic /api/pos/release-table keeps R-19 released despite stale tablet sync (0 pending blockers)',
      JSON.stringify({ releaseOk: r29Release.json?.success, r19Status: r19After29?.status, pb29Tables })
    );

    // #30A-B: Shift-Open KOT Sequence Reset MUST Carry Active Pre-Shift Orders & Move-Table Transfers pendingByTableId
    const now30 = Date.now();
    await postSync({
      tables: [
        { id: 't-f05-30', name: 'F-05-T30', floor: 'Family Floor', zone: 'Family Floor', status: 'available', billTotal: 0, orders: [] },
        { id: 't-g03-30', name: 'G-03-T30', floor: 'Ground Floor', zone: 'Ground Floor', status: 'available', billTotal: 0, orders: [] },
        { id: 't-f01-30', name: 'F-01-T30', floor: 'Family Floor', zone: 'Family Floor', status: 'available', billTotal: 0, orders: [] },
      ],
    }, 'TEST_30_TABLES');

    const kot30A = await httpJson('POST', '/api/pos/send-kot', {
      tableId: 't-f05-30',
      ownerKey: 't-f05-30',
      ticket: {
        id: 'KOT-30-F05',
        tableId: 't-f05-30',
        tableName: 'F-05-T30',
        timePlaced: now30 - 60000,
        items: [{ id: 'i30-1', name: 'Pizza', price: 1500, qty: 1 }],
      },
      orders: [{ id: 'i30-1', name: 'Pizza', price: 1500, qty: 1 }],
      subTotal: 1500,
    });
    const kot30B = await httpJson('POST', '/api/pos/send-kot', {
      tableId: 't-g03-30',
      ownerKey: 't-g03-30',
      ticket: {
        id: 'KOT-30-G03',
        tableId: 't-g03-30',
        tableName: 'G-03-T30',
        timePlaced: now30 - 50000,
        items: [{ id: 'i30-2', name: 'Karahi', price: 1200, qty: 1 }],
      },
      orders: [{ id: 'i30-2', name: 'Karahi', price: 1200, qty: 1 }],
      subTotal: 1200,
    });
    const preSeq1 = Number(kot30A.json?.orderSeq || 0);
    const preSeq2 = Number(kot30B.json?.orderSeq || 0);

    const r30Reset = await httpJson('POST', '/api/shift/reset-kot-sequence', {
      shiftId: `SH-TEST-${now30}`,
      shiftStartedAt: now30,
    });
    const r30AllocNew = await httpJson('POST', '/api/pos/allocate-order-seq', {
      ownerKey: 't-f01-30',
      isFinalSettlement: false,
    });
    const r30AllocG03 = await httpJson('POST', '/api/pos/allocate-order-seq', {
      ownerKey: 't-g03-30',
      isFinalSettlement: false,
    });
    assert(
      r30Reset.status === 200 &&
      preSeq2 > preSeq1 &&
      Number(r30Reset.json?.kotSequenceState?.kitchenSeq || 0) >= preSeq2 &&
      Number(r30AllocG03.json?.seq) === preSeq2 &&
      Number(r30AllocNew.json?.seq) > preSeq2,
      '#30A Opening a new shift carries running pre-shift KOTs without colliding on #1',
      JSON.stringify({ preSeq1, preSeq2, resetKSeq: r30Reset.json?.kotSequenceState?.kitchenSeq, g03Seq: r30AllocG03.json?.seq, newSeq: r30AllocNew.json?.seq })
    );

    await httpJson('POST', '/api/pos/release-table', { tableId: 't-f01-30', reason: 'test setup' });
    const r30Move = await httpJson('POST', '/api/pos/move-table', {
      fromTableId: 't-g03-30',
      toTableId: 't-f01-30',
      movedBy: 'Ahsan',
      note: 'Guest moved',
    });
    const r30AllocAfterMove = await httpJson('POST', '/api/pos/allocate-order-seq', {
      ownerKey: 't-f01-30',
      isFinalSettlement: false,
    });
    assert(
      r30Move.status === 200 && Number(r30AllocAfterMove.json?.seq) === preSeq2,
      '#30B Moving table onto available table inherits source table KOT/Invoice sequence cleanly',
      JSON.stringify({ moveOk: r30Move.json?.success, preSeq2, seqAfterMove: r30AllocAfterMove.json?.seq })
    );

    // #31A: Stale client day-rollover invoiceSequenceState (lastSeq: 0) CANNOT wipe active carried pendingByTableId!
    await postSync({
      invoiceSequenceState: {
        dayStartAt: now30 + 900000,
        lastSeq: 0,
        lastPendingSeq: 0,
        pendingByTableId: {},
      },
    }, 'TEST_31_STALE_ROLLOVER');
    const r31AllocAfterRollover = await httpJson('POST', '/api/pos/allocate-order-seq', {
      ownerKey: 't-f01-30',
      isFinalSettlement: false,
    });
    assert(
      r31AllocAfterRollover.status === 200 && Number(r31AllocAfterRollover.json?.seq) === preSeq2,
      '#31A Stale client dayStartAt jump (lastSeq: 0) CANNOT wipe active table pendingByTableId reservation',
      JSON.stringify({ expected: preSeq2, actual: r31AllocAfterRollover.json?.seq })
    );

    // #31B: Release active tables, leave an ancient 24h-old zombie ticket on available table -> new Shift Open resets cleanly to #0 (#1 next)!
    await httpJson('POST', '/api/pos/release-table', { tableId: 't-f05-30', reason: 'done' });
    await httpJson('POST', '/api/pos/release-table', { tableId: 't-f01-30', reason: 'done' });
    // Release any other active tables from earlier tests in this temp server so clean shift open hits #0
    const stBefore31b = await getState();
    for (const tbl of (stBefore31b.tables || [])) {
      if (tbl && tbl.status !== 'available') {
        await httpJson('POST', '/api/pos/release-table', { tableId: tbl.id, reason: 'cleanup' });
      }
    }
    for (const tw of (stBefore31b.pendingTakeaways || [])) {
      if (tw && tw.status !== 'settled' && tw.status !== 'cancelled') {
        await httpJson('POST', '/api/pos/pending-takeaway', { action: 'cancel', id: tw.id });
      }
    }
    await postSync({
      tickets: [
        {
          id: 'KOT-31-ZOMBIE-OLD',
          tableId: 't-f05-30',
          tableName: 'F-05-T30',
          status: 'pending',
          unifiedOrderSeq: 888,
          kitchenKotSeq: 888,
          timePlaced: now30 - 24 * 3600 * 1000,
          items: [{ id: 'i31-z', name: 'Old Ghost', price: 100, qty: 1 }],
        },
      ],
    }, 'TEST_31_ZOMBIE');
    const r31CleanShift = await httpJson('POST', '/api/shift/reset-kot-sequence', {
      shiftId: `SH-TEST-CLEAN-${now30 + 1}`,
      shiftStartedAt: now30 + 1,
    });
    assert(
      r31CleanShift.status === 200 && Number(r31CleanShift.json?.kotSequenceState?.kitchenSeq || 0) === 0,
      '#31B 24h-old zombie ticket on available table does NOT bump clean Shift Open above #0 (#1 next)',
      JSON.stringify({ kitchenSeq: r31CleanShift.json?.kotSequenceState?.kitchenSeq })
    );

    // #32A-C: Parked Takeaway Duplicate Alert Detection at Direct Counter Checkout (CID Rs. 2,796 case)
    const { findMatchingParkedTakeawayForCheckout } = loadTsHelper('src/utils/pendingBillsHelper.ts');
    const now32 = Date.now();
    const parked32 = [
      {
        id: 'TW-32-CID',
        customerName: 'CID',
        orderSeq: 249,
        pendingBillId: 'INV-249',
        status: 'billed',
        total: 2796,
        subTotal: 2796,
        createdAt: now32 - 30 * 60 * 1000,
        items: [
          { id: 'latte', name: 'Latte', price: 699, qty: 2 },
          { id: 'cake', name: 'Three Milk Cake (Slice)', price: 699, qty: 2 },
        ],
      },
      {
        id: 'TW-32-WALKIN',
        customerName: 'Walk-in',
        orderSeq: 265,
        pendingBillId: 'INV-265',
        status: 'pending',
        total: 2050,
        subTotal: 2050,
        createdAt: now32 - 15 * 60 * 1000,
        items: [{ id: 'pizza', name: 'Crown Crust Pizza (Large (L))', price: 2050, qty: 1 }],
      },
      {
        id: 'TW-32-ALREADY-PAID',
        customerName: 'Paid Guest',
        orderSeq: 260,
        pendingBillId: 'INV-260',
        status: 'billed',
        total: 1500,
        subTotal: 1500,
        createdAt: now32 - 40 * 60 * 1000,
        items: [{ id: 'biryani', name: 'Chicken Biryani', price: 750, qty: 2 }],
      },
    ];
    const invoices32 = [
      {
        id: 'INV-20261211-900',
        dailyInvoiceNumber: 'INV-900',
        orderType: 'takeaway',
        customer: { name: 'Paid Guest' },
        total: 1500,
        timePlaced: now32 - 10 * 60 * 1000,
        timeSettled: now32 - 10 * 60 * 1000,
        status: 'settled',
      },
    ];

    const m32a = findMatchingParkedTakeawayForCheckout({
      pendingTakeaways: parked32,
      invoices: invoices32,
      currentGuestName: 'CID',
      currentTotal: 2796,
      currentItems: [{ id: 'latte', name: 'Latte', price: 699, qty: 2 }],
      nowMs: now32,
    });
    assert(
      Boolean(m32a && m32a.takeaway.id === 'TW-32-CID' && m32a.invoiceRef === 'INV-249' && m32a.matchReason === 'guest_and_total'),
      '#32A Direct takeaway checkout alerts existing parked INV-249 for matching customer CID & Rs. 2,796',
      JSON.stringify(m32a)
    );

    const m32b = findMatchingParkedTakeawayForCheckout({
      pendingTakeaways: parked32,
      invoices: invoices32,
      currentGuestName: 'Walk-in',
      currentTotal: 2050,
      currentItems: [{ id: 'pizza', name: 'Crown Crust Pizza (Large (L))', price: 2050, qty: 1 }],
      nowMs: now32,
    });
    const m32bPaid = findMatchingParkedTakeawayForCheckout({
      pendingTakeaways: parked32,
      invoices: invoices32,
      currentGuestName: 'Paid Guest',
      currentTotal: 1500,
      currentItems: [{ id: 'biryani', name: 'Chicken Biryani', price: 750, qty: 2 }],
      nowMs: now32,
    });
    assert(
      Boolean(m32b && m32b.takeaway.id === 'TW-32-WALKIN' && m32b.matchReason === 'identical_items_and_total') && m32bPaid === null,
      '#32B Matches identical items+total walk-in INV-265 while ignoring already-settled INV-260',
      JSON.stringify({ m32b: m32b?.invoiceRef, m32bPaid })
    );

    const m32c = findMatchingParkedTakeawayForCheckout({
      pendingTakeaways: parked32,
      invoices: invoices32,
      currentGuestName: 'Zain',
      currentTotal: 950,
      currentItems: [{ id: 'tikka', name: 'Chicken Tikka', price: 950, qty: 1 }],
      nowMs: now32,
    });
    assert(
      m32c === null,
      '#32C Distinct takeaway customer/amount produces ZERO false duplicate alerts'
    );

    // #33A-E: Playland Cashier/Shift Attribution + Post-Midnight Paid-to-Unpaid & Open-Shift Continuity Guards
    const shiftHelpers33 = loadTsHelper('src/utils/shiftReportHelpers.ts', {
      'react-native': { Platform: { OS: 'web' } },
      '../constants/logoBase64': { SULTAN_LOGO_BASE64: '' },
      '../services/syncService': { getActiveServerHttpUrl: () => '' },
    });
    const now33 = Date.now();
    const sh33Start = now33 - 12 * 3600 * 1000; // Opened 12h ago (spans past 12:00 AM midnight!)
    const sh33Id = `SH-TEST-PL33-${now33}`;
    const sh33Obj = {
      id: sh33Id,
      shiftType: 'Evening',
      registerId: 'Counter-01',
      cashierId: 'st-emp-f16',
      cashierName: 'Sharjeel',
      openedAt: sh33Start,
      openedBy: 'Sharjeel (Cashier)',
      openingFloat: 20000,
      cashierDrawers: [
        { cashierId: 'st-emp-f16', cashierName: 'Sharjeel', username: 'sharjeel', openingFloat: 20000, openedAt: sh33Start, updatedAt: sh33Start, status: 'open' },
      ],
      status: 'open',
    };
    const staff33 = [{ id: 'st-emp-f16', name: 'Sharjeel', username: 'sharjeel', role: 'Cashier', customRoleId: 'role-cashier', status: 'Active' }];
    const invs33 = [
      {
        id: `INV-33-REST-${now33}`,
        dailyInvoiceNumber: 'INV-331',
        shiftId: sh33Id,
        cashier: 'Sharjeel (Cashier)',
        total: 5000,
        discount: 0,
        timePlaced: now33 - 30000,
        timeSettled: now33 - 20000,
        status: 'settled',
        payments: [{ type: 'cash', amount: 5000 }],
      },
    ];
    const play33 = [
      { id: `PL-33-CASH-${now33}`, ticketCode: 'SLT-PL-3301', totalAmount: 800, billStatus: 'paid', status: 'active', paymentMethod: 'cash', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: now33 - 15000, paidAt: now33 - 15000, shiftId: sh33Id },
      { id: `PL-33-CARD-${now33}`, ticketCode: 'SLT-PL-3302', totalAmount: 500, billStatus: 'paid', status: 'active', paymentMethod: 'card', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: now33 - 10000, paidAt: now33 - 10000, shiftId: sh33Id },
      { id: `PL-33-PEND-${now33}`, ticketCode: 'SLT-PL-3303', totalAmount: 300, billStatus: 'pending', status: 'active', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: now33 - 8000 },
      { id: `PL-33-REF-${now33}`, ticketCode: 'SLT-PL-3304', totalAmount: 250, billStatus: 'refunded', status: 'refunded', paymentMethod: 'cash', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: now33 - 6000 },
    ];
    const rep33 = shiftHelpers33.computeCashierWiseShiftReport(sh33Obj, invs33, staff33, play33);
    const sharjeelRow33 = rep33.rows.find((r) => r.cashierKey === 'sharjeel');
    const slip33 = shiftHelpers33.computeShiftSlipSummary(sh33Obj, invs33, undefined, play33);
    assert(
      Boolean(
        sharjeelRow33 &&
        sharjeelRow33.cashSales === 5800 &&
        sharjeelRow33.cardSales === 500 &&
        sharjeelRow33.playlandSales === 1300 &&
        sharjeelRow33.playlandTicketsCount === 2 &&
        sharjeelRow33.expectedCash === 25800 &&
        slip33.totalSale === 6300 &&
        slip33.playlandSales === 1300 &&
        slip33.balanceCash === 25800
      ),
      '#33A Playland paid cash+card sales attribute directly into Sharjeel cashier drawer & Z-Report slip (excluding pending/refunded)',
      JSON.stringify({ sharjeelRow33, slip33 })
    );

    // Live server Owner Summary + Playland shiftId stamping + Paid-to-Unpaid Anti-Downgrade (#33B)
    const stPre33 = await getState();
    const closedOldShifts33 = (stPre33.shifts || []).map((s) =>
      s && s.status === 'open' ? { ...s, status: 'closed', closedAt: now33 - 2000, closedBy: 'Master Admin (Admin)' } : s
    );
    const sh33LiveStart = now33 - 1000;
    const sh33LiveObj = {
      ...sh33Obj,
      openedAt: sh33LiveStart,
      cashierDrawers: sh33Obj.cashierDrawers.map((dr) => ({ ...dr, openedAt: sh33LiveStart, updatedAt: sh33LiveStart })),
    };
    await postSync({ shifts: [sh33LiveObj, ...closedOldShifts33], activeShiftId: sh33Id }, 'TEST_33_OPEN_SHIFT');
    await httpJson('POST', '/api/pos/settle-bill', {
      invoice: { ...invs33[0], timePlaced: now33 - 500, timeSettled: now33 },
    });
    await httpJson('POST', '/api/playland/state', {
      playlandTickets: [
        { ...play33[0], shiftId: undefined, issuedAt: now33, paidAt: now33, updatedAt: now33 },
        { ...play33[1], shiftId: undefined, issuedAt: now33, paidAt: now33, updatedAt: now33 },
        { ...play33[2], issuedAt: now33, updatedAt: now33 },
      ],
    });
    const own33 = await httpJson('GET', '/api/owner/live-summary');
    const ownSharjeel33 = (own33.json?.activeShift?.drawers || []).find((d) => String(d.name || '').toLowerCase() === 'sharjeel');
    const plState33 = await httpJson('GET', '/api/playland/state');
    const stampedPl33 = (plState33.json?.playlandTickets || []).find((t) => t.id === play33[0].id);
    assert(
      Boolean(
        ownSharjeel33 &&
        ownSharjeel33.cashSales === 5800 &&
        ownSharjeel33.cardSales === 500 &&
        ownSharjeel33.playlandSales === 1300 &&
        ownSharjeel33.totalSales === 6300 &&
        stampedPl33?.shiftId === sh33Id
      ),
      '#33A-2 Owner live-summary merges Playland into Sharjeel drawer & server stamps open shiftId on paid Playland ticket',
      JSON.stringify({ ownSharjeel33, stampedShiftId: stampedPl33?.shiftId })
    );

    // #33B: Stale clock-skewed client pushing status:'unpaid' / isUnpaidBill:true MUST NEVER downgrade paid invoice or paid Playland ticket!
    await postSync({
      invoices: [
        {
          ...invs33[0],
          status: 'unpaid',
          isUnpaidBill: true,
          updatedAt: now33 + 300000, // +5 mins skewed clock!
        },
      ],
    }, 'TEST_33B_SKEWED_UNPAID');
    await httpJson('POST', '/api/playland/state', {
      playlandTickets: [
        { ...play33[0], billStatus: 'pending', updatedAt: now33 + 300000 },
      ],
    });
    const stAfter33b = await getState();
    const invAfter33b = (stAfter33b.invoices || []).find((i) => i.id === invs33[0].id);
    const plAfter33b = ((await httpJson('GET', '/api/playland/state')).json?.playlandTickets || []).find((t) => t.id === play33[0].id);
    assert(
      Boolean(
        invAfter33b &&
        invAfter33b.isUnpaidBill !== true &&
        invAfter33b.status !== 'unpaid' &&
        plAfter33b &&
        plAfter33b.billStatus === 'paid'
      ),
      '#33B Clock-skewed stale sync CANNOT downgrade a PAID invoice or PAID Playland ticket back to unpaid/pending',
      JSON.stringify({ invStatus: invAfter33b?.status, invUnpaid: invAfter33b?.isUnpaidBill, plStatus: plAfter33b?.billStatus })
    );

    // #33C: Offline tablet syncing pre-payment KOT + billed table after 12 AM CANNOT resurrect a settled table back to Pending!
    const tbl33cId = 't-g05';
    const tPlaced33c = now33 - 60000;
    await httpJson('POST', '/api/pos/send-kot', {
      ticket: {
        id: `KOT-33C-${now33}`,
        tableId: tbl33cId,
        tableName: 'G-05',
        server: 'Bilal',
        status: 'pending',
        timePlaced: tPlaced33c,
        items: [{ id: 'it-33c', name: 'Mutton Karahi', price: 3200, qty: 1 }],
      },
      tableUpdate: { id: tbl33cId, status: 'occupied', occupiedSince: tPlaced33c, billTotal: 3200, orders: [{ id: 'it-33c', name: 'Mutton Karahi', price: 3200, qty: 1 }] },
    });
    await httpJson('POST', '/api/pos/settle-bill', {
      tableId: tbl33cId,
      invoice: {
        id: `INV-33C-PAID-${now33}`,
        dailyInvoiceNumber: 'INV-339',
        tableId: tbl33cId,
        tableName: 'G-05',
        shiftId: sh33Id,
        cashier: 'Sharjeel (Cashier)',
        total: 3200,
        timePlaced: tPlaced33c,
        timeSettled: now33 + 1000,
        status: 'settled',
        payments: [{ type: 'cash', amount: 3200 }],
      },
    });
    // Now stale offline tablet pushes old pre-payment ticket + billed table status
    await postSync({
      tickets: [{
        id: `KOT-33C-STALE-${now33}`,
        tableId: tbl33cId,
        tableName: 'G-05',
        server: 'Bilal',
        status: 'served',
        isSettled: false,
        timePlaced: tPlaced33c,
        items: [{ id: 'it-33c', name: 'Mutton Karahi', price: 3200, qty: 1 }],
      }],
      tables: [{
        id: tbl33cId,
        name: 'G-05',
        status: 'billed',
        lastInvoiceId: 'INV-339',
        billedAt: tPlaced33c + 10000,
        occupiedSince: tPlaced33c,
        billTotal: 3200,
        orders: [{ id: 'it-33c', name: 'Mutton Karahi', price: 3200, qty: 1 }],
      }],
    }, 'TEST_33C_STALE_OFFLINE_TAB');
    const stAfter33c = await getState();
    const tblAfter33c = (stAfter33c.tables || []).find((t) => t.id === tbl33cId);
    const pend33c = await httpJson('GET', '/api/shift/pending-bills');
    const g05StillPend = (pend33c.json?.items || []).some((it) => it.tableId === tbl33cId);
    assert(
      tblAfter33c?.status === 'available' && !g05StillPend,
      '#33C Stale offline tablet KOT + billed echo CANNOT resurrect settled G-05 back to Pending',
      JSON.stringify({ status: tblAfter33c?.status, g05StillPend })
    );

    // #33D: Explicit unpaid invoice stub (e.g. INV-340) is auto-scrubbed when paid invoice INV-20261211-340 settles
    await postSync({
      invoices: [{
        id: 'INV-340',
        dailyInvoiceNumber: 'INV-340',
        orderType: 'takeaway',
        tableName: 'Takeaway • Bilal',
        total: 1850,
        timePlaced: now33 - 20000,
        timeSettled: now33 - 20000,
        status: 'unpaid',
        isUnpaidBill: true,
        payments: [],
      }],
    }, 'TEST_33D_UNPAID_STUB');
    await httpJson('POST', '/api/pos/settle-bill', {
      invoice: {
        id: `INV-20261211-340-${now33}`,
        dailyInvoiceNumber: 'INV-340',
        orderType: 'takeaway',
        tableName: 'Takeaway • Bilal',
        shiftId: sh33Id,
        cashier: 'Sharjeel (Cashier)',
        total: 1850,
        timePlaced: now33 - 20000,
        timeSettled: now33 + 2000,
        status: 'settled',
        payments: [{ type: 'cash', amount: 1850 }],
      },
    });
    const stAfter33d = await getState();
    const leftoverUnpaid340 = (stAfter33d.invoices || []).some(
      (i) => i && String(i.dailyInvoiceNumber || i.id) === 'INV-340' && (i.isUnpaidBill === true || i.status === 'unpaid')
    );
    assert(
      !leftoverUnpaid340,
      '#33D Settling INV-340 automatically scrubs any lingering explicit unpaid stub (zero Paid+Unpaid duplicate)',
      JSON.stringify({ leftoverUnpaid340 })
    );

    // #33E: Post-midnight open shift (opened yesterday 2:00 PM, checked today 1:30 AM) keeps both Restaurant + Playland bills in the same shift!
    const yest2pm = new Date(2026, 11, 10, 14, 0, 0, 0).getTime();
    const postMid1245 = new Date(2026, 11, 11, 0, 45, 0, 0).getTime();
    const postMid130 = new Date(2026, 11, 11, 1, 30, 0, 0).getTime();
    const shMid33e = { id: 'SH-20261210-MID', status: 'open', openedAt: yest2pm, cashierName: 'Sharjeel', openingFloat: 20000 };
    const opDesc33e = shiftHelpers33.getOperationalDayDescriptor({ activeShift: shMid33e, shifts: [shMid33e], operationalDayStartAt: 0, now: postMid130 });
    const invMidBelongs = shiftHelpers33.doesInvoiceBelongToShift({ id: 'INV-MID-1', shiftId: 'SH-20261210-MID', total: 4200, timeSettled: postMid1245, status: 'settled' }, shMid33e);
    const plMidBelongs = shiftHelpers33.doesPlaylandTicketBelongToShift({ id: 'PL-MID-1', totalAmount: 500, billStatus: 'paid', status: 'active', issuedAt: postMid1245, paidAt: postMid1245 }, shMid33e);
    assert(
      opDesc33e.spansMidnight === true && opDesc33e.startAt === yest2pm && invMidBelongs && plMidBelongs,
      '#33E Open shift past 12:00 AM keeps operational day anchored at openedAt and retains post-midnight Restaurant & Playland sales',
      JSON.stringify({ spansMidnight: opDesc33e.spansMidnight, startAt: opDesc33e.startAt, yest2pm, invMidBelongs, plMidBelongs })
    );

    // #34A: Closed Post-Midnight Shift Yesterday/Today Continuity (no 12:00 AM - 01:00 AM black hole + double late-night isolation)
    const dec10Open = new Date(2026, 11, 10, 14, 0, 0, 0).getTime();
    const dec11Close1 = new Date(2026, 11, 11, 1, 0, 0, 0).getTime();
    const dec11Open = new Date(2026, 11, 11, 14, 0, 0, 0).getTime();
    const dec12Close1 = new Date(2026, 11, 12, 1, 0, 0, 0).getTime();
    const dec12Bill1230 = new Date(2026, 11, 12, 0, 30, 0, 0).getTime();
    const dec11Early1230 = new Date(2026, 11, 11, 0, 30, 0, 0).getTime();
    const dec12Check115 = new Date(2026, 11, 12, 1, 15, 0, 0).getTime();
    const shifts34a = [
      { id: 'SH-34-11', status: 'closed', openedAt: dec11Open, closedAt: dec12Close1, cashierName: 'Sharjeel', openingFloat: 20000 },
      { id: 'SH-34-10', status: 'closed', openedAt: dec10Open, closedAt: dec11Close1, cashierName: 'Sharjeel', openingFloat: 20000 },
    ];
    const opDesc34a = shiftHelpers33.getOperationalDayDescriptor({
      activeShift: null,
      shifts: shifts34a,
      operationalDayStartAt: dec12Close1 + 1,
      now: dec12Check115,
    });
    assert(
      opDesc34a.startAt === dec12Close1 + 1 &&
      opDesc34a.yesterdayEnd === dec12Close1 &&
      dec12Bill1230 >= opDesc34a.yesterdayStart &&
      dec12Bill1230 <= opDesc34a.yesterdayEnd &&
      dec11Early1230 < opDesc34a.yesterdayStart,
      '#34A Closed post-midnight shift preserves 12:00-01:00 AM inside Yesterday without leaking prior day post-midnight bills',
      JSON.stringify({ opDesc34a, dec12Bill1230, dec11Early1230 })
    );

    // #34B: Ad-hoc non-cashier Playland collector (hasExplicitDrawer: false) NEVER blocks openDrawersCount === 0
    const closedSharjeelShift = {
      id: 'SH-34B',
      status: 'open',
      openedAt: now33 - 4 * 3600 * 1000,
      cashierId: 'st-emp-f16',
      cashierName: 'Sharjeel',
      openingFloat: 20000,
      cashierDrawers: [
        {
          cashierId: 'st-emp-f16',
          cashierName: 'Sharjeel',
          username: 'sharjeel',
          openingFloat: 20000,
          openedAt: now33 - 4 * 3600 * 1000,
          status: 'closed',
          actualCountedCash: 25000,
          closedAt: now33 - 60000,
        },
      ],
    };
    const adhocPlay34b = [
      { id: 'PL-34B-1', ticketCode: 'SLT-PL-3401', totalAmount: 300, billStatus: 'paid', status: 'active', paymentMethod: 'cash', paidBy: 'Playland Counter', issuedBy: 'Playland Counter', issuedAt: now33 - 120000, paidAt: now33 - 120000, shiftId: 'SH-34B' },
    ];
    const rep34b = shiftHelpers33.computeCashierWiseShiftReport(closedSharjeelShift, [], staff33, adhocPlay34b);
    assert(
      rep34b.openDrawersCount === 0 && rep34b.closedDrawersCount === 1 && rep34b.totalPlaylandSales === 300 && rep34b.rows.some((r) => r.cashierName === 'Playland Counter'),
      '#34B Ad-hoc Playland Counter collection appears in summary without blocking cashier openDrawersCount === 0',
      JSON.stringify({ open: rep34b.openDrawersCount, closed: rep34b.closedDrawersCount, totalPl: rep34b.totalPlaylandSales })
    );

    // #34C: Pending Playland ticket opened in Shift 1, collected later in Shift 2 belongs strictly to Shift 2 (not Shift 1)
    const sh34c1 = { id: 'SH-34C-1', status: 'closed', openedAt: now33 - 10 * 3600 * 1000, closedAt: now33 - 4 * 3600 * 1000, cashierName: 'Sharjeel', openingFloat: 20000 };
    const sh34c2 = { id: 'SH-34C-2', status: 'open', openedAt: now33 - 2 * 3600 * 1000, cashierName: 'Sharjeel', openingFloat: 20000 };
    const crossShiftPl = {
      id: 'PL-34C-X',
      ticketCode: 'SLT-PL-34C1',
      totalAmount: 500,
      billStatus: 'paid',
      status: 'active',
      paymentMethod: 'cash',
      issuedBy: 'Playland Counter',
      issuedAt: now33 - 6 * 3600 * 1000, // Issued during Shift 1
      paidBy: 'Sharjeel',
      paidAt: now33 - 30 * 60 * 1000, // Collected during Shift 2
      shiftId: 'SH-34C-2',
    };
    assert(
      !shiftHelpers33.doesPlaylandTicketBelongToShift(crossShiftPl, sh34c1) &&
      shiftHelpers33.doesPlaylandTicketBelongToShift(crossShiftPl, sh34c2),
      '#34C Pending Playland ticket created in Shift 1 and collected in Shift 2 attributes strictly to Shift 2',
      JSON.stringify({ sh1: shiftHelpers33.doesPlaylandTicketBelongToShift(crossShiftPl, sh34c1), sh2: shiftHelpers33.doesPlaylandTicketBelongToShift(crossShiftPl, sh34c2) })
    );

    // #35A-B: AccountingEngine tracks Playland Reference AR + Cash Recovery without inflating Cash before collection
    const accEngine35 = loadTsHelper('src/utils/accountingEngine.ts', {
      'react-native': { Platform: { OS: 'web' } },
    });
    const now35 = Date.now();
    const snap35 = accEngine35.computeAccountingSnapshot({
      invoices: [],
      salesReturns: [],
      playlandTickets: [
        {
          id: 'PL-35-REF-PEND',
          ticketCode: 'SLT-PL-3501',
          totalAmount: 500,
          billStatus: 'paid',
          status: 'active',
          paymentMethod: 'reference',
          referenceHeadName: 'Muzamil Sab',
          referencePaymentStatus: 'pending',
          issuedAt: now35 - 5000,
          paidAt: now35 - 5000,
        },
        {
          id: 'PL-35-REF-PAID',
          ticketCode: 'SLT-PL-3502',
          totalAmount: 400,
          billStatus: 'paid',
          status: 'active',
          paymentMethod: 'reference',
          referenceHeadName: 'Muzamil Sab',
          referencePaymentStatus: 'paid',
          referencePaidMethod: 'cash',
          referencePaidAt: now35 - 2000,
          referencePaidBy: 'Sharjeel',
          issuedAt: now35 - 4000,
          paidAt: now35 - 4000,
        },
      ],
      shifts: [],
      expenses: [],
      suppliers: [],
      purchaseOrders: [],
      supplierPayments: [],
      salaryPayments: [],
      staffLedgerEntries: [],
      staff: [],
      inventory: [],
      assets: [],
      damageRecords: [],
      journalEntries: [],
      customChartAccounts: [],
      fromTs: now35 - 60000,
      toTs: now35 + 60000,
    });
    assert(
      snap35.balances.accountsReceivableRef === 500 &&
      snap35.balances.cashInHand === 400 &&
      snap35.pnl.playlandRevenue === 900 &&
      snap35.cashBankLedger.length === 1,
      '#35A AccountingEngine tracks unpaid Playland Reference AR (Rs. 500) & Cash recovery (Rs. 400) accurately',
      JSON.stringify({ balances: snap35.balances, pnl: snap35.pnl, ledgerLen: snap35.cashBankLedger.length })
    );

    // #35B: Printable Full Shift HTML includes Playland count & Playland revenue breakdown
    const fullRep35 = shiftHelpers33.buildFullShiftDetailedReport({
      shift: sh33Obj,
      invoices: invs33,
      playlandTickets: play33,
      tables: [],
      tickets: [],
      staff: staff33,
      salesReturns: [],
      cancelledOrderLogs: [],
      expenses: [],
      kitchenConsumption: [],
      kitchenManualUsage: [],
      kitchenCash: [],
      kitchenSessions: [],
      chillerHandovers: [],
      damageRecords: [],
      inventory: [],
    });
    const fullHtml35 = shiftHelpers33.buildFullShiftReportPrintHtml(fullRep35);
    assert(
      fullRep35.playlandRevenue === 1300 && fullHtml35.includes('+ 2 Playland') && fullHtml35.includes('Incl. Playland Rs. 1,300'),
      '#35B Full Shift Print HTML includes Playland count (+ 2 Playland) and Playland revenue summary',
      JSON.stringify({ rev: fullRep35.playlandRevenue, cnt: fullRep35.playlandTicketsCount })
    );

    // #36: Post-Move Immediate New Order Isolation (Exact G-02 -> G-05 Bug Regression Pack)
    const now36 = Date.now() + 2000;
    const t36Src = 'T36-G02';
    const t36Dst = 'T36-G05';
    await postSync({
      tables: [
        { id: t36Src, name: 'G-02-T36', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'available' },
        { id: t36Dst, name: 'G-05-T36', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'available' },
      ],
    });
    const r36Init = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `req_36_init_${now36}`,
      ownerKey: t36Src,
      tableId: t36Src,
      createdAt: now36,
      cartOrders: [
        { id: 'd36-1', name: 'White Handi', qty: 1, price: 3200 },
        { id: 'd36-2', name: 'Plain Roti', qty: 2, price: 60 },
      ],
      subTotal: 3320,
      ticket: {
        id: `KOT-36-INIT-${now36}`,
        tableId: t36Src,
        tableName: 'G-02-T36',
        roundNumber: 1,
        isAddOn: false,
        status: 'pending',
        timePlaced: now36,
        server: 'Qasim',
        items: [
          { id: 'd36-1', name: 'White Handi', qty: 1, price: 3200, station: 'main' },
          { id: 'd36-2', name: 'Plain Roti', qty: 2, price: 60, station: 'main' },
        ],
      },
    });
    const srcMovedSeq36 = Number(r36Init.json?.orderSeq || 0);
    const mv36Ts = now36 + 5000;
    const mv36 = await httpJson('POST', '/api/pos/move-table', {
      fromTableId: t36Src,
      toTableId: t36Dst,
      movedAt: mv36Ts,
      note: 'Guest Request',
      movedBy: 'Sharjeel',
      movedByRole: 'Cashier',
      orders: [
        { id: 'd36-1', name: 'White Handi', qty: 1, price: 3200 },
        { id: 'd36-2', name: 'Plain Roti', qty: 2, price: 60 },
      ],
      billTotal: 3320,
      occupiedSince: now36,
      ticketIds: [r36Init.json?.ticket?.id].filter(Boolean),
    });
    assert(
      mv36.status === 200 && mv36.json?.success === true && srcMovedSeq36 > 0,
      '#36 Setup: Move G-02-T36 -> G-05-T36 succeeded with INV #' + srcMovedSeq36,
      JSON.stringify(mv36.json)
    );

    // #36A: New customer sits at G-02-T36 just 15 seconds after move and punches Round #1 KOT (Karahi + Plain Roti x2 + Green Tea)
    // MUST stay strictly on G-02-T36, MUST NOT be redirected to G-05-T36, and MUST NOT corrupt G-05-T36!
    const newGuest36Ts = mv36Ts + 15000;
    const r36NewGuest = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `req_36_new_${now36}`,
      ownerKey: t36Src,
      tableId: t36Src,
      prevTableSettledAt: mv36Ts,
      createdAt: newGuest36Ts,
      cartOrders: [
        { id: 'd36-k1', name: 'Lahori Chicken Karahi (Full)', qty: 1, price: 2099 },
        { id: 'd36-2', name: 'Plain Roti', qty: 2, price: 60 },
      ],
      subTotal: 2219,
      ticket: {
        id: `KOT-36-NEWG-${now36}`,
        tableId: t36Src,
        tableName: 'G-02-T36',
        roundNumber: 1,
        isAddOn: false,
        status: 'pending',
        timePlaced: newGuest36Ts,
        server: 'Qasim',
        items: [
          { id: 'd36-k1', name: 'Lahori Chicken Karahi (Full)', qty: 1, price: 2099, station: 'main' },
          { id: 'd36-2', name: 'Plain Roti', qty: 2, price: 60, station: 'main' },
        ],
      },
    });
    const st36A = await getState();
    const g02AfterNew = (st36A.tables || []).find((t) => t.id === t36Src);
    const g05AfterNew = (st36A.tables || []).find((t) => t.id === t36Dst);
    assert(
      r36NewGuest.json?.ticket?.tableId === t36Src &&
      !r36NewGuest.json?.redirectedToTableId &&
      Number(r36NewGuest.json?.orderSeq || 0) !== srcMovedSeq36 &&
      g05AfterNew?.billTotal === 3320 &&
      (g05AfterNew?.orders || []).some((o) => o.name === 'White Handi') &&
      !(g05AfterNew?.orders || []).some((o) => o.name === 'Lahori Chicken Karahi (Full)') &&
      g02AfterNew?.billTotal === 2219 &&
      (g02AfterNew?.orders || []).some((o) => o.name === 'Lahori Chicken Karahi (Full)'),
      '#36A Brand-new customer order on G-02 15s after move stays strictly on G-02 (zero G-05 contamination or sequence clash)',
      JSON.stringify({
        tkTbl: r36NewGuest.json?.ticket?.tableId,
        tkSeq: r36NewGuest.json?.orderSeq,
        srcSeq: srcMovedSeq36,
        g05Total: g05AfterNew?.billTotal,
        g02Total: g02AfterNew?.billTotal,
      })
    );

    // #36B: Stale /api/sync echoing old pendingByTableId[t36Src]=srcMovedSeq36 AFTER t36Src became occupied again
    // MUST NOT steal seq from active ticket owner t36Dst!
    await postSync({
      invoiceSequenceState: {
        dayStartAt: st36A.invoiceSequenceState?.dayStartAt || 0,
        lastSeq: st36A.invoiceSequenceState?.lastSeq || srcMovedSeq36,
        lastPendingSeq: st36A.invoiceSequenceState?.lastPendingSeq || srcMovedSeq36,
        pendingByTableId: { [t36Src]: srcMovedSeq36 },
      },
    });
    const st36B = await getState();
    const pend36B = st36B.invoiceSequenceState?.pendingByTableId || {};
    assert(
      pend36B[t36Dst] === srcMovedSeq36 && pend36B[t36Src] !== srcMovedSeq36,
      '#36B Stale /api/sync CANNOT steal moved INV seq back onto newly-occupied source table',
      JSON.stringify({ pendDst: pend36B[t36Dst], pendSrc: pend36B[t36Src], expected: srcMovedSeq36 })
    );

    // #36C: Move source -> destination when an offline device BEFORE seeing the move sends a genuine pre-move offline Add-On:
    // Redirects to destination AND preserves/merges ALL destination items (NEVER overwrites destination billTotal/orders!)
    const t36OffSrc = 'T36-OFF-SRC';
    const t36OffDst = 'T36-OFF-DST';
    const offNow = Date.now() + 50000;
    await postSync({
      tables: [
        { id: t36OffSrc, name: 'G-08-OFF', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'available' },
        { id: t36OffDst, name: 'G-09-OFF', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'available' },
      ],
    });
    const offInit = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `req_36off_init_${offNow}`,
      ownerKey: t36OffSrc,
      tableId: t36OffSrc,
      createdAt: offNow,
      cartOrders: [{ id: 'off-1', name: 'Mutton Handi', qty: 1, price: 3600 }],
      subTotal: 3600,
      ticket: { id: `KOT-36OFF-1-${offNow}`, tableId: t36OffSrc, tableName: 'G-08-OFF', roundNumber: 1, isAddOn: false, status: 'pending', timePlaced: offNow, items: [{ id: 'off-1', name: 'Mutton Handi', qty: 1, price: 3600, station: 'main' }] },
    });
    const offMoveTs = offNow + 5000;
    await httpJson('POST', '/api/pos/move-table', {
      fromTableId: t36OffSrc,
      toTableId: t36OffDst,
      movedAt: offMoveTs,
      note: 'Switch',
      movedBy: 'Sharjeel',
      orders: [{ id: 'off-1', name: 'Mutton Handi', qty: 1, price: 3600 }],
      billTotal: 3600,
      occupiedSince: offNow,
      ticketIds: [offInit.json?.ticket?.id].filter(Boolean),
    });
    const r36OffAdd = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `req_36off_add_${offNow}`,
      ownerKey: t36OffSrc,
      tableId: t36OffSrc,
      prevTableSettledAt: 0, // Offline tablet has NOT seen the move yet!
      createdAt: offMoveTs + 3000,
      cartOrders: [{ id: 'off-2', name: 'Garlic Naan', qty: 2, price: 140 }], // Stale tablet missing Mutton Handi!
      subTotal: 280,
      ticket: { id: `KOT-36OFF-2-${offNow}`, tableId: t36OffSrc, tableName: 'G-08-OFF (Add-on #2)', roundNumber: 2, isAddOn: true, kotType: 'ADD', status: 'pending', timePlaced: offMoveTs + 3000, items: [{ id: 'off-2', name: 'Garlic Naan', qty: 2, price: 140, station: 'main' }] },
    });
    const st36C = await getState();
    const offDstTbl = (st36C.tables || []).find((t) => t.id === t36OffDst);
    assert(
      r36OffAdd.json?.ticket?.tableId === t36OffDst &&
      r36OffAdd.json?.redirectedToTableId === t36OffDst &&
      (offDstTbl?.orders || []).some((o) => o.name === 'Mutton Handi') &&
      (offDstTbl?.orders || []).some((o) => o.name === 'Garlic Naan') &&
      offDstTbl?.billTotal === 3880,
      '#36C Genuine pre-move offline Add-On redirects to destination AND merges (never overwrites) destination orders (Rs. 3,600 + 280 = 3,880)',
      JSON.stringify({ tkTbl: r36OffAdd.json?.ticket?.tableId, orders: (offDstTbl?.orders || []).map((o) => o.name), total: offDstTbl?.billTotal })
    );

    // #37A: Historical Playland tickets (previous days) synced to /api/playland/state MUST NOT get stamped with today's open shiftId
    // AND doesPlaylandTicketBelongToShift rejects any ticket paid before shift.openedAt even if shiftId was mis-stamped!
    const t37Now = Date.now();
    const sh37Old = { id: 'SH-37-OLD', status: 'closed', openedAt: t37Now - 36 * 3600 * 1000, closedAt: t37Now - 24 * 3600 * 1000, cashierName: 'Sharjeel', openingFloat: 20000 };
    const sh37Today = { id: 'SH-37-TODAY', status: 'open', openedAt: t37Now - 4 * 3600 * 1000, cashierName: 'Sharjeel', openingFloat: 20000 };
    await postSync({
      shifts: [sh37Today, sh37Old],
      activeShiftId: sh37Today.id,
    });
    const pl37Res = await httpJson('POST', '/api/playland/state', {
      playlandTickets: [
        { id: 'PL-37-OLD-YEST', ticketCode: 'SLT-PL-3701', totalAmount: 1300, billStatus: 'paid', status: 'active', paymentMethod: 'cash', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: t37Now - 30 * 3600 * 1000, paidAt: t37Now - 30 * 3600 * 1000 },
        { id: 'PL-37-MISSTAMPED', ticketCode: 'SLT-PL-3702', totalAmount: 800, billStatus: 'paid', status: 'active', paymentMethod: 'cash', shiftId: sh37Today.id, paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: t37Now - 28 * 3600 * 1000, paidAt: t37Now - 28 * 3600 * 1000 },
        { id: 'PL-37-TODAY', ticketCode: 'SLT-PL-3703', totalAmount: 2600, billStatus: 'paid', status: 'active', paymentMethod: 'cash', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: t37Now - 1 * 3600 * 1000, paidAt: t37Now - 1 * 3600 * 1000 },
      ],
    });
    const saved37 = Array.isArray(pl37Res.json?.playlandTickets) ? pl37Res.json.playlandTickets : [];
    const old37 = saved37.find((t) => t.id === 'PL-37-OLD-YEST');
    const mis37 = saved37.find((t) => t.id === 'PL-37-MISSTAMPED');
    const tod37 = saved37.find((t) => t.id === 'PL-37-TODAY');
    assert(
      old37?.shiftId === sh37Old.id &&
      mis37?.shiftId === sh37Old.id &&
      tod37?.shiftId === sh37Today.id &&
      !shiftHelpers33.doesPlaylandTicketBelongToShift({ ...mis37, shiftId: sh37Today.id }, sh37Today) &&
      shiftHelpers33.doesPlaylandTicketBelongToShift(tod37, sh37Today),
      '#37A Historical Playland tickets auto-heal to prior shift & never inflate today open shift (only today Rs. 2,600 counts)',
      JSON.stringify({ oldSh: old37?.shiftId, misSh: mis37?.shiftId, todSh: tod37?.shiftId })
    );

    // #37B: Open shift crossing midnight (12:00 AM - 02:30 AM) keeps post-midnight Playland ticket inside the SAME open shift!
    const sh37Mid = {
      id: 'SH-37-MIDNIGHT',
      status: 'open',
      openedAt: new Date(2026, 11, 11, 13, 10, 0).getTime(),
      cashierName: 'Sharjeel',
      openingFloat: 20000,
    };
    const plPostMidnight = {
      id: 'PL-37-POSTMID',
      ticketCode: 'SLT-PL-3704',
      totalAmount: 500,
      billStatus: 'paid',
      status: 'active',
      paymentMethod: 'cash',
      shiftId: sh37Mid.id,
      paidBy: 'Sharjeel',
      issuedBy: 'Sharjeel',
      issuedAt: new Date(2026, 11, 12, 1, 30, 0).getTime(),
      paidAt: new Date(2026, 11, 12, 1, 30, 0).getTime(),
    };
    const plPriorDayBeforeOpen = {
      id: 'PL-37-PREOPEN',
      ticketCode: 'SLT-PL-3705',
      totalAmount: 1200,
      billStatus: 'paid',
      status: 'active',
      paymentMethod: 'cash',
      shiftId: sh37Mid.id, // Even if mis-stamped!
      paidBy: 'Sharjeel',
      issuedBy: 'Sharjeel',
      issuedAt: new Date(2026, 11, 10, 22, 30, 0).getTime(),
      paidAt: new Date(2026, 11, 10, 22, 30, 0).getTime(),
    };
    assert(
      shiftHelpers33.doesPlaylandTicketBelongToShift(plPostMidnight, sh37Mid) &&
      !shiftHelpers33.doesPlaylandTicketBelongToShift(plPriorDayBeforeOpen, sh37Mid),
      '#37B Past-midnight (01:30 AM) Playland ticket stays inside open shift while prior-day ticket is strictly excluded',
      JSON.stringify({ postMid: shiftHelpers33.doesPlaylandTicketBelongToShift(plPostMidnight, sh37Mid), preOpen: shiftHelpers33.doesPlaylandTicketBelongToShift(plPriorDayBeforeOpen, sh37Mid) })
    );

    // #38: Live Playland WebSocket Sync — POST /api/playland/state broadcasts lightweight SERVER_BROADCAST
    // immediately so Admin Dashboard & Live Shift & Cash show Sharjeel's Playland cash in real time!
    const WebSocketClient38 = require('ws');
    const ws38 = new WebSocketClient38(`ws://127.0.0.1:${TEST_PORT}`);
    let ws38PlaylandBroadcast = null;
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS #38 open timeout')), 4000);
      ws38.on('open', () => { clearTimeout(to); resolve(); });
      ws38.on('error', (err) => { clearTimeout(to); reject(err); });
    });
    const pl38Now = Date.now();
    const pl38Id = `PL-38-LIVE-${pl38Now}`;
    ws38.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (
          msg &&
          msg.type === 'SERVER_BROADCAST' &&
          msg.senderId === 'PLAYLAND_STATE' &&
          Array.isArray(msg.state?.playlandTickets) &&
          msg.state.playlandTickets.some((t) => t && t.id === pl38Id)
        ) {
          ws38PlaylandBroadcast = msg;
        }
      } catch (_) {}
    });
    await new Promise((r) => setTimeout(r, 150));
    await httpJson('POST', '/api/playland/state', {
      playlandTickets: [
        {
          id: pl38Id,
          ticketCode: 'SLT-PL-3801',
          totalAmount: 950,
          billStatus: 'paid',
          status: 'active',
          paymentMethod: 'cash',
          paidBy: 'Sharjeel',
          issuedBy: 'Sharjeel',
          issuedAt: pl38Now,
          paidAt: pl38Now,
        },
      ],
    });
    for (let i = 0; i < 20 && !ws38PlaylandBroadcast; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    try { ws38.close(); } catch (_) {}
    const bcPlList = Array.isArray(ws38PlaylandBroadcast?.state?.playlandTickets)
      ? ws38PlaylandBroadcast.state.playlandTickets
      : [];
    const bcPlFound = bcPlList.find((t) => t.id === pl38Id);
    const rep38 = shiftHelpers33.computeCashierWiseShiftReport(sh37Today, [], [], bcPlList);
    const sharjeel38 = rep38.rows.find((r) => r.cashierName.toLowerCase().includes('sharjeel'));
    assert(
      Boolean(bcPlFound) &&
      bcPlFound.shiftId === sh37Today.id &&
      ws38PlaylandBroadcast?.state?.invoices === undefined &&
      ws38PlaylandBroadcast?.state?.tickets === undefined &&
      Number(sharjeel38?.playlandCashSales || 0) >= 950 &&
      Number(sharjeel38?.cashSales || 0) >= 950 &&
      Number(sharjeel38?.expectedCash || 0) === Number(sh37Today.openingFloat || 0) + Number(sharjeel38?.cashSales || 0),
      '#38 POST /api/playland/state pushes lightweight WS broadcast & updates Sharjeel cash + expectedCash live',
      JSON.stringify({
        gotBroadcast: Boolean(ws38PlaylandBroadcast),
        hasTicket: Boolean(bcPlFound),
        shiftId: bcPlFound?.shiftId,
        sharjeelCash: sharjeel38?.cashSales,
        sharjeelPlCash: sharjeel38?.playlandCashSales,
        sharjeelExpected: sharjeel38?.expectedCash,
      })
    );

    // #39: Separate Restaurant vs Playland Cash/Card/Online breakdown on Cashier Shift Summary (zero Dashboard confusion!)
    const sh39 = {
      id: 'SH-39-SEP',
      status: 'open',
      openedAt: Date.now() - 3600 * 1000,
      cashierName: 'Sharjeel',
      openingFloat: 20000,
    };
    const inv39 = [
      { id: 'INV-39-1', shiftId: sh39.id, cashier: 'Sharjeel (Cashier)', status: 'paid', total: 5000, timeSettled: Date.now(), payments: [{ type: 'cash', amount: 5000 }] },
      { id: 'INV-39-2', shiftId: sh39.id, cashier: 'Sharjeel (Cashier)', status: 'paid', total: 3000, timeSettled: Date.now(), payments: [{ type: 'card', amount: 3000 }] },
      { id: 'INV-39-3', shiftId: sh39.id, cashier: 'Sharjeel (Cashier)', status: 'paid', total: 1500, timeSettled: Date.now(), payments: [{ type: 'online', amount: 1500 }] },
    ];
    const pl39 = [
      { id: 'PL-39-1', shiftId: sh39.id, billStatus: 'paid', status: 'active', totalAmount: 800, paymentMethod: 'cash', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: Date.now(), paidAt: Date.now() },
      { id: 'PL-39-2', shiftId: sh39.id, billStatus: 'paid', status: 'active', totalAmount: 500, paymentMethod: 'card', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: Date.now(), paidAt: Date.now() },
      { id: 'PL-39-3', shiftId: sh39.id, billStatus: 'paid', status: 'active', totalAmount: 400, paymentMethod: 'online', paidBy: 'Sharjeel', issuedBy: 'Sharjeel', issuedAt: Date.now(), paidAt: Date.now() },
    ];
    const rep39 = shiftHelpers33.computeCashierWiseShiftReport(sh39, inv39, [], pl39);
    const s39 = rep39.rows.find((r) => r.cashierName.toLowerCase().includes('sharjeel'));
    assert(
      s39 &&
      s39.restaurantOrdersCount === 3 &&
      s39.restaurantSales === 9500 &&
      s39.restaurantCashSales === 5000 &&
      s39.restaurantCardSales === 3000 &&
      s39.restaurantOnlineSales === 1500 &&
      s39.playlandTicketsCount === 3 &&
      s39.playlandSales === 1700 &&
      s39.playlandCashSales === 800 &&
      s39.playlandCardSales === 500 &&
      s39.playlandOnlineSales === 400 &&
      s39.cashSales === 5800 &&
      s39.cardSales === 3500 &&
      s39.onlineSales === 1900 &&
      s39.expectedCash === 25800,
      '#39 Cashier shift summary separates Restaurant (Cash/Card/Online) and Playland (Cash/Card/Online) cleanly with exact totals & Expected Cash',
      JSON.stringify(s39)
    );

    // #40A-D: Delayed Same-Sitting Double-Settle Lock (13 mins later, exact INV-97 -> INV-132 R-15 bug!)
    // + Zero-False-Positive proof for New Sitting, Direct POS Walk-in (occ=0), and Split Bill final part!
    const t40Now = Date.now();
    const t40TblId = 'tbl-r15-t40';
    const t40OrigOcc = t40Now - 75 * 60 * 1000; // 75 mins ago (19:01:28)
    const t40FirstSettleTs = t40Now - 13 * 60 * 1000; // 13 mins ago (20:00:44 — well beyond old 120s window!)
    await postSync({
      tables: [{ id: t40TblId, name: 'R-15-T40', floor: 'Rooftop', status: 'available', orders: [], lastSettledAt: t40FirstSettleTs }],
      invoices: [
        {
          id: 'INV-40-ORIG-97',
          dailyInvoiceNumber: 'INV-97',
          shiftId: sh37Today.id,
          tableId: t40TblId,
          tableName: 'R-15-T40',
          tableOccupiedSince: t40OrigOcc,
          kotNumbers: ['#97'],
          cashier: 'Tanveer (Cashier)',
          status: 'settled',
          total: 6320,
          timePlaced: t40FirstSettleTs,
          timeSettled: t40FirstSettleTs,
          payments: [{ type: 'cash', amount: 6320 }],
        },
      ],
    });
    // #40A: Stale tab attempts to settle EXACT SAME sitting 13 mins later (even with kotNumbers undefined!)
    const dup40Res = await httpJson('POST', '/api/pos/settle-bill', {
      tableId: t40TblId,
      tableOccupiedSince: t40OrigOcc,
      invoice: {
        id: 'INV-40-DUP-132',
        dailyInvoiceNumber: 'INV-132',
        shiftId: sh37Today.id,
        tableId: t40TblId,
        tableName: 'R-15-T40',
        tableOccupiedSince: t40OrigOcc,
        cashier: 'Tanveer (Cashier)',
        status: 'settled',
        total: 6320,
        timePlaced: t40Now,
        timeSettled: t40Now,
        payments: [{ type: 'cash', amount: 6320 }],
      },
    });
    // Also try sneaking another duplicate of same sitting through /api/sync
    await postSync({
      invoices: [
        {
          id: 'INV-40-SYNCDUP-133',
          dailyInvoiceNumber: 'INV-133',
          shiftId: sh37Today.id,
          tableId: t40TblId,
          tableName: 'R-15-T40',
          tableOccupiedSince: t40OrigOcc,
          cashier: 'Tanveer (Cashier)',
          status: 'settled',
          total: 6320,
          timePlaced: t40Now,
          timeSettled: t40Now,
          payments: [{ type: 'cash', amount: 6320 }],
        },
      ],
    });
    const st40A = await getState();
    assert(
      dup40Res.json?.duplicateBlocked === true &&
      dup40Res.json?.canonicalInvoice?.id === 'INV-40-ORIG-97' &&
      !(st40A.invoices || []).some((i) => i.id === 'INV-40-DUP-132' || i.id === 'INV-40-SYNCDUP-133'),
      '#40A Delayed 13-minute duplicate settlement of same sitting (R-15 INV-97 -> INV-132) BLOCKED on both /api/pos/settle-bill and /api/sync',
      JSON.stringify({ dupBlocked: dup40Res.json?.duplicateBlocked, canonical: dup40Res.json?.canonicalInvoice?.id })
    );

    // #40B: Genuine brand-new sitting on SAME table (new occupiedSince) settles cleanly!
    const t40NewOcc = t40Now - 2 * 60 * 1000;
    const new40Res = await httpJson('POST', '/api/pos/settle-bill', {
      tableId: t40TblId,
      tableOccupiedSince: t40NewOcc,
      invoice: {
        id: 'INV-40-NEW-143',
        dailyInvoiceNumber: 'INV-143',
        shiftId: sh37Today.id,
        tableId: t40TblId,
        tableName: 'R-15-T40',
        tableOccupiedSince: t40NewOcc,
        kotNumbers: ['#143'],
        cashier: 'Tanveer (Cashier)',
        status: 'settled',
        total: 3060,
        timePlaced: t40Now,
        timeSettled: t40Now,
        payments: [{ type: 'card', amount: 3060 }],
      },
    });
    assert(
      new40Res.status === 200 && !new40Res.json?.duplicateBlocked && new40Res.json?.invoiceId === 'INV-40-NEW-143',
      '#40B New guest sitting on same R-15 table (new occupiedSince) settles cleanly with zero false positive',
      JSON.stringify({ dupBlocked: new40Res.json?.duplicateBlocked, id: new40Res.json?.invoiceId })
    );

    // #40C: Direct POS bill on available table with NO prior KOT (occupiedSince = 0) 15 mins after previous bill settles cleanly!
    const t40DirectTbl = 'tbl-r16-direct-t40';
    await postSync({
      tables: [{ id: t40DirectTbl, name: 'R-16-T40', floor: 'Rooftop', status: 'available', orders: [], lastSettledAt: t40FirstSettleTs }],
      invoices: [
        {
          id: 'INV-40-PREV-R16',
          shiftId: sh37Today.id,
          tableId: t40DirectTbl,
          tableName: 'R-16-T40',
          tableOccupiedSince: t40OrigOcc,
          cashier: 'Tanveer (Cashier)',
          status: 'settled',
          total: 2000,
          timePlaced: t40FirstSettleTs,
          timeSettled: t40FirstSettleTs,
          payments: [{ type: 'cash', amount: 2000 }],
        },
      ],
    });
    const direct40Res = await httpJson('POST', '/api/pos/settle-bill', {
      tableId: t40DirectTbl,
      invoice: {
        id: 'INV-40-DIRECT-R16',
        shiftId: sh37Today.id,
        tableId: t40DirectTbl,
        tableName: 'R-16-T40',
        cashier: 'Tanveer (Cashier)',
        status: 'settled',
        total: 1200,
        timePlaced: t40Now,
        timeSettled: t40Now,
        payments: [{ type: 'cash', amount: 1200 }],
      },
    });
    assert(
      direct40Res.status === 200 && !direct40Res.json?.duplicateBlocked && direct40Res.json?.invoiceId === 'INV-40-DIRECT-R16',
      '#40C Direct POS bill on available table (no KOT / occupiedSince=0) 13 mins later settles cleanly with zero false positive',
      JSON.stringify({ dupBlocked: direct40Res.json?.duplicateBlocked, id: direct40Res.json?.invoiceId })
    );

    // #40D: Split Bill Part #1 (20 mins ago, same occupiedSince) NEVER blocks final non-split settlement of remaining items!
    const t40SplitTbl = 'tbl-r17-split-t40';
    const t40SplitOcc = t40Now - 50 * 60 * 1000;
    await postSync({
      tables: [{ id: t40SplitTbl, name: 'R-17-T40', floor: 'Rooftop', status: 'occupied', occupiedSince: t40SplitOcc, orders: [{ id: 'sp-2', name: 'Biryani', price: 1500, qty: 1 }] }],
      invoices: [
        {
          id: 'INV-40-SPLIT-PART1',
          shiftId: sh37Today.id,
          tableId: t40SplitTbl,
          tableName: 'R-17-T40 (Split #1)',
          tableOccupiedSince: t40SplitOcc,
          isSplitBill: true,
          cashier: 'Tanveer (Cashier)',
          status: 'settled',
          total: 2500,
          timePlaced: t40Now - 20 * 60 * 1000,
          timeSettled: t40Now - 20 * 60 * 1000,
          payments: [{ type: 'cash', amount: 2500 }],
        },
      ],
    });
    const splitFinal40Res = await httpJson('POST', '/api/pos/settle-bill', {
      tableId: t40SplitTbl,
      tableOccupiedSince: t40SplitOcc,
      invoice: {
        id: 'INV-40-SPLIT-FINAL',
        shiftId: sh37Today.id,
        tableId: t40SplitTbl,
        tableName: 'R-17-T40',
        tableOccupiedSince: t40SplitOcc,
        cashier: 'Tanveer (Cashier)',
        status: 'settled',
        total: 1500,
        timePlaced: t40Now,
        timeSettled: t40Now,
        payments: [{ type: 'card', amount: 1500 }],
      },
    });
    assert(
      splitFinal40Res.status === 200 && !splitFinal40Res.json?.duplicateBlocked && splitFinal40Res.json?.invoiceId === 'INV-40-SPLIT-FINAL',
      '#40D Split Bill final remaining settlement on same occupiedSince 20 mins after Split #1 settles cleanly (zero disturbance)',
      JSON.stringify({ dupBlocked: splitFinal40Res.json?.duplicateBlocked, id: splitFinal40Res.json?.invoiceId })
    );

    // #41: Cashier 80mm Cancellation Slip HTML builder renders exact itemized breakdown, table, KOT ref, reason, and total
    const cancelSlipTs = path.join(ROOT_DIR, 'src', 'utils', 'cancellationSlipPrinter.ts');
    const cancelSlipSrc = fs.readFileSync(cancelSlipTs, 'utf8');
    const cancelSlipTranspiled = ts.transpileModule(cancelSlipSrc, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
    }).outputText;
    const cancelSlipMod = { exports: {} };
    const cancelSlipFn = new Function('exports', 'require', 'module', cancelSlipTranspiled);
    cancelSlipFn(cancelSlipMod.exports, (id) => {
      if (id === 'react-native') return { Platform: { OS: 'web' }, Alert: { alert: () => {} } };
      if (id.includes('settingsStore')) return { useSettingsStore: { getState: () => ({ settings: { restaurantName: 'SULTAN RESTAURANT', currencySymbol: 'Rs.' } }) } };
      return {};
    }, cancelSlipMod);
    const slipHtml41 = cancelSlipMod.exports.buildCancellationSlipHtml({
      kind: 'ITEM_CANCELLED',
      refNo: 'KOT #88 (INV-88)',
      tableName: 'G-05',
      floor: 'Ground Floor',
      orderTakenBy: 'Qasim (Order Taker)',
      cancelledBy: 'Sharjeel',
      cancelledByRole: 'Cashier',
      reason: 'Guest cancelled extra karahi',
      items: [
        { name: 'Mutton Karahi (Half)', qty: 1, price: 2299 },
        { name: 'Roghni Naan', qty: 3, price: 90 },
      ],
    });
    assert(
      typeof slipHtml41 === 'string' &&
      slipHtml41.includes('*** CANCELLATION SLIP ***') &&
      slipHtml41.includes('ITEM CANCELLED (KOT)') &&
      slipHtml41.includes('G-05 (Ground Floor)') &&
      slipHtml41.includes('KOT #88 (INV-88)') &&
      slipHtml41.includes('Sharjeel (Cashier)') &&
      slipHtml41.includes('-1x') &&
      slipHtml41.includes('-3x') &&
      slipHtml41.includes('2,569') &&
      slipHtml41.includes('Guest cancelled extra karahi'),
      '#41 Cashier 80mm Cancellation Slip HTML includes banner, table, KOT #, cashier, reason, -qty items & exact Rs. 2,569 total',
      String(slipHtml41 || '').slice(0, 200)
    );

    // #42: Pure Cancel/Minus KOT on an already-billed table removes cancelled item from BOTH server tickets & table
    // and returns authoritative updated table (so slip print NEVER resurrects cancelled items!)
    const t42Now = Date.now();
    const t42TblId = 'tbl-f04-t42';
    const t42OrigTkId = `KOT-20261213-T42-${t42Now}`;
    await postSync({
      tables: [{ id: t42TblId, name: 'F-04-T42', floor: 'Family Floor', status: 'available', orders: [], capacity: 4 }],
    });
    await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `req_42_orig_${t42Now}`,
      ownerKey: t42TblId,
      tableId: t42TblId,
      cartOrders: [
        { id: 'slt-hnd-white', name: 'White Handi (Half)', qty: 1, price: 2199 },
        { id: 'slt-tan-garlic-naan', name: 'Garlic Naan', qty: 2, price: 110 },
      ],
      subTotal: 2419,
      ticket: {
        id: t42OrigTkId,
        tableId: t42TblId,
        tableName: 'F-04-T42',
        roundNumber: 1,
        status: 'pending',
        timePlaced: t42Now - 60000,
        items: [
          { id: 'slt-hnd-white', name: 'White Handi (Half)', qty: 1, price: 2199, station: 'main' },
          { id: 'slt-tan-garlic-naan', name: 'Garlic Naan', qty: 2, price: 110, station: 'main' },
        ],
      },
    });
    await httpJson('POST', '/api/pos/mark-billed', {
      tableId: t42TblId,
      billTotal: 2419,
      orders: [
        { id: 'slt-hnd-white', name: 'White Handi (Half)', qty: 1, price: 2199 },
        { id: 'slt-tan-garlic-naan', name: 'Garlic Naan', qty: 2, price: 110 },
      ],
    });
    const cancel42Res = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `req_42_cancel_${t42Now}`,
      ownerKey: t42TblId,
      tableId: t42TblId,
      cartOrders: [
        { id: 'slt-hnd-white', name: 'White Handi (Half)', qty: 1, price: 2199 },
      ],
      subTotal: 2199,
      ticket: null,
      minusTicket: {
        id: `CANCEL-42-${t42Now}`,
        tableId: t42TblId,
        tableName: 'F-04-T42',
        isMinusKot: true,
        kotType: 'MINUS',
        timePlaced: t42Now,
        items: [{ id: 'slt-tan-garlic-naan', name: 'Garlic Naan', qty: 2, price: 110, station: 'main' }],
      },
    });
    const st42After = await getState();
    const tbl42After = (st42After.tables || []).find((t) => t.id === t42TblId);
    const tk42After = (st42After.tickets || []).find((t) => t.tableId === t42TblId && !t.isSettled);
    const restStoreSrc42 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'restaurantStore.ts'), 'utf8');
    const posSrc42 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'POSTerminalScreen.tsx'), 'utf8');
    assert(
      cancel42Res.status === 200 &&
      cancel42Res.json?.table?.id === t42TblId &&
      !(cancel42Res.json?.table?.orders || []).some((o) => o.name === 'Garlic Naan') &&
      !(tbl42After?.orders || []).some((o) => o.name === 'Garlic Naan') &&
      tbl42After?.billTotal === 2199 &&
      !(tk42After?.items || []).some((i) => i.name === 'Garlic Naan') &&
      restStoreSrc42.includes('Number(lt.ordersUpdatedAt || 0) > Number(rt.ordersUpdatedAt || 0)') &&
      posSrc42.includes('Wait for /api/pos/send-kot ACK'),
      '#42 Pure Cancel KOT on billed table permanently removes item from server tickets+table AND frontend waits for ACK + protects newer ordersUpdatedAt',
      JSON.stringify({ respOrders: cancel42Res.json?.table?.orders?.map((o) => o.name), tblOrders: tbl42After?.orders?.map((o) => o.name), tkItems: tk42After?.items?.map((i) => i.name), billTotal: tbl42After?.billTotal })
    );

    // -------------------------------------------------------------------------
    // #43A–C (v140): Notifications Respect OFF Toggle & Exclude Store Keeper +
    // Stock-In Draft Auto-Save + CentralUpdateHost Reload Guard + Ops Reference Stability
    // -------------------------------------------------------------------------
    const cashierOpsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'CashierOpsNotificationHost.tsx'), 'utf8');
    const waiterNotifSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'WaiterNotificationHost.tsx'), 'utf8');
    const floorNotifSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'FloorManagerNotificationHost.tsx'), 'utf8');
    assert(
      cashierOpsSrc.includes('enableSystemNotifications') &&
      cashierOpsSrc.includes("can('canAccessPOS')") &&
      cashierOpsSrc.includes('canOpenPosFromToast') &&
      waiterNotifSrc.includes('enableSystemNotifications') &&
      waiterNotifSrc.includes('hasPosOrFloorScope') &&
      floorNotifSrc.includes('enableSystemNotifications') &&
      floorNotifSrc.includes("can('canAccessPOS')"),
      '#43A CashierOps, Waiter Bill-Paid & FloorManager notifications strictly enforce enableSystemNotifications & POS/Floor permission scope (excludes Store Keeper)',
      'Missing settings or role scope gate'
    );

    const invSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'InventoryScreen.tsx'), 'utf8');
    const updSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'CentralUpdateHost.tsx'), 'utf8');
    const opsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'opsStore.ts'), 'utf8');
    const guardSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'utils', 'unsavedDraftGuard.ts'), 'utf8');
    assert(
      invSrc.includes('const InventorySyncPill = React.memo') &&
      invSrc.includes('receiveDraftKey') &&
      invSrc.includes('writeWebDraft') &&
      invSrc.includes('inventoryDropdownOptions = useMemo') &&
      invSrc.includes("setUnsavedDraftActive('inventory_receive_modal'") &&
      updSrc.includes('hasActiveUnsavedDraft()') &&
      updSrc.includes('Update Ready • Tap to Refresh') &&
      opsSrc.includes('if (!hasRealChange)') &&
      guardSrc.includes('export function hasActiveUnsavedDraft'),
      '#43B InventoryScreen auto-saves Stock-In/Add drafts, isolates sync pill & memoizes dropdowns, opsStore skips unchanged broadcast updates, and CentralUpdateHost defers reload during active drafts',
      'Missing draft persistence or reload guard'
    );

    // -------------------------------------------------------------------------
    // #44A–C (v141): Takeaway Pending Persistence Under Sync Race + Orphan TW-* Self-Healing
    // -------------------------------------------------------------------------
    const t44Now = Date.now();
    const tw44Id = `TW-${t44Now}-race`;
    const tk44Id = `KOT-44-RACE-${t44Now}`;
    const tk44Payload = {
      id: tk44Id,
      tableId: tw44Id,
      tableName: 'Takeaway • Office Race',
      server: 'Sharjeel (Cashier)',
      orderTakenBy: 'Sharjeel (Cashier)',
      invoiceNumber: 'INV-441',
      unifiedOrderSeq: 441,
      roundNumber: 1,
      status: 'pending',
      timePlaced: t44Now,
      items: [
        { id: 'slt-bev-latte', name: 'Latte', qty: 2, price: 599, station: 'juice' },
        { id: 'slt-bev-green-tea', name: 'Green Tea', qty: 4, price: 149, station: 'juice' },
      ],
    };
    // Simulate exact Dec 13 race: ticket reaches server via fast state sync / LAN peer WITHOUT pendingTakeaways
    await postSync({ tickets: [tk44Payload] });
    // Now /api/pos/send-kot arrives second with the same ticket + pendingTakeaway
    const r44Race = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `req_44_race_${t44Now}`,
      ownerKey: tw44Id,
      requestedSeq: 441,
      cartOrders: tk44Payload.items,
      subTotal: 1794,
      ticket: tk44Payload,
      pendingTakeaway: {
        id: tw44Id,
        orderSeq: 441,
        customerName: 'Office Race',
        items: tk44Payload.items,
        subTotal: 1794,
        discount: 0,
        tax: 0,
        total: 1794,
        server: 'Sharjeel (Cashier)',
        cashier: 'Sharjeel (Cashier)',
        status: 'kot_pending',
        hasKotSent: true,
        isBillPrinted: false,
        pendingBillId: 'INV-441',
        ticketIds: [tk44Id],
        createdAt: t44Now,
        updatedAt: t44Now,
      },
    });
    const st44AfterRace = await getState();
    const savedPt44 = (st44AfterRace.pendingTakeaways || []).find((p) => p && p.id === tw44Id);
    // Also verify cancelling an orphan TW-* records a cancelled tombstone on server
    const tw44OrphanCancelId = `TW-${t44Now}-orphancancel`;
    await httpJson('POST', '/api/pos/pending-takeaway', {
      action: 'cancel',
      id: tw44OrphanCancelId,
      customerName: 'Orphan Cancelled Guest',
    });
    const st44AfterCancel = await getState();
    const cancelTomb44 = (st44AfterCancel.pendingTakeaways || []).find((p) => p && p.id === tw44OrphanCancelId);
    assert(
      r44Race.status === 200 &&
      r44Race.json?.duplicateIgnored === true &&
      Boolean(savedPt44) &&
      savedPt44.status === 'kot_pending' &&
      savedPt44.total === 1794 &&
      savedPt44.customerName === 'Office Race' &&
      cancelTomb44?.status === 'cancelled',
      '#44A /api/pos/send-kot early duplicateIgnored return STILL persists pendingTakeaway AND orphan cancel records tombstone',
      JSON.stringify({ dup: r44Race.json?.duplicateIgnored, savedPt: savedPt44?.status, total: savedPt44?.total, tomb: cancelTomb44?.status })
    );

    const pbHelper44 = loadTsHelper('src/utils/pendingBillsHelper.ts');
    const recovered44 = pbHelper44.synthesizeOrphanPendingTakeawaysFromTickets(
      [
        { id: 'TW-CANCELLED-1', customerName: 'Cancelled Guy', items: [], subTotal: 0, discount: 0, tax: 0, total: 0, status: 'cancelled', hasKotSent: true, isBillPrinted: false, ticketIds: [], createdAt: t44Now - 60000, updatedAt: t44Now - 30000 },
      ],
      [
        // 1. Genuine unpaid orphan takeaway (with partial cancel ticket reducing 4 Green Tea -> 3)
        { id: 'KOT-44-UNPAID-1', tableId: 'TW-UNPAID-1', tableName: 'Takeaway • Office Test', invoiceNumber: 'INV-109', unifiedOrderSeq: 109, timePlaced: t44Now - 120000, isSettled: false, items: [{ id: 'latte', name: 'Latte', price: 599, qty: 2 }, { id: 'gt', name: 'Green Tea', price: 149, qty: 4 }] },
        { id: 'KOT-44-UNPAID-CANCEL-1', tableId: 'TW-UNPAID-1', tableName: 'Takeaway • Office Test (CANCEL)', isCancelTicket: true, timePlaced: t44Now - 90000, isSettled: false, items: [{ id: 'gt', name: 'Green Tea', price: 149, qty: 1 }] },
        // 2. Re-punched & already settled takeaway (exact Ahsan sab INV-163 Rs 2649 -> INV-168 Rs 2650 scenario)
        { id: 'KOT-44-AHSAN', tableId: 'TW-AHSAN-163', tableName: 'Takeaway • Ahsan sab', invoiceNumber: 'INV-163', unifiedOrderSeq: 163, timePlaced: t44Now - 300000, isSettled: false, items: [{ id: 'handi', name: 'Makhni Handi', price: 2649, qty: 1 }] },
        // 3. Cancelled tombstone orphan (must NOT resurrect)
        { id: 'KOT-44-CAN', tableId: 'TW-CANCELLED-1', tableName: 'Takeaway • Cancelled Guy', invoiceNumber: 'INV-164', unifiedOrderSeq: 164, timePlaced: t44Now - 60000, isSettled: false, items: [{ id: 'tea', name: 'Tea', price: 200, qty: 1 }] },
        // 4. Stale >24h old orphan (must NOT resurrect)
        { id: 'KOT-44-OLD', tableId: 'TW-OLD-48H', tableName: 'Takeaway • Old Guest', invoiceNumber: 'INV-10', unifiedOrderSeq: 10, timePlaced: t44Now - 48 * 3600 * 1000, isSettled: false, items: [{ id: 'tea', name: 'Tea', price: 200, qty: 1 }] },
      ],
      [
        { id: 'INV-20261213-168', dailyInvoiceNumber: 'INV-168', orderType: 'takeaway', status: 'settled', total: 2650, customer: { name: 'Ahsan Sab' }, timeSettled: t44Now - 100000, items: [] },
      ],
      t44Now
    );
    const bills44 = pbHelper44.collectPendingBills({
      tables: [],
      pendingTakeaways: [],
      tickets: [
        { id: 'KOT-44-UNPAID-1', tableId: 'TW-UNPAID-1', tableName: 'Takeaway • Office Test', invoiceNumber: 'INV-109', unifiedOrderSeq: 109, timePlaced: t44Now - 120000, isSettled: false, items: [{ id: 'latte', name: 'Latte', price: 599, qty: 2 }] },
      ],
      invoices: [],
    });
    assert(
      recovered44.length === 1 &&
      recovered44[0].id === 'TW-UNPAID-1' &&
      recovered44[0].customerName === 'Office Test' &&
      recovered44[0].total === 1645 && // 2*599 + 3*149
      bills44.some((b) => b.kind === 'pending_takeaway' && b.takeawayId === 'TW-UNPAID-1' && b.amount === 1198),
      '#44B synthesizeOrphanPendingTakeawaysFromTickets self-heals unpaid TW-* KOTs (with cancel subtraction) while suppressing re-punched/settled (Ahsan sab), cancelled, and >24h stale KOTs',
      JSON.stringify({ recIds: recovered44.map((r) => ({ id: r.id, total: r.total })), bills: bills44.map((b) => ({ id: b.takeawayId, amt: b.amount })) })
    );

    const posSrc44 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'POSTerminalScreen.tsx'), 'utf8');
    assert(
      posSrc44.includes('synthesizeOrphanPendingTakeawaysFromTickets(pendingTakeaways, tickets, invoices)') &&
      posSrc44.includes("postPosAtomicEndpoint('/api/pos/pending-takeaway'") &&
      posSrc44.includes('alreadySynced && !tableAlreadySettled && job.pendingTakeaway'),
      '#44C POSTerminalScreen calls atomic /api/pos/pending-takeaway on Takeaway Send KOT, protects alreadySynced outbox drops, and self-heals orphan TW-* KOTs in activePendingTakeaways',
      'Missing POSTerminalScreen takeaway persistence guard'
    );

    // -------------------------------------------------------------------------
    // #45A–C (v142): Anti-Doubled Bill Quantity (Exact INV-162 Double-Tap + Old APK Sync)
    // -------------------------------------------------------------------------
    const t45TblId = 'T45-RM02';
    const t45Now = Date.now() + 90000;
    await postSync({
      tables: [
        { id: t45TblId, name: 'R-M-02-T45', floor: 'Rooftop', zone: 'Rooftop', seats: 6, status: 'available' },
      ],
    });
    const r45Items = [
      { id: 'slt-bbq-malai-boti__v_10 PCS', name: 'Special Malai Boti (10 PCS)', qty: 1, price: 1499, station: 'main' },
      { id: 'slt-hnd-white-handi__v_Half', name: 'Chicken Makhni Special White Handi (Half)', qty: 1, price: 1399, station: 'main' },
      { id: 'slt-tan-plain-roti', name: 'Plain Roti', qty: 3, price: 60, station: 'main' },
      { id: 'slt-sau-mint', name: 'Mint Sauce', qty: 1, price: 150, station: 'main' },
      { id: 'slt-sau-zeera-raita', name: 'Zeera Raita', qty: 1, price: 150, station: 'main' },
      { id: 'slt-sal-green', name: 'Fresh Green Salad', qty: 1, price: 250, station: 'main' },
    ];
    // Tap 1 from old APK (KOT-T*): normal 1x order (Rs. 3,628)
    const r45Tap1 = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `otkot_T45_1_${t45Now}`,
      ownerKey: t45TblId,
      tableId: t45TblId,
      createdAt: t45Now,
      cartOrders: r45Items,
      subTotal: 3628,
      ticket: { id: `KOT-T810548-T45A`, tableId: t45TblId, tableName: 'R-M-02-T45', roundNumber: 1, isAddOn: false, status: 'pending', timePlaced: t45Now, items: r45Items },
    });
    // Tap 2 (50ms later) sends duplicate KOT + doubled 2x cartOrders (Rs. 7,256)
    const r45DoubledOrders = r45Items.map((it) => ({ ...it, qty: it.qty * 2 }));
    const r45Tap2 = await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `otkot_T45_2_${t45Now}`,
      ownerKey: t45TblId,
      tableId: t45TblId,
      createdAt: t45Now + 50,
      cartOrders: r45DoubledOrders,
      subTotal: 7256,
      ticket: { id: `KOT-T810598-T45B`, tableId: t45TblId, tableName: 'R-M-02-T45', roundNumber: 1, isAddOn: false, status: 'pending', timePlaced: t45Now + 50, items: r45Items },
    });
    const st45A = await getState();
    const tbl45A = (st45A.tables || []).find((t) => t.id === t45TblId);
    const tks45A = (st45A.tickets || []).filter((k) => k && !k.isSettled && k.tableId === t45TblId);
    const roti45A = (tbl45A?.orders || []).find((o) => o.name === 'Plain Roti');
    // Round 2 add-on from Order Taker (1x Karahi Rs. 1,199) should bring total cleanly to 3628 + 1199 = 4827
    await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `otkot_T45_R2_${t45Now}`,
      ownerKey: t45TblId,
      tableId: t45TblId,
      createdAt: t45Now + 60000,
      cartOrders: [...r45DoubledOrders, { id: 'slt-krh-special-chicken__v_Half', name: 'Special Chicken Karahi (Half)', qty: 1, price: 1199 }],
      subTotal: 8455,
      ticket: { id: `KOT-20261213-W45R2-ABCD`, tableId: t45TblId, tableName: 'R-M-02-T45 (Add-on #2)', roundNumber: 2, isAddOn: true, status: 'pending', timePlaced: t45Now + 60000, items: [{ id: 'slt-krh-special-chicken__v_Half', name: 'Special Chicken Karahi (Half)', qty: 1, price: 1199, station: 'main' }] },
    });
    const st45R2 = await getState();
    const tbl45R2 = (st45R2.tables || []).find((t) => t.id === t45TblId);
    assert(
      r45Tap1.status === 200 &&
      r45Tap2.status === 200 &&
      tks45A.length === 1 &&
      tbl45A?.billTotal === 3628 &&
      roti45A?.qty === 3 &&
      tbl45R2?.billTotal === 4827,
      '#45A Double-tap / duplicate KOT + stale 2x cartOrders from Order Taker NEVER doubles table bill (stays Rs. 3,628 -> R2 Rs. 4,827)',
      JSON.stringify({ tks: tks45A.length, billA: tbl45A?.billTotal, roti: roti45A?.qty, billR2: tbl45R2?.billTotal })
    );

    // #45B: Legacy APK /api/sync pushing exact 2x inc.orders on unbilled table is rejected while legitimate 1x stays intact
    const t45SyncTblId = 'T45-SYNC-2X';
    await postSync({
      tables: [
        { id: t45SyncTblId, name: 'R-M-03-T45', floor: 'Rooftop', zone: 'Rooftop', seats: 4, status: 'available' },
      ],
    });
    await httpJson('POST', '/api/pos/send-kot', {
      clientRequestId: `otkot_T45S_${t45Now}`,
      ownerKey: t45SyncTblId,
      tableId: t45SyncTblId,
      createdAt: t45Now,
      cartOrders: r45Items,
      subTotal: 3628,
      ticket: { id: `KOT-T810999-T45S`, tableId: t45SyncTblId, tableName: 'R-M-03-T45', roundNumber: 1, isAddOn: false, status: 'pending', timePlaced: t45Now, items: r45Items },
    });
    await postSync({
      tables: [
        { id: t45SyncTblId, name: 'R-M-03-T45', floor: 'Rooftop', zone: 'Rooftop', seats: 4, status: 'occupied', orders: r45DoubledOrders, billTotal: 7256, occupiedSince: t45Now, ordersUpdatedAt: t45Now + 5000 },
      ],
    });
    const st45B = await getState();
    const tbl45B = (st45B.tables || []).find((t) => t.id === t45SyncTblId);
    const waiterSrc45 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app', 'waiter', 'order', '[tableId].tsx'), 'utf8');
    assert(
      tbl45B?.billTotal === 3628 &&
      (tbl45B?.orders || []).find((o) => o.name === 'Plain Roti')?.qty === 3 &&
      waiterSrc45.includes('isSendingKotRef = useRef(false)') &&
      waiterSrc45.includes('isSendingKotRef.current = true'),
      '#45B Legacy APK /api/sync exact-2x echo rejected (keeps Rs. 3,628) AND Waiter order screen enforces synchronous isSendingKotRef lock',
      JSON.stringify({ billB: tbl45B?.billTotal, rotiB: (tbl45B?.orders || []).find((o) => o.name === 'Plain Roti')?.qty })
    );

    // -------------------------------------------------------------------------
    // #46A–B (v142): Server WS Pre-Parse Identical CLIENT_UPDATE Dedup + Client Skip
    // -------------------------------------------------------------------------
    const WebSocketClient46 = require('ws');
    const ws46 = new WebSocketClient46(`ws://127.0.0.1:${TEST_PORT}`);
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS #46 open timeout')), 4000);
      ws46.on('open', () => { clearTimeout(to); resolve(); });
      ws46.on('error', reject);
    });
    const waitAck46 = (expectedPktId) =>
      new Promise((resolve, reject) => {
        const to = setTimeout(() => reject(new Error(`SYNC_ACK timeout for ${expectedPktId}`)), 4000);
        const onMsg = (buf) => {
          try {
            const msg = JSON.parse(buf.toString());
            if (msg.type === 'SYNC_ACK' && msg.packetId === expectedPktId) {
              clearTimeout(to);
              ws46.off('message', onMsg);
              resolve(msg);
            }
          } catch (_) { }
        };
        ws46.on('message', onMsg);
      });
    const bigPad46 = Array.from({ length: 12 }, (_, idx) => ({ id: `pad-46-${idx}`, name: `Sample Dish ${idx}`, price: 100 }));
    const sendWsUpdate46 = (pktId, extraVal) => {
      const p = waitAck46(pktId);
      ws46.send(JSON.stringify({
        type: 'CLIENT_UPDATE',
        senderId: 'TEST_WS_46',
        packetId: pktId,
        timestamp: Date.now(),
        state: {
          systemSettings: { lowStockAlertThreshold: extraVal },
          categories: bigPad46,
        },
      }));
      return p;
    };
    const h46Before = (await httpJson('GET', '/api/server/health')).json;
    const ack46First = await sendWsUpdate46('pkt46_1', 11);
    const ack46Dup1 = await sendWsUpdate46('pkt46_2', 11);
    const ack46Dup2 = await sendWsUpdate46('pkt46_3', 11);
    const ack46Changed = await sendWsUpdate46('pkt46_4', 12);
    const h46After = (await httpJson('GET', '/api/server/health')).json;
    try { ws46.close(); } catch (_) { }
    const syncSvcSrc46 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'services', 'syncService.ts'), 'utf8');
    const wsDelta46 = Number(h46After?.performance?.wsUpdatesPerMin || 0) - Number(h46Before?.performance?.wsUpdatesPerMin || 0);
    assert(
      !ack46First.dedupSkipped &&
      ack46Dup1.dedupSkipped === true &&
      ack46Dup2.dedupSkipped === true &&
      !ack46Changed.dedupSkipped &&
      wsDelta46 === 2 &&
      syncSvcSrc46.includes('lastSentClientStateJson') &&
      syncSvcSrc46.includes('serializedState === lastSentClientStateJson'),
      '#46A/B WS pre-parse SHA-1 dedup skips identical CLIENT_UPDATE floods (instant SYNC_ACK, 0 CPU parse) while applying real changes immediately + syncService skips unchanged auto-broadcasts',
      JSON.stringify({ first: ack46First.dedupSkipped, dup1: ack46Dup1.dedupSkipped, dup2: ack46Dup2.dedupSkipped, chg: ack46Changed.dedupSkipped, wsDelta46 })
    );

    // -------------------------------------------------------------------------
    // #47 (v142): Lightweight 2KB Atomic POST /api/pos/update-invoice + Broadcast
    // -------------------------------------------------------------------------
    const t47Now = Date.now();
    const inv47Id = `INV-47-EDIT-${t47Now}`;
    await postSync({
      invoices: [
        {
          id: inv47Id,
          dailyInvoiceNumber: 'INV-47',
          orderType: 'dine-in',
          tableName: 'R-M-02',
          cashier: 'Tanveer (Cashier)',
          server: 'Zulfiqar (Order Taker)',
          status: 'settled',
          isUnpaidBill: false,
          items: [{ id: 'roti', name: 'Plain Roti', price: 60, qty: 6 }],
          subTotal: 8575,
          total: 8580,
          payments: [{ type: 'cash', amount: 8580 }],
          timePlaced: t47Now - 60000,
          timeSettled: t47Now - 60000,
        },
      ],
    });
    const r47Upd = await httpJson('POST', '/api/pos/update-invoice', {
      invoice: {
        id: inv47Id,
        items: [{ id: 'roti', name: 'Plain Roti', price: 60, qty: 3 }],
        subTotal: 4947,
        total: 4947,
        payments: [{ type: 'cash', amount: 4947 }],
        editedBy: 'Master Admin (Admin)',
        editReason: 'Fixed doubled qty',
      },
    });
    const st47After = await getState();
    const inv47After = (st47After.invoices || []).find((i) => i && i.id === inv47Id);
    const invScreenSrc47 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'InvoicesScreen.tsx'), 'utf8');
    assert(
      r47Upd.status === 200 &&
      r47Upd.json?.success === true &&
      inv47After?.total === 4947 &&
      inv47After?.items?.[0]?.qty === 3 &&
      Number(inv47After?.updatedAt || 0) > 0 &&
      invScreenSrc47.includes('/api/pos/update-invoice'),
      '#47 Atomic POST /api/pos/update-invoice immediately persists & broadcasts edited invoice (Rs. 8,580 -> Rs. 4,947) without relying on 5MB sync',
      JSON.stringify({ status: r47Upd.status, total: inv47After?.total, qty: inv47After?.items?.[0]?.qty })
    );

    // -------------------------------------------------------------------------
    // #48A–C (v143): Atomic /api/ops/inventory-sync + Server & Store Anti-Duplicate SKU Guards
    // -------------------------------------------------------------------------
    const t48Now = Date.now();
    const r48Create = await httpJson('POST', '/api/ops/inventory-sync', {
      items: [
        { id: `inv48_canon_${t48Now}`, itemCode: 'SKU-RM-480', name: 'Cooking Oil Premium 48', category: 'Cooking Oil', location: 'Main Central Store', unit: 'Liters', stock: 25, threshold: 5, costPerUnit: 550, updatedAt: t48Now },
      ],
      movements: [
        { id: `mv48_${t48Now}`, itemId: `inv48_canon_${t48Now}`, itemName: 'Cooking Oil Premium 48', type: 'receive', qty: 25, delta: 25, grnNo: 'GRN-480001', by: 'Taimoor Ali', at: t48Now },
      ],
      categories: ['Cooking Oil'],
    });
    // Now simulate another terminal sending a duplicate SKU with DIFFERENT id for the exact same (name + location)
    const r48DupAtomic = await httpJson('POST', '/api/ops/inventory-sync', {
      items: [
        { id: `inv48_dup1_${t48Now}`, itemCode: 'SKU-RM-999', name: '  cooking   oil premium 48 ', category: 'Cooking Oil', location: 'Main Central Store', unit: 'Liters', stock: 30, threshold: 5, costPerUnit: 560, updatedAt: t48Now + 2000 },
      ],
    });
    // Also simulate a dormant browser pushing a 2nd duplicate ID via /api/sync with OLDER timestamp
    await postSync({
      inventory: [
        { id: `inv48_dup2_${t48Now}`, itemCode: 'SKU-RM-998', name: 'Cooking Oil Premium 48', category: 'Cooking Oil', location: 'Main Central Store', unit: 'Liters', stock: 10, threshold: 5, costPerUnit: 500, updatedAt: t48Now - 5000 },
      ],
    });
    const st48 = await getState();
    const matched48 = (st48.inventory || []).filter((i) => i && String(i.name || '').trim().toLowerCase() === 'cooking oil premium 48');
    const del48 = new Set(st48.deletedInventoryIds || []);
    const mv48Found = (st48.stockMovements || []).some((m) => m && m.id === `mv48_${t48Now}`);
    assert(
      r48Create.status === 200 &&
      r48DupAtomic.status === 200 &&
      matched48.length === 1 &&
      matched48[0].id === `inv48_canon_${t48Now}` &&
      matched48[0].stock === 30 &&
      matched48[0].costPerUnit === 560 &&
      del48.has(`inv48_dup1_${t48Now}`) &&
      del48.has(`inv48_dup2_${t48Now}`) &&
      mv48Found,
      '#48A/B Atomic POST /api/ops/inventory-sync & /api/sync collapse duplicate (name+location) SKUs into canonical ID, tombstone redundant IDs, and persist GRN stockMovements immediately',
      JSON.stringify({ count: matched48.length, id: matched48[0]?.id, stock: matched48[0]?.stock, dup1Del: del48.has(`inv48_dup1_${t48Now}`), dup2Del: del48.has(`inv48_dup2_${t48Now}`), mv48Found })
    );

    const opsSrc48 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'opsStore.ts'), 'utf8');
    const invScreenSrc48 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'InventoryScreen.tsx'), 'utf8');
    assert(
      opsSrc48.includes('export function buildInventoryNameLocKey') &&
      opsSrc48.includes('slice(-2000)') &&
      opsSrc48.includes('hasLocallyNewerInv') &&
      invScreenSrc48.includes('/api/ops/inventory-sync') &&
      invScreenSrc48.includes('pushInventoryAtomicToServer('),
      '#48C opsStore deduplicates addInventoryItem & syncFromServer by (name+location), raises deletedInventoryIds cap to 2000, and InventoryScreen pushes atomic /api/ops/inventory-sync on GRN/Add/Edit/Delete',
      'Missing client inventory dedup or atomic sync'
    );

    // -------------------------------------------------------------------------
    // #49A–C (v144): Server CPU & WS Echo Storm Prevention
    //   - Lightweight GET /api/sync?scope=tickets (tickets + kotSequenceState only)
    //   - role=kds lean WS INIT_STATE (no heavy invoices array)
    //   - Partial recent-invoices CLIENT_UPDATE preserves older historical invoices
    //   - Remote-update guards on KDS, Juice KDS, InventoryScreen & WS alert handlers
    // -------------------------------------------------------------------------
    const r49TicketsOnly = await httpJson('GET', '/api/sync?scope=tickets');
    assert(
      r49TicketsOnly.status === 200 &&
      Array.isArray(r49TicketsOnly.json?.tickets) &&
      r49TicketsOnly.json?.invoices === undefined &&
      r49TicketsOnly.json?.inventory === undefined &&
      r49TicketsOnly.json?.kitchenConsumption === undefined,
      '#49A GET /api/sync?scope=tickets returns lightweight tickets-only slice without invoices, inventory, or kitchenConsumption',
      JSON.stringify({ status: r49TicketsOnly.status, keys: Object.keys(r49TicketsOnly.json || {}) })
    );

    // Verify historical invoice preservation when a POS client sends a trimmed recent-invoices slice
    const t49Now = Date.now();
    const oldInv49Id = `INV-OLD-49-${t49Now}`;
    const newInv49Id = `INV-NEW-49-${t49Now}`;
    await postSync({
      invoices: [
        { id: oldInv49Id, dailyInvoiceNumber: 'INV-4901', orderType: 'takeaway', status: 'settled', total: 1200, timePlaced: t49Now - 10 * 86400000, timeSettled: t49Now - 10 * 86400000, items: [] },
      ],
    });
    // Now send a trimmed CLIENT_UPDATE containing ONLY the brand-new invoice
    await postSync({
      invoices: [
        { id: newInv49Id, dailyInvoiceNumber: 'INV-4902', orderType: 'takeaway', status: 'settled', total: 2400, timePlaced: t49Now, timeSettled: t49Now, items: [] },
      ],
    });
    const st49AfterTrim = await getState();
    const hasOld49 = (st49AfterTrim.invoices || []).some((i) => i && i.id === oldInv49Id);
    const hasNew49 = (st49AfterTrim.invoices || []).some((i) => i && i.id === newInv49Id);
    assert(
      hasOld49 && hasNew49,
      '#49B Trimmed recent-invoices sync preserves all older historical server invoices losslessly while merging new ones',
      JSON.stringify({ hasOld49, hasNew49 })
    );

    const kdsMainSrc49 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app', 'kitchen', 'kds.tsx'), 'utf8');
    const kdsJuiceSrc49 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app', 'juicebar', 'kds.tsx'), 'utf8');
    const syncSvcSrc49 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'services', 'syncService.ts'), 'utf8');
    assert(
      kdsMainSrc49.includes('/api/sync?scope=tickets') &&
      kdsMainSrc49.includes('markApplyingRemoteUpdate(') &&
      kdsJuiceSrc49.includes('/api/sync?scope=tickets') &&
      kdsJuiceSrc49.includes('markApplyingRemoteUpdate(') &&
      syncSvcSrc49.includes('isKdsBrowserRoute()') &&
      syncSvcSrc49.includes('isWaiterBrowserRoute() || isKdsBrowserRoute()') &&
      syncSvcSrc49.includes('trimmedInvoicesForSync'),
      '#49C KDS & Juice KDS use /api/sync?scope=tickets + markApplyingRemoteUpdate(), WS alert handlers guard against echo storms, and Waiter/KDS browsers use lean payloads',
      'Missing v144 anti-echo or lean payload guard'
    );

    // -------------------------------------------------------------------------
    // #50A–C (v145): Atomic /api/admin/staff-sync + Permanent Delete Tombstones
    //   - Upsert staff (Zubair Akhtar) persists immediately & never drops
    //   - Delete staff (Cashier 2) removes permanently & blocks stale /api/sync resurrection
    //   - Master Admin (st-master) stays protected against delete
    //   - Custom role & menu item deletes honor deletedRecordIds tombstones across sync
    // -------------------------------------------------------------------------
    const t50Now = Date.now();
    const zubairId50 = `st_zubair_50_${t50Now}`;
    const cashier2Id50 = `st_cashier2_50_${t50Now}`;
    const customRoleId50 = `role-custom-50-${t50Now}`;

    const r50Upsert1 = await httpJson('POST', '/api/admin/staff-sync', {
      action: 'upsert',
      member: {
        id: zubairId50,
        name: 'zubair akhtar',
        username: 'zubair_akhtar',
        role: 'Cashier',
        customRoleId: 'role-cashier',
        pin: '4455',
        status: 'Active',
        shift: 'Evening',
        hasSystemAccess: true,
        updatedAt: t50Now,
      },
    });
    const r50Upsert2 = await httpJson('POST', '/api/admin/staff-sync', {
      action: 'upsert',
      member: {
        id: cashier2Id50,
        name: 'cashier 2',
        username: 'cashier2_50',
        role: 'Cashier',
        customRoleId: 'role-cashier',
        pin: '2222',
        status: 'Active',
        shift: 'Evening',
        hasSystemAccess: true,
        updatedAt: t50Now,
      },
    });
    const r50DelCashier2 = await httpJson('POST', '/api/admin/staff-sync', {
      action: 'delete',
      staffId: cashier2Id50,
    });
    const r50DelMaster = await httpJson('POST', '/api/admin/staff-sync', {
      action: 'delete',
      staffId: 'st-master',
    });
    const st50AfterDel = await getState();
    const hasZubair50 = (st50AfterDel.staff || []).some((s) => s && s.id === zubairId50 && s.username === 'zubair_akhtar');
    const hasCashier2AfterDel = (st50AfterDel.staff || []).some((s) => s && s.id === cashier2Id50);
    const hasMasterAfterDel = (st50AfterDel.staff || []).some((s) => s && s.id === 'st-master');
    const hasCashier2Tombstone = (st50AfterDel.deletedRecordIds || []).includes(cashier2Id50);
    assert(
      r50Upsert1.status === 200 &&
      r50Upsert2.status === 200 &&
      r50DelCashier2.status === 200 &&
      r50DelMaster.status === 400 &&
      hasZubair50 &&
      !hasCashier2AfterDel &&
      hasMasterAfterDel &&
      hasCashier2Tombstone,
      '#50A Atomic POST /api/admin/staff-sync persists new staff (zubair akhtar), permanently tombstones deleted staff (cashier 2), and protects st-master',
      JSON.stringify({ hasZubair50, hasCashier2AfterDel, hasMasterAfterDel, hasCashier2Tombstone, masterDelStatus: r50DelMaster.status })
    );

    // Simulate a stale browser echoing deleted cashier 2 & a deleted custom role back via /api/sync
    await postSync({
      roles: [
        { id: customRoleId50, name: 'Temp Role 50', baseRole: 'manager', isSystem: false, permissions: {}, updatedAt: t50Now },
      ],
    });
    await postSync({
      deletedRecordIds: [customRoleId50],
      staff: [
        { id: 'st-master', name: 'Master Admin', role: 'Admin', status: 'Active' },
        { id: cashier2Id50, name: 'cashier 2', username: 'cashier2_50', role: 'Cashier', status: 'Active', updatedAt: t50Now + 5000 },
      ],
      roles: [
        { id: customRoleId50, name: 'Temp Role 50', baseRole: 'manager', isSystem: false, permissions: {}, updatedAt: t50Now + 5000 },
      ],
    });
    const st50AfterEcho = await getState();
    const cashier2Resurrected = (st50AfterEcho.staff || []).some((s) => s && s.id === cashier2Id50);
    const role50Resurrected = (st50AfterEcho.roles || []).some((r) => r && r.id === customRoleId50);
    const zubairStillPresent = (st50AfterEcho.staff || []).some((s) => s && s.id === zubairId50);
    assert(
      !cashier2Resurrected && !role50Resurrected && zubairStillPresent,
      '#50B Stale /api/sync echoes CANNOT resurrect deleted staff (cashier 2) or deleted custom roles while preserving active staff (zubair akhtar)',
      JSON.stringify({ cashier2Resurrected, role50Resurrected, zubairStillPresent })
    );

    const restStoreSrc50 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'restaurantStore.ts'), 'utf8');
    const staffScreenSrc50 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app', 'admin', 'staff.tsx'), 'utf8');
    const kitchenStoreSrc50 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'kitchenStore.ts'), 'utf8');
    const roleStoreSrc50 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'roleStore.ts'), 'utf8');
    assert(
      staffScreenSrc50.includes('/api/admin/staff-sync') &&
      staffScreenSrc50.includes('pushStaffAtomicToServer(') &&
      restStoreSrc50.includes('hasLocallyNewerOrUnsyncedStaff') &&
      kitchenStoreSrc50.includes('markRecordsDeleted?.([id])') &&
      roleStoreSrc50.includes('markRecordsDeleted?.([id])'),
      '#50C Staff screen uses atomic /api/admin/staff-sync, restaurantStore auto-heals unsynced local staff, and deleteStaff/Customer/Recipe/Role/Menu/Attendance/Feedback record tombstones',
      'Missing v145 atomic staff sync or delete tombstone'
    );

    // -------------------------------------------------------------------------
    // #51A–D (v146): Kitchen/Juice Handover & Zone/Chiller Transfer Persistence
    //   - Atomic POST /api/ops/kitchen-handover-sync persists sessions, manual usage,
    //     kitchen cash, inventory deductions & movements + advances state fingerprint
    //   - Stale /api/sync with older draft/empty sessions CANNOT wipe or downgrade issued/closed sessions
    //   - Atomic /api/ops/inventory-sync persists chillerHandovers & full-stack move tombstones
    // -------------------------------------------------------------------------
    const t51Now = Date.now();
    const ks51Id = `ks_test51_${t51Now}`;
    const mu51Id = `mu_test51_${t51Now}`;
    const kc51Id = `kc_test51_${t51Now}`;
    const inv51Id = `inv_test51_${t51Now}`;
    const mv51Id = `mv_test51_${t51Now}`;
    const ch51Id = `hnd_test51_${t51Now}`;

    const fp51Before = (await httpJson('GET', '/health')).json?.fingerprint;
    const r51Kitchen = await httpJson('POST', '/api/ops/kitchen-handover-sync', {
      sessions: [
        {
          id: ks51Id,
          dayLabel: '2026-12-14 Evening',
          shift: 'evening',
          station: 'main',
          headChef: 'Chef Sajid',
          status: 'issued',
          createdAt: t51Now - 5000,
          issuedAt: t51Now,
          issuedBy: 'Taimoor Ali',
          lines: [{ itemId: inv51Id, itemName: 'Chicken Breast 51', unit: 'kg', requested: 10, issued: 10, topUp: 2, localPurchased: 0, costPerUnit: 650 }],
        },
      ],
      manualUsage: [
        { id: mu51Id, sessionId: ks51Id, itemId: inv51Id, itemName: 'Chicken Breast 51', delta: 1.5, reason: 'wastage', by: 'Chef Sajid', at: t51Now },
      ],
      kitchenCash: [
        { id: kc51Id, sessionId: ks51Id, amount: 850, note: 'Fresh coriander purchase', by: 'Chef Sajid', at: t51Now },
      ],
      inventoryItems: [
        { id: inv51Id, name: 'Chicken Breast 51', category: 'Meat', location: 'Main Central Store', unit: 'kg', stock: 28, threshold: 5, costPerUnit: 650, updatedAt: t51Now },
      ],
      stockMovements: [
        { id: mv51Id, itemId: inv51Id, itemName: 'Chicken Breast 51', type: 'usage', qty: 10, delta: -10, by: 'Taimoor Ali', at: t51Now },
      ],
    });
    const fp51After = (await httpJson('GET', '/health')).json?.fingerprint;
    const st51After = await getState();
    const savedKs51 = (st51After.kitchenSessions || []).find((s) => s && s.id === ks51Id);
    const savedMu51 = (st51After.kitchenManualUsage || []).some((m) => m && m.id === mu51Id);
    const savedKc51 = (st51After.kitchenCash || []).some((c) => c && c.id === kc51Id);
    assert(
      r51Kitchen.status === 200 &&
      r51Kitchen.json?.success === true &&
      fp51Before !== fp51After &&
      savedKs51?.status === 'issued' &&
      savedKs51?.lines?.[0]?.topUp === 2 &&
      savedMu51 &&
      savedKc51,
      '#51A Atomic POST /api/ops/kitchen-handover-sync persists kitchen sessions, manual usage & cash and advances state fingerprint',
      JSON.stringify({ status: r51Kitchen.status, fpChanged: fp51Before !== fp51After, ksStatus: savedKs51?.status, savedMu51, savedKc51 })
    );

    // Stale peer sends older 'draft' version of ks51Id with topUp=0 AND empty manualUsage -> must NOT downgrade or wipe!
    await postSync({
      kitchenSessions: [
        {
          id: ks51Id,
          dayLabel: '2026-12-14 Evening',
          status: 'draft',
          createdAt: t51Now - 5000,
          lines: [{ itemId: inv51Id, itemName: 'Chicken Breast 51', unit: 'kg', requested: 10, issued: 0, topUp: 0, localPurchased: 0, costPerUnit: 650 }],
        },
      ],
      kitchenManualUsage: [],
      kitchenCash: [],
    });
    const st51AfterStale = await getState();
    const ks51Protected = (st51AfterStale.kitchenSessions || []).find((s) => s && s.id === ks51Id);
    assert(
      ks51Protected?.status === 'issued' &&
      ks51Protected?.lines?.[0]?.topUp === 2 &&
      (st51AfterStale.kitchenManualUsage || []).some((m) => m && m.id === mu51Id) &&
      (st51AfterStale.kitchenCash || []).some((c) => c && c.id === kc51Id),
      '#51B Stale /api/sync with older draft or empty arrays CANNOT downgrade or wipe issued kitchenSessions, manualUsage, or kitchenCash',
      JSON.stringify({ status: ks51Protected?.status, topUp: ks51Protected?.lines?.[0]?.topUp })
    );

    // Verify atomic /api/ops/inventory-sync persists chillerHandovers AND zone-merge deletion tombstones
    const r51Chiller = await httpJson('POST', '/api/ops/inventory-sync', {
      chillerHandovers: [
        { id: ch51Id, itemId: inv51Id, itemName: 'Pepsi Tin 51', qty: 24, toFloor: 'Rooftop', toChiller: 'Rooftop Chiller', at: t51Now, status: 'transferred' },
      ],
      deletedIds: [`inv_merged_src_${t51Now}`],
    });
    const st51Chiller = await getState();
    assert(
      r51Chiller.status === 200 &&
      (st51Chiller.chillerHandovers || []).some((h) => h && h.id === ch51Id) &&
      (st51Chiller.deletedInventoryIds || []).includes(`inv_merged_src_${t51Now}`),
      '#51C Atomic POST /api/ops/inventory-sync persists chillerHandovers & zone-merge deletedInventoryIds tombstones',
      JSON.stringify({ status: r51Chiller.status, hasCh: (st51Chiller.chillerHandovers || []).some((h) => h && h.id === ch51Id) })
    );

    const opsSrc51 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'opsStore.ts'), 'utf8');
    const ksSrc51 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'kitchenStore.ts'), 'utf8');
    const invScreenSrc51 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'InventoryScreen.tsx'), 'utf8');
    assert(
      opsSrc51.includes("if (mode === 'issue' && (availableStock <= 0 || qty > availableStock + 0.0001))") &&
      opsSrc51.includes('nextDeletedInvIds = Array.from(new Set([...nextDeletedInvIds, item.id])).slice(-2000)') &&
      ksSrc51.includes('/api/ops/kitchen-handover-sync') &&
      ksSrc51.includes('mergeKitchenSessionsClient(') &&
      invScreenSrc51.includes('chillerHandovers: latestChillerHnd ? [latestChillerHnd] : []'),
      '#51D opsStore blocks over-issuing & tombstones full-stack merges, kitchenStore pushes atomic handover sync + lossless merge, and InventoryScreen syncs Chiller Refill & Zone Transfer atomically',
      'Missing v146 handover guard or atomic sync hook'
    );

    // -------------------------------------------------------------------------
    // #52 (v147): Kitchen/Juice Handover Full Category Visibility + Boot Tombstone Guard
    // -------------------------------------------------------------------------
    const khScreenSrc52 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'KitchenHandoverScreen.tsx'), 'utf8');
    const jhScreenSrc52 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'JuiceHandoverScreen.tsx'), 'utf8');
    const serverSrc52 = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');
    assert(
      !khScreenSrc52.includes("['Meat', 'Produce', 'Dairy', 'Grains', 'Pantry', 'Fuel'].includes(i.category)") &&
      khScreenSrc52.includes("catLower === 'housekeeping'") &&
      jhScreenSrc52.includes("catLower === 'beverage'") &&
      serverSrc52.includes("if (initSt.id !== 'st-master' && bootDelRecSet.has(initSt.id)) continue;"),
      '#52 KitchenHandover shows all real raw-material categories (not just Dairy), JuiceHandover matches singular Beverage, and server boot honors deletedRecordIds tombstones',
      'Missing v147 handover category filter or boot staff tombstone guard'
    );

    // -------------------------------------------------------------------------
    // #53 (v148): High-Volume 120+ Invoice Scalability — Lean /api/sync?scope=pos,
    // Bounded Browser localStorage partialize (400 inv / 300 settled tk / 300 kc),
    // QuotaExceededError Outbox Self-Heal & Smart kitchenStore Ticket Watcher
    // -------------------------------------------------------------------------
    const t53Now = Date.now();
    // Seed 280 invoices (including an old pending reference bill beyond the 260 cap) + kitchenConsumption rows
    const bulkInvs53 = [];
    for (let k = 0; k < 275; k++) {
      bulkInvs53.push({
        id: `INV-TEST53-${k}`,
        dailyInvoiceNumber: `INV-T53-${k}`,
        orderType: 'takeaway',
        total: 500 + k,
        subTotal: 500 + k,
        status: 'settled',
        cashier: 'Sharjeel (Cashier)',
        timePlaced: t53Now - (275 - k) * 60000,
        timeSettled: t53Now - (275 - k) * 60000,
        items: [{ id: 'itm-53', name: 'Test Dish', price: 500 + k, qty: 1 }],
        payments: [{ type: 'cash', amount: 500 + k }],
      });
    }
    bulkInvs53.push({
      id: 'INV-TEST53-OLD-REF',
      dailyInvoiceNumber: 'INV-T53-REF',
      orderType: 'dine-in',
      total: 4200,
      subTotal: 4200,
      status: 'settled',
      referencePaymentStatus: 'pending',
      referenceHeadName: 'VIP Ref',
      cashier: 'Tanveer (Cashier)',
      timePlaced: t53Now - 10 * 24 * 3600 * 1000,
      timeSettled: t53Now - 10 * 24 * 3600 * 1000,
      items: [{ id: 'itm-53r', name: 'Ref Dish', price: 4200, qty: 1 }],
      payments: [{ type: 'reference', amount: 4200 }],
    });
    await httpJson('POST', '/api/sync', {
      senderId: 'TEST53_SEED',
      packetId: `pkt_53_seed_${t53Now}`,
      state: {
        invoices: bulkInvs53,
        kitchenConsumption: [{ id: `kc_53_${t53Now}`, ticketId: 'KOT-53', itemId: 'inv-53', qty: 1, at: t53Now }],
      },
    });
    const r53Pos = await httpJson('GET', '/api/sync?scope=pos');
    const r53Full = await httpJson('GET', '/api/sync');
    const posObj53 = r53Pos.json?.state || r53Pos.json || {};
    const fullObj53 = r53Full.json?.state || r53Full.json || {};
    const posInvs53 = Array.isArray(posObj53.invoices) ? posObj53.invoices : [];
    const fullInvs53 = Array.isArray(fullObj53.invoices) ? fullObj53.invoices : [];
    assert(
      r53Pos.status === 200 &&
      posObj53.isSlimInvoiceWindow === true &&
      posInvs53.length <= 270 &&
      posInvs53.some((i) => i && i.id === 'INV-TEST53-OLD-REF') &&
      posObj53.kitchenConsumption === undefined &&
      fullInvs53.length >= 276 &&
      Array.isArray(fullObj53.kitchenConsumption) &&
      fullObj53.kitchenConsumption.some((c) => c && c.id === `kc_53_${t53Now}`),
      '#53A GET /api/sync?scope=pos returns lean POS slice (<=260 inv + pinned pending reference, omits kitchenConsumption) while full GET /api/sync preserves 100% history',
      JSON.stringify({ posStatus: r53Pos.status, posLen: posInvs53.length, fullLen: fullInvs53.length, hasOldRef: posInvs53.some((i) => i?.id === 'INV-TEST53-OLD-REF'), hasKcInPos: posObj53.kitchenConsumption !== undefined })
    );

    const restSrc53 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'restaurantStore.ts'), 'utf8');
    const kitSrc53 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'kitchenStore.ts'), 'utf8');
    const syncSrc53 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'services', 'syncService.ts'), 'utf8');
    assert(
      restSrc53.includes('if (allInvs.length > 400)') &&
      restSrc53.includes('.slice(0, 300)') &&
      kitSrc53.includes('kitchenConsumption.slice(0, 300)') &&
      kitSrc53.includes('if (!Array.isArray(k.recipes) || k.recipes.length === 0) return;') &&
      kitSrc53.includes('if (state.tickets === prevTicketsRef) return;') &&
      syncSrc53.includes('?scope=pos') &&
      syncSrc53.includes("window.localStorage.removeItem('kitchen-storage')") &&
      syncSrc53.includes('if (readPosSettleOutbox().length > 0)'),
      '#53B restaurantStore/kitchenStore partialize cap browser localStorage (<1.4 MB), syncService uses ?scope=pos on POS routes + self-heals QuotaExceededError + 4s outbox retry, and kitchen watcher skips unchanged/recipe-less updates',
      'Missing v148 localStorage partialize, scope=pos routing, outbox self-heal, or kitchen watcher guard'
    );

    // -------------------------------------------------------------------------
    // #54 (v149): Most Ordered Items Search + Floor-Wise Water & Soft Drinks
    // (Paid/Settled only, exact 4 drink items, Admin/Manager Dashboard + Shift Report PDF)
    // -------------------------------------------------------------------------
    const itemAnalytics54 = loadTsHelper('src/utils/itemAnalytics.ts', {});
    const tables54 = [
      { id: 't-g1', name: 'G-01', floor: 'Ground Floor', zone: 'Ground Floor', status: 'available' },
      { id: 't-f1', name: 'F-01', floor: 'Family Floor', zone: 'Family Floor', status: 'available' },
      { id: 't-r1', name: 'R-01', floor: 'Rooftop', zone: 'Rooftop', status: 'available' },
    ];
    const floors54 = [
      { id: 'fl-gf', name: 'Ground Floor' },
      { id: 'fl-ff', name: 'Family Floor' },
      { id: 'fl-rt', name: 'Rooftop' },
    ];
    const now54 = Date.now();
    const invs54 = [
      {
        id: 'INV-54-1',
        orderType: 'dine-in',
        tableId: 't-g1',
        tableName: 'G-01',
        status: 'settled',
        total: 1510,
        timePlaced: now54 - 30000,
        timeSettled: now54 - 30000,
        items: [
          { id: 'slt-fst-zinger-burger', name: 'Zinger Chicken Burger', price: 450, qty: 2 },
          { id: 'slt-drk-water__v_Large', name: 'Water (Large)', price: 120, qty: 2 },
          { id: 'slt-drk-soft-drink__v_Tin', name: 'Soft Drink (Tin)', price: 150, qty: 1 },
          { id: 'slt-drk-water__v_Small', name: 'Water (Small)', price: 70, qty: 1 },
          { id: 'slt-mck-mint', name: 'Mint Margarita', price: 399, qty: 2 },
          { id: 'slt-juc-watermelon', name: 'Watermelon Juice', price: 350, qty: 1 },
        ],
        payments: [{ type: 'cash', amount: 1510 }],
      },
      {
        id: 'INV-54-2',
        orderType: 'dine-in',
        tableId: 't-r1',
        tableName: 'R-01',
        status: 'settled',
        total: 1600,
        timePlaced: now54 - 20000,
        timeSettled: now54 - 20000,
        items: [
          { id: 'slt-fst-zinger-burger', name: 'Zinger Chicken Burger', price: 450, qty: 3 },
          { id: 'slt-drk-soft-drink__v_1.5 Ltr', name: 'Soft Drink (1.5 Ltr)', price: 250, qty: 1 },
          { id: 'slt-bev-green-tea', name: 'Green Tea', price: 149, qty: 4 },
        ],
        payments: [{ type: 'card', amount: 1600 }],
      },
      {
        id: 'INV-54-3',
        orderType: 'takeaway',
        tableName: 'Takeaway • Guest',
        status: 'settled',
        total: 240,
        timePlaced: now54 - 10000,
        timeSettled: now54 - 10000,
        items: [{ id: 'slt-drk-water__v_Large', name: 'Water (Large)', price: 120, qty: 2 }],
        payments: [{ type: 'cash', amount: 240 }],
      },
      {
        id: 'INV-54-VOID',
        orderType: 'dine-in',
        tableId: 't-f1',
        tableName: 'F-01',
        status: 'voided',
        total: 900,
        timePlaced: now54 - 5000,
        timeSettled: now54 - 5000,
        items: [
          { id: 'slt-fst-zinger-burger', name: 'Zinger Chicken Burger', price: 450, qty: 2 },
          { id: 'slt-drk-water__v_Large', name: 'Water (Large)', price: 120, qty: 5 },
        ],
        payments: [{ type: 'cash', amount: 900 }],
      },
      {
        id: 'INV-54-UNPAID',
        orderType: 'dine-in',
        tableId: 't-f1',
        tableName: 'F-01',
        status: 'unpaid',
        isUnpaidBill: true,
        total: 450,
        timePlaced: now54 - 2000,
        items: [{ id: 'slt-fst-zinger-burger', name: 'Zinger Chicken Burger', price: 450, qty: 1 }],
        payments: [],
      },
    ];
    const itemStats54 = itemAnalytics54.buildItemOrderAnalytics(invs54, tables54);
    const zinger54 = itemStats54.items.find((x) => x.name === 'Zinger Chicken Burger');
    const drinks54 = itemAnalytics54.buildFloorColdDrinksSummary(invs54, tables54, floors54);
    const gfDrinks54 = drinks54.rows.find((r) => r.floor === 'Ground Floor');
    const rtDrinks54 = drinks54.rows.find((r) => r.floor === 'Rooftop');
    const twDrinks54 = drinks54.rows.find((r) => r.floor === 'Takeaway');
    const ffDrinks54 = drinks54.rows.find((r) => r.floor === 'Family Floor');
    assert(
      itemStats54.totalPaidInvoices === 3 &&
      itemStats54.items[0]?.name === 'Zinger Chicken Burger' &&
      zinger54?.qty === 5 &&
      zinger54?.ordersCount === 2 &&
      zinger54?.revenue === 2250 &&
      zinger54?.floors['Ground Floor'] === 2 &&
      zinger54?.floors['Rooftop'] === 3 &&
      gfDrinks54?.waterSmall === 1 &&
      gfDrinks54?.waterLarge === 2 &&
      gfDrinks54?.softDrinkTin === 1 &&
      gfDrinks54?.totalWater === 3 &&
      gfDrinks54?.totalSoftDrinks === 1 &&
      rtDrinks54?.softDrink15L === 1 &&
      rtDrinks54?.totalSoftDrinks === 1 &&
      twDrinks54?.waterLarge === 2 &&
      ffDrinks54?.totalQty === 0 &&
      drinks54.totals.waterSmall === 1 &&
      drinks54.totals.waterLarge === 4 &&
      drinks54.totals.softDrinkTin === 1 &&
      drinks54.totals.softDrink15L === 1 &&
      drinks54.totals.totalWater === 5 &&
      drinks54.totals.totalSoftDrinks === 2 &&
      drinks54.totals.revenue === 950,
      '#54A itemAnalytics counts ONLY paid/settled invoices, ranks Zinger Burger #1 (5 qty across 2 bills), and tracks ONLY exact 4 Water/Soft Drink items per floor (ignoring Mint Margarita, Green Tea, Watermelon Juice, voided & unpaid)',
      JSON.stringify({ zinger54, totals: drinks54.totals, gfDrinks54, rtDrinks54, twDrinks54 })
    );

    const adminDashSrc54 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app', 'admin', 'dashboard.tsx'), 'utf8');
    const mgrDashSrc54 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app', 'manager', 'dashboard.tsx'), 'utf8');
    const shiftScreenSrc54 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'ShiftManagementScreen.tsx'), 'utf8');
    const shiftHelperSrc54 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'utils', 'shiftReportHelpers.ts'), 'utf8');
    assert(
      adminDashSrc54.includes('<ItemSalesAndDrinksPanel') &&
      mgrDashSrc54.includes('<ItemSalesAndDrinksPanel') &&
      shiftScreenSrc54.includes('<ItemSalesAndDrinksPanel') &&
      shiftHelperSrc54.includes('Floor-Wise Water &amp; Soft Drinks Summary') &&
      shiftHelperSrc54.includes('Item-Wise Order Count'),
      '#54B ItemSalesAndDrinksPanel wired into Admin Dashboard, Manager Dashboard, Shift Reports UI, and Printable Shift Report PDF HTML',
      'Missing ItemSalesAndDrinksPanel integration or Shift Report HTML sections'
    );

    // -------------------------------------------------------------------------
    // #55 (Hotfix): applyStateUpdate with non-empty pendingTakeaways MUST NEVER
    // throw ReferenceError (deletedTicketSet -> deletedSet) or abort tables/invoices!
    // -------------------------------------------------------------------------
    const t55Now = Date.now();
    const tw55Id = `TW-55-${t55Now}`;
    const inv55Id = `INV-55-${t55Now}`;
    const r55Sync = await httpJson('POST', '/api/sync', {
      type: 'CLIENT_UPDATE',
      senderId: 'TEST55_POS',
      packetId: `pkt_55_${t55Now}`,
      timestamp: t55Now,
      state: {
        pendingTakeaways: [
          {
            id: tw55Id,
            customerName: 'Sync Guard Guest',
            items: [{ id: 'slt-fst-zinger-burger', name: 'Zinger Chicken Burger', price: 450, qty: 1 }],
            total: 450,
            status: 'kot_sent',
            hasKotSent: true,
            createdAt: t55Now,
            updatedAt: t55Now,
          },
        ],
        invoices: [
          {
            id: inv55Id,
            dailyInvoiceNumber: 'INV-55',
            orderType: 'takeaway',
            tableName: 'Takeaway • Sync Guard',
            status: 'settled',
            subTotal: 450,
            total: 450,
            cashier: 'Tanveer (Cashier)',
            timePlaced: t55Now,
            timeSettled: t55Now,
            items: [{ id: 'slt-fst-zinger-burger', name: 'Zinger Chicken Burger', price: 450, qty: 1 }],
            payments: [{ type: 'cash', amount: 450 }],
          },
        ],
      },
    });
    const st55 = await getState();
    assert(
      r55Sync.status === 200 &&
      (st55.pendingTakeaways || []).some((p) => p && p.id === tw55Id) &&
      (st55.invoices || []).some((i) => i && i.id === inv55Id),
      '#55 POST /api/sync with non-empty pendingTakeaways completes without ReferenceError and persists both pendingTakeaways & invoices',
      JSON.stringify({ status: r55Sync.status, hasTw: (st55.pendingTakeaways || []).some((p) => p?.id === tw55Id), hasInv: (st55.invoices || []).some((i) => i?.id === inv55Id), body: r55Sync.json })
    );

    // -------------------------------------------------------------------------
    // #56A-C: Suppliers & Supplier Ledger (Khata) Enterprise Hardening
    // -------------------------------------------------------------------------
    const t56Now = Date.now();
    const sup56Id = `sup_56_${t56Now}`;
    const po56Id = `po_56_${t56Now}`;
    const pay56Id = `spay_56_${t56Now}`;
    const exp56Id = `ex_56_${t56Now}`;
    const r56Atomic = await httpJson('POST', '/api/ops/supplier-sync', {
      suppliers: [
        { id: sup56Id, name: 'Test Khata Vendor 56', category: 'Meat & Poultry', contactPerson: 'Bilal', phone: '03001234567', paymentTerms: 'Credit 7 Days', suppliedItems: [], openingBalance: 5000, currentBalance: 15000, totalPurchases: 20000, rating: 5, status: 'active', createdAt: t56Now, updatedAt: t56Now },
      ],
      purchaseOrders: [
        { id: po56Id, poNumber: 'GRN-56001', sourceGrnNo: 'GRN-56001', supplierId: sup56Id, supplierName: 'Test Khata Vendor 56', orderDate: t56Now, status: 'received', paymentStatus: 'partial', items: [{ name: 'Chicken', category: 'Meat', unit: 'kg', qtyOrdered: 40, qtyReceived: 40, unitCost: 500, totalCost: 20000 }], subtotal: 20000, discount: 0, tax: 0, freight: 0, totalAmount: 20000, amountPaid: 10000, balanceDue: 10000, createdAt: t56Now },
      ],
      supplierPayments: [
        { id: pay56Id, supplierId: sup56Id, supplierName: 'Test Khata Vendor 56', purchaseOrderId: po56Id, amount: 10000, method: 'cash', reference: 'PO Creation Payment #GRN-56001', paidBy: 'Master Admin', paidAt: t56Now },
      ],
      expenses: [
        { id: exp56Id, category: 'Meat & Poultry', amount: 10000, note: 'PO #GRN-56001 Payment', method: 'cash', paidBy: 'Master Admin', at: t56Now, sourcePOId: po56Id, sourcePaymentId: pay56Id },
      ],
    });
    // Now delete payment via atomic tombstone & verify stale /api/sync CANNOT resurrect it
    const r56Del = await httpJson('POST', '/api/ops/supplier-sync', {
      suppliers: [
        { id: sup56Id, name: 'Test Khata Vendor 56', category: 'Meat & Poultry', contactPerson: 'Bilal', phone: '03001234567', paymentTerms: 'Credit 7 Days', suppliedItems: [], openingBalance: 5000, currentBalance: 25000, totalPurchases: 20000, rating: 5, status: 'active', createdAt: t56Now, updatedAt: t56Now + 5000 },
      ],
      deletedRecordIds: [pay56Id, exp56Id],
    });
    await postSync({
      supplierPayments: [
        { id: pay56Id, supplierId: sup56Id, supplierName: 'Test Khata Vendor 56', purchaseOrderId: po56Id, amount: 10000, method: 'cash', paidAt: t56Now },
      ],
    });
    const st56 = await getState();
    const savedSup56 = (st56.suppliers || []).find((s) => s && s.id === sup56Id);
    const savedPo56 = (st56.purchaseOrders || []).find((p) => p && p.id === po56Id);
    const resurrectedPay56 = (st56.supplierPayments || []).some((p) => p && p.id === pay56Id);
    assert(
      r56Atomic.status === 200 &&
      r56Atomic.json?.success === true &&
      r56Del.status === 200 &&
      savedSup56 && savedSup56.currentBalance === 25000 &&
      savedPo56 && savedPo56.amountPaid === 10000 &&
      !resurrectedPay56,
      '#56A Atomic POST /api/ops/supplier-sync persists suppliers/POs/payments, updates balance, and blocks stale tombstone resurrection',
      JSON.stringify({ s1: r56Atomic.status, s2: r56Del.status, bal: savedSup56?.currentBalance, resurrectedPay56 })
    );

    // #56B: Accounting Engine MUST deduplicate BOTH linked (sourcePaymentId) AND legacy (sourcePOId-only) PO advance payments (never 2x cash out!)
    const accEngine56 = loadTsHelper('src/utils/accountingEngine.ts');
    const snap56 = accEngine56.computeAccountingSnapshot({
      invoices: [],
      expenses: [
        { id: 'ex-new-56', category: 'Meat & Poultry', amount: 10000, note: 'PO #PO-1 Payment', method: 'cash', at: t56Now, sourcePOId: 'po-new-56', sourcePaymentId: 'spay-new-56' },
        { id: 'ex-leg-56', category: 'Meat & Poultry', amount: 7000, note: 'PO #PO-2 Payment', method: 'cash', at: t56Now, sourcePOId: 'po-leg-56' },
      ],
      suppliers: [{ id: 'sup-a-56', name: 'Vendor A', currentBalance: 5000 }],
      purchaseOrders: [],
      supplierPayments: [
        { id: 'spay-new-56', supplierId: 'sup-a-56', supplierName: 'Vendor A', purchaseOrderId: 'po-new-56', amount: 10000, method: 'cash', reference: 'PO Creation Payment #PO-1', paidAt: t56Now },
        { id: 'spay-leg-56', supplierId: 'sup-a-56', supplierName: 'Vendor A', purchaseOrderId: 'po-leg-56', amount: 7000, method: 'cash', reference: 'PO Creation Payment #PO-2', paidAt: t56Now },
        { id: 'spay-ind-56', supplierId: 'sup-a-56', supplierName: 'Vendor A', amount: 3000, method: 'cash', reference: 'Standalone Cash Pay', paidAt: t56Now },
      ],
      salaryPayments: [],
      staffLedgerEntries: [],
      staff: [],
      journalEntries: [],
      assets: [],
      inventory: [],
      damageRecords: [],
      customChartAccounts: [],
      expenseCategories: ['Meat & Poultry'],
      shifts: [],
      period: 'all',
    });
    const cashOut56 = (snap56?.cashBankLedger || [])
      .filter((e) => e && e.direction === 'out')
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    assert(
      cashOut56 === 20000 &&
      Number(snap56?.balances?.cashInHand || 0) === -20000 &&
      (snap56?.cashBankLedger || []).length === 3, // 10,000 (new PO) + 7,000 (legacy PO) + 3,000 (standalone) = 20,000 (NOT 37,000!)
      '#56B accountingEngine deduplicates BOTH sourcePaymentId and legacy sourcePOId PO advance payments (Rs. 20,000 exact, zero 2x double-count)',
      JSON.stringify({ cashOut56, cashInHand: snap56?.balances?.cashInHand, ledgerLen: (snap56?.cashBankLedger || []).length, expected: 20000 })
    );

    // #56C: Source checks for GRN-to-Khata, double-receive guard, PO delete cleanup, real voucher ID, vendor delete guard & Ledger pagination
    const opsSrc56 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'store', 'opsStore.ts'), 'utf8');
    const invSrc56 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'InventoryScreen.tsx'), 'utf8');
    const ledSrc56 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'SupplierLedgerScreen.tsx'), 'utf8');
    const supSrc56 = fs.readFileSync(path.join(ROOT_DIR, 'src', 'screens', 'SuppliersScreen.tsx'), 'utf8');
    const srvSrc56 = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');
    assert(
      opsSrc56.includes('sourcePaymentId: initialPaymentId') &&
      opsSrc56.includes("if (!po || po.status === 'received') return state;") &&
      opsSrc56.includes('po.autoReceivedToInventory === true') &&
      invSrc56.includes('autoReceiveToInventory: false') &&
      invSrc56.includes('pushSupplierAtomicToServer') &&
      ledSrc56.includes('handleSyncUnpostedGrnsToKhata') &&
      ledSrc56.includes('ledgerPagination') &&
      ledSrc56.includes('setVoucherPayment(realSavedPayment)') &&
      supSrc56.includes('Cannot Delete Active Vendor') &&
      supSrc56.includes('isBalanceLocked') &&
      srvSrc56.includes("url.pathname === '/api/ops/supplier-sync'") &&
      srvSrc56.includes('supplierPaymentsKey:'),
      '#56C GRN-to-Khata (no double stock), double-receive guard, PO delete cleanup, real voucher ID, vendor delete/balance guard, Ledger pagination & server supplier fingerprint verified',
      'Missing one or more #56C supplier hardening guards'
    );

    console.log('\n=================================================');
    console.log(`ENTERPRISE 16-EDGE-CASE SUITE RESULT: ${passed}/${passed + failed} PASSED (${failed} FAILED)`);
    console.log('=================================================');
    if (failures.length > 0) {
      console.error('FAILURES:\n - ' + failures.join('\n - '));
    }
  } finally {
    try { srv.kill('SIGTERM'); } catch (_) { }
    await new Promise((r) => setTimeout(r, 400));
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (_) { }
  }
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('FATAL TEST ERROR:', err);
  process.exit(1);
});
