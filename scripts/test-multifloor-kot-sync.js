/**
 * Automated End-to-End Multi-Floor Sync, Offline Recovery & KOT/SOT Sequence Test Suite.
 * Spins up an isolated copy of server.js on an ephemeral port using a temp data directory
 * (zero impact on live C:\SultanRestaurant\server-data.json).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const assert = require('assert');

const ROOT_DIR = path.resolve(__dirname, '..');
const TEST_PORT = 15099;

function buildIsolatedServerDir() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sultan-test-'));
  let src = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');

  // Isolate ports, disable cloud Firestore sync, disable peer UDP mesh & cross-directory writes
  src = src
    .replace('const PORT = process.env.PORT || 5050;', `const PORT = ${TEST_PORT};`)
    .replace('const PEER_UDP_PORT = 5052;', 'const PEER_UDP_PORT = 15052;')
    .replace("const IS_DEV_WORKSTATION = process.env.SULTAN_DISABLE_CLOUD_SYNC === '1';", 'const IS_DEV_WORKSTATION = true;')
    .replace('function pushToFirestoreCloud(forceImmediate = false) {', 'function pushToFirestoreCloud() { return; } function _disabledPush() {')
    .replace('function initLanPeerMesh() {', 'function initLanPeerMesh() { return; } function _disabledMesh() {')
    .replace('function findBestBackupSnapshot() {', 'function findBestBackupSnapshot() { return null; } function _disabledFindBak() {')
    .replace('function restoreHistoricalOperationalRecordsFromBackups(', 'function restoreHistoricalOperationalRecordsFromBackups() { return 0; } function _disabledRestore(')
    .replace(/const VAULT_DIR = .*?;/, `const VAULT_DIR = ${JSON.stringify(path.join(tmpDir, 'vault'))};`)
    .replace(/'C:\\\\SultanRestaurant\\\\server-data\.json',/g, '')
    .replace(/'C:\\\\Users\\\\Nizaam Digital Sol\\\\Desktop\\\\SultanResturant\\\\server-data\.json',/g, '')
    .replace(/'C:\\\\Users\\\\Nizaam Digital Sol\\\\Desktop\\\\SultanRestaurant-App\\\\server-data\.json',/g, '')
    .replace('listenDualStack(\n  server5000,', 'if (false) listenDualStack(\n  server5000,')
    .replace('if (server80) {', 'if (false && server80) {');

  // Seed 2 real tables so test exercises full table/ticket reconciliation
  const seedState = {
    tables: [
      { id: 't-ground-5', name: 'G-05', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'available', orders: [], billTotal: 0 },
      { id: 't-roof-2', name: 'R-02', floor: 'Rooftop', zone: 'Rooftop', seats: 4, status: 'available', orders: [], billTotal: 0 },
    ],
    tickets: [],
    menuItems: [
      { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, category: 'Pakistani - Karahi', station: 'main' },
      { id: 'drink-mint', name: 'Mint Margarita', price: 399, category: 'Mocktail', station: 'juice' },
    ],
    shifts: [],
    activeShiftId: null,
    invoices: [],
    lastUpdated: Date.now() + 60000,
  };
  fs.writeFileSync(path.join(tmpDir, 'server-data.json'), JSON.stringify(seedState, null, 2));
  fs.copyFileSync(path.join(ROOT_DIR, 'printerHelper.js'), path.join(tmpDir, 'printerHelper.js'));
  fs.writeFileSync(path.join(tmpDir, 'server.js'), src, 'utf8');
  return tmpDir;
}

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${baseUrl}/health`);
      if (r.ok) return await r.json();
    } catch (_) { }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Test server failed to start');
}

async function runTests() {
  const tmpDir = buildIsolatedServerDir();
  const baseUrl = `http://127.0.0.1:${TEST_PORT}`;
  const wsUrl = `ws://127.0.0.1:${TEST_PORT}`;
  const srvProc = spawn(process.execPath, [path.join(tmpDir, 'server.js')], {
    cwd: tmpDir,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      SULTAN_DISABLE_CLOUD_SYNC: '1',
      NODE_PATH: path.join(ROOT_DIR, 'node_modules'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvErr = '';
  srvProc.stderr.on('data', (d) => { srvErr += d.toString(); });

  let wsKds = null;
  const wsEvents = [];

  try {
    const h = await waitForHealth(baseUrl).catch((e) => {
      throw new Error(`${e.message} (stderr: ${srvErr.slice(0, 600)})`);
    });
    assert.strictEqual(h.status, 'online', 'Health must be online');
    assert.ok(typeof h.timestamp === 'number', 'Health timestamp present');

    // Connect WebSocket listener (simulates Kitchen / Juice KDS)
    wsKds = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      wsKds.once('open', resolve);
      wsKds.once('error', reject);
    });
    wsKds.on('message', (buf) => {
      try {
        wsEvents.push(JSON.parse(buf.toString()));
      } catch (_) { }
    });

    // Test WS PING -> PONG with serverTime
    wsKds.send(JSON.stringify({ type: 'PING' }));
    await new Promise((r) => setTimeout(r, 200));
    const pongMsg = wsEvents.find((e) => e.type === 'PONG');
    assert.ok(pongMsg && typeof pongMsg.serverTime === 'number', 'WS PONG must return serverTime');

    // 1. Open new Shift -> verify Kitchen KOT #1 & Juice SOT #1 reset
    const shiftId = 'SH-20261128-01';
    const now = Date.now();
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_GROUND',
        packetId: 'pkt_shift_1',
        state: {
          shifts: [{ id: shiftId, shiftType: 'Morning', registerId: 'C1', cashierId: 'c1', cashierName: 'Cashier', openedAt: now, openedBy: 'Cashier', openingFloat: 5000, status: 'open' }],
          activeShiftId: shiftId,
        },
      }),
    });

    let seqMain = await (await fetch(`${baseUrl}/api/kot/sequence-status?station=main`)).json();
    let seqJuice = await (await fetch(`${baseUrl}/api/kot/sequence-status?station=juice`)).json();
    assert.strictEqual(seqMain.shiftId, shiftId, 'Kitchen shiftId updated');
    assert.strictEqual(seqMain.kitchenSeq, 0, 'Kitchen seq starts at 0 before first order');
    assert.strictEqual(seqJuice.juiceSeq, 0, 'Juice seq starts at 0 before first order');

    // 2. Order Taker (APK) sends mixed order (Kitchen + Juice) -> Kitchen KOT #1 AND Juice SOT #1
    const kot1 = {
      id: 'KOT-1001',
      tableId: 't-ground-5',
      tableName: 'G-05',
      server: 'Zulfiqar',
      timePlaced: now + 100,
      status: 'pending',
      items: [
        { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main', completed: false, itemStatus: 'pending' },
        { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 2, station: 'juice', completed: false, itemStatus: 'pending' },
      ],
    };
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ORDER_TAKER_APK',
        packetId: 'pkt_kot_1001',
        state: {
          tickets: [kot1],
          tables: [{ id: 't-ground-5', name: 'G-05', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'occupied', occupiedSince: now + 100, billTotal: 2598, server: 'Zulfiqar' }],
        },
      }),
    });

    // 3. Re-post same KOT-1001 via /api/print/kot -> MUST be idempotent (must NOT increment to #2!)
    const printRes1 = await (await fetch(`${baseUrl}/api/print/kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: kot1, station: 'all' }),
    })).json();
    assert.strictEqual(printRes1.kitchenKotSeq, 1, 'Kitchen KOT must remain #1');
    assert.strictEqual(printRes1.juiceKotSeq, 1, 'Juice SOT must remain #1');

    // 4. Order Taker tablet offline for 12 minutes due to router drop -> reconnects with 12-min-old pending KOT-1002 (Kitchen only)
    wsEvents.length = 0;
    const twelveMinAgo = Date.now() - 12 * 60 * 1000;
    const kot2Offline = {
      id: 'KOT-1002',
      tableId: 't-roof-2',
      tableName: 'R-02',
      server: 'Qasim',
      timePlaced: twelveMinAgo,
      status: 'pending',
      items: [
        { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 2, station: 'main', completed: false, itemStatus: 'pending' },
      ],
    };
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ORDER_TAKER_OFFLINE_APK',
        packetId: 'pkt_kot_1002',
        state: {
          tickets: [kot2Offline],
          tables: [{ id: 't-roof-2', name: 'R-02', floor: 'Rooftop', zone: 'Rooftop', seats: 4, status: 'occupied', occupiedSince: twelveMinAgo, billTotal: 3600, server: 'Qasim' }],
        },
      }),
    });
    await new Promise((r) => setTimeout(r, 200));

    seqMain = await (await fetch(`${baseUrl}/api/kot/sequence-status?station=main`)).json();
    seqJuice = await (await fetch(`${baseUrl}/api/kot/sequence-status?station=juice`)).json();
    assert.strictEqual(seqMain.kitchenSeq, 2, '12-min offline Kitchen order got KOT #2');
    assert.strictEqual(seqJuice.juiceSeq, 1, 'Juice SOT stayed at #1 (no juice items on KOT-1002)');
    const alertForKot2 = wsEvents.find((e) => e.type === 'NEW_ORDER_ALERT' && e.ticket && e.ticket.id === 'KOT-1002');
    assert.ok(alertForKot2, '12-min offline KOT-1002 still emitted NEW_ORDER_ALERT to KDS');

    // 5. Cashier places Juice-only order KOT-1003 via WS -> verifies SYNC_ACK + Juice SOT #2 (Kitchen stays #2)
    wsEvents.length = 0;
    const kot3Juice = {
      id: 'KOT-1003',
      tableId: 'takeaway',
      tableName: 'Takeaway',
      server: 'Tanveer (POS)',
      timePlaced: Date.now(),
      status: 'pending',
      items: [{ id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 1, station: 'juice', completed: false, itemStatus: 'pending' }],
    };
    wsKds.send(JSON.stringify({
      type: 'CLIENT_UPDATE',
      senderId: 'CASHIER_WS',
      packetId: 'pkt_ws_1003',
      state: { tickets: [kot3Juice] },
    }));
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(wsEvents.some((e) => e.type === 'SYNC_ACK' && e.packetId === 'pkt_ws_1003'), 'Server sent WS SYNC_ACK');
    seqMain = await (await fetch(`${baseUrl}/api/kot/sequence-status?station=main`)).json();
    seqJuice = await (await fetch(`${baseUrl}/api/kot/sequence-status?station=juice`)).json();
    assert.strictEqual(seqMain.kitchenSeq, 2, 'Kitchen KOT stayed at #2 on Juice-only order');
    assert.strictEqual(seqJuice.juiceSeq, 3, 'Juice KOT got unified order #3');

    // 6. Test Recovery endpoint when Kitchen asks for missing KOT #1
    const recResp = await (await fetch(`${baseUrl}/api/kot/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ station: 'main', missingSeqs: [1, 99] }),
    })).json();
    assert.strictEqual(recResp.recovered[0].found, true, 'Missing KOT #1 recovered from server');
    assert.strictEqual(recResp.recovered[0].ticket.id, 'KOT-1001', 'Recovered ticket matches KOT-1001');
    assert.strictEqual(recResp.recovered[1].found, false, 'Unknown #99 reports diagnostic cleanly');

    // 7. Ground Cashier settles G-05 -> Rooftop PC sends STALE snapshot trying to re-occupy G-05 & resurrect KOT-1001
    const settleTs = Date.now() + 500;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'GROUND_CASHIER',
        packetId: 'pkt_settle_g05',
        state: {
          tickets: [{ ...kot1, status: 'served', isSettled: true, settledAt: settleTs, settledTableId: 't-ground-5', tableId: 'SETTLED-HISTORY' }],
          tables: [{ id: 't-ground-5', name: 'G-05', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'available', billTotal: 0, orders: [], lastSettledAt: settleTs }],
        },
      }),
    });

    // Rooftop PC (with OLD cache, missing occupiedSince & active stale KOT-1001) syncs AFTER settlement
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ROOFTOP_STALE_PC',
        packetId: 'pkt_rooftop_stale_1',
        state: {
          tickets: [{ ...kot1, isSettled: false, status: 'pending' }],
          tables: [
            { id: 't-ground-5', name: 'G-05', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'occupied', billTotal: 2598, server: 'Zulfiqar' }, // missing occupiedSince!
            { id: 't-roof-2', name: 'R-02', floor: 'Rooftop', zone: 'Rooftop', seats: 4, status: 'available', lastSettledAt: 0 }, // unhydrated client trying to clear active R-02!
          ],
        },
      }),
    });

    const afterState = await (await fetch(`${baseUrl}/api/sync`)).json();
    const g05 = afterState.tables.find((t) => t.id === 't-ground-5');
    const r02 = afterState.tables.find((t) => t.id === 't-roof-2');
    const kot1After = afterState.tickets.find((t) => t.id === 'KOT-1001');

    assert.strictEqual(g05.status, 'available', 'CRITICAL: Stale Rooftop PC must NOT re-occupy settled G-05!');
    assert.strictEqual(g05.billTotal, 0, 'G-05 billTotal must remain 0');
    assert.strictEqual(kot1After.isSettled, true, 'Settled KOT-1001 must NOT be reverted to active!');
    assert.strictEqual(r02.status, 'occupied', 'Unhydrated client with lastSettledAt=0 must NOT erase active R-02!');
    assert.ok(Array.isArray(afterState.settledTicketIds) && afterState.settledTicketIds.includes('KOT-1001'), 'KOT-1001 tracked in settledTicketIds');

    // 8. Simulate KOT-1001 aged out of tickets list, stale client sends KOT-1001 again -> must NEVER resurrect!
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ROOFTOP_STALE_PC_2',
        packetId: 'pkt_rooftop_stale_2',
        state: {
          tickets: [{ id: 'KOT-1001', tableId: 't-ground-5', tableName: 'G-05', server: 'Zulfiqar', timePlaced: now + 100, status: 'pending', isSettled: false, items: kot1.items }],
        },
      }),
    });
    const afterResurrectTry = await (await fetch(`${baseUrl}/api/sync`)).json();
    const activeForG05 = afterResurrectTry.tickets.filter((t) => t.tableId === 't-ground-5' && !t.isSettled);
    assert.strictEqual(activeForG05.length, 0, 'No stale pre-settlement KOT can resurrect on settled G-05!');

    // 9. Regression test for invoiceSequenceState TDZ crash in /api/sync
    const dayStartNow = Date.now() - 3600 * 1000;
    const seqSyncRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_SHARJEEL',
        packetId: 'pkt_seq_sync_test',
        state: {
          operationalDayStartAt: dayStartNow,
          invoiceSequenceState: { dayStartAt: dayStartNow, lastSeq: 4, pendingByTableId: {} },
        },
      }),
    });
    assert.strictEqual(seqSyncRes.status, 200, 'POST /api/sync with invoiceSequenceState must succeed (no TDZ error)');

    // 10. Atomic /api/pos/mark-billed keeps table BILLED even if stale client sends 'occupied'
    const markRes = await fetch(`${baseUrl}/api/pos/mark-billed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 't-roof-2',
        invoiceId: 'TMP-5',
        dailyInvoiceNumber: 'TMP-5',
        seq: 5,
        orders: [{ id: 'm1', name: 'Karahi', price: 1899, qty: 1 }],
        billTotal: 1899,
      }),
    });
    assert.strictEqual(markRes.status, 200, '/api/pos/mark-billed succeeds');

    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'TABLET_OLD_ECHO',
        packetId: 'pkt_tablet_old_echo',
        state: {
          tables: [
            { id: 't-roof-2', name: 'R-02', floor: 'Rooftop', zone: 'Rooftop', seats: 4, status: 'occupied', ordersUpdatedAt: now - 5000, billTotal: 1899 },
          ],
        },
      }),
    });
    const billedState = await (await fetch(`${baseUrl}/api/sync`)).json();
    const r02Billed = billedState.tables.find((t) => t.id === 't-roof-2');
    assert.strictEqual(r02Billed.status, 'billed', 'Stale occupied echo must NOT un-bill a Pending Bill table');
    assert.strictEqual(r02Billed.lastInvoiceId, 'TMP-5', 'TMP-5 preserved on billed table');

    // 11. Atomic /api/pos/settle-bill saves invoice, settles KOT-1002, and releases R-02
    const inv5 = {
      id: 'INV-5',
      invoiceSeq: 5,
      dailyInvoiceNumber: 'INV-5',
      orderType: 'dine-in',
      tableId: 't-roof-2',
      tableName: 'R-02',
      timePlaced: now,
      timeSettled: Date.now(),
      items: [{ id: 'm1', name: 'Karahi', price: 1899, qty: 1, completed: true }],
      subTotal: 1899,
      discount: 0,
      tax: 0,
      total: 1899,
      payments: [{ type: 'cash', amount: 1899 }],
      status: 'paid',
    };
    const settleRes = await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoice: inv5,
        tableId: 't-roof-2',
        settleBeforeMs: Date.now(),
      }),
    });
    assert.strictEqual(settleRes.status, 200, '/api/pos/settle-bill returns 200');
    const afterSettle = await (await fetch(`${baseUrl}/api/sync`)).json();
    const r02After = afterSettle.tables.find((t) => t.id === 't-roof-2');
    const kot2After = afterSettle.tickets.find((t) => t.id === 'KOT-1002');
    const inv5Saved = afterSettle.invoices.find((i) => i.id === 'INV-5');
    assert.ok(inv5Saved, 'INV-5 saved atomically on server');
    assert.strictEqual(r02After.status, 'available', 'R-02 released cleanly to available');
    assert.strictEqual(kot2After.isSettled, true, 'KOT-1002 marked settled atomically');
    assert.strictEqual(afterSettle.invoiceSequenceState.lastSeq, 5, 'invoiceSequenceState updated to 5');
    assert.strictEqual(afterSettle.invoiceSequenceState.pendingByTableId['t-roof-2'], undefined, 'pendingByTableId cleared on settlement');

    // 12. Untouched client sending stale 'available' table (e.g. from morning or KDS) must NOT wipe active/billed tables or active KOTs
    // (Also verifies tablet with slightly slower timePlaced clock succeeds when occupiedSince > settleTs!)
    const orderNow = settleTs + 1000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'WAITER_TABLET_G05',
        packetId: 'pkt_occupy_g05_again',
        state: {
          tickets: [{
            id: 'KOT-2005',
            tableId: 't-ground-5',
            tableName: 'G-05',
            server: 'Asim',
            timePlaced: settleTs - 100,
            status: 'pending',
            items: [{ id: 'm1', name: 'Karahi', price: 1899, qty: 1, station: 'main', completed: false }],
          }],
          tables: [{
            id: 't-ground-5',
            name: 'G-05',
            floor: 'Ground Floor',
            zone: 'Ground Floor',
            seats: 4,
            status: 'occupied',
            occupiedSince: orderNow,
            ordersUpdatedAt: orderNow,
            billTotal: 1899,
            orders: [{ id: 'm1', name: 'Karahi', price: 1899, qty: 1 }],
          }],
        },
      }),
    });
    // Juice Bar KDS or Admin PC sends an unrelated update carrying G-05 as 'available' with morning's old lastSettledAt
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'KDS_JUICE_UNTOUCHED',
        packetId: 'pkt_kds_stale_table_echo',
        state: {
          tables: [{
            id: 't-ground-5',
            name: 'G-05',
            floor: 'Ground Floor',
            zone: 'Ground Floor',
            seats: 4,
            status: 'available',
            lastSettledAt: settleTs, // old pre-order release timestamp!
          }],
        },
      }),
    });
    const afterStaleEcho = await (await fetch(`${baseUrl}/api/sync`)).json();
    const g05Protected = afterStaleEcho.tables.find((t) => t.id === 't-ground-5');
    const kot2005Protected = afterStaleEcho.tickets.find((t) => t.id === 'KOT-2005');
    assert.strictEqual(g05Protected.status, 'occupied', 'Stale KDS echo with old lastSettledAt must NOT flip occupied G-05 to available');
    assert.strictEqual(Boolean(kot2005Protected.isSettled), false, 'Stale KDS echo must NOT retire active KOT-2005');

    // 13. +13h future skewed clock timestamp on a client must be clamped to server time and cannot poison table
    const futureSkewTs = Date.now() + 13 * 3600 * 1000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_SKEWED_CLOCK',
        packetId: 'pkt_future_clock_skew',
        state: {
          tables: [{
            id: 't-ground-5',
            name: 'G-05',
            floor: 'Ground Floor',
            zone: 'Ground Floor',
            seats: 4,
            status: 'occupied',
            occupiedSince: futureSkewTs,
            lastSettledAt: futureSkewTs,
          }],
        },
      }),
    });
    const afterSkew = await (await fetch(`${baseUrl}/api/sync`)).json();
    const g05Skew = afterSkew.tables.find((t) => t.id === 't-ground-5');
    assert.ok(Number(g05Skew.lastSettledAt || 0) <= Date.now() + 20000, 'Future +13h skewed lastSettledAt must be clamped to server clock');

    // 14. /api/pos/mark-billed rejects unknown/deleted tableId cleanly without polluting pendingByTableId
    const ghostRes = await fetch(`${baseUrl}/api/pos/mark-billed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 'tGF04',
        invoiceId: 'TMP-99',
        seq: 99,
        orders: [{ id: 'm1', name: 'Test', price: 100, qty: 1 }],
        billTotal: 100,
      }),
    });
    assert.strictEqual(ghostRes.status, 404, 'Deleted/ghost tableId must return 404 on /api/pos/mark-billed');
    const afterGhost = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(afterGhost.invoiceSequenceState?.pendingByTableId?.tGF04, undefined, 'Ghost table must NOT be saved into pendingByTableId');

    // 15. Stale client sending old INV-* IDs in deletedRecordIds must NEVER wipe live invoices
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_OPS_CLIENT',
        packetId: 'pkt_stale_deleted_inv_test',
        state: {
          deletedRecordIds: ['INV-5', 'INV-6', 'INV-7'],
        },
      }),
    });
    const afterDeletedTry = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.ok(afterDeletedTry.invoices.some((i) => i.id === 'INV-5'), 'Live INV-5 must survive stale client deletedRecordIds');
    assert.ok(!afterDeletedTry.deletedRecordIds.includes('INV-5'), 'INV-5 must never enter deletedRecordIds');

    // 16. Slow-clock v45 APK Order Taker tablet that knows curr.lastSettledAt places new KOT -> must stay occupied (not snap to available!)
    await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 't-ground-5',
        settleBeforeMs: Date.now() + 5000,
      }),
    });
    const afterG05Settle = await (await fetch(`${baseUrl}/api/sync`)).json();
    const g05ReleaseTs = afterG05Settle.tables.find((t) => t.id === 't-ground-5').lastSettledAt;
    const slowTabletClock = g05ReleaseTs - 90000; // Tablet clock 90s slower than Master!
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'V45_SLOW_TABLET',
        packetId: 'pkt_v45_slow_tablet_kot',
        state: {
          tickets: [{
            id: 'KOT-3001',
            tableId: 't-ground-5',
            tableName: 'G-05',
            server: 'Asim',
            timePlaced: slowTabletClock,
            status: 'pending',
            items: [{ id: 'm1', name: 'Karahi', price: 1899, qty: 1, station: 'main', completed: false }],
          }],
          tables: [{
            id: 't-ground-5',
            name: 'G-05',
            floor: 'Ground Floor',
            zone: 'Ground Floor',
            seats: 4,
            status: 'occupied',
            occupiedSince: slowTabletClock, // simulates v45 waiter/order/[tableId].tsx overwriting with Date.now()
            lastSettledAt: g05ReleaseTs,
            billTotal: 1899,
            orders: [{ id: 'm1', name: 'Karahi', price: 1899, qty: 1 }],
          }],
        },
      }),
    });
    const afterSlowTablet = await (await fetch(`${baseUrl}/api/sync`)).json();
    const g05SlowAfter = afterSlowTablet.tables.find((t) => t.id === 't-ground-5');
    const kot3001 = afterSlowTablet.tickets.find((t) => t.id === 'KOT-3001');
    assert.ok(kot3001 && !kot3001.isSettled, 'Brand-new KOT-3001 from slow-clock v45 tablet must be accepted');
    assert.strictEqual(g05SlowAfter.status, 'occupied', 'Slow-clock v45 tablet new order must stay occupied (not snap to available)');

    // 17. Direct /api/print/kot for a dine-in table marks table occupied immediately on Master
    await fetch(`${baseUrl}/api/print/kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        station: 'all',
        ticket: {
          id: 'KOT-3002',
          tableId: 't-roof-2',
          tableName: 'R-02',
          server: 'Sharjeel (POS)',
          timePlaced: Date.now(),
          status: 'pending',
          items: [{ id: 'm2', name: 'Mint Margarita', price: 390, qty: 2, station: 'juice', completed: false }],
        },
      }),
    });
    const afterPrintKot = await (await fetch(`${baseUrl}/api/sync`)).json();
    const r02DirectKot = afterPrintKot.tables.find((t) => t.id === 't-roof-2');
    assert.strictEqual(r02DirectKot.status, 'occupied', 'POST /api/print/kot must immediately mark R-02 occupied');

    // 18. Manual Extra Charge + Reason persists through mark-billed, settle-bill & /api/sync
    await fetch(`${baseUrl}/api/pos/mark-billed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 't-roof-2',
        invoiceId: 'TMP-99',
        seq: 99,
        orders: [{ id: 'm-rice', name: 'Special Pulao', price: 3000, qty: 1 }],
        billTotal: 3350,
        extraCharge: 350,
        extraChargeReason: 'Extra Rice Portion',
      }),
    });
    const afterMarkExtra = await (await fetch(`${baseUrl}/api/sync`)).json();
    const r02BilledExtra = afterMarkExtra.tables.find((t) => t.id === 't-roof-2');
    assert.strictEqual(r02BilledExtra.status, 'billed', 'R-02 must be billed with extra charge');
    assert.strictEqual(r02BilledExtra.extraCharge, 350, 'Billed table must preserve extraCharge=350');
    assert.strictEqual(r02BilledExtra.extraChargeReason, 'Extra Rice Portion', 'Billed table must preserve extraChargeReason');

    await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 't-roof-2',
        invoice: {
          id: 'INV-99',
          invoiceSeq: 99,
          dailyInvoiceNumber: 'INV-99',
          orderType: 'dine-in',
          tableId: 't-roof-2',
          tableName: 'R-02',
          server: 'Sharjeel',
          cashier: 'Sharjeel (Cashier)',
          timePlaced: Date.now(),
          timeSettled: Date.now(),
          items: [{ id: 'm-rice', name: 'Special Pulao', price: 3000, qty: 1 }],
          subTotal: 3000,
          discount: 0,
          extraCharge: 350,
          extraChargeReason: 'Extra Rice Portion',
          tax: 0,
          total: 3350,
          payments: [{ type: 'cash', amount: 3350 }],
          status: 'settled',
        },
        settleBeforeMs: Date.now(),
      }),
    });
    const afterSettleExtra = await (await fetch(`${baseUrl}/api/sync`)).json();
    const inv99 = (afterSettleExtra.invoices || []).find((i) => i.id === 'INV-99');
    const r02Released = afterSettleExtra.tables.find((t) => t.id === 't-roof-2');
    assert.ok(inv99, 'Settled INV-99 with manual extraCharge must exist');
    assert.strictEqual(inv99.extraCharge, 350, 'INV-99 must retain extraCharge=350');
    assert.strictEqual(inv99.extraChargeReason, 'Extra Rice Portion', 'INV-99 must retain extraChargeReason');
    assert.strictEqual(inv99.total, 3350, 'INV-99 total must equal subtotal + extraCharge');
    assert.strictEqual(r02Released.status, 'available', 'R-02 must release back to available after settle');
    assert.strictEqual(r02Released.extraCharge, undefined, 'Released table must clear extraCharge');

    // 19. Takeaway Pending (named) persists across KOT + Temp Bill, rejects empty name, settles atomically & blocks stale resurrection
    const badTwRes = await fetch(`${baseUrl}/api/pos/pending-takeaway`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'upsert', entry: { id: 'TW-BAD-1', customerName: '   ', items: [] } }),
    });
    assert.strictEqual(badTwRes.status, 400, 'Takeaway pending without customerName must be rejected with 400');

    const twId1 = 'TW-TEST-BILAL';
    await fetch(`${baseUrl}/api/pos/pending-takeaway`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'upsert',
        entry: {
          id: twId1,
          customerName: 'Bilal',
          items: [{ id: 'm-rice', name: 'Chicken Pulao', price: 1500, qty: 2 }],
          subTotal: 3000,
          discount: 0,
          extraCharge: 300,
          extraChargeReason: 'Extra Rice',
          tax: 0,
          total: 3300,
          status: 'billed',
          hasKotSent: true,
          isBillPrinted: true,
          pendingBillId: 'TMP-101',
          pendingSeq: 101,
          ticketIds: ['KOT-TW-1'],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      }),
    });
    const afterTwCreate = await (await fetch(`${baseUrl}/api/sync`)).json();
    const bilalTw = (afterTwCreate.pendingTakeaways || []).find((p) => p.id === twId1);
    assert.ok(bilalTw, 'Pending Takeaway for Bilal must be stored on Master');
    assert.strictEqual(bilalTw.customerName, 'Bilal', 'Customer name must match');
    assert.strictEqual(bilalTw.status, 'billed', 'Status must be billed');
    assert.strictEqual(bilalTw.pendingBillId, 'TMP-101', 'Pending bill ID must be saved');
    assert.strictEqual(bilalTw.total, 3300, 'Total including extraCharge must be preserved');

    await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pendingTakeawayId: twId1,
        invoice: {
          id: 'INV-100',
          invoiceSeq: 100,
          dailyInvoiceNumber: 'INV-100',
          orderType: 'takeaway',
          tableName: 'Takeaway • Bilal',
          customer: { id: twId1, name: 'Bilal', phone: '', totalOrders: 0, totalSpent: 0 },
          server: 'Sharjeel (Cashier)',
          cashier: 'Sharjeel (Cashier)',
          timePlaced: Date.now(),
          timeSettled: Date.now(),
          items: [{ id: 'm-rice', name: 'Chicken Pulao', price: 1500, qty: 2 }],
          subTotal: 3000,
          discount: 0,
          extraCharge: 300,
          extraChargeReason: 'Extra Rice',
          tax: 0,
          total: 3300,
          payments: [{ type: 'cash', amount: 3300 }],
          status: 'settled',
        },
        settleBeforeMs: Date.now(),
      }),
    });
    // Stale peer tries to resurrect settled takeaway pending
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_PEER',
        packetId: 'pkt_stale_tw_resurrect',
        state: {
          pendingTakeaways: [{ ...bilalTw, status: 'billed', updatedAt: Date.now() + 5000 }],
        },
      }),
    });
    const afterTwSettle = await (await fetch(`${baseUrl}/api/sync`)).json();
    const bilalAfterSettle = (afterTwSettle.pendingTakeaways || []).find((p) => p.id === twId1);
    assert.strictEqual(bilalAfterSettle.status, 'settled', 'Settled Takeaway Pending must stay settled (never resurrected by stale peer)');
    assert.strictEqual(bilalAfterSettle.settledInvoiceId, 'INV-100', 'Settled Takeaway Pending must link INV-100');

    // 20 & 21. Unified Order # === Invoice # === KOT # starting from existing Invoice # (100 -> #101) + Idempotent /api/pos/send-kot
    // Release t-ground-5 from prior test 16 first so G-05 starts a brand-new customer sitting
    await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tableId: 't-ground-5', settleBeforeMs: Date.now() + 1000 }),
    });
    const kotReqId = 'kotreq_test_unified_101';
    const sendKotPayload = {
      clientRequestId: kotReqId,
      ownerKey: 't-ground-5',
      tableId: 't-ground-5',
      cartOrders: [
        { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' },
        { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 2, station: 'juice' },
      ],
      subTotal: 2598,
      ticket: {
        id: 'KOT-UNIFIED-TEST-1',
        tableId: 't-ground-5',
        tableName: 'G-05',
        server: 'Sharjeel (Cashier)',
        timePlaced: Date.now(),
        status: 'pending',
        items: [
          { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' },
          { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 2, station: 'juice' },
        ],
      },
    };
    const sendRes1 = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sendKotPayload),
    })).json();
    assert.strictEqual(sendRes1.success, true, '/api/pos/send-kot succeeds');
    assert.strictEqual(sendRes1.orderSeq, 102, 'KOT starts seamlessly at next unified # (102 after 101)');
    assert.strictEqual(sendRes1.ticket.kitchenKotSeq, 102, 'Kitchen KOT seq matches unified #102');
    assert.strictEqual(sendRes1.ticket.juiceKotSeq, 102, 'Juice KOT seq matches unified #102');

    // Retry same clientRequestId (simulates router drop on response) -> must be 100% idempotent!
    const sendResRetry = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sendKotPayload),
    })).json();
    assert.strictEqual(sendResRetry.duplicateIgnored, true, 'Retried clientRequestId must be idempotent (zero duplicate KOT)');
    assert.strictEqual(sendResRetry.orderSeq, 102, 'Retried orderSeq stays #102');

    // Add-on Round 2 on same table G-05 -> must reuse SAME unified #102!
    const sendResAddon = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: 'kotreq_test_unified_101_r2',
        ownerKey: 't-ground-5',
        tableId: 't-ground-5',
        ticket: {
          id: 'KOT-UNIFIED-TEST-1-R2',
          tableId: 't-ground-5',
          tableName: 'G-05 (Add-on #2)',
          server: 'Sharjeel (Cashier)',
          timePlaced: Date.now(),
          status: 'pending',
          isAddOn: true,
          roundNumber: 2,
          items: [{ id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' }],
        },
      }),
    })).json();
    assert.strictEqual(sendResAddon.orderSeq, 102, 'Add-on KOT on same table reuses unified #102');

    // Final settlement allocation for G-05 -> must yield INV-102!
    const allocFinal = await (await fetch(`${baseUrl}/api/pos/allocate-order-seq`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerKey: 't-ground-5', isFinalSettlement: true }),
    })).json();
    assert.strictEqual(allocFinal.seq, 102, 'Final Invoice seq matches KOT #102');
    assert.strictEqual(allocFinal.dailyInvoiceNumber, 'INV-102', 'Final dailyInvoiceNumber is INV-102');

    // 22 & 23. Strict Station Isolation + Browser Status Non-Hijack + Lease/ACK Delivery Confirmation
    // Browser viewing /api/print/status?station=main from any IP must NOT hijack DESKTOP-FNAF4RJ ('juice')
    await fetch(`${baseUrl}/api/print/status?station=main`);
    // Drain prior queued test jobs until we reach KOT-UNIFIED-TEST-1 on both 'main' and 'juice'
    let mainUnifiedJob = null;
    for (let i = 0; i < 10; i++) {
      const p = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80`)).json();
      if (!p || !p.jobId) break;
      if (p.ticketId === 'KOT-UNIFIED-TEST-1') {
        mainUnifiedJob = p;
        break;
      }
      await fetch(`${baseUrl}/api/print-agent/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: p.jobId, ticketId: p.ticketId, station: 'main', pcName: 'DESKTOP-FOH32OM', success: true }),
      });
    }
    assert.ok(mainUnifiedJob, 'Kitchen Print Agent received KOT-UNIFIED-TEST-1');
    assert.ok(mainUnifiedJob.plainText.includes('Chicken Karahi'), 'Kitchen slip contains Kitchen item (Chicken Karahi)');
    assert.ok(!mainUnifiedJob.plainText.includes('Mint Margarita'), 'CRITICAL: Kitchen slip must NEVER contain Juice Bar item (Mint Margarita)!');
    assert.ok(mainUnifiedJob.plainText.includes('KOT #102'), 'Kitchen slip prints unified KOT #102');

    let juiceUnifiedJob = null;
    for (let i = 0; i < 10; i++) {
      const p = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80`)).json();
      if (!p || !p.jobId) break;
      if (p.ticketId === 'KOT-UNIFIED-TEST-1') {
        juiceUnifiedJob = p;
        break;
      }
      await fetch(`${baseUrl}/api/print-agent/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: p.jobId, ticketId: p.ticketId, station: 'juice', pcName: 'DESKTOP-FNAF4RJ', success: true }),
      });
    }
    assert.ok(juiceUnifiedJob, 'Juice Bar Print Agent received KOT-UNIFIED-TEST-1');
    assert.ok(juiceUnifiedJob.plainText.includes('Mint Margarita'), 'Juice Bar slip contains Juice item (Mint Margarita)');
    assert.ok(!juiceUnifiedJob.plainText.includes('Chicken Karahi'), 'CRITICAL: Juice Bar slip must NEVER contain Kitchen item (Chicken Karahi)!');
    assert.ok(juiceUnifiedJob.plainText.includes('KOT #102'), 'Juice Bar slip prints unified KOT #102');

    // Before ACK, job is leased (in_flight), so immediate second poll does NOT double-print!
    const pollWhileInFlight = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
    assert.strictEqual(pollWhileInFlight.jobId, null, 'In-flight leased job must NOT be handed out twice concurrently');

    // Send print ACK for both Kitchen and Juice -> verify ticket.kotDelivery updates to 'printed' & never re-delivers!
    await fetch(`${baseUrl}/api/print-agent/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: mainUnifiedJob.jobId, ticketId: 'KOT-UNIFIED-TEST-1', station: 'main', pcName: 'DESKTOP-FOH32OM', printerName: 'POS-80', success: true }),
    });
    await fetch(`${baseUrl}/api/print-agent/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: juiceUnifiedJob.jobId, ticketId: 'KOT-UNIFIED-TEST-1', station: 'juice', pcName: 'DESKTOP-FNAF4RJ', printerName: 'POS-80', success: true }),
    });

    const afterAckSync = await (await fetch(`${baseUrl}/api/sync`)).json();
    const ackedTicket = (afterAckSync.tickets || []).find((t) => t && t.id === 'KOT-UNIFIED-TEST-1');
    assert.strictEqual(ackedTicket.kotDelivery.main.status, 'printed', 'Ticket records Kitchen print ACK');
    assert.strictEqual(ackedTicket.kotDelivery.juice.status, 'printed', 'Ticket records Juice Bar print ACK');

    // 24. Verify Round 2 ADD-ON KOT slip prints "ADD KOT #102", "INVOICE : INV-102", "TAKER :", and "+ ITEM ADDED" ONLY on Kitchen
    await new Promise((r) => setTimeout(r, 80));
    const addonPollMain = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    assert.strictEqual(addonPollMain.ticketId, 'KOT-UNIFIED-TEST-1-R2', 'Kitchen agent receives Add-on Round 2 job');
    assert.ok(addonPollMain.plainText.includes('ADD KOT #102'), 'Add-on slip prints prominent ADD KOT #102');
    assert.ok(addonPollMain.plainText.includes('INVOICE : INV-102'), 'Add-on slip prints INVOICE : INV-102');
    assert.ok(addonPollMain.plainText.includes('TAKER   : Sharjeel (Cashier)'), 'Add-on slip prints Order Taker');
    assert.ok(addonPollMain.plainText.includes('ITEM ADDED'), 'Add-on slip prints ITEM ADDED banner');
    await fetch(`${baseUrl}/api/print-agent/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: addonPollMain.jobId, ticketId: addonPollMain.ticketId, station: 'main', pcName: 'DESKTOP-FOH32OM', success: true }),
    });

    // 25. Continuous sequential flow (#103) + Re-open & CANCEL items -> reconciles server tickets AND prints isolated CANCEL KOT #103 slips!
    await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tableId: 't-roof-2', settleBeforeMs: Date.now() + 1000 }),
    });
    const order103Res = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: 'kotreq_test_103_initial',
        ownerKey: 't-roof-2',
        tableId: 't-roof-2',
        cartOrders: [
          { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 2, station: 'main' },
          { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 2, station: 'juice' },
        ],
        subTotal: 4398,
        ticket: {
          id: 'KOT-103',
          tableId: 't-roof-2',
          tableName: 'R-02',
          server: 'Bilal (Order Taker)',
          orderTakenBy: 'Bilal (Order Taker)',
          invoiceNumber: 'INV-103',
          timePlaced: Date.now(),
          status: 'pending',
          items: [
            { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 2, station: 'main' },
            { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 2, station: 'juice' },
          ],
        },
      }),
    })).json();
    assert.strictEqual(order103Res.orderSeq, 103, 'Next order continues unbroken sequence #103');

    // Drain initial #103 jobs from main & juice
    await new Promise((r) => setTimeout(r, 80));
    const p103M = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    assert.ok(p103M.plainText.includes('KOT #103') && p103M.plainText.includes('INVOICE : INV-103') && p103M.plainText.includes('TAKER   : Bilal (Order Taker)'), 'Initial #103 Kitchen slip has KOT #103, INV-103 & Bilal');
    await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: p103M.jobId, ticketId: p103M.ticketId, station: 'main', pcName: 'DESKTOP-FOH32OM', success: true }) });
    const p103J = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80`)).json();
    assert.ok(p103J.plainText.includes('KOT #103') && p103J.plainText.includes('INVOICE : INV-103'), 'Initial #103 Juice slip has KOT #103 & INV-103');
    await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: p103J.jobId, ticketId: p103J.ticketId, station: 'juice', pcName: 'DESKTOP-FNAF4RJ', success: true }) });

    // Now Cashier re-opens R-02 and cancels 1x Chicken Karahi + 1x Mint Margarita
    const cancel103Res = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: 'kotreq_test_103_cancel',
        ownerKey: 't-roof-2',
        tableId: 't-roof-2',
        cartOrders: [
          { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' },
          { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 1, station: 'juice' },
        ],
        subTotal: 2199,
        minusTicket: {
          id: 'CANCEL-103-1',
          tableId: 't-roof-2',
          tableName: 'R-02',
          server: 'Bilal (Order Taker)',
          orderTakenBy: 'Bilal (Order Taker)',
          invoiceNumber: 'INV-103',
          timePlaced: Date.now(),
          status: 'pending',
          isMinusKot: true,
          kotType: 'MINUS',
          items: [
            { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' },
            { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 1, station: 'juice' },
          ],
        },
      }),
    })).json();
    assert.strictEqual(cancel103Res.orderSeq, 103, 'Cancel KOT keeps unified #103');

    // Verify serverState.tickets reduced quantities from 2 -> 1 so cancelled items NEVER bounce back!
    const afterCancelSync = await (await fetch(`${baseUrl}/api/sync`)).json();
    const tk103 = (afterCancelSync.tickets || []).find((t) => t && t.id === 'KOT-103');
    assert.strictEqual(tk103.items.find((i) => i.id === 'dish-karahi').qty, 1, 'Server ticket Chicken Karahi reduced from 2x to 1x');
    assert.strictEqual(tk103.items.find((i) => i.id === 'drink-mint').qty, 1, 'Server ticket Mint Margarita reduced from 2x to 1x');

    // Verify Kitchen receives CANCEL KOT #103 with ONLY Chicken Karahi, and Juice Bar receives CANCEL KOT #103 with ONLY Mint Margarita!
    await new Promise((r) => setTimeout(r, 80));
    const cancelPollM = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    assert.ok(cancelPollM.plainText.includes('CANCEL KOT #103'), 'Kitchen cancel slip prints CANCEL KOT #103');
    assert.ok(cancelPollM.plainText.includes('ITEM CANCELLED'), 'Kitchen cancel slip prints ITEM CANCELLED banner');
    assert.ok(cancelPollM.plainText.includes('INVOICE : INV-103'), 'Kitchen cancel slip prints INVOICE : INV-103');
    assert.ok(cancelPollM.plainText.includes('TAKER   : Bilal (Order Taker)'), 'Kitchen cancel slip prints TAKER : Bilal');
    assert.ok(cancelPollM.plainText.includes('-1x   Chicken Karahi'), 'Kitchen cancel slip prints -1x Chicken Karahi');
    assert.ok(!cancelPollM.plainText.includes('Mint Margarita'), 'Kitchen cancel slip excludes Mint Margarita');

    const cancelPollJ = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80`)).json();
    assert.ok(cancelPollJ.plainText.includes('CANCEL KOT #103'), 'Juice cancel slip prints CANCEL KOT #103');
    assert.ok(cancelPollJ.plainText.includes('ITEM CANCELLED'), 'Juice cancel slip prints ITEM CANCELLED banner');
    assert.ok(cancelPollJ.plainText.includes('-1x   Mint Margarita'), 'Juice cancel slip prints -1x Mint Margarita');
    assert.ok(!cancelPollJ.plainText.includes('Chicken Karahi'), 'Juice cancel slip excludes Chicken Karahi');
    await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: cancelPollM.jobId, ticketId: cancelPollM.ticketId, station: 'main', pcName: 'DESKTOP-FOH32OM', success: true }) });
    await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: cancelPollJ.jobId, ticketId: cancelPollJ.ticketId, station: 'juice', pcName: 'DESKTOP-FNAF4RJ', success: true }) });

    // 26. Simultaneous /api/pos/send-kot + KDS /api/print/kot (autoPrint) + /api/sync -> strictly 1 ticket & 1 print per station!
    const tk104 = {
      id: 'KOT-104',
      tableId: 't-gf-1',
      tableName: 'GF-01',
      server: 'Ahsan (Order Taker)',
      orderTakenBy: 'Ahsan (Order Taker)',
      invoiceNumber: 'INV-104',
      roundNumber: 1,
      timePlaced: Date.now(),
      status: 'pending',
      items: [
        { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' },
        { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 1, station: 'juice' },
      ],
    };
    const [send104, kdsPrintMain104, kdsPrintJuice104] = await Promise.all([
      fetch(`${baseUrl}/api/pos/send-kot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientRequestId: 'kotreq_test_104_race',
          ownerKey: 't-gf-1',
          tableId: 't-gf-1',
          cartOrders: tk104.items,
          subTotal: 2199,
          ticket: tk104,
        }),
      }).then((r) => r.json()),
      fetch(`${baseUrl}/api/print/kot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: tk104, station: 'main', forceReprint: false, autoPrint: true }),
      }).then((r) => r.json()),
      fetch(`${baseUrl}/api/print/kot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: tk104, station: 'juice', forceReprint: false, autoPrint: true }),
      }).then((r) => r.json()),
    ]);
    assert.strictEqual(send104.success, true, 'Concurrent /api/pos/send-kot succeeds');
    assert.ok(kdsPrintMain104.success, 'Concurrent KDS main print returns cleanly');
    assert.ok(kdsPrintJuice104.success, 'Concurrent KDS juice print returns cleanly');

    await new Promise((r) => setTimeout(r, 80));
    const poll104M1 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    assert.strictEqual(poll104M1.ticketId, 'KOT-104', 'Kitchen gets KOT-104 exactly once');
    await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: poll104M1.jobId, ticketId: poll104M1.ticketId, station: 'main', pcName: 'DESKTOP-FOH32OM', success: true }) });
    const poll104M2 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    assert.strictEqual(poll104M2.jobId, null, 'Kitchen must NOT receive a second duplicate print for KOT-104');

    const poll104J1 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
    assert.strictEqual(poll104J1.ticketId, 'KOT-104', 'Juice Bar gets KOT-104 exactly once');
    await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: poll104J1.jobId, ticketId: poll104J1.ticketId, station: 'juice', pcName: 'DESKTOP-FNAF4RJ', success: true }) });
    const poll104J2 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
    assert.strictEqual(poll104J2.jobId, null, 'Juice Bar must NOT receive a second duplicate print for KOT-104');

    const syncAfter104 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const gf1ActiveTickets = (syncAfter104.tickets || []).filter((t) => t && !t.isSettled && t.tableId === 't-gf-1');
    assert.strictEqual(gf1ActiveTickets.length, 1, 'GF-01 must have strictly 1 active ticket (zero order doubling)');

    // 27. TEST-* forceReprint slip must NEVER be inserted into serverState.tickets (prevents double-print on KDS test button)
    await fetch(`${baseUrl}/api/print/kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        station: 'juice',
        forceReprint: true,
        ticket: {
          id: 'TEST-9999',
          tableId: 'TEST',
          tableName: 'JUICE BAR PRINTER TEST',
          server: 'KDS Auto-Print Check',
          status: 'pending',
          timePlaced: Date.now(),
          items: [{ id: 'test-1', name: 'Mint Margarita (Test)', qty: 1, price: 0, station: 'juice' }],
        },
      }),
    });
    const syncAfterTestPrint = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(
      (syncAfterTestPrint.tickets || []).some((t) => t && t.id === 'TEST-9999'),
      false,
      'TEST-9999 must NOT be inserted into serverState.tickets'
    );
    const pollTest9999 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
    assert.strictEqual(pollTest9999.ticketId, 'TEST-9999', 'Juice Bar receives TEST-9999 slip once');
    await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: pollTest9999.jobId, ticketId: pollTest9999.ticketId, station: 'juice', pcName: 'DESKTOP-FNAF4RJ', success: true }) });
    const pollTest9999Again = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
    assert.strictEqual(pollTest9999Again.jobId, null, 'Juice Bar must NOT receive TEST-9999 twice');

    // 28. Unpaid Bill ESC/POS buffer has huge English top banner, Invoice No, KOT No, Order Taker, and ZERO Urdu
    const printerHelper = require(path.join(__dirname, '..', 'printerHelper.js'));
    const unpaidBuf = printerHelper.buildEscPosBillBuffer({
      id: 'INV-104',
      dailyInvoiceNumber: 'INV-104',
      invoiceSeq: 104,
      kotNumbers: ['#104'],
      orderType: 'dine-in',
      tableName: 'GF-01',
      orderTakenBy: 'Ahsan (Order Taker)',
      cashier: 'Sharjeel (Cashier)',
      items: [{ id: 'dish-karahi', name: 'Chicken Karahi', qty: 1, price: 1800 }],
      subTotal: 1800,
      total: 1800,
      status: 'unpaid',
      isUnpaidBill: true,
    });
    const unpaidAscii = unpaidBuf.toString('ascii');
    assert.ok(unpaidAscii.includes('UNPAID BILL'), 'Unpaid ESC/POS slip includes UNPAID BILL at top');
    assert.ok(unpaidAscii.includes('KINDLY TAKE YOUR PAID'), 'Unpaid ESC/POS slip includes paid-slip counter notice');
    assert.ok(unpaidAscii.includes('INVOICE NO: INV-104'), 'Unpaid ESC/POS slip includes INVOICE NO: INV-104');
    assert.ok(unpaidAscii.includes('KOT NO    : #104'), 'Unpaid ESC/POS slip includes KOT NO: #104');
    assert.ok(unpaidAscii.includes('TAKER     : Ahsan (Order Taker)'), 'Unpaid ESC/POS slip includes Order Taker name');

    // 29. SIMULTANEOUS DUAL-CASHIER TEST: Ground (.169) & Rooftop (.194) punch KOT at EXACT same millisecond with SAME provisional ID!
    // BOTH must succeed with distinct sequential numbers (#105 & #106), ZERO dropped orders, and STRICTLY 1 print each on Kitchen & Juice Bar!
    const groundTk = {
      id: 'KOT-105',
      tableId: 't-gf-2',
      tableName: 'GF-02',
      server: 'Sharjeel (Cashier)',
      orderTakenBy: 'Sharjeel (Cashier)',
      invoiceNumber: 'INV-105',
      unifiedOrderSeq: 105,
      roundNumber: 1,
      timePlaced: Date.now(),
      status: 'pending',
      items: [
        { id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' },
        { id: 'drink-mint', name: 'Mint Margarita', price: 399, qty: 1, station: 'juice' },
      ],
    };
    const rooftopTk = {
      id: 'KOT-105', // Intentionally colliding provisional ID from simultaneous Rooftop cashier!
      tableId: 't-roof-5',
      tableName: 'R-05',
      server: 'Tanveer (Cashier)',
      orderTakenBy: 'Tanveer (Cashier)',
      invoiceNumber: 'INV-105',
      unifiedOrderSeq: 105,
      roundNumber: 1,
      timePlaced: Date.now(),
      status: 'pending',
      items: [
        { id: 'dish-mandi', name: 'Lahm Mandi', price: 2400, qty: 1, station: 'main' },
        { id: 'drink-lime', name: 'Fresh Lime', price: 250, qty: 2, station: 'juice' },
      ],
    };
    const [gfRes, rtRes] = await Promise.all([
      fetch(`${baseUrl}/api/pos/send-kot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientRequestId: 'kotreq_dual_ground_105',
          ownerKey: 't-gf-2',
          requestedSeq: 105,
          tableId: 't-gf-2',
          cartOrders: groundTk.items,
          subTotal: 2199,
          ticket: groundTk,
        }),
      }).then((r) => r.json()),
      fetch(`${baseUrl}/api/pos/send-kot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientRequestId: 'kotreq_dual_rooftop_105',
          ownerKey: 't-roof-5',
          requestedSeq: 105,
          tableId: 't-roof-5',
          cartOrders: rooftopTk.items,
          subTotal: 2900,
          ticket: rooftopTk,
        }),
      }).then((r) => r.json()),
    ]);
    assert.strictEqual(gfRes.success, true, 'Ground simultaneous KOT succeeds');
    assert.strictEqual(rtRes.success, true, 'Rooftop simultaneous KOT succeeds');
    assert.notStrictEqual(gfRes.orderSeq, rtRes.orderSeq, 'Ground & Rooftop simultaneous KOTs MUST get distinct sequential orderSeqs');
    assert.notStrictEqual(gfRes.ticket.id, rtRes.ticket.id, 'Ground & Rooftop simultaneous KOTs MUST get distinct ticket IDs');
    assert.deepStrictEqual([gfRes.orderSeq, rtRes.orderSeq].sort((a, b) => a - b), [105, 106], 'Simultaneous orders get #105 and #106');

    // Verify Kitchen Print Agent receives STRICTLY 2 jobs (one for GF-02 and one for R-05), then NULL (zero duplicates!)
    const kJobs = [];
    for (let k = 0; k < 4; k++) {
      const p = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
      if (!p.jobId) break;
      kJobs.push(p);
      await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: p.jobId, ticketId: p.ticketId, station: 'main', pcName: 'DESKTOP-FOH32OM', success: true }) });
    }
    assert.strictEqual(kJobs.length, 2, 'Kitchen prints strictly 1 copy for Ground + 1 copy for Rooftop (2 total, zero double prints)');
    assert.ok(kJobs.some((j) => j.plainText.includes('Chicken Karahi') && !j.plainText.includes('Mint Margarita')), 'Kitchen slip #1 has ONLY Ground kitchen dish');
    assert.ok(kJobs.some((j) => j.plainText.includes('Lahm Mandi') && !j.plainText.includes('Fresh Lime')), 'Kitchen slip #2 has ONLY Rooftop kitchen dish');

    // Verify Juice Bar Print Agent receives STRICTLY 2 jobs (one for GF-02 and one for R-05), then NULL (zero duplicates!)
    const jJobs = [];
    for (let j = 0; j < 4; j++) {
      const p = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
      if (!p.jobId) break;
      jJobs.push(p);
      await fetch(`${baseUrl}/api/print-agent/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: p.jobId, ticketId: p.ticketId, station: 'juice', pcName: 'DESKTOP-FNAF4RJ', success: true }) });
    }
    assert.strictEqual(jJobs.length, 2, 'Juice Bar prints strictly 1 copy for Ground + 1 copy for Rooftop (2 total, zero double prints)');
    assert.ok(jJobs.some((j) => j.plainText.includes('Mint Margarita') && !j.plainText.includes('Chicken Karahi')), 'Juice slip #1 has ONLY Ground drink');
    assert.ok(jJobs.some((j) => j.plainText.includes('Fresh Lime') && !j.plainText.includes('Lahm Mandi')), 'Juice slip #2 has ONLY Rooftop drink');

    // ------------------------------------------------------------------
    // 30. Multi-device staff (e.g. tanveerroof maxConcurrentDevices=999) MUST NEVER be
    //     force-logged out by /api/auth/staff-session/verify when older sessions exist
    //     or when login POST timed out over slow Wi-Fi (and must self-heal cleanly!)
    // ------------------------------------------------------------------
    const staffSeed = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_TEST_SEED',
        timestamp: Date.now(),
        state: {
          staff: [
            {
              id: 'st-emp-f25',
              username: 'tanveerroof',
              name: 'Tanveer',
              role: 'Cashier',
              status: 'Active',
              hasSystemAccess: true,
              maxConcurrentDevices: 999,
            },
            {
              id: 'st-emp-single',
              username: 'singlecashier',
              name: 'Single Cashier',
              role: 'Cashier',
              status: 'Active',
              hasSystemAccess: true,
              maxConcurrentDevices: 1,
            },
          ],
        },
      }),
    });
    assert.strictEqual(staffSeed.status, 200, 'Staff seed sync succeeds');

    // Register an OLD Tanveer session on another tab/device (simulating stale tab from yesterday)
    const oldTanveerLogin = await (await fetch(`${baseUrl}/api/auth/staff-session/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'sess_tanveer_old_tab',
        staffId: 'st-emp-f25',
        username: 'tanveerroof',
        staffName: 'Tanveer',
        role: 'manager',
        deviceId: 'dev_web_rooftop_old_tab',
        deviceName: 'Chrome on Windows',
        platform: 'web',
        maxConcurrentDevices: 999,
      }),
    })).json();
    assert.strictEqual(oldTanveerLogin.success, true, 'Old Tanveer session registered');

    // Now simulate Rooftop PC logging in when Wi-Fi timed out (session NOT in server activeStaffSessions yet!)
    // and calling /api/auth/staff-session/verify 5s later (even with 5s slower client clock)
    const verifyTanveer = await (await fetch(
      `${baseUrl}/api/auth/staff-session/verify?sessionId=sess_tanveer_new_wifi&staffId=st-emp-f25&deviceId=dev_web_rooftop_live&loginTime=${Date.now() - 5000}&staffName=Tanveer&username=tanveerroof&role=manager&deviceName=Chrome`
    )).json();
    assert.strictEqual(verifyTanveer.valid, true, 'Multi-device Tanveer session MUST NOT be revoked when older session exists');
    assert.ok(!verifyTanveer.revoked, 'Multi-device Tanveer must NOT get revoked=true');

    // Confirm self-heal restored sess_tanveer_new_wifi into serverState.activeStaffSessions
    const syncAfterHeal = await (await fetch(`${baseUrl}/api/sync`)).json();
    const activeAfterHeal = syncAfterHeal.activeStaffSessions || [];
    assert.ok(activeAfterHeal.some((s) => s.sessionId === 'sess_tanveer_new_wifi'), 'Self-heal restores unsynced live Tanveer session');

    // ------------------------------------------------------------------
    // 31. Explicit Admin Kick & Real Single-Device Second-Device Login STILL work!
    // ------------------------------------------------------------------
    const kickRes = await (await fetch(`${baseUrl}/api/auth/staff-session/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess_tanveer_new_wifi', reason: 'Admin test kick' }),
    })).json();
    assert.strictEqual(kickRes.success, true, 'Admin kick succeeds');
    const verifyAfterKick = await (await fetch(
      `${baseUrl}/api/auth/staff-session/verify?sessionId=sess_tanveer_new_wifi&staffId=st-emp-f25&deviceId=dev_web_rooftop_live&loginTime=${Date.now()}`
    )).json();
    assert.strictEqual(verifyAfterKick.valid, false, 'Admin-kicked session MUST still be rejected');
    assert.strictEqual(verifyAfterKick.revoked, true, 'Admin-kicked session MUST have revoked=true');

    // Single-device user: Login on Device A, then Login on Device B -> Device A MUST be revoked!
    const devALogin = await (await fetch(`${baseUrl}/api/auth/staff-session/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'sess_single_devA',
        staffId: 'st-emp-single',
        username: 'singlecashier',
        staffName: 'Single Cashier',
        role: 'manager',
        deviceId: 'dev_single_A',
        deviceName: 'Cashier PC A',
        platform: 'web',
        maxConcurrentDevices: 1,
        autoKickPreviousDevice: true,
      }),
    })).json();
    assert.strictEqual(devALogin.success, true, 'Single-device Device A login succeeds');

    // Simulate single-device user with unsynced Device C whose loginTime is NEWER than Device A -> Device A (older) MUST NOT kick Device C!
    const verifyNewerUnsynced = await (await fetch(
      `${baseUrl}/api/auth/staff-session/verify?sessionId=sess_single_devC_newer&staffId=st-emp-single&deviceId=dev_single_C&loginTime=${Date.now() + 2000}`
    )).json();
    assert.strictEqual(verifyNewerUnsynced.valid, true, 'Older single-device session MUST NOT falsely kick a newer unsynced session');

    // Now Device B actually logs in -> MUST revoke Device A via revokedSessions!
    const devBLogin = await (await fetch(`${baseUrl}/api/auth/staff-session/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'sess_single_devB',
        staffId: 'st-emp-single',
        username: 'singlecashier',
        staffName: 'Single Cashier',
        role: 'manager',
        deviceId: 'dev_single_B',
        deviceName: 'Cashier PC B',
        platform: 'web',
        maxConcurrentDevices: 1,
        autoKickPreviousDevice: true,
      }),
    })).json();
    assert.strictEqual(devBLogin.success, true, 'Single-device Device B login succeeds');
    assert.strictEqual(devBLogin.kickedCount, 1, 'Device B login auto-kicks Device A');

    const verifyDevA = await (await fetch(
      `${baseUrl}/api/auth/staff-session/verify?sessionId=sess_single_devA&staffId=st-emp-single&deviceId=dev_single_A&loginTime=${devALogin.session.loginTime}`
    )).json();
    assert.strictEqual(verifyDevA.valid, false, 'Kicked Device A MUST be rejected by /verify');
    assert.strictEqual(verifyDevA.revoked, true, 'Kicked Device A MUST have revoked=true');

    // ------------------------------------------------------------------
    // 32. Compact SHA-256 /health fingerprint + monotonic invoiceSequenceState
    //     (stale POST /api/sync must NEVER clobber lastSeq backwards!)
    // ------------------------------------------------------------------
    const healthRes = await (await fetch(`${baseUrl}/health`)).json();
    assert.strictEqual(typeof healthRes.fingerprint, 'string', '/health returns fingerprint string');
    assert.strictEqual(healthRes.fingerprint.length, 64, '/health fingerprint is compact 64-char SHA-256 hex (not 550KB blob)');

    const beforeSeqSync = await (await fetch(`${baseUrl}/api/sync`)).json();
    const highSeqBefore = Number(beforeSeqSync.invoiceSequenceState?.lastSeq || 0);
    assert.ok(highSeqBefore >= 106, `Server lastSeq should be >=106 before stale sync test (got ${highSeqBefore})`);

    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'LEGACY_STALE_PEER_TEST',
        packetId: 'pkt_stale_seq_regression_67',
        timestamp: Date.now(),
        state: {
          invoiceSequenceState: {
            dayStartAt: beforeSeqSync.invoiceSequenceState.dayStartAt,
            lastSeq: 67,
            lastPendingSeq: 67,
            pendingByTableId: {},
          },
        },
      }),
    });
    const afterSeqSync = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(
      Number(afterSeqSync.invoiceSequenceState?.lastSeq || 0),
      highSeqBefore,
      'Stale POST /api/sync MUST NEVER clobber invoiceSequenceState.lastSeq backwards'
    );

    // ------------------------------------------------------------------
    // 33. Paid-vs-Pending table invariant, Open Shift lock, and Dummy Table purge (v73)
    // ------------------------------------------------------------------
    const settlePaidGuard = await (await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 't-gf-2',
        invoice: {
          id: 'INV-20261130-901',
          dailyInvoiceNumber: 'INV-901',
          tableId: 't-gf-2',
          tableName: 'GF-02',
          orderType: 'dine-in',
          items: [{ id: 'i1', name: 'Chicken Karahi', qty: 1, price: 2199, station: 'main' }],
          subTotal: 2199,
          total: 2199,
          paymentMethod: 'cash',
          timePlaced: Date.now() - 60000,
          timeSettled: Date.now(),
        },
      }),
    })).json();
    assert.strictEqual(settlePaidGuard.success, true, 'Settle-bill succeeds for GF-02');

    // Now push a stale sync echo trying to bounce GF-02 back to 'billed', drop an open shift, and inject dummy table tGF04
    const openShiftId = 'SH-20261130-TEST';
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_OPEN_SHIFT',
        packetId: 'pkt_open_shift_33',
        timestamp: Date.now(),
        state: {
          shifts: [{ id: openShiftId, status: 'open', openedAt: Date.now(), updatedAt: Date.now() }],
          activeShiftId: openShiftId,
        },
      }),
    });

    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_CLOUD_ECHO',
        packetId: 'pkt_stale_echo_33',
        timestamp: Date.now(),
        state: {
          activeShiftId: null,
          tables: [
            { id: 't-gf-2', name: 'GF-02', floor: 'Ground Floor', status: 'billed', billTotal: 2199, lastInvoiceId: 'INV-901', billedAt: Date.now() - 30000 },
            { id: 'tGF04', name: 'G-04 Dummy', floor: '1st Floor', status: 'available' },
          ],
        },
      }),
    });

    const afterGuardSync = await (await fetch(`${baseUrl}/api/sync`)).json();
    const gf2After = (afterGuardSync.tables || []).find((t) => t && t.id === 't-gf-2');
    assert.strictEqual(gf2After?.status, 'available', 'Already-paid table MUST NEVER bounce back to billed via stale sync echo');
    assert.strictEqual(afterGuardSync.activeShiftId, openShiftId, 'Open shift activeShiftId MUST NOT be cleared by stale null echo');
    assert.ok(!(afterGuardSync.tables || []).some((t) => t && t.id === 'tGF04'), 'Legacy dummy table tGF04 MUST be permanently stripped');

    // ------------------------------------------------------------------
    // 34. Permanent Ghost-KOT & Stale-Outbox Protection + Clock-Skew Safety (v74)
    // ------------------------------------------------------------------
    // Drain any prior print jobs so we can assert ZERO duplicate prints cleanly
    for (const st of ['main', 'juice']) {
      for (let i = 0; i < 15; i++) {
        const p = await (await fetch(`${baseUrl}/api/print-agent/poll?station=${st}&pc=${st === 'main' ? 'DESKTOP-FOH32OM' : 'DESKTOP-FNAF4RJ'}&printer=POS-80&hello=1`)).json();
        if (!p || !p.jobId) break;
        await fetch(`${baseUrl}/api/print-agent/ack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: p.jobId, ticketId: p.ticketId, station: st, pcName: st === 'main' ? 'DESKTOP-FOH32OM' : 'DESKTOP-FNAF4RJ', success: true }),
        });
      }
    }

    const v74Now = Date.now();
    const t0Placed = v74Now - 5000;
    const prevSettledBeforeV74 = Number(gf2After?.lastSettledAt || 0);
    // 34a: Send legitimate order on t-gf-2 (using prevTableSettledAt & retryAgeMs=0)
    const v74Orig = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: 'kotreq_v74_orig_1',
        ownerKey: 't-gf-2',
        tableId: 't-gf-2',
        prevTableSettledAt: prevSettledBeforeV74,
        createdAt: v74Now,
        retryAgeMs: 0,
        cartOrders: [
          { item: { id: 'm-karahi', name: 'Chicken Karahi', price: 2199, station: 'main' }, qty: 1 },
          { item: { id: 'j-mint', name: 'Mint Margarita', price: 350, station: 'juice' }, qty: 1 },
        ],
        subTotal: 2549,
        ticket: {
          id: 'KOT-V74-ORIG',
          tableId: 't-gf-2',
          tableName: 'GF-02',
          server: 'Tanveer',
          orderTakenBy: 'Tanveer',
          roundNumber: 1,
          timePlaced: t0Placed,
          status: 'pending',
          items: [
            { id: 'm-karahi', name: 'Chicken Karahi', price: 2199, qty: 1, station: 'main', completed: false, itemStatus: 'pending' },
            { id: 'j-mint', name: 'Mint Margarita', price: 350, qty: 1, station: 'juice', completed: false, itemStatus: 'pending' },
          ],
        },
      }),
    })).json();
    assert.strictEqual(v74Orig.success, true, 'v74 legitimate KOT succeeds');
    assert.ok(!v74Orig.duplicateIgnored, 'v74 legitimate KOT is NOT treated as duplicate');

    // ACK its print jobs on both stations
    for (const st of ['main', 'juice']) {
      const p = await (await fetch(`${baseUrl}/api/print-agent/poll?station=${st}&pc=${st === 'main' ? 'DESKTOP-FOH32OM' : 'DESKTOP-FNAF4RJ'}&printer=POS-80&hello=1`)).json();
      assert.ok(p && p.jobId, `v74 original KOT queues ${st} print job`);
      await fetch(`${baseUrl}/api/print-agent/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: p.jobId, ticketId: p.ticketId, station: st, pcName: st === 'main' ? 'DESKTOP-FOH32OM' : 'DESKTOP-FNAF4RJ', success: true }),
      });
    }

    // Settle t-gf-2 (customer paid!)
    const settleV74 = await (await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 't-gf-2',
        invoice: {
          id: 'INV-20261130-902',
          dailyInvoiceNumber: 'INV-902',
          tableId: 't-gf-2',
          tableName: 'GF-02',
          orderType: 'dine-in',
          items: [
            { id: 'm-karahi', name: 'Chicken Karahi', qty: 1, price: 2199, station: 'main' },
            { id: 'j-mint', name: 'Mint Margarita', qty: 1, price: 350, station: 'juice' },
          ],
          subTotal: 2549,
          total: 2549,
          paymentMethod: 'cash',
          timePlaced: t0Placed,
          timeSettled: Date.now(),
        },
      }),
    })).json();
    assert.strictEqual(settleV74.success, true, 'v74 settle-bill succeeds for GF-02');
    const syncAfterSettleV74 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const gf2SettledAtV74 = Number(((syncAfterSettleV74.tables || []).find((t) => t && t.id === 't-gf-2') || {}).lastSettledAt || 0);
    assert.ok(gf2SettledAtV74 > prevSettledBeforeV74, 'GF-02 lastSettledAt advances after settlement');

    // 34b: Simulate Rooftop delayed outbox retry with a BRAND-NEW clientRequestId for that ALREADY-PAID sitting!
    const v74GhostRetry = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: 'kotreq_v74_ghost_retry_newid',
        ownerKey: 't-gf-2',
        tableId: 't-gf-2',
        prevTableSettledAt: prevSettledBeforeV74,
        createdAt: t0Placed,
        retryAgeMs: 6000,
        cartOrders: [
          { item: { id: 'm-karahi', name: 'Chicken Karahi', price: 2199, station: 'main' }, qty: 1 },
        ],
        subTotal: 2549,
        ticket: {
          id: 'KOT-V74-GHOST-RENUMBERED',
          tableId: 't-gf-2',
          tableName: 'GF-02',
          server: 'Tanveer',
          roundNumber: 1,
          timePlaced: t0Placed,
          status: 'pending',
          items: [
            { id: 'm-karahi', name: 'Chicken Karahi', price: 2199, qty: 1, station: 'main', completed: false, itemStatus: 'pending' },
            { id: 'j-mint', name: 'Mint Margarita', price: 350, qty: 1, station: 'juice', completed: false, itemStatus: 'pending' },
          ],
        },
      }),
    })).json();
    assert.strictEqual(v74GhostRetry.success, true, 'Ghost retry returns clean success=true so client clears outbox');
    assert.strictEqual(v74GhostRetry.duplicateIgnored, true, 'Ghost retry of already-settled order MUST be ignored as duplicate');

    // 34c: Simulate a 20-minute-old stale outbox retry on available table t-gf-2
    const stale20mTs = Date.now() - 20 * 60 * 1000;
    const v74StaleRetry = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: 'kotreq_v74_stale_20min',
        ownerKey: 't-gf-2',
        tableId: 't-gf-2',
        createdAt: stale20mTs,
        retryAgeMs: 20 * 60 * 1000,
        cartOrders: [{ item: { id: 'm-karahi', name: 'Chicken Karahi', price: 2199, station: 'main' }, qty: 1 }],
        subTotal: 2199,
        ticket: {
          id: 'KOT-V74-STALE-20M',
          tableId: 't-gf-2',
          tableName: 'GF-02',
          server: 'Tanveer',
          roundNumber: 1,
          timePlaced: stale20mTs,
          status: 'pending',
          items: [{ id: 'm-karahi', name: 'Chicken Karahi', price: 2199, qty: 1, station: 'main', completed: false, itemStatus: 'pending' }],
        },
      }),
    })).json();
    assert.strictEqual(v74StaleRetry.success, true, 'Stale 20m retry returns clean success=true so client drops it');
    assert.strictEqual(v74StaleRetry.duplicateIgnored, true, 'Stale 20m retry MUST be duplicateIgnored');

    // Assert t-gf-2 remained available and ZERO duplicate print jobs were queued on either station!
    const syncAfterGhost = await (await fetch(`${baseUrl}/api/sync`)).json();
    const gf2AfterGhost = (syncAfterGhost.tables || []).find((t) => t && t.id === 't-gf-2');
    assert.strictEqual(gf2AfterGhost?.status, 'available', 'Table MUST remain available after ghost/stale KOT retries');
    const pollMainAfterGhost = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    const pollJuiceAfterGhost = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
    assert.strictEqual(pollMainAfterGhost.jobId, null, 'ZERO duplicate Kitchen print jobs after ghost/stale KOT retries');
    assert.strictEqual(pollJuiceAfterGhost.jobId, null, 'ZERO duplicate Juice print jobs after ghost/stale KOT retries');

    // 34d: Stale un-reloaded Rooftop tab pushing occupied table with bumped occupiedSince but old lastSettledAt & old ordersUpdatedAt MUST NOT re-occupy available table!
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_ROOFTOP_TAB_TEST',
        packetId: 'pkt_stale_rm04_echo_34',
        timestamp: Date.now(),
        state: {
          tables: [
            {
              id: 't-gf-2',
              name: 'GF-02',
              floor: 'Ground Floor',
              status: 'occupied',
              billTotal: 2549,
              orders: [{ id: 'm-karahi', name: 'Chicken Karahi', price: 2199, qty: 1, station: 'main' }],
              lastSettledAt: prevSettledBeforeV74,
              occupiedSince: Date.now() + 5000,
              ordersUpdatedAt: t0Placed,
            },
          ],
        },
      }),
    });
    const syncAfterStaleTab = await (await fetch(`${baseUrl}/api/sync`)).json();
    const gf2AfterStaleTab = (syncAfterStaleTab.tables || []).find((t) => t && t.id === 't-gf-2');
    assert.strictEqual(gf2AfterStaleTab?.status, 'available', 'Stale tab with old lastSettledAt + old ordersUpdatedAt MUST NOT bounce available table back to occupied');
    assert.ok(Number(gf2AfterStaleTab?.lastSettledAt || 0) >= gf2SettledAtV74, 'Table lastSettledAt MUST NEVER roll backwards');

    // 34e: Clock-skew safety — a tablet whose local clock is 30 min behind Master MUST still place a fresh order!
    const skewedClockTs = Date.now() - 30 * 60 * 1000;
    const v74SkewedFresh = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: 'kotreq_v74_skewed_fresh',
        ownerKey: 't-gf-2',
        tableId: 't-gf-2',
        prevTableSettledAt: gf2SettledAtV74,
        createdAt: skewedClockTs,
        clientNow: skewedClockTs + 120,
        retryAgeMs: 120,
        cartOrders: [{ item: { id: 'm-karahi', name: 'Chicken Karahi', price: 2199, station: 'main' }, qty: 1 }],
        subTotal: 2199,
        ticket: {
          id: 'KOT-V74-SKEWED-FRESH',
          tableId: 't-gf-2',
          tableName: 'GF-02',
          server: 'Tanveer',
          roundNumber: 1,
          timePlaced: skewedClockTs,
          status: 'pending',
          items: [{ id: 'm-karahi', name: 'Chicken Karahi', price: 2199, qty: 1, station: 'main', completed: false, itemStatus: 'pending' }],
        },
      }),
    })).json();
    assert.strictEqual(v74SkewedFresh.success, true, 'Clock-skewed tablet fresh KOT succeeds');
    assert.ok(!v74SkewedFresh.duplicateIgnored, 'Clock-skewed tablet fresh KOT MUST NOT be falsely dropped as stale/settled');
    const pollMainSkewed = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    assert.ok(pollMainSkewed && pollMainSkewed.jobId, 'Clock-skewed tablet fresh KOT MUST queue Kitchen print job');
    await fetch(`${baseUrl}/api/print-agent/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: pollMainSkewed.jobId, ticketId: pollMainSkewed.ticketId, station: 'main', pcName: 'DESKTOP-FOH32OM', success: true }),
    });

    // ------------------------------------------------------------------
    // 35. Strict Single-Print Cross-Server Dedup + Pending/Temp Bill Zero-KOT Invariant (v74.2)
    // ------------------------------------------------------------------
    // 35a: Syncing a ticket that Master already queued/printed (kotDelivery.main.status='printed' OR printedKotDedupKeys) MUST queue ZERO print jobs
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'MASTER_PEER_SYNC_35',
        packetId: 'pkt_single_print_35a',
        timestamp: Date.now(),
        state: {
          printedKotDedupKeys: ['main:KOT-ALREADY-PRINTED-35B'],
          tickets: [
            {
              id: 'KOT-ALREADY-DELIVERED-35A',
              tableId: 't-gf-2',
              tableName: 'GF-02',
              server: 'Tanveer',
              status: 'pending',
              timePlaced: Date.now(),
              kotDelivery: { main: { status: 'printed', ackAt: Date.now() }, juice: { status: 'queued' } },
              items: [
                { id: 'm-karahi', name: 'Chicken Karahi', price: 2199, qty: 1, station: 'main', completed: false, itemStatus: 'pending' },
                { id: 'j-mint', name: 'Mint Margarita', price: 350, qty: 1, station: 'juice', completed: false, itemStatus: 'pending' },
              ],
            },
            {
              id: 'KOT-ALREADY-PRINTED-35B',
              tableId: 't-gf-2',
              tableName: 'GF-02',
              server: 'Tanveer',
              status: 'pending',
              timePlaced: Date.now(),
              items: [{ id: 'm-karahi', name: 'Chicken Karahi', price: 2199, qty: 1, station: 'main', completed: false, itemStatus: 'pending' }],
            },
          ],
        },
      }),
    });
    const pollMain35a = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    const pollJuice35a = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
    assert.strictEqual(pollMain35a.jobId, null, 'Already-printed/queued synced KOT MUST NEVER double-print on Kitchen');
    assert.strictEqual(pollJuice35a.jobId, null, 'Already-queued synced KOT MUST NEVER double-print on Juice Bar');

    // 35b: Pending / Temp Bill (/api/pos/mark-billed) MUST NEVER create a KOT ticket or queue any Kitchen/Juice print job!
    const tksBeforeMarkBilled = ((await (await fetch(`${baseUrl}/api/sync`)).json()).tickets || []).length;
    const markBilled35 = await (await fetch(`${baseUrl}/api/pos/mark-billed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 't-gf-2',
        invoiceId: 'INV-995',
        dailyInvoiceNumber: 'INV-995',
        seq: 995,
        orders: [{ id: 'm-karahi', name: 'Chicken Karahi', price: 2199, qty: 1, station: 'main' }],
        billTotal: 2199,
      }),
    })).json();
    assert.strictEqual(markBilled35.success, true, 'Pending / Temp Bill (/api/pos/mark-billed) succeeds');
    const tksAfterMarkBilled = ((await (await fetch(`${baseUrl}/api/sync`)).json()).tickets || []).length;
    assert.strictEqual(tksAfterMarkBilled, tksBeforeMarkBilled, 'Pending / Temp Bill MUST NOT create any KOT ticket');
    const pollMainAfterBill = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    const pollJuiceAfterBill = await (await fetch(`${baseUrl}/api/print-agent/poll?station=juice&pc=DESKTOP-FNAF4RJ&printer=POS-80&hello=1`)).json();
    assert.strictEqual(pollMainAfterBill.jobId, null, 'Pending / Temp Bill MUST queue ZERO Kitchen print jobs');
    assert.strictEqual(pollJuiceAfterBill.jobId, null, 'Pending / Temp Bill MUST queue ZERO Juice Bar print jobs');

    // 35c: Stale client sync MUST NEVER wipe newly added menu items or variants saved via /api/admin/menu-items!
    const adminMenuSave = await (await fetch(`${baseUrl}/api/admin/menu-items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'slt-sop-sultan-special',
        name: 'Sultan Special Soup',
        category: 'Soup',
        region: 'Chinese',
        station: 'main',
        price: 499,
        variants: [{ name: 'Single', price: 499 }, { name: 'Family', price: 1450 }],
      }),
    })).json();
    assert.strictEqual(adminMenuSave.success, true, 'Admin menu-items upsert with variants succeeds');
    const adminNewDish = await (await fetch(`${baseUrl}/api/admin/menu-items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'slt-mnd-rice-test35',
        name: 'Mandi Rice',
        category: 'Mandi Platter',
        region: 'Arabic',
        station: 'main',
        price: 599,
      }),
    })).json();
    assert.strictEqual(adminNewDish.success, true, 'Admin new dish upsert succeeds');
    // Now push a stale client sync lacking the new dish and lacking variants on Sultan Special Soup
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_CASHIER_MENU_ECHO',
        packetId: 'pkt_stale_menu_35c',
        timestamp: Date.now(),
        state: {
          menuItems: [
            { id: 'slt-sop-sultan-special', name: 'Sultan Special Soup', category: 'Soup', price: 1450 },
          ],
        },
      }),
    });
    const menuAfterStale = ((await (await fetch(`${baseUrl}/api/sync`)).json()).menuItems || []);
    const soupAfterStale = menuAfterStale.find((m) => m && m.id === 'slt-sop-sultan-special');
    const riceAfterStale = menuAfterStale.find((m) => m && m.id === 'slt-mnd-rice-test35');
    assert.strictEqual(Array.isArray(soupAfterStale?.variants) ? soupAfterStale.variants.length : 0, 2, 'Stale cashier sync MUST NOT wipe saved Soup variants');
    assert.ok(riceAfterStale && riceAfterStale.price === 599, 'Stale cashier sync MUST NOT drop newly added Mandi Rice dish');

    // 36. Phase 1: Duplicate KOT Reprint Stamp — first print MUST NOT say DUPLICATE; reprint MUST stamp DUPLICATE on ESC/POS + plainText; TEST slips stay clean
    const printerHelperMod = require(path.join(__dirname, '..', 'printerHelper.js'));
    const sampleTicket36 = {
      id: 'KOT-3601',
      tableId: 't-f-02',
      tableName: 'F-02',
      server: 'Sharjeel (Cashier)',
      invoiceNumber: 'INV-3601',
      unifiedOrderSeq: 3601,
      timePlaced: Date.now(),
      items: [{ id: 'slt-mnd-dajaj', name: 'Dajaj Mandi', qty: 1, price: 3199, station: 'main' }],
    };
    const origBuf36 = printerHelperMod.buildEscPosKotBuffer(sampleTicket36, 'main').toString('ascii');
    const origTxt36 = printerHelperMod.buildPlainTextKot(sampleTicket36, 'main');
    assert.ok(!origBuf36.includes('DUPLICATE'), 'First-time thermal KOT MUST NOT contain DUPLICATE');
    assert.ok(!origTxt36.includes('DUPLICATE'), 'First-time plainText KOT MUST NOT contain DUPLICATE');

    const dupBuf36 = printerHelperMod.buildEscPosKotBuffer({ ...sampleTicket36, isDuplicate: true }, 'main').toString('ascii');
    const dupTxt36 = printerHelperMod.buildPlainTextKot({ ...sampleTicket36, isReprint: true }, 'main');
    assert.ok(dupBuf36.includes('DUPLICATE') && dupBuf36.includes('REPRINT'), 'Reprinted thermal KOT MUST contain DUPLICATE and REPRINT');
    assert.ok(dupTxt36.includes('DUPLICATE') && dupTxt36.includes('REPRINT'), 'Reprinted plainText KOT MUST contain DUPLICATE and REPRINT');

    // Verify end-to-end via live server /api/print/kot (forceReprint=true vs TEST slip)
    await fetch(`${baseUrl}/api/print/kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: sampleTicket36, station: 'main', forceReprint: true }),
    });
    const dupJob36 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    assert.ok(dupJob36 && dupJob36.jobId, 'Reprint job for KOT-3601 should be queued for station agent');
    const dupRawAscii36 = Buffer.from(dupJob36.rawBase64 || '', 'base64').toString('ascii');
    assert.ok(dupRawAscii36.includes('DUPLICATE'), 'Queued reprint rawBase64 MUST carry DUPLICATE banner');
    assert.ok(String(dupJob36.plainText || '').includes('DUPLICATE'), 'Queued reprint plainText MUST carry DUPLICATE banner');
    await fetch(`${baseUrl}/api/print-agent/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: dupJob36.jobId, ticketId: dupJob36.ticketId, station: 'main', success: true, printer: 'POS-80', pcName: 'DESKTOP-FOH32OM' }),
    });

    await fetch(`${baseUrl}/api/print/kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ticket: { ...sampleTicket36, id: 'TEST-MAIN-36', tableName: 'PRINTER TEST' },
        station: 'main',
        forceReprint: true,
      }),
    });
    const testJob36 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=DESKTOP-FOH32OM&printer=POS-80&hello=1`)).json();
    assert.ok(testJob36 && testJob36.jobId, 'Test print slip should be queued');
    assert.ok(!String(testJob36.plainText || '').includes('DUPLICATE'), 'Printer TEST slip MUST NOT be stamped DUPLICATE');
    await fetch(`${baseUrl}/api/print-agent/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: testJob36.jobId, ticketId: testJob36.ticketId, station: 'main', success: true, printer: 'POS-80', pcName: 'DESKTOP-FOH32OM' }),
    });

    // 37. Phase 2: Multi-Cashier Shift Drawers Merge + Cashier Floor Assignment Sync
    const shift37Id = 'SH-TEST37-MULTI';
    const shift37OpenTs = Date.now();
    // Sharjeel opens morning shift on Ground Floor with Rs. 20,000
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_SHARJEEL_37',
        packetId: 'pkt_shift37_sharjeel',
        timestamp: shift37OpenTs,
        state: {
          activeShiftId: shift37Id,
          shifts: [{
            id: shift37Id,
            shiftType: 'Morning',
            registerId: 'POS (Ground Floor)',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: shift37OpenTs,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 20000,
            status: 'open',
            updatedAt: shift37OpenTs,
            cashierDrawers: [{
              cashierId: 'st-emp-f16',
              cashierName: 'Sharjeel',
              username: 'sharjeel',
              assignedFloors: ['Ground Floor', 'Family Floor'],
              openingFloat: 20000,
              openedAt: shift37OpenTs,
              updatedAt: shift37OpenTs,
            }],
          }],
        },
      }),
    });
    // Tanveer logs in on Rooftop PC and enters Rs. 5,000 WITHOUT having seen Sharjeel's drawer yet (stale concurrent sync!)
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_TANVEER_37',
        packetId: 'pkt_shift37_tanveer',
        timestamp: shift37OpenTs + 2000,
        state: {
          shifts: [{
            id: shift37Id,
            shiftType: 'Morning',
            registerId: 'POS (Ground Floor)',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: shift37OpenTs,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 20000,
            status: 'open',
            updatedAt: shift37OpenTs + 2000,
            cashierDrawers: [{
              cashierId: 'st-emp-f25',
              cashierName: 'Tanveer',
              username: 'tanveerroof',
              assignedFloors: ['Rooftop'],
              openingFloat: 5000,
              openedAt: shift37OpenTs + 2000,
              updatedAt: shift37OpenTs + 2000,
            }],
          }],
        },
      }),
    });
    // Ahsan1 logs in on Counter 2 with Rs. 3,000
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_AHSAN1_37',
        packetId: 'pkt_shift37_ahsan1',
        timestamp: shift37OpenTs + 4000,
        state: {
          shifts: [{
            id: shift37Id,
            shiftType: 'Morning',
            registerId: 'POS (Ground Floor)',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: shift37OpenTs,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 20000,
            status: 'open',
            updatedAt: shift37OpenTs + 4000,
            cashierDrawers: [{
              cashierId: 'st_mx4gcx8d_aqij',
              cashierName: 'Ahsan',
              username: 'ahsan1',
              assignedFloors: ['Family Floor'],
              openingFloat: 3000,
              openedAt: shift37OpenTs + 4000,
              updatedAt: shift37OpenTs + 4000,
            }],
          }],
        },
      }),
    });
    const syncAfter37 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const mergedSh37 = (syncAfter37.shifts || []).find((s) => s && s.id === shift37Id);
    assert.ok(mergedSh37 && Array.isArray(mergedSh37.cashierDrawers), 'Shift 37 should exist with cashierDrawers');
    assert.strictEqual(mergedSh37.cashierDrawers.length, 3, 'All 3 concurrent cashier drawers (Sharjeel, Tanveer, Ahsan1) MUST merge without overwriting each other');
    const sumFloat37 = mergedSh37.cashierDrawers.reduce((s, d) => s + Number(d.openingFloat || 0), 0);
    assert.strictEqual(sumFloat37, 28000, 'Combined opening balance across Sharjeel (20000) + Tanveer (5000) + Ahsan1 (3000) MUST equal 28000');

    // =========================================================================
    // TEST 38: Admin Invoice Edit Sync Protection & Fingerprint Update
    // Editing an invoice (items/discount/payment + updatedAt) MUST persist,
    // advance state fingerprint, and NEVER be overwritten by stale cashier sync!
    // =========================================================================
    const inv38Id = `INV-EDIT-38-${Date.now()}`;
    const inv38Placed = Date.now() - 120000;
    const inv38Orig = {
      id: inv38Id,
      dailyInvoiceNumber: 'INV-380',
      orderType: 'dine-in',
      tableName: 'F-09',
      server: 'Sharjeel',
      cashier: 'Sharjeel',
      timePlaced: inv38Placed,
      timeSettled: inv38Placed + 5000,
      items: [{ id: 'it-38-1', name: 'Chicken Karahi', price: 2000, qty: 1, station: 'main' }],
      subTotal: 2000,
      discount: 0,
      tax: 0,
      total: 2000,
      payments: [{ type: 'cash', amount: 2000 }],
      status: 'settled',
    };
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_ORIG_38',
        packetId: 'pkt_inv38_orig',
        timestamp: inv38Placed + 5000,
        state: { invoices: [inv38Orig] },
      }),
    });
    const statusBeforeEdit38 = await (await fetch(`${baseUrl}/api/status`)).json();

    // Admin edits invoice: adds Rs. 200 discount, changes payment to online, stamps updatedAt
    const editTs38 = Date.now();
    const inv38Edited = {
      ...inv38Orig,
      discount: 200,
      total: 1800,
      payments: [{ type: 'online', amount: 1800 }],
      updatedAt: editTs38,
      editedAt: editTs38,
      editedBy: 'Master Admin (Admin)',
      editReason: 'Guest discount applied & paid online',
      editHistory: [{ editedAt: editTs38, editedBy: 'Master Admin (Admin)', reason: 'Guest discount applied & paid online', prevTotal: 2000, nextTotal: 1800 }],
    };
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_EDIT_38',
        packetId: 'pkt_inv38_admin_edit',
        timestamp: editTs38,
        state: { invoices: [inv38Edited] },
      }),
    });
    const statusAfterEdit38 = await (await fetch(`${baseUrl}/api/status`)).json();
    assert.notStrictEqual(statusAfterEdit38.fingerprint, statusBeforeEdit38.fingerprint, 'Admin invoice edit MUST advance server state fingerprint');

    // Stale cashier echoes original unedited invoice (no updatedAt, old total=2000, cash)
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_CASHIER_38',
        packetId: 'pkt_inv38_stale_echo',
        timestamp: editTs38 + 1000,
        state: { invoices: [inv38Orig] },
      }),
    });
    const syncAfter38 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const savedInv38 = (syncAfter38.invoices || []).find((i) => i && i.id === inv38Id);
    assert.ok(savedInv38, 'Edited invoice 38 should exist on server');
    assert.strictEqual(savedInv38.total, 1800, 'Stale cashier MUST NOT overwrite Admin edited invoice total (1800)');
    assert.strictEqual(savedInv38.discount, 200, 'Admin edited discount (200) MUST persist');
    assert.strictEqual(savedInv38.payments[0].type, 'online', 'Admin edited payment mode (online) MUST persist');
    assert.strictEqual(savedInv38.editedBy, 'Master Admin (Admin)', 'Admin editedBy audit field MUST persist');

    // =========================================================================
    // TEST 39: Empty KOT Outbox Self-Heal (Prevents Stuck "Syncing X KOT...")
    // An outbox retry with clientRequestId but ticket=null & minusTicket=null
    // MUST return 200 { success: true, expired: true, invalidEmptyDropped: true }
    // so live POS browsers clear stuck outbox badges automatically without F5,
    // while raw calls without clientRequestId still return 400.
    // =========================================================================
    const emptyOutboxRes = await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `kotreq_empty_heal_${Date.now()}`,
        ticket: null,
        minusTicket: null,
      }),
    });
    assert.strictEqual(emptyOutboxRes.status, 200, 'Empty outbox job with clientRequestId MUST return 200 to clear stuck badge');
    const emptyOutboxJson = await emptyOutboxRes.json();
    assert.strictEqual(emptyOutboxJson.success, true, 'Empty outbox self-heal returns success: true');
    assert.strictEqual(emptyOutboxJson.expired, true, 'Empty outbox self-heal returns expired: true');
    assert.strictEqual(emptyOutboxJson.invalidEmptyDropped, true, 'Empty outbox self-heal returns invalidEmptyDropped: true');

    const emptyRawRes = await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: null, minusTicket: null }),
    });
    assert.strictEqual(emptyRawRes.status, 400, 'Raw empty /api/pos/send-kot without clientRequestId still returns 400');

    // =========================================================================
    // TEST 40: Table Equal-ordersUpdatedAt Anti-Ping-Pong Guard
    // When Table F-02 has authoritative orders (Rs. 4878) at ordersUpdatedAt=T,
    // stale echoes carrying DIFFERENT orders (Rs. 7177 or Rs. 5078) with the
    // SAME ordersUpdatedAt=T MUST be ignored (no bill jump, no fingerprint flip),
    // while a genuinely newer edit (ordersUpdatedAt = T + 1000) updates cleanly!
    // =========================================================================
    const tbl40Id = 'tbl-pingpong-40';
    const ts40 = Date.now();
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'POS_AUTH_40',
        packetId: 'pkt_40_init',
        timestamp: ts40,
        state: {
          tables: [{
            id: tbl40Id,
            name: 'F-02',
            floor: 'Family Floor',
            zone: 'Family Floor',
            seats: 4,
            status: 'occupied',
            isPaid: false,
            waiterPaymentCollection: null,
            server: 'Ahsan (Kitchen)',
            occupiedSince: ts40 - 30000,
            ordersUpdatedAt: ts40,
            billTotal: 4878,
            orders: [
              { id: 'it-40-1', name: 'Special Chicken Karahi (Full)', price: 2099, qty: 1 },
              { id: 'it-40-2', name: 'Fish Tikka', price: 2299, qty: 1 },
              { id: 'it-40-3', name: 'Plain Roti', price: 60, qty: 3 },
              { id: 'it-40-4', name: 'Mint Sauce', price: 150, qty: 2 },
            ],
          }],
          tickets: [{
            id: 'KOT-40-R1',
            tableId: tbl40Id,
            tableName: 'F-02',
            status: 'cooking',
            timePlaced: ts40 - 30000,
            itemsUpdatedAt: ts40,
            items: [
              { id: 'it-40-1', name: 'Special Chicken Karahi (Full)', price: 2099, qty: 1, station: 'main' },
              { id: 'it-40-2', name: 'Fish Tikka', price: 2299, qty: 1, station: 'main' },
              { id: 'it-40-3', name: 'Plain Roti', price: 60, qty: 3, station: 'main' },
              { id: 'it-40-4', name: 'Mint Sauce', price: 150, qty: 2, station: 'main' },
            ],
          }],
        },
      }),
    });
    const statusBeforeEcho40 = await (await fetch(`${baseUrl}/api/status`)).json();

    // Terminal A echoes inflated 7177 with SAME ordersUpdatedAt=ts40
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ECHO_KDS_40',
        packetId: 'pkt_40_echo_7177',
        timestamp: ts40 + 50,
        state: {
          tables: [{
            id: tbl40Id,
            name: 'F-02',
            status: 'occupied',
            isPaid: false,
            waiterPaymentCollection: null,
            server: 'KDS Echo',
            occupiedSince: ts40 - 30000,
            ordersUpdatedAt: ts40,
            billTotal: 7177,
            orders: [
              { id: 'it-40-1', name: 'Special Chicken Karahi (Full)', price: 2099, qty: 1 },
              { id: 'it-40-ghost', name: 'Special White Chicken Karahi (Full)', price: 2299, qty: 1 },
              { id: 'it-40-2', name: 'Fish Tikka', price: 2299, qty: 1 },
              { id: 'it-40-3', name: 'Plain Roti', price: 60, qty: 3 },
              { id: 'it-40-4', name: 'Mint Sauce', price: 150, qty: 2 },
            ],
          }],
        },
      }),
    });
    // Terminal B echoes stale 5078 with SAME ordersUpdatedAt=ts40
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ECHO_WAITER_40',
        packetId: 'pkt_40_echo_5078',
        timestamp: ts40 + 100,
        state: {
          tables: [{
            id: tbl40Id,
            name: 'F-02',
            status: 'occupied',
            isPaid: false,
            waiterPaymentCollection: null,
            server: 'Waiter Echo',
            occupiedSince: ts40 - 30000,
            ordersUpdatedAt: ts40,
            billTotal: 5078,
            orders: [
              { id: 'it-40-ghost', name: 'Special White Chicken Karahi (Full)', price: 2299, qty: 1 },
              { id: 'it-40-2', name: 'Fish Tikka', price: 2299, qty: 1 },
              { id: 'it-40-3', name: 'Plain Roti', price: 60, qty: 3 },
              { id: 'it-40-4', name: 'Mint Sauce', price: 150, qty: 2 },
            ],
          }],
        },
      }),
    });
    const syncAfterEcho40 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const tblAfterEcho40 = (syncAfterEcho40.tables || []).find((t) => t && t.id === tbl40Id);
    assert.strictEqual(tblAfterEcho40.billTotal, 4878, 'Equal-timestamp echoes MUST NOT flip table billTotal from 4878 to 7177 or 5078');
    assert.strictEqual(tblAfterEcho40.orders.length, 4, 'Equal-timestamp echoes MUST NOT resurrect cancelled ghost item');
    const statusAfterEcho40 = await (await fetch(`${baseUrl}/api/status`)).json();
    assert.strictEqual(statusAfterEcho40.fingerprint, statusBeforeEcho40.fingerprint, 'Rejected equal-timestamp echoes MUST NOT mutate fingerprint or cause broadcast loop');

    // Genuine newer edit (ordersUpdatedAt = ts40 + 2000) MUST still succeed cleanly
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'POS_REAL_ADDON_40',
        packetId: 'pkt_40_real_addon',
        timestamp: ts40 + 2000,
        state: {
          tables: [{
            id: tbl40Id,
            name: 'F-02',
            status: 'occupied',
            isPaid: false,
            waiterPaymentCollection: null,
            server: 'Ahsan (Kitchen)',
            occupiedSince: ts40 - 30000,
            ordersUpdatedAt: ts40 + 2000,
            billTotal: 5028,
            orders: [
              { id: 'it-40-1', name: 'Special Chicken Karahi (Full)', price: 2099, qty: 1 },
              { id: 'it-40-2', name: 'Fish Tikka', price: 2299, qty: 1 },
              { id: 'it-40-3', name: 'Plain Roti', price: 60, qty: 3 },
              { id: 'it-40-4', name: 'Mint Sauce', price: 150, qty: 3 },
            ],
          }],
        },
      }),
    });
    const syncAfterAddon40 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const tblAfterAddon40 = (syncAfterAddon40.tables || []).find((t) => t && t.id === tbl40Id);
    assert.strictEqual(tblAfterAddon40.billTotal, 5028, 'Strictly newer ordersUpdatedAt MUST cleanly update table billTotal');

    // =========================================================================
    // TEST 41: Foreign Kanaf (kf-*) Menu Item & Extra Category Rejection Guard
    // A stale browser pushing kf-* items & foreign categories (e.g. Dips, Pasta,
    // Kanaf Special Pizza) MUST be stripped cleanly so Sultan menu stays pure!
    // =========================================================================
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_KANAF_BROWSER_41',
        packetId: 'pkt_41_kanaf_inject',
        timestamp: Date.now(),
        state: {
          menuItems: [
            { id: 'kf-pz-8', name: 'Kanaf Special Pizza', category: 'Pizza', price: 750, station: 'main' },
            { id: 'kf-dp-4', name: 'Kanaf Special Dip', category: 'Dips', price: 80, station: 'main' },
            { id: 'kf-ps-3', name: 'Kanaf Special Pasta', category: 'Pasta', price: 950, station: 'main' },
          ],
          categories: ['All', 'Pizza', 'Dips', 'Pasta'],
        },
      }),
    });
    const syncAfter41 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const kfRemains = (syncAfter41.menuItems || []).filter((m) => m && String(m.id || '').toLowerCase().startsWith('kf-'));
    assert.strictEqual(kfRemains.length, 0, 'Foreign kf-* menu items MUST NEVER enter serverState.menuItems');
    assert.strictEqual((syncAfter41.categories || []).includes('Dips'), false, 'Foreign Dips category MUST NOT appear in serverState.categories');
    assert.strictEqual((syncAfter41.categories || []).includes('Pasta'), false, 'Foreign Pasta category MUST NOT appear in serverState.categories');

    // =========================================================================
    // TEST 42: Strict Shift No-Auto-Close, Pending Bills API & Start-New-Day Guard
    // 1. An open shift MUST NEVER be silently closed without closedBy
    // 2. A second open shift injected by an auto-closing rogue client MUST be blocked
    // 3. GET /api/shift/pending-bills MUST report active occupied/billed tables
    // 4. POST /api/admin/start-new-day MUST return 409 while pending bills or open shift exist
    // 5. Explicit manual close WITH closedBy MUST cleanly close the shift
    // =========================================================================
    const ts42 = Date.now();
    const shift42A = `SH-42A-${ts42}`;
    const shift42B = `SH-42B-${ts42}`;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_42_OPEN',
        packetId: 'pkt_42_open_a',
        timestamp: ts42,
        state: {
          shifts: [{
            id: shift42A,
            shiftType: 'Evening',
            registerId: 'Counter #1',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: ts42,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 10000,
            status: 'open',
            updatedAt: ts42,
          }],
          activeShiftId: shift42A,
        },
      }),
    });

    // Simulate an old/rogue client trying to auto-close shift42A (NO closedBy!) and open shift42B simultaneously
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ROGUE_AUTOCLOSE_42',
        packetId: 'pkt_42_autoclose_attempt',
        timestamp: ts42 + 1500,
        state: {
          shifts: [
            {
              id: shift42B,
              shiftType: 'Night',
              registerId: 'Counter #1',
              cashierId: 'st-emp-f25',
              cashierName: 'Tanveer',
              openedAt: ts42 + 1500,
              openedBy: 'Tanveer (Cashier)',
              openingFloat: 5000,
              status: 'open',
              updatedAt: ts42 + 1500,
            },
            {
              id: shift42A,
              shiftType: 'Evening',
              registerId: 'Counter #1',
              cashierId: 'st-emp-f16',
              cashierName: 'Sharjeel',
              openedAt: ts42,
              openedBy: 'Sharjeel (Cashier)',
              openingFloat: 10000,
              status: 'closed',
              closedAt: ts42 + 1500,
              updatedAt: ts42 + 1500,
            },
          ],
          activeShiftId: shift42B,
        },
      }),
    });

    const syncAfterAutoClose42 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const sh42AAfterRogue = (syncAfterAutoClose42.shifts || []).find((s) => s && s.id === shift42A);
    const sh42BAfterRogue = (syncAfterAutoClose42.shifts || []).find((s) => s && s.id === shift42B);
    assert.strictEqual(sh42AAfterRogue?.status, 'open', 'Open shift MUST NEVER be auto-closed without explicit closedBy');
    assert.strictEqual(Boolean(sh42BAfterRogue), false, 'New shift from an auto-closing packet MUST be rejected while previous shift stays open');

    // Verify GET /api/shift/pending-bills detects live occupied table F-02 from Test 40
    const pendingRes42 = await (await fetch(`${baseUrl}/api/shift/pending-bills`)).json();
    assert.strictEqual(pendingRes42.success, true, 'GET /api/shift/pending-bills returns success: true');
    assert.ok(pendingRes42.count >= 1, 'Pending bills API MUST detect live open table F-02');
    assert.ok((pendingRes42.items || []).some((it) => it && it.tableId === tbl40Id), 'Pending bills API items MUST include occupied table F-02');

    // Verify POST /api/admin/start-new-day refuses with HTTP 409 while pending bills exist
    const newDayBlockedRes = await fetch(`${baseUrl}/api/admin/start-new-day`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preserveAllInvoices: true }),
    });
    assert.strictEqual(newDayBlockedRes.status, 409, 'Start New Day MUST return 409 while pending bills exist');
    const newDayBlockedBody = await newDayBlockedRes.json();
    assert.strictEqual(newDayBlockedBody.error, 'PENDING_BILLS_EXIST', 'Start New Day 409 MUST report PENDING_BILLS_EXIST');

    // Now verify EXPLICIT manual shift close WITH closedBy succeeds cleanly
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_42_MANUAL_CLOSE',
        packetId: 'pkt_42_manual_close',
        timestamp: ts42 + 3000,
        state: {
          shifts: [{
            id: shift42A,
            shiftType: 'Evening',
            registerId: 'Counter #1',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: ts42,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 10000,
            status: 'closed',
            closedAt: ts42 + 3000,
            closedBy: 'Sharjeel (Cashier)',
            actualCountedCash: 10000,
            updatedAt: ts42 + 3000,
          }],
        },
      }),
    });
    const syncAfterManualClose42 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const sh42AClosed = (syncAfterManualClose42.shifts || []).find((s) => s && s.id === shift42A);
    assert.strictEqual(sh42AClosed?.status, 'closed', 'Explicit manual shift close with closedBy MUST close shift cleanly');
    assert.strictEqual(sh42AClosed?.closedBy, 'Sharjeel (Cashier)', 'closedBy audit attribution MUST be preserved');

    // =========================================================================
    // TEST 43: Anti-Broadcast-Storm Protection (deletedTicketIds & Alert Ping-Pong)
    // Stale devices sending different 400-element deletedTicketIds or flipping
    // lastFoodReadyAlert (older alert / null) MUST NOT change server fingerprint
    // or trigger infinite SERVER_BROADCAST storms!
    // =========================================================================
    const ts43 = Date.now();
    // Push a fresh food ready alert first
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'KDS_43_FRESH',
        packetId: 'pkt_43_fresh_alert',
        timestamp: ts43,
        state: {
          lastFoodReadyAlert: { id: 'cook_KOT-43_new', ticketId: 'KOT-43', time: ts43 },
          deletedTicketIds: Array.from({ length: 420 }, (_, i) => `KOT-OLD-A-${i}`),
        },
      }),
    });
    const sync43Baseline = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(sync43Baseline.lastFoodReadyAlert?.id, 'cook_KOT-43_new', 'Fresh lastFoodReadyAlert accepted');
    const baseLastUpd43 = Number(sync43Baseline.lastUpdated || 0);

    // Now simulate a stale device sending an OLDER alert + different ancient deletedTicketIds (not in active tickets!)
    await new Promise((r) => setTimeout(r, 30));
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_PINGPONG_43',
        packetId: 'pkt_43_stale_pingpong',
        timestamp: ts43 + 50,
        state: {
          lastFoodReadyAlert: { id: 'cook_KOT-43_stale_older', ticketId: 'KOT-42', time: ts43 - 60000 },
          deletedTicketIds: Array.from({ length: 420 }, (_, i) => `KOT-OLD-B-${i}`),
        },
      }),
    });
    // Also simulate a second client sending lastFoodReadyAlert: null immediately (<60s old)
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'DISMISS_PINGPONG_43',
        packetId: 'pkt_43_null_pingpong',
        timestamp: ts43 + 100,
        state: {
          lastFoodReadyAlert: null,
        },
      }),
    });
    const sync43After = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(sync43After.lastFoodReadyAlert?.id, 'cook_KOT-43_new', 'Older/null lastFoodReadyAlert MUST NOT overwrite fresher alert (<60s)');
    assert.strictEqual(Number(sync43After.lastUpdated || 0), baseLastUpd43, 'Irrelevant ancient deletedTicketIds + stale alerts MUST NOT mutate state or trigger broadcast storm');

    // =========================================================================
    // TEST 44: Stale 'billed' Echo Protection (F-04 / F-07 Move & Re-Sitting Bug)
    // After a table is settled and a NEW guest is billed (INV-173), a stale terminal
    // carrying an older 'billed' sitting (INV-132, older billedAt, lastMovedFrom: F-07)
    // MUST NEVER clobber lastInvoiceId, billedAt, occupiedSince, or lastMovedFrom!
    // =========================================================================
    const ts44 = Date.now();
    const tbl44Id = 't-f04-guard-44';
    // Step 1: Table F-04 settled at ts44 - 60000, then NEW guest billed at ts44 as INV-173 (Rs. 4428)
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'CASHIER_44_NEW_BILL',
        packetId: 'pkt_44_new_bill',
        timestamp: ts44,
        state: {
          tables: [{
            id: tbl44Id,
            name: 'F-04',
            floor: 'Family Floor',
            zone: 'Family Floor',
            seats: 4,
            status: 'billed',
            isPaid: false,
            lastInvoiceId: 'INV-173',
            server: 'Qasim',
            lastSettledAt: ts44 - 60000,
            occupiedSince: ts44 - 30000,
            billedAt: ts44,
            ordersUpdatedAt: ts44,
            billTotal: 4428,
            orders: [{ id: 'it-44-new', name: 'Mutton Shanwari (Half)', price: 2299, qty: 1 }],
          }],
        },
      }),
    });
    // Step 2: Stale terminal pushes older sitting (INV-132, billedAt ts44 - 300000, lastMovedFrom: F-07)
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_44_OLD_SITTING',
        packetId: 'pkt_44_stale_billed',
        timestamp: ts44 + 500,
        state: {
          tables: [{
            id: tbl44Id,
            name: 'F-04',
            floor: 'Family Floor',
            zone: 'Family Floor',
            seats: 4,
            status: 'billed',
            isPaid: false,
            lastInvoiceId: 'INV-132',
            server: 'Sharjeel (Cashier)',
            lastSettledAt: ts44 - 600000,
            occupiedSince: ts44 - 360000,
            billedAt: ts44 - 300000,
            ordersUpdatedAt: ts44 - 300000,
            lastMovedFrom: 'F-07',
            lastMovedAt: ts44 - 360000,
            billTotal: 5656,
            orders: [{ id: 'it-44-old', name: 'Chicken Masala Rice', price: 999, qty: 1 }],
          }],
        },
      }),
    });
    const sync44After = await (await fetch(`${baseUrl}/api/sync`)).json();
    const tbl44After = (sync44After.tables || []).find((t) => t && t.id === tbl44Id);
    assert.strictEqual(tbl44After?.lastInvoiceId, 'INV-173', 'Stale billed echo MUST NOT overwrite newer lastInvoiceId INV-173 with old INV-132');
    assert.strictEqual(tbl44After?.billedAt, ts44, 'Stale billed echo MUST NOT roll back newer billedAt');
    assert.strictEqual(tbl44After?.billTotal, 4428, 'Stale billed echo MUST NOT alter current guest billTotal');
    assert.strictEqual(tbl44After?.lastMovedFrom, undefined, 'Stale moved-from tag from old sitting MUST NOT resurrect on new guest');

    // =========================================================================
    // TEST 45 (v89): KDS Ready/Cooking Notifications Toggle (enableKdsNotifications: false)
    // Suppresses lastFoodReadyAlert cleanly without choking, KOT delays, or touching tables!
    // =========================================================================
    const ts45 = Date.now() + 2000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_45_TOGGLE_OFF',
        packetId: 'pkt_45_toggle_off',
        timestamp: ts45,
        state: {
          systemSettings: {
            enableKdsNotifications: false,
            updatedAt: ts45,
          },
        },
      }),
    });
    const sync45Off = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(sync45Off.systemSettings?.enableKdsNotifications, false, 'enableKdsNotifications=false persisted in systemSettings');
    assert.strictEqual(sync45Off.lastFoodReadyAlert, null, 'Disabling KDS notifications clears existing lastFoodReadyAlert immediately');
    // Push a fresh KDS food ready alert while toggle is OFF -> MUST be suppressed & tables remain intact
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'KDS_45_PUSH_WHILE_OFF',
        packetId: 'pkt_45_alert_while_off',
        timestamp: ts45 + 1000,
        state: {
          lastFoodReadyAlert: { id: 'ready_KOT-45_suppressed', ticketId: 'KOT-45', time: ts45 + 1000 },
        },
      }),
    });
    const sync45Suppressed = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(sync45Suppressed.lastFoodReadyAlert, null, 'Incoming lastFoodReadyAlert MUST be suppressed when enableKdsNotifications is false');
    const tbl44StillSafe = (sync45Suppressed.tables || []).find((t) => t && t.id === tbl44Id);
    assert.strictEqual(tbl44StillSafe?.status, 'billed', 'Disabling KDS notifications MUST NOT disturb existing billed tables');
    assert.strictEqual(tbl44StillSafe?.lastInvoiceId, 'INV-173', 'Disabling KDS notifications MUST NOT alter table invoice metadata');
    // Re-enable KDS notifications and confirm fresh alerts work again
    const ts45On = ts45 + 3000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_45_TOGGLE_ON',
        packetId: 'pkt_45_toggle_on',
        timestamp: ts45On,
        state: {
          systemSettings: {
            enableKdsNotifications: true,
            updatedAt: ts45On,
          },
          lastFoodReadyAlert: { id: 'ready_KOT-45_enabled', ticketId: 'KOT-45', time: ts45On },
        },
      }),
    });
    const sync45On = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(sync45On.systemSettings?.enableKdsNotifications, true, 'Re-enabling KDS notifications persists cleanly');
    assert.strictEqual(sync45On.lastFoodReadyAlert?.id, 'ready_KOT-45_enabled', 'Fresh lastFoodReadyAlert flows normally once re-enabled');

    // =========================================================================
    // TEST 46 (v89): KOT & Bill Print Notes (ESC/POS KOT, Plain-Text KOT, ESC/POS Bill & Sync Merge)
    // =========================================================================
    const printerHelper46 = require(path.join(__dirname, '..', 'printerHelper.js'));
    const noteTicket46 = {
      id: 'KOT-46-NOTES',
      unifiedOrderSeq: 46,
      tableId: 't-46-notes',
      tableName: 'F-M-22',
      server: 'Sharjeel (Cashier)',
      timePlaced: Date.now(),
      status: 'pending',
      notes: 'Serve Starters First • Less Oil',
      items: [
        { id: 'it-46-1', name: 'Finger Fish', qty: 1, price: 999, station: 'main', notes: 'takeaway • extra tartar' },
      ],
    };
    const kotEscText = printerHelper46.buildEscPosKotBuffer(noteTicket46, 'main').toString('ascii').replace(/\s+/g, ' ');
    assert.ok(kotEscText.includes('ORDER NOTE: Serve Starters First - Less Oil'), 'ESC/POS KOT MUST print sanitized ORDER NOTE');
    assert.ok(kotEscText.includes('>> NOTE: takeaway - extra tartar'), 'ESC/POS KOT MUST print prominent per-item note');

    const kotPlainText = printerHelper46.buildPlainTextKot(noteTicket46, 'main').replace(/\s+/g, ' ');
    assert.ok(kotPlainText.includes('ORDER NOTE: Serve Starters First - Less Oil'), 'Plain-text KOT MUST print sanitized ORDER NOTE');
    assert.ok(kotPlainText.includes('>> NOTE: takeaway - extra tartar'), 'Plain-text KOT MUST print per-item note');

    const billEscText = printerHelper46.buildEscPosBillBuffer({
      id: 'INV-46',
      dailyInvoiceNumber: 'INV-46',
      kotNumbers: ['#46'],
      orderType: 'dine-in',
      tableName: 'F-M-22',
      server: 'Sharjeel (Cashier)',
      cashier: 'Sharjeel (Cashier)',
      timePlaced: Date.now(),
      timeSettled: Date.now(),
      items: noteTicket46.items,
      subTotal: 999,
      discount: 0,
      tax: 0,
      total: 999,
      notes: 'Serve Starters First • Birthday Table',
    }).toString('ascii').replace(/\s+/g, ' ');
    assert.ok(billEscText.includes('* Note: takeaway - extra tartar'), 'ESC/POS Thermal Bill MUST print per-item note');
    assert.ok(billEscText.includes('ORDER NOTE: Serve Starters First - Birthday Table'), 'ESC/POS Thermal Bill MUST print ORDER NOTE');

    // Sync merge must preserve ticket.notes and item.notes even when a status-higher copy lacks notes
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'POS_46_NOTES',
        packetId: 'pkt_46_notes_1',
        timestamp: Date.now(),
        state: { tickets: [noteTicket46] },
      }),
    });
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'KDS_46_COOKING_NO_NOTES',
        packetId: 'pkt_46_notes_2',
        timestamp: Date.now() + 500,
        state: {
          tickets: [{
            ...noteTicket46,
            status: 'cooking',
            notes: undefined,
            items: [{ id: 'it-46-1', name: 'Finger Fish', qty: 1, price: 999, station: 'main', itemStatus: 'cooking' }],
          }],
        },
      }),
    });
    const sync46After = await (await fetch(`${baseUrl}/api/sync`)).json();
    const tk46After = (sync46After.tickets || []).find((t) => t && t.id === 'KOT-46-NOTES');
    assert.strictEqual(tk46After?.notes, 'Serve Starters First • Less Oil', 'Server ticket merge MUST preserve ticket.notes');
    assert.strictEqual(tk46After?.items?.[0]?.notes, 'takeaway • extra tartar', 'Server ticket merge MUST preserve item.notes');

    // =========================================================================
    // TEST 47 (Server Health): Read-only /api/server/health & /server-health dashboard
    // =========================================================================
    const pre47Fp = (await (await fetch(`${baseUrl}/health`)).json()).fingerprint;
    const h47Res = await fetch(`${baseUrl}/api/server/health`);
    assert.strictEqual(h47Res.status, 200, '/api/server/health returns 200');
    const h47 = await h47Res.json();
    assert.ok(['HEALTHY', 'WARNING', 'CRITICAL'].includes(h47.status), 'Health status is valid enum');
    assert.strictEqual(h47.server?.webVersion, 127, 'Health reports live webVersion 127');
    assert.strictEqual(typeof h47.performance?.cpuPercent, 'number', 'Health reports numeric cpuPercent');
    assert.strictEqual(typeof h47.performance?.ramRssMb, 'number', 'Health reports numeric ramRssMb');
    assert.strictEqual(typeof h47.performance?.broadcastsPerMin, 'number', 'Health reports broadcastsPerMin');
    assert.ok(h47.printers?.kitchen && h47.printers?.juice, 'Health includes kitchen & juice printer diagnostics');
    assert.strictEqual(typeof h47.operations?.occupiedTables, 'number', 'Health reports occupiedTables');
    assert.ok(Array.isArray(h47.history) && h47.history.length >= 1, 'Health API returns rolling telemetry history array for live graphs');
    const dashRes = await fetch(`${baseUrl}/server-health`);
    assert.strictEqual(dashRes.status, 200, '/server-health HTML returns 200');
    const dashHtml = await dashRes.text();
    assert.ok(dashHtml.includes('Live Server Health Monitor') && dashHtml.includes('/api/server/health'), '/server-health serves complete standalone dashboard');
    assert.ok(dashHtml.includes('chartCpu') && dashHtml.includes('chartSync') && dashHtml.includes('chartRam') && dashHtml.includes('chartNet'), '/server-health includes all 4 live SVG telemetry charts');
    const post47Fp = (await (await fetch(`${baseUrl}/health`)).json()).fingerprint;
    assert.strictEqual(post47Fp, pre47Fp, 'Health endpoints MUST be 100% read-only (zero state mutation)');

    // =========================================================================
    // TEST 48 (v90): Strict Add-On Delta KOT Only (NEVER re-print old table items!)
    // Even if a stale client accidentally sends full cartOrders on an occupied table,
    // server strips already-sent items and prints STRICTLY the newly added particular items.
    // =========================================================================
    const tbl48Id = 't-addon-delta-48';
    const ts48 = Date.now();
    // Round 1: Initial KOT with 1x Lahori Chicken Karahi (Half) + 2x Plain Roti
    const r48_1 = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `kotreq_48_r1_${ts48}`,
        ownerKey: tbl48Id,
        tableId: tbl48Id,
        cartOrders: [
          { id: 'it-48-karahi', name: 'Lahori Chicken Karahi (Half)', price: 1299, qty: 1, station: 'main' },
          { id: 'it-48-roti', name: 'Plain Roti', price: 60, qty: 2, station: 'main' },
        ],
        subTotal: 1419,
        ticket: {
          id: `KOT-48-R1-${ts48}`,
          tableId: tbl48Id,
          tableName: 'F-12',
          server: 'Sharjeel (Cashier)',
          timePlaced: ts48,
          status: 'pending',
          roundNumber: 1,
          isAddOn: false,
          items: [
            { id: 'it-48-karahi', name: 'Lahori Chicken Karahi (Half)', price: 1299, qty: 1, station: 'main' },
            { id: 'it-48-roti', name: 'Plain Roti', price: 60, qty: 2, station: 'main' },
          ],
        },
        createdAt: ts48,
      }),
    })).json();
    assert.strictEqual(r48_1.success, true, 'Round 1 KOT accepted');

    // Round 2: Stale client adds +2x Plain Roti & +1x Sultan Special Pizza, accidentally sends FULL cart as ticket.items!
    const r48_2 = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `kotreq_48_r2_${ts48 + 40000}`,
        ownerKey: tbl48Id,
        tableId: tbl48Id,
        cartOrders: [
          { id: 'it-48-karahi', name: 'Lahori Chicken Karahi (Half)', price: 1299, qty: 1, station: 'main' },
          { id: 'it-48-roti', name: 'Plain Roti', price: 60, qty: 4, station: 'main' },
          { id: 'it-48-pizza', name: 'Sultan Special Pizza (Medium)', price: 1450, qty: 1, station: 'main' },
        ],
        subTotal: 2989,
        ticket: {
          id: `KOT-48-R2-${ts48}`,
          tableId: tbl48Id,
          tableName: 'F-12',
          server: 'Sharjeel (Cashier)',
          timePlaced: ts48 + 40000,
          status: 'pending',
          roundNumber: 1,
          isAddOn: false,
          items: [
            { id: 'it-48-karahi', name: 'Lahori Chicken Karahi (Half)', price: 1299, qty: 1, station: 'main' },
            { id: 'it-48-roti', name: 'Plain Roti', price: 60, qty: 4, station: 'main' },
            { id: 'it-48-pizza', name: 'Sultan Special Pizza (Medium)', price: 1450, qty: 1, station: 'main' },
          ],
        },
        createdAt: ts48 + 40000,
      }),
    })).json();
    assert.strictEqual(r48_2.success, true, 'Round 2 Add-On KOT accepted');
    assert.strictEqual(r48_2.ticket?.isAddOn, true, 'Server forced isAddOn=true on subsequent table KOT');
    assert.strictEqual(r48_2.ticket?.items?.length, 2, 'Add-On KOT MUST contain ONLY the 2 newly added/incremented items (old Karahi stripped!)');
    const r48Roti = r48_2.ticket.items.find((i) => i.name === 'Plain Roti');
    const r48Pizza = r48_2.ticket.items.find((i) => i.name === 'Sultan Special Pizza (Medium)');
    const r48Karahi = r48_2.ticket.items.find((i) => i.name === 'Lahori Chicken Karahi (Half)');
    assert.strictEqual(r48Roti?.qty, 2, 'Add-On KOT MUST print ONLY the +2 newly added Roti (not 4!)');
    assert.strictEqual(r48Pizza?.qty, 1, 'Add-On KOT MUST print the 1 newly added Pizza');
    assert.strictEqual(r48Karahi, undefined, 'Already-sent Karahi MUST NEVER appear on the Add-On KOT');

    // =========================================================================
    // TEST 49 (v90): Live Print-Agent ACK broadcasts KOT_DELIVERY_UPDATE -> printed!
    // Guarantees Cashier popup receives real-time "PRINTED ✓" status immediately.
    // =========================================================================
    await fetch(`${baseUrl}/api/print/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kitchenPrinterMode: 'agent', kitchenPrinterName: 'POS-80' }),
    });
    // Drain any queued jobs from earlier tests so Test 49 leases its own exact KOT cleanly
    while (true) {
      const drain = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=KITCHEN-TEST&printer=POS-80&hello=1`)).json();
      if (!drain || !drain.jobId) break;
      await fetch(`${baseUrl}/api/print-agent/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ station: 'main', jobId: drain.jobId, ticketId: drain.ticketId, success: true, printerName: 'POS-80', pcName: 'KITCHEN-TEST' }),
      });
    }
    const ws49 = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws49.once('open', resolve);
      ws49.once('error', reject);
    });
    let gotPrintedWsEvent = null;
    ws49.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'KOT_DELIVERY_UPDATE' && msg.kotDelivery?.main?.status === 'printed') {
          gotPrintedWsEvent = msg;
        }
      } catch { }
    });
    const ts49 = Date.now();
    const r49 = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `kotreq_49_ack_${ts49}`,
        ownerKey: 't-49-ack',
        tableId: 't-49-ack',
        cartOrders: [{ id: 'it-49', name: 'Chicken Chowmein', price: 1199, qty: 1, station: 'main' }],
        subTotal: 1199,
        ticket: {
          id: `KOT-49-ACK-${ts49}`,
          tableId: 't-49-ack',
          tableName: 'G-03',
          server: 'Sharjeel (Cashier)',
          timePlaced: ts49,
          status: 'pending',
          items: [{ id: 'it-49', name: 'Chicken Chowmein', price: 1199, qty: 1, station: 'main' }],
        },
        createdAt: ts49,
      }),
    })).json();
    assert.strictEqual(r49.success, true, 'Test 49 KOT queued');
    const poll49 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=KITCHEN-TEST&printer=POS-80&hello=1`)).json();
    assert.ok(poll49 && poll49.jobId && poll49.ticketId === r49.ticket.id, `Kitchen agent received exact Test 49 KOT (got ${poll49?.ticketId}, expected ${r49.ticket.id})`);
    const ack49 = await (await fetch(`${baseUrl}/api/print-agent/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        station: 'main',
        jobId: poll49.jobId,
        ticketId: poll49.ticketId,
        success: true,
        printerName: 'POS-80',
        pcName: 'KITCHEN-TEST',
      }),
    })).json();
    assert.strictEqual(Boolean(ack49.ok || ack49.success), true, 'Print agent ACK accepted');
    await new Promise((r) => setTimeout(r, 150));
    try { ws49.close(); } catch { }
    assert.ok(gotPrintedWsEvent && gotPrintedWsEvent.ticketId === r49.ticket.id, 'WS broadcast MUST emit KOT_DELIVERY_UPDATE with status=printed immediately on print ACK');
    assert.strictEqual(gotPrintedWsEvent.kotDelivery.main.printer, 'POS-80', 'WS printed event carries exact printer name');

    // =========================================================================
    // TEST 50 (v90): Permanent POS Source-Code Contracts (Never Broken by Future Updates!)
    // 1) Send KOT button (sendToKitchen) MUST NEVER auto-print an Unpaid Bill.
    // 2) Printed KOT status MUST ONLY be visible to Cashiers (isCashierOnlyPrintStatus).
    // =========================================================================
    const posSrc50 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'POSTerminalScreen.tsx'), 'utf8');
    const sendStart50 = posSrc50.indexOf('const sendToKitchen = async () => {');
    const sendEnd50 = posSrc50.indexOf('const ensureKotSentBeforeBilling', sendStart50);
    assert.ok(sendStart50 > 0 && sendEnd50 > sendStart50, 'Located sendToKitchen function in POSTerminalScreen.tsx');
    const sendBody50 = posSrc50.slice(sendStart50, sendEnd50);
    assert.strictEqual(sendBody50.includes('printInvoiceReceipt('), false, 'sendToKitchen MUST NEVER auto-print an Unpaid Bill slip!');
    assert.ok(posSrc50.includes('isCashierOnlyPrintStatus'), 'POSTerminalScreen MUST enforce Cashier-only KOT printed status visibility');
    assert.ok(posSrc50.includes('isCashierOnlyPrintStatus && (') || posSrc50.includes('{isCashierOnlyPrintStatus && ('), 'KOT Printed confirmation pills MUST be gated by isCashierOnlyPrintStatus');

    // =========================================================================
    // TEST 51 (Firebase Invoice Sync Sort): Remote counter invoices synced via POST /api/sync
    // MUST ALWAYS sort newest-first so Cloud Firestore's 350-invoice slice NEVER drops recent bills!
    // =========================================================================
    const oldBatch51 = [];
    const baseOldTs51 = Date.now() - 10 * 24 * 60 * 60 * 1000;
    for (let k = 0; k < 365; k++) {
      oldBatch51.push({
        id: `INV-OLD-51-${k}`,
        orderType: 'dine-in',
        tableName: 'G-01',
        total: 500,
        subTotal: 500,
        timePlaced: baseOldTs51 + k * 1000,
        timeSettled: baseOldTs51 + k * 1000,
        items: [{ id: 'i1', name: 'Plain Roti', price: 500, qty: 1 }],
        payments: [{ type: 'cash', amount: 500 }],
      });
    }
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'SEED_OLD_51',
        packetId: 'pkt_51_old_batch',
        timestamp: Date.now(),
        state: { invoices: oldBatch51 },
      }),
    });
    const freshRooftopTs51 = Date.now() + 5000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ROOFTOP_CASHIER_51',
        packetId: 'pkt_51_rooftop_fresh',
        timestamp: freshRooftopTs51,
        state: {
          invoices: [{
            id: 'INV-ROOFTOP-51-NEWEST',
            orderType: 'dine-in',
            tableName: 'R-M-03',
            total: 12535,
            subTotal: 12535,
            timePlaced: freshRooftopTs51,
            timeSettled: freshRooftopTs51,
            items: [{ id: 'i2', name: 'Mutton Karahi', price: 12535, qty: 1 }],
            payments: [{ type: 'cash', amount: 12535 }],
          }],
        },
      }),
    });
    const sync51 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const idx51 = (sync51.invoices || []).findIndex((i) => i && i.id === 'INV-ROOFTOP-51-NEWEST');
    assert.strictEqual(idx51, 0, `Newest remote Rooftop invoice MUST be at index 0 (not appended after 350 old bills! got idx=${idx51})`);
    assert.ok((sync51.invoices || []).slice(0, 350).some((i) => i && i.id === 'INV-ROOFTOP-51-NEWEST'), 'Top 350 cloud slice MUST include newest synced Rooftop invoice');

    // =========================================================================
    // TEST 52 (Anti-Stale-Cloud-Overwrite & Anti-Archive-Echo Permanent Guard):
    // 1) restaurantStore.ts syncFromServer MUST NOT echo archived local invoices older than the
    //    350-invoice cloud window back to Firestore, and MUST sort merged invoices newest-first.
    // 2) syncService.ts Firestore client push MUST sort invoices newest-first before .slice(0, 350).
    // 3) server.js pollFirestoreCloud MUST reject stale non-server cloud overwrites BEFORE applyStateUpdate
    //    and auto-heal Firestore live_state.
    // =========================================================================
    const storeSrc52 = fs.readFileSync(path.join(__dirname, '..', 'src', 'store', 'restaurantStore.ts'), 'utf8');
    const syncSvcSrc52 = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'syncService.ts'), 'utf8');
    const serverSrc52 = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(storeSrc52.includes('genuinelyUnsynced') && storeSrc52.includes('isSlimWindow'), 'restaurantStore.ts MUST filter out old archived invoices before echoing to cloud');
    assert.ok(storeSrc52.includes('return [...localUnsynced, ...remoteList].sort((a, b) => getInvTs(b) - getInvTs(a));'), 'restaurantStore.ts MUST sort merged invoices newest-first');
    assert.ok(syncSvcSrc52.includes('cleanPayload.state.invoices = [...cleanPayload.state.invoices]') && syncSvcSrc52.includes('.slice(0, 350);'), 'syncService.ts MUST sort invoices newest-first before .slice(0, 350) cloud write');
    const pollFnIdx52 = serverSrc52.indexOf('async function pollFirestoreCloud()');
    const guardIdx52 = serverSrc52.indexOf('Rejected stale cloud overwrite from', pollFnIdx52);
    const applyIdx52 = serverSrc52.indexOf('applyStateUpdate(decodedState, senderId);', pollFnIdx52);
    assert.ok(pollFnIdx52 > 0 && guardIdx52 > pollFnIdx52 && applyIdx52 > guardIdx52, 'server.js pollFirestoreCloud MUST reject & auto-heal stale cloud overwrites BEFORE applyStateUpdate');

    // =========================================================================
    // TEST 53 (Anti-Order-Flip Broadcast Storm Guard):
    // Two clients sending identical tickets in reversed array order MUST produce the
    // EXACT same state fingerprint and trigger ZERO extra state broadcasts!
    // =========================================================================
    const tk53A = { id: 'KOT-53-A', tableId: 't-gf-1', tableName: 'G-01', status: 'cooking', timePlaced: Date.now() - 2000, items: [{ id: 'i1', name: 'Roti', price: 60, qty: 2, station: 'main', itemStatus: 'cooking' }] };
    const tk53B = { id: 'KOT-53-B', tableId: 't-gf-1', tableName: 'G-01 (Add-on #2)', status: 'cooking', roundNumber: 2, isAddOn: true, timePlaced: Date.now() - 1000, items: [{ id: 'i2', name: 'Water', price: 100, qty: 1, station: 'juice', itemStatus: 'cooking' }] };
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ senderId: 'ORDER_53_A', packetId: 'pkt_53_a', timestamp: Date.now(), state: { tickets: [tk53A, tk53B] } }),
    });
    await new Promise((r) => setTimeout(r, 150));
    const h53Before = await (await fetch(`${baseUrl}/api/server/health`)).json();
    const fp53Before = (await (await fetch(`${baseUrl}/health`)).json()).fingerprint;
    const stateB53Before = Number(h53Before.performance?.stateBroadcastsPerMin || 0);
    // Now second client sends the EXACT same 2 tickets in reversed array order [B, A]
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ senderId: 'ORDER_53_B', packetId: 'pkt_53_b', timestamp: Date.now(), state: { tickets: [tk53B, tk53A] } }),
    });
    await new Promise((r) => setTimeout(r, 150));
    const h53After = await (await fetch(`${baseUrl}/api/server/health`)).json();
    const fp53After = (await (await fetch(`${baseUrl}/health`)).json()).fingerprint;
    const stateB53After = Number(h53After.performance?.stateBroadcastsPerMin || 0);
    assert.strictEqual(fp53After, fp53Before, 'Reversed ticket array order MUST produce identical fingerprint (prevents 100/m broadcast storms!)');
    assert.strictEqual(stateB53After, stateB53Before, 'Reversed ticket array order MUST NOT emit a duplicate SERVER_BROADCAST');

    // =========================================================================
    // TEST 54 (v91 Cross-Day KOT ID Collision Guard):
    // Even if an old settled ticket "KOT-124" from 2 days ago exists in SETTLED-HISTORY,
    // a brand-new KOT sent with bare ID "KOT-124" MUST get a globally unique dated ID,
    // stay active on the table (NEVER swallowed by SETTLED-HISTORY!), and NEVER re-print old items on Add-on!
    // =========================================================================
    const twoDaysAgo54 = Date.now() - 48 * 3600 * 1000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'SEED_OLD_KOT124',
        packetId: 'pkt_54_old_kot124',
        timestamp: Date.now(),
        state: {
          tickets: [{
            id: 'KOT-124',
            tableId: 'SETTLED-HISTORY',
            settledTableId: 't-old-table-54',
            tableName: 'P-01',
            status: 'served',
            isSettled: true,
            timePlaced: twoDaysAgo54,
            settledAt: twoDaysAgo54 + 3600000,
            items: [{ id: 'old1', name: 'Old Dish', price: 999, qty: 1, station: 'main', itemStatus: 'served' }],
          }],
        },
      }),
    });
    const tbl54 = 't-p01-collision-54';
    const now54 = Date.now();
    const r54 = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `kotreq_54_live_${now54}`,
        ownerKey: tbl54,
        tableId: tbl54,
        cartOrders: [{ id: 'i54-1', name: 'Mutton Shanwari (Full)', price: 4299, qty: 1, station: 'main' }],
        subTotal: 4299,
        ticket: {
          id: 'KOT-124', // Deliberate legacy bare ID collision!
          tableId: tbl54,
          tableName: 'P-01',
          server: 'Ahsan',
          timePlaced: now54,
          status: 'pending',
          roundNumber: 1,
          items: [{ id: 'i54-1', name: 'Mutton Shanwari (Full)', price: 4299, qty: 1, station: 'main' }],
        },
        createdAt: now54,
      }),
    })).json();
    assert.strictEqual(r54.success, true, 'New KOT-124 accepted despite historical KOT-124');
    assert.notStrictEqual(r54.ticket?.id, 'KOT-124', 'Colliding legacy KOT-124 MUST be re-minted to unique dated ID');
    assert.ok(/^KOT-\d{8}-/.test(String(r54.ticket?.id || '')), `Re-minted ticket ID MUST include YYYYMMDD date (got ${r54.ticket?.id})`);
    assert.strictEqual(Boolean(r54.ticket?.isSettled), false, 'Re-minted live ticket MUST stay unsettled & active on P-01');
    const sync54 = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.ok((sync54.tickets || []).some((t) => t && t.id === r54.ticket.id && !t.isSettled && t.tableId === tbl54), 'Live re-minted ticket stays active on table (NOT swallowed into SETTLED-HISTORY)');

    // =========================================================================
    // TEST 55 (v91 Shift Midnight Continuity + Auto New-Day 0-Sale Reset on Shift Close):
    // 1) While a shift opened BEFORE midnight is still OPEN, allocating invoice/order seq
    //    stays anchored to openShift.openedAt (NEVER resets mid-shift at 12:00 AM!).
    // 2) Settling a bill stamps invoice.shiftId AND globally unique dated INV-YYYYMMDD-SEQ ID.
    // 3) Closing that shift (even past midnight) automatically advances operationalDayStartAt = closedAt + 1
    //    and resets invoiceSequenceState to lastSeq=0 so the new day starts strictly at Rs. 0 & #1!
    // =========================================================================
    // Close any earlier test-fixture open shifts so Test 55 simulates a clean real-world single active shift
    const pre55State = await (await fetch(`${baseUrl}/api/sync`)).json();
    const priorOpen55 = (pre55State.shifts || []).filter((s) => s && s.status === 'open');
    if (priorOpen55.length > 0) {
      const maxPrevTs55 = priorOpen55.reduce((m, s) => Math.max(m, Number(s.updatedAt || 0), Number(s.openedAt || 0)), Date.now());
      const cleanupTs55 = maxPrevTs55 + 5000;
      await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderId: 'SHIFT_55_PRECLEAN',
          packetId: 'pkt_55_preclean',
          timestamp: cleanupTs55,
          state: {
            shifts: priorOpen55.map((s) => ({
              ...s,
              status: 'closed',
              closedBy: 'TestCleanup',
              closedAt: cleanupTs55,
              updatedAt: cleanupTs55,
            })),
            activeShiftId: null,
          },
        }),
      });
    }
    const preMidnightOpened55 = Date.now() - 8 * 3600 * 1000;
    const shift55Id = `SH-20261205-55`;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'SHIFT_55_OPENER',
        packetId: 'pkt_55_open_shift',
        timestamp: Date.now(),
        state: {
          shifts: [{
            id: shift55Id,
            status: 'open',
            shiftType: 'Evening',
            registerId: 'Counter-01',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedBy: 'Sharjeel (Cashier)',
            openedAt: preMidnightOpened55,
            openingFloat: 20000,
            updatedAt: Date.now(),
          }],
          activeShiftId: shift55Id,
        },
      }),
    });
    const settle55Ts = Date.now();
    const settle55 = await (await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: tbl54,
        invoice: {
          id: `INV-20261206-99`,
          invoiceSeq: 99,
          dailyInvoiceNumber: 'INV-99',
          orderType: 'dine-in',
          tableId: tbl54,
          tableName: 'P-01',
          server: 'Ahsan',
          cashier: 'Sharjeel (Cashier)',
          total: 4299,
          subTotal: 4299,
          discount: 0,
          tax: 0,
          items: [{ id: 'i54-1', name: 'Mutton Shanwari (Full)', price: 4299, qty: 1 }],
          payments: [{ type: 'cash', amount: 4299 }],
          timePlaced: now54,
          timeSettled: settle55Ts,
        },
      }),
    })).json();
    assert.strictEqual(settle55.success, true, 'Post-midnight settle-bill succeeds inside open shift');
    const savedInv55 = (settle55.state?.invoices || []).find((i) => i && i.id === settle55.invoiceId);
    assert.strictEqual(savedInv55?.shiftId, shift55Id, 'Settled invoice MUST be tagged with active open shiftId');
    assert.strictEqual(Number(settle55.state?.invoiceSequenceState?.dayStartAt), preMidnightOpened55, 'Open shift keeps invoiceSequenceState anchored to openedAt across midnight!');

    // Now close shift55 -> server MUST automatically advance operationalDayStartAt = closedAt + 1 and reset sequence to 0!
    const close55Ts = Date.now() + 2000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'SHIFT_55_CLOSER',
        packetId: 'pkt_55_close_shift',
        timestamp: close55Ts,
        state: {
          shifts: [{
            id: shift55Id,
            status: 'closed',
            shiftType: 'Evening',
            registerId: 'Counter-01',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedBy: 'Sharjeel (Cashier)',
            openedAt: preMidnightOpened55,
            closedBy: 'Sharjeel (Cashier)',
            closedAt: close55Ts,
            openingFloat: 20000,
            actualCountedCash: 24299,
            updatedAt: close55Ts,
          }],
          activeShiftId: null,
        },
      }),
    });
    const sync55AfterClose = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(sync55AfterClose.activeShiftId, null, 'activeShiftId becomes null after shift close');
    assert.ok(Number(sync55AfterClose.operationalDayStartAt || 0) >= close55Ts + 1, 'Closing shift MUST advance operationalDayStartAt past closedAt so new day starts at Rs. 0!');
    assert.strictEqual(Number(sync55AfterClose.invoiceSequenceState?.lastSeq || 0), 0, 'Closing shift MUST reset invoiceSequenceState.lastSeq to 0 for new day!');

    // =========================================================================
    // TEST 56 (v91 Strict Role & Cashier Isolation — Administration Mubashir NEVER in Cashier!):
    // Verify source contracts in shiftReportHelpers, roleStore, POSTerminalScreen, and ShiftManagementScreen.
    // =========================================================================
    const helperSrc56 = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'shiftReportHelpers.ts'), 'utf8');
    const roleStoreSrc56 = fs.readFileSync(path.join(__dirname, '..', 'src', 'store', 'roleStore.ts'), 'utf8');
    const shiftScrSrc56 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'ShiftManagementScreen.tsx'), 'utf8');
    const posScrSrc56 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'POSTerminalScreen.tsx'), 'utf8');
    assert.ok(helperSrc56.includes('export function isDedicatedCashierStaff(') && helperSrc56.includes('export function filterCashierStaffList('), 'shiftReportHelpers exports strict cashier isolation helpers');
    assert.ok(helperSrc56.includes("mRole.includes('admin')") && helperSrc56.includes('export function getEffectiveBusinessDayStart('), 'isDedicatedCashierStaff excludes admin/Administration and exports midnight-safe business day helper');
    assert.ok(roleStoreSrc56.includes("if (resolvedRole.baseRole === 'custom')"), 'roleStore custom roles start from explicit false defaults (never Cashier defaults)');
    assert.ok(posScrSrc56.includes('if (!isDedicatedCashierRole || role === \'admin\' || isOrderTakerRole) return;'), 'POS secondary drawer prompt strictly gated to dedicated Cashiers (never Mubashir/Administration)');
    assert.ok(posScrSrc56.includes('eligibleCashierStaff.map((st)'), 'POS Start Shift modal strictly lists eligibleCashierStaff');
    assert.ok(shiftScrSrc56.includes('{eligibleCashierStaff.map((st) =>') && shiftScrSrc56.includes('startNewDayReset(nextDayAnchor)'), 'ShiftManagementScreen strictly lists eligibleCashierStaff and auto-resets new day to Rs. 0 on shift close');

    // =========================================================================
    // TEST 57 (v91 Globally Unique IDs + Cloud Quota Safety):
    // Verify unique dated KOT/Invoice/Shift/Staff IDs + Firestore write cap & health telemetry.
    // =========================================================================
    const restStoreSrc57 = fs.readFileSync(path.join(__dirname, '..', 'src', 'store', 'restaurantStore.ts'), 'utf8');
    const shiftStoreSrc57 = fs.readFileSync(path.join(__dirname, '..', 'src', 'store', 'shiftStore.ts'), 'utf8');
    assert.ok(restStoreSrc57.includes('KOT-${kotYmd}-${uSeq}-R${roundNumber}-${mkUid4()}') && restStoreSrc57.includes('let uniqueId = `INV-${ymd}-${seq}`;'), 'restaurantStore mints globally unique dated KOT & Invoice IDs');
    assert.ok(shiftStoreSrc57.includes('while (existingShiftIds.has(id))'), 'shiftStore guarantees collision-free Shift IDs');
    const h57 = await (await fetch(`${baseUrl}/api/server/health`)).json();
    assert.ok(h57.cloudSync && Number(h57.cloudSync.dailyLimit) === 360, 'Health API exposes Firestore daily write safety cap (360/day)');

    // =========================================================================
    // TEST 58 (v92 Master Cancellation Password Server Sync & Anti-Stale-Wipe Guard):
    // Master sets dedicated Cancellation Password -> stale/older client sends systemSettings
    // with newer updatedAt but missing/older cancellationPasswordUpdatedAt -> server MUST preserve!
    // =========================================================================
    const cancelPwdSetTs58 = Date.now() + 50000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'MASTER_ADMIN_58',
        packetId: 'pkt_58_set_cancel_pwd',
        timestamp: cancelPwdSetTs58,
        state: {
          systemSettings: {
            cancellationPasswordEnabled: true,
            cancellationPassword: 'Cancel#786',
            cancellationPasswordUpdatedAt: cancelPwdSetTs58,
            requirePinForVoid: true,
            updatedAt: cancelPwdSetTs58,
          },
        },
      }),
    });
    const sync58AfterSet = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(sync58AfterSet.systemSettings?.cancellationPasswordEnabled, true, 'Server stores cancellationPasswordEnabled=true');
    assert.strictEqual(sync58AfterSet.systemSettings?.cancellationPassword, 'Cancel#786', 'Server stores Master Cancellation Password');

    // Now an older/non-Master client pushes unrelated setting change with newer updatedAt & missing/older cancel timestamp
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'LEGACY_CLIENT_58',
        packetId: 'pkt_58_stale_wipe_attempt',
        timestamp: cancelPwdSetTs58 + 5000,
        state: {
          systemSettings: {
            taxEnabled: false,
            cancellationPasswordEnabled: false,
            cancellationPassword: '',
            cancellationPasswordUpdatedAt: 0,
            updatedAt: cancelPwdSetTs58 + 5000,
          },
        },
      }),
    });
    const sync58AfterStale = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual(sync58AfterStale.systemSettings?.cancellationPasswordEnabled, true, 'Stale client MUST NOT disable Master Cancellation Password');
    assert.strictEqual(sync58AfterStale.systemSettings?.cancellationPassword, 'Cancel#786', 'Stale client MUST NOT wipe Master Cancellation Password');

    // =========================================================================
    // TEST 59 (v92 Complete Cancellation Password Coverage Across POS, Invoices, Returns & Tables):
    // Verify dedicated cancellationGuard validation & wiring in all cancellation touchpoints.
    // =========================================================================
    const guardSrc59 = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'cancellationGuard.ts'), 'utf8');
    const modalSrc59 = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'CancellationPasswordModal.tsx'), 'utf8');
    const settingsSrc59 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'admin', 'settings.tsx'), 'utf8');
    const invScrSrc59 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'InvoicesScreen.tsx'), 'utf8');
    const retScrSrc59 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'SalesReturnsScreen.tsx'), 'utf8');
    const tblScrSrc59 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'TablesBlueprintScreen.tsx'), 'utf8');
    const flrScrSrc59 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'floor-manager', 'index.tsx'), 'utf8');
    assert.ok(guardSrc59.includes('validateNewCancellationPassword') && guardSrc59.includes('verifyCancellationPassword') && guardSrc59.includes("Master Admin's login PIN"), 'cancellationGuard strictly forbids using Master Admin login PIN');
    assert.ok(modalSrc59.includes('export function useCancellationGate(') && modalSrc59.includes('CancellationPasswordModal'), 'Reusable CancellationPasswordModal and hook exist');
    assert.ok(settingsSrc59.includes('handleSaveCancellationPassword') && settingsSrc59.includes('isMasterAdmin') && settingsSrc59.includes('Cancellation Security Password (Items & Invoices)'), 'Master Settings exposes Master-only Cancellation Password management');
    assert.ok(posScrSrc56.includes('getKotSentQtyForItem') && posScrSrc56.includes('hasAnySentKotOrPrintedBill') && posScrSrc56.includes('if (isCancellingSentKotItem)') && posScrSrc56.includes('Authorize KOT Item Cancellation') && posScrSrc56.includes('Authorize KOT Item Removal') && posScrSrc56.includes('Authorize Clear Sent Order') && posScrSrc56.includes('Authorize KOT Cancellation') && posScrSrc56.includes('Authorize Takeaway Cancellation') && posScrSrc56.includes('Authorize Table Release / Cancel'), 'POSTerminalScreen allows free pre-KOT draft +/- edits and strictly gates ALL post-KOT item, order, takeaway & table cancellations');
    assert.ok(invScrSrc59.includes('verifyCancellationPassword(voidPinInput') && invScrSrc59.includes('Authorize Invoice Item Cancellation / Reduction'), 'InvoicesScreen gates both Invoice Voids and Invoice Item Reduction edits');
    assert.ok(retScrSrc59.includes('Authorize Sales Return / Refund'), 'SalesReturnsScreen gates Sales Returns / Refunds');
    const dashSrc59 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'admin', 'dashboard.tsx'), 'utf8');
    assert.ok(dashSrc59.includes("if (filterScope === 'active') {") && dashSrc59.includes("return activeShift ? doesInvoiceBelongToShift(inv, activeShift) : false;"), 'Admin Dashboard Active Shift scope returns Rs. 0 (never lifetime total) when no shift is open');
    assert.ok(tblScrSrc59.includes('Authorize Clear & Release Table') && flrScrSrc59.includes('Authorize Clear Billed Table'), 'Table Blueprint & Floor Manager gate unbilled table release');

    // =========================================================================
    // TEST 60 (v95 Peak-Hour Lean Broadcast & Bounded Payload Guard):
    // Under peak rush with 300+ historical invoices & 60+ settled tickets,
    // /api/pos/send-kot MUST emit a lean broadcast (NO invoices array, capped <=30 settled tickets)
    // and /api/pos/settle-bill MUST cap broadcast invoices <=260 while GET /api/sync keeps ALL 300+ intact!
    // =========================================================================
    const bulkInv60 = [];
    const baseInvTs60 = Date.now() - 48 * 3600 * 1000;
    for (let k = 1; k <= 300; k++) {
      bulkInv60.push({
        id: `INV-BULK60-${k}`,
        invoiceSeq: k,
        dailyInvoiceNumber: `INV-${k}`,
        orderType: 'dine-in',
        tableName: `G-${(k % 10) + 1}`,
        total: 1500,
        subTotal: 1500,
        discount: 0,
        tax: 0,
        items: [{ id: 'dish-karahi', name: 'Chicken Karahi', price: 1500, qty: 1 }],
        payments: [{ type: 'cash', amount: 1500 }],
        status: 'settled',
        timePlaced: baseInvTs60 + k * 1000,
        timeSettled: baseInvTs60 + k * 1000,
      });
    }
    const bulkSettledTk60 = [];
    for (let k = 1; k <= 60; k++) {
      bulkSettledTk60.push({
        id: `KOT-OLD60-${k}`,
        tableId: 'SETTLED-HISTORY',
        tableName: `G-${(k % 10) + 1}`,
        status: 'served',
        isSettled: true,
        timePlaced: baseInvTs60 + k * 1000,
        settledAt: baseInvTs60 + k * 1000 + 500,
        items: [{ id: 'dish-karahi', name: 'Chicken Karahi', price: 1500, qty: 1, station: 'main', itemStatus: 'served' }],
      });
    }
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'BULK_SEED_60',
        packetId: 'pkt_60_bulk_seed',
        timestamp: Date.now(),
        state: { invoices: bulkInv60, tickets: bulkSettledTk60 },
      }),
    });
    await new Promise((r) => setTimeout(r, 150));

    // Attach temporary WS listener to inspect exact SERVER_BROADCAST bytes on send-kot & settle-bill
    const broadcasts60 = [];
    const onMsg60 = (raw) => {
      try {
        const m = JSON.parse(raw.toString());
        if (m && m.type === 'SERVER_BROADCAST') broadcasts60.push(m);
      } catch (_) {}
    };
    wsKds.on('message', onMsg60);

    const now60 = Date.now();
    await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `kotreq_60_peak_${now60}`,
        ownerKey: 't-ground-1',
        tableId: 't-ground-1',
        cartOrders: [{ id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' }],
        subTotal: 1800,
        ticket: {
          id: `KOT-20261206-60-R1-pk60`,
          tableId: 't-ground-1',
          tableName: 'G-01',
          server: 'Qasim',
          timePlaced: now60,
          status: 'pending',
          roundNumber: 1,
          items: [{ id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1, station: 'main' }],
        },
      }),
    });
    await new Promise((r) => setTimeout(r, 200));
    const kotBc60 = broadcasts60.find((b) => b.senderId === 'POS_SEND_KOT');
    assert.ok(kotBc60, 'POS_SEND_KOT emitted coalesced SERVER_BROADCAST');
    assert.strictEqual(kotBc60.state?.invoices, undefined, 'Peak-hour KOT broadcast MUST omit 1.5MB historical invoices array!');
    const kotBcSettledCount = (kotBc60.state?.tickets || []).filter((t) => t && t.isSettled).length;
    assert.ok(kotBcSettledCount <= 30, `Peak-hour KOT broadcast MUST cap settled ticket history <= 30 (got ${kotBcSettledCount})`);

    const settle60Res = await (await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: 't-ground-1',
        invoice: {
          id: `INV-20261206-60-pk`,
          invoiceSeq: 60,
          dailyInvoiceNumber: 'INV-60',
          orderType: 'dine-in',
          tableId: 't-ground-1',
          tableName: 'G-01',
          total: 1800,
          subTotal: 1800,
          discount: 0,
          tax: 0,
          items: [{ id: 'dish-karahi', name: 'Chicken Karahi', price: 1800, qty: 1 }],
          payments: [{ type: 'cash', amount: 1800 }],
          timePlaced: now60,
          timeSettled: Date.now(),
        },
      }),
    })).json();
    wsKds.off('message', onMsg60);
    assert.ok(settle60Res.success, 'Peak-hour settle-bill succeeds');
    assert.ok((settle60Res.state?.invoices || []).length <= 260, `Lean settle-bill response MUST cap invoices <= 260 (got ${(settle60Res.state?.invoices || []).length})`);
    assert.ok((settle60Res.state?.invoices || []).some((i) => i && i.id === 'INV-20261206-60-pk'), 'Lean settle-bill response MUST include the newly settled invoice');
    const fullSync60 = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.ok((fullSync60.invoices || []).length >= 300, `Full GET /api/sync MUST preserve ALL 300+ invoices intact (got ${(fullSync60.invoices || []).length})`);

    // =========================================================================
    // TEST 61 (v96 Automatic Rush-Hour Adaptive Live Cloud Sync):
    // When >= 12 tables are simultaneously occupied, server automatically enters
    // rushMode (deferring heavy Cloud sync to prioritize LAN POS & KOT Printers)
    // and exits rushMode cleanly as soon as tables release / rush calms down!
    // =========================================================================
    const rushTables61 = [];
    const now61 = Date.now();
    for (let i = 1; i <= 14; i++) {
      rushTables61.push({
        id: `t-rush61-${i}`,
        name: `RUSH-${i}`,
        floor: 'Ground Floor',
        zone: 'Ground Floor',
        seats: 4,
        status: 'occupied',
        occupiedSince: now61,
        billTotal: 2500,
      });
    }
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'RUSH_SIM_61',
        packetId: 'pkt_61_rush_on',
        timestamp: now61,
        state: { tables: rushTables61 },
      }),
    });
    const h61Rush = await (await fetch(`${baseUrl}/api/server/health`)).json();
    assert.strictEqual(h61Rush.cloudSync?.rushMode, true, 'Server automatically activates Rush Mode at >= 12 occupied tables');
    assert.strictEqual(Number(h61Rush.cloudSync?.maxDeferSec), 600, 'Rush Mode enforces 10-minute (600s) cloud sync safety ceiling');
    assert.ok(
      (h61Rush.cloudSync?.rushReasons || []).some((r) => String(r).includes('occupied tables')),
      `Health API reports occupied-table rush reason (got ${JSON.stringify(h61Rush.cloudSync?.rushReasons)})`
    );

    // Clear those simulated rush tables -> occupiedCount drops below 12!
    for (const rt of rushTables61) {
      await fetch(`${baseUrl}/api/pos/settle-bill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tableId: rt.id, settleBeforeMs: Date.now() + 1000 }),
      });
    }
    const h61Calm = await (await fetch(`${baseUrl}/api/server/health`)).json();
    assert.ok(
      !(h61Calm.cloudSync?.rushReasons || []).some((r) => String(r).includes('occupied tables')),
      'Occupied-table rush trigger clears cleanly once tables are settled'
    );

    // =========================================================================
    // TEST 62 (v97 Independent Per-Cashier Opening & Closing Sync):
    // Sharjeel & Tanveer open independent counters inside the same active shift.
    // Tanveer closes ONLY his own counter -> server MUST keep shift OPEN, keep
    // Sharjeel's counter OPEN, preserve Tanveer's closed count & variance even
    // against stale packets from Ground PC!
    // =========================================================================
    const sh62Id = 'SH-20261206-62';
    const t62Open = Date.now() + 10000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'GROUND_SHARJEEL_62',
        packetId: 'pkt_62_open_sharjeel',
        timestamp: t62Open,
        state: {
          shifts: [{
            id: sh62Id,
            shiftType: 'Evening',
            registerId: 'Counter #1',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: t62Open,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 20000,
            status: 'open',
            updatedAt: t62Open,
            cashierDrawers: [{
              cashierId: 'st-emp-f16',
              cashierName: 'Sharjeel',
              username: 'sharjeel',
              assignedFloors: ['Ground Floor'],
              openingFloat: 20000,
              openedAt: t62Open,
              updatedAt: t62Open,
              status: 'open',
            }],
          }],
          activeShiftId: sh62Id,
        },
      }),
    });

    // Tanveer opens his independent Rooftop counter
    const t62TanveerOpen = t62Open + 2000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ROOFTOP_TANVEER_62',
        packetId: 'pkt_62_open_tanveer',
        timestamp: t62TanveerOpen,
        state: {
          shifts: [{
            id: sh62Id,
            shiftType: 'Evening',
            registerId: 'Counter #1',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: t62Open,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 20000,
            status: 'open',
            updatedAt: t62TanveerOpen,
            cashierDrawers: [{
              cashierId: 'st-emp-tanveer',
              cashierName: 'Tanveer',
              username: 'tanveer',
              assignedFloors: ['Rooftop'],
              openingFloat: 5000,
              openedAt: t62TanveerOpen,
              updatedAt: t62TanveerOpen,
              status: 'open',
            }],
          }],
        },
      }),
    });

    // Tanveer independently closes ONLY his Rooftop counter (counted cash Rs. 79,830)
    const t62TanveerClose = t62TanveerOpen + 5000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ROOFTOP_TANVEER_62',
        packetId: 'pkt_62_close_tanveer',
        timestamp: t62TanveerClose,
        state: {
          shifts: [{
            id: sh62Id,
            shiftType: 'Evening',
            registerId: 'Counter #1',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: t62Open,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 20000,
            status: 'open',
            updatedAt: t62TanveerClose,
            cashierDrawers: [{
              cashierId: 'st-emp-tanveer',
              cashierName: 'Tanveer',
              username: 'tanveer',
              assignedFloors: ['Rooftop'],
              openingFloat: 5000,
              openedAt: t62TanveerOpen,
              updatedAt: t62TanveerClose,
              status: 'closed',
              closedAt: t62TanveerClose,
              closedBy: 'Tanveer (Cashier)',
              actualCountedCash: 79830,
              expectedCashInDrawer: 79830,
              cashVariance: 0,
              varianceType: 'balanced',
            }],
          }],
        },
      }),
    });

    // Stale Ground PC pushes old open state for Tanveer -> server MUST preserve Tanveer's closed counter!
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'GROUND_SHARJEEL_62',
        packetId: 'pkt_62_stale_ground',
        timestamp: t62TanveerClose + 1000,
        state: {
          shifts: [{
            id: sh62Id,
            shiftType: 'Evening',
            registerId: 'Counter #1',
            cashierId: 'st-emp-f16',
            cashierName: 'Sharjeel',
            openedAt: t62Open,
            openedBy: 'Sharjeel (Cashier)',
            openingFloat: 20000,
            status: 'open',
            updatedAt: t62TanveerClose + 1000,
            cashierDrawers: [
              {
                cashierId: 'st-emp-f16',
                cashierName: 'Sharjeel',
                username: 'sharjeel',
                assignedFloors: ['Ground Floor'],
                openingFloat: 20000,
                openedAt: t62Open,
                updatedAt: t62TanveerClose + 1000,
                status: 'open',
              },
              {
                cashierId: 'st-emp-tanveer',
                cashierName: 'Tanveer',
                username: 'tanveer',
                assignedFloors: ['Rooftop'],
                openingFloat: 5000,
                openedAt: t62TanveerOpen,
                updatedAt: t62TanveerOpen, // Stale older timestamp!
                status: 'open',
              },
            ],
          }],
        },
      }),
    });

    const sync62 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const sh62 = (sync62.shifts || []).find((s) => s && s.id === sh62Id);
    assert.ok(sh62, 'Multi-cashier shift SH-20261206-62 exists on server');
    assert.strictEqual(sh62.status, 'open', 'Business shift MUST stay OPEN when only 1 of 2 cashiers closed their counter');
    assert.strictEqual(sync62.activeShiftId, sh62Id, 'activeShiftId MUST remain active while Sharjeel is still open');
    const drSharjeel = (sh62.cashierDrawers || []).find((d) => d.cashierId === 'st-emp-f16');
    const drTanveer = (sh62.cashierDrawers || []).find((d) => d.cashierId === 'st-emp-tanveer');
    assert.strictEqual(drSharjeel?.status, 'open', 'Sharjeel counter MUST remain OPEN');
    assert.strictEqual(drTanveer?.status, 'closed', 'Tanveer counter MUST stay CLOSED (protected against stale packet)');
    assert.strictEqual(drTanveer?.actualCountedCash, 79830, 'Tanveer counted cash Rs. 79,830 preserved');

    // =========================================================================
    // TEST 63 (v97 Per-Cashier Store, Report & Master Shifts UI Contracts):
    // =========================================================================
    const shStore63 = fs.readFileSync(path.join(__dirname, '..', 'src', 'store', 'shiftStore.ts'), 'utf8');
    const shHelp63 = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'shiftReportHelpers.ts'), 'utf8');
    const shUi63 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'ShiftManagementScreen.tsx'), 'utf8');
    assert.ok(shStore63.includes('closeCashierDrawerBlind') && shStore63.includes('reopenCashierDrawer'), 'shiftStore supports independent per-cashier close & reopen');
    assert.ok(shHelp63.includes('getCashierDrawerInShift') && shHelp63.includes('openDrawersCount') && shHelp63.includes('totalCountedCash'), 'shiftReportHelpers computes per-cashier status, counted cash, variance & totals');
    assert.ok(shUi63.includes('Close My Cash Counter (Blind Handover)') && shUi63.includes('+ Open Cashier Counter') && shUi63.includes('Cashier-Wise Accounts ('), 'ShiftManagementScreen provides independent cashier close, Master counter open/close/reopen & history cashier-wise accounts');

    // =========================================================================
    // TEST 64 (v98 Reference Heads CRUD Sync, Deletion Tombstone, Reference Bill & Admin Mark Paid):
    // =========================================================================
    const t64Base = Date.now() + 5000;
    const r64_1 = await (await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_REF_64',
        packetId: 'pkt_64_add_heads',
        timestamp: t64Base,
        state: {
          referenceHeads: [
            { id: 'refh_malik_64', name: 'Malik Sahib', roleOrRelation: 'Owner', isActive: true, createdAt: t64Base, updatedAt: t64Base },
            { id: 'refh_temp_64', name: 'Temp Guest', roleOrRelation: 'VIP', isActive: true, createdAt: t64Base, updatedAt: t64Base },
          ],
        },
      }),
    })).text();
    // Delete refh_temp_64 with tombstone
    const r64_2 = await (await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_REF_64',
        packetId: 'pkt_64_del_head',
        timestamp: t64Base + 1000,
        state: {
          referenceHeads: [
            { id: 'refh_malik_64', name: 'Malik Sahib', roleOrRelation: 'Owner', isActive: true, createdAt: t64Base, updatedAt: t64Base },
          ],
          deletedRecordIds: ['refh_temp_64'],
        },
      }),
    })).text();
    // Stale peer attempts to resurrect refh_temp_64
    const r64_3 = await (await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_PEER_64',
        packetId: 'pkt_64_stale_head',
        timestamp: t64Base + 1500,
        state: {
          referenceHeads: [
            { id: 'refh_malik_64', name: 'Malik Sahib', roleOrRelation: 'Owner', isActive: true, createdAt: t64Base, updatedAt: t64Base },
            { id: 'refh_temp_64', name: 'Temp Guest', roleOrRelation: 'VIP', isActive: true, createdAt: t64Base, updatedAt: t64Base },
          ],
        },
      }),
    })).text();
    const sync64Heads = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.ok((sync64Heads.referenceHeads || []).some((h) => h && h.id === 'refh_malik_64' && h.name === 'Malik Sahib'), `Active Reference Head Malik Sahib persisted (got: ${JSON.stringify(sync64Heads.referenceHeads)} r1=${r64_1} r2=${r64_2} r3=${r64_3})`);
    assert.ok(!(sync64Heads.referenceHeads || []).some((h) => h && h.id === 'refh_temp_64'), 'Deleted Reference Head refh_temp_64 MUST NOT be resurrected by stale peer');

    // Settle a Reference bill with Round Off (+1 on 4299 -> 4300)
    const refInv64Id = 'INV-20261206-6401';
    const settle64Res = await (await fetch(`${baseUrl}/api/pos/settle-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoice: {
          id: refInv64Id,
          invoiceSeq: 6401,
          dailyInvoiceNumber: 'INV-6401',
          orderType: 'dine-in',
          tableName: 'GF-03',
          server: 'Bilal',
          cashier: 'Sharjeel (Cashier)',
          subTotal: 4299,
          discount: 0,
          tax: 0,
          roundOff: 1,
          total: 4300,
          items: [{ id: 'i64-1', name: 'Mutton Karahi', price: 4299, qty: 1 }],
          payments: [{ type: 'reference', amount: 4300 }],
          status: 'settled',
          referenceHeadId: 'refh_malik_64',
          referenceHeadName: 'Malik Sahib',
          referencePaymentStatus: 'pending',
          referenceNote: 'Owner Family Dinner',
          timePlaced: Date.now(),
          timeSettled: Date.now(),
          updatedAt: t64Base + 2000,
        },
      }),
    })).json();
    assert.strictEqual(settle64Res.success, true, 'Reference invoice settled via /api/pos/settle-bill');
    const savedRefInv = (settle64Res.state?.invoices || []).find((i) => i && i.id === refInv64Id);
    assert.strictEqual(savedRefInv?.referenceHeadId, 'refh_malik_64', 'Reference head ID persisted on invoice');
    assert.strictEqual(savedRefInv?.referencePaymentStatus, 'pending', 'Reference invoice starts PENDING until Admin marks paid');
    assert.strictEqual(savedRefInv?.roundOff, 1, 'Round Off value (+1) persisted on invoice');

    // Admin marks Reference invoice PAID; stale cashier snapshot with pending MUST NOT revert it
    const t64Paid = t64Base + 5000;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_MARK_PAID_64',
        packetId: 'pkt_64_mark_paid',
        timestamp: t64Paid,
        state: {
          invoices: [{
            ...savedRefInv,
            referencePaymentStatus: 'paid',
            referencePaidAt: t64Paid,
            referencePaidBy: 'Master Admin',
            referencePaidMethod: 'online',
            referencePaidNote: 'Settled via bank transfer',
            updatedAt: t64Paid,
          }],
        },
      }),
    });
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'STALE_CASHIER_64',
        packetId: 'pkt_64_stale_pending',
        timestamp: t64Paid + 1000,
        state: {
          invoices: [{
            ...savedRefInv,
            referencePaymentStatus: 'pending',
            updatedAt: t64Base + 2000, // Stale older timestamp!
          }],
        },
      }),
    });
    const sync64Paid = await (await fetch(`${baseUrl}/api/sync`)).json();
    const finalRefInv = (sync64Paid.invoices || []).find((i) => i && i.id === refInv64Id);
    assert.strictEqual(finalRefInv?.referencePaymentStatus, 'paid', 'Reference invoice MUST remain PAID against stale pending snapshot');
    assert.strictEqual(finalRefInv?.referencePaidMethod, 'online', 'Reference paid method preserved');

    // =========================================================================
    // TEST 65 (v98 Reference Accounting Isolation, POS Round Off, Centered Cart Bar & Receipt Contracts):
    // =========================================================================
    const shHelp65 = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'shiftReportHelpers.ts'), 'utf8');
    const shScreen65 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'ShiftManagementScreen.tsx'), 'utf8');
    const adminDash65 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'admin', 'dashboard.tsx'), 'utf8');
    const mgrDash65 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'manager', 'dashboard.tsx'), 'utf8');
    const reports65 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'admin', 'reports.tsx'), 'utf8');
    const pos65 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'POSTerminalScreen.tsx'), 'utf8');
    const invScreen65 = fs.readFileSync(path.join(__dirname, '..', 'src', 'screens', 'InvoicesScreen.tsx'), 'utf8');
    const invComp65 = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'Invoice.tsx'), 'utf8');
    const prHelper65 = fs.readFileSync(path.join(__dirname, '..', 'printerHelper.js'), 'utf8');

    assert.ok(shHelp65.includes("p.type === 'reference'") && shHelp65.includes('referenceSales'), 'shiftReportHelpers isolates referenceSales from cashier expectedCash while including in totalSales/netRevenue');
    assert.ok(shScreen65.includes("p.type === 'reference'") && shScreen65.includes('referenceSales'), 'ShiftManagementScreen isolates referenceSales from expectedCash');
    assert.ok(adminDash65.includes("p.type === 'reference'") && mgrDash65.includes("p.type === 'reference'") && reports65.includes("p.type === 'reference'"), 'Dashboards & Reports isolate Reference payments from Cash totals');
    assert.ok(pos65.includes('applyRoundOffMode') && pos65.includes('roundOffBtn') && pos65.includes('mobileFloatingBarWrap') && pos65.includes('isStaffKhataCheckout'), 'POSTerminalScreen has Round Off button, centered bottom cart bar, and Direct Staff Khata checkout');
    assert.ok(
      invScreen65.includes('Staff Khata — Bills & Payments Ledger') &&
      invScreen65.includes('handleSaveKhataPayment') &&
      invScreen65.includes('staff_khata') &&
      !invScreen65.includes('Reference Heads & Owner Accounts Ledger'),
      'InvoicesScreen replaces legacy Reference UI with Staff Khata filter & payment ledger'
    );
    assert.ok(invComp65.includes('Round Off:') && invComp65.includes('REFERENCE ACCOUNT:') && prHelper65.includes('Round Off:') && prHelper65.includes('REFERENCE :'), 'Web & ESC/POS receipt printers render Round Off and Reference Account status');

    // =========================================================================
    // TEST 66 (v99 Dashboard Active Register Shift Banner Cashier-Wise Live Breakdown):
    // =========================================================================
    assert.ok(adminDash65.includes('computeCashierWiseShiftReport') && adminDash65.includes('shiftCashiersGrid') && adminDash65.includes('shiftCashierMiniCard'), 'Admin Dashboard Active Register Shift banner renders live cashier-wise cards');
    assert.ok(mgrDash65.includes('computeCashierWiseShiftReport') && mgrDash65.includes('shiftCashiersGrid') && mgrDash65.includes('shiftCashierMiniCard'), 'Manager Dashboard Active Register Shift banner renders live cashier-wise cards');

    // =========================================================================
    // TEST 67 (v100 Play Area + 2 Massage Chairs, Separate/Dine-In Pending & Paid Bills, Full-Screen & Admin Shell):
    // =========================================================================
    const pre67Sync = await (await fetch(`${baseUrl}/api/sync`)).json();
    const pre67InvCount = (pre67Sync.invoices || []).length;
    const pre67TkCount = (pre67Sync.tickets || []).length;
    const t67 = Date.now() + 10000;

    // 0. Default Playland catalog must contain ONLY Kids Play Area + Massage Chair 1 + Massage Chair 2 (Rs.300 / Rs.500)
    const initPl67 = await (await fetch(`${baseUrl}/api/playland/state`)).json();
    assert.strictEqual(initPl67.success, true, 'Initial GET /api/playland/state succeeds');
    const initIds67 = (initPl67.playlandRides || []).map((r) => r.id);
    assert.ok(initIds67.includes('PL-PLAY-AREA') && initIds67.includes('PL-CHAIR-1') && initIds67.includes('PL-CHAIR-2'), 'Default catalog has Kids Play Area + Massage Chair 1 + Massage Chair 2');
    assert.strictEqual(initIds67.length, 3, 'Default Playland catalog has NO extra dummy rides (exactly 3 services)');
    const chair1Init = (initPl67.playlandRides || []).find((r) => r.id === 'PL-CHAIR-1');
    assert.strictEqual(chair1Init?.variants?.[0]?.price, 300, '60 Mins slot defaults to Rs. 300');
    assert.strictEqual(chair1Init?.variants?.[1]?.price, 500, '120 Mins slot defaults to Rs. 500');

    // 1. Issue Separate Pending Bill, Dine-In Table Tagged Pending Bill, Refundable Bill & Reference Bill
    const plPost1 = await (await fetch(`${baseUrl}/api/playland/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playlandRides: [
          { id: 'PLR-20261206-DEL', name: 'Temp Ride', category: 'service', price: 200, variants: [{ id: 'v1', name: '30 Mins', price: 200 }], icon: 'sparkles-outline', isActive: true, updatedAt: t67 },
        ],
        playlandTickets: [
          { id: 'PL-20261206-T67', ticketCode: 'SLT-PL-670001', childName: 'Zain', parentPhone: '03001234567', items: [{ cartItemId: 'PL-PLAY-AREA_pa-60', rideId: 'PL-PLAY-AREA', name: 'Kids Play Area', variantId: 'pa-60', variantName: '60 Mins (1 Hour)', durationMinutes: 60, price: 300, qty: 1, category: 'playarea' }], subTotal: 300, roundOff: 0, totalAmount: 300, billingMode: 'separate', billStatus: 'paid', paymentMethod: 'cash', issuedAt: t67, updatedAt: t67, issuedBy: 'Playland Counter', status: 'active', redeemedRidesCount: 0 },
          { id: 'PL-20261206-T67-PEND', ticketCode: 'SLT-PL-670003', childName: 'Bilal', parentPhone: '03001112233', items: [{ cartItemId: 'PL-CHAIR-1_mc1-60', rideId: 'PL-CHAIR-1', name: 'Massage Chair 1', variantId: 'mc1-60', variantName: '60 Mins (1 Hour)', durationMinutes: 60, price: 300, qty: 1, category: 'massage' }], subTotal: 300, roundOff: 0, totalAmount: 300, billingMode: 'dine_in', linkedTableId: 'T-GF04', linkedTableName: 'GF-04', linkedFloor: 'Ground Floor', billStatus: 'pending', issuedAt: t67, updatedAt: t67, issuedBy: 'Playland Counter', status: 'active', redeemedRidesCount: 0 },
          { id: 'PL-20261206-T67-REF', ticketCode: 'SLT-PL-670002', childName: 'Ayan', parentPhone: '03007654321', items: [{ cartItemId: 'PL-CHAIR-2_mc2-120', rideId: 'PL-CHAIR-2', name: 'Massage Chair 2', variantId: 'mc2-120', variantName: '120 Mins (2 Hours)', durationMinutes: 120, price: 500, qty: 1, category: 'massage' }], subTotal: 500, roundOff: -10, totalAmount: 490, billingMode: 'separate', billStatus: 'paid', paymentMethod: 'reference', referenceHeadId: 'refh_malik_pl', referenceHeadName: 'Malik Sahib', referencePaymentStatus: 'pending', referenceNote: 'Owner Guest', issuedAt: t67, updatedAt: t67, issuedBy: 'Playland Counter', status: 'active', redeemedRidesCount: 0 },
        ],
        playlandCustomers: [
          { id: 'cust-67', childName: 'Zain', parentPhone: '03001234567', totalVisits: 1, lastVisited: t67 },
        ],
      }),
    })).json();
    assert.strictEqual(plPost1.success, true, 'Isolated /api/playland/state POST accepted');

    // 2. Delete Temp Ride with tombstone, Refund T67, Collect Pending Dine-In Bill -> Paid, and Mark Ref Paid; stale peer tries to undo all
    await fetch(`${baseUrl}/api/playland/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deletedPlaylandRideIds: ['PLR-20261206-DEL'],
        playlandTickets: [
          { id: 'PL-20261206-T67', ticketCode: 'SLT-PL-670001', childName: 'Zain', items: [], totalAmount: 300, billStatus: 'refunded', paymentMethod: 'cash', issuedAt: t67, updatedAt: t67 + 2000, issuedBy: 'Playland Counter', status: 'refunded' },
          { id: 'PL-20261206-T67-PEND', ticketCode: 'SLT-PL-670003', childName: 'Bilal', items: [], subTotal: 300, totalAmount: 300, billingMode: 'dine_in', linkedTableName: 'GF-04', billStatus: 'paid', paymentMethod: 'cash', paidAt: t67 + 2500, paidBy: 'Counter', issuedAt: t67, updatedAt: t67 + 2500, issuedBy: 'Playland Counter', status: 'used' },
          { id: 'PL-20261206-T67-REF', ticketCode: 'SLT-PL-670002', childName: 'Ayan', items: [], subTotal: 500, roundOff: -10, totalAmount: 490, billingMode: 'separate', billStatus: 'paid', paymentMethod: 'reference', referenceHeadId: 'refh_malik_pl', referenceHeadName: 'Malik Sahib', referencePaymentStatus: 'paid', referencePaidAt: t67 + 3000, referencePaidBy: 'Master Admin', referencePaidMethod: 'online', issuedAt: t67, updatedAt: t67 + 3000, issuedBy: 'Playland Counter', status: 'active' },
        ],
      }),
    });
    await fetch(`${baseUrl}/api/playland/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playlandRides: [
          { id: 'PLR-20261206-DEL', name: 'Temp Ride', category: 'service', price: 200, variants: [{ id: 'v1', name: '30 Mins', price: 200 }], icon: 'sparkles-outline', isActive: true, updatedAt: t67 },
        ],
        playlandTickets: [
          { id: 'PL-20261206-T67', ticketCode: 'SLT-PL-670001', childName: 'Zain', items: [], totalAmount: 300, billStatus: 'paid', paymentMethod: 'cash', issuedAt: t67, updatedAt: t67, issuedBy: 'Playland Counter', status: 'active' },
          { id: 'PL-20261206-T67-PEND', ticketCode: 'SLT-PL-670003', childName: 'Bilal', items: [], subTotal: 300, totalAmount: 300, billingMode: 'dine_in', linkedTableName: 'GF-04', billStatus: 'pending', issuedAt: t67, updatedAt: t67, issuedBy: 'Playland Counter', status: 'active' },
          { id: 'PL-20261206-T67-REF', ticketCode: 'SLT-PL-670002', childName: 'Ayan', items: [], subTotal: 500, roundOff: -10, totalAmount: 490, billingMode: 'separate', billStatus: 'paid', paymentMethod: 'reference', referenceHeadId: 'refh_malik_pl', referenceHeadName: 'Malik Sahib', referencePaymentStatus: 'pending', issuedAt: t67, updatedAt: t67, issuedBy: 'Playland Counter', status: 'active' },
        ],
      }),
    });

    const plState67 = await (await fetch(`${baseUrl}/api/playland/state`)).json();
    assert.strictEqual(plState67.success, true, 'GET /api/playland/state succeeds');
    assert.ok(!(plState67.playlandRides || []).some((r) => r && r.id === 'PLR-20261206-DEL'), 'Deleted Playland service MUST NOT be resurrected');
    const tk67 = (plState67.playlandTickets || []).find((t) => t && t.id === 'PL-20261206-T67');
    assert.strictEqual(tk67?.status, 'refunded', 'Playland refunded ticket status protected against stale active packet');
    const tk67Pend = (plState67.playlandTickets || []).find((t) => t && t.id === 'PL-20261206-T67-PEND');
    assert.strictEqual(tk67Pend?.billingMode, 'dine_in', 'Dine-In table tag preserved');
    assert.strictEqual(tk67Pend?.linkedTableName, 'GF-04', 'Dine-In linked table name preserved');
    assert.strictEqual(tk67Pend?.billStatus, 'paid', 'Collected Playland bill MUST remain PAID against stale pending snapshot');
    const tk67Ref = (plState67.playlandTickets || []).find((t) => t && t.id === 'PL-20261206-T67-REF');
    assert.strictEqual(tk67Ref?.roundOff, -10, 'Playland ticket roundOff (-10) persisted');
    assert.strictEqual(tk67Ref?.referenceHeadName, 'Malik Sahib', 'Playland ticket reference head persisted');
    assert.strictEqual(tk67Ref?.referencePaymentStatus, 'paid', 'Playland Reference ticket MUST remain PAID against stale pending snapshot');

    // 3. Verify zero interference with restaurant invoices & KOT tickets
    const post67Sync = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.strictEqual((post67Sync.invoices || []).length, pre67InvCount, 'Playland sync MUST NOT alter restaurant invoices');
    assert.strictEqual((post67Sync.tickets || []).length, pre67TkCount, 'Playland sync MUST NOT alter restaurant KOT tickets');

    // 4. Verify Play Area + 2 Massage Chairs, Pending/Paid Ledger, Round Off, Reference Heads & Full-Screen/Admin Contracts
    const plStore67 = fs.readFileSync(path.join(__dirname, '..', 'src', 'store', 'playlandStore.ts'), 'utf8');
    const plAdmin67 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'admin', 'playland.tsx'), 'utf8');
    const plCounterView67 = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'PlaylandCounterView.tsx'), 'utf8');
    const plBills67 = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'PlaylandBillsPanel.tsx'), 'utf8');
    const plCounter67 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'playland', 'index.tsx'), 'utf8');
    assert.ok(plStore67.includes('PL-PLAY-AREA') && plStore67.includes('PL-CHAIR-1') && plStore67.includes('PL-CHAIR-2') && plStore67.includes('collectPendingTicketPayment') && plStore67.includes('updateTicketBillingLink') && plStore67.includes('LEGACY_DUMMY_RIDE_IDS'), 'playlandStore defines 1 Play Area + 2 Massage Chairs, Pending/Paid collection, Table Tag & legacy dummy purge');
    assert.ok(plAdmin67.includes('Play Area &amp; Massage Hub') && plAdmin67.includes('PlaylandCounterView') && plAdmin67.includes('PlaylandBillsPanel') && plAdmin67.includes('embeddedInAdmin={true}') && plAdmin67.includes('PENDING BILLS (UNPAID)') && plAdmin67.includes('jewelCard'), 'Admin Playland Hub embeds Counter + Pending/Paid Bills inside Admin Left Sidebar');
    assert.ok(plCounterView67.includes('Play Area &amp; Massage Counter') && plCounterView67.includes('Separate Bill') && plCounterView67.includes('Dine-In Table Tag') && plCounterView67.includes('Pending Bill') && plCounterView67.includes('applyRoundOffMode') && plCounterView67.includes('Select Reference Head') && plCounterView67.includes('syncFromServer'), 'PlaylandCounterView supports Separate/Dine-In Table Tag, Pending/Paid checkout, Round Off, Reference Heads & Full-Screen tabs');
    assert.ok(plBills67.includes('Collect &amp; Mark Paid') && plBills67.includes('Mark Ref Paid') && plBills67.includes('printPlaylandTicketSlip') && plBills67.includes('STATUS: PENDING BILL (UNPAID)'), 'PlaylandBillsPanel handles Pending->Paid collection, Reference Mark Paid, Table Tag switching & thermal receipts');
    assert.ok(plCounter67.includes('PlaylandCounterView') && plCounter67.includes('embeddedInAdmin={false}'), 'Standalone /playland route renders unified Full-Screen PlaylandCounterView');

    // =========================================================================
    // TEST 68 (v101 KOT Bulletproofing Pack: Distinct <30s Add-On Preservation, Legacy APK settledTicketIds Re-Mint & Auto-Print, Safety-Net Original-ID Dedup, KDS Agent Single-Source Guard, Offline MOVE_TABLE Redirect & Agent v3.1 Telemetry):
    // =========================================================================
    const t68 = Date.now() + 20000;

    // 68A: Two devices send DIFFERENT items for the SAME table & SAME roundNumber=2 within 5 seconds -> BOTH must survive (no silent drop!), while identical duplicate within 30s IS deduped!
    const tbl68 = 'T-68-RACE';
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'T68_SETUP',
        packetId: 'pkt_68_setup',
        timestamp: t68,
        state: {
          tables: [
            { id: tbl68, name: 'G-68', floor: 'Ground Floor', zone: 'Ground Floor', seats: 4, status: 'occupied', occupiedSince: t68 - 60000 },
            { id: 'T-68-SRC', name: 'R-68-OLD', floor: 'Rooftop', zone: 'Rooftop', seats: 4, status: 'available' },
            { id: 'T-68-DST', name: 'R-68-NEW', floor: 'Rooftop', zone: 'Rooftop', seats: 6, status: 'occupied', occupiedSince: t68 - 30000, billTotal: 600, orders: [{ id: 'dst1', name: 'Corn Soup', qty: 1, price: 600, completed: false }] },
          ],
          tableMoveLogs: [
            { id: 'mv-68-1', fromTableId: 'T-68-SRC', fromTableName: 'R-68-OLD', toTableId: 'T-68-DST', toTableName: 'R-68-NEW', timestamp: t68 - 10000, ticketIds: [] },
          ],
          settledTicketIds: ['KOT-889'],
          tickets: [
            { id: 'KOT-888', tableId: 'SETTLED-HISTORY', settledTableId: 'T-OLD', tableName: 'P-99', status: 'served', isSettled: true, timePlaced: t68 - 2 * 86400000, settledAt: t68 - 2 * 86400000 + 3600000, items: [{ id: 'old1', name: 'Old Dish', qty: 1, price: 500, station: 'main' }] },
          ],
        },
      }),
    });

    // Send Round 1 initial order on G-68
    const r68_1 = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68_r1_${t68}`,
        ownerKey: tbl68,
        tableId: tbl68,
        createdAt: t68,
        ticket: { id: `KOT-20261206-68R1-${t68}`, tableId: tbl68, tableName: 'G-68', roundNumber: 1, status: 'pending', timePlaced: t68, items: [{ id: 'i68-1', name: 'Mutton Karahi', qty: 1, price: 3200, station: 'main' }] },
      }),
    })).json();
    assert.strictEqual(r68_1.success, true, 'T68 Round 1 sent');

    // Device A sends Round 2 (2x Caramel Shake)
    const r68_2a = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68_r2a_${t68}`,
        ownerKey: tbl68,
        tableId: tbl68,
        createdAt: t68 + 2000,
        ticket: { id: `KOT-20261206-68R2A-${t68}`, tableId: tbl68, tableName: 'G-68 (Add-on #2)', roundNumber: 2, isAddOn: true, kotType: 'ADD', status: 'pending', timePlaced: t68 + 2000, items: [{ id: 'i68-2', name: 'Caramel Shake', qty: 2, price: 450, station: 'juice' }] },
      }),
    })).json();
    assert.strictEqual(r68_2a.success, true, 'T68 Round 2A sent');

    // Device B (stale screen!) ALSO sends Round 2 ONLY 4 seconds later with DIFFERENT item (1x Finger Fish) -> MUST NOT BE DROPPED!
    const r68_2b = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68_r2b_${t68}`,
        ownerKey: tbl68,
        tableId: tbl68,
        createdAt: t68 + 6000,
        ticket: { id: `KOT-20261206-68R2B-${t68}`, tableId: tbl68, tableName: 'G-68 (Add-on #2)', roundNumber: 2, isAddOn: true, kotType: 'ADD', status: 'pending', timePlaced: t68 + 6000, items: [{ id: 'i68-3', name: 'Finger Fish', qty: 1, price: 1450, station: 'main' }] },
      }),
    })).json();
    assert.strictEqual(r68_2b.success, true, 'T68 Round 2B distinct item accepted');
    assert.strictEqual(r68_2b.ticket?.roundNumber, 3, 'Distinct concurrent Add-on auto-bumped to Round 3 instead of being silently dropped');

    // Device C retries IDENTICAL (1x Finger Fish) on Round 3 within 30s (different reqId) -> MUST dedup cleanly!
    const r68_2b_dup = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68_r2b_dup_${t68}`,
        ownerKey: tbl68,
        tableId: tbl68,
        createdAt: t68 + 8000,
        ticket: { id: `KOT-20261206-68R2B-DUP-${t68}`, tableId: tbl68, tableName: 'G-68 (Add-on #3)', roundNumber: 3, isAddOn: true, kotType: 'ADD', status: 'pending', timePlaced: t68 + 8000, items: [{ id: 'i68-3', name: 'Finger Fish', qty: 1, price: 1450, station: 'main' }] },
      }),
    })).json();
    assert.strictEqual(r68_2b_dup.ticket?.id, r68_2b.ticket?.id, 'Identical duplicate Finger Fish within 30s cleanly deduped to existing Round 3 ticket');

    // 68B + 68C: Legacy APK sends bare KOT-888 (colliding with 2-day-old settled history) via /api/sync
    const nowFresh68 = Date.now();
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'OLD_APK_68',
        packetId: 'pkt_68_old_apk_1',
        timestamp: nowFresh68,
        state: {
          tickets: [
            { id: 'KOT-888', tableId: tbl68, tableName: 'G-68', roundNumber: 4, status: 'pending', timePlaced: nowFresh68, items: [{ id: 'i68-888', name: 'Beef Seekh Kabab', qty: 1, price: 1300, station: 'main' }] },
          ],
        },
      }),
    });
    const sync68AfterApk = await (await fetch(`${baseUrl}/api/sync`)).json();
    const reminted888 = (sync68AfterApk.tickets || []).filter((t) => t && !t.isSettled && t.originalClientTicketId === 'KOT-888');
    assert.strictEqual(reminted888.length, 1, 'Legacy APK KOT-888 re-minted into unique dated live ticket (not swallowed by 2-day-old settled history)');
    assert.ok(/^KOT-\d{8}-/.test(reminted888[0].id), 'Re-minted APK ticket has date-scoped unique ID');
    assert.ok(reminted888[0].kotDelivery?.main?.status, 'Re-minted APK ticket was auto-queued for Kitchen thermal printing');

    // 68C: Stale client re-broadcasts original ID KOT-888 via /api/sync 35s later -> MUST NOT create a 2nd ticket!
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'OLD_APK_68_RETRY',
        packetId: 'pkt_68_old_apk_2',
        timestamp: nowFresh68 + 35000,
        state: {
          tickets: [
            { id: 'KOT-888', tableId: tbl68, tableName: 'G-68', roundNumber: 4, status: 'pending', timePlaced: nowFresh68, items: [{ id: 'i68-888', name: 'Beef Seekh Kabab', qty: 1, price: 1300, station: 'main' }] },
          ],
        },
      }),
    });
    const sync68AfterRetry = await (await fetch(`${baseUrl}/api/sync`)).json();
    const reminted888After = (sync68AfterRetry.tickets || []).filter((t) => t && !t.isSettled && t.originalClientTicketId === 'KOT-888');
    assert.strictEqual(reminted888After.length, 1, 'Re-broadcasting originalClientTicketId KOT-888 via /api/sync MUST NOT duplicate ticket');

    // Also verify server.js has legacy APK settledTicketIds fresh-order guard + originalClientTicketId dedup
    const srvSrc68 = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(srvSrc68.includes('KOT LEGACY-APK GUARD') && srvSrc68.includes('existingOriginalIdSet.has(tId)') && srvSrc68.includes('buildTicketItemsFingerprint'), 'server.js enforces legacy APK settledTicketIds guard, originalClientTicketId dedup & item-aware <30s dedup');

    // 68D: KDS browser autoPrint=true in 'agent' mode MUST skip already-known server ticket (Server Hub is single source of truth!)
    const kdsAuto68 = await (await fetch(`${baseUrl}/api/print/kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: r68_2b.ticket, station: 'main', autoPrint: true, forceReprint: false }),
    })).json();
    assert.strictEqual(kdsAuto68.skipped, true, 'KDS browser autoPrint skipped in agent mode to eliminate dual-print races');

    // 68E: Offline waiter sends Add-on for vacant moved table T-68-SRC -> auto-redirected to active destination T-68-DST!
    const r68Move = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68_move_${t68}`,
        ownerKey: 'T-68-SRC',
        tableId: 'T-68-SRC',
        createdAt: t68,
        ticket: { id: `KOT-20261206-68MV-${t68}`, tableId: 'T-68-SRC', tableName: 'R-68-OLD', isAddOn: true, roundNumber: 2, status: 'pending', timePlaced: t68, items: [{ id: 'i68-mv', name: 'Garlic Naan', qty: 2, price: 140, station: 'main' }] },
      }),
    })).json();
    assert.strictEqual(r68Move.success, true, 'Moved-table offline Add-on accepted');
    assert.strictEqual(r68Move.ticket?.tableId, 'T-68-DST', 'Offline Add-on for vacant moved table auto-redirected to active destination table');

    // 68F: Print Agent v3.1 heartbeat telemetry + client outbox/online ID contracts
    await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=TEST-KITCHEN&printer=POS-80&engine=RAW%2BGDI&agentVer=3.1&hello=1`);
    const h68 = await (await fetch(`${baseUrl}/api/server/health`)).json();
    assert.strictEqual(h68.printers?.kitchen?.agentVersion, '3.1', 'Server Health reports Print Agent v3.1 version heartbeat');
    const waiterSrc68 = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'waiter', 'order', '[tableId].tsx'), 'utf8');
    const cloudSrc68 = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'cloudMenuBridge.ts'), 'utf8');
    const agentSrc68 = fs.readFileSync(path.join(__dirname, '..', 'JuiceBar-Printer-Agent', 'SultanPrintAgent.ps1'), 'utf8');
    assert.ok(waiterSrc68.includes('sultan_waiter_kot_outbox_v1') && waiterSrc68.includes('{ skipSync: true }') && waiterSrc68.includes('KOT-${kotYmd}-W'), 'Waiter screen uses durable outbox, skipSync on updateTable & date-scoped KOT IDs');
    assert.ok(cloudSrc68.includes('-ONL-'), 'Online digital menu orders use date-scoped KOT IDs');
    assert.ok(agentSrc68.includes('jobDedupKey') && agentSrc68.includes('PaperOut') && agentSrc68.includes('agentVer=3.1'), 'Print Agent v3.1 includes jobId dedup, paper-out pre-check, ACK retry & version heartbeat');

    // 68G (Edge Case #5): Combo (rawTicket + rawMinusTicket) where rawTicket ALREADY exists -> MUST NOT duplicate rawTicket!
    const pre68GTkCount = ((await (await fetch(`${baseUrl}/api/sync`)).json()).tickets || []).length;
    const r68Combo = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68_combo_${t68}`,
        ownerKey: tbl68,
        tableId: tbl68,
        createdAt: t68 + 6000,
        ticket: { id: r68_2b.ticket.id, tableId: tbl68, tableName: 'G-68 (Add-on #3)', roundNumber: 3, status: 'pending', timePlaced: r68_2b.ticket.timePlaced, items: [{ id: 'i68-3', name: 'Finger Fish', qty: 1, price: 1450, station: 'main' }] },
        minusTicket: { id: `CANCEL-68-${t68}`, tableId: tbl68, tableName: 'G-68', kotType: 'MINUS', isMinusKot: true, items: [{ id: 'nonexist', name: 'NoOp Item', qty: 1, price: 100, station: 'main' }] },
      }),
    })).json();
    assert.strictEqual(r68Combo.success, true, 'Combo rawTicket + rawMinusTicket handled safely');
    const post68GTkCount = ((await (await fetch(`${baseUrl}/api/sync`)).json()).tickets || []).length;
    assert.strictEqual(post68GTkCount, pre68GTkCount, 'Combo rawTicket + rawMinusTicket MUST NOT duplicate already-processed rawTicket');

    // 68H (Edge Case #4d): Second PC polling same station=main while TEST-KITCHEN is live (<25s) -> standby=true, jobId=null!
    const standby68 = await (await fetch(`${baseUrl}/api/print-agent/poll?station=main&pc=ROGUE-PC-2&printer=POS-80&agentVer=3.1&hello=1`, {
      headers: { 'X-Forwarded-For': '192.168.1.222' },
    })).json();
    assert.ok(standby68.ok === true, 'Second PC poll returns safe JSON');
    assert.ok(srvSrc68.includes('PRINT-AGENT GUARD') && srvSrc68.includes('standby: true'), 'server.js enforces Single-Active-Agent-Per-Station standby lock');

    // 68I (Edge Case #8): Server online order (/api/public/orders) generates clean date-scoped KOT-YYYYMMDD-ONL-... ID!
    assert.ok(!srvSrc68.includes("`KOT - ${") && srvSrc68.includes('KOT-${onlYmd1}-ONL-') && srvSrc68.includes('KOT-${onlYmd2}-ONL-'), 'Server online orders generate clean date-scoped unique KOT-YYYYMMDD-ONL IDs');

    // 68J (Edge Case #9 via /api/sync): Old APK sends offline Add-on for vacant moved table T-68-SRC via /api/sync -> redirected to T-68-DST!
    const syncMoveTkId = `KOT-20261206-68SYNCMV-${t68}`;
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'OLD_APK_MOVE_68',
        packetId: 'pkt_68_sync_move',
        timestamp: t68 + 5000,
        state: {
          tickets: [
            { id: syncMoveTkId, tableId: 'T-68-SRC', tableName: 'R-68-OLD (Add-on #2)', isAddOn: true, roundNumber: 2, status: 'pending', timePlaced: t68 - 5000, items: [{ id: 'i68-smv', name: 'Mint Margarita', qty: 1, price: 320, station: 'juice' }] },
          ],
        },
      }),
    });
    const syncAfterMove68 = await (await fetch(`${baseUrl}/api/sync`)).json();
    const redirectedSyncTk = (syncAfterMove68.tickets || []).find((t) => t && t.id === syncMoveTkId);
    assert.strictEqual(redirectedSyncTk?.tableId, 'T-68-DST', 'Offline /api/sync Add-on for vacant moved table auto-redirected to active destination table');

    // 68K (Edge Case #10a): Stale Cashier Partial Add-On Overlap stripped cleanly, while legitimate repeat add-on prints!
    const tbl68Overlap = 'T-68-OVLP';
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'T68K_SETUP',
        packetId: 'pkt_68k_setup',
        timestamp: t68 + 10000,
        state: {
          tables: [
            { id: tbl68Overlap, name: 'F-68', floor: 'Family Floor', zone: 'Family Floor', seats: 4, status: 'occupied', occupiedSince: t68 },
          ],
        },
      }),
    });
    // Waiter A sends 2x Plain Roti
    await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68k_1_${t68}`,
        ownerKey: tbl68Overlap,
        tableId: tbl68Overlap,
        createdAt: t68 + 11000,
        cartOrders: [{ id: 'roti', name: 'Plain Roti', qty: 2, price: 60, station: 'main' }],
        ticket: { id: `KOT-20261206-68K1-${t68}`, tableId: tbl68Overlap, tableName: 'F-68', roundNumber: 1, status: 'pending', timePlaced: t68 + 11000, items: [{ id: 'roti', name: 'Plain Roti', qty: 2, price: 60, station: 'main' }] },
      }),
    });
    // Stale Cashier B (didn't see Waiter A's 2x Roti) sends partial overlap: raw=[2x Roti, 1x Zeera Raita], cartOrders=[2x Roti, 1x Zeera Raita] -> MUST strip 2x Roti and keep ONLY 1x Zeera Raita!
    const r68kPartial = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68k_2_${t68}`,
        ownerKey: tbl68Overlap,
        tableId: tbl68Overlap,
        createdAt: t68 + 15000,
        cartOrders: [
          { id: 'roti', name: 'Plain Roti', qty: 2, price: 60, station: 'main' },
          { id: 'raita', name: 'Zeera Raita', qty: 1, price: 180, station: 'main' },
        ],
        ticket: {
          id: `KOT-20261206-68K2-${t68}`,
          tableId: tbl68Overlap,
          tableName: 'F-68 (Add-on #2)',
          isAddOn: true,
          roundNumber: 2,
          status: 'pending',
          timePlaced: t68 + 15000,
          items: [
            { id: 'roti', name: 'Plain Roti', qty: 2, price: 60, station: 'main' },
            { id: 'raita', name: 'Zeera Raita', qty: 1, price: 180, station: 'main' },
          ],
        },
      }),
    })).json();
    assert.strictEqual(r68kPartial.ticket?.items?.length, 1, 'Stale partial overlap strips already-printed 2x Plain Roti');
    assert.strictEqual(r68kPartial.ticket?.items?.[0]?.name, 'Zeera Raita', 'Stale partial overlap keeps ONLY newly added 1x Zeera Raita');

    // Legitimate repeat add-on: Guest orders 2 MORE Plain Roti (cartOrders now has 4x Plain Roti, prior had 2x) -> MUST print all 2 new Roti!
    const r68kLegit = await (await fetch(`${baseUrl}/api/pos/send-kot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `req_68k_3_${t68}`,
        ownerKey: tbl68Overlap,
        tableId: tbl68Overlap,
        createdAt: t68 + 20000,
        cartOrders: [
          { id: 'roti', name: 'Plain Roti', qty: 4, price: 60, station: 'main' },
          { id: 'raita', name: 'Zeera Raita', qty: 1, price: 180, station: 'main' },
        ],
        ticket: {
          id: `KOT-20261206-68K3-${t68}`,
          tableId: tbl68Overlap,
          tableName: 'F-68 (Add-on #3)',
          isAddOn: true,
          roundNumber: 3,
          status: 'pending',
          timePlaced: t68 + 20000,
          items: [{ id: 'roti', name: 'Plain Roti', qty: 2, price: 60, station: 'main' }],
        },
      }),
    })).json();
    assert.strictEqual(r68kLegit.ticket?.items?.length, 1, 'Legitimate repeat add-on (2 more Roti) preserved');
    assert.strictEqual(r68kLegit.ticket?.items?.[0]?.qty, 2, 'Legitimate repeat add-on prints exact qty 2');

    // =========================================================================
    // TEST 69 (v105): Per-Cashier Currency Note Denominations Sync & Preservation
    // =========================================================================
    const t69 = Date.now();
    const sh69Id = `SH-TEST69-${t69}`;
    const tanveerDenoms = { d5000: 4, d1000: 3, d500: 2, d100: 5, d50: 2, d20: 0, d10: 0, coins: 0 }; // 24,600
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'POS_CASHIER_TANVEER_69',
        packetId: `pkt_69_1_${t69}`,
        timestamp: t69,
        state: {
          shifts: [{
            id: sh69Id,
            shiftName: 'Morning Shift',
            cashierId: 'st-tanveer',
            cashierName: 'Tanveer',
            startTime: t69 - 3600000,
            openingFloat: 20000,
            status: 'open',
            updatedAt: t69,
            cashierDrawers: [
              {
                cashierId: 'st-tanveer',
                cashierName: 'Tanveer',
                username: 'tanveer',
                assignedFloors: ['Ground Floor'],
                openingFloat: 20000,
                openedAt: t69 - 3600000,
                status: 'closed',
                closedAt: t69,
                updatedAt: t69,
                actualCountedCash: 24600,
                denominations: tanveerDenoms,
              },
              {
                cashierId: 'st-sharjeel',
                cashierName: 'Sharjeel',
                username: 'sharjeel',
                assignedFloors: ['Rooftop'],
                openingFloat: 5000,
                openedAt: t69 - 3600000,
                status: 'open',
                updatedAt: t69,
              },
            ],
          }],
        },
      }),
    });
    // Another peer sends newer timestamp for same closed drawer WITHOUT denominations -> MUST NOT erase Tanveer's submitted notes!
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_PEER_69',
        packetId: `pkt_69_2_${t69}`,
        timestamp: t69 + 500,
        state: {
          shifts: [{
            id: sh69Id,
            shiftName: 'Morning Shift',
            cashierId: 'st-tanveer',
            cashierName: 'Tanveer',
            startTime: t69 - 3600000,
            openingFloat: 20000,
            status: 'open',
            updatedAt: t69 + 500,
            cashierDrawers: [
              {
                cashierId: 'st-tanveer',
                cashierName: 'Tanveer',
                username: 'tanveer',
                assignedFloors: ['Ground Floor'],
                openingFloat: 20000,
                openedAt: t69 - 3600000,
                status: 'closed',
                closedAt: t69 + 500,
                updatedAt: t69 + 500,
                actualCountedCash: 24600,
              },
            ],
          }],
        },
      }),
    });
    const sync69After = await (await fetch(`${baseUrl}/api/sync`)).json();
    const sh69After = (sync69After.shifts || []).find((s) => s && s.id === sh69Id);
    const dr69Tanveer = (sh69After?.cashierDrawers || []).find((d) => d && d.cashierId === 'st-tanveer');
    const dr69Sharjeel = (sh69After?.cashierDrawers || []).find((d) => d && d.cashierId === 'st-sharjeel');
    assert.strictEqual(dr69Tanveer?.actualCountedCash, 24600, 'Tanveer closed drawer cash count persisted');
    assert.deepStrictEqual(dr69Tanveer?.denominations, tanveerDenoms, 'Tanveer closed drawer PKR currency notes MUST survive sync merge');
    assert.strictEqual(dr69Sharjeel?.status, 'open', 'Other cashier drawer remains open & unaffected');

    // =========================================================================
    // TEST 70 (v107): Staff Khata, Journal Entries & Custom COA Sync Persistence
    // =========================================================================
    const t70 = Date.now();
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderId: 'ADMIN_ACCOUNTS_70',
        packetId: `pkt_70_${t70}`,
        timestamp: t70,
        state: {
          staffLedgerEntries: [
            { id: 'sled-70-1', staffId: 'st-emp-f22', staffName: 'Qasim', entryType: 'advance', amount: 5000, paymentMethod: 'cash', entryDate: '2026-12-07', entryTime: '14:10', month: '2026-12', createdAt: t70 },
          ],
          journalEntries: [
            { id: 'jrn-70-1', voucherNo: 'JV-2026-7001', entryDate: '2026-12-07', at: t70, entryKind: 'cash_to_bank', debitAccountCode: '1020', debitAccountName: 'Bank', creditAccountCode: '1010', creditAccountName: 'Cash', amount: 25000, description: 'Bank Deposit', createdBy: 'Admin', createdAt: t70 },
          ],
          customChartAccounts: [
            { id: 'coa-70-1', code: '1030', name: 'Meezan Bank Current', accountClass: 'asset', normalSide: 'debit', openingBalance: 100000, createdAt: t70 },
          ],
        },
      }),
    });
    const sync70After = await (await fetch(`${baseUrl}/api/sync`)).json();
    assert.ok((sync70After.staffLedgerEntries || []).some((e) => e && e.id === 'sled-70-1' && e.amount === 5000), 'Employee Advance Khata entry synced and persisted on server');
    assert.ok((sync70After.journalEntries || []).some((j) => j && j.id === 'jrn-70-1' && j.amount === 25000), 'Journal Voucher entry synced and persisted on server');
    assert.ok((sync70After.customChartAccounts || []).some((c) => c && c.id === 'coa-70-1' && c.code === '1030'), 'Custom Chart of Account synced and persisted on server');

    // Verify /api/accounts/full-data returns complete un-sliced datasets for AccountsScreen
    const accFullRes = await fetch(`${baseUrl}/api/accounts/full-data`);
    assert.strictEqual(accFullRes.status, 200, '/api/accounts/full-data returns HTTP 200');
    const accFull = await accFullRes.json();
    assert.strictEqual(accFull.success, true, '/api/accounts/full-data reports success: true');
    assert.ok(Array.isArray(accFull.invoices) && Array.isArray(accFull.playlandTickets) && Array.isArray(accFull.shifts), '/api/accounts/full-data includes full invoices, playlandTickets, and shifts');
    assert.ok((accFull.staffLedgerEntries || []).some((e) => e && e.id === 'sled-70-1'), '/api/accounts/full-data includes synced Employee Khata entries');
    assert.ok((accFull.journalEntries || []).some((j) => j && j.id === 'jrn-70-1'), '/api/accounts/full-data includes synced Journal Vouchers');

    console.log('ALL 70 MULTI-FLOOR SYNC, DUAL-CASHIER SIMULTANEOUS KOT, SESSION PERSISTENCE, ANTI-LOOP, PAID-GUARD, ANTI-GHOST, SINGLE-PRINT, MENU-MERGE, DUPLICATE-REPRINT, MULTI-CASHIER-SHIFT, INVOICE-EDIT, OUTBOX-HEAL, ANTI-PINGPONG, FOREIGN-MENU-BLOCK, STRICT-SHIFT-PENDING-BILL, ANTI-BROADCAST-STORM, STALE-BILLED-GUARD, KDS-NOTIF-TOGGLE, PRINT-NOTES, SERVER-HEALTH, ADDON-DELTA-KOT, NO-UNPAID-ON-KOT, CASHIER-PRINTED-ACK, FIREBASE-INVOICE-SORT, STALE-CLOUD-HEAL, ORDER-INVARIANT-FINGERPRINT, CROSS-DAY-KOT-COLLISION, MIDNIGHT-SHIFT-CONTINUITY, ROLE-CASHIER-ISOLATION, UNIQUE-ID, MASTER-CANCELLATION-PASSWORD, PEAK-HOUR-LEAN-BROADCAST, RUSH-HOUR-ADAPTIVE-CLOUD-SYNC, INDEPENDENT-PER-CASHIER-SHIFT, REFERENCE-HEADS-ROUNDOFF-CENTERED-BAR, DASHBOARD-CASHIER-WISE-SHIFT, PLAYLAND-3STATION-PENDING-PAID, ALL-10-KOT-EDGE-CASES-V102, PER-CASHIER-DENOMINATIONS-V105 & ACCOUNTS-KHATA-V107 TESTS PASSED!');
  } finally {
    try { if (wsKds) wsKds.close(); } catch (_) { }
    try { srvProc.kill('SIGKILL'); } catch (_) { }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { }
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
