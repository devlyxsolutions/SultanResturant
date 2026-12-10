import type { Invoice, SalaryPayment, StaffLedgerEntry, StaffMember } from '../store/restaurantStore';

export interface StaffKhataRow extends StaffLedgerEntry {
  deltaAdvance: number;
  runningAdvanceBalance: number;
}

export interface EmployeeKhataSummary {
  staffId: string;
  staffName: string;
  outstandingAdvanceBalance: number;
  totalAdvancesAllTime: number;
  totalPurchasesAllTime: number;
  totalRecoveredAllTime: number;
  monthAdvancesTotal: number;
  monthPurchasesTotal: number;
  monthRecoveredTotal: number;
  monthBonusTotal: number;
  monthFinesTotal: number;
  monthSalariesPaidTotal: number;
  entriesChronological: StaffKhataRow[];
  entriesNewestFirst: StaffKhataRow[];
}

export function getStaffLedgerTimestamp(e: Pick<StaffLedgerEntry, 'entryDate' | 'entryTime' | 'createdAt'>): number {
  const created = Number(e.createdAt || 0);
  if (e.entryDate) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(e.entryDate).trim());
    if (dm) {
      let hh = 12;
      let mm = 0;
      const tm = /^(\d{1,2}):(\d{2})$/.exec(String(e.entryTime || '').trim());
      if (tm) {
        hh = Math.min(23, Math.max(0, Number(tm[1])));
        mm = Math.min(59, Math.max(0, Number(tm[2])));
      } else if (created > 0) {
        const d = new Date(created);
        hh = d.getHours();
        mm = d.getMinutes();
      }
      const parsed = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), hh, mm, 0, 0).getTime();
      if (Number.isFinite(parsed)) {
        // Use createdAt tie-breaker sub-minute ordering when same date
        return parsed + (created % 60000);
      }
    }
  }
  return created;
}

export function computeEmployeeKhata(
  staffId: string,
  entries: StaffLedgerEntry[] = [],
  monthFilter?: string,
  staffNameFallback = '',
  extraInvoices: Invoice[] = []
): EmployeeKhataSummary {
  const normFallback = String(staffNameFallback || '').trim().toLowerCase();
  const baseEntries = (entries || []).filter((e) => e && e.staffId === staffId);

  const linkedIds = new Set<string>();
  const linkedVouchers = new Set<string>();
  for (const e of baseEntries) {
    if (e.linkedInvoiceId) linkedIds.add(String(e.linkedInvoiceId));
    if (e.voucherNumber) linkedVouchers.add(String(e.voucherNumber));
  }

  const extraInvoiceEntries: StaffLedgerEntry[] = [];
  for (const inv of extraInvoices || []) {
    if (!inv || !inv.id || inv.status === 'voided' || inv.status === 'refunded') continue;
    const isKhataInv = Boolean(
      inv.staffAccountId ||
        inv.staffAccountName ||
        (Array.isArray(inv.payments) && inv.payments.some((p) => p?.type === 'staff_khata'))
    );
    if (!isKhataInv) continue;
    const matchesStaff =
      (inv.staffAccountId && inv.staffAccountId === staffId) ||
      (!inv.staffAccountId && normFallback && String(inv.staffAccountName || '').trim().toLowerCase() === normFallback);
    if (!matchesStaff) continue;
    const refId = String(inv.dailyInvoiceNumber || inv.id);
    if (linkedIds.has(String(inv.id)) || linkedIds.has(refId) || linkedVouchers.has(refId)) continue;

    const khataPayAmt = Array.isArray(inv.payments)
      ? inv.payments
          .filter((p) => p?.type === 'staff_khata')
          .reduce((sum, p) => sum + Number(p?.amount || 0), 0)
      : 0;
    const amt = Math.round(khataPayAmt > 0 ? khataPayAmt : Number(inv.total || 0));
    if (amt <= 0) continue;

    const ts = Number(inv.timeSettled || inv.timePlaced || Date.now());
    const pktIso = new Date(ts + 5 * 60 * 60 * 1000).toISOString();
    const entryDate = pktIso.slice(0, 10);
    const entryTime = pktIso.slice(11, 16);
    const itemsSummary = (Array.isArray(inv.items) ? inv.items : [])
      .map((it) => `${it.qty}x ${it.name}`)
      .join(', ')
      .slice(0, 140);
    const isUnpaid = inv.isUnpaidBill === true || inv.status === 'unpaid';

    extraInvoiceEntries.push({
      id: `inv_khata_${inv.id}`,
      staffId,
      staffName: inv.staffAccountName || staffNameFallback || 'Staff',
      entryType: 'staff_purchase',
      amount: amt,
      paymentMethod: 'cash',
      entryDate,
      entryTime,
      month: entryDate.slice(0, 7),
      voucherNumber: refId,
      linkedInvoiceId: inv.id,
      itemsSummary,
      note: [
        isUnpaid ? 'Pending Staff Bill (Unpaid)' : 'Staff POS Bill (Khata)',
        inv.staffAccountNote,
        inv.tableName,
      ]
        .filter(Boolean)
        .join(' • '),
      recordedBy: inv.cashier || inv.server || 'POS',
      createdAt: ts,
    });
  }

  const mine = [...baseEntries, ...extraInvoiceEntries]
    .slice()
    .sort((a, b) => getStaffLedgerTimestamp(a) - getStaffLedgerTimestamp(b));

  let running = 0;
  let totalAdvancesAllTime = 0;
  let totalPurchasesAllTime = 0;
  let totalRecoveredAllTime = 0;
  let monthAdvancesTotal = 0;
  let monthPurchasesTotal = 0;
  let monthRecoveredTotal = 0;
  let monthBonusTotal = 0;
  let monthFinesTotal = 0;
  let monthSalariesPaidTotal = 0;

  const entriesChronological: StaffKhataRow[] = [];

  for (const e of mine) {
    const amt = Math.max(0, Math.round(Number(e.amount || 0)));
    let deltaAdvance = 0;
    if (e.entryType === 'advance') {
      deltaAdvance = amt;
      totalAdvancesAllTime += amt;
    } else if (e.entryType === 'staff_purchase') {
      deltaAdvance = amt;
      totalPurchasesAllTime += amt;
    } else if (e.entryType === 'advance_repayment' || e.entryType === 'salary_advance_adjusted') {
      deltaAdvance = -amt;
      totalRecoveredAllTime += amt;
    }

    running = Math.max(0, running + deltaAdvance);

    const entryMonth = e.month || String(e.entryDate || '').slice(0, 7);
    const matchesMonth = !monthFilter || entryMonth === monthFilter;
    if (matchesMonth) {
      if (e.entryType === 'advance') monthAdvancesTotal += amt;
      else if (e.entryType === 'staff_purchase') monthPurchasesTotal += amt;
      else if (e.entryType === 'advance_repayment' || e.entryType === 'salary_advance_adjusted') monthRecoveredTotal += amt;
      else if (e.entryType === 'bonus') monthBonusTotal += amt;
      else if (e.entryType === 'fine_deduction') monthFinesTotal += amt;
      else if (e.entryType === 'salary_paid') monthSalariesPaidTotal += amt;
    }

    entriesChronological.push({
      ...e,
      amount: amt,
      deltaAdvance,
      runningAdvanceBalance: running,
    });
  }

  return {
    staffId,
    staffName: mine[mine.length - 1]?.staffName || staffNameFallback,
    outstandingAdvanceBalance: running,
    totalAdvancesAllTime,
    totalPurchasesAllTime,
    totalRecoveredAllTime,
    monthAdvancesTotal,
    monthPurchasesTotal,
    monthRecoveredTotal,
    monthBonusTotal,
    monthFinesTotal,
    monthSalariesPaidTotal,
    entriesChronological,
    entriesNewestFirst: [...entriesChronological].reverse(),
  };
}

export function getEntryTypeDisplay(type: StaffLedgerEntry['entryType']): {
  label: string;
  urdu: string;
  color: string;
  bg: string;
  sign: '+' | '-' | '•';
} {
  switch (type) {
    case 'advance':
      return { label: 'Advance Given', urdu: 'ایڈوانس دیا گیا', color: '#B45309', bg: '#FEF3C7', sign: '+' };
    case 'staff_purchase':
      return { label: 'POS Purchase (Khata)', urdu: 'اسٹاف خریداری کھاتہ', color: '#9A3412', bg: '#FFEDD5', sign: '+' };
    case 'advance_repayment':
      return { label: 'Advance Returned', urdu: 'ایڈوانس واپسی', color: '#047857', bg: '#ECFDF5', sign: '-' };
    case 'salary_advance_adjusted':
      return { label: 'Deducted in Salary', urdu: 'تنخواہ سے کٹوتی', color: '#1D4ED8', bg: '#EFF6FF', sign: '-' };
    case 'bonus':
      return { label: 'Bonus / Incentive', urdu: 'بونس / انعام', color: '#7C3AED', bg: '#F5F3FF', sign: '•' };
    case 'fine_deduction':
      return { label: 'Fine / Penalty', urdu: 'جرمانہ / کٹوتی', color: '#DC2626', bg: '#FEF2F2', sign: '•' };
    case 'salary_paid':
      return { label: 'Monthly Salary Paid', urdu: 'ماہانہ تنخواہ ادا', color: '#065F46', bg: '#D1FAE5', sign: '•' };
    default:
      return { label: String(type), urdu: '', color: '#334155', bg: '#F1F5F9', sign: '•' };
  }
}

export function buildEmployeeKhataPrintHtml(params: {
  member: StaffMember;
  summary: EmployeeKhataSummary;
  monthLabel: string;
  salaryPayments?: SalaryPayment[];
}): string {
  const { member, summary, monthLabel } = params;
  const rowsHtml = summary.entriesChronological.length > 0
    ? summary.entriesChronological
        .map((r) => {
          const meta = getEntryTypeDisplay(r.entryType);
          const dateClock = `${r.entryDate || '-'}${r.entryTime ? ` ${r.entryTime}` : ''}`;
          return `<tr>
            <td>${dateClock}</td>
            <td><strong>${meta.label}</strong><div style="font-size:10px;color:#64748B;">${meta.urdu}${r.voucherNumber ? ` • ${r.voucherNumber}` : ''}</div></td>
            <td>${(r.paymentMethod || 'cash').toUpperCase()}</td>
            <td>${[r.itemsSummary, r.note].filter(Boolean).join(' • ') || '-'}</td>
            <td style="text-align:right;font-weight:700;color:${meta.color};">${meta.sign === '+' ? '+' : meta.sign === '-' ? '-' : ''}Rs. ${r.amount.toLocaleString()}</td>
            <td style="text-align:right;font-weight:900;">Rs. ${r.runningAdvanceBalance.toLocaleString()}</td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="6" style="text-align:center;color:#64748B;padding:18px;">No Khata transactions recorded yet.</td></tr>`;

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Employee Khata Statement - ${member.name}</title>
  <style>
    * { box-sizing: border-box; font-family: Arial, Helvetica, sans-serif; color: #0F172A; }
    body { padding: 24px; max-width: 900px; margin: 0 auto; }
    .hdr { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #52141C; padding-bottom: 12px; margin-bottom: 16px; }
    .brand { font-size: 20px; font-weight: 900; color: #52141C; }
    .sub { font-size: 12px; color: #475569; margin-top: 3px; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
    .kpi { border: 1px solid #E2E8F0; border-radius: 8px; padding: 10px; background: #F8FAFC; }
    .kpi-lbl { font-size: 10px; font-weight: 800; color: #64748B; text-transform: uppercase; }
    .kpi-val { font-size: 16px; font-weight: 900; color: #52141C; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th { background: #52141C; color: #F3D179; text-align: left; padding: 8px; font-size: 11px; }
    td { border-bottom: 1px solid #E2E8F0; padding: 8px; vertical-align: top; }
    tr:nth-child(even) td { background: #FAFAFA; }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <div class="brand">SULTAN RESTAURANT — EMPLOYEE KHATA / LEDGER</div>
      <div class="sub"><strong>${member.name}</strong> (${member.designation || member.role}) • Phone: ${member.phone || 'N/A'} • Base Salary: Rs. ${(typeof member.monthlySalary === 'number' ? member.monthlySalary : 30000).toLocaleString()}</div>
    </div>
    <div style="text-align:right;font-size:11px;color:#475569;">
      <div><strong>Period Filter:</strong> ${monthLabel}</div>
      <div>Generated: ${new Date().toLocaleString()}</div>
    </div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-lbl">POS Purchases (Khata)</div><div class="kpi-val" style="color:#9A3412;">Rs. ${summary.totalPurchasesAllTime.toLocaleString()}</div></div>
    <div class="kpi"><div class="kpi-lbl">Cash Advances</div><div class="kpi-val">Rs. ${summary.totalAdvancesAllTime.toLocaleString()}</div></div>
    <div class="kpi"><div class="kpi-lbl">Recovered / Repaid</div><div class="kpi-val" style="color:#047857;">Rs. ${summary.totalRecoveredAllTime.toLocaleString()}</div></div>
    <div class="kpi"><div class="kpi-lbl">Net Balance Due</div><div class="kpi-val" style="color:${summary.outstandingAdvanceBalance > 0 ? '#B45309' : '#047857'};">Rs. ${summary.outstandingAdvanceBalance.toLocaleString()}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Date & Time</th>
        <th>Entry Type & Voucher</th>
        <th>Method</th>
        <th>Remarks / Reason</th>
        <th style="text-align:right;">Amount</th>
        <th style="text-align:right;">Advance Balance</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;
}
