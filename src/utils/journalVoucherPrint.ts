import { SULTAN_LOGO_BASE64 } from '../constants/logoBase64';
import type { JournalEntry, JournalEntryLine } from '../store/opsStore';
import { printHtmlDocument } from './shiftReportHelpers';

function esc(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const KIND_LABELS: Record<string, string> = {
  cash_to_bank: 'Cash → Bank Deposit',
  bank_to_cash: 'Bank → Cash Withdrawal',
  owner_capital: 'Owner Capital Injection',
  owner_drawing: 'Owner Drawing',
  manual_journal: 'Journal Voucher',
  opening_balance: 'Opening Balance',
  adjustment: 'Accounting Adjustment',
};

export function getJournalEntryLines(je: JournalEntry): JournalEntryLine[] {
  if (Array.isArray(je.lines) && je.lines.length > 0) {
    return je.lines;
  }
  const amt = Math.max(0, Number(je.amount || 0));
  return [
    {
      accountCode: je.debitAccountCode || '—',
      accountName: je.debitAccountName || 'Debit Account',
      debit: amt,
      credit: 0,
    },
    {
      accountCode: je.creditAccountCode || '—',
      accountName: je.creditAccountName || 'Credit Account',
      debit: 0,
      credit: amt,
    },
  ];
}

export function buildJournalVoucherHtml(je: JournalEntry): string {
  const lines = getJournalEntryLines(je);
  const totalDebit = lines.reduce((s, l) => s + Math.max(0, Number(l.debit || 0)), 0);
  const totalCredit = lines.reduce((s, l) => s + Math.max(0, Number(l.credit || 0)), 0);
  const kindLabel = KIND_LABELS[je.entryKind] || 'Journal Voucher';
  const printedAt = new Date().toLocaleString('en-PK', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const rowsHtml = lines
    .map(
      (ln, idx) => `
      <tr>
        <td style="text-align:center;color:#64748B;">${idx + 1}</td>
        <td style="font-family:monospace;font-weight:700;color:#52141C;">${esc(ln.accountCode)}</td>
        <td>
          <div style="font-weight:700;color:#1E293B;">${esc(ln.accountName)}</div>
          ${ln.memo ? `<div style="font-size:11px;color:#64748B;margin-top:2px;">${esc(ln.memo)}</div>` : ''}
        </td>
        <td style="text-align:right;font-weight:700;color:${ln.debit > 0 ? '#047857' : '#94A3B8'};">
          ${ln.debit > 0 ? `Rs. ${Math.round(ln.debit).toLocaleString()}` : '—'}
        </td>
        <td style="text-align:right;font-weight:700;color:${ln.credit > 0 ? '#B91C1C' : '#94A3B8'};">
          ${ln.credit > 0 ? `Rs. ${Math.round(ln.credit).toLocaleString()}` : '—'}
        </td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Journal Voucher - ${esc(je.voucherNo)}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #1E293B; margin: 0; padding: 18px; background: #fff; }
    .voucher { max-width: 780px; margin: 0 auto; border: 2px solid #52141C; border-radius: 10px; overflow: hidden; }
    .hdr { background: #3B0D14; color: #F3D179; padding: 18px 24px; display: flex; align-items: center; justify-content: space-between; border-bottom: 3px solid #D4A94E; }
    .brand { display: flex; align-items: center; gap: 14px; }
    .brand img { width: 54px; height: 54px; border-radius: 50%; border: 2px solid #D4A94E; background: #2A080D; }
    .brand h1 { margin: 0; font-size: 20px; letter-spacing: 1px; color: #F3D179; }
    .brand p { margin: 2px 0 0; font-size: 11px; color: #FDE68A; letter-spacing: 0.5px; }
    .v-badge { text-align: right; }
    .v-badge .title { font-size: 16px; font-weight: 900; letter-spacing: 1.5px; color: #FFFFFF; }
    .v-badge .vno { font-size: 13px; font-weight: 800; color: #F3D179; margin-top: 4px; font-family: monospace; }
    .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; padding: 16px 24px; background: #FFFBF2; border-bottom: 1px solid #E5E7EB; }
    .meta-item .lbl { font-size: 10px; font-weight: 800; color: #64748B; text-transform: uppercase; letter-spacing: 0.6px; }
    .meta-item .val { font-size: 13px; font-weight: 700; color: #1E293B; margin-top: 3px; }
    .body { padding: 18px 24px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th { background: #52141C; color: #F3D179; padding: 10px 12px; text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; }
    td { padding: 10px 12px; border-bottom: 1px solid #E2E8F0; vertical-align: top; }
    tfoot td { background: #F8FAFC; font-weight: 900; font-size: 14px; border-top: 2px solid #52141C; border-bottom: 2px solid #52141C; }
    .narration { margin-top: 16px; padding: 12px 14px; background: #F8FAFC; border-left: 4px solid #D4A94E; border-radius: 4px; }
    .narration .lbl { font-size: 10px; font-weight: 800; color: #64748B; text-transform: uppercase; }
    .narration .txt { font-size: 13px; font-weight: 600; color: #1E293B; margin-top: 4px; }
    .sigs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; margin-top: 52px; padding-top: 8px; }
    .sig { text-align: center; }
    .sig .line { border-top: 1.5px solid #475569; padding-top: 6px; font-size: 11px; font-weight: 800; color: #475569; text-transform: uppercase; letter-spacing: 0.5px; }
    .sig .sub { font-size: 10px; color: #94A3B8; margin-top: 2px; }
    .foot { padding: 10px 24px; background: #F8FAFC; border-top: 1px solid #E2E8F0; display: flex; justify-content: space-between; font-size: 10px; color: #64748B; }
    @media print { body { padding: 0; } .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="voucher">
    <div class="hdr">
      <div class="brand">
        <img src="${SULTAN_LOGO_BASE64}" alt="Sultan Logo" />
        <div>
          <h1>SULTAN RESTAURANT</h1>
          <p>GENERAL LEDGER &amp; DOUBLE-ENTRY ACCOUNTS</p>
        </div>
      </div>
      <div class="v-badge">
        <div class="title">JOURNAL VOUCHER</div>
        <div class="vno">${esc(je.voucherNo)}</div>
      </div>
    </div>

    <div class="meta">
      <div class="meta-item">
        <div class="lbl">Voucher Date &amp; Time</div>
        <div class="val">${esc(je.entryDate)}${je.entryTime ? ` • ${esc(je.entryTime)}` : ''}</div>
      </div>
      <div class="meta-item">
        <div class="lbl">Transaction Type</div>
        <div class="val">${esc(kindLabel)}</div>
      </div>
      <div class="meta-item">
        <div class="lbl">Reference / Slip No.</div>
        <div class="val">${esc(je.reference || 'N/A')}</div>
      </div>
    </div>

    <div class="body">
      <table>
        <thead>
          <tr>
            <th style="width:36px;text-align:center;">#</th>
            <th style="width:76px;">Code</th>
            <th>Account Head &amp; Particulars</th>
            <th style="width:130px;text-align:right;">Debit (PKR)</th>
            <th style="width:130px;text-align:right;">Credit (PKR)</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="3" style="text-align:right;color:#52141C;">TOTAL (BALANCED)</td>
            <td style="text-align:right;color:#047857;">Rs. ${Math.round(totalDebit).toLocaleString()}</td>
            <td style="text-align:right;color:#B91C1C;">Rs. ${Math.round(totalCredit).toLocaleString()}</td>
          </tr>
        </tfoot>
      </table>

      <div class="narration">
        <div class="lbl">Narration / Description</div>
        <div class="txt">${esc(je.description || '—')}</div>
      </div>

      <div class="sigs">
        <div class="sig">
          <div class="line">Prepared By</div>
          <div class="sub">${esc(je.createdBy || 'Admin')}</div>
        </div>
        <div class="sig">
          <div class="line">Checked / Approved By</div>
          <div class="sub">Manager / Director</div>
        </div>
        <div class="sig">
          <div class="line">Received By</div>
          <div class="sub">Name &amp; Signature</div>
        </div>
      </div>
    </div>

    <div class="foot">
      <span>Sultan POS • Double-Entry Accounting Voucher</span>
      <span>Printed: ${esc(printedAt)}</span>
    </div>
  </div>
</body>
</html>`;
}

export function printJournalVoucher(je: JournalEntry): void {
  const html = buildJournalVoucherHtml(je);
  printHtmlDocument(html, `Journal Voucher - ${je.voucherNo}`);
}
