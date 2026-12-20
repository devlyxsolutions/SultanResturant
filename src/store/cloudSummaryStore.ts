import { create } from 'zustand';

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
  setSummary: (summary: CloudArchiveSummary | null | undefined) => void;
}

export const useCloudSummaryStore = create<CloudSummaryState>((set) => ({
  summary: null,
  setSummary: (summary) => {
    if (!summary || typeof summary !== 'object') return;
    set({ summary });
  },
}));
