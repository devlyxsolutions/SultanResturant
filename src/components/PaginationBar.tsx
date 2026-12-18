import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';

interface PaginationBarProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
  itemLabel?: string;
}

/**
 * Shared clean pagination bar for admin tables & lists.
 */
export function PaginationBar({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [15, 25, 50],
  itemLabel = 'records',
}: PaginationBarProps) {
  if (totalItems <= 0) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startIdx = (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(totalItems, safePage * pageSize);

  // Build compact page number window (up to 5 pages)
  const pages: number[] = [];
  const half = 2;
  let winStart = Math.max(1, safePage - half);
  const winEnd = Math.min(totalPages, winStart + 4);
  if (winEnd - winStart < 4) {
    winStart = Math.max(1, winEnd - 4);
  }
  for (let p = winStart; p <= winEnd; p++) pages.push(p);

  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderTopWidth: 1,
        borderTopColor: '#E2E8F0',
        backgroundColor: '#F8FAFC',
        borderBottomLeftRadius: 12,
        borderBottomRightRadius: 12,
      }}
    >
      <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
        Showing <Text style={{ fontWeight: '900', color: '#0F172A' }}>{startIdx}–{endIdx}</Text> of{' '}
        <Text style={{ fontWeight: '900', color: '#0F172A' }}>{totalItems}</Text> {itemLabel}
      </Text>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        {onPageSizeChange && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B', marginRight: 2 }}>Rows:</Text>
            {pageSizeOptions.map((sz) => {
              const active = sz === pageSize;
              return (
                <TouchableOpacity
                  key={sz}
                  onPress={() => onPageSizeChange(sz)}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: active ? '#52141C' : '#CBD5E1',
                    backgroundColor: active ? '#52141C' : '#FFFFFF',
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '800', color: active ? '#F3D179' : '#475569' }}>{sz}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <TouchableOpacity
            disabled={safePage <= 1}
            onPress={() => onPageChange(safePage - 1)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: '#CBD5E1',
              backgroundColor: safePage <= 1 ? '#F1F5F9' : '#FFFFFF',
              opacity: safePage <= 1 ? 0.5 : 1,
            }}
          >
            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>‹ Prev</Text>
          </TouchableOpacity>

          {pages.map((p) => {
            const active = p === safePage;
            return (
              <TouchableOpacity
                key={p}
                onPress={() => onPageChange(p)}
                style={{
                  minWidth: 28,
                  paddingHorizontal: 7,
                  paddingVertical: 5,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: active ? '#D4AF37' : '#CBD5E1',
                  backgroundColor: active ? '#52141C' : '#FFFFFF',
                  alignItems: 'center',
                }}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '900', color: active ? '#F3D179' : '#334155' }}>{p}</Text>
              </TouchableOpacity>
            );
          })}

          <TouchableOpacity
            disabled={safePage >= totalPages}
            onPress={() => onPageChange(safePage + 1)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: '#CBD5E1',
              backgroundColor: safePage >= totalPages ? '#F1F5F9' : '#FFFFFF',
              opacity: safePage >= totalPages ? 0.5 : 1,
            }}
          >
            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>Next ›</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}
