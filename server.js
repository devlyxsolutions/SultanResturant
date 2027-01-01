const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const dgram = require('dgram');
const crypto = require('crypto');
const WebSocket = require('ws');
const WebSocketServer = WebSocket.Server;

const PORT = process.env.PORT || 5050;
function getServerLanIp() {
  try {
    const ifaces = os.networkInterfaces();
    const candidates = [];
    for (const name of Object.keys(ifaces)) {
      for (const info of ifaces[name] || []) {
        if (!info || info.internal || info.family !== 'IPv4' || !info.address) continue;
        if (info.address.startsWith('169.254.')) continue; // skip APIPA link-local
        candidates.push(info.address);
      }
    }
    const lan192 = candidates.find((ip) => ip.startsWith('192.168.'));
    if (lan192) return lan192;
    const lan10 = candidates.find((ip) => ip.startsWith('10.'));
    if (lan10) return lan10;
    const lan172 = candidates.find((ip) => /^172\.(1[6-9]|2\d|3[01])\./.test(ip));
    if (lan172) return lan172;
    if (candidates.length > 0) return candidates[0];
  } catch (_) { }
  return '192.168.1.10';
}
const DATA_FILE = path.join(__dirname, 'server-data.json');
const SERVER_INSTANCE_ID = 'SRV_' + String(os.hostname() || 'PC').replace(/[^a-zA-Z0-9_-]/g, '') + '_' + getServerLanIp();
const discoveredLanPeers = new Map();
const knownRemoteLanIps = new Set(['192.168.1.10']);
const SYSTEM_LOGS_FILE = path.join(__dirname, 'system-logs.ndjson');
const MAX_SYSTEM_LOGS_IN_MEMORY = 50000;
const MAX_SYSTEM_LOGS_FILE_BYTES = 15 * 1024 * 1024; // 15 MB auto-rotation (Phase 3 #9)
const MAX_SYSTEM_LOG_ARCHIVES = 5; // Keep newest 5 rotated archives (~90 MB max total)

let systemLogsMemory = []; // chronological order (O(1) push; queried newest-first)
let systemLogSeqCounter = 0;
const seenSystemLogIds = new Set();
let pendingDiskLogLines = [];
let diskLogFlushTimer = null;
let isFlushingDiskLogs = false;

function loadSystemLogsFromDisk() {
  try {
    if (!fs.existsSync(SYSTEM_LOGS_FILE)) return;
    const raw = fs.readFileSync(SYSTEM_LOGS_FILE, 'utf8');
    if (!raw) return;
    const lines = raw.split('\n');
    const parsed = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && obj.id) {
          parsed.push(obj);
        }
      } catch (_) { }
    }
    systemLogsMemory = parsed.slice(-MAX_SYSTEM_LOGS_IN_MEMORY);
    for (let i = Math.max(0, systemLogsMemory.length - 4000); i < systemLogsMemory.length; i++) {
      seenSystemLogIds.add(systemLogsMemory[i].id);
    }
    systemLogSeqCounter = systemLogsMemory.reduce((max, l) => Math.max(max, Number(l.seq || 0)), 0);
    console.log(`[Sultan Hub Audit] Loaded ${systemLogsMemory.length} persistent system log(s) from system-logs.ndjson`);
  } catch (e) {
    console.warn('[Sultan Hub Audit] Failed loading system-logs.ndjson:', e.message);
  }
}

function flushSystemLogsToDisk() {
  if (isFlushingDiskLogs || pendingDiskLogLines.length === 0) return;
  isFlushingDiskLogs = true;
  const chunk = pendingDiskLogLines.splice(0, 2000).join('\n') + '\n';

  try {
    if (fs.existsSync(SYSTEM_LOGS_FILE)) {
      const st = fs.statSync(SYSTEM_LOGS_FILE);
      if (st.size > MAX_SYSTEM_LOGS_FILE_BYTES) {
        const archivePath = path.join(__dirname, `system-logs-archive-${Date.now()}.ndjson`);
        fs.renameSync(SYSTEM_LOGS_FILE, archivePath);
        // Prune older log archives keeping only the newest MAX_SYSTEM_LOG_ARCHIVES (Phase 3 #9)
        try {
          const archives = fs.readdirSync(__dirname)
            .filter((f) => /^system-logs-archive-\d+\.ndjson$/.test(f))
            .map((f) => ({ name: f, full: path.join(__dirname, f), mtime: fs.statSync(path.join(__dirname, f)).mtimeMs }))
            .sort((a, b) => b.mtime - a.mtime);
          for (let i = MAX_SYSTEM_LOG_ARCHIVES; i < archives.length; i++) {
            try { fs.unlinkSync(archives[i].full); } catch (_) { }
          }
        } catch (_) { }
      }
    }
  } catch (_) { }

  fs.appendFile(SYSTEM_LOGS_FILE, chunk, 'utf8', (err) => {
    if (err) {
      console.warn('[Sultan Hub Audit] Disk append error:', err.message);
    }
    isFlushingDiskLogs = false;
    if (pendingDiskLogLines.length > 0) {
      setTimeout(flushSystemLogsToDisk, 40);
    }
  });
}

function scheduleDiskLogFlush(immediate = false) {
  if (immediate || pendingDiskLogLines.length >= 100) {
    if (diskLogFlushTimer) {
      clearTimeout(diskLogFlushTimer);
      diskLogFlushTimer = null;
    }
    flushSystemLogsToDisk();
    return;
  }
  if (!diskLogFlushTimer) {
    diskLogFlushTimer = setTimeout(() => {
      diskLogFlushTimer = null;
      flushSystemLogsToDisk();
    }, 150);
  }
}

function appendSystemLogs(entries, reqMeta = {}) {
  const list = Array.isArray(entries) ? entries : [entries];
  if (list.length === 0) return [];
  const accepted = [];
  const now = Date.now();

  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const ts = typeof raw.timestamp === 'number' && raw.timestamp > 0 ? raw.timestamp : now;
    const seq = ++systemLogSeqCounter;
    const id = raw.id && typeof raw.id === 'string'
      ? raw.id
      : `slog_${ts.toString(36)}_${seq.toString(36)}_${Math.random().toString(36).substring(2, 6)}`;

    if (seenSystemLogIds.has(id)) continue;
    seenSystemLogIds.add(id);
    if (seenSystemLogIds.size > 6000) {
      const firstKey = seenSystemLogIds.values().next().value;
      if (firstKey) seenSystemLogIds.delete(firstKey);
    }

    const normalized = {
      id,
      seq,
      timestamp: ts,
      isoTime: raw.isoTime || new Date(ts).toISOString(),
      actorId: String(raw.actorId || 'system'),
      actorName: String(raw.actorName || 'System'),
      ...(raw.actorUsername ? { actorUsername: String(raw.actorUsername) } : {}),
      actorRole: String(raw.actorRole || 'System'),
      ...(raw.sessionId ? { sessionId: String(raw.sessionId) } : {}),
      deviceId: String(raw.deviceId || reqMeta.deviceId || 'SERVER_HUB'),
      deviceName: String(raw.deviceName || reqMeta.deviceName || 'Central POS Hub'),
      platform: String(raw.platform || 'server'),
      ip: String(raw.ip || reqMeta.ip || ''),
      page: String(raw.page || '/server'),
      module: String(raw.module || 'SYSTEM'),
      action: String(raw.action || 'EVENT'),
      actionType: String(raw.actionType || 'SYSTEM'),
      severity: String(raw.severity || 'info'),
      ...(raw.entityType ? { entityType: String(raw.entityType) } : {}),
      ...(raw.entityId ? { entityId: String(raw.entityId) } : {}),
      ...(raw.entityName ? { entityName: String(raw.entityName) } : {}),
      ...(typeof raw.amount === 'number' && !Number.isNaN(raw.amount) ? { amount: raw.amount } : {}),
      summary: String(raw.summary || raw.action || 'System event'),
      ...(raw.details && typeof raw.details === 'object' ? { details: raw.details } : {}),
      source: raw.source === 'client' ? 'client' : 'server',
    };

    systemLogsMemory.push(normalized);
    pendingDiskLogLines.push(JSON.stringify(normalized));
    accepted.push(normalized);
  }

  if (systemLogsMemory.length > MAX_SYSTEM_LOGS_IN_MEMORY) {
    systemLogsMemory.splice(0, systemLogsMemory.length - MAX_SYSTEM_LOGS_IN_MEMORY);
  }

  if (accepted.length > 0) {
    scheduleDiskLogFlush(accepted.length >= 50);
    try {
      if (typeof broadcastToClients === 'function') {
        broadcastToClients({
          type: 'SYSTEM_LOG_BATCH',
          logs: accepted,
          senderId: reqMeta.senderId || 'SERVER_AUDIT',
          timestamp: now,
        });
      }
    } catch (_) { }
  }

  return accepted;
}

function querySystemLogs(filters = {}) {
  const q = String(filters.q || '').trim().toLowerCase();
  const role = String(filters.role || '').trim().toLowerCase();
  const actor = String(filters.actor || '').trim().toLowerCase();
  const mod = String(filters.module || '').trim().toUpperCase();
  const actionType = String(filters.actionType || '').trim().toUpperCase();
  const severity = String(filters.severity || '').trim().toLowerCase();
  const pageFilter = String(filters.page || '').trim().toLowerCase();
  const dateFrom = Number(filters.dateFrom || 0);
  const dateTo = Number(filters.dateTo || 0);
  const limit = Math.min(1000, Math.max(1, Number(filters.limit || 200)));
  const offset = Math.max(0, Number(filters.offset || 0));

  const matched = [];
  for (let i = systemLogsMemory.length - 1; i >= 0; i--) {
    const l = systemLogsMemory[i];
    if (!l) continue;
    if (dateFrom > 0 && l.timestamp < dateFrom) continue;
    if (dateTo > 0 && l.timestamp > dateTo) continue;
    if (role && role !== 'all' && String(l.actorRole || '').toLowerCase() !== role) continue;
    if (actor && actor !== 'all') {
      const aName = String(l.actorName || '').toLowerCase();
      const aId = String(l.actorId || '').toLowerCase();
      const aUser = String(l.actorUsername || '').toLowerCase();
      if (aName !== actor && aId !== actor && aUser !== actor) continue;
    }
    if (mod && mod !== 'ALL' && String(l.module || '').toUpperCase() !== mod) continue;
    if (actionType && actionType !== 'ALL' && String(l.actionType || '').toUpperCase() !== actionType) continue;
    if (severity && severity !== 'all' && String(l.severity || '').toLowerCase() !== severity) continue;
    if (pageFilter && !String(l.page || '').toLowerCase().includes(pageFilter)) continue;
    if (q) {
      const hay = `${l.actorName} ${l.actorUsername || ''} ${l.actorRole} ${l.module} ${l.action} ${l.actionType} ${l.summary} ${l.entityName || ''} ${l.entityId || ''} ${l.page} ${l.deviceName} ${l.details ? JSON.stringify(l.details) : ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    matched.push(l);
  }

  return {
    total: systemLogsMemory.length,
    filteredTotal: matched.length,
    logs: matched.slice(offset, offset + limit),
    allMatched: matched,
  };
}

function computeSystemLogAnalytics() {
  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayTs = startOfToday.getTime();
  const hourAgo = now - 60 * 60 * 1000;
  const minAgo = now - 60 * 1000;

  let todayCount = 0;
  let lastHourCount = 0;
  let lastMinuteCount = 0;
  let criticalCount = 0;
  let cancelVoidDeleteCount = 0;
  const byRole = {};
  const byModule = {};
  const byActionType = {};
  const bySeverity = { info: 0, success: 0, warning: 0, critical: 0 };
  const actorMap = new Map();

  for (let i = 0; i < systemLogsMemory.length; i++) {
    const l = systemLogsMemory[i];
    if (!l) continue;
    if (l.timestamp >= todayTs) todayCount++;
    if (l.timestamp >= hourAgo) lastHourCount++;
    if (l.timestamp >= minAgo) lastMinuteCount++;
    if (l.severity === 'critical') criticalCount++;
    if (l.actionType === 'CANCEL' || l.actionType === 'VOID' || l.actionType === 'DELETE' || l.actionType === 'REFUND') {
      cancelVoidDeleteCount++;
    }
    const r = l.actorRole || 'System';
    byRole[r] = (byRole[r] || 0) + 1;
    const m = l.module || 'SYSTEM';
    byModule[m] = (byModule[m] || 0) + 1;
    const at = l.actionType || 'SYSTEM';
    byActionType[at] = (byActionType[at] || 0) + 1;
    const sv = l.severity || 'info';
    bySeverity[sv] = (bySeverity[sv] || 0) + 1;

    const aKey = `${l.actorName || 'System'}::${r}`;
    const prevA = actorMap.get(aKey);
    if (prevA) {
      prevA.count++;
      if (l.timestamp > prevA.lastSeen) prevA.lastSeen = l.timestamp;
    } else {
      actorMap.set(aKey, { name: l.actorName || 'System', role: r, count: 1, lastSeen: l.timestamp });
    }
  }

  const topActors = Array.from(actorMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);

  return {
    totalStored: systemLogsMemory.length,
    todayCount,
    lastHourCount,
    lastMinuteCount,
    criticalCount,
    cancelVoidDeleteCount,
    uniqueActorsCount: actorMap.size,
    byRole,
    byModule,
    byActionType,
    bySeverity,
    topActors,
  };
}

loadSystemLogsFromDisk();
let printerHelper = null;
try {
  printerHelper = require('./printerHelper');
} catch (e) {
  console.warn('[Sultan Hub] printerHelper load error:', e.message);
}

// Preset visual fallbacks for rich mobile display
const PRESET_VISUALS = {
  'sultan kebab': {
    imageUri: 'https://images.unsplash.com/photo-1599488615731-7e5c2823ff28?w=800&q=80',
    description: 'Tender minced mutton & beef grilled with royal Sultan spices on open charcoal.',
    badge: 'Chef Special',
    rating: 4.9,
    prepTime: 20,
    category: 'Mains'
  },
  'chicken karahi': {
    imageUri: 'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=800&q=80',
    description: 'Fresh chicken cooked in pure desi ghee, fresh tomatoes, ginger and green chillies.',
    badge: 'Best Seller',
    rating: 4.8,
    prepTime: 25,
    category: 'Karahi & Handi'
  },
  'beef karahii': {
    imageUri: 'https://images.unsplash.com/photo-1544025162-d76694265947?w=800&q=80',
    description: 'Tender beef shank cuts slow-cooked in rich spiced tomato & black pepper gravy.',
    badge: 'Signature',
    rating: 4.9,
    prepTime: 30,
    category: 'Karahi & Handi'
  },
  'chicken fajita': {
    imageUri: 'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=800&q=80',
    description: 'Crispy crust loaded with fajita chicken, bell peppers, olives and melted mozzarella.',
    badge: 'Hot',
    rating: 4.7,
    prepTime: 18,
    category: 'Fast Food'
  },
  'chicken cheese': {
    imageUri: 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800&q=80',
    description: 'Double cheese layer topped with marinated grilled chicken breast chunks.',
    badge: 'Popular',
    rating: 4.8,
    prepTime: 18,
    category: 'Fast Food'
  },
  'mangoo shake': {
    imageUri: 'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=800&q=80',
    description: 'Thick mango pulp blended with traditional kulfa ice cream and dry fruits.',
    badge: 'Chilled',
    rating: 4.9,
    prepTime: 10,
    category: 'Drinks'
  },
  'mint margarita': {
    imageUri: 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?w=800&q=80',
    description: 'Blended fresh mint leaves, lemon juice, soda and crushed ice.',
    badge: 'Refreshing',
    rating: 4.8,
    prepTime: 8,
    category: 'Drinks'
  },
  'kunafa': {
    imageUri: 'https://images.unsplash.com/photo-1608836561226-d621b10a26e8?w=800&q=80',
    description: 'Crunchy golden pastry filled with sweet cheese, soaked in rose syrup & pistachios.',
    badge: 'Royal Sweet',
    rating: 4.9,
    prepTime: 15,
    category: 'Desserts'
  },
  'hummus & pita': {
    imageUri: 'https://images.unsplash.com/photo-1577906096429-f73c2c312435?w=800&q=80',
    description: 'Creamy chickpea dip with extra virgin olive oil and freshly baked pita bread.',
    badge: 'Healthy',
    rating: 4.6,
    prepTime: 10,
    category: 'Appetizers'
  }
};

// Legacy dummy Playland rides (purged automatically — Sultan has 1 Play Area + 2 Massage Chairs)
const LEGACY_DUMMY_PLAYLAND_RIDE_IDS = ['PL-R1', 'PL-R2', 'PL-R3', 'PL-R4', 'PL-R5', 'PL-R6', 'PL-R7', 'PL-R8', 'PL-R9', 'PL-R10'];
const LEGACY_DUMMY_PLAYLAND_RIDE_SET = new Set(LEGACY_DUMMY_PLAYLAND_RIDE_IDS);

// Default Sultan Play Area & 2 Massage Chairs catalog (editable anytime from Admin)
const DEFAULT_PLAYLAND_RIDES = [
  {
    id: 'PL-PLAY-AREA',
    name: 'Kids Play Area',
    category: 'playarea',
    price: 300,
    variants: [
      { id: 'pa-60', name: '60 Mins (1 Hour)', durationMinutes: 60, price: 300 },
      { id: 'pa-120', name: '120 Mins (2 Hours)', durationMinutes: 120, price: 500 },
    ],
    icon: 'happy-outline',
    minAge: 'Kids & Families',
    duration: '60 / 120 Mins',
    capacity: 40,
    isActive: true,
    color: '#D4AF37',
  },
  {
    id: 'PL-CHAIR-1',
    name: 'Massage Chair 1',
    category: 'massage',
    price: 300,
    variants: [
      { id: 'mc1-60', name: '60 Mins (1 Hour)', durationMinutes: 60, price: 300 },
      { id: 'mc1-120', name: '120 Mins (2 Hours)', durationMinutes: 120, price: 500 },
    ],
    icon: 'sparkles-outline',
    minAge: 'Chair #1 • Luxury Massage',
    duration: '60 / 120 Mins',
    capacity: 1,
    isActive: true,
    color: '#52141C',
  },
  {
    id: 'PL-CHAIR-2',
    name: 'Massage Chair 2',
    category: 'massage',
    price: 300,
    variants: [
      { id: 'mc2-60', name: '60 Mins (1 Hour)', durationMinutes: 60, price: 300 },
      { id: 'mc2-120', name: '120 Mins (2 Hours)', durationMinutes: 120, price: 500 },
    ],
    icon: 'sparkles-outline',
    minAge: 'Chair #2 • Luxury Massage',
    duration: '60 / 120 Mins',
    capacity: 1,
    isActive: true,
    color: '#0D9488',
  },
];

// Initial state template (Canonical 4 Floors & 63 Real Sultan Restaurant Seating Units)
const INITIAL_STATE = {
  floors: [
    { id: 'fl-gf', name: 'Ground Floor', shortCode: 'GF', prefix: 'GF-', color: '#1976D2', icon: 'restaurant-outline', description: '', order: 1 },
    { id: 'fl-rt', name: 'Rooftop', shortCode: 'RT', prefix: 'R', color: '#E65100', icon: 'moon-outline', description: 'Open-air BBQ & Sky Majlis', order: 2 },
    { id: 'fl-1795684812562-f3w', name: 'Family Floor', shortCode: 'FA', prefix: 'FA', color: '#1976D2', icon: 'business-outline', description: '', order: 3 },
    { id: 'fl-1795685577395-254', name: 'Party Hall', shortCode: 'PA', prefix: 'PA', color: '#6A1B9A', icon: 'restaurant-outline', description: '', order: 4 }
  ],
  tables: [
    // Rooftop (16 Units)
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

    // Ground Floor (16 Units)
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

    // Family Floor (25 Units)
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

    // Party Hall (6 Units)
    { id: 't-1795685616203-0-kx93', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-01', seats: 4, status: 'available' },
    { id: 't-1795685616203-1-7o3e', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-02', seats: 4, status: 'available' },
    { id: 't-1795685616203-2-vpqh', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-03', seats: 4, status: 'available' },
    { id: 't-1795685616203-3-layw', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-04', seats: 4, status: 'available' },
    { id: 't-1795685616203-4-2g0w', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-05', seats: 4, status: 'available' },
    { id: 't-1795685616203-5-05me', floor: 'Party Hall', zone: 'Party Hall', seatingType: 'tables', name: 'P-06', seats: 4, status: 'available' }
  ],
  tickets: [],
  pendingTakeaways: [],
  onlineOrders: [],
  invoices: [],
  operationalDayStartAt: 0,
  invoiceSequenceState: { dayStartAt: 0, lastSeq: 0, pendingByTableId: {} },
  customers: [],
  referenceHeads: [],
  serviceRequests: [],
  playlandTickets: [],
  playlandRides: DEFAULT_PLAYLAND_RIDES,
  appUsers: [],
  appUserLogs: [],
  menuItems: [
    {
      "id": "slt-sal-caesar",
      "name": "Caesar Salad",
      "price": 890,
      "category": "Salad",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 12,
      "imageUri": "https://images.unsplash.com/photo-1546793665-c74683f339c1?w=800&q=80",
      "description": "Fresh crunchy Iceberg, grilled chicken, sun-dried tomatoes, tossed in Chef's special sauce, topped with croutons & Black olives & boiled eggs"
    },
    {
      "id": "slt-sal-fruity-nutty",
      "name": "Fruity Nutty Salad",
      "price": 890,
      "category": "Salad",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 10,
      "imageUri": "https://images.unsplash.com/photo-1519996529931-28324d5a630e?w=800&q=80",
      "description": "Julienne cut apples, Papaya, carrots tossed in honey sauce, topped with dry nuts"
    },
    {
      "id": "slt-sal-russian",
      "name": "Russian Salad",
      "price": 650,
      "category": "Salad",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 10,
      "imageUri": "https://images.unsplash.com/photo-1540420773420-3366772f4999?w=800&q=80",
      "description": "Classic creamy Russian salad with fresh cube-cut Apple & Fruit Cocktail Topped with dry Nuts"
    },
    {
      "id": "slt-sal-green",
      "name": "Fresh Green Salad",
      "price": 250,
      "category": "Salad",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=800&q=80",
      "description": "Fresh garden vegetables with our signature dressing"
    },
    {
      "id": "slt-app-dynamite-prawns",
      "name": "Dynamite Prawns",
      "price": 1150,
      "category": "Appetizers",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 14,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1565680018434-b513d5e5fd47?w=800&q=80",
      "description": "Crispy battered fried prawns tossed in Dynamite sauce, served with Iceberg"
    },
    {
      "id": "slt-app-loaded-hummus",
      "name": "Loaded Hummus",
      "price": 1150,
      "category": "Appetizers",
      "region": "Arabic",
      "station": "main",
      "prepTimeMin": 12,
      "imageUri": "https://images.unsplash.com/photo-1541518763669-27fef04b14ea?w=800&q=80",
      "description": "Creamy chickpea hummus topped with grilled chicken, tahini sauce & Extra Virgin olive oil, served with Pita Bread & Carrot sticks"
    },
    {
      "id": "slt-app-stuffed-peri-bite",
      "name": "Stuffed Peri Bite",
      "price": 999,
      "category": "Appetizers",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 15,
      "imageUri": "https://images.unsplash.com/photo-1562967914-608f82629710?w=800&q=80",
      "description": "Thin layered stuffed chicken, crunchy fried, served with Peri Peri sauce"
    },
    {
      "id": "slt-app-finger-fish",
      "name": "Finger Fish",
      "price": 999,
      "category": "Appetizers",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 15,
      "imageUri": "https://images.unsplash.com/photo-1534422298391-e4f8c172dddb?w=800&q=80",
      "description": "Crispy fried boneless fish, served with Tartar sauce & fries"
    },
    {
      "id": "slt-app-chicken-dynamite",
      "name": "Chicken Dynamite",
      "price": 850,
      "category": "Appetizers",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 12,
      "imageUri": "https://images.unsplash.com/photo-1626082927389-6cd097cdc6ec?w=800&q=80",
      "description": "Crispy battered fried chicken tossed in Dynamite sauce, served with Iceberg"
    },
    {
      "id": "slt-app-loaded-fries",
      "name": "Loaded Fries",
      "price": 699,
      "category": "Appetizers",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 10,
      "imageUri": "https://images.unsplash.com/photo-1585109649139-366815a0d713?w=800&q=80",
      "description": "Crispy fries topped with cheese sauce, chicken & sauces"
    },
    {
      "id": "slt-app-honey-chilli-wings",
      "name": "Honey Chilli Wings",
      "price": 599,
      "category": "Appetizers",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 14,
      "imageUri": "https://images.unsplash.com/photo-1527477378378-0c6f50529d33?w=800&q=80",
      "description": "Crispy chicken wings tossed in sweet honey-chilli glaze, served with Iceberg"
    },
    {
      "id": "slt-app-masala-fries",
      "name": "Masala Fries",
      "price": 399,
      "category": "Appetizers",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1576107232684-1279f3908594?w=800&q=80",
      "description": "Crispy fries tossed in spicy masala seasoning"
    },
    {
      "id": "slt-app-fish-cracker",
      "name": "Fish Cracker",
      "price": 399,
      "category": "Appetizers",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1601050690597-df0568f70950?w=800&q=80",
      "description": "Crispy fried fish crackers served with a dip"
    },
    {
      "id": "slt-app-plain-fries",
      "name": "Plain Fries",
      "price": 350,
      "category": "Appetizers",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=800&q=80",
      "description": "Classic salted crispy french fries"
    },
    {
      "id": "slt-sop-sultan-special",
      "name": "Sultan Special Soup",
      "price": 1450,
      "category": "Soup",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 15,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1547592166-23ac45744acd?w=800&q=80",
      "description": "Signature special soup loaded with chicken, Black Mushrooms, Fish, Prawn, vegetables, Topped on Dry Nuts and secret spices"
    },
    {
      "id": "slt-sop-hot-sour",
      "name": "Hot & Sour Soup",
      "price": 1050,
      "category": "Soup",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 12,
      "imageUri": "https://images.unsplash.com/photo-1582878826629-29b7ad1cdc43?w=800&q=80",
      "description": "Classic hot & sour soup with chicken & tangy spices"
    },
    {
      "id": "slt-sop-chicken-corn",
      "name": "Chicken Corn Soup",
      "price": 1050,
      "category": "Soup",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 12,
      "imageUri": "https://images.unsplash.com/photo-1603105037880-880cd4edfb0d?w=800&q=80",
      "description": "Chicken corn soup with sweet corn & tender chicken pieces"
    },
    {
      "id": "slt-cnt-fish-steak",
      "name": "Fish Steak",
      "price": 1650,
      "category": "Continental",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 22,
      "imageUri": "https://images.unsplash.com/photo-1519708227418-c8fd9a32b7a2?w=800&q=80",
      "description": "Perfectly grilled fish fillet topped with lemon butter, tartar sauce, served with crispy fries or mashed potatoes"
    },
    {
      "id": "slt-cnt-fish-chips",
      "name": "Fish & Chips",
      "price": 1590,
      "category": "Continental",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 18,
      "imageUri": "https://images.unsplash.com/photo-1579208030886-b937da0925dc?w=800&q=80",
      "description": "Crispy fried Fish, Coated in crumbs, Serve with Fries & Tartar Sauce"
    },
    {
      "id": "slt-cnt-tarragon-chicken",
      "name": "Tarragon Chicken",
      "price": 1590,
      "category": "Continental",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1544025162-d76694265947?w=800&q=80",
      "description": "Grilled chicken steak topped with creamy tarragon sauce, served with crispy fries or mashed potatoes"
    },
    {
      "id": "slt-cnt-pepper-chicken",
      "name": "Pepper Chicken",
      "price": 1590,
      "category": "Continental",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1532550907401-a500c9a57435?w=800&q=80",
      "description": "Juicy grilled chicken steak coated in cracked black pepper sauce with a rich creamy texture, served with crispy fries or mashed potatoes"
    },
    {
      "id": "slt-cnt-moroccan-chicken",
      "name": "Moroccan Chicken",
      "price": 1590,
      "category": "Continental",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1598515214211-89d3c73ae83b?w=800&q=80",
      "description": "Tender grilled chicken infused with authentic Moroccan spices, topped with special Moroccan sauce, served with crispy fries or mashed potatoes"
    },
    {
      "id": "slt-cnt-mushroom-chicken",
      "name": "Mushroom Chicken",
      "price": 1590,
      "category": "Continental",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1588166524941-3bf61a9c41db?w=800&q=80",
      "description": "Classic grilled chicken steak topped with creamy white mushroom sauce, served with sautéed vegetables & fries or mashed potatoes"
    },
    {
      "id": "slt-cnt-fettuccine-alfredo",
      "name": "Fettuccine Alfredo",
      "price": 1590,
      "category": "Continental",
      "region": "Italian",
      "station": "main",
      "prepTimeMin": 16,
      "imageUri": "https://images.unsplash.com/photo-1645112411341-6c4fd023714a?w=800&q=80",
      "description": "Creamy fettuccine pasta tossed in rich Alfredo sauce with grilled chicken chunks, mushrooms & parmesan cheese"
    },
    {
      "id": "slt-cnt-stuffed-chicken",
      "name": "Sultan Special Stuffed Chicken",
      "price": 1450,
      "category": "Continental",
      "region": "Continental",
      "station": "main",
      "prepTimeMin": 22,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1604908176997-125f25cc6f3d?w=800&q=80",
      "description": "Signature stuffed chicken breast filled with cheese & herbs, topped with special creamy sauce, served with crispy fries or mashed potatoes"
    },
    {
      "id": "slt-cnt-arrabbiata-pasta",
      "name": "Arrabbiata Pasta",
      "price": 1350,
      "category": "Continental",
      "region": "Italian",
      "station": "main",
      "prepTimeMin": 16,
      "imageUri": "https://images.unsplash.com/photo-1621996346565-e3d5d6281292?w=800&q=80",
      "description": "Spicy penne pasta tossed in tangy tomato Arrabbiata sauce with herbs, garlic & a touch of chilli"
    },
    {
      "id": "slt-chn-cashew-nut",
      "name": "Chicken Cashew Nut",
      "price": 1499,
      "category": "Chinese",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 18,
      "imageUri": "https://images.unsplash.com/photo-1525755662778-989d0524087e?w=800&q=80",
      "description": "Tender chicken cooked with roasted cashew nuts, Spring Onion, capsicum in a mild spicy gravy"
    },
    {
      "id": "slt-chn-manchurian",
      "name": "Chicken Manchurian",
      "price": 1299,
      "category": "Chinese",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 16,
      "imageUri": "https://images.unsplash.com/photo-1585032226651-759b368d7246?w=800&q=80",
      "description": "Juicy chicken cooked in tangy & spicy Manchurian sauce with capsicum & onion"
    },
    {
      "id": "slt-chn-chilli-dry",
      "name": "Chicken Chilli Dry",
      "price": 1299,
      "category": "Chinese",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 16,
      "badge": "Popular",
      "imageUri": "https://images.unsplash.com/photo-1563245372-f21724e3856d?w=800&q=80",
      "description": "Crispy fried chicken tossed in dry spicy chilli sauce with capsicum, onion, green chillies & fresh ginger"
    },
    {
      "id": "slt-chn-chowmein",
      "name": "Chicken Chowmein",
      "price": 1199,
      "category": "Chinese",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 15,
      "imageUri": "https://images.unsplash.com/photo-1612927601601-6638404737ce?w=800&q=80",
      "description": "Stir-fried noodles with shredded chicken & vegetables"
    },
    {
      "id": "slt-chn-special-rice",
      "name": "Special Rice",
      "price": 1050,
      "category": "Chinese",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 15,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1512058564366-18510be2db19?w=800&q=80",
      "description": "Signature fried rice loaded with chicken, prawns, egg, fruits, nuts & fresh vegetables"
    },
    {
      "id": "slt-chn-masala-rice",
      "name": "Chicken Masala Rice",
      "price": 999,
      "category": "Chinese",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 14,
      "imageUri": "https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=800&q=80",
      "description": "Spicy masala rice tossed with tender chicken chunks & aromatic spices"
    },
    {
      "id": "slt-chn-fried-rice",
      "name": "Chicken Fried Rice",
      "price": 999,
      "category": "Chinese",
      "region": "Chinese",
      "station": "main",
      "prepTimeMin": 14,
      "imageUri": "https://images.unsplash.com/photo-1536304929831-ee1ca9d44906?w=800&q=80",
      "description": "Classic Chinese style fried rice with juicy chicken, egg & vegetables"
    },
    {
      "id": "slt-piz-train",
      "name": "Train Pizza",
      "price": 5999,
      "category": "Pizza",
      "region": "Italian",
      "station": "main",
      "prepTimeMin": 25,
      "badge": "Grand Feast",
      "imageUri": "https://images.unsplash.com/photo-1513104890138-7c749659a591?w=800&q=80",
      "description": "Three Flavours of Your Choice: Veggie Pizza, Kabab Crust Pizza, Tikka Pizza",
      "variants": [
        {
          "name": "Family",
          "price": 5999
        }
      ]
    },
    {
      "id": "slt-piz-sultan-special",
      "name": "Sultan Special Pizza",
      "price": 1450,
      "category": "Pizza",
      "region": "Italian",
      "station": "main",
      "prepTimeMin": 20,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800&q=80",
      "description": "Chef's royal recipe with premium mozzarella, smoked chicken, pepperoni, veggies & secret sauce",
      "variants": [
        {
          "name": "Medium (M)",
          "price": 1450
        },
        {
          "name": "Large (L)",
          "price": 2050
        },
        {
          "name": "Family",
          "price": 2250
        }
      ]
    },
    {
      "id": "slt-piz-kabab-crust",
      "name": "Kabab Crust Pizza",
      "price": 1450,
      "category": "Pizza",
      "region": "Italian",
      "station": "main",
      "prepTimeMin": 22,
      "imageUri": "https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=800&q=80",
      "description": "Handcrafted golden crust stuffed with succulent minced seekh kababs and melted cheese",
      "variants": [
        {
          "name": "Medium (M)",
          "price": 1450
        },
        {
          "name": "Large (L)",
          "price": 2050
        },
        {
          "name": "Family",
          "price": 2250
        }
      ]
    },
    {
      "id": "slt-piz-crown-crust",
      "name": "Crown Crust Pizza",
      "price": 1450,
      "category": "Pizza",
      "region": "Italian",
      "station": "main",
      "prepTimeMin": 22,
      "badge": "Signature Crust",
      "imageUri": "https://images.unsplash.com/photo-1590947132387-155cc02f3212?w=800&q=80",
      "description": "Crown-shaped crust filled with creamy cheese & spicy chicken chunks with rich toppings",
      "variants": [
        {
          "name": "Medium (M)",
          "price": 1450
        },
        {
          "name": "Large (L)",
          "price": 2050
        },
        {
          "name": "Family",
          "price": 2250
        }
      ]
    },
    {
      "id": "slt-piz-tikka",
      "name": "Tikka Pizza",
      "price": 1350,
      "category": "Pizza",
      "region": "Italian",
      "station": "main",
      "prepTimeMin": 18,
      "imageUri": "https://images.unsplash.com/photo-1604382354936-07c5d9983bd3?w=800&q=80",
      "description": "Traditional spicy chicken tikka chunks with onions, bell peppers & gooey melted cheese",
      "variants": [
        {
          "name": "Medium (M)",
          "price": 1350
        },
        {
          "name": "Large (L)",
          "price": 1950
        },
        {
          "name": "Family",
          "price": 2150
        }
      ]
    },
    {
      "id": "slt-piz-cheese-lover",
      "name": "Cheese Lover Pizza",
      "price": 1250,
      "category": "Pizza",
      "region": "Italian",
      "station": "main",
      "prepTimeMin": 16,
      "imageUri": "https://images.unsplash.com/photo-1571407970349-bc81e7e96d47?w=800&q=80",
      "description": "Loaded double blend of mozzarella and cheddar cheese over rich Italian tomato base",
      "variants": [
        {
          "name": "Medium (M)",
          "price": 1250
        },
        {
          "name": "Large (L)",
          "price": 1850
        },
        {
          "name": "Family",
          "price": 2050
        }
      ]
    },
    {
      "id": "slt-piz-turkish-fatayer",
      "name": "Turkish Fatayer Pizza",
      "price": 1450,
      "category": "Pizza",
      "region": "Turkish",
      "station": "main",
      "prepTimeMin": 18,
      "imageUri": "https://images.unsplash.com/photo-1585238342024-78d387f4a707?w=800&q=80",
      "description": "Authentic boat-shaped Turkish pastry pizza topped with spiced meats, cheese & herbs",
      "variants": [
        {
          "name": "Large (L) / Standard",
          "price": 1450
        }
      ]
    },
    {
      "id": "slt-fst-beef-smash",
      "name": "Beef Smash Burger",
      "price": 990,
      "category": "Fast Food",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 16,
      "badge": "Top Rated",
      "imageUri": "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800&q=80",
      "description": "Premium beef patty smashed on grill loaded with melted cheese, caramelized onions, lettuce, tomato & special sauce, served with fries & coleslaw"
    },
    {
      "id": "slt-fst-chicken-smash",
      "name": "Chicken Smash Burger",
      "price": 790,
      "category": "Fast Food",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 15,
      "imageUri": "https://images.unsplash.com/photo-1550547660-d9450f859349?w=800&q=80",
      "description": "Premium Chicken patty smashed on grill loaded with melted cheese, caramelized onions, lettuce, tomato & special sauce, served with fries & coleslaw"
    },
    {
      "id": "slt-fst-grilled-burger",
      "name": "Grilled Chicken Burger",
      "price": 790,
      "category": "Fast Food",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 15,
      "imageUri": "https://images.unsplash.com/photo-1521305916504-4a1121188589?w=800&q=80",
      "description": "Grilled chicken fillet marinated in herbs and spices, topped with fresh lettuce, creamy mayo, & cheese, served with crispy fries & coleslaw"
    },
    {
      "id": "slt-fst-zinger-burger",
      "name": "Zinger Chicken Burger",
      "price": 450,
      "category": "Fast Food",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 12,
      "badge": "Crispy Bestseller",
      "imageUri": "https://images.unsplash.com/photo-1625813506062-0aeb1d7a094b?w=800&q=80",
      "description": "Crispy, spicy Zinger with fresh lettuce & creamy mayo, served with crispy golden fries & coleslaw"
    },
    {
      "id": "slt-fst-sultan-panini",
      "name": "Sultan Special Panini",
      "price": 990,
      "category": "Fast Food",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 14,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1528735602780-2552fd46c7af?w=800&q=80",
      "description": "Double chicken, double cheese, Sun-dried Tomato, Pepperoni & Sultan special secret sauce, served with crispy fries & coleslaw"
    },
    {
      "id": "slt-fst-jalapeno-panini",
      "name": "Jalapeno Panini",
      "price": 790,
      "category": "Fast Food",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 14,
      "imageUri": "https://images.unsplash.com/photo-1509722747041-616f39b57569?w=800&q=80",
      "description": "Grilled Italian panini bread stuffed with chicken, cheese, jalapenos, olives & spicy jalapeno sauce, served with golden fries & coleslaw"
    },
    {
      "id": "slt-fst-grilled-panini",
      "name": "Grilled Chicken Panini",
      "price": 790,
      "category": "Fast Food",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 14,
      "imageUri": "https://images.unsplash.com/photo-1554433607-66b5efe9d304?w=800&q=80",
      "description": "Panini bread filled with grilled chicken chunks, mozzarella cheese, bell peppers & creamy sauce, served with crispy fries & coleslaw"
    },
    {
      "id": "slt-fst-club-sandwich",
      "name": "Classic Club Sandwich",
      "price": 790,
      "category": "Fast Food",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 14,
      "imageUri": "https://images.unsplash.com/photo-1567620832903-9fc6debc209f?w=800&q=80",
      "description": "Triple-layer classic club with grilled chicken, fried egg, cheese, lettuce & mayo, cut into 4 triangles & served with fries & coleslaw"
    },
    {
      "id": "slt-brs-chicken-broast",
      "name": "Chicken Broast",
      "price": 1350,
      "category": "Broast",
      "region": "Fast Food",
      "station": "main",
      "prepTimeMin": 20,
      "badge": "Golden Crispy",
      "imageUri": "https://images.unsplash.com/photo-1626082927389-6cd097cdc6ec?w=800&q=80",
      "description": "Crispy, juicy chicken broast with a delicious special flavor",
      "variants": [
        {
          "name": "Half",
          "price": 1350
        },
        {
          "name": "Full",
          "price": 2299
        }
      ]
    },
    {
      "id": "slt-tur-roghan-josh",
      "name": "Mutton Roghan Josh",
      "price": 4999,
      "category": "Turkish Cuisine",
      "region": "Turkish",
      "station": "main",
      "prepTimeMin": 30,
      "badge": "Royal Dish",
      "imageUri": "https://images.unsplash.com/photo-1545247181-516773cae754?w=800&q=80",
      "description": "Special Turkish mutton masala with mughlai spices, tender mutton pieces in aromatic gravy"
    },
    {
      "id": "slt-tur-pasha-gosht",
      "name": "Pasha Gosht",
      "price": 4299,
      "category": "Turkish Cuisine",
      "region": "Turkish",
      "station": "main",
      "prepTimeMin": 30,
      "badge": "Pasha Royal",
      "imageUri": "https://images.unsplash.com/photo-1589302168068-964664d93dc0?w=800&q=80",
      "description": "Royal Pasha style mutton curry, premium cut mutton in rich & flavorful Turkish gravy"
    },
    {
      "id": "slt-tur-mutton-larva",
      "name": "Mutton Larva",
      "price": 3999,
      "category": "Turkish Cuisine",
      "region": "Turkish",
      "station": "main",
      "prepTimeMin": 30,
      "imageUri": "https://images.unsplash.com/photo-1544025162-d76694265947?w=800&q=80",
      "description": "Traditional Turkish mutton larva, slow-cooked mutton in rich Turkish spices & yogurt"
    },
    {
      "id": "slt-bbq-mutton-champ",
      "name": "Mutton Champ",
      "price": 3300,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 25,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1544025162-d76694265947?w=800&q=80",
      "description": "Tender prime mutton ribs grilled over charcoal with royal aromatic rub",
      "variants": [
        {
          "name": "06 PCS",
          "price": 3300
        }
      ]
    },
    {
      "id": "slt-bbq-mutton-kabab",
      "name": "Mutton Kabab",
      "price": 1799,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1599488615731-7e5c2823ff28?w=800&q=80",
      "description": "Minced mutton seasoned with traditional herbs and skewered over embers",
      "variants": [
        {
          "name": "05 PCS",
          "price": 1799
        }
      ]
    },
    {
      "id": "slt-bbq-reshmi-kabab",
      "name": "Reshmi Kabab",
      "price": 1799,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 18,
      "imageUri": "https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=800&q=80",
      "description": "Silky tender chicken mince kababs infused with cream, cheese & green coriander",
      "variants": [
        {
          "name": "05 PCS",
          "price": 1799
        }
      ]
    },
    {
      "id": "slt-bbq-mint-cheese-kabab",
      "name": "Mint Cheese Kabab",
      "price": 1799,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 18,
      "badge": "Signature",
      "imageUri": "https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=800&q=80",
      "description": "Grilled skewers with melted mozzarella cheese center and refreshing wild mint",
      "variants": [
        {
          "name": "05 PCS",
          "price": 1799
        }
      ]
    },
    {
      "id": "slt-bbq-chicken-kabab",
      "name": "Chicken Kabab",
      "price": 1499,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 16,
      "imageUri": "https://images.unsplash.com/photo-1529193591184-b1d58069ecdd?w=800&q=80",
      "description": "Spiced chicken mince seekh kababs barbecued on open wood embers",
      "variants": [
        {
          "name": "05 PCS",
          "price": 1499
        }
      ]
    },
    {
      "id": "slt-bbq-fish-tikka",
      "name": "Fish Tikka",
      "price": 2299,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1519708227418-c8fd9a32b7a2?w=800&q=80",
      "description": "Boneless fish cubes marinated in lemon, carom seeds & royal tikka marinade",
      "variants": [
        {
          "name": "10 PCS",
          "price": 2299
        }
      ]
    },
    {
      "id": "slt-bbq-kastoori-boti",
      "name": "Chicken Kastoori Boti",
      "price": 1850,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?w=800&q=80",
      "description": "Boneless chicken marinated with fenugreek leaves, saffron and royal creamy yogurt",
      "variants": [
        {
          "name": "10 PCS",
          "price": 1850
        }
      ]
    },
    {
      "id": "slt-bbq-qandhari-boti",
      "name": "Qandhari Boti",
      "price": 1850,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1599488615731-7e5c2823ff28?w=800&q=80",
      "description": "Authentic Afghan style spicy tender marinated chicken boti grilled to perfection",
      "variants": [
        {
          "name": "10 PCS",
          "price": 1850
        }
      ]
    },
    {
      "id": "slt-bbq-haryali-boti",
      "name": "Haryali Boti",
      "price": 1850,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 18,
      "imageUri": "https://images.unsplash.com/photo-1598515214211-89d3c73ae83b?w=800&q=80",
      "description": "Chicken cubes coated in aromatic green herb paste of mint, coriander and green chilies",
      "variants": [
        {
          "name": "10 PCS",
          "price": 1850
        }
      ]
    },
    {
      "id": "slt-bbq-malai-boti",
      "name": "Special Malai Boti",
      "price": 1499,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 18,
      "badge": "Most Popular",
      "imageUri": "https://images.unsplash.com/photo-1604908176997-125f25cc6f3d?w=800&q=80",
      "description": "Mouth melting chicken chunks marinated with thick dairy cream, cheese and mild white pepper",
      "variants": [
        {
          "name": "10 PCS",
          "price": 1499
        }
      ]
    },
    {
      "id": "slt-bbq-tandoori-boti",
      "name": "Chicken Tandoori Boti with Bone",
      "price": 1499,
      "category": "BBQ",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 22,
      "imageUri": "https://images.unsplash.com/photo-1527477378378-0c6f50529d33?w=800&q=80",
      "description": "Traditional bone-in chicken cuts marinated in vibrant red tandoori spices and charred on coals",
      "variants": [
        {
          "name": "10 PCS",
          "price": 1499
        }
      ]
    },
    {
      "id": "slt-bir-mutton-biryani",
      "name": "Sultan Special Mutton Biryani",
      "price": 1499,
      "category": "Biryani",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 15,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?w=800&q=80",
      "description": "Topped with Cashew Nuts & Brown Onion"
    },
    {
      "id": "slt-bir-chicken-biryani",
      "name": "Sultan Special Chicken Biryani",
      "price": 1199,
      "category": "Biryani",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 15,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1589302168068-964664d93dc0?w=800&q=80",
      "description": "Topped with Cashew Nuts & Brown Onion"
    },
    {
      "id": "slt-dal-makhni",
      "name": "Shahi Daal Makhni",
      "price": 1499,
      "category": "Daal",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 15,
      "badge": "Royal Daal",
      "imageUri": "https://images.unsplash.com/photo-1546833999-b9f581a1996d?w=800&q=80",
      "description": "Rich and creamy blend of lentils, slow-cooked with aromatic spices, butter, and fresh cream"
    },
    {
      "id": "slt-hnd-white-handi",
      "name": "Chicken Makhni Special White Handi",
      "price": 1399,
      "category": "Pakistani - Handi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 22,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1585937421612-70a008356fbe?w=800&q=80",
      "description": "Velvety smooth boneless chicken cooked in pure dairy butter, cream, almonds and white pepper",
      "variants": [
        {
          "name": "Half",
          "price": 1399
        },
        {
          "name": "Full",
          "price": 2199
        }
      ]
    },
    {
      "id": "slt-hnd-shahjahani",
      "name": "Shahjahani Handi",
      "price": 1299,
      "category": "Pakistani - Handi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 22,
      "imageUri": "https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=800&q=80",
      "description": "Royal Mughal feast handi simmered with saffron, roasted nuts, yogurt and golden spices",
      "variants": [
        {
          "name": "Half",
          "price": 1299
        },
        {
          "name": "Full",
          "price": 2199
        }
      ]
    },
    {
      "id": "slt-hnd-patiala",
      "name": "Patiala Handi",
      "price": 1299,
      "category": "Pakistani - Handi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 22,
      "imageUri": "https://images.unsplash.com/photo-1545247181-516773cae754?w=800&q=80",
      "description": "Punjabi Patiala style spiced chicken handi with rich onion-tomato masala and butter",
      "variants": [
        {
          "name": "Half",
          "price": 1299
        },
        {
          "name": "Full",
          "price": 2199
        }
      ]
    },
    {
      "id": "slt-hnd-ginger",
      "name": "Chicken Ginger Handi",
      "price": 1199,
      "category": "Pakistani - Handi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1589302168068-964664d93dc0?w=800&q=80",
      "description": "Boneless chicken prepared with generous fresh ginger juliennes and aromatic crushed spices",
      "variants": [
        {
          "name": "Half",
          "price": 1199
        },
        {
          "name": "Full",
          "price": 2099
        }
      ]
    },
    {
      "id": "slt-hnd-jalfrezi",
      "name": "Jalfrezi Handi",
      "price": 1199,
      "category": "Pakistani - Handi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1563245372-f21724e3856d?w=800&q=80",
      "description": "Stir-cooked chicken handi tossed with crunchy bell peppers, fresh tomatoes and sweet onions",
      "variants": [
        {
          "name": "Half",
          "price": 1199
        },
        {
          "name": "Full",
          "price": 2099
        }
      ]
    },
    {
      "id": "slt-hnd-lahori",
      "name": "Lahori Chicken Handi",
      "price": 1199,
      "category": "Pakistani - Handi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1585937421612-70a008356fbe?w=800&q=80",
      "description": "Classic Lahori food street recipe cooked with freshly ground garam masala in clay pot",
      "variants": [
        {
          "name": "Half",
          "price": 1199
        },
        {
          "name": "Full",
          "price": 2099
        }
      ]
    },
    {
      "id": "slt-krh-sultan-mutton-white",
      "name": "Sultan Special Mutton Makhni White Karahi",
      "price": 2399,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 35,
      "badge": "Chef Special",
      "imageUri": "https://images.unsplash.com/photo-1545247181-516773cae754?w=800&q=80",
      "description": "Tender mountain mutton cooked in cast iron wok with fresh cream, butter, green chilies and white pepper",
      "variants": [
        {
          "name": "Half",
          "price": 2399
        },
        {
          "name": "Full",
          "price": 4499
        }
      ]
    },
    {
      "id": "slt-krh-mutton",
      "name": "Mutton Karahi",
      "price": 2299,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 35,
      "imageUri": "https://images.unsplash.com/photo-1589302168068-964664d93dc0?w=800&q=80",
      "description": "Fresh tender mutton cuts braised in ripe red tomatoes, ginger slivers and desi ghee",
      "variants": [
        {
          "name": "Half",
          "price": 2299
        },
        {
          "name": "Full",
          "price": 4299
        }
      ]
    },
    {
      "id": "slt-krh-mutton-shanwari",
      "name": "Mutton Shanwari",
      "price": 2299,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 35,
      "badge": "Shinwari Authentic",
      "imageUri": "https://images.unsplash.com/photo-1545247181-516773cae754?w=800&q=80",
      "description": "Traditional Khyber tribal recipe prepared only with fresh tomatoes, salt and animal fat",
      "variants": [
        {
          "name": "Half",
          "price": 2299
        },
        {
          "name": "Full",
          "price": 4299
        }
      ]
    },
    {
      "id": "slt-krh-dumba",
      "name": "Dumba Karahi",
      "price": 2399,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 35,
      "imageUri": "https://images.unsplash.com/photo-1544025162-d76694265947?w=800&q=80",
      "description": "Succulent sheep tail fat lamb prepared in classic wok with pure salt and ripe tomatoes",
      "variants": [
        {
          "name": "Half",
          "price": 2399
        },
        {
          "name": "Full",
          "price": 4499
        }
      ]
    },
    {
      "id": "slt-krh-dumba-shanwari",
      "name": "Dumba Shanwari",
      "price": 2399,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 35,
      "badge": "Tribal Classic",
      "imageUri": "https://images.unsplash.com/photo-1545247181-516773cae754?w=800&q=80",
      "description": "Authentic Shinwari style dumba lamb, slow seared with tomatoes and mild green peppers",
      "variants": [
        {
          "name": "Half",
          "price": 2399
        },
        {
          "name": "Full",
          "price": 4499
        }
      ]
    },
    {
      "id": "slt-krh-desi-murgh",
      "name": "Desi Murgh Karahi",
      "price": 1599,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 30,
      "badge": "Organic Desi",
      "imageUri": "https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=800&q=80",
      "description": "Country chicken slow-cooked in pure desi ghee with crushed coriander and farm tomatoes",
      "variants": [
        {
          "name": "Half",
          "price": 1599
        },
        {
          "name": "Full",
          "price": 2999
        }
      ]
    },
    {
      "id": "slt-krh-white-chicken",
      "name": "Special White Chicken Karahi",
      "price": 1399,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 25,
      "imageUri": "https://images.unsplash.com/photo-1585937421612-70a008356fbe?w=800&q=80",
      "description": "Chicken pieces cooked without red spices, bathed in cream, butter and cracked black pepper",
      "variants": [
        {
          "name": "Half",
          "price": 1399
        },
        {
          "name": "Full",
          "price": 2299
        }
      ]
    },
    {
      "id": "slt-krh-lahori-chicken",
      "name": "Lahori Chicken Karahi",
      "price": 1299,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 25,
      "imageUri": "https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=800&q=80",
      "description": "Food street favorite with punchy tomatoes, fresh garlic and aromatic ground spices",
      "variants": [
        {
          "name": "Half",
          "price": 1299
        },
        {
          "name": "Full",
          "price": 2099
        }
      ]
    },
    {
      "id": "slt-krh-special-chicken",
      "name": "Special Chicken Karahi",
      "price": 1199,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 22,
      "imageUri": "https://images.unsplash.com/photo-1585937421612-70a008356fbe?w=800&q=80",
      "description": "Chef's signature chicken karahi bursting with robust ginger and roasted cumin aroma",
      "variants": [
        {
          "name": "Half",
          "price": 1199
        },
        {
          "name": "Full",
          "price": 2099
        }
      ]
    },
    {
      "id": "slt-krh-addon-makhan",
      "name": "Extra Add-on: 200g Makhan",
      "price": 700,
      "category": "Pakistani - Karahi",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 2,
      "imageUri": "https://images.unsplash.com/photo-1589985270826-4b7bb135bc9d?w=800&q=80",
      "description": "200g pure desi makhan dollop for extra richness in your Karahi or Handi"
    },
    {
      "id": "slt-mnd-lahm",
      "name": "Lahm Mandi",
      "price": 5499,
      "category": "Mandi Platter",
      "region": "Arabic",
      "station": "main",
      "prepTimeMin": 25,
      "badge": "Royal Arabic",
      "imageUri": "https://images.unsplash.com/photo-1544025162-d76694265947?w=800&q=80",
      "description": "Juicy grilled mutton Turkish kabab, special Mandi rice, grilled vegetables, boiled eggs, Mandi & garlic sauces, dry nuts"
    },
    {
      "id": "slt-mnd-fish",
      "name": "Fish Mandi",
      "price": 3399,
      "category": "Mandi Platter",
      "region": "Arabic",
      "station": "main",
      "prepTimeMin": 22,
      "imageUri": "https://images.unsplash.com/photo-1519708227418-c8fd9a32b7a2?w=800&q=80",
      "description": "Juicy grilled Fish Turkish kabab, special Mandi rice, grilled vegetables, boiled eggs, Mandi & garlic sauces, dry nuts"
    },
    {
      "id": "slt-mnd-dajaj",
      "name": "Dajaj Mandi",
      "price": 3199,
      "category": "Mandi Platter",
      "region": "Arabic",
      "station": "main",
      "prepTimeMin": 22,
      "imageUri": "https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?w=800&q=80",
      "description": "Juicy grilled Chicken Turkish kabab, special Mandi rice, grilled vegetables, boiled eggs, Mandi & garlic sauces, dry nuts"
    },
    {
      "id": "slt-mnd-lahm-kuzzu",
      "name": "Lahm Kuzzu",
      "price": 2399,
      "category": "Mandi Platter",
      "region": "Arabic",
      "station": "main",
      "prepTimeMin": 20,
      "imageUri": "https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?w=800&q=80",
      "description": "Signature Mandi Rice, Topped on Mutton, Brown Onion, Cashew Nuts, Served with Kuzzu Yakhni"
    },
    {
      "id": "slt-plt-chicken-bbq-mix",
      "name": "Chicken BBQ Mix Platter",
      "price": 2999,
      "category": "Special Platters",
      "region": "BBQ",
      "station": "main",
      "prepTimeMin": 25,
      "badge": "Serving 2-3",
      "isDeal": true,
      "imageUri": "https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=800&q=80",
      "description": "Serving: 02-03 Persons | Includes: Chicken Tandoori Boti 3 pcs, Fish Tikka 3 pcs, Chicken Malai Boti 3 pcs, Chicken Haryali Boti 3 pcs, Chicken Turkish Kabab 2 pcs, Sheeshtok 3 pcs, Grilled Vegetables, Special BBQ Sauce, Green Mint Sauce"
    },
    {
      "id": "slt-plt-king-sultan",
      "name": "King Sultan Platter",
      "price": 12999,
      "category": "Special Platters",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 35,
      "badge": "Serving 10-12",
      "isDeal": true,
      "imageUri": "https://images.unsplash.com/photo-1544025162-d76694265947?w=800&q=80",
      "description": "Serving: 10-12 Persons | Includes: Mix Mutton Turkish 750g, Chicken Turkish Kabab 2 pcs, Fish Tikka 10 pcs, Mutton Kabab 4 pcs, Kastoori Boti 10 pcs, Special Malai Boti 10 pcs, Tandoori Boti 10 pcs, Haryali Boti 10 pcs, Chicken Kabab 4 pcs, Mandi Rice, Boiled Eggs, Vegetables with Sweet Garnish, Zeera Raita, BBQ Sauce, Mint Sauce"
    },
    {
      "id": "slt-plt-grand-sultan",
      "name": "Grand Sultan Platter",
      "price": 59999,
      "category": "Special Platters",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 60,
      "badge": "Emperor Feast (22-25)",
      "isDeal": true,
      "imageUri": "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800&q=80",
      "description": "Serving: 22-25 Persons | Includes: Grilled Tender Juicy Full Goat, Mutton Kabab, Chicken Turkish Kabab, Dajaj Mandi, Pome Boti, Malai Boti, Haryali Boti, Cashew Nut, Almond, Black Raisins, Bread Crouton, Turkish Bread, Grilled Vegetables, Roasted Potatoes, Sweet Garnish, Fries, Mandi Rice, Hummus, Kachumbar Salad, Thoam Sauce, Mandi Sauce, Mint Sauce, BBQ Sauce, Boiled Eggs"
    },
    {
      "id": "slt-tan-mix-basket",
      "name": "Mix Basket",
      "price": 550,
      "category": "Tandoor",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1601050690597-df0568f70950?w=800&q=80",
      "description": "Assorted tandoor basket featuring Roghni, Garlic, Kalonji and Cheese naan"
    },
    {
      "id": "slt-tan-cheese-naan",
      "name": "Cheese Naan",
      "price": 490,
      "category": "Tandoor",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1626082927389-6cd097cdc6ec?w=800&q=80",
      "description": "Fresh clay oven baked naan oozing with melted mozzarella cheese"
    },
    {
      "id": "slt-tan-kalonji-naan",
      "name": "Kalonji Naan",
      "price": 170,
      "category": "Tandoor",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1601050690597-df0568f70950?w=800&q=80",
      "description": "Fluffy leavened flatbread sprinkled with nigella seeds (kalonji)"
    },
    {
      "id": "slt-tan-desi-ghee-paratha",
      "name": "Desi Ghee Paratha",
      "price": 160,
      "category": "Tandoor",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1589301760014-d929f3979dbc?w=800&q=80",
      "description": "Flaky layered golden paratha griddled with pure fragrant desi ghee"
    },
    {
      "id": "slt-tan-garlic-naan",
      "name": "Garlic Naan",
      "price": 110,
      "category": "Tandoor",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1601050690597-df0568f70950?w=800&q=80",
      "description": "Tandoori naan topped with roasted garlic bits and fresh butter"
    },
    {
      "id": "slt-tan-roghni-naan",
      "name": "Roghni Naan",
      "price": 90,
      "category": "Tandoor",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1601050690597-df0568f70950?w=800&q=80",
      "description": "Traditional soft royal naan glazed with sesame seeds and milk wash"
    },
    {
      "id": "slt-tan-plain-roti",
      "name": "Plain Roti",
      "price": 60,
      "category": "Tandoor",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1565557623262-b51c2513a641?w=800&q=80",
      "description": "Whole wheat freshly slapped tandoor roti (Per Head)"
    },
    {
      "id": "slt-sau-mint",
      "name": "Mint Sauce",
      "price": 150,
      "category": "Sauces",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 3,
      "imageUri": "https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?w=800&q=80",
      "description": "Fresh crushed garden mint and green chili yogurt sauce"
    },
    {
      "id": "slt-sau-zeera-raita",
      "name": "Zeera Raita",
      "price": 150,
      "category": "Sauces",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 3,
      "imageUri": "https://images.unsplash.com/photo-1540420773420-3366772f4999?w=800&q=80",
      "description": "Creamy whipped yogurt seasoned with roasted cumin and rock salt"
    },
    {
      "id": "slt-sau-imli",
      "name": "Imli Sauce",
      "price": 150,
      "category": "Sauces",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 3,
      "imageUri": "https://images.unsplash.com/photo-1541518763669-27fef04b14ea?w=800&q=80",
      "description": "Sweet and tangy slow-simmered tamarind dip infused with spices"
    },
    {
      "id": "slt-des-choc-brownie",
      "name": "Chocolate Hot Brownie",
      "price": 899,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=800&q=80",
      "description": "Served with ice cream"
    },
    {
      "id": "slt-des-lotus-cheesecake",
      "name": "Lotus Cheesecake",
      "price": 899,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 6,
      "badge": "Popular",
      "imageUri": "https://images.unsplash.com/photo-1533134242443-d4fd215305ad?w=800&q=80",
      "description": "New York baked cheesecake topped with Lotus spread & Lotus biscuit"
    },
    {
      "id": "slt-des-hot-skillet-brownie",
      "name": "Hot Skillet Brownie",
      "price": 899,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 10,
      "imageUri": "https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=800&q=80",
      "description": "Hot skillet brownie with ice cream on top, served on hot chocolate sizzling"
    },
    {
      "id": "slt-des-melting-moment",
      "name": "Melting Moment",
      "price": 899,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1587314168485-3236d6710814?w=800&q=80",
      "description": "Rich melt-in-the-mouth buttery pastry layered with creamy goodness"
    },
    {
      "id": "slt-des-kunafa",
      "name": "Kunafa",
      "price": 899,
      "category": "Bakery & Desserts",
      "region": "Turkish",
      "station": "main",
      "prepTimeMin": 14,
      "badge": "Royal Dessert",
      "imageUri": "https://images.unsplash.com/photo-1579954115545-a95591f28bfc?w=800&q=80",
      "description": "Crunchy golden spun kataifi pastry filled with sweet cheese, orange blossom syrup & pistachios"
    },
    {
      "id": "slt-des-molten-lava",
      "name": "Molten Lava",
      "price": 799,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 10,
      "imageUri": "https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=800&q=80",
      "description": "Moist chocolate hot sauce with vanilla ice cream"
    },
    {
      "id": "slt-des-three-milk-cake",
      "name": "Three Milk Cake",
      "price": 799,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1578985545062-69928b1d9587?w=800&q=80",
      "description": "Vanilla sponge dipped in special milky sauce sprinkled with Lotus biscuit"
    },
    {
      "id": "slt-des-bread-pudding",
      "name": "Bread Pudding",
      "price": 699,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1587314168485-3236d6710814?w=800&q=80",
      "description": "Pleasantly milky baked bread with caramel sauce, served with ice cream topped on sugar crumb"
    },
    {
      "id": "slt-des-red-velvet",
      "name": "Red Velvet Cake/Slice",
      "price": 699,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1586985289688-ca3cf47d3e6e?w=800&q=80",
      "description": "Moist red cocoa sponge layered with smooth, tangy cream cheese frosting"
    },
    {
      "id": "slt-des-nutella-brownie",
      "name": "Nutella Brownie",
      "price": 699,
      "category": "Bakery & Desserts",
      "region": "Bakery & Desserts",
      "station": "main",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=800&q=80",
      "description": "Rich, fudgy chocolate brownie swirled with creamy Nutella"
    },
    {
      "id": "slt-des-shahi-kheer",
      "name": "Shahi Kheer",
      "price": 499,
      "category": "Bakery & Desserts",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1541781774459-bb2af2f05b55?w=800&q=80",
      "description": "Slow-reduced aromatic basmati rice pudding topped with cardamom, kewra and slivered nuts"
    },
    {
      "id": "slt-des-gulab-jamun",
      "name": "Hot Gulab Jamun",
      "price": 299,
      "category": "Bakery & Desserts",
      "region": "Pakistani",
      "station": "main",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1541781774459-bb2af2f05b55?w=800&q=80",
      "description": "Soft khoya dumplings dipped in hot green cardamom and saffron rose syrup"
    },
    {
      "id": "slt-bev-cappuccino",
      "name": "Cappuccino",
      "price": 599,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1534778101976-62847782c213?w=800&q=80",
      "description": "Espresso shot topped with steamed milk and thick micro-foam dusted with cocoa"
    },
    {
      "id": "slt-bev-latte",
      "name": "Latte",
      "price": 599,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1570968915860-54d5c301fa9f?w=800&q=80",
      "description": "Smooth double shot of espresso balanced with silky steamed dairy milk"
    },
    {
      "id": "slt-bev-cafe-mocha",
      "name": "Cafe Mocha",
      "price": 599,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1578314675249-a6910f80cc4e?w=800&q=80",
      "description": "Rich espresso combined with Belgian dark chocolate and velvety steamed milk"
    },
    {
      "id": "slt-bev-caramel-latte",
      "name": "Caramel Latte",
      "price": 599,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1570968915860-54d5c301fa9f?w=800&q=80",
      "description": "Steamed latte infused with buttery sweet caramel syrup and drizzle"
    },
    {
      "id": "slt-bev-irish-latte",
      "name": "Irish Latte",
      "price": 599,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=800&q=80",
      "description": "Warm espresso latte flavored with non-alcoholic aromatic Irish cream essence"
    },
    {
      "id": "slt-bev-french-vanilla-latte",
      "name": "French Vanilla Latte",
      "price": 599,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1570968915860-54d5c301fa9f?w=800&q=80",
      "description": "Classic latte infused with rich French vanilla bean syrup"
    },
    {
      "id": "slt-bev-hazelnut-latte",
      "name": "Hazelnut Latte",
      "price": 599,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1570968915860-54d5c301fa9f?w=800&q=80",
      "description": "Fragrant espresso latte blended with roasted nutty hazelnut syrup"
    },
    {
      "id": "slt-bev-hot-chocolate",
      "name": "Hot Chocolate",
      "price": 599,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1542990253-0d0f5be5f0ed?w=800&q=80",
      "description": "Indulgent melted cocoa and milk topped with whipped froth"
    },
    {
      "id": "slt-bev-americano",
      "name": "Americano",
      "price": 499,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=800&q=80",
      "description": "Double espresso shots lengthened with pure piping hot water for a crisp finish"
    },
    {
      "id": "slt-bev-espresso",
      "name": "Espresso",
      "price": 350,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 4,
      "imageUri": "https://images.unsplash.com/photo-1510591509098-f4fdc6d0ff04?w=800&q=80",
      "description": "Intense, concentrated shot of pure dark roast coffee with golden crema"
    },
    {
      "id": "slt-bev-karak-tea",
      "name": "Karak Tea",
      "price": 199,
      "category": "Hot Coffee & Tea",
      "region": "Pakistani",
      "station": "juice",
      "prepTimeMin": 6,
      "badge": "Desi Favorite",
      "imageUri": "https://images.unsplash.com/photo-1576092768241-dec231879fc3?w=800&q=80",
      "description": "Strong, slow-brewed tea simmered with milk, cardamom and caramelized sugar"
    },
    {
      "id": "slt-bev-green-tea",
      "name": "Green Tea",
      "price": 149,
      "category": "Hot Coffee & Tea",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1576092768241-dec231879fc3?w=800&q=80",
      "description": "Soothing brewed green tea infused with whole cardamom and mint"
    },
    {
      "id": "slt-ice-caramel-frappe",
      "name": "Caramel Frappe",
      "price": 599,
      "category": "Ice Coffee",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=800&q=80",
      "description": "Chilled blended coffee frappe swirled with caramel and topped with whipped cream"
    },
    {
      "id": "slt-ice-mocha-frappe",
      "name": "Mocha Frappe",
      "price": 599,
      "category": "Ice Coffee",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=800&q=80",
      "description": "Blended iced espresso and chocolate topped with chocolate drizzle"
    },
    {
      "id": "slt-ice-spanish-latte",
      "name": "Spanish Latte",
      "price": 499,
      "category": "Ice Coffee",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "badge": "Trending",
      "imageUri": "https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=800&q=80",
      "description": "Iced espresso poured over sweetened condensed milk and cold fresh milk"
    },
    {
      "id": "slt-ice-caramel-coffee",
      "name": "Caramel Ice Coffee",
      "price": 499,
      "category": "Ice Coffee",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=800&q=80",
      "description": "Cold brewed espresso served over crystal ice cubes with caramel syrup"
    },
    {
      "id": "slt-ice-irish-coffee",
      "name": "Irish Ice Coffee",
      "price": 499,
      "category": "Ice Coffee",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=800&q=80",
      "description": "Refreshing cold coffee with rich non-alcoholic Irish cream infusion"
    },
    {
      "id": "slt-ice-vanilla-coffee",
      "name": "French Vanilla Ice Coffee",
      "price": 499,
      "category": "Ice Coffee",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=800&q=80",
      "description": "Crisp iced coffee sweetened with fragrant French vanilla bean"
    },
    {
      "id": "slt-ice-hazelnut-coffee",
      "name": "Hazelnut Ice Coffee",
      "price": 499,
      "category": "Ice Coffee",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=800&q=80",
      "description": "Nutty roasted hazelnut cold coffee served chilled over ice"
    },
    {
      "id": "slt-mck-pina-colada",
      "name": "Pina Colada",
      "price": 599,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "badge": "Popular",
      "imageUri": "https://images.unsplash.com/photo-1544145945-f90425340c7e?w=800&q=80",
      "description": "Tropical blend of fresh pineapple juice and rich coconut cream served over ice"
    },
    {
      "id": "slt-mck-strawberry-colada",
      "name": "Strawberry Colada",
      "price": 599,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=800&q=80",
      "description": "Sweet wild strawberries blended with coconut cream and pineapple juice"
    },
    {
      "id": "slt-mck-guava-mint",
      "name": "Guava Mint Chiller",
      "price": 499,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 6,
      "imageUri": "https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?w=800&q=80",
      "description": "Pink guava juice paired with freshly crushed garden mint and lemon"
    },
    {
      "id": "slt-mck-mint-margarita",
      "name": "Mint Margarita",
      "price": 399,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 5,
      "badge": "Signature Cooler",
      "imageUri": "https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?w=800&q=80",
      "description": "Ice-cold crushed mint leaves, fresh lime juice and sparkling soda"
    },
    {
      "id": "slt-mck-strawberry-margarita",
      "name": "Strawberry Margarita",
      "price": 399,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=800&q=80",
      "description": "Zesty crushed strawberries with Persian lime and sparkling soda"
    },
    {
      "id": "slt-mck-blueberry-lagoon",
      "name": "Blueberry Lagoon",
      "price": 399,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1544145945-f90425340c7e?w=800&q=80",
      "description": "Electric blue curacao flavor with wild blueberries, lime and soda"
    },
    {
      "id": "slt-mck-mint-mojito",
      "name": "Mint Mojito",
      "price": 399,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=800&q=80",
      "description": "Cuban style muddled fresh mint leaves, brown cane sugar, lime and club soda"
    },
    {
      "id": "slt-mck-strawberry-mojito",
      "name": "Strawberry Mojito",
      "price": 399,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 5,
      "imageUri": "https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=800&q=80",
      "description": "Muddled fresh strawberries with wild mint, lime wheels and sparkling fizz"
    },
    {
      "id": "slt-mck-fresh-lime",
      "name": "Fresh Lime",
      "price": 299,
      "category": "Mocktail",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 4,
      "imageUri": "https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?w=800&q=80",
      "description": "Freshly squeezed Persian lime with salt or sweet syrup topped with sparkling soda"
    },
    {
      "id": "slt-crm-shake",
      "name": "Ice Cream Shake",
      "price": 499,
      "category": "Ice Cream",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 8,
      "imageUri": "https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=800&q=80",
      "description": "Thick creamy dairy milkshake prepared with your choice of premium ice cream flavor",
      "variants": [
        {
          "name": "Chocolate",
          "price": 499
        },
        {
          "name": "Mango",
          "price": 499
        },
        {
          "name": "Caramel",
          "price": 499
        },
        {
          "name": "Vanilla",
          "price": 499
        },
        {
          "name": "Strawberry",
          "price": 499
        },
        {
          "name": "Pistachio",
          "price": 499
        }
      ]
    },
    {
      "id": "slt-crm-scoop",
      "name": "Ice Cream Scoop",
      "price": 250,
      "category": "Ice Cream",
      "region": "Bakery & Desserts",
      "station": "juice",
      "prepTimeMin": 3,
      "imageUri": "https://images.unsplash.com/photo-1563805042-7684c019e1cb?w=800&q=80",
      "description": "Single scoop of artisan ice cream served in cup or cone",
      "variants": [
        {
          "name": "Chocolate",
          "price": 250
        },
        {
          "name": "Mango",
          "price": 250
        },
        {
          "name": "Caramel",
          "price": 250
        },
        {
          "name": "Vanilla",
          "price": 250
        },
        {
          "name": "Strawberry",
          "price": 250
        },
        {
          "name": "Pistachio",
          "price": 250
        }
      ]
    },
    {
      "id": "slt-drk-soft-drink",
      "name": "Soft Drink",
      "price": 150,
      "category": "Cold Drinks & Water",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 2,
      "imageUri": "https://images.unsplash.com/photo-1622483767028-3f66f32aef97?w=800&q=80",
      "description": "Chilled soft drink selection (Coke, Sprite, Fanta, Dew)",
      "variants": [
        {
          "name": "Tin",
          "price": 150
        },
        {
          "name": "1.5 Ltr",
          "price": 250
        }
      ]
    },
    {
      "id": "slt-drk-water",
      "name": "Water",
      "price": 70,
      "category": "Cold Drinks & Water",
      "region": "Beverages",
      "station": "juice",
      "prepTimeMin": 2,
      "imageUri": "https://images.unsplash.com/photo-1548839140-29a749e1bc4e?w=800&q=80",
      "description": "Pure mineral spring water bottle",
      "variants": [
        {
          "name": "Small",
          "price": 70
        },
        {
          "name": "Large",
          "price": 120
        }
      ]
    }
  ],
  categories: [
    "All",
    "Salad",
    "Appetizers",
    "Soup",
    "Continental",
    "Chinese",
    "Pizza",
    "Fast Food",
    "Broast",
    "Turkish Cuisine",
    "BBQ",
    "Biryani",
    "Daal",
    "Pakistani - Handi",
    "Pakistani - Karahi",
    "Mandi Platter",
    "Special Platters",
    "Tandoor",
    "Sauces",
    "Bakery & Desserts",
    "Hot Coffee & Tea",
    "Ice Coffee",
    "Mocktail",
    "Ice Cream",
    "Cold Drinks & Water"
  ],
  zones: ['Ground Floor', 'Rooftop', 'Family Floor', 'Party Hall'],
  regions: ['Pakistani', 'Chinese', 'Continental', 'Arabic', 'Turkish', 'Fast Food', 'Italian'],
  staff: [
    { id: 'st-master', hasSystemAccess: true, username: 'master', name: 'Master Admin', phone: '+92 300 0000001', role: 'Admin', customRoleId: 'role-admin', pin: '0000', status: 'Active', shift: 'Morning', joinedDate: '2025-01-01', designation: 'Master System Owner (Independent)' },
    { id: 'st-kds', hasSystemAccess: true, username: 'kds', name: 'KDS', phone: '', role: 'Kitchen', customRoleId: 'role-kitchen', pin: '1113', status: 'Active', shift: 'Morning', joinedDate: '2026-01-01', designation: 'Kitchen Display System (KDS)' },
    // Kitchen & Production Staff (23 Employees)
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
    // Management, Floor, Service & Bar Staff (30 Employees)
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
  ],
  reservations: [],
  inventory: [],
  stockMovements: [],
  expenses: [],
  feedback: [],
  feedbacks: [],
  unavailableItemIds: [],
  suppliers: [],
  purchaseOrders: [],
  supplierPayments: [],
  customerLedgerEntries: [],
  recipes: [],
  kitchenSessions: [],
  kitchenConsumption: [],
  kitchenManualUsage: [],
  kitchenCash: [],
  shifts: [],
  activeShiftId: null,
  attendance: [],
  salaryPayments: [],
  staffLedgerEntries: [],
  salesReturns: [],
  assets: [],
  damageRecords: [],
  journalEntries: [],
  customChartAccounts: [],
  activeStaffSessions: [],
  revokedSessions: {},
  revokedDeviceIds: {},
  forceLogoutAll: null,
  chillerHandovers: [],
  settledTicketIds: [],
  kotSequenceState: {
    shiftId: null,
    shiftStartedAt: 0,
    kitchenSeq: 0,
    juiceSeq: 0,
    ledger: { main: [], juice: [] },
  },
};

const LEGACY_DUMMY_TABLE_IDS = new Set([
  '1', '2', '3', '4', '5',
  't1791104164902', 't1791106748755', 't1791106748755_g02', 't1791106748756', 'tGF04', 'tGF05', 'tGF06', 't1791106748757', 'tGF08', 'tGF09', 'tGF10',
  't1791106748758', 'tF102', 'tF103', 'tF104', 't1791106748759', 'tF106', 'tF107', 'tF108', 't1791106748760', 'tF110',
  'tF201', 'tF202', 'tF203', 't1791106748761', 'tF205', 'tF206', 'tF207', 't1791106748762',
  'tF301', 'tF302', 'tF303', 't1791106748763', 'tF305', 'tF306',
  'f1-t1', 'f1-t2', 'f1-c1', 'f1-c2', 'f1-m1', 'f1-m2', 'f1-m3', 'f1-m4',
  'f2-t1', 'f2-c1', 'f2-m1', 'f3-t1', 'f3-c1', 'f3-m1',
  'rt-1', 'rt-2', 'rt-3',
  't1795334746673', 't1795334778313', 't1795334856073', 't1795334998297',
  't1795158237847', 't1795159429043-2t7b6', 't1795159429046-z2vez',
  't-1795517837788-0-terq', 't-1795517837788-1-tikf', 't-1795517837788-2-caho', 't-1795517837788-3-l21n', 't-1795517837788-4-hhqq', 't-1795517837788-5-myy6', 't-1795517837788-6-19k3'
]);
const LEGACY_DUMMY_FLOOR_IDS = new Set(['fl-1f', 'fl-2f', 'fl-3f']);
const LEGACY_DUMMY_FLOOR_NAMES = new Set(['1st floor', '2nd floor', '3rd floor']);
function isLegacyDummyFloor(f) {
  if (!f) return true;
  if (f.id && LEGACY_DUMMY_FLOOR_IDS.has(String(f.id).trim())) return true;
  const nm = String(f.name || f || '').trim().toLowerCase();
  return LEGACY_DUMMY_FLOOR_NAMES.has(nm);
}
function isLegacyDummyTable(t) {
  if (!t || !t.id) return true;
  if (LEGACY_DUMMY_TABLE_IDS.has(String(t.id).trim())) return true;
  const fl = String(t.floor || t.zone || '').trim().toLowerCase();
  if (LEGACY_DUMMY_FLOOR_NAMES.has(fl)) return true;
  return false;
}

const LEGACY_DUMMY_IDS = new Set([
  'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10',
  'm11', 'm12', 'm13', 'm14', 'm15', 'm16', 'm17', 'm18', 'm19',
  'deal1', 'deal2', 'm-zain', 'm-shahi-handi', 'm-beef-karahi', 'm-chicken-cheese'
]);
const LEGACY_DUMMY_NAMES = new Set([
  'sultan seekh kebab', 'desi murgh karahi', 'hummus with warm pita', 'royal turkish kunafa',
  'fresh mint margarita', 'fajita supreme pizza', 'smoked mutton ribs', 'sultan dum biryani',
  'grand sultan angus burger', 'cheesy truffle fries', 'choco molten lava cake', 'mango kulfa shake',
  'sultan special roghni naan', 'mutton shinwari karahi', 'chicken manchurian & egg fried rice',
  'chicken chowmein classic', 'hot & sour chicken soup', 'grilled chicken alfredo pasta',
  'crispy fish & chips', 'sultan family feast (4-5 persons)', 'royal couple platter (2 persons)',
  'zain dish', 'sultan shahi handi', 'beef karahii', 'chicken cheese'
]);
function isLegacyDummyDish(m) {
  if (!m) return true;
  const id = String(m.id || '').trim().toLowerCase();
  if (id && (LEGACY_DUMMY_IDS.has(id) || id.startsWith('kf-'))) return true;
  return false;
}

// Backup directory & crash-safe live mirror + OS-level Master Database Vault outside Git (immune to git pull / reset / folder changes!)
const BACKUP_DIR = path.join(__dirname, 'backups');
const LIVE_MIRROR_FILE = path.join(BACKUP_DIR, 'latest-live-state.json');
const VAULT_DIR = path.join(process.env.LOCALAPPDATA || 'C:\\SultanRestaurantData', 'SultanRestaurant', 'DatabaseVault');
const VAULT_DATA_FILE = path.join(VAULT_DIR, 'server-data.json');
const VAULT_BACKUP_DIR = path.join(VAULT_DIR, 'backups');
const VAULT_LIVE_MIRROR_FILE = path.join(VAULT_BACKUP_DIR, 'latest-live-state.json');

function isLegacyDummyInventoryId(id) {
  const s = String(id || '').trim();
  return /^inv\d+$/.test(s) || s.startsWith('invmuzolyg') || s.startsWith('inv-slt-');
}

function countNonAutoBeverageInventory(invArr) {
  if (!Array.isArray(invArr)) return 0;
  return invArr.filter((i) => i && i.id && !String(i.id).startsWith('inv-slt-') && !isLegacyDummyInventoryId(i.id)).length;
}

function findBestBackupSnapshot() {
  try {
    const candidates = [];
    for (const f of [
      VAULT_DATA_FILE,
      VAULT_LIVE_MIRROR_FILE,
      LIVE_MIRROR_FILE,
      path.join(__dirname, 'SultanRestaurant-App', 'server-data.json'),
      'C:\\SultanRestaurant\\server-data.json',
    ]) {
      if (f && fs.existsSync(f)) candidates.push(f);
    }
    for (const dir of [VAULT_BACKUP_DIR, BACKUP_DIR, 'C:\\SultanRestaurant\\backups']) {
      if (!dir || !fs.existsSync(dir)) continue;
      const files = fs.readdirSync(dir)
        .filter((f) => f.endsWith('.json') && f !== 'latest-live-state.json')
        .sort()
        .reverse();
      for (const f of files) {
        candidates.push(path.join(dir, f));
      }
    }
    let best = null;
    let bestScore = -1;
    const currentEpoch = Number(serverState?.inventoryResetEpoch || 0);
    for (const p of candidates) {
      try {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        const bakEpoch = Number(parsed.inventoryResetEpoch || 0);
        if (currentEpoch > 0 && bakEpoch < currentEpoch) continue;
        const rawInv = countNonAutoBeverageInventory(parsed.inventory);
        const cats = Array.isArray(parsed.inventoryCategories) ? parsed.inventoryCategories.length : 0;
        const movs = Array.isArray(parsed.stockMovements)
          ? parsed.stockMovements.filter((m) => m && !isLegacyDummyInventoryId(m.itemId)).length
          : 0;
        const sups = Array.isArray(parsed.suppliers) ? parsed.suppliers.length : 0;
        const pos = Array.isArray(parsed.purchaseOrders) ? parsed.purchaseOrders.length : 0;
        const exps = Array.isArray(parsed.expenses) ? parsed.expenses.length : 0;
        const asts = Array.isArray(parsed.assets) ? parsed.assets.length : 0;
        const invs = Array.isArray(parsed.invoices) ? parsed.invoices.length : 0;
        const customCatsBonus = Math.max(0, cats - 9) * 2000;
        const score = customCatsBonus + rawInv * 1000 + sups * 200 + pos * 150 + exps * 80 + asts * 100 + movs * 10 + invs;
        if (score > bestScore && (cats > 9 || rawInv > 0 || sups > 0 || pos > 0 || exps > 0 || asts > 0 || movs > 0 || invs > 0)) {
          bestScore = score;
          best = { path: p, state: parsed, rawInv, movs, cats };
        }
      } catch (_) { }
    }
    return best;
  } catch (_) {
    return null;
  }
}

const LEGACY_DUMMY_SEED_IDS = {
  staff: new Set(['st1', 'st2', 'st3', 'st4', 'st5', 'st6', 'st7', 'st-ot1', 'st-ot2', 'st-ot3', 'st-ot4', 'st-fm1', 'st-fm2', 'st-c1', 'st-c2', 'st1794730033364', 'st_mwzt2c0t_d2gp', 'st_mwz27g8m_l5qs', 'st_mx3e9ruy_pf2q']),
  inventory: new Set(Array.from({ length: 23 }, (_, i) => `inv${i + 1}`)),
  stockMovements: new Set(['mv-01', 'mv-02', 'mv-03', 'mv-04']),
  suppliers: new Set(['sup-1', 'sup-2', 'sup-3', 'sup-4', 'sup-5', 'sup-6', 'sup-7', 'sup-8', 'sup-9']),
  purchaseOrders: new Set(['po-101', 'po-102']),
  supplierPayments: new Set(['spay-1', 'spay-2']),
  assets: new Set(['ast-1', 'ast-2', 'ast-3', 'ast-4', 'ast-5', 'ast-6', 'ast-7', 'ast-8']),
  damageRecords: new Set(['dmg-1', 'dmg-2', 'dmg-3', 'dmg-4', 'dmg-5']),
  recipes: new Set(['rc-1', 'rc-2', 'rc-3', 'rc-4']),
  kitchenSessions: new Set(['ks-closed-today-morning', 'ks-active-evening', 'ksmwq3jvvu0ss8']),
  kitchenCash: new Set(['kcmuzovnon0cfk']),
  serviceRequests: new Set(['srmutr0a5h0c5b', 'srmutmt2cd0vq6']),
  kitchenManualUsage: new Set(['mu-1', 'mu-2', 'mu-3', 'mu-4']),
  customers: new Set(['c1', 'c2', 'c3', 'c4', 'c5']),
  feedbacks: new Set(['fb-1', 'fb-2']),
  reservations: new Set(['res-1']),
  attendance: new Set(Array.from({ length: 11 }, (_, i) => `att-${i + 1}`)),
  salaryPayments: new Set(['sal-101', 'sal-102', 'sal-103']),
  appUsers: new Set(['usr-1', 'usr-2']),
  appUserLogs: new Set(['log-1', 'log-2']),
};

function sanitizeIncomingSeedData(key, value) {
  if (!Array.isArray(value)) return value;
  const seedSet = LEGACY_DUMMY_SEED_IDS[key];
  if (key === 'staff') {
    const dummyNames = new Set(['junaid ahsan', 'ali khan', 'chef omar', 'order taker 1', 'order taker 2', 'order taker 3', 'order taker 4', 'sara ahmed', 'hamza malik', 'ali raza', 'tariq juice master', 'rashid mehmood', 'tariq javed', 'usman tariq', 'bilal hassan', 'rohan ali']);
    return value.filter((item) => {
      if (!item || !item.id) return false;
      if (item.id === 'st-master') return true;
      if (seedSet && seedSet.has(item.id)) return false;
      const nm = String(item.name || '').trim().toLowerCase();
      if (nm && dummyNames.has(nm)) return false;
      return true;
    });
  }
  if (key === 'inventory') {
    return value.filter((item) => item && item.id && !isLegacyDummyInventoryId(item.id));
  }
  if (key === 'stockMovements') {
    return value.filter(
      (item) => item && item.id && !seedSet?.has(item.id) && !isLegacyDummyInventoryId(item.itemId)
    );
  }
  if (seedSet) {
    return value.filter((item) => item && !seedSet.has(item.id));
  }
  if (key === 'shifts') {
    return value.filter((s) => {
      if (!s) return false;
      if (s.cashierName === 'Ali Khan' || s.cashierName === 'Sara Ahmed') return false;
      const note = (s.openingNotes || '').trim();
      if (
        note === 'Morning float issued: Rs. 5,000 in petty change.' ||
        note === 'Dinner rush shift. Rs. 8,000 float given to drawer.'
      ) {
        return false;
      }
      if (s.cashierName === 'Sara Ahmed' && s.systemTotalSales === 66250 && s.settledOrdersCount === 22) {
        return false;
      }
      return true;
    });
  }
  return value;
}

function mergeMissingOpsFromBackup(targetState, backupState) {
  if (!backupState || typeof backupState !== 'object') return false;
  let restored = false;
  const opsArrayKeys = [
    'inventoryCategories',
    'assetCategories',
    'expenseCategories',
    'inventory',
    'storageZones',
    'stockMovements',
    'chillerHandovers',
    'suppliers',
    'purchaseOrders',
    'supplierPayments',
    'expenses',
    'assets',
    'damageRecords',
    'recipes',
    'kitchenSessions',
    'kitchenConsumption',
    'kitchenManualUsage',
    'kitchenCash',
    'shifts',
    'serviceRequests',
    'invoices',
    'customers',
    'attendance',
    'salaryPayments',
    'staffLedgerEntries',
    'journalEntries',
    'customChartAccounts',
  ];
  for (const k of opsArrayKeys) {
    const cur = Array.isArray(targetState[k]) ? targetState[k] : [];
    const rawBak = Array.isArray(backupState[k]) ? backupState[k] : [];
    if (k === 'inventoryCategories' || k === 'assetCategories' || k === 'expenseCategories') {
      if (rawBak.length > cur.length) {
        const delCats = new Set(k === 'inventoryCategories' ? (targetState.deletedInventoryCategories || []) : []);
        const mergedCats = Array.from(new Set([...cur, ...rawBak])).filter((c) => c && !delCats.has(c));
        if (mergedCats.length > cur.length) {
          targetState[k] = mergedCats;
          restored = true;
        }
      }
      continue;
    }
    const deletedRecSetBak = new Set(Array.isArray(targetState.deletedRecordIds) ? targetState.deletedRecordIds : []);
    const seedSetBak = LEGACY_DUMMY_SEED_IDS[k];
    const bak = rawBak.filter((x) => {
      if (!x) return false;
      if (x.id && deletedRecSetBak.has(x.id)) return false;
      if (x.id && seedSetBak && seedSetBak.has(x.id)) return false;
      if (isLegacyDummyInventoryId(x.id) || isLegacyDummyInventoryId(x.itemId)) return false;
      if (/^po-10\d$|^ast-\d+$|^sup-\d+$|^mv-0\d$/.test(String(x.id || ''))) return false;
      if (k === 'shifts' && (x.cashierName === 'Ali Khan' || x.cashierName === 'Sara Ahmed')) return false;
      return true;
    });
    if (bak.length === 0) continue;
    if (k === 'inventory') {
      const curRaw = countNonAutoBeverageInventory(cur);
      const bakRaw = countNonAutoBeverageInventory(bak);
      if (cur.length === 0 || (curRaw === 0 && bakRaw > 0)) {
        const deletedSet = new Set(targetState.deletedInventoryIds || []);
        const map = new Map();
        for (const item of bak) {
          if (item && item.id && !deletedSet.has(item.id)) map.set(item.id, item);
        }
        for (const item of cur) {
          if (item && item.id && !deletedSet.has(item.id)) map.set(item.id, item);
        }
        targetState.inventory = Array.from(map.values());
        restored = true;
      }
    } else if (cur.length === 0 && bak.length > 0) {
      targetState[k] = bak;
      restored = true;
    }
  }
  return restored;
}

// Crash-safe corrupt-resistant multi-mirror state loader (survives sudden power loss mid-write)
function loadBestAvailableStateOnBoot() {
  const candidates = [
    DATA_FILE,
    LIVE_MIRROR_FILE,
    VAULT_DATA_FILE,
    VAULT_LIVE_MIRROR_FILE,
    'C:\\SultanRestaurant\\server-data.json',
    'C:\\Users\\Nizaam Digital Sol\\Desktop\\SultanRestaurant-App\\server-data.json',
  ];
  let bestObj = null;
  let bestSource = '';
  let bestScoreTs = -1;

  for (const fp of candidates) {
    try {
      if (!fp || !fs.existsSync(fp)) continue;
      const raw = fs.readFileSync(fp, 'utf8');
      if (!raw || raw.trim().length < 20) continue;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') continue;
      const hasCore = (Array.isArray(parsed.tables) && parsed.tables.length > 0) || (Array.isArray(parsed.menuItems) && parsed.menuItems.length > 0);
      if (!hasCore) continue;
      const ts = Number(parsed.lastUpdated || 0);
      const isPrimary = path.resolve(fp) === path.resolve(DATA_FILE);
      // Prefer newest valid snapshot; on equal timestamp prefer primary DATA_FILE
      if (!bestObj || ts > bestScoreTs || (ts === bestScoreTs && isPrimary)) {
        bestObj = parsed;
        bestScoreTs = ts;
        bestSource = fp;
      }
    } catch (_) { }
  }

  if (!bestObj) {
    const bestBak = findBestBackupSnapshot();
    if (bestBak && bestBak.state) {
      bestObj = bestBak.state;
      bestSource = bestBak.path;
    }
  }
  return { state: bestObj, source: bestSource };
}

// Load or create state (with automatic recovery from mirrors/vault/backups if power cut corrupted server-data.json!)
const recentPendingAllocations = new Map(); // ownerKey -> { seq, at }
let serverState = { ...INITIAL_STATE };
try {
  const loadedBoot = loadBestAvailableStateOnBoot();
  if (loadedBoot.state) {
    serverState = { ...INITIAL_STATE, ...loadedBoot.state };
    if (loadedBoot.source && path.resolve(loadedBoot.source) !== path.resolve(DATA_FILE)) {
      console.log(`[Sultan Hub Recovery] Recovered latest database from mirror/backup: ${loadedBoot.source}`);
    }
    // Purge legacy Nov-13 dummy seed inventory & movements on startup so dummy items never appear
    if (Array.isArray(serverState.inventory)) {
      serverState.inventory = serverState.inventory.filter((i) => i && !isLegacyDummyInventoryId(i.id));
    }
    const OFFICIAL_SULTAN_CATS = [
      'Spices', 'Baking', 'Dairy', 'Sauces', 'Beverage', 'Packaging', 'Dry Fruits & Nuts',
      'Snacks & Biscuits', 'Vegetable', 'Grocery', 'Pulses & Lentils', 'Meat & Poultry',
      'Sea Food', 'Canned & Preserved', 'Pasta', 'Stationary', 'Housekeeping', 'Ghee & Oil', 'Flour & Grains'
    ];
    const officialCatLowerSet = new Set(OFFICIAL_SULTAN_CATS.map((c) => c.toLowerCase()));
    if (Array.isArray(serverState.deletedInventoryCategories)) {
      serverState.deletedInventoryCategories = serverState.deletedInventoryCategories.filter(
        (c) => !officialCatLowerSet.has(String(c || '').trim().toLowerCase())
      );
    }
    if (Array.isArray(serverState.inventoryCategories)) {
      const seenCat = new Set();
      const mergedOfficial = [];
      for (const c of [...OFFICIAL_SULTAN_CATS, ...serverState.inventoryCategories]) {
        const clean = String(c || '').trim();
        if (!clean) continue;
        const lw = clean.toLowerCase();
        if (seenCat.has(lw)) continue;
        seenCat.add(lw);
        mergedOfficial.push(clean);
      }
      serverState.inventoryCategories = mergedOfficial;
    }
    if (Array.isArray(serverState.stockMovements)) {
      serverState.stockMovements = serverState.stockMovements.filter(
        (m) => m && !isLegacyDummyInventoryId(m.itemId) && !/^mv-0\d$/.test(String(m.id || ''))
      );
    }
    if (Array.isArray(serverState.shifts)) {
      serverState.shifts = serverState.shifts.filter(
        (s) => s && s.cashierName !== 'Ali Khan' && s.cashierName !== 'Sara Ahmed'
      );
    }

    const bootDelRecSet = new Set(Array.isArray(serverState.deletedRecordIds) ? serverState.deletedRecordIds : []);
    for (const cleanKey of ['staff', 'customers', 'recipes', 'kitchenSessions', 'kitchenCash', 'serviceRequests', 'playlandTickets']) {
      if (Array.isArray(serverState[cleanKey])) {
        const cleanedArr = sanitizeIncomingSeedData(cleanKey, serverState[cleanKey]).filter(
          (item) => item && (!item.id || !bootDelRecSet.has(item.id))
        );
        serverState[cleanKey] = cleanedArr;
      }
    }

    const bestBak = findBestBackupSnapshot();
    if (bestBak && mergeMissingOpsFromBackup(serverState, bestBak.state)) {
      console.log(`[Sultan Hub Recovery] Restored missing inventory/categories from backup: ${path.basename(bestBak.path)}`);
    }
    let strippedForeignMenuCount = 0;
    if (!Array.isArray(serverState.menuItems) || serverState.menuItems.length === 0) {
      serverState.menuItems = INITIAL_STATE.menuItems;
    } else if (Array.isArray(serverState.menuItems)) {
      const beforeCount = serverState.menuItems.length;
      serverState.menuItems = serverState.menuItems.filter(m => !isLegacyDummyDish(m));
      strippedForeignMenuCount = beforeCount - serverState.menuItems.length;
      if (strippedForeignMenuCount > 0) {
        console.log(`[Sultan Hub] Stripped ${strippedForeignMenuCount} foreign/legacy dummy menu item(s) on boot.`);
      }
      if (serverState.menuItems.length === 0) {
        serverState.menuItems = INITIAL_STATE.menuItems;
      }
    }
    // Repair missing station tags and authentic local menu-images on menuItems
    if (Array.isArray(serverState.menuItems)) {
      let repairedMenuCount = 0;
      for (const m of serverState.menuItems) {
        if (!m) continue;
        if (printerHelper && typeof printerHelper.resolveItemStation === 'function' && m.station !== 'juice' && m.station !== 'main') {
          m.station = printerHelper.resolveItemStation(m, INITIAL_STATE.menuItems, true);
          repairedMenuCount++;
        }
        const curImg = (m.imageUri || m.imageUrl || '').trim();
        const isBuiltIn = typeof m.id === 'string' && m.id.startsWith('slt-');
        const isLegacyStock = !curImg || curImg.toLowerCase().includes('images.unsplash.com/photo-');
        if (isBuiltIn && isLegacyStock) {
          m.imageUri = `/menu-images/${m.id}.jpg`;
          m.imageUrl = m.imageUri;
          repairedMenuCount++;
        } else if (!m.imageUri && m.imageUrl) {
          m.imageUri = m.imageUrl;
          repairedMenuCount++;
        }
      }
      if (repairedMenuCount > 0 || strippedForeignMenuCount > 0) {
        console.log(`[Sultan Hub] Saved cleaned menu (${serverState.menuItems.length} items, repaired=${repairedMenuCount}, stripped=${strippedForeignMenuCount}).`);
        const usedCatsClean = new Set((serverState.menuItems || []).map(m => m.category).filter(Boolean));
        serverState.categories = ['All', ...Array.from(usedCatsClean)];
        try {
          fs.writeFileSync(DATA_FILE, JSON.stringify(serverState, null, 2));
        } catch (_) { }
      }
    }

    // Clean empty categories on startup
    const usedCatsOnBoot = new Set((serverState.menuItems || []).map(m => m.category).filter(Boolean));
    serverState.categories = ['All', ...Array.from(usedCatsOnBoot)];

    if (Array.isArray(serverState.recipes)) {
      serverState.recipes = serverState.recipes.filter(r => r && !LEGACY_DUMMY_IDS.has(r.menuItemId));
    }
    if (!serverState.onlineOrders) serverState.onlineOrders = [];
    if (!serverState.appUsers) serverState.appUsers = INITIAL_STATE.appUsers;
    if (!serverState.appUserLogs) serverState.appUserLogs = INITIAL_STATE.appUserLogs;
    if (!Array.isArray(serverState.serviceRequests)) serverState.serviceRequests = [];
    if (!Array.isArray(serverState.reservations)) serverState.reservations = INITIAL_STATE.reservations || [];
    if (!Array.isArray(serverState.playlandTickets)) serverState.playlandTickets = [];
    if (!Array.isArray(serverState.activeStaffSessions)) serverState.activeStaffSessions = [];
    if (!serverState.revokedSessions || typeof serverState.revokedSessions !== 'object') serverState.revokedSessions = {};
    if (!serverState.revokedDeviceIds || typeof serverState.revokedDeviceIds !== 'object') serverState.revokedDeviceIds = {};
    if (!Array.isArray(serverState.deletedPlaylandRideIds)) serverState.deletedPlaylandRideIds = [];
    serverState.deletedPlaylandRideIds = Array.from(new Set([...serverState.deletedPlaylandRideIds, ...LEGACY_DUMMY_PLAYLAND_RIDE_IDS])).slice(-200);
    const bootDelPlaylandSet = new Set(serverState.deletedPlaylandRideIds);
    if (!Array.isArray(serverState.playlandRides) || serverState.playlandRides.length === 0) {
      serverState.playlandRides = DEFAULT_PLAYLAND_RIDES.filter(r => !bootDelPlaylandSet.has(r.id));
    } else {
      const cleanedRides = serverState.playlandRides.filter(r => r && r.id && !bootDelPlaylandSet.has(r.id) && !LEGACY_DUMMY_PLAYLAND_RIDE_SET.has(r.id));
      const existingIds = new Set(cleanedRides.map(r => r.id));
      for (const defR of DEFAULT_PLAYLAND_RIDES) {
        if (!existingIds.has(defR.id) && !bootDelPlaylandSet.has(defR.id)) cleanedRides.push(defR);
      }
      serverState.playlandRides = cleanedRides;
    }
    if (!Array.isArray(serverState.deletedTableIds)) serverState.deletedTableIds = [];
    if (!Array.isArray(serverState.deletedFloorIds)) serverState.deletedFloorIds = [];
    if (!Array.isArray(serverState.tables)) {
      serverState.tables = INITIAL_STATE.tables;
    } else {
      const delTblSet = new Set(serverState.deletedTableIds);
      serverState.tables = serverState.tables.filter(t => t && t.id && !delTblSet.has(t.id) && !isLegacyDummyTable(t));
      if (serverState.tables.length === 0) serverState.tables = INITIAL_STATE.tables;
    }
    if (!Array.isArray(serverState.floors) || serverState.floors.length === 0) {
      serverState.floors = INITIAL_STATE.floors;
    } else {
      const delFlSet = new Set(serverState.deletedFloorIds);
      serverState.floors = serverState.floors.filter(f => f && f.id && !delFlSet.has(f.id) && !isLegacyDummyFloor(f));
      if (serverState.floors.length === 0) serverState.floors = INITIAL_STATE.floors;
    }
    serverState.zones = serverState.floors.map(f => f.name).filter(Boolean);
    const LEGACY_DUMMY_STAFF_SET = new Set(['st1', 'st2', 'st3', 'st4', 'st5', 'st6', 'st7', 'st-ot1', 'st-ot2', 'st-ot3', 'st-ot4', 'st-fm1', 'st-fm2', 'st-c1', 'st-c2', 'st1794730033364']);
    const LEGACY_DUMMY_STAFF_NAMES = new Set(['junaid ahsan', 'ali khan', 'chef omar', 'order taker 1', 'order taker 2', 'order taker 3', 'order taker 4', 'sara ahmed', 'hamza malik', 'ali raza', 'tariq juice master', 'rashid mehmood', 'tariq javed', 'usman tariq', 'bilal hassan', 'rohan ali']);
    const isDummyStaffServer = (s) => {
      if (!s || !s.id) return true;
      if (s.id === 'st-master') return false;
      if (LEGACY_DUMMY_STAFF_SET.has(String(s.id).trim())) return true;
      const nm = String(s.name || '').trim().toLowerCase();
      if (nm && LEGACY_DUMMY_STAFF_NAMES.has(nm)) return true;
      return false;
    };
    if (!Array.isArray(serverState.staff) || serverState.staff.length === 0) {
      serverState.staff = (INITIAL_STATE.staff || []).filter(
        (initSt) => initSt && initSt.id && (initSt.id === 'st-master' || !bootDelRecSet.has(initSt.id))
      );
    } else {
      serverState.staff = serverState.staff.filter(
        (s) => s && s.id && !LEGACY_DUMMY_STAFF_SET.has(s.id) && (s.id === 'st-master' || !bootDelRecSet.has(s.id))
      );
      serverState.staff = serverState.staff.filter(s => !isDummyStaffServer(s));
      for (const initSt of (INITIAL_STATE.staff || [])) {
        if (!initSt || !initSt.id) continue;
        // Strictly honor deletedRecordIds tombstones on boot so intentionally deleted seeded staff (e.g. cashier 2) NEVER resurrect on server restart!
        if (initSt.id !== 'st-master' && bootDelRecSet.has(initSt.id)) continue;
        const existing = serverState.staff.find(s => s && s.id === initSt.id);
        if (!existing) {
          serverState.staff.push({ ...initSt });
        } else if (initSt.hasSystemAccess && (existing.id === 'st-master' || existing.hasSystemAccess !== false)) {
          existing.hasSystemAccess = true;
          if (!existing.username) existing.username = initSt.username;
          if (!existing.pin) existing.pin = initSt.pin;
        }
      }
    }
    if (!Array.isArray(serverState.deletedTicketIds)) {
      serverState.deletedTicketIds = [];
    }
    if (Array.isArray(serverState.tickets)) {
      const delSet = new Set(serverState.deletedTicketIds);
      const seenOrderKeys = new Set();
      const deduplicatedStartupTickets = [];
      for (const t of serverState.tickets) {
        if (!t || !t.id || delSet.has(t.id)) continue;
        const orderKey = t.orderId ? `ord_${t.orderId}` : (t.orderNumber ? `num_${t.orderNumber}` : null);
        if (orderKey) {
          if (seenOrderKeys.has(orderKey)) {
            console.log(`[Sultan Hub Startup] Removed duplicate ticket ${t.id} for order ${orderKey}`);
            continue;
          }
          seenOrderKeys.add(orderKey);
        }
        if (t.status === 'served' && Array.isArray(t.items)) {
          deduplicatedStartupTickets.push({
            ...t,
            items: t.items.map(it => ({ ...it, completed: true, itemStatus: 'served' })),
            ...(t.isSettled ? { tableId: 'SETTLED-HISTORY' } : {}),
          });
        } else {
          deduplicatedStartupTickets.push(t);
        }
      }
      serverState.tickets = deduplicatedStartupTickets;

      // Backfill missing settled KOTs from the last 24h paid invoices so Kitchen & Juice KDS Served history is complete
      if (Array.isArray(serverState.invoices)) {
        const nowStartup = Date.now();
        const cutoff24h = nowStartup - 24 * 60 * 60 * 1000;
        const delIdSet = new Set(serverState.deletedTicketIds || []);
        let recoveredCount = 0;
        for (const inv of serverState.invoices) {
          if (!inv || !inv.id || inv.status === 'voided' || inv.isUnpaidBill) continue;
          const invTime = Number(inv.timeSettled || inv.timePlaced || 0);
          if (!invTime || invTime < cutoff24h) continue;
          if (!Array.isArray(inv.items) || inv.items.length === 0) continue;

          const histId = `KOT-HIST-${String(inv.id).replace(/[^A-Z0-9]/gi, '').slice(-6)}`;
          if (serverState.tickets.some(tk => tk && tk.id === histId)) continue;

          const invTblId = inv.tableId || (inv.orderType === 'delivery' ? 'delivery' : 'takeaway');
          const invTblName = String(inv.tableName || (inv.orderType === 'delivery' ? 'Delivery' : 'Takeaway')).trim().toLowerCase();
          const hasMatchingTicket = serverState.tickets.some(tk => {
            if (!tk) return false;
            const tkTime = Number(tk.settledAt || tk.timePlaced || 0);
            if (Math.abs(invTime - tkTime) > 45 * 60 * 1000) return false;
            const tkTblId = tk.settledTableId || tk.tableId;
            const tkTblName = String(tk.tableName || '').replace(/\s*\(Add-on.*|\s*\(from.*/i, '').trim().toLowerCase();
            return (inv.tableId && tkTblId === inv.tableId) || (invTblName && tkTblName === invTblName);
          });
          if (hasMatchingTicket) continue;

          const histTicket = {
            id: histId,
            tableId: 'SETTLED-HISTORY',
            settledTableId: invTblId,
            tableName: inv.tableName || (inv.orderType === 'delivery' ? 'Delivery' : 'Takeaway'),
            server: inv.orderTakenBy || inv.server || inv.cashier || 'Staff',
            timePlaced: Number(inv.timePlaced || invTime),
            readyAt: invTime,
            status: 'served',
            isSettled: true,
            settledAt: invTime,
            items: inv.items.map(it => ({
              id: it.id,
              name: it.name,
              price: Number(it.price || 0),
              qty: Number(it.qty || 1),
              notes: it.notes,
              station: it.station || 'main',
              completed: true,
              itemStatus: 'served',
              servedAt: invTime,
            })),
          };
          if (printerHelper && typeof printerHelper.normalizeTicketStations === 'function') {
            printerHelper.normalizeTicketStations(histTicket, serverState.menuItems || [], true);
          }
          const hasMain = histTicket.items.some(i => (i.station || 'main') === 'main');
          const hasJuice = histTicket.items.some(i => i.station === 'juice');
          histTicket.stationStatuses = {
            main: hasMain ? 'served' : undefined,
            juice: hasJuice ? 'served' : undefined,
          };
          delIdSet.delete(histId);
          serverState.tickets.push(histTicket);
          recoveredCount++;
        }
        if (recoveredCount > 0) {
          serverState.deletedTicketIds = Array.from(delIdSet);
          serverState.tickets.sort((a, b) => (b.timePlaced || 0) - (a.timePlaced || 0));
          serverState.tickets = capServerTicketsWithHistory(serverState.tickets);
          console.log(`[Sultan Hub Startup] Recovered ${recoveredCount} settled KOT history records for Kitchen & Juice Bar KDS.`);
        }
      }

      // Boot-time Paid-vs-Pending Table Reconcile: release any table stuck in 'billed' that already has a paid invoice
      if (Array.isArray(serverState.tables) && Array.isArray(serverState.invoices)) {
        const activeBootTickets = (serverState.tickets || []).filter(
          tk => tk && !tk.isSettled && tk.tableId !== 'SETTLED-HISTORY' && tk.tableId !== 'SETTLED-ORDER'
        );
        const paidInvByIdBoot = new Map();
        const latestPaidTsBoot = new Map();
        for (const inv of serverState.invoices) {
          if (!inv || inv.isUnpaidBill || inv.status === 'unpaid' || inv.status === 'voided') continue;
          const invTs = Number(inv.timeSettled || inv.timePlaced || 0);
          if (inv.id) paidInvByIdBoot.set(String(inv.id), inv);
          if (inv.tableId) {
            const prevTs = latestPaidTsBoot.get(inv.tableId) || 0;
            if (invTs > prevTs) latestPaidTsBoot.set(inv.tableId, invTs);
            if (inv.dailyInvoiceNumber) paidInvByIdBoot.set(`${inv.tableId}::${inv.dailyInvoiceNumber}`, inv);
          }
        }
        let releasedStuckPaidTables = 0;
        serverState.tables = serverState.tables.map((tbl) => {
          if (!tbl || tbl.status !== 'billed') return tbl;
          const hasActTk = activeBootTickets.some(tk => tk.tableId === tbl.id);
          if (hasActTk) return tbl;
          const billAnchorTs = Math.max(Number(tbl.billedAt || 0), Number(tbl.occupiedSince || 0));
          const lastPaidTs = latestPaidTsBoot.get(tbl.id) || 0;
          const invRef = tbl.lastInvoiceId ? String(tbl.lastInvoiceId).trim() : '';
          const matchedInv = invRef ? (paidInvByIdBoot.get(invRef) || paidInvByIdBoot.get(`${tbl.id}::${invRef}`)) : null;
          const isPaid =
            (billAnchorTs > 0 && lastPaidTs >= billAnchorTs) ||
            Boolean(matchedInv && (!billAnchorTs || Math.abs(Number(matchedInv.timeSettled || matchedInv.timePlaced || 0) - billAnchorTs) < 12 * 3600 * 1000));
          if (!isPaid) return tbl;
          releasedStuckPaidTables++;
          return {
            ...tbl,
            status: 'available',
            billTotal: 0,
            orders: [],
            extraCharge: undefined,
            extraChargeReason: undefined,
            isPaid: false,
            server: undefined,
            serverId: undefined,
            lastInvoiceId: undefined,
            occupiedSince: undefined,
            billedAt: undefined,
            ordersUpdatedAt: undefined,
            reservationId: undefined,
            waiterPaymentCollection: null,
            lastSettledAt: Math.max(Number(tbl.lastSettledAt || 0), lastPaidTs, billAnchorTs + 1, Date.now()),
          };
        });
        if (releasedStuckPaidTables > 0) {
          console.log(`[Sultan Hub Startup] Released ${releasedStuckPaidTables} stuck billed table(s) already backed by paid invoices.`);
        }
      }

      // Boot-time Paid-vs-Pending Takeaway Reconcile: mark any zombie pendingTakeaway as 'settled' if already backed by a paid invoice
      if (Array.isArray(serverState.pendingTakeaways) && Array.isArray(serverState.invoices)) {
        const cleanedTakeaways = reconcileZombiePendingTakeawaysServer(serverState);
        if (cleanedTakeaways > 0) {
          console.log(`[Sultan Hub Startup] Reconciled ${cleanedTakeaways} zombie pending takeaway(s) already backed by paid invoices.`);
          try {
            fs.writeFileSync(DATA_FILE, JSON.stringify(serverState, null, 2));
          } catch (_) { }
        }
      }

      // Boot-time Open Shift Auto-Heal: if an open shift exists in shifts[], ensure activeShiftId stays linked
      if (Array.isArray(serverState.shifts)) {
        const curOpen = serverState.activeShiftId
          ? serverState.shifts.find(s => s && s.id === serverState.activeShiftId && s.status === 'open')
          : null;
        if (!curOpen) {
          const anyOpen = serverState.shifts.find(s => s && s.status === 'open');
          serverState.activeShiftId = anyOpen ? anyOpen.id : null;
        }
      }

      // Boot-time Playland Shift Attribution Auto-Heal:
      // Ensure NO historical Playland ticket (paid BEFORE a shift even opened) stays mis-stamped with a newer shiftId!
      if (Array.isArray(serverState.playlandTickets) && Array.isArray(serverState.shifts)) {
        const openShBoot = serverState.activeShiftId
          ? serverState.shifts.find(s => s && s.id === serverState.activeShiftId && s.status === 'open')
          : serverState.shifts.find(s => s && s.status === 'open');
        let healedPlCount = 0;
        serverState.playlandTickets = serverState.playlandTickets.map((pt) => {
          if (!pt || !pt.id) return pt;
          const fixedShiftId = resolvePlaylandTicketShiftId(pt, serverState.shifts, openShBoot);
          if ((fixedShiftId || undefined) !== (pt.shiftId || undefined)) {
            healedPlCount++;
            const nextPt = { ...pt };
            if (fixedShiftId) nextPt.shiftId = fixedShiftId;
            else delete nextPt.shiftId;
            return nextPt;
          }
          return pt;
        });
        if (healedPlCount > 0) {
          console.log(`[Sultan Hub Startup] Auto-healed shiftId on ${healedPlCount} historical Playland ticket(s).`);
          try {
            fs.writeFileSync(DATA_FILE, JSON.stringify(serverState, null, 2));
          } catch (_) { }
        }
      }

      // Reconcile online orders against ticket status on startup
      if (Array.isArray(serverState.onlineOrders) && Array.isArray(serverState.tickets)) {
        for (const tk of serverState.tickets) {
          if (!tk || (!tk.orderId && !tk.orderNumber)) continue;
          const ord = serverState.onlineOrders.find(o =>
            (tk.orderId && o.id === tk.orderId) ||
            (tk.orderNumber && o.orderNumber === tk.orderNumber)
          );
          if (!ord) continue;

          const isTicketCooking = tk.status === 'cooking' ||
            (tk.stationStatuses && (tk.stationStatuses.main === 'cooking' || tk.stationStatuses.juice === 'cooking'));
          const isTicketReady = tk.status === 'ready' ||
            (tk.stationStatuses && tk.stationStatuses.main === 'ready' && tk.stationStatuses.juice === 'ready');
          const isTicketServed = tk.status === 'served' ||
            (tk.stationStatuses && tk.stationStatuses.main === 'served' && tk.stationStatuses.juice === 'served');

          if (isTicketServed && ord.status !== 'SERVED' && ord.status !== 'DELIVERED') {
            ord.status = 'SERVED';
          } else if (isTicketReady && ord.status !== 'READY' && ord.status !== 'SERVED' && ord.status !== 'DELIVERED') {
            ord.status = 'READY';
          } else if (isTicketCooking && ord.status === 'CONFIRMED') {
            ord.status = 'PREPARING';
          }
        }
      }
    }
    const activeTicketTableIds = new Set(
      (serverState.tickets || [])
        .filter(tk => tk && !tk.isSettled && tk.tableId !== 'SETTLED-HISTORY' && tk.tableId !== 'SETTLED-ORDER')
        .map(tk => tk.tableId)
        .filter(Boolean)
    );
    if (Array.isArray(serverState.tables)) {
      const nowInit = Date.now();
      serverState.tables = serverState.tables.map(t => {
        const hasUnpaidOrders = !t.isPaid && ((Array.isArray(t.orders) && t.orders.length > 0) || (t.billTotal || 0) > 0);
        if (t.status === 'occupied' && !activeTicketTableIds.has(t.id) && !hasUnpaidOrders && !t.reservationId && !t.mergedInto) {
          return {
            ...t,
            status: 'available',
            billTotal: 0,
            orders: [],
            server: undefined,
            isPaid: false,
            lastInvoiceId: undefined,
            occupiedSince: undefined,
            lastSettledAt: t.lastSettledAt || nowInit,
          };
        }
        return t;
      });
      pruneStalePendingSeqs();
      reconcileMovedTablesAndTicketsOnServer();
    }
    serverState.lastUpdated = Date.now();
    fs.writeFileSync(DATA_FILE, JSON.stringify(serverState, null, 2));
    console.log('[Sultan Hub] Loaded saved database from server-data.json');
  } else {
    const bestBak = findBestBackupSnapshot();
    if (bestBak && bestBak.state) {
      serverState = { ...INITIAL_STATE, ...bestBak.state };
      console.log(`[Sultan Hub Recovery] Restored full database from ${path.basename(bestBak.path)} after git update.`);
    }
    fs.writeFileSync(DATA_FILE, JSON.stringify(serverState, null, 2));
    console.log('[Sultan Hub] Initialized server-data.json');
  }
} catch (err) {
  console.error('[Sultan Hub] Error loading server-data.json:', err.message);
}

function pruneStalePendingSeqs() {
  if (!serverState.invoiceSequenceState || !serverState.invoiceSequenceState.pendingByTableId) return;
  const dayStartAt = getEffectiveOperationalDayStartAt();
  serverState.invoiceSequenceState.pendingByTableId = sanitizeServerPendingByTableMap(
    serverState.invoiceSequenceState.pendingByTableId,
    dayStartAt
  );
}

/**
 * Guarantees a table whose active tickets were moved to another active table can NEVER remain
 * duplicated on the old source table after a stale sync echo or restart.
 */
function reconcileMovedTablesAndTicketsOnServer() {
  if (!Array.isArray(serverState.tables)) return false;
  let changed = false;
  const activeTickets = (Array.isArray(serverState.tickets) ? serverState.tickets : []).filter(
    (tk) => tk && !tk.isSettled && tk.tableId && tk.tableId !== 'SETTLED-HISTORY' && tk.tableId !== 'SETTLED-ORDER' && !isCancelOrMinusTicket(tk)
  );
  const activeTicketTableIds = new Set(activeTickets.map((tk) => tk.tableId));
  const tableById = new Map(serverState.tables.filter((t) => t && t.id).map((t) => [t.id, t]));

  const movedOutBySource = new Map();
  for (const tk of activeTickets) {
    const fromId = tk.movedFromTableId;
    const movedAt = Number(tk.lastMovedAt || 0);
    if (!fromId || fromId === tk.tableId || movedAt <= 0) continue;
    const dst = tableById.get(tk.tableId);
    if (!dst || (dst.status !== 'occupied' && dst.status !== 'billed')) continue;
    const prev = movedOutBySource.get(fromId);
    if (!prev || movedAt > prev.movedAt) {
      movedOutBySource.set(fromId, { movedAt, toTableId: tk.tableId });
    }
  }

  const nowMove = Date.now();
  for (const log of (Array.isArray(serverState.tableMoveLogs) ? serverState.tableMoveLogs : [])) {
    if (!log || !log.fromTableId || !log.toTableId || log.fromTableId === log.toTableId) continue;
    const ts = Number(log.timestamp || 0);
    if (ts <= 0 || nowMove - ts > 4 * 3600 * 1000) continue;
    const dst = tableById.get(log.toTableId);
    if (!dst || (dst.status !== 'occupied' && dst.status !== 'billed')) continue;
    if (!activeTicketTableIds.has(log.toTableId)) continue;
    const prev = movedOutBySource.get(log.fromTableId);
    if (!prev || ts > prev.movedAt) {
      movedOutBySource.set(log.fromTableId, { movedAt: ts, toTableId: log.toTableId });
    }
  }

  if (movedOutBySource.size === 0) return false;

  serverState.tables = serverState.tables.map((t) => {
    if (!t || !t.id) return t;
    const moveOut = movedOutBySource.get(t.id);
    if (moveOut && (t.status === 'occupied' || t.status === 'billed') && !activeTicketTableIds.has(t.id)) {
      const srcOrdersTs = Number(t.ordersUpdatedAt || t.occupiedSince || 0);
      if (srcOrdersTs === 0 || moveOut.movedAt >= srcOrdersTs) {
        changed = true;
        const pMap = serverState.invoiceSequenceState?.pendingByTableId;
        if (pMap && typeof pMap === 'object' && pMap[t.id]) {
          if (!pMap[moveOut.toTableId]) pMap[moveOut.toTableId] = pMap[t.id];
          delete pMap[t.id];
        }
        return {
          ...t,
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
          tempBillPrintedTotal: undefined,
          tempBillPrintedAt: undefined,
          tempBillPrintedBy: undefined,
          tempBillPrintCount: undefined,
          splitBillCount: undefined,
          ordersUpdatedAt: undefined,
          reservationId: undefined,
          waiterPaymentCollection: null,
          lastMoveNote: undefined,
          lastMovedFrom: undefined,
          lastMovedBy: undefined,
          lastMovedAt: moveOut.movedAt,
          lastSettledAt: Math.max(Number(t.lastSettledAt || 0), moveOut.movedAt),
        };
      }
    }
    return t;
  });

  return changed;
}

function recordSettledTicketId(ticketId) {
  if (!ticketId) return;
  if (!Array.isArray(serverState.settledTicketIds)) serverState.settledTicketIds = [];
  if (!serverState.settledTicketIds.includes(ticketId)) {
    serverState.settledTicketIds.push(ticketId);
    if (serverState.settledTicketIds.length > 1500) {
      serverState.settledTicketIds = serverState.settledTicketIds.slice(-1500);
    }
  }
}

function archiveServerTicketForSettlement(tk, now) {
  if (!tk || typeof tk !== 'object') return tk;
  if (tk.id) recordSettledTicketId(tk.id);
  const stMap = tk.stationStatuses || {};
  const mainActive = stMap.main === 'pending' || stMap.main === 'cooking';
  const juiceActive = stMap.juice === 'pending' || stMap.juice === 'cooking';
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
      itemStatus: 'served',
      servedAt: i.servedAt || now,
    })),
    isSettled: true,
    settledAt: tk.settledAt || now,
    settledTableId,
    tableId: 'SETTLED-HISTORY',
  };
}

function capServerTicketsWithHistory(tickets, maxHistory = 500) {
  const active = [];
  const history = [];
  for (const tk of (Array.isArray(tickets) ? tickets : [])) {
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

function normalizeExactCashierRoleLabels(val) {
  if (typeof val !== 'string' || !val) return val;
  return val
    .replace(/Sharjeel\s*\(Manager\)/gi, 'Sharjeel (Cashier)')
    .replace(/Tanveer\s*\(Manager\)/gi, 'Tanveer (Cashier)');
}

function sanitizeInvoicesCashierRoleLabels(list) {
  if (!Array.isArray(list)) return list;
  for (const inv of list) {
    if (!inv || typeof inv !== 'object') continue;
    if (inv.server) inv.server = normalizeExactCashierRoleLabels(inv.server);
    if (inv.orderTakenBy) inv.orderTakenBy = normalizeExactCashierRoleLabels(inv.orderTakenBy);
    if (inv.cashier) inv.cashier = normalizeExactCashierRoleLabels(inv.cashier);
  }
  return list;
}

function sortInvoicesNewestFirst(list) {
  if (!Array.isArray(list) || list.length <= 1) return list;
  list.sort((a, b) => {
    const tb = Number(b?.timeSettled || b?.timePlaced || b?.updatedAt || 0);
    const ta = Number(a?.timeSettled || a?.timePlaced || a?.updatedAt || 0);
    return tb - ta;
  });
  return list;
}

function resolveCurrentSittingTempBillTotal(table) {
  if (!table || (table.status !== 'occupied' && table.status !== 'billed')) return 0;
  const printedTotal = Math.max(0, Number(table.tempBillPrintedTotal || 0));
  if (!(printedTotal > 0)) return 0;
  const lastSettledAt = Number(table.lastSettledAt || 0);
  const printedAt = Number(table.tempBillPrintedAt || 0);
  if (lastSettledAt > 0 && printedAt > 0 && printedAt <= lastSettledAt) return 0;
  return printedTotal;
}

function scrubStaleTableTempBill(table) {
  if (!table || typeof table !== 'object') return table;
  if (table.status === 'available') {
    if (
      table.tempBillPrintedTotal === undefined &&
      table.tempBillPrintedAt === undefined &&
      table.tempBillPrintedBy === undefined &&
      table.tempBillPrintCount === undefined &&
      table.billedAt === undefined &&
      table.lastInvoiceId === undefined
    ) {
      return table;
    }
    return {
      ...table,
      tempBillPrintedTotal: undefined,
      tempBillPrintedAt: undefined,
      tempBillPrintedBy: undefined,
      tempBillPrintCount: undefined,
      billedAt: undefined,
      lastInvoiceId: undefined,
    };
  }
  const lastSettledAt = Number(table.lastSettledAt || 0);
  const printedAt = Number(table.tempBillPrintedAt || 0);
  if (lastSettledAt > 0 && printedAt > 0 && printedAt <= lastSettledAt && Number(table.tempBillPrintedTotal || 0) > 0) {
    return {
      ...table,
      tempBillPrintedTotal: undefined,
      tempBillPrintedAt: undefined,
      tempBillPrintedBy: undefined,
      tempBillPrintCount: undefined,
    };
  }
  return table;
}

sanitizeInvoicesCashierRoleLabels(serverState.invoices);
sortInvoicesNewestFirst(serverState.invoices);
sanitizeInvoicesCashierRoleLabels(serverState.tickets);
if (Array.isArray(serverState.tables)) {
  serverState.tables = serverState.tables.map((t) => scrubStaleTableTempBill(t));
}
try {
  fs.writeFileSync(DATA_FILE, JSON.stringify(serverState, null, 2));
} catch (_) { }

// -------------------------------------------------------------
// CANONICAL ROLE PERMISSIONS NORMALIZER & SAFE MERGE
// Ensures legacy roles in server-data.json / older APKs always
// receive full POS + CRUD permission keys and never roll back newer edits.
// -------------------------------------------------------------
const SERVER_EMPTY_CRUD_PERMS = {
  canAddRecords: false, canEditRecords: false, canDeleteRecords: false,
  canAddInventory: false, canEditInventory: false, canDeleteInventory: false,
  canAddSuppliers: false, canEditSuppliers: false, canDeleteSuppliers: false,
  canAddTables: false, canEditTables: false, canDeleteTables: false,
  canAddRecipes: false, canEditRecipes: false, canDeleteRecipes: false,
  canAddDiscounts: false, canEditDiscounts: false, canDeleteDiscounts: false,
  canAddExpenses: false, canEditExpenses: false, canDeleteExpenses: false,
  canAddDamages: false, canEditDamages: false, canDeleteDamages: false,
  canAddAssets: false, canEditAssets: false, canDeleteAssets: false,
  canAddStaff: false, canEditStaff: false, canDeleteStaff: false,
  canAddMenu: false, canEditMenu: false, canDeleteMenu: false,
  canAddCustomers: false, canEditCustomers: false, canDeleteCustomers: false,
};

const SERVER_FULL_CRUD_PERMS = Object.keys(SERVER_EMPTY_CRUD_PERMS).reduce((acc, k) => {
  acc[k] = true;
  return acc;
}, {});

const SERVER_EMPTY_POS_PERMS = {
  posCanDineIn: false, posCanTakeaway: false, posCanDelivery: false,
  posCanSendKot: false, posCanSettleBill: false, posCanPrintUnpaidBill: false,
  posCanReleaseTable: false, posCanMoveTable: true, posCanDismissTicket: false, posCanSplitPayment: false,
  posCanManageCustomers: false,
};

const SERVER_FULL_POS_PERMS = Object.keys(SERVER_EMPTY_POS_PERMS).reduce((acc, k) => {
  acc[k] = true;
  return acc;
}, {});

function getServerRoleDefaultPermissions(role) {
  const id = String(role?.id || '').toLowerCase();
  const base = String(role?.baseRole || '').toLowerCase();
  if (id === 'role-admin' || base === 'admin') {
    return {
      canViewRevenue: true, canViewCostPrice: true, canViewCustomerContacts: true, canExportReports: true,
      canAccessPOS: true, canAccessInvoices: true, canAccessReports: true, canAccessInventory: true,
      canAccessKitchenHandover: true, canAccessRecipes: true, canAccessDiscounts: true, canAccessStaff: true,
      canAccessExpenses: true, canAccessFloorPlan: true, canAccessDamages: true, canAccessAssets: true,
      canAccessPlayland: true,
      canApplyCustomDiscount: true, canVoidInvoice: true, canProcessReturns: true, canStartCloseShift: true,
      canModifyMenuPrices: true,
      ...SERVER_FULL_POS_PERMS,
      ...SERVER_FULL_CRUD_PERMS,
    };
  }
  if (id === 'role-manager') {
    return {
      canAccessPlayland: false,
      ...SERVER_FULL_POS_PERMS,
      ...SERVER_EMPTY_CRUD_PERMS,
      canAddRecords: true, canEditRecords: true, canDeleteRecords: true,
      canAddInventory: true, canEditInventory: true, canDeleteInventory: true,
      canAddSuppliers: true, canEditSuppliers: true, canDeleteSuppliers: true,
      canAddTables: true, canEditTables: true, canDeleteTables: true,
      canAddRecipes: true, canEditRecipes: true, canDeleteRecipes: true,
      canAddDiscounts: true, canEditDiscounts: true, canDeleteDiscounts: true,
      canAddExpenses: true, canEditExpenses: true, canDeleteExpenses: true,
      canAddDamages: true, canEditDamages: true, canDeleteDamages: true,
      canAddAssets: true, canEditAssets: true, canDeleteAssets: true,
      canAddCustomers: true, canEditCustomers: true, canDeleteCustomers: true,
    };
  }
  if (id === 'role-floor-manager' || base === 'floor_manager') {
    return {
      ...SERVER_EMPTY_POS_PERMS,
      posCanDineIn: true, posCanTakeaway: true, posCanSendKot: true,
      posCanPrintUnpaidBill: true, posCanReleaseTable: true, posCanManageCustomers: true,
      ...SERVER_EMPTY_CRUD_PERMS,
      canAddRecords: true, canEditRecords: true,
      canAddTables: true, canEditTables: true,
      canAddCustomers: true, canEditCustomers: true,
    };
  }
  if (id === 'role-cashier' || String(role?.name || '').toLowerCase() === 'cashier') {
    return {
      canAccessPlayland: false,
      ...SERVER_FULL_POS_PERMS,
      posCanDismissTicket: false,
      ...SERVER_EMPTY_CRUD_PERMS,
      canAddRecords: true, canEditRecords: true,
      canAddCustomers: true, canEditCustomers: true,
    };
  }
  if (id === 'role-playland' || base === 'playland') {
    return {
      canAccessPlayland: true,
      ...SERVER_EMPTY_POS_PERMS,
      ...SERVER_EMPTY_CRUD_PERMS,
    };
  }
  if (id === 'role-waiter' || base === 'waiter') {
    return {
      canAccessPlayland: false,
      ...SERVER_EMPTY_POS_PERMS,
      posCanDineIn: true, posCanSendKot: true,
      ...SERVER_EMPTY_CRUD_PERMS,
    };
  }
  return {
    canAccessPlayland: false,
    ...SERVER_EMPTY_POS_PERMS,
    ...SERVER_EMPTY_CRUD_PERMS,
  };
}

function normalizeServerRole(role) {
  if (!role || typeof role !== 'object') return role;
  const defaults = getServerRoleDefaultPermissions(role);
  const baseNorm = String(role.baseRole || '').toLowerCase();
  const isPureStationRole =
    baseNorm === 'kitchen' || baseNorm === 'juicebar' || baseNorm === 'playland';
  const perms = {
    ...defaults,
    ...(role.permissions || {}),
  };
  if (role.id === 'role-admin') {
    perms.canAccessStaff = true;
  }
  if (!isPureStationRole) {
    perms.posCanMoveTable = true;
  }
  return {
    ...role,
    ...(role.id === 'role-cashier' ? { isSystem: true } : {}),
    permissions: perms,
  };
}

function mergeServerRolesSafely(existingRoles, incomingRoles, deletedRecSet = null) {
  const extList = Array.isArray(existingRoles) ? existingRoles.map(normalizeServerRole) : [];
  const incList = Array.isArray(incomingRoles) ? incomingRoles.map(normalizeServerRole) : [];
  const isDeletedCustomRole = (r) =>
    Boolean(deletedRecSet && r && r.id && !r.isSystem && r.id !== 'role-admin' && deletedRecSet.has(r.id));
  if (incList.length === 0) return extList.filter((r) => !isDeletedCustomRole(r));
  if (extList.length === 0) return incList.filter((r) => !isDeletedCustomRole(r));

  const roleMap = new Map();
  for (const extRole of extList) {
    if (extRole && extRole.id && !isDeletedCustomRole(extRole)) roleMap.set(extRole.id, extRole);
  }
  for (const incRole of incList) {
    if (!incRole || !incRole.id || isDeletedCustomRole(incRole)) continue;
    const extRole = roleMap.get(incRole.id);
    if (!extRole) {
      roleMap.set(incRole.id, incRole);
      continue;
    }
    const extTs = Number(extRole.updatedAt) || 0;
    const incTs = Number(incRole.updatedAt) || 0;
    if (incTs >= extTs) {
      roleMap.set(incRole.id, incRole);
    }
  }
  return Array.from(roleMap.values());
}

// Normalize saved roles on startup so every role has complete POS + CRUD permission keys
if (Array.isArray(serverState.roles) && serverState.roles.length > 0) {
  serverState.roles = serverState.roles.map(normalizeServerRole);
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(serverState, null, 2));
  } catch (_) { }
}

// -------------------------------------------------------------
// CENTRAL DUAL-STATION THERMAL PRINT ENGINE + REMOTE PRINT AGENT HUB
// Strict Isolation:
//   - 'main'  -> Main Kitchen Thermal Printer ONLY (default: local POS-80)
//   - 'juice' -> Juice Bar Thermal Printer ONLY (default: Juice Bar PC Print Agent)
//   - Juice Bar slips NEVER leak onto the Kitchen printer!
// -------------------------------------------------------------
const serverAutoPrintedTicketIds = new Set(); // Stores station-scoped keys: "main:KOT-1234", "juice:KOT-1234"
if (Array.isArray(serverState.printedKotDedupKeys)) {
  for (const k of serverState.printedKotDedupKeys) {
    if (typeof k === 'string' && k) serverAutoPrintedTicketIds.add(k);
  }
}
if (Array.isArray(serverState.tickets)) {
  for (const t of serverState.tickets) {
    if (t && t.id) {
      const idStr = String(t.id);
      serverAutoPrintedTicketIds.add(`main:${idStr}`);
      serverAutoPrintedTicketIds.add(`juice:${idStr}`);
    }
  }
}

function recordPrintedKotDedupKey(dedupKey) {
  if (!dedupKey) return;
  serverAutoPrintedTicketIds.add(dedupKey);
  if (serverAutoPrintedTicketIds.size > 3000) {
    const firstKey = serverAutoPrintedTicketIds.values().next().value;
    serverAutoPrintedTicketIds.delete(firstKey);
  }
  serverState.printedKotDedupKeys = Array.from(serverAutoPrintedTicketIds).slice(-1500);
}

function isAutoRouteBeveragesEnabled() {
  return !(serverState.systemSettings && serverState.systemSettings.kdsAutoRouteBeverages === false);
}

function isKdsNotificationsEnabled() {
  return !(serverState.systemSettings && serverState.systemSettings.enableKdsNotifications === false);
}

function getStationPrinterConfig(station) {
  const s = serverState.systemSettings || {};
  if (station === 'juice') {
    return {
      station: 'juice',
      mode: s.juicePrinterMode || 'agent', // 'agent' (Juice Bar PC USB) | 'windows' | 'network' | 'disabled'
      printerName: s.juicePrinterName || 'AUTO',
      host: s.juicePrinterHost || '',
      port: Number(s.juicePrinterPort) || 9100,
    };
  }
  return {
    station: 'main',
    mode: s.kitchenPrinterMode || 'agent', // 'agent' (Kitchen PC Print Agent) | 'windows' | 'network' | 'disabled'
    printerName: s.kitchenPrinterName || 'POS-80',
    host: s.kitchenPrinterHost || '',
    port: Number(s.kitchenPrinterPort) || 9100,
  };
}

// Remote Print Agent Hub (Strict Workstation Isolation: 3rd Floor Main Kitchen vs Ground Floor Juice Bar)
function normalizeLanIp(rawIp) {
  const s = String(rawIp || '').trim();
  return s.startsWith('::ffff:') ? s.slice(7) : s;
}

const SERVER_OWN_IPS = new Set(['127.0.0.1', '::1', 'localhost', getServerLanIp()]);

// Strictly resolve Print Agent station by physical PC Name (immune to router DHCP IP changes!)
// and the agent's own configured STATION parameter — NEVER by browser KDS tab visits or DHCP IPs!
function registerWorkstationStationIp(_rawIp, _station) {
  // No-op: browser page visits must NEVER alter physical Print Agent station routing
}

function resolveAgentStation(requestedStation, _rawIp, pcName) {
  const upperPc = String(pcName || '').trim().toUpperCase();
  if (upperPc === 'DESKTOP-FOH32OM') {
    return 'main';
  }
  if (upperPc === 'DESKTOP-FNAF4RJ') {
    return 'juice';
  }
  return requestedStation === 'main' ? 'main' : 'juice';
}

// Sanitize any stale cross-station agent cache on startup
const initMainAgent = (serverState.lastKnownPrintAgents && serverState.lastKnownPrintAgents.main) || null;
const initJuiceAgent = (serverState.lastKnownPrintAgents && serverState.lastKnownPrintAgents.juice) || null;
const connectedPrintAgents = {
  main: (initMainAgent && String(initMainAgent.pcName || '').toUpperCase() !== 'DESKTOP-FNAF4RJ') ? initMainAgent : null,
  juice: (initJuiceAgent && String(initJuiceAgent.pcName || '').toUpperCase() !== 'DESKTOP-FOH32OM')
    ? initJuiceAgent
    : null,
};
if (!connectedPrintAgents.main && initJuiceAgent && String(initJuiceAgent.pcName || '').toUpperCase() === 'DESKTOP-FOH32OM') {
  connectedPrintAgents.main = { ...initJuiceAgent, station: 'main', directMain: true };
}

const REMOTE_JOB_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours durable queue retention across router outages
const REMOTE_JOB_LEASE_MS = 90 * 1000; // 90s in-flight lease (prevents premature 2nd paper copy on slow USB/Wi-Fi ACK)
const AGENT_ONLINE_TIMEOUT_MS = 180 * 1000; // 3 minutes tolerance for long-poll + WMI printer scan + network jitter

const remotePrintQueues = { main: [], juice: [] };
if (serverState.pendingPrintJobs && typeof serverState.pendingPrintJobs === 'object') {
  const bootNow = Date.now();
  const persistedDedupSet = new Set(Array.isArray(serverState.printedKotDedupKeys) ? serverState.printedKotDedupKeys : []);
  const bootTicketMap = new Map(
    (Array.isArray(serverState.tickets) ? serverState.tickets : []).filter((t) => t && t.id).map((t) => [String(t.id), t])
  );
  for (const st of ['main', 'juice']) {
    const saved = Array.isArray(serverState.pendingPrintJobs[st]) ? serverState.pendingPrintJobs[st] : [];
    remotePrintQueues[st] = saved
      .filter((j) => {
        if (!j || !j.jobId) return false;
        if (bootNow - Number(j.createdAt || 0) >= 15 * 60 * 1000) return false; // Never replay stale >15m slips after restart
        if (!j.isReprint) {
          const dk = j.dedupKey || `${st}:${String(j.ticketId || '')}`;
          if (persistedDedupSet.has(dk)) return false;
          const tk = j.ticketId ? bootTicketMap.get(String(j.ticketId)) : null;
          if (tk && tk.kotDelivery && tk.kotDelivery[st] && tk.kotDelivery[st].status === 'printed') return false;
        }
        return true;
      })
      .map((j) => ({
        ...j,
        status: 'queued',
        inFlightAt: 0,
        // If job was already in-flight right before restart, wait 15s for late ACK before any re-dispatch
        nextRetryAt: j.status === 'in_flight' ? bootNow + 15000 : Number(j.nextRetryAt || 0),
      }));
  }
}

function buildTicketItemsFingerprint(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  return items
    .filter((it) => it && Number(it.qty || 0) > 0)
    .map((it) => `${String(it.name || it.id || '').replace(/\s+/g, ' ').trim().toLowerCase()}:${Number(it.qty || 1)}`)
    .sort()
    .join('|');
}
const longPollWaiters = { main: [], juice: [] };
const pendingAgentAcks = new Map(); // jobId -> { resolve, timer }

// Synchronous in-memory lock claimed at T=0ms before async queue/spool so dual sync + KDS auto-print NEVER double-print
const enqueuedStationKotKeys = new Set(serverAutoPrintedTicketIds);
for (const st of ['main', 'juice']) {
  for (const j of (remotePrintQueues[st] || [])) {
    if (j && !j.isReprint && j.dedupKey) enqueuedStationKotKeys.add(j.dedupKey);
  }
}

function buildStationKotDedupKeys(station, ticketOrId) {
  const keys = [];
  if (!ticketOrId) return keys;
  if (typeof ticketOrId === 'string') {
    keys.push(`${station}:${ticketOrId}`);
    return keys;
  }
  const tk = ticketOrId;
  const tId = String(tk.id || '').trim();
  if (tId) keys.push(`${station}:${tId}`);

  const isMinus = Boolean(
    tk.isMinusKot ||
    tk.kotType === 'MINUS' ||
    tId.toUpperCase().startsWith('MINUS') ||
    tId.toUpperCase().startsWith('CANCEL')
  );
  const isTest =
    tId.toUpperCase().startsWith('TEST-') ||
    String(tk.tableId || '').toUpperCase() === 'TEST' ||
    String(tk.tableName || '').toUpperCase().includes('PRINTER TEST');

  if (!isMinus && !isTest) {
    const uSeq = Number(tk.unifiedOrderSeq || 0);
    const roundNum = Number(tk.roundNumber || 1);
    const tblKey = String(tk.tableId || 'order').trim();
    if (uSeq > 0) {
      keys.push(`${station}:useq:${uSeq}:r:${roundNum}:tbl:${tblKey}`);
    }
    if (tk.orderId) {
      keys.push(`${station}:oid:${tk.orderId}:r:${roundNum}`);
    }
  }
  return keys;
}

function claimStationKotPrintLock(station, ticketOrId) {
  for (const k of buildStationKotDedupKeys(station, ticketOrId)) {
    enqueuedStationKotKeys.add(k);
    if (enqueuedStationKotKeys.size > 5000) {
      const oldest = enqueuedStationKotKeys.values().next().value;
      if (oldest) enqueuedStationKotKeys.delete(oldest);
    }
  }
}

function releaseStationKotPrintLock(station, ticketOrId) {
  for (const k of buildStationKotDedupKeys(station, ticketOrId)) {
    if (!serverAutoPrintedTicketIds.has(k)) {
      enqueuedStationKotKeys.delete(k);
    }
  }
}

function syncPendingPrintJobsToState() {
  serverState.pendingPrintJobs = {
    main: (remotePrintQueues.main || []).slice(-50),
    juice: (remotePrintQueues.juice || []).slice(-50),
  };
}

function updateTicketKotDelivery(ticketId, station, patch) {
  if (!ticketId || (station !== 'main' && station !== 'juice')) return null;
  if (!Array.isArray(serverState.tickets)) return null;
  const idx = serverState.tickets.findIndex((t) => t && String(t.id) === String(ticketId));
  const nowTs = Date.now();
  if (idx < 0) {
    // Even for Cancel/Minus KOTs (not stored in active tickets array), still broadcast live printer ACK!
    const ephemeralDelivery = {
      serverAckAt: nowTs,
      [station]: {
        ...patch,
        updatedAt: nowTs,
      },
    };
    broadcastToClients({
      type: 'KOT_DELIVERY_UPDATE',
      ticketId: String(ticketId),
      station,
      kotDelivery: ephemeralDelivery,
      timestamp: nowTs,
    });
    return ephemeralDelivery;
  }
  const tk = serverState.tickets[idx];
  const prevDelivery = tk.kotDelivery && typeof tk.kotDelivery === 'object' ? tk.kotDelivery : {};
  const prevStation = prevDelivery[station] && typeof prevDelivery[station] === 'object' ? prevDelivery[station] : {};
  const updatedDelivery = {
    ...prevDelivery,
    serverAckAt: prevDelivery.serverAckAt || nowTs,
    [station]: {
      ...prevStation,
      ...patch,
      updatedAt: nowTs,
    },
  };
  serverState.tickets[idx] = {
    ...tk,
    kotDelivery: updatedDelivery,
  };
  broadcastToClients({
    type: 'KOT_DELIVERY_UPDATE',
    ticketId: String(ticketId),
    station,
    kotDelivery: updatedDelivery,
    timestamp: nowTs,
  });
  return updatedDelivery;
}

function hasStationKotAlreadyQueuedOrPrinted(station, ticketOrId) {
  const keys = buildStationKotDedupKeys(station, ticketOrId);
  if (keys.length === 0) return false;
  for (const k of keys) {
    if (enqueuedStationKotKeys.has(k) || serverAutoPrintedTicketIds.has(k)) return true;
  }
  const tId = typeof ticketOrId === 'string' ? ticketOrId : String(ticketOrId?.id || '');
  if (tId && serverPrintQueue.some((q) => q && q.station === station && String(q.ticket?.id) === tId)) {
    return true;
  }
  const q = remotePrintQueues[station] || [];
  return q.some((j) => j && !j.isReprint && keys.includes(j.dedupKey));
}

function touchPrintAgentHeartbeat(station) {
  if (connectedPrintAgents[station]) {
    const now = Date.now();
    connectedPrintAgents[station].lastSeen = now;
    if (!serverState.lastKnownPrintAgents || typeof serverState.lastKnownPrintAgents !== 'object') {
      serverState.lastKnownPrintAgents = {};
    }
    const prev = serverState.lastKnownPrintAgents[station];
    const metaChanged =
      !prev ||
      prev.pcName !== connectedPrintAgents[station].pcName ||
      prev.activePrinter !== connectedPrintAgents[station].activePrinter ||
      prev.ip !== connectedPrintAgents[station].ip ||
      now - Number(prev.lastSeen || 0) >= 60000;
    if (metaChanged) {
      serverState.lastKnownPrintAgents[station] = { ...connectedPrintAgents[station] };
    }
  }
}

function isPrintAgentOnline(station) {
  if (Array.isArray(longPollWaiters[station]) && longPollWaiters[station].length > 0) {
    return true;
  }
  const info = connectedPrintAgents[station];
  return !!(info && (Date.now() - info.lastSeen) < AGENT_ONLINE_TIMEOUT_MS);
}

function pruneAndReclaimRemoteJobs(station) {
  const q = remotePrintQueues[station];
  if (!Array.isArray(q) || q.length === 0) return;
  const now = Date.now();
  const kept = [];
  for (const j of q) {
    if (!j || now - Number(j.createdAt || 0) >= REMOTE_JOB_TTL_MS) continue;
    if (j.status === 'in_flight' && now - Number(j.inFlightAt || 0) >= REMOTE_JOB_LEASE_MS) {
      j.status = 'queued';
      j.inFlightAt = 0;
    }
    kept.push(j);
  }
  remotePrintQueues[station] = kept.slice(-50);
}
const pruneExpiredRemoteJobs = pruneAndReclaimRemoteJobs;

function leaseNextReadyRemoteJob(station) {
  pruneAndReclaimRemoteJobs(station);
  const q = remotePrintQueues[station];
  if (!Array.isArray(q) || q.length === 0) return null;
  const now = Date.now();
  const job = q.find((j) => j && j.status === 'queued' && now >= Number(j.nextRetryAt || 0));
  if (!job) return null;
  job.status = 'in_flight';
  job.inFlightAt = now;
  job.attempts = Number(job.attempts || 0) + 1;
  updateTicketKotDelivery(job.ticketId, station, { status: 'sent_to_agent' });
  return job;
}

function deliverNextRemoteJobToWaiter(station) {
  const waiters = longPollWaiters[station];
  if (!waiters || waiters.length === 0) return false;
  const job = leaseNextReadyRemoteJob(station);
  if (!job) return false;

  const waiter = waiters.shift();
  if (!waiter) {
    job.status = 'queued';
    job.inFlightAt = 0;
    return false;
  }
  clearTimeout(waiter.timer);
  touchPrintAgentHeartbeat(station);
  const cfg = getStationPrinterConfig(station);
  try {
    waiter.res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    waiter.res.end(JSON.stringify({
      ok: true,
      configuredPrinter: cfg.printerName || 'AUTO',
      jobId: job.jobId,
      ticketId: job.ticketId,
      tableName: job.tableName,
      station: job.station,
      printerName: job.printerName || cfg.printerName || 'AUTO',
      rawBase64: job.rawBase64,
      plainText: job.plainText || '',
    }));
    return true;
  } catch (_) {
    job.status = 'queued';
    job.inFlightAt = 0;
    return false;
  }
}

// Watchdog: every 5 seconds, reclaim un-ACKed in-flight KOT print jobs whose router packet dropped and push immediately
setInterval(() => {
  for (const st of ['main', 'juice']) {
    pruneAndReclaimRemoteJobs(st);
    deliverNextRemoteJobToWaiter(st);
  }
}, 5000);

function enqueueRemoteAgentPrintJob(station, ticket, buffer, overridePrinterName, isForceReprint = false) {
  pruneAndReclaimRemoteJobs(station);
  const cfg = getStationPrinterConfig(station);
  const tIdStr = String(ticket.id || 'KOT');
  const dedupKey = isForceReprint ? `reprint_${station}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` : `${station}:${tIdStr}`;

  if (!isForceReprint) {
    const semKeys = buildStationKotDedupKeys(station, ticket);
    const existingQueued = (remotePrintQueues[station] || []).find(
      (j) => j && !j.isReprint && (j.dedupKey === dedupKey || semKeys.includes(j.dedupKey) || (Array.isArray(j.semKeys) && j.semKeys.some((sk) => semKeys.includes(sk))))
    );
    if (existingQueued) {
      deliverNextRemoteJobToWaiter(station);
      return existingQueued;
    }
    if (semKeys.some((k) => serverAutoPrintedTicketIds.has(k))) {
      return {
        jobId: `already_${dedupKey}`,
        dedupKey,
        alreadyPrinted: true,
        ticketId: tIdStr,
        station,
      };
    }
    claimStationKotPrintLock(station, ticket);
  }

  const jobPrefix = isForceReprint ? 'reprint' : 'job';
  const jobId = `${jobPrefix}_${station}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const plainText = (printerHelper && typeof printerHelper.buildPlainTextKot === 'function')
    ? (printerHelper.buildPlainTextKot(ticket, station) || '')
    : '';
  const job = {
    jobId,
    dedupKey,
    semKeys: isForceReprint ? [] : buildStationKotDedupKeys(station, ticket),
    isReprint: Boolean(isForceReprint),
    ticketId: tIdStr,
    orderSeq: Number(ticket.unifiedOrderSeq || 0) || undefined,
    tableName: String(ticket.tableName || ticket.tableId || 'Takeaway'),
    station,
    printerName: overridePrinterName || cfg.printerName || 'AUTO',
    rawBase64: buffer.toString('base64'),
    plainText,
    status: 'queued',
    inFlightAt: 0,
    nextRetryAt: 0,
    attempts: 0,
    createdAt: Date.now(),
  };

  if (!remotePrintQueues[station]) remotePrintQueues[station] = [];
  remotePrintQueues[station].push(job);
  if (remotePrintQueues[station].length > 50) {
    remotePrintQueues[station].shift();
  }
  syncPendingPrintJobsToState();
  updateTicketKotDelivery(tIdStr, station, { status: 'queued', error: undefined });

  console.log(`[Sultan Hub Print-Agent] Queued ${station.toUpperCase()} KOT #${job.orderSeq || job.ticketId} (${job.tableName}) for remote Print Agent [${jobId}] (agent ${isPrintAgentOnline(station) ? 'ONLINE' : 'OFFLINE'})`);
  deliverNextRemoteJobToWaiter(station);
  return job;
}

function dispatchStationPrint(ticket, station, options = {}) {
  const targetStation = station === 'juice' ? 'juice' : 'main';
  if (!printerHelper || typeof printerHelper.buildEscPosKotBuffer !== 'function') {
    return Promise.resolve({ success: false, error: 'Printer helper not available', station: targetStation });
  }

  // Strictly normalize against menu catalog so 'main' NEVER contains Juice Bar items and 'juice' NEVER contains Kitchen items!
  const ticketClone = {
    ...ticket,
    items: Array.isArray(ticket.items) ? ticket.items.map((it) => ({ ...it })) : [],
  };
  const isPrinterTestSlip = String(ticketClone.id || '').toUpperCase().startsWith('TEST-');
  const existingServerTicket = Array.isArray(serverState.tickets)
    ? serverState.tickets.find((t) => t && t.id === ticketClone.id)
    : null;
  const alreadyPrintedOnStation = Boolean(
    ticketClone.kotDelivery?.[targetStation]?.status === 'printed' ||
    existingServerTicket?.kotDelivery?.[targetStation]?.status === 'printed'
  );
  if (!isPrinterTestSlip && (options.forceReprint || ticketClone.isReprint || ticketClone.isDuplicate || alreadyPrintedOnStation)) {
    ticketClone.isDuplicate = true;
    ticketClone.isReprint = true;
  }
  if (typeof printerHelper.normalizeTicketStations === 'function') {
    printerHelper.normalizeTicketStations(ticketClone, serverState.menuItems || [], true);
  }
  ticketClone.items = ticketClone.items.filter((it) => {
    const itemSt = it?.station === 'juice' ? 'juice' : 'main';
    return itemSt === targetStation;
  });

  const buffer = printerHelper.buildEscPosKotBuffer(ticketClone, targetStation);
  if (!buffer) {
    return Promise.resolve({
      success: true,
      skipped: true,
      reason: `No ${targetStation} items on ticket #${ticket.id}`,
      station: targetStation,
      ticketId: ticket.id,
    });
  }

  const cfg = getStationPrinterConfig(targetStation);
  if (cfg.mode === 'disabled') {
    return Promise.resolve({
      success: true,
      skipped: true,
      reason: `${targetStation} printer is disabled in settings`,
      station: targetStation,
      ticketId: ticket.id,
    });
  }

  // Mode 1: Remote Station Print Agent (3rd Floor Kitchen PC & Ground Juice Bar PC running SultanPrintAgent)
  if (cfg.mode === 'agent') {
    const agentOnline = isPrintAgentOnline(targetStation);
    const job = enqueueRemoteAgentPrintJob(targetStation, ticketClone, buffer, options.printerName, Boolean(options.forceReprint));
    if (job && job.alreadyPrinted) {
      return Promise.resolve({
        success: true,
        skipped: true,
        reason: 'Already printed and ACKed by station agent',
        station: targetStation,
        ticketId: ticketClone.id,
      });
    }

    if (!options.waitForAck) {
      return Promise.resolve({
        success: true,
        queued: true,
        agentOnline,
        jobId: job.jobId,
        station: targetStation,
        ticketId: ticketClone.id,
        printer: (connectedPrintAgents[targetStation] && connectedPrintAgents[targetStation].activePrinter) || cfg.printerName || 'POS-80',
      });
    }

    if (!agentOnline) {
      return Promise.resolve({
        success: false,
        queued: true,
        agentOffline: true,
        jobId: job.jobId,
        station: targetStation,
        ticketId: ticketClone.id,
        error: targetStation === 'juice'
          ? 'Juice Bar PC Print Agent is offline — KOT safely queued and will auto-print on reconnect.'
          : 'Kitchen PC Print Agent is offline — KOT safely queued and will auto-print on reconnect.',
      });
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingAgentAcks.delete(job.jobId);
        resolve({
          success: true,
          queued: true,
          agentOnline: true,
          jobId: job.jobId,
          station: targetStation,
          ticketId: ticketClone.id,
          printer: (connectedPrintAgents[targetStation] && connectedPrintAgents[targetStation].activePrinter) || 'Remote Printer',
        });
      }, 3500);
      pendingAgentAcks.set(job.jobId, { resolve, timer });
    });
  }

  // Mode 2: Network LAN/Wi-Fi Thermal Printer (Direct TCP Port 9100)
  if (cfg.mode === 'network') {
    if (!cfg.host) {
      return Promise.resolve({
        success: false,
        station: targetStation,
        ticketId: ticketClone.id,
        error: `${targetStation} network printer IP is not configured`,
      });
    }
    return printerHelper.printRawBufferToNetworkTcp(buffer, cfg.host, cfg.port, ticketClone.id)
      .then((res) => {
        if (res && res.success && !options.forceReprint) {
          recordPrintedKotDedupKey(`${targetStation}:${String(ticketClone.id)}`);
          updateTicketKotDelivery(ticketClone.id, targetStation, { status: 'printed', ackAt: Date.now(), printer: cfg.host });
        }
        return { ...res, station: targetStation };
      });
  }

  // Mode 3: Local / Shared Windows Printer on Server PC
  const targetWindowsPrinter = (options.printerName && options.printerName !== 'AUTO')
    ? options.printerName
    : (cfg.printerName && cfg.printerName !== 'AUTO' ? cfg.printerName : 'POS-80');

  return printerHelper.printRawBufferToWindows(buffer, targetWindowsPrinter, ticketClone.id)
    .then((res) => {
      if (res && res.success && !options.forceReprint) {
        recordPrintedKotDedupKey(`${targetStation}:${String(ticketClone.id)}`);
        updateTicketKotDelivery(ticketClone.id, targetStation, { status: 'printed', ackAt: Date.now(), printer: targetWindowsPrinter });
      }
      return { ...res, station: targetStation };
    });
}

let isAutoPrintingTicket = false;
const serverPrintQueue = [];

function queueAutoPrintTicket(ticket, requestedStation = 'auto') {
  if (!ticket || !ticket.id) return;
  if (!printerHelper || typeof printerHelper.normalizeTicketStations !== 'function') return;

  const { hasMain, hasJuice } = printerHelper.normalizeTicketStations(
    ticket,
    serverState.menuItems || [],
    true
  );

  const stationsToPrint = [];
  if (requestedStation === 'auto' || requestedStation === 'all') {
    if (hasMain) stationsToPrint.push('main');
    if (hasJuice) stationsToPrint.push('juice');
  } else if (requestedStation === 'main' && hasMain) {
    stationsToPrint.push('main');
  } else if (requestedStation === 'juice' && hasJuice) {
    stationsToPrint.push('juice');
  }

  const tId = String(ticket.id);
  for (const st of stationsToPrint) {
    // Never re-queue a KOT on a station where Master Hub already queued, leased, or printed it!
    const existingDeliveryStatus = ticket.kotDelivery && ticket.kotDelivery[st] ? ticket.kotDelivery[st].status : '';
    if (existingDeliveryStatus === 'queued' || existingDeliveryStatus === 'sent_to_agent' || existingDeliveryStatus === 'printed') {
      claimStationKotPrintLock(st, ticket);
      continue;
    }
    if (hasStationKotAlreadyQueuedOrPrinted(st, ticket)) continue;
    if (serverPrintQueue.some((q) => q.station === st && String(q.ticket?.id) === tId)) continue;
    claimStationKotPrintLock(st, ticket);
    const cfg = getStationPrinterConfig(st);
    if (cfg.mode === 'agent') {
      // Non-blocking immediate agent enqueue so BOTH main & juice get kotDelivery[st].status='queued'
      // synchronously BEFORE NEW_ORDER_ALERT is broadcast (eliminating any KDS browser duplicate race!)
      dispatchStationPrint(ticket, st, { waitForAck: false })
        .then((result) => {
          if (result && result.skipped) {
            updateKotLedgerEntry(ticket.id, st, { printStatus: 'skipped', printError: result.reason || null });
          } else if (result && result.queued) {
            updateKotLedgerEntry(ticket.id, st, { printStatus: 'queued_agent', printError: null });
          }
          persistState();
        })
        .catch(() => { });
    } else {
      serverPrintQueue.push({ ticket, station: st });
    }
  }

  processServerPrintQueue();
}

function processServerPrintQueue() {
  if (isAutoPrintingTicket) return;
  const job = serverPrintQueue.shift();
  if (!job) return;

  isAutoPrintingTicket = true;
  const cfg = getStationPrinterConfig(job.station);
  console.log(`[Sultan Hub Auto-Print] Routing ${job.station.toUpperCase()} KOT #${job.ticket.id} (${job.ticket.tableName || 'Takeaway'}) via ${cfg.mode} (${cfg.mode === 'network' ? cfg.host : cfg.printerName})...`);

  dispatchStationPrint(job.ticket, job.station, { waitForAck: false })
    .then((result) => {
      if (result && result.skipped) {
        console.log(`[Sultan Hub Auto-Print] Skipped ${job.station.toUpperCase()} KOT #${job.ticket.id}: ${result.reason}`);
        updateKotLedgerEntry(job.ticket.id, job.station, { printStatus: 'skipped', printError: result.reason || null });
      } else if (result && result.queued) {
        updateKotLedgerEntry(job.ticket.id, job.station, { printStatus: 'queued_agent', printError: null });
      } else if (result && result.success) {
        console.log(`[Sultan Hub Auto-Print] Direct ${job.station.toUpperCase()} KOT #${job.ticket.id} printed successfully to ${result.printer}.`);
        updateKotLedgerEntry(job.ticket.id, job.station, { printStatus: 'printed', printError: null });
        broadcastToClients({
          type: 'TICKET_AUTO_PRINTED',
          ticketId: job.ticket.id,
          station: job.station,
          printer: result.printer,
          timestamp: Date.now(),
        });
      } else {
        releaseStationKotPrintLock(job.station, job.ticket);
        updateKotLedgerEntry(job.ticket.id, job.station, { printStatus: 'failed', printError: (result && result.error) || 'Print failed' });
      }
      persistState();
    })
    .catch((err) => {
      releaseStationKotPrintLock(job.station, job.ticket);
      console.warn(`[Sultan Hub Auto-Print] Print error for ${job.station.toUpperCase()} #${job.ticket.id}:`, err.message);
      updateKotLedgerEntry(job.ticket.id, job.station, { printStatus: 'failed', printError: err.message });
      persistState();
    })
    .finally(() => {
      setTimeout(() => {
        isAutoPrintingTicket = false;
        processServerPrintQueue();
      }, cfg.mode === 'agent' ? 15 : 180);
    });
}

// ==============================================================
// PER-SHIFT SEQUENTIAL KOT / SOT NUMBERING (1, 2, 3...) & GAP LEDGER
// ==============================================================
function getLocalPktDayKey(ts = Date.now()) {
  const pkt = new Date(Number(ts || Date.now()) + 5 * 60 * 60 * 1000);
  return `DAY-${pkt.toISOString().slice(0, 10)}`;
}

function isCancelOrMinusTicket(tk) {
  if (!tk) return false;
  if (tk.isMinusKot || tk.kotType === 'MINUS') return true;
  const idUpper = String(tk.id || '').toUpperCase();
  return idUpper.startsWith('MINUS') || idUpper.startsWith('CANCEL');
}

function ensureKotSequenceForActiveShift(explicitShiftId = null, explicitStartedAt = null) {
  if (!serverState.kotSequenceState || typeof serverState.kotSequenceState !== 'object') {
    serverState.kotSequenceState = {
      shiftId: null,
      shiftStartedAt: 0,
      kitchenSeq: 0,
      juiceSeq: 0,
      ledger: { main: [], juice: [] },
    };
  }
  const seqState = serverState.kotSequenceState;
  if (!seqState.ledger || typeof seqState.ledger !== 'object') {
    seqState.ledger = { main: [], juice: [] };
  }
  if (!Array.isArray(seqState.ledger.main)) seqState.ledger.main = [];
  if (!Array.isArray(seqState.ledger.juice)) seqState.ledger.juice = [];

  const validShifts = Array.isArray(serverState.shifts) ? serverState.shifts : [];
  const openShift = serverState.activeShiftId
    ? validShifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open')
    : validShifts.find((s) => s && s.status === 'open');

  let targetShiftId = explicitShiftId || (openShift ? openShift.id : null);
  let targetStartedAt = explicitStartedAt || (openShift ? openShift.openedAt : 0);

  if (!targetShiftId) {
    const nowKot = Date.now();
    const pktNow = new Date(nowKot + 5 * 60 * 60 * 1000);
    const todayKey = getLocalPktDayKey(nowKot);
    const yestKey = getLocalPktDayKey(nowKot - 24 * 3600 * 1000);
    const explicitOpDay = Number(serverState.operationalDayStartAt || 0);
    const pktMidnightUtc = Date.UTC(pktNow.getUTCFullYear(), pktNow.getUTCMonth(), pktNow.getUTCDate()) - 5 * 60 * 60 * 1000;
    const hasPostMidnightClosed = validShifts.some((s) => s && s.status !== 'open' && Number(s.closedAt || 0) >= pktMidnightUtc);
    const isIrregularPostMidnight =
      pktNow.getUTCHours() < 5 &&
      !hasPostMidnightClosed &&
      explicitOpDay < pktMidnightUtc &&
      seqState.shiftId === yestKey &&
      (
        (Array.isArray(serverState.tables) && serverState.tables.some((t) => t && (t.status === 'occupied' || t.status === 'billed'))) ||
        (Array.isArray(serverState.invoices) && serverState.invoices.some((i) => i && i.status !== 'voided' && !i.isUnpaidBill && i.status !== 'unpaid' && nowKot - Number(i.timeSettled || i.timePlaced || 0) <= 6 * 3600 * 1000))
      );

    // Preserve recently closed shift's series on the same day or irregular 12AM-5AM service until a new shift starts
    if (isIrregularPostMidnight) {
      targetShiftId = seqState.shiftId;
      targetStartedAt = seqState.shiftStartedAt || nowKot;
    } else if (seqState.shiftId && String(seqState.shiftId).startsWith('SH-')) {
      const closedShift = validShifts.find((s) => s && s.id === seqState.shiftId);
      const shiftDay = closedShift ? getLocalPktDayKey(closedShift.openedAt || nowKot) : todayKey;
      targetShiftId = shiftDay === todayKey ? seqState.shiftId : todayKey;
      targetStartedAt = closedShift?.openedAt || seqState.shiftStartedAt || nowKot;
    } else {
      targetShiftId = todayKey;
      targetStartedAt = seqState.shiftStartedAt || nowKot;
    }
  }

  if (seqState.shiftId !== targetShiftId) {
    const prevShift = seqState.shiftId;
    seqState.shiftId = targetShiftId;
    seqState.shiftStartedAt = targetStartedAt || Date.now();
    // Preserve ONLY genuine recent (<=12h) pre-shift unsettled KOTs whose table/takeaway is still active
    // (never let an ancient leftover zombie ticket bump a clean new shift off #1!)
    const nowCarry = Date.now();
    const activeTblSet = new Set(
      (Array.isArray(serverState.tables) ? serverState.tables : [])
        .filter((t) => t && t.status && t.status !== 'available')
        .map((t) => t.id)
    );
    const activeTwSet = new Set(
      (Array.isArray(serverState.pendingTakeaways) ? serverState.pendingTakeaways : [])
        .filter((tw) => tw && tw.status !== 'settled' && tw.status !== 'cancelled')
        .map((tw) => tw.id)
    );
    const activeUnsettled = (Array.isArray(serverState.tickets) ? serverState.tickets : []).filter((tk) => {
      if (!tk || tk.isSettled || isCancelOrMinusTicket(tk)) return false;
      const tblId = String(tk.tableId || '');
      if (!tblId || tblId === 'SETTLED-HISTORY' || tblId === 'SETTLED-ORDER') return false;
      const placedAt = Number(tk.timePlaced || 0);
      if (placedAt > 0 && nowCarry - placedAt > 12 * 3600 * 1000) return false;
      if (tblId.startsWith('TW-')) return activeTwSet.has(tblId);
      if (tblId !== 'takeaway' && tblId !== 'delivery') return activeTblSet.has(tblId);
      return true;
    });
    let maxActiveUSeq = 0;
    let maxActiveKSeq = 0;
    let maxActiveJSeq = 0;
    const carriedPending = {};
    const carriedMainLedger = [];
    const carriedJuiceLedger = [];
    for (const tk of activeUnsettled) {
      if (String(targetShiftId).startsWith('SH-') && !tk.kotShiftId) {
        tk.kotShiftId = targetShiftId;
      }
      tk.carriedFromPrevShift = true;
      const u = Number(tk.unifiedOrderSeq || 0);
      const k = Number(tk.kitchenKotSeq || 0);
      const j = Number(tk.juiceKotSeq || 0);
      if (u > 0 && u < 10000) {
        if (u > maxActiveUSeq) maxActiveUSeq = u;
        if (tk.tableId && tk.tableId !== 'takeaway' && tk.tableId !== 'delivery') {
          carriedPending[String(tk.tableId)] = u;
        }
      }
      const itemsSummary = (Array.isArray(tk.items) ? tk.items : [])
        .map((it) => `${it?.qty || 1}x ${it?.name || ''}`)
        .join(', ')
        .slice(0, 180);
      if (k > 0 && k < 10000) {
        if (k > maxActiveKSeq) maxActiveKSeq = k;
        carriedMainLedger.push({
          seq: k,
          ticketId: tk.id,
          tableId: tk.tableId || '',
          tableName: tk.tableName || 'Takeaway',
          server: tk.server || 'Staff',
          isAddOn: Boolean(tk.isAddOn),
          roundNumber: tk.roundNumber || 1,
          timePlaced: Number(tk.timePlaced || nowCarry),
          itemCount: (tk.items || []).length,
          itemsSummary,
          status: tk.status || 'pending',
        });
      }
      if (j > 0 && j < 10000) {
        if (j > maxActiveJSeq) maxActiveJSeq = j;
        carriedJuiceLedger.push({
          seq: j,
          ticketId: tk.id,
          tableId: tk.tableId || '',
          tableName: tk.tableName || 'Takeaway',
          server: tk.server || 'Staff',
          isAddOn: Boolean(tk.isAddOn),
          roundNumber: tk.roundNumber || 1,
          timePlaced: Number(tk.timePlaced || nowCarry),
          itemCount: (tk.items || []).length,
          itemsSummary,
          status: tk.status || 'pending',
        });
      }
    }
    seqState.kitchenSeq = 0;
    seqState.juiceSeq = 0;
    seqState.ledger = { main: carriedMainLedger, juice: carriedJuiceLedger };
    serverState.invoiceSequenceState = {
      dayStartAt: seqState.shiftStartedAt,
      lastSeq: 0,
      lastPendingSeq: 0,
      pendingByTableId: carriedPending,
    };
    console.log(`[Sultan Hub KOT Series] Shift ${targetShiftId} synced (previous: ${prevShift || 'none'}; carried ${activeUnsettled.length} active KOTs, highWater=${maxActiveUSeq})`);
    appendSystemLogs({
      actorId: 'system',
      actorName: 'Sultan Central Hub',
      actorRole: 'System',
      page: '/shift',
      module: 'KOT_SEQUENCE',
      action: 'SHIFT_KOT_SEQUENCE_RESET',
      actionType: 'UPDATE',
      severity: 'info',
      entityType: 'Shift',
      entityId: targetShiftId,
      entityName: targetShiftId,
      summary: `Reset Kitchen KOT #1 & Juice Bar SOT #1 counters for shift ${targetShiftId}`,
      details: { previousShiftId: prevShift, newShiftId: targetShiftId },
    });
    return true;
  }
  return false;
}

function updateKotLedgerEntry(ticketId, station, patch) {
  if (!ticketId || (station !== 'main' && station !== 'juice')) return;
  const seqState = serverState.kotSequenceState;
  const list = seqState?.ledger?.[station];
  if (!Array.isArray(list)) return;
  const entry = list.find((e) => e && e.ticketId === ticketId);
  if (!entry) return;
  Object.assign(entry, patch, { updatedAt: Date.now() });
}

// ==============================================================
// UNIFIED ATOMIC ORDER / INVOICE / KOT SEQUENCE ENGINE
// Ensures Order No === Invoice No === KOT No across all Cashiers & KDS stations!
// ==============================================================
const processedKotClientRequestIds = new Set(
  Array.isArray(serverState.processedKotClientRequestIds) ? serverState.processedKotClientRequestIds : []
);
function recordProcessedKotClientRequestId(reqId) {
  if (!reqId) return;
  processedKotClientRequestIds.add(String(reqId));
  if (processedKotClientRequestIds.size > 3000) {
    const first = processedKotClientRequestIds.values().next().value;
    processedKotClientRequestIds.delete(first);
  }
  serverState.processedKotClientRequestIds = Array.from(processedKotClientRequestIds).slice(-2000);
}

function getEffectiveOperationalDayStartAt() {
  const now = Date.now();
  const d = new Date(now);
  const startOfToday = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const explicitDay = Number(serverState.operationalDayStartAt || 0);
  const validShifts = Array.isArray(serverState.shifts) ? serverState.shifts : [];
  // Midnight Cross-Over Continuity: while a shift is OPEN (even past 12:00 AM), stay anchored to that
  // shift's openedAt so invoice/KOT sequences NEVER reset to #1 mid-shift!
  const openShift =
    validShifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open' && Number(s.openedAt || 0) > 0) ||
    validShifts.find((s) => s && s.status === 'open' && Number(s.openedAt || 0) > 0) ||
    null;
  const kotSeqState = serverState.kotSequenceState;
  const kotShiftId = kotSeqState?.shiftId ? String(kotSeqState.shiftId) : '';
  if (kotShiftId.startsWith('SH-') && Number(kotSeqState?.shiftStartedAt || 0) > 0) {
    const matchedKotShift = validShifts.find((s) => s && s.id === kotShiftId);
    if (!matchedKotShift || matchedKotShift.status === 'open') {
      return Number(matchedKotShift?.openedAt || kotSeqState.shiftStartedAt);
    }
  }
  if (openShift) {
    return Number(openShift.openedAt);
  }
  let latestClosedAfterMidnight = 0;
  if (Array.isArray(serverState.shifts)) {
    for (const s of serverState.shifts) {
      if (!s || s.status === 'open') continue;
      const closedAt = Number(s.closedAt || 0);
      if (closedAt >= startOfToday && closedAt > latestClosedAfterMidnight) {
        latestClosedAfterMidnight = closedAt + 1;
      }
    }
  }
  // Irregular Late-Night Service Continuity (00:00-04:59 AM when staff kept operating past 12 AM without an open shift):
  // If no shift closed after midnight and no explicit reset happened after midnight, keep yesterday's active business day
  // anchor while tables are still occupied/billed or invoices settled in the last 6 hours — preventing sudden midnight resets!
  const localHour = d.getHours();
  if (localHour < 5 && latestClosedAfterMidnight === 0 && explicitDay < startOfToday) {
    const curSeqStart = Number(serverState.invoiceSequenceState?.dayStartAt || 0);
    if (curSeqStart > 0 && curSeqStart < startOfToday && now - curSeqStart < 24 * 3600 * 1000) {
      const hasLateNightActivity =
        (Array.isArray(serverState.tables) && serverState.tables.some((t) => t && (t.status === 'occupied' || t.status === 'billed'))) ||
        (Array.isArray(serverState.invoices) && serverState.invoices.some((inv) => {
          if (!inv || inv.status === 'voided' || inv.isUnpaidBill || inv.status === 'unpaid') return false;
          const ts = Number(inv.timeSettled || inv.timePlaced || 0);
          return ts >= curSeqStart && now - ts <= 6 * 3600 * 1000;
        }));
      if (hasLateNightActivity) {
        return Math.max(curSeqStart, explicitDay);
      }
    }
  }
  return Math.max(startOfToday, explicitDay, latestClosedAfterMidnight);
}

// recentPendingAllocations declared prior to boot recovery above

function sanitizeServerPendingByTableMap(rawPending, dayStartAt) {
  const clean = {};
  if (!rawPending || typeof rawPending !== 'object') return clean;
  const nowSan = Date.now();
  const safeDayStart = Number(dayStartAt || 0) || getEffectiveOperationalDayStartAt();

  const openShSan = Array.isArray(serverState.shifts)
    ? (serverState.shifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open') ||
       serverState.shifts.find((s) => s && s.status === 'open'))
    : null;
  const activeShiftIdSan =
    (openShSan && openShSan.id ? String(openShSan.id) : '') ||
    (serverState.activeShiftId ? String(serverState.activeShiftId) : '') ||
    (serverState.kotSequenceState?.shiftId && String(serverState.kotSequenceState.shiftId).startsWith('SH-')
      ? String(serverState.kotSequenceState.shiftId)
      : '');
  const shiftStartFloor = Math.max(
    safeDayStart,
    Number(openShSan?.openedAt || openShSan?.startedAt || 0)
  );

  const isTicketInCurrentShift = (tk) => {
    if (!tk) return false;
    if (activeShiftIdSan && tk.kotShiftId && String(tk.kotShiftId) !== activeShiftIdSan) return false;
    if (activeShiftIdSan && tk.kotShiftId === activeShiftIdSan) return true;
    const placedAt = Number(tk.timePlaced || tk.createdAt || 0);
    return placedAt > 0 && placedAt >= shiftStartFloor - 600000;
  };

  const isPendingTakeawayInCurrentShift = (tw, key) => {
    if (!tw || tw.status === 'settled' || tw.status === 'cancelled') return false;
    if (activeShiftIdSan && tw.shiftId && String(tw.shiftId) !== activeShiftIdSan) return false;
    if (activeShiftIdSan && tw.shiftId === activeShiftIdSan) return true;
    let twTs = Number(tw.timePlaced || tw.createdAt || 0);
    if (!twTs && typeof key === 'string') {
      const m = /^TW-(\d{13})-/.exec(key);
      if (m) twTs = Number(m[1]);
    }
    return twTs > 0 && twTs >= shiftStartFloor - 600000;
  };

  const settledPaidSeqs = new Set();
  for (const inv of (Array.isArray(serverState.invoices) ? serverState.invoices : [])) {
    if (!inv || inv.isUnpaidBill || inv.status === 'unpaid') continue;
    if (activeShiftIdSan && inv.shiftId && String(inv.shiftId) !== activeShiftIdSan) continue;
    const ts = Number(inv.timeSettled || inv.timePlaced || 0);
    if (ts >= safeDayStart) {
      const s = Number(inv.invoiceSeq || 0);
      if (s > 0 && s < 10000) settledPaidSeqs.add(s);
    }
  }

  const tableMap = new Map(
    (Array.isArray(serverState.tables) ? serverState.tables : [])
      .filter(Boolean)
      .map((t) => [t.id, t])
  );
  const activeTicketTables = new Set(
    (Array.isArray(serverState.tickets) ? serverState.tickets : [])
      .filter((tk) => tk && !tk.isSettled && tk.tableId && isTicketInCurrentShift(tk))
      .map((tk) => tk.tableId)
  );
  const twMap = new Map(
    (Array.isArray(serverState.pendingTakeaways) ? serverState.pendingTakeaways : [])
      .filter(Boolean)
      .map((p) => [p.id, p])
  );

  const activeSeqOwnerBySeq = new Map();
  for (const tk of (Array.isArray(serverState.tickets) ? serverState.tickets : [])) {
    if (!tk || tk.isSettled || isCancelOrMinusTicket(tk) || !tk.tableId) continue;
    if (!isTicketInCurrentShift(tk)) continue; // NEVER resurrect old closed-shift ticket seqs into today's counter!
    const uSeq = Number(tk.unifiedOrderSeq || 0);
    if (uSeq > 0 && uSeq < 10000 && !settledPaidSeqs.has(uSeq)) {
      if (!activeSeqOwnerBySeq.has(uSeq)) {
        activeSeqOwnerBySeq.set(uSeq, tk.tableId);
      }
    }
  }

  for (const [key, val] of Object.entries(rawPending)) {
    const n = typeof val === 'object' && val ? Number(val.seq || 0) : Number(val || 0);
    if (!key || !(n > 0 && n < 10000)) continue;
    if (settledPaidSeqs.has(n)) continue; // Never resurrect an already-settled paid invoice number!

    // If active unsettled KOT tickets with this invoice seq belong to a DIFFERENT table/takeaway (e.g., after Move Table G-02 -> G-05),
    // never allow a stale client sync to keep or steal this sequence on the vacated source table!
    const liveTicketOwner = activeSeqOwnerBySeq.get(n);
    if (liveTicketOwner && liveTicketOwner !== key) {
      clean[liveTicketOwner] = n;
      continue;
    }

    const recentAlloc = recentPendingAllocations.get(key);
    const tblForFresh = tableMap.get(key);
    const settledAfterAlloc = Boolean(tblForFresh && recentAlloc && Number(tblForFresh.lastSettledAt || 0) >= recentAlloc.at);
    const isFreshReservation = Boolean(
      recentAlloc && nowSan - recentAlloc.at < 120000 && recentAlloc.seq === n && !settledAfterAlloc
    );

    if (isFreshReservation) {
      clean[key] = n;
    } else if (tableMap.has(key)) {
      const tbl = tableMap.get(key);
      if ((tbl && tbl.status !== 'available') || activeTicketTables.has(key)) {
        clean[key] = n;
      }
    } else if (key.startsWith('TW-')) {
      const tw = twMap.get(key);
      // Strictly require current-shift takeaway or current-shift active ticket (prevents multi-day old TW-#256 from jumping sequence!)
      if (isPendingTakeawayInCurrentShift(tw, key) || activeTicketTables.has(key)) {
        clean[key] = n;
      }
    } else if (key.startsWith('ORD-')) {
      clean[key] = n;
    }
  }
  // Ensure any active unsettled ticket owner from THIS shift always retains its authoritative seq in pendingByTableId
  for (const [uSeq, ownerTblId] of activeSeqOwnerBySeq.entries()) {
    if (ownerTblId && !clean[ownerTblId] && !Object.values(clean).includes(uSeq)) {
      clean[ownerTblId] = uSeq;
    }
  }
  return clean;
}

function allocateServerUnifiedOrderSeq(opts = {}) {
  const ownerKey = opts.ownerKey ? String(opts.ownerKey).trim() : '';
  const requestedSeq = Number(opts.requestedSeq || 0);
  const isFinalSettlement = Boolean(opts.isFinalSettlement);
  const dayStartAt = getEffectiveOperationalDayStartAt();

  const curSeq = serverState.invoiceSequenceState;
  const isSameDay = curSeq && Math.abs(Number(curSeq.dayStartAt || 0) - dayStartAt) <= 600000;
  const baseLastSeq = isSameDay ? Number(curSeq.lastSeq || 0) : 0;
  const baseLastPend = isSameDay ? Number(curSeq.lastPendingSeq || 0) : 0;
  // Always carry over still-occupied tables/takeaways from pendingByTableId across midnight so active orders never lose their INV#
  const pendingMap = sanitizeServerPendingByTableMap(curSeq?.pendingByTableId || {}, dayStartAt);

  const openShForSeq = Array.isArray(serverState.shifts)
    ? (serverState.shifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open') ||
       serverState.shifts.find((s) => s && s.status === 'open'))
    : null;
  const kotActiveShiftId =
    serverState.kotSequenceState?.shiftId && String(serverState.kotSequenceState.shiftId).startsWith('SH-')
      ? String(serverState.kotSequenceState.shiftId)
      : '';
  const activeOpenShiftId =
    (openShForSeq && openShForSeq.id ? String(openShForSeq.id) : '') ||
    (serverState.activeShiftId ? String(serverState.activeShiftId) : '') ||
    kotActiveShiftId;

  let maxPaidInvSeq = 0;
  const settledPaidSeqs = new Set();
  const existingInvIds = new Set();
  for (const inv of (Array.isArray(serverState.invoices) ? serverState.invoices : [])) {
    if (!inv || !inv.id) continue;
    existingInvIds.add(inv.id);
    if (inv.isUnpaidBill || inv.status === 'unpaid' || inv.status === 'voided') continue;
    if (activeOpenShiftId && inv.shiftId && String(inv.shiftId) !== activeOpenShiftId) continue;
    const ts = Number(inv.timeSettled || inv.timePlaced || 0);
    if (ts >= dayStartAt) {
      let s = Number(inv.invoiceSeq || 0);
      if (!s && inv.dailyInvoiceNumber) {
        const m = /^INV-(\d+)$/i.exec(String(inv.dailyInvoiceNumber));
        if (m) s = Number(m[1]);
      }
      if (s > 0 && s < 10000) {
        settledPaidSeqs.add(s);
        if (s > maxPaidInvSeq) maxPaidInvSeq = s;
      }
    }
  }

  let maxTicketUnifiedSeq = 0;
  let activeTicketOwnerSeq = 0;
  for (const tk of (Array.isArray(serverState.tickets) ? serverState.tickets : [])) {
    if (!tk) continue;
    if (activeOpenShiftId && tk.kotShiftId && String(tk.kotShiftId) !== activeOpenShiftId) continue;
    const tkTs = Number(tk.timePlaced || 0);
    const belongsToActiveCycle = (activeOpenShiftId && tk.kotShiftId === activeOpenShiftId) || tkTs >= dayStartAt;
    if (belongsToActiveCycle) {
      const uSeq = Number(tk.unifiedOrderSeq || 0);
      if (!tk.carriedFromPrevShift && uSeq > 0 && uSeq < 10000 && uSeq > maxTicketUnifiedSeq) {
        maxTicketUnifiedSeq = uSeq;
      }
      if (ownerKey && !tk.isSettled && tk.tableId === ownerKey && uSeq > 0 && !settledPaidSeqs.has(uSeq)) {
        activeTicketOwnerSeq = uSeq;
      }
    }
  }

  const highWater = Math.max(baseLastSeq, baseLastPend, maxPaidInvSeq, maxTicketUnifiedSeq);

  let chosenSeq = 0;
  const existingOwnerSeq = ownerKey ? Number(pendingMap[ownerKey] || activeTicketOwnerSeq || 0) : 0;
  const usedByOtherActiveOwner = (candidate) =>
    Object.entries(pendingMap).some(([k, v]) => k !== ownerKey && Number(v) === candidate);

  if (existingOwnerSeq > 0 && !settledPaidSeqs.has(existingOwnerSeq) && !usedByOtherActiveOwner(existingOwnerSeq)) {
    chosenSeq = existingOwnerSeq;
  } else if (
    requestedSeq > 0 &&
    requestedSeq < 10000 &&
    !settledPaidSeqs.has(requestedSeq) &&
    !usedByOtherActiveOwner(requestedSeq) &&
    requestedSeq > highWater &&
    requestedSeq - highWater <= 5
  ) {
    chosenSeq = requestedSeq;
  } else {
    chosenSeq = highWater + 1;
  }

  if (isFinalSettlement) {
    if (ownerKey && pendingMap[ownerKey]) {
      delete pendingMap[ownerKey];
    }
    if (ownerKey) recentPendingAllocations.delete(ownerKey);
  } else if (ownerKey && ownerKey !== 'takeaway' && ownerKey !== 'delivery') {
    pendingMap[ownerKey] = chosenSeq;
    const tblForAlloc = (Array.isArray(serverState.tables) ? serverState.tables : []).find((t) => t && t.id === ownerKey);
    const allocAt = Math.max(Date.now(), Number(tblForAlloc?.lastSettledAt || 0) + 1);
    recentPendingAllocations.set(ownerKey, { seq: chosenSeq, at: allocAt });
  }

  const nextHigh = Math.max(highWater, chosenSeq);
  serverState.invoiceSequenceState = {
    dayStartAt: curSeq && isSameDay && curSeq.dayStartAt ? curSeq.dayStartAt : dayStartAt,
    lastSeq: nextHigh,
    lastPendingSeq: nextHigh,
    pendingByTableId: pendingMap,
  };

  const dailyInvoiceNumber = `INV-${chosenSeq}`;
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  let uniqueId = `INV-${ymd}-${chosenSeq}`;
  if (existingInvIds.has(uniqueId)) {
    let guard = 0;
    do {
      guard++;
      uniqueId = `INV-${ymd}-${chosenSeq}-${Math.random().toString(36).slice(2, 5)}`;
    } while (existingInvIds.has(uniqueId) && guard < 20);
  }

  return {
    seq: chosenSeq,
    dailyInvoiceNumber,
    id: uniqueId,
    dayStartAt: serverState.invoiceSequenceState.dayStartAt,
  };
}

function assignStationKotSequences(ticket, preserveUnifiedSeq = false) {
  if (!ticket || !ticket.id || ticket.isSettled || isCancelOrMinusTicket(ticket)) {
    return { hasMain: false, hasJuice: false, assigned: false };
  }
  const isPrinterTest =
    String(ticket.id || '').toUpperCase().startsWith('TEST-') ||
    String(ticket.tableId || '').toUpperCase() === 'TEST' ||
    String(ticket.tableName || '').toUpperCase().includes('PRINTER TEST');
  if (isPrinterTest) {
    return { hasMain: false, hasJuice: false, assigned: false };
  }
  ensureKotSequenceForActiveShift();
  const seqState = serverState.kotSequenceState;
  const currentShiftId = seqState.shiftId;
  const { hasMain, hasJuice, mainItems, juiceItems } = printerHelper && typeof printerHelper.normalizeTicketStations === 'function'
    ? printerHelper.normalizeTicketStations(ticket, serverState.menuItems || [], true)
    : { hasMain: true, hasJuice: false, mainItems: ticket.items || [], juiceItems: [] };

  const existingTicket = (Array.isArray(serverState.tickets) ? serverState.tickets : []).find((t) => t && t.id === ticket.id);
  const existingMainLedger = seqState.ledger.main.find((e) => e && e.ticketId === ticket.id);
  const existingJuiceLedger = seqState.ledger.juice.find((e) => e && e.ticketId === ticket.id);

  if (existingTicket) {
    if (!ticket.kotShiftId && existingTicket.kotShiftId) ticket.kotShiftId = existingTicket.kotShiftId;
    if (!ticket.unifiedOrderSeq && existingTicket.unifiedOrderSeq) ticket.unifiedOrderSeq = existingTicket.unifiedOrderSeq;
    if (!ticket.kitchenKotSeq && existingTicket.kitchenKotSeq) ticket.kitchenKotSeq = existingTicket.kitchenKotSeq;
    if (!ticket.juiceKotSeq && existingTicket.juiceKotSeq) ticket.juiceKotSeq = existingTicket.juiceKotSeq;
  }
  if (existingMainLedger && !ticket.kitchenKotSeq) {
    ticket.kitchenKotSeq = existingMainLedger.seq;
    ticket.kotShiftId = ticket.kotShiftId || currentShiftId;
  }
  if (existingJuiceLedger && !ticket.juiceKotSeq) {
    ticket.juiceKotSeq = existingJuiceLedger.seq;
    ticket.kotShiftId = ticket.kotShiftId || currentShiftId;
  }

  if (!ticket.kotShiftId) {
    ticket.kotShiftId = currentShiftId;
  }

  // Allocate or reuse Unified Order / Invoice / KOT Sequence so Order # === Invoice # === KOT #!
  const ownerKey =
    ticket.tableId && ticket.tableId !== 'takeaway' && ticket.tableId !== 'delivery'
      ? String(ticket.tableId)
      : '';
  if (!existingTicket && !(preserveUnifiedSeq && Number(ticket.unifiedOrderSeq || 0) > 0)) {
    const unified = allocateServerUnifiedOrderSeq({
      ownerKey,
      requestedSeq: Number(ticket.unifiedOrderSeq || ticket.kitchenKotSeq || ticket.juiceKotSeq || 0),
      isFinalSettlement: false,
    });
    ticket.unifiedOrderSeq = unified.seq;
  } else if (!ticket.unifiedOrderSeq) {
    const unified = allocateServerUnifiedOrderSeq({
      ownerKey,
      requestedSeq: Number(ticket.kitchenKotSeq || ticket.juiceKotSeq || 0),
      isFinalSettlement: false,
    });
    ticket.unifiedOrderSeq = unified.seq;
  }
  const unifiedSeq = Number(ticket.unifiedOrderSeq);
  if (!ticket.invoiceNumber && unifiedSeq > 0) {
    ticket.invoiceNumber = `INV-${unifiedSeq}`;
  }

  if (!ticket.stationStatuses || typeof ticket.stationStatuses !== 'object') {
    ticket.stationStatuses = {};
  }
  if (hasMain && !ticket.stationStatuses.main) {
    ticket.stationStatuses.main = ticket.status || 'pending';
  }
  if (hasJuice && !ticket.stationStatuses.juice) {
    ticket.stationStatuses.juice = ticket.status || 'pending';
  }

  if (!ticket.kotDelivery || typeof ticket.kotDelivery !== 'object') {
    ticket.kotDelivery = { serverAckAt: Date.now() };
  } else if (!ticket.kotDelivery.serverAckAt) {
    ticket.kotDelivery.serverAckAt = Date.now();
  }

  let assignedNew = false;
  if (hasMain) {
    ticket.kitchenKotSeq = existingMainLedger ? existingMainLedger.seq : unifiedSeq;
    seqState.kitchenSeq = Math.max(Number(seqState.kitchenSeq || 0), Number(ticket.kitchenKotSeq || 0));
    if (!existingMainLedger) {
      assignedNew = true;
      seqState.ledger.main.push({
        seq: ticket.kitchenKotSeq,
        ticketId: ticket.id,
        tableId: ticket.tableId || '',
        tableName: ticket.tableName || 'Takeaway',
        server: ticket.server || 'Staff',
        isAddOn: Boolean(ticket.isAddOn),
        roundNumber: ticket.roundNumber || 1,
        timePlaced: Number(ticket.timePlaced || Date.now()),
        itemCount: mainItems.reduce((s, it) => s + (Number(it?.qty) || 1), 0),
        itemsSummary: mainItems.map((it) => `${it?.qty || 1}x ${it?.name || ''}`).join(', ').slice(0, 180),
        status: ticket.stationStatuses.main || ticket.status || 'pending',
        printStatus: 'queued',
        printError: null,
        stationAckAt: null,
      });
      if (seqState.ledger.main.length > 400) seqState.ledger.main = seqState.ledger.main.slice(-400);
    }
  }

  if (hasJuice) {
    ticket.juiceKotSeq = existingJuiceLedger ? existingJuiceLedger.seq : unifiedSeq;
    seqState.juiceSeq = Math.max(Number(seqState.juiceSeq || 0), Number(ticket.juiceKotSeq || 0));
    if (!existingJuiceLedger) {
      assignedNew = true;
      seqState.ledger.juice.push({
        seq: ticket.juiceKotSeq,
        ticketId: ticket.id,
        tableId: ticket.tableId || '',
        tableName: ticket.tableName || 'Takeaway',
        server: ticket.server || 'Staff',
        isAddOn: Boolean(ticket.isAddOn),
        roundNumber: ticket.roundNumber || 1,
        timePlaced: Number(ticket.timePlaced || Date.now()),
        itemCount: juiceItems.reduce((s, it) => s + (Number(it?.qty) || 1), 0),
        itemsSummary: juiceItems.map((it) => `${it?.qty || 1}x ${it?.name || ''}`).join(', ').slice(0, 180),
        status: ticket.stationStatuses.juice || ticket.status || 'pending',
        printStatus: 'queued',
        printError: null,
        stationAckAt: null,
      });
      if (seqState.ledger.juice.length > 400) seqState.ledger.juice = seqState.ledger.juice.slice(-400);
    }
  }

  return { hasMain, hasJuice, assigned: assignedNew, unifiedOrderSeq: unifiedSeq };
}

function syncTicketStatusToLedger(ticket) {
  if (!ticket || !ticket.id) return;
  if (ticket.kitchenKotSeq) {
    const stStatus = ticket.isSettled ? (ticket.status === 'served' ? 'served' : 'settled') : (ticket.stationStatuses?.main || ticket.status || 'pending');
    updateKotLedgerEntry(ticket.id, 'main', { status: stStatus, tableName: ticket.tableName || 'Takeaway' });
  }
  if (ticket.juiceKotSeq) {
    const stStatus = ticket.isSettled ? (ticket.status === 'served' ? 'served' : 'settled') : (ticket.stationStatuses?.juice || ticket.status || 'pending');
    updateKotLedgerEntry(ticket.id, 'juice', { status: stStatus, tableName: ticket.tableName || 'Takeaway' });
  }
}

// Phase 3 #8: Windows Antivirus / Defender Lock-Resilient Atomic JSON Writers
// Retries EPERM/EBUSY/EACCES on rename with progressive backoff, falls back safely, and never leaks .tmp files!
const RETRYABLE_WIN_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EAGAIN']);

function writeJsonFileCrashSafe(filePath, contentStr) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const fd = fs.openSync(tmpFile, 'w');
    try {
      fs.writeSync(fd, contentStr, 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    let renamed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        fs.renameSync(tmpFile, filePath);
        renamed = true;
        break;
      } catch (err) {
        if (!RETRYABLE_WIN_FS_CODES.has(err?.code) || attempt === 3) {
          if (RETRYABLE_WIN_FS_CODES.has(err?.code)) {
            if (typeof serverHealthMetrics !== 'undefined') serverHealthMetrics.diskWriteRetries++;
            // Safe direct overwrite fallback when AV briefly locks target rename
            fs.copyFileSync(tmpFile, filePath);
            renamed = true;
            try { fs.unlinkSync(tmpFile); } catch (_) { }
            break;
          }
          throw err;
        }
        if (typeof serverHealthMetrics !== 'undefined') serverHealthMetrics.diskWriteRetries++;
        const waitUntil = Date.now() + 35 * (attempt + 1);
        while (Date.now() < waitUntil) { /* brief sync backoff */ }
      }
    }
    if (!renamed) {
      fs.copyFileSync(tmpFile, filePath);
      try { fs.unlinkSync(tmpFile); } catch (_) { }
    }
  } catch (err) {
    if (typeof serverHealthMetrics !== 'undefined') serverHealthMetrics.diskWriteFailures++;
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) { }
    throw err;
  }
}

// Non-blocking crash-safe atomic write with 5x Windows AV lock retry + fallback (Phase 3 #8)
async function writeJsonFileCrashSafeAsync(filePath, contentStr) {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 5)}.tmp`;
  try {
    const fh = await fs.promises.open(tmpFile, 'w');
    try {
      await fh.writeFile(contentStr, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    const backoffs = [40, 80, 140, 220, 320];
    let renamed = false;
    for (let attempt = 0; attempt <= backoffs.length; attempt++) {
      try {
        await fs.promises.rename(tmpFile, filePath);
        renamed = true;
        break;
      } catch (err) {
        if (!RETRYABLE_WIN_FS_CODES.has(err?.code)) throw err;
        if (typeof serverHealthMetrics !== 'undefined') serverHealthMetrics.diskWriteRetries++;
        if (attempt === backoffs.length) {
          // Final fallback: direct copyFile overwrite + remove tmpFile (zero data loss, zero orphan .tmp!)
          await fs.promises.copyFile(tmpFile, filePath);
          try { await fs.promises.unlink(tmpFile); } catch (_) { }
          renamed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, backoffs[attempt]));
      }
    }
    if (!renamed) {
      await fs.promises.copyFile(tmpFile, filePath);
      try { await fs.promises.unlink(tmpFile); } catch (_) { }
    }
  } catch (err) {
    if (typeof serverHealthMetrics !== 'undefined') serverHealthMetrics.diskWriteFailures++;
    try { await fs.promises.unlink(tmpFile); } catch (_) { }
    throw err;
  }
}

// Phase 3 #8: Sweep stale orphan *.tmp files (older than 5 mins) left by previous power cuts / AV locks
function cleanupOrphanTmpFiles() {
  const dirs = [__dirname, BACKUP_DIR, VAULT_DIR, VAULT_BACKUP_DIR];
  const cutoff = Date.now() - 5 * 60 * 1000;
  let cleaned = 0;
  for (const d of dirs) {
    try {
      if (!d || !fs.existsSync(d)) continue;
      for (const name of fs.readdirSync(d)) {
        if (!name.endsWith('.tmp')) continue;
        const full = path.join(d, name);
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.mtimeMs < cutoff) {
            fs.unlinkSync(full);
            cleaned++;
          }
        } catch (_) { }
      }
    } catch (_) { }
  }
  if (cleaned > 0 && typeof serverHealthMetrics !== 'undefined') {
    serverHealthMetrics.orphanTmpCleaned += cleaned;
    console.log(`[Sultan Hub Storage] Cleaned ${cleaned} stale orphan .tmp file(s).`);
  }
  return cleaned;
}

// Phase 3 #9: Automatic Backup Retention Pruning (keep 30 days daily + 15 newest deploy/recovery folders)
function pruneOldBackups(dirPath) {
  let removed = 0;
  try {
    if (!dirPath || !fs.existsSync(dirPath)) return 0;
    const entries = fs.readdirSync(dirPath);
    const dailyFiles = [];
    const snapshotDirs = [];
    const cutoff30Days = Date.now() - 30 * 24 * 60 * 60 * 1000;

    for (const name of entries) {
      const full = path.join(dirPath, name);
      let st;
      try { st = fs.statSync(full); } catch (_) { continue; }
      if (st.isFile() && /^server-data-\d{4}-\d{2}-\d{2}\.json$/.test(name)) {
        dailyFiles.push({ name, full, mtime: st.mtimeMs });
      } else if (st.isDirectory() && /^(pre-deploy-|recover-v\d+-|auto-snapshot-)/.test(name)) {
        snapshotDirs.push({ name, full, mtime: st.mtimeMs });
      }
    }

    dailyFiles.sort((a, b) => b.mtime - a.mtime);
    for (let i = 30; i < dailyFiles.length; i++) {
      if (dailyFiles[i].mtime < cutoff30Days) {
        try { fs.unlinkSync(dailyFiles[i].full); removed++; } catch (_) { }
      }
    }

    snapshotDirs.sort((a, b) => b.mtime - a.mtime);
    for (let i = 15; i < snapshotDirs.length; i++) {
      try { fs.rmSync(snapshotDirs[i].full, { recursive: true, force: true }); removed++; } catch (_) { }
    }
  } catch (_) { }
  return removed;
}

// Crash-safe immediate sync flush (used on clean shutdown signals) + non-blocking coalesced runtime flush
let primaryFlushTimer = null;
let primaryFlushRunning = false;
let primaryFlushQueued = false;
let mirrorBackupTimer = null;
let mirrorBackupRunning = false;
let lastMirrorBackupAt = 0;
let lastBackupDate = '';
const PRIMARY_FLUSH_DEBOUNCE_MS = 180;
const MIRROR_BACKUP_INTERVAL_MS = 120 * 1000;
let cachedMilestoneHighwaterScore = -1;

function persistStateImmediateOnly() {
  try {
    const jsonStr = JSON.stringify(serverState);
    writeJsonFileCrashSafe(DATA_FILE, jsonStr);
    writeJsonFileCrashSafe(LIVE_MIRROR_FILE, jsonStr);
    return jsonStr;
  } catch (e) {
    console.error('[Sultan Hub] Immediate disk flush error:', e.message);
    return null;
  }
}

async function runCoalescedPrimaryFlush() {
  if (primaryFlushRunning) {
    primaryFlushQueued = true;
    return;
  }
  primaryFlushRunning = true;
  try {
    do {
      primaryFlushQueued = false;
      const jsonStr = JSON.stringify(serverState);
      await writeJsonFileCrashSafeAsync(DATA_FILE, jsonStr);
    } while (primaryFlushQueued);
  } catch (e) {
    console.error('[Sultan Hub] Async disk flush error:', e.message);
  } finally {
    primaryFlushRunning = false;
  }
}

async function runAsyncMirrorBackups() {
  if (mirrorBackupRunning) return;
  mirrorBackupRunning = true;
  lastMirrorBackupAt = Date.now();
  try {
    const payloadStr = JSON.stringify(serverState);
    await writeJsonFileCrashSafeAsync(LIVE_MIRROR_FILE, payloadStr);
    await fs.promises.mkdir(BACKUP_DIR, { recursive: true });

    const today = new Date().toISOString().split('T')[0];
    const dailyPath = path.join(BACKUP_DIR, `server-data-${today}.json`);
    if (today !== lastBackupDate || !fs.existsSync(dailyPath)) {
      let allowDailyWrite = true;
      if (fs.existsSync(dailyPath)) {
        try {
          const existingDaily = JSON.parse(await fs.promises.readFile(dailyPath, 'utf8'));
          if (countNonAutoBeverageInventory(existingDaily.inventory) > countNonAutoBeverageInventory(serverState.inventory)) {
            allowDailyWrite = false;
          }
        } catch (_) { }
      }
      if (allowDailyWrite) {
        await writeJsonFileCrashSafeAsync(dailyPath, payloadStr);
      }
      lastBackupDate = today;
      // Run daily maintenance pruning & orphan .tmp cleanup (Phase 3 #8 & #9)
      pruneOldBackups(BACKUP_DIR);
      pruneOldBackups(VAULT_BACKUP_DIR);
      cleanupOrphanTmpFiles();
    }

    // External Windows AppData Database Vault + cross-folder mirrors (100% async, never stalls POS!)
    try {
      await fs.promises.mkdir(VAULT_DIR, { recursive: true });
      await fs.promises.mkdir(VAULT_BACKUP_DIR, { recursive: true });
      await writeJsonFileCrashSafeAsync(VAULT_DATA_FILE, payloadStr);
      await writeJsonFileCrashSafeAsync(VAULT_LIVE_MIRROR_FILE, payloadStr);
      const vaultDailyPath = path.join(VAULT_BACKUP_DIR, `server-data-${today}.json`);
      if (!fs.existsSync(vaultDailyPath)) {
        await writeJsonFileCrashSafeAsync(vaultDailyPath, payloadStr);
      }
      for (const extraDataFile of [
        'C:\\SultanRestaurant\\server-data.json',
        'C:\\Users\\Nizaam Digital Sol\\Desktop\\SultanResturant\\server-data.json',
        'C:\\Users\\Nizaam Digital Sol\\Desktop\\SultanRestaurant-App\\server-data.json',
      ]) {
        try {
          if (path.resolve(extraDataFile) !== path.resolve(DATA_FILE) && fs.existsSync(path.dirname(extraDataFile))) {
            await writeJsonFileCrashSafeAsync(extraDataFile, payloadStr);
          }
        } catch (_) { }
      }
    } catch (_) { }

    const curCatsCount = Array.isArray(serverState.inventoryCategories) ? serverState.inventoryCategories.length : 0;
    const curRawCount = countNonAutoBeverageInventory(serverState.inventory);
    const curSupsCount = Array.isArray(serverState.suppliers) ? serverState.suppliers.length : 0;
    const curPosCount = Array.isArray(serverState.purchaseOrders) ? serverState.purchaseOrders.length : 0;
    const curExpsCount = Array.isArray(serverState.expenses) ? serverState.expenses.length : 0;
    const curAstsCount = Array.isArray(serverState.assets) ? serverState.assets.length : 0;
    if (curCatsCount > 9 || curRawCount > 0 || curSupsCount > 0 || curPosCount > 0 || curExpsCount > 0 || curAstsCount > 0) {
      const curScore = curCatsCount * 50 + curRawCount * 100 + curSupsCount * 80 + curPosCount * 60 + curExpsCount * 40 + curAstsCount * 60;
      if (curScore > cachedMilestoneHighwaterScore) {
        for (const mDir of [BACKUP_DIR, VAULT_BACKUP_DIR]) {
          try {
            await fs.promises.mkdir(mDir, { recursive: true });
            const milestonePath = path.join(mDir, 'milestone-highwater.json');
            let prevScore = cachedMilestoneHighwaterScore;
            if (prevScore < 0 && fs.existsSync(milestonePath)) {
              try {
                const prevM = JSON.parse(await fs.promises.readFile(milestonePath, 'utf8'));
                const pCats = Array.isArray(prevM.inventoryCategories) ? prevM.inventoryCategories.length : 0;
                const pRaw = countNonAutoBeverageInventory(prevM.inventory);
                const pSups = Array.isArray(prevM.suppliers) ? prevM.suppliers.length : 0;
                const pPos = Array.isArray(prevM.purchaseOrders) ? prevM.purchaseOrders.length : 0;
                const pExps = Array.isArray(prevM.expenses) ? prevM.expenses.length : 0;
                const pAsts = Array.isArray(prevM.assets) ? prevM.assets.length : 0;
                prevScore = pCats * 50 + pRaw * 100 + pSups * 80 + pPos * 60 + pExps * 40 + pAsts * 60;
              } catch (_) { }
            }
            if (curScore >= prevScore) {
              await writeJsonFileCrashSafeAsync(milestonePath, payloadStr);
            }
          } catch (_) { }
        }
        cachedMilestoneHighwaterScore = curScore;
      }
    }
  } catch (e) {
    console.error('[Sultan Hub] Failed to save mirror state to disk:', e.message);
  } finally {
    mirrorBackupRunning = false;
  }
}

function persistState(opts = {}) {
  serverHealthMetrics.lastPersistAt = Date.now();
  // Phase 3 #10: Critical financial events (settle-bill, shift-close, send-kot) flush with 0ms debounce
  // so sudden power cut right after taking cash never loses the bill!
  if (opts && opts.critical) {
    if (primaryFlushTimer) {
      clearTimeout(primaryFlushTimer);
      primaryFlushTimer = null;
    }
    runCoalescedPrimaryFlush();
  } else if (!primaryFlushTimer) {
    primaryFlushTimer = setTimeout(() => {
      primaryFlushTimer = null;
      runCoalescedPrimaryFlush();
    }, PRIMARY_FLUSH_DEBOUNCE_MS);
  } else {
    primaryFlushQueued = true;
  }

  const now = Date.now();
  const elapsed = now - lastMirrorBackupAt;
  if (!mirrorBackupTimer) {
    const delay = opts && opts.critical && elapsed >= 15000
      ? 500
      : (elapsed >= MIRROR_BACKUP_INTERVAL_MS ? 1500 : (MIRROR_BACKUP_INTERVAL_MS - elapsed));
    mirrorBackupTimer = setTimeout(() => {
      mirrorBackupTimer = null;
      runAsyncMirrorBackups();
    }, delay);
  }
}

// Run startup orphan .tmp sweep & periodic 6-hour housekeeping (Phase 3 #8 & #9)
setTimeout(() => {
  try {
    cleanupOrphanTmpFiles();
    pruneOldBackups(BACKUP_DIR);
    pruneOldBackups(VAULT_BACKUP_DIR);
  } catch (_) { }
}, 4000);
const storageHousekeepingTimer = setInterval(() => {
  try {
    cleanupOrphanTmpFiles();
    pruneOldBackups(BACKUP_DIR);
    pruneOldBackups(VAULT_BACKUP_DIR);
  } catch (_) { }
}, 6 * 60 * 60 * 1000);
if (typeof storageHousekeepingTimer.unref === 'function') storageHousekeepingTimer.unref();

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  try {
    process.on(sig, () => {
      persistStateImmediateOnly();
      process.exit(0);
    });
  } catch (_) { }
}

// -------------------------------------------------------------
// CENTRAL AUTO-FLOW ENGINE FOR KDS ORDERS
// 1. Pending -> Cooking after 30 seconds
// 2. Cooking -> Ready when preparation timer expires
// 3. Ready -> Served (Dispatched) after 1.5 minutes (90 seconds)
// -------------------------------------------------------------
const autoStartedServerTicketIds = new Set();
const autoReadyServerTicketIds = new Set();
const autoDispatchedServerTicketIds = new Set();

setInterval(() => {
  if (!Array.isArray(serverState.tickets) || serverState.tickets.length === 0) return;
  const now = Date.now();
  let stateModified = false;

  for (const ticket of serverState.tickets) {
    if (!ticket || !ticket.id) continue;

    const hasMainIt = Array.isArray(ticket.items) && ticket.items.some(i => (i?.station || 'main') === 'main');
    const hasJuiceIt = Array.isArray(ticket.items) && ticket.items.some(i => i?.station === 'juice');
    if (!ticket.stationStatuses) ticket.stationStatuses = {};
    if (hasMainIt && !ticket.stationStatuses.main) ticket.stationStatuses.main = ticket.status || 'pending';
    if (hasJuiceIt && !ticket.stationStatuses.juice) ticket.stationStatuses.juice = ticket.status || 'pending';
    if (!hasMainIt) delete ticket.stationStatuses.main;
    if (!hasJuiceIt) delete ticket.stationStatuses.juice;

    // 1. Pending -> Cooking after 30s (checks overall OR per-station pending)
    const isAnyPending = ticket.status === 'pending' ||
      (hasMainIt && ticket.stationStatuses.main === 'pending') ||
      (hasJuiceIt && ticket.stationStatuses.juice === 'pending');

    if (isAnyPending) {
      const placedAt = ticket.timePlaced || now;
      const elapsedMs = now - placedAt;

      if (elapsedMs >= 30000 && !autoStartedServerTicketIds.has(ticket.id)) {
        autoStartedServerTicketIds.add(ticket.id);
        if (ticket.status === 'pending') ticket.status = 'cooking';
        if (!ticket.cookingStartedAt) ticket.cookingStartedAt = now;

        if (hasMainIt && (!ticket.stationStatuses.main || ticket.stationStatuses.main === 'pending')) {
          ticket.stationStatuses.main = 'cooking';
        }
        if (hasJuiceIt && (!ticket.stationStatuses.juice || ticket.stationStatuses.juice === 'pending')) {
          ticket.stationStatuses.juice = 'cooking';
        }

        if (Array.isArray(ticket.items)) {
          ticket.items = ticket.items.map(it => ({
            ...it,
            itemStatus: (it.itemStatus === 'ready' || it.itemStatus === 'served') ? it.itemStatus : 'cooking'
          }));
        }

        stateModified = true;
        console.log(`[Sultan Hub Auto-Cooking] Ticket #${ticket.id} (${ticket.tableName || 'Takeaway'}) auto-transitioned to COOKING after 30s.`);

        const kdsNotifsOn = isKdsNotificationsEnabled();
        const stationLabel = 'Kitchen';
        const cookingAlert = kdsNotifsOn ? {
          id: `cook_${ticket.id}_all_${now}`,
          ticketId: ticket.id,
          tableId: ticket.tableId,
          tableName: ticket.tableName,
          server: ticket.server,
          station: 'all',
          stationLabel,
          itemsSummary: 'Cooking started! (Timer: 15 mins)',
          type: 'cooking_started',
          estimatedMinutes: 15,
          time: now,
        } : null;
        if (kdsNotifsOn) {
          serverState.lastFoodReadyAlert = cookingAlert;
        } else {
          serverState.lastFoodReadyAlert = null;
        }

        // Auto-synchronize linked online order
        const targetOrdId = ticket.orderId || ticket.orderNumber;
        if (targetOrdId && Array.isArray(serverState.onlineOrders)) {
          const ord = serverState.onlineOrders.find(o => o.id === targetOrdId || o.orderNumber === targetOrdId);
          if (ord && (ord.status === 'CONFIRMED' || ord.status === 'PENDING')) {
            ord.status = 'PREPARING';
            ord.updatedAt = now;
            broadcastToClients({
              type: 'ORDER_STATUS_CHANGED',
              orderId: ord.id,
              orderNumber: ord.orderNumber,
              status: 'PREPARING',
              riderName: ord.riderName,
              riderPhone: ord.riderPhone,
              assignedWaiter: ord.assignedWaiter,
              timestamp: now,
            });
          }
        }

        if (kdsNotifsOn && cookingAlert) {
          broadcastToClients({
            type: 'COOKING_STARTED_ALERT',
            ticketId: ticket.id,
            ticket,
            lastFoodReadyAlert: cookingAlert,
            timestamp: now,
          });
        }
      }
    }

    // 2. Cooking -> Ready when preparation timer expires
    else if (ticket.status === 'cooking') {
      const items = Array.isArray(ticket.items) ? ticket.items : [];
      const prepMins = items.length > 0
        ? Math.max(...items.map(i => i.prepTimeMin || 15))
        : (ticket.estimatedPrepTime || 15);
      const allowedMs = prepMins * 60 * 1000;
      const startTime = ticket.cookingStartedAt || ticket.timePlaced || now;
      const elapsedMs = now - startTime;

      if (elapsedMs >= allowedMs && !autoReadyServerTicketIds.has(ticket.id)) {
        autoReadyServerTicketIds.add(ticket.id);
        ticket.status = 'ready';
        ticket.readyAt = now;

        if (!ticket.stationStatuses) {
          ticket.stationStatuses = { main: 'ready', juice: 'ready' };
        } else {
          if (ticket.stationStatuses.main) ticket.stationStatuses.main = 'ready';
          if (ticket.stationStatuses.juice) ticket.stationStatuses.juice = 'ready';
        }

        if (Array.isArray(ticket.items)) {
          ticket.items = ticket.items.map(it => ({
            ...it,
            itemStatus: 'ready',
            completed: true,
            readyAt: it.readyAt || now,
          }));
        }

        stateModified = true;
        console.log(`[Sultan Hub Auto-Ready] Ticket #${ticket.id} (${ticket.tableName || 'Takeaway'}) prep timer (${prepMins}m) expired. Auto-transitioned to READY.`);

        const kdsNotifsOn = isKdsNotificationsEnabled();
        const stationItems = (Array.isArray(ticket.items) ? ticket.items : []).map(i => `${i.qty || 1}x ${i.name}`).join(', ');
        const readyAlert = kdsNotifsOn ? {
          id: `ready_${ticket.id}_all_${now}`,
          ticketId: ticket.id,
          tableId: ticket.tableId,
          tableName: ticket.tableName,
          server: ticket.server,
          station: 'all',
          stationLabel: 'Kitchen',
          itemsSummary: stationItems || 'Order Ready for Pickup',
          type: 'ready',
          time: now,
        } : null;
        if (kdsNotifsOn) {
          serverState.lastFoodReadyAlert = readyAlert;
        } else {
          serverState.lastFoodReadyAlert = null;
        }

        // Auto-synchronize linked online order
        const targetOrdId = ticket.orderId || ticket.orderNumber;
        if (targetOrdId && Array.isArray(serverState.onlineOrders)) {
          const ord = serverState.onlineOrders.find(o => o.id === targetOrdId || o.orderNumber === targetOrdId);
          if (ord && (ord.status === 'PREPARING' || ord.status === 'CONFIRMED')) {
            ord.status = 'READY';
            ord.updatedAt = now;
            broadcastToClients({
              type: 'ORDER_STATUS_CHANGED',
              orderId: ord.id,
              orderNumber: ord.orderNumber,
              status: 'READY',
              riderName: ord.riderName,
              riderPhone: ord.riderPhone,
              assignedWaiter: ord.assignedWaiter,
              timestamp: now,
            });
          }
        }

        if (kdsNotifsOn && readyAlert) {
          broadcastToClients({
            type: 'FOOD_READY_ALERT',
            ticketId: ticket.id,
            ticket,
            lastFoodReadyAlert: readyAlert,
            timestamp: now,
          });
        }
      }
    }

    // 3. Ready -> Served (Dispatched) after 1.5 minutes (90 seconds) — works both overall and per-station!
    else if (
      ticket.status === 'ready' ||
      (hasMainIt && ticket.stationStatuses.main === 'ready') ||
      (hasJuiceIt && ticket.stationStatuses.juice === 'ready')
    ) {
      const items = Array.isArray(ticket.items) ? ticket.items : [];
      const readyAt = ticket.readyAt || Math.max(0, ...items.map(i => i.readyAt || 0)) || ticket.timePlaced || now;
      const elapsedReadyMs = now - readyAt;

      if (elapsedReadyMs >= 90000 && !autoDispatchedServerTicketIds.has(ticket.id)) {
        autoDispatchedServerTicketIds.add(ticket.id);
        if (hasMainIt && ticket.stationStatuses.main === 'ready') {
          ticket.stationStatuses.main = 'served';
        }
        if (hasJuiceIt && ticket.stationStatuses.juice === 'ready') {
          ticket.stationStatuses.juice = 'served';
        }

        if (Array.isArray(ticket.items)) {
          ticket.items = ticket.items.map(it => {
            const st = it?.station === 'juice' ? 'juice' : 'main';
            if (ticket.stationStatuses[st] === 'served' || it.itemStatus === 'ready') {
              return {
                ...it,
                itemStatus: 'served',
                completed: true,
              };
            }
            return it;
          });
        }

        const activeStVals = Object.values(ticket.stationStatuses).filter(Boolean);
        if (activeStVals.length === 0 || activeStVals.every(s => s === 'served')) {
          ticket.status = 'served';
        } else if (activeStVals.every(s => s === 'ready' || s === 'served')) {
          ticket.status = 'ready';
        }

        if (serverState.lastFoodReadyAlert && serverState.lastFoodReadyAlert.ticketId === ticket.id) {
          serverState.lastFoodReadyAlert = null;
        }

        stateModified = true;
        console.log(`[Sultan Hub Auto-Dispatch] Ticket #${ticket.id} (${ticket.tableName || 'Takeaway'}) 1.5 mins elapsed since ready. Auto-dispatched (SERVED).`);

        // Auto-synchronize linked online order
        const targetOrdId = ticket.orderId || ticket.orderNumber;
        if (targetOrdId && Array.isArray(serverState.onlineOrders)) {
          const ord = serverState.onlineOrders.find(o => o.id === targetOrdId || o.orderNumber === targetOrdId);
          if (ord && ord.status === 'READY') {
            ord.status = 'SERVED';
            ord.updatedAt = now;
            broadcastToClients({
              type: 'ORDER_STATUS_CHANGED',
              orderId: ord.id,
              orderNumber: ord.orderNumber,
              status: 'SERVED',
              riderName: ord.riderName,
              riderPhone: ord.riderPhone,
              assignedWaiter: ord.assignedWaiter,
              timestamp: now,
            });
          }
        }

        broadcastToClients({
          type: 'TICKET_DISPATCHED',
          ticketId: ticket.id,
          ticket,
          timestamp: now,
        });
      }
    }
  }

  if (stateModified) {
    persistState();
    broadcastToClients({
      type: 'SERVER_BROADCAST',
      state: {
        tickets: serverState.tickets,
        lastFoodReadyAlert: serverState.lastFoodReadyAlert,
        onlineOrders: serverState.onlineOrders,
      },
      timestamp: now,
    });
  }
}, 3000);

// Simple in-memory rate limiter for public endpoints
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 200;
const rateLimitMap = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const record = rateLimitMap.get(ip) || { count: 0, resetTime: now + RATE_LIMIT_WINDOW_MS };

  if (now > record.resetTime) {
    record.count = 1;
    record.resetTime = now + RATE_LIMIT_WINDOW_MS;
    rateLimitMap.set(ip, record);
    return true;
  }

  record.count++;
  rateLimitMap.set(ip, record);
  return record.count <= MAX_REQUESTS_PER_WINDOW;
}

// Helper: Sanitize public menu item (Strip sensitive margin, cost, supplier notes)
function sanitizeMenuItem(item) {
  const lowerName = (item.name || '').toLowerCase().trim();
  const visual = PRESET_VISUALS[lowerName] || {};
  const rawImg = (item.imageUri || item.imageUrl || '').trim();
  const isBuiltIn = typeof item.id === 'string' && item.id.startsWith('slt-');
  const resolvedImg = (isBuiltIn && (!rawImg || rawImg.toLowerCase().includes('images.unsplash.com/photo-')))
    ? `/menu-images/${item.id}.jpg`
    : (rawImg || visual.imageUri || 'https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=800&q=80');

  return {
    id: item.id || `m-${Date.now()}`,
    name: item.name,
    urduName: item.urduName || undefined,
    price: Number(item.price) || 0,
    category: item.category || visual.category || 'Mains',
    region: item.region || undefined,
    station: item.station || undefined,
    prepTimeMin: item.prepTimeMin || undefined,
    description: item.description || visual.description || `${item.name} prepared freshly with authentic royal spices.`,
    imageUri: resolvedImg,
    imageUrl: resolvedImg,
    badge: item.badge || visual.badge || undefined,
    isPopular: item.isPopular || item.badge === 'Chef Special' || item.badge === 'Best Seller',
    isAvailable: item.isAvailable !== false,
    rating: Number(item.rating || visual.rating || 4.8),
    preparationTimeMinutes: Number(item.preparationTimeMinutes || visual.prepTime || 20),
    variants: Array.isArray(item.variants) ? item.variants.map(v => ({ name: v.name, price: Number(v.price) })) : undefined,
    isDeal: Boolean(item.isDeal),
    dealOriginalPrice: item.dealOriginalPrice ? Number(item.dealOriginalPrice) : undefined,
    dealItems: item.dealItems || undefined
  };
}

// Phase 5 #14 & #15: Sliding-Window IP Rate Limiter (protects auth login & public QR order endpoints from brute-force / spam)
const ipRateLimitBuckets = new Map();
function checkIpRateLimit(bucketName, rawIp, maxHits, windowMs) {
  const ip = String(rawIp || 'unknown').replace(/^::ffff:/, '').trim() || 'unknown';
  const key = `${bucketName}::${ip}`;
  const now = Date.now();
  const cutoff = now - windowMs;
  const prev = ipRateLimitBuckets.get(key) || [];
  const recent = prev.filter((ts) => ts > cutoff);
  if (recent.length >= maxHits) {
    const oldest = recent[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    ipRateLimitBuckets.set(key, recent);
    return { allowed: false, retryAfterSec, hits: recent.length, ip };
  }
  recent.push(now);
  ipRateLimitBuckets.set(key, recent);
  if (ipRateLimitBuckets.size > 2000) {
    for (const [k, arr] of ipRateLimitBuckets.entries()) {
      if (!arr.length || arr[arr.length - 1] < cutoff) ipRateLimitBuckets.delete(k);
    }
  }
  return { allowed: true, retryAfterSec: 0, hits: recent.length, ip };
}

// Helper: Read JSON request body
function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON format'));
      }
    });
    req.on('error', err => reject(err));
  });
}

// =========================================================================
// READ-ONLY SERVER HEALTH TELEMETRY (Zero state mutation, ~0.1ms snapshot)
// =========================================================================
const SERVER_WEB_VERSION = 149;

/**
 * Resolves the authoritative Shift ID for a Playland ticket based on its payment/issue timestamp.
 * Guarantees historical tickets from prior days/shifts are NEVER mis-stamped onto today's open shift,
 * while tickets paid past midnight (e.g., 12:30 AM - 03:30 AM) inside an open shift cleanly stay inside that open shift!
 */
function resolvePlaylandTicketShiftId(ticket, shiftsList, openShift) {
  if (!ticket) return undefined;
  const isPaid = ticket.status !== 'refunded' && ticket.billStatus !== 'pending' && ticket.billStatus !== 'refunded';
  const payTs = Number(ticket.paidAt || ticket.issuedAt || 0);
  const shifts = Array.isArray(shiftsList) ? shiftsList : [];

  // 1. If ticket already has a shiftId, keep it ONLY if it is timestamp-consistent (never paid BEFORE that shift opened!)
  if (ticket.shiftId) {
    const matched = shifts.find((s) => s && s.id === ticket.shiftId);
    if (!matched) {
      return ticket.shiftId; // Unknown/archived shift ID — preserve as-is
    }
    const mStart = Number(matched.openedAt || 0);
    const mEnd = matched.status === 'open' || !matched.closedAt ? Number.MAX_SAFE_INTEGER : Number(matched.closedAt);
    if (!payTs || (payTs >= mStart - 60000 && payTs <= mEnd + 60000)) {
      return matched.id;
    }
    // Mis-stamped historical ticket (e.g., paid 2 days before matched.openedAt) -> fall through to resolve true shift!
  }

  if (!isPaid) return undefined;

  // 2. If currently open shift covers payTs (including post-midnight while still open), attribute to openShift
  if (openShift && openShift.id && (!payTs || payTs >= Number(openShift.openedAt || 0) - 60000)) {
    return openShift.id;
  }

  // 3. Otherwise locate the historical closed shift whose [openedAt, closedAt] window contains payTs
  if (payTs > 0) {
    const histShift = shifts.find((s) => {
      if (!s || !s.id) return false;
      const sStart = Number(s.openedAt || 0);
      const sEnd = s.status === 'open' || !s.closedAt ? Number.MAX_SAFE_INTEGER : Number(s.closedAt);
      return sStart > 0 && payTs >= sStart - 60000 && payTs <= sEnd + 60000;
    });
    if (histShift) return histShift.id;
  }

  return undefined;
}
const MAX_HEALTH_HISTORY = 180; // 6 minutes @ 2s intervals (~15 KB RAM)
const serverHealthMetrics = {
  startedAt: Date.now(),
  lastCpuUsage: process.cpuUsage(),
  lastCpuWallAt: Date.now(),
  cpuPercent: 0,
  cpuInstantPercent: 0,
  cpuRollingSamples: [],
  eventLoopLagMs: 0,
  maxEventLoopLagMs: 0,
  lastPersistAt: Date.now(),
  broadcastTimestamps: [],
  stateBroadcastTimestamps: [],
  syncPostTimestamps: [],
  wsUpdateTimestamps: [],
  wsSenderEvents: [],
  kotSendTimestamps: [],
  totalKotsSinceStart: 0,
  recentBroadcasts: [],
  history: [],
  cachedBackupInfo: { checkedAt: 0, name: null, mtimeMs: 0 },
  cachedDbSizeMb: { checkedAt: 0, mb: 0 },
  cachedDiskInfo: { checkedAt: 0, freeGb: null, totalGb: null, usedPercent: null, logSizeMb: 0, vaultAgoSec: null },
  diskWriteRetries: 0,
  diskWriteFailures: 0,
  orphanTmpCleaned: 0,
  startupLanIp: '',
};

function recordRollingMetric(arr, nowMs = Date.now()) {
  arr.push(nowMs);
  if (arr.length > 600) {
    arr.splice(0, arr.length - 400);
  }
}

function countLastMinute(arr, nowMs = Date.now()) {
  const cutoff = nowMs - 60000;
  let i = 0;
  while (i < arr.length && arr[i] < cutoff) i++;
  if (i > 0) arr.splice(0, i);
  return arr.length;
}

// Lightweight 2s background sampler (unref'd so clean shutdown/tests never hang)
let healthSamplerExpectedAt = Date.now() + 2000;
const healthSamplerTimer = setInterval(() => {
  const now = Date.now();
  const lag = Math.max(0, now - healthSamplerExpectedAt);
  healthSamplerExpectedAt = now + 2000;
  serverHealthMetrics.eventLoopLagMs = lag;
  if (lag > serverHealthMetrics.maxEventLoopLagMs) {
    serverHealthMetrics.maxEventLoopLagMs = lag;
  }
  const wallDeltaMs = Math.max(1, now - serverHealthMetrics.lastCpuWallAt);
  const cpuDelta = process.cpuUsage(serverHealthMetrics.lastCpuUsage);
  serverHealthMetrics.lastCpuUsage = process.cpuUsage();
  serverHealthMetrics.lastCpuWallAt = now;
  const rawPct = Math.round((((cpuDelta.user + cpuDelta.system) / (wallDeltaMs * 1000)) * 100) * 10) / 10;
  serverHealthMetrics.cpuInstantPercent = rawPct;
  serverHealthMetrics.cpuRollingSamples.push(rawPct);
  if (serverHealthMetrics.cpuRollingSamples.length > 5) {
    serverHealthMetrics.cpuRollingSamples.shift();
  }
  const avgPct = Math.round(
    (serverHealthMetrics.cpuRollingSamples.reduce((a, b) => a + b, 0) / serverHealthMetrics.cpuRollingSamples.length) * 10
  ) / 10;
  serverHealthMetrics.cpuPercent = avgPct;

  const mem = process.memoryUsage();
  let wsCount = 0;
  try { wsCount = wss && wss.clients ? wss.clients.size : 0; } catch (_) { }
  serverHealthMetrics.history.push({
    t: now,
    cpu: avgPct,
    cpuRaw: rawPct,
    lag,
    ram: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
    heap: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
    sync: countLastMinute(serverHealthMetrics.broadcastTimestamps, now),
    stateSync: countLastMinute(serverHealthMetrics.stateBroadcastTimestamps, now),
    posts: countLastMinute(serverHealthMetrics.syncPostTimestamps, now) + countLastMinute(serverHealthMetrics.wsUpdateTimestamps, now),
    kots: countLastMinute(serverHealthMetrics.kotSendTimestamps, now),
    ws: wsCount,
  });
  if (serverHealthMetrics.history.length > MAX_HEALTH_HISTORY) {
    serverHealthMetrics.history.splice(0, serverHealthMetrics.history.length - MAX_HEALTH_HISTORY);
  }
}, 2000);
if (typeof healthSamplerTimer.unref === 'function') healthSamplerTimer.unref();

function getStorageHealthCached(nowMs) {
  if (nowMs - serverHealthMetrics.cachedDbSizeMb.checkedAt > 15000) {
    try {
      const st = fs.statSync(DATA_FILE);
      serverHealthMetrics.cachedDbSizeMb = {
        checkedAt: nowMs,
        mb: Math.round((st.size / (1024 * 1024)) * 100) / 100,
      };
    } catch (_) {
      serverHealthMetrics.cachedDbSizeMb = { checkedAt: nowMs, mb: 0 };
    }
  }
  if (nowMs - serverHealthMetrics.cachedBackupInfo.checkedAt > 30000) {
    let latestName = null;
    let latestMtime = 0;
    try {
      const bDir = path.join(__dirname, 'backups');
      if (fs.existsSync(bDir)) {
        for (const f of fs.readdirSync(bDir)) {
          if (!f.endsWith('.json')) continue;
          const st = fs.statSync(path.join(bDir, f));
          if (st.mtimeMs > latestMtime) {
            latestMtime = st.mtimeMs;
            latestName = f;
          }
        }
      }
    } catch (_) { }
    serverHealthMetrics.cachedBackupInfo = { checkedAt: nowMs, name: latestName, mtimeMs: latestMtime };
  }
  if (nowMs - serverHealthMetrics.cachedDiskInfo.checkedAt > 30000) {
    let freeGb = null;
    let totalGb = null;
    let usedPercent = null;
    let logSizeMb = 0;
    let vaultAgoSec = null;
    try {
      if (typeof fs.statfsSync === 'function') {
        const sfs = fs.statfsSync(__dirname);
        const totalBytes = Number(sfs.blocks || 0) * Number(sfs.bsize || 0);
        const freeBytes = Number(sfs.bavail || sfs.bfree || 0) * Number(sfs.bsize || 0);
        if (totalBytes > 0) {
          totalGb = Math.round((totalBytes / (1024 * 1024 * 1024)) * 10) / 10;
          freeGb = Math.round((freeBytes / (1024 * 1024 * 1024)) * 10) / 10;
          usedPercent = Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10;
        }
      }
    } catch (_) { }
    try {
      if (fs.existsSync(SYSTEM_LOGS_FILE)) {
        logSizeMb = Math.round((fs.statSync(SYSTEM_LOGS_FILE).size / (1024 * 1024)) * 100) / 100;
      }
    } catch (_) { }
    try {
      if (fs.existsSync(VAULT_DATA_FILE)) {
        vaultAgoSec = Math.max(0, Math.round((nowMs - fs.statSync(VAULT_DATA_FILE).mtimeMs) / 1000));
      }
    } catch (_) { }
    serverHealthMetrics.cachedDiskInfo = {
      checkedAt: nowMs,
      freeGb,
      totalGb,
      usedPercent,
      logSizeMb,
      vaultAgoSec,
    };
  }
  return {
    dbFileSizeMb: serverHealthMetrics.cachedDbSizeMb.mb,
    lastPersistAgoSec: Math.max(0, Math.round((nowMs - serverHealthMetrics.lastPersistAt) / 1000)),
    lastBackupName: serverHealthMetrics.cachedBackupInfo.name,
    lastBackupAgoSec: serverHealthMetrics.cachedBackupInfo.mtimeMs > 0
      ? Math.max(0, Math.round((nowMs - serverHealthMetrics.cachedBackupInfo.mtimeMs) / 1000))
      : null,
    diskFreeGb: serverHealthMetrics.cachedDiskInfo.freeGb,
    diskTotalGb: serverHealthMetrics.cachedDiskInfo.totalGb,
    diskUsedPercent: serverHealthMetrics.cachedDiskInfo.usedPercent,
    logFileSizeMb: serverHealthMetrics.cachedDiskInfo.logSizeMb,
    vaultMirrorAgoSec: serverHealthMetrics.cachedDiskInfo.vaultAgoSec,
    diskWriteRetries: serverHealthMetrics.diskWriteRetries,
    diskWriteFailures: serverHealthMetrics.diskWriteFailures,
    orphanTmpCleaned: serverHealthMetrics.orphanTmpCleaned,
  };
}

function buildServerHealthSnapshot() {
  const now = Date.now();
  const mem = process.memoryUsage();
  const ramRssMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
  const heapUsedMb = Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10;
  const heapTotalMb = Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10;
  const osFreeMemMb = Math.round(os.freemem() / (1024 * 1024));
  const osTotalMemMb = Math.round(os.totalmem() / (1024 * 1024));

  const broadcastsPerMin = countLastMinute(serverHealthMetrics.broadcastTimestamps, now);
  const stateBroadcastsPerMin = countLastMinute(serverHealthMetrics.stateBroadcastTimestamps, now);
  const syncPostsPerMin = countLastMinute(serverHealthMetrics.syncPostTimestamps, now);
  const wsUpdatesPerMin = countLastMinute(serverHealthMetrics.wsUpdateTimestamps, now);
  const kotsPerMin = countLastMinute(serverHealthMetrics.kotSendTimestamps, now);

  const tables = Array.isArray(serverState.tables) ? serverState.tables : [];
  let occupiedTables = 0;
  let billedTables = 0;
  let availableTables = 0;
  let openPendingAmount = 0;
  for (const t of tables) {
    if (!t) continue;
    if (t.status === 'occupied') {
      occupiedTables++;
      openPendingAmount += Number(t.billTotal || 0);
    } else if (t.status === 'billed') {
      billedTables++;
      openPendingAmount += Number(t.billTotal || 0);
    } else {
      availableTables++;
    }
  }

  const tickets = Array.isArray(serverState.tickets) ? serverState.tickets : [];
  const activeTickets = tickets.filter((tk) => tk && !tk.isSettled && tk.tableId !== 'SETTLED-HISTORY').length;
  const shifts = Array.isArray(serverState.shifts) ? serverState.shifts : [];
  const activeShift = shifts.find((s) => s && s.id === serverState.activeShiftId) || shifts.find((s) => s && s.status === 'open') || null;

  const mkPrinter = (stKey) => {
    const cfg = getStationPrinterConfig(stKey);
    const ag = connectedPrintAgents[stKey] || {};
    const online = cfg.mode === 'agent' ? isPrintAgentOnline(stKey) : cfg.mode !== 'disabled';
    const pendingJobs = Array.isArray(remotePrintQueues[stKey]) ? remotePrintQueues[stKey].length : 0;
    const lastSeenAgoSec = ag.lastSeen ? Math.max(0, Math.round((now - ag.lastSeen) / 1000)) : null;
    return {
      station: stKey,
      mode: cfg.mode,
      online,
      pcName: ag.pcName || (cfg.mode === 'windows' ? os.hostname() : null),
      ip: ag.ip ? String(ag.ip).replace(/^::ffff:/, '') : null,
      activePrinter: ag.activePrinter || cfg.printerName || 'AUTO',
      printEngine: ag.printEngine || cfg.mode,
      agentVersion: ag.agentVersion || null,
      agentOutdated: Boolean(online && cfg.mode === 'agent' && !ag.agentVersion),
      pendingJobs,
      lastSeenAgoSec,
    };
  };
  const kitchen = mkPrinter('main');
  const juice = mkPrinter('juice');

  const rawSessions = Array.isArray(serverState.activeStaffSessions) ? serverState.activeStaffSessions : [];
  const freshSessions = rawSessions
    .filter((s) => {
      if (!s) return false;
      const actTs = Number(s.lastActiveAt || s.loginTime || 0);
      return !actTs || now - actTs < 12 * 60 * 60 * 1000;
    })
    .slice(0, 40)
    .map((s) => {
      const actTs = Number(s.lastActiveAt || s.loginTime || 0);
      return {
        name: s.staffName || s.username || 'Staff',
        role: s.role || '-',
        deviceName: s.deviceName || s.platform || 'Device',
        ip: s.ip ? String(s.ip).replace(/^::ffff:/, '') : '-',
        lastActiveAgoSec: actTs > 0 ? Math.max(0, Math.round((now - actTs) / 1000)) : null,
      };
    });

  const alerts = [];
  let level = 'HEALTHY';
  const elevate = (nextLvl, msg) => {
    alerts.push({ level: nextLvl, message: msg });
    if (nextLvl === 'CRITICAL') level = 'CRITICAL';
    else if (nextLvl === 'WARNING' && level !== 'CRITICAL') level = 'WARNING';
  };

  if (serverHealthMetrics.cpuPercent >= 70) elevate('CRITICAL', `High Server CPU (10s avg): ${serverHealthMetrics.cpuPercent}%`);
  else if (serverHealthMetrics.cpuPercent >= 35) elevate('WARNING', `Elevated Server CPU (10s avg): ${serverHealthMetrics.cpuPercent}%`);

  if (serverHealthMetrics.eventLoopLagMs >= 250) elevate('CRITICAL', `Event-loop stall: ${serverHealthMetrics.eventLoopLagMs}ms`);
  else if (serverHealthMetrics.eventLoopLagMs >= 80) elevate('WARNING', `Event-loop lag: ${serverHealthMetrics.eventLoopLagMs}ms`);

  if (broadcastsPerMin >= 250) elevate('CRITICAL', `High sync broadcast storm: ${broadcastsPerMin}/min`);
  else if (broadcastsPerMin >= 120) elevate('WARNING', `Elevated sync traffic: ${broadcastsPerMin}/min`);

  if (ramRssMb >= 900) elevate('WARNING', `High Node.js RAM usage: ${ramRssMb} MB`);

  if (kitchen.mode === 'agent' && !kitchen.online) elevate('WARNING', 'Kitchen Print Agent is OFFLINE');
  if (juice.mode === 'agent' && !juice.online) elevate('WARNING', 'Juice Bar Print Agent is OFFLINE');

  const totalPendingPrints = kitchen.pendingJobs + juice.pendingJobs;
  if (totalPendingPrints >= 8) elevate('CRITICAL', `${totalPendingPrints} KOT print jobs queued/stuck`);
  else if (totalPendingPrints >= 3) elevate('WARNING', `${totalPendingPrints} KOT print jobs waiting in queue`);

  // Phase 3 #7 & #9 & Phase 5 #14: Live Disk Space, IP Drift, and Weak PIN Security Posture Alerts
  const storageInfo = getStorageHealthCached(now);
  if (storageInfo.diskFreeGb !== null) {
    if (storageInfo.diskFreeGb < 5) elevate('CRITICAL', `CRITICAL LOW DISK SPACE: Only ${storageInfo.diskFreeGb} GB free on server drive!`);
    else if (storageInfo.diskFreeGb < 15) elevate('WARNING', `Low disk space warning: ${storageInfo.diskFreeGb} GB free`);
  }
  if (storageInfo.diskWriteFailures > 0) {
    elevate('WARNING', `${storageInfo.diskWriteFailures} disk write error(s) detected (AV lock/disk check recommended)`);
  }
  const currentLanIp = getServerLanIp();
  if (!serverHealthMetrics.startupLanIp && currentLanIp) {
    serverHealthMetrics.startupLanIp = currentLanIp;
  }
  if (serverHealthMetrics.startupLanIp && currentLanIp && currentLanIp !== serverHealthMetrics.startupLanIp) {
    elevate('CRITICAL', `SERVER IP CHANGED: ${serverHealthMetrics.startupLanIp} -> ${currentLanIp} (Set Static IP / DHCP Reservation!)`);
  }
  const masterStaffRec = (Array.isArray(serverState.staff) ? serverState.staff : []).find(
    (s) => s && (s.id === 'st-master' || String(s.username || '').toLowerCase() === 'master')
  );
  const weakPins = new Set(['0000', '1111', '1234', '9999', '000000', '123456']);
  const masterPinIsWeak = Boolean(masterStaffRec && weakPins.has(String(masterStaffRec.pin || '').trim()));
  if (masterPinIsWeak) {
    elevate('WARNING', 'Security: Master Admin PIN is still a default/weak PIN — change it in Staff Settings!');
  }

  const wsClientsCount = wss ? wss.clients.size : 0;
  const historyPoints = serverHealthMetrics.history.length > 0
    ? serverHealthMetrics.history
    : [{
      t: now,
      cpu: serverHealthMetrics.cpuPercent,
      cpuRaw: serverHealthMetrics.cpuInstantPercent,
      lag: serverHealthMetrics.eventLoopLagMs,
      ram: ramRssMb,
      heap: heapUsedMb,
      sync: broadcastsPerMin,
      posts: syncPostsPerMin,
      kots: kotsPerMin,
      ws: wsClientsCount,
    }];

  return {
    status: level,
    alerts,
    timestamp: now,
    server: {
      webVersion: SERVER_WEB_VERSION,
      instanceId: SERVER_INSTANCE_ID,
      lanIp: getServerLanIp(),
      hostname: os.hostname(),
      nodeVersion: process.version,
      pid: process.pid,
      uptimeSec: Math.floor((now - serverHealthMetrics.startedAt) / 1000),
      startedAt: serverHealthMetrics.startedAt,
    },
    performance: {
      cpuPercent: serverHealthMetrics.cpuPercent,
      cpuInstantPercent: serverHealthMetrics.cpuInstantPercent,
      ramRssMb,
      heapUsedMb,
      heapTotalMb,
      osFreeMemMb,
      osTotalMemMb,
      eventLoopLagMs: serverHealthMetrics.eventLoopLagMs,
      maxEventLoopLagMs: serverHealthMetrics.maxEventLoopLagMs,
      broadcastsPerMin,
      stateBroadcastsPerMin,
      syncPostsPerMin,
      wsUpdatesPerMin,
      topWsSenders: (() => {
        const cutoff = now - 60000;
        const counts = new Map();
        for (const ev of (serverHealthMetrics.wsSenderEvents || [])) {
          if (!ev || ev.t < cutoff) continue;
          const k = `${ev.sender}|${ev.ip}`;
          const cur = counts.get(k) || { sender: ev.sender, ip: ev.ip, count: 0, avgKb: 0, totalKb: 0 };
          cur.count += 1;
          cur.totalKb += ev.kb || 0;
          cur.avgKb = Math.round((cur.totalKb / cur.count) * 10) / 10;
          counts.set(k, cur);
        }
        return Array.from(counts.values())
          .sort((a, b) => b.count - a.count)
          .slice(0, 6)
          .map(({ sender, ip, count, avgKb }) => ({ sender, ip, count, avgKb }));
      })(),
      kotsPerMin,
      totalKotsSinceStart: serverHealthMetrics.totalKotsSinceStart,
      recentBroadcasts: serverHealthMetrics.recentBroadcasts.slice(-6),
    },
    history: historyPoints,
    printers: { kitchen, juice },
    operations: {
      activeShiftId: activeShift ? activeShift.id : (serverState.activeShiftId || null),
      activeShiftStatus: activeShift ? activeShift.status : 'none',
      activeShiftOpenedAt: activeShift ? (activeShift.openedAt || activeShift.startTime || null) : null,
      occupiedTables,
      billedTables,
      availableTables,
      totalTables: tables.length,
      openPendingAmount: Math.round(openPendingAmount),
      activeTickets,
      totalTickets: tickets.length,
      totalInvoices: Array.isArray(serverState.invoices) ? serverState.invoices.length : 0,
      kdsNotificationsEnabled: isKdsNotificationsEnabled(),
      kdsSoundAlertsEnabled: !(serverState.systemSettings && serverState.systemSettings.kdsSoundAlerts === false),
      lastFoodReadyAlertActive: Boolean(serverState.lastFoodReadyAlert),
    },
    network: {
      wsClients: wsClientsCount,
      lanPeers: discoveredLanPeers ? discoveredLanPeers.size : 0,
      activeStaffSessionsCount: freshSessions.length,
      activeStaffSessions: freshSessions,
    },
    storage: storageInfo,
    security: {
      masterPinIsWeak,
      ipDriftDetected: Boolean(serverHealthMetrics.startupLanIp && currentLanIp && currentLanIp !== serverHealthMetrics.startupLanIp),
      startupLanIp: serverHealthMetrics.startupLanIp || currentLanIp,
      recentSecurityAlertsCount: Array.isArray(serverState.recentSecurityAlerts) ? serverState.recentSecurityAlerts.length : 0,
      recentSecurityAlerts: Array.isArray(serverState.recentSecurityAlerts) ? serverState.recentSecurityAlerts.slice(0, 10) : [],
    },
    cloudSync: (() => {
      const rush = getRushHourStatus(now);
      return {
        enabled: IS_CLOUD_SYNC_ENABLED,
        dailyWrites: firestoreDailyWritesCount,
        dailyLimit: MAX_DAILY_FIRESTORE_WRITES,
        backoffRemainingSec: firestoreBackoffUntil > now ? Math.ceil((firestoreBackoffUntil - now) / 1000) : 0,
        lastPushAgoSec: lastFirestorePushTime > 0 ? Math.max(0, Math.round((now - lastFirestorePushTime) / 1000)) : null,
        rushMode: rush.isRush,
        rushReasons: rush.reasons,
        deferredPending: deferredCloudSyncPending,
        maxDeferSec: Math.round(RUSH_CLOUD_MAX_DEFER_MS / 1000),
      };
    })(),
  };
}

function buildServerHealthDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Sultan POS — Live Server Health Monitor</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
    background: #0F131A;
    color: #E5E9F0;
    padding: 16px;
    line-height: 1.45;
  }
  .wrap { max-width: 1160px; margin: 0 auto; }
  .header {
    background: linear-gradient(135deg, #4A1018 0%, #6A1B27 65%, #3C0C13 100%);
    border: 1px solid rgba(213, 169, 67, 0.45);
    border-bottom: 3px solid #D5A943;
    border-radius: 12px;
    padding: 16px 20px;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 14px;
  }
  .brand { font-size: 11px; letter-spacing: 2px; text-transform: uppercase; color: #F1CF7A; font-weight: 700; }
  .title { font-size: 21px; font-weight: 800; color: #FFF; margin-top: 2px; }
  .sub { font-size: 12.5px; color: #E8D7DA; margin-top: 2px; }
  .controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .pill {
    display: inline-flex; align-items: center; gap: 7px;
    padding: 7px 14px; border-radius: 999px; font-size: 12.5px; font-weight: 800; letter-spacing: 0.5px;
  }
  .pill-HEALTHY { background: #0E3B25; color: #6CE9A6; border: 1px solid #16A34A; }
  .pill-WARNING { background: #422B08; color: #FDE047; border: 1px solid #D97706; }
  .pill-CRITICAL { background: #451010; color: #FDA29B; border: 1px solid #DC2626; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: currentColor; box-shadow: 0 0 8px currentColor; }
  button {
    background: rgba(255,255,255,0.1); color: #FFF; border: 1px solid rgba(255,255,255,0.22);
    border-radius: 8px; padding: 7px 12px; font-size: 12px; font-weight: 700; cursor: pointer;
  }
  button:hover { background: rgba(255,255,255,0.18); }
  .btn-seg { padding: 4px 10px; font-size: 11px; border-radius: 6px; background: #1E2736; border: 1px solid #2D3A4F; color: #94A3B8; }
  .btn-seg.active { background: #5C1621; border-color: #D5A943; color: #FDE68A; }
  .alerts { margin-bottom: 12px; display: none; flex-direction: column; gap: 6px; }
  .alert-item { padding: 9px 13px; border-radius: 8px; font-size: 13px; font-weight: 700; }
  .alert-WARNING { background: #3B2809; border-left: 4px solid #F59E0B; color: #FDE68A; }
  .alert-CRITICAL { background: #3E1214; border-left: 4px solid #EF4444; color: #FECACA; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 10px; margin-bottom: 14px; }
  .card { background: #171D27; border: 1px solid #263042; border-radius: 10px; padding: 13px 15px; }
  .card .lbl { font-size: 11px; text-transform: uppercase; letter-spacing: 0.7px; color: #94A3B8; font-weight: 700; }
  .card .val { font-size: 23px; font-weight: 800; color: #F8FAFC; margin: 4px 0 2px; font-variant-numeric: tabular-nums; }
  .card .meta { font-size: 11.5px; color: #94A3B8; }
  .ok { color: #4ADE80 !important; }
  .warn { color: #FBBF24 !important; }
  .bad { color: #F87171 !important; }
  .section-bar {
    display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;
    margin: 4px 0 10px;
  }
  .section-bar h3 { font-size: 12.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; color: #F1CF7A; }
  .charts-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 12px; margin-bottom: 14px; }
  @media (max-width: 600px) { .charts-grid { grid-template-columns: 1fr; } }
  .chart-card {
    background: #171D27; border: 1px solid #263042; border-radius: 10px; padding: 13px 15px;
    position: relative;
  }
  .chart-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
  .chart-title { font-size: 12.5px; font-weight: 800; color: #F8FAFC; letter-spacing: 0.3px; }
  .chart-sub { font-size: 11px; color: #94A3B8; margin-top: 2px; }
  .legend { display: flex; gap: 10px; flex-wrap: wrap; font-size: 11px; color: #CBD5E1; align-items: center; }
  .lg-item { display: inline-flex; align-items: center; gap: 5px; }
  .lg-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
  .svg-wrap { width: 100%; height: 155px; position: relative; }
  .svg-wrap svg { width: 100%; height: 100%; display: block; overflow: visible; }
  .chart-tip {
    position: fixed; pointer-events: none; z-index: 9999; display: none;
    background: rgba(15, 19, 26, 0.96); border: 1px solid #D5A943; border-radius: 8px;
    padding: 7px 10px; font-size: 11.5px; color: #F8FAFC; box-shadow: 0 8px 24px rgba(0,0,0,0.45);
    min-width: 150px;
  }
  .occ-bar-wrap { margin-top: 10px; padding-top: 9px; border-top: 1px solid #232D3F; }
  .occ-bar-head { display: flex; justify-content: space-between; font-size: 11px; color: #94A3B8; margin-bottom: 5px; }
  .occ-bar { height: 10px; border-radius: 999px; background: #1E293B; overflow: hidden; display: flex; }
  .occ-seg-occ { background: #F59E0B; transition: width 0.35s ease; }
  .occ-seg-bill { background: #38BDF8; transition: width 0.35s ease; }
  .occ-seg-free { background: #16A34A; transition: width 0.35s ease; }
  .two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; margin-bottom: 14px; }
  .panel { background: #171D27; border: 1px solid #263042; border-radius: 10px; padding: 14px 16px; }
  .panel h2 { font-size: 13.5px; font-weight: 800; color: #F1CF7A; text-transform: uppercase; letter-spacing: 0.8px; margin-bottom: 10px; border-bottom: 1px solid #263042; padding-bottom: 6px; }
  .row { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid #1F2735; font-size: 12.8px; gap: 8px; }
  .row:last-child { border-bottom: none; }
  .k { color: #94A3B8; }
  .v { font-weight: 700; color: #F1F5F9; text-align: right; }
  .tag { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 11px; font-weight: 800; }
  .tag-on { background: #0E3B25; color: #6CE9A6; }
  .tag-off { background: #451010; color: #FDA29B; }
  .tag-muted { background: #263042; color: #CBD5E1; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th { text-align: left; color: #94A3B8; font-size: 11px; text-transform: uppercase; padding: 6px 8px; border-bottom: 1px solid #2B364A; }
  td { padding: 6px 8px; border-bottom: 1px solid #1F2735; color: #E2E8F0; }
  .foot { text-align: center; font-size: 11.5px; color: #64748B; margin-top: 12px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <div>
      <div class="brand">Sultan Restaurant POS &bull; Read-Only Diagnostics</div>
      <div class="title">Live Server Health Monitor</div>
      <div class="sub" id="subMeta">Connecting to local hub...</div>
    </div>
    <div class="controls">
      <span id="statusPill" class="pill pill-HEALTHY"><span class="dot"></span><span id="statusTxt">LOADING</span></span>
      <button id="btnRefresh" onclick="loadHealth()">Refresh Now</button>
      <button id="btnPause" onclick="togglePause()">Pause (5s)</button>
    </div>
  </div>

  <div id="alertsBox" class="alerts"></div>

  <div class="grid">
    <div class="card"><div class="lbl">Server CPU (10s Avg)</div><div class="val" id="kCpu">-</div><div class="meta" id="kLag">Event-loop lag: -</div></div>
    <div class="card"><div class="lbl">Node.js RAM</div><div class="val" id="kRam">-</div><div class="meta" id="kOsMem">System free: -</div></div>
    <div class="card"><div class="lbl">Sync Traffic</div><div class="val" id="kSync">-</div><div class="meta" id="kKotRate">KOTs/min: -</div></div>
    <div class="card"><div class="lbl">Connected Devices</div><div class="val" id="kClients">-</div><div class="meta" id="kSessions">Active staff: -</div></div>
    <div class="card"><div class="lbl">Open / Pending Tables</div><div class="val" id="kTables">-</div><div class="meta" id="kPendingAmt">Pending total: -</div></div>
    <div class="card"><div class="lbl">Server Uptime</div><div class="val" id="kUptime">-</div><div class="meta" id="kVer">Web version: -</div></div>
  </div>

  <div class="section-bar">
    <h3>Live Telemetry Graphs (Offline SVG &bull; Hover for Exact Values)</h3>
    <div style="display:flex;gap:6px;align-items:center">
      <span style="font-size:11px;color:#94A3B8">Window:</span>
      <button id="win2m" class="btn-seg" onclick="setWindow(60)">Last 2m</button>
      <button id="win6m" class="btn-seg active" onclick="setWindow(180)">Last 6m</button>
    </div>
  </div>

  <div class="charts-grid">
    <div class="chart-card">
      <div class="chart-head">
        <div>
          <div class="chart-title">Server CPU (%) &amp; Event-Loop Lag (ms)</div>
          <div class="chart-sub" id="cpuChartMeta">Waiting for samples...</div>
        </div>
        <div class="legend">
          <span class="lg-item"><span class="lg-dot" style="background:#4ADE80"></span>CPU 10s Avg</span>
          <span class="lg-item"><span class="lg-dot" style="background:#FBBF24"></span>CPU Spike</span>
          <span class="lg-item"><span class="lg-dot" style="background:#F472B6"></span>Lag (ms)</span>
        </div>
      </div>
      <div class="svg-wrap" id="chartCpu"></div>
    </div>

    <div class="chart-card">
      <div class="chart-head">
        <div>
          <div class="chart-title">Sync Broadcasts, POSTs &amp; KOT Velocity (/min)</div>
          <div class="chart-sub" id="syncChartMeta">Waiting for samples...</div>
        </div>
        <div class="legend">
          <span class="lg-item"><span class="lg-dot" style="background:#38BDF8"></span>Broadcasts/m</span>
          <span class="lg-item"><span class="lg-dot" style="background:#F1CF7A"></span>POSTs/m</span>
          <span class="lg-item"><span class="lg-dot" style="background:#4ADE80"></span>KOTs/m</span>
        </div>
      </div>
      <div class="svg-wrap" id="chartSync"></div>
    </div>

    <div class="chart-card">
      <div class="chart-head">
        <div>
          <div class="chart-title">Node.js Memory Usage — RAM RSS vs V8 Heap (MB)</div>
          <div class="chart-sub" id="ramChartMeta">Waiting for samples...</div>
        </div>
        <div class="legend">
          <span class="lg-item"><span class="lg-dot" style="background:#A78BFA"></span>RSS RAM (MB)</span>
          <span class="lg-item"><span class="lg-dot" style="background:#2DD4BF"></span>V8 Heap (MB)</span>
        </div>
      </div>
      <div class="svg-wrap" id="chartRam"></div>
    </div>

    <div class="chart-card">
      <div class="chart-head">
        <div>
          <div class="chart-title">Connected Live Devices &amp; Table Occupancy</div>
          <div class="chart-sub" id="netChartMeta">Waiting for samples...</div>
        </div>
        <div class="legend">
          <span class="lg-item"><span class="lg-dot" style="background:#34D399"></span>WS Devices</span>
        </div>
      </div>
      <div class="svg-wrap" id="chartNet" style="height:112px"></div>
      <div class="occ-bar-wrap">
        <div class="occ-bar-head">
          <span id="occBarLbl">Table Occupancy</span>
          <span id="occBarPct">-</span>
        </div>
        <div class="occ-bar">
          <div class="occ-seg-occ" id="occSegOcc" style="width:0%"></div>
          <div class="occ-seg-bill" id="occSegBill" style="width:0%"></div>
          <div class="occ-seg-free" id="occSegFree" style="width:100%"></div>
        </div>
      </div>
    </div>
  </div>

  <div class="two-col">
    <div class="panel">
      <h2>Station Print Agents (KOT Printers)</h2>
      <div id="printersBody">Loading...</div>
    </div>
    <div class="panel">
      <h2>Operations, KDS &amp; Database Storage</h2>
      <div id="opsBody">Loading...</div>
    </div>
  </div>

  <div class="panel">
    <h2>Active Staff Sessions</h2>
    <div style="overflow-x:auto">
      <table>
        <thead><tr><th>Staff</th><th>Role</th><th>Device</th><th>IP Address</th><th>Last Active</th></tr></thead>
        <tbody id="sessionsBody"><tr><td colspan="5" style="color:#94A3B8">Loading...</td></tr></tbody>
      </table>
    </div>
  </div>

  <div class="foot" id="footTxt">Zero-Impact Read-Only Monitor &bull; Auto-pauses when tab is hidden</div>
</div>
<div id="chartTip" class="chart-tip"></div>
<script>
  let paused = false;
  let maxWindowPts = 180;
  let lastData = null;

  function setWindow(pts) {
    maxWindowPts = pts;
    document.getElementById('win2m').classList.toggle('active', pts === 60);
    document.getElementById('win6m').classList.toggle('active', pts === 180);
    if (lastData) renderAllCharts(lastData);
  }
  function fmtUptime(s) {
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
    if (h > 0) return h + 'h ' + m + 'm';
    if (m > 0) return m + 'm ' + sec + 's';
    return sec + 's';
  }
  function fmtAgo(s) {
    if (s == null) return '-';
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm ago';
  }
  function fmtClock(ms) {
    try { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
    catch (_) { return ''; }
  }
  function esc(v) {
    return String(v == null ? '-' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }
  function setClass(el, cls) {
    el.classList.remove('ok','warn','bad');
    if (cls) el.classList.add(cls);
  }

  function renderLineChart(containerId, pts, opts) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const W = 520, H = opts.height || 155;
    const padL = 40, padR = 12, padT = 10, padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    if (!pts || !pts.length) {
      el.innerHTML = '<div style="color:#64748B;font-size:12px;padding:40px 0;text-align:center">Collecting live telemetry...</div>';
      return;
    }
    const series = opts.series || [];
    let maxVal = opts.minMax || 10;
    for (const p of pts) {
      for (const s of series) {
        const v = Number(p[s.key] || 0);
        if (v > maxVal) maxVal = v;
      }
    }
    if (opts.fixedMax && maxVal < opts.fixedMax) maxVal = opts.fixedMax;
    // Nice ceiling
    const step = maxVal <= 10 ? 2 : maxVal <= 50 ? 10 : maxVal <= 120 ? 25 : maxVal <= 500 ? 100 : 200;
    const yMax = Math.ceil((maxVal * 1.12) / step) * step;
    const yMin = opts.yMin != null ? opts.yMin : 0;
    const ySpan = Math.max(1, yMax - yMin);

    const xAt = (idx) => pts.length === 1 ? padL + plotW : padL + (idx / (pts.length - 1)) * plotW;
    const yAt = (v) => padT + plotH - ((Math.max(yMin, Number(v || 0)) - yMin) / ySpan) * plotH;

    let gridSvg = '';
    for (let g = 0; g <= 3; g++) {
      const gv = yMin + (ySpan * g) / 3;
      const gy = yAt(gv);
      gridSvg += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" stroke="#222C3D" stroke-width="1" />';
      gridSvg += '<text x="' + (padL - 6) + '" y="' + (gy + 3.5).toFixed(1) + '" text-anchor="end" fill="#64748B" font-size="9.5">' + Math.round(gv) + (opts.unit || '') + '</text>';
    }

    if (opts.warnAt && opts.warnAt <= yMax) {
      const wy = yAt(opts.warnAt);
      gridSvg += '<line x1="' + padL + '" y1="' + wy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + wy.toFixed(1) + '" stroke="#D97706" stroke-width="1" stroke-dasharray="4 4" opacity="0.65" />';
    }

    let defsSvg = '<defs>';
    let pathsSvg = '';
    series.forEach((s, si) => {
      const gradId = containerId + '_g_' + si;
      if (s.fill) {
        defsSvg += '<linearGradient id="' + gradId + '" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0%" stop-color="' + s.color + '" stop-opacity="0.28"/>' +
          '<stop offset="100%" stop-color="' + s.color + '" stop-opacity="0.01"/>' +
          '</linearGradient>';
      }
      const coords = pts.map((p, i) => [xAt(i), yAt(p[s.key])]);
      const lineD = coords.map((c, i) => (i === 0 ? 'M' : 'L') + c[0].toFixed(1) + ',' + c[1].toFixed(1)).join(' ');
      if (s.fill && coords.length > 1) {
        const areaD = lineD + ' L' + coords[coords.length - 1][0].toFixed(1) + ',' + (padT + plotH).toFixed(1) + ' L' + coords[0][0].toFixed(1) + ',' + (padT + plotH).toFixed(1) + ' Z';
        pathsSvg += '<path d="' + areaD + '" fill="url(#' + gradId + ')" />';
      }
      pathsSvg += '<path d="' + lineD + '" fill="none" stroke="' + s.color + '" stroke-width="' + (s.width || 2) + '"' + (s.dash ? ' stroke-dasharray="' + s.dash + '"' : '') + ' stroke-linejoin="round" stroke-linecap="round" />';
      const last = coords[coords.length - 1];
      pathsSvg += '<circle cx="' + last[0].toFixed(1) + '" cy="' + last[1].toFixed(1) + '" r="3" fill="' + s.color + '" />';
    });
    defsSvg += '</defs>';

    const t0 = fmtClock(pts[0].t);
    const tMid = fmtClock(pts[Math.floor(pts.length / 2)].t);
    const tEnd = fmtClock(pts[pts.length - 1].t);
    const axisSvg =
      '<text x="' + padL + '" y="' + (H - 5) + '" fill="#64748B" font-size="9.5">' + t0 + '</text>' +
      '<text x="' + (padL + plotW / 2) + '" y="' + (H - 5) + '" text-anchor="middle" fill="#64748B" font-size="9.5">' + tMid + '</text>' +
      '<text x="' + (W - padR) + '" y="' + (H - 5) + '" text-anchor="end" fill="#94A3B8" font-size="9.5">' + tEnd + '</text>';

    const hoverLineId = containerId + '_hline';
    el.innerHTML =
      '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
        defsSvg + gridSvg + pathsSvg + axisSvg +
        '<line id="' + hoverLineId + '" x1="0" y1="' + padT + '" x2="0" y2="' + (padT + plotH) + '" stroke="#D5A943" stroke-width="1" stroke-dasharray="3 3" style="display:none" />' +
        '<rect x="' + padL + '" y="' + padT + '" width="' + plotW + '" height="' + plotH + '" fill="transparent" style="cursor:crosshair" />' +
      '</svg>';

    const svgEl = el.querySelector('svg');
    const hLine = document.getElementById(hoverLineId);
    const tip = document.getElementById('chartTip');
    svgEl.onmousemove = (ev) => {
      const rect = svgEl.getBoundingClientRect();
      const relX = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W;
      const frac = Math.max(0, Math.min(1, (relX - padL) / plotW));
      const idx = Math.round(frac * (pts.length - 1));
      const pt = pts[idx];
      if (!pt) return;
      const cx = xAt(idx);
      hLine.setAttribute('x1', cx.toFixed(1));
      hLine.setAttribute('x2', cx.toFixed(1));
      hLine.style.display = 'block';
      tip.innerHTML = '<div style="color:#F1CF7A;font-weight:800;margin-bottom:3px">' + fmtClock(pt.t) + '</div>' +
        series.map(s => '<div style="display:flex;justify-content:space-between;gap:12px"><span style="color:' + s.color + '">' + s.label + '</span><b>' + Number(pt[s.key] || 0) + (s.unit || '') + '</b></div>').join('');
      tip.style.display = 'block';
      const tx = Math.min(window.innerWidth - 190, ev.clientX + 14);
      const ty = Math.max(12, ev.clientY - 20);
      tip.style.left = tx + 'px';
      tip.style.top = ty + 'px';
    };
    svgEl.onmouseleave = () => {
      hLine.style.display = 'none';
      tip.style.display = 'none';
    };
  }

  function renderAllCharts(data) {
    const rawHist = Array.isArray(data.history) ? data.history : [];
    const pts = rawHist.slice(-maxWindowPts);

    const peakCpu = pts.reduce((m, p) => Math.max(m, Number(p.cpuRaw || p.cpu || 0)), 0);
    const peakLag = pts.reduce((m, p) => Math.max(m, Number(p.lag || 0)), 0);
    document.getElementById('cpuChartMeta').textContent =
      'Avg: ' + data.performance.cpuPercent.toFixed(1) + '% • Peak spike: ' + peakCpu.toFixed(1) + '% • Peak lag: ' + peakLag + 'ms';
    renderLineChart('chartCpu', pts, {
      unit: '',
      minMax: 40,
      warnAt: 35,
      series: [
        { key: 'cpuRaw', label: 'CPU Spike', color: '#FBBF24', width: 1.4, dash: '3 2', unit: '%' },
        { key: 'lag', label: 'Event Lag', color: '#F472B6', width: 1.5, unit: 'ms' },
        { key: 'cpu', label: 'CPU 10s Avg', color: '#4ADE80', width: 2.3, fill: true, unit: '%' },
      ],
    });

    const peakSync = pts.reduce((m, p) => Math.max(m, Number(p.sync || 0)), 0);
    const recentB = Array.isArray(data.performance.recentBroadcasts) ? data.performance.recentBroadcasts : [];
    const lastB = recentB.length ? recentB[recentB.length - 1] : null;
    const lastBStr = lastB ? (' • Last: ' + lastB.type + ' (' + lastB.sender + ')') : '';
    document.getElementById('syncChartMeta').textContent =
      'All: ' + data.performance.broadcastsPerMin + '/m (State: ' + (data.performance.stateBroadcastsPerMin || 0) + '/m) • Peak: ' + peakSync + '/m' + lastBStr;
    renderLineChart('chartSync', pts, {
      unit: '',
      minMax: 50,
      warnAt: 120,
      series: [
        { key: 'sync', label: 'Broadcasts/m', color: '#38BDF8', width: 2.2, fill: true, unit: '/m' },
        { key: 'posts', label: 'Updates/m', color: '#F1CF7A', width: 1.8, unit: '/m' },
        { key: 'kots', label: 'KOTs/m', color: '#4ADE80', width: 1.8, unit: '/m' },
      ],
    });

    const peakRam = pts.reduce((m, p) => Math.max(m, Number(p.ram || 0)), 0);
    document.getElementById('ramChartMeta').textContent =
      'RSS: ' + data.performance.ramRssMb + ' MB (Peak ' + peakRam.toFixed(1) + ' MB) • Heap: ' + data.performance.heapUsedMb + ' MB';
    renderLineChart('chartRam', pts, {
      unit: 'M',
      minMax: 350,
      series: [
        { key: 'ram', label: 'RAM RSS', color: '#A78BFA', width: 2.2, fill: true, unit: ' MB' },
        { key: 'heap', label: 'V8 Heap', color: '#2DD4BF', width: 2, fill: true, unit: ' MB' },
      ],
    });

    const peakWs = pts.reduce((m, p) => Math.max(m, Number(p.ws || 0)), 0);
    document.getElementById('netChartMeta').textContent =
      'Active WS: ' + data.network.wsClients + ' (Peak ' + peakWs + ') • Staff Sessions: ' + data.network.activeStaffSessionsCount;
    renderLineChart('chartNet', pts, {
      height: 112,
      minMax: 12,
      series: [
        { key: 'ws', label: 'Connected WS', color: '#34D399', width: 2.2, fill: true, unit: ' devices' },
      ],
    });

    const totT = Math.max(1, Number(data.operations.totalTables || 1));
    const occT = Number(data.operations.occupiedTables || 0);
    const billT = Number(data.operations.billedTables || 0);
    const freeT = Math.max(0, totT - occT - billT);
    const pctOcc = Math.round(((occT + billT) / totT) * 100);
    document.getElementById('occBarLbl').textContent =
      'Tables: ' + occT + ' Occupied • ' + billT + ' Billed • ' + freeT + ' Free';
    document.getElementById('occBarPct').textContent = pctOcc + '% busy';
    document.getElementById('occSegOcc').style.width = ((occT / totT) * 100).toFixed(1) + '%';
    document.getElementById('occSegBill').style.width = ((billT / totT) * 100).toFixed(1) + '%';
    document.getElementById('occSegFree').style.width = ((freeT / totT) * 100).toFixed(1) + '%';
  }

  async function loadHealth() {
    try {
      const t0 = performance.now();
      const res = await fetch('/api/server/health?t=' + Date.now(), { cache: 'no-store' });
      const data = await res.json();
      lastData = data;
      const rtt = Math.round(performance.now() - t0);

      const pill = document.getElementById('statusPill');
      pill.className = 'pill pill-' + data.status;
      document.getElementById('statusTxt').textContent = data.status;
      document.getElementById('subMeta').textContent =
        'Host: ' + data.server.hostname + ' (' + data.server.lanIp + ':5050) • Node ' + data.server.nodeVersion + ' • PID ' + data.server.pid + ' • RTT ' + rtt + 'ms';

      const alertsBox = document.getElementById('alertsBox');
      if (data.alerts && data.alerts.length) {
        alertsBox.style.display = 'flex';
        alertsBox.innerHTML = data.alerts.map(a => '<div class="alert-item alert-' + esc(a.level) + '">[' + esc(a.level) + '] ' + esc(a.message) + '</div>').join('');
      } else {
        alertsBox.style.display = 'none';
        alertsBox.innerHTML = '';
      }

      const cpuEl = document.getElementById('kCpu');
      cpuEl.textContent = data.performance.cpuPercent.toFixed(1) + '%';
      setClass(cpuEl, data.performance.cpuPercent >= 70 ? 'bad' : data.performance.cpuPercent >= 35 ? 'warn' : 'ok');
      document.getElementById('kLag').textContent =
        'Instant: ' + Number(data.performance.cpuInstantPercent || 0).toFixed(1) + '% • Lag: ' + data.performance.eventLoopLagMs + 'ms';

      const ramEl = document.getElementById('kRam');
      ramEl.textContent = data.performance.ramRssMb + ' MB';
      setClass(ramEl, data.performance.ramRssMb >= 900 ? 'warn' : 'ok');
      document.getElementById('kOsMem').textContent = 'Heap ' + data.performance.heapUsedMb + ' MB • Free OS ' + data.performance.osFreeMemMb + ' MB';

      const syncEl = document.getElementById('kSync');
      syncEl.textContent = data.performance.broadcastsPerMin + '/m';
      setClass(syncEl, data.performance.broadcastsPerMin >= 250 ? 'bad' : data.performance.broadcastsPerMin >= 120 ? 'warn' : 'ok');
      document.getElementById('kKotRate').textContent =
        'State: ' + (data.performance.stateBroadcastsPerMin || 0) + '/m • WS/POST: ' + ((data.performance.wsUpdatesPerMin || 0) + (data.performance.syncPostsPerMin || 0)) + '/m • KOTs: ' + data.performance.kotsPerMin + '/m';

      document.getElementById('kClients').textContent = data.network.wsClients;
      document.getElementById('kSessions').textContent = 'Staff sessions: ' + data.network.activeStaffSessionsCount + ' • LAN peers: ' + data.network.lanPeers;

      document.getElementById('kTables').textContent = (data.operations.occupiedTables + data.operations.billedTables) + ' / ' + data.operations.totalTables;
      document.getElementById('kPendingAmt').textContent =
        data.operations.occupiedTables + ' occ • ' + data.operations.billedTables + ' billed • Rs. ' + Number(data.operations.openPendingAmount || 0).toLocaleString();

      document.getElementById('kUptime').textContent = fmtUptime(data.server.uptimeSec);
      document.getElementById('kVer').textContent = 'POS Web v' + data.server.webVersion + ' • Active KOTs: ' + data.operations.activeTickets;

      renderAllCharts(data);

      const mkP = (label, p) => {
        const badge = p.online ? '<span class="tag tag-on">ONLINE</span>' : '<span class="tag tag-off">OFFLINE</span>';
        const qCls = p.pendingJobs > 0 ? 'warn' : 'ok';
        return '<div class="row"><span class="k"><b>' + label + '</b> (' + esc(p.pcName || p.mode) + ')</span><span class="v">' + badge + '</span></div>' +
               '<div class="row"><span class="k">Printer / IP</span><span class="v">' + esc(p.activePrinter) + (p.ip ? ' &bull; ' + esc(p.ip) : '') + '</span></div>' +
               '<div class="row"><span class="k">Queued KOT Jobs / Heartbeat</span><span class="v"><span class="' + qCls + '">' + p.pendingJobs + ' pending</span> &bull; ' + fmtAgo(p.lastSeenAgoSec) + '</span></div>';
      };
      document.getElementById('printersBody').innerHTML = mkP('Kitchen Printer', data.printers.kitchen) + mkP('Juice Bar Printer', data.printers.juice);

      const kdsTag = data.operations.kdsNotificationsEnabled
        ? '<span class="tag tag-on">ON</span>'
        : '<span class="tag tag-muted">OFF (LOCKED)</span>';
      const cloudTag = data.cloudSync && data.cloudSync.rushMode
        ? '<span class="tag" style="background:#78350F;color:#FDE68A;">RUSH DEFERRED (LAN PRIORITY)</span>'
        : (data.cloudSync && data.cloudSync.deferredPending
          ? '<span class="tag" style="background:#1E3A8A;color:#BFDBFE;">FLUSHING TO CLOUD...</span>'
          : '<span class="tag tag-on">NORMAL LIVE</span>');
      const cloudSub = data.cloudSync
        ? (' • ' + (data.cloudSync.dailyWrites || 0) + '/' + (data.cloudSync.dailyLimit || 360) + ' writes' + (data.cloudSync.rushReasons && data.cloudSync.rushReasons.length ? ' (' + esc(data.cloudSync.rushReasons.join(', ')) + ')' : ''))
        : '';
      document.getElementById('opsBody').innerHTML =
        '<div class="row"><span class="k">Active Shift</span><span class="v">' + esc(data.operations.activeShiftId || 'None') + ' (' + esc(data.operations.activeShiftStatus) + ')</span></div>' +
        '<div class="row"><span class="k">Total Invoices / Tickets in DB</span><span class="v">' + data.operations.totalInvoices + ' invoices &bull; ' + data.operations.totalTickets + ' tickets</span></div>' +
        '<div class="row"><span class="k">KDS Ready / Cooking Notifications</span><span class="v">' + kdsTag + '</span></div>' +
        '<div class="row"><span class="k">Cloud Live Sync Mode</span><span class="v">' + cloudTag + '<span style="color:#94A3B8;font-size:11px;">' + cloudSub + '</span></span></div>' +
        '<div class="row"><span class="k">Database File Size</span><span class="v">' + data.storage.dbFileSizeMb + ' MB (saved ' + fmtAgo(data.storage.lastPersistAgoSec) + ')</span></div>' +
        '<div class="row"><span class="k">Latest Backup</span><span class="v">' + (data.storage.lastBackupName ? esc(data.storage.lastBackupName) + ' (' + fmtAgo(data.storage.lastBackupAgoSec) + ')' : 'None') + '</span></div>';

      const sessBody = document.getElementById('sessionsBody');
      const list = data.network.activeStaffSessions || [];
      if (!list.length) {
        sessBody.innerHTML = '<tr><td colspan="5" style="color:#94A3B8">No active staff sessions recorded</td></tr>';
      } else {
        sessBody.innerHTML = list.map(s =>
          '<tr><td><b>' + esc(s.name) + '</b></td><td>' + esc(s.role) + '</td><td>' + esc(s.deviceName) + '</td><td>' + esc(s.ip) + '</td><td>' + fmtAgo(s.lastActiveAgoSec) + '</td></tr>'
        ).join('');
      }
      document.getElementById('footTxt').textContent = 'Last checked: ' + new Date(data.timestamp).toLocaleTimeString() + ' • Read-Only Zero-Impact Monitor';
    } catch (e) {
      const pill = document.getElementById('statusPill');
      pill.className = 'pill pill-CRITICAL';
      document.getElementById('statusTxt').textContent = 'UNREACHABLE';
      document.getElementById('subMeta').textContent = 'Error contacting server: ' + (e && e.message ? e.message : e);
    }
  }
  function togglePause() {
    paused = !paused;
    document.getElementById('btnPause').textContent = paused ? 'Resume (5s)' : 'Pause (5s)';
  }
  loadHealth();
  setInterval(() => { if (!paused && !document.hidden) loadHealth(); }, 5000);
</script>
</body>
</html>`;
}


// Central Request Handler
async function handleRequest(req, res) {
  const clientIp = req.socket.remoteAddress || 'unknown';

  // Security Headers & CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host}`);

  // Rate Limiting Enforcement (strictly protect public & auth endpoints; never throttle internal LAN POS/Sync/Print/Audit calls)
  const isInternalPosPath =
    url.pathname.startsWith('/api/print') ||
    url.pathname.startsWith('/api/system-logs') ||
    url.pathname.startsWith('/api/sync') ||
    url.pathname.startsWith('/api/pos/') ||
    url.pathname.startsWith('/api/playland/') ||
    url.pathname.startsWith('/api/server/health') ||
    url.pathname.startsWith('/api/app-update');
  if (!isInternalPosPath && !checkRateLimit(clientIp)) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Rate limit reached. Please wait a moment.' }));
    return;
  }

  // 1. Health / System Status (Pure API endpoints only, never intercept browser HTML paths)
  if (url.pathname === '/health' || url.pathname === '/api/status') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    res.end(JSON.stringify({
      status: 'online',
      server: 'Sultan Central POS & Mobile Hub',
      instanceId: SERVER_INSTANCE_ID,
      lastUpdated: Number(serverState.lastUpdated || 0),
      fingerprint: lastStateFingerprint,
      clientsCount: wss ? wss.clients.size : 0,
      peersCount: discoveredLanPeers ? discoveredLanPeers.size : 0,
      activeMenuCount: (serverState.menuItems || []).length,
      registeredAppUsers: (serverState.appUsers || []).length,
      timestamp: Date.now()
    }));
    return;
  }

  // 1b. Read-Only Detailed Server Health JSON API & Live Dashboard Page (/server-health)
  if (url.pathname === '/api/server/health' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    res.end(JSON.stringify(buildServerHealthSnapshot()));
    return;
  }

  if ((url.pathname === '/server-health' || url.pathname === '/server-health/') && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    res.end(buildServerHealthDashboardHtml());
    return;
  }

  // -------------------------------------------------------------
  // CUSTOMER AUTHENTICATION ENDPOINTS (Sign Up & Login)
  // -------------------------------------------------------------

  // POST /api/auth/register
  if (url.pathname === '/api/auth/register' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { name, phone, password, address, deviceInfo } = payload;

      if (!name || !phone || !password) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Name, phone number and password are required' }));
        return;
      }

      const cleanPhone = phone.trim().replace(/\D/g, '');
      const existingUser = (serverState.appUsers || []).find(u => u.phone.replace(/\D/g, '') === cleanPhone);

      if (existingUser) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'An account with this phone number already exists. Please log in.' }));
        return;
      }

      const newUser = {
        id: `usr-${Date.now()}`,
        name: name.trim(),
        phone: phone.trim(),
        password: password.trim(),
        address: address ? address.trim() : '',
        deviceInfo: deviceInfo || 'Mobile App',
        registeredAt: Date.now(),
        lastLoginAt: Date.now(),
        totalOrders: 0,
        totalSpent: 0,
        status: 'Active'
      };

      if (!serverState.appUsers) serverState.appUsers = [];
      serverState.appUsers.unshift(newUser);

      // Audit Log Entry
      const logEntry = {
        id: `log-${Date.now()}`,
        userId: newUser.id,
        name: newUser.name,
        phone: newUser.phone,
        action: 'SIGNUP',
        deviceInfo: newUser.deviceInfo,
        timestamp: Date.now(),
        details: 'User created a new account on mobile app'
      };
      if (!serverState.appUserLogs) serverState.appUserLogs = [];
      serverState.appUserLogs.unshift(logEntry);

      // Also ensure this user exists in Customer CRM
      if (!serverState.customers) serverState.customers = [];
      const crmCustomer = serverState.customers.find(c => c.phone.replace(/\D/g, '') === cleanPhone);
      if (!crmCustomer) {
        serverState.customers.unshift({
          id: `crm-${Date.now()}`,
          name: newUser.name,
          phone: newUser.phone,
          address: newUser.address,
          totalOrders: 0,
          totalSpent: 0,
          firstVisit: Date.now(),
          tags: ['Mobile App User']
        });
      }

      persistState();

      // Broadcast new registration to admin web app
      broadcastToClients({
        type: 'APP_USER_REGISTERED',
        user: { id: newUser.id, name: newUser.name, phone: newUser.phone, registeredAt: newUser.registeredAt },
        log: logEntry,
        timestamp: Date.now()
      });

      // Issue mock JWT token
      const token = `sultan_jwt_${newUser.id}_${Date.now()}`;

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        token,
        user: {
          id: newUser.id,
          name: newUser.name,
          phone: newUser.phone,
          address: newUser.address,
          role: 'customer'
        },
        message: 'Account created successfully! Welcome to Sultan Restaurant.'
      }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // POST /api/auth/login
  if (url.pathname === '/api/auth/login' && req.method === 'POST') {
    const loginLimit = checkIpRateLimit('auth_login', clientIp, 15, 5 * 60 * 1000);
    if (!loginLimit.allowed) {
      appendSystemLogs({
        actorId: loginLimit.ip,
        actorName: `IP ${loginLimit.ip}`,
        actorRole: 'Guest',
        category: 'SECURITY',
        action: 'AUTH_RATE_LIMITED',
        severity: 'WARN',
        summary: `Rate-limited /api/auth/login from IP ${loginLimit.ip} (${loginLimit.hits} attempts in 5m)`,
      });
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(loginLimit.retryAfterSec) });
      res.end(JSON.stringify({
        success: false,
        rateLimited: true,
        retryAfterSec: loginLimit.retryAfterSec,
        error: `Too many login attempts. Please wait ${loginLimit.retryAfterSec}s before trying again.`,
      }));
      return;
    }
    try {
      const payload = await readRequestBody(req);
      const { phone, password, deviceInfo } = payload;

      if (!phone || !password) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Phone number and password are required' }));
        return;
      }

      const cleanPhone = phone.trim().replace(/\D/g, '');
      const user = (serverState.appUsers || []).find(u => u.phone.replace(/\D/g, '') === cleanPhone);

      if (!user) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'No account found with this phone number. Please sign up.' }));
        return;
      }

      if (user.password !== password.trim()) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Invalid password. Please try again.' }));
        return;
      }

      user.lastLoginAt = Date.now();
      if (deviceInfo) user.deviceInfo = deviceInfo;

      // Audit Log Entry
      const logEntry = {
        id: `log-${Date.now()}`,
        userId: user.id,
        name: user.name,
        phone: user.phone,
        action: 'LOGIN',
        deviceInfo: user.deviceInfo,
        timestamp: Date.now(),
        details: 'Customer logged in to mobile app'
      };
      if (!serverState.appUserLogs) serverState.appUserLogs = [];
      serverState.appUserLogs.unshift(logEntry);

      persistState();

      // Broadcast login event to admin dashboard
      broadcastToClients({
        type: 'APP_USER_LOGIN',
        user: { id: user.id, name: user.name, phone: user.phone, lastLoginAt: user.lastLoginAt },
        log: logEntry,
        timestamp: Date.now()
      });

      const token = `sultan_jwt_${user.id}_${Date.now()}`;

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        token,
        user: {
          id: user.id,
          name: user.name,
          phone: user.phone,
          address: user.address,
          role: 'customer'
        },
        message: `Welcome back, ${user.name}!`
      }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // ==============================================================
  // STAFF PER-ACCOUNT INDEPENDENT SESSION MANAGEMENT (Single/Multi-Device)
  // ==============================================================
  // POST /api/auth/staff-session/login
  if (url.pathname === '/api/auth/staff-session/login' && req.method === 'POST') {
    const staffLoginLimit = checkIpRateLimit('staff_session_login', clientIp, 30, 5 * 60 * 1000);
    if (!staffLoginLimit.allowed) {
      appendSystemLogs({
        actorId: staffLoginLimit.ip,
        actorName: `IP ${staffLoginLimit.ip}`,
        actorRole: 'Staff',
        category: 'SECURITY',
        action: 'STAFF_LOGIN_RATE_LIMITED',
        severity: 'WARN',
        summary: `Rate-limited /api/auth/staff-session/login from IP ${staffLoginLimit.ip}`,
      });
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(staffLoginLimit.retryAfterSec) });
      res.end(JSON.stringify({
        success: false,
        rateLimited: true,
        retryAfterSec: staffLoginLimit.retryAfterSec,
        error: `Too many sign-in attempts. Please wait ${staffLoginLimit.retryAfterSec}s.`,
      }));
      return;
    }
    try {
      const payload = await readRequestBody(req);
      const {
        sessionId,
        staffId,
        username,
        staffName,
        role,
        deviceId,
        deviceName,
        platform,
        maxConcurrentDevices,
        autoKickPreviousDevice,
      } = payload || {};

      if (!sessionId || !staffId || !deviceId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'sessionId, staffId, and deviceId are required' }));
        return;
      }

      const now = Date.now();
      const normStaffId = String(staffId).toLowerCase().trim();
      const staffRecord = (serverState.staff || []).find(
        (s) => s && String(s.id || '').toLowerCase().trim() === normStaffId
      );

      const globalDefaultMax = Math.max(1, Number(serverState.systemSettings?.defaultMaxDevicesPerStaff || 1));
      const userOverrideMax =
        staffRecord && Number(staffRecord.maxConcurrentDevices) > 0
          ? Number(staffRecord.maxConcurrentDevices)
          : Number(maxConcurrentDevices) > 0
            ? Number(maxConcurrentDevices)
            : 0;
      const effectiveMaxDevices = Math.max(1, userOverrideMax || globalDefaultMax);
      const shouldAutoKick =
        typeof autoKickPreviousDevice === 'boolean'
          ? autoKickPreviousDevice
          : serverState.systemSettings?.autoKickPreviousDevice !== false;

      // Prune stale sessions (>24h) and expired revocations (>1h)
      const currentSessions = (serverState.activeStaffSessions || []).filter(
        (s) => s && now - (s.lastActiveTime || s.loginTime || 0) < 24 * 60 * 60 * 1000
      );
      if (!serverState.revokedSessions || typeof serverState.revokedSessions !== 'object') {
        serverState.revokedSessions = {};
      }
      if (!serverState.revokedDeviceIds || typeof serverState.revokedDeviceIds !== 'object') {
        serverState.revokedDeviceIds = {};
      }
      for (const k of Object.keys(serverState.revokedSessions)) {
        if (now - (serverState.revokedSessions[k]?.timestamp || 0) > 60 * 60 * 1000) {
          delete serverState.revokedSessions[k];
        }
      }
      for (const d of Object.keys(serverState.revokedDeviceIds)) {
        if (now - (serverState.revokedDeviceIds[d]?.timestamp || 0) > 60 * 60 * 1000) {
          delete serverState.revokedDeviceIds[d];
        }
      }

      // STRICT per-account isolation: ONLY inspect sessions belonging to THIS exact staffId!
      const isSameAccount = (s) => String(s.staffId || '').toLowerCase().trim() === normStaffId;
      const sameAccountOtherDevices = currentSessions.filter(
        (s) => isSameAccount(s) && s.deviceId !== deviceId
      );

      const excess = sameAccountOtherDevices.length + 1 - effectiveMaxDevices;
      if (excess > 0 && !shouldAutoKick) {
        const activeOn = sameAccountOtherDevices[0]?.deviceName || 'another device';
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: false,
            allowed: false,
            code: 'DEVICE_LIMIT_REACHED',
            error: `Account "${username || staffName || staffId}" is already logged in on ${activeOn} (Max ${effectiveMaxDevices} device). Log out there first or enable Auto-Logout in Settings.`,
            activeDevices: sameAccountOtherDevices,
          })
        );
        return;
      }

      // Clear any stale device-level revocation for the newly logging-in device
      if (serverState.revokedDeviceIds[deviceId]) {
        delete serverState.revokedDeviceIds[deviceId];
      }

      let remainingOtherDevices = [...sameAccountOtherDevices];
      const kickedSessions = [];
      const newlyRevokedSessions = {};
      const newlyRevokedDevices = {};

      if (excess > 0) {
        remainingOtherDevices.sort((a, b) => (a.loginTime || 0) - (b.loginTime || 0));
        const toKick = remainingOtherDevices.slice(0, excess);
        for (const kicked of toKick) {
          kickedSessions.push(kicked);
          const reasonText = `Doosri device (${deviceName || 'New Device'}) par login kiya gaya hai`;
          const rec = {
            sessionId: kicked.sessionId,
            deviceId: kicked.deviceId,
            staffId: kicked.staffId,
            staffName: kicked.staffName,
            timestamp: now,
            reason: reasonText,
          };
          serverState.revokedSessions[kicked.sessionId] = rec;
          serverState.revokedDeviceIds[kicked.deviceId] = rec;
          newlyRevokedSessions[kicked.sessionId] = rec;
          newlyRevokedDevices[kicked.deviceId] = rec;
        }
        remainingOtherDevices = remainingOtherDevices.slice(excess);
      }

      const newSession = {
        sessionId,
        staffId: String(staffId),
        username: username || staffRecord?.username || undefined,
        staffName: staffName || staffRecord?.name || String(staffId),
        role: String(role || staffRecord?.role || 'staff'),
        deviceId: String(deviceId),
        deviceName: deviceName || 'Terminal',
        platform: platform || 'web',
        loginTime: now,
        lastActiveTime: now,
      };

      // Preserve ALL other users' sessions 100% untouched (also clear any prior session on THIS device)
      const otherUsersSessions = currentSessions.filter(
        (s) => !isSameAccount(s) && s.deviceId !== deviceId
      );
      serverState.activeStaffSessions = [...otherUsersSessions, ...remainingOtherDevices, newSession];
      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });

      if (kickedSessions.length > 0) {
        console.log(
          `[Sultan Hub Auth] Account "${newSession.username || newSession.staffName}" logged in on ${newSession.deviceName}; auto-logged out ${kickedSessions.length} earlier device(s).`
        );
        appendSystemLogs(
          {
            actorId: newSession.staffId,
            actorName: newSession.staffName,
            actorUsername: newSession.username,
            actorRole: newSession.role,
            sessionId: newSession.sessionId,
            deviceId: newSession.deviceId,
            deviceName: newSession.deviceName,
            platform: newSession.platform,
            page: '/login',
            module: 'AUTH',
            action: 'SESSION_AUTO_KICK_PREVIOUS',
            actionType: 'SECURITY',
            severity: 'warning',
            entityType: 'Session',
            entityId: kickedSessions[0]?.sessionId,
            entityName: newSession.staffName,
            summary: `${newSession.staffName} signed in on ${newSession.deviceName} — auto-logged out ${kickedSessions.length} earlier device(s)`,
            details: { kickedDevices: kickedSessions.map((k) => k.deviceName), newDevice: newSession.deviceName },
          },
          { ip: clientIp, deviceId: newSession.deviceId, deviceName: newSession.deviceName }
        );
        broadcastToClients({
          type: 'FORCE_LOGOUT_DEVICE',
          revokedSessions: newlyRevokedSessions,
          revokedDeviceIds: newlyRevokedDevices,
          activeStaffSessions: serverState.activeStaffSessions,
          timestamp: now,
        });
      }

      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: deviceId,
        timestamp: now,
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: true,
          allowed: true,
          session: newSession,
          kickedCount: kickedSessions.length,
          kickedSessions,
          activeStaffSessions: serverState.activeStaffSessions,
          revokedSessions: serverState.revokedSessions,
          revokedDeviceIds: serverState.revokedDeviceIds,
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // POST /api/auth/staff-session/logout (Clean self-logout — removes ONLY this user's session)
  if (url.pathname === '/api/auth/staff-session/logout' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { sessionId, deviceId, staffId } = payload || {};
      const beforeCount = (serverState.activeStaffSessions || []).length;
      serverState.activeStaffSessions = (serverState.activeStaffSessions || []).filter((s) => {
        if (!s) return false;
        if (sessionId && s.sessionId === sessionId) return false;
        if (!sessionId && deviceId && staffId && s.deviceId === deviceId && String(s.staffId) === String(staffId)) {
          return false;
        }
        return true;
      });
      if (serverState.activeStaffSessions.length !== beforeCount) {
        serverState.lastUpdated = Date.now();
        lastStateFingerprint = computeStateFingerprint(serverState);
        persistState();
        broadcastToClients({
          type: 'SERVER_BROADCAST',
          state: serverState,
          senderId: deviceId || 'SERVER',
          timestamp: serverState.lastUpdated,
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, activeStaffSessions: serverState.activeStaffSessions }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // POST /api/auth/staff-session/kick (Admin force-logout of a specific session)
  if (url.pathname === '/api/auth/staff-session/kick' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { sessionId, reason } = payload || {};
      if (!sessionId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'sessionId is required' }));
        return;
      }
      const now = Date.now();
      const target = (serverState.activeStaffSessions || []).find((s) => s && s.sessionId === sessionId);
      if (!serverState.revokedSessions || typeof serverState.revokedSessions !== 'object') {
        serverState.revokedSessions = {};
      }
      if (!serverState.revokedDeviceIds || typeof serverState.revokedDeviceIds !== 'object') {
        serverState.revokedDeviceIds = {};
      }
      const rec = {
        sessionId,
        deviceId: target?.deviceId || '',
        staffId: target?.staffId || '',
        staffName: target?.staffName || 'Staff Member',
        timestamp: now,
        reason: reason || 'Admin ne session terminate kar diya hai',
      };
      serverState.revokedSessions[sessionId] = rec;
      if (target?.deviceId) {
        serverState.revokedDeviceIds[target.deviceId] = rec;
      }
      serverState.activeStaffSessions = (serverState.activeStaffSessions || []).filter(
        (s) => s && s.sessionId !== sessionId
      );
      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });

      broadcastToClients({
        type: 'FORCE_LOGOUT_DEVICE',
        revokedSessions: { [sessionId]: rec },
        revokedDeviceIds: target?.deviceId ? { [target.deviceId]: rec } : {},
        activeStaffSessions: serverState.activeStaffSessions,
        timestamp: now,
      });
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'ADMIN_KICK',
        timestamp: now,
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, activeStaffSessions: serverState.activeStaffSessions }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // POST /api/auth/staff-session/kick-all (Master Admin 1-Click Logout ALL logged-in devices except self)
  if (url.pathname === '/api/auth/staff-session/kick-all' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { exceptSessionId, exceptDeviceId, reason } = payload || {};
      const now = Date.now();
      const reasonText = reason || 'Master Admin نے تمام صارفین کو لاگ آؤٹ کر دیا ہے';

      if (!serverState.revokedSessions || typeof serverState.revokedSessions !== 'object') {
        serverState.revokedSessions = {};
      }
      if (!serverState.revokedDeviceIds || typeof serverState.revokedDeviceIds !== 'object') {
        serverState.revokedDeviceIds = {};
      }

      const newlyRevokedSessions = {};
      const newlyRevokedDevices = {};
      const keptSessions = [];
      let kickedCount = 0;

      for (const s of (serverState.activeStaffSessions || [])) {
        if (!s) continue;
        const isExempt = Boolean(
          (exceptSessionId && s.sessionId === exceptSessionId) ||
          (!exceptSessionId && exceptDeviceId && s.deviceId === exceptDeviceId)
        );
        if (isExempt) {
          keptSessions.push(s);
          continue;
        }
        kickedCount++;
        const rec = {
          sessionId: s.sessionId,
          deviceId: s.deviceId || '',
          staffId: s.staffId || '',
          staffName: s.staffName || 'Staff Member',
          timestamp: now,
          reason: reasonText,
        };
        serverState.revokedSessions[s.sessionId] = rec;
        newlyRevokedSessions[s.sessionId] = rec;
        if (s.deviceId) {
          serverState.revokedDeviceIds[s.deviceId] = rec;
          newlyRevokedDevices[s.deviceId] = rec;
        }
      }

      serverState.activeStaffSessions = keptSessions;
      serverState.forceLogoutAll = {
        timestamp: now,
        exceptSessionId: exceptSessionId || undefined,
        exceptDeviceId: exceptDeviceId || undefined,
        reason: reasonText,
      };
      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });

      broadcastToClients({
        type: 'FORCE_LOGOUT_DEVICE',
        revokedSessions: newlyRevokedSessions,
        revokedDeviceIds: newlyRevokedDevices,
        activeStaffSessions: serverState.activeStaffSessions,
        forceLogoutAll: serverState.forceLogoutAll,
        timestamp: now,
      });
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'ADMIN_KICK_ALL',
        timestamp: now,
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: true,
          kickedCount,
          activeStaffSessions: serverState.activeStaffSessions,
          forceLogoutAll: serverState.forceLogoutAll,
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // GET /api/auth/staff-session/verify (Heartbeat check for exact sessionId validity)
  if (url.pathname === '/api/auth/staff-session/verify' && req.method === 'GET') {
    const qSessionId = (url.searchParams.get('sessionId') || '').trim();
    const qStaffId = (url.searchParams.get('staffId') || '').toLowerCase().trim();
    const qDeviceId = (url.searchParams.get('deviceId') || '').trim();
    const qLoginTime = Number(url.searchParams.get('loginTime') || '0');

    // Global Master Admin "Logout All" check
    const fla = serverState.forceLogoutAll;
    if (fla && fla.timestamp && Date.now() - fla.timestamp < 24 * 60 * 60 * 1000) {
      const isExempt = Boolean(
        (fla.exceptSessionId && qSessionId && fla.exceptSessionId === qSessionId) ||
        (!qSessionId && fla.exceptDeviceId && qDeviceId && fla.exceptDeviceId === qDeviceId)
      );
      if (!isExempt && (!qLoginTime || qLoginTime <= fla.timestamp)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            valid: false,
            revoked: true,
            reason: fla.reason || 'Master Admin نے تمام صارفین کو لاگ آؤٹ کر دیا ہے',
            timestamp: fla.timestamp,
          })
        );
        return;
      }
    }

    if (!qSessionId) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ valid: true }));
      return;
    }

    const rev = serverState.revokedSessions && serverState.revokedSessions[qSessionId];
    if (rev) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          valid: false,
          revoked: true,
          reason: rev.reason,
          staffName: rev.staffName,
          timestamp: rev.timestamp,
        })
      );
      return;
    }

    const active = serverState.activeStaffSessions || [];
    const mine = active.find((s) => s && s.sessionId === qSessionId);
    if (mine) {
      mine.lastActiveTime = Date.now();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ valid: true }));
      return;
    }

    // Resolve this staff member's effective concurrent device limit BEFORE deciding whether another session is a kick
    const staffRecord = qStaffId
      ? (serverState.staff || []).find((s) => s && String(s.id || '').toLowerCase().trim() === qStaffId)
      : null;
    const globalDefaultMax = Math.max(1, Number(serverState.systemSettings?.defaultMaxDevicesPerStaff || 1));
    const userOverrideMax =
      staffRecord && Number(staffRecord.maxConcurrentDevices) > 0
        ? Number(staffRecord.maxConcurrentDevices)
        : 0;
    const effectiveMaxDevices = Math.max(1, userOverrideMax || globalDefaultMax);

    // If our exact sessionId is not in active list, ONLY treat another device's session as a replacement
    // when this account is restricted to a SINGLE device (effectiveMaxDevices <= 1) AND the other login is
    // STRICTLY NEWER than this session's loginTime (>15s grace for clock skew). Never kick on stale/older sessions
    // or on multi-device accounts (e.g. maxConcurrentDevices > 1)!
    if (qStaffId && effectiveMaxDevices <= 1) {
      const replacement = active.find(
        (s) =>
          s &&
          String(s.staffId || '').toLowerCase().trim() === qStaffId &&
          s.sessionId !== qSessionId &&
          (!qDeviceId || s.deviceId !== qDeviceId) &&
          Number(s.loginTime || 0) > (qLoginTime > 0 ? qLoginTime + 15000 : Date.now() - 60000)
      );
      if (replacement) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            valid: false,
            revoked: true,
            reason: `Doosri device (${replacement.deviceName || 'New Device'}) par login kiya gaya hai`,
            staffName: replacement.staffName,
            timestamp: replacement.loginTime || Date.now(),
          })
        );
        return;
      }
    }

    // Self-heal: If this session is NOT revoked, NOT kicked by forceLogoutAll, and allowed under effectiveMaxDevices
    // (for example, initial login POST timed out on slow Wi-Fi or server restarted before persist), restore it cleanly
    // into serverState.activeStaffSessions without disturbing any other device.
    if (qStaffId && qDeviceId) {
      const nowHeal = Date.now();
      const sameAccountOtherDevices = active.filter(
        (s) =>
          s &&
          String(s.staffId || '').toLowerCase().trim() === qStaffId &&
          s.deviceId !== qDeviceId
      );
      if (sameAccountOtherDevices.length < effectiveMaxDevices) {
        const qStaffName = (url.searchParams.get('staffName') || staffRecord?.name || qStaffId).trim();
        const qUsername = (url.searchParams.get('username') || staffRecord?.username || '').trim();
        const qRole = (url.searchParams.get('role') || staffRecord?.role || 'staff').trim();
        const qDeviceName = (url.searchParams.get('deviceName') || 'Terminal').trim();
        const qPlatform = (url.searchParams.get('platform') || 'web').trim();
        const restoredSession = {
          sessionId: qSessionId,
          staffId: staffRecord?.id || url.searchParams.get('staffId') || qStaffId,
          username: qUsername || undefined,
          staffName: qStaffName,
          role: qRole,
          deviceId: qDeviceId,
          deviceName: qDeviceName,
          platform: qPlatform,
          loginTime: qLoginTime > 0 ? Math.min(qLoginTime, nowHeal) : nowHeal,
          lastActiveTime: nowHeal,
        };
        serverState.activeStaffSessions = [
          ...active.filter((s) => s && s.sessionId !== qSessionId && s.deviceId !== qDeviceId),
          restoredSession,
        ];
        persistState();
      }
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ valid: true }));
    return;
  }

  // POST /api/auth/google (Google One-Tap / Social Sign-In)
  if (url.pathname === '/api/auth/google' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { email, name, googleId, photoUrl, deviceInfo } = payload;

      if (!email || !name) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Email and Name are required for Google Sign-In' }));
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      let user = (serverState.appUsers || []).find(u => (u.email && u.email.toLowerCase() === cleanEmail) || u.googleId === googleId);

      if (!user) {
        user = {
          id: `usr-g-${Date.now()}`,
          name: name.trim(),
          email: cleanEmail,
          googleId: googleId || `gid-${Date.now()}`,
          phone: payload.phone ? payload.phone.trim() : '',
          photoUrl: photoUrl || '',
          address: payload.address ? payload.address.trim() : '',
          deviceInfo: deviceInfo || 'Google Mobile App',
          registeredAt: Date.now(),
          lastLoginAt: Date.now(),
          totalOrders: 0,
          totalSpent: 0,
          status: 'Active',
          authProvider: 'google'
        };

        if (!serverState.appUsers) serverState.appUsers = [];
        serverState.appUsers.unshift(user);

        // CRM Entry
        if (!serverState.customers) serverState.customers = [];
        serverState.customers.unshift({
          id: `crm-g-${Date.now()}`,
          name: user.name,
          phone: user.phone || 'Google User',
          email: user.email,
          address: user.address,
          totalOrders: 0,
          totalSpent: 0,
          firstVisit: Date.now(),
          tags: ['Google Sign-In User']
        });
      } else {
        user.lastLoginAt = Date.now();
        if (photoUrl) user.photoUrl = photoUrl;
        if (deviceInfo) user.deviceInfo = deviceInfo;
      }

      // Audit Log
      const logEntry = {
        id: `log-${Date.now()}`,
        userId: user.id,
        name: user.name,
        phone: user.phone || user.email,
        action: 'GOOGLE_SIGNIN',
        deviceInfo: user.deviceInfo || 'Mobile App',
        timestamp: Date.now(),
        details: `Signed in with Google Account (${user.email})`
      };
      if (!serverState.appUserLogs) serverState.appUserLogs = [];
      serverState.appUserLogs.unshift(logEntry);

      persistState();

      broadcastToClients({
        type: 'APP_USER_LOGIN',
        user: { id: user.id, name: user.name, email: user.email, phone: user.phone, lastLoginAt: user.lastLoginAt },
        log: logEntry,
        timestamp: Date.now()
      });

      const token = `sultan_jwt_g_${user.id}_${Date.now()}`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        token,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          address: user.address,
          photoUrl: user.photoUrl,
          role: 'customer'
        },
        message: `Welcome ${user.name}! Signed in via Google.`
      }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // -------------------------------------------------------------
  // ADMIN DASHBOARD VISIBILITY ENDPOINTS (App Installs, Users & Logs)
  // -------------------------------------------------------------

  // GET /api/admin/app-users
  if (url.pathname === '/api/admin/app-users' && req.method === 'GET') {
    const users = (serverState.appUsers || []).map(u => ({
      id: u.id,
      name: u.name,
      phone: u.phone,
      address: u.address,
      deviceInfo: u.deviceInfo || 'Mobile App',
      registeredAt: u.registeredAt,
      lastLoginAt: u.lastLoginAt,
      totalOrders: u.totalOrders || 0,
      totalSpent: u.totalSpent || 0,
      status: u.status || 'Active'
    }));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      totalUsers: users.length,
      users,
      timestamp: Date.now()
    }));
    return;
  }

  // -------------------------------------------------------------
  // HIGH-THROUGHPUT SYSTEM AUDIT & ACTIVITY LOGS API (100+ logs/sec)
  // -------------------------------------------------------------

  // POST /api/system-logs/batch (Ingest batch of client audit events -> NDJSON + live WS broadcast)
  if (url.pathname === '/api/system-logs/batch' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const rawLogs = Array.isArray(payload?.logs) ? payload.logs : (payload && payload.action ? [payload] : []);
      const accepted = appendSystemLogs(rawLogs, {
        ip: clientIp,
        senderId: rawLogs[0]?.deviceId || 'CLIENT_AUDIT',
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, ingested: accepted.length, totalStored: systemLogsMemory.length }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // GET /api/system-logs (Filter, search, paginate & real-time analytics across all roles & modules)
  if (url.pathname === '/api/system-logs' && req.method === 'GET') {
    const result = querySystemLogs({
      q: url.searchParams.get('q') || '',
      role: url.searchParams.get('role') || '',
      actor: url.searchParams.get('actor') || '',
      module: url.searchParams.get('module') || '',
      actionType: url.searchParams.get('actionType') || '',
      severity: url.searchParams.get('severity') || '',
      page: url.searchParams.get('page') || '',
      dateFrom: Number(url.searchParams.get('dateFrom') || 0),
      dateTo: Number(url.searchParams.get('dateTo') || 0),
      limit: Number(url.searchParams.get('limit') || 200),
      offset: Number(url.searchParams.get('offset') || 0),
    });
    const analytics = computeSystemLogAnalytics();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(
      JSON.stringify({
        success: true,
        total: result.total,
        filteredTotal: result.filteredTotal,
        logs: result.logs,
        analytics,
        timestamp: Date.now(),
      })
    );
    return;
  }

  // GET /api/system-logs/export (Download filtered or full logs as CSV or JSON)
  if (url.pathname === '/api/system-logs/export' && req.method === 'GET') {
    const format = (url.searchParams.get('format') || 'csv').toLowerCase();
    const result = querySystemLogs({
      q: url.searchParams.get('q') || '',
      role: url.searchParams.get('role') || '',
      actor: url.searchParams.get('actor') || '',
      module: url.searchParams.get('module') || '',
      actionType: url.searchParams.get('actionType') || '',
      severity: url.searchParams.get('severity') || '',
      dateFrom: Number(url.searchParams.get('dateFrom') || 0),
      dateTo: Number(url.searchParams.get('dateTo') || 0),
      limit: 50000,
      offset: 0,
    });
    const dateStamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="sultan-system-logs-${dateStamp}.json"`,
      });
      res.end(JSON.stringify({ exportedAt: new Date().toISOString(), count: result.allMatched.length, logs: result.allMatched }, null, 2));
      return;
    }
    const csvEscape = (v) => {
      const s = v === undefined || v === null ? '' : String(v);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = ['Timestamp', 'ID', 'Seq', 'Actor', 'Username', 'Role', 'Module', 'ActionType', 'Action', 'Severity', 'Page', 'Device', 'IP', 'Entity', 'Amount_PKR', 'Summary', 'Details'].join(',');
    const rows = result.allMatched.map((l) =>
      [
        l.isoTime,
        l.id,
        l.seq,
        l.actorName,
        l.actorUsername || '',
        l.actorRole,
        l.module,
        l.actionType,
        l.action,
        l.severity,
        l.page,
        l.deviceName,
        l.ip || '',
        l.entityName || l.entityId || '',
        l.amount !== undefined ? l.amount : '',
        l.summary,
        l.details ? JSON.stringify(l.details) : '',
      ].map(csvEscape).join(',')
    );
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="sultan-system-logs-${dateStamp}.csv"`,
    });
    res.end([header, ...rows].join('\r\n'));
    return;
  }

  // POST /api/system-logs/archive (Safely archive current logs to disk before starting fresh log window)
  if (url.pathname === '/api/system-logs/archive' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const actorName = payload?.actorName || 'Master Admin';
      const actorRole = payload?.actorRole || 'Master Admin';
      const archivedCount = systemLogsMemory.length;
      if (pendingDiskLogLines.length > 0) {
        try {
          fs.appendFileSync(SYSTEM_LOGS_FILE, pendingDiskLogLines.splice(0).join('\n') + '\n', 'utf8');
        } catch (_) { }
      }
      let archiveName = '';
      if (fs.existsSync(SYSTEM_LOGS_FILE)) {
        archiveName = `system-logs-archive-${Date.now()}.ndjson`;
        fs.renameSync(SYSTEM_LOGS_FILE, path.join(__dirname, archiveName));
      }
      systemLogsMemory = [];
      seenSystemLogIds.clear();
      appendSystemLogs(
        {
          actorId: payload?.actorId || 'st-master',
          actorName,
          actorRole,
          page: '/admin/system-logs',
          module: 'ROLES_SECURITY',
          action: 'ARCHIVE_SYSTEM_LOGS',
          actionType: 'SECURITY',
          severity: 'warning',
          summary: `${actorName} archived ${archivedCount} previous system log(s)${archiveName ? ` into ${archiveName}` : ''}`,
          details: { archivedCount, archiveName },
        },
        { ip: clientIp }
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, archivedCount, archiveName }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // GET /api/admin/app-logs
  if (url.pathname === '/api/admin/app-logs' && req.method === 'GET') {
    const logs = serverState.appUserLogs || [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      count: logs.length,
      logs,
      timestamp: Date.now()
    }));
    return;
  }

  // GET /api/admin/online-orders
  if (url.pathname === '/api/admin/online-orders' && req.method === 'GET') {
    const orders = serverState.onlineOrders || [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      count: orders.length,
      orders,
      timestamp: Date.now()
    }));
    return;
  }

  // -------------------------------------------------------------
  // ADMIN MENU MANAGEMENT (Category-wise with Image Upload/URL)
  // -------------------------------------------------------------

  // POST /api/admin/menu-items (Add or Upsert dish with category & picture)
  if (url.pathname === '/api/admin/menu-items' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { id, name, price, costPrice, category, region, station, beverageHandling, prepTimeMin, description, imageUrl, imageUri, badge, preparationTimeMinutes, variants, trackStock, stockQty, lowStockThreshold, isDeal, dealItems, dealOriginalPrice } = payload;

      if (!name || price === undefined || !category) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Name, price, and category are required' }));
        return;
      }

      if (!serverState.menuItems) serverState.menuItems = [];
      const existingIdx = serverState.menuItems.findIndex(
        (m) => m && ((id && m.id === id) || (!id && String(m.name || '').trim().toLowerCase() === String(name).trim().toLowerCase()))
      );
      const existing = existingIdx >= 0 ? serverState.menuItems[existingIdx] : null;
      const itemId = id || existing?.id || `m-${Date.now()}`;
      const rawImg = (imageUri || imageUrl || existing?.imageUri || existing?.imageUrl || '').trim();
      const resolvedImg = rawImg || (String(itemId).startsWith('slt-') ? `/menu-images/${itemId}.jpg` : 'https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=800&q=80');

      const savedItem = {
        ...(existing || {}),
        id: itemId,
        name: name.trim(),
        price: Number(price),
        ...(costPrice !== undefined ? { costPrice: Number(costPrice) } : {}),
        category: category.trim(),
        ...(region !== undefined ? { region: region || undefined } : {}),
        ...(station ? { station } : {}),
        ...(beverageHandling ? { beverageHandling } : {}),
        ...(prepTimeMin !== undefined ? { prepTimeMin: Number(prepTimeMin) } : {}),
        description: description ? description.trim() : (existing?.description || `${name} prepared freshly at Sultan Restaurant.`),
        imageUri: resolvedImg,
        imageUrl: resolvedImg,
        badge: badge !== undefined ? (badge ? badge.trim() : undefined) : existing?.badge,
        rating: existing?.rating || 4.9,
        preparationTimeMinutes: preparationTimeMinutes ? Number(preparationTimeMinutes) : (Number(prepTimeMin) || existing?.preparationTimeMinutes || 20),
        isAvailable: existing?.isAvailable !== false,
        variants: Array.isArray(variants) ? variants : existing?.variants,
        ...(trackStock !== undefined ? { trackStock: Boolean(trackStock) } : {}),
        ...(stockQty !== undefined ? { stockQty: Number(stockQty) } : {}),
        ...(lowStockThreshold !== undefined ? { lowStockThreshold: Number(lowStockThreshold) } : {}),
        ...(isDeal !== undefined ? { isDeal: Boolean(isDeal) } : {}),
        ...(dealItems !== undefined ? { dealItems } : {}),
        ...(dealOriginalPrice !== undefined ? { dealOriginalPrice: Number(dealOriginalPrice) } : {}),
        updatedAt: Date.now(),
      };

      if (existingIdx >= 0) {
        serverState.menuItems[existingIdx] = savedItem;
      } else {
        serverState.menuItems.unshift(savedItem);
      }

      // Auto-register category if not present
      if (!serverState.categories) serverState.categories = ['All'];
      if (!serverState.categories.includes(savedItem.category)) {
        serverState.categories.push(savedItem.category);
      }
      if (Array.isArray(serverState.deletedMenuItemIds) && serverState.deletedMenuItemIds.includes(savedItem.id)) {
        serverState.deletedMenuItemIds = serverState.deletedMenuItemIds.filter((x) => x !== savedItem.id);
      }

      const menuSaveNow = Date.now();
      serverState.lastUpdated = menuSaveNow;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState();
      pushToFirestoreCloud(true);

      // Real-time broadcast to mobile app and web POS!
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'ADMIN_MENU_SAVE',
        timestamp: menuSaveNow
      });

      res.writeHead(existingIdx >= 0 ? 200 : 201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        data: sanitizeMenuItem(savedItem),
        message: `Dish "${savedItem.name}" saved & synced permanently!`
      }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // DELETE /api/admin/menu-items/:id
  if (url.pathname.startsWith('/api/admin/menu-items/') && req.method === 'DELETE') {
    const itemId = decodeURIComponent(url.pathname.split('/').pop() || '');
    if (!serverState.menuItems) serverState.menuItems = [];
    serverState.menuItems = serverState.menuItems.filter(m => m.id !== itemId);
    if (!Array.isArray(serverState.deletedMenuItemIds)) serverState.deletedMenuItemIds = [];
    if (itemId && !serverState.deletedMenuItemIds.includes(itemId)) {
      serverState.deletedMenuItemIds.push(itemId);
      serverState.deletedMenuItemIds = serverState.deletedMenuItemIds.slice(-300);
    }
    const delNow = Date.now();
    serverState.lastUpdated = delNow;
    lastStateFingerprint = computeStateFingerprint(serverState);
    persistState();
    pushToFirestoreCloud(true);

    broadcastToClients({
      type: 'MENU_ITEM_DELETED',
      itemId,
      timestamp: delNow
    });
    broadcastToClients({
      type: 'SERVER_BROADCAST',
      state: serverState,
      senderId: 'ADMIN_MENU_DELETE',
      timestamp: delNow
    });

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: 'Item deleted' }));
    return;
  }

  // POST /api/admin/categories
  if (url.pathname === '/api/admin/categories' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { category } = payload;
      if (!category) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Category name is required' }));
        return;
      }

      if (!serverState.categories) serverState.categories = [];
      if (!serverState.categories.includes(category.trim())) {
        serverState.categories.push(category.trim());
      }
      persistState();

      broadcastToClients({
        type: 'CATEGORIES_UPDATED',
        categories: serverState.categories,
        timestamp: Date.now()
      });

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, categories: serverState.categories }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // -------------------------------------------------------------
  // DATABASE BACKUP SNAPSHOTS & 1-CLICK RECOVERY API
  // -------------------------------------------------------------
  if (url.pathname === '/api/admin/backups' && req.method === 'GET') {
    try {
      const list = [];
      const seenNames = new Set();
      for (const bDir of [BACKUP_DIR, VAULT_BACKUP_DIR]) {
        if (!bDir || !fs.existsSync(bDir)) continue;
        const files = fs.readdirSync(bDir).filter((f) => f.endsWith('.json')).sort().reverse();
        for (const f of files) {
          if (seenNames.has(f)) continue;
          try {
            const p = path.join(bDir, f);
            const st = fs.statSync(p);
            const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
            seenNames.add(f);
            list.push({
              filename: f,
              size: st.size,
              mtime: st.mtimeMs,
              lastUpdated: parsed.lastUpdated || st.mtimeMs,
              inventoryCount: Array.isArray(parsed.inventory) ? parsed.inventory.filter((i) => i && !isLegacyDummyInventoryId(i.id)).length : 0,
              rawInventoryCount: countNonAutoBeverageInventory(parsed.inventory),
              categoriesCount: Array.isArray(parsed.inventoryCategories) ? parsed.inventoryCategories.length : 0,
              storageZonesCount: Array.isArray(parsed.storageZones) ? parsed.storageZones.length : 0,
              movementsCount: Array.isArray(parsed.stockMovements) ? parsed.stockMovements.length : 0,
              suppliersCount: Array.isArray(parsed.suppliers) ? parsed.suppliers.length : 0,
              expensesCount: Array.isArray(parsed.expenses) ? parsed.expenses.length : 0,
              invoicesCount: Array.isArray(parsed.invoices) ? parsed.invoices.length : 0,
            });
          } catch (_) { }
        }
      }
      list.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ success: true, vaultDir: VAULT_DIR, backups: list }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/admin/backups/create' && req.method === 'POST') {
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filename = `manual-snapshot-${ts}.json`;
      const jsonStr = JSON.stringify(serverState, null, 2);
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      fs.writeFileSync(path.join(BACKUP_DIR, filename), jsonStr);
      try {
        if (!fs.existsSync(VAULT_BACKUP_DIR)) fs.mkdirSync(VAULT_BACKUP_DIR, { recursive: true });
        fs.writeFileSync(path.join(VAULT_BACKUP_DIR, filename), jsonStr);
      } catch (_) { }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, filename, vaultPath: VAULT_BACKUP_DIR }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/admin/backups/export-json' && req.method === 'GET') {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const jsonStr = JSON.stringify(serverState, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="sultan-restaurant-backup-${today}.json"`,
        'Cache-Control': 'no-store',
      });
      res.end(jsonStr);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/admin/backups/restore' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const filename = path.basename(String(payload?.filename || ''));
      const mode = payload?.mode === 'full' ? 'full' : 'merge';
      if (!filename || !filename.endsWith('.json')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Valid backup filename is required' }));
        return;
      }
      const targetPath = [path.join(BACKUP_DIR, filename), path.join(VAULT_BACKUP_DIR, filename)].find((p) => fs.existsSync(p));
      if (!targetPath) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: `Backup file "${filename}" not found` }));
        return;
      }
      const backupState = JSON.parse(fs.readFileSync(targetPath, 'utf8'));

      // Save safety snapshot before restoring
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(BACKUP_DIR, `pre-restore-${Date.now()}.json`),
        JSON.stringify(serverState, null, 2)
      );

      if (mode === 'full') {
        serverState = {
          ...INITIAL_STATE,
          ...backupState,
          tickets: serverState.tickets,
          activeStaffSessions: serverState.activeStaffSessions,
          lastUpdated: Date.now(),
        };
      } else {
        // Safe merge: brings back all inventory, zones, movements, suppliers, POs, expenses, assets, recipes without losing newer items or invoices
        const mergeById = (currArr, bakArr) => {
          const map = new Map();
          for (const b of (Array.isArray(bakArr) ? bakArr : [])) {
            if (b && b.id) map.set(b.id, b);
          }
          for (const c of (Array.isArray(currArr) ? currArr : [])) {
            if (c && c.id) {
              const prev = map.get(c.id);
              if (!prev || (Number(c.updatedAt || c.at || 0) >= Number(prev.updatedAt || prev.at || 0))) {
                map.set(c.id, c);
              }
            }
          }
          return Array.from(map.values());
        };
        serverState.inventory = mergeById(
          serverState.inventory,
          (backupState.inventory || []).filter((i) => i && !isLegacyDummyInventoryId(i.id))
        );
        if (Array.isArray(backupState.inventoryCategories) && backupState.inventoryCategories.length > 0) {
          serverState.inventoryCategories = Array.from(
            new Set([...(serverState.inventoryCategories || []), ...backupState.inventoryCategories])
          );
        }
        if (Array.isArray(backupState.assetCategories) && backupState.assetCategories.length > 0) {
          serverState.assetCategories = Array.from(
            new Set([...(serverState.assetCategories || []), ...backupState.assetCategories])
          );
        }
        if (Array.isArray(backupState.expenseCategories) && backupState.expenseCategories.length > 0) {
          serverState.expenseCategories = Array.from(
            new Set([...(serverState.expenseCategories || []), ...backupState.expenseCategories])
          );
        }
        serverState.storageZones = mergeById(serverState.storageZones, backupState.storageZones);
        serverState.stockMovements = mergeById(
          serverState.stockMovements,
          (backupState.stockMovements || []).filter((m) => m && !isLegacyDummyInventoryId(m.itemId))
        )
          .sort((a, b) => (b.at || 0) - (a.at || 0))
          .slice(0, 500);
        serverState.chillerHandovers = mergeById(serverState.chillerHandovers, backupState.chillerHandovers)
          .sort((a, b) => (b.at || 0) - (a.at || 0))
          .slice(0, 150);
        serverState.suppliers = mergeById(serverState.suppliers, backupState.suppliers);
        serverState.purchaseOrders = mergeById(serverState.purchaseOrders, backupState.purchaseOrders);
        serverState.supplierPayments = mergeById(serverState.supplierPayments, backupState.supplierPayments);
        serverState.expenses = mergeById(serverState.expenses, backupState.expenses);
        serverState.assets = mergeById(serverState.assets, backupState.assets);
        serverState.damageRecords = mergeById(serverState.damageRecords, backupState.damageRecords);
        serverState.recipes = mergeById(serverState.recipes, backupState.recipes);
        if ((!serverState.kitchenConsumption || serverState.kitchenConsumption.length === 0) && Array.isArray(backupState.kitchenConsumption)) {
          serverState.kitchenConsumption = backupState.kitchenConsumption;
        }
        if ((!serverState.shifts || serverState.shifts.length === 0) && Array.isArray(backupState.shifts)) {
          serverState.shifts = backupState.shifts;
        }
        serverState.deletedInventoryIds = [];
        serverState.lastUpdated = Date.now();
      }

      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState();
      pushToFirestoreCloud();
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'SERVER_RESTORE',
        timestamp: serverState.lastUpdated,
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        inventoryCount: (serverState.inventory || []).length,
        movementsCount: (serverState.stockMovements || []).length,
        suppliersCount: (serverState.suppliers || []).length,
        state: serverState,
      }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/admin/backups/deep-scan-recover' && req.method === 'POST') {
    try {
      const DEFAULT_CAT_SET = new Set(['meat', 'produce', 'grains', 'dairy', 'pantry', 'beverages', 'fuel', 'packaging', 'supplies']);
      const localAppData = process.env.LOCALAPPDATA || '';
      const scanDirs = [];
      const browserRoots = [
        path.join(localAppData, 'Google', 'Chrome', 'User Data'),
        path.join(localAppData, 'Microsoft', 'Edge', 'User Data'),
        path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data'),
        path.join(process.env.APPDATA || '', 'Opera Software', 'Opera Stable'),
      ];
      for (const root of browserRoots) {
        try {
          if (!root || !fs.existsSync(root)) continue;
          const entries = fs.readdirSync(root, { withFileTypes: true });
          for (const ent of entries) {
            if (ent.isDirectory() && (ent.name === 'Default' || ent.name.startsWith('Profile '))) {
              const ldb = path.join(root, ent.name, 'Local Storage', 'leveldb');
              if (fs.existsSync(ldb)) scanDirs.push({ label: `${path.basename(path.dirname(root))}/${ent.name}`, dir: ldb, type: 'leveldb' });
            }
          }
          const directLdb = path.join(root, 'Local Storage', 'leveldb');
          if (fs.existsSync(directLdb)) scanDirs.push({ label: path.basename(root), dir: directLdb, type: 'leveldb' });
        } catch (_) { }
      }
      const extraBackupDirs = [
        BACKUP_DIR,
        'C:\\SultanRestaurant\\backups',
        'D:\\SultanRestaurant\\backups',
      ];
      for (const bd of extraBackupDirs) {
        if (bd && fs.existsSync(bd)) scanDirs.push({ label: bd, dir: bd, type: 'json' });
      }

      const foundCats = new Set();
      const foundItemsMap = new Map();
      const foundZonesMap = new Map();
      const foundSuppliersMap = new Map();
      let bestSource = '';

      const harvestFromParsedState = (st, srcLabel) => {
        if (!st || typeof st !== 'object') return;
        const inner = st.state && typeof st.state === 'object' ? st.state : st;
        let hit = false;
        if (Array.isArray(inner.inventoryCategories)) {
          for (const c of inner.inventoryCategories) {
            const clean = String(c || '').trim();
            if (clean && !DEFAULT_CAT_SET.has(clean.toLowerCase())) {
              foundCats.add(clean);
              hit = true;
            }
          }
          if (inner.inventoryCategories.length > 9) {
            for (const c of inner.inventoryCategories) {
              const clean = String(c || '').trim();
              if (clean) foundCats.add(clean);
            }
            hit = true;
          }
        }
        if (Array.isArray(inner.inventory)) {
          for (const it of inner.inventory) {
            if (it && it.id && it.name && !isLegacyDummyInventoryId(it.id)) {
              const prev = foundItemsMap.get(it.id);
              if (!prev || (Number(it.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
                foundItemsMap.set(it.id, it);
                if (it.category) foundCats.add(String(it.category).trim());
                hit = true;
              }
            }
          }
        }
        if (Array.isArray(inner.storageZones)) {
          for (const z of inner.storageZones) {
            if (z && z.id && z.name) foundZonesMap.set(z.id, z);
          }
        }
        if (Array.isArray(inner.suppliers)) {
          for (const s of inner.suppliers) {
            if (s && s.id && s.name && !/^sup-\d+$/.test(String(s.id))) foundSuppliersMap.set(s.id, s);
          }
        }
        if (hit && !bestSource) bestSource = srcLabel;
      };

      const extractBalancedJsonArray = (str, startIdx) => {
        let depth = 0;
        let inStr = false;
        let esc = false;
        const maxEnd = Math.min(str.length, startIdx + 500000);
        for (let i = startIdx; i < maxEnd; i++) {
          const ch = str[i];
          if (esc) { esc = false; continue; }
          if (ch === '\\') { esc = true; continue; }
          if (ch === '"') { inStr = !inStr; continue; }
          if (inStr) continue;
          if (ch === '[') depth++;
          else if (ch === ']') {
            depth--;
            if (depth === 0) return str.slice(startIdx, i + 1);
          }
        }
        return null;
      };

      for (const entry of scanDirs) {
        try {
          const files = fs.readdirSync(entry.dir);
          for (const f of files) {
            if (f === 'LOCK') continue;
            const full = path.join(entry.dir, f);
            if (entry.type === 'json' && f.endsWith('.json')) {
              try {
                const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
                harvestFromParsedState(parsed, `${entry.label}/${f}`);
              } catch (_) { }
            } else if (entry.type === 'leveldb' && (f.endsWith('.ldb') || f.endsWith('.log'))) {
              try {
                const buf = fs.readFileSync(full);
                // Decode both UTF-8 and UTF-16LE since Chromium LevelDB stores large localStorage values in UTF-16LE or Latin-1!
                const candidatesText = [buf.toString('utf8'), buf.toString('utf16le')];
                for (const txt of candidatesText) {
                  let searchPos = 0;
                  while (true) {
                    const idx = txt.indexOf('"inventoryCategories":[', searchPos);
                    if (idx === -1) break;
                    const arrStart = idx + '"inventoryCategories":'.length;
                    const rawArr = extractBalancedJsonArray(txt, arrStart);
                    if (rawArr) {
                      try {
                        const arr = JSON.parse(rawArr);
                        harvestFromParsedState({ inventoryCategories: arr }, `${entry.label}/${f}`);
                      } catch (_) { }
                    }
                    searchPos = idx + 23;
                  }
                  let invPos = 0;
                  while (true) {
                    const idx = txt.indexOf('"inventory":[', invPos);
                    if (idx === -1) break;
                    const arrStart = idx + '"inventory":'.length;
                    const rawArr = extractBalancedJsonArray(txt, arrStart);
                    if (rawArr) {
                      try {
                        const arr = JSON.parse(rawArr);
                        harvestFromParsedState({ inventory: arr }, `${entry.label}/${f}`);
                      } catch (_) { }
                    }
                    invPos = idx + 13;
                  }
                }
              } catch (_) { }
            }
          }
        } catch (_) { }
      }

      // Snappy-aware LevelDB scanner (covers Sultan EXE profile %LOCALAPPDATA%\SultanRestaurant\SultanAppProfile + Chrome/Edge/Brave)
      try {
        const scannerPath = [
          path.join(__dirname, 'scripts', 'recover-browser-cache.js'),
          path.join(__dirname, '..', 'scripts', 'recover-browser-cache.js'),
        ].find((p) => fs.existsSync(p));
        if (scannerPath) {
          const scanner = require(scannerPath);
          const rec = scanner.buildRecoveredState(scanner.scanAllSnapshots([BACKUP_DIR]));
          harvestFromParsedState(
            {
              inventoryCategories: rec.inventoryCategories,
              inventory: rec.inventory,
              storageZones: rec.storageZones,
              suppliers: rec.suppliers,
            },
            rec.source || 'Sultan EXE / Browser LevelDB'
          );
        }
      } catch (_) { }

      if (foundCats.size === 0 && foundItemsMap.size === 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          found: false,
          message: 'No custom categories or non-dummy inventory items were found in browser caches or backup folders on this Server PC.',
        }));
        return;
      }

      const mergedCats = Array.from(new Set([...(serverState.inventoryCategories || []), ...Array.from(foundCats)]));
      const invMap = new Map();
      for (const c of (serverState.inventory || [])) {
        if (c && c.id && !isLegacyDummyInventoryId(c.id)) invMap.set(c.id, c);
      }
      for (const [id, it] of foundItemsMap.entries()) {
        const prev = invMap.get(id);
        if (!prev || (Number(it.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
          invMap.set(id, it);
        }
      }
      serverState.inventoryCategories = mergedCats;
      serverState.inventory = Array.from(invMap.values());
      if (foundZonesMap.size > 0) {
        const zMap = new Map((serverState.storageZones || []).map((z) => [z.id, z]));
        for (const [zid, z] of foundZonesMap.entries()) zMap.set(zid, z);
        serverState.storageZones = Array.from(zMap.values());
      }
      if (foundSuppliersMap.size > 0) {
        const sMap = new Map((serverState.suppliers || []).map((s) => [s.id, s]));
        for (const [sid, s] of foundSuppliersMap.entries()) sMap.set(sid, s);
        serverState.suppliers = Array.from(sMap.values());
      }
      serverState.deletedInventoryIds = [];
      serverState.deletedInventoryCategories = [];
      serverState.lastUpdated = Date.now();

      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      fs.writeFileSync(path.join(BACKUP_DIR, `recovered-cache-${Date.now()}.json`), JSON.stringify(serverState, null, 2));

      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState();
      pushToFirestoreCloud(true);
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'SERVER_DEEP_RECOVER',
        timestamp: serverState.lastUpdated,
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        found: true,
        source: bestSource || 'Browser LevelDB Cache',
        recoveredCategories: mergedCats.length,
        recoveredItems: serverState.inventory.length,
        state: serverState,
      }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/admin/inventory/clean-reset' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const clearCategories = Boolean(payload?.clearCategories);
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      fs.writeFileSync(path.join(BACKUP_DIR, `pre-clean-reset-${Date.now()}.json`), JSON.stringify(serverState, null, 2));

      const epoch = Date.now();
      serverState.inventoryResetEpoch = epoch;
      serverState.inventory = [];
      serverState.stockMovements = [];
      serverState.chillerHandovers = [];
      serverState.deletedInventoryIds = [];
      if (clearCategories) {
        serverState.inventoryCategories = [];
        serverState.deletedInventoryCategories = ['Meat', 'Produce', 'Grains', 'Dairy', 'Pantry', 'Beverages', 'Fuel', 'Packaging', 'Supplies'];
      }
      serverState.lastUpdated = epoch;

      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState();
      pushToFirestoreCloud(true);
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'SERVER_CLEAN_RESET',
        timestamp: serverState.lastUpdated,
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        epoch,
        state: serverState,
      }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // -------------------------------------------------------------
  // CENTRAL 10-TABLET & 7-PC AUTO-UPDATER ENDPOINTS
  // -------------------------------------------------------------
  if (
    (url.pathname === '/api/app-update/info' ||
      url.pathname === '/api/desktop-update/info' ||
      url.pathname === '/api/desktop-update/SultanRestaurant.exe' ||
      url.pathname === '/api/tablet-update/Sultan-POS-Tablet.apk' ||
      url.pathname === '/apk' ||
      url.pathname === '/exe' ||
      url.pathname === '/setup') &&
    (req.method === 'GET' || req.method === 'HEAD')
  ) {
    const crypto = require('crypto');

    const findNewestFile = (candidates, minSize = 1000) => {
      let bestPath = null;
      let bestMtime = 0;
      for (const p of candidates) {
        try {
          if (fs.existsSync(p)) {
            const st = fs.statSync(p);
            if (st.size >= minSize && st.mtimeMs >= bestMtime) {
              bestMtime = st.mtimeMs;
              bestPath = p;
            }
          }
        } catch (err) { }
      }
      return bestPath ? { path: bestPath, mtime: Math.floor(bestMtime) } : null;
    };

    const exeInfo = findNewestFile([
      path.join(__dirname, 'Updates', 'SultanRestaurant.exe'),
      path.join(__dirname, 'SultanRestaurant.exe'),
      'C:\\SultanRestaurant\\Updates\\SultanRestaurant.exe',
      'C:\\SultanRestaurant\\SultanRestaurant.exe',
    ], 50000);

    const apkInfo = findNewestFile([
      path.join(__dirname, 'Updates', 'Sultan-POS-Tablet.apk'),
      path.join(__dirname, 'Sultan-POS-Tablet.apk'),
      path.join(__dirname, 'Sultan_POS_Release.apk'),
      'C:\\SultanRestaurant\\Updates\\Sultan-POS-Tablet.apk',
      'C:\\SultanRestaurant\\Sultan-POS-Tablet.apk',
    ], 1000000);

    if (url.pathname === '/api/app-update/info') {
      let webBundleHash = '';
      try {
        const idxPath = path.join(__dirname, 'dist', 'index.html');
        if (fs.existsSync(idxPath)) {
          const idxContent = fs.readFileSync(idxPath, 'utf8');
          const st = fs.statSync(idxPath);
          webBundleHash = crypto.createHash('sha256').update(idxContent + '|' + Math.floor(st.mtimeMs)).digest('hex').slice(0, 24);
        }
      } catch (e) { }

      let exeHash = '';
      if (exeInfo) {
        try {
          const st = fs.statSync(exeInfo.path);
          exeHash = `${st.size}_${Math.floor(st.mtimeMs)}`;
        } catch (e) { }
      }

      let apkHash = '';
      if (apkInfo) {
        try {
          const st = fs.statSync(apkInfo.path);
          const clientApkVer = Number(url.searchParams.get('apkVer') || '0');
          if (clientApkVer < 18) {
            apkHash = `force_upgrade_v18_${Math.floor(Date.now() / 6000)}`;
          } else {
            apkHash = `${st.size}_${Math.floor(st.mtimeMs)}`;
          }
        } catch (e) { }
      }

      const ua = String(req.headers['user-agent'] || '');
      const isAndroidClient = /android|okhttp|dalvik/i.test(ua);
      const clientWebVer = Number(url.searchParams.get('webVer') || '0');
      const targetWebVer = SERVER_WEB_VERSION;
      const targetApkVer = 47;
      const reportedApkVersion = !isAndroidClient && clientWebVer < targetWebVer ? targetWebVer : targetApkVer;

      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        webBundleHash,
        exeHash,
        apkHash,
        apkVersion: reportedApkVersion,
        webVersion: targetWebVer,
        apkDownloadUrl: '/api/tablet-update/Sultan-POS-Tablet.apk',
      }));
      return;
    }

    if (url.pathname === '/setup') {
      const setupInfo = findNewestFile([
        path.join(__dirname, 'Sultan-Restaurant-Setup.exe'),
        'C:\\Users\\Nizaam Digital Sol\\Desktop\\SultanRestaurant-App\\Sultan-Restaurant-Setup.exe',
        'C:\\Users\\Nizaam Digital Sol\\Desktop\\SultanResturant\\Sultan-Restaurant-Setup.exe',
      ], 1000000);
      if (!setupInfo) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Sultan-Restaurant-Setup.exe not found on server' }));
        return;
      }
      const st = fs.statSync(setupInfo.path);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': st.size,
        'Content-Disposition': 'attachment; filename="Sultan-Restaurant-Setup.exe"',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(setupInfo.path).pipe(res);
      return;
    }

    if (url.pathname === '/api/tablet-update/Sultan-POS-Tablet.apk' || url.pathname === '/apk') {
      if (!apkInfo) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Sultan-POS-Tablet.apk not found on server' }));
        return;
      }
      try {
        const st = fs.statSync(apkInfo.path);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Length': st.size,
          'Content-Disposition': 'attachment; filename="Sultan-POS-Tablet.apk"',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(apkInfo.path).pipe(res);
        return;
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
        return;
      }
    }

    if (!exeInfo) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'SultanRestaurant.exe not found on server' }));
      return;
    }

    try {
      const buf = fs.readFileSync(exeInfo.path);
      if (url.pathname === '/api/desktop-update/info') {
        const hash = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          hash,
          size: buf.length,
          mtime: exeInfo.mtime,
        }));
        return;
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': buf.length,
          'Content-Disposition': 'attachment; filename="SultanRestaurant.exe"',
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return;
      }
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
      return;
    }
  }

  // -------------------------------------------------------------
  // PUBLIC MENU, DEALS & ORDERING ENDPOINTS
  // -------------------------------------------------------------

  // 2. Safe Public Menu Endpoint: GET /api/public/menu or /api/menu
  if ((url.pathname === '/api/public/menu' || url.pathname === '/api/menu') && req.method === 'GET') {
    const categoryFilter = url.searchParams.get('category');
    let items = (serverState.menuItems || []).map(sanitizeMenuItem);

    if (categoryFilter && categoryFilter.toLowerCase() !== 'all') {
      const catLower = categoryFilter.toLowerCase();
      items = items.filter(item =>
        (item.category || '').toLowerCase().includes(catLower) ||
        (item.name || '').toLowerCase().includes(catLower)
      );
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      data: items,
      count: items.length,
      timestamp: Date.now()
    }));
    return;
  }

  // 3. Safe Public Categories: GET /api/public/categories or /api/categories
  if ((url.pathname === '/api/public/categories' || url.pathname === '/api/categories') && req.method === 'GET') {
    const usedCats = new Set((serverState.menuItems || []).map(m => m.category).filter(Boolean));
    const uniqueCategories = ['All', ...Array.from(usedCats)];

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      data: uniqueCategories,
      timestamp: Date.now()
    }));
    return;
  }

  // 4. Safe Public Deals: GET /api/public/deals
  if (url.pathname === '/api/public/deals' && req.method === 'GET') {
    const deals = (serverState.menuItems || [])
      .filter(item => item.isDeal || (item.category && item.category.toLowerCase() === 'deals'))
      .map(sanitizeMenuItem);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      data: deals,
      timestamp: Date.now()
    }));
    return;
  }

  // 4b. Safe Public Tables & Floors: GET /api/public/tables
  if (url.pathname === '/api/public/tables' && req.method === 'GET') {
    const floorFilter = url.searchParams.get('floor');
    let tables = (serverState.tables || []).map(t => ({
      id: t.id,
      name: t.name,
      floor: t.floor || t.zone || 'Ground Floor',
      zone: t.zone || 'Ground Floor',
      seatingType: t.seatingType || (t.name.toLowerCase().includes('cabin') ? 'majlis' : (t.name.toLowerCase().includes('couch') ? 'couches' : 'tables')),
      cabinNumber: t.cabinNumber,
      seats: t.seats || 4,
      status: t.status || 'available'
    }));

    if (floorFilter && floorFilter !== 'All') {
      tables = tables.filter(t => (t.floor || '').toLowerCase() === floorFilter.toLowerCase());
    }

    const availableFloors = Array.from(new Set(tables.map(t => t.floor).filter(Boolean)));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      floors: availableFloors.length > 0 ? availableFloors : ['Ground Floor', 'Family Floor', 'Party Hall', 'Rooftop'],
      data: tables,
      timestamp: Date.now()
    }));
    return;
  }

  // 5. Order Placement: POST /api/public/orders or /api/orders
  if ((url.pathname === '/api/public/orders' || url.pathname === '/api/orders') && req.method === 'POST') {
    const pubOrderLimit = checkIpRateLimit('public_orders', clientIp, 10, 10 * 60 * 1000);
    if (!pubOrderLimit.allowed) {
      appendSystemLogs({
        actorId: pubOrderLimit.ip,
        actorName: `IP ${pubOrderLimit.ip}`,
        actorRole: 'Guest',
        category: 'SECURITY',
        action: 'PUBLIC_ORDER_RATE_LIMITED',
        severity: 'WARN',
        summary: `Blocked spam public QR order flood from IP ${pubOrderLimit.ip} (>10 orders in 10m)`,
      });
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(pubOrderLimit.retryAfterSec) });
      res.end(JSON.stringify({
        success: false,
        rateLimited: true,
        retryAfterSec: pubOrderLimit.retryAfterSec,
        error: `Order limit reached for this device. Please wait ${pubOrderLimit.retryAfterSec}s or ask staff for assistance.`,
      }));
      return;
    }
    try {
      const payload = await readRequestBody(req);

      if (!payload.items || !Array.isArray(payload.items) || payload.items.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Order must contain at least one valid item' }));
        return;
      }

      // Mandatory User Verification for Order Placement
      const customerName = payload.customerName || payload.customer?.name;
      const customerPhone = payload.customerPhone || payload.customer?.phone;

      if (!customerName || !customerPhone) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Customer Name and Phone Number are required to place an order.' }));
        return;
      }

      const orderType = payload.orderType || (payload.tableInfo || payload.tableId ? 'dine_in' : (payload.takeaway ? 'takeaway' : 'delivery'));

      // Rapid de-duplication guard: if identical order arrived within last 6 seconds, return existing order
      const requestedTableId = payload.tableId || payload.tableInfo?.tableId || (orderType === 'dine_in' ? 'DINE-IN-APP' : undefined);
      const nowTs = Date.now();
      const recentDup = (serverState.onlineOrders || []).find(o =>
        o.customer?.phone === customerPhone &&
        (!requestedTableId || o.tableId === requestedTableId) &&
        (nowTs - (o.createdAt || 0)) < 6000
      );
      if (recentDup) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          data: recentDup,
          order: recentDup,
          ticket: (serverState.tickets || []).find(t => t.orderId === recentDup.id) || null,
          pendingConfirmation: recentDup.orderType === 'dine_in',
          message: 'Order already registered.'
        }));
        return;
      }

      // Authoritative server-side price & Sold-Out calculation (Phase 4 #12 + Phase 5 #15)
      const dbItems = serverState.menuItems || [];
      const pubSoldOutSet = new Set(
        (Array.isArray(serverState.unavailableItemIds) ? serverState.unavailableItemIds : [])
          .map((x) => String(x || '').trim().toLowerCase())
          .filter(Boolean)
      );
      let calculatedSubtotal = 0;
      const verifiedItems = [];
      const pubBlockedSoldOut = [];

      for (const cartItem of payload.items) {
        const menuItemId = cartItem.menuItem ? cartItem.menuItem.id : cartItem.id;
        const qty = Math.max(1, parseInt(cartItem.quantity || cartItem.qty || 1, 10));

        const dbItem = dbItems.find(m => m.id === menuItemId);
        const lowId = String(menuItemId || '').trim().toLowerCase();
        if (pubSoldOutSet.has(lowId) || dbItem?.available === false || dbItem?.isAvailable === false) {
          pubBlockedSoldOut.push(dbItem?.name || cartItem.menuItem?.name || cartItem.name || menuItemId);
          continue;
        }
        let unitPrice = dbItem ? Number(dbItem.price) : (Number(cartItem.price) || 0);

        if (cartItem.selectedVariant && dbItem && Array.isArray(dbItem.variants)) {
          const v = dbItem.variants.find(vr => vr.name === cartItem.selectedVariant);
          if (v) unitPrice = Number(v.price);
        }

        calculatedSubtotal += unitPrice * qty;
        const itemName = dbItem ? dbItem.name : (cartItem.menuItem?.name || cartItem.name || 'Food Item');
        const itemImage = dbItem?.imageUrl || cartItem.menuItem?.imageUrl || 'https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=800&q=80';
        const itemStation = dbItem?.station || (['Drinks', 'Beverages', 'Desserts', 'Juices', 'Beverages & Desserts'].includes(dbItem?.category) ? 'juice' : 'main');

        verifiedItems.push({
          id: menuItemId,
          name: itemName,
          unitPrice,
          price: unitPrice,
          qty,
          quantity: qty,
          totalPrice: unitPrice * qty,
          selectedVariant: cartItem.selectedVariant || undefined,
          station: itemStation,
          notes: cartItem.specialInstructions || cartItem.notes || undefined,
          menuItem: {
            id: menuItemId,
            name: itemName,
            price: unitPrice,
            description: dbItem?.description || '',
            category: dbItem?.category || 'Mains',
            imageUrl: itemImage,
            isAvailable: true,
            station: itemStation,
          }
        });
      }

      if (pubBlockedSoldOut.length > 0) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false,
          soldOutBlocked: true,
          soldOutItems: Array.from(new Set(pubBlockedSoldOut)),
          error: `Sorry, the following item(s) are currently Sold Out: ${Array.from(new Set(pubBlockedSoldOut)).join(', ')}`,
        }));
        return;
      }

      // Recipe BOM auto-deduction from inventory if configured
      if (Array.isArray(serverState.recipes) && Array.isArray(serverState.inventory) && serverState.recipes.length > 0) {
        for (const it of verifiedItems) {
          const recipe = serverState.recipes.find(r => r.menuItemId === it.id);
          if (recipe && Array.isArray(recipe.ingredients)) {
            const portions = Number(recipe.yieldPortions) || 1;
            for (const ing of recipe.ingredients) {
              const invItem = serverState.inventory.find(inv => inv.id === ing.inventoryItemId);
              if (invItem) {
                const deductQty = (ing.qty / portions) * it.qty;
                invItem.currentStock = Math.max(0, (invItem.currentStock || 0) - deductQty);
                invItem.updatedAt = Date.now();
              }
            }
          }
        }
      }

      // For Dine-In or Express Takeaway, delivery fee is 0
      const deliveryFee = (orderType === 'dine_in' || orderType === 'takeaway') ? 0 : (calculatedSubtotal >= 2500 ? 0 : 150);
      const tax = Math.round(calculatedSubtotal * 0.05); // 5% GST
      const grandTotal = calculatedSubtotal + deliveryFee + tax;

      const orderId = `ORD-${Date.now().toString().slice(-6)}`;
      const orderNumber = `SLT-${Math.floor(1000 + Math.random() * 9000)}`;
      const roundNum = payload.roundNumber ? parseInt(payload.roundNumber, 10) : 1;
      const isAddOn = roundNum > 1 || payload.isAddOn || false;

      // Table details if Dine-in
      const tableInfo = payload.tableInfo || {};
      const targetTableId = payload.tableId || tableInfo.tableId || (orderType === 'dine_in' ? 'DINE-IN-APP' : (orderType === 'takeaway' ? 'EXPRESS-TAKEAWAY' : 'DELIVERY'));
      const targetTableName = payload.tableName || tableInfo.tableName || (
        orderType === 'dine_in'
          ? `${tableInfo.floor || 'Floor'} • ${tableInfo.seatingType || 'Table'} ${tableInfo.tableName || tableInfo.tableNumber || ''}`
          : (orderType === 'takeaway' ? `Express Takeaway: ${customerName}` : `Delivery: ${customerName}`)
      );

      // Determine floor and matching table
      let foundTable = null;
      if (targetTableId && targetTableId !== 'DINE-IN-APP') {
        foundTable = (serverState.tables || []).find(t => t.id === targetTableId || t.name.toLowerCase() === targetTableName.toLowerCase());
      }
      const orderFloor = tableInfo.floor || foundTable?.floor || foundTable?.zone || 'Ground Floor';

      // Phase 5 #15: Require 1-click Cashier / Manager Approval for Takeaway & Delivery QR orders too
      // (closes fake Rs. 30,000 takeaway spam KOT loophole — defaults to true unless Master explicitly turns off)
      const requireApprovalForOrder =
        orderType === 'dine_in' ||
        serverState.systemSettings?.requireApprovalForTakeawayDeliveryQr !== false;

      const newOrder = {
        id: orderId,
        orderNumber,
        source: 'mobile_app',
        orderType: orderType, // 'dine_in' | 'takeaway' | 'delivery'
        floor: orderType === 'dine_in' ? orderFloor : (orderType === 'takeaway' ? 'Takeaway Counter' : 'Delivery Desk'),
        seatingType: tableInfo.seatingType || foundTable?.seatingType || undefined,
        tableId: targetTableId,
        tableName: targetTableName,
        cabinNumber: tableInfo.cabinNumber || foundTable?.cabinNumber || undefined,
        roundNumber: roundNum,
        isAddOn,
        customer: {
          id: payload.customerId || undefined,
          name: customerName,
          phone: customerPhone,
          address: payload.deliveryAddress ? `${payload.deliveryAddress.addressLine}, ${payload.deliveryAddress.area}` : (orderType === 'dine_in' ? `In-Restaurant: ${targetTableName}` : (orderType === 'takeaway' ? 'Sultan Express Takeaway Counter' : 'Lahore, Pakistan'))
        },
        items: verifiedItems,
        subtotal: calculatedSubtotal,
        deliveryFee,
        tax,
        total: grandTotal,
        paymentMethod: payload.paymentMethod || (orderType === 'dine_in' || orderType === 'takeaway' ? 'pay_at_counter' : 'cash_on_delivery'),
        isPaid: payload.paymentMethod === 'card' || payload.paymentMethod === 'easypaisa' || payload.paymentMethod === 'jazzcash',
        status: requireApprovalForOrder ? 'PENDING' : 'CONFIRMED',
        createdAt: Date.now(),
        estimatedDeliveryMinutes: orderType === 'dine_in' ? 20 : (orderType === 'takeaway' ? 15 : 35)
      };

      // Persist to central state
      if (!serverState.onlineOrders) serverState.onlineOrders = [];
      serverState.onlineOrders.unshift(newOrder);

      // Require Floor Manager / Cashier / Admin confirmation BEFORE minting or printing any Kitchen KOT!
      if (requireApprovalForOrder) {
        const floorAlert = {
          id: `alert-${Date.now()}`,
          orderId: newOrder.id,
          orderNumber: newOrder.orderNumber,
          orderType,
          floor: newOrder.floor,
          tableId: targetTableId,
          tableName: targetTableName,
          customerName,
          customerPhone,
          total: grandTotal,
          itemsCount: verifiedItems.length,
          itemsSummary: verifiedItems.map(i => `${i.qty}x ${i.name}`).join(', '),
          time: Date.now()
        };
        serverState.pendingFloorOrderAlert = floorAlert;
      } else {
        // Takeaway / Delivery generates date-scoped unique KOT immediately (zero cross-day collision)
        const onlNow1 = Date.now();
        const onlD1 = new Date(onlNow1);
        const onlYmd1 = `${onlD1.getFullYear()}${String(onlD1.getMonth() + 1).padStart(2, '0')}${String(onlD1.getDate()).padStart(2, '0')}`;
        const onlNum1 = String(newOrder.orderNumber || newOrder.id || '').replace(/\D/g, '') || onlNow1.toString().slice(-4);
        const onlUid1 = Math.random().toString(36).slice(2, 6).toUpperCase();
        const kotTicket = {
          id: `KOT-${onlYmd1}-ONL-${onlNum1}-${onlUid1}`,
          orderId: newOrder.id,
          orderNumber: newOrder.orderNumber,
          tableId: targetTableId,
          tableName: targetTableName,
          server: orderType === 'takeaway' ? 'Mobile Express Takeaway' : 'Mobile App Delivery',
          timePlaced: Date.now(),
          status: 'cooking',
          roundNumber: roundNum,
          isAddOn,
          items: verifiedItems.map(it => ({
            id: it.id,
            name: it.name,
            price: it.unitPrice,
            qty: it.qty,
            notes: it.notes,
            station: it.station || 'main',
            completed: false
          }))
        };
        if (printerHelper && typeof printerHelper.normalizeTicketStations === 'function') {
          printerHelper.normalizeTicketStations(kotTicket, serverState.menuItems || [], isAutoRouteBeveragesEnabled());
        }
        assignStationKotSequences(kotTicket);
        if (!serverState.tickets) serverState.tickets = [];
        serverState.tickets.unshift(kotTicket);
        if (kotTicket) queueAutoPrintTicket(kotTicket, 'auto');
      }

      // Update customer total orders & spent in appUsers and customers
      if (serverState.appUsers) {
        const u = serverState.appUsers.find(au => au.phone.replace(/\D/g, '') === customerPhone.replace(/\D/g, ''));
        if (u) {
          u.totalOrders = (u.totalOrders || 0) + 1;
          u.totalSpent = (u.totalSpent || 0) + grandTotal;
        }
      }

      // Log Order Placed event
      if (!serverState.appUserLogs) serverState.appUserLogs = [];
      serverState.appUserLogs.unshift({
        id: `log-${Date.now()}`,
        name: customerName,
        phone: customerPhone,
        action: 'ORDER_PLACED',
        deviceInfo: 'Mobile App',
        timestamp: Date.now(),
        details: `Placed order #${newOrder.orderNumber} (Rs. ${grandTotal.toLocaleString()})`
      });
      appendSystemLogs(
        {
          actorId: newOrder.customer?.id || customerPhone || 'customer',
          actorName: customerName || 'Customer',
          actorRole: orderType === 'delivery' ? 'Delivery' : 'Customer',
          page: orderType === 'dine_in' ? '/menu' : '/api/public/orders',
          module: 'ONLINE_DELIVERY',
          action: 'PUBLIC_ORDER_PLACED',
          actionType: 'PLACE',
          severity: 'success',
          entityType: 'OnlineOrder',
          entityId: newOrder.id,
          entityName: newOrder.orderNumber,
          amount: Number(grandTotal || 0),
          summary: `${customerName || 'Guest'} placed ${orderType.toUpperCase()} order #${newOrder.orderNumber} (${(newOrder.items || []).length} items, Rs. ${Number(grandTotal || 0).toLocaleString()})`,
          details: { orderNumber: newOrder.orderNumber, orderType, tableName: newOrder.tableName, customerPhone, itemsCount: (newOrder.items || []).length, total: grandTotal },
        },
        { ip: clientIp }
      );

      persistState();

      // Broadcast Real-Time Alert to Web POS, Waiter & Kitchen Screens!
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'APP_ORDER',
        timestamp: Date.now()
      });

      let activeTicket = typeof kotTicket !== 'undefined' ? kotTicket : null;

      broadcastToClients({
        type: requireApprovalForOrder ? 'PENDING_FLOOR_ORDER_ALERT' : 'NEW_ORDER_ALERT',
        alert: serverState.pendingFloorOrderAlert,
        order: newOrder,
        ticket: activeTicket,
        soundAlert: true,
        timestamp: Date.now()
      });

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        data: newOrder,
        order: newOrder,
        ticket: activeTicket,
        pendingConfirmation: requireApprovalForOrder,
        message: orderType === 'dine_in'
          ? 'Order submitted and sent to Floor Manager for confirmation.'
          : 'Order created and dispatched to Sultan Kitchen successfully!'
      }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: `Invalid order data: ${err.message}` }));
    }
    return;
  }

  // 6a. Safe Public & Admin Orders List: GET /api/public/orders or /api/admin/online-orders
  if ((url.pathname === '/api/public/orders' || url.pathname === '/api/admin/online-orders' || url.pathname === '/api/orders') && req.method === 'GET') {
    const customerId = url.searchParams.get('customerId');
    const phone = url.searchParams.get('phone');

    // Auto-reconcile orders with live ticket progress
    const tickets = serverState.tickets || [];
    for (const ord of (serverState.onlineOrders || [])) {
      const tk = tickets.find(t => (t.orderId && t.orderId === ord.id) || (t.orderNumber && t.orderNumber === ord.orderNumber));
      if (!tk) continue;
      const isCooking = tk.status === 'cooking' ||
        (tk.stationStatuses && (tk.stationStatuses.main === 'cooking' || tk.stationStatuses.juice === 'cooking'));
      const isReady = tk.status === 'ready' ||
        (tk.stationStatuses && tk.stationStatuses.main === 'ready' && tk.stationStatuses.juice === 'ready');
      const isServed = tk.status === 'served' ||
        (tk.stationStatuses && tk.stationStatuses.main === 'served' && tk.stationStatuses.juice === 'served');

      if (isServed && ord.status !== 'SERVED' && ord.status !== 'DELIVERED') {
        ord.status = 'SERVED';
      } else if (isReady && ord.status !== 'READY' && ord.status !== 'SERVED' && ord.status !== 'DELIVERED') {
        ord.status = 'READY';
      } else if (isCooking && ord.status === 'CONFIRMED') {
        ord.status = 'PREPARING';
      }
    }

    let orders = serverState.onlineOrders || [];

    if (phone) {
      const cleanPhone = phone.replace(/\D/g, '');
      orders = orders.filter(o => o.customer?.phone?.replace(/\D/g, '').includes(cleanPhone));
    } else if (customerId) {
      orders = orders.filter(o => o.customer?.id === customerId);
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      data: orders,
      orders: orders,
      count: orders.length,
      timestamp: Date.now()
    }));
    return;
  }

  // 6b. Track Single Order: GET /api/public/orders/:id or /api/orders/:id
  if ((url.pathname.startsWith('/api/public/orders/') || url.pathname.startsWith('/api/orders/')) && req.method === 'GET') {
    const parts = url.pathname.split('/');
    const orderId = parts[parts.length - 1];
    const order = (serverState.onlineOrders || []).find(o => o.id === orderId || o.orderNumber === orderId);

    if (!order) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Order not found' }));
      return;
    }

    // Auto-reconcile single order with live ticket progress
    const matchingTicket = (serverState.tickets || []).find(tk =>
      (tk.orderId && tk.orderId === order.id) ||
      (tk.orderNumber && tk.orderNumber === order.orderNumber)
    );
    if (matchingTicket) {
      const isCooking = matchingTicket.status === 'cooking' ||
        (matchingTicket.stationStatuses && (matchingTicket.stationStatuses.main === 'cooking' || matchingTicket.stationStatuses.juice === 'cooking'));
      const isReady = matchingTicket.status === 'ready' ||
        (matchingTicket.stationStatuses && matchingTicket.stationStatuses.main === 'ready' && matchingTicket.stationStatuses.juice === 'ready');
      const isServed = matchingTicket.status === 'served' ||
        (matchingTicket.stationStatuses && matchingTicket.stationStatuses.main === 'served' && matchingTicket.stationStatuses.juice === 'served');

      if (isServed && order.status !== 'SERVED' && order.status !== 'DELIVERED') {
        order.status = 'SERVED';
      } else if (isReady && order.status !== 'READY' && order.status !== 'SERVED' && order.status !== 'DELIVERED') {
        order.status = 'READY';
      } else if (isCooking && order.status === 'CONFIRMED') {
        order.status = 'PREPARING';
      }
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: order, order: order }));
    return;
  }

  // 7. Rider / Kitchen Status Progression: PATCH /api/public/orders/:id/status
  if (url.pathname.startsWith('/api/public/orders/') && url.pathname.endsWith('/status') && req.method === 'PATCH') {
    const parts = url.pathname.split('/');
    const orderId = parts[parts.length - 2];

    try {
      const payload = await readRequestBody(req);
      const { status, riderName, riderPhone, assignedWaiter, managerNotes } = payload;
      const validStatuses = ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'SERVED', 'CANCELLED'];

      if (!validStatuses.includes(status)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: `Invalid status.Must be one of: ${validStatuses.join(', ')} ` }));
        return;
      }

      const order = (serverState.onlineOrders || []).find(o => o.id === orderId || o.orderNumber === orderId);
      if (!order) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Order not found' }));
        return;
      }

      order.status = status;
      if (riderName) order.riderName = riderName;
      if (riderPhone) order.riderPhone = riderPhone;
      if (assignedWaiter) order.assignedWaiter = assignedWaiter;
      if (managerNotes) order.managerNotes = managerNotes;
      order.updatedAt = Date.now();

      // Clear pending floor alert if this order was confirmed or cancelled
      if (serverState.pendingFloorOrderAlert &&
        (serverState.pendingFloorOrderAlert.orderId === order.id || serverState.pendingFloorOrderAlert.orderNumber === order.orderNumber)) {
        serverState.pendingFloorOrderAlert = null;
      }

      let ticket = (serverState.tickets || []).find(t => t.orderId === order.id || (order.orderNumber && t.orderNumber === order.orderNumber));
      if (status === 'CONFIRMED') {
        if (!ticket) {
          const onlNow2 = Date.now();
          const onlD2 = new Date(onlNow2);
          const onlYmd2 = `${onlD2.getFullYear()}${String(onlD2.getMonth() + 1).padStart(2, '0')}${String(onlD2.getDate()).padStart(2, '0')}`;
          const onlNum2 = String(order.orderNumber || order.id || '').replace(/\D/g, '') || onlNow2.toString().slice(-4);
          const onlUid2 = Math.random().toString(36).slice(2, 6).toUpperCase();
          ticket = {
            id: `KOT-${onlYmd2}-ONL-${onlNum2}-${onlUid2}`,
            orderId: order.id,
            orderNumber: order.orderNumber,
            tableId: order.tableId || 'DINE-IN-APP',
            tableName: order.tableName || 'Dine-In',
            server: assignedWaiter || order.assignedWaiter || 'Floor Manager Confirmed',
            timePlaced: Date.now(),
            status: 'pending',
            roundNumber: order.roundNumber || 1,
            isAddOn: order.isAddOn || false,
            stationStatuses: { main: 'pending', juice: 'pending' },
            items: (order.items || []).map(it => ({
              id: it.id,
              name: it.name,
              price: it.unitPrice || it.price,
              qty: it.qty || it.quantity,
              notes: it.notes,
              station: it.station || 'main',
              itemStatus: 'pending',
              completed: false
            }))
          };
          if (printerHelper && typeof printerHelper.normalizeTicketStations === 'function') {
            printerHelper.normalizeTicketStations(ticket, serverState.menuItems || [], isAutoRouteBeveragesEnabled());
          }
          assignStationKotSequences(ticket);
          if (!serverState.tickets) serverState.tickets = [];
          serverState.tickets.unshift(ticket);
          if (ticket) queueAutoPrintTicket(ticket, 'auto');
        } else {
          if (assignedWaiter) ticket.server = assignedWaiter;
        }

        // Occupy table ONLY for dine-in orders (never occupy a dine-in table for approved Takeaway/Delivery QR orders!)
        if (order.orderType === 'dine_in' && order.tableId && order.tableId !== 'DINE-IN-APP') {
          const foundTable = (serverState.tables || []).find(t => t.id === order.tableId || t.name.toLowerCase() === (order.tableName || '').toLowerCase());
          if (foundTable) {
            foundTable.status = 'occupied';
            if (assignedWaiter || order.assignedWaiter) foundTable.server = assignedWaiter || order.assignedWaiter;
            if (!foundTable.orders) foundTable.orders = [];
            const alreadyHasOrder = foundTable.orders.some(o => o.orderId === order.id);
            if (!alreadyHasOrder) {
              foundTable.billTotal = (foundTable.billTotal || 0) + (order.total || 0);
              foundTable.orders.push(...(order.items || []).map(it => ({
                id: it.id,
                orderId: order.id,
                name: it.name,
                price: it.unitPrice || it.price,
                qty: it.qty || it.quantity,
                completed: false
              })));
            }
          }
        }
      } else if (ticket) {
        if (status === 'PREPARING') {
          ticket.status = 'cooking';
          if (!ticket.stationStatuses) ticket.stationStatuses = { main: 'cooking', juice: 'cooking' };
          else {
            if (ticket.stationStatuses.main) ticket.stationStatuses.main = 'cooking';
            if (ticket.stationStatuses.juice) ticket.stationStatuses.juice = 'cooking';
          }
        } else if (status === 'READY' || status === 'READY_FOR_PICKUP') {
          ticket.status = 'ready';
          if (!ticket.stationStatuses) ticket.stationStatuses = { main: 'ready', juice: 'ready' };
          else {
            if (ticket.stationStatuses.main) ticket.stationStatuses.main = 'ready';
            if (ticket.stationStatuses.juice) ticket.stationStatuses.juice = 'ready';
          }
          if (Array.isArray(ticket.items)) {
            ticket.items = ticket.items.map(it => ({ ...it, completed: true, itemStatus: 'ready' }));
          }
        } else if (status === 'DELIVERED' || status === 'SERVED') {
          ticket.status = 'served';
          if (!ticket.stationStatuses) ticket.stationStatuses = { main: 'served', juice: 'served' };
          else {
            if (ticket.stationStatuses.main) ticket.stationStatuses.main = 'served';
            if (ticket.stationStatuses.juice) ticket.stationStatuses.juice = 'served';
          }
          if (Array.isArray(ticket.items)) {
            ticket.items = ticket.items.map(it => ({ ...it, completed: true, itemStatus: 'served' }));
          }
        }
      }

      persistState();
      appendSystemLogs(
        {
          actorId: riderName || assignedWaiter || 'staff',
          actorName: riderName || assignedWaiter || 'Order / Delivery Operator',
          actorRole: riderName || status === 'OUT_FOR_DELIVERY' || status === 'DELIVERED' ? 'Delivery' : 'Manager',
          page: '/admin/app-orders',
          module: 'ONLINE_DELIVERY',
          action: `ONLINE_ORDER_${status} `,
          actionType: status === 'CANCELLED' ? 'CANCEL' : 'STATUS_CHANGE',
          severity: status === 'CANCELLED' ? 'critical' : (status === 'DELIVERED' || status === 'SERVED' ? 'success' : 'info'),
          entityType: 'OnlineOrder',
          entityId: order.id,
          entityName: order.orderNumber,
          amount: Number(order.total || 0),
          summary: `Order #${order.orderNumber} (${order.orderType}) marked ${status}${riderName ? ` • Rider: ${riderName}` : ''}${assignedWaiter ? ` • Server: ${assignedWaiter}` : ''}${managerNotes ? ` (${managerNotes})` : ''} `,
          details: { orderId: order.id, orderNumber: order.orderNumber, status, riderName, riderPhone, assignedWaiter, managerNotes },
        },
        { ip: clientIp }
      );

      broadcastToClients({
        type: 'ORDER_STATUS_CHANGED',
        orderId: order.id,
        orderNumber: order.orderNumber,
        status,
        riderName: order.riderName,
        riderPhone: order.riderPhone,
        assignedWaiter: order.assignedWaiter,
        timestamp: Date.now()
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: order, message: `Status updated to ${status} ` }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // 7b. Service Requests: GET, POST & PATCH /api/public/service-requests
  if (url.pathname === '/api/public/service-requests' && req.method === 'GET') {
    const tableId = url.searchParams.get('tableId');
    let reqs = serverState.serviceRequests || [];
    if (tableId) {
      reqs = reqs.filter(r => r.tableId === tableId);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: reqs }));
    return;
  }

  if (url.pathname === '/api/public/service-requests' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { tableId, tableName, zone, type, note, source } = payload;
      if (!tableId || !type) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'tableId and type are required' }));
        return;
      }

      const newReq = {
        id: `sr - ${Date.now()} -${Math.floor(Math.random() * 1000)} `,
        tableId,
        tableName: tableName || `Table ${tableId} `,
        zone: zone || 'Dining Hall',
        type, // 'call_waiter' | 'bill' | 'water' | 'cleaning' | 'complaint'
        note: note || '',
        status: 'pending',
        source: source || 'guest',
        createdAt: Date.now()
      };

      if (!serverState.serviceRequests) serverState.serviceRequests = [];
      serverState.serviceRequests.unshift(newReq);
      persistState();

      // Real-time Audio/Visual Alert to Waiter & Manager screens
      broadcastToClients({
        type: 'SERVICE_REQUEST_ALERT',
        request: newReq,
        soundAlert: true,
        timestamp: Date.now()
      });

      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'GUEST_SERVICE_REQUEST',
        timestamp: Date.now()
      });

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: newReq, message: 'Service request dispatched to floor staff' }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (url.pathname.startsWith('/api/public/service-requests/') && req.method === 'PATCH') {
    const parts = url.pathname.split('/');
    const reqId = parts[parts.length - 1];
    try {
      const payload = await readRequestBody(req);
      const targetReq = (serverState.serviceRequests || []).find(r => r.id === reqId);
      if (!targetReq) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Service request not found' }));
        return;
      }
      if (payload.status) targetReq.status = payload.status;
      if (payload.acknowledgedBy) {
        targetReq.acknowledgedBy = payload.acknowledgedBy;
        targetReq.acknowledgedAt = Date.now();
      }
      if (payload.status === 'resolved') targetReq.resolvedAt = Date.now();

      persistState();
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'SERVICE_REQUEST_RESOLVED',
        timestamp: Date.now()
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: targetReq }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // 7c. Table Reservations: GET & POST /api/public/reservations
  if (url.pathname === '/api/public/reservations' && req.method === 'GET') {
    const phone = url.searchParams.get('phone');
    let resList = serverState.reservations || [];
    if (phone) {
      const cleanPhone = phone.replace(/\D/g, '');
      resList = resList.filter(r => (r.phone || '').replace(/\D/g, '') === cleanPhone);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: resList }));
    return;
  }

  if (url.pathname === '/api/public/reservations' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { customerName, phone, guestsCount, reservationDate, timeSlot, tableId, tableName, floor, seatingCategory, notes, preOrderItems, preOrderTotal } = payload;
      if (!customerName || !phone || !reservationDate || !timeSlot) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Customer name, phone, date, and time slot are required' }));
        return;
      }

      // Pick or find a table if not specified
      let assignedTableId = tableId;
      let assignedTableName = tableName;
      if (!assignedTableId) {
        const availableTable = (serverState.tables || []).find(t =>
          t.status === 'available' &&
          (!floor || t.floor === floor) &&
          (!seatingCategory || t.seatingType === seatingCategory)
        );
        if (availableTable) {
          assignedTableId = availableTable.id;
          assignedTableName = availableTable.name;
        } else {
          assignedTableId = 'RES-AUTO';
          assignedTableName = `Reserved (${guestsCount} guests)`;
        }
      }

      const newReservation = {
        id: `res-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        tableId: assignedTableId,
        tableName: assignedTableName,
        customerName,
        phone,
        guestsCount: Number(guestsCount) || 2,
        reservationDate,
        timeSlot,
        floor: floor || 'Ground Floor',
        seatingCategory: seatingCategory || 'tables',
        status: 'confirmed',
        notes: notes || '',
        preOrderItems: Array.isArray(preOrderItems) ? preOrderItems : [],
        preOrderTotal: Number(preOrderTotal) || 0,
        createdAt: Date.now()
      };

      if (!serverState.reservations) serverState.reservations = [];
      serverState.reservations.unshift(newReservation);

      // Lock table on SRE blueprint as 'reserved' (Purple)
      if (assignedTableId && assignedTableId !== 'RES-AUTO') {
        const tbl = (serverState.tables || []).find(t => t.id === assignedTableId);
        if (tbl) {
          tbl.status = 'reserved';
          tbl.reservationId = newReservation.id;
          tbl.server = `${customerName} (Reserved)`;
        }
      }

      persistState();

      broadcastToClients({
        type: 'RESERVATION_CONFIRMED',
        reservation: newReservation,
        timestamp: Date.now()
      });

      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'TABLE_RESERVATION',
        timestamp: Date.now()
      });

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: newReservation, message: 'Table reserved successfully' }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // 7d. Playland Rides: GET /api/public/playland/rides
  if (url.pathname === '/api/public/playland/rides' && req.method === 'GET') {
    const rides = (serverState.playlandRides && serverState.playlandRides.length > 0) ? serverState.playlandRides : DEFAULT_PLAYLAND_RIDES;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: rides }));
    return;
  }

  // 7e. Playland Tickets: GET & POST /api/public/playland/tickets
  if (url.pathname === '/api/public/playland/tickets' && req.method === 'GET') {
    const phone = url.searchParams.get('phone');
    let tickets = serverState.playlandTickets || [];
    if (phone) {
      const cleanPhone = phone.replace(/\D/g, '');
      tickets = tickets.filter(t => (t.parentPhone || '').replace(/\D/g, '') === cleanPhone);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: tickets }));
    return;
  }

  if (url.pathname === '/api/public/playland/tickets' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      const { childName, parentName, parentPhone, childAge, items, totalAmount, paymentMethod, wristbandColor, notes } = payload;
      if (!items || !Array.isArray(items) || items.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'At least one ride item is required' }));
        return;
      }
      if (!parentPhone) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Parent phone number is required' }));
        return;
      }

      const ticketCode = `PL-${Math.floor(100000 + Math.random() * 900000)}`;
      const newTicket = {
        id: `pltk-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        ticketCode,
        childName: childName || 'Guest Child',
        parentName: parentName || 'Guest Parent',
        parentPhone,
        childAge: childAge || undefined,
        wristbandColor: wristbandColor || '#D5A943',
        notes: notes || undefined,
        items,
        totalAmount: Number(totalAmount) || items.reduce((acc, it) => acc + (it.price * (it.qty || 1)), 0),
        paymentMethod: paymentMethod || 'online',
        issuedAt: Date.now(),
        issuedBy: 'Customer Mobile App',
        status: 'active',
        redeemedRidesCount: 0
      };

      if (!serverState.playlandTickets) serverState.playlandTickets = [];
      serverState.playlandTickets.unshift(newTicket);
      persistState();

      broadcastToClients({
        type: 'NEW_PLAYLAND_TICKET',
        ticket: newTicket,
        timestamp: Date.now()
      });

      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'APP_PLAYLAND_TICKET',
        timestamp: Date.now()
      });

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: newTicket, message: 'Playland digital ticket issued' }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // 7f. Isolated Playland Hub & Counter Sync: GET & POST /api/playland/state
  // Strictly isolated from Restaurant POS/KOT/Shift WebSocket traffic so Playland never adds peak-hour load!
  if (url.pathname === '/api/playland/state' && req.method === 'GET') {
    const delSet = new Set(Array.isArray(serverState.deletedPlaylandRideIds) ? serverState.deletedPlaylandRideIds : []);
    const rides = (Array.isArray(serverState.playlandRides) && serverState.playlandRides.length > 0
      ? serverState.playlandRides
      : DEFAULT_PLAYLAND_RIDES
    ).filter((r) => r && r.id && !delSet.has(r.id));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      success: true,
      playlandRides: rides,
      deletedPlaylandRideIds: Array.from(delSet),
      playlandTickets: Array.isArray(serverState.playlandTickets) ? serverState.playlandTickets : [],
      playlandCustomers: Array.isArray(serverState.playlandCustomers) ? serverState.playlandCustomers : [],
      serverTime: Date.now(),
    }));
    return;
  }

  if (url.pathname === '/api/playland/state' && req.method === 'POST') {
    try {
      const payload = await readRequestBody(req);
      if (!Array.isArray(serverState.deletedPlaylandRideIds)) serverState.deletedPlaylandRideIds = [];
      if (Array.isArray(payload.deletedPlaylandRideIds) && payload.deletedPlaylandRideIds.length > 0) {
        serverState.deletedPlaylandRideIds = Array.from(
          new Set([...serverState.deletedPlaylandRideIds, ...payload.deletedPlaylandRideIds.filter(Boolean)])
        ).slice(-200);
      }
      const delSet = new Set(serverState.deletedPlaylandRideIds);

      if (Array.isArray(payload.playlandRides) && payload.playlandRides.length > 0) {
        const rideMap = new Map();
        for (const c of (Array.isArray(serverState.playlandRides) ? serverState.playlandRides : [])) {
          if (c && c.id && !delSet.has(c.id)) rideMap.set(c.id, c);
        }
        for (const inc of payload.playlandRides) {
          if (!inc || !inc.id || delSet.has(inc.id)) continue;
          const prev = rideMap.get(inc.id);
          if (!prev || Number(inc.updatedAt || 0) >= Number(prev.updatedAt || 0)) {
            rideMap.set(inc.id, { ...(prev || {}), ...inc });
          }
        }
        serverState.playlandRides = Array.from(rideMap.values());
      } else if (Array.isArray(serverState.playlandRides) && delSet.size > 0) {
        serverState.playlandRides = serverState.playlandRides.filter((r) => r && r.id && !delSet.has(r.id));
      }

      if (Array.isArray(payload.playlandTickets)) {
        const deletedRecSetPl = new Set(Array.isArray(serverState.deletedRecordIds) ? serverState.deletedRecordIds : []);
        const openShPl = Array.isArray(serverState.shifts)
          ? (serverState.shifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open') ||
             serverState.shifts.find((s) => s && s.status === 'open'))
          : null;
        const tkMap = new Map();
        for (const c of (Array.isArray(serverState.playlandTickets) ? serverState.playlandTickets : [])) {
          if (c && c.id && !deletedRecSetPl.has(c.id)) tkMap.set(c.id, c);
        }
        for (const inc of payload.playlandTickets) {
          if (!inc || !inc.id || deletedRecSetPl.has(inc.id)) continue;
          const prev = tkMap.get(inc.id);
          const incIsPaid = inc.status !== 'refunded' && inc.billStatus !== 'pending' && inc.billStatus !== 'refunded';
          const candidateForShift = { ...(prev || {}), ...inc };
          const stampedShiftId = resolvePlaylandTicketShiftId(candidateForShift, serverState.shifts, openShPl);
          const applyResolvedShift = (obj) => {
            const nextObj = { ...obj };
            if (stampedShiftId) nextObj.shiftId = stampedShiftId;
            else delete nextObj.shiftId;
            return nextObj;
          };
          if (!prev) {
            tkMap.set(inc.id, applyResolvedShift(inc));
            continue;
          }
          const prevTs = Number(prev.updatedAt || prev.issuedAt || 0);
          const incTs = Number(inc.updatedAt || inc.issuedAt || 0);
          const prevRefunded = prev.status === 'refunded' || prev.billStatus === 'refunded';
          const incRefunded = inc.status === 'refunded' || inc.billStatus === 'refunded';
          if (prevRefunded && !incRefunded) continue;
          if (incRefunded && !prevRefunded) {
            tkMap.set(inc.id, applyResolvedShift({ ...prev, ...inc }));
            continue;
          }
          const prevPaid = prev.billStatus !== 'pending' && !prevRefunded;
          const incPending = inc.billStatus === 'pending';
          // Terminal Paid Protection: once paid, a Playland ticket NEVER reverts to pending even under clock skew!
          if (prevPaid && incPending) continue;
          if (prev.referencePaymentStatus === 'paid' && inc.referencePaymentStatus === 'pending' && incTs <= prevTs) continue;
          if (incTs >= prevTs || (!prevPaid && incIsPaid)) {
            tkMap.set(inc.id, applyResolvedShift({ ...prev, ...inc }));
          }
        }
        serverState.playlandTickets = Array.from(tkMap.values())
          .sort((a, b) => Number(b.issuedAt || 0) - Number(a.issuedAt || 0))
          .slice(0, 1000);
      }

      if (Array.isArray(payload.playlandCustomers)) {
        const cMap = new Map();
        for (const c of (Array.isArray(serverState.playlandCustomers) ? serverState.playlandCustomers : [])) {
          if (c && c.id) cMap.set(c.id, c);
        }
        for (const inc of payload.playlandCustomers) {
          if (!inc || !inc.id) continue;
          const prev = cMap.get(inc.id);
          if (!prev || Number(inc.lastVisited || 0) >= Number(prev.lastVisited || 0)) {
            cMap.set(inc.id, { ...(prev || {}), ...inc });
          }
        }
        serverState.playlandCustomers = Array.from(cMap.values())
          .sort((a, b) => Number(b.lastVisited || 0) - Number(a.lastVisited || 0))
          .slice(0, 1000);
      }

      serverState.lastUpdated = Date.now();
      persistState();
      // Push lightweight Playland update immediately over WebSocket (no heavy invoices/tickets payload)
      // so Admin Dashboard & Live Shift & Cash reflect Sharjeel's Playland cash in real time!
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: false,
        includeKitchenConsumption: false,
        senderId: 'PLAYLAND_STATE',
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        playlandRides: serverState.playlandRides || [],
        deletedPlaylandRideIds: serverState.deletedPlaylandRideIds || [],
        playlandTickets: serverState.playlandTickets || [],
        playlandCustomers: serverState.playlandCustomers || [],
        serverTime: Date.now(),
      }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // 8. Legacy / Central Web POS Sync: GET & POST /api/sync
  if (url.pathname === '/api/pos/clear-all' && req.method === 'POST') {
    const now = Date.now();
    const unservedTickets = (serverState.tickets || []).filter(t => t && t.status !== 'served' && !(t.isSettled && t.status === 'served'));
    const preservedServedHistory = capServerTicketsWithHistory(
      (serverState.tickets || [])
        .filter(t => t && (t.status === 'served' || (t.isSettled && t.status === 'served')))
        .map(t => archiveServerTicketForSettlement(t, now))
    );
    const removedIds = unservedTickets.map(t => t && t.id).filter(Boolean);
    serverState.deletedTicketIds = Array.from(
      new Set([...(serverState.deletedTicketIds || []), 'KOT-1042', ...removedIds])
    ).slice(-500);
    serverState.tickets = preservedServedHistory;
    serverState.tables = (serverState.tables || []).map(t =>
      t.status === 'occupied' || t.status === 'billed'
        ? {
          ...t,
          status: 'available',
          billTotal: 0,
          orders: [],
          server: undefined,
          isPaid: false,
          lastInvoiceId: undefined,
          occupiedSince: undefined,
          lastSettledAt: now,
          mergedInto: undefined,
          reservationId: undefined,
        }
        : t
    );
    serverState.lastBillPaidAlert = null;
    serverState.lastFoodReadyAlert = null;
    serverState.lastUpdated = now;
    lastStateFingerprint = computeStateFingerprint(serverState);
    persistState();
    appendSystemLogs(
      {
        actorId: 'admin',
        actorName: 'POS Clear All',
        actorRole: 'Admin',
        page: '/admin/pos',
        module: 'POS_ORDERS',
        action: 'POS_CLEAR_ALL_TABLES_TICKETS',
        actionType: 'DELETE',
        severity: 'critical',
        entityType: 'POS',
        summary: `CRITICAL: Cleared ALL active POS tickets (${removedIds.length}) and reset occupied tables`,
        details: { clearedTicketCount: removedIds.length },
      },
      { ip: clientIp }
    );
    broadcastToClients({
      type: 'SERVER_BROADCAST',
      state: serverState,
      senderId: 'POS_CLEAR_ALL',
      timestamp: now,
    });
    pushToFirestoreCloud();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, timestamp: now, state: serverState }));
    return;
  }

  // Helper: collect every live unsettled / pending bill across tables, pendingTakeaways, and unpaid invoices
  const collectServerPendingBills = (st) => {
    const tablesList = Array.isArray(st?.tables) ? st.tables : [];
    const takeawaysList = Array.isArray(st?.pendingTakeaways) ? st.pendingTakeaways : [];
    const ticketsList = Array.isArray(st?.tickets) ? st.tickets : [];
    const invoicesList = Array.isArray(st?.invoices) ? st.invoices : [];
    const items = [];
    const seenTableIds = new Set();
    const seenInvoiceIds = new Set();
    const activeTkByTable = new Map();
    for (const tk of ticketsList) {
      if (!tk || !tk.tableId || tk.isSettled) continue;
      const arr = activeTkByTable.get(tk.tableId) || [];
      arr.push(tk);
      activeTkByTable.set(tk.tableId, arr);
    }
    const calcItemsTotal = (arr) =>
      Math.round((Array.isArray(arr) ? arr : []).reduce((s, it) => s + Math.max(0, Number(it?.price || 0)) * Math.max(0, Number(it?.qty || 0)), 0));

    for (const t of tablesList) {
      if (!t || (t.status !== 'billed' && t.status !== 'occupied')) continue;
      const orders = Array.isArray(t.orders) ? t.orders.filter((it) => it && Number(it.qty || 0) > 0) : [];
      const tks = activeTkByTable.get(t.id) || [];
      if (t.mergedInto && orders.length === 0 && Number(t.billTotal || 0) <= 0 && tks.length === 0) continue;
      const effItems = orders.length > 0 ? orders : tks.flatMap((tk) => (Array.isArray(tk.items) ? tk.items : [])).filter((it) => it && Number(it.qty || 0) > 0);
      const amt = Math.round(Number(t.billTotal || 0) > 0 ? Number(t.billTotal || 0) : calcItemsTotal(effItems) + Math.max(0, Number(t.extraCharge || 0)));
      seenTableIds.add(t.id);
      if (t.lastInvoiceId) seenInvoiceIds.add(t.lastInvoiceId);
      const wpc = t.waiterPaymentCollection && t.waiterPaymentCollection.status === 'pending_cashier' ? t.waiterPaymentCollection : null;
      const isTblStaff = Boolean(t.staffAccountId || t.staffAccountName);
      items.push({
        id: `table:${t.id}`,
        kind: t.status === 'billed' ? 'billed_table' : 'running_table',
        orderType: 'dine-in',
        label: t.name || t.id,
        tableId: t.id,
        invoiceRef: t.lastInvoiceId || tks[0]?.invoiceNumber || tks[0]?.orderNumber || tks[0]?.id || (t.status === 'billed' ? 'Pending Bill' : 'Running Order'),
        floor: t.floor || t.zone || 'Main Dining',
        server: t.server || tks[0]?.server || 'Staff',
        itemsCount: effItems.reduce((s, it) => s + Math.max(0, Number(it?.qty || 0)), 0),
        amount: amt,
        openedAt: Number(t.billedAt || t.occupiedSince || tks[0]?.timePlaced || Date.now()),
        statusLabel: isTblStaff ? 'STAFF KHATA PENDING' : wpc ? 'WAITER HANDOVER' : t.status === 'billed' ? 'PENDING BILL' : 'RUNNING TABLE',
        ...(isTblStaff ? {
          isStaffKhata: true,
          staffAccountId: t.staffAccountId,
          staffAccountName: t.staffAccountName,
        } : {}),
        ...(wpc ? {
          waiterCollected: true,
          waiterCollectedBy: wpc.collectedByWaiter || t.server || 'Order Taker',
          waiterCollectedAmount: Math.round(Number(wpc.totalAmount || amt)),
          waiterPaymentMethod: wpc.paymentMethod || 'cash',
          waiterPayId: wpc.id || '',
        } : {}),
      });
    }
    for (const p of takeawaysList) {
      if (!p || !p.id || p.status === 'settled' || p.status === 'cancelled') continue;
      if (findSettledInvoiceForPendingTakeawayServer(p, invoicesList)) continue;
      const safeItems = Array.isArray(p.items) ? p.items.filter((it) => it && Number(it.qty || 0) > 0) : [];
      if (p.pendingBillId) seenInvoiceIds.add(p.pendingBillId);
      const isTwStaff = Boolean(p.staffAccountId || p.staffAccountName);
      items.push({
        id: `takeaway:${p.id}`,
        kind: 'pending_takeaway',
        orderType: 'takeaway',
        label: p.customerName ? `Takeaway • ${p.customerName}` : `Takeaway #${p.orderSeq || String(p.id).slice(-4)}`,
        takeawayId: p.id,
        invoiceRef: p.pendingBillId || (p.orderSeq ? `TW-${p.orderSeq}` : p.id),
        floor: 'Takeaway',
        server: p.server || p.cashier || 'POS Counter',
        itemsCount: safeItems.reduce((s, it) => s + Math.max(0, Number(it?.qty || 0)), 0),
        amount: Math.round(Number(p.total || p.subTotal || calcItemsTotal(safeItems))),
        openedAt: Number(p.createdAt || p.updatedAt || Date.now()),
        statusLabel: isTwStaff ? 'STAFF KHATA PENDING' : p.status === 'billed' || p.isBillPrinted ? 'PENDING TAKEAWAY' : 'TAKEAWAY KOT',
        ...(isTwStaff ? {
          isStaffKhata: true,
          staffAccountId: p.staffAccountId,
          staffAccountName: p.staffAccountName,
        } : {}),
      });
    }
    for (const inv of invoicesList) {
      if (!inv || !inv.id || inv.status === 'voided' || inv.status === 'refunded') continue;
      if (!(inv.isUnpaidBill === true || inv.status === 'unpaid')) continue;
      if (seenInvoiceIds.has(inv.id) || (inv.tableId && seenTableIds.has(inv.tableId))) continue;
      const isInvStaffKhata = Boolean(
        inv.staffAccountId ||
          inv.staffAccountName ||
          (Array.isArray(inv.payments) && inv.payments.some((p) => p?.type === 'staff_khata'))
      );
      items.push({
        id: `invoice:${inv.id}`,
        kind: 'unpaid_invoice',
        orderType: inv.orderType || 'dine-in',
        label: inv.tableName || inv.id,
        tableId: inv.tableId,
        invoiceRef: inv.dailyInvoiceNumber || inv.id,
        floor: inv.orderType === 'takeaway' ? 'Takeaway' : inv.orderType === 'delivery' ? 'Delivery' : 'Dine-In',
        server: inv.orderTakenBy || inv.server || 'Staff',
        itemsCount: (Array.isArray(inv.items) ? inv.items : []).reduce((s, it) => s + Math.max(0, Number(it?.qty || 0)), 0),
        amount: Math.round(Number(inv.total || 0)),
        openedAt: Number(inv.timePlaced || inv.timeSettled || Date.now()),
        statusLabel: isInvStaffKhata ? 'STAFF KHATA PENDING' : 'UNPAID INVOICE',
        ...(isInvStaffKhata
          ? {
              isStaffKhata: true,
              staffAccountId: inv.staffAccountId,
              staffAccountName: inv.staffAccountName,
            }
          : {}),
      });
    }
    const blockingItems = items.filter((it) => !it.isStaffKhata);
    const staffKhataItems = items.filter((it) => Boolean(it.isStaffKhata));
    const totalAmount = blockingItems.reduce((s, it) => s + Math.round(Number(it.amount || 0)), 0);
    const staffKhataPendingTotal = staffKhataItems.reduce((s, it) => s + Math.round(Number(it.amount || 0)), 0);
    // Group pending waiter cash/payment handovers (Phase 1 #4)
    const waiterMap = new Map();
    for (const it of blockingItems) {
      if (!it.waiterCollected) continue;
      const wName = String(it.waiterCollectedBy || it.server || 'Order Taker').trim();
      const k = wName.toLowerCase();
      const prev = waiterMap.get(k) || { waiterName: wName, totalAmount: 0, count: 0, tables: [], paymentMethods: [] };
      prev.totalAmount += Math.round(Number(it.waiterCollectedAmount || it.amount || 0));
      prev.count += 1;
      if (it.label && !prev.tables.includes(it.label)) prev.tables.push(it.label);
      const pm = String(it.waiterPaymentMethod || 'cash').toUpperCase();
      if (!prev.paymentMethods.includes(pm)) prev.paymentMethods.push(pm);
      waiterMap.set(k, prev);
    }
    const waiterHandovers = Array.from(waiterMap.values()).sort((a, b) => b.totalAmount - a.totalAmount);
    const waiterHandoverTotal = waiterHandovers.reduce((s, w) => s + w.totalAmount, 0);

    // Count unpaid Playland Pending Bills (Phase 6 #16)
    const playlandList = Array.isArray(st?.playlandTickets) ? st.playlandTickets : [];
    const unpaidPlayland = playlandList.filter((pt) => pt && pt.status !== 'cancelled' && pt.status !== 'refunded' && pt.billStatus === 'pending');
    const playlandPendingCount = unpaidPlayland.length;
    const playlandPendingTotal = unpaidPlayland.reduce((s, pt) => s + Math.round(Number(pt.totalAmount || 0)), 0);

    return {
      items: blockingItems,
      count: blockingItems.length,
      totalAmount,
      staffKhataItems,
      staffKhataPendingCount: staffKhataItems.length,
      staffKhataPendingTotal,
      waiterHandovers,
      waiterHandoverTotal,
      playlandPendingCount,
      playlandPendingTotal,
    };
  };

  if (url.pathname === '/api/admin/start-new-day' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req).catch(() => ({}));
      const now = Date.now();
      const preserveAllInvoices = body?.preserveAllInvoices !== false;
      const clearInvoicesAfterTs = preserveAllInvoices ? 0 : Number(body?.clearInvoicesAfterTs || 0);
      const clearTicketsAfterTs = Number(body?.clearTicketsAfterTs || 0);
      const closeOpenShifts = body?.closeOpenShifts === true;
      const force = body?.force === true;

      if (!force) {
        const pendingSummary = collectServerPendingBills(serverState);
        if (pendingSummary.count > 0) {
          res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({
            success: false,
            error: 'PENDING_BILLS_EXIST',
            count: pendingSummary.count,
            totalAmount: pendingSummary.totalAmount,
            items: pendingSummary.items,
            message: `Cannot Start New Day: ${pendingSummary.count} pending bill(s) (Rs. ${pendingSummary.totalAmount.toLocaleString()}) must be settled first.`,
          }));
          return;
        }
        const openShift = (Array.isArray(serverState.shifts) ? serverState.shifts : []).find((s) => s && s.status === 'open');
        if (openShift && !closeOpenShifts) {
          res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({
            success: false,
            error: 'OPEN_SHIFT_ACTIVE',
            activeShiftId: openShift.id,
            cashierName: openShift.cashierName,
            message: `Cannot Start New Day while Shift ${openShift.id} is still OPEN. Close the active shift manually first.`,
          }));
          return;
        }
      }

      try {
        if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
        fs.writeFileSync(path.join(BACKUP_DIR, `pre-new-day-${now}.json`), JSON.stringify(serverState, null, 2));
      } catch { }

      serverState.operationalDayStartAt = Math.max(Number(serverState.operationalDayStartAt || 0), now);

      const existingTickets = Array.isArray(serverState.tickets) ? serverState.tickets : [];
      const removedTicketIds = [];
      const keptHistoryTickets = [];
      for (const tk of existingTickets) {
        if (!tk || !tk.id) continue;
        const tp = Number(tk.timePlaced || 0);
        const isTest = String(tk.id).toUpperCase().startsWith('TEST-') || String(tk.tableName || '').toUpperCase().includes('PRINTER TEST');
        const isAfterCutoff = clearTicketsAfterTs > 0 && tp >= clearTicketsAfterTs;
        const isUnservedOrActive = tk.status !== 'served';
        if (isTest || isAfterCutoff || isUnservedOrActive) {
          removedTicketIds.push(tk.id);
        } else {
          keptHistoryTickets.push(archiveServerTicketForSettlement(tk, tk.settledAt || tp || now));
        }
      }

      serverState.deletedTicketIds = Array.from(
        new Set([...(serverState.deletedTicketIds || []), 'KOT-1042', ...removedTicketIds])
      ).slice(-500);
      serverState.settledTicketIds = Array.from(
        new Set([...(serverState.settledTicketIds || []), ...removedTicketIds])
      ).slice(-600);
      serverState.tickets = capServerTicketsWithHistory(keptHistoryTickets);
      serverState.pendingTakeaways = [];

      let removedInvoicesCount = 0;
      if (clearInvoicesAfterTs > 0 && Array.isArray(serverState.invoices)) {
        const removedInvIds = [];
        serverState.invoices = serverState.invoices.filter((inv) => {
          if (!inv || !inv.id) return false;
          const invTs = Number(inv.timeSettled || inv.timePlaced || 0);
          if (invTs >= clearInvoicesAfterTs) {
            removedInvIds.push(inv.id);
            removedInvoicesCount++;
            return false;
          }
          return true;
        });
        if (removedInvIds.length > 0) {
          serverState.deletedRecordIds = Array.from(
            new Set([...(serverState.deletedRecordIds || []), ...removedInvIds])
          ).slice(-800);
        }
        serverState.dayResetWindow = {
          fromTs: clearInvoicesAfterTs,
          toTs: now,
        };
      }

      serverState.tables = (serverState.tables || []).map((t) => ({
        ...t,
        status: 'available',
        billTotal: 0,
        orders: [],
        server: undefined,
        serverId: undefined,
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
        lastMovedAt: undefined,
        lastMovedFrom: undefined,
        mergedInto: undefined,
        reservationId: undefined,
        waiterPaymentCollection: null,
        lastSettledAt: now,
      }));

      if (closeOpenShifts && force && Array.isArray(serverState.shifts)) {
        const actor = String(body?.actorName || 'Admin Force New Day').trim();
        serverState.shifts = serverState.shifts.map((s) =>
          s && s.status === 'open' ? { ...s, status: 'closed', closedAt: s.closedAt || now, closedBy: s.closedBy || actor } : s
        );
        serverState.activeShiftId = null;
      }

      serverState.lastBillPaidAlert = null;
      serverState.lastFoodReadyAlert = null;
      serverState.pendingFloorOrderAlert = null;
      serverState.lastTableMoveAlert = null;
      serverState.lastOrderCancelledAlert = null;

      const dayShiftId = getLocalPktDayKey(now);
      serverState.kotSequenceState = {
        shiftId: dayShiftId,
        shiftStartedAt: now,
        kitchenSeq: 0,
        juiceSeq: 0,
        ledger: { main: [], juice: [] },
      };
      serverState.invoiceSequenceState = {
        dayStartAt: now,
        lastSeq: 0,
        pendingByTableId: {},
      };

      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      appendSystemLogs(
        {
          actorId: 'admin',
          actorName: body?.actorName || 'New Day Start',
          actorRole: 'Admin',
          page: '/pos',
          module: 'POS_ORDERS',
          action: 'START_NEW_DAY_RESET',
          actionType: 'UPDATE',
          severity: 'info',
          entityType: 'POS',
          summary: `Started fresh day: released all tables, cleared ${removedTicketIds.length} tickets & ${removedInvoicesCount} pre-day invoices, reset KOT #1 / SOT #1`,
          details: { removedTickets: removedTicketIds.length, removedInvoices: removedInvoicesCount, shiftId: dayShiftId },
        },
        { ip: clientIp }
      );
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'NEW_DAY_RESET',
        timestamp: now,
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: true,
          timestamp: now,
          removedTickets: removedTicketIds.length,
          removedInvoices: removedInvoicesCount,
          kotSequenceState: serverState.kotSequenceState,
        })
      );
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/owner/live-summary' && req.method === 'GET') {
    const ownerPayload = JSON.stringify({
      success: true,
      ...buildOwnerLiveSummary(),
    });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(ownerPayload);
    return;
  }

  if (url.pathname === '/api/accounts/full-data' && req.method === 'GET') {
    const fullAccountsPayload = JSON.stringify({
      success: true,
      fetchedAt: Date.now(),
      operationalDayStartAt: serverState.operationalDayStartAt || 0,
      invoices: sortInvoicesNewestFirst([...(serverState.invoices || [])]),
      salesReturns: serverState.salesReturns || [],
      playlandTickets: serverState.playlandTickets || [],
      shifts: serverState.shifts || [],
      expenses: serverState.expenses || [],
      expenseCategories: serverState.expenseCategories || [],
      suppliers: serverState.suppliers || [],
      purchaseOrders: serverState.purchaseOrders || [],
      supplierPayments: serverState.supplierPayments || [],
      customerLedgerEntries: serverState.customerLedgerEntries || [],
      salaryPayments: serverState.salaryPayments || [],
      staffLedgerEntries: serverState.staffLedgerEntries || [],
      staff: serverState.staff || [],
      referenceHeads: serverState.referenceHeads || [],
      inventory: serverState.inventory || [],
      assets: serverState.assets || [],
      damageRecords: serverState.damageRecords || [],
      journalEntries: serverState.journalEntries || [],
      customChartAccounts: serverState.customChartAccounts || [],
    });
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (/\bgzip\b/i.test(acceptEnc)) {
      const gz = zlib.gzipSync(fullAccountsPayload);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'Content-Length': gz.length,
        'Vary': 'Accept-Encoding',
        'Cache-Control': 'no-store',
      });
      res.end(gz);
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(fullAccountsPayload);
    }
    return;
  }

  if (url.pathname === '/api/sync' && req.method === 'GET') {
    const scope = String(url.searchParams.get('scope') || '').trim().toLowerCase();
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (scope === 'tickets') {
      const rawTicketsJson = getCachedTicketsSyncJson();
      if (/\bgzip\b/i.test(acceptEnc)) {
        const gzBuf = getGzippedTicketsSyncPayload(rawTicketsJson);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
          'Content-Length': gzBuf.length,
          'Vary': 'Accept-Encoding',
          'Cache-Control': 'no-store',
        });
        res.end(gzBuf);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(rawTicketsJson);
      }
      return;
    }
    if (scope === 'pos') {
      const rawPosJson = getCachedPosSyncJson();
      if (/\bgzip\b/i.test(acceptEnc)) {
        const gzBuf = getGzippedPosSyncPayload(rawPosJson);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
          'Content-Length': gzBuf.length,
          'Vary': 'Accept-Encoding',
          'Cache-Control': 'no-store',
        });
        res.end(gzBuf);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(rawPosJson);
      }
      return;
    }
    const rawSyncJson = getCachedFullSyncJson();
    if (/\bgzip\b/i.test(acceptEnc)) {
      const gzBuf = getGzippedSyncPayload(rawSyncJson);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'Content-Length': gzBuf.length,
        'Vary': 'Accept-Encoding',
        'Cache-Control': 'no-store',
      });
      res.end(gzBuf);
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(rawSyncJson);
    }
    return;
  }

  if (url.pathname === '/api/sync' && req.method === 'POST') {
    recordRollingMetric(serverHealthMetrics.syncPostTimestamps);
    try {
      const data = await readRequestBody(req);
      const clientIp = req.socket?.remoteAddress || 'unknown';
      const cleanIp = String(clientIp).replace(/^::ffff:/, '').trim();
      if (cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== '::1' && cleanIp !== getServerLanIp()) {
        knownRemoteLanIps.add(cleanIp);
      }
      const isPeerPost = Boolean(
        data.isPeerServer ||
        data.type === 'PEER_SYNC' ||
        String(data.senderId || '').startsWith('SRV_') ||
        String(data.senderId || '').startsWith('PEER_')
      );
      const ticketCount = Array.isArray(data?.state?.tickets) ? data.state.tickets.length : '?';
      console.log(`[Sultan Hub] HTTP POST /api/sync from ${data.senderId || clientIp} (${clientIp}) tickets=${ticketCount}${isPeerPost ? ' [PEER]' : ''}`);
      if (data.state && !hasProcessedServerPacket(data.packetId)) {
        applyStateUpdate(data.state, data.senderId, null, { skipPeerPush: isPeerPost });
      }
      const includeState = url.searchParams.get('includeState') === '1';
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(
        includeState
          ? { success: true, timestamp: Date.now(), serverTime: Date.now(), lastUpdated: Number(serverState.lastUpdated || 0), state: serverState }
          : { success: true, timestamp: Date.now(), serverTime: Date.now(), lastUpdated: Number(serverState.lastUpdated || 0) }
      ));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // Atomic Unified Order / Invoice / KOT Sequence Allocation across all LAN Cashiers & Order Takers
  if (url.pathname === '/api/pos/allocate-order-seq' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const allocated = allocateServerUnifiedOrderSeq({
        ownerKey: body?.ownerKey || body?.tableId || '',
        requestedSeq: Number(body?.requestedSeq || 0),
        isFinalSettlement: Boolean(body?.isFinalSettlement),
      });
      serverState.lastUpdated = Date.now();
      persistState();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        ...allocated,
        invoiceSequenceState: serverState.invoiceSequenceState,
      }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic, Idempotent, Non-Blocking POS KOT Dispatch with Station Isolation & Delivery ACK Tracking
  if (url.pathname === '/api/pos/send-kot' && req.method === 'POST') {
    recordRollingMetric(serverHealthMetrics.kotSendTimestamps);
    serverHealthMetrics.totalKotsSinceStart++;
    try {
      const body = await readRequestBody(req);
      const clientRequestId = body?.clientRequestId ? String(body.clientRequestId).trim() : '';
      const rawTicket = body?.ticket && typeof body.ticket === 'object' ? body.ticket : null;
      const rawMinusTicket = body?.minusTicket && typeof body.minusTicket === 'object' ? body.minusTicket : null;

      if (!rawTicket && !rawMinusTicket) {
        if (clientRequestId) {
          // Self-heal any legacy/empty client outbox job immediately so "Syncing X KOT..." never loops forever!
          recordProcessedKotClientRequestId(clientRequestId);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({
            success: true,
            serverReceived: true,
            duplicateIgnored: true,
            expired: true,
            invalidEmptyDropped: true,
            invoiceSequenceState: serverState.invoiceSequenceState,
            timestamp: Date.now(),
          }));
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Missing KOT ticket payload' }));
        return;
      }

      if (!Array.isArray(serverState.tickets)) serverState.tickets = [];
      const now = Date.now();

      const upsertPendingTakeawayFromSendKot = (twEntry, seqValue, tkRef, origRawId) => {
        if (!twEntry || typeof twEntry !== 'object' || !twEntry.id) return false;
        if (!Array.isArray(serverState.pendingTakeaways)) serverState.pendingTakeaways = [];
        const twId = String(twEntry.id).trim();
        if (!twId) return false;
        const existingTw = serverState.pendingTakeaways.find((p) => p && p.id === twId);
        if (existingTw && (existingTw.status === 'settled' || existingTw.status === 'cancelled')) {
          return false;
        }
        const effectiveSeq = Number(seqValue || tkRef?.unifiedOrderSeq || twEntry.orderSeq || existingTw?.orderSeq || 0);
        const mergedTicketIds = Array.from(new Set([
          ...(Array.isArray(existingTw?.ticketIds) ? existingTw.ticketIds : []),
          ...(Array.isArray(twEntry.ticketIds) ? twEntry.ticketIds : []),
          ...(tkRef?.id ? [tkRef.id] : []),
        ].filter((id) => id && !(origRawId && tkRef?.id && origRawId !== tkRef.id && id === origRawId))));
        const nextTw = {
          ...(existingTw || {}),
          ...twEntry,
          id: twId,
          ...(effectiveSeq > 0 ? { orderSeq: effectiveSeq, pendingBillId: `INV-${effectiveSeq}` } : {}),
          hasKotSent: true,
          ticketIds: mergedTicketIds,
          createdAt: Number(existingTw?.createdAt || twEntry.createdAt || now),
          updatedAt: Math.max(now, Number(existingTw?.updatedAt || 0) + 1),
        };
        const others = serverState.pendingTakeaways.filter((p) => p && p.id !== twId);
        serverState.pendingTakeaways = [nextTw, ...others];
        return true;
      };

      // 1. Strict Idempotency Guard: safe to retry 10x over flaky router without EVER duplicating KOT or printing twice!
      if (clientRequestId && processedKotClientRequestIds.has(clientRequestId)) {
        const existingTk = rawTicket?.id ? serverState.tickets.find((t) => t && t.id === rawTicket.id) : null;
        if (body?.pendingTakeaway && typeof body.pendingTakeaway === 'object' && body.pendingTakeaway.id) {
          const alreadyHasTw = Array.isArray(serverState.pendingTakeaways) && serverState.pendingTakeaways.some((p) => p && p.id === String(body.pendingTakeaway.id));
          if (!alreadyHasTw && upsertPendingTakeawayFromSendKot(body.pendingTakeaway, existingTk?.unifiedOrderSeq || rawTicket?.unifiedOrderSeq || 0, existingTk || rawTicket, rawTicket?.id)) {
            serverState.lastUpdated = now;
            lastStateFingerprint = computeStateFingerprint(serverState);
            persistState({ critical: true });
            scheduleCoalescedStateBroadcast({
              includeInvoices: false,
              includeTickets: true,
              includeKitchenConsumption: false,
              senderId: 'POS_SEND_KOT_TW_RECOVER',
            });
            pushStateToLanPeers();
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          serverReceived: true,
          duplicateIgnored: true,
          orderSeq: existingTk?.unifiedOrderSeq || rawTicket?.unifiedOrderSeq || 0,
          ticket: existingTk || rawTicket,
          invoiceSequenceState: serverState.invoiceSequenceState,
          timestamp: now,
        }));
        return;
      }

      // 1a. Phase 4 #12: Real-Time Out-of-Stock ("Sold Out") Race Guard on /api/pos/send-kot
      // Blocks new/add-on KOTs containing dishes that Kitchen just marked Sold Out (never blocks CANCEL/MINUS KOTs!)
      if (rawTicket && !isCancelOrMinusTicket(rawTicket) && Array.isArray(rawTicket.items) && rawTicket.items.length > 0) {
        const soldOutIdSet = new Set(
          (Array.isArray(serverState.unavailableItemIds) ? serverState.unavailableItemIds : [])
            .map((x) => String(x || '').trim().toLowerCase())
            .filter(Boolean)
        );
        const menuCatalog = Array.isArray(serverState.menuItems) ? serverState.menuItems : [];
        const offMenuIds = new Set();
        const offMenuNames = new Set();
        const enforceZeroStock = Boolean(serverState.systemSettings?.blockOutOfStockPosOrders);
        for (const m of menuCatalog) {
          if (!m) continue;
          const isOff =
            m.available === false ||
            m.isAvailable === false ||
            (enforceZeroStock && m.trackStock && typeof m.stockQty === 'number' && m.stockQty <= 0);
          if (isOff) {
            if (m.id) offMenuIds.add(String(m.id).trim().toLowerCase());
            if (m.name) offMenuNames.add(String(m.name).trim().toLowerCase());
          }
        }
        const blockedSoldOut = [];
        for (const it of rawTicket.items) {
          if (!it) continue;
          const rawId = String(it.id || '').trim().toLowerCase();
          const basePriceStripped = rawId.replace(/::p\d+(\.\d+)?$/i, '').split('::')[0];
          const baseNoVariant = basePriceStripped.replace(/-[^-]+$/, '');
          const rawName = String(it.name || '').trim().toLowerCase();
          const baseName = rawName.replace(/\s*\([^)]*\)\s*$/, '').trim();
          const hit =
            (rawId && (soldOutIdSet.has(rawId) || offMenuIds.has(rawId))) ||
            (basePriceStripped && (soldOutIdSet.has(basePriceStripped) || offMenuIds.has(basePriceStripped))) ||
            (baseNoVariant && (soldOutIdSet.has(baseNoVariant) || offMenuIds.has(baseNoVariant))) ||
            (rawName && offMenuNames.has(rawName)) ||
            (baseName && offMenuNames.has(baseName));
          if (hit) {
            blockedSoldOut.push(it.name || it.id);
          }
        }
        if (blockedSoldOut.length > 0) {
          const uniqueBlocked = Array.from(new Set(blockedSoldOut));
          console.warn(`[Sultan Hub][SoldOutGuard] BLOCKED KOT ${rawTicket.id || 'NEW'} due to Sold Out item(s): ${uniqueBlocked.join(', ')}`);
          res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({
            success: false,
            soldOutBlocked: true,
            soldOutItems: uniqueBlocked,
            error: `Sold Out! Kitchen ne yeh item(s) Out of Stock mark kar diye hain: ${uniqueBlocked.join(', ')}`,
          }));
          return;
        }
      }

      // 1b. Permanent Ghost-KOT, Stale-Outbox & Table-Move Redirect Protection
      // Runs ALWAYS when rawTicket is present (even if rawMinusTicket also accompanies it!)
      let skipRawTicketAsDuplicateOrSettled = false;
      let kotSwallowedAsDuplicate = false;
      let duplicateReturnTicket = null;
      let redirectedFromTableMove = false;
      let redirectOrigFromTableId = '';
      let redirectToTableId = '';
      if (rawTicket) {
        let rawTblId = String(rawTicket.tableId || body?.ownerKey || '').trim();
        let isRealTable = Boolean(rawTblId && rawTblId !== 'takeaway' && rawTblId !== 'delivery' && !rawTblId.startsWith('TW-') && !rawTblId.startsWith('ORD-'));
        const rawPlacedTs = Number(rawTicket.timePlaced || 0);

        // (0) Recent MOVE_TABLE Redirect Guard: ONLY redirect a strictly pre-move offline ADD-ON KOT
        // from an offline device that has NOT observed the move yet (prevTableSettledAt < m.timestamp).
        // A brand-new Round #1 order (isAddOn === false) OR any order from a device that already saw
        // the vacated source table (prevTableSettledAt >= m.timestamp) is a NEW customer on the source table
        // and MUST NEVER be hijacked onto the destination table!
        if (
          isRealTable &&
          Boolean(rawTicket.isAddOn) &&
          Number(rawTicket.roundNumber || 1) > 1 &&
          Array.isArray(serverState.tableMoveLogs) &&
          serverState.tableMoveLogs.length > 0
        ) {
          const srcTblRec = (Array.isArray(serverState.tables) ? serverState.tables : []).find((t) => t && t.id === rawTblId);
          if (srcTblRec && srcTblRec.status === 'available') {
            const hasPrevBaseline = body?.prevTableSettledAt !== undefined && body?.prevTableSettledAt !== null;
            const prevBaselineTs = hasPrevBaseline ? Number(body.prevTableSettledAt || 0) : 0;
            const recentMove = serverState.tableMoveLogs.find((m) => {
              if (!m || m.fromTableId !== rawTblId || !m.toTableId || !m.timestamp) return false;
              const moveTs = Number(m.timestamp);
              if (now - moveTs > 15 * 60 * 1000) return false;
              // If caller explicitly sent its baseline timestamp and ALREADY observed this move/reset,
              // this cannot be a pre-move offline add-on — do not redirect!
              if (hasPrevBaseline && prevBaselineTs >= moveTs) return false;
              // Never redirect if the source table has already had a newer non-minus ticket placed since this move
              const hasNewerSourceTicket = (Array.isArray(serverState.tickets) ? serverState.tickets : []).some(
                (tk) => tk && !isCancelOrMinusTicket(tk) && String(tk.settledTableId || tk.tableId || '') === rawTblId && Number(tk.timePlaced || 0) >= moveTs
              );
              if (hasNewerSourceTicket) return false;
              return true;
            });
            if (recentMove) {
              const dstTblRec = (Array.isArray(serverState.tables) ? serverState.tables : []).find((t) => t && t.id === recentMove.toTableId);
              const dstHasLiveOrders = Boolean(
                dstTblRec &&
                ((dstTblRec.status === 'occupied' || dstTblRec.status === 'billed') &&
                  ((Array.isArray(dstTblRec.orders) && dstTblRec.orders.length > 0) ||
                    Number(dstTblRec.billTotal || 0) > 0 ||
                    (Array.isArray(serverState.tickets) && serverState.tickets.some(
                      (tk) => tk && !tk.isSettled && !isCancelOrMinusTicket(tk) && tk.tableId === dstTblRec.id
                    ))))
              );
              if (dstHasLiveOrders) {
                redirectedFromTableMove = true;
                redirectOrigFromTableId = rawTblId;
                redirectToTableId = dstTblRec.id;
                rawTicket.tableId = dstTblRec.id;
                const cleanDstName = dstTblRec.name || recentMove.toTableName || dstTblRec.id;
                rawTicket.tableName = rawTicket.isAddOn ? `${cleanDstName} (Add-on)` : `${cleanDstName} (from ${recentMove.fromTableName || srcTblRec.name})`;
                rawTicket.movedFromTableId = rawTblId;
                rawTicket.lastMovedAt = Number(recentMove.timestamp);
                if (body && body.tableId === rawTblId) body.tableId = dstTblRec.id;
                if (body && body.ownerKey === rawTblId) body.ownerKey = dstTblRec.id;
                rawTblId = dstTblRec.id;
                console.log(`🔀 [KOT MOVE-REDIRECT] Redirected offline pre-move Add-on KOT from vacant ${recentMove.fromTableName || srcTblRec.name} -> active ${cleanDstName}`);
              }
            }
          }
        }
        const rawCreatedTs = Number(body?.createdAt || rawPlacedTs || 0);
        const hasClientAge = body?.retryAgeMs !== undefined && Number.isFinite(Number(body.retryAgeMs)) && Number(body.retryAgeMs) >= 0;
        const hasClientClock = Number(body?.clientNow || 0) > 0 && rawCreatedTs > 0;
        const trueAgeMs = hasClientAge
          ? Math.max(0, Number(body.retryAgeMs))
          : hasClientClock
            ? Math.max(0, Number(body.clientNow) - rawCreatedTs)
            : (rawCreatedTs > 0 ? Math.max(0, now - rawCreatedTs) : 0);
        const serverEstimatedPlacedTs = (hasClientAge || hasClientClock)
          ? (now - trueAgeMs)
          : (rawPlacedTs > 0 ? rawPlacedTs : now);

        // (a) Check ALL tickets (BOTH active AND already-settled/history!) for exact same sitting/order already processed
        const rawItemsFp = buildTicketItemsFingerprint(rawTicket.items);
        const alreadyExistingTicket = serverState.tickets.find((t) => {
          if (!t) return false;
          const tOwner = String(t.settledTableId || t.tableId || '');
          const tPlaced = Number(t.timePlaced || 0);
          const sameExactPlaced = rawPlacedTs > 0 && tPlaced > 0 && Math.abs(tPlaced - rawPlacedTs) <= 250;
          const tItemsFp = buildTicketItemsFingerprint(t.items);
          const sameItemsSig = Boolean(rawItemsFp && tItemsFp && rawItemsFp === tItemsFp);
          if (rawTicket.id && t.originalClientTicketId && t.originalClientTicketId === rawTicket.id && tOwner === rawTblId) {
            return true;
          }
          if (isRealTable) {
            if (
              rawTicket.id &&
              t.id === rawTicket.id &&
              tOwner === rawTblId &&
              ((!t.isSettled && rawPlacedTs === 0) || Math.abs(tPlaced - rawPlacedTs) <= 1000)
            ) {
              return true;
            }
            if (
              tOwner === rawTblId &&
              !isCancelOrMinusTicket(t) &&
              sameExactPlaced &&
              sameItemsSig &&
              Number(t.roundNumber || 1) === Number(rawTicket.roundNumber || 1)
            ) {
              return true;
            }
          } else if (
            rawTicket.id &&
            t.id === rawTicket.id &&
            tOwner === rawTblId &&
            sameExactPlaced &&
            String(t.tableName || '') === String(rawTicket.tableName || '')
          ) {
            return true;
          }
          return false;
        });
        if (alreadyExistingTicket) {
          if (!rawMinusTicket) {
            // Even when the ticket already reached the server via fast state sync / LAN peer before /api/pos/send-kot,
            // NEVER drop the accompanying pendingTakeaway record!
            if (
              body?.pendingTakeaway &&
              typeof body.pendingTakeaway === 'object' &&
              body.pendingTakeaway.id &&
              !alreadyExistingTicket.isSettled &&
              upsertPendingTakeawayFromSendKot(
                body.pendingTakeaway,
                alreadyExistingTicket.unifiedOrderSeq || rawTicket.unifiedOrderSeq || 0,
                alreadyExistingTicket,
                rawTicket?.id
              )
            ) {
              serverState.lastUpdated = now;
              lastStateFingerprint = computeStateFingerprint(serverState);
              persistState({ critical: true });
              scheduleCoalescedStateBroadcast({
                includeInvoices: false,
                includeTickets: true,
                includeKitchenConsumption: false,
                senderId: 'POS_SEND_KOT_TW_UPSERT',
              });
              pushStateToLanPeers();
              pushToFirestoreCloud();
            }
            if (clientRequestId) recordProcessedKotClientRequestId(clientRequestId);
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({
              success: true,
              serverReceived: true,
              duplicateIgnored: true,
              orderSeq: alreadyExistingTicket.unifiedOrderSeq || rawTicket.unifiedOrderSeq || 0,
              ticket: alreadyExistingTicket,
              kotDelivery: alreadyExistingTicket.kotDelivery,
              invoiceSequenceState: serverState.invoiceSequenceState,
              timestamp: now,
            }));
            return;
          }
          skipRawTicketAsDuplicateOrSettled = true;
          duplicateReturnTicket = alreadyExistingTicket;
        }

        // (b) Never resurrect or re-print a KOT for a table sitting that was ALREADY settled/paid (clock-skew proof!)
        if (!skipRawTicketAsDuplicateOrSettled && isRealTable && (rawPlacedTs > 0 || body?.prevTableSettledAt !== undefined)) {
          const tblRec = (Array.isArray(serverState.tables) ? serverState.tables : []).find((t) => t && t.id === rawTblId);
          const tblSettledAt = Number(tblRec?.lastSettledAt || 0);
          const tblSettledClientTs = Number(tblRec?.lastSettledInvoiceClientTs || 0);
          const prevBaseline = body?.prevTableSettledAt !== undefined ? Number(body.prevTableSettledAt || 0) : -1;
          // If the table's latest settled bill was paid offline BEFORE this new KOT was punched,
          // this KOT belongs to the NEW customer sitting — NEVER drop it as alreadySettled!
          const isNewerThanDelayedOfflineSettle =
            tblSettledClientTs > 0 &&
            rawPlacedTs > 0 &&
            rawPlacedTs > tblSettledClientTs + 5000;
          const settledSinceEnqueue =
            prevBaseline > 0 &&
            tblSettledAt > prevBaseline &&
            !isNewerThanDelayedOfflineSettle;
          const alreadySettledFallback =
            !isNewerThanDelayedOfflineSettle &&
            prevBaseline <= 0 &&
            (
              (tblSettledAt - serverEstimatedPlacedTs > 5000) ||
              (Array.isArray(serverState.invoices) && serverState.invoices.some(
                (inv) =>
                  inv &&
                  !inv.isUnpaidBill &&
                  inv.status !== 'voided' &&
                  inv.tableId === rawTblId &&
                  Number(inv.timeSettled || inv.timePlaced || 0) - serverEstimatedPlacedTs > 5000
              ))
            );
          if (settledSinceEnqueue || alreadySettledFallback) {
            if (!rawMinusTicket) {
              if (clientRequestId) recordProcessedKotClientRequestId(clientRequestId);
              res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
              res.end(JSON.stringify({
                success: true,
                serverReceived: true,
                duplicateIgnored: true,
                alreadySettled: true,
                orderSeq: rawTicket.unifiedOrderSeq || 0,
                ticket: rawTicket,
                invoiceSequenceState: serverState.invoiceSequenceState,
                timestamp: now,
              }));
              return;
            }
            skipRawTicketAsDuplicateOrSettled = true;
            duplicateReturnTicket = rawTicket;
          }
        }

        // (c) Expire stale outbox retries older than 45 minutes so a 20-30 min router outage NEVER drops offline orders!
        if (!skipRawTicketAsDuplicateOrSettled && clientRequestId && trueAgeMs > 45 * 60 * 1000) {
          if (!rawMinusTicket) {
            recordProcessedKotClientRequestId(clientRequestId);
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({
              success: true,
              serverReceived: true,
              duplicateIgnored: true,
              expired: true,
              orderSeq: rawTicket.unifiedOrderSeq || 0,
              ticket: rawTicket,
              invoiceSequenceState: serverState.invoiceSequenceState,
              timestamp: now,
            }));
            return;
          }
          skipRawTicketAsDuplicateOrSettled = true;
          duplicateReturnTicket = rawTicket;
        }
      }

      const ownerKey = body?.ownerKey ? String(body.ownerKey).trim() : (rawTicket?.tableId ? String(rawTicket.tableId) : '');
      const allocated = allocateServerUnifiedOrderSeq({
        ownerKey: ownerKey && ownerKey !== 'takeaway' && ownerKey !== 'delivery' ? ownerKey : '',
        requestedSeq: Number(body?.requestedSeq || rawTicket?.unifiedOrderSeq || 0),
        isFinalSettlement: false,
      });
      const orderSeq = allocated.seq;

      let finalTicket = duplicateReturnTicket;
      const originalRawTicketId = rawTicket?.id ? String(rawTicket.id) : '';
      if (rawTicket && rawTicket.id && !skipRawTicketAsDuplicateOrSettled) {
        let roundNum = Number(rawTicket.roundNumber || 1);
        const tblId = String(rawTicket.tableId || '');
        const isRealTableKot = Boolean(tblId && tblId !== 'takeaway' && tblId !== 'delivery' && !tblId.startsWith('TW-') && !tblId.startsWith('ORD-'));

        // STRICT ADD-ON DELTA KOT GUARD (Permanent Server Protection):
        // If this table ALREADY has active unsettled KOT(s) and a stale/legacy client accidentally sent
        // the FULL cartOrders instead of only the newly added items, strip already-sent quantities so
        // ONLY the newly added particular items ever print on the Add-On KOT!
        let effectiveRawTicket = rawTicket;
        let strippedAllAlreadySent = false;
        if (isRealTableKot && !isCancelOrMinusTicket(rawTicket) && Array.isArray(rawTicket.items) && rawTicket.items.length > 0) {
          const priorActiveTableTickets = (serverState.tickets || []).filter(
            (t) => t && !t.isSettled && !isCancelOrMinusTicket(t) && String(t.tableId || '') === tblId && t.id !== rawTicket.id
          );
          if (priorActiveTableTickets.length > 0 && Array.isArray(body?.cartOrders) && body.cartOrders.length > 0) {
            const normNm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
            const sumMap = (arr) => {
              const m = new Map();
              for (const it of arr) {
                if (!it) continue;
                const k = normNm(it.name) || String(it.id || '');
                if (!k) continue;
                m.set(k, (m.get(k) || 0) + Number(it.qty || 1));
              }
              return m;
            };
            const rawMap = sumMap(rawTicket.items);
            const cartMap = sumMap(body.cartOrders);
            const priorMap = new Map();
            for (const pt of priorActiveTableTickets) {
              for (const it of (Array.isArray(pt.items) ? pt.items : [])) {
                if (!it) continue;
                const k = normNm(it.name) || String(it.id || '');
                if (!k) continue;
                priorMap.set(k, (priorMap.get(k) || 0) + Number(it.qty || 1));
              }
            }
            const overlapsPrior = Array.from(priorMap.keys()).some((k) => rawMap.has(k));
            if (overlapsPrior) {
              // Exact surplus delta math: handles BOTH full-cart resends AND partial stale-cashier overlaps!
              // For any item k where cartOrders has clientCartQty >= rawQty and server already printed priorQty:
              //   surplus = max(0, clientCartQty - priorQty)
              //   allowed = min(rawQty, surplus)
              // Legitimate repeat add-on (prior=2, client added +2 so cart=4, raw=2) -> surplus=2 -> prints all 2!
              // Stale overlap (prior=2, stale client didn't see prior so cart=2, raw=2) -> surplus=0 -> stripped!
              const remainingAllowedByKey = new Map();
              let anyItemAdjusted = false;
              for (const [k, rawQty] of rawMap.entries()) {
                const priorQty = priorMap.get(k) || 0;
                const cartQty = cartMap.get(k);
                if (priorQty > 0 && cartQty !== undefined && cartQty >= rawQty) {
                  const surplus = Math.max(0, cartQty - priorQty);
                  const allowed = Math.min(rawQty, surplus);
                  remainingAllowedByKey.set(k, allowed);
                  if (allowed < rawQty) anyItemAdjusted = true;
                } else {
                  remainingAllowedByKey.set(k, rawQty);
                }
              }
              if (anyItemAdjusted) {
                const deltaOnlyItems = [];
                for (const it of rawTicket.items) {
                  const k = normNm(it.name) || String(it.id || '');
                  const curQty = Number(it.qty || 1);
                  const allowedLeft = remainingAllowedByKey.has(k) ? remainingAllowedByKey.get(k) : curQty;
                  if (allowedLeft <= 0) continue;
                  const takeQty = Math.min(curQty, allowedLeft);
                  remainingAllowedByKey.set(k, allowedLeft - takeQty);
                  deltaOnlyItems.push({ ...it, qty: takeQty });
                }
                if (deltaOnlyItems.length === 0) {
                  strippedAllAlreadySent = true;
                } else {
                  roundNum = Math.max(roundNum, priorActiveTableTickets.length + 1);
                  const cleanBaseTblName = String(rawTicket.tableName || '').replace(/\s*\(Add-on\s*#\d+\)\s*/i, '').trim() || tblId;
                  effectiveRawTicket = {
                    ...rawTicket,
                    isAddOn: true,
                    kotType: 'ADD',
                    roundNumber: roundNum,
                    tableName: `${cleanBaseTblName} (Add-on #${roundNum})`,
                    items: deltaOnlyItems,
                  };
                }
              }
            }
          }
        }

        const effectiveFp = buildTicketItemsFingerprint(effectiveRawTicket.items);
        const existingIdx = strippedAllAlreadySent
          ? serverState.tickets.findIndex((t) => t && !t.isSettled && !isCancelOrMinusTicket(t) && String(t.tableId || '') === tblId)
          : serverState.tickets.findIndex((t) => {
          if (!t || t.isSettled) return false;
          // Match same ticket ID ONLY if it belongs to the SAME table/takeaway owner (prevents dual-cashier simultaneous KOT-XX collision!)
          if (t.id === effectiveRawTicket.id && String(t.tableId || '') === tblId) return true;
          if (t.originalClientTicketId && t.originalClientTicketId === effectiveRawTicket.id && String(t.tableId || '') === tblId) return true;
          // Item-aware <30s same-round dedup: ONLY swallow if items are identical! Distinct items within 30s get their own bumped Add-On round!
          if (
            tblId &&
            tblId !== 'takeaway' &&
            tblId !== 'delivery' &&
            t.tableId === tblId &&
            !isCancelOrMinusTicket(t) &&
            Number(t.roundNumber || 1) === roundNum &&
            Math.abs(now - Number(t.timePlaced || 0)) < 30000
          ) {
            const tFp = buildTicketItemsFingerprint(t.items);
            if (!effectiveFp || !tFp || tFp === effectiveFp) {
              return true;
            }
          }
          return false;
        });

        // If another device already claimed this (tableId, roundNum) with DIFFERENT items, auto-bump to next Add-On round so ZERO items drop!
        if (existingIdx < 0 && isRealTableKot && !isCancelOrMinusTicket(effectiveRawTicket)) {
          const sameRoundOtherItems = serverState.tickets.some(
            (t) =>
              t &&
              !t.isSettled &&
              !isCancelOrMinusTicket(t) &&
              String(t.tableId || '') === tblId &&
              Number(t.roundNumber || 1) === roundNum
          );
          if (sameRoundOtherItems) {
            const maxRound = serverState.tickets.reduce(
              (mx, t) =>
                t && !t.isSettled && !isCancelOrMinusTicket(t) && String(t.tableId || '') === tblId
                  ? Math.max(mx, Number(t.roundNumber || 1))
                  : mx,
              roundNum
            );
            roundNum = maxRound + 1;
            const cleanBaseTbl = String(effectiveRawTicket.tableName || '').replace(/\s*\(Add-on\s*#\d+\)\s*/i, '').trim() || tblId;
            effectiveRawTicket = {
              ...effectiveRawTicket,
              isAddOn: true,
              kotType: 'ADD',
              roundNumber: roundNum,
              tableName: `${cleanBaseTbl} (Add-on #${roundNum})`,
            };
          }
        }
        if (existingIdx >= 0) {
          kotSwallowedAsDuplicate = true;
          finalTicket = serverState.tickets[existingIdx];
          if (!strippedAllAlreadySent) {
            queueAutoPrintTicket(finalTicket, 'auto');
          }
        } else {
          const settledIdSetSend = new Set(Array.isArray(serverState.settledTicketIds) ? serverState.settledTicketIds : []);
          const rawIdStr = String(effectiveRawTicket.id);
          const idTakenByOther =
            serverState.tickets.some((t) => t && t.id === rawIdStr) ||
            (Array.isArray(serverState.deletedTicketIds) && serverState.deletedTicketIds.includes(rawIdStr)) ||
            settledIdSetSend.has(rawIdStr) ||
            serverAutoPrintedTicketIds.has(`main:${rawIdStr}`) ||
            serverAutoPrintedTicketIds.has(`juice:${rawIdStr}`);
          const nowDtK = new Date(now);
          const kotYmd = `${nowDtK.getFullYear()}${String(nowDtK.getMonth() + 1).padStart(2, '0')}${String(nowDtK.getDate()).padStart(2, '0')}`;
          const mkUid4 = () => Math.random().toString(36).slice(2, 6);
          let resolvedTicketId = rawIdStr;
          let wasReMinted = false;
          if (
            idTakenByOther ||
            (Number(effectiveRawTicket.unifiedOrderSeq || 0) > 0 && Number(effectiveRawTicket.unifiedOrderSeq) !== orderSeq)
          ) {
            wasReMinted = true;
            resolvedTicketId = `KOT-${kotYmd}-${orderSeq}-R${roundNum}-${mkUid4()}`;
            let bump = 0;
            while (
              (
                serverState.tickets.some((t) => t && t.id === resolvedTicketId) ||
                (Array.isArray(serverState.deletedTicketIds) && serverState.deletedTicketIds.includes(resolvedTicketId)) ||
                settledIdSetSend.has(resolvedTicketId)
              ) &&
              bump < 30
            ) {
              bump++;
              resolvedTicketId = `KOT-${kotYmd}-${orderSeq}-R${roundNum}-${mkUid4()}`;
            }
          }
          finalTicket = {
            ...effectiveRawTicket,
            id: resolvedTicketId,
            ...(wasReMinted ? { originalClientTicketId: rawIdStr } : {}),
            unifiedOrderSeq: orderSeq,
            kitchenKotSeq: undefined,
            juiceKotSeq: undefined,
            invoiceNumber: `INV-${orderSeq}`,
            timePlaced: Number(effectiveRawTicket.timePlaced || now),
            kotDelivery: { serverAckAt: now },
          };
          assignStationKotSequences(finalTicket, true);
          serverState.tickets.unshift(finalTicket);
          serverState.tickets = capServerTicketsWithHistory(serverState.tickets);
          queueAutoPrintTicket(finalTicket, 'auto');
          broadcastToClients({
            type: 'NEW_ORDER_ALERT',
            ticket: finalTicket,
            soundAlert: true,
            timestamp: now,
          });
        }
      }

      if (rawMinusTicket && rawMinusTicket.id) {
        const minusTargetId = String(rawMinusTicket.tableId || ownerKey || '');
        const remainingMinus = new Map();
        for (const m of (Array.isArray(rawMinusTicket.items) ? rawMinusTicket.items : [])) {
          if (!m || !(Number(m.qty) > 0)) continue;
          const mKey = String(m.id || m.name || '').trim();
          if (!mKey) continue;
          const prev = remainingMinus.get(mKey);
          if (prev) prev.qty += Number(m.qty);
          else remainingMinus.set(mKey, { id: String(m.id || ''), name: String(m.name || ''), qty: Number(m.qty) });
        }

        if (remainingMinus.size > 0 && minusTargetId && Array.isArray(serverState.tickets)) {
          const removedTicketIds = [];
          const nextTickets = [];
          for (const tk of serverState.tickets) {
            if (!tk || tk.isSettled || tk.tableId !== minusTargetId || (finalTicket && tk.id === finalTicket.id) || remainingMinus.size === 0) {
              nextTickets.push(tk);
              continue;
            }
            let tkChanged = false;
            const nextTkItems = [];
            for (const it of (tk.items || [])) {
              const matchKey = remainingMinus.has(it.id)
                ? it.id
                : Array.from(remainingMinus.keys()).find((k) => {
                  const cand = remainingMinus.get(k);
                  return cand && cand.name.trim().toLowerCase() === String(it.name || '').trim().toLowerCase();
                });
              if (matchKey) {
                const rem = remainingMinus.get(matchKey);
                if (rem && rem.qty > 0 && Number(it.qty) > 0) {
                  const deduct = Math.min(Number(it.qty), rem.qty);
                  rem.qty -= deduct;
                  if (rem.qty <= 0) remainingMinus.delete(matchKey);
                  tkChanged = true;
                  const leftQty = Number(it.qty) - deduct;
                  if (leftQty > 0) {
                    const prevNote = String(it.notes || '').trim();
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
                removedTicketIds.push(tk.id);
                continue;
              }
              nextTickets.push({
                ...tk,
                items: nextTkItems,
                itemsUpdatedAt: now,
              });
            } else {
              nextTickets.push(tk);
            }
          }
          serverState.tickets = nextTickets;
          if (removedTicketIds.length > 0) {
            serverState.deletedTicketIds = Array.from(new Set([...(serverState.deletedTicketIds || []), ...removedTicketIds])).slice(-500);
            if (serverState.kotSequenceState?.ledger) {
              for (const delId of removedTicketIds) {
                for (const stKey of ['main', 'juice']) {
                  const lList = serverState.kotSequenceState.ledger[stKey];
                  const lEntry = Array.isArray(lList) ? lList.find((e) => e && e.ticketId === delId) : null;
                  if (lEntry && lEntry.status !== 'served' && lEntry.status !== 'settled') {
                    lEntry.status = 'cancelled';
                    lEntry.updatedAt = now;
                  }
                }
              }
            }
          }
        }

        const minusClone = {
          ...rawMinusTicket,
          unifiedOrderSeq: orderSeq,
          invoiceNumber: `INV-${orderSeq}`,
          isMinusKot: true,
          kotType: 'MINUS',
        };
        queueAutoPrintTicket(minusClone, 'auto');
      }

      // Reconcile Dine-In table orders/status if applicable
      const tableId = body?.tableId ? String(body.tableId).trim() : '';
      let updatedTableRecord = null;
      if (tableId && Array.isArray(serverState.tables)) {
        const activeTableTickets = (serverState.tickets || []).filter(
          (tk) => tk && !tk.isSettled && !isCancelOrMinusTicket(tk) && tk.tableId === tableId
        );
        const hasRemainingTableTickets = activeTableTickets.length > 0;
        const normOrderKey = (it) => String(it?.id || it?.name || '').trim().toLowerCase();
        const normOrderName = (it) => String(it?.name || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const mergeOrderListByMinQty = (baseList, requiredList) => {
          const out = baseList.map((i) => ({ ...i }));
          const reqAgg = new Map();
          for (const reqIt of requiredList) {
            if (!reqIt) continue;
            const rk = normOrderKey(reqIt) || normOrderName(reqIt);
            if (!rk) continue;
            const prev = reqAgg.get(rk);
            if (prev) {
              prev.qty += Number(reqIt.qty || 1);
            } else {
              reqAgg.set(rk, { ...reqIt, qty: Number(reqIt.qty || 1) });
            }
          }
          for (const [, reqIt] of reqAgg.entries()) {
            const matchIdx = out.findIndex(
              (o) =>
                o &&
                ((o.id && reqIt.id && o.id === reqIt.id) ||
                  (normOrderName(o) && normOrderName(o) === normOrderName(reqIt)))
            );
            if (matchIdx >= 0) {
              if (Number(reqIt.qty || 1) > Number(out[matchIdx].qty || 0)) {
                out[matchIdx] = { ...out[matchIdx], qty: Number(reqIt.qty || 1) };
              }
            } else {
              out.push({ ...reqIt });
            }
          }
          return out;
        };

        const isOrderTakerKot = Boolean(
          String(clientRequestId || '').startsWith('otkot_') ||
          /^KOT-T\d/i.test(String(rawTicket?.id || '')) ||
          /^KOT-\d{8}-W/i.test(String(rawTicket?.id || ''))
        );
        const isDuplicateKotSwallowed = Boolean(kotSwallowedAsDuplicate || skipRawTicketAsDuplicateOrSettled);

        serverState.tables = serverState.tables.map((t) => {
          if (!t || t.id !== tableId) return t;
          let nextOrders;
          if (redirectedFromTableMove) {
            // NEVER overwrite destination table's existing orders with stale pre-move cartOrders from source tablet!
            const ticketItemsFlat = activeTableTickets.flatMap((tk) => (Array.isArray(tk.items) ? tk.items : []));
            nextOrders = mergeOrderListByMinQty(Array.isArray(t.orders) ? t.orders : [], ticketItemsFlat);
          } else if (isDuplicateKotSwallowed && !rawMinusTicket) {
            // Duplicate KOT swallowed (<30s same-round / double-tap / already-sent): NEVER overwrite table.orders with
            // a doubled body.cartOrders — preserve existing table.orders & ensure active KOT items are present!
            const ticketItemsFlat = activeTableTickets.flatMap((tk) => (Array.isArray(tk.items) ? tk.items : []));
            nextOrders = mergeOrderListByMinQty(Array.isArray(t.orders) ? t.orders : [], ticketItemsFlat);
          } else if (isOrderTakerKot && !rawMinusTicket && hasRemainingTableTickets) {
            // Order Taker KOTs (both browser & legacy APK KOT-T*): reconcile strictly from active KOTs merged onto
            // existing table.orders so double-tap / stale local cartOrders can NEVER double bill quantities, while
            // still preserving any Cashier counter-only items already on the table!
            const ticketItemsFlat = activeTableTickets.flatMap((tk) => (Array.isArray(tk.items) ? tk.items : []));
            nextOrders = mergeOrderListByMinQty(Array.isArray(t.orders) ? t.orders : [], ticketItemsFlat);
          } else {
            nextOrders = Array.isArray(body.cartOrders) ? body.cartOrders.map((i) => ({ ...i })) : (t.orders || []);
            if (!rawMinusTicket && hasRemainingTableTickets) {
              const ticketItemsFlat = activeTableTickets.flatMap((tk) => (Array.isArray(tk.items) ? tk.items : []));
              nextOrders = mergeOrderListByMinQty(nextOrders, ticketItemsFlat);
            }
          }
          if (nextOrders.length === 0 && !hasRemainingTableTickets) {
            if (serverState.invoiceSequenceState?.pendingByTableId?.[tableId]) {
              delete serverState.invoiceSequenceState.pendingByTableId[tableId];
            }
            updatedTableRecord = {
              ...t,
              status: 'available',
              isPaid: false,
              orders: [],
              billTotal: 0,
              server: undefined,
              serverId: undefined,
              lastInvoiceId: undefined,
              occupiedSince: undefined,
              billedAt: undefined,
              tempBillPrintedTotal: undefined,
              tempBillPrintedAt: undefined,
              tempBillPrintedBy: undefined,
              tempBillPrintCount: undefined,
              splitBillCount: undefined,
              ordersUpdatedAt: undefined,
              lastSettledAt: now,
            };
            return updatedTableRecord;
          }
          const sumOrders = nextOrders.reduce((s, it) => s + Number(it?.price || 0) * Number(it?.qty || 1), 0);
          const nextTotal =
            redirectedFromTableMove || (isDuplicateKotSwallowed && !rawMinusTicket) || (isOrderTakerKot && !rawMinusTicket)
              ? sumOrders
              : typeof body.subTotal === 'number'
                ? Math.max(body.subTotal, sumOrders)
                : sumOrders;
          const existingOcc = Number(t.occupiedSince || 0);
          const settledAt = Number(t.lastSettledAt || 0);
          const preservedOcc = existingOcc > 0 && existingOcc > settledAt
            ? existingOcc
            : Math.max(now, settledAt > 0 ? settledAt + 1000 : 0);
          updatedTableRecord = {
            ...t,
            status: t.status === 'billed' ? 'billed' : 'occupied',
            isPaid: false,
            occupiedSince: preservedOcc,
            ordersUpdatedAt: now,
            server: (redirectedFromTableMove ? t.server : undefined) || rawTicket?.server || t.server,
            orders: nextOrders,
            billTotal: nextTotal,
          };
          return updatedTableRecord;
        });
      }

      // Upsert Pending Takeaway if applicable
      if (body?.pendingTakeaway && typeof body.pendingTakeaway === 'object' && body.pendingTakeaway.id) {
        upsertPendingTakeawayFromSendKot(body.pendingTakeaway, orderSeq, finalTicket, originalRawTicketId);
      }

      if (clientRequestId) {
        recordProcessedKotClientRequestId(clientRequestId);
      }

      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      // Peak-hour fast lean broadcast: KOT dispatch never changes historical invoices (~1.5MB saved per KOT!)
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: true,
        includeKitchenConsumption: false,
        senderId: 'POS_SEND_KOT',
      });
      pushStateToLanPeers();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        serverReceived: true,
        orderSeq,
        dailyInvoiceNumber: `INV-${orderSeq}`,
        ticket: finalTicket,
        table: updatedTableRecord || undefined,
        ...(redirectedFromTableMove ? { redirectedFromTableId: redirectOrigFromTableId, redirectedToTableId: redirectToTableId } : {}),
        kotDelivery: finalTicket?.kotDelivery || { serverAckAt: now },
        invoiceSequenceState: serverState.invoiceSequenceState,
        timestamp: now,
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/pos/send-kot error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic Pending / Temporary Bill persistence so cross-device sync echoes never snap a billed table back to available/occupied
  if (url.pathname === '/api/pos/mark-billed' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const tableId = body && body.tableId ? String(body.tableId) : '';
      if (!tableId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Missing tableId' }));
        return;
      }
      const deletedTblSet = new Set(Array.isArray(serverState.deletedTableIds) ? serverState.deletedTableIds : []);
      if (deletedTblSet.has(tableId)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Table no longer exists (deleted)' }));
        return;
      }
      const now = Date.now();
      if (!Array.isArray(serverState.tables)) serverState.tables = [];
      let updatedTable = null;
      serverState.tables = serverState.tables.map((t) => {
        if (!t || t.id !== tableId) return t;
        const rawIncomingOrders = Array.isArray(body.orders) ? body.orders.map((i) => ({ ...i })) : (t.orders || []);
        // Protect floor Order Taker Add-On KOT items (e.g. punched 1-3 mins ago while cashier had stale cart open on clock-skewed PC!)
        // Unless an explicit cancellation/minus log occurred for this table in the last 120s, never let mark-billed drop active unsettled KOT items!
        const hasRecentTableCancel = Array.isArray(serverState.cancelledOrderLogs) && serverState.cancelledOrderLogs.some(
          (c) => c && c.tableId === tableId && Math.abs(now - Number(c.cancelledAt || c.timestamp || 0)) <= 120000
        );
        const activeTblKots = (Array.isArray(serverState.tickets) ? serverState.tickets : []).filter(
          (tk) => tk && !tk.isSettled && !isCancelOrMinusTicket(tk) && tk.tableId === tableId
        );
        const nextOrders = [...rawIncomingOrders];
        let restoredMissingKotItem = false;
        if (!hasRecentTableCancel && activeTblKots.length > 0) {
          const normKey = (it) => String(it?.name || it?.id || '').replace(/\s+/g, ' ').trim().toLowerCase();
          const kotSumByKey = new Map();
          for (const tk of activeTblKots) {
            for (const kit of (Array.isArray(tk.items) ? tk.items : [])) {
              if (!kit) continue;
              const k = normKey(kit);
              if (!k) continue;
              const prev = kotSumByKey.get(k);
              const q = Math.max(1, Number(kit.qty || 1));
              if (prev) prev.qty += q;
              else kotSumByKey.set(k, { item: { ...kit }, qty: q });
            }
          }
          for (const [k, { item: kotSample, qty: kotQty }] of kotSumByKey.entries()) {
            const matchIdx = nextOrders.findIndex((o) => normKey(o) === k);
            const curQty = nextOrders.reduce((s, o) => (normKey(o) === k ? s + Number(o?.qty || 1) : s), 0);
            if (kotQty > curQty) {
              const missingDiff = kotQty - curQty;
              restoredMissingKotItem = true;
              if (matchIdx >= 0) {
                nextOrders[matchIdx] = { ...nextOrders[matchIdx], qty: Number(nextOrders[matchIdx].qty || 1) + missingDiff };
              } else {
                nextOrders.push({
                  id: kotSample.id,
                  name: kotSample.name,
                  price: Number(kotSample.price || 0),
                  qty: missingDiff,
                  notes: kotSample.notes,
                  station: kotSample.station || 'main',
                  completed: Boolean(kotSample.completed),
                  itemStatus: kotSample.itemStatus || 'pending',
                });
              }
            }
          }
        }
        const computedOrdersSum = nextOrders.reduce((s, it) => s + (Number(it?.price || 0) * Number(it?.qty || 1)), 0);
        const nextBillTotal =
          !restoredMissingKotItem && typeof body.billTotal === 'number'
            ? body.billTotal
            : computedOrdersSum;
        const hasExtraArg = body.extraCharge !== undefined && body.extraCharge !== null;
        const resolvedExtra = hasExtraArg ? Math.max(0, Number(body.extraCharge) || 0) : (t.extraCharge || 0);
        const resolvedReason = hasExtraArg
          ? (resolvedExtra > 0 ? String(body.extraChargeReason || '').trim() || undefined : undefined)
          : t.extraChargeReason;
        const existingBilledOcc = Number(t.occupiedSince || 0);
        const billedSettledAt = Number(t.lastSettledAt || 0);
        const preservedBilledOcc = existingBilledOcc > 0 && existingBilledOcc > billedSettledAt
          ? existingBilledOcc
          : Math.max(now, billedSettledAt > 0 ? billedSettledAt + 1000 : 0);
        updatedTable = {
          ...t,
          status: 'billed',
          isPaid: false,
          lastInvoiceId: body.invoiceId || body.dailyInvoiceNumber || t.lastInvoiceId,
          occupiedSince: preservedBilledOcc,
          billedAt: now,
          tempBillPrintedTotal: Math.max(resolveCurrentSittingTempBillTotal(t), Number(nextBillTotal || 0)),
          tempBillPrintedAt: now,
          tempBillPrintedBy: String(body.cashier || t.tempBillPrintedBy || t.server || 'Cashier'),
          tempBillPrintCount: Number(t.tempBillPrintCount || 0) + 1,
          orders: nextOrders,
          billTotal: nextBillTotal,
          extraCharge: resolvedExtra > 0 ? resolvedExtra : undefined,
          extraChargeReason: resolvedReason,
          ordersUpdatedAt: Array.isArray(body.orders) ? now : (t.ordersUpdatedAt || now),
        };
        return updatedTable;
      });
      if (!updatedTable) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Table not found on Master server' }));
        return;
      }
      const dayStart = getEffectiveOperationalDayStartAt();
      if (!serverState.invoiceSequenceState || Math.abs(Number(serverState.invoiceSequenceState.dayStartAt || 0) - dayStart) > 600000) {
        serverState.invoiceSequenceState = { dayStartAt: dayStart, lastSeq: 0, lastPendingSeq: 0, pendingByTableId: {} };
      }
      const reqSeqBill = Number(body.seq || 0);
      const billAlloc = allocateServerUnifiedOrderSeq({
        ownerKey: tableId,
        requestedSeq: reqSeqBill > 0 && reqSeqBill < 10000 ? reqSeqBill : 0,
        isFinalSettlement: false,
      });
      if (updatedTable && billAlloc && billAlloc.dailyInvoiceNumber) {
        updatedTable.lastInvoiceId = billAlloc.dailyInvoiceNumber;
        serverState.tables = serverState.tables.map((t) => (t && t.id === tableId ? updatedTable : t));
      }
      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: true,
        includeKitchenConsumption: false,
        senderId: 'POS_MARK_BILLED',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        table: updatedTable,
        timestamp: now,
        state: buildLeanBroadcastState(serverState, { includeInvoices: false, includeTickets: true, includeKitchenConsumption: false }),
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/pos/mark-billed error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic Table Move / Transfer (relocates KOTs, orders, and pending seq & vacates source atomically)
  if (url.pathname === '/api/pos/move-table' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const fromTableId = String(body?.fromTableId || '').trim();
      const toTableId = String(body?.toTableId || '').trim();
      if (!fromTableId || !toTableId || fromTableId === toTableId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Missing or identical fromTableId/toTableId' }));
        return;
      }
      if (!Array.isArray(serverState.tables)) serverState.tables = [];
      const fromTable = serverState.tables.find((t) => t && t.id === fromTableId);
      const toTable = serverState.tables.find((t) => t && t.id === toTableId);
      if (!fromTable || !toTable) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Source or destination table not found' }));
        return;
      }

      const activeTks = (Array.isArray(serverState.tickets) ? serverState.tickets : []).filter(
        (tk) => tk && !tk.isSettled && !isCancelOrMinusTicket(tk)
      );
      const reqTicketIds = new Set(Array.isArray(body?.ticketIds) ? body.ticketIds.map(String) : []);
      const alreadyMovedToDst = activeTks.some(
        (tk) => tk.tableId === toTableId && (tk.movedFromTableId === fromTableId || reqTicketIds.has(tk.id))
      );

      if ((toTable.status === 'occupied' || toTable.status === 'billed') && !alreadyMovedToDst) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, conflict: true, error: `Destination table ${toTable.name} is already occupied` }));
        return;
      }

      const serverMoveNow = Math.max(
        Date.now(),
        Number(body?.movedAt || 0),
        Number(fromTable.ordersUpdatedAt || 0) + 1,
        Number(fromTable.occupiedSince || 0) + 1,
        Number(toTable.lastSettledAt || 0) + 1
      );
      const cleanNote = String(body?.note || '').trim();
      const movedBy = String(body?.movedBy || fromTable.server || 'Staff').trim();
      const movedByRole = String(body?.movedByRole || 'Staff').trim();
      const moveBannerNote = cleanNote ? `[Moved from ${fromTable.name}: ${cleanNote}]` : `[Moved from ${fromTable.name}]`;

      const movedTickets = [];
      if (Array.isArray(serverState.tickets)) {
        serverState.tickets = serverState.tickets.map((tk) => {
          if (!tk || tk.isSettled) return tk;
          if (tk.tableId === fromTableId || (reqTicketIds.has(tk.id) && tk.tableId === toTableId)) {
            const prevNotes = String(tk.notes || '').trim();
            const hasBanner = prevNotes.includes(`[Moved from ${fromTable.name}`);
            const nextNotes = hasBanner ? prevNotes : (prevNotes ? `${prevNotes} • ${moveBannerNote}` : moveBannerNote);
            const nextTk = {
              ...tk,
              tableId: toTableId,
              tableName: `${toTable.name} (from ${fromTable.name})`,
              notes: nextNotes,
              lastMovedAt: Math.max(Number(tk.lastMovedAt || 0), serverMoveNow),
              movedFromTableId: fromTableId,
            };
            movedTickets.push(nextTk);
            return nextTk;
          }
          return tk;
        });
      }

      const sourceHasLiveState =
        fromTable.status === 'occupied' ||
        fromTable.status === 'billed' ||
        (Array.isArray(fromTable.orders) && fromTable.orders.length > 0);
      const effectiveOrders = sourceHasLiveState && Array.isArray(fromTable.orders) && fromTable.orders.length > 0
        ? fromTable.orders.map((o) => ({ ...o }))
        : Array.isArray(body?.orders) && body.orders.length > 0
          ? body.orders.map((o) => ({ ...o }))
          : (Array.isArray(toTable.orders) ? toTable.orders : []);
      const ordersSum = effectiveOrders.reduce((s, it) => s + Number(it?.price || 0) * Number(it?.qty || 1), 0);
      const ticketsSum = movedTickets.reduce(
        (sum, tk) => sum + (Array.isArray(tk.items) ? tk.items.reduce((s, it) => s + Number(it?.price || 0) * Number(it?.qty || 1), 0) : 0),
        0
      );
      const effectiveTotal = Math.max(
        sourceHasLiveState ? Number(fromTable.billTotal || 0) : 0,
        Number(body?.billTotal || 0),
        Number(toTable.billTotal || 0),
        ordersSum,
        ticketsSum
      );
      const nextDstStatus = sourceHasLiveState
        ? (fromTable.status === 'billed' ? 'billed' : 'occupied')
        : (toTable.status === 'billed' ? 'billed' : 'occupied');
      const dstOccBase = Number(
        (sourceHasLiveState ? fromTable.occupiedSince : 0) ||
        toTable.occupiedSince ||
        body?.occupiedSince ||
        serverMoveNow
      );
      const safeDstOcc = Math.max(dstOccBase, Number(toTable.lastSettledAt || 0) + 1);

      serverState.tables = serverState.tables.map((t) => {
        if (!t) return t;
        if (t.id === toTableId) {
          return {
            ...t,
            status: nextDstStatus,
            billTotal: effectiveTotal,
            orders: effectiveOrders,
            ordersUpdatedAt: Math.max(Number(t.ordersUpdatedAt || 0), serverMoveNow),
            server: (sourceHasLiveState ? fromTable.server : undefined) || t.server || movedBy,
            serverId: (sourceHasLiveState ? fromTable.serverId : undefined) || t.serverId,
            isPaid: false,
            lastInvoiceId: (sourceHasLiveState ? fromTable.lastInvoiceId : undefined) || t.lastInvoiceId,
            billedAt: nextDstStatus === 'billed' ? (fromTable.billedAt || t.billedAt || serverMoveNow) : undefined,
            occupiedSince: safeDstOcc,
            reservationId: (sourceHasLiveState ? fromTable.reservationId : undefined) || t.reservationId,
            waiterPaymentCollection: (sourceHasLiveState ? fromTable.waiterPaymentCollection : undefined) ?? t.waiterPaymentCollection,
            lastMoveNote: cleanNote || t.lastMoveNote || undefined,
            lastMovedFrom: fromTable.name,
            lastMovedAt: serverMoveNow,
            lastMovedBy: movedBy,
          };
        }
        if (t.id === fromTableId) {
          return {
            ...t,
            status: 'available',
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
            lastSettledAt: Math.max(Number(t.lastSettledAt || 0), serverMoveNow),
            reservationId: undefined,
            waiterPaymentCollection: null,
            lastMoveNote: undefined,
            lastMovedFrom: undefined,
            lastMovedAt: serverMoveNow,
            lastMovedBy: undefined,
          };
        }
        if (t.mergedInto === fromTableId) {
          return { ...t, mergedInto: toTableId };
        }
        return t;
      });

      const pMap = serverState.invoiceSequenceState?.pendingByTableId;
      if (pMap && typeof pMap === 'object') {
        const movedTicketSeq = movedTickets
          .map((tk) => Number(tk?.unifiedOrderSeq || 0))
          .find((n) => n > 0 && n < 10000);
        const transferredSeq = Number(pMap[fromTableId] || movedTicketSeq || 0);
        if (transferredSeq > 0 && (!pMap[toTableId] || toTable.status === 'available')) {
          pMap[toTableId] = transferredSeq;
        }
        if (pMap[fromTableId]) delete pMap[fromTableId];
      }

      if (!Array.isArray(serverState.tableMoveLogs)) serverState.tableMoveLogs = [];
      const incomingLog = body?.moveLog && typeof body.moveLog === 'object' ? body.moveLog : null;
      const logId = incomingLog?.id || `tmove_${serverMoveNow}_${Math.random().toString(36).substring(2, 6)}`;
      if (!serverState.tableMoveLogs.some((l) => l && l.id === logId)) {
        const nextLog = {
          ...(incomingLog || {}),
          id: logId,
          fromTableId,
          fromTableName: fromTable.name,
          fromFloor: fromTable.floor || fromTable.zone || incomingLog?.fromFloor || 'Ground Floor',
          toTableId,
          toTableName: toTable.name,
          toFloor: toTable.floor || toTable.zone || incomingLog?.toFloor || 'Ground Floor',
          note: cleanNote || incomingLog?.note || 'Table shifted',
          movedBy,
          movedByRole,
          server: fromTable.server || movedBy,
          activeTicketsCount: movedTickets.length || Number(incomingLog?.activeTicketsCount || 0),
          ticketIds: movedTickets.length > 0 ? movedTickets.map((tk) => tk.id) : (incomingLog?.ticketIds || []),
          itemsCount: effectiveOrders.reduce((s, it) => s + Number(it?.qty || 1), 0),
          billTotal: effectiveTotal,
          timestamp: serverMoveNow,
        };
        serverState.tableMoveLogs = [nextLog, ...serverState.tableMoveLogs].slice(0, 1500);
        if (body?.moveAlert && typeof body.moveAlert === 'object') {
          serverState.lastTableMoveAlert = body.moveAlert;
        }
      }

      serverState.lastUpdated = serverMoveNow;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: true,
        includeKitchenConsumption: false,
        senderId: 'POS_MOVE_TABLE',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();

      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        fromTableId,
        toTableId,
        movedAt: serverMoveNow,
        movedTicketsCount: movedTickets.length,
        timestamp: serverMoveNow,
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/pos/move-table error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic Pending Takeaway Create / Update / Cancel (synced cleanly across all POS terminals)
  if (url.pathname === '/api/pos/pending-takeaway' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const action = String(body?.action || 'upsert').toLowerCase();
      const now = Date.now();
      if (!Array.isArray(serverState.pendingTakeaways)) serverState.pendingTakeaways = [];

      if (action === 'cancel') {
        const targetId = String(body?.id || '').trim();
        if (!targetId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Missing pending takeaway id' }));
          return;
        }
        const existing = serverState.pendingTakeaways.find((p) => p && p.id === targetId);
        const linkedIds = new Set(Array.isArray(existing?.ticketIds) ? existing.ticketIds : []);
        if (existing) {
          serverState.pendingTakeaways = serverState.pendingTakeaways.map((p) =>
            p && p.id === targetId
              ? { ...p, status: 'cancelled', updatedAt: Math.max(now, Number(p.updatedAt || 0) + 1) }
              : p
          );
        } else {
          // Record a cancelled tombstone even when cancelling a self-healed orphan TW-* KOT so it can never resurrect
          serverState.pendingTakeaways = [
            ...serverState.pendingTakeaways,
            {
              id: targetId,
              customerName: String(body?.customerName || 'Takeaway'),
              items: [],
              subTotal: 0,
              discount: 0,
              tax: 0,
              total: 0,
              status: 'cancelled',
              hasKotSent: true,
              isBillPrinted: false,
              ticketIds: [],
              createdAt: now,
              updatedAt: now,
            },
          ];
        }
        const removedTicketIds = [];
        if (Array.isArray(serverState.tickets)) {
          serverState.tickets = serverState.tickets.filter((tk) => {
            if (!tk) return false;
            if (!tk.isSettled && (tk.tableId === targetId || linkedIds.has(tk.id))) {
              removedTicketIds.push(tk.id);
              return false;
            }
            return true;
          });
        }
        if (removedTicketIds.length > 0) {
          serverState.deletedTicketIds = Array.from(new Set([...(serverState.deletedTicketIds || []), ...removedTicketIds])).slice(-500);
        }
        if (serverState.invoiceSequenceState?.pendingByTableId?.[targetId]) {
          delete serverState.invoiceSequenceState.pendingByTableId[targetId];
        }
      } else {
        const entry = body && body.entry && typeof body.entry === 'object' ? body.entry : body;
        const targetId = String(entry?.id || '').trim();
        const customerName = String(entry?.customerName || '').trim();
        if (!targetId || !customerName) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Missing id or customerName for pending takeaway' }));
          return;
        }
        const existing = serverState.pendingTakeaways.find((p) => p && p.id === targetId);
        if (existing && (existing.status === 'settled' || existing.status === 'cancelled')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, entry: existing, timestamp: now, state: serverState }));
          return;
        }
        const mergedTicketIds = Array.from(new Set([
          ...(Array.isArray(existing?.ticketIds) ? existing.ticketIds : []),
          ...(Array.isArray(entry.ticketIds) ? entry.ticketIds : []),
        ].filter(Boolean)));
        const nextEntry = {
          ...(existing || {}),
          ...entry,
          id: targetId,
          customerName,
          items: Array.isArray(entry.items) ? entry.items.map((i) => ({ ...i })) : (existing?.items || []),
          hasKotSent: Boolean(entry.hasKotSent || existing?.hasKotSent),
          isBillPrinted: Boolean(entry.isBillPrinted || existing?.isBillPrinted),
          pendingBillId: entry.pendingBillId || existing?.pendingBillId,
          ticketIds: mergedTicketIds,
          createdAt: Number(existing?.createdAt || entry.createdAt || now),
          updatedAt: Math.max(now, Number(existing?.updatedAt || 0) + 1),
        };
        const others = serverState.pendingTakeaways.filter((p) => p && p.id !== targetId);
        const active = [nextEntry, ...others].filter((p) => p.status !== 'settled' && p.status !== 'cancelled');
        const archived = [nextEntry, ...others]
          .filter((p) => p.status === 'settled' || p.status === 'cancelled')
          .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
          .slice(0, 80);
        serverState.pendingTakeaways = [...active, ...archived];

        if (entry.pendingBillId || Number(entry.pendingSeq || entry.orderSeq || 0) > 0) {
          const reqSeqTw = Number(entry.pendingSeq || entry.orderSeq || 0);
          const twCreatedAt = Number(entry.timePlaced || entry.createdAt || now);
          const dayStart = getEffectiveOperationalDayStartAt();
          if (twCreatedAt >= dayStart - 600000) {
            const twAlloc = allocateServerUnifiedOrderSeq({
              ownerKey: targetId,
              requestedSeq: reqSeqTw > 0 && reqSeqTw < 10000 ? reqSeqTw : 0,
              isFinalSettlement: false,
            });
            if (twAlloc && twAlloc.seq > 0) {
              nextEntry.orderSeq = twAlloc.seq;
              nextEntry.pendingSeq = twAlloc.seq;
              nextEntry.pendingBillId = twAlloc.dailyInvoiceNumber;
            }
          }
        }
      }

      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: true,
        includeKitchenConsumption: false,
        senderId: 'POS_PENDING_TAKEAWAY',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        timestamp: now,
        state: buildLeanBroadcastState(serverState, { includeInvoices: false, includeTickets: true, includeKitchenConsumption: false }),
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/pos/pending-takeaway error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Lightweight 2KB Atomic Invoice Edit endpoint: guarantees Admin/Cashier invoice edits persist & broadcast
  // immediately to ALL terminals (never dropped behind 5MB full-state WS/HTTP sync payloads!)
  if (url.pathname === '/api/pos/update-invoice' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const inc = body && body.invoice && typeof body.invoice === 'object' ? body.invoice : body;
      const invId = String(inc?.id || '').trim();
      if (!invId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Missing invoice id' }));
        return;
      }
      if (!Array.isArray(serverState.invoices)) serverState.invoices = [];
      const idx = serverState.invoices.findIndex((i) => i && i.id === invId);
      if (idx === -1) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Invoice not found on server' }));
        return;
      }
      const prev = serverState.invoices[idx];
      const closedShifts = Array.isArray(serverState.shifts)
        ? serverState.shifts.filter((s) => s && s.status !== 'open')
        : [];
      const closedSh = prev.shiftId
        ? closedShifts.find((s) => s.id === prev.shiftId) || null
        : null;
      if (closedSh) {
        const financialMutated =
          (inc.status && inc.status !== prev.status && (inc.status === 'voided' || inc.status === 'refunded')) ||
          Math.round(Number(inc.total ?? prev.total ?? 0)) !== Math.round(Number(prev.total ?? 0)) ||
          Math.round(Number(inc.discount ?? prev.discount ?? 0)) !== Math.round(Number(prev.discount ?? 0)) ||
          (Array.isArray(inc.items) && JSON.stringify(inc.items) !== JSON.stringify(prev.items || []));
        if (financialMutated && inc.closedShiftOverrideAuthorized !== true) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: `Closed shift ${closedSh.id} invoice requires Master Admin override` }));
          return;
        }
      }
      const prevIsUnpaid = prev.isUnpaidBill === true || prev.status === 'unpaid';
      const incIsUnpaid = inc.isUnpaidBill === true || inc.status === 'unpaid';
      const prevIsPaid = !prevIsUnpaid && prev.status !== 'voided' && prev.status !== 'refunded';
      if (prevIsPaid && incIsUnpaid) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Cannot downgrade paid invoice to unpaid' }));
        return;
      }
      const now = Date.now();
      const mergedInv = {
        ...prev,
        ...inc,
        id: invId,
        updatedAt: Math.max(now, Number(prev.updatedAt || 0) + 1, Number(inc.updatedAt || 0)),
      };
      const nextInvoices = serverState.invoices.slice();
      nextInvoices[idx] = mergedInv;
      serverState.invoices = sortInvoicesNewestFirst(sanitizeInvoicesCashierRoleLabels(nextInvoices));
      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: true,
        includeTickets: false,
        includeKitchenConsumption: false,
        senderId: 'POS_UPDATE_INVOICE',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ success: true, invoice: mergedInv, timestamp: now }));
    } catch (err) {
      console.error('[Sultan Hub] /api/pos/update-invoice error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Lightweight Atomic Inventory & Stock-Movement Sync endpoint (2-10KB):
  // Guarantees Store Keeper GRN Stock-In, Add SKU, Edit, Stock-Out/Usage, and Delete persist & broadcast
  // immediately across ALL terminals even during peak dinner rush (never dropped behind 5MB full-state sync!)
  if (url.pathname === '/api/ops/inventory-sync' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const now = Date.now();
      if (!Array.isArray(serverState.inventory)) serverState.inventory = [];
      if (!Array.isArray(serverState.stockMovements)) serverState.stockMovements = [];
      if (!Array.isArray(serverState.deletedInventoryIds)) serverState.deletedInventoryIds = [];
      if (!Array.isArray(serverState.inventoryCategories)) serverState.inventoryCategories = [];

      const incomingDeleted = Array.isArray(body?.deletedIds) ? body.deletedIds.map((x) => String(x || '').trim()).filter(Boolean) : [];
      if (incomingDeleted.length > 0) {
        serverState.deletedInventoryIds = Array.from(new Set([...serverState.deletedInventoryIds, ...incomingDeleted])).slice(-2000);
      }
      const deletedInvSet = new Set(serverState.deletedInventoryIds);

      const incomingItems = Array.isArray(body?.items) ? body.items : [];
      const mergedInvResult = mergeInventoryWithNameLocDedup(serverState.inventory, incomingItems, deletedInvSet, serverState.deletedInventoryIds);
      serverState.inventory = mergedInvResult.inventory;
      serverState.deletedInventoryIds = mergedInvResult.deletedInventoryIds;

      const incomingMovements = Array.isArray(body?.movements) ? body.movements : [];
      if (incomingMovements.length > 0) {
        const mvMap = new Map();
        for (const m of serverState.stockMovements) {
          if (m && m.id) mvMap.set(m.id, m);
        }
        for (const m of incomingMovements) {
          if (m && m.id) mvMap.set(m.id, m);
        }
        serverState.stockMovements = Array.from(mvMap.values())
          .sort((a, b) => Number(b.at || b.timestamp || 0) - Number(a.at || a.timestamp || 0))
          .slice(0, 500);
      }

      const incomingChillerHandovers = Array.isArray(body?.chillerHandovers) ? body.chillerHandovers : [];
      if (incomingChillerHandovers.length > 0) {
        if (!Array.isArray(serverState.chillerHandovers)) serverState.chillerHandovers = [];
        const chMap = new Map();
        for (const h of serverState.chillerHandovers) {
          if (h && h.id) chMap.set(h.id, h);
        }
        for (const h of incomingChillerHandovers) {
          if (h && h.id) chMap.set(h.id, h);
        }
        serverState.chillerHandovers = Array.from(chMap.values())
          .sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
          .slice(0, 150);
      }

      const incomingCats = Array.isArray(body?.categories) ? body.categories : [];
      if (incomingCats.length > 0) {
        const seenCat = new Set(serverState.inventoryCategories.map((c) => String(c || '').trim().toLowerCase()));
        for (const c of incomingCats) {
          const clean = String(c || '').trim();
          if (clean && !seenCat.has(clean.toLowerCase())) {
            seenCat.add(clean.toLowerCase());
            serverState.inventoryCategories.push(clean);
          }
        }
      }

      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: false,
        includeKitchenConsumption: false,
        senderId: 'OPS_INVENTORY_SYNC',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        inventoryCount: serverState.inventory.length,
        movementsCount: serverState.stockMovements.length,
        chillerHandoversCount: Array.isArray(serverState.chillerHandovers) ? serverState.chillerHandovers.length : 0,
        timestamp: now,
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/ops/inventory-sync error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic Kitchen & Juice Bar Handover Sync endpoint (lightweight ~2-5KB write):
  // Guarantees Kitchen/Juice handover drafts, issues, top-ups, returns, approvals, manual usage & cash
  // persist immediately to disk and broadcast across all PCs/tablets without ever being overwritten by stale peers!
  if (url.pathname === '/api/ops/kitchen-handover-sync' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const now = Date.now();
      if (!Array.isArray(serverState.kitchenSessions)) serverState.kitchenSessions = [];
      if (!Array.isArray(serverState.kitchenManualUsage)) serverState.kitchenManualUsage = [];
      if (!Array.isArray(serverState.kitchenCash)) serverState.kitchenCash = [];
      if (!Array.isArray(serverState.inventory)) serverState.inventory = [];
      if (!Array.isArray(serverState.stockMovements)) serverState.stockMovements = [];
      if (!Array.isArray(serverState.deletedInventoryIds)) serverState.deletedInventoryIds = [];
      const delRecSet = new Set(Array.isArray(serverState.deletedRecordIds) ? serverState.deletedRecordIds : []);

      const incomingSessions = Array.isArray(body?.sessions) ? body.sessions : [];
      if (incomingSessions.length > 0) {
        serverState.kitchenSessions = mergeKitchenSessionsSafely(serverState.kitchenSessions, incomingSessions, delRecSet);
      }

      const incomingManual = Array.isArray(body?.manualUsage) ? body.manualUsage : [];
      if (incomingManual.length > 0) {
        const muMap = new Map();
        for (const c of serverState.kitchenManualUsage) { if (c && c.id && !delRecSet.has(c.id)) muMap.set(c.id, c); }
        for (const inc of incomingManual) { if (inc && inc.id && !delRecSet.has(inc.id)) muMap.set(inc.id, inc); }
        serverState.kitchenManualUsage = Array.from(muMap.values())
          .sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
          .slice(0, 600);
      }

      const incomingCash = Array.isArray(body?.kitchenCash) ? body.kitchenCash : [];
      if (incomingCash.length > 0) {
        const kcMap = new Map();
        for (const c of serverState.kitchenCash) { if (c && c.id && !delRecSet.has(c.id)) kcMap.set(c.id, c); }
        for (const inc of incomingCash) { if (inc && inc.id && !delRecSet.has(inc.id)) kcMap.set(inc.id, inc); }
        serverState.kitchenCash = Array.from(kcMap.values())
          .sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
          .slice(0, 400);
      }

      const incomingItems = Array.isArray(body?.inventoryItems) ? body.inventoryItems : [];
      if (incomingItems.length > 0) {
        const deletedInvSet = new Set(serverState.deletedInventoryIds);
        const mergedInv = mergeInventoryWithNameLocDedup(serverState.inventory, incomingItems, deletedInvSet, serverState.deletedInventoryIds);
        serverState.inventory = mergedInv.inventory;
        serverState.deletedInventoryIds = mergedInv.deletedInventoryIds;
      }

      const incomingMovements = Array.isArray(body?.stockMovements) ? body.stockMovements : [];
      if (incomingMovements.length > 0) {
        const mvMap = new Map();
        for (const m of serverState.stockMovements) { if (m && m.id) mvMap.set(m.id, m); }
        for (const m of incomingMovements) { if (m && m.id) mvMap.set(m.id, m); }
        serverState.stockMovements = Array.from(mvMap.values())
          .sort((a, b) => Number(b.at || b.timestamp || 0) - Number(a.at || a.timestamp || 0))
          .slice(0, 500);
      }

      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: false,
        includeKitchenConsumption: false,
        senderId: 'OPS_KITCHEN_HANDOVER_SYNC',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        sessionsCount: serverState.kitchenSessions.length,
        manualUsageCount: serverState.kitchenManualUsage.length,
        kitchenCashCount: serverState.kitchenCash.length,
        timestamp: now,
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/ops/kitchen-handover-sync error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic Supplier, Purchase Order & Supplier Payment (Khata) Sync endpoint (lightweight ~2-6KB write):
  // Guarantees supplier creation/edits, PO bills, payments, expenses & deletion tombstones persist immediately
  // on Master Server and broadcast across all PCs/tablets without waiting on full sync or stale overwrites!
  if (url.pathname === '/api/ops/supplier-sync' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const now = Date.now();
      if (!Array.isArray(serverState.suppliers)) serverState.suppliers = [];
      if (!Array.isArray(serverState.purchaseOrders)) serverState.purchaseOrders = [];
      if (!Array.isArray(serverState.supplierPayments)) serverState.supplierPayments = [];
      if (!Array.isArray(serverState.expenses)) serverState.expenses = [];
      if (!Array.isArray(serverState.inventory)) serverState.inventory = [];
      if (!Array.isArray(serverState.stockMovements)) serverState.stockMovements = [];
      if (!Array.isArray(serverState.deletedRecordIds)) serverState.deletedRecordIds = [];
      if (!Array.isArray(serverState.deletedInventoryIds)) serverState.deletedInventoryIds = [];

      const incomingDeleted = Array.isArray(body?.deletedRecordIds) ? body.deletedRecordIds : [];
      if (incomingDeleted.length > 0) {
        serverState.deletedRecordIds = Array.from(
          new Set([...serverState.deletedRecordIds, ...incomingDeleted.map((x) => String(x || '').trim()).filter(Boolean)])
        ).slice(-1200);
      }
      const delRecSet = new Set(serverState.deletedRecordIds);

      const getRecTs = (r) => Number(r?.updatedAt || r?.paidAt || r?.deliveryDate || r?.orderDate || r?.at || r?.createdAt || 0);
      const mergeCollection = (currArr, incArr, sortDesc) => {
        const map = new Map();
        for (const c of currArr) {
          if (c && c.id && !delRecSet.has(c.id)) map.set(c.id, c);
        }
        for (const inc of incArr) {
          if (!inc || !inc.id || delRecSet.has(inc.id)) continue;
          const prev = map.get(inc.id);
          if (!prev || getRecTs(inc) >= getRecTs(prev)) {
            map.set(inc.id, { ...(prev || {}), ...inc });
          }
        }
        const merged = Array.from(map.values());
        if (sortDesc) merged.sort((a, b) => getRecTs(b) - getRecTs(a));
        return merged;
      };

      const incomingSuppliers = Array.isArray(body?.suppliers) ? body.suppliers : [];
      if (incomingSuppliers.length > 0 || incomingDeleted.length > 0) {
        serverState.suppliers = mergeCollection(serverState.suppliers, incomingSuppliers, false);
      }

      const incomingPOs = Array.isArray(body?.purchaseOrders) ? body.purchaseOrders : [];
      if (incomingPOs.length > 0 || incomingDeleted.length > 0) {
        serverState.purchaseOrders = mergeCollection(serverState.purchaseOrders, incomingPOs, true);
      }

      const incomingPayments = Array.isArray(body?.supplierPayments) ? body.supplierPayments : [];
      if (incomingPayments.length > 0 || incomingDeleted.length > 0) {
        serverState.supplierPayments = mergeCollection(serverState.supplierPayments, incomingPayments, true);
      }

      const incomingExpenses = Array.isArray(body?.expenses) ? body.expenses : [];
      if (incomingExpenses.length > 0 || incomingDeleted.length > 0) {
        serverState.expenses = mergeCollection(serverState.expenses, incomingExpenses, true);
      }

      const incomingItems = Array.isArray(body?.inventoryItems) ? body.inventoryItems : [];
      if (incomingItems.length > 0) {
        const deletedInvSet = new Set(serverState.deletedInventoryIds);
        const mergedInv = mergeInventoryWithNameLocDedup(serverState.inventory, incomingItems, deletedInvSet, serverState.deletedInventoryIds);
        serverState.inventory = mergedInv.inventory;
        serverState.deletedInventoryIds = mergedInv.deletedInventoryIds;
      }

      const incomingMovements = Array.isArray(body?.stockMovements) ? body.stockMovements : [];
      if (incomingMovements.length > 0) {
        const mvMap = new Map();
        for (const m of serverState.stockMovements) { if (m && m.id) mvMap.set(m.id, m); }
        for (const m of incomingMovements) { if (m && m.id) mvMap.set(m.id, m); }
        serverState.stockMovements = Array.from(mvMap.values())
          .sort((a, b) => Number(b.at || b.timestamp || 0) - Number(a.at || a.timestamp || 0))
          .slice(0, 500);
      }

      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: false,
        includeKitchenConsumption: false,
        senderId: 'OPS_SUPPLIER_SYNC',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        suppliersCount: serverState.suppliers.length,
        purchaseOrdersCount: serverState.purchaseOrders.length,
        supplierPaymentsCount: serverState.supplierPayments.length,
        timestamp: now,
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/ops/supplier-sync error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic Staff Add / Edit / Delete endpoint (lightweight ~1-2KB write with permanent deletion tombstones!)
  // Guarantees staff creation, role/PIN updates, and deletions persist immediately on Master Server & broadcast to ALL PCs/Tablets!
  if (url.pathname === '/api/admin/staff-sync' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const now = Date.now();
      const action = String(body?.action || 'upsert').trim().toLowerCase();
      if (!Array.isArray(serverState.staff)) serverState.staff = [...(INITIAL_STATE.staff || [])];
      if (!Array.isArray(serverState.deletedRecordIds)) serverState.deletedRecordIds = [];

      if (action === 'delete') {
        const rawIds = [
          ...(body?.staffId ? [body.staffId] : []),
          ...(Array.isArray(body?.deletedIds) ? body.deletedIds : []),
        ]
          .map((x) => String(x || '').trim())
          .filter((id) => Boolean(id) && id !== 'st-master');
        if (rawIds.length === 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Missing valid staffId to delete (st-master is protected)' }));
          return;
        }
        const delSet = new Set(rawIds);
        serverState.deletedRecordIds = Array.from(new Set([...serverState.deletedRecordIds, ...rawIds])).slice(-2000);
        serverState.staff = serverState.staff.filter((s) => s && s.id && !delSet.has(s.id));
        if (Array.isArray(serverState.activeStaffSessions)) {
          serverState.activeStaffSessions = serverState.activeStaffSessions.filter(
            (sess) => sess && !delSet.has(String(sess.staffId || ''))
          );
        }
        serverState.lastUpdated = now;
        lastStateFingerprint = computeStateFingerprint(serverState);
        persistState({ critical: true });
        scheduleCoalescedStateBroadcast({
          includeInvoices: false,
          includeTickets: false,
          includeKitchenConsumption: false,
          senderId: 'ADMIN_STAFF_DELETE',
        });
        pushStateToLanPeers();
        pushToFirestoreCloud();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          action: 'delete',
          deletedIds: rawIds,
          staffCount: serverState.staff.length,
          staff: serverState.staff,
          deletedRecordIds: serverState.deletedRecordIds,
          timestamp: now,
        }));
        return;
      }

      const incomingMembers = [
        ...(body?.member && typeof body.member === 'object' ? [body.member] : []),
        ...(Array.isArray(body?.members) ? body.members : []),
      ].filter((m) => m && typeof m === 'object' && String(m.id || '').trim());

      if (incomingMembers.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Missing staff member payload' }));
        return;
      }

      const upsertedIds = new Set(incomingMembers.map((m) => String(m.id).trim()));
      // If an ID is explicitly upserted, ensure it is not blocked by an older tombstone
      serverState.deletedRecordIds = serverState.deletedRecordIds.filter((id) => !upsertedIds.has(String(id || '')));

      const sMap = new Map();
      for (const curr of serverState.staff) {
        if (curr && curr.id) sMap.set(curr.id, curr);
      }
      for (const inc of incomingMembers) {
        const sid = String(inc.id).trim();
        const prev = sMap.get(sid);
        const revokedAccess = sid !== 'st-master' && inc.hasSystemAccess === false;
        sMap.set(sid, {
          ...(prev || {}),
          ...inc,
          id: sid,
          ...(revokedAccess ? { hasSystemAccess: false, username: '', pin: '' } : {}),
          updatedAt: Math.max(Number(inc.updatedAt || 0), now),
        });
        if (revokedAccess && Array.isArray(serverState.activeStaffSessions)) {
          serverState.activeStaffSessions = serverState.activeStaffSessions.filter(
            (sess) => sess && String(sess.staffId || '') !== sid
          );
        }
      }
      serverState.staff = Array.from(sMap.values());
      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: false,
        includeTickets: false,
        includeKitchenConsumption: false,
        senderId: 'ADMIN_STAFF_UPSERT',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        action: 'upsert',
        staffCount: serverState.staff.length,
        staff: serverState.staff,
        deletedRecordIds: serverState.deletedRecordIds,
        timestamp: now,
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/admin/staff-sync error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic Table Release / Cancellation (releases table cleanly without billing & prevents stale terminal ping-pong)
  if (url.pathname === '/api/pos/release-table' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const tableId = String(body?.tableId || '').trim();
      if (!tableId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Missing tableId' }));
        return;
      }
      const now = Date.now();
      const tbl = Array.isArray(serverState.tables) ? serverState.tables.find((t) => t && t.id === tableId) : null;
      const releaseTs = Math.max(
        now,
        Number(tbl?.lastSettledAt || 0) + 1,
        Number(tbl?.billedAt || 0) + 1,
        Number(tbl?.ordersUpdatedAt || 0) + 1,
        Number(tbl?.occupiedSince || 0) + 1
      );
      if (Array.isArray(serverState.tables)) {
        serverState.tables = serverState.tables.map((t) =>
          t && t.id === tableId
            ? {
                ...t,
                status: 'available',
                billTotal: 0,
                orders: [],
                extraCharge: undefined,
                extraChargeReason: undefined,
                isPaid: false,
                server: undefined,
                serverId: undefined,
                lastInvoiceId: undefined,
                occupiedSince: undefined,
                billedAt: undefined,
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
                lastMovedAt: undefined,
                lastMovedBy: undefined,
                lastSettledAt: releaseTs,
              }
            : t
        );
      }
      const removedTicketIds = [];
      if (Array.isArray(serverState.tickets)) {
        serverState.tickets = serverState.tickets.filter((tk) => {
          if (tk && !tk.isSettled && tk.tableId === tableId) {
            removedTicketIds.push(tk.id);
            return false;
          }
          return true;
        });
      }
      if (removedTicketIds.length > 0) {
        serverState.deletedTicketIds = Array.from(
          new Set([...(Array.isArray(serverState.deletedTicketIds) ? serverState.deletedTicketIds : []), ...removedTicketIds])
        ).slice(-400);
      }
      if (serverState.invoiceSequenceState?.pendingByTableId?.[tableId]) {
        delete serverState.invoiceSequenceState.pendingByTableId[tableId];
      }
      serverState.lastUpdated = releaseTs;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState();
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        senderId: 'POS_RELEASE_TABLE',
        timestamp: releaseTs,
        state: buildLeanBroadcastState(serverState, {
          includeInvoices: false,
          includeTickets: true,
          includeKitchenConsumption: false,
        }),
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ success: true, timestamp: releaseTs }));
    } catch (err) {
      console.error('[Sultan Hub] /api/pos/release-table error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Atomic Bill Settlement & Invoice Persistence (saves invoice, settles table tickets, clears pending/table state)
  if (url.pathname === '/api/pos/settle-bill' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const invoice = body && body.invoice && typeof body.invoice === 'object' ? body.invoice : null;
      const tableId = body && body.tableId ? String(body.tableId) : (invoice?.tableId ? String(invoice.tableId) : '');
      const pendingTakeawayIdEarly = body && body.pendingTakeawayId ? String(body.pendingTakeawayId).trim() : '';
      const isSplitBill = Boolean(body?.isSplitBill || invoice?.isSplitBill);
      const splitRemainingOrders = Array.isArray(body?.remainingOrders) ? body.remainingOrders : null;
      const now = Date.now();

      // =========================================================================
      // PHASE 1 #1: ATOMIC DOUBLE-SETTLE TABLE / SITTING / HANDOVER LOCK
      // Prevents 2 cashiers settling the same table, pending takeaway, or waiter
      // handover simultaneously and creating duplicate paid invoices!
      // =========================================================================
      if (invoice && invoice.id && !isSplitBill) {
        if (!Array.isArray(serverState.invoices)) serverState.invoices = [];
        if (!Array.isArray(serverState.rejectedDuplicateInvoiceIds)) serverState.rejectedDuplicateInvoiceIds = [];
        const liveTableBeforeSettle = tableId && Array.isArray(serverState.tables)
          ? serverState.tables.find((t) => t && t.id === tableId)
          : null;
        const incomingOccupiedSince = Number(body?.tableOccupiedSince || invoice?.tableOccupiedSince || liveTableBeforeSettle?.occupiedSince || 0);
        const incomingWaiterPayId = String(body?.waiterPayId || invoice?.waiterPayId || '').trim();
        const incomingKots = new Set((Array.isArray(invoice.kotNumbers) ? invoice.kotNumbers : []).map((k) => String(k).trim()).filter(Boolean));
        const liveTwBefore = pendingTakeawayIdEarly && Array.isArray(serverState.pendingTakeaways)
          ? serverState.pendingTakeaways.find((p) => p && p.id === pendingTakeawayIdEarly)
          : null;

        let duplicateCanonical = null;
        let duplicateReason = '';

        // Check A: Duplicate waiterPayId handover
        if (incomingWaiterPayId) {
          const dupW = serverState.invoices.find((ex) =>
            ex && ex.id && ex.id !== invoice.id && ex.status !== 'voided' && ex.status !== 'refunded' &&
            String(ex.waiterPayId || '').trim() === incomingWaiterPayId
          );
          if (dupW) {
            duplicateCanonical = dupW;
            duplicateReason = `Waiter handover ${incomingWaiterPayId} already settled as ${dupW.dailyInvoiceNumber || dupW.id}`;
          }
        }

        // Check B: Pending takeaway already settled by another cashier
        if (!duplicateCanonical && liveTwBefore && liveTwBefore.status === 'settled' && liveTwBefore.settledInvoiceId && liveTwBefore.settledInvoiceId !== invoice.id) {
          const dupTw = serverState.invoices.find((ex) => ex && ex.id === liveTwBefore.settledInvoiceId && ex.status !== 'voided');
          if (dupTw) {
            duplicateCanonical = dupTw;
            duplicateReason = `Takeaway ${pendingTakeawayIdEarly} already settled as ${dupTw.dailyInvoiceNumber || dupTw.id}`;
          }
        }

        // Check C: Same table sitting duplicate lock (12h for exact same sitting occupiedSince/same-shift KOT,
        // 120s fallback when occupiedSince is absent) — NEVER blocks split bills, new sittings, direct POS bills, or moved tables!
        if (!duplicateCanonical && tableId) {
          const SAME_SITTING_DUP_WINDOW_MS = 12 * 60 * 60 * 1000;
          const tableAlreadyCleared = liveTableBeforeSettle &&
            liveTableBeforeSettle.status === 'available' &&
            (!Array.isArray(liveTableBeforeSettle.orders) || liveTableBeforeSettle.orders.length === 0);
          const activeUnsettledKotsOnServer = (Array.isArray(serverState.tickets) ? serverState.tickets : [])
            .filter((tk) => tk && !tk.isSettled && !isCancelOrMinusTicket(tk));
          const hasUnsettledMatchingIncomingKots = incomingKots.size > 0 && activeUnsettledKotsOnServer.some((tk) => {
            const tkSeqLabel = tk.unifiedOrderSeq ? `#${tk.unifiedOrderSeq}` : '';
            const tkInvLabel = tk.invoiceNumber ? String(tk.invoiceNumber).replace(/^INV-/i, '#') : '';
            return (tkSeqLabel && incomingKots.has(tkSeqLabel)) || (tkInvLabel && incomingKots.has(tkInvLabel));
          });
          const dupT = serverState.invoices.find((ex) => {
            if (!ex || !ex.id || ex.id === invoice.id) return false;
            if (ex.status === 'voided' || ex.status === 'refunded' || ex.isSplitBill) return false;
            if (String(ex.tableId || '') !== tableId) return false;
            const exTs = Number(ex.timeSettled || ex.timePlaced || 0);
            if (!exTs) return false;
            const ageMs = Math.abs(now - exTs);
            if (ageMs > SAME_SITTING_DUP_WINDOW_MS) return false;
            if (!tableAlreadyCleared && incomingOccupiedSince > exTs + 500) return false;
            const exOcc = Number(ex.tableOccupiedSince || 0);
            const sameExactOcc = exOcc > 0 && incomingOccupiedSince > 0 && exOcc === incomingOccupiedSince;
            const differentKnownSittings = exOcc > 0 && incomingOccupiedSince > 0 && exOcc !== incomingOccupiedSince;
            const exKots = Array.isArray(ex.kotNumbers) ? ex.kotNumbers.map((k) => String(k).trim()).filter(Boolean) : [];
            const sharesKot = incomingKots.size > 0 && exKots.some((k) => incomingKots.has(k));
            const disjointKots = incomingKots.size > 0 && exKots.length > 0 && !sharesKot;
            const sameShift =
              Boolean(ex.shiftId && invoice.shiftId && String(ex.shiftId) === String(invoice.shiftId)) ||
              (!ex.shiftId && !invoice.shiftId && ageMs <= SAME_SITTING_DUP_WINDOW_MS);

            // Beyond 120s (e.g., 13 mins later from stale tab/cart), ONLY block on indisputable same-sitting proof:
            // exact same millisecond tableOccupiedSince OR same-shift shared KOT with no live unsettled KOTs.
            if (ageMs > 120000) {
              if (sameExactOcc) return true;
              if (sameShift && sharesKot && !differentKnownSittings && !hasUnsettledMatchingIncomingKots) return true;
              return false;
            }

            const movedOntoAfterEx =
              (Number(liveTableBeforeSettle?.lastMovedAt || 0) > exTs) ||
              (Number(liveTableBeforeSettle?.ordersUpdatedAt || 0) > exTs) ||
              (Array.isArray(serverState.tableMoveLogs) && serverState.tableMoveLogs.some(
                (l) => l && l.toTableId === tableId && Number(l.timestamp || 0) > exTs
              )) ||
              activeUnsettledKotsOnServer.some(
                (tk) => tk.tableId === tableId && Number(tk.lastMovedAt || 0) > exTs
              );

            if (!sharesKot && !sameExactOcc && (movedOntoAfterEx || (differentKnownSittings && disjointKots) || hasUnsettledMatchingIncomingKots)) {
              return false;
            }

            const sameSittingTs = incomingOccupiedSince > 0 && (
              sameExactOcc ||
              (exOcc === 0 && exTs >= incomingOccupiedSince)
            );
            return tableAlreadyCleared || sameSittingTs || sharesKot;
          });
            if (dupT) {
              duplicateCanonical = dupT;
              duplicateReason = `Table ${invoice.tableName || tableId} already settled by ${dupT.cashier || dupT.server || 'Cashier'} as ${dupT.dailyInvoiceNumber || dupT.id}`;
            }
          }

          // Check D: Takeaway / Direct POS double-settle lock within 60s (same customer/table label, total, and item qty sum)
          if (!duplicateCanonical && !tableId) {
            const incLabel = String(invoice.tableName || invoice.customerName || invoice.orderType || '').trim().toLowerCase();
            const incTot = Math.round(Number(invoice.total || 0));
            const incQtySum = (Array.isArray(invoice.items) ? invoice.items : []).reduce((s, it) => s + Number(it?.qty || 1), 0);
            if (incLabel && incTot > 0 && incQtySum > 0) {
              const dupDirect = serverState.invoices.find((ex) => {
                if (!ex || !ex.id || ex.id === invoice.id || ex.status === 'voided' || ex.status === 'refunded' || ex.isSplitBill || ex.isUnpaidBill) return false;
                const exTs = Number(ex.timeSettled || ex.timePlaced || 0);
                if (!exTs || Math.abs(now - exTs) > 60000) return false;
                const exLabel = String(ex.tableName || ex.customerName || ex.orderType || '').trim().toLowerCase();
                const exTot = Math.round(Number(ex.total || 0));
                const exQtySum = (Array.isArray(ex.items) ? ex.items : []).reduce((s, it) => s + Number(it?.qty || 1), 0);
                return exLabel === incLabel && exTot === incTot && exQtySum === incQtySum;
              });
              if (dupDirect) {
                duplicateCanonical = dupDirect;
                duplicateReason = `Order (${invoice.tableName || invoice.customerName || 'Takeaway'}) already settled as ${dupDirect.dailyInvoiceNumber || dupDirect.id}`;
              }
            }
          }

        if (duplicateCanonical) {
          if (!serverState.rejectedDuplicateInvoiceIds.includes(String(invoice.id))) {
            serverState.rejectedDuplicateInvoiceIds = [...serverState.rejectedDuplicateInvoiceIds.slice(-399), String(invoice.id)];
          }
          appendSystemLogs({
            actorId: invoice.cashier || 'cashier',
            actorName: invoice.cashier || 'Cashier',
            actorRole: 'Cashier',
            category: 'SECURITY',
            action: 'DOUBLE_SETTLE_BLOCKED',
            severity: 'WARN',
            targetId: tableId || pendingTakeawayIdEarly || invoice.id,
            targetName: invoice.tableName || tableId || 'Bill',
            summary: `Blocked duplicate bill ${invoice.id} (Rs. ${Math.round(Number(invoice.total || 0))}) — ${duplicateReason}`,
          });
          persistState();
          console.warn(`[Sultan Hub][DoubleSettleLock] BLOCKED duplicate ${invoice.id} -> canonical ${duplicateCanonical.id} (${duplicateReason})`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            duplicateBlocked: true,
            rejectedInvoiceId: String(invoice.id),
            invoiceId: duplicateCanonical.id,
            invoice: duplicateCanonical,
            canonicalInvoice: duplicateCanonical,
            message: `Duplicate bill blocked: ${duplicateReason}`,
            timestamp: now,
            state: buildLeanBroadcastState(serverState, {
              includeInvoices: true,
              includeTickets: true,
              includeKitchenConsumption: false,
            }),
          }));
          return;
        }
      }

      const preSettleTable = tableId && Array.isArray(serverState.tables)
        ? serverState.tables.find((t) => t && t.id === tableId)
        : null;
      const preSettleTempBillTotal = Math.max(
        resolveCurrentSittingTempBillTotal(preSettleTable),
        Number(invoice?.tempBillPrintedTotal || 0),
        Number(body?.tempBillPrintedTotal || 0)
      );

      let savedAuthoritativeInvoice = null;
      if (invoice && invoice.id) {
        if (!Array.isArray(serverState.invoices)) serverState.invoices = [];
        // Authoritative Server Clock Guard: if client PC clock is skewed by >2 minutes (e.g. AM/PM mismatch), stamp serverNow
        const rawSettled = Number(invoice.timeSettled || 0);
        const rawPlaced = Number(invoice.timePlaced || 0);
        const safeSettled = !rawSettled || Math.abs(rawSettled - now) > 120000 ? now : rawSettled;
        const safePlaced = !rawPlaced || Math.abs(rawPlaced - now) > 12 * 3600 * 1000 ? safeSettled : Math.min(rawPlaced, safeSettled);
        const openShiftForInv = Array.isArray(serverState.shifts)
          ? (serverState.shifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open') ||
             serverState.shifts.find((s) => s && s.status === 'open'))
          : null;
        let resolvedInvId = String(invoice.id);
        let resolvedInvSeq = Number(invoice.invoiceSeq || 0) || (Number((String(invoice.dailyInvoiceNumber || invoice.id || '').match(/(\d+)$/) || [])[1]) || 0);
        let resolvedDailyNum = invoice.dailyInvoiceNumber || (resolvedInvSeq > 0 ? `INV-${resolvedInvSeq}` : undefined);
        const existingIdx = serverState.invoices.findIndex((i) => i && i.id === resolvedInvId);
        // Never allow a colliding bare invoice ID to overwrite an invoice from an earlier shift/day!
        let isSameInvoiceUpdate = false;
        if (existingIdx >= 0) {
          const prevInv = serverState.invoices[existingIdx];
          const prevTs = Number(prevInv?.timeSettled || prevInv?.timePlaced || 0);
          if (prevTs > 0 && Math.abs(safeSettled - prevTs) > 6 * 3600 * 1000) {
            const dInv = new Date(safeSettled);
            const ymdInv = `${dInv.getFullYear()}${String(dInv.getMonth() + 1).padStart(2, '0')}${String(dInv.getDate()).padStart(2, '0')}`;
            resolvedInvId = `INV-${ymdInv}-${resolvedInvSeq || 'X'}-${Math.random().toString(36).slice(2, 5)}`;
          } else {
            isSameInvoiceUpdate = true;
          }
        }
        // Authoritative Server Invoice Sequence Guard:
        // Never let a poisoned/stale browser localStorage sequence (e.g. 286, 302) jump past the server's active shift counter!
        const isFinalPaidSettle = !invoice.isUnpaidBill && invoice.status !== 'unpaid' && invoice.status !== 'voided';
        if (!isSameInvoiceUpdate && isFinalPaidSettle) {
          const ownerKeyForSettle = tableId || pendingTakeawayIdEarly || '';
          const curHighForSettle = Math.max(
            Number(serverState.invoiceSequenceState?.lastSeq || 0),
            Number(serverState.invoiceSequenceState?.lastPendingSeq || 0)
          );
          const lockedOwnerSeq = ownerKeyForSettle
            ? Number(serverState.invoiceSequenceState?.pendingByTableId?.[ownerKeyForSettle] || 0)
            : 0;
          const authSettleAlloc = allocateServerUnifiedOrderSeq({
            ownerKey: ownerKeyForSettle,
            requestedSeq: lockedOwnerSeq > 0 ? lockedOwnerSeq : resolvedInvSeq,
            isFinalSettlement: true,
          });
          if (authSettleAlloc && authSettleAlloc.seq > 0) {
            const clientSentPoisonedSeq =
              (lockedOwnerSeq > 0 && resolvedInvSeq !== lockedOwnerSeq) ||
              (curHighForSettle > 0 && resolvedInvSeq > curHighForSettle + 5) ||
              resolvedInvSeq <= 0 ||
              existingIdx >= 0;
            if (clientSentPoisonedSeq) {
              const oldClientInvId = String(invoice.id || '').trim();
              // Never tombstone oldClientInvId if existingIdx >= 0 (belongs to an earlier table's legitimate invoice!)
              if (oldClientInvId && oldClientInvId !== authSettleAlloc.id && existingIdx < 0) {
                if (!Array.isArray(serverState.deletedRecordIds)) serverState.deletedRecordIds = [];
                if (!serverState.deletedRecordIds.includes(oldClientInvId)) {
                  serverState.deletedRecordIds = [...serverState.deletedRecordIds.slice(-1499), oldClientInvId];
                }
                if (!Array.isArray(serverState.rejectedDuplicateInvoiceIds)) serverState.rejectedDuplicateInvoiceIds = [];
                if (!serverState.rejectedDuplicateInvoiceIds.includes(oldClientInvId)) {
                  serverState.rejectedDuplicateInvoiceIds = [...serverState.rejectedDuplicateInvoiceIds.slice(-1499), oldClientInvId];
                }
              }
              resolvedInvId = authSettleAlloc.id;
              resolvedInvSeq = authSettleAlloc.seq;
              resolvedDailyNum = authSettleAlloc.dailyInvoiceNumber;
            } else {
              resolvedInvSeq = authSettleAlloc.seq;
              resolvedDailyNum = authSettleAlloc.dailyInvoiceNumber;
            }
          }
        }
        // Server-Side Fraud / Leakage Audit Flags (Phase 1 #2 — catches even legacy/bypassed clients!)
        const sysCfg = serverState.systemSettings || {};
        const maxDiscAmt = Math.max(0, Number(sysCfg.maxDiscountWithoutAuthAmount ?? 200));
        const maxDiscPct = Math.max(0, Number(sysCfg.maxDiscountWithoutAuthPercent ?? 5));
        const invSub = Math.max(0, Number(invoice.subTotal || 0));
        const invTotal = Math.max(0, Number(invoice.total || 0));
        const invDisc = Math.max(0, Number(invoice.discount || 0));
        const invRoundOff = Number(invoice.roundOff || 0);
        const serverFraudFlags = new Set(Array.isArray(invoice.fraudFlags) ? invoice.fraudFlags : []);
        if (!isSplitBill && preSettleTempBillTotal > 0 && invTotal < preSettleTempBillTotal - 1) {
          serverFraudFlags.add('TEMP_BILL_REDUCED');
        }
        if (invDisc > 0 && (invDisc > maxDiscAmt || (invSub > 0 && (invDisc / invSub) * 100 > maxDiscPct))) {
          serverFraudFlags.add('HEAVY_DISCOUNT');
        }
        if (invRoundOff < -Math.max(100, maxDiscAmt)) {
          serverFraudFlags.add('HEAVY_NEGATIVE_ROUNDOFF');
        }
        const isRefInv = Boolean(
          invoice.referenceHeadId ||
          invoice.referenceHeadName ||
          (Array.isArray(invoice.payments) && invoice.payments.some((p) => p && p.type === 'reference'))
        );
        if (isRefInv) {
          serverFraudFlags.add('REFERENCE_BILL');
        }
        const finalFraudFlags = Array.from(serverFraudFlags);

function normalizeServerInvoicePaymentsToTotal(payments, invoiceTotal) {
  const valid = (Array.isArray(payments) ? payments : []).filter((p) => p && Number(p.amount || 0) > 0);
  if (valid.length === 0) return [];
  const totalDue = Math.max(0, Number(invoiceTotal || 0));
  const totalCollected = valid.reduce((s, p) => s + Number(p.amount || 0), 0);
  let excess = Math.max(0, totalCollected - totalDue);
  if (excess <= 0.01) return valid.map((p) => ({ ...p }));
  const sortedIndices = valid
    .map((p, idx) => ({ idx, isCash: p.type === 'cash' ? 0 : 1 }))
    .sort((a, b) => a.isCash - b.isCash || b.idx - a.idx)
    .map((x) => x.idx);
  const out = valid.map((p) => ({ ...p }));
  for (const idx of sortedIndices) {
    if (excess <= 0.01) break;
    const leg = out[idx];
    const legAmt = Number(leg.amount || 0);
    const deduct = Math.min(legAmt, excess);
    if (deduct > 0) {
      out[idx] = {
        ...leg,
        tendered: leg.tendered ?? legAmt,
        amount: Math.max(0, Math.round((legAmt - deduct) * 100) / 100),
        change: Math.round((Number(leg.change || 0) + deduct) * 100) / 100,
      };
      excess -= deduct;
    }
  }
  return out;
}

        const normalizedInvPayments = Array.isArray(invoice.payments) && invoice.payments.length > 0
          ? normalizeServerInvoicePaymentsToTotal(invoice.payments, invTotal)
          : invoice.payments;

        const timeCheckedInvoice = {
          ...invoice,
          ...(normalizedInvPayments ? { payments: normalizedInvPayments } : {}),
          id: resolvedInvId,
          ...(resolvedInvSeq > 0 ? { invoiceSeq: resolvedInvSeq } : {}),
          ...(resolvedDailyNum ? { dailyInvoiceNumber: resolvedDailyNum } : {}),
          shiftId: invoice.shiftId || openShiftForInv?.id || undefined,
          timePlaced: safePlaced,
          timeSettled: safeSettled,
          ...(body?.tableOccupiedSince || preSettleTable?.occupiedSince
            ? { tableOccupiedSince: Number(body?.tableOccupiedSince || preSettleTable?.occupiedSince) }
            : {}),
          ...(preSettleTempBillTotal > 0 ? { tempBillPrintedTotal: preSettleTempBillTotal } : {}),
          ...(finalFraudFlags.length > 0 ? { fraudFlags: finalFraudFlags } : {}),
        };
        if (finalFraudFlags.length > 0) {
          const isHighRisk = finalFraudFlags.includes('TEMP_BILL_REDUCED') || finalFraudFlags.includes('HEAVY_DISCOUNT') || finalFraudFlags.includes('HEAVY_NEGATIVE_ROUNDOFF');
          const alertMsg = `Invoice ${timeCheckedInvoice.dailyInvoiceNumber || resolvedInvId} (${invoice.tableName || invoice.orderType || 'POS'} • Rs. ${Math.round(invTotal)}) flagged: [${finalFraudFlags.join(', ')}]${preSettleTempBillTotal > 0 ? ` | TempBill Rs. ${Math.round(preSettleTempBillTotal)}` : ''}${invoice.fraudAuthBy ? ` | Auth: ${invoice.fraudAuthBy}` : ' | NO_AUTH'}`;
          appendSystemLogs({
            actorId: invoice.cashier || 'cashier',
            actorName: invoice.cashier || 'Cashier',
            actorRole: 'Cashier',
            category: 'SECURITY',
            action: isHighRisk ? 'BILL_FRAUD_FLAG' : 'REFERENCE_BILL_LOG',
            severity: isHighRisk && !invoice.fraudAuthBy ? 'CRITICAL' : 'WARN',
            targetId: resolvedInvId,
            targetName: invoice.tableName || resolvedInvId,
            summary: alertMsg,
          });
          if (!Array.isArray(serverState.recentSecurityAlerts)) serverState.recentSecurityAlerts = [];
          serverState.recentSecurityAlerts = [
            {
              id: `sec_${now}_${Math.random().toString(36).slice(2, 6)}`,
              type: isHighRisk ? 'BILL_FRAUD_FLAG' : 'REFERENCE_BILL_LOG',
              severity: isHighRisk && !invoice.fraudAuthBy ? 'critical' : 'warn',
              invoiceId: resolvedInvId,
              tableName: invoice.tableName || '',
              cashier: invoice.cashier || 'Cashier',
              flags: finalFraudFlags,
              total: invTotal,
              tempBillPrintedTotal: preSettleTempBillTotal || undefined,
              authBy: invoice.fraudAuthBy || undefined,
              message: alertMsg,
              timestamp: now,
            },
            ...serverState.recentSecurityAlerts,
          ].slice(0, 60);
        }
        const cleanInvoice = sanitizeInvoicesCashierRoleLabels([timeCheckedInvoice])[0] || timeCheckedInvoice;
        if (cleanInvoice && cleanInvoice.id) {
          invoice.id = cleanInvoice.id;
          if (cleanInvoice.invoiceSeq) invoice.invoiceSeq = cleanInvoice.invoiceSeq;
          if (cleanInvoice.dailyInvoiceNumber) invoice.dailyInvoiceNumber = cleanInvoice.dailyInvoiceNumber;
        }
        const settledIsPaid = !cleanInvoice.isUnpaidBill && cleanInvoice.status !== 'unpaid' && cleanInvoice.status !== 'voided';
        // Ensure a legitimately settled/allocated invoice ID is never masked by an older deletedRecordIds / rejectedDuplicateInvoiceIds tombstone!
        if (cleanInvoice && cleanInvoice.id) {
          if (Array.isArray(serverState.deletedRecordIds) && serverState.deletedRecordIds.includes(cleanInvoice.id)) {
            serverState.deletedRecordIds = serverState.deletedRecordIds.filter((x) => x !== cleanInvoice.id);
          }
          if (Array.isArray(serverState.rejectedDuplicateInvoiceIds) && serverState.rejectedDuplicateInvoiceIds.includes(cleanInvoice.id)) {
            serverState.rejectedDuplicateInvoiceIds = serverState.rejectedDuplicateInvoiceIds.filter((x) => x !== cleanInvoice.id);
          }
        }
        if (isSameInvoiceUpdate && existingIdx >= 0) {
          serverState.invoices[existingIdx] = {
            ...serverState.invoices[existingIdx],
            ...cleanInvoice,
            ...(settledIsPaid ? { isUnpaidBill: false, status: cleanInvoice.status || 'settled' } : {}),
          };
          savedAuthoritativeInvoice = serverState.invoices[existingIdx];
        } else {
          const insertedInv = settledIsPaid
            ? { ...cleanInvoice, isUnpaidBill: false, status: cleanInvoice.status || 'settled' }
            : cleanInvoice;
          serverState.invoices.unshift(insertedInv);
          savedAuthoritativeInvoice = insertedInv;
        }
        // Scrub any lingering explicit 'unpaid' stub invoice for this same daily bill/table so a bill can NEVER be both Paid and Unpaid!
        if (settledIsPaid) {
          const paidDaily = String(cleanInvoice.dailyInvoiceNumber || '').trim().toUpperCase();
          const paidTs = Number(cleanInvoice.timeSettled || cleanInvoice.timePlaced || now);
          serverState.invoices = serverState.invoices.filter((inv) => {
            if (!inv || inv.id === cleanInvoice.id) return true;
            if (!(inv.isUnpaidBill === true || inv.status === 'unpaid')) return true;
            const stubDaily = String(inv.dailyInvoiceNumber || inv.id || '').trim().toUpperCase();
            const stubTs = Number(inv.timeSettled || inv.timePlaced || 0);
            const within24h = !stubTs || Math.abs(paidTs - stubTs) < 24 * 3600 * 1000;
            const sameDaily = Boolean(paidDaily && stubDaily && paidDaily === stubDaily);
            const sameTbl = Boolean(tableId && inv.tableId && String(inv.tableId) === String(tableId));
            if (within24h && (sameDaily || (sameTbl && Math.round(Number(inv.total || 0)) === Math.round(Number(cleanInvoice.total || 0))))) {
              return false;
            }
            return true;
          });
        }
        sortInvoicesNewestFirst(serverState.invoices);
        if (Array.isArray(serverState.deletedRecordIds) && serverState.deletedRecordIds.includes(resolvedInvId)) {
          serverState.deletedRecordIds = serverState.deletedRecordIds.filter((id) => id !== resolvedInvId);
        }
        const dayStart = getEffectiveOperationalDayStartAt();
        if (!serverState.invoiceSequenceState || Math.abs(Number(serverState.invoiceSequenceState.dayStartAt || 0) - dayStart) > 600000) {
          serverState.invoiceSequenceState = { dayStartAt: dayStart, lastSeq: 0, lastPendingSeq: 0, pendingByTableId: {} };
        }
        const invSeq = Number(invoice.invoiceSeq || 0);
        const idNumMatch = /^INV-(?:\d{8}-)?(\d+)/i.exec(String(invoice.id || ''));
        const resolvedSeq = invSeq > 0 ? invSeq : (idNumMatch ? Number(idNumMatch[1]) : 0);
        const invBelongsToCurrentShift =
          !serverState.activeShiftId ||
          !invoice.shiftId ||
          String(invoice.shiftId) === String(serverState.activeShiftId);
        if (invBelongsToCurrentShift && resolvedSeq > 0 && resolvedSeq < 10000) {
          serverState.invoiceSequenceState.lastSeq = Math.max(Number(serverState.invoiceSequenceState.lastSeq || 0), resolvedSeq);
        }
        if (tableId && serverState.invoiceSequenceState.pendingByTableId) {
          delete serverState.invoiceSequenceState.pendingByTableId[tableId];
        }
      }

      if (Array.isArray(body.ticketsToSettleIds) && body.ticketsToSettleIds.length > 0 && Array.isArray(serverState.tickets)) {
        const settleSet = new Set(body.ticketsToSettleIds.map(String));
        serverState.tickets = serverState.tickets.map((tk) =>
          tk && settleSet.has(tk.id) ? archiveServerTicketForSettlement(tk, now) : tk
        );
      }

      const pendingTakeawayId = body && body.pendingTakeawayId ? String(body.pendingTakeawayId).trim() : '';
      if (pendingTakeawayId) {
        if (!Array.isArray(serverState.pendingTakeaways)) serverState.pendingTakeaways = [];
        const targetTw = serverState.pendingTakeaways.find((p) => p && p.id === pendingTakeawayId);
        const twTicketSet = new Set(Array.isArray(targetTw?.ticketIds) ? targetTw.ticketIds : []);
        serverState.pendingTakeaways = serverState.pendingTakeaways.map((p) =>
          p && p.id === pendingTakeawayId
            ? {
              ...p,
              status: 'settled',
              settledAt: now,
              updatedAt: Math.max(now, Number(p.updatedAt || 0) + 1),
              settledInvoiceId: invoice?.id || p.settledInvoiceId,
            }
            : p
        );
        if (Array.isArray(serverState.tickets)) {
          serverState.tickets = serverState.tickets.map((tk) => {
            if (!tk || tk.isSettled) return tk;
            if (tk.tableId === pendingTakeawayId || twTicketSet.has(tk.id)) {
              return archiveServerTicketForSettlement(tk, now);
            }
            return tk;
          });
        }
        if (serverState.invoiceSequenceState?.pendingByTableId?.[pendingTakeawayId]) {
          delete serverState.invoiceSequenceState.pendingByTableId[pendingTakeawayId];
        }
        recentPendingAllocations.delete(pendingTakeawayId);
      }

      if (tableId && isSplitBill && splitRemainingOrders && splitRemainingOrders.length > 0) {
        // PARTIAL SPLIT BILL (Phase 4 #13): keep table occupied with ONLY the remaining unpaid items!
        if (Array.isArray(serverState.tables)) {
          const nextRemainTotal = Math.round(
            splitRemainingOrders.reduce((s, it) => s + Number(it?.price || 0) * Number(it?.qty || 1), 0)
          );
          serverState.tables = serverState.tables.map((t) => {
            if (!t || t.id !== tableId) return t;
            return {
              ...t,
              status: 'occupied',
              isPaid: false,
              orders: splitRemainingOrders.map((i) => ({ ...i })),
              billTotal: nextRemainTotal,
              splitBillCount: Number(t.splitBillCount || 0) + 1,
              tempBillPrintedTotal: undefined,
              ordersUpdatedAt: now,
            };
          });
        }
      } else if (tableId) {
        const invoiceClientSettledTs = Number(invoice?.timeSettled || invoice?.timePlaced || body.settleBeforeMs || now);
        const isDelayedOfflineSettle = invoiceClientSettledTs > 0 && (now - invoiceClientSettledTs) > 15000;
        const rawCutoff = Number(body.settleBeforeMs || now) + 2000;
        const cutoff = isDelayedOfflineSettle ? Math.min(rawCutoff, invoiceClientSettledTs + 5000) : rawCutoff;
        const existingTargetTbl = Array.isArray(serverState.tables) ? serverState.tables.find((t) => t && t.id === tableId) : null;
        const targetHasNewerSitting = Boolean(
          isDelayedOfflineSettle &&
          existingTargetTbl &&
          (existingTargetTbl.status === 'occupied' || existingTargetTbl.status === 'billed') &&
          Number(existingTargetTbl.occupiedSince || 0) > invoiceClientSettledTs + 10000 &&
          Array.isArray(existingTargetTbl.orders) &&
          existingTargetTbl.orders.length > 0
        );
        if (!targetHasNewerSitting) {
          if (serverState.invoiceSequenceState?.pendingByTableId?.[tableId]) {
            delete serverState.invoiceSequenceState.pendingByTableId[tableId];
          }
          recentPendingAllocations.delete(tableId);
        }
        if (Array.isArray(serverState.tickets)) {
          serverState.tickets = serverState.tickets.map((tk) => {
            if (!tk || tk.isSettled) return tk;
            if ((tk.tableId === tableId || tk.settledTableId === tableId) && (!tk.timePlaced || tk.timePlaced <= cutoff)) {
              return archiveServerTicketForSettlement(tk, now);
            }
            return tk;
          });
        }
        if (Array.isArray(serverState.tables)) {
          serverState.tables = serverState.tables.map((t) => {
            if (!t) return t;
            if (t.id === tableId || t.mergedInto === tableId) {
              const thisHasNewerSitting = Boolean(
                isDelayedOfflineSettle &&
                (t.status === 'occupied' || t.status === 'billed') &&
                Number(t.occupiedSince || 0) > invoiceClientSettledTs + 10000 &&
                Array.isArray(t.orders) &&
                t.orders.length > 0
              );
              if (thisHasNewerSitting) {
                return {
                  ...t,
                  lastSettledInvoiceClientTs: Math.max(Number(t.lastSettledInvoiceClientTs || 0), invoiceClientSettledTs),
                };
              }
              const safeSettledTs = Math.max(
                now,
                Number(t.lastSettledAt || 0) + 1,
                Number(t.billedAt || 0) + 1,
                Number(t.ordersUpdatedAt || 0) + 1,
                Number(t.occupiedSince || 0) + 1
              );
              return {
                ...t,
                status: 'available',
                billTotal: 0,
                orders: [],
                extraCharge: undefined,
                extraChargeReason: undefined,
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
                splitBillCount: undefined,
                ordersUpdatedAt: undefined,
                lastSettledAt: safeSettledTs,
                lastSettledInvoiceClientTs: invoiceClientSettledTs,
                mergedInto: undefined,
                reservationId: undefined,
                waiterPaymentCollection: null,
                lastMoveNote: undefined,
                lastMovedFrom: undefined,
                lastMovedAt: undefined,
                lastMovedBy: undefined,
              };
            }
            return t;
          });
        }
      }

      serverState.lastUpdated = now;
      lastStateFingerprint = computeStateFingerprint(serverState);
      persistState({ critical: true });
      scheduleCoalescedStateBroadcast({
        includeInvoices: Boolean(invoice && invoice.id),
        includeTickets: true,
        includeKitchenConsumption: false,
        senderId: 'POS_SETTLE_BILL',
      });
      pushStateToLanPeers();
      pushToFirestoreCloud();
      console.log(`[Sultan Hub] Atomic /api/pos/settle-bill saved ${invoice?.id || 'NO_INV'} table=${tableId || 'N/A'} total=${invoice?.total || 0}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        invoiceId: savedAuthoritativeInvoice?.id || invoice?.id || null,
        invoice: savedAuthoritativeInvoice || invoice || null,
        timestamp: now,
        state: buildLeanBroadcastState(serverState, {
          includeInvoices: Boolean(invoice && invoice.id),
          includeTickets: true,
          includeKitchenConsumption: false,
        }),
      }));
    } catch (err) {
      console.error('[Sultan Hub] /api/pos/settle-bill error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // 8.1 Direct Thermal Printer Raw ESC/POS KOT Dispatch (Strict Station Isolation: Main vs Juice Bar)
  if (url.pathname === '/api/print/kot' && req.method === 'POST') {
    try {
      const data = await readRequestBody(req);
      if (!data || !data.ticket) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing ticket payload' }));
        return;
      }
      const tId = String(data.ticket.id || (data.ticket.orderId ? `ord-${data.ticket.orderId}` : '') || '');
      const isForceReprint = !!data.forceReprint;
      const requestedStation = data.station === 'juice' ? 'juice' : (data.station === 'all' ? 'all' : 'main');
      const isPrinterTestTicket =
        tId.toUpperCase().startsWith('TEST-') ||
        String(data.ticket?.tableId || '').toUpperCase() === 'TEST' ||
        String(data.ticket?.tableName || '').toUpperCase().includes('PRINTER TEST');

      // NEVER insert test slips or manual reprints into serverState.tickets (prevents NEW_ORDER_ALERT double-printing!)
      if (!isCancelOrMinusTicket(data.ticket) && !isPrinterTestTicket && !isForceReprint) {
        assignStationKotSequences(data.ticket);
        if (tId) {
          if (!Array.isArray(serverState.tickets)) serverState.tickets = [];
          const extIdx = serverState.tickets.findIndex((t) => t && t.id === tId);
          if (extIdx === -1 && !data.ticket.isSettled) {
            serverState.tickets.unshift(data.ticket);
            const kotTblId = data.ticket.tableId;
            if (kotTblId && kotTblId !== 'takeaway' && kotTblId !== 'delivery' && Array.isArray(serverState.tables)) {
              const nowKot = Date.now();
              const tkItemsTotal = (Array.isArray(data.ticket.items) ? data.ticket.items : []).reduce(
                (s, it) => s + Number(it?.price || 0) * Number(it?.qty || 1),
                0
              );
              serverState.tables = serverState.tables.map((t) => {
                if (!t || t.id !== kotTblId || t.status === 'billed') return t;
                const existingOccKot = Number(t.occupiedSince || 0);
                const settledKot = Number(t.lastSettledAt || 0);
                const safeOcc = existingOccKot > 0 && existingOccKot > settledKot
                  ? existingOccKot
                  : Math.max(nowKot, settledKot > 0 ? settledKot + 1000 : 0);
                return {
                  ...t,
                  status: 'occupied',
                  isPaid: false,
                  occupiedSince: safeOcc,
                  ordersUpdatedAt: Math.max(Number(t.ordersUpdatedAt || 0), nowKot),
                  server: data.ticket.server || t.server,
                  billTotal: t.status === 'occupied' ? Math.max(Number(t.billTotal || 0), tkItemsTotal) : Math.max(Number(t.billTotal || 0), tkItemsTotal),
                };
              });
            }
            serverState.lastUpdated = Date.now();
            lastStateFingerprint = computeStateFingerprint(serverState);
            persistState();
            broadcastToClients({
              type: 'NEW_ORDER_ALERT',
              ticket: data.ticket,
              soundAlert: true,
              timestamp: Date.now(),
            });
            broadcastToClients({
              type: 'SERVER_BROADCAST',
              state: serverState,
              senderId: 'PRINT_KOT_UPSERT',
              timestamp: serverState.lastUpdated,
            });
          } else if (extIdx >= 0) {
            serverState.tickets[extIdx] = {
              ...serverState.tickets[extIdx],
              kitchenKotSeq: serverState.tickets[extIdx].kitchenKotSeq ?? data.ticket.kitchenKotSeq,
              juiceKotSeq: serverState.tickets[extIdx].juiceKotSeq ?? data.ticket.juiceKotSeq,
              kotShiftId: serverState.tickets[extIdx].kotShiftId || data.ticket.kotShiftId,
            };
          }
        }
      }

      const stations = requestedStation === 'all' ? ['main', 'juice'] : [requestedStation];
      const results = [];

      for (const st of stations) {
        const stCfg = getStationPrinterConfig(st);
        const alreadyKnownOnServer = Boolean(
          tId && Array.isArray(serverState.tickets) && serverState.tickets.some((tk) => tk && tk.id === tId)
        );
        if (
          !isForceReprint &&
          data.autoPrint &&
          stCfg.mode === 'agent' &&
          (alreadyKnownOnServer || hasStationKotAlreadyQueuedOrPrinted(st, data.ticket))
        ) {
          console.log(`[Sultan Hub] KDS autoPrint skipped for ${st.toUpperCase()} #${tId} (Server Hub Agent is single source of truth).`);
          results.push({ success: true, skipped: true, reason: 'Already handled by Central Hub Print Agent', station: st, ticketId: tId });
          continue;
        }
        if (!isForceReprint && tId && hasStationKotAlreadyQueuedOrPrinted(st, data.ticket)) {
          console.log(`[Sultan Hub] Direct ${st.toUpperCase()} KOT print skipped for #${tId} (already queued/printed).`);
          results.push({ success: true, skipped: true, reason: 'Already queued or printed', station: st, ticketId: tId });
          continue;
        }
        if (!isForceReprint) {
          claimStationKotPrintLock(st, data.ticket);
        }

        console.log(`[Sultan Hub] ${isForceReprint ? '[Manual Reprint]' : '[KDS Print]'} HTTP POST /api/print/kot for ticket #${tId} (station: ${st})`);

        const r = await dispatchStationPrint(data.ticket, st, {
          waitForAck: true,
          forceReprint: isForceReprint,
          printerName: data.printerName,
        });
        updateKotLedgerEntry(tId, st, {
          printStatus: r?.skipped ? 'skipped' : r?.queued ? 'queued_agent' : r?.success ? 'printed' : 'failed',
          printError: r?.error || null,
        });
        results.push(r);
      }

      const primaryResult = results.length === 1
        ? results[0]
        : { success: results.some((r) => r.success), results };
      const allSkipped = results.length > 0 && results.every((r) => r && r.skipped);
      if (!allSkipped) {
        persistState();
        appendSystemLogs(
          {
            actorId: data.ticket?.server || 'kds',
            actorName: data.ticket?.server || 'KOT Printer',
            actorRole: requestedStation === 'juice' ? 'Juice Bar' : 'Kitchen',
            page: '/api/print/kot',
            module: 'PRINTING',
            action: isForceReprint ? 'REPRINT_KOT' : data.autoPrint ? 'TICKET_AUTO_PRINTED' : 'PRINT_KOT',
            actionType: 'PRINT',
            severity: 'info',
            entityType: 'Ticket',
            entityId: tId,
            entityName: data.ticket?.tableName || tId,
            summary: `${isForceReprint ? 'Reprinted' : 'Printed'} ${requestedStation.toUpperCase()} KOT #${tId} for ${data.ticket?.tableName || 'Table'}`,
            details: {
              ticketId: tId,
              station: requestedStation,
              forceReprint: isForceReprint,
              kitchenKotSeq: data.ticket?.kitchenKotSeq,
              juiceKotSeq: data.ticket?.juiceKotSeq,
              success: primaryResult?.success,
            },
          },
          { ip: clientIp }
        );
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...primaryResult,
        kitchenKotSeq: data.ticket?.kitchenKotSeq,
        juiceKotSeq: data.ticket?.juiceKotSeq,
        kotShiftId: data.ticket?.kotShiftId,
      }));
    } catch (err) {
      console.warn('[Sultan Hub] /api/print/kot error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 8.1a Per-Shift Station KOT/SOT Sequence Status, Ack, Gap Recovery & Shift Reset
  if (url.pathname === '/api/kot/sequence-status' && req.method === 'GET') {
    const station = url.searchParams.get('station') === 'juice' ? 'juice' : 'main';
    ensureKotSequenceForActiveShift();
    const seqState = serverState.kotSequenceState;
    const currentSeq = station === 'juice' ? Number(seqState.juiceSeq || 0) : Number(seqState.kitchenSeq || 0);
    const ledger = Array.isArray(seqState.ledger?.[station]) ? seqState.ledger[station] : [];
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      success: true,
      shiftId: seqState.shiftId,
      shiftStartedAt: seqState.shiftStartedAt || 0,
      kitchenSeq: Number(seqState.kitchenSeq || 0),
      juiceSeq: Number(seqState.juiceSeq || 0),
      currentSeq,
      ledger,
    }));
    return;
  }

  if (url.pathname === '/api/kot/ack' && req.method === 'POST') {
    try {
      const data = await readRequestBody(req);
      const station = data?.station === 'juice' ? 'juice' : 'main';
      const seqs = Array.isArray(data?.seqs) ? data.seqs.map(Number).filter(Boolean) : [];
      ensureKotSequenceForActiveShift();
      const seqState = serverState.kotSequenceState;
      const list = Array.isArray(seqState.ledger?.[station]) ? seqState.ledger[station] : [];
      const now = Date.now();
      let changed = false;
      for (const s of seqs) {
        const entry = list.find((e) => e && e.seq === s);
        if (entry && !entry.stationAckAt) {
          entry.stationAckAt = now;
          changed = true;
        }
      }
      if (changed) persistState();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ success: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  if (url.pathname === '/api/kot/recover' && req.method === 'POST') {
    try {
      const data = await readRequestBody(req);
      const station = data?.station === 'juice' ? 'juice' : 'main';
      const missingSeqs = Array.isArray(data?.missingSeqs) ? data.missingSeqs.map(Number).filter((n) => n > 0) : [];
      ensureKotSequenceForActiveShift();
      const seqState = serverState.kotSequenceState;
      const ledgerList = Array.isArray(seqState.ledger?.[station]) ? seqState.ledger[station] : [];
      const currentTickets = Array.isArray(serverState.tickets) ? serverState.tickets : [];
      const deletedSet = new Set(Array.isArray(serverState.deletedTicketIds) ? serverState.deletedTicketIds : []);
      const seqField = station === 'juice' ? 'juiceKotSeq' : 'kitchenKotSeq';

      const recovered = missingSeqs.map((seq) => {
        const ledgerEntry = ledgerList.find((e) => e && e.seq === seq) || null;
        const ticketBySeq = currentTickets.find((t) => t && t[seqField] === seq && (!seqState.shiftId || !t.kotShiftId || t.kotShiftId === seqState.shiftId));
        const ticket = ticketBySeq || (ledgerEntry?.ticketId ? currentTickets.find((t) => t && t.id === ledgerEntry.ticketId) : null) || null;

        let reason = 'Order not found on server (client dropped before sync)';
        let canReprint = false;
        if (ticket) {
          if (ledgerEntry?.status === 'cancelled' || deletedSet.has(ticket.id)) {
            reason = `Cancelled by staff (${ticket.tableName || 'Table'})`;
          } else if (ticket.isSettled) {
            reason = `Bill settled (${ticket.tableName || 'Table'})`;
          } else if (ticket.status === 'served' || ticket.stationStatuses?.[station] === 'served') {
            reason = `Already marked SERVED (${ticket.tableName || 'Table'})`;
            canReprint = true;
          } else if (ledgerEntry?.printStatus === 'failed') {
            reason = `Printer failed (${ledgerEntry.printError || 'Offline'}) — Ticket restored`;
            canReprint = true;
          } else {
            reason = `Missed during network sync — Restored (${ticket.tableName || 'Table'})`;
            canReprint = true;
          }
        } else if (ledgerEntry) {
          if (ledgerEntry.status === 'cancelled' || deletedSet.has(ledgerEntry.ticketId)) {
            reason = `Cancelled by staff (${ledgerEntry.tableName || 'Table'})`;
          } else if (ledgerEntry.printStatus === 'failed') {
            reason = `Printer failed (${ledgerEntry.printError || 'Error'})`;
          } else {
            reason = `Settled / archived (${ledgerEntry.tableName || 'Table'})`;
          }
        }

        return {
          seq,
          found: Boolean(ticket),
          ticket,
          ledgerEntry,
          reason,
          canReprint,
        };
      });

      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        shiftId: seqState.shiftId,
        currentSeq: station === 'juice' ? Number(seqState.juiceSeq || 0) : Number(seqState.kitchenSeq || 0),
        recovered,
      }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  if (url.pathname === '/api/shift/pending-bills' && req.method === 'GET') {
    const summary = collectServerPendingBills(serverState);
    const openShift = (Array.isArray(serverState.shifts) ? serverState.shifts : []).find((s) => s && s.status === 'open') || null;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      success: true,
      count: summary.count,
      totalAmount: summary.totalAmount,
      items: summary.items,
      staffKhataItems: summary.staffKhataItems || [],
      staffKhataPendingCount: summary.staffKhataPendingCount || 0,
      staffKhataPendingTotal: summary.staffKhataPendingTotal || 0,
      waiterHandovers: summary.waiterHandovers || [],
      waiterHandoverTotal: summary.waiterHandoverTotal || 0,
      playlandPendingCount: summary.playlandPendingCount || 0,
      playlandPendingTotal: summary.playlandPendingTotal || 0,
      hasOpenShift: Boolean(openShift),
      activeShiftId: openShift ? openShift.id : null,
      serverTime: Date.now(),
    }));
    return;
  }

  if (url.pathname === '/api/shift/reset-kot-sequence' && req.method === 'POST') {
    try {
      const data = await readRequestBody(req);
      const shiftId = data?.shiftId ? String(data.shiftId) : null;
      const shiftStartedAt = data?.shiftStartedAt ? Number(data.shiftStartedAt) : Date.now();
      if (shiftId) {
        serverState.activeShiftId = shiftId;
      }
      ensureKotSequenceForActiveShift(shiftId, shiftStartedAt);
      serverState.lastUpdated = Date.now();
      persistState();
      broadcastToClients({
        type: 'SERVER_BROADCAST',
        state: serverState,
        senderId: 'SHIFT_KOT_RESET',
        timestamp: serverState.lastUpdated,
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ success: true, kotSequenceState: serverState.kotSequenceState }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // 8.1b Direct Thermal Printer Customer Bill / Unpaid Bill Dispatch (For Android Tablets & POS)
  if (url.pathname === '/api/print/bill' && req.method === 'POST') {
    try {
      const data = await readRequestBody(req);
      if (!data || !data.invoice) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing invoice payload' }));
        return;
      }
      if (!printerHelper || typeof printerHelper.buildEscPosBillBuffer !== 'function') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Printer helper bill builder not available' }));
        return;
      }
      const buffer = printerHelper.buildEscPosBillBuffer(data.invoice);
      const cfg = getStationPrinterConfig('main');
      const targetPrinter = data.printerName || (cfg && cfg.printerName && cfg.printerName !== 'AUTO' ? cfg.printerName : 'POS-80');
      const result = await printerHelper.printRawBufferToWindows(buffer, targetPrinter, data.invoice.id);
      appendSystemLogs(
        {
          actorId: data.invoice?.server || 'cashier',
          actorName: data.invoice?.server || 'Cashier POS',
          actorRole: 'Cashier',
          page: '/api/print/bill',
          module: 'PRINTING',
          action: 'PRINT_THERMAL_BILL',
          actionType: 'PRINT',
          severity: 'info',
          entityType: 'Invoice',
          entityId: data.invoice?.id,
          entityName: data.invoice?.tableName || data.invoice?.id,
          amount: Number(data.invoice?.total || 0),
          summary: `Printed thermal bill receipt ${data.invoice?.id || ''} (${data.invoice?.tableName || 'Counter'}) — Rs. ${Number(data.invoice?.total || 0).toLocaleString()}`,
          details: { invoiceId: data.invoice?.id, printer: targetPrinter, total: data.invoice?.total },
        },
        { ip: clientIp }
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, result }));
    } catch (err) {
      console.warn('[Sultan Hub] /api/print/bill error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 8.2 Remote Print Agent Long-Poll Endpoint (Strict Workstation Isolation: 3rd Floor Kitchen vs Ground Floor Juice Bar)
  if (url.pathname === '/api/print-agent/poll' && req.method === 'GET') {
    const rawStation = url.searchParams.get('station') === 'main' ? 'main' : 'juice';
    const pcName = url.searchParams.get('pc') || 'Station-PC';
    const station = resolveAgentStation(rawStation, clientIp, pcName);
    const activePrinter = url.searchParams.get('printer') || '';
    const printersRaw = url.searchParams.get('printers') || '';
    const printEngine = url.searchParams.get('engine') || '';
    const agentVersion = url.searchParams.get('agentVer') || '';
    const takeoverRequested = url.searchParams.get('takeover') === '1';
    const availablePrinters = printersRaw ? printersRaw.split('||').map((s) => s.trim()).filter(Boolean) : [];
    const prevAgent = connectedPrintAgents[station];
    const nowPollTs = Date.now();
    // Single-Active-Agent-Per-Station Guard (Edge Case #4d):
    // If another PC is actively polling this exact station (seen within last 25s), put the 2nd PC in standby
    // so two PCs NEVER race or steal KOT print jobs from the primary station printer!
    if (
      !takeoverRequested &&
      prevAgent &&
      prevAgent.lastSeen &&
      nowPollTs - prevAgent.lastSeen < 25000 &&
      prevAgent.pcName &&
      prevAgent.pcName !== pcName &&
      normalizeLanIp(prevAgent.ip) !== normalizeLanIp(clientIp)
    ) {
      const cfgStandby = getStationPrinterConfig(station);
      console.warn(`🛡️ [PRINT-AGENT GUARD] Standby: ${pcName} (${clientIp}) tried polling ${station.toUpperCase()} while primary ${prevAgent.pcName} (${prevAgent.ip}) is active.`);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        ok: true,
        standby: true,
        activeOwner: prevAgent.pcName,
        configuredPrinter: cfgStandby.printerName || 'AUTO',
        jobId: null,
      }));
      return;
    }
    const wasOnline = isPrintAgentOnline(station);
    const prevPrintersKey = prevAgent && Array.isArray(prevAgent.availablePrinters) ? prevAgent.availablePrinters.join('||') : '';
    const changed = !wasOnline
      || !prevAgent
      || prevAgent.activePrinter !== activePrinter
      || prevPrintersKey !== availablePrinters.join('||')
      || prevAgent.pcName !== pcName
      || (agentVersion && prevAgent.agentVersion !== agentVersion);

    // Ensure this workstation IP/PC is NOT simultaneously registered under the other station
    const otherStation = station === 'main' ? 'juice' : 'main';
    if (connectedPrintAgents[otherStation] && (normalizeLanIp(connectedPrintAgents[otherStation].ip) === normalizeLanIp(clientIp) || connectedPrintAgents[otherStation].pcName === pcName)) {
      connectedPrintAgents[otherStation] = null;
      if (serverState.lastKnownPrintAgents) {
        delete serverState.lastKnownPrintAgents[otherStation];
      }
    }

    connectedPrintAgents[station] = {
      station,
      directMain: station === 'main',
      pcName,
      activePrinter,
      availablePrinters,
      printEngine: printEngine || undefined,
      agentVersion: agentVersion || prevAgent?.agentVersion || undefined,
      ip: clientIp,
      lastSeen: Date.now(),
    };
    touchPrintAgentHeartbeat(station);

    if (changed) {
      console.log(`[Sultan Hub Print-Agent] ${station.toUpperCase()} Print Agent ONLINE from ${pcName} (${clientIp}) -> Active: ${activePrinter || 'NONE'} | Printers(${availablePrinters.length}): [${availablePrinters.join(', ')}]${printEngine ? ` | Engine: ${printEngine}` : ''}`);
      broadcastToClients({
        type: 'PRINT_AGENT_STATUS',
        station,
        online: true,
        pcName,
        activePrinter,
        availablePrinters,
        printEngine: printEngine || undefined,
        timestamp: Date.now(),
      });
    }

    const cfg = getStationPrinterConfig(station);
    const readyJob = leaseNextReadyRemoteJob(station);

    // Immediate lease delivery ONLY from this workstation's own isolated station queue (retained until ACK!)
    if (readyJob) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        ok: true,
        configuredPrinter: cfg.printerName || 'AUTO',
        jobId: readyJob.jobId,
        ticketId: readyJob.ticketId,
        tableName: readyJob.tableName,
        station: readyJob.station,
        printerName: readyJob.printerName || cfg.printerName || 'AUTO',
        rawBase64: readyJob.rawBase64,
        plainText: readyJob.plainText || '',
      }));
      return;
    }

    // Fast handshake response on initial connect / printer change so Desktop Agent turns GREEN instantly!
    if (url.searchParams.get('hello') === '1' || changed) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        ok: true,
        connected: true,
        configuredPrinter: cfg.printerName || 'AUTO',
        jobId: null,
      }));
      return;
    }

    // Evict any stale half-open long-poll waiter on this station before registering the fresh socket
    if (Array.isArray(longPollWaiters[station]) && longPollWaiters[station].length > 0) {
      while (longPollWaiters[station].length > 0) {
        const stale = longPollWaiters[station].shift();
        if (stale) {
          clearTimeout(stale.timer);
          try {
            stale.res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            stale.res.end(JSON.stringify({ ok: true, configuredPrinter: cfg.printerName || 'AUTO', jobId: null }));
          } catch (_) { }
        }
      }
    }

    // Hold long-poll open for up to 12 seconds for <10ms instant push when an order arrives
    const waiter = { res, timer: null, pcName };
    waiter.timer = setTimeout(() => {
      const list = longPollWaiters[station] || [];
      const idx = list.indexOf(waiter);
      if (idx !== -1) list.splice(idx, 1);
      touchPrintAgentHeartbeat(station);
      try {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, configuredPrinter: cfg.printerName || 'AUTO', jobId: null }));
      } catch (_) { }
    }, 12000);

    req.on('close', () => {
      clearTimeout(waiter.timer);
      const list = longPollWaiters[station] || [];
      const idx = list.indexOf(waiter);
      if (idx !== -1) list.splice(idx, 1);
    });

    if (!longPollWaiters[station]) longPollWaiters[station] = [];
    longPollWaiters[station].push(waiter);
    return;
  }

  // 8.3 Remote Print Agent Print Acknowledgment
  if (url.pathname === '/api/print-agent/ack' && req.method === 'POST') {
    try {
      const data = await readRequestBody(req);
      const rawStation = data.station === 'main' ? 'main' : 'juice';
      const station = resolveAgentStation(rawStation, clientIp, data.pcName);
      touchPrintAgentHeartbeat(station);
      const jobId = String(data.jobId || '');
      const ticketId = String(data.ticketId || '');
      const success = !!data.success;
      const printerName = data.printerName || 'Remote Printer';
      const pcName = data.pcName || 'Station-PC';
      const ackNow = Date.now();

      const stationQueue = remotePrintQueues[station] || [];
      const matchedJob = stationQueue.find((j) => j && (j.jobId === jobId || (!jobId && j.ticketId === ticketId)));

      if (success) {
        if (matchedJob) {
          remotePrintQueues[station] = stationQueue.filter((j) => j && j.jobId !== matchedJob.jobId);
          if (!matchedJob.isReprint) {
            if (matchedJob.dedupKey) recordPrintedKotDedupKey(matchedJob.dedupKey);
            if (Array.isArray(matchedJob.semKeys)) {
              for (const sk of matchedJob.semKeys) recordPrintedKotDedupKey(sk);
            }
          }
        } else if (ticketId && !jobId.startsWith('reprint_')) {
          recordPrintedKotDedupKey(`${station}:${ticketId}`);
        }
        syncPendingPrintJobsToState();
        updateTicketKotDelivery(ticketId, station, {
          status: 'printed',
          ackAt: ackNow,
          printer: printerName,
          pcName,
          error: undefined,
        });
        updateKotLedgerEntry(ticketId, station, {
          printStatus: 'printed',
          printError: null,
          stationAckAt: ackNow,
        });
        persistState();

        console.log(`[Sultan Hub Print-Agent] ${station.toUpperCase()} KOT #${ticketId} PRINTED & ACKED on ${pcName} -> ${printerName}`);
        broadcastToClients({
          type: 'TICKET_AUTO_PRINTED',
          ticketId,
          station,
          printer: printerName,
          pcName,
          timestamp: ackNow,
        });
      } else {
        if (matchedJob) {
          matchedJob.status = 'queued';
          matchedJob.inFlightAt = 0;
          matchedJob.nextRetryAt = ackNow + 8000;
          syncPendingPrintJobsToState();
        }
        updateTicketKotDelivery(ticketId, station, {
          status: 'retrying',
          error: data.error || 'Printer offline — auto-retrying',
        });
        updateKotLedgerEntry(ticketId, station, {
          printStatus: 'failed',
          printError: data.error || 'Printer error',
        });
        persistState();
        console.warn(`[Sultan Hub Print-Agent] ${station.toUpperCase()} KOT #${ticketId} FAILED on ${pcName} (will auto-retry in 8s): ${data.error || 'Unknown error'}`);
      }

      if (jobId && pendingAgentAcks.has(jobId)) {
        const pending = pendingAgentAcks.get(jobId);
        clearTimeout(pending.timer);
        pendingAgentAcks.delete(jobId);
        pending.resolve({
          success,
          station,
          ticketId,
          printer: printerName,
          pcName,
          error: data.error || undefined,
        });
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 8.4 Live Station Printer Status & Available Printers Discovery
  if (url.pathname === '/api/print/status' && req.method === 'GET') {
    try {
      const viewerStation = url.searchParams.get('station');
      if (viewerStation === 'main' || viewerStation === 'juice') {
        registerWorkstationStationIp(clientIp, viewerStation);
      }
      const serverWindowsPrinters = (printerHelper && typeof printerHelper.getLocalWindowsPrinters === 'function')
        ? await printerHelper.getLocalWindowsPrinters()
        : ['POS-80'];

      const lanIp = getServerLanIp();
      const hostHeader = req.headers.host || `${lanIp}:${PORT}`;
      const formatAgent = (st) => {
        const a = connectedPrintAgents[st];
        const online = isPrintAgentOnline(st);
        if (a && online) {
          return { ...a, station: st, online: true };
        }
        return a ? { ...a, station: st, online } : { online: false, pcName: null, activePrinter: null, availablePrinters: [] };
      };

      pruneExpiredRemoteJobs('main');
      pruneExpiredRemoteJobs('juice');

      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        serverUrl: `http://${hostHeader}`,
        lanServerUrl: `http://${lanIp}:${PORT}`,
        serverWindowsPrinters,
        kitchen: {
          config: getStationPrinterConfig('main'),
          agent: formatAgent('main'),
          pendingJobs: (remotePrintQueues.main || []).length,
        },
        juice: {
          config: getStationPrinterConfig('juice'),
          agent: formatAgent('juice'),
          pendingJobs: (remotePrintQueues.juice || []).length,
        },
        timestamp: Date.now(),
      }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 8.5 Save Station Printer Routing Configuration
  if (url.pathname === '/api/print/config' && req.method === 'POST') {
    try {
      const data = await readRequestBody(req);
      if (!serverState.systemSettings || typeof serverState.systemSettings !== 'object') {
        serverState.systemSettings = {};
      }
      const allowedPrinterKeys = [
        'kitchenPrinterMode', 'kitchenPrinterName', 'kitchenPrinterHost', 'kitchenPrinterPort',
        'juicePrinterMode', 'juicePrinterName', 'juicePrinterHost', 'juicePrinterPort',
      ];
      for (const k of allowedPrinterKeys) {
        if (data[k] !== undefined) {
          serverState.systemSettings[k] = data[k];
        }
      }
      serverState.systemSettings.updatedAt = Date.now();
      persistState();
      broadcastToClients({
        type: 'STATE_UPDATE',
        state: { systemSettings: serverState.systemSettings },
        senderId: 'SERVER_PRINTER_CONFIG',
        timestamp: Date.now(),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        kitchen: getStationPrinterConfig('main'),
        juice: getStationPrinterConfig('juice'),
      }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 8.6 One-Click Downloadable Dedicated Station Print Agent Setup Pack (.zip - Zero unsigned .exe, Windows 11 Smart App Control safe!)
  if (url.pathname === '/api/print-agent/download' && req.method === 'GET') {
    try {
      const station = url.searchParams.get('station') === 'main' ? 'main' : 'juice';
      const psScriptPath = path.join(__dirname, 'JuiceBar-Printer-Agent', 'SultanPrintAgent.ps1');
      if (!fs.existsSync(psScriptPath) || !printerHelper || typeof printerHelper.buildZipBuffer !== 'function') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Print Agent script not available on server' }));
        return;
      }

      const lanIp = getServerLanIp();
      const hostRaw = String(req.headers.host || '').split(':')[0].trim().toLowerCase();
      const isLoopback = !hostRaw || hostRaw === 'localhost' || hostRaw === '127.0.0.1' || hostRaw === '::1' || hostRaw === '[::1]';
      const resolvedHost = isLoopback ? lanIp : hostRaw;
      const serverUrl = `http://${resolvedHost}:${PORT}`;
      const stationLabel = station === 'juice' ? 'JuiceBar' : 'Kitchen';
      const psScriptData = fs.readFileSync(psScriptPath);

      const agentConfig = [
        '# Sultan Restaurant Dedicated Station Thermal Print Agent Config (v3.1)',
        `SERVER=${serverUrl}`,
        `STATION=${station}`,
        'PRINTER=AUTO',
        'MODE=AUTO',
        'AUTOSTART=true',
        '',
      ].join('\r\n');

      const startBat = [
        '@echo off',
        `title Sultan ${stationLabel} Printer Agent`,
        'set "APPDIR=%~dp0"',
        'cd /d "%APPDIR%"',
        '',
        'if not exist "%APPDIR%SultanPrintAgent.ps1" (',
        '  echo.',
        '  echo ====================================================================',
        '  echo   ERROR: Please EXTRACT the ZIP file first!',
        '  echo   Right-click the downloaded ZIP -^> click "Extract All..."',
        `  echo   Then open the extracted folder and run Start-${stationLabel}-Printer.bat`,
        '  echo ====================================================================',
        '  echo.',
        '  pause',
        '  exit /b 1',
        ')',
        '',
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -LiteralPath $env:APPDIR -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue" >nul 2>&1',
        'start "" powershell.exe -STA -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%APPDIR%SultanPrintAgent.ps1"',
        'exit /b 0',
        '',
      ].join('\r\n');

      const testBat = [
        '@echo off',
        `title Test Sultan ${stationLabel} Printer`,
        'set "APPDIR=%~dp0"',
        'cd /d "%APPDIR%"',
        'if not exist "%APPDIR%SultanPrintAgent.ps1" (',
        '  echo ERROR: Please EXTRACT the ZIP file first!',
        '  pause',
        '  exit /b 1',
        ')',
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -LiteralPath $env:APPDIR -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue" >nul 2>&1',
        'powershell.exe -STA -NoProfile -ExecutionPolicy Bypass -File "%APPDIR%SultanPrintAgent.ps1" -Test',
        'exit /b 0',
        '',
      ].join('\r\n');

      const diagnoseBat = [
        '@echo off',
        `title Diagnose Sultan ${stationLabel} Printer`,
        'set "APPDIR=%~dp0"',
        'cd /d "%APPDIR%"',
        'if not exist "%APPDIR%SultanPrintAgent.ps1" (',
        '  echo ERROR: Please EXTRACT the ZIP file first!',
        '  pause',
        '  exit /b 1',
        ')',
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -LiteralPath $env:APPDIR -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue" >nul 2>&1',
        'powershell.exe -STA -NoProfile -ExecutionPolicy Bypass -File "%APPDIR%SultanPrintAgent.ps1" -Diagnose',
        'echo.',
        'pause',
        'exit /b 0',
        '',
      ].join('\r\n');

      const readmeTxt = [
        '================================================================',
        `  SULTAN RESTAURANT - ${stationLabel.toUpperCase()} DEDICATED PRINTER SETUP (v3.1)`,
        '================================================================',
        '',
        'STEP 1: RIGHT-CLICK this ZIP file and click "Extract All..." anywhere on this PC.',
        '        (IMPORTANT: Do NOT run .bat files directly inside the ZIP window!)',
        'STEP 2: Plug in the USB Thermal Printer and make sure its Windows driver is installed.',
        `STEP 3: Double-click "Start-${stationLabel}-Printer.bat" ONCE!`,
        '        - Opens the permanent Desktop Printer Agent window & auto-picks your USB printer.',
        '        - AUTOMATICALLY installs itself in AppData & enables Windows Boot Auto-Start!',
        '          (No separate Install-AutoStart file needed! Even if you delete the ZIP later, it keeps running.)',
        'STEP 4: Click "Print Test Slip" inside the window to confirm printing.',
        '',
        `TROUBLESHOOTING: Double-click "Diagnose-${stationLabel}-Printer.bat" to see all detected`,
        'printers, USB ports, and live connection check to the Sultan Hub.',
        '',
        'Windows 11 Safe: 100% pure Microsoft-signed PowerShell (zero unsigned .exe, zero Smart App Control block!).',
        `- Pre-configured Server Hub: ${serverUrl}`,
        '',
      ].join('\r\n');

      const zipBuf = printerHelper.buildZipBuffer([
        { name: 'SultanPrintAgent.ps1', data: psScriptData },
        { name: 'agent-config.txt', data: agentConfig },
        { name: `Start-${stationLabel}-Printer.bat`, data: startBat },
        { name: `Test-${stationLabel}-Printer.bat`, data: testBat },
        { name: `Diagnose-${stationLabel}-Printer.bat`, data: diagnoseBat },
        { name: `README-${stationLabel.toUpperCase()}-PRINTER.txt`, data: readmeTxt },
      ]);

      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="Sultan-${stationLabel}-Printer-Setup.zip"`,
        'Content-Length': zipBuf.length,
        'Cache-Control': 'no-store',
      });
      res.end(zipBuf);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 8.7 Executive A4 Vector Financial Report PDF Generator (Zero external npm deps — uses installed Chrome/Edge headless)
  if (url.pathname === '/api/reports/export-pdf' && req.method === 'POST') {
    try {
      const data = await readRequestBody(req);
      const html = typeof data?.html === 'string' ? data.html : '';
      const rawName = typeof data?.filename === 'string' ? data.filename : `Sultan_Financial_Report_${Date.now()}.pdf`;
      const safeFilename = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.pdf$/i, '') + '.pdf';

      if (!html || html.length < 40) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing report HTML payload' }));
        return;
      }

      const browserCandidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ];
      const browserBin = browserCandidates.find((p) => {
        try { return fs.existsSync(p); } catch (_) { return false; }
      });

      if (!browserBin) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Headless PDF browser not installed on server' }));
        return;
      }

      const { execFile } = require('child_process');
      const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const htmlPath = path.join(os.tmpdir(), `sultan_report_${stamp}.html`);
      const pdfPath = path.join(os.tmpdir(), `sultan_report_${stamp}.pdf`);

      fs.writeFileSync(htmlPath, html, 'utf8');
      const fileUrl = 'file:///' + htmlPath.replace(/\\/g, '/');

      const pdfBuf = await new Promise((resolve, reject) => {
        execFile(
          browserBin,
          [
            '--headless=new',
            '--disable-gpu',
            '--no-sandbox',
            '--disable-extensions',
            '--no-pdf-header-footer',
            '--run-all-compositor-stages-before-draw',
            `--print-to-pdf=${pdfPath}`,
            fileUrl,
          ],
          { timeout: 18000, windowsHide: true },
          (err) => {
            try {
              if (fs.existsSync(pdfPath)) {
                const buf = fs.readFileSync(pdfPath);
                if (buf.length > 500) {
                  return resolve(buf);
                }
              }
              return reject(err || new Error('PDF output was empty'));
            } catch (readErr) {
              return reject(readErr);
            } finally {
              try { fs.unlinkSync(htmlPath); } catch (_) { }
              try { fs.unlinkSync(pdfPath); } catch (_) { }
            }
          }
        );
      });

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${safeFilename}"`,
        'Content-Length': pdfBuf.length,
        'Cache-Control': 'no-store',
      });
      res.end(pdfBuf);
    } catch (err) {
      console.warn('[Sultan Hub] /api/reports/export-pdf error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 8b. Serve Menu Dish Images directly from D:\SultanMenuImages, public/menu-images, dist/menu-images, or DatabaseVault/menu-images
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname && url.pathname.startsWith('/menu-images/')) {
    const fileName = path.basename(decodeURIComponent(url.pathname));
    const candidates = [
      path.join(VAULT_DIR, 'menu-images', fileName),
      path.join('D:\\SultanMenuImages', fileName),
      path.join(__dirname, 'public', 'menu-images', fileName),
      path.join(__dirname, 'dist', 'menu-images', fileName),
      'C:\\SultanRestaurant\\public\\menu-images\\' + fileName,
      'C:\\SultanRestaurant\\dist\\menu-images\\' + fileName,
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const ext = path.extname(candidate).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': 'public, max-age=604800',
          'Access-Control-Allow-Origin': '*',
        });
        if (req.method === 'HEAD') {
          res.end();
        } else {
          fs.createReadStream(candidate).pipe(res);
        }
        return;
      }
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Image not found');
    return;
  }

  // 9. High-Performance Static Web File Server (Serves pre-compiled production SPA from /dist with gzip acceleration)
  if (req.method === 'GET' || req.method === 'HEAD') {
    const DIST_DIR = process.env.SULTAN_DIST_DIR || path.join(__dirname, 'dist');
    if (fs.existsSync(DIST_DIR)) {
      let rawPath = (url.pathname || '/').split('?')[0];
      try {
        rawPath = decodeURIComponent(rawPath);
      } catch (_) { }

      let filePath = path.join(DIST_DIR, rawPath === '/' ? 'index.html' : rawPath);
      // Prevent directory traversal
      if (filePath.startsWith(DIST_DIR)) {
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          // Fallback to index.html for client-side Expo router routes (e.g. /admin/dashboard, /pos, /floor-manager)
          filePath = path.join(DIST_DIR, 'index.html');
        }

        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          const mimeTypes = {
            '.html': 'text/html; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.json': 'application/json; charset=utf-8',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.gif': 'image/gif',
            '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon',
            '.ttf': 'font/ttf',
            '.woff': 'font/woff',
            '.woff2': 'font/woff2',
            '.mp3': 'audio/mpeg',
            '.wav': 'audio/wav',
          };
          const contentType = mimeTypes[ext] || 'application/octet-stream';
          const isHashed = rawPath.includes('/_expo/') || rawPath.includes('/assets/') || rawPath.includes('/fonts/');
          const cacheControl = isHashed
            ? 'public, max-age=31536000, immutable'
            : 'no-cache, no-store, must-revalidate';

          const acceptEncoding = req.headers['accept-encoding'] || '';
          const canGzip = /\bgzip\b/.test(acceptEncoding) && ['.html', '.js', '.css', '.json', '.svg'].includes(ext);

          const headers = {
            'Content-Type': contentType,
            'Cache-Control': cacheControl,
            'Access-Control-Allow-Origin': '*',
          };

          const cachedAsset = getCachedStaticAsset(filePath, canGzip);
          if (cachedAsset) {
            if (canGzip && cachedAsset.gzipped) {
              headers['Content-Encoding'] = 'gzip';
              headers['Content-Length'] = cachedAsset.gzipped.length;
              res.writeHead(200, headers);
              if (req.method === 'HEAD') {
                res.end();
                return;
              }
              res.end(cachedAsset.gzipped);
              return;
            }

            headers['Content-Length'] = cachedAsset.raw.length;
            res.writeHead(200, headers);
            if (req.method === 'HEAD') {
              res.end();
              return;
            }
            res.end(cachedAsset.raw);
            return;
          }
        }
      }
    }

    // If static files are still compiling or being refreshed, show a polite instant loader rather than JSON
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      });
      res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="2">
  <title>Sultan Restaurant POS - Starting</title>
  <style>
    body { background: #1a0f0f; color: #d4af37; font-family: system-ui, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    h1 { margin-bottom: 8px; font-size: 26px; }
    p { color: #f5e6ca; font-size: 15px; opacity: 0.85; }
    .loader { width: 40px; height: 40px; border: 4px solid #331515; border-top: 4px solid #d4af37; border-radius: 50%; animation: spin 0.8s linear infinite; margin-bottom: 18px; }
    @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div class="loader"></div>
  <h1>Sultan Restaurant POS</h1>
  <p>Loading application resources, please wait a moment...</p>
</body>
</html>`);
      return;
    }
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Endpoint not found', server: 'Sultan Restaurant Hub' }));
}

// In-memory RAM cache for static web assets (raw + gzipped) for <1ms instant page loads
const staticAssetCache = new Map();

function getCachedStaticAsset(filePath, canGzip) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const cacheKey = filePath;
    const cached = staticAssetCache.get(cacheKey);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      if (canGzip && !cached.gzipped) {
        cached.gzipped = zlib.gzipSync(cached.raw, { level: 6 });
      }
      return cached;
    }
    const raw = fs.readFileSync(filePath);
    const entry = {
      mtimeMs: stat.mtimeMs,
      raw,
      gzipped: canGzip ? zlib.gzipSync(raw, { level: 6 }) : null,
    };
    staticAssetCache.set(cacheKey, entry);
    return entry;
  } catch (_) {
    return null;
  }
}
const server = http.createServer(handleRequest);
const server5000 = http.createServer(handleRequest);
let server80 = null;
try {
  server80 = http.createServer(handleRequest);
} catch (e) { }

let syncRawCache = { key: '', raw: '' };
function getCachedFullSyncJson() {
  const cacheKey = `${Number(serverState.lastUpdated || 0)}:${lastStateFingerprint}:${(serverState.invoices || []).length}:${(serverState.tickets || []).length}`;
  if (syncRawCache.key === cacheKey && syncRawCache.raw) {
    return syncRawCache.raw;
  }
  const raw = JSON.stringify(serverState);
  syncRawCache = { key: cacheKey, raw };
  return raw;
}

let syncGzipCache = { raw: '', gzipped: null };
function getGzippedSyncPayload(rawJson) {
  if (syncGzipCache.raw === rawJson && syncGzipCache.gzipped) {
    return syncGzipCache.gzipped;
  }
  const gz = zlib.gzipSync(Buffer.from(rawJson, 'utf8'), { level: 1 });
  syncGzipCache = { raw: rawJson, gzipped: gz };
  return gz;
}

let ticketsSyncRawCache = { key: '', raw: '' };
function getCachedTicketsSyncJson() {
  const ticketsArr = Array.isArray(serverState.tickets) ? serverState.tickets : [];
  const kss = serverState.kotSequenceState || null;
  const cacheKey = `${Number(serverState.lastUpdated || 0)}:${ticketsArr.length}:${kss ? `${kss.kitchenSeq || 0}:${kss.juiceSeq || 0}` : ''}:${lastStateFingerprint}`;
  if (ticketsSyncRawCache.key === cacheKey && ticketsSyncRawCache.raw) {
    return ticketsSyncRawCache.raw;
  }
  const raw = JSON.stringify({
    tickets: ticketsArr,
    kotSequenceState: kss,
    lastUpdated: Number(serverState.lastUpdated || 0),
    serverTime: Date.now(),
  });
  ticketsSyncRawCache = { key: cacheKey, raw };
  return raw;
}

let ticketsSyncGzipCache = { raw: '', gzipped: null };
function getGzippedTicketsSyncPayload(rawJson) {
  if (ticketsSyncGzipCache.raw === rawJson && ticketsSyncGzipCache.gzipped) {
    return ticketsSyncGzipCache.gzipped;
  }
  const gz = zlib.gzipSync(Buffer.from(rawJson, 'utf8'), { level: 1 });
  ticketsSyncGzipCache = { raw: rawJson, gzipped: gz };
  return gz;
}

let posSyncRawCache = { key: '', raw: '' };
function getCachedPosSyncJson() {
  const cacheKey = `${Number(serverState.lastUpdated || 0)}:${lastStateFingerprint}:${(serverState.invoices || []).length}:${(serverState.tickets || []).length}`;
  if (posSyncRawCache.key === cacheKey && posSyncRawCache.raw) {
    return posSyncRawCache.raw;
  }
  const leanState = buildLeanBroadcastState(serverState, {
    includeInvoices: true,
    includeTickets: true,
    includeKitchenConsumption: false,
  });
  leanState.lastUpdated = Number(serverState.lastUpdated || 0);
  const raw = JSON.stringify(leanState);
  posSyncRawCache = { key: cacheKey, raw };
  return raw;
}

let posSyncGzipCache = { raw: '', gzipped: null };
function getGzippedPosSyncPayload(rawJson) {
  if (posSyncGzipCache.raw === rawJson && posSyncGzipCache.gzipped) {
    return posSyncGzipCache.gzipped;
  }
  const gz = zlib.gzipSync(Buffer.from(rawJson, 'utf8'), { level: 1 });
  posSyncGzipCache = { raw: rawJson, gzipped: gz };
  return gz;
}

const wss = new WebSocketServer({
  noServer: true,
  perMessageDeflate: {
    zlibDeflateOptions: { level: 1 },
    zlibInflateOptions: { chunkSize: 16 * 1024 },
    clientNoContextTakeover: true,
    serverNoContextTakeover: true,
    concurrencyLimit: 4,
    threshold: 2048,
  },
});

function bindUpgrade(srv) {
  if (!srv) return;
  srv.on('upgrade', (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });
}
bindUpgrade(server);
bindUpgrade(server5000);
if (server80) bindUpgrade(server80);

// Build lean SERVER_BROADCAST state: omits server-internal bloat (~240KB) and unchanged multi-MB ledgers
// (invoices ~1.2MB, kitchenConsumption ~816KB, tickets ~640KB) — clients preserve omitted keys untouched!
// Full state is always delivered on INIT_STATE (connect) and GET /api/sync.
const LIVE_BROADCAST_MAX_SETTLED_TICKETS = 30;
const LIVE_BROADCAST_MAX_INVOICES = 260;

function buildLeanBroadcastState(st, opts = {}) {
  const includeInvoices = opts.includeInvoices !== false;
  const includeTickets = opts.includeTickets !== false;
  const includeKitchenConsumption = opts.includeKitchenConsumption === true;
  const out = {};
  for (const k of Object.keys(st || {})) {
    if (
      k === 'printedKotDedupKeys' ||
      k === 'settledTicketIds' ||
      k === 'processedKotClientRequestIds' ||
      k === 'remotePrintOutbox'
    ) {
      continue;
    }
    if (k === 'invoices') {
      if (!includeInvoices) continue;
      const allInv = Array.isArray(st.invoices) ? st.invoices : [];
      if (allInv.length > LIVE_BROADCAST_MAX_INVOICES) {
        const recentInv = allInv.slice(0, LIVE_BROADCAST_MAX_INVOICES);
        const recentIds = new Set(recentInv.map((i) => i && i.id).filter(Boolean));
        const olderPendingRef = allInv.filter(
          (i) => i && i.id && !recentIds.has(i.id) && i.status !== 'voided' && i.status !== 'refunded' && i.referencePaymentStatus === 'pending'
        );
        out.invoices = olderPendingRef.length > 0 ? [...recentInv, ...olderPendingRef] : recentInv;
        out.isSlimInvoiceWindow = true;
      } else {
        out.invoices = allInv;
      }
      continue;
    }
    if (k === 'tickets') {
      if (!includeTickets) continue;
      const allTk = Array.isArray(st.tickets) ? st.tickets : [];
      const activeTk = allTk.filter((t) => t && !t.isSettled);
      const settledTk = allTk
        .filter((t) => t && t.isSettled)
        .sort((a, b) => Number(b.settledAt || b.timePlaced || 0) - Number(a.settledAt || a.timePlaced || 0))
        .slice(0, LIVE_BROADCAST_MAX_SETTLED_TICKETS);
      out.tickets = [...activeTk, ...settledTk];
      continue;
    }
    if (k === 'kitchenConsumption' && !includeKitchenConsumption) continue;
    if (k === 'kotSequenceState' && st.kotSequenceState && typeof st.kotSequenceState === 'object') {
      out.kotSequenceState = {
        shiftId: st.kotSequenceState.shiftId || null,
        shiftStartedAt: st.kotSequenceState.shiftStartedAt || 0,
        kitchenSeq: st.kotSequenceState.kitchenSeq || 0,
        juiceSeq: st.kotSequenceState.juiceSeq || 0,
      };
      continue;
    }
    out[k] = st[k];
  }
  return out;
}

let coalescedBroadcastTimer = null;
let coalescedBroadcastFlags = {
  includeInvoices: false,
  includeTickets: false,
  includeKitchenConsumption: false,
  senderId: 'SERVER',
  excludeWs: null,
  multipleSenders: false,
};

function scheduleCoalescedStateBroadcast(flags = {}) {
  coalescedBroadcastFlags.includeInvoices = coalescedBroadcastFlags.includeInvoices || Boolean(flags.includeInvoices);
  coalescedBroadcastFlags.includeTickets = coalescedBroadcastFlags.includeTickets || Boolean(flags.includeTickets);
  coalescedBroadcastFlags.includeKitchenConsumption =
    coalescedBroadcastFlags.includeKitchenConsumption || Boolean(flags.includeKitchenConsumption);
  if (coalescedBroadcastTimer) {
    if (coalescedBroadcastFlags.excludeWs !== (flags.excludeWs || null)) {
      coalescedBroadcastFlags.multipleSenders = true;
      coalescedBroadcastFlags.excludeWs = null;
    }
    coalescedBroadcastFlags.senderId = flags.senderId || coalescedBroadcastFlags.senderId;
    return;
  }
  coalescedBroadcastFlags.senderId = flags.senderId || 'SERVER';
  coalescedBroadcastFlags.excludeWs = flags.excludeWs || null;
  coalescedBroadcastFlags.multipleSenders = false;

  coalescedBroadcastTimer = setTimeout(() => {
    const f = { ...coalescedBroadcastFlags };
    coalescedBroadcastTimer = null;
    coalescedBroadcastFlags = {
      includeInvoices: false,
      includeTickets: false,
      includeKitchenConsumption: false,
      senderId: 'SERVER',
      excludeWs: null,
      multipleSenders: false,
    };
    const leanState = buildLeanBroadcastState(serverState, {
      includeInvoices: f.includeInvoices,
      includeTickets: f.includeTickets,
      includeKitchenConsumption: f.includeKitchenConsumption,
    });
    broadcastToClients(
      {
        type: 'SERVER_BROADCAST',
        state: leanState,
        senderId: f.senderId,
        timestamp: serverState.lastUpdated || Date.now(),
      },
      f.multipleSenders ? null : f.excludeWs
    );
  }, 80);
}

function broadcastToClients(msgObj, excludeWs = null) {
  const nowB = Date.now();
  recordRollingMetric(serverHealthMetrics.broadcastTimestamps, nowB);
  const isFullStateBroadcast = Boolean(msgObj && msgObj.type === 'SERVER_BROADCAST');
  if (isFullStateBroadcast) {
    recordRollingMetric(serverHealthMetrics.stateBroadcastTimestamps, nowB);
  }
  const wireMsg =
    isFullStateBroadcast && msgObj.state === serverState
      ? { ...msgObj, state: buildLeanBroadcastState(serverState, { includeInvoices: true, includeTickets: true, includeKitchenConsumption: false }) }
      : msgObj;
  const payload = JSON.stringify(wireMsg);
  serverHealthMetrics.recentBroadcasts.push({
    t: nowB,
    type: String(msgObj?.type || 'UNKNOWN'),
    sender: String(msgObj?.senderId || 'SERVER').slice(0, 28),
    kb: Math.round((payload.length / 1024) * 10) / 10,
  });
  if (serverHealthMetrics.recentBroadcasts.length > 20) {
    serverHealthMetrics.recentBroadcasts.splice(0, serverHealthMetrics.recentBroadcasts.length - 20);
  }
  for (const client of wss.clients) {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      // Multi-floor Wi-Fi backpressure guard (Basement -> Rooftop):
      // Never stack multiple heavy SERVER_BROADCAST frames on a slow TCP socket (prevents PONG starvation & reconnect storms).
      if (isFullStateBroadcast && client.bufferedAmount > 384 * 1024) {
        continue;
      }
      try {
        client.send(payload);
      } catch (_) { }
    }
  }
}

const recentServerPacketIds = new Set();
function hasProcessedServerPacket(packetId) {
  if (!packetId || typeof packetId !== 'string') return false;
  if (recentServerPacketIds.has(packetId)) return true;
  recentServerPacketIds.add(packetId);
  if (recentServerPacketIds.size > 300) {
    const oldest = recentServerPacketIds.values().next().value;
    if (oldest) recentServerPacketIds.delete(oldest);
  }
  return false;
}

let lastStateFingerprint = '';
function computeStateFingerprint(st) {
  try {
    const raw = JSON.stringify({
      // Order-invariant sorted arrays prevent two multi-floor clients carrying the same tickets/tables/sessions
      // in different array order from ping-ponging SERVER_BROADCAST + 3MB disk flushes at 100/min!
      tickets: (st.tickets || []).map((t) =>
        t
          ? `${t.id}:${t.status}:${t.isSettled ? 1 : 0}:${t.tableId || ''}:${Array.isArray(t.items) ? t.items.length : 0}:${t.itemsUpdatedAt || 0}:${t.stationStatuses?.main || ''}/${t.stationStatuses?.juice || ''}:${t.kotDelivery?.main?.status || ''}/${t.kotDelivery?.juice?.status || ''}`
          : ''
      ).sort(),
      deletedTicketCount: Array.isArray(st.deletedTicketIds) ? st.deletedTicketIds.length : 0,
      deletedTicketTail: Array.isArray(st.deletedTicketIds) ? [...st.deletedTicketIds.slice(-15)].sort() : [],
      deletedTableIds: Array.isArray(st.deletedTableIds) ? [...st.deletedTableIds].sort() : [],
      deletedFloorIds: Array.isArray(st.deletedFloorIds) ? [...st.deletedFloorIds].sort() : [],
      floorsLen: Array.isArray(st.floors) ? st.floors.map(f => `${f.id}:${f.name}`).sort().join(',') : '',
      tables: (st.tables || []).map(t => ({
        id: t.id,
        name: t.name,
        floor: t.floor,
        seatingType: t.seatingType,
        seats: t.seats,
        status: t.status,
        billTotal: t.billTotal,
        isPaid: t.isPaid,
        server: t.server,
        occupiedSince: t.occupiedSince,
        billedAt: t.billedAt,
        lastSettledAt: t.lastSettledAt,
        waiterPayId: t.waiterPaymentCollection?.id || '',
        ordersLen: Array.isArray(t.orders) ? t.orders.length : 0,
      })).sort((a, b) => String(a.id || '').localeCompare(String(b.id || ''))),
      onlineOrdersLen: Array.isArray(st.onlineOrders) ? st.onlineOrders.map(o => `${o.id}:${o.status}`).sort().join(',') : '',
      pendingTakeawaysKey: Array.isArray(st.pendingTakeaways)
        ? st.pendingTakeaways.map(p => `${p?.id}:${p?.status}:${p?.updatedAt || 0}:${p?.total || 0}`).sort().join(',')
        : '',
      invoicesKey: Array.isArray(st.invoices)
        ? `${st.invoices.length}:${st.invoices.reduce((m, i) => Math.max(m, Number(i?.updatedAt || 0)), 0)}:${st.invoices.slice(0, 25).map(i => `${i?.id}:${i?.status || 'paid'}:${i?.total || 0}:${i?.referencePaymentStatus || ''}:${i?.updatedAt || 0}`).join(',')}`
        : '0',
      operationalDayStartAt: Number(st.operationalDayStartAt || 0),
      invoiceSeqKey: st.invoiceSequenceState
        ? `${st.invoiceSequenceState.dayStartAt || 0}:${st.invoiceSequenceState.lastSeq || 0}:${st.invoiceSequenceState.lastPendingSeq || 0}:${Object.keys(st.invoiceSequenceState.pendingByTableId || {}).length}`
        : '',
      kotSeqKey: st.kotSequenceState
        ? `${st.kotSequenceState.shiftId || ''}:${st.kotSequenceState.kitchenSeq || 0}:${st.kotSequenceState.juiceSeq || 0}`
        : '',
      menuLen: Array.isArray(st.menuItems)
        ? st.menuItems.map(m => `${m?.id}:${m?.name}:${m?.price}:${Array.isArray(m?.variants) ? m.variants.map(v => `${v?.name}=${v?.price}`).join(',') : ''}:${(m?.imageUri || m?.imageUrl || '').slice(0, 48)}:${m?.updatedAt || 0}`).join('|')
        : '0',
      categoriesLen: Array.isArray(st.categories) ? st.categories.length : 0,
      zonesLen: Array.isArray(st.zones) ? st.zones.length : 0,
      customersLen: Array.isArray(st.customers) ? st.customers.length : 0,
      referenceHeadsState: Array.isArray(st.referenceHeads)
        ? st.referenceHeads.map(h => `${h?.id}:${h?.name}:${h?.isActive !== false ? 1 : 0}:${h?.updatedAt || 0}`).sort().join('|')
        : '',
      inventoryResetEpoch: Number(st.inventoryResetEpoch || 0),
      inventoryState: Array.isArray(st.inventory)
        ? st.inventory.map(i => `${i?.id}:${i?.stock}:${i?.location || ''}:${i?.beverageStorageMode || ''}:${i?.updatedAt || 0}`).join('|')
        : '',
      storageZonesState: Array.isArray(st.storageZones)
        ? st.storageZones.map(z => `${z?.id}:${z?.name}:${z?.type}:${z?.isActive !== false}:${z?.updatedAt || 0}`).join('|')
        : '',
      movementsKey: Array.isArray(st.stockMovements)
        ? `${st.stockMovements.length}:${st.stockMovements[0]?.id || ''}`
        : '0',
      chillerHandoversKey: Array.isArray(st.chillerHandovers)
        ? `${st.chillerHandovers.length}:${st.chillerHandovers[0]?.id || ''}`
        : '0',
      purchaseOrdersKey: Array.isArray(st.purchaseOrders)
        ? `${st.purchaseOrders.length}:${st.purchaseOrders.slice(0, 60).map(p => `${p?.id}:${p?.status}:${p?.paymentStatus || ''}:${p?.amountPaid || 0}:${p?.balanceDue || 0}`).join(',')}`
        : '0',
      supplierPaymentsKey: Array.isArray(st.supplierPayments)
        ? `${st.supplierPayments.length}:${st.supplierPayments.slice(0, 40).map(p => `${p?.id}:${p?.amount || 0}`).join(',')}`
        : '0',
      inventoryCategoriesKey: Array.isArray(st.inventoryCategories) ? st.inventoryCategories.join('|') : '',
      assetCategoriesKey: Array.isArray(st.assetCategories) ? st.assetCategories.join('|') : '',
      expenseCategoriesKey: Array.isArray(st.expenseCategories) ? st.expenseCategories.join('|') : '',
      suppliersKey: Array.isArray(st.suppliers)
        ? `${st.suppliers.length}:${st.suppliers.map(s => `${s?.id}:${s?.currentBalance || 0}:${s?.totalPurchases || 0}:${s?.updatedAt || 0}`).sort().join('|')}`
        : '0',
      recipesLen: Array.isArray(st.recipes) ? st.recipes.length : 0,
      kitchenSessionsKey: Array.isArray(st.kitchenSessions)
        ? st.kitchenSessions.slice(0, 40).map((ks) =>
          ks
            ? `${ks.id}:${ks.status}:${ks.issuedAt || 0}:${ks.acknowledgedAt || 0}:${ks.closingSubmittedAt || 0}:${ks.approvedAt || 0}:${Array.isArray(ks.lines) ? ks.lines.reduce((s, l) => s + Number(l?.issued || 0) + Number(l?.topUp || 0) + Number(l?.returned || 0), 0) : 0}:${ks.rejectionNote ? 1 : 0}`
            : ''
        ).sort().join('|')
        : '',
      kitchenManualUsageKey: Array.isArray(st.kitchenManualUsage)
        ? `${st.kitchenManualUsage.length}:${st.kitchenManualUsage[0]?.id || ''}`
        : '0',
      kitchenCashKey: Array.isArray(st.kitchenCash)
        ? `${st.kitchenCash.length}:${st.kitchenCash[0]?.id || ''}`
        : '0',
      expensesLen: Array.isArray(st.expenses) ? st.expenses.length : 0,
      salaryPaymentsLen: Array.isArray(st.salaryPayments) ? st.salaryPayments.length : 0,
      staffLedgerLen: Array.isArray(st.staffLedgerEntries)
        ? `${st.staffLedgerEntries.length}:${st.staffLedgerEntries[0]?.id || ''}`
        : '0',
      journalEntriesLen: Array.isArray(st.journalEntries)
        ? `${st.journalEntries.length}:${st.journalEntries[0]?.id || ''}`
        : '0',
      customCoaLen: Array.isArray(st.customChartAccounts) ? st.customChartAccounts.length : 0,
      assetsLen: Array.isArray(st.assets) ? st.assets.length : 0,
      damagesLen: Array.isArray(st.damageRecords) ? st.damageRecords.length : 0,
      rolesState: Array.isArray(st.roles)
        ? st.roles.map(r => ({
          id: r?.id || '',
          name: r?.name || '',
          baseRole: r?.baseRole || '',
          updatedAt: r?.updatedAt || 0,
          permissions: r?.permissions || {},
        }))
        : [],
      staffState: Array.isArray(st.staff)
        ? st.staff.map(s => ({
          id: s?.id || '',
          updatedAt: s?.updatedAt || 0,
          hasSystemAccess: s?.hasSystemAccess !== false,
          username: s?.username || '',
          name: s?.name || '',
          phone: s?.phone || '',
          designation: s?.designation || '',
          role: s?.role || '',
          customRoleId: s?.customRoleId || '',
          status: s?.status || '',
          shift: s?.shift || '',
          assignedZone: s?.assignedZone || '',
          assignedZones: s?.assignedZones || [],
          monthlySalary: s?.monthlySalary || 0,
          pin: s?.pin || '',
          maxDevices: s?.maxConcurrentDevices || 0,
          permissionOverrides: s?.permissionOverrides || null,
        }))
        : [],
      systemSettingsUpdatedAt: (st.systemSettings && st.systemSettings.updatedAt) || 0,
      lastBillPaidAlert: st.lastBillPaidAlert || null,
      lastFoodReadyAlert: st.lastFoodReadyAlert || null,
      pendingFloorOrderAlert: st.pendingFloorOrderAlert || null,
      activeStaffSessions: (st.activeStaffSessions || []).map(s => `${s.sessionId}:${s.deviceId}:${s.staffId}:${s.loginTime}`).sort(),
      revokedSessions: Object.keys(st.revokedSessions || {}).sort().join(','),
      revokedDeviceIds: Object.keys(st.revokedDeviceIds || {}).sort().join(','),
      shiftsCount: Array.isArray(st.shifts)
        ? st.shifts.slice(0, 12).map(s => `${s?.id}:${s?.status}:${s?.openingFloat || 0}:${Array.isArray(s?.cashierDrawers) ? s.cashierDrawers.map(d => `${d?.cashierId || d?.cashierName}=${d?.openingFloat || 0}`).join(',') : ''}:${s?.updatedAt || 0}`).join('|')
        : '0',
      activeShiftId: st.activeShiftId || null,
    });
    return crypto.createHash('sha256').update(raw).digest('hex');
  } catch (_) {
    return String(Date.now());
  }
}

function normalizeTakeawayGuestNameServer(raw) {
  return String(raw || '')
    .replace(/^Takeaway\s*[•·\-–]?\s*/i, '')
    .trim()
    .toLowerCase();
}

function findSettledInvoiceForPendingTakeawayServer(pt, invoicesList = []) {
  if (!pt || !pt.id) return null;
  const ptCreated = Number(pt.createdAt || pt.updatedAt || 0);
  const ptGuest = normalizeTakeawayGuestNameServer(pt.customerName);
  const ptBillRef = String(pt.pendingBillId || '').trim().toUpperCase();
  const ptItems = Array.isArray(pt.items) ? pt.items.filter((it) => it && Number(it?.qty || 0) > 0) : [];
  const ptItemsSum = Math.round(ptItems.reduce((s, it) => s + Math.max(0, Number(it?.price || 0)) * Math.max(0, Number(it?.qty || 0)), 0));
  const ptTotal = Math.round(Number(pt.total || pt.subTotal || ptItemsSum));

  for (const inv of (Array.isArray(invoicesList) ? invoicesList : [])) {
    if (!inv || !inv.id) continue;
    if (inv.status === 'voided' || inv.status === 'refunded' || inv.isUnpaidBill === true || inv.status === 'unpaid') continue;
    if (inv.pendingTakeawayId && inv.pendingTakeawayId === pt.id) return inv;
    if (inv.orderType !== 'takeaway' && inv.orderType !== 'delivery') continue;
    const invSettled = Number(inv.timeSettled || inv.timePlaced || 0);
    if (!ptCreated || !invSettled) continue;
    if (invSettled < ptCreated - 120000 || invSettled - ptCreated > 36 * 3600 * 1000) continue;
    const invTotal = Math.round(Number(inv.total || 0));
    if (ptTotal > 0 && Math.abs(invTotal - ptTotal) > 2) continue;

    const invGuest = normalizeTakeawayGuestNameServer(inv.customer?.name || inv.tableName);
    const invBillNo = String(inv.dailyInvoiceNumber || '').trim().toUpperCase();
    if ((ptGuest && invGuest && ptGuest === invGuest) || (ptBillRef && invBillNo && ptBillRef === invBillNo)) {
      return inv;
    }
  }
  return null;
}

function reconcileZombiePendingTakeawaysServer(st) {
  if (!st || !Array.isArray(st.pendingTakeaways) || !Array.isArray(st.invoices)) return 0;
  let fixedCount = 0;
  const now = Date.now();
  const updated = st.pendingTakeaways.map((pt) => {
    if (!pt || !pt.id || pt.status === 'settled' || pt.status === 'cancelled') return pt;
    const matched = findSettledInvoiceForPendingTakeawayServer(pt, st.invoices);
    if (!matched) return pt;
    fixedCount++;
    return {
      ...pt,
      status: 'settled',
      settledInvoiceId: matched.id,
      updatedAt: Math.max(now, Number(matched.timeSettled || 0), Number(pt.updatedAt || 0) + 1),
    };
  });
  if (fixedCount > 0) {
    const isTerminal = (s) => s === 'settled' || s === 'cancelled';
    const active = updated.filter((p) => p && !isTerminal(p.status)).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    const archived = updated.filter((p) => p && isTerminal(p.status)).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)).slice(0, 80);
    st.pendingTakeaways = [...active, ...archived];
  }
  return fixedCount;
}

function buildServerInventoryNameLocKey(item) {
  if (!item) return '';
  const nm = String(item.name || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const loc = String(item.location || 'Main Central Store').replace(/\s+/g, ' ').trim().toLowerCase();
  return nm ? `${nm}::${loc}` : '';
}

function mergeKitchenSessionsSafely(currList, incList, deletedRecSet = null) {
  const statusRank = (st) => {
    if (st === 'closed') return 4;
    if (st === 'pending_approval') return 3;
    if (st === 'issued') return 2;
    return 1; // draft
  };
  const sessionFreshnessTs = (s) => Math.max(
    Number(s?.approvedAt || 0),
    Number(s?.closingSubmittedAt || 0),
    Number(s?.acknowledgedAt || 0),
    Number(s?.issuedAt || 0),
    Number(s?.createdAt || 0),
    Number(s?.updatedAt || 0)
  );
  const sMap = new Map();
  for (const c of (Array.isArray(currList) ? currList : [])) {
    if (c && c.id && (!deletedRecSet || !deletedRecSet.has(c.id))) {
      sMap.set(c.id, c);
    }
  }
  for (const inc of (Array.isArray(incList) ? incList : [])) {
    if (!inc || !inc.id || (deletedRecSet && deletedRecSet.has(inc.id))) continue;
    const prev = sMap.get(inc.id);
    if (!prev) {
      sMap.set(inc.id, inc);
      continue;
    }
    const prevRank = statusRank(prev.status);
    const incRank = statusRank(inc.status);
    const prevTs = sessionFreshnessTs(prev);
    const incTs = sessionFreshnessTs(inc);
    // Allow explicit reject (pending_approval -> issued with rejectionNote) OR status progression OR newer timestamp / topUp increment
    const isExplicitReject = prev.status === 'pending_approval' && inc.status === 'issued' && Boolean(inc.rejectionNote);
    const prevTopUpSum = Array.isArray(prev.lines) ? prev.lines.reduce((s, l) => s + Number(l?.topUp || 0) + Number(l?.localPurchased || 0), 0) : 0;
    const incTopUpSum = Array.isArray(inc.lines) ? inc.lines.reduce((s, l) => s + Number(l?.topUp || 0) + Number(l?.localPurchased || 0), 0) : 0;
    if (
      isExplicitReject ||
      incRank > prevRank ||
      (incRank === prevRank && (incTs > prevTs || incTopUpSum > prevTopUpSum || (incTs === prevTs && Boolean(inc.acknowledgedAt) && !prev.acknowledgedAt)))
    ) {
      sMap.set(inc.id, { ...prev, ...inc });
    }
  }
  return Array.from(sMap.values())
    .sort((a, b) => Number(b.createdAt || b.issuedAt || 0) - Number(a.createdAt || a.issuedAt || 0))
    .slice(0, 60);
}

function mergeInventoryWithNameLocDedup(currInv, incInv, deletedInvSet, existingDeletedIds = []) {
  const nextDeletedIds = Array.isArray(existingDeletedIds) ? [...existingDeletedIds] : [];
  const invMap = new Map();
  const nameLocToCanonId = new Map();

  for (const c of (Array.isArray(currInv) ? currInv : [])) {
    if (!c || !c.id || deletedInvSet.has(c.id)) continue;
    const k = buildServerInventoryNameLocKey(c);
    if (k && nameLocToCanonId.has(k)) {
      const canonId = nameLocToCanonId.get(k);
      const prev = invMap.get(canonId);
      if (prev && (Number(c.updatedAt) || 0) > (Number(prev.updatedAt) || 0)) {
        invMap.set(canonId, { ...prev, ...c, id: canonId, itemCode: prev.itemCode || c.itemCode });
      }
      if (!deletedInvSet.has(c.id)) {
        deletedInvSet.add(c.id);
        nextDeletedIds.push(c.id);
      }
      continue;
    }
    invMap.set(c.id, c);
    if (k) nameLocToCanonId.set(k, c.id);
  }

  for (const inc of (Array.isArray(incInv) ? incInv : [])) {
    if (!inc || !inc.id || deletedInvSet.has(inc.id)) continue;
    const prevById = invMap.get(inc.id);
    if (prevById) {
      if ((Number(inc.updatedAt) || 0) >= (Number(prevById.updatedAt) || 0)) {
        invMap.set(inc.id, { ...prevById, ...inc });
      }
      continue;
    }
    const k = buildServerInventoryNameLocKey(inc);
    if (k && nameLocToCanonId.has(k)) {
      const canonId = nameLocToCanonId.get(k);
      const canon = invMap.get(canonId);
      if (canon && (Number(inc.updatedAt) || 0) > (Number(canon.updatedAt) || 0)) {
        invMap.set(canonId, { ...canon, ...inc, id: canonId, name: canon.name || String(inc.name || '').replace(/\s+/g, ' ').trim(), itemCode: canon.itemCode || inc.itemCode });
      }
      if (inc.id !== canonId && !deletedInvSet.has(inc.id)) {
        deletedInvSet.add(inc.id);
        nextDeletedIds.push(inc.id);
      }
      continue;
    }
    invMap.set(inc.id, inc);
    if (k) nameLocToCanonId.set(k, inc.id);
  }

  return {
    inventory: Array.from(invMap.values()),
    deletedInventoryIds: Array.from(new Set(nextDeletedIds)).slice(-2000),
  };
}

function applyStateUpdate(partialState, senderId, originWs = null, options = {}) {
  if (!partialState || typeof partialState !== 'object') return;

  const prevFingerprint = lastStateFingerprint || computeStateFingerprint(serverState);
  const serverNow = Date.now();
  const clampFutureTs = (ts) => {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return ts;
    return n > serverNow + 15000 ? serverNow : n;
  };
  if (Array.isArray(partialState.tables)) {
    partialState = {
      ...partialState,
      tables: partialState.tables.map((t) =>
        t && typeof t === 'object'
          ? {
            ...t,
            ...(t.occupiedSince ? { occupiedSince: clampFutureTs(t.occupiedSince) } : {}),
            ...(t.ordersUpdatedAt ? { ordersUpdatedAt: clampFutureTs(t.ordersUpdatedAt) } : {}),
            ...(t.billedAt ? { billedAt: clampFutureTs(t.billedAt) } : {}),
            ...(t.lastSettledAt ? { lastSettledAt: clampFutureTs(t.lastSettledAt) } : {}),
            ...(t.lastMovedAt ? { lastMovedAt: clampFutureTs(t.lastMovedAt) } : {}),
          }
          : t
      ),
    };
  }
  if (Array.isArray(partialState.tickets)) {
    partialState = {
      ...partialState,
      tickets: partialState.tickets.map((tk) =>
        tk && typeof tk === 'object'
          ? {
            ...tk,
            ...(tk.timePlaced ? { timePlaced: clampFutureTs(tk.timePlaced) } : {}),
            ...(tk.settledAt ? { settledAt: clampFutureTs(tk.settledAt) } : {}),
            ...(tk.lastMovedAt ? { lastMovedAt: clampFutureTs(tk.lastMovedAt) } : {}),
          }
          : tk
      ),
    };
  }
  if (Array.isArray(partialState.invoices)) {
    partialState = {
      ...partialState,
      invoices: partialState.invoices.map((inv) =>
        inv && typeof inv === 'object'
          ? {
            ...inv,
            ...(inv.timePlaced ? { timePlaced: clampFutureTs(inv.timePlaced) } : {}),
            ...(inv.timeSettled ? { timeSettled: clampFutureTs(inv.timeSettled) } : {}),
          }
          : inv
      ),
    };
  }

  // Merge state keys safely (shifts/activeShiftId BEFORE tickets so shift open resets KOT sequence first!)
  // NOTE: operationalDayStartAt & invoiceSequenceState are merged with monotonic high-water guards right below,
  // so they MUST NOT appear in allowedKeys (otherwise the generic else-branch clobbers lastSeq backwards!).
  let modified = false;
  let hasNewSessionRevocation = false;
  const allowedKeys = ['systemSettings', 'deletedTicketIds', 'deletedTableIds', 'deletedFloorIds', 'floors', 'inventoryResetEpoch', 'deletedInventoryIds', 'deletedStorageZoneIds', 'deletedInventoryCategories', 'deletedRecordIds', 'shifts', 'activeShiftId', 'tableMoveLogs', 'lastTableMoveAlert', 'tickets', 'pendingTakeaways', 'tables', 'onlineOrders', 'pendingFloorOrderAlert', 'appUsers', 'appUserLogs', 'invoices', 'menuItems', 'categories', 'regions', 'zones', 'staff', 'attendance', 'salaryPayments', 'staffLedgerEntries', 'feedbacks', 'salesReturns', 'customers', 'referenceHeads', 'reservations', 'lastBillPaidAlert', 'lastFoodReadyAlert', 'cancelledOrderLogs', 'lastOrderCancelledAlert', 'serviceRequests', 'playlandTickets', 'playlandRides', 'inventory', 'storageZones', 'inventoryCategories', 'assetCategories', 'expenseCategories', 'stockMovements', 'chillerHandovers', 'expenses', 'journalEntries', 'customChartAccounts', 'feedback', 'unavailableItemIds', 'suppliers', 'purchaseOrders', 'supplierPayments', 'customerLedgerEntries', 'recipes', 'kitchenSessions', 'kitchenConsumption', 'kitchenManualUsage', 'kitchenCash', 'kitchenSettings', 'assets', 'damageRecords', 'roles', 'activeStaffSessions', 'revokedDeviceIds'];
  if (partialState.operationalDayStartAt !== undefined) {
    const incDayStart = Number(partialState.operationalDayStartAt || 0);
    const curDayStart = Number(serverState.operationalDayStartAt || 0);
    if (curDayStart === 0 ? incDayStart > 0 : incDayStart > curDayStart + 600000) {
      serverState.operationalDayStartAt = incDayStart;
      serverState.invoiceSequenceState = { dayStartAt: incDayStart, lastSeq: 0, lastPendingSeq: 0, pendingByTableId: {} };
      modified = true;
    }
  }
  if (partialState.invoiceSequenceState && typeof partialState.invoiceSequenceState === 'object') {
    const incSeq = partialState.invoiceSequenceState;
    const curSeq = serverState.invoiceSequenceState || { dayStartAt: 0, lastSeq: 0, lastPendingSeq: 0, pendingByTableId: {} };
    const incDay = Number(incSeq.dayStartAt || 0);
    const curDay = Number(curSeq.dayStartAt || 0);
    const rawIncLast = Number(incSeq.lastSeq || 0);
    const safeIncLast = rawIncLast < 10000 ? rawIncLast : Number(curSeq.lastSeq || 0);
    const rawIncPend = Number(incSeq.lastPendingSeq || 0);
    const safeIncPend = rawIncPend < 10000 ? rawIncPend : Number(curSeq.lastPendingSeq || 0);
    const normalizePendingMap = (m) => {
      const out = {};
      if (!m || typeof m !== 'object') return out;
      for (const [k, v] of Object.entries(m)) {
        const n = typeof v === 'object' && v ? Number(v.seq || 0) : Number(v || 0);
        if (k && n > 0 && n < 10000) out[k] = n;
      }
      return out;
    };
    const effectiveDay = curDay || incDay || getEffectiveOperationalDayStartAt();
    const curHigh = Math.max(Number(curSeq.lastSeq || 0), Number(curSeq.lastPendingSeq || 0));
    const filteredIncPending = {};
    for (const [pk, pv] of Object.entries(normalizePendingMap(incSeq.pendingByTableId))) {
      if (pv <= curHigh + 5) filteredIncPending[pk] = pv;
    }
    const mergedPending = sanitizeServerPendingByTableMap({
      ...filteredIncPending,
      ...normalizePendingMap(curSeq.pendingByTableId),
    }, effectiveDay);
    const activeShiftAnchored = Boolean(
      (serverState.activeShiftId ||
        (serverState.kotSequenceState?.shiftId && String(serverState.kotSequenceState.shiftId).startsWith('SH-'))) &&
      curDay > 0
    );
    if (incDay > curDay + 600000 && !activeShiftAnchored && incDay <= Date.now() + 600000) {
      const carriedCurPending = sanitizeServerPendingByTableMap({
        ...normalizePendingMap(curSeq.pendingByTableId),
        ...normalizePendingMap(incSeq.pendingByTableId),
      }, incDay);
      const maxCarriedPend = Object.values(carriedCurPending).reduce((mx, v) => Math.max(mx, Number(v || 0)), 0);
      const preservedLast = safeIncLast > 0 ? Math.max(safeIncLast, maxCarriedPend) : Math.max(curHigh, maxCarriedPend);
      serverState.invoiceSequenceState = {
        dayStartAt: incDay,
        lastSeq: preservedLast,
        lastPendingSeq: Math.max(preservedLast, safeIncPend, maxCarriedPend),
        pendingByTableId: carriedCurPending,
      };
      modified = true;
    } else if (incDay > curDay + 600000 || incDay === curDay || (curDay > 0 && Math.abs(incDay - curDay) <= 600000)) {
      const cappedIncLast = safeIncLast <= curHigh + 5 ? safeIncLast : curHigh;
      const cappedIncPend = safeIncPend <= curHigh + 5 ? safeIncPend : curHigh;
      const nextHigh = Math.max(curHigh, cappedIncLast, cappedIncPend);
      serverState.invoiceSequenceState = {
        dayStartAt: curDay || incDay,
        lastSeq: nextHigh,
        lastPendingSeq: nextHigh,
        pendingByTableId: mergedPending,
      };
      modified = true;
    }
  }

  if (!Array.isArray(serverState.deletedTableIds)) serverState.deletedTableIds = [];
  if (Array.isArray(partialState.deletedTableIds) && partialState.deletedTableIds.length > 0) {
    serverState.deletedTableIds = Array.from(new Set([...serverState.deletedTableIds, ...partialState.deletedTableIds])).slice(-500);
    modified = true;
  }
  const deletedTableSet = new Set(serverState.deletedTableIds);

  if (!Array.isArray(serverState.deletedFloorIds)) serverState.deletedFloorIds = [];
  if (Array.isArray(partialState.deletedFloorIds) && partialState.deletedFloorIds.length > 0) {
    serverState.deletedFloorIds = Array.from(new Set([...serverState.deletedFloorIds, ...partialState.deletedFloorIds])).slice(-200);
    modified = true;
  }
  const deletedFloorSet = new Set(serverState.deletedFloorIds);

  // Epoch barrier: if server executed a Clean Slate Reset, ignore pre-reset inventory/categories/movements from stale devices!
  const currInvEpoch = Number(serverState.inventoryResetEpoch || 0);
  const incInvEpoch = Number(partialState.inventoryResetEpoch || 0);
  const isStaleInventoryClient = currInvEpoch > 0 && incInvEpoch < currInvEpoch;
  if (incInvEpoch > currInvEpoch) {
    serverState.inventoryResetEpoch = incInvEpoch;
    serverState.inventory = Array.isArray(partialState.inventory)
      ? partialState.inventory.filter((i) => i && !isLegacyDummyInventoryId(i.id))
      : [];
    serverState.inventoryCategories = Array.isArray(partialState.inventoryCategories) ? partialState.inventoryCategories : [];
    serverState.stockMovements = [];
    serverState.chillerHandovers = [];
    modified = true;
  }

  // Track explicit deletions for inventory, storageZones, inventoryCategories & operational records so out-of-sync clients never wipe live entries
  if (!Array.isArray(serverState.deletedInventoryIds)) serverState.deletedInventoryIds = [];
  if (!Array.isArray(serverState.deletedStorageZoneIds)) serverState.deletedStorageZoneIds = [];
  if (!Array.isArray(serverState.deletedInventoryCategories)) serverState.deletedInventoryCategories = [];
  if (!Array.isArray(serverState.deletedRecordIds)) serverState.deletedRecordIds = [];
  const liveInvoiceIds = new Set(
    (Array.isArray(serverState.invoices) ? serverState.invoices : []).map((i) => i && i.id).filter(Boolean)
  );
  // Self-heal: never keep an active live invoice ID inside deletedRecordIds
  if (serverState.deletedRecordIds.some((id) => liveInvoiceIds.has(id))) {
    serverState.deletedRecordIds = serverState.deletedRecordIds.filter((id) => id && !liveInvoiceIds.has(id));
    modified = true;
  }
  if (Array.isArray(partialState.deletedRecordIds) && partialState.deletedRecordIds.length > 0) {
    // Never allow any stale client or peer cache to delete existing live invoices via deletedRecordIds
    const filteredDeletedRecs = partialState.deletedRecordIds.filter(
      (id) => id && !liveInvoiceIds.has(id) && !/^INV-([1-9]\d{0,2})$/i.test(String(id))
    );
    if (filteredDeletedRecs.length > 0) {
      serverState.deletedRecordIds = Array.from(new Set([...serverState.deletedRecordIds, ...filteredDeletedRecs])).slice(-2000);
      modified = true;
    }
  }
  if (partialState.dayResetWindow && typeof partialState.dayResetWindow === 'object') {
    const incWinTo = Number(partialState.dayResetWindow.toTs || 0);
    const curWinTo = Number(serverState.dayResetWindow?.toTs || 0);
    if (incWinTo > curWinTo) {
      serverState.dayResetWindow = {
        fromTs: Number(partialState.dayResetWindow.fromTs || 0),
        toTs: incWinTo,
      };
      modified = true;
    }
  }
  const deletedRecSet = new Set(serverState.deletedRecordIds);
  if (!isStaleInventoryClient && Array.isArray(partialState.deletedInventoryCategories) && partialState.deletedInventoryCategories.length > 0) {
    serverState.deletedInventoryCategories = Array.from(new Set([...serverState.deletedInventoryCategories, ...partialState.deletedInventoryCategories])).slice(-300);
    modified = true;
  }
  const deletedInvCatSet = new Set((serverState.deletedInventoryCategories || []).map((c) => String(c).toLowerCase()));
  if (!isStaleInventoryClient && Array.isArray(partialState.deletedInventoryIds) && partialState.deletedInventoryIds.length > 0) {
    serverState.deletedInventoryIds = Array.from(new Set([...serverState.deletedInventoryIds, ...partialState.deletedInventoryIds])).slice(-2000);
    modified = true;
  }
  if (Array.isArray(partialState.deletedStorageZoneIds) && partialState.deletedStorageZoneIds.length > 0) {
    serverState.deletedStorageZoneIds = Array.from(new Set([...serverState.deletedStorageZoneIds, ...partialState.deletedStorageZoneIds])).slice(-300);
    modified = true;
  }
  const deletedInvSet = new Set(serverState.deletedInventoryIds);
  const deletedZoneSet = new Set(serverState.deletedStorageZoneIds);

  // Pre-collect any ticket IDs explicitly deleted or belonging to tables being newly billed/settled in this update
  if (!Array.isArray(serverState.deletedTicketIds)) {
    serverState.deletedTicketIds = [];
  }
  const incomingDeleted = Array.isArray(partialState.deletedTicketIds) ? partialState.deletedTicketIds : [];
  const incomingTicketMapForRetire = new Map(
    (Array.isArray(partialState.tickets) ? partialState.tickets : [])
      .filter(tk => tk && tk.id)
      .map(tk => [tk.id, tk])
  );
  const incomingMovedFromIds = new Set(
    [
      ...(Array.isArray(partialState.tableMoveLogs) ? partialState.tableMoveLogs : []),
      ...(Array.isArray(serverState.tableMoveLogs) ? serverState.tableMoveLogs : []).filter(l => l && Date.now() - (l.timestamp || 0) < 120000),
    ]
      .filter(l => l && l.fromTableId)
      .map(l => l.fromTableId)
  );
  const autoSettledTicketIds = new Set();
  if (Array.isArray(partialState.tables) && Array.isArray(serverState.tables)) {
    const currTableMap = new Map(serverState.tables.map(t => [t.id, t]));
    for (const incT of partialState.tables) {
      if (!incT || !incT.id) continue;
      const currT = currTableMap.get(incT.id);
      if (!currT) continue;
      // Skip retiring tickets when the table was vacated via Move Table rather than settled/billed
      const isMoveVacated =
        (incT.status === 'available' && incT.lastMovedAt && (!incT.lastSettledAt || incT.lastMovedAt >= incT.lastSettledAt)) ||
        (incT.status === 'available' && incomingMovedFromIds.has(incT.id));
      if (isMoveVacated) continue;
      const currLatestActivityTs = Math.max(
        Number(currT.occupiedSince) || 0,
        Number(currT.ordersUpdatedAt) || 0,
        Number(currT.billedAt) || 0,
        Number(currT.lastSettledAt) || 0
      );
      const incSettledTs = Number(incT.lastSettledAt) || 0;
      const newlyBilled = currT.status !== 'billed' && incT.status === 'billed' && incT.isPaid;
      // Never let a stale untouched client with old lastSettledAt (e.g. from morning or KDS) retire active KOTs!
      const newlySettledByTimestamp =
        (currT.status === 'occupied' || currT.status === 'billed') &&
        incT.status === 'available' &&
        incSettledTs > 0 &&
        incSettledTs > currLatestActivityTs;
      if (newlyBilled || newlySettledByTimestamp) {
        const cutoff = incT.lastSettledAt || Date.now();
        const nowRetire = Date.now();
        const allKnownInvoices = [
          ...(Array.isArray(partialState.invoices) ? partialState.invoices : []),
          ...(Array.isArray(serverState.invoices) ? serverState.invoices : []),
        ];
        const allKnownCancels = [
          ...(Array.isArray(partialState.cancelledOrderLogs) ? partialState.cancelledOrderLogs : []),
          ...(Array.isArray(serverState.cancelledOrderLogs) ? serverState.cancelledOrderLogs : []),
        ];
        for (let idx = 0; idx < (serverState.tickets || []).length; idx++) {
          const tk = serverState.tickets[idx];
          if (tk && !tk.isSettled && tk.tableId === incT.id && (!tk.timePlaced || tk.timePlaced <= cutoff + 2000)) {
            const incTk = incomingTicketMapForRetire.get(tk.id);
            if (incTk && incTk.tableId && incTk.tableId !== incT.id && (incTk.lastMovedAt || 0) > 0) {
              continue;
            }
            // Anti-Vanish Guard: never let a stale 'available' echo retire active KOTs (even moved tables >30s old)
            // unless backed by an actual invoice or cancel log for this table/ticket!
            if (!newlyBilled) {
              const hasBackingInvoice = allKnownInvoices.some(
                (inv) => inv && inv.tableId === incT.id && Number(inv.timeSettled || inv.timePlaced || 0) >= Number(tk.timePlaced || 0) - 5000
              );
              const hasBackingCancel = allKnownCancels.some(
                (c) => c && (c.ticketId === tk.id || c.tableId === incT.id) && Number(c.cancelledAt || 0) >= Number(tk.timePlaced || 0) - 5000
              );
              if (!hasBackingInvoice && !hasBackingCancel) {
                continue;
              }
            }
            autoSettledTicketIds.add(tk.id);
            serverState.tickets[idx] = archiveServerTicketForSettlement(tk, cutoff);
          }
        }
      }
    }
  }
  const explicitCancelledIds = new Set(
    [
      ...(Array.isArray(partialState.cancelledOrderLogs) ? partialState.cancelledOrderLogs : []),
      ...(Array.isArray(serverState.cancelledOrderLogs) ? serverState.cancelledOrderLogs : []),
    ]
      .filter(l => l && l.ticketId && (l.cancelledAt || l.timestamp) && Math.abs(Date.now() - Number(l.cancelledAt || l.timestamp)) < 180000)
      .map(l => l.ticketId)
  );
  const explicitCancelledTableIds = new Set(
    [
      ...(Array.isArray(partialState.cancelledOrderLogs) ? partialState.cancelledOrderLogs : []),
      ...(Array.isArray(serverState.cancelledOrderLogs) ? serverState.cancelledOrderLogs : []),
    ]
      .filter(l => l && l.tableId && (l.cancelledAt || l.timestamp) && Math.abs(Date.now() - Number(l.cancelledAt || l.timestamp)) < 180000)
      .map(l => l.tableId)
  );
  const incomingMinusTableIds = new Set(
    (Array.isArray(partialState.tickets) ? partialState.tickets : [])
      .filter(tk => tk && tk.tableId && isCancelOrMinusTicket(tk) && Math.abs(Date.now() - Number(tk.timePlaced || 0)) < 180000)
      .map(tk => tk.tableId)
  );
  const serverTicketById = new Map(
    (Array.isArray(serverState.tickets) ? serverState.tickets : [])
      .filter(t => t && t.id)
      .map(t => [t.id, t])
  );
  const filteredIncomingDeleted = incomingDeleted.filter(id => {
    if (autoSettledTicketIds.has(id) && !explicitCancelledIds.has(id)) return false;
    const ext = serverTicketById.get(id);
    if (ext) {
      const hasAuthCancel =
        explicitCancelledIds.has(id) ||
        (ext.tableId && (explicitCancelledTableIds.has(ext.tableId) || incomingMinusTableIds.has(ext.tableId)));
      if ((ext.isSettled || ext.status === 'served') && !hasAuthCancel) {
        const idx = (serverState.tickets || []).findIndex(t => t && t.id === id);
        if (idx >= 0) {
          serverState.tickets[idx] = archiveServerTicketForSettlement(serverState.tickets[idx], Date.now());
        }
        return false;
      }
      // Protect active unsettled pending/cooking/ready KOTs (e.g. Order Taker floor Add-On!) from silent deletion by a stale POS cart!
      if (!ext.isSettled && ext.tableId !== 'SETTLED-HISTORY' && ext.tableId !== 'SETTLED-ORDER' && !hasAuthCancel) {
        return false;
      }
    }
    return true;
  });
  const existingDeletedTicketSet = new Set(serverState.deletedTicketIds);
  const newlyRelevantDeleted = filteredIncomingDeleted.filter((id) => {
    if (!id || existingDeletedTicketSet.has(id)) return false;
    // Prevent 400-element sliding-window ping-pong across devices holding different old tombstones:
    // Only record an incoming deletedTicketId if it deletes a live ticket on server, is a fresh cancel (<2m), or list is below cap.
    return serverTicketById.has(id) || explicitCancelledIds.has(id) || serverState.deletedTicketIds.length < 400;
  });
  if (newlyRelevantDeleted.length > 0) {
    serverState.deletedTicketIds = Array.from(
      new Set([...serverState.deletedTicketIds, ...newlyRelevantDeleted])
    ).slice(-1200);
  }
  const deletedSet = new Set(serverState.deletedTicketIds);
  const prevInvoicesSig = `${(serverState.invoices || []).length}:${(serverState.invoices || []).reduce((m, i) => Math.max(m, Number(i?.updatedAt || 0)), 0)}:${(serverState.invoices || []).slice(0, 10).map((i) => `${i?.id}:${i?.status || ''}:${i?.total || 0}`).join(',')}`;
  const prevTicketsSig = (serverState.tickets || []).map((t) => t ? `${t.id}:${t.status}:${t.isSettled ? 1 : 0}:${t.tableId || ''}:${(t.items || []).length}:${t.itemsUpdatedAt || 0}` : '').join('|');
  const prevKcLen = Array.isArray(serverState.kitchenConsumption) ? serverState.kitchenConsumption.length : 0;

  // Merge printedKotDedupKeys from Master/peers so secondary servers NEVER re-queue KOTs already printed by Master!
  if (Array.isArray(partialState.printedKotDedupKeys) && partialState.printedKotDedupKeys.length > 0) {
    for (const pk of partialState.printedKotDedupKeys) {
      if (typeof pk === 'string' && pk) {
        serverAutoPrintedTicketIds.add(pk);
        enqueuedStationKotKeys.add(pk);
      }
    }
    serverState.printedKotDedupKeys = Array.from(serverAutoPrintedTicketIds).slice(-1500);
  }

  for (const key of allowedKeys) {
    if (partialState[key] !== undefined) {
      if (key === 'deletedTicketIds') {
        modified = true;
      } else if (key === 'tickets') {
        const incomingTickets = Array.isArray(partialState.tickets) ? partialState.tickets : [];
        const existingTickets = Array.isArray(serverState.tickets) ? serverState.tickets : [];

        // Status hierarchy: pending -> cooking -> ready -> served
        const STATUS_RANK = { pending: 0, cooking: 1, ready: 2, served: 3 };

        const existingMap = new Map(existingTickets.filter(t => t && t.id).map(t => [t.id, t]));
        const existingOriginalIdSet = new Set(
          existingTickets.filter(t => t && t.originalClientTicketId).map(t => String(t.originalClientTicketId))
        );
        const incomingMap = new Map(incomingTickets.filter(t => t && t.id).map(t => [t.id, t]));
        const settledIdSet = new Set(Array.isArray(serverState.settledTicketIds) ? serverState.settledTicketIds : []);
        const newlyRemintedTickets = [];
        const currentTablesById = new Map(
          (Array.isArray(serverState.tables) ? serverState.tables : [])
            .filter(t => t && t.id)
            .map(t => [t.id, t])
        );
        const incomingTableByIdForTickets = new Map(
          (Array.isArray(partialState.tables) ? partialState.tables : [])
            .filter(t => t && t.id)
            .map(t => [t.id, t])
        );
        // Incoming keys first so newest KOTs appear at the top of KDS/POS
        const allTicketIds = new Set([...incomingMap.keys(), ...existingMap.keys()]);
        const mergedList = [];

        for (const tId of allTicketIds) {
          // Never resurrect a ticket that has been billed, settled, or dismissed
          if (deletedSet.has(tId)) continue;

          const inc = incomingMap.get(tId);
          const ext = existingMap.get(tId);

          if (!ext && inc) {
            // If server already re-minted this exact client ticket ID (e.g. from /api/pos/send-kot), ignore the stale original ID!
            if (existingOriginalIdSet.has(tId)) continue;

            // Cross-Day Legacy APK Protection: if a legacy non-dated ID (e.g. "KOT-45") is in settledIdSet from an earlier day
            // (already aged out of serverState.tickets), DO NOT silently drop a brand-new order placed in the last 15 mins!
            if (settledIdSet.has(tId) && !inc.isSettled) {
              const isLegacyNonDatedId = !/^KOT-\d{8}-/i.test(tId);
              const incPlacedTs = Number(inc.timePlaced || 0);
              const currTbl = inc.tableId ? currentTablesById.get(inc.tableId) : null;
              const isFreshOrder =
                isLegacyNonDatedId &&
                incPlacedTs > 0 &&
                Math.abs(serverNow - incPlacedTs) <= 15 * 60 * 1000 &&
                (!currTbl?.lastSettledAt || incPlacedTs > Number(currTbl.lastSettledAt) + 2000);
              if (!isFreshOrder) continue;

              const dCol = new Date(incPlacedTs);
              const ymdCol = `${dCol.getFullYear()}${String(dCol.getMonth() + 1).padStart(2, '0')}${String(dCol.getDate()).padStart(2, '0')}`;
              const reMintedId = `KOT-${ymdCol}-${Number(inc.unifiedOrderSeq || 0) || tId.replace(/^KOT-/i, '')}-R${Number(inc.roundNumber || 1)}-${Math.random().toString(36).slice(2, 6)}`;
              const reMintedTk = { ...inc, id: reMintedId, originalClientTicketId: tId };
              console.warn(`🛡️ [KOT LEGACY-APK GUARD] Re-minted fresh ${tId} -> ${reMintedId} (bypassing stale cross-day settledTicketIds collision)`);
              mergedList.push(reMintedTk);
              newlyRemintedTickets.push(reMintedTk);
              continue;
            }
            if (!inc.isSettled && inc.tableId && !autoSettledTicketIds.has(tId)) {
              const currTbl = currentTablesById.get(inc.tableId);
              const incTbl = incomingTableByIdForTickets.get(inc.tableId);
              const clientSawLatestSettlement = Boolean(
                incTbl &&
                (incTbl.status === 'occupied' || incTbl.status === 'billed') &&
                Number(currTbl?.lastSettledAt || 0) > 0 &&
                Number(incTbl.lastSettledAt || 0) >= Number(currTbl?.lastSettledAt || 0) &&
                serverNow - Number(inc.timePlaced || 0) < 2 * 60 * 60 * 1000
              );
              const incTableNewlyOccupied =
                incTbl &&
                (incTbl.status === 'occupied' || incTbl.status === 'billed') &&
                (Number(incTbl.occupiedSince || 0) > Number(currTbl?.lastSettledAt || 0) || clientSawLatestSettlement);
              if (
                currTbl &&
                currTbl.lastSettledAt &&
                Number(inc.timePlaced || 0) > 0 &&
                Number(inc.timePlaced) <= Number(currTbl.lastSettledAt) &&
                !incTableNewlyOccupied
              ) {
                recordSettledTicketId(tId);
                continue;
              }
            }
          }

          if (inc && ext) {
            // CROSS-DAY KOT ID COLLISION GUARD (Prevents Dec 3 KOT-124 in SETTLED-HISTORY from swallowing Dec 5 KOT-124!):
            // If existing ticket was settled > 60s BEFORE the incoming brand-new active ticket was placed, they are
            // two completely different orders from different days/sittings — preserve old history AND keep new ticket active with unique ID!
            const extSettledTs = Number(ext.settledAt || ext.timePlaced || 0);
            const incPlacedTs = Number(inc.timePlaced || 0);
            if (
              ext.isSettled &&
              !inc.isSettled &&
              incPlacedTs > 0 &&
              extSettledTs > 0 &&
              incPlacedTs > extSettledTs + 60000
            ) {
              mergedList.push(ext);
              const alreadyRemintedLive = (Array.isArray(serverState.tickets) ? serverState.tickets : []).some(
                (t) =>
                  t &&
                  !t.isSettled &&
                  String(t.tableId || '') === String(inc.tableId || '') &&
                  (t.originalClientTicketId === tId ||
                    (Number(t.roundNumber || 1) === Number(inc.roundNumber || 1) &&
                      Math.abs(Number(t.timePlaced || 0) - incPlacedTs) < 60000))
              );
              if (!alreadyRemintedLive) {
                const dCol = new Date(incPlacedTs);
                const ymdCol = `${dCol.getFullYear()}${String(dCol.getMonth() + 1).padStart(2, '0')}${String(dCol.getDate()).padStart(2, '0')}`;
                const reMintedId = `KOT-${ymdCol}-${Number(inc.unifiedOrderSeq || 0) || tId.replace(/^KOT-/i, '')}-R${Number(inc.roundNumber || 1)}-${Math.random().toString(36).slice(2, 6)}`;
                const reMintedTk = { ...inc, id: reMintedId, originalClientTicketId: tId };
                console.warn(`🛡️ [KOT COLLISION GUARD] Re-minted live ${tId} -> ${reMintedId} so old settled history (${new Date(extSettledTs).toISOString()}) cannot swallow active table order!`);
                mergedList.push(reMintedTk);
                newlyRemintedTickets.push(reMintedTk);
              }
              continue;
            }
            const extRank = STATUS_RANK[ext.status] ?? 0;
            const incRank = STATUS_RANK[inc.status] ?? 0;
            let chosen = extRank > incRank ? { ...ext } : { ...inc };

            // Preserve server-assigned unified order / station KOT/SOT sequences across all sync packets
            const serverLockedTblSeq = !ext.isSettled && ext.tableId
              ? Number(serverState.invoiceSequenceState?.pendingByTableId?.[ext.tableId] || 0)
              : 0;
            if (serverLockedTblSeq > 0) {
              chosen.unifiedOrderSeq = serverLockedTblSeq;
              chosen.invoiceNumber = `INV-${serverLockedTblSeq}`;
            } else if ((ext.unifiedOrderSeq ?? inc.unifiedOrderSeq) !== undefined) {
              chosen.unifiedOrderSeq = ext.unifiedOrderSeq ?? inc.unifiedOrderSeq;
              chosen.invoiceNumber = ext.invoiceNumber || inc.invoiceNumber;
            }
            if ((ext.kitchenKotSeq ?? inc.kitchenKotSeq) !== undefined) {
              chosen.kitchenKotSeq = ext.kitchenKotSeq ?? inc.kitchenKotSeq;
            }
            if ((ext.juiceKotSeq ?? inc.juiceKotSeq) !== undefined) {
              chosen.juiceKotSeq = ext.juiceKotSeq ?? inc.juiceKotSeq;
            }
            if (ext.kotShiftId || inc.kotShiftId) {
              chosen.kotShiftId = ext.kotShiftId || inc.kotShiftId;
            }

            // Preserve latest Move Table relocation regardless of status rank
            const extMovedAt = Number(ext.lastMovedAt) || 0;
            const incMovedAt = Number(inc.lastMovedAt) || 0;
            if (incMovedAt > extMovedAt) {
              chosen.tableId = inc.tableId;
              chosen.tableName = inc.tableName;
              chosen.notes = inc.notes;
              chosen.lastMovedAt = incMovedAt;
              chosen.movedFromTableId = inc.movedFromTableId || ext.tableId;
            } else if (extMovedAt > incMovedAt) {
              chosen.tableId = ext.tableId;
              chosen.tableName = ext.tableName;
              chosen.notes = ext.notes;
              chosen.lastMovedAt = extMovedAt;
              chosen.movedFromTableId = ext.movedFromTableId || inc.tableId;
            }

            // Preserve ticket-level order notes when neither ticket was moved
            if (!chosen.notes && (inc.notes || ext.notes)) {
              chosen.notes = inc.notes || ext.notes;
            }

            // If items on a ticket were reconciled/minus'd from POS, trust the newer items list
            const extItemsAt = Number(ext.itemsUpdatedAt) || 0;
            const incItemsAt = Number(inc.itemsUpdatedAt) || 0;
            if (extItemsAt > incItemsAt) {
              chosen.items = ext.items;
              chosen.itemsUpdatedAt = extItemsAt;
            } else if (incItemsAt > extItemsAt) {
              chosen.items = inc.items;
              chosen.itemsUpdatedAt = incItemsAt;
            } else if (Array.isArray(ext.items) && Array.isArray(inc.items)) {
              const extItemsMap = new Map(ext.items.map(it => [it.id, it]));
              chosen.items = inc.items.map(incIt => {
                const extIt = extItemsMap.get(incIt.id);
                if (!extIt) return incIt;
                const preservedItemNote = incIt.notes || extIt.notes;
                const extItRank = extIt.itemStatus ? (STATUS_RANK[extIt.itemStatus] ?? 0) : (extIt.completed ? 2 : 0);
                const incItRank = incIt.itemStatus ? (STATUS_RANK[incIt.itemStatus] ?? 0) : (incIt.completed ? 2 : 0);
                if (extItRank > incItRank) {
                  return { ...incIt, ...(preservedItemNote ? { notes: preservedItemNote } : {}), itemStatus: extIt.itemStatus, completed: extIt.completed, readyAt: extIt.readyAt };
                }
                return preservedItemNote ? { ...incIt, notes: preservedItemNote } : incIt;
              });
            }

            // Merge station-level statuses station by station
            const mergedStationStatuses = {
              ...(ext.stationStatuses || {}),
              ...(inc.stationStatuses || {})
            };
            for (const st of ['main', 'juice']) {
              const extStRank = ext.stationStatuses && ext.stationStatuses[st] ? (STATUS_RANK[ext.stationStatuses[st]] ?? 0) : -1;
              const incStRank = inc.stationStatuses && inc.stationStatuses[st] ? (STATUS_RANK[inc.stationStatuses[st]] ?? 0) : -1;
              if (extStRank >= 0 || incStRank >= 0) {
                mergedStationStatuses[st] = extStRank >= incStRank ? ext.stationStatuses[st] : inc.stationStatuses[st];
              }
            }
            chosen.stationStatuses = mergedStationStatuses;

            // Propagate stationStatuses ('served' / 'ready') down to station items so items and stations never desync
            if (Array.isArray(chosen.items)) {
              chosen.items = chosen.items.map(it => {
                const st = it?.station === 'juice' ? 'juice' : 'main';
                const stStatus = mergedStationStatuses[st];
                if (stStatus === 'served') {
                  return { ...it, completed: true, itemStatus: 'served' };
                }
                if (stStatus === 'ready' && it.itemStatus !== 'served') {
                  return { ...it, completed: true, itemStatus: 'ready', readyAt: it.readyAt || chosen.readyAt || Date.now() };
                }
                return it;
              });
            }

            const activeStVals = Object.values(mergedStationStatuses).filter(Boolean);
            if (activeStVals.length > 0) {
              if (activeStVals.every(s => s === 'served')) {
                chosen.status = 'served';
              } else if (activeStVals.every(s => s === 'ready' || s === 'served')) {
                chosen.status = 'ready';
                if (!chosen.readyAt) chosen.readyAt = ext.readyAt || inc.readyAt || Date.now();
              } else if (activeStVals.some(s => s === 'cooking' || s === 'ready' || s === 'served')) {
                chosen.status = 'cooking';
              }
            }

            if (chosen.status === 'served' && Array.isArray(chosen.items)) {
              chosen.items = chosen.items.map(it => ({ ...it, completed: true, itemStatus: 'served' }));
            }
            if (ext.isSettled || inc.isSettled || autoSettledTicketIds.has(tId)) {
              chosen.isSettled = true;
              chosen.settledAt = ext.settledAt || inc.settledAt || Date.now();
              chosen.settledTableId =
                ext.settledTableId ||
                inc.settledTableId ||
                (ext.tableId && ext.tableId !== 'SETTLED-HISTORY' && ext.tableId !== 'SETTLED-ORDER'
                  ? ext.tableId
                  : inc.tableId && inc.tableId !== 'SETTLED-HISTORY' && inc.tableId !== 'SETTLED-ORDER'
                    ? inc.tableId
                    : undefined);
              chosen.tableId = chosen.status === 'served' ? 'SETTLED-HISTORY' : 'SETTLED-ORDER';
            }
            mergedList.push(chosen);
          } else if (inc) {
            if (inc.status === 'served' && Array.isArray(inc.items)) {
              inc.items = inc.items.map(it => ({ ...it, completed: true, itemStatus: 'served' }));
            }
            mergedList.push(autoSettledTicketIds.has(tId) ? archiveServerTicketForSettlement(inc, Date.now()) : inc);
          } else if (ext) {
            // Preserve active server tickets & served history when an out-of-sync client sends a partial/older ticket list
            mergedList.push(autoSettledTicketIds.has(tId) ? archiveServerTicketForSettlement(ext, Date.now()) : ext);
          }
        }

        // Deduplicate tickets by order key AND active (tableId, roundNumber) to prevent duplicate KOT cards across client-server sync
        const seenMergedOrders = new Set();
        const seenActiveTableRounds = new Map();
        const deduplicatedMerged = [];
        for (const t of mergedList) {
          const orderKey = t.orderId ? `ord_${t.orderId}` : (t.orderNumber ? `num_${t.orderNumber}` : null);
          if (orderKey) {
            if (seenMergedOrders.has(orderKey)) {
              continue;
            }
            seenMergedOrders.add(orderKey);
          }
          if (
            !t.isSettled &&
            !isCancelOrMinusTicket(t) &&
            t.tableId &&
            t.tableId !== 'takeaway' &&
            t.tableId !== 'delivery' &&
            t.tableId !== 'SETTLED-HISTORY' &&
            t.tableId !== 'SETTLED-ORDER'
          ) {
            const itemsFpSync = buildTicketItemsFingerprint(t.items);
            const roundKey = `${t.tableId}::r${Number(t.roundNumber || 1)}::${itemsFpSync}`;
            const prevTime = seenActiveTableRounds.get(roundKey);
            const curTime = Number(t.timePlaced || 0);
            if (prevTime !== undefined && Math.abs(curTime - prevTime) < 30000) {
              continue;
            }
            seenActiveTableRounds.set(roundKey, curTime);
          }
          deduplicatedMerged.push(t);
        }

        // Normalize item stations across all synced tickets (protects against older waiter APKs missing beverage stations)
        if (printerHelper && typeof printerHelper.normalizeTicketStations === 'function') {
          const autoRouteBev = isAutoRouteBeveragesEnabled();
          for (const tk of deduplicatedMerged) {
            if (tk && Array.isArray(tk.items) && tk.items.length > 0) {
              printerHelper.normalizeTicketStations(tk, serverState.menuItems || [], autoRouteBev);
            }
          }
        }

        // Enforce recent table moves (within last 15 mins) so stale clients cannot snap moved KOTs back to their old table,
        // AND redirect brand-new offline Add-on KOTs arriving via /api/sync from a vacant moved table to the active destination table!
        const recentMoveWindowMs = 15 * 60 * 1000;
        const nowMoveCheck = Date.now();
        const recentMoveLogs = (Array.isArray(serverState.tableMoveLogs) ? serverState.tableMoveLogs : [])
          .filter(l => l && l.timestamp && nowMoveCheck - l.timestamp <= recentMoveWindowMs)
          .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        if (recentMoveLogs.length > 0) {
          const tblByIdMove = new Map((Array.isArray(serverState.tables) ? serverState.tables : []).filter(t => t && t.id).map(t => [t.id, t]));
          for (const tk of deduplicatedMerged) {
            if (!tk || !tk.id || tk.isSettled) continue;
            const isBrandNewSyncTk = !existingMap.has(tk.id);
            for (const mLog of recentMoveLogs) {
              const listedTicket = Array.isArray(mLog.ticketIds) && mLog.ticketIds.includes(tk.id);
              if (listedTicket && tk.tableId === mLog.fromTableId && (mLog.timestamp || 0) > (tk.lastMovedAt || 0)) {
                tk.tableId = mLog.toTableId;
                tk.tableName = `${mLog.toTableName} (from ${mLog.fromTableName})`;
                tk.lastMovedAt = mLog.timestamp;
                tk.movedFromTableId = mLog.fromTableId;
              } else if (
                !listedTicket &&
                isBrandNewSyncTk &&
                tk.isAddOn &&
                Number(tk.roundNumber || 1) > 1 &&
                tk.tableId === mLog.fromTableId &&
                Number(tk.timePlaced || 0) > 0 &&
                Number(tk.timePlaced || 0) <= Number(mLog.timestamp || 0) + 5000
              ) {
                const srcTbl = tblByIdMove.get(mLog.fromTableId);
                const dstTbl = tblByIdMove.get(mLog.toTableId);
                const srcHasNewerRound1 = deduplicatedMerged.some(
                  (otk) =>
                    otk &&
                    !otk.isSettled &&
                    !isCancelOrMinusTicket(otk) &&
                    otk.tableId === mLog.fromTableId &&
                    !otk.isAddOn &&
                    Number(otk.timePlaced || 0) >= Number(mLog.timestamp || 0)
                );
                if (
                  !srcHasNewerRound1 &&
                  srcTbl &&
                  srcTbl.status === 'available' &&
                  dstTbl &&
                  (dstTbl.status === 'occupied' || dstTbl.status === 'billed')
                ) {
                  tk.tableId = mLog.toTableId;
                  tk.tableName = `${dstTbl.name || mLog.toTableName} (Add-on)`;
                  tk.lastMovedAt = mLog.timestamp;
                  tk.movedFromTableId = mLog.fromTableId;
                  console.log(`🔀 [SYNC MOVE-REDIRECT] Redirected offline /api/sync pre-move Add-on KOT from vacant ${mLog.fromTableName} -> active ${dstTbl.name || mLog.toTableName}`);
                }
              }
            }
          }
        }

        // Assign authoritative per-shift Kitchen KOT / Juice Bar SOT sequences (1, 2, 3...) BEFORE committing serverState.tickets
        // so existingTicket lookup inside assignStationKotSequences sees true pre-sync state and clamps poisoned client unifiedOrderSeq!
        const nowSeqCheck = Date.now();
        const curServerHighForTk = Math.max(
          Number(serverState.invoiceSequenceState?.lastSeq || 0),
          Number(serverState.invoiceSequenceState?.lastPendingSeq || 0)
        );
        for (const tk of deduplicatedMerged) {
          if (!tk || !tk.id) continue;
          if (tk.isSettled) recordSettledTicketId(tk.id);
          const isBrandNewTicket = !existingMap.has(tk.id);
          const ticketAgeMs = nowSeqCheck - Number(tk.timePlaced || nowSeqCheck);
          // Allow up to 4 hours (same active shift) so tablets recovering from router drops still get sequenced & printed
          if (isBrandNewTicket && !tk.isSettled && !isCancelOrMinusTicket(tk) && ticketAgeMs < 4 * 60 * 60 * 1000) {
            if (curServerHighForTk > 0 && Number(tk.unifiedOrderSeq || 0) > curServerHighForTk + 5) {
              tk.unifiedOrderSeq = 0;
              tk.kitchenKotSeq = 0;
              tk.juiceKotSeq = 0;
              delete tk.invoiceNumber;
            }
            assignStationKotSequences(tk);
          }
          syncTicketStatusToLedger(tk);
        }

        serverState.tickets = capServerTicketsWithHistory(deduplicatedMerged);
        if (filteredIncomingDeleted.length > 0 && serverState.kotSequenceState?.ledger) {
          for (const delId of filteredIncomingDeleted) {
            for (const stKey of ['main', 'juice']) {
              const list = serverState.kotSequenceState.ledger[stKey];
              if (!Array.isArray(list)) continue;
              const entry = list.find((e) => e && e.ticketId === delId);
              if (entry && entry.status !== 'served' && entry.status !== 'settled') {
                entry.status = 'cancelled';
                entry.updatedAt = nowSeqCheck;
              }
            }
          }
        }

        // Auto-print & broadcast instant WebSocket alert ONLY for brand-new pending tickets (including cross-day re-minted legacy APK tickets!)
        const nowAutoPrint = Date.now();
        const autoPrintCandidates = [
          ...incomingTickets.filter((inc) => inc && inc.id && !deletedSet.has(inc.id) && !settledIdSet.has(inc.id) && !existingMap.has(inc.id) && !existingOriginalIdSet.has(inc.id)),
          ...newlyRemintedTickets,
        ];
        const autoPrintSeen = new Set();
        for (const cand of autoPrintCandidates) {
          if (!cand || !cand.id || autoPrintSeen.has(cand.id)) continue;
          autoPrintSeen.add(cand.id);
          const mergedTicket = deduplicatedMerged.find((t) => t && t.id === cand.id);
          if (!mergedTicket) continue;
          const ticketAgeMs = nowAutoPrint - Number(mergedTicket.timePlaced || 0);
          if (
            mergedTicket.status === 'pending' &&
            !mergedTicket.isSettled &&
            ticketAgeMs < 4 * 60 * 60 * 1000 &&
            Array.isArray(mergedTicket.items) &&
            mergedTicket.items.length > 0
          ) {
            queueAutoPrintTicket(mergedTicket, 'auto');
            broadcastToClients({
              type: 'NEW_ORDER_ALERT',
              ticket: mergedTicket,
              soundAlert: true,
              timestamp: nowAutoPrint,
            });
          }
        }

        // Auto-synchronize online orders status with ticket cooking/ready/served state
        if (Array.isArray(serverState.onlineOrders)) {
          for (const tk of deduplicatedMerged) {
            if (!tk || (!tk.orderId && !tk.orderNumber)) continue;
            const ord = serverState.onlineOrders.find(o =>
              (tk.orderId && o.id === tk.orderId) ||
              (tk.orderNumber && o.orderNumber === tk.orderNumber)
            );
            if (!ord) continue;

            const isTicketCooking = tk.status === 'cooking' ||
              (tk.stationStatuses && (tk.stationStatuses.main === 'cooking' || tk.stationStatuses.juice === 'cooking'));
            const isTicketReady = tk.status === 'ready' ||
              (tk.stationStatuses && tk.stationStatuses.main === 'ready' && tk.stationStatuses.juice === 'ready');
            const isTicketServed = tk.status === 'served' ||
              (tk.stationStatuses && tk.stationStatuses.main === 'served' && tk.stationStatuses.juice === 'served');

            let targetStatus = null;
            if (isTicketServed && ord.status !== 'SERVED' && ord.status !== 'DELIVERED') {
              targetStatus = 'SERVED';
            } else if (isTicketReady && ord.status !== 'READY' && ord.status !== 'SERVED' && ord.status !== 'DELIVERED') {
              targetStatus = 'READY';
            } else if (isTicketCooking && ord.status === 'CONFIRMED') {
              targetStatus = 'PREPARING';
            }

            if (targetStatus && ord.status !== targetStatus) {
              ord.status = targetStatus;
              ord.updatedAt = Date.now();
              console.log(`[Sultan Hub Auto-Sync] Updated order ${ord.orderNumber} status to ${targetStatus} based on ticket ${tk.id}`);
              broadcastToClients({
                type: 'ORDER_STATUS_CHANGED',
                orderId: ord.id,
                orderNumber: ord.orderNumber,
                status: targetStatus,
                riderName: ord.riderName,
                riderPhone: ord.riderPhone,
                assignedWaiter: ord.assignedWaiter,
                timestamp: Date.now()
              });
            }
          }
        }
        modified = true;
      } else if (key === 'tables') {
        const incomingTables = (Array.isArray(partialState.tables) ? partialState.tables : []).filter(
          t => t && t.id && !deletedTableSet.has(t.id) && !isLegacyDummyTable(t)
        );
        if (incomingTables.length > 0 || (Array.isArray(partialState.tables) && partialState.tables.length === 0 && deletedTableSet.size > 0)) {
          const currentTables = (Array.isArray(serverState.tables) ? serverState.tables : []).filter(
            t => t && t.id && !deletedTableSet.has(t.id) && !isLegacyDummyTable(t)
          );
          const incomingMap = new Map(incomingTables.map(t => [t.id, t]));
          const activeTickets = (Array.isArray(serverState.tickets) ? serverState.tickets : []).filter(
            tk => tk && !tk.isSettled && tk.tableId !== 'SETTLED-HISTORY' && tk.tableId !== 'SETTLED-ORDER' && !deletedSet.has(tk.id)
          );
          // Build lookup of already-PAID invoices so a paid bill can NEVER remain in or bounce back to Pending ('billed')
          const allKnownInvoices = [
            ...(Array.isArray(serverState.invoices) ? serverState.invoices : []),
            ...(Array.isArray(partialState.invoices) ? partialState.invoices : []),
          ];
          const paidInvoiceById = new Map();
          const latestPaidTsByTableId = new Map();
          const putPaidIfNewer = (key, inv, invTs) => {
            const prev = paidInvoiceById.get(key);
            const prevTs = prev ? Number(prev.timeSettled || prev.timePlaced || 0) : -1;
            if (!prev || invTs >= prevTs) {
              paidInvoiceById.set(key, inv);
            }
          };
          for (const inv of allKnownInvoices) {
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
          const isTablePendingBillAlreadyPaid = (tbl, tblId, hasActiveTickets) => {
            if (!tbl || tbl.status !== 'billed' || hasActiveTickets) return false;
            const billAnchorTs = Math.max(Number(tbl.billedAt || 0), Number(tbl.occupiedSince || 0));
            const lastPaidTs = latestPaidTsByTableId.get(tblId) || 0;
            if (billAnchorTs > 0 && lastPaidTs >= billAnchorTs) return true;
            const invRef = tbl.lastInvoiceId ? String(tbl.lastInvoiceId).trim() : '';
            if (invRef) {
              const matchedById = paidInvoiceById.get(invRef) || paidInvoiceById.get(`${tblId}::${invRef}`);
              if (matchedById) {
                const mTs = Number(matchedById.timeSettled || matchedById.timePlaced || 0);
                if (!billAnchorTs || Math.abs(mTs - billAnchorTs) < 24 * 3600 * 1000) return true;
              }
            }
            return false;
          };
          // Order Taker collection: an explicit null/value from the client wins; a collection older than
          // the latest settlement (lastSettledAt) is stale and must never resurrect the cashier alert.
          const resolveWaiterPay = (curr, inc) => {
            const col = Object.prototype.hasOwnProperty.call(inc, 'waiterPaymentCollection')
              ? inc.waiterPaymentCollection
              : curr.waiterPaymentCollection;
            if (!col || col.status !== 'pending_cashier') return null;
            const settledAt = Math.max(curr.lastSettledAt || 0, inc.lastSettledAt || 0);
            if (settledAt >= (col.collectedAt || 0)) return null;
            return col;
          };

          serverState.tables = currentTables.map(curr => {
            const inc = incomingMap.get(curr.id);
            if (!inc) return curr;

            const latestPaidForTable = latestPaidTsByTableId.get(curr.id) || 0;
            const tableTickets = activeTickets.filter(
              tk =>
                tk &&
                tk.tableId === curr.id &&
                !isCancelOrMinusTicket(tk) &&
                !(latestPaidForTable > 0 && Number(tk.timePlaced || 0) > 0 && Number(tk.timePlaced) <= latestPaidForTable && !(Number(curr.occupiedSince || 0) > latestPaidForTable))
            );
            const currIsMoveOutRelease = curr.status === 'available' && !curr.lastMovedFrom;
            const incIsMoveOutRelease = inc.status === 'available' && !inc.lastMovedFrom;
            const currReleaseTs = Math.max(Number(curr.lastSettledAt) || 0, currIsMoveOutRelease ? (Number(curr.lastMovedAt) || 0) : 0);
            const currOccTs = Math.max(Number(curr.occupiedSince) || 0, Number(curr.ordersUpdatedAt) || 0, Number(curr.billedAt) || 0);
            const incReleaseTs = Math.max(Number(inc.lastSettledAt) || 0, incIsMoveOutRelease ? (Number(inc.lastMovedAt) || 0) : 0);
            const incOccTs = Math.max(Number(inc.occupiedSince) || 0, Number(inc.ordersUpdatedAt) || 0, Number(inc.billedAt) || 0);
            const currOrdersAt = Number(curr.ordersUpdatedAt) || 0;
            const incOrdersAt = Number(inc.ordersUpdatedAt) || 0;

            // Explicit release to 'available' from another terminal (only if no active unbilled tickets remain)
            const hasPendingWaiterPay =
              !!resolveWaiterPay(curr, inc) &&
              inc.status !== 'available';

            // Case 1: Table already settled on server — reject ALL stale 'occupied'/'billed' echoes unless strictly newer
            // Allow genuine slow-clock tablet orders if client already observed currReleaseTs (incReleaseTs >= currReleaseTs) & has active items
            const clientKnowsReleaseAndAddedItems =
              inc.status === 'occupied' &&
              incReleaseTs >= currReleaseTs &&
              Array.isArray(inc.orders) &&
              inc.orders.length > 0 &&
              currReleaseTs - incOccTs < 15 * 60 * 1000;
            // Reject any stale client that has NOT observed currReleaseTs and still carries orders/billedAt from before settlement
            const staleOrdersEchoFromOldSitting =
              incReleaseTs < currReleaseTs &&
              ((incOrdersAt > 0 && incOrdersAt <= currReleaseTs) || (Number(inc.billedAt || 0) > 0 && Number(inc.billedAt || 0) <= currReleaseTs));
            if (
              curr.status === 'available' &&
              (inc.status === 'occupied' || inc.status === 'billed') &&
              tableTickets.length === 0 &&
              currReleaseTs > 0 &&
              (incOccTs === 0 || incOccTs <= currReleaseTs || staleOrdersEchoFromOldSitting) &&
              !clientKnowsReleaseAndAddedItems
            ) {
              return curr;
            }

            // Case 2: Table is occupied/billed/reserved and other PC explicitly releases it to 'available'
            // Require strictly newer release timestamp than ALL occupied/billed/previous-release activity so untouched devices never wipe live tables
            if (
              (curr.status === 'occupied' || curr.status === 'billed' || curr.status === 'reserved') &&
              inc.status === 'available' &&
              tableTickets.length === 0 &&
              !hasPendingWaiterPay &&
              incReleaseTs > 0 &&
              incReleaseTs > Math.max(currReleaseTs, currOccTs)
            ) {
              return {
                ...curr,
                ...inc,
                status: 'available',
                billTotal: 0,
                orders: [],
                extraCharge: undefined,
                extraChargeReason: undefined,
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
                splitBillCount: undefined,
                ordersUpdatedAt: undefined,
                reservationId: undefined,
                waiterPaymentCollection: null,
                lastSettledAt: Math.max(currReleaseTs, incReleaseTs, currOccTs + 1, Date.now()),
              };
            }

            // Hard Invariant Guard: If a table's Pending Bill ('billed') is ALREADY in Paid Invoices and no active tickets remain,
            // immediately release it to 'available' so a bill can NEVER show in both Paid and Pending!
            if (
              tableTickets.length === 0 &&
              !hasPendingWaiterPay &&
              (isTablePendingBillAlreadyPaid(curr, curr.id, false) || isTablePendingBillAlreadyPaid(inc, curr.id, false))
            ) {
              return {
                ...curr,
                status: 'available',
                billTotal: 0,
                orders: [],
                extraCharge: undefined,
                extraChargeReason: undefined,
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
                splitBillCount: undefined,
                ordersUpdatedAt: undefined,
                reservationId: undefined,
                waiterPaymentCollection: null,
                lastSettledAt: Math.max(currReleaseTs, incReleaseTs, currOccTs + 1, incOccTs + 1, Date.now()),
              };
            }

            // Reject stale unhydrated client 'available' when server table is actively occupied/billed without a valid newer release timestamp
            if (
              (curr.status === 'occupied' || curr.status === 'billed') &&
              inc.status === 'available' &&
              (tableTickets.length > 0 || incReleaseTs === 0 || incReleaseTs <= Math.max(currReleaseTs, currOccTs))
            ) {
              return curr;
            }

            // Preserve Temporary / Pending Bill updates and item add/minus edits (never let an older 'occupied' echo un-bill it)
            // Guard: if curr is already 'available' and currReleaseTs >= incOccTs, reject stale 'billed' echo from another terminal!
            if (
              (inc.status === 'billed' || curr.status === 'billed') &&
              !(curr.status === 'available' && currReleaseTs > 0 && currReleaseTs >= incOccTs && tableTickets.length === 0)
            ) {
              if (inc.status === 'available') {
                // Only allow release if active tickets are cleared (handled in Case 2 above if tableTickets === 0)
              } else {
                const incBilledAt = Number(inc.billedAt || 0);
                const currBilledAt = Number(curr.billedAt || 0);
                // Reject stale 'billed' metadata from an earlier sitting (e.g. old INV-132 / moved-from tag clobbering new INV-173!)
                const isStaleOldSittingBilled =
                  inc.status === 'billed' &&
                  ((currReleaseTs > 0 && incBilledAt > 0 && incBilledAt <= currReleaseTs) ||
                    (curr.status === 'billed' && currBilledAt > 0 && incBilledAt > 0 && incBilledAt < currBilledAt));
                if (isStaleOldSittingBilled) {
                  return curr;
                }
                const incIsFreshBilled =
                  inc.status === 'billed' &&
                  (curr.status !== 'billed' || incBilledAt >= currBilledAt || incOrdersAt > currOrdersAt);
                const useIncomingOrders = incOrdersAt > currOrdersAt && Array.isArray(inc.orders);
                const nextOrders = useIncomingOrders
                  ? inc.orders
                  : (currOrdersAt === 0 && incIsFreshBilled && Array.isArray(inc.orders) && inc.orders.length > (curr.orders?.length || 0)
                    ? inc.orders
                    : (Array.isArray(curr.orders) && curr.orders.length > 0 ? curr.orders : (Array.isArray(inc.orders) ? inc.orders : [])));
                const nextBill = useIncomingOrders && typeof inc.billTotal === 'number'
                  ? inc.billTotal
                  : (currOrdersAt > 0 && typeof curr.billTotal === 'number' && curr.billTotal > 0
                    ? curr.billTotal
                    : (incIsFreshBilled && typeof inc.billTotal === 'number' && inc.billTotal > 0
                      ? inc.billTotal
                      : (typeof curr.billTotal === 'number' && curr.billTotal > 0
                        ? curr.billTotal
                        : nextOrders.reduce((s, it) => s + ((it.price || 0) * (it.qty || 1)), 0))));
                const nextBilledAt = Math.max(incBilledAt, currBilledAt) || Date.now();
                const nextOccupiedSince =
                  Math.max(
                    Number(curr.occupiedSince || 0),
                    incIsFreshBilled ? Number(inc.occupiedSince || 0) : 0,
                    currReleaseTs > 0 ? currReleaseTs + 1 : 0
                  ) || nextBilledAt;
                const clearStaleMoveMeta =
                  currReleaseTs > 0 &&
                  Number((incIsFreshBilled ? inc.lastMovedAt : curr.lastMovedAt) || 0) <= currReleaseTs;
                const currValidTemp = (!Number(curr.tempBillPrintedAt || 0) || Number(curr.tempBillPrintedAt) > currReleaseTs) ? Number(curr.tempBillPrintedTotal || 0) : 0;
                const incValidTemp = (!Number(inc.tempBillPrintedAt || 0) || Number(inc.tempBillPrintedAt) > currReleaseTs) ? Number(inc.tempBillPrintedTotal || 0) : 0;
                return {
                  ...curr,
                  ...(incIsFreshBilled ? inc : {}),
                  status: 'billed',
                  isPaid: false,
                  billedAt: nextBilledAt,
                  tempBillPrintedTotal: Math.max(currValidTemp, incValidTemp) || undefined,
                  tempBillPrintedAt: Math.max(currValidTemp > 0 ? Number(curr.tempBillPrintedAt || 0) : 0, incValidTemp > 0 ? Number(inc.tempBillPrintedAt || 0) : 0) || undefined,
                  tempBillPrintCount: Math.max(currValidTemp > 0 ? Number(curr.tempBillPrintCount || 0) : 0, incValidTemp > 0 ? Number(inc.tempBillPrintCount || 0) : 0) || undefined,
                  tempBillPrintedBy: (incValidTemp >= currValidTemp ? inc.tempBillPrintedBy : curr.tempBillPrintedBy) || curr.tempBillPrintedBy || inc.tempBillPrintedBy || undefined,
                  occupiedSince: nextOccupiedSince,
                  lastInvoiceId: incIsFreshBilled
                    ? (inc.lastInvoiceId || curr.lastInvoiceId)
                    : (curr.lastInvoiceId || inc.lastInvoiceId),
                  ...(clearStaleMoveMeta ? { lastMovedFrom: undefined, lastMoveNote: undefined, lastMovedBy: undefined } : {}),
                  orders: nextOrders,
                  billTotal: nextBill,
                  ordersUpdatedAt: Math.max(incOrdersAt, currOrdersAt) || Date.now(),
                  waiterPaymentCollection: resolveWaiterPay(curr, inc),
                };
              }
            }

            // If table has active unbilled tickets on the server, never allow an out-of-sync client to revert it to 'available'
            if (tableTickets.length > 0 && inc.status !== 'billed') {
              const ticketOrderMap = new Map();
              for (const tk of tableTickets) {
                for (const it of (tk.items || [])) {
                  if (!it) continue;
                  const k = String(it.id || it.name || '').trim().toLowerCase();
                  const prev = ticketOrderMap.get(k);
                  if (prev) {
                    prev.qty = Number(prev.qty || 1) + Number(it.qty || 1);
                  } else {
                    ticketOrderMap.set(k, { ...it, qty: Number(it.qty || 1) });
                  }
                }
              }
              const ticketOrders = Array.from(ticketOrderMap.values());
              const ticketTotal = ticketOrders.reduce((sum, it) => sum + ((it.price || 0) * (it.qty || 1)), 0);
              // Anti-Double-Tap Guard for legacy APK /api/sync: if an unbilled table sync sends inc.orders where
              // EVERY single item matches ticketOrders at EXACTLY 2x quantity (sum === 2 * ticketTotal), reject
              // that doubled echo so a legacy APK double-tap can never inflate the table bill to 2x!
              const isExactDoubledWaiterEcho = (() => {
                if (curr.status === 'billed' || inc.status === 'billed') return false;
                if (!Array.isArray(inc.orders) || inc.orders.length === 0 || ticketOrders.length === 0) return false;
                if (inc.orders.length !== ticketOrders.length) return false;
                const incSum = inc.orders.reduce((s, it) => s + (Number(it?.price || 0) * Number(it?.qty || 1)), 0);
                if (ticketTotal <= 0 || Math.abs(incSum - ticketTotal * 2) > 2) return false;
                const normNm2 = (x) => String(x?.name || x?.id || '').replace(/\s+/g, ' ').trim().toLowerCase();
                return ticketOrders.every((tkIt) => {
                  const tkQty = Number(tkIt?.qty || 1);
                  const tkNm = normNm2(tkIt);
                  const match = inc.orders.find(
                    (io) => io && ((io.id && tkIt.id && io.id === tkIt.id) || (tkNm && normNm2(io) === tkNm))
                  );
                  return Boolean(match && Number(match.qty || 1) === tkQty * 2);
                });
              })();
              // Strict '>' prevents two terminals carrying equal ordersUpdatedAt/occupiedSince with different orders from ping-ponging forever!
              const base = (inc.status === 'occupied' && (inc.occupiedSince || 0) > (curr.occupiedSince || 0))
                ? { ...curr, ...inc }
                : { ...inc, ...curr };
              const useNewerOrders = !isExactDoubledWaiterEcho && incOrdersAt > currOrdersAt && incOrdersAt > 0 && Array.isArray(inc.orders);
              const bestOrders = useNewerOrders
                ? inc.orders
                : (currOrdersAt > 0 && Array.isArray(curr.orders) && curr.orders.length > 0)
                  ? curr.orders
                  : (!isExactDoubledWaiterEcho && Array.isArray(base.orders) && base.orders.length > 0)
                    ? base.orders
                    : ticketOrders;
              const resolvedBill = useNewerOrders && typeof inc.billTotal === 'number'
                ? inc.billTotal
                : (currOrdersAt > 0 && typeof curr.billTotal === 'number' && curr.billTotal > 0)
                  ? curr.billTotal
                  : (Array.isArray(bestOrders) && bestOrders.length > 0
                    ? bestOrders.reduce((sum, it) => sum + ((Number(it?.price) || 0) * (Number(it?.qty) || 1)), 0)
                    : ticketTotal);
              const currOccValidTemp = (!Number(curr.tempBillPrintedAt || 0) || Number(curr.tempBillPrintedAt) > currReleaseTs) ? Number(curr.tempBillPrintedTotal || 0) : 0;
              const incOccValidTemp = (!Number(inc.tempBillPrintedAt || 0) || Number(inc.tempBillPrintedAt) > currReleaseTs) ? Number(inc.tempBillPrintedTotal || 0) : 0;
              return {
                ...base,
                status: 'occupied',
                isPaid: false,
                occupiedSince: Math.max(curr.occupiedSince || 0, inc.occupiedSince || 0, currReleaseTs + 1) || Date.now(),
                tempBillPrintedTotal: Math.max(currOccValidTemp, incOccValidTemp) || undefined,
                tempBillPrintedAt: Math.max(currOccValidTemp > 0 ? Number(curr.tempBillPrintedAt || 0) : 0, incOccValidTemp > 0 ? Number(inc.tempBillPrintedAt || 0) : 0) || undefined,
                tempBillPrintCount: Math.max(currOccValidTemp > 0 ? Number(curr.tempBillPrintCount || 0) : 0, incOccValidTemp > 0 ? Number(inc.tempBillPrintCount || 0) : 0) || undefined,
                tempBillPrintedBy: (incOccValidTemp >= currOccValidTemp ? inc.tempBillPrintedBy : curr.tempBillPrintedBy) || undefined,
                billTotal: resolvedBill,
                orders: bestOrders,
                ordersUpdatedAt: Math.max(currOrdersAt, incOrdersAt) || undefined,
                server: useNewerOrders
                  ? (inc.server || curr.server || tableTickets[0].server)
                  : (curr.server || inc.server || tableTickets[0].server),
                waiterPaymentCollection: resolveWaiterPay(curr, inc),
              };
            }

            // Case 3: Table is available and another PC newly occupies, reserves, or bills it
            const monotonicLastSettledAt = Math.max(Number(curr.lastSettledAt || 0), Number(inc.lastSettledAt || 0)) || undefined;
            if (
              curr.status === 'available' &&
              inc.status !== 'available' &&
              (incOccTs > currReleaseTs || tableTickets.length > 0 || (inc.status === 'reserved' && inc.reservationId))
            ) {
              const incMoveIsFresh = Number(inc.lastMovedAt || 0) > currReleaseTs;
              const incTempIsFresh = Number(inc.tempBillPrintedAt || 0) > currReleaseTs;
              return {
                ...curr,
                ...inc,
                ...(!incMoveIsFresh ? { lastMovedFrom: undefined, lastMoveNote: undefined, lastMovedBy: undefined } : {}),
                ...(!incTempIsFresh ? { tempBillPrintedTotal: undefined, tempBillPrintedAt: undefined, tempBillPrintedBy: undefined, tempBillPrintCount: undefined } : {}),
                ...(monotonicLastSettledAt ? { lastSettledAt: monotonicLastSettledAt } : {}),
                occupiedSince: inc.status === 'occupied'
                  ? Math.max(Number(inc.occupiedSince || incOccTs || Date.now()), currReleaseTs + 1)
                  : Math.max(Number(inc.occupiedSince || 0), currReleaseTs + 1),
              };
            }

            if (curr.status === 'available' && inc.status !== 'available') {
              return scrubStaleTableTempBill(curr);
            }

            const mergedAvailOrReserved = {
              ...curr,
              ...inc,
              ...(monotonicLastSettledAt ? { lastSettledAt: monotonicLastSettledAt } : {}),
            };
            return scrubStaleTableTempBill(mergedAvailOrReserved);
          });

          // Append any newly added tables (never resurrect deleted tables or duplicate same floor+name)
          const existingIds = new Set(serverState.tables.map(t => t.id));
          const existingFloorNames = new Set(
            serverState.tables.map(t => `${String(t.floor || t.zone || '').trim().toLowerCase()}::${String(t.name || '').trim().toLowerCase()}`)
          );
          for (const inc of incomingTables) {
            if (!inc || !inc.id || deletedTableSet.has(inc.id)) continue;
            const fnKey = `${String(inc.floor || inc.zone || '').trim().toLowerCase()}::${String(inc.name || '').trim().toLowerCase()}`;
            if (!existingIds.has(inc.id) && !existingFloorNames.has(fnKey)) {
              const incHasActiveTk = activeTickets.some(tk => tk && tk.tableId === inc.id && !isCancelOrMinusTicket(tk));
              const safeIncTable = isTablePendingBillAlreadyPaid(inc, inc.id, incHasActiveTk)
                ? {
                  ...inc,
                  status: 'available',
                  billTotal: 0,
                  orders: [],
                  extraCharge: undefined,
                  extraChargeReason: undefined,
                  isPaid: false,
                  server: undefined,
                  serverId: undefined,
                  lastInvoiceId: undefined,
                  occupiedSince: undefined,
                  billedAt: undefined,
                  ordersUpdatedAt: undefined,
                  reservationId: undefined,
                  waiterPaymentCollection: null,
                  lastSettledAt: Math.max(Number(inc.lastSettledAt || 0), latestPaidTsByTableId.get(inc.id) || 0, Number(inc.billedAt || 0) + 1, Date.now()),
                }
                : inc;
              serverState.tables.push(safeIncTable);
              existingIds.add(inc.id);
              existingFloorNames.add(fnKey);
            }
          }
          serverState.tables = serverState.tables.filter(t => t && t.id && !deletedTableSet.has(t.id));
          reconcileMovedTablesAndTicketsOnServer();
          modified = true;
        }
      } else if (key === 'pendingTakeaways') {
        const incList = Array.isArray(partialState.pendingTakeaways) ? partialState.pendingTakeaways : [];
        const currList = Array.isArray(serverState.pendingTakeaways) ? serverState.pendingTakeaways : [];
        if (incList.length > 0) {
          const isTerminal = (s) => s === 'settled' || s === 'cancelled';
          const maxTs = Date.now() + 15000;
          const clampTs = (v) => {
            const n = Number(v || 0);
            return n > maxTs ? Date.now() : n;
          };
          const twMap = new Map();
          for (const c of currList) {
            if (c && c.id) twMap.set(c.id, c);
          }
          const curDayStart = Number(serverState.operationalDayStartAt || 0);
          for (const rawInc of incList) {
            if (!rawInc || !rawInc.id) continue;
            if (deletedRecSet.has(rawInc.id) || deletedSet.has(rawInc.id)) continue;
            const inc = {
              ...rawInc,
              createdAt: clampTs(rawInc.createdAt),
              updatedAt: clampTs(rawInc.updatedAt || rawInc.createdAt),
            };
            const prev = twMap.get(inc.id);
            if (!prev) {
              if (!isTerminal(inc.status)) {
                const matchedPaid = findSettledInvoiceForPendingTakeawayServer(inc, serverState.invoices || []);
                if (matchedPaid) {
                  // Zombie pendingTakeaway already settled by an earlier paid invoice -> lock as settled so old tablet never resurrects it
                  twMap.set(inc.id, {
                    ...inc,
                    status: 'settled',
                    settledInvoiceId: matchedPaid.id,
                    updatedAt: Math.max(Date.now(), Number(matchedPaid.timeSettled || 0), Number(inc.updatedAt || 0) + 1),
                  });
                  continue;
                }
                const incActivityTs = Number(inc.updatedAt || inc.createdAt || 0);
                if (curDayStart > 0 && incActivityTs > 0 && incActivityTs < curDayStart - 60000 && (Date.now() - incActivityTs) > 24 * 3600 * 1000) {
                  // Dormant offline tablet syncing stale pre-cutover pendingTakeaway (>24h old) -> reject resurrection!
                  continue;
                }
              }
              twMap.set(inc.id, inc);
              continue;
            }
            if (isTerminal(prev.status) && !isTerminal(inc.status)) continue;
            if (isTerminal(inc.status) && !isTerminal(prev.status)) {
              twMap.set(inc.id, {
                ...prev,
                ...inc,
                ticketIds: Array.from(new Set([...(prev.ticketIds || []), ...(inc.ticketIds || [])])),
              });
              continue;
            }
            const incTs = Number(inc.updatedAt || inc.createdAt || 0);
            const prevTs = Number(prev.updatedAt || prev.createdAt || 0);
            const newer = incTs >= prevTs ? inc : prev;
            const older = incTs >= prevTs ? prev : inc;
            twMap.set(inc.id, {
              ...older,
              ...newer,
              hasKotSent: Boolean(newer.hasKotSent || older.hasKotSent),
              isBillPrinted: Boolean(newer.isBillPrinted || older.isBillPrinted),
              pendingBillId: newer.pendingBillId || older.pendingBillId,
              ticketIds: Array.from(new Set([...(older.ticketIds || []), ...(newer.ticketIds || [])])),
            });
          }
          const all = Array.from(twMap.values());
          const active = all.filter((p) => !isTerminal(p.status)).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
          const archived = all.filter((p) => isTerminal(p.status)).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)).slice(0, 80);
          serverState.pendingTakeaways = [...active, ...archived];
          modified = true;
        }
      } else if (key === 'floors') {
        const incFloors = (Array.isArray(partialState.floors) ? partialState.floors : []).filter(f => !isLegacyDummyFloor(f));
        const currFloors = (Array.isArray(serverState.floors) ? serverState.floors : []).filter(f => !isLegacyDummyFloor(f));
        if (incFloors.length > 0 || (currFloors.length > 0 && deletedFloorSet.size > 0)) {
          const fMap = new Map();
          for (const c of currFloors) {
            if (c && c.id && !deletedFloorSet.has(c.id) && !isLegacyDummyFloor(c)) fMap.set(c.id, c);
          }
          for (const inc of incFloors) {
            if (!inc || !inc.id || deletedFloorSet.has(inc.id) || isLegacyDummyFloor(inc)) continue;
            const prev = fMap.get(inc.id);
            if (!prev || (Number(inc.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
              fMap.set(inc.id, { ...(prev || {}), ...inc });
            }
          }
          // Deduplicate by case-insensitive floor name (keep latest updatedAt)
          const byName = new Map();
          for (const fl of fMap.values()) {
            const nmKey = String(fl.name || '').trim().toLowerCase();
            if (!nmKey) continue;
            const prev = byName.get(nmKey);
            if (!prev || (Number(fl.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
              byName.set(nmKey, fl);
            }
          }
          serverState.floors = Array.from(byName.values());
          serverState.zones = serverState.floors.map(f => f.name).filter(Boolean);
          modified = true;
        }
      } else if (key === 'zones') {
        if (Array.isArray(serverState.floors) && serverState.floors.length > 0) {
        } else { }
        modified = true;
      } else if (key === 'deletedTableIds' || key === 'deletedFloorIds') {
        if (Array.isArray(serverState.tables) && deletedTableSet.size > 0) {
          serverState.tables = serverState.tables.filter(t => t && t.id && !deletedTableSet.has(t.id));
        }
        if (Array.isArray(serverState.floors) && deletedFloorSet.size > 0) {
          serverState.floors = serverState.floors.filter(f => f && f.id && !deletedFloorSet.has(f.id));
        }
        modified = true;
      } else if (key === 'menuItems') {
        const incoming = Array.isArray(partialState.menuItems) ? partialState.menuItems.filter(m => !isLegacyDummyDish(m)) : [];
        if (incoming.length > 0) {
          const deletedMenuSet = new Set([
            ...(Array.isArray(serverState.deletedMenuItemIds) ? serverState.deletedMenuItemIds : []),
            ...Array.from(deletedRecSet),
          ]);
          const mergedMap = new Map();
          for (const ext of (serverState.menuItems || [])) {
            if (ext && ext.id && !deletedMenuSet.has(ext.id) && !isLegacyDummyDish(ext)) {
              mergedMap.set(ext.id, ext);
            }
          }
          for (const rawM of incoming) {
            if (!rawM || !rawM.id || deletedMenuSet.has(rawM.id)) continue;
            const prev = mergedMap.get(rawM.id);
            const prevTs = Number(prev?.updatedAt || 0);
            const incTs = Number(rawM.updatedAt || 0);
            // Protect newer Master edits (prices, variants, new dishes) from stale cached cashier syncs!
            if (prev && prevTs > incTs) continue;
            if (
              prev &&
              prevTs === incTs &&
              Array.isArray(prev.variants) &&
              prev.variants.length > 0 &&
              (!Array.isArray(rawM.variants) || rawM.variants.length === 0)
            ) {
              continue;
            }
            const m = { ...rawM };
            if (printerHelper && typeof printerHelper.resolveItemStation === 'function' && m.station !== 'juice' && m.station !== 'main') {
              m.station = prev?.station || printerHelper.resolveItemStation(m, INITIAL_STATE.menuItems, true);
            }
            let curImg = (m.imageUri || m.imageUrl || '').trim();
            const prevImg = (prev?.imageUri || prev?.imageUrl || '').trim();
            // Preserve custom uploaded / custom URL images stored on the server if an older client sends a default path
            const prevIsCustom = prevImg && !prevImg.startsWith('/menu-images/') && !prevImg.toLowerCase().includes('images.unsplash.com/photo-');
            const curIsDefault = !curImg || curImg.startsWith('/menu-images/') || curImg.toLowerCase().includes('images.unsplash.com/photo-');
            if (prevIsCustom && curIsDefault && prevTs > incTs) {
              curImg = prevImg;
            }
            if (typeof m.id === 'string' && m.id.startsWith('slt-') && (!curImg || curImg.toLowerCase().includes('images.unsplash.com/photo-'))) {
              m.imageUri = `/menu-images/${m.id}.jpg`;
              m.imageUrl = m.imageUri;
            } else if (curImg) {
              m.imageUri = curImg;
              m.imageUrl = curImg;
            }
            mergedMap.set(m.id, m);
          }
          serverState.menuItems = Array.from(mergedMap.values());
          modified = true;
        }
      } else if (key === 'categories') {
        const usedCats = new Set((serverState.menuItems || []).map(m => m.category).filter(Boolean));
        serverState.categories = ['All', ...Array.from(usedCats)];
        modified = true;
      } else if (key === 'regions') {
        const incomingRegs = Array.isArray(partialState.regions) ? partialState.regions : [];
        if (incomingRegs.length > 0) {
          serverState.regions = Array.from(new Set([...(serverState.regions || []), ...incomingRegs]));
          modified = true;
        }
      } else if (key === 'systemSettings') {
        const incSettings = partialState.systemSettings;
        if (incSettings && typeof incSettings === 'object') {
          const currUpdated = (serverState.systemSettings && serverState.systemSettings.updatedAt) || 0;
          const incUpdated = typeof incSettings.updatedAt === 'number' ? incSettings.updatedAt : 0;
          if (currUpdated === 0 || incUpdated >= currUpdated) {
            const prevSys = serverState.systemSettings || {};
            // Preserve dedicated station printer routing set via /api/print/config so stale client localStorage never overwrites printer settings
            const preservedPrinterConfig = {};
            for (const pk of [
              'kitchenPrinterMode', 'kitchenPrinterName', 'kitchenPrinterHost', 'kitchenPrinterPort',
              'juicePrinterMode', 'juicePrinterName', 'juicePrinterHost', 'juicePrinterPort',
            ]) {
              if (prevSys[pk] !== undefined) {
                preservedPrinterConfig[pk] = prevSys[pk];
              }
            }
            // Preserve Master-managed Cancellation Password against stale/older clients that lack the field or carry an older timestamp
            const preservedCancelSecurity = {};
            const prevCancelTs = Number(prevSys.cancellationPasswordUpdatedAt || 0);
            const incCancelTs = Number(incSettings.cancellationPasswordUpdatedAt || 0);
            if (prevCancelTs > 0 && incCancelTs < prevCancelTs) {
              preservedCancelSecurity.cancellationPasswordEnabled = prevSys.cancellationPasswordEnabled;
              preservedCancelSecurity.cancellationPassword = prevSys.cancellationPassword;
              preservedCancelSecurity.cancellationPasswordUpdatedAt = prevSys.cancellationPasswordUpdatedAt;
            }
            // Preserve Master-managed Dedicated Owner App ID & Password against stale/older clients
            const preservedOwnerSecurity = {};
            const prevOwnerTs = Number(prevSys.ownerAppPasswordUpdatedAt || 0);
            const incOwnerTs = Number(incSettings.ownerAppPasswordUpdatedAt || 0);
            if (prevOwnerTs > 0 && incOwnerTs < prevOwnerTs) {
              preservedOwnerSecurity.ownerAppEnabled = prevSys.ownerAppEnabled;
              preservedOwnerSecurity.ownerAppLoginId = prevSys.ownerAppLoginId;
              preservedOwnerSecurity.ownerAppPassword = prevSys.ownerAppPassword;
              preservedOwnerSecurity.ownerAppDisplayName = prevSys.ownerAppDisplayName;
              preservedOwnerSecurity.ownerAppPasswordUpdatedAt = prevSys.ownerAppPasswordUpdatedAt;
            }
            const nextSys = {
              ...prevSys,
              ...incSettings,
              ...preservedPrinterConfig,
              ...preservedCancelSecurity,
              ...preservedOwnerSecurity,
            };
            const settingsChanged = incUpdated > currUpdated || JSON.stringify(nextSys) !== JSON.stringify(prevSys);
            if (settingsChanged) {
              serverState.systemSettings = nextSys;
              if (nextSys.enableKdsNotifications === false) {
                serverState.lastFoodReadyAlert = null;
              }
              modified = true;
              if (
                Number(nextSys.ownerAppPasswordUpdatedAt || 0) > prevOwnerTs ||
                nextSys.ownerAppEnabled !== prevSys.ownerAppEnabled ||
                nextSys.ownerAppLoginId !== prevSys.ownerAppLoginId
              ) {
                setTimeout(() => scheduleOwnerLiveCloudPush(true), 50);
              }
            }
          }
        }
      } else if (key === 'roles') {
        if (Array.isArray(partialState.roles) && partialState.roles.length > 0) {
          serverState.roles = mergeServerRolesSafely(serverState.roles, partialState.roles, deletedRecSet);
          modified = true;
        }
      } else if (key === 'forceLogoutAll') {
        if (partialState.forceLogoutAll && typeof partialState.forceLogoutAll === 'object') {
          const prevTs = serverState.forceLogoutAll?.timestamp || 0;
          const nextTs = partialState.forceLogoutAll.timestamp || 0;
          if (nextTs >= prevTs) {
            serverState.forceLogoutAll = partialState.forceLogoutAll;
            modified = true;
          }
        }
      } else if (key === 'revokedSessions') {
        if (partialState.revokedSessions && typeof partialState.revokedSessions === 'object') {
          const nowR = Date.now();
          const prevRev = serverState.revokedSessions || {};
          for (const k of Object.keys(partialState.revokedSessions)) {
            const incRec = partialState.revokedSessions[k];
            if (
              incRec &&
              nowR - (incRec.timestamp || 0) <= 60 * 60 * 1000 &&
              (!prevRev[k] || Number(incRec.timestamp || 0) > Number(prevRev[k]?.timestamp || 0))
            ) {
              hasNewSessionRevocation = true;
            }
          }
          const mergedRev = {
            ...prevRev,
            ...partialState.revokedSessions,
          };
          for (const k of Object.keys(mergedRev)) {
            if (nowR - (mergedRev[k]?.timestamp || 0) > 60 * 60 * 1000) {
              delete mergedRev[k];
            }
          }
          serverState.revokedSessions = mergedRev;
          // Also evict any newly revoked sessionIds from activeStaffSessions
          if (Array.isArray(serverState.activeStaffSessions)) {
            serverState.activeStaffSessions = serverState.activeStaffSessions.filter(
              (s) => s && !mergedRev[s.sessionId]
            );
          }
          modified = true;
        }
      } else if (key === 'revokedDeviceIds') {
        if (partialState.revokedDeviceIds && typeof partialState.revokedDeviceIds === 'object') {
          const nowD = Date.now();
          const prevDevRev = serverState.revokedDeviceIds || {};
          for (const d of Object.keys(partialState.revokedDeviceIds)) {
            const incRec = partialState.revokedDeviceIds[d];
            if (
              incRec &&
              nowD - (incRec.timestamp || 0) <= 60 * 60 * 1000 &&
              (!prevDevRev[d] ||
                prevDevRev[d]?.sessionId !== incRec.sessionId ||
                Number(incRec.timestamp || 0) > Number(prevDevRev[d]?.timestamp || 0))
            ) {
              hasNewSessionRevocation = true;
            }
          }
          const mergedDevRev = {
            ...prevDevRev,
            ...partialState.revokedDeviceIds,
          };
          for (const d of Object.keys(mergedDevRev)) {
            if (nowD - (mergedDevRev[d]?.timestamp || 0) > 60 * 60 * 1000) {
              delete mergedDevRev[d];
            }
          }
          serverState.revokedDeviceIds = mergedDevRev;
          modified = true;
        }
      } else if (key === 'activeStaffSessions') {
        if (Array.isArray(partialState.activeStaffSessions)) {
          // Safely merge active sessions so a stale client never wipes another independent user's live session
          const nowS = Date.now();
          const revokedSet = serverState.revokedSessions || {};
          const incomingRevoked = partialState.revokedSessions || {};
          const mergedBySession = new Map();
          for (const s of (serverState.activeStaffSessions || [])) {
            if (!s || !s.sessionId) continue;
            if (revokedSet[s.sessionId] || incomingRevoked[s.sessionId]) continue;
            if (nowS - (s.lastActiveTime || s.loginTime || 0) >= 24 * 60 * 60 * 1000) continue;
            mergedBySession.set(s.sessionId, s);
          }
          for (const s of partialState.activeStaffSessions) {
            if (!s || !s.sessionId) continue;
            if (revokedSet[s.sessionId] || incomingRevoked[s.sessionId]) continue;
            if (nowS - (s.lastActiveTime || s.loginTime || 0) >= 24 * 60 * 60 * 1000) continue;
            mergedBySession.set(s.sessionId, s);
          }
          // Deduplicate per deviceId (keep newest session on a given device)
          const byDevice = new Map();
          for (const s of mergedBySession.values()) {
            const prev = byDevice.get(s.deviceId);
            if (!prev || (s.loginTime || 0) >= (prev.loginTime || 0)) {
              byDevice.set(s.deviceId, s);
            }
          }
          serverState.activeStaffSessions = Array.from(byDevice.values());
          modified = true;
        }
      } else {
        const sanitized = sanitizeIncomingSeedData(key, partialState[key]);
        if (key === 'activeShiftId') {
          const prevShiftId = serverState.activeShiftId;
          const validShifts = Array.isArray(serverState.shifts) ? serverState.shifts : [];
          const nextShiftObj = sanitized ? validShifts.find(s => s && s.id === sanitized && s.status === 'open') : null;
          // Open Shift Lock: never let a stale/cloud client sending activeShiftId=null disconnect an open shift on the server,
          // AND never let a stale client switch activeShiftId backward to an OLDER shift while a newer shift is open!
          const existingOpenShift = prevShiftId
            ? validShifts.find(s => s && s.id === prevShiftId && s.status === 'open')
            : validShifts.find(s => s && s.status === 'open');
          const isBackwardSwitchToOlderShift = Boolean(
            nextShiftObj &&
            existingOpenShift &&
            nextShiftObj.id !== existingOpenShift.id &&
            Number(nextShiftObj.openedAt || 0) < Number(existingOpenShift.openedAt || 0)
          );
          if (isBackwardSwitchToOlderShift) {
            console.log(`🛡️ [SHIFT GUARD] Blocked backward activeShiftId switch from newer ${existingOpenShift.id} to older ${nextShiftObj.id}`);
            serverState.activeShiftId = existingOpenShift.id;
          } else {
            serverState.activeShiftId = nextShiftObj ? sanitized : (existingOpenShift ? existingOpenShift.id : null);
          }
          if (serverState.activeShiftId && serverState.activeShiftId !== prevShiftId) {
            ensureKotSequenceForActiveShift(serverState.activeShiftId, (nextShiftObj || existingOpenShift)?.openedAt || Date.now());
          }
        } else if (key === 'shifts') {
          const incShifts = Array.isArray(sanitized) ? sanitized : [];
          const currShifts = Array.isArray(serverState.shifts) ? serverState.shifts : [];
          if (incShifts.length > 0) {
            const getShiftVerTs = (sh) => Math.max(Number(sh?.updatedAt || 0), Number(sh?.closedAt || 0), Number(sh?.openedAt || 0));
            const normDrawerKey = (d) => {
              if (!d) return '';
              if (d.cashierId && String(d.cashierId).trim()) return `id:${String(d.cashierId).trim().toLowerCase()}`;
              if (d.username && String(d.username).trim()) return `u:${String(d.username).trim().toLowerCase()}`;
              return `n:${String(d.cashierName || '').replace(/\s*\([^)]*\)\s*/g, '').trim().toLowerCase()}`;
            };
            const mergeShiftDrawers = (a, b) => {
              const listA = Array.isArray(a) ? a : [];
              const listB = Array.isArray(b) ? b : [];
              if (listA.length === 0 && listB.length === 0) return undefined;
              const dMap = new Map();
              for (const item of [...listA, ...listB]) {
                if (!item || (!item.cashierId && !item.cashierName)) continue;
                const dKey = normDrawerKey(item);
                const prevD = dMap.get(dKey);
                const itemTs = Math.max(Number(item.updatedAt || 0), Number(item.closedAt || 0), Number(item.openedAt || 0));
                const prevTs = prevD ? Math.max(Number(prevD.updatedAt || 0), Number(prevD.closedAt || 0), Number(prevD.openedAt || 0)) : -1;
                if (!prevD || itemTs >= prevTs) {
                  const preservedDenoms =
                    item.status === 'closed' && !item.denominations && prevD?.denominations
                      ? { denominations: prevD.denominations }
                      : {};
                  dMap.set(dKey, { ...item, ...preservedDenoms });
                } else if (prevD && prevD.status === 'closed' && !prevD.denominations && item.status === 'closed' && item.denominations) {
                  dMap.set(dKey, { ...prevD, denominations: item.denominations });
                }
              }
              return Array.from(dMap.values()).sort((x, y) => Number(x.openedAt || 0) - Number(y.openedAt || 0));
            };
            const sMap = new Map();
            for (const c of currShifts) {
              if (c && c.id) sMap.set(c.id, c);
            }
            // Pass 1: Merge existing shifts first — STRICTLY block unattributed auto-close (missing closedBy)
            // AND strictly block stale clients from reopening an older closed shift while a newer shift exists!
            let blockedUnattributedAutoClose = false;
            let latestNewlyClosedShiftTs = 0;
            const pendingNewShifts = [];
            const newestExistingOpenShift = currShifts
              .filter((s) => s && s.status === 'open')
              .sort((a, b) => Number(b.openedAt || 0) - Number(a.openedAt || 0))[0] || null;
            for (const inc of incShifts) {
              if (!inc || !inc.id) continue;
              const prev = sMap.get(inc.id);
              if (!prev) {
                pendingNewShifts.push(inc);
              } else {
                const mergedDrawers = mergeShiftDrawers(prev.cashierDrawers, inc.cashierDrawers);
                const isUnattributedAutoClose =
                  prev.status === 'open' &&
                  inc.status !== 'open' &&
                  !String(inc.closedBy || '').trim();
                const isStaleReopenOfOlderClosedShift =
                  prev.status === 'closed' &&
                  inc.status === 'open' &&
                  Boolean(
                    newestExistingOpenShift &&
                    newestExistingOpenShift.id !== prev.id &&
                    Number(newestExistingOpenShift.openedAt || 0) > Number(prev.openedAt || 0)
                  );
                if (isUnattributedAutoClose) {
                  blockedUnattributedAutoClose = true;
                  console.log(`🛡️ [SHIFT GUARD] Blocked automatic shift close without closedBy for ${prev.id}`);
                  sMap.set(prev.id, {
                    ...prev,
                    ...(mergedDrawers ? { cashierDrawers: mergedDrawers } : {}),
                  });
                } else if (isStaleReopenOfOlderClosedShift) {
                  console.log(`🛡️ [SHIFT GUARD] Blocked stale reopen of older closed shift ${prev.id} while newer shift ${newestExistingOpenShift.id} is open`);
                  sMap.set(prev.id, prev);
                } else {
                  const chosen = getShiftVerTs(inc) >= getShiftVerTs(prev) ? inc : prev;
                  if (prev.status === 'open' && chosen.status !== 'open' && Number(chosen.closedAt || 0) > 0) {
                    latestNewlyClosedShiftTs = Math.max(latestNewlyClosedShiftTs, Number(chosen.closedAt));
                  }
                  sMap.set(inc.id, {
                    ...chosen,
                    ...(mergedDrawers ? { cashierDrawers: mergedDrawers } : {}),
                  });
                }
              }
            }
            // Pass 2: Insert newly created shifts — if the same packet tried to silently auto-close an open shift,
            // reject any new 'open' shift from that rogue packet so two shifts never overlap!
            for (const inc of pendingNewShifts) {
              if (blockedUnattributedAutoClose && inc.status === 'open') {
                console.log(`🛡️ [SHIFT GUARD] Blocked new shift ${inc.id} while previous open shift was protected from auto-close`);
                continue;
              }
              sMap.set(inc.id, inc);
            }
            serverState.shifts = Array.from(sMap.values()).sort((a, b) => Number(b.openedAt || 0) - Number(a.openedAt || 0));
            const currentActiveObj = serverState.activeShiftId
              ? serverState.shifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open')
              : null;
            if (!currentActiveObj) {
              const anyOpenShift = serverState.shifts.find((s) => s && s.status === 'open');
              serverState.activeShiftId = anyOpenShift ? anyOpenShift.id : null;
            }
            // Midnight Cross-Over -> New Day = 0 Sale Guarantee:
            // When a shift closes (even after 12:00 AM, e.g. 1:23 AM) and no other shift is open, automatically
            // advance operationalDayStartAt to closedAt + 1 and reset daily sequence to 0 so new day starts at Rs. 0!
            if (latestNewlyClosedShiftTs > 0 && !serverState.activeShiftId) {
              const nextOpStart = Math.max(Number(serverState.operationalDayStartAt || 0), latestNewlyClosedShiftTs + 1);
              serverState.operationalDayStartAt = nextOpStart;
              serverState.invoiceSequenceState = {
                dayStartAt: nextOpStart,
                lastSeq: 0,
                lastPendingSeq: 0,
                pendingByTableId: {},
              };
              console.log(`🌅 [SHIFT CLOSE NEW-DAY RESET] Advanced operationalDayStartAt=${new Date(nextOpStart).toISOString()} so new business day begins cleanly at Rs. 0 & #1.`);
            }
          }
        } else if (key === 'staff') {
          const incStaff = Array.isArray(sanitized) ? sanitized : [];
          const masterOnly = INITIAL_STATE.staff[0];
          const initMap = new Map((INITIAL_STATE.staff || []).filter(s => s && s.id).map(s => [s.id, s]));
          const isDeletedStaff = (sid) => Boolean(sid && sid !== 'st-master' && deletedRecSet.has(sid));
          const sMap = new Map();
          for (const initSt of (INITIAL_STATE.staff || [])) {
            if (initSt && initSt.id && !isDeletedStaff(initSt.id)) sMap.set(initSt.id, { ...initSt });
          }
          for (const curr of (serverState.staff || [])) {
            if (curr && curr.id && !LEGACY_DUMMY_SEED_IDS.staff.has(curr.id) && !isDeletedStaff(curr.id)) {
              sMap.set(curr.id, { ...(sMap.get(curr.id) || {}), ...curr });
            }
          }
          if (incStaff.length > 1) {
            for (const inc of incStaff) {
              if (inc && inc.id && !LEGACY_DUMMY_SEED_IDS.staff.has(inc.id) && !isDeletedStaff(inc.id)) {
                const prev = sMap.get(inc.id);
                const prevTs = Number(prev?.updatedAt) || 0;
                const incTs = Number(inc?.updatedAt) || 0;
                // Never let an unedited default seed (incTs===0 or username==='tanveer') overwrite a customized account ('tanveerroof') or newer staff edit!
                const isStaleTanveerDefault = inc.id === 'st-emp-f25' && inc.username === 'tanveer' && prev?.username === 'tanveerroof';
                if (isStaleTanveerDefault) continue;
                const initRec = initMap.get(inc.id);
                const hasZeroTsFieldChange =
                  prevTs === 0 &&
                  incTs === 0 &&
                  Boolean(
                    inc.username !== initRec?.username ||
                    Number(inc.maxConcurrentDevices || 0) !== Number(initRec?.maxConcurrentDevices || 0) ||
                    (inc.pin !== undefined && inc.pin !== initRec?.pin) ||
                    (inc.status !== undefined && inc.status !== initRec?.status)
                  );
                if (!prev || (incTs > 0 && incTs >= prevTs) || hasZeroTsFieldChange) {
                  sMap.set(inc.id, { ...(prev || {}), ...inc });
                }
              }
            }
          }
          if (!sMap.has('st-master') && masterOnly) {
            sMap.set('st-master', { ...masterOnly });
          }
          serverState.staff = Array.from(sMap.values());
        } else if (key === 'inventoryResetEpoch' || key === 'deletedInventoryIds' || key === 'deletedStorageZoneIds' || key === 'deletedInventoryCategories' || key === 'deletedRecordIds') {
          // Already merged into serverState sets above
        } else if (isStaleInventoryClient && (key === 'inventory' || key === 'inventoryCategories' || key === 'stockMovements' || key === 'chillerHandovers')) {
          // Ignore stale pre-reset inventory/categories/movements from older devices!
        } else if (['suppliers', 'purchaseOrders', 'supplierPayments', 'customerLedgerEntries', 'expenses', 'journalEntries', 'customChartAccounts', 'salaryPayments', 'staffLedgerEntries', 'attendance', 'feedbacks', 'assets', 'damageRecords', 'recipes', 'invoices', 'customers', 'referenceHeads'].includes(key)) {
          const incArr = Array.isArray(sanitized) ? sanitized : [];
          const currArr = Array.isArray(serverState[key]) ? serverState[key] : [];
          if (incArr.length === 0 && currArr.length > 0 && !currArr.every((r) => r && deletedRecSet.has(r.id))) {
            // Never allow an empty array from an unhydrated client to wipe non-empty ledgers
          } else {
            const getRecTs = (r) => Number(r?.updatedAt || r?.timeSettled || r?.timePlaced || r?.resolvedAt || r?.paidAt || r?.deliveryDate || r?.orderDate || r?.at || r?.createdAt || r?.timestamp || 0);
            const rMap = new Map();
            for (const c of currArr) {
              if (c && c.id && !deletedRecSet.has(c.id)) rMap.set(c.id, c);
            }
            const dayWinFrom = Number(serverState.dayResetWindow?.fromTs || 0);
            const dayWinTo = Number(serverState.dayResetWindow?.toTs || 0);
            const rejectedDupInvSet = new Set(Array.isArray(serverState.rejectedDuplicateInvoiceIds) ? serverState.rejectedDuplicateInvoiceIds : []);
            const closedShiftsList = key === 'invoices'
              ? (Array.isArray(serverState.shifts) ? serverState.shifts.filter((s) => s && s.status !== 'open') : [])
              : [];
            const isInvoiceInClosedShift = (inv) => {
              if (!inv || closedShiftsList.length === 0) return null;
              if (inv.shiftId) {
                const match = closedShiftsList.find((s) => s.id === inv.shiftId);
                if (match) return match;
              }
              const ts = Number(inv.timeSettled || inv.timePlaced || 0);
              if (ts > 0) {
                for (const s of closedShiftsList) {
                  const st = Number(s.openedAt || 0);
                  const en = Number(s.closedAt || 0);
                  if (st > 0 && en >= st && ts >= st && ts <= en + 60000) return s;
                }
              }
              return null;
            };
            for (const inc of incArr) {
              if (!inc || !inc.id || deletedRecSet.has(inc.id)) continue;
              if (key === 'invoices') {
                // Phase 1 #1 Anti-Resurrection: never allow a blocked duplicate invoice to sneak in via /api/sync!
                if (rejectedDupInvSet.has(String(inc.id))) continue;
                if (dayWinTo > dayWinFrom && dayWinFrom > 0) {
                  const invTs = Number(inc.timeSettled || inc.timePlaced || 0);
                  if (invTs >= dayWinFrom && invTs <= dayWinTo) continue;
                }
              }
              const prev = rMap.get(inc.id);
              if (key === 'invoices' && !prev && !inc.isSplitBill && inc.status !== 'voided' && inc.status !== 'refunded') {
                // Block poisoned high-sequence local ghosts from stale client caches in active shift
                const activeShForSync = String(serverState.activeShiftId || '');
                const curHighForSync = Math.max(
                  Number(serverState.invoiceSequenceState?.lastSeq || 0),
                  Number(serverState.invoiceSequenceState?.lastPendingSeq || 0)
                );
                const incSeqNum = Number(inc.invoiceSeq || 0) || (Number((String(inc.dailyInvoiceNumber || inc.id || '').match(/(\d+)$/) || [])[1]) || 0);
                if (activeShForSync && inc.shiftId === activeShForSync && curHighForSync > 0 && incSeqNum > curHighForSync + 10) {
                  if (!Array.isArray(serverState.deletedRecordIds)) serverState.deletedRecordIds = [];
                  if (!serverState.deletedRecordIds.includes(String(inc.id))) {
                    serverState.deletedRecordIds = [...serverState.deletedRecordIds.slice(-1499), String(inc.id)];
                  }
                  if (!Array.isArray(serverState.rejectedDuplicateInvoiceIds)) serverState.rejectedDuplicateInvoiceIds = [];
                  if (!serverState.rejectedDuplicateInvoiceIds.includes(String(inc.id))) {
                    serverState.rejectedDuplicateInvoiceIds = [...serverState.rejectedDuplicateInvoiceIds.slice(-1499), String(inc.id)];
                  }
                  deletedRecSet.add(String(inc.id));
                  rejectedDupInvSet.add(String(inc.id));
                  modified = true;
                  continue;
                }
                // Phase 1 #1 Sync-level duplicate guard for same waiterPayId, same table sitting, or identical bill within 60s
                const incWp = String(inc.waiterPayId || '').trim();
                const incTs = Number(inc.timeSettled || inc.timePlaced || 0);
                const incOcc = Number(inc.tableOccupiedSince || 0);
                const incKots = new Set((Array.isArray(inc.kotNumbers) ? inc.kotNumbers : []).map((k) => String(k).trim()).filter(Boolean));
                const incLabel = String(inc.tableId || inc.tableName || inc.customerName || inc.orderType || '').trim().toLowerCase();
                const incTot = Math.round(Number(inc.total || 0));
                const incQtySum = (Array.isArray(inc.items) ? inc.items : []).reduce((s, it) => s + Number(it?.qty || 1), 0);
                let isSyncDup = false;
                for (const ex of rMap.values()) {
                  if (!ex || !ex.id || ex.id === inc.id || ex.status === 'voided' || ex.status === 'refunded' || ex.isSplitBill) continue;
                  if (incWp && String(ex.waiterPayId || '').trim() === incWp) { isSyncDup = true; break; }
                  const exTs = Number(ex.timeSettled || ex.timePlaced || 0);
                  const ageMs = exTs > 0 && incTs > 0 ? Math.abs(incTs - exTs) : Number.MAX_SAFE_INTEGER;
                  if (ageMs <= 60000 && incLabel && incTot > 0 && incQtySum > 0) {
                    const exLabel = String(ex.tableId || ex.tableName || ex.customerName || ex.orderType || '').trim().toLowerCase();
                    const exTot = Math.round(Number(ex.total || 0));
                    const exQtySum = (Array.isArray(ex.items) ? ex.items : []).reduce((s, it) => s + Number(it?.qty || 1), 0);
                    if (exLabel === incLabel && exTot === incTot && exQtySum === incQtySum) {
                      isSyncDup = true;
                      break;
                    }
                  }
                  if (inc.tableId && String(ex.tableId || '') === String(inc.tableId)) {
                    if (ageMs <= 12 * 60 * 60 * 1000) {
                      const exOcc = Number(ex.tableOccupiedSince || 0);
                      const sameOcc = incOcc > 0 && exOcc > 0 && incOcc === exOcc;
                      const diffOcc = incOcc > 0 && exOcc > 0 && incOcc !== exOcc;
                      const exKots = Array.isArray(ex.kotNumbers) ? ex.kotNumbers.map((k) => String(k).trim()).filter(Boolean) : [];
                      const sharesKot = incKots.size > 0 && exKots.some((k) => incKots.has(k));
                      const sameShift =
                        Boolean(ex.shiftId && inc.shiftId && String(ex.shiftId) === String(inc.shiftId)) ||
                        (!ex.shiftId && !inc.shiftId);
                      if (sameOcc || (sharesKot && !diffOcc && (ageMs <= 120000 || sameShift))) {
                        isSyncDup = true;
                        break;
                      }
                    }
                  }
                }
                if (isSyncDup) {
                  if (!Array.isArray(serverState.deletedRecordIds)) serverState.deletedRecordIds = [];
                  if (!serverState.deletedRecordIds.includes(String(inc.id))) {
                    serverState.deletedRecordIds = [...serverState.deletedRecordIds.slice(-1499), String(inc.id)];
                  }
                  if (!Array.isArray(serverState.rejectedDuplicateInvoiceIds)) serverState.rejectedDuplicateInvoiceIds = [];
                  if (!serverState.rejectedDuplicateInvoiceIds.includes(String(inc.id))) {
                    serverState.rejectedDuplicateInvoiceIds = [...serverState.rejectedDuplicateInvoiceIds.slice(-1499), String(inc.id)];
                  }
                  deletedRecSet.add(String(inc.id));
                  rejectedDupInvSet.add(String(inc.id));
                  modified = true;
                  continue;
                }
              }
              if (key === 'invoices' && prev) {
                // Phase 1 #3: Closed-Shift Invoice Lock on Server!
                const closedSh = isInvoiceInClosedShift(prev);
                if (closedSh) {
                  const financialMutated =
                    (inc.status && inc.status !== prev.status && (inc.status === 'voided' || inc.status === 'refunded')) ||
                    Math.round(Number(inc.total ?? prev.total ?? 0)) !== Math.round(Number(prev.total ?? 0)) ||
                    Math.round(Number(inc.discount ?? prev.discount ?? 0)) !== Math.round(Number(prev.discount ?? 0)) ||
                    (Array.isArray(inc.items) && JSON.stringify(inc.items) !== JSON.stringify(prev.items || []));
                  if (financialMutated && inc.closedShiftOverrideAuthorized !== true) {
                    appendSystemLogs({
                      actorId: inc.editedBy || inc.voidedBy || 'staff',
                      actorName: inc.editedBy || inc.voidedBy || 'Staff',
                      actorRole: 'Staff',
                      category: 'SECURITY',
                      action: 'CLOSED_SHIFT_MUTATION_BLOCKED',
                      severity: 'CRITICAL',
                      targetId: prev.id,
                      targetName: prev.dailyInvoiceNumber || prev.id,
                      summary: `Blocked unauthorized edit/void of closed-shift invoice ${prev.dailyInvoiceNumber || prev.id} (Shift ${closedSh.id})`,
                    });
                    continue;
                  }
                  if (financialMutated && inc.closedShiftOverrideAuthorized === true && !prev.closedShiftOverrideAt) {
                    appendSystemLogs({
                      actorId: inc.closedShiftOverrideBy || 'Master Admin',
                      actorName: inc.closedShiftOverrideBy || 'Master Admin',
                      actorRole: 'Admin',
                      category: 'SECURITY',
                      action: 'CLOSED_SHIFT_ADMIN_OVERRIDE',
                      severity: 'WARN',
                      targetId: prev.id,
                      targetName: prev.dailyInvoiceNumber || prev.id,
                      summary: `Master Admin (${inc.closedShiftOverrideBy || 'Admin'}) unlocked closed Shift ${closedSh.id} invoice ${prev.dailyInvoiceNumber || prev.id} (Adjustment Date: ${inc.closedShiftAdjustmentDate || new Date().toISOString().slice(0, 10)})`,
                    });
                  }
                }
              }
              if (key === 'invoices' && prev) {
                // Strict Paid-Invoice Anti-Downgrade Guard: an already-PAID invoice MUST NEVER revert to unpaid/pending
                // due to a stale/clock-skewed terminal syncing across 12:00 AM midnight!
                const prevIsUnpaid = prev.isUnpaidBill === true || prev.status === 'unpaid';
                const incIsUnpaid = inc.isUnpaidBill === true || inc.status === 'unpaid';
                const prevIsPaid = !prevIsUnpaid && prev.status !== 'voided' && prev.status !== 'refunded';
                const incIsPaid = !incIsUnpaid && inc.status !== 'voided' && inc.status !== 'refunded';
                if (prevIsPaid && incIsUnpaid) {
                  continue;
                }
                if (prevIsUnpaid && incIsPaid) {
                  rMap.set(inc.id, { ...prev, ...inc, isUnpaidBill: false, status: inc.status || 'settled' });
                  continue;
                }
              }
              if (!prev || getRecTs(inc) >= getRecTs(prev)) {
                rMap.set(inc.id, { ...(prev || {}), ...inc });
              }
            }
            const mergedRecords = Array.from(rMap.values());
            if (key === 'invoices') {
              serverState[key] = sortInvoicesNewestFirst(sanitizeInvoicesCashierRoleLabels(mergedRecords));
            } else if (['expenses', 'purchaseOrders', 'supplierPayments', 'damageRecords'].includes(key)) {
              mergedRecords.sort((a, b) => getRecTs(b) - getRecTs(a));
              serverState[key] = mergedRecords;
            } else {
              serverState[key] = mergedRecords;
            }
          }
        } else if (key === 'inventoryCategories' || key === 'assetCategories' || key === 'expenseCategories') {
          const incCats = Array.isArray(sanitized) ? sanitized.map((c) => String(c || '').trim()).filter(Boolean) : [];
          const currCats = Array.isArray(serverState[key]) ? serverState[key].map((c) => String(c || '').trim()).filter(Boolean) : [];
          const activeInvCats = new Set(
            (Array.isArray(partialState.inventory) ? partialState.inventory : serverState.inventory || [])
              .map((i) => String(i?.category || '').trim().toLowerCase())
              .filter(Boolean)
          );
          if (key === 'inventoryCategories' && Array.isArray(serverState.deletedInventoryCategories)) {
            serverState.deletedInventoryCategories = serverState.deletedInventoryCategories.filter(
              (c) => !activeInvCats.has(String(c || '').trim().toLowerCase())
            );
          }
          // Additive union: a client with only 9 default categories can NEVER wipe 20+ custom categories!
          const seenLower = new Set();
          const mergedCats = [];
          for (const c of [...currCats, ...incCats]) {
            const lw = c.toLowerCase();
            if (key === 'inventoryCategories' && deletedInvCatSet.has(lw) && !activeInvCats.has(lw)) continue;
            if (!seenLower.has(lw)) {
              seenLower.add(lw);
              mergedCats.push(c);
            }
          }
          if (mergedCats.length > 0) {
            serverState[key] = mergedCats;
          }
        } else if (key === 'inventory') {
          const incInv = Array.isArray(sanitized) ? sanitized : [];
          const currInv = Array.isArray(serverState.inventory) ? serverState.inventory : [];
          // Guard: NEVER allow an unhydrated client or empty cloud sync to wipe existing inventory!
          if (incInv.length === 0 && currInv.length > 0 && !currInv.every((i) => i && deletedInvSet.has(i.id))) {
            // Ignore empty array wipe attempt
          } else {
            const mergedResult = mergeInventoryWithNameLocDedup(currInv, incInv, deletedInvSet, serverState.deletedInventoryIds);
            const nextInv = mergedResult.inventory;
            serverState.deletedInventoryIds = mergedResult.deletedInventoryIds;
            if (currInv.length - nextInv.length >= 3) {
              try {
                if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
                fs.writeFileSync(path.join(BACKUP_DIR, 'pre-inventory-change.json'), JSON.stringify(serverState, null, 2));
              } catch (_) { }
            }
            serverState.inventory = nextInv;
          }
        } else if (key === 'storageZones') {
          const incZones = Array.isArray(sanitized) ? sanitized : [];
          const currZones = Array.isArray(serverState.storageZones) ? serverState.storageZones : [];
          if (incZones.length === 0 && currZones.length > 0 && !currZones.every((z) => z && deletedZoneSet.has(z.id))) {
            // Ignore empty array wipe attempt
          } else {
            const zMap = new Map();
            for (const c of currZones) {
              if (c && c.id && !deletedZoneSet.has(c.id)) zMap.set(c.id, c);
            }
            for (const inc of incZones) {
              if (!inc || !inc.id || deletedZoneSet.has(inc.id)) continue;
              const prev = zMap.get(inc.id);
              if (!prev || (Number(inc.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
                zMap.set(inc.id, { ...(prev || {}), ...inc });
              }
            }
            serverState.storageZones = Array.from(zMap.values());
          }
        } else if (key === 'stockMovements' || key === 'chillerHandovers') {
          const incList = Array.isArray(sanitized) ? sanitized : [];
          const currList = Array.isArray(serverState[key]) ? serverState[key] : [];
          if (incList.length > 0 || currList.length === 0) {
            const mMap = new Map();
            for (const c of currList) { if (c && c.id) mMap.set(c.id, c); }
            for (const inc of incList) { if (inc && inc.id) mMap.set(inc.id, inc); }
            const limit = key === 'chillerHandovers' ? 150 : 500;
            serverState[key] = Array.from(mMap.values()).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, limit);
          }
        } else if (key === 'tableMoveLogs' || key === 'cancelledOrderLogs') {
          const isBogusSettlementCancel = (c) => {
            if (!c || c.reason !== 'Table released without billing') return false;
            const cTime = c.cancelledAt || c.timestamp || 0;
            return (serverState.invoices || []).some(
              (inv) =>
                inv &&
                (inv.tableId === c.tableId || inv.tableName === c.tableName) &&
                Math.abs((inv.timeSettled || inv.timePlaced || 0) - cTime) <= 15000
            );
          };
          const incList = Array.isArray(sanitized) ? sanitized : [];
          const currList = Array.isArray(serverState[key]) ? serverState[key] : [];
          if (incList.length > 0 || currList.length === 0) {
            const logMap = new Map();
            for (const c of currList) {
              if (c && c.id && !(key === 'cancelledOrderLogs' && isBogusSettlementCancel(c))) logMap.set(c.id, c);
            }
            for (const inc of incList) {
              if (inc && inc.id && !(key === 'cancelledOrderLogs' && isBogusSettlementCancel(inc))) logMap.set(inc.id, inc);
            }
            serverState[key] = Array.from(logMap.values())
              .sort((a, b) => (b.timestamp || b.cancelledAt || 0) - (a.timestamp || a.cancelledAt || 0))
              .slice(0, 1500);
          }
        } else if (key === 'lastTableMoveAlert' || key === 'lastOrderCancelledAlert') {
          const incAlert = sanitized;
          const currAlert = serverState[key];
          const isBogusAlert =
            key === 'lastOrderCancelledAlert' &&
            incAlert &&
            incAlert.reason === 'Table released without billing' &&
            (serverState.invoices || []).some(
              (inv) =>
                inv &&
                (inv.tableId === incAlert.tableId || inv.tableName === incAlert.tableName) &&
                Math.abs((inv.timeSettled || inv.timePlaced || 0) - (incAlert.time || 0)) <= 15000
            );
          if (!incAlert || isBogusAlert) {
            if (isBogusAlert) {
              serverState[key] = null;
            } else if (currAlert && Date.now() - (currAlert.time || 0) > 60000) {
              // Keep live Cashier alerts broadcastable for 60s so concurrent updates from other terminals never swallow them
              serverState[key] = null;
            }
          } else if (!currAlert || (incAlert.time || 0) >= (currAlert.time || 0)) {
            serverState[key] = incAlert;
          }
        } else if (key === 'lastFoodReadyAlert' || key === 'lastBillPaidAlert' || key === 'pendingFloorOrderAlert') {
          if (key === 'lastFoodReadyAlert' && !isKdsNotificationsEnabled()) {
            serverState.lastFoodReadyAlert = null;
          } else {
            // Strict monotonic guard: prevent multi-terminal alert ping-pong (cook_KOT-197 <-> null <-> cook_KOT-191)!
            const incAlert = sanitized;
            const currAlert = serverState[key];
            const nowAlertTs = Date.now();
            const currTs = Number(currAlert?.time || currAlert?.timestamp || 0);
            const incTs = Number(incAlert?.time || incAlert?.timestamp || 0);
            if (!incAlert) {
              if (currAlert && currTs > 0 && nowAlertTs - currTs > 60000) {
                serverState[key] = null;
              }
            } else if (incTs > currTs && nowAlertTs - incTs < 120000) {
              serverState[key] = incAlert;
            } else if (!currAlert && (!incTs || nowAlertTs - incTs < 120000)) {
              serverState[key] = incAlert;
            }
          }
        } else if (key === 'playlandTickets' && Array.isArray(sanitized)) {
          const currPl = Array.isArray(serverState.playlandTickets) ? serverState.playlandTickets : [];
          if (sanitized.length === 0 && currPl.length > 0 && !currPl.every((p) => p && deletedRecSet.has(p.id))) {
            // Never allow an unhydrated client to wipe Playland tickets
          } else {
            const openShSyncPl = Array.isArray(serverState.shifts)
              ? (serverState.shifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open') ||
                 serverState.shifts.find((s) => s && s.status === 'open'))
              : null;
            const plMap = new Map();
            for (const c of currPl) {
              if (c && c.id && !deletedRecSet.has(c.id)) plMap.set(c.id, c);
            }
            for (const inc of sanitized) {
              if (!inc || !inc.id || deletedRecSet.has(inc.id)) continue;
              const prev = plMap.get(inc.id);
              const incIsPaid = inc.status !== 'refunded' && inc.billStatus !== 'pending' && inc.billStatus !== 'refunded';
              const resolvedShId = resolvePlaylandTicketShiftId({ ...(prev || {}), ...inc }, serverState.shifts, openShSyncPl);
              const withShift = (obj) => {
                const copy = { ...obj };
                if (resolvedShId) copy.shiftId = resolvedShId;
                else delete copy.shiftId;
                return copy;
              };
              if (!prev) {
                plMap.set(inc.id, withShift(inc));
                continue;
              }
              const prevTs = Number(prev.updatedAt || prev.issuedAt || 0);
              const incTs = Number(inc.updatedAt || inc.issuedAt || 0);
              const prevRef = prev.status === 'refunded' || prev.billStatus === 'refunded';
              const incRef = inc.status === 'refunded' || inc.billStatus === 'refunded';
              if (prevRef && !incRef) continue;
              if (incRef && !prevRef) {
                plMap.set(inc.id, withShift({ ...prev, ...inc }));
                continue;
              }
              const prevPaid = prev.billStatus !== 'pending' && !prevRef;
              if (prevPaid && inc.billStatus === 'pending') continue;
              if (incTs >= prevTs || (!prevPaid && incIsPaid)) {
                plMap.set(inc.id, withShift({ ...prev, ...inc }));
              }
            }
            serverState.playlandTickets = Array.from(plMap.values())
              .sort((a, b) => Number(b.issuedAt || 0) - Number(a.issuedAt || 0))
              .slice(0, 1000);
          }
        } else if (key === 'kitchenSessions' && Array.isArray(sanitized)) {
          if (sanitized.length > 0 || !Array.isArray(serverState.kitchenSessions) || serverState.kitchenSessions.length === 0) {
            serverState.kitchenSessions = mergeKitchenSessionsSafely(serverState.kitchenSessions, sanitized, deletedRecSet);
          }
        } else if ((key === 'kitchenManualUsage' || key === 'kitchenCash') && Array.isArray(sanitized)) {
          const currK = Array.isArray(serverState[key]) ? serverState[key] : [];
          if (sanitized.length > 0 || currK.length === 0) {
            const kMap = new Map();
            for (const c of currK) { if (c && c.id && !deletedRecSet.has(c.id)) kMap.set(c.id, c); }
            for (const inc of sanitized) { if (inc && inc.id && !deletedRecSet.has(inc.id)) kMap.set(inc.id, inc); }
            const lim = key === 'kitchenManualUsage' ? 600 : 400;
            serverState[key] = Array.from(kMap.values())
              .sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
              .slice(0, lim);
          }
        } else if (key === 'kitchenConsumption' && Array.isArray(sanitized)) {
          // Union-merge kitchenConsumption by id so stale clients/peers never shrink/flip the ledger back and forth
          const currKc = Array.isArray(serverState.kitchenConsumption) ? serverState.kitchenConsumption : [];
          if (sanitized.length > 0) {
            const kcMap = new Map();
            for (const c of currKc) {
              if (c && c.id) kcMap.set(c.id, c);
            }
            for (const inc of sanitized) {
              if (inc && inc.id && !kcMap.has(inc.id)) kcMap.set(inc.id, inc);
            }
            serverState.kitchenConsumption = Array.from(kcMap.values())
              .sort((a, b) => Number(b.consumedAt || b.timestamp || 0) - Number(a.consumedAt || a.timestamp || 0))
              .slice(0, 3000);
          }
        } else if (
          Array.isArray(sanitized) &&
          sanitized.length === 0 &&
          Array.isArray(serverState[key]) &&
          serverState[key].length > 0 &&
          ['suppliers', 'purchaseOrders', 'supplierPayments', 'expenses', 'journalEntries', 'customChartAccounts', 'assets', 'damageRecords', 'recipes', 'shifts', 'invoices', 'customers', 'kitchenSessions', 'kitchenConsumption', 'attendance', 'salaryPayments', 'staffLedgerEntries'].includes(key)
        ) {
          // Guard: NEVER allow an unhydrated client sending [] to wipe non-empty operational ledgers!
        } else {
          serverState[key] = sanitized;
        }
        modified = true;
      }
    }
  }

  if (modified) {
    // Reconcile tables with active tickets so any table whose tickets were all removed is released to 'available'
    const activeTicketByTable = new Set(
      (serverState.tickets || [])
        .filter(tk => tk && !tk.isSettled && tk.tableId !== 'SETTLED-HISTORY' && tk.tableId !== 'SETTLED-ORDER')
        .map(tk => tk.tableId)
        .filter(Boolean)
    );
    if (Array.isArray(serverState.tables)) {
      const nowRec = Date.now();
      // Waiter collections that the cashier has already turned into an invoice are finished — find their settle time
      const receivedWaiterPayAt = (t) => {
        const col = t.waiterPaymentCollection;
        if (!col || col.status !== 'pending_cashier') return 0;
        const inv = (serverState.invoices || []).find(i =>
          i && (
            (i.waiterPayId && i.waiterPayId === col.id) ||
            (!i.waiterPayId && i.tableId === t.id &&
              typeof i.notes === 'string' && i.notes.startsWith('Collected by Order Taker') &&
              (i.timeSettled || i.timePlaced || 0) >= (col.collectedAt || 0))
          )
        );
        return inv ? (inv.timeSettled || inv.timePlaced || nowRec) : 0;
      };
      serverState.tables = serverState.tables.map(t => {
        const receivedAt = receivedWaiterPayAt(t);
        if (receivedAt && !activeTicketByTable.has(t.id)) {
          return {
            ...t,
            status: 'available',
            billTotal: 0,
            orders: [],
            server: undefined,
            isPaid: false,
            lastInvoiceId: undefined,
            occupiedSince: undefined,
            waiterPaymentCollection: null,
            lastSettledAt: Math.max(t.lastSettledAt || 0, receivedAt),
          };
        }
        if (receivedAt) {
          return { ...t, waiterPaymentCollection: null, lastSettledAt: Math.max(t.lastSettledAt || 0, receivedAt) };
        }
        const hasUnpaidTableOrders = !t.isPaid && ((Array.isArray(t.orders) && t.orders.length > 0) || (t.billTotal || 0) > 0);
        if (
          t.status === 'occupied' &&
          !activeTicketByTable.has(t.id) &&
          !hasUnpaidTableOrders &&
          !t.reservationId &&
          !t.mergedInto &&
          !(t.waiterPaymentCollection?.status === 'pending_cashier' && (t.lastSettledAt || 0) < (t.waiterPaymentCollection.collectedAt || 0))
        ) {
          return {
            ...t,
            status: 'available',
            billTotal: 0,
            orders: [],
            server: undefined,
            isPaid: false,
            lastInvoiceId: undefined,
            occupiedSince: undefined,
            waiterPaymentCollection: null,
            lastSettledAt: t.lastSettledAt || nowRec,
          };
        }
        return t;
      });
      pruneStalePendingSeqs();
      reconcileMovedTablesAndTicketsOnServer();
    }

    const nextFingerprint = computeStateFingerprint(serverState);
    if (nextFingerprint === prevFingerprint) {
      return;
    }
    lastStateFingerprint = nextFingerprint;
    serverState.lastUpdated = Date.now();
    persistState();
    console.log(`[Sultan Hub] Synced state update from ${senderId || 'CLIENT'} (tickets: ${(serverState.tickets || []).length}, active ws: ${wss.clients.size})`);
    if (hasNewSessionRevocation) {
      broadcastToClients({
        type: 'FORCE_LOGOUT_DEVICE',
        revokedSessions: serverState.revokedSessions || {},
        revokedDeviceIds: serverState.revokedDeviceIds || {},
        activeStaffSessions: serverState.activeStaffSessions || [],
        timestamp: Date.now()
      });
    }
    const nextInvoicesSig = `${(serverState.invoices || []).length}:${(serverState.invoices || []).reduce((m, i) => Math.max(m, Number(i?.updatedAt || 0)), 0)}:${(serverState.invoices || []).slice(0, 10).map((i) => `${i?.id}:${i?.status || ''}:${i?.total || 0}`).join(',')}`;
    const nextTicketsSig = (serverState.tickets || []).map((t) => t ? `${t.id}:${t.status}:${t.isSettled ? 1 : 0}:${t.tableId || ''}:${(t.items || []).length}:${t.itemsUpdatedAt || 0}` : '').join('|');
    const nextKcLen = Array.isArray(serverState.kitchenConsumption) ? serverState.kitchenConsumption.length : 0;
    scheduleCoalescedStateBroadcast({
      includeInvoices: nextInvoicesSig !== prevInvoicesSig,
      includeTickets: nextTicketsSig !== prevTicketsSig,
      includeKitchenConsumption: nextKcLen !== prevKcLen,
      senderId: senderId || 'SERVER',
      excludeWs: originWs,
    });
    if (!options?.skipPeerPush) {
      pushStateToLanPeers();
    }
    pushToFirestoreCloud();
  }
}

// ==============================================================
// BIDIRECTIONAL CLOUD FIRESTORE BRIDGE
// ==============================================================
// Only the authoritative Primary Master Server (192.168.1.10) talks to Cloud Firestore,
// preventing secondary/client PCs from burning Spark daily read/write quota!
const IS_DEV_WORKSTATION = process.env.SULTAN_DISABLE_CLOUD_SYNC === '1';
const IS_CLOUD_SYNC_ENABLED =
  !IS_DEV_WORKSTATION &&
  (process.env.SULTAN_FORCE_CLOUD_SYNC === '1' || getServerLanIp() === '192.168.1.10');
const FIRESTORE_API_KEY = "AIzaSyAzsBG5kc0gFf83DJaluvF42sk_m-9JdAU";
const FIRESTORE_PROJECT_ID = "sultan-resturant";
const FIRESTORE_DOC_URL = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/sultan_restaurant/live_state?key=${FIRESTORE_API_KEY}`;
const FIRESTORE_OWNER_LIVE_URL = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/sultan_restaurant/owner_live?key=${FIRESTORE_API_KEY}`;
const FIRESTORE_CLOUD_SUMMARY_URL = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/sultan_restaurant/cloud_summary?key=${FIRESTORE_API_KEY}`;
const FIRESTORE_ARCHIVE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/sultan_invoice_archives`;
const FIRESTORE_PUBLIC_MENU_URL = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/sultan_restaurant/public_menu?key=${FIRESTORE_API_KEY}`;

let lastProcessedCloudTimestamp = 0;
let lastProcessedCloudUpdateTime = '';
let isPushingToFirestore = false;
let isApplyingCloudUpdate = false;
let firestorePushTimer = null;
let lastFirestorePushTime = 0;
let lastPushedCloudFingerprint = '';
let lastPushedPublicMenuHash = '';
const FIRESTORE_PUSH_INTERVAL = 2 * 60 * 1000; // 2-minute normal live batch interval (capped <= 360 writes/day!)
let firestorePollInterval = 5 * 60 * 1000; // 5-minute poll interval (~288 reads/day max, <0.6% of free quota!)
let firestoreBackoffUntil = 0;
const MAX_DAILY_FIRESTORE_WRITES = 360; // Hard safety budget (< 2% of Spark 20,000/day free quota!)
const MAX_DAILY_OWNER_LIVE_WRITES = 450; // 2-min cadence easily covers full 15h shift till 2 AM closing (<2.25% of Spark quota)
const OWNER_LIVE_PUSH_INTERVAL = 120000; // 2-minute debounce (4x fewer reads across all open phones/tabs while staying live till closing!)
let ownerLiveDailyWritesDay = new Date().toISOString().slice(0, 10);
let ownerLiveDailyWritesCount = 0;
let lastOwnerLivePushTime = 0;
let lastPushedOwnerLiveHash = '';
let isPushingOwnerLive = false;
let ownerLivePushTimer = null;
let lastPushedCloudSummaryHash = '';
let isPushingCloudSummary = false;
let lastCloudSummaryPushTime = 0;
let cloudSummaryPushTimer = null;
let cloudSummaryDailyWritesDay = new Date().toISOString().slice(0, 10);
let cloudSummaryDailyWritesCount = 0;
const MAX_DAILY_CLOUD_SUMMARY_WRITES = 180; // Cuts Admin Cloud Live onSnapshot Firestore reads by ~3x!
const CLOUD_SUMMARY_PUSH_INTERVAL = 180000; // 3-minute debounce for dedicated tamper-proof cloud_summary doc
const pushedArchiveChunkHashes = new Map();
let isSyncingInvoiceArchives = false;
let lastInvoiceArchiveSyncAt = 0;
const INVOICE_ARCHIVE_SYNC_INTERVAL = 30 * 60 * 1000; // Check every 30 min; only closed shifts & changed chunks write!
const FIRESTORE_AUTO_HEAL_COOLDOWN_MS = 10 * 60 * 1000; // Max 1 stale-client heal per 10 min (prevents v62 ping-pong quota burn!)
const RUSH_KOTS_PER_MIN_THRESHOLD = 4;
const RUSH_POSTS_PER_MIN_THRESHOLD = 12;
const RUSH_ACTIVE_TABLES_THRESHOLD = 12;
const RUSH_CPU_THRESHOLD = 35;
const RUSH_LAG_THRESHOLD_MS = 40;
const RUSH_COOLDOWN_QUIET_MS = 20 * 1000;
const RUSH_CLOUD_MAX_DEFER_MS = 10 * 60 * 1000; // Even during nonstop 2-hour rush, sync cloud at least once every 10 min
const RUSH_PEER_MIN_INTERVAL_MS = 60 * 1000;
let firestoreDailyWritesDay = new Date().toISOString().slice(0, 10);
let firestoreDailyWritesCount = 0;
let lastFirestoreAutoHealAt = 0;
let deferredCloudSyncPending = false;
let deferredCloudSyncCheckTimer = null;

/**
 * Automatic Rush-Hour Detector (zero manual toggling):
 * Detects high order velocity, busy dinner floor (>= 12 occupied tables), active print burst,
 * or elevated CPU/event-loop lag so Cloud Sync automatically yields 100% resources to LAN POS & KOT Printers,
 * then automatically flushes the complete state to Firebase Cloud as soon as the rush calms down!
 */
function getRushHourStatus(now = Date.now()) {
  const kotsPerMin = countLastMinute(serverHealthMetrics.kotSendTimestamps, now);
  const postsPerMin = countLastMinute(serverHealthMetrics.syncPostTimestamps, now);
  const cpu10s = Number(serverHealthMetrics.cpuPercent || 0);
  const lagMs = Number(serverHealthMetrics.eventLoopLagMs || 0);
  const occupiedCount = (Array.isArray(serverState.tables) ? serverState.tables : []).filter(
    (t) => t && (t.status === 'occupied' || t.status === 'billed')
  ).length;
  const pendingPrintJobs =
    (Array.isArray(remotePrintQueues?.main) ? remotePrintQueues.main.length : 0) +
    (Array.isArray(remotePrintQueues?.juice) ? remotePrintQueues.juice.length : 0);

  const reasons = [];
  if (kotsPerMin >= RUSH_KOTS_PER_MIN_THRESHOLD) reasons.push(`${kotsPerMin} KOTs/m`);
  if (postsPerMin >= RUSH_POSTS_PER_MIN_THRESHOLD) reasons.push(`${postsPerMin} POSTs/m`);
  if (occupiedCount >= RUSH_ACTIVE_TABLES_THRESHOLD) reasons.push(`${occupiedCount} occupied tables`);
  if (cpu10s >= RUSH_CPU_THRESHOLD) reasons.push(`CPU ${cpu10s}%`);
  if (lagMs >= RUSH_LAG_THRESHOLD_MS) reasons.push(`lag ${lagMs}ms`);
  if (pendingPrintJobs > 0) reasons.push(`${pendingPrintJobs} KOT printing`);

  const kotArr = Array.isArray(serverHealthMetrics.kotSendTimestamps) ? serverHealthMetrics.kotSendTimestamps : [];
  const lastKotAt = kotArr.length > 0 ? Number(kotArr[kotArr.length - 1] || 0) : 0;
  const quietSinceKotMs = lastKotAt > 0 ? Math.max(0, now - lastKotAt) : RUSH_COOLDOWN_QUIET_MS + 1;

  return {
    isRush: reasons.length > 0,
    reasons,
    kotsPerMin,
    postsPerMin,
    occupiedCount,
    cpu10s,
    lagMs,
    pendingPrintJobs,
    quietSinceKotMs,
  };
}

function scheduleDeferredCloudFlushCheck() {
  if (deferredCloudSyncCheckTimer) return;
  deferredCloudSyncCheckTimer = setTimeout(() => {
    deferredCloudSyncCheckTimer = null;
    if (!deferredCloudSyncPending || !IS_CLOUD_SYNC_ENABLED) return;
    const now = Date.now();
    if (now < firestoreBackoffUntil) {
      scheduleDeferredCloudFlushCheck();
      return;
    }
    const rush = getRushHourStatus(now);
    const exceededMaxDefer = lastFirestorePushTime > 0 && (now - lastFirestorePushTime) >= RUSH_CLOUD_MAX_DEFER_MS;
    const isCalmEnough = !rush.isRush && rush.quietSinceKotMs >= RUSH_COOLDOWN_QUIET_MS;
    if (isCalmEnough || exceededMaxDefer) {
      deferredCloudSyncPending = false;
      console.log(
        exceededMaxDefer
          ? '[Sultan Hub Cloud] Rush safety window (10m) reached — performing clean background Cloud snapshot push.'
          : '[Sultan Hub Cloud] Rush calmed down — auto-flushing deferred live sync to Firebase Cloud now!'
      );
      pushToFirestoreCloud(true);
    } else {
      scheduleDeferredCloudFlushCheck();
    }
  }, 15 * 1000);
}

function consumeFirestoreDailyWriteBudget() {
  const todayUtc = new Date().toISOString().slice(0, 10);
  if (todayUtc !== firestoreDailyWritesDay) {
    firestoreDailyWritesDay = todayUtc;
    firestoreDailyWritesCount = 0;
  }
  if (firestoreDailyWritesCount >= MAX_DAILY_FIRESTORE_WRITES) {
    return false;
  }
  firestoreDailyWritesCount += 1;
  return true;
}

function decodeFirestoreValue(val) {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('mapValue' in val) {
    const fields = val.mapValue.fields || {};
    const res = {};
    for (const k in fields) res[k] = decodeFirestoreValue(fields[k]);
    return res;
  }
  if ('arrayValue' in val) {
    const values = val.arrayValue.values || [];
    return values.map(decodeFirestoreValue);
  }
  return val;
}

function encodeFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: val.toString() };
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(encodeFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const k in val) {
      if (val[k] !== undefined) fields[k] = encodeFirestoreValue(val[k]);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function buildCloudArchiveSummary() {
  const invs = Array.isArray(serverState.invoices) ? serverState.invoices : [];
  const pl = Array.isArray(serverState.playlandTickets) ? serverState.playlandTickets : [];
  let totalInvoices = 0;
  let settledCount = 0;
  let voidedCount = 0;
  let totalRevenue = 0;
  let totalTax = 0;
  let cashTotal = 0;
  let digitalTotal = 0;
  let referenceTotal = 0;
  let staffKhataBillsCount = 0;
  let staffKhataBillsAmount = 0;

  for (const inv of invs) {
    if (!inv) continue;
    totalInvoices += 1;
    if (inv.status === 'voided') {
      voidedCount += 1;
      continue;
    }
    const amt = Number(inv.total || 0);
    settledCount += 1;
    totalRevenue += amt;
    totalTax += Number(inv.tax || 0);
    if (Array.isArray(inv.payments) && inv.payments.length > 0) {
      for (const p of inv.payments) {
        const pa = Number(p?.amount || 0);
        if (p?.type === 'cash') cashTotal += pa;
        else if (p?.type === 'reference' || p?.type === 'staff_khata' || p?.type === 'supplier_khata' || p?.type === 'customer_khata') referenceTotal += pa;
        else digitalTotal += pa;
      }
    } else if (inv.referenceHeadId || inv.staffAccountId || inv.supplierAccountId || inv.customerKhataId) {
      referenceTotal += amt;
    } else {
      cashTotal += amt;
    }
    if (
      inv.status !== 'refunded' &&
      (inv.staffAccountId ||
        inv.staffAccountName ||
        (Array.isArray(inv.payments) && inv.payments.some((p) => p?.type === 'staff_khata')))
    ) {
      staffKhataBillsCount += 1;
      staffKhataBillsAmount += amt;
    }
  }

  let playlandSales = 0;
  let playlandCount = 0;
  for (const pt of pl) {
    if (!pt || !pt.id || pt.billStatus === 'pending') continue;
    const isRef = pt.billStatus === 'refunded' || pt.status === 'refunded';
    const amt = Number(pt.totalAmount || 0);
    playlandCount += 1;
    playlandSales += amt;
    totalInvoices += 1;
    settledCount += 1;
    totalRevenue += amt;
    if (!isRef) {
      if (pt.paymentMethod === 'card' || pt.paymentMethod === 'online' || pt.paymentMethod === 'reference') {
        digitalTotal += amt;
      } else {
        cashTotal += amt;
      }
    } else if (pt.paymentMethod === 'card' || pt.paymentMethod === 'online' || pt.paymentMethod === 'reference') {
      digitalTotal += amt;
    } else {
      cashTotal += amt;
    }
  }

  return {
    totalInvoices,
    settledCount,
    voidedCount,
    totalRevenue: Math.round(totalRevenue),
    totalTax: Math.round(totalTax),
    cashTotal: Math.round(cashTotal),
    digitalTotal: Math.round(digitalTotal),
    referenceTotal: Math.round(referenceTotal),
    playlandSales: Math.round(playlandSales),
    playlandCount,
    staffKhataBillsCount,
    staffKhataBillsAmount: Math.round(staffKhataBillsAmount),
    computedAt: Date.now(),
  };
}

function estimateFirestoreValueBytes(val) {
  if (val === null || val === undefined) return 1;
  const t = typeof val;
  if (t === 'boolean') return 1;
  if (t === 'number') return 8;
  if (t === 'string') return Buffer.byteLength(val, 'utf8') + 1;
  if (Array.isArray(val)) {
    let sum = 2;
    for (let i = 0; i < val.length; i++) sum += estimateFirestoreValueBytes(val[i]);
    return sum;
  }
  if (t === 'object') {
    let sum = 32;
    for (const k of Object.keys(val)) {
      if (val[k] === undefined) continue;
      sum += Buffer.byteLength(k, 'utf8') + 1 + estimateFirestoreValueBytes(val[k]);
    }
    return sum;
  }
  return 1;
}

function buildSlimCloudState(passLevel = 0) {
  // Keep Cloud Firestore live_state document strictly well under Firestore's 1 MiB (1,048,576 bytes) hard limit
  // using a progressive auto-fit size guard. Historical invoices remain safely split in sultan_invoice_archives & cloud_summary.
  const allTickets = Array.isArray(serverState.tickets) ? serverState.tickets : [];
  const activeTickets = allTickets.filter(t => t && !t.isSettled && t.tableId !== 'SETTLED-HISTORY' && t.tableId !== 'SETTLED-ORDER');
  const settledCap = passLevel >= 2 ? 10 : 20;
  const recentSettledTickets = allTickets
    .filter(t => t && (t.isSettled || t.tableId === 'SETTLED-HISTORY' || t.tableId === 'SETTLED-ORDER'))
    .slice(0, settledCap);
  const slimTickets = [...activeTickets, ...recentSettledTickets].slice(0, passLevel >= 2 ? 60 : 80);

  const invLimit = passLevel >= 3 ? 35 : passLevel === 2 ? 70 : passLevel === 1 ? 110 : 160;
  const poLimit = passLevel >= 2 ? 15 : passLevel === 1 ? 25 : 40;
  const playLimit = passLevel >= 2 ? 25 : passLevel === 1 ? 40 : 60;
  const moveLimit = passLevel >= 2 ? 20 : passLevel === 1 ? 35 : 50;
  const expLimit = passLevel >= 3 ? 40 : passLevel === 2 ? 80 : passLevel === 1 ? 130 : 180;
  const jrnLimit = passLevel >= 3 ? 40 : passLevel === 2 ? 80 : passLevel === 1 ? 130 : 180;
  const sledLimit = passLevel >= 3 ? 100 : passLevel === 2 ? 160 : passLevel === 1 ? 220 : 300;
  const cledLimit = passLevel >= 2 ? 80 : passLevel === 1 ? 120 : 160;
  const custLimit = passLevel >= 2 ? 100 : 160;
  const attLimit = passLevel >= 2 ? 60 : 120;
  const kConsLimit = passLevel >= 2 ? 20 : 35;

  const slimState = {
    tables: serverState.tables || [],
    deletedTableIds: (serverState.deletedTableIds || []).slice(-100),
    deletedFloorIds: (serverState.deletedFloorIds || []).slice(-50),
    floors: serverState.floors || [],
    tickets: slimTickets,
    deletedTicketIds: (serverState.deletedTicketIds || []).slice(-100),
    operationalDayStartAt: serverState.operationalDayStartAt || 0,
    invoiceSequenceState: serverState.invoiceSequenceState || { dayStartAt: 0, lastSeq: 0, pendingByTableId: {} },
    invoices: (() => {
      const sorted = sortInvoicesNewestFirst([...(serverState.invoices || [])]);
      const head = sorted.slice(0, invLimit);
      const headIds = new Set(head.map((i) => i && i.id).filter(Boolean));
      const olderPendingRef = sorted
        .filter(
          (i) => i && i.id && !headIds.has(i.id) && i.status !== 'voided' && i.status !== 'refunded' && i.referencePaymentStatus === 'pending'
        )
        .slice(0, 25);
      return olderPendingRef.length > 0 ? [...head, ...olderPendingRef] : head;
    })(),
    customers: (serverState.customers || []).slice(0, custLimit),
    reservations: (serverState.reservations || []).slice(0, 60),
    attendance: (serverState.attendance || []).slice(0, attLimit),
    salaryPayments: (serverState.salaryPayments || []).slice(0, 80),
    staffLedgerEntries: (serverState.staffLedgerEntries || []).slice(0, sledLimit),
    feedbacks: (serverState.feedbacks || []).slice(0, 60),
    salesReturns: (serverState.salesReturns || []).slice(0, 60),
    serviceRequests: (serverState.serviceRequests || []).slice(0, 40),
    inventory: serverState.inventory || [],
    storageZones: serverState.storageZones || [],
    inventoryResetEpoch: serverState.inventoryResetEpoch || 0,
    deletedInventoryIds: (serverState.deletedInventoryIds || []).slice(-80),
    deletedStorageZoneIds: (serverState.deletedStorageZoneIds || []).slice(-40),
    deletedInventoryCategories: (serverState.deletedInventoryCategories || []).slice(-40),
    deletedRecordIds: (serverState.deletedRecordIds || []).slice(-180),
    inventoryCategories: serverState.inventoryCategories || [],
    assetCategories: serverState.assetCategories || [],
    expenseCategories: serverState.expenseCategories || [],
    stockMovements: (serverState.stockMovements || []).slice(0, moveLimit),
    chillerHandovers: (serverState.chillerHandovers || []).slice(0, 50),
    expenses: (serverState.expenses || []).slice(0, expLimit),
    journalEntries: (serverState.journalEntries || []).slice(0, jrnLimit),
    customChartAccounts: serverState.customChartAccounts || [],
    suppliers: serverState.suppliers || [],
    purchaseOrders: (serverState.purchaseOrders || []).slice(0, poLimit),
    supplierPayments: (serverState.supplierPayments || []).slice(0, 60),
    customerLedgerEntries: (serverState.customerLedgerEntries || []).slice(0, cledLimit),
    assets: serverState.assets || [],
    damageRecords: (serverState.damageRecords || []).slice(0, 60),
    recipes: serverState.recipes || [],
    kitchenSessions: (serverState.kitchenSessions || []).slice(0, 30),
    kitchenConsumption: (serverState.kitchenConsumption || []).slice(0, kConsLimit),
    kitchenManualUsage: (serverState.kitchenManualUsage || []).slice(0, 40),
    kitchenCash: (serverState.kitchenCash || []).slice(0, 50),
    menuItems: serverState.menuItems || [],
    categories: serverState.categories || [],
    staff: serverState.staff || [],
    referenceHeads: serverState.referenceHeads || [],
    onlineOrders: (serverState.onlineOrders || []).slice(0, 50),
    pendingFloorOrderAlert: serverState.pendingFloorOrderAlert || null,
    lastBillPaidAlert: serverState.lastBillPaidAlert || null,
    lastFoodReadyAlert: serverState.lastFoodReadyAlert || null,
    roles: serverState.roles || [],
    shifts: (serverState.shifts || []).slice(0, 30),
    activeShiftId: serverState.activeShiftId || null,
    playlandTickets: (Array.isArray(serverState.playlandTickets) ? serverState.playlandTickets : []).slice(0, playLimit),
    cloudArchiveSummary: buildCloudArchiveSummary(),
    systemSettings: serverState.systemSettings || {},
  };

  // Auto-Fit Size Guard: guarantee Firestore protobuf doc stays safely under 1 MiB (1,048,576 bytes)
  const MAX_SAFE_FIRESTORE_BYTES = 880 * 1024;
  if (passLevel < 3) {
    const estBytes = estimateFirestoreValueBytes(slimState);
    if (estBytes > MAX_SAFE_FIRESTORE_BYTES) {
      console.warn(`[Sultan Hub Cloud] live_state pass ${passLevel} est=${Math.round(estBytes / 1024)}KB > 880KB — auto-trimming to pass ${passLevel + 1}`);
      return buildSlimCloudState(passLevel + 1);
    }
  }
  return slimState;
}

function consumeOwnerLiveWriteBudget() {
  const todayUtc = new Date().toISOString().slice(0, 10);
  if (todayUtc !== ownerLiveDailyWritesDay) {
    ownerLiveDailyWritesDay = todayUtc;
    ownerLiveDailyWritesCount = 0;
  }
  if (ownerLiveDailyWritesCount >= MAX_DAILY_OWNER_LIVE_WRITES) return false;
  ownerLiveDailyWritesCount += 1;
  return true;
}

function summarizeInvoicePayments(invs) {
  let gross = 0, net = 0, discounts = 0, cash = 0, card = 0, online = 0, reference = 0;
  let dineInSales = 0, dineInOrders = 0, takeawaySales = 0, takeawayOrders = 0, deliverySales = 0, deliveryOrders = 0;
  for (const inv of invs) {
    if (!inv || inv.status === 'voided' || inv.isUnpaidBill || inv.status === 'unpaid') continue;
    const tot = Number(inv.total || 0);
    gross += Number(inv.subTotal || tot);
    discounts += Number(inv.discount || 0);
    net += tot;
    if (inv.orderType === 'takeaway') { takeawaySales += tot; takeawayOrders++; }
    else if (inv.orderType === 'delivery') { deliverySales += tot; deliveryOrders++; }
    else { dineInSales += tot; dineInOrders++; }
    if (Array.isArray(inv.payments) && inv.payments.length > 0) {
      for (const p of inv.payments) {
        const amt = Number(p?.amount || 0);
        if (p?.type === 'cash') cash += amt;
        else if (p?.type === 'card') card += amt;
        else if (p?.type === 'online') online += amt;
        else if (p?.type === 'reference' || p?.type === 'staff_khata' || p?.type === 'supplier_khata' || p?.type === 'customer_khata') reference += amt;
      }
    } else if (inv.referenceHeadId || inv.staffAccountId || inv.supplierAccountId || inv.customerKhataId) {
      reference += tot;
    } else {
      cash += tot;
    }
  }
  return {
    grossSales: Math.round(gross), netSales: Math.round(net), discounts: Math.round(discounts),
    cashSales: Math.round(cash), cardSales: Math.round(card), onlineSales: Math.round(online), referenceSales: Math.round(reference),
    dineInSales: Math.round(dineInSales), dineInOrders, takeawaySales: Math.round(takeawaySales), takeawayOrders,
    deliverySales: Math.round(deliverySales), deliveryOrders, ordersCount: dineInOrders + takeawayOrders + deliveryOrders,
  };
}

function computeOwnerFloatSum(sh) {
  if (!sh) return 0;
  if (Array.isArray(sh.cashierDrawers) && sh.cashierDrawers.length > 0) {
    return sh.cashierDrawers.reduce((s, d) => s + Number(d?.openingFloat || 0), 0);
  }
  return Number(sh.openingFloat || 0);
}

function buildOwnerLiveSummary(nowTs = Date.now()) {
  const invoices = Array.isArray(serverState.invoices) ? serverState.invoices : [];
  const validInvs = invoices.filter((i) => i && i.status !== 'voided' && !i.isUnpaidBill && i.status !== 'unpaid');
  const expenses = Array.isArray(serverState.expenses) ? serverState.expenses : [];
  const shifts = Array.isArray(serverState.shifts) ? serverState.shifts : [];
  const tables = Array.isArray(serverState.tables) ? serverState.tables : [];
  const playlandTickets = Array.isArray(serverState.playlandTickets) ? serverState.playlandTickets : [];
  const returns = Array.isArray(serverState.salesReturns) ? serverState.salesReturns : [];
  const suppliers = Array.isArray(serverState.suppliers) ? serverState.suppliers : [];
  const staffLedger = Array.isArray(serverState.staffLedgerEntries) ? serverState.staffLedgerEntries : [];
  const salaryPays = Array.isArray(serverState.salaryPayments) ? serverState.salaryPayments : [];

  const openShift = shifts.find((s) => s && s.id === serverState.activeShiftId && s.status === 'open') ||
    shifts.find((s) => s && s.status === 'open') || null;
  const d = new Date(nowTs);
  const calMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayMs = 86400000;
  let latestClosedTodayShift = null;
  if (!openShift) {
    for (const s of shifts) {
      if (!s || s.status === 'open') continue;
      const cAt = Number(s.closedAt || 0);
      if (cAt >= calMidnight && (!latestClosedTodayShift || cAt > Number(latestClosedTodayShift.closedAt || 0))) {
        latestClosedTodayShift = s;
      }
    }
  }
  const latestClosedAfterMidnightTs = latestClosedTodayShift ? Number(latestClosedTodayShift.closedAt || 0) + 1 : 0;
  const todayStart = openShift && Number(openShift.openedAt || 0) > 0
    ? Number(openShift.openedAt)
    : Math.max(calMidnight, Number(serverState.operationalDayStartAt || 0), latestClosedAfterMidnightTs);
  const yestAnchor = new Date(todayStart);
  const yestCalStart = new Date(yestAnchor.getFullYear(), yestAnchor.getMonth(), yestAnchor.getDate()).getTime() - dayMs;
  let yestStart;
  let yestEnd;
  if (todayStart < calMidnight) {
    yestStart = yestCalStart;
    yestEnd = Math.max(yestStart, todayStart - 1);
  } else if (latestClosedTodayShift && Number(latestClosedTodayShift.openedAt || 0) < calMidnight) {
    const pAnchor = new Date(Number(latestClosedTodayShift.openedAt));
    const pCalMid = new Date(pAnchor.getFullYear(), pAnchor.getMonth(), pAnchor.getDate()).getTime();
    let pCutover = pCalMid;
    for (const s of shifts) {
      if (!s || s.status === 'open' || s.id === latestClosedTodayShift.id) continue;
      const sOpen = Number(s.openedAt || 0);
      const sClose = Number(s.closedAt || 0);
      if (sOpen < pCalMid && sClose >= pCalMid && sClose < Number(latestClosedTodayShift.openedAt || 0)) {
        pCutover = Math.max(pCutover, sClose + 1);
      }
    }
    yestStart = pCutover;
    yestEnd = Math.max(yestStart, todayStart - 1);
  } else {
    yestStart = calMidnight - dayMs;
    yestEnd = calMidnight - 1;
  }
  const mtdStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();

  const shiftInvs = openShift
    ? validInvs.filter((i) => i.shiftId ? i.shiftId === openShift.id : Number(i.timeSettled || i.timePlaced || 0) >= Number(openShift.openedAt || 0))
    : [];
  const todayInvs = openShift
    ? shiftInvs
    : validInvs.filter((i) => Number(i.timeSettled || i.timePlaced || 0) >= todayStart);
  const yestInvs = validInvs.filter((i) => {
    const ts = Number(i.timeSettled || i.timePlaced || 0);
    return ts >= yestStart && ts <= yestEnd;
  });
  const mtdInvs = validInvs.filter((i) => Number(i.timeSettled || i.timePlaced || 0) >= mtdStart);

  const isCapEx = (e) => Boolean(e && (e.isCapEx || e.headType === 'capex' || String(e.category || '').toLowerCase().includes('capex')));
  const sumExpWindow = (fromTs, toTs) => expenses
    .filter((e) => e && !isCapEx(e) && Number(e.at || 0) >= fromTs && Number(e.at || 0) <= toTs)
    .reduce((acc, e) => {
      const a = Number(e.amount || 0);
      acc.total += a;
      if (e.method === 'cash') acc.cash += a;
      return acc;
    }, { total: 0, cash: 0 });
  const isPaidPlayTicket = (pt) => Boolean(pt && pt.status !== 'refunded' && pt.billStatus !== 'pending' && pt.billStatus !== 'refunded');
  const doesPlayBelongToShift = (pt, sh) => {
    if (!isPaidPlayTicket(pt) || !sh) return false;
    const sStart = Number(sh.openedAt || 0);
    const sEnd = sh.status === 'open' || !sh.closedAt ? Number.MAX_SAFE_INTEGER : Number(sh.closedAt);
    const t = Number(pt.paidAt || pt.issuedAt || 0);
    if (t > 0 && sStart > 0 && t < sStart - 60000) return false;
    if (pt.shiftId) return pt.shiftId === sh.id;
    return t >= sStart && t <= sEnd;
  };
  const summarizePlayList = (list) => list.reduce((acc, pt) => {
    const a = Math.round(Number(pt.totalAmount || 0));
    if (a <= 0) return acc;
    acc.rev += a;
    acc.cnt += 1;
    if (pt.paymentMethod === 'card') acc.card += a;
    else if (pt.paymentMethod === 'online') acc.online += a;
    else if (pt.paymentMethod === 'reference' || pt.referenceHeadId || pt.referenceHeadName) acc.ref += a;
    else acc.cash += a;
    return acc;
  }, { rev: 0, cnt: 0, cash: 0, card: 0, online: 0, ref: 0 });
  const sumPlayWindow = (fromTs, toTs) => summarizePlayList(
    playlandTickets.filter((pt) => isPaidPlayTicket(pt) && Number(pt.paidAt || pt.issuedAt || 0) >= fromTs && Number(pt.paidAt || pt.issuedAt || 0) <= toTs)
  );

  const shiftPlayList = openShift ? playlandTickets.filter((pt) => doesPlayBelongToShift(pt, openShift)) : [];
  const shiftPlay = summarizePlayList(shiftPlayList);
  const shiftStatsRaw = summarizeInvoicePayments(shiftInvs);
  const shiftStats = {
    ...shiftStatsRaw,
    netSales: shiftStatsRaw.netSales + shiftPlay.rev,
    grossSales: shiftStatsRaw.grossSales + shiftPlay.rev,
    cashSales: shiftStatsRaw.cashSales + shiftPlay.cash,
    cardSales: shiftStatsRaw.cardSales + shiftPlay.card,
    onlineSales: shiftStatsRaw.onlineSales + shiftPlay.online,
    referenceSales: shiftStatsRaw.referenceSales + shiftPlay.ref,
    ordersCount: shiftStatsRaw.ordersCount + shiftPlay.cnt,
    playlandRevenue: shiftPlay.rev,
    playlandCount: shiftPlay.cnt,
  };
  const shiftExp = openShift ? sumExpWindow(Number(openShift.openedAt || 0), nowTs) : { total: 0, cash: 0 };
  const shiftFloat = computeOwnerFloatSum(openShift);

  const cashierStatsMap = new Map();
  if (openShift) {
    const drawers = Array.isArray(openShift.cashierDrawers) && openShift.cashierDrawers.length > 0
      ? openShift.cashierDrawers
      : [{ cashierId: openShift.cashierId, cashierName: openShift.cashierName, openingFloat: openShift.openingFloat || 0, status: 'open' }];
    for (const dr of drawers) {
      if (!dr) continue;
      const key = String(dr.cashierName || dr.cashierId || 'Cashier').split('(')[0].trim().toLowerCase();
      cashierStatsMap.set(key, {
        name: String(dr.cashierName || 'Cashier').split('(')[0].trim(),
        status: dr.status || 'open',
        openingFloat: Number(dr.openingFloat || 0),
        cashSales: 0, cardSales: 0, onlineSales: 0, referenceSales: 0, playlandSales: 0, playlandTicketsCount: 0, totalSales: 0, ordersCount: 0,
      });
    }
    for (const inv of shiftInvs) {
      const key = String(inv.cashier || openShift.cashierName || 'Cashier').split('(')[0].trim().toLowerCase();
      if (!cashierStatsMap.has(key)) {
        cashierStatsMap.set(key, {
          name: String(inv.cashier || 'Cashier').split('(')[0].trim(),
          status: 'open', openingFloat: 0,
          cashSales: 0, cardSales: 0, onlineSales: 0, referenceSales: 0, playlandSales: 0, playlandTicketsCount: 0, totalSales: 0, ordersCount: 0,
        });
      }
      const row = cashierStatsMap.get(key);
      row.ordersCount += 1;
      row.totalSales += Number(inv.total || 0);
      if (Array.isArray(inv.payments) && inv.payments.length > 0) {
        for (const p of inv.payments) {
          const a = Number(p?.amount || 0);
          if (p?.type === 'cash') row.cashSales += a;
          else if (p?.type === 'card') row.cardSales += a;
          else if (p?.type === 'online') row.onlineSales += a;
          else if (p?.type === 'reference' || p?.type === 'staff_khata' || p?.type === 'supplier_khata' || p?.type === 'customer_khata') row.referenceSales += a;
        }
      } else if (inv.referenceHeadId || inv.staffAccountId || inv.supplierAccountId || inv.customerKhataId) row.referenceSales += Number(inv.total || 0);
      else row.cashSales += Number(inv.total || 0);
    }
    for (const pt of shiftPlayList) {
      const a = Math.round(Number(pt.totalAmount || 0));
      if (a <= 0) continue;
      const rawName = String(pt.paidBy || pt.issuedBy || openShift.cashierName || 'Cashier').split('(')[0].trim();
      const key = rawName.toLowerCase();
      if (!cashierStatsMap.has(key)) {
        cashierStatsMap.set(key, {
          name: rawName || 'Cashier',
          status: 'open', openingFloat: 0,
          cashSales: 0, cardSales: 0, onlineSales: 0, referenceSales: 0, playlandSales: 0, playlandTicketsCount: 0, totalSales: 0, ordersCount: 0,
        });
      }
      const row = cashierStatsMap.get(key);
      row.ordersCount += 1;
      row.playlandTicketsCount += 1;
      row.playlandSales += a;
      row.totalSales += a;
      if (pt.paymentMethod === 'card') row.cardSales += a;
      else if (pt.paymentMethod === 'online') row.onlineSales += a;
      else if (pt.paymentMethod === 'reference' || pt.referenceHeadId || pt.referenceHeadName) row.referenceSales += a;
      else row.cashSales += a;
    }
  }

  const runningTbls = tables
    .filter((t) => t && (t.status === 'occupied' || t.status === 'billed'))
    .map((t) => {
      const rawOrders = Array.isArray(t.orders) ? t.orders : [];
      const compactItems = rawOrders.slice(0, 40).map((it) => ({
        name: String(it?.name || 'Item').trim(),
        qty: Number(it?.qty || 1),
        price: Math.round(Number(it?.price || 0)),
      }));
      const itemsCount = rawOrders.reduce((s, x) => s + Number(x?.qty || 1), 0);
      return {
        name: t.name,
        floor: t.floor || t.zone || '',
        status: t.status,
        server: String(t.server || '').split('(')[0].trim(),
        billTotal: Math.round(Number(t.billTotal || 0)),
        extraCharge: Math.round(Number(t.extraCharge || 0)),
        occupiedSince: Number(t.occupiedSince || 0),
        itemsCount,
        items: compactItems,
      };
    })
    .sort((a, b) => b.billTotal - a.billTotal);

  const todayStats = summarizeInvoicePayments(todayInvs);
  const todayExp = sumExpWindow(todayStart, nowTs);
  const todayPlay = openShift ? shiftPlay : sumPlayWindow(todayStart, nowTs);

  const yestStats = summarizeInvoicePayments(yestInvs);
  const yestExp = sumExpWindow(yestStart, yestEnd);
  const yestPlay = sumPlayWindow(yestStart, yestEnd);

  const mtdStats = summarizeInvoicePayments(mtdInvs);
  const mtdExp = sumExpWindow(mtdStart, nowTs);
  const mtdPlay = sumPlayWindow(mtdStart, nowTs);

  // 7-day trend
  const dailyTrend7d = [];
  for (let offset = 6; offset >= 0; offset--) {
    const dt = new Date(calMidnight - offset * dayMs);
    const ds = dt.getTime();
    const de = ds + dayMs - 1;
    const rev = validInvs
      .filter((i) => { const ts = Number(i.timeSettled || i.timePlaced || 0); return ts >= ds && ts <= de; })
      .reduce((s, i) => s + Number(i.total || 0), 0);
    const opex = expenses
      .filter((e) => e && !isCapEx(e) && Number(e.at || 0) >= ds && Number(e.at || 0) <= de)
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    const ord = validInvs.filter((i) => { const ts = Number(i.timeSettled || i.timePlaced || 0); return ts >= ds && ts <= de; }).length;
    dailyTrend7d.push({
      dateKey: `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`,
      label: dt.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' }),
      revenue: Math.round(rev),
      opex: Math.round(opex),
      orders: ord,
    });
  }

  // Top 10 items today
  const itemAgg = new Map();
  for (const inv of todayInvs) {
    for (const it of (Array.isArray(inv.items) ? inv.items : [])) {
      if (!it || !it.name) continue;
      const k = String(it.name).trim();
      const prev = itemAgg.get(k) || { name: k, qty: 0, revenue: 0 };
      prev.qty += Number(it.qty || 1);
      prev.revenue += Number(it.price || 0) * Number(it.qty || 1);
      itemAgg.set(k, prev);
    }
  }
  const topItemsToday = Array.from(itemAgg.values())
    .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
    .slice(0, 200)
    .map((x) => ({ ...x, revenue: Math.round(x.revenue) }));

  const recentBills = validInvs.slice(0, 20).map((i) => {
    const payTypes = Array.isArray(i.payments) && i.payments.length > 0
      ? Array.from(new Set(i.payments.map((p) => String(p?.type || 'cash').toUpperCase()))).join('+')
      : (i.referenceHeadId ? 'REFERENCE' : 'CASH');
    return {
      id: i.id,
      dailyInvoiceNumber: i.dailyInvoiceNumber || i.id,
      tableName: i.tableName || i.orderType || 'Order',
      orderType: i.orderType || 'dine-in',
      cashier: String(i.cashier || '').split('(')[0].trim(),
      server: String(i.server || '').split('(')[0].trim(),
      subTotal: Math.round(Number(i.subTotal || i.total || 0)),
      total: Math.round(Number(i.total || 0)),
      discount: Math.round(Number(i.discount || 0)),
      extraCharge: Math.round(Number(i.extraCharge || 0)),
      paymentMethod: payTypes,
      timeSettled: Number(i.timeSettled || i.timePlaced || 0),
      itemsCount: Array.isArray(i.items) ? i.items.reduce((s, x) => s + Number(x?.qty || 1), 0) : 0,
      items: Array.isArray(i.items)
        ? i.items.slice(0, 40).map((it) => ({
            name: String(it?.name || 'Item').trim(),
            qty: Number(it?.qty || 1),
            price: Math.round(Number(it?.price || 0)),
          }))
        : [],
      hasFraudFlag: Array.isArray(i.fraudFlags) && i.fraudFlags.some((f) => f !== 'REFERENCE_BILL'),
    };
  });

  const ownerTableFloorById = new Map();
  const ownerTableFloorByName = new Map();
  for (const tbl of (Array.isArray(serverState.tables) ? serverState.tables : [])) {
    if (!tbl) continue;
    const fl = String(tbl.floor || tbl.zone || '').trim();
    if (fl) {
      if (tbl.id) ownerTableFloorById.set(tbl.id, fl);
      if (tbl.name) ownerTableFloorByName.set(String(tbl.name).trim().toLowerCase(), fl);
    }
  }
  const allShiftsSummary = shifts.slice(0, 45).map((sh) => {
    const sStart = Number(sh.openedAt || 0);
    const sEnd = sh.status === 'open' ? nowTs : Number(sh.closedAt || nowTs);
    const sInvs = validInvs.filter((i) => i.shiftId ? i.shiftId === sh.id : (Number(i.timeSettled || i.timePlaced || 0) >= sStart && Number(i.timeSettled || i.timePlaced || 0) <= sEnd));
    const st = summarizeInvoicePayments(sInvs);
    const sExp = sumExpWindow(sStart, sEnd);
    const sPlay = summarizePlayList(playlandTickets.filter((pt) => doesPlayBelongToShift(pt, sh)));
    const sTipsCash = (Array.isArray(sh.cashierTips) ? sh.cashierTips : []).reduce(
      (sum, tp) => sum + (tp && tp.method === 'cash' ? Math.round(Number(tp.amount || 0)) : 0),
      0
    );
    const sFloat = computeOwnerFloatSum(sh);
    const expCash = sFloat + st.cashSales + sPlay.cash - sExp.cash - sTipsCash;
    const floorAgg = new Map();
    for (const inv of sInvs) {
      let fl = '';
      if (inv.orderType === 'takeaway') fl = 'Takeaway';
      else if (inv.orderType === 'delivery') fl = 'Delivery';
      else {
        fl =
          (inv.tableId ? ownerTableFloorById.get(inv.tableId) : '') ||
          (inv.tableName ? ownerTableFloorByName.get(String(inv.tableName).trim().toLowerCase()) : '') ||
          'Dine-In';
      }
      const prevF = floorAgg.get(fl) || { floor: fl, orders: 0, revenue: 0 };
      prevF.orders += 1;
      prevF.revenue += Math.round(Number(inv.total || 0));
      floorAgg.set(fl, prevF);
    }
    if (sPlay.cnt > 0 || sPlay.rev > 0) {
      floorAgg.set('Playland', { floor: 'Playland', orders: sPlay.cnt, revenue: Math.round(sPlay.rev) });
    }
    const floorBreakdown = Array.from(floorAgg.values()).sort((a, b) => b.revenue - a.revenue);
    const pktDateKey = sStart > 0 ? new Date(sStart + 5 * 3600 * 1000).toISOString().slice(0, 10) : '';
    return {
      id: sh.id,
      dateKey: pktDateKey,
      shiftType: sh.shiftType || 'Shift',
      status: sh.status,
      openedAt: sStart,
      closedAt: sh.closedAt || null,
      cashierName: sh.cashierName || 'Cashier',
      openingFloat: Math.round(sFloat),
      grossSales: st.grossSales,
      discounts: st.discounts,
      totalSales: st.netSales,
      cashSales: st.cashSales + sPlay.cash,
      cardSales: st.cardSales + sPlay.card,
      onlineSales: st.onlineSales + sPlay.online,
      referenceSales: st.referenceSales + sPlay.ref,
      dineInSales: st.dineInSales,
      dineInOrders: st.dineInOrders,
      takeawaySales: st.takeawaySales,
      takeawayOrders: st.takeawayOrders,
      deliverySales: st.deliverySales,
      deliveryOrders: st.deliveryOrders,
      floorBreakdown,
      playlandRevenue: Math.round(sPlay.rev),
      playlandCount: sPlay.cnt,
      cashExpenses: Math.round(sExp.cash),
      totalExpenses: Math.round(sExp.total),
      expectedCash: Math.round(expCash),
      countedCash: typeof sh.actualCountedCash === 'number' ? Math.round(sh.actualCountedCash) : null,
      ordersCount: st.ordersCount + sPlay.cnt,
    };
  });

  const recentExpenses = [...expenses]
    .sort((a, b) => Number(b?.at || 0) - Number(a?.at || 0))
    .slice(0, 15)
    .map((e) => ({
      id: e.id,
      category: e.category || 'Expense',
      amount: Math.round(Number(e.amount || 0)),
      method: e.method || 'cash',
      note: e.note || '',
      paidBy: e.paidBy || 'Staff',
      at: Number(e.at || 0),
    }));

  // All-time quick accounts totals
  const allStats = summarizeInvoicePayments(validInvs);
  const allPlay = sumPlayWindow(0, nowTs);
  const allExp = sumExpWindow(0, nowTs);
  const refPending = validInvs
    .filter((i) => (i.referenceHeadId || i.payments?.some((p) => p?.type === 'reference')) && i.referencePaymentStatus !== 'paid')
    .reduce((s, i) => s + Number(i.total || 0), 0);
  const staffAdvPending = staffLedger.reduce((s, l) => {
    const a = Number(l?.amount || 0);
    if (l?.entryType === 'advance' || l?.entryType === 'staff_purchase') return s + a;
    if (l?.entryType === 'advance_repayment' || l?.entryType === 'salary_advance_adjusted') return s - a;
    return s;
  }, 0);
  const supplierPayables = suppliers.reduce((s, sp) => s + Number(sp?.currentBalance || 0), 0);
  const returnsTotal = returns.reduce((s, r) => s + Number(r?.refundAmount || 0), 0);

  const sysCfgForOwner = serverState.systemSettings || {};
  const ownerLoginId = String(sysCfgForOwner.ownerAppLoginId || 'owner').trim() || 'owner';
  const ownerPwdPlain = String(sysCfgForOwner.ownerAppPassword || '').trim();
  const ownerAuthUpdatedAt = Number(sysCfgForOwner.ownerAppPasswordUpdatedAt || 0);
  const ownerConfigured = ownerLoginId.length >= 3 && ownerPwdPlain.length >= 4;
  const ownerCredentialHash = ownerConfigured
    ? crypto
        .createHash('sha256')
        .update(`SULTAN_OWNER_V1|${ownerLoginId.toLowerCase()}|${ownerPwdPlain}|${ownerAuthUpdatedAt}`)
        .digest('hex')
    : '';

  return {
    updatedAt: nowTs,
    serverTime: nowTs,
    webVersion: SERVER_WEB_VERSION,
    ownerAuth: {
      enabled: sysCfgForOwner.ownerAppEnabled !== false,
      configured: ownerConfigured,
      loginId: ownerLoginId,
      displayName: String(sysCfgForOwner.ownerAppDisplayName || 'Sultan Owner').trim() || 'Sultan Owner',
      updatedAt: ownerAuthUpdatedAt,
      credentialHash: ownerCredentialHash,
    },
    printers: {
      kitchenOnline: isPrintAgentOnline('main'),
      juiceOnline: isPrintAgentOnline('juice'),
    },
    activeShift: openShift ? {
      id: openShift.id,
      shiftType: openShift.shiftType || 'Morning',
      openedAt: Number(openShift.openedAt || 0),
      cashierName: openShift.cashierName || 'Cashier',
      openingFloat: Math.round(shiftFloat),
      cashSales: shiftStats.cashSales,
      cardSales: shiftStats.cardSales,
      onlineSales: shiftStats.onlineSales,
      referenceSales: shiftStats.referenceSales,
      totalSales: shiftStats.netSales,
      discounts: shiftStats.discounts,
      ordersCount: shiftStats.ordersCount,
      cashExpenses: Math.round(shiftExp.cash),
      totalExpenses: Math.round(shiftExp.total),
      cashTipsTotal: Math.round((Array.isArray(openShift.cashierTips) ? openShift.cashierTips : []).reduce((s, t) => s + (t && t.method === 'cash' ? Math.max(0, Math.round(Number(t.amount || 0))) : 0), 0)),
      expectedCash: Math.round(
        shiftFloat +
        shiftStats.cashSales -
        shiftExp.cash -
        (Array.isArray(openShift.cashierTips) ? openShift.cashierTips : []).reduce((s, t) => s + (t && t.method === 'cash' ? Math.max(0, Math.round(Number(t.amount || 0))) : 0), 0)
      ),
      drawers: Array.from(cashierStatsMap.values()).map((r) => ({
        ...r,
        cashSales: Math.round(r.cashSales),
        cardSales: Math.round(r.cardSales),
        onlineSales: Math.round(r.onlineSales),
        referenceSales: Math.round(r.referenceSales),
        totalSales: Math.round(r.totalSales),
      })),
    } : null,
    runningTables: {
      count: runningTbls.length,
      pendingTotal: runningTbls.reduce((s, t) => s + t.billTotal, 0),
      items: runningTbls.slice(0, 20),
    },
    todayMetrics: {
      ...todayStats,
      cashSales: todayStats.cashSales + todayPlay.cash,
      cardSales: todayStats.cardSales + todayPlay.card,
      onlineSales: todayStats.onlineSales + todayPlay.online,
      referenceSales: todayStats.referenceSales + todayPlay.ref,
      expensesTotal: Math.round(todayExp.total),
      expensesCash: Math.round(todayExp.cash),
      playlandRevenue: Math.round(todayPlay.rev),
      playlandCount: todayPlay.cnt,
      netOperatingProfit: Math.round(todayStats.netSales + todayPlay.rev - todayExp.total),
    },
    yesterdayMetrics: {
      ...yestStats,
      cashSales: yestStats.cashSales + yestPlay.cash,
      cardSales: yestStats.cardSales + yestPlay.card,
      onlineSales: yestStats.onlineSales + yestPlay.online,
      referenceSales: yestStats.referenceSales + yestPlay.ref,
      expensesTotal: Math.round(yestExp.total),
      playlandRevenue: Math.round(yestPlay.rev),
      playlandCount: yestPlay.cnt,
      netOperatingProfit: Math.round(yestStats.netSales + yestPlay.rev - yestExp.total),
    },
    monthToDate: {
      ...mtdStats,
      cashSales: mtdStats.cashSales + mtdPlay.cash,
      cardSales: mtdStats.cardSales + mtdPlay.card,
      onlineSales: mtdStats.onlineSales + mtdPlay.online,
      referenceSales: mtdStats.referenceSales + mtdPlay.ref,
      expensesTotal: Math.round(mtdExp.total),
      playlandRevenue: Math.round(mtdPlay.rev),
      playlandCount: mtdPlay.cnt,
      netOperatingProfit: Math.round(mtdStats.netSales + mtdPlay.rev - mtdExp.total),
    },
    accountsSummary: {
      foodRevenue: allStats.netSales,
      playlandRevenue: Math.round(allPlay.rev),
      returnsTotal: Math.round(returnsTotal),
      opexTotal: Math.round(allExp.total),
      accountsReceivableRef: Math.round(refPending),
      staffAdvancesReceivable: Math.max(0, Math.round(staffAdvPending)),
      supplierPayables: Math.round(supplierPayables),
      salaryPaymentsCount: salaryPays.length,
      netOperatingProfit: Math.round(allStats.netSales + allPlay.rev - returnsTotal - allExp.total),
    },
    dailyTrend7d,
    topItemsToday,
    recentBills,
    recentExpenses,
    allShiftsSummary,
    recentAlerts: (Array.isArray(serverState.recentSecurityAlerts) ? serverState.recentSecurityAlerts : []).slice(0, 5),
  };
}

function scheduleOwnerLiveCloudPush(forceImmediate = false) {
  if (!IS_CLOUD_SYNC_ENABLED || isApplyingCloudUpdate) return;
  const now = Date.now();
  if (now < firestoreBackoffUntil) return;

  const runPush = async () => {
    if (isPushingOwnerLive || Date.now() < firestoreBackoffUntil) return;
    const summary = buildOwnerLiveSummary(Date.now());
    const hashPayload = { ...summary, updatedAt: 0, serverTime: 0 };
    const hash = crypto.createHash('sha256').update(JSON.stringify(hashPayload)).digest('hex');
    if (!forceImmediate && hash === lastPushedOwnerLiveHash) return;
    if (!forceImmediate && !consumeOwnerLiveWriteBudget()) return;

    isPushingOwnerLive = true;
    lastOwnerLivePushTime = Date.now();
    try {
      const fields = {
        senderId: encodeFirestoreValue(SERVER_INSTANCE_ID),
        timestamp: encodeFirestoreValue(lastOwnerLivePushTime),
        summary: encodeFirestoreValue(summary),
      };
      const res = await fetch(FIRESTORE_OWNER_LIVE_URL, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
      });
      if (res.status === 429) {
        firestoreBackoffUntil = Date.now() + 30 * 60 * 1000;
        return;
      }
      if (res.ok) {
        lastPushedOwnerLiveHash = hash;
      }
    } catch (_) {
    } finally {
      isPushingOwnerLive = false;
    }
  };

  if (forceImmediate) {
    if (ownerLivePushTimer) {
      clearTimeout(ownerLivePushTimer);
      ownerLivePushTimer = null;
    }
    runPush();
    return;
  }

  const elapsed = now - lastOwnerLivePushTime;
  const waitMs = elapsed >= OWNER_LIVE_PUSH_INTERVAL ? 400 : (OWNER_LIVE_PUSH_INTERVAL - elapsed);
  if (ownerLivePushTimer) return;
  ownerLivePushTimer = setTimeout(() => {
    ownerLivePushTimer = null;
    runPush();
  }, waitMs);
}

function scheduleCloudSummaryPush(forceImmediate = false) {
  if (!IS_CLOUD_SYNC_ENABLED || isApplyingCloudUpdate) return;
  const now = Date.now();
  if (now < firestoreBackoffUntil) return;

  const runPush = async () => {
    if (isPushingCloudSummary || Date.now() < firestoreBackoffUntil) return;
    const summary = buildCloudArchiveSummary();
    const playlandTickets = (Array.isArray(serverState.playlandTickets) ? serverState.playlandTickets : []).slice(0, 120);
    const hashPayload = { ...summary, computedAt: 0, plCount: playlandTickets.length, plTop: playlandTickets[0]?.id || '' };
    const hash = crypto.createHash('sha256').update(JSON.stringify(hashPayload)).digest('hex');
    if (!forceImmediate && hash === lastPushedCloudSummaryHash) return;
    const todayUtc = new Date().toISOString().slice(0, 10);
    if (todayUtc !== cloudSummaryDailyWritesDay) {
      cloudSummaryDailyWritesDay = todayUtc;
      cloudSummaryDailyWritesCount = 0;
    }
    if (cloudSummaryDailyWritesCount >= MAX_DAILY_CLOUD_SUMMARY_WRITES) return;
    cloudSummaryDailyWritesCount += 1;

    isPushingCloudSummary = true;
    lastCloudSummaryPushTime = Date.now();
    try {
      const fields = {
        senderId: encodeFirestoreValue(SERVER_INSTANCE_ID),
        updatedAt: encodeFirestoreValue(lastCloudSummaryPushTime),
        cloudArchiveSummary: encodeFirestoreValue(summary),
        playlandTickets: encodeFirestoreValue(playlandTickets),
      };
      const res = await fetch(FIRESTORE_CLOUD_SUMMARY_URL, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
      });
      if (res.status === 429) {
        firestoreBackoffUntil = Date.now() + 30 * 60 * 1000;
        return;
      }
      if (res.ok) {
        lastPushedCloudSummaryHash = hash;
      }
    } catch (_) {
    } finally {
      isPushingCloudSummary = false;
    }
  };

  if (forceImmediate) {
    if (cloudSummaryPushTimer) {
      clearTimeout(cloudSummaryPushTimer);
      cloudSummaryPushTimer = null;
    }
    runPush();
    return;
  }

  const elapsed = now - lastCloudSummaryPushTime;
  const waitMs = elapsed >= CLOUD_SUMMARY_PUSH_INTERVAL ? 500 : (CLOUD_SUMMARY_PUSH_INTERVAL - elapsed);
  if (cloudSummaryPushTimer) return;
  cloudSummaryPushTimer = setTimeout(() => {
    cloudSummaryPushTimer = null;
    runPush();
  }, waitMs);
}

function buildInvoiceArchiveChunks() {
  const invs = sortInvoicesNewestFirst([...(Array.isArray(serverState.invoices) ? serverState.invoices : [])]);
  const openShiftId = serverState.activeShiftId ? String(serverState.activeShiftId) : '';
  const groups = new Map();
  for (const inv of invs) {
    if (!inv || !inv.id) continue;
    // Skip currently active open shift — it is already live in live_state and avoids repeated 300KB archive rewrites!
    if (openShiftId && String(inv.shiftId || '') === openShiftId) continue;
    const rawKey = String(inv.shiftId || 'LEGACY').replace(/[^A-Za-z0-9_-]/g, '_');
    if (!groups.has(rawKey)) groups.set(rawKey, []);
    groups.get(rawKey).push(inv);
  }
  const chunks = [];
  for (const [key, arr] of groups.entries()) {
    if (arr.length <= 220) {
      chunks.push({ id: key, invoices: arr });
    } else {
      for (let i = 0; i < arr.length; i += 220) {
        chunks.push({ id: `${key}_P${Math.floor(i / 220) + 1}`, invoices: arr.slice(i, i + 220) });
      }
    }
  }
  return chunks;
}

async function syncInvoiceArchivesToCloud(force = false) {
  if (!IS_CLOUD_SYNC_ENABLED || isApplyingCloudUpdate || isSyncingInvoiceArchives) return;
  const now = Date.now();
  if (now < firestoreBackoffUntil) return;
  if (!force && lastInvoiceArchiveSyncAt > 0 && now - lastInvoiceArchiveSyncAt < INVOICE_ARCHIVE_SYNC_INTERVAL) return;

  isSyncingInvoiceArchives = true;
  lastInvoiceArchiveSyncAt = now;
  try {
    const chunks = buildInvoiceArchiveChunks();
    for (const chunk of chunks) {
      if (Date.now() < firestoreBackoffUntil) break;
      const hash = crypto.createHash('sha256').update(JSON.stringify(chunk.invoices)).digest('hex');
      if (!force && pushedArchiveChunkHashes.get(chunk.id) === hash) continue;
      const fields = {
        chunkId: encodeFirestoreValue(chunk.id),
        count: encodeFirestoreValue(chunk.invoices.length),
        updatedAt: encodeFirestoreValue(Date.now()),
        invoices: encodeFirestoreValue(chunk.invoices),
      };
      const url = `${FIRESTORE_ARCHIVE_BASE_URL}/${encodeURIComponent(chunk.id)}?key=${FIRESTORE_API_KEY}`;
      const res = await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
      });
      if (res.status === 429) {
        firestoreBackoffUntil = Date.now() + 30 * 60 * 1000;
        break;
      }
      if (res.ok) {
        pushedArchiveChunkHashes.set(chunk.id, hash);
      }
      await new Promise((r) => setTimeout(r, 350));
    }
  } catch (_) {
  } finally {
    isSyncingInvoiceArchives = false;
  }
}

function pushToFirestoreCloud(forceImmediate = false) {
  scheduleOwnerLiveCloudPush(forceImmediate);
  scheduleCloudSummaryPush(forceImmediate);
  syncInvoiceArchivesToCloud(false);
  if (!IS_CLOUD_SYNC_ENABLED || isApplyingCloudUpdate) return;
  const now = Date.now();
  if (now < firestoreBackoffUntil) return;
  const currentFp = lastStateFingerprint || computeStateFingerprint(serverState);
  if (!forceImmediate && lastPushedCloudFingerprint && currentFp === lastPushedCloudFingerprint) {
    deferredCloudSyncPending = false;
    return; // State unchanged since last cloud push — save Firestore write quota!
  }
  // Smart Rush-Hour Cloud Deferral: during peak dinner/lunch rush, give 100% CPU & Wi-Fi priority
  // to local POS, Waiters, KDS, and KOT Printers — defer Cloud Firestore push until rush calms down
  // (with a 10-minute safety ceiling so remote portal never goes stale for long).
  if (!forceImmediate) {
    const rush = getRushHourStatus(now);
    const sinceLastCloud = lastFirestorePushTime > 0 ? (now - lastFirestorePushTime) : 0;
    if (rush.isRush && (lastFirestorePushTime === 0 || sinceLastCloud < RUSH_CLOUD_MAX_DEFER_MS)) {
      if (!deferredCloudSyncPending) {
        console.log(`[Sultan Hub Cloud] Rush hour detected (${rush.reasons.join(', ')}) — deferring Cloud Live Sync to prioritize local POS & KOT printers.`);
      }
      deferredCloudSyncPending = true;
      scheduleDeferredCloudFlushCheck();
      return;
    }
  }
  // If not forced and recently pushed within the interval, debounce to the next interval window
  if (!forceImmediate && now - lastFirestorePushTime < FIRESTORE_PUSH_INTERVAL) {
    if (!firestorePushTimer) {
      const delay = FIRESTORE_PUSH_INTERVAL - (now - lastFirestorePushTime);
      firestorePushTimer = setTimeout(() => {
        firestorePushTimer = null;
        pushToFirestoreCloud(false);
      }, delay);
    }
    return;
  }

  if (firestorePushTimer) {
    clearTimeout(firestorePushTimer);
    firestorePushTimer = null;
  }

  firestorePushTimer = setTimeout(async () => {
    if (isPushingToFirestore || Date.now() < firestoreBackoffUntil) return;
    if (!consumeFirestoreDailyWriteBudget()) {
      console.warn(`[Sultan Hub Cloud] Reached daily Firestore write safety cap (${MAX_DAILY_FIRESTORE_WRITES}) — pausing cloud pushes until UTC reset (LAN unaffected).`);
      return;
    }
    isPushingToFirestore = true;
    lastFirestorePushTime = Date.now();
    try {
      const nowPush = Date.now();
      const fpAtPush = lastStateFingerprint || computeStateFingerprint(serverState);
      lastProcessedCloudTimestamp = nowPush;
      const payload = {
        type: 'SERVER_BROADCAST',
        senderId: SERVER_INSTANCE_ID,
        timestamp: nowPush,
        state: buildSlimCloudState(),
      };
      const fields = {};
      for (const k in payload) {
        fields[k] = encodeFirestoreValue(payload[k]);
      }
      const patchRes = await fetch(FIRESTORE_DOC_URL, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
      });
      if (patchRes.status === 429) {
        firestoreBackoffUntil = Date.now() + 30 * 60 * 1000;
        console.warn('[Sultan Hub Cloud] Firestore 429 Quota exceeded on push — backing off 30 minutes (LAN unaffected).');
        return;
      }
      if (patchRes.ok) {
        lastPushedCloudFingerprint = fpAtPush;
        deferredCloudSyncPending = false;
      } else {
        const errBody = await patchRes.text().catch(() => '');
        console.warn(`[Sultan Hub Cloud] Firestore live_state push HTTP ${patchRes.status}: ${errBody.slice(0, 180)}`);
      }

      // Publish public_menu ONLY when menu/tables/online-order settings actually changed (saves 95%+ extra writes!)
      const publicMenuPayload = {
        menuItems: (serverState.menuItems || []).map(sanitizeMenuItem),
        categories: serverState.categories || [],
        regions: serverState.regions || [],
        floors: serverState.floors || [],
        tables: (serverState.tables || []).map(t => ({
          id: t.id,
          name: t.name,
          floor: t.floor || t.zone || 'Ground Floor',
          zone: t.zone || t.floor || 'Ground Floor',
          seatingType: t.seatingType || 'tables',
          cabinNumber: t.cabinNumber || '',
          seats: t.seats || 4,
          status: t.status || 'available',
        })),
        unavailableItemIds: serverState.unavailableItemIds || [],
        enableOnlineOrders: serverState.systemSettings?.enableOnlineOrders !== false,
        enableDigitalQrMenu: serverState.systemSettings?.enableDigitalQrMenu !== false,
      };
      const pubHash = crypto.createHash('sha256').update(JSON.stringify(publicMenuPayload)).digest('hex');
      if (pubHash !== lastPushedPublicMenuHash) {
        const pubFields = {};
        const pubWithTs = { ...publicMenuPayload, updatedAt: nowPush };
        for (const pk in pubWithTs) {
          pubFields[pk] = encodeFirestoreValue(pubWithTs[pk]);
        }
        const pubRes = await fetch(FIRESTORE_PUBLIC_MENU_URL, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: pubFields })
        });
        if (pubRes.status === 429) {
          firestoreBackoffUntil = Date.now() + 30 * 60 * 1000;
          return;
        }
        if (pubRes.ok) {
          lastPushedPublicMenuHash = pubHash;
        }
      }
    } catch (_) {
      // Local LAN continues seamlessly if cloud is offline
    } finally {
      isPushingToFirestore = false;
    }
  }, 1500);
}

let hasInitialFirestorePollCompleted = false;
async function pollFirestoreCloud() {
  if (!IS_CLOUD_SYNC_ENABLED || isPushingToFirestore) return;
  if (Date.now() < firestoreBackoffUntil) return;
  if (hasInitialFirestorePollCompleted && getRushHourStatus().isRush) {
    return; // Pause background cloud polling during active rush hour so LAN POS & Printers get 100% priority
  }
  try {
    const res = await fetch(FIRESTORE_DOC_URL);
    if (res.status === 429) {
      // Quota exceeded: back off for 30 minutes before retrying
      firestoreBackoffUntil = Date.now() + 30 * 60 * 1000;
      return;
    }
    if (!res.ok) return;
    const doc = await res.json();
    if (doc.updateTime && doc.updateTime === lastProcessedCloudUpdateTime) return;
    const fields = doc.fields || {};
    const senderId = fields.senderId?.stringValue;
    if (hasInitialFirestorePollCompleted && (senderId === SERVER_INSTANCE_ID || senderId === 'SERVER_POS_HUB')) return;
    const timestamp = Number(fields.timestamp?.integerValue || 0);

    if (fields.state?.mapValue?.fields) {
      const decodedState = decodeFirestoreValue(fields.state);
      if (decodedState && typeof decodedState === 'object') {
        // Stale-Cloud-Client Guard & Auto-Heal (runs BEFORE applyStateUpdate and timestamp checks!):
        // Legacy online browser tabs (e.g. cached v62 with old localStorage invoices) can echo old Nov invoices
        // back to Firestore 15s after a push, wiping today's/yesterday's bills. NEVER merge such stale cloud
        // payloads into Master Server, and immediately auto-heal Firestore back to authoritative newest-first state!
        const cloudInvs = Array.isArray(decodedState.invoices) ? decodedState.invoices : [];
        const cloudNewestTs = cloudInvs.reduce((mx, i) => Math.max(mx, Number(i?.timeSettled || i?.timePlaced || i?.updatedAt || 0)), 0);
        const localNewestTs = (serverState.invoices || []).reduce((mx, i) => Math.max(mx, Number(i?.timeSettled || i?.timePlaced || i?.updatedAt || 0)), 0);
        const isNonServerSender = Boolean(senderId && !String(senderId).startsWith('SRV_') && senderId !== 'SERVER_POS_HUB');
        if (
          isNonServerSender &&
          localNewestTs > 0 &&
          (cloudInvs.length === 0 || cloudNewestTs + 60000 < localNewestTs)
        ) {
          console.warn(`[Sultan Hub Cloud] Rejected stale cloud overwrite from ${senderId} (cloudNewest=${cloudNewestTs} < localNewest=${localNewestTs}, count=${cloudInvs.length}) — auto-healing Firestore live_state.`);
          lastProcessedCloudTimestamp = timestamp || Date.now();
          if (doc.updateTime) lastProcessedCloudUpdateTime = doc.updateTime;
          if (Date.now() - lastFirestoreAutoHealAt >= FIRESTORE_AUTO_HEAL_COOLDOWN_MS) {
            lastFirestoreAutoHealAt = Date.now();
            lastPushedCloudFingerprint = '';
            setTimeout(() => pushToFirestoreCloud(true), 500);
          }
          return;
        }

        if (timestamp && timestamp === lastProcessedCloudTimestamp) return;
        if (hasInitialFirestorePollCompleted && timestamp && serverState.lastUpdated && timestamp < serverState.lastUpdated) return;

        if (hasInitialFirestorePollCompleted) {
          const hasOpenLocalShift = Array.isArray(serverState.shifts) && serverState.shifts.some(s => s && s.status === 'open');
          if (hasOpenLocalShift && !decodedState.activeShiftId) {
            delete decodedState.activeShiftId;
          }
        }
        isApplyingCloudUpdate = true;
        lastProcessedCloudTimestamp = timestamp || Date.now();
        if (doc.updateTime) lastProcessedCloudUpdateTime = doc.updateTime;
        applyStateUpdate(decodedState, senderId);
        setTimeout(() => { isApplyingCloudUpdate = false; }, 300);
      }
    }
  } catch (_) {
    // Network retry next pulse
  } finally {
    hasInitialFirestorePollCompleted = true;
  }
}

// Push authoritative local serverState to Cloud Firestore FIRST on boot (only on Primary Master 192.168.1.10!)
if (IS_CLOUD_SYNC_ENABLED) {
  setTimeout(() => pushToFirestoreCloud(true), 2000);
  setTimeout(() => pollFirestoreCloud(), 30000);
  setInterval(pollFirestoreCloud, firestorePollInterval);
}

wss.on('connection', (ws, req) => {
  const remoteIp = req.socket.remoteAddress;
  const reqUrlStr = String(req?.url || '');
  const isWaiterClient = reqUrlStr.includes('role=waiter');
  const isKdsClient = reqUrlStr.includes('role=kds');
  ws.isWaiterClient = isWaiterClient;
  ws.isKdsClient = isKdsClient;
  ws.isAlive = true;
  ws.missedPings = 0;
  ws.on('pong', () => {
    ws.isAlive = true;
    ws.missedPings = 0;
  });
  console.log(`[Sultan Hub] New device connected from ${remoteIp}${isWaiterClient ? ' (waiter-lean)' : isKdsClient ? ' (kds-lean)' : ''}. Total devices: ${wss.clients.size}`);

  // Send lean state on INIT_STATE (cuts 5MB raw dump down to ~350KB for Waiter/KDS & ~1.2MB for POS/Admin — prevents Wi-Fi choke & reconnect loops!)
  const initPayloadState = buildLeanBroadcastState(serverState, {
    includeInvoices: !isWaiterClient && !isKdsClient,
    includeTickets: true,
    includeKitchenConsumption: false,
  });
  ws.send(JSON.stringify({
    type: 'INIT_STATE',
    state: initPayloadState,
    senderId: 'SERVER',
    serverTime: Date.now(),
    timestamp: Date.now()
  }));

  ws.on('message', (message) => {
    ws.isAlive = true;
    ws.missedPings = 0;
    try {
      const rawStr = typeof message === 'string' ? message : message.toString('utf8');
      // Lossless Pre-Parse Identical CLIENT_UPDATE Short-Circuit:
      // If a browser/tablet resends the byte-for-byte identical "state" payload within 15s while serverState
      // has not changed, immediately return SYNC_ACK without paying ~150ms JSON.parse + applyStateUpdate CPU!
      let clientStateHash = '';
      const isLikelyClientUpdate = rawStr.length > 256 && rawStr.slice(0, 160).includes('"CLIENT_UPDATE"');
      if (isLikelyClientUpdate) {
        const stateKeyIdx = rawStr.indexOf('"state":');
        if (stateKeyIdx > 0 && stateKeyIdx < 400) {
          clientStateHash = crypto.createHash('sha1').update(rawStr.slice(stateKeyIdx)).digest('hex');
          const curServerUpdated = Number(serverState.lastUpdated || 0);
          if (
            ws._lastClientStateHash === clientStateHash &&
            Number(ws._lastServerUpdatedAt || 0) === curServerUpdated &&
            Date.now() - Number(ws._lastClientStateAt || 0) < 60000
          ) {
            const headerSlice = rawStr.slice(0, stateKeyIdx);
            const pktMatch = /"packetId"\s*:\s*"([^"]+)"/.exec(headerSlice);
            try {
              ws.send(JSON.stringify({
                type: 'SYNC_ACK',
                packetId: pktMatch ? pktMatch[1] : null,
                lastUpdated: curServerUpdated,
                serverTime: Date.now(),
                timestamp: Date.now(),
                dedupSkipped: true,
              }));
            } catch (_) { }
            return;
          }
        }
      }
      const data = JSON.parse(rawStr);
      if (data.type === 'CLIENT_UPDATE' && data.state) {
        recordRollingMetric(serverHealthMetrics.wsUpdateTimestamps);
        serverHealthMetrics.wsSenderEvents.push({
          t: Date.now(),
          sender: String(data.senderId || 'CLIENT').slice(0, 32),
          ip: String(remoteIp || '').replace(/^::ffff:/, ''),
          kb: Math.round((rawStr.length / 1024) * 10) / 10,
        });
        if (serverHealthMetrics.wsSenderEvents.length > 600) {
          serverHealthMetrics.wsSenderEvents.splice(0, serverHealthMetrics.wsSenderEvents.length - 400);
        }
        const ticketCount = Array.isArray(data.state.tickets) ? data.state.tickets.length : '?';
        console.log(`[Sultan Hub] WS CLIENT_UPDATE from ${data.senderId || 'CLIENT'} tickets=${ticketCount}`);
        if (!hasProcessedServerPacket(data.packetId)) {
          applyStateUpdate(data.state, data.senderId, ws);
        }
        if (clientStateHash) {
          ws._lastClientStateHash = clientStateHash;
          ws._lastClientStateAt = Date.now();
          ws._lastServerUpdatedAt = Number(serverState.lastUpdated || 0);
        }
        try {
          ws.send(JSON.stringify({
            type: 'SYNC_ACK',
            packetId: data.packetId || null,
            lastUpdated: Number(serverState.lastUpdated || 0),
            serverTime: Date.now(),
            timestamp: Date.now()
          }));
        } catch (_) { }
      } else if (data.type === 'PING') {
        ws.send(JSON.stringify({
          type: 'PONG',
          instanceId: SERVER_INSTANCE_ID,
          lastUpdated: Number(serverState.lastUpdated || 0),
          fingerprint: lastStateFingerprint,
          serverTime: Date.now(),
          timestamp: Date.now()
        }));
      }
    } catch (e) {
      console.error('[Sultan Hub] Bad WS message:', e.message);
    }
  });

  ws.on('close', () => {
    console.log(`[Sultan Hub] Device disconnected. Total active: ${wss.clients.size}`);
  });

  ws.on('error', (err) => {
    console.error('[Sultan Hub] WS socket error:', err.message);
  });
});

// Evict truly dead half-open WebSocket connections (2 missed 20s heartbeats = 40-60s tolerance so Android Chrome tablets & floor Wi-Fi roaming NEVER get prematurely kicked!)
setInterval(() => {
  try {
    wss.clients.forEach((client) => {
      if (client.isAlive === false) {
        client.missedPings = Number(client.missedPings || 0) + 1;
        if (client.missedPings >= 2) {
          try { client.terminate(); } catch (_) { }
          return;
        }
      } else {
        client.missedPings = 0;
      }
      client.isAlive = false;
      try { client.ping(); } catch (_) { }
    });
  } catch (_) { }
}, 20000);

function listenDualStack(srv, port, onSuccess, onError) {
  if (!srv) return;
  srv.on('error', (err) => {
    if (onError) onError(err);
  });
  try {
    srv.listen({ port: Number(port), host: '::', ipv6Only: false }, onSuccess);
  } catch (_) {
    srv.listen(Number(port), '0.0.0.0', onSuccess);
  }
}

listenDualStack(
  server,
  PORT,
  () => {
    console.log(`=================================================`);
    console.log(`SULTAN RESTAURANT CENTRAL POS & API HUB ONLINE`);
    console.log(`Port: ${PORT} (Dual-Stack IPv4 0.0.0.0 + IPv6 ::)`);
    console.log(`Auth API: http://localhost:${PORT}/api/auth/login`);
    console.log(`Admin Users API: http://localhost:${PORT}/api/admin/app-users`);
    console.log(`Public Menu: http://localhost:${PORT}/api/public/menu`);
    console.log(`Online Orders: http://localhost:${PORT}/api/public/orders`);
    console.log(`WebSocket URL: ws://localhost:${PORT}`);
    console.log(`=================================================`);
  },
  (err) => {
    console.log(`[Sultan Hub] Port ${PORT} listener:`, err.message);
    if (err && err.code === 'EADDRINUSE') {
      console.error(`[Sultan Hub] Port ${PORT} already in use — exiting duplicate process cleanly.`);
      process.exit(0);
    }
  }
);

listenDualStack(
  server5000,
  5000,
  () => {
    console.log(`Sultan POS Hub also active on Port 5000 (Firewall-Friendly LAN Range)`);
  },
  (err) => {
    console.log('[Sultan Hub] Port 5000 listener:', err.message);
  }
);

if (server80) {
  listenDualStack(
    server80,
    80,
    () => {
      console.log(`Sultan POS Hub also active on Port 80 (Standard WWW HTTP)`);
    },
    (err) => {
      console.log('[Sultan Hub] Port 80 listener:', err.message);
    }
  );
}

// ==============================================================
// LAN PEER-TO-PEER SERVER MESH (Ground <-> Top Floor Cashier PCs)
// Auto-discovers any secondary Sultan server on the LAN via UDP 5052
// + HTTP /health probes and keeps both servers 100% synchronized.
// ==============================================================
const PEER_UDP_PORT = 5052;
let isPullingFromPeer = false;

async function pullFromLanPeer(peerUrl) {
  if (!peerUrl || isPullingFromPeer) return;
  isPullingFromPeer = true;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 2000) : null;
    const res = await fetch(`${peerUrl}/api/sync`, {
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) return;
    const peerState = await res.json();
    if (peerState && typeof peerState === 'object') {
      const peerInfo = discoveredLanPeers.get(peerUrl);
      if (peerInfo) {
        peerInfo.lastSeen = Date.now();
        if (peerState.lastUpdated) peerInfo.lastUpdated = Number(peerState.lastUpdated);
      }
      applyStateUpdate(peerState, `PEER_${peerUrl}`, null, { skipPeerPush: true });
    }
  } catch (_) { } finally {
    isPullingFromPeer = false;
  }
}

const inFlightPeerPushes = new Set();
const lastPeerPushAt = new Map();
const peerProbeFailures = new Map(); // ip -> { count, retryAfter }

function pushStateToLanPeers() {
  if (!discoveredLanPeers || discoveredLanPeers.size === 0) return;
  const now = Date.now();
  let cachedBody = null;
  for (const [peerUrl, info] of discoveredLanPeers.entries()) {
    if (!info || now - (info.lastSeen || 0) > 90000) {
      discoveredLanPeers.delete(peerUrl);
      lastPeerPushAt.delete(peerUrl);
      continue;
    }
    // Never push multi-MB state to legacy peer instances lacking instanceId (they lack loop guards and cause ping-pong storms!)
    if (!info.hasInstanceId) continue;
    if (inFlightPeerPushes.has(peerUrl)) continue;
    const rushForPeer = getRushHourStatus(now);
    const minPeerGap = rushForPeer.isRush ? RUSH_PEER_MIN_INTERVAL_MS : 15000;
    if (now - (lastPeerPushAt.get(peerUrl) || 0) < minPeerGap) continue;
    if (!cachedBody) {
      const packetId = `${SERVER_INSTANCE_ID}_${now}_${Math.random().toString(36).substring(2, 6)}`;
      cachedBody = JSON.stringify({
        type: 'PEER_SYNC',
        senderId: SERVER_INSTANCE_ID,
        packetId,
        isPeerServer: true,
        timestamp: now,
        state: buildLeanBroadcastState(serverState, { includeInvoices: true, includeTickets: true, includeKitchenConsumption: false }),
      });
    }
    inFlightPeerPushes.add(peerUrl);
    lastPeerPushAt.set(peerUrl, now);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;
    fetch(`${peerUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: cachedBody,
      ...(controller ? { signal: controller.signal } : {}),
    })
      .catch(() => { })
      .finally(() => {
        if (timer) clearTimeout(timer);
        inFlightPeerPushes.delete(peerUrl);
      });
  }
}

function registerOrSyncPeer(peerUrl, healthData) {
  if (!peerUrl || !healthData || !healthData.ok) return;
  if (healthData.instanceId && healthData.instanceId === SERVER_INSTANCE_ID) return;
  const peerHasInstanceId = Boolean(healthData.instanceId && String(healthData.instanceId).trim());
  const isPrimaryMasterHost = getServerLanIp() === '192.168.1.10';
  const prev = discoveredLanPeers.get(peerUrl);
  const prevTs = prev ? Number(prev.lastUpdated || 0) : 0;
  const remoteTs = Number(healthData.lastUpdated || 0);
  const isNewPeer = !prev;
  discoveredLanPeers.set(peerUrl, {
    instanceId: healthData.instanceId || peerUrl,
    hasInstanceId: peerHasInstanceId,
    lastSeen: Date.now(),
    lastUpdated: remoteTs,
    fingerprint: healthData.fingerprint || '',
  });
  if (isNewPeer) {
    console.log(`[Sultan Hub Peer-Mesh] Detected peer Cashier server at ${peerUrl} (${healthData.instanceId || 'legacy-peer-ignored'})`);
  }
  // Never let a legacy peer (empty instanceId) or secondary PC overwrite or ping-pong Basement Master (192.168.1.10)
  if (!peerHasInstanceId) {
    return;
  }
  if (isPrimaryMasterHost) {
    if (isNewPeer || (remoteTs > 0 && Number(serverState.lastUpdated || 0) > remoteTs && healthData.fingerprint !== lastStateFingerprint)) {
      pushStateToLanPeers();
    }
    return;
  }
  if (
    remoteTs > Number(serverState.lastUpdated || 0) &&
    (isNewPeer || remoteTs > prevTs || (healthData.fingerprint && healthData.fingerprint !== lastStateFingerprint))
  ) {
    pullFromLanPeer(peerUrl);
  } else if (isNewPeer && Number(serverState.lastUpdated || 0) >= remoteTs) {
    pushStateToLanPeers();
  }
}

async function probePeerHealth(peerIp) {
  if (!peerIp || peerIp === '127.0.0.1' || peerIp === 'localhost' || peerIp === getServerLanIp()) return;
  const now = Date.now();
  const failInfo = peerProbeFailures.get(peerIp);
  if (failInfo && now < failInfo.retryAfter) return;
  const peerUrl = `http://${peerIp}:${PORT}`;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 900) : null;
    const res = await fetch(`${peerUrl}/health`, {
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    peerProbeFailures.delete(peerIp);
    if (data && String(data.server || '').toLowerCase().includes('sultan')) {
      registerOrSyncPeer(peerUrl, {
        ok: true,
        instanceId: data.instanceId,
        lastUpdated: data.lastUpdated,
        fingerprint: data.fingerprint,
      });
    }
  } catch (_) {
    const nextCount = (failInfo?.count || 0) + 1;
    // Back off unreachable client IPs (e.g. PCs not running a local server on port 5050) for 5 minutes to prevent SYN_SENT storms
    const backoffMs = nextCount >= 2 ? 5 * 60 * 1000 : 30 * 1000;
    peerProbeFailures.set(peerIp, { count: nextCount, retryAfter: now + backoffMs });
  }
}

function initLanPeerMesh() {
  let udpSock = null;
  try {
    udpSock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udpSock.on('error', () => { });
    udpSock.on('message', (buf, rinfo) => {
      try {
        const msg = JSON.parse(buf.toString('utf8'));
        if (!msg || msg.type !== 'SULTAN_HUB_BEACON') return;
        if (!msg.instanceId || msg.instanceId === SERVER_INSTANCE_ID) return;
        const peerIp = rinfo && rinfo.address ? rinfo.address : msg.ip;
        if (!peerIp || peerIp === '127.0.0.1') return;
        const peerPort = Number(msg.port || PORT);
        const peerUrl = `http://${peerIp}:${peerPort}`;
        knownRemoteLanIps.add(peerIp);
        registerOrSyncPeer(peerUrl, {
          ok: true,
          instanceId: msg.instanceId,
          lastUpdated: msg.lastUpdated,
          fingerprint: msg.fingerprint,
        });
      } catch (_) { }
    });
    udpSock.bind(PEER_UDP_PORT, () => {
      try {
        udpSock.setBroadcast(true);
      } catch (_) { }
    });
  } catch (_) {
    udpSock = null;
  }

  setInterval(() => {
    // 1. Send UDP discovery beacon on all local IPv4 subnets
    if (udpSock) {
      try {
        const beacon = Buffer.from(
          JSON.stringify({
            type: 'SULTAN_HUB_BEACON',
            instanceId: SERVER_INSTANCE_ID,
            ip: getServerLanIp(),
            port: Number(PORT),
            lastUpdated: Number(serverState.lastUpdated || 0),
            fingerprint: lastStateFingerprint,
          })
        );
        const targets = new Set(['255.255.255.255']);
        const ifaces = os.networkInterfaces();
        for (const name of Object.keys(ifaces)) {
          for (const info of ifaces[name] || []) {
            if (!info || info.internal || info.family !== 'IPv4' || !info.address) continue;
            const parts = info.address.split('.');
            if (parts.length === 4) {
              targets.add(`${parts[0]}.${parts[1]}.${parts[2]}.255`);
            }
          }
        }
        for (const bIp of targets) {
          try {
            udpSock.send(beacon, 0, beacon.length, PEER_UDP_PORT, bIp);
          } catch (_) { }
        }
      } catch (_) { }
    }

    // 2. Fallback HTTP /health probe for known LAN IPs (backed off 5m if unreachable)
    for (const remoteIp of Array.from(knownRemoteLanIps).slice(0, 12)) {
      probePeerHealth(remoteIp);
    }
  }, 15000);
}

initLanPeerMesh();
