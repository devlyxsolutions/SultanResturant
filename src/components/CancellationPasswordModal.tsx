import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  Modal,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Platform,
  KeyboardAvoidingView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSettingsStore } from '../store/settingsStore';
import { useRestaurantStore } from '../store/restaurantStore';
import { recordSystemLog } from '../services/auditLogService';
import {
  isCancellationPasswordRequired,
  verifyCancellationPassword,
} from '../utils/cancellationGuard';

export interface CancellationPromptConfig {
  title: string;
  actionSummary?: string;
  confirmLabel?: string;
}

export interface CancellationPasswordModalProps {
  visible: boolean;
  title: string;
  actionSummary?: string;
  confirmLabel?: string;
  onCancel: () => void;
  onVerified: () => void;
}

/**
 * Lightweight, bug-free hook for gating any item/order/invoice cancellation behind
 * Master Admin's dedicated Cancellation Password.
 * Uses a ref for the pending callback so rapid state updates never drop or stale-bind the action.
 */
export function useCancellationGate() {
  const [promptConfig, setPromptConfig] = useState<CancellationPromptConfig | null>(null);
  const pendingActionRef = useRef<(() => void) | null>(null);

  const requestAuthorization = useCallback(
    (config: CancellationPromptConfig, onAuthorized: () => void) => {
      const currentSettings = useSettingsStore.getState().settings;
      if (!isCancellationPasswordRequired(currentSettings)) {
        onAuthorized();
        return;
      }
      pendingActionRef.current = onAuthorized;
      setPromptConfig(config);
    },
    []
  );

  const closePrompt = useCallback(() => {
    pendingActionRef.current = null;
    setPromptConfig(null);
  }, []);

  const handleVerified = useCallback(() => {
    const fn = pendingActionRef.current;
    pendingActionRef.current = null;
    setPromptConfig(null);
    if (fn) {
      fn();
    }
  }, []);

  return {
    promptConfig,
    isPromptOpen: Boolean(promptConfig),
    requestAuthorization,
    closePrompt,
    handleVerified,
  };
}

export const CancellationPasswordModal: React.FC<CancellationPasswordModalProps> = ({
  visible,
  title,
  actionSummary,
  confirmLabel = 'Verify & Cancel',
  onCancel,
  onVerified,
}) => {
  const settings = useSettingsStore((s) => s.settings);
  const staff = useRestaurantStore((s) => s.staff);

  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorText, setErrorText] = useState('');
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    if (visible) {
      setPasswordInput('');
      setShowPassword(false);
      setErrorText('');
      const t = setTimeout(() => {
        try {
          inputRef.current?.focus();
        } catch {}
      }, 120);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [visible]);

  const handleSubmit = () => {
    const res = verifyCancellationPassword(passwordInput, settings, staff);
    if (!res.ok) {
      setErrorText(res.error || 'Incorrect Cancellation Password.');
      try {
        recordSystemLog({
          module: 'ROLES_SECURITY',
          action: 'Cancellation Password Rejected',
          actionType: 'SECURITY',
          severity: 'warning',
          summary: `Failed cancellation authorization for "${title}"${actionSummary ? ` — ${actionSummary}` : ''}`,
        });
      } catch {}
      return;
    }

    try {
      recordSystemLog({
        module: 'ROLES_SECURITY',
        action: 'Cancellation Authorized',
        actionType: 'SECURITY',
        severity: 'info',
        summary: `Verified Cancellation Password for "${title}"${actionSummary ? ` — ${actionSummary}` : ''}`,
      });
    } catch {}

    setPasswordInput('');
    setErrorText('');
    onVerified();
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onCancel}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.backdrop}
      >
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.iconCircle}>
              <Ionicons name="lock-closed" size={20} color="#DC2626" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.subtitle}>
                Master Cancellation Password required
              </Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onCancel}>
              <Ionicons name="close" size={20} color="#64748B" />
            </TouchableOpacity>
          </View>

          {Boolean(actionSummary) && (
            <View style={styles.summaryBox}>
              <Ionicons name="alert-circle-outline" size={16} color="#991B1B" />
              <Text style={styles.summaryText}>{actionSummary}</Text>
            </View>
          )}

          <View style={styles.fieldWrap}>
            <Text style={styles.label}>Cancellation Password *</Text>
            <View style={[styles.inputRow, Boolean(errorText) && styles.inputRowError]}>
              <Ionicons name="key-outline" size={17} color="#64748B" style={{ marginRight: 8 }} />
              <TextInput
                ref={inputRef}
                style={styles.input}
                placeholder="Enter Cancellation Password"
                placeholderTextColor="#94A3B8"
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                value={passwordInput}
                onChangeText={(t) => {
                  setPasswordInput(t);
                  if (errorText) setErrorText('');
                }}
                onSubmitEditing={handleSubmit}
                returnKeyType="done"
              />
              <TouchableOpacity
                onPress={() => setShowPassword((prev) => !prev)}
                style={styles.eyeBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons
                  name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                  size={18}
                  color="#64748B"
                />
              </TouchableOpacity>
            </View>

            {Boolean(errorText) ? (
              <Text style={styles.errorText}>{errorText}</Text>
            ) : (
              <Text style={styles.hintText}>
                Managed separately by Master Admin in Settings (different from Master login PIN).
              </Text>
            )}
          </View>

          <View style={styles.actionRow}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onCancel}>
              <Text style={styles.cancelBtnText}>Keep / Back</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.confirmBtn} onPress={handleSubmit}>
              <Ionicons name="shield-checkmark-outline" size={16} color="#FFFFFF" />
              <Text style={styles.confirmBtnText}>{confirmLabel}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.62)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 14,
  },
  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#FEE2E2',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    color: '#1E293B',
  },
  subtitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#991B1B',
    marginTop: 2,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
    justifyContent: 'center',
    alignItems: 'center',
  },
  summaryBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    padding: 11,
    marginBottom: 14,
  },
  summaryText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '700',
    color: '#7F1D1D',
    lineHeight: 18,
  },
  fieldWrap: {
    marginBottom: 16,
  },
  label: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#4A121A',
    marginBottom: 6,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    paddingHorizontal: 12,
    height: 46,
  },
  inputRowError: {
    borderColor: '#DC2626',
    backgroundColor: '#FEF2F2',
  },
  input: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '700',
    color: '#0F172A',
    paddingVertical: 8,
  },
  eyeBtn: {
    paddingLeft: 8,
  },
  errorText: {
    marginTop: 6,
    fontSize: 12,
    fontWeight: '700',
    color: '#DC2626',
  },
  hintText: {
    marginTop: 6,
    fontSize: 11.5,
    color: '#64748B',
    lineHeight: 16,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'flex-end',
  },
  cancelBtn: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
    justifyContent: 'center',
    alignItems: 'center',
  },
  cancelBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#475569',
  },
  confirmBtn: {
    flex: 1.3,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#B91C1C',
    flexDirection: 'row',
    gap: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },
  confirmBtnText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
});

export default CancellationPasswordModal;
