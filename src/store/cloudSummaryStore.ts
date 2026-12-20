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
  setSummary: (summary: CloudArchiveSummary | null | undefined) => void;
  setArchivedInvoices: (invoices: Invoice[]) => void;
}

export const useCloudSummaryStore = create<CloudSummaryState>((set) => ({
  summary: null,
  archivedInvoices: [],
  archiveLoaded: false,
  setSummary: (summary) => {
    if (!summary || typeof summary !== 'object') return;
    set({ summary });
  },
  setArchivedInvoices: (invoices) => {
    if (!Array.isArray(invoices)) return;
    set({ archivedInvoices: invoices, archiveLoaded: true });
  },
}));
