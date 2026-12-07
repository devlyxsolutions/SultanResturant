import React from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { calculateDenominationTotal, CashDenominations, INITIAL_DENOMINATIONS } from '../store/shiftStore';
import { formatDenominationBreakdownLines, PKR_DENOMINATION_META } from '../utils/shiftReportHelpers';

interface DenominationCounterGridProps {
  denominations: CashDenominations;
  onChange: (next: CashDenominations) => void;
  compact?: boolean;
}

/**
 * Reusable PKR currency note counter grid (5000, 1000, 500, 100, 50, 20, 10, Coins).
 * Displays note count stepper + numeric input + live per-note subtotal & grand total.
 */
export function DenominationCounterGrid({
  denominations,
  onChange,
  compact = false,
}: DenominationCounterGridProps) {
  const total = calculateDenominationTotal(denominations);
  const totalNotesCount = PKR_DENOMINATION_META.reduce(
    (sum, m) => sum + (m.key === 'coins' ? 0 : Math.max(0, Math.round(Number(denominations[m.key] || 0)))),
    0
  );

  const setKeyCount = (key: keyof CashDenominations, rawVal: string) => {
    const num = Math.max(0, parseInt(rawVal.replace(/[^\d]/g, ''), 10) || 0);
    onChange({
      ...denominations,
      [key]: num,
    });
  };

  return (
    <View
      style={{
        backgroundColor: '#F8FAFC',
        borderWidth: 1,
        borderColor: '#CBD5E1',
        borderRadius: 12,
        padding: compact ? 10 : 12,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="cash-outline" size={16} color="#52171B" />
          <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#0F172A' }}>
            Currency Notes Count • نوٹوں کی تفصیل
          </Text>
        </View>
        {total > 0 && (
          <TouchableOpacity
            onPress={() => onChange({ ...INITIAL_DENOMINATIONS })}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 6,
              backgroundColor: '#FEE2E2',
              borderWidth: 1,
              borderColor: '#FCA5A5',
            }}
          >
            <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#DC2626' }}>Clear Notes</Text>
          </TouchableOpacity>
        )}
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {PKR_DENOMINATION_META.map((item) => {
          const cnt = Math.max(0, Math.round(Number(denominations[item.key] || 0)));
          const lineTotal = cnt * item.value;
          const isCoins = item.key === 'coins';
          return (
            <View
              key={item.key}
              style={{
                flexGrow: 1,
                flexBasis: compact ? '46%' : '23%',
                minWidth: compact ? 140 : 148,
                backgroundColor: cnt > 0 ? '#FFFBEB' : '#FFFFFF',
                borderWidth: 1.5,
                borderColor: cnt > 0 ? '#F59E0B' : '#E2E8F0',
                borderRadius: 10,
                padding: 8,
                gap: 6,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                <View
                  style={{
                    backgroundColor: item.color,
                    paddingHorizontal: 7,
                    paddingVertical: 2.5,
                    borderRadius: 6,
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '900', color: '#FFFFFF' }}>
                    {isCoins ? 'Coins / Other' : `Rs. ${item.label}`}
                  </Text>
                </View>
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: '900',
                    color: lineTotal > 0 ? '#047857' : '#94A3B8',
                  }}
                >
                  = {lineTotal.toLocaleString()}
                </Text>
              </View>

              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                {!isCoins && (
                  <TouchableOpacity
                    onPress={() => setKeyCount(item.key, String(Math.max(0, cnt - 1)))}
                    activeOpacity={0.7}
                    style={{
                      width: 28,
                      height: 30,
                      borderRadius: 7,
                      backgroundColor: '#F1F5F9',
                      borderWidth: 1,
                      borderColor: '#CBD5E1',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name="remove" size={14} color="#334155" />
                  </TouchableOpacity>
                )}
                <TextInput
                  value={cnt > 0 ? String(cnt) : ''}
                  onChangeText={(txt) => setKeyCount(item.key, txt)}
                  keyboardType="numeric"
                  placeholder={isCoins ? 'Rs. 0' : '0 notes'}
                  placeholderTextColor="#94A3B8"
                  style={{
                    flex: 1,
                    height: 30,
                    backgroundColor: '#FFFFFF',
                    borderWidth: 1,
                    borderColor: cnt > 0 ? '#F59E0B' : '#CBD5E1',
                    borderRadius: 7,
                    textAlign: 'center',
                    fontSize: 13.5,
                    fontWeight: '900',
                    color: '#0F172A',
                    paddingHorizontal: 4,
                  }}
                />
                {!isCoins && (
                  <TouchableOpacity
                    onPress={() => setKeyCount(item.key, String(cnt + 1))}
                    activeOpacity={0.7}
                    style={{
                      width: 28,
                      height: 30,
                      borderRadius: 7,
                      backgroundColor: '#FEF3C7',
                      borderWidth: 1,
                      borderColor: '#FCD34D',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name="add" size={14} color="#92400E" />
                  </TouchableOpacity>
                )}
              </View>
            </View>
          );
        })}
      </View>

      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          backgroundColor: '#52171B',
          borderRadius: 9,
          paddingHorizontal: 12,
          paddingVertical: 8,
          flexWrap: 'wrap',
          gap: 6,
        }}
      >
        <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#FDE68A' }}>
          Total Notes: {totalNotesCount} {denominations.coins > 0 ? `+ Rs. ${denominations.coins} coins` : ''}
        </Text>
        <Text style={{ fontSize: 14, fontWeight: '900', color: '#F3D179' }}>
          Notes Total: Rs. {total.toLocaleString()}
        </Text>
      </View>
    </View>
  );
}

interface DenominationBreakdownPillsProps {
  denominations?: Partial<CashDenominations> | null;
  theme?: 'light' | 'dark';
  compact?: boolean;
  title?: string;
}

/**
 * Displays saved currency note counts cleanly for Master Admin & Cashier handover verification.
 */
export function DenominationBreakdownPills({
  denominations,
  theme = 'light',
  compact = false,
  title = 'Currency Notes Submitted',
}: DenominationBreakdownPillsProps) {
  const lines = formatDenominationBreakdownLines(denominations);
  if (lines.length === 0) return null;
  const sum = lines.reduce((s, l) => s + l.subtotal, 0);
  const isDark = theme === 'dark';

  return (
    <View
      style={{
        backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : '#FFFFFF',
        borderWidth: 1,
        borderColor: isDark ? 'rgba(243, 209, 121, 0.28)' : '#E2E8F0',
        borderRadius: compact ? 8 : 10,
        padding: compact ? 7 : 10,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
        <Text style={{ fontSize: compact ? 10 : 11, fontWeight: '900', color: isDark ? '#F3D179' : '#52171B' }}>
          💵 {title}
        </Text>
        <Text style={{ fontSize: compact ? 10 : 11, fontWeight: '900', color: isDark ? '#6EE7B7' : '#047857' }}>
          Sum: Rs. {sum.toLocaleString()}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
        {lines.map((dl) => (
          <View
            key={dl.key}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              backgroundColor: isDark ? 'rgba(15, 23, 42, 0.65)' : '#F8FAFC',
              borderWidth: 1,
              borderColor: isDark ? 'rgba(255,255,255,0.18)' : '#CBD5E1',
              borderRadius: 7,
              paddingHorizontal: compact ? 6 : 8,
              paddingVertical: compact ? 2.5 : 3.5,
            }}
          >
            <View style={{ backgroundColor: dl.color, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 }}>
              <Text style={{ fontSize: compact ? 9 : 10, fontWeight: '900', color: '#FFFFFF' }}>
                {dl.key === 'coins' ? 'Coins' : `₨.${dl.shortLabel}`}
              </Text>
            </View>
            <Text style={{ fontSize: compact ? 10 : 11, fontWeight: '900', color: isDark ? '#FFFFFF' : '#0F172A' }}>
              {dl.key === 'coins' ? `Rs.${dl.count.toLocaleString()}` : `× ${dl.count}`}
            </Text>
            {dl.key !== 'coins' && !compact && (
              <Text style={{ fontSize: 10, fontWeight: '700', color: isDark ? '#CBD5E1' : '#64748B' }}>
                = {dl.subtotal.toLocaleString()}
              </Text>
            )}
          </View>
        ))}
      </View>
    </View>
  );
}
