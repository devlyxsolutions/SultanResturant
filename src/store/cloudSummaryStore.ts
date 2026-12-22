import { create } from 'zustand';
import type { Invoice } from './restaurantStore';

export interface CloudArchiveSummary {
  totalInvoices: number;
  settledCount: number;
  voidedCount: number;
  totalRevenue: number;
  totalTax: number;
  cashTotal: number;
  digitalTotal: number;
  referenceTotal: number;
  playlandSales: number;
  playlandCount: number;
  staffKhataBillsCount: number;
  staffKhataBillsAmount: number;
  computedAt: number;
}

interface CloudSummaryState {
  summary: CloudArchiveSummary | null;
  archivedInvoices: Invoice[];
  archiveLoaded: boolean;
  archiveLoading: boolean;
  loadedShiftIds: string[];
  setSummary: (summary: CloudArchiveSummary | null | undefined) => void;
  setArchiveLoading: (loading: boolean) => void;
  setArchivedInvoices: (invoices: Invoice[]) => void;
  mergeShiftArchiveInvoices: (shiftId: string, invoices: Invoice[]) => void;
}

export const useCloudSummaryStore = create<CloudSummaryState>((set) => ({
  summary: null,
  archivedInvoices: [],
  archiveLoaded: false,
  archiveLoading: false,
  loadedShiftIds: [],
  setSummary: (summary) => {
    if (!summary || typeof summary !== 'object') return;
    set({ summary });
  },
  setArchiveLoading: (archiveLoading) => set({ archiveLoading }),
  setArchivedInvoices: (invoices) => {
    if (!Array.isArray(invoices)) return;
    set({ archivedInvoices: invoices, archiveLoaded: true, archiveLoading: false });
  },
  mergeShiftArchiveInvoices: (shiftId, invoices) => {
    set((state) => {
      const byId = new Map<string, Invoice>();
      for (const inv of state.archivedInvoices) {
        if (inv && inv.id) byId.set(inv.id, inv);
      }
      for (const inv of Array.isArray(invoices) ? invoices : []) {
        if (inv && inv.id && !byId.has(inv.id)) {
          byId.set(inv.id, inv);
        }
      }
      const merged = Array.from(byId.values()).sort(
        (a, b) =>
          Number(b?.timeSettled || b?.timePlaced || 0) - Number(a?.timeSettled || a?.timePlaced || 0)
      );
      const nextLoadedShifts = state.loadedShiftIds.includes(shiftId)
        ? state.loadedShiftIds
        : [...state.loadedShiftIds, shiftId];
      return {
        archivedInvoices: merged,
        loadedShiftIds: nextLoadedShifts,
        archiveLoading: false,
      };
    });
  },
}));
