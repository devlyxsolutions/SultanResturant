import { SystemSettings } from '../store/settingsStore';
import { StaffMember } from '../store/restaurantStore';

export interface CancellationVerifyResult {
  ok: boolean;
  error?: string;
}

export interface CancellationPasswordValidationResult {
  ok: boolean;
  error?: string;
  normalizedPassword?: string;
}

/**
 * Collects all Master Admin / Admin login secrets (PINs & usernames) so the
 * Cancellation Password is strictly enforced to be DIFFERENT from Master's login credentials.
 */
export function getMasterAdminSecrets(staff: StaffMember[] = []): { pins: string[]; usernames: string[] } {
  const pins = new Set<string>();
  const usernames = new Set<string>(['master', 'admin']);

  for (const s of Array.isArray(staff) ? staff : []) {
    if (!s) continue;
    const id = String(s.id || '').trim().toLowerCase();
    const uname = String(s.username || '').trim().toLowerCase();
    const role = String(s.role || '').trim().toLowerCase();
    const customRoleId = String(s.customRoleId || '').trim().toLowerCase();
    const isMasterOrAdmin =
      id === 'st-master' ||
      uname === 'master' ||
      role === 'admin' ||
      customRoleId === 'role-admin';
    if (!isMasterOrAdmin) continue;

    if (s.pin && String(s.pin).trim()) {
      pins.add(String(s.pin).trim());
    }
    if (uname) {
      usernames.add(uname);
    }
  }

  return {
    pins: Array.from(pins),
    usernames: Array.from(usernames),
  };
}

/**
 * Validates a new Cancellation Password set by Master Admin in Master Settings.
 * Enforces min length (4..32), confirmation match, and MUST differ from Master Admin login PIN/ID.
 */
export function validateNewCancellationPassword(
  rawPassword: string,
  confirmPassword: string,
  staff: StaffMember[] = []
): CancellationPasswordValidationResult {
  const pwd = String(rawPassword || '').trim();
  const confirm = String(confirmPassword || '').trim();

  if (!pwd) {
    return { ok: false, error: 'Please enter a Cancellation Password.' };
  }
  if (pwd.length < 4) {
    return { ok: false, error: 'Cancellation Password must be at least 4 characters long.' };
  }
  if (pwd.length > 32) {
    return { ok: false, error: 'Cancellation Password cannot exceed 32 characters.' };
  }
  if (pwd !== confirm) {
    return { ok: false, error: 'New Password and Confirm Password do not match.' };
  }

  const { pins, usernames } = getMasterAdminSecrets(staff);
  if (pins.some((p) => p === pwd || p.toLowerCase() === pwd.toLowerCase())) {
    return {
      ok: false,
      error: "Cancellation Password MUST be different from Master Admin's login PIN.",
    };
  }
  if (usernames.some((u) => u === pwd.toLowerCase())) {
    return {
      ok: false,
      error: "Cancellation Password MUST be different from Master Admin's login ID / username.",
    };
  }

  return { ok: true, normalizedPassword: pwd };
}

/**
 * Returns true when Master Admin's dedicated Cancellation Password protection is active.
 */
export function isCancellationPasswordRequired(settings?: Partial<SystemSettings> | null): boolean {
  if (!settings) return false;
  return Boolean(settings.cancellationPasswordEnabled);
}

/**
 * Returns true when a valid non-empty Cancellation Password has been configured by Master Admin.
 */
export function hasConfiguredCancellationPassword(settings?: Partial<SystemSettings> | null): boolean {
  return String(settings?.cancellationPassword || '').trim().length >= 4;
}

/**
 * Verifies an entered password against the Master-configured Cancellation Password.
 * NEVER accepts Master Admin's login PIN as a substitute.
 */
export function verifyCancellationPassword(
  enteredPassword: string,
  settings?: Partial<SystemSettings> | null,
  staff: StaffMember[] = []
): CancellationVerifyResult {
  if (!isCancellationPasswordRequired(settings)) {
    return { ok: true };
  }

  const configured = String(settings?.cancellationPassword || '').trim();
  if (!configured) {
    return {
      ok: false,
      error: 'Cancellation Password is not set yet. Ask Master Admin to configure it in Settings -> Billing & Tax.',
    };
  }

  const entered = String(enteredPassword || '').trim();
  if (!entered) {
    return { ok: false, error: 'Please enter the Cancellation Password to continue.' };
  }

  if (entered === configured) {
    return { ok: true };
  }

  const { pins } = getMasterAdminSecrets(staff);
  if (pins.some((p) => p === entered)) {
    return {
      ok: false,
      error: "Master Admin's login PIN cannot be used here. Enter the separate Cancellation Password.",
    };
  }

  return { ok: false, error: 'Incorrect Cancellation Password. Please try again.' };
}
