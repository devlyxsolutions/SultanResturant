const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

function loadTsModule(relPath) {
  const fullPath = path.join(__dirname, '..', relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', '__dirname', '__filename', transpiled);
  fn(
    (id) => {
      if (id === './cancellationGuard') return loadTsModule('src/utils/cancellationGuard.ts');
      if (id.startsWith('.')) return loadTsModule(path.normalize(path.join(path.dirname(relPath), id + '.ts')));
      return require(id);
    },
    mod,
    mod.exports,
    path.dirname(fullPath),
    fullPath
  );
  return mod.exports;
}

const guard = loadTsModule('src/utils/ownerAccountGuard.ts');

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    console.log(`  PASS: ${msg}`);
    passed++;
  } else {
    console.error(`  FAIL: ${msg}`);
    failed++;
  }
}

console.log('1. Verifying pure-JS SHA-256 parity with Node crypto...');
const sampleInputs = ['abc', 'SULTAN_OWNER_V1|owner|sultan786|1796723000000', 'malik@123!#اردو'];
for (const s of sampleInputs) {
  const jsHash = guard.sha256HexSync(s);
  const nodeHash = crypto.createHash('sha256').update(s).digest('hex');
  assert(jsHash === nodeHash, `sha256HexSync matches Node crypto for "${s.slice(0, 24)}..."`);
}

const sampleStaff = [
  { id: 'st-master', name: 'Master Admin', username: 'master', role: 'Admin', pin: '1234', hasSystemAccess: true, status: 'Active' },
  { id: 'st-emp-f25', name: 'Tanveer', username: 'tanveerroof', role: 'Cashier', pin: '7860', hasSystemAccess: true, status: 'Active' },
];

console.log('2. Verifying Master vs Owner credential isolation rules...');
const masterIdAttempt = guard.validateNewOwnerAccountCredentials({
  loginId: 'master',
  password: 'owner999',
  confirmPassword: 'owner999',
  staff: sampleStaff,
});
assert(!masterIdAttempt.ok, 'Blocks "master" from being used as Owner App Login ID');

const staffIdAttempt = guard.validateNewOwnerAccountCredentials({
  loginId: 'tanveerroof',
  password: 'owner999',
  confirmPassword: 'owner999',
  staff: sampleStaff,
});
assert(!staffIdAttempt.ok, 'Blocks POS cashier username "tanveerroof" from Owner App Login ID');

const samePinAttempt = guard.validateNewOwnerAccountCredentials({
  loginId: 'owner',
  password: '1234',
  confirmPassword: '1234',
  staff: sampleStaff,
});
assert(!samePinAttempt.ok, 'Blocks Master Admin login PIN ("1234") as Owner App Password');

const validCreation = guard.validateNewOwnerAccountCredentials({
  loginId: 'owner',
  password: 'owner786',
  confirmPassword: 'owner786',
  displayName: 'Malik Owner',
  staff: sampleStaff,
});
assert(validCreation.ok && validCreation.normalizedLoginId === 'owner' && validCreation.normalizedPassword === 'owner786', 'Accepts separate Owner Login ID + Password');

console.log('3. Verifying Owner Mobile App login verification via hashed descriptor...');
const tsNow = 1796723000000;
const descriptor = guard.buildOwnerLiveAuthDescriptor({
  ownerAppEnabled: true,
  ownerAppLoginId: 'owner',
  ownerAppPassword: 'owner786',
  ownerAppDisplayName: 'Malik Owner',
  ownerAppPasswordUpdatedAt: tsNow,
});
assert(descriptor.configured === true && descriptor.credentialHash.length === 64, 'Owner live descriptor produces 64-char SHA-256 hash without exposing plaintext password');

const notConfiguredRes = guard.verifyOwnerAppCredentials({ enteredId: 'owner', enteredPassword: 'owner786', remoteAuth: null, settings: {} });
assert(!notConfiguredRes.ok && notConfiguredRes.notConfigured === true, 'Blocks login clearly before Master sets Owner Password');

const masterRejectOnOwnerApp = guard.verifyOwnerAppCredentials({ enteredId: 'master', enteredPassword: '1234', remoteAuth: descriptor });
assert(!masterRejectOnOwnerApp.ok && masterRejectOnOwnerApp.error.includes('Master Admin ID'), 'Explicitly blocks Master ID on Owner App');

const wrongPassRes = guard.verifyOwnerAppCredentials({ enteredId: 'owner', enteredPassword: 'wrong', remoteAuth: descriptor });
assert(!wrongPassRes.ok, 'Rejects wrong password');

const okRes = guard.verifyOwnerAppCredentials({ enteredId: 'OWNER', enteredPassword: 'owner786', remoteAuth: descriptor });
assert(okRes.ok === true && okRes.displayName === 'Malik Owner' && okRes.updatedAt === tsNow, 'Accepts case-insensitive Owner Login ID + exact Owner Password over cloud hash');

const pausedRes = guard.verifyOwnerAppCredentials({
  enteredId: 'owner',
  enteredPassword: 'owner786',
  remoteAuth: { ...descriptor, enabled: false },
});
assert(!pausedRes.ok && pausedRes.disabled === true, 'Rejects Owner login when paused by Master Admin');

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
