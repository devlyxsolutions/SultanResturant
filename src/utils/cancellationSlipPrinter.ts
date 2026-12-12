import { Alert, Platform } from 'react-native';
import { useSettingsStore } from '../store/settingsStore';

export type CancellationSlipKind =
  | 'ITEM_CANCELLED'
  | 'TABLE_CANCELLED'
  | 'KOT_CANCELLED'
  | 'INVOICE_CANCELLED';

export interface CancellationSlipItem {
  name: string;
  qty: number;
  price: number;
  notes?: string;
}

export interface CashierCancellationSlipData {
  kind: CancellationSlipKind;
  refNo: string;
  tableName: string;
  floor?: string;
  orderTakenBy?: string;
  cancelledBy: string;
  cancelledByRole?: string;
  reason?: string;
  items: CancellationSlipItem[];
  itemsSummaryFallback?: string;
  totalAmount?: number;
  cancelledAt?: number;
}

let lastCancelSlipSig = '';
let lastCancelSlipAt = 0;

function escHtml(value?: string | number | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getKindHeading(kind: CancellationSlipKind): string {
  switch (kind) {
    case 'TABLE_CANCELLED':
      return 'TABLE / ORDER CANCELLED';
    case 'KOT_CANCELLED':
      return 'KOT TICKET CANCELLED';
    case 'INVOICE_CANCELLED':
      return 'INVOICE VOIDED / CANCELLED';
    default:
      return 'ITEM CANCELLED (KOT)';
  }
}

export function buildCancellationSlipHtml(
  data: CashierCancellationSlipData,
  opts?: { restaurantName?: string; currencySymbol?: string }
): string {
  const brandName = (opts?.restaurantName || 'SULTAN RESTAURANT').trim() || 'SULTAN RESTAURANT';
  const currency = opts?.currencySymbol || 'Rs.';
  const ts = Number(data.cancelledAt || Date.now());
  const dateStr = new Date(ts).toLocaleDateString('en-PK', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timeStr = new Date(ts).toLocaleTimeString('en-PK', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const cleanItems = (Array.isArray(data.items) ? data.items : []).filter(
    (it) => it && it.name && Number(it.qty || 0) > 0
  );
  const computedTotal = cleanItems.reduce(
    (sum, it) => sum + Math.round(Number(it.price || 0) * Number(it.qty || 1)),
    0
  );
  const totalAmount =
    typeof data.totalAmount === 'number' && data.totalAmount > 0
      ? Math.round(data.totalAmount)
      : computedTotal;
  const totalQty = cleanItems.reduce((sum, it) => sum + Math.max(1, Number(it.qty || 1)), 0);

  const itemsRowsHtml =
    cleanItems.length > 0
      ? cleanItems
          .map((it) => {
            const qty = Math.max(1, Number(it.qty || 1));
            const rate = Math.round(Number(it.price || 0));
            const lineAmt = Math.round(rate * qty);
            const noteLine =
              it.notes && String(it.notes).trim()
                ? `<div class="item-note">* ${escHtml(String(it.notes).trim())}</div>`
                : '';
            return `
              <tr>
                <td class="col-item">${escHtml(it.name)}${noteLine}</td>
                <td class="col-qty">-${qty}x</td>
                <td class="col-rate">${rate.toLocaleString()}</td>
                <td class="col-amt">${lineAmt.toLocaleString()}</td>
              </tr>
            `;
          })
          .join('')
      : `
          <tr>
            <td colspan="4" class="col-item" style="padding: 5px 0;">
              ${escHtml(data.itemsSummaryFallback || 'Cancelled order items')}
            </td>
          </tr>
        `;

  const cancelledByLabel = data.cancelledByRole
    ? `${data.cancelledBy} (${data.cancelledByRole})`
    : data.cancelledBy || 'Cashier';
  const tableDisplay = data.floor
    ? `${data.tableName} (${data.floor})`
    : data.tableName || 'POS Order';
  const reasonText = (data.reason || 'Item cancelled from running order').trim();

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Cancellation Slip - ${escHtml(data.refNo || data.tableName)}</title>
  <style>
    @page { size: 80mm auto; margin: 0mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 72mm;
      max-width: 72mm;
      margin: 0 auto;
      padding: 2mm 1.5mm;
      font-family: 'Segoe UI', Arial, Helvetica, sans-serif;
      color: #000000;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .brand {
      text-align: center;
      font-size: 15px;
      font-weight: 900;
      letter-spacing: 0.6px;
      text-transform: uppercase;
    }
    .banner {
      margin: 5px 0 3px;
      padding: 5px 4px;
      background: #000000;
      color: #ffffff;
      text-align: center;
      font-size: 13px;
      font-weight: 900;
      letter-spacing: 0.8px;
      border-radius: 2px;
    }
    .sub-banner {
      text-align: center;
      font-size: 10.5px;
      font-weight: 800;
      letter-spacing: 0.4px;
      margin-bottom: 4px;
      text-transform: uppercase;
    }
    .copy-tag {
      text-align: center;
      font-size: 9.5px;
      font-weight: 700;
      border: 1px dashed #000000;
      padding: 2px 4px;
      margin-bottom: 5px;
      text-transform: uppercase;
    }
    .dashed { border-top: 1.5px dashed #000000; margin: 5px 0; }
    .solid { border-top: 2px solid #000000; margin: 5px 0; }
    .meta {
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      font-weight: 600;
      line-height: 1.45;
      gap: 6px;
    }
    .meta b { font-weight: 800; }
    .reason-box {
      border: 1px solid #000000;
      padding: 4px 5px;
      margin: 5px 0;
      font-size: 10.5px;
      font-weight: 700;
      line-height: 1.35;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      margin: 3px 0;
    }
    th {
      font-size: 10px;
      font-weight: 900;
      text-transform: uppercase;
      border-bottom: 1.5px solid #000000;
      padding: 3px 0;
      text-align: left;
    }
    td {
      font-size: 10.5px;
      font-weight: 700;
      padding: 3px 0;
      vertical-align: top;
    }
    .col-item { width: 46%; word-break: break-word; padding-right: 3px; }
    .col-qty { width: 14%; text-align: center; font-weight: 900; }
    .col-rate { width: 18%; text-align: right; }
    .col-amt { width: 22%; text-align: right; font-weight: 900; }
    .item-note { font-size: 9.5px; font-weight: 600; margin-top: 1px; }
    .total-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
      font-weight: 900;
      margin: 5px 0;
    }
    .footer {
      text-align: center;
      font-size: 9.5px;
      font-weight: 700;
      margin-top: 8px;
      line-height: 1.5;
    }
    .sign-line {
      margin-top: 14px;
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      font-weight: 700;
    }
  </style>
</head>
<body>
  <div class="brand">${escHtml(brandName)}</div>
  <div class="banner">*** CANCELLATION SLIP ***</div>
  <div class="sub-banner">${escHtml(getKindHeading(data.kind))}</div>
  <div class="copy-tag">CASHIER COUNTER RECORD COPY</div>

  <div class="meta"><span>Date / Time:</span><b>${escHtml(dateStr)}, ${escHtml(timeStr)}</b></div>
  <div class="meta"><span>Table / Order:</span><b>${escHtml(tableDisplay)}</b></div>
  <div class="meta"><span>Ref / KOT No:</span><b>${escHtml(data.refNo || 'N/A')}</b></div>
  ${data.orderTakenBy ? `<div class="meta"><span>Order Taker:</span><b>${escHtml(data.orderTakenBy)}</b></div>` : ''}
  <div class="meta"><span>Cancelled By:</span><b>${escHtml(cancelledByLabel)}</b></div>

  <div class="reason-box">Reason: ${escHtml(reasonText)}</div>

  <div class="dashed"></div>
  <table>
    <thead>
      <tr>
        <th class="col-item">Cancelled Item</th>
        <th class="col-qty">Qty</th>
        <th class="col-rate">Rate</th>
        <th class="col-amt">Amt</th>
      </tr>
    </thead>
    <tbody>
      ${itemsRowsHtml}
    </tbody>
  </table>
  <div class="solid"></div>

  <div class="total-row">
    <span>CANCELLED (${totalQty > 0 ? `${totalQty} item${totalQty === 1 ? '' : 's'}` : 'TOTAL'}):</span>
    <span>${escHtml(currency)} ${totalAmount.toLocaleString()}</span>
  </div>
  <div class="solid"></div>

  <div class="sign-line">
    <span>Cashier Sign: __________</span>
    <span>Mgr Sign: __________</span>
  </div>
  <div class="footer">
    Keep this slip in Cash Drawer for Shift Closing Audit.
  </div>
</body>
</html>`;
}

export function printCashierCancellationSlip(data: CashierCancellationSlipData): boolean {
  try {
    const cleanItems = (Array.isArray(data.items) ? data.items : []).filter(
      (it) => it && it.name && Number(it.qty || 0) > 0
    );
    const sig = `${data.kind}|${data.refNo}|${data.tableName}|${cleanItems
      .map((i) => `${i.name}:${i.qty}`)
      .sort()
      .join(',')}|${Math.round(Number(data.totalAmount || 0))}`;
    const nowTs = Date.now();
    if (sig === lastCancelSlipSig && nowTs - lastCancelSlipAt < 1500) {
      return false;
    }
    lastCancelSlipSig = sig;
    lastCancelSlipAt = nowTs;

    const sysSettings = useSettingsStore.getState()?.settings;
    const html = buildCancellationSlipHtml(data, {
      restaurantName: sysSettings?.restaurantName || 'SULTAN RESTAURANT',
      currencySymbol: sysSettings?.currencySymbol || 'Rs.',
    });

    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') {
      const summary =
        cleanItems.length > 0
          ? cleanItems.map((i) => `-${i.qty}x ${i.name}`).join(', ')
          : data.itemsSummaryFallback || 'Cancelled order';
      Alert.alert(
        'Cancellation Slip Recorded',
        `${data.tableName} (${data.refNo})\n${summary}\nReason: ${data.reason || 'Cancelled'}`
      );
      return true;
    }

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document || iframe.contentDocument;
    if (!doc) {
      try {
        document.body.removeChild(iframe);
      } catch {}
      return false;
    }

    doc.open();
    doc.write(html);
    doc.close();

    let printed = false;
    const triggerPrint = () => {
      if (printed) return;
      printed = true;
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {}
      setTimeout(() => {
        try {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        } catch {}
      }, 2500);
    };

    if (iframe.contentWindow) {
      const fontsReady = (iframe.contentWindow.document as any)?.fonts?.ready;
      if (fontsReady && typeof fontsReady.then === 'function') {
        fontsReady
          .then(() => setTimeout(triggerPrint, 120))
          .catch(() => setTimeout(triggerPrint, 220));
      } else {
        iframe.contentWindow.onload = () => setTimeout(triggerPrint, 160);
      }
    }
    setTimeout(triggerPrint, 420);
    return true;
  } catch {
    return false;
  }
}
