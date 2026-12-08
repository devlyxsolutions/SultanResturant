import { StaffMember } from '../store/restaurantStore';
import { SystemSettings } from '../store/settingsStore';
import { getMasterAdminSecrets } from './cancellationGuard';

export interface OwnerLiveAuthDescriptor {
  enabled: boolean;
  configured: boolean;
  loginId: string;
  displayName: string;
  updatedAt: number;
  credentialHash: string;
}

export interface OwnerAccountValidationResult {
  ok: boolean;
  error?: string;
  normalizedLoginId?: string;
  normalizedPassword?: string;
  normalizedDisplayName?: string;
}

export interface OwnerCredentialVerifyResult {
  ok: boolean;
  notConfigured?: boolean;
  disabled?: boolean;
  error?: string;
  loginId?: string;
  displayName?: string;
  updatedAt?: number;
}

/**
 * Pure-JS synchronous SHA-256 hex digest (FIPS 180-4 compatible with Node `crypto.createHash('sha256')`).
 * Works identically across Web, React Native Hermes Android APK, and Node.js test scripts.
 */
export function sha256HexSync(input: string): string {
  // Encode UTF-8 string into bytes without relying on TextEncoder availability
  const utf8 = unescape(encodeURIComponent(String(input || '')));
  const words: number[] = [];
  for (let i = 0; i < utf8.length; i++) {
    words[i >> 2] |= (utf8.charCodeAt(i) & 0xff) << (24 - (i % 4) * 8);
  }
  const bitLen = utf8.length * 8;
  words[bitLen >> 5] |= 0x80 << (24 - (bitLen % 32));
  words[(((bitLen + 64) >> 9) << 4) + 15] = bitLen;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  const w = new Array<number>(64);

  for (let i = 0; i < words.length; i += 16) {
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let t = 0; t < 64; t++) {
      if (t < 16) {
        w[t] = words[i + t] | 0;
      } else {
        const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
        const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      const ch = (e & f) ^ (~e & g);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const t1 = (h + S1 + ch + K[t] + w[t]) | 0;
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }

  return H.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

export function normalizeOwnerLoginId(raw?: string): string {
  return String(raw || '').trim();
}

export function computeOwnerCredentialHash(loginId: string, password: string, updatedAt = 0): string {
  const cleanId = normalizeOwnerLoginId(loginId).toLowerCase();
  const cleanPwd = String(password || '').trim();
  if (!cleanId || !cleanPwd) return '';
  return sha256HexSync(`SULTAN_OWNER_V1|${cleanId}|${cleanPwd}|${Number(updatedAt || 0)}`);
}

export function buildOwnerLiveAuthDescriptor(settings?: Partial<SystemSettings> | null): OwnerLiveAuthDescriptor {
  const cleanId = normalizeOwnerLoginId(settings?.ownerAppLoginId || 'owner') || 'owner';
  const cleanPwd = String(settings?.ownerAppPassword || '').trim();
  const updatedAt = Number(settings?.ownerAppPasswordUpdatedAt || 0);
  const configured = cleanId.length >= 3 && cleanPwd.length >= 4;
  return {
    enabled: settings?.ownerAppEnabled !== false,
    configured,
    loginId: cleanId,
    displayName: String(settings?.ownerAppDisplayName || 'Sultan Owner').trim() || 'Sultan Owner',
    updatedAt,
    credentialHash: configured ? computeOwnerCredentialHash(cleanId, cleanPwd, updatedAt) : '',
  };
}

export function hasConfiguredOwnerAccount(settings?: Partial<SystemSettings> | null): boolean {
  const cleanId = normalizeOwnerLoginId(settings?.ownerAppLoginId || 'owner');
  const cleanPwd = String(settings?.ownerAppPassword || '').trim();
  return cleanId.length >= 3 && cleanPwd.length >= 4;
}

/**
 * Validates Owner Mobile App ID & Password configured by Master Admin.
 * Strictly isolates Owner Mobile App credentials from Master Admin ID (`master`/`admin`) and Master PIN.
 */
export function validateNewOwnerAccountCredentials(params: {
  loginId: string;
  password: string;
  confirmPassword: string;
  displayName?: string;
  existingPassword?: string;
  staff?: StaffMember[];
}): OwnerAccountValidationResult {
  const cleanId = normalizeOwnerLoginId(params.loginId);
  const enteredPwd = String(params.password || '').trim();
  const confirmPwd = String(params.confirmPassword || '').trim();
  const existingPwd = String(params.existingPassword || '').trim();
  const cleanDisplayName = String(params.displayName || '').trim() || 'Sultan Owner';

  if (!cleanId) {
    return { ok: false, error: 'Owner App Login ID darj karein (e.g. owner).' };
  }
  if (cleanId.length < 3) {
    return { ok: false, error: 'Owner App Login ID kam az kam 3 characters ki honi chahiye.' };
  }
  if (cleanId.length > 32) {
    return { ok: false, error: 'Owner App Login ID 32 characters se zyada nahi ho sakti.' };
  }
  if (/\s/.test(cleanId)) {
    return { ok: false, error: 'Owner App Login ID mein space allowed nahi hai.' };
  }

  const { pins, usernames } = getMasterAdminSecrets(params.staff || []);
  const normIdLower = cleanId.toLowerCase();
  if (
    normIdLower === 'st-master' ||
    usernames.some((u) => u === normIdLower) ||
    (params.staff || []).some(
      (s) => s && s.hasSystemAccess !== false && String(s.username || '').trim().toLowerCase() === normIdLower
    )
  ) {
    return {
      ok: false,
      error: `Login ID "${cleanId}" pehle se Master / POS Staff ke paas hai. Owner App ke liye bilkul alag ID rakhein (e.g. owner, owner1, malik).`,
    };
  }

  const finalPassword = enteredPwd || existingPwd;
  if (!finalPassword) {
    return { ok: false, error: 'Owner App Password darj karein (kam az kam 4 characters).' };
  }

  if (enteredPwd) {
    if (enteredPwd.length < 4) {
      return { ok: false, error: 'Owner App Password kam az kam 4 characters ka hona chahiye.' };
    }
    if (enteredPwd.length > 32) {
      return { ok: false, error: 'Owner App Password 32 characters se zyada nahi ho sakta.' };
    }
    if (enteredPwd !== confirmPwd) {
      return { ok: false, error: 'Owner Password aur Confirm Password match nahi karte.' };
    }
    if (pins.some((p) => p === enteredPwd || p.toLowerCase() === enteredPwd.toLowerCase())) {
      return {
        ok: false,
        error: "Owner App Password Master Admin ki PIN jaisa nahi ho sakta — bilkul alag password rakhein.",
      };
    }
    if (usernames.some((u) => u === enteredPwd.toLowerCase())) {
      return {
        ok: false,
        error: "Owner App Password Master Admin ID jaisa nahi ho sakta.",
      };
    }
  }

  return {
    ok: true,
    normalizedLoginId: cleanId,
    normalizedPassword: finalPassword,
    normalizedDisplayName: cleanDisplayName,
  };
}

/**
 * Verifies login on the Owner Mobile App against cloud/LAN `ownerAuth` (or local settings fallback).
 * Strictly rejects Master/Admin credentials so Master POS and Owner App accounts stay isolated.
 */
export function verifyOwnerAppCredentials(params: {
  enteredId: string;
  enteredPassword: string;
  remoteAuth?: OwnerLiveAuthDescriptor | null;
  settings?: Partial<SystemSettings> | null;
}): OwnerCredentialVerifyResult {
  const enteredId = normalizeOwnerLoginId(params.enteredId);
  const enteredPwd = String(params.enteredPassword || '').trim();

  if (!enteredId) {
    return { ok: false, error: 'Please enter your Owner Login ID.' };
  }
  if (!enteredPwd) {
    return { ok: false, error: 'Please enter your Owner App Password.' };
  }

  const auth =
    params.remoteAuth && (params.remoteAuth.configured || params.remoteAuth.enabled === false)
      ? params.remoteAuth
      : buildOwnerLiveAuthDescriptor(params.settings);

  if (!auth.configured) {
    return {
      ok: false,
      notConfigured: true,
      error: 'Owner App ID aur Password abhi set nahi hui. Master Account -> Settings -> Billing & Security mein Owner ID & Password set karein.',
    };
  }

  if (auth.enabled === false) {
    return {
      ok: false,
      disabled: true,
      error: 'Owner Mobile App access filhal Master Account se disable / pause kiya gaya hai.',
    };
  }

  const normEnteredId = enteredId.toLowerCase();
  if (normEnteredId === 'master' || normEnteredId === 'admin' || normEnteredId === 'st-master') {
    return {
      ok: false,
      error: 'Yeh Master Admin ID hai. Owner App ke liye Master Settings mein set ki gayi alag Owner ID aur Password istemal karein.',
    };
  }

  if (normEnteredId !== auth.loginId.toLowerCase()) {
    return {
      ok: false,
      error: `Owner ID "${enteredId}" ghalat hai. Master Settings wali exact Owner ID darj karein.`,
    };
  }

  const candidateHash = computeOwnerCredentialHash(auth.loginId, enteredPwd, auth.updatedAt);
  const localMatch =
    Boolean(params.settings?.ownerAppPassword) &&
    String(params.settings?.ownerAppPassword || '').trim() === enteredPwd &&
    normalizeOwnerLoginId(params.settings?.ownerAppLoginId || 'owner').toLowerCase() === auth.loginId.toLowerCase();

  if (candidateHash !== auth.credentialHash && !localMatch) {
    return {
      ok: false,
      error: `Ghalat Password (${auth.loginId}). Dobara check karein ya Master Settings se reset karein.`,
    };
  }

  return {
    ok: true,
    loginId: auth.loginId,
    displayName: auth.displayName || 'Sultan Owner',
    updatedAt: auth.updatedAt,
  };
}
