import type { PlaylandTicket } from '../store/playlandStore';
import type { ChartAccount, DamageRecord, Expense, JournalEntry, PurchaseOrder, Supplier, SupplierPayment, Asset, InventoryItem } from '../store/opsStore';
import type { Invoice, ReferenceHead, SalaryPayment, SalesReturn, StaffLedgerEntry, StaffMember } from '../store/restaurantStore';
import type { ShiftRecord } from '../store/shiftStore';
import { computeEmployeeKhata } from './payrollLedgerHelpers';

export interface ComputedChartAccountRow {
  code: string;
  name: string;
  urduName: string;
  accountClass: ChartAccount['accountClass'];
  subGroup: string;
  normalSide: 'debit' | 'credit';
  debitActivity: number;
  creditActivity: number;
  balance: number; // positive normal-side balance (negative = contra/overdrawn)
  isSystem: boolean;
  customId?: string;
  description?: string;
}

export interface CashBankLedgerRow {
  id: string;
  at: number;
  dateStr: string;
  accountCode: '1010' | '1020';
  accountLabel: 'Cash In Hand' | 'Bank & Digital';
  direction: 'in' | 'out';
  amount: number;
  category: string;
  description: string;
  voucherRef?: string;
  by?: string;
}

export interface AccountingSnapshotInput {
  invoices?: Invoice[];
  salesReturns?: SalesReturn[];
  playlandTickets?: PlaylandTicket[];
  shifts?: ShiftRecord[];
  expenses?: Expense[];
  expenseCategories?: string[];
  suppliers?: Supplier[];
  purchaseOrders?: PurchaseOrder[];
  supplierPayments?: SupplierPayment[];
  customerLedgerEntries?: import('../store/opsStore').CustomerKhataEntry[];
  salaryPayments?: SalaryPayment[];
  staffLedgerEntries?: StaffLedgerEntry[];
  staff?: StaffMember[];
  referenceHeads?: ReferenceHead[];
  inventory?: InventoryItem[];
  assets?: Asset[];
  damageRecords?: DamageRecord[];
  journalEntries?: JournalEntry[];
  customChartAccounts?: ChartAccount[];
  fromTs?: number;
  toTs?: number;
}

export interface AccountingSnapshot {
  coaRows: ComputedChartAccountRow[];
  byClass: Record<ChartAccount['accountClass'], ComputedChartAccountRow[]>;
  trialBalance: {
    totalDebits: number;
    totalCredits: number;
    difference: number;
    isBalanced: boolean;
  };
  balances: {
    cashInHand: number;
    bankAndDigital: number;
    liquidFunds: number;
    accountsReceivableRef: number;
    staffAdvancesReceivable: number;
    inventoryValuation: number;
    fixedAndCapexAssets: number;
    totalAssets: number;
    supplierPayables: number;
    totalLiabilities: number;
    ownerCapitalNet: number;
    netProfit: number;
    totalEquity: number;
  };
  pnl: {
    foodRevenue: number;
    playlandRevenue: number;
    returnsAndVoidAdjustments: number;
    netRevenue: number;
    cogs: number;
    grossProfit: number;
    opexTotal: number;
    payrollAndAdvancesExpense: number;
    breakageLoss: number;
    netOperatingProfit: number;
    capexOutflow: number;
    opexByCategory: { category: string; amount: number }[];
  };
  cashBankLedger: CashBankLedgerRow[];
}

export const SYSTEM_COA_DEFINITIONS: Omit<ComputedChartAccountRow, 'debitActivity' | 'creditActivity' | 'balance'>[] = [
  // 1000 ASSETS
  { code: '1010', name: 'Cash in Hand & Counter Drawers', urduName: 'نقد کیش اور کاؤنٹر دراز', accountClass: 'asset', subGroup: 'Current Assets', normalSide: 'debit', isSystem: true, description: 'Physical cash across counter floats, cash sales, cash payouts & cash journals' },
  { code: '1020', name: 'Bank & Digital Accounts (Card / Online)', urduName: 'بینک اور آن لائن اکاؤنٹس', accountClass: 'asset', subGroup: 'Current Assets', normalSide: 'debit', isSystem: true, description: 'Card POS settlement, JazzCash / EasyPaisa / Bank transfers' },
  { code: '1110', name: 'Accounts Receivable (Reference Heads)', urduName: 'ریفرنس کھاتہ واجب الوصول', accountClass: 'asset', subGroup: 'Receivables', normalSide: 'debit', isSystem: true, description: 'Unpaid guest / director / corporate reference invoices' },
  { code: '1120', name: 'Staff Advances Receivable (Employee Khata)', urduName: 'ملازمین ایڈوانس کھاتہ', accountClass: 'asset', subGroup: 'Receivables', normalSide: 'debit', isSystem: true, description: 'Outstanding mid-month advances owed by employees' },
  { code: '1210', name: 'Store & Kitchen Inventory Stock', urduName: 'اسٹاک اور انوینٹری ویلیو', accountClass: 'asset', subGroup: 'Inventory', normalSide: 'debit', isSystem: true, description: 'Current inventory valuation at unit cost price' },
  { code: '1310', name: 'Property, Equipment & CapEx Assets', urduName: 'اثاثہ جات اور مشینری (کیپیکس)', accountClass: 'asset', subGroup: 'Fixed Assets', normalSide: 'debit', isSystem: true, description: 'Registered restaurant assets plus CapEx capital purchases' },

  // 2000 LIABILITIES
  { code: '2010', name: 'Accounts Payable (Suppliers Khata)', urduName: 'سپلائرز واجب الادا', accountClass: 'liability', subGroup: 'Current Liabilities', normalSide: 'credit', isSystem: true, description: 'Total unpaid balances owed to meat, produce, grocery & packaging vendors' },

  // 3000 EQUITY
  { code: '3010', name: 'Owner Capital & Counter Float Seed', urduName: 'مالک کا سرمایہ اور اوپننگ بیلنس', accountClass: 'equity', subGroup: 'Owner Equity', normalSide: 'credit', isSystem: true, description: 'Initial opening floats, capital injections & owner drawings' },
  { code: '3020', name: 'Net Surplus / Retained Earnings', urduName: 'خالص منافع / بچت', accountClass: 'equity', subGroup: 'Retained Earnings', normalSide: 'credit', isSystem: true, description: 'Cumulative Net Operating Profit from business operations' },

  // 4000 REVENUE
  { code: '4010', name: 'Restaurant Food & Dining Revenue', urduName: 'ریسٹورنٹ سیلز آمدنی', accountClass: 'revenue', subGroup: 'Operating Revenue', normalSide: 'credit', isSystem: true, description: 'Settled Dine-In, Takeaway & Delivery net invoice sales' },
  { code: '4020', name: 'Playland & Massage Revenue', urduName: 'پلے لینڈ اور مساج آمدنی', accountClass: 'revenue', subGroup: 'Operating Revenue', normalSide: 'credit', isSystem: true, description: 'Play area tokens & massage chair ticket revenue' },
  { code: '4910', name: 'Sales Returns & Refunds (Contra)', urduName: 'سیلز ریٹرن / واپسی', accountClass: 'revenue', subGroup: 'Contra Revenue', normalSide: 'debit', isSystem: true, description: 'Customer refunds & sales return deductions' },

  // 5000 COST OF GOODS & OPERATING EXPENSES
  { code: '5010', name: 'Cost of Goods Sold (Procurement POs)', urduName: 'خریداری لاگت (COGS)', accountClass: 'expense', subGroup: 'Direct Cost (COGS)', normalSide: 'debit', isSystem: true, description: 'Non-asset purchase orders received for kitchen production' },
  { code: '5100', name: 'Operating Expenses & Staff Payroll', urduName: 'روزمرہ اخراجات اور تنخواہیں', accountClass: 'expense', subGroup: 'Operating Expenses (OpEx)', normalSide: 'debit', isSystem: true, description: 'Categorized OpEx bills, utilities, rent & salary/advance payouts' },
  { code: '5200', name: 'Damage, Breakage & Shrinkage Loss', urduName: 'ٹوٹ پھوٹ اور نقصان', accountClass: 'expense', subGroup: 'Losses & Shrinkage', normalSide: 'debit', isSystem: true, description: 'Unrecovered crockery, equipment & inventory wastage losses' },
];

export function computeAccountingSnapshot(input: AccountingSnapshotInput): AccountingSnapshot {
  const fromTs = Number(input.fromTs || 0);
  const toTs = Number(input.toTs || Number.MAX_SAFE_INTEGER);
  const inWindow = (ts: number) => ts >= fromTs && ts <= toTs;

  const invoices = input.invoices || [];
  const salesReturns = input.salesReturns || [];
  const playlandTickets = input.playlandTickets || [];
  const shifts = input.shifts || [];
  const expenses = input.expenses || [];
  const expenseCategories = input.expenseCategories || [];
  const suppliers = input.suppliers || [];
  const purchaseOrders = input.purchaseOrders || [];
  const supplierPayments = input.supplierPayments || [];
  const customerLedgerEntries = input.customerLedgerEntries || [];
  const salaryPayments = input.salaryPayments || [];
  const staffLedgerEntries = input.staffLedgerEntries || [];
  const staff = input.staff || [];
  const inventory = input.inventory || [];
  const assets = input.assets || [];
  const damageRecords = input.damageRecords || [];
  const journalEntries = input.journalEntries || [];
  const customChartAccounts = input.customChartAccounts || [];

  const cashBankLedger: CashBankLedgerRow[] = [];
  const pushLedger = (row: Omit<CashBankLedgerRow, 'dateStr' | 'accountLabel'>) => {
    if (row.amount <= 0) return;
    const d = new Date(row.at || Date.now());
    const dateStr = `${d.toLocaleDateString('en-PK', { day: '2-digit', month: 'short' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    cashBankLedger.push({
      ...row,
      dateStr,
      accountLabel: row.accountCode === '1010' ? 'Cash In Hand' : 'Bank & Digital',
    });
  };

  // Track journal adjustments per custom/system account code
  const journalDebitByCode = new Map<string, number>();
  const journalCreditByCode = new Map<string, number>();
  const addJournalMap = (map: Map<string, number>, code: string, amt: number) => {
    map.set(code, (map.get(code) || 0) + amt);
  };

  // 1. Shifts opening float seed (equity capital float)
  let totalShiftFloatSeed = 0;
  for (const sh of shifts) {
    if (!sh) continue;
    const shAt = Number(sh.openedAt || 0);
    const fl = Array.isArray(sh.cashierDrawers) && sh.cashierDrawers.length > 0
      ? sh.cashierDrawers.reduce((sum, dr) => sum + Number(dr.openingFloat || 0), 0)
      : Number(sh.openingFloat || 0);
    if (fl > 0 && inWindow(shAt)) {
      totalShiftFloatSeed += fl;
      pushLedger({
        id: `sh_flt_${sh.id}`,
        at: shAt,
        accountCode: '1010',
        direction: 'in',
        amount: fl,
        category: 'Shift Opening Float',
        description: `Counter Float Seed • ${sh.id} (${sh.cashierName})`,
        voucherRef: sh.id,
        by: sh.openedBy || sh.cashierName,
      });
    }
  }

  // 2. Revenue & Receivables from Restaurant Invoices
  let foodRevenue = 0;
  let cashSalesInflow = 0;
  let digitalSalesInflow = 0;
  let accountsReceivableRef = 0;
  let refCollectedCash = 0;
  let refCollectedDigital = 0;

  for (const inv of invoices) {
    if (!inv || inv.status === 'voided' || inv.isUnpaidBill || inv.status === 'unpaid') continue;
    const invTs = Number(inv.timeSettled || inv.timePlaced || 0);
    const isRef = Boolean(
      inv.referenceHeadId ||
      inv.referenceHeadName ||
      (Array.isArray(inv.payments) && inv.payments.some((p) => p?.type === 'reference'))
    );

    if (isRef && inv.status !== 'refunded' && inv.referencePaymentStatus !== 'paid') {
      accountsReceivableRef += Number(inv.total || 0);
    }

    if (inWindow(invTs)) {
      const invTot = Number(inv.total || 0);
      if (inv.status !== 'refunded') {
        foodRevenue += invTot;
      }
      const pays = Array.isArray(inv.payments) ? inv.payments : [];
      if (pays.length === 0 && !isRef) {
        cashSalesInflow += invTot;
        pushLedger({
          id: `inv_cash_${inv.id}`,
          at: invTs,
          accountCode: '1010',
          direction: 'in',
          amount: invTot,
          category: 'Restaurant Sales',
          description: `Invoice ${inv.dailyInvoiceNumber || inv.id}${inv.tableName ? ` (${inv.tableName})` : ''}`,
          voucherRef: inv.dailyInvoiceNumber || inv.id,
          by: inv.cashier || inv.server,
        });
      } else {
        for (let idx = 0; idx < pays.length; idx++) {
          const p = pays[idx];
          const amt = Number(p?.amount || 0);
          if (amt <= 0) continue;
          const pt = String(p?.type || 'cash').toLowerCase();
          if (pt === 'reference' || pt === 'staff_khata' || pt === 'supplier_khata' || pt === 'customer_khata') continue;
          if (pt === 'cash') {
            cashSalesInflow += amt;
            pushLedger({
              id: `inv_c_${inv.id}_${idx}`,
              at: invTs,
              accountCode: '1010',
              direction: 'in',
              amount: amt,
              category: 'Restaurant Cash Sale',
              description: `Invoice ${inv.dailyInvoiceNumber || inv.id}${inv.tableName ? ` (${inv.tableName})` : ''}`,
              voucherRef: inv.dailyInvoiceNumber || inv.id,
              by: inv.cashier || inv.server,
            });
          } else {
            digitalSalesInflow += amt;
            pushLedger({
              id: `inv_d_${inv.id}_${idx}`,
              at: invTs,
              accountCode: '1020',
              direction: 'in',
              amount: amt,
              category: pt === 'card' ? 'POS Card Sale' : 'Online Bank Sale',
              description: `Invoice ${inv.dailyInvoiceNumber || inv.id}${inv.tableName ? ` (${inv.tableName})` : ''}`,
              voucherRef: inv.dailyInvoiceNumber || inv.id,
              by: inv.cashier || inv.server,
            });
          }
        }
      }
    }

    // Reference Bill later settlement collection
    if (isRef && inv.referencePaymentStatus === 'paid' && inv.referencePaidAt && inWindow(inv.referencePaidAt)) {
      const m = String(inv.referencePaidMethod || 'cash').toLowerCase();
      const amt = Number(inv.total || 0);
      if (m === 'cash') {
        refCollectedCash += amt;
        pushLedger({
          id: `ref_c_${inv.id}`,
          at: inv.referencePaidAt,
          accountCode: '1010',
          direction: 'in',
          amount: amt,
          category: 'Reference Recovery',
          description: `Ref Paid (${inv.referenceHeadName || 'Account'}) • ${inv.dailyInvoiceNumber || inv.id}`,
          voucherRef: inv.dailyInvoiceNumber || inv.id,
          by: inv.referencePaidBy || 'Admin',
        });
      } else if (m === 'card' || m === 'online') {
        refCollectedDigital += amt;
        pushLedger({
          id: `ref_d_${inv.id}`,
          at: inv.referencePaidAt,
          accountCode: '1020',
          direction: 'in',
          amount: amt,
          category: 'Reference Recovery',
          description: `Ref Bank Paid (${inv.referenceHeadName || 'Account'}) • ${inv.dailyInvoiceNumber || inv.id}`,
          voucherRef: inv.dailyInvoiceNumber || inv.id,
          by: inv.referencePaidBy || 'Admin',
        });
      }
    }
  }

  // 3. Playland Revenue (including Reference AR + Recovery)
  let playlandRevenue = 0;
  let playlandCashIn = 0;
  let playlandDigitalIn = 0;
  for (const pt of playlandTickets) {
    if (!pt || pt.status === 'refunded' || pt.billStatus === 'pending' || pt.billStatus === 'refunded') continue;
    const isRef = pt.paymentMethod === 'reference' || Boolean(pt.referenceHeadId || pt.referenceHeadName);
    const amt = Number(pt.totalAmount || 0);
    if (isRef && pt.referencePaymentStatus !== 'paid') {
      accountsReceivableRef += amt;
    }

    const ts = Number(pt.paidAt || pt.issuedAt || 0);
    if (inWindow(ts)) {
      playlandRevenue += amt;
      if (!isRef) {
        const plLabel = `Playland #${pt.ticketCode || pt.id} (${pt.childName || pt.parentName || 'Guest'})`;
        if (pt.paymentMethod === 'cash') {
          playlandCashIn += amt;
          pushLedger({
            id: `pl_c_${pt.id}`,
            at: ts,
            accountCode: '1010',
            direction: 'in',
            amount: amt,
            category: 'Playland Ticket Cash',
            description: plLabel,
            voucherRef: pt.ticketCode || pt.id,
            by: pt.paidBy || pt.issuedBy,
          });
        } else {
          playlandDigitalIn += amt;
          pushLedger({
            id: `pl_d_${pt.id}`,
            at: ts,
            accountCode: '1020',
            direction: 'in',
            amount: amt,
            category: 'Playland Ticket Digital',
            description: plLabel,
            voucherRef: pt.ticketCode || pt.id,
            by: pt.paidBy || pt.issuedBy,
          });
        }
      }
    }

    if (isRef && pt.referencePaymentStatus === 'paid' && pt.referencePaidAt && inWindow(pt.referencePaidAt)) {
      const m = String(pt.referencePaidMethod || 'cash').toLowerCase();
      if (m === 'cash') {
        refCollectedCash += amt;
        pushLedger({
          id: `pl_ref_c_${pt.id}`,
          at: pt.referencePaidAt,
          accountCode: '1010',
          direction: 'in',
          amount: amt,
          category: 'Playland Reference Recovery',
          description: `Playland Ref Paid (${pt.referenceHeadName || 'Account'}) • ${pt.ticketCode || pt.id}`,
          voucherRef: pt.ticketCode || pt.id,
          by: pt.referencePaidBy || 'Admin',
        });
      } else if (m === 'card' || m === 'online') {
        refCollectedDigital += amt;
        pushLedger({
          id: `pl_ref_d_${pt.id}`,
          at: pt.referencePaidAt,
          accountCode: '1020',
          direction: 'in',
          amount: amt,
          category: 'Playland Reference Recovery',
          description: `Playland Ref Bank Paid (${pt.referenceHeadName || 'Account'}) • ${pt.ticketCode || pt.id}`,
          voucherRef: pt.ticketCode || pt.id,
          by: pt.referencePaidBy || 'Admin',
        });
      }
    }
  }

  // 4. Sales Returns
  let returnsAndVoidAdjustments = 0;
  let returnsCashOut = 0;
  let returnsDigitalOut = 0;
  for (const sr of salesReturns) {
    if (!sr) continue;
    const ts = Number((sr as any).returnedAt || (sr as any).createdAt || 0);
    if (!inWindow(ts)) continue;
    const amt = Number((sr as any).refundAmount || (sr as any).total || 0);
    returnsAndVoidAdjustments += amt;
    const pm = String((sr as any).refundMethod || 'cash').toLowerCase();
    if (pm === 'cash') {
      returnsCashOut += amt;
      pushLedger({
        id: `ret_c_${sr.id}`,
        at: ts,
        accountCode: '1010',
        direction: 'out',
        amount: amt,
        category: 'Sales Return Refund',
        description: `Refund for ${sr.invoiceId || sr.id}`,
        voucherRef: sr.id,
      });
    } else {
      returnsDigitalOut += amt;
      pushLedger({
        id: `ret_d_${sr.id}`,
        at: ts,
        accountCode: '1020',
        direction: 'out',
        amount: amt,
        category: 'Sales Return Refund',
        description: `Bank/Online Refund for ${sr.invoiceId || sr.id}`,
        voucherRef: sr.id,
      });
    }
  }

  // 5. Expenses (Split OpEx vs CapEx cleanly + deduplicate linked Supplier, PO Creation & Salary entries)
  const linkedSupplierPaymentIds = new Set<string>();
  const linkedPOExpenseIds = new Set<string>();
  const linkedSalaryIds = new Set<string>();
  const linkedStaffLedgerIds = new Set<string>();

  const opexCatMap = new Map<string, number>();
  for (const c of expenseCategories) {
    if (c && !opexCatMap.has(c)) opexCatMap.set(c, 0);
  }

  let opexTotal = 0;
  let capexOutflow = 0;
  let expenseCashOut = 0;
  let expenseDigitalOut = 0;
  let payrollViaExpenses = 0;

  for (const exp of expenses) {
    if (!exp) continue;
    if (exp.sourcePaymentId) linkedSupplierPaymentIds.add(exp.sourcePaymentId);
    if (exp.sourcePOId) linkedPOExpenseIds.add(exp.sourcePOId);
    if (exp.sourceSalaryId) linkedSalaryIds.add(exp.sourceSalaryId);
    if (exp.sourceStaffLedgerId) linkedStaffLedgerIds.add(exp.sourceStaffLedgerId);

    if (!inWindow(Number(exp.at || 0))) continue;
    const amt = Number(exp.amount || 0);
    const isCapex = Boolean(exp.isCapEx || exp.headType === 'capex' || exp.category === 'Capital Asset Purchases (CapEx)');

    if (isCapex) {
      capexOutflow += amt;
    } else {
      opexTotal += amt;
      const catKey = (exp.category || 'Other').trim();
      opexCatMap.set(catKey, (opexCatMap.get(catKey) || 0) + amt);
      if (catKey.toLowerCase().includes('salary') || exp.sourceSalaryId || exp.sourceStaffLedgerId) {
        payrollViaExpenses += amt;
      }
    }

    const isCash = exp.method === 'cash';
    if (isCash) expenseCashOut += amt;
    else expenseDigitalOut += amt;

    pushLedger({
      id: `exp_${exp.id}`,
      at: exp.at,
      accountCode: isCash ? '1010' : '1020',
      direction: 'out',
      amount: amt,
      category: `${isCapex ? 'CapEx' : 'OpEx'}: ${exp.category}`,
      description: exp.note || exp.category,
      voucherRef: exp.id,
      by: exp.paidBy,
    });
  }

  // 6. Historical/unlinked Salary Payments & Staff Khata Entries (never double counted!)
  let unlinkedPayrollCashOut = 0;
  let unlinkedPayrollDigitalOut = 0;
  let unlinkedPayrollOpex = 0;

  for (const sal of salaryPayments) {
    if (!sal || sal.status === 'Pending') continue;
    const ts = Number(sal.paidAt || 0);
    if (!inWindow(ts) || linkedSalaryIds.has(sal.id)) continue;
    const amt = Number(sal.netPaid || 0);
    if (amt <= 0) continue;
    unlinkedPayrollOpex += amt;
    opexCatMap.set('Staff Salary / Advance', (opexCatMap.get('Staff Salary / Advance') || 0) + amt);
    if (sal.paymentMethod === 'cash') {
      unlinkedPayrollCashOut += amt;
      pushLedger({
        id: `sal_c_${sal.id}`,
        at: ts,
        accountCode: '1010',
        direction: 'out',
        amount: amt,
        category: 'Staff Salary Payout',
        description: `Salary Paid: ${sal.staffName} (${sal.month})`,
        voucherRef: sal.voucherNumber || sal.id,
        by: 'Admin Payroll',
      });
    } else {
      unlinkedPayrollDigitalOut += amt;
      pushLedger({
        id: `sal_d_${sal.id}`,
        at: ts,
        accountCode: '1020',
        direction: 'out',
        amount: amt,
        category: 'Staff Salary Payout',
        description: `Bank Salary: ${sal.staffName} (${sal.month})`,
        voucherRef: sal.voucherNumber || sal.id,
        by: 'Admin Payroll',
      });
    }
  }

  let advanceRepayCashIn = 0;
  let advanceRepayDigitalIn = 0;

  for (const sl of staffLedgerEntries) {
    if (!sl) continue;
    const ts = Number(sl.createdAt || 0);
    if (!inWindow(ts)) continue;
    const amt = Number(sl.amount || 0);
    if (amt <= 0) continue;

    if (sl.entryType === 'advance_repayment') {
      if (sl.paymentMethod === 'cash') {
        advanceRepayCashIn += amt;
        pushLedger({
          id: `sl_rep_c_${sl.id}`,
          at: ts,
          accountCode: '1010',
          direction: 'in',
          amount: amt,
          category: 'Staff Advance Return',
          description: `Advance Cash Returned by ${sl.staffName}`,
          voucherRef: sl.voucherNumber || sl.id,
          by: sl.recordedBy,
        });
      } else {
        advanceRepayDigitalIn += amt;
        pushLedger({
          id: `sl_rep_d_${sl.id}`,
          at: ts,
          accountCode: '1020',
          direction: 'in',
          amount: amt,
          category: 'Staff Advance Return',
          description: `Advance Bank Returned by ${sl.staffName}`,
          voucherRef: sl.voucherNumber || sl.id,
          by: sl.recordedBy,
        });
      }
    } else if ((sl.entryType === 'advance' || sl.entryType === 'bonus') && !linkedStaffLedgerIds.has(sl.id)) {
      unlinkedPayrollOpex += amt;
      opexCatMap.set('Staff Salary / Advance', (opexCatMap.get('Staff Salary / Advance') || 0) + amt);
      if (sl.paymentMethod === 'cash') {
        unlinkedPayrollCashOut += amt;
      } else {
        unlinkedPayrollDigitalOut += amt;
      }
      pushLedger({
        id: `sl_out_${sl.id}`,
        at: ts,
        accountCode: sl.paymentMethod === 'cash' ? '1010' : '1020',
        direction: 'out',
        amount: amt,
        category: sl.entryType === 'advance' ? 'Staff Advance' : 'Staff Bonus',
        description: `${sl.staffName} • ${sl.note || sl.entryDate}`,
        voucherRef: sl.voucherNumber || sl.id,
        by: sl.recordedBy,
      });
    }
  }

  opexTotal += unlinkedPayrollOpex;
  const payrollAndAdvancesExpense = payrollViaExpenses + unlinkedPayrollOpex;

  // Calculate Staff Advances Receivable across all staff
  let staffAdvancesReceivable = 0;
  const staffIds = new Set<string>([
    ...staff.map((s) => s?.id).filter(Boolean),
    ...staffLedgerEntries.map((e) => e?.staffId).filter(Boolean),
  ]);
  for (const sid of staffIds) {
    const memberObj = staff.find((s) => s && s.id === sid);
    staffAdvancesReceivable += computeEmployeeKhata(sid, staffLedgerEntries, undefined, memberObj?.name || '', invoices).outstandingAdvanceBalance;
  }

  // 7. Supplier Payments NOT already linked into Expenses
  let unlinkedSupCashOut = 0;
  let unlinkedSupDigitalOut = 0;
  for (const sp of supplierPayments) {
    if (!sp || !inWindow(Number(sp.paidAt || 0))) continue;
    // POS Food Contra reduces Supplier Payable directly via Food Revenue — ZERO Cash/Bank outflow!
    if (sp.method === 'pos_contra') continue;
    if (sp.id && linkedSupplierPaymentIds.has(sp.id)) continue; // Avoid double counting!
    if (
      sp.purchaseOrderId &&
      linkedPOExpenseIds.has(sp.purchaseOrderId) &&
      String(sp.reference || '').includes('PO Creation Payment')
    ) {
      continue; // Deduplicate legacy PO advance/delivery payment already recorded via sourcePOId expense
    }
    const amt = Number(sp.amount || 0);
    if (amt <= 0) continue;
    if (sp.method === 'cash') {
      unlinkedSupCashOut += amt;
      pushLedger({
        id: `sp_c_${sp.id}`,
        at: sp.paidAt,
        accountCode: '1010',
        direction: 'out',
        amount: amt,
        category: 'Supplier Payment',
        description: `Vendor Payment: ${sp.supplierName}`,
        voucherRef: sp.reference || sp.id,
        by: sp.paidBy,
      });
    } else {
      unlinkedSupDigitalOut += amt;
      pushLedger({
        id: `sp_d_${sp.id}`,
        at: sp.paidAt,
        accountCode: '1020',
        direction: 'out',
        amount: amt,
        category: 'Supplier Payment',
        description: `Bank/Cheque Vendor Payment: ${sp.supplierName}`,
        voucherRef: sp.reference || sp.id,
        by: sp.paidBy,
      });
    }
  }

  // 7B. Customer Khata Recoveries (Jama payments received in Cash or Online/Bank)
  for (const ck of customerLedgerEntries) {
    if (!ck || ck.entryType !== 'payment_received' || !inWindow(Number(ck.at || 0))) continue;
    const amt = Math.max(0, Number(ck.amount || 0));
    if (amt <= 0) continue;
    if (ck.method === 'cash') {
      cashSalesInflow += amt;
      pushLedger({
        id: `ck_c_${ck.id}`,
        at: ck.at,
        accountCode: '1010',
        direction: 'in',
        amount: amt,
        category: 'Customer Khata Recovery',
        description: `Khata Jama: ${ck.customerName}${ck.note ? ` — ${ck.note}` : ''}`,
        voucherRef: ck.voucherRef || ck.id,
        by: ck.recordedBy,
      });
    } else {
      digitalSalesInflow += amt;
      pushLedger({
        id: `ck_d_${ck.id}`,
        at: ck.at,
        accountCode: '1020',
        direction: 'in',
        amount: amt,
        category: 'Customer Khata Recovery',
        description: `Online Khata Jama: ${ck.customerName}${ck.note ? ` — ${ck.note}` : ''}`,
        voucherRef: ck.voucherRef || ck.id,
        by: ck.recordedBy,
      });
    }
  }

  // 8. Manual Journal Entries (Cash<->Bank, Owner Capital, Drawings, Custom COA)
  let journalCashDelta = 0;
  let journalBankDelta = 0;
  let ownerCapitalDelta = 0;

  for (const je of journalEntries) {
    if (!je || !inWindow(Number(je.at || je.createdAt || 0))) continue;

    // Multi-line Journal Voucher support (backward-compatible with 2-account JVs)
    if (Array.isArray(je.lines) && je.lines.length > 0) {
      je.lines.forEach((ln, idx) => {
        if (!ln || !ln.accountCode) return;
        const dr = Math.max(0, Number(ln.debit || 0));
        const cr = Math.max(0, Number(ln.credit || 0));
        if (dr <= 0 && cr <= 0) return;
        if (dr > 0) addJournalMap(journalDebitByCode, ln.accountCode, dr);
        if (cr > 0) addJournalMap(journalCreditByCode, ln.accountCode, cr);

        const descTxt = ln.memo ? `${je.description} — ${ln.memo}` : je.description;
        if (ln.accountCode === '1010') {
          if (dr > 0) {
            journalCashDelta += dr;
            pushLedger({
              id: `jv_ml_dr_c_${je.id}_${idx}`,
              at: je.at || je.createdAt,
              accountCode: '1010',
              direction: 'in',
              amount: dr,
              category: `Journal (${je.entryKind})`,
              description: descTxt,
              voucherRef: je.voucherNo,
              by: je.createdBy,
            });
          }
          if (cr > 0) {
            journalCashDelta -= cr;
            pushLedger({
              id: `jv_ml_cr_c_${je.id}_${idx}`,
              at: je.at || je.createdAt,
              accountCode: '1010',
              direction: 'out',
              amount: cr,
              category: `Journal (${je.entryKind})`,
              description: descTxt,
              voucherRef: je.voucherNo,
              by: je.createdBy,
            });
          }
        }
        if (ln.accountCode === '1020') {
          if (dr > 0) {
            journalBankDelta += dr;
            pushLedger({
              id: `jv_ml_dr_b_${je.id}_${idx}`,
              at: je.at || je.createdAt,
              accountCode: '1020',
              direction: 'in',
              amount: dr,
              category: `Journal (${je.entryKind})`,
              description: descTxt,
              voucherRef: je.voucherNo,
              by: je.createdBy,
            });
          }
          if (cr > 0) {
            journalBankDelta -= cr;
            pushLedger({
              id: `jv_ml_cr_b_${je.id}_${idx}`,
              at: je.at || je.createdAt,
              accountCode: '1020',
              direction: 'out',
              amount: cr,
              category: `Journal (${je.entryKind})`,
              description: descTxt,
              voucherRef: je.voucherNo,
              by: je.createdBy,
            });
          }
        }
        if (ln.accountCode === '3010') {
          ownerCapitalDelta += cr - dr;
        }
      });
      continue;
    }

    const amt = Number(je.amount || 0);
    if (amt <= 0) continue;

    addJournalMap(journalDebitByCode, je.debitAccountCode, amt);
    addJournalMap(journalCreditByCode, je.creditAccountCode, amt);

    if (je.debitAccountCode === '1010') {
      journalCashDelta += amt;
      pushLedger({
        id: `jv_dr_c_${je.id}`,
        at: je.at || je.createdAt,
        accountCode: '1010',
        direction: 'in',
        amount: amt,
        category: `Journal (${je.entryKind})`,
        description: `${je.description} [Cr: ${je.creditAccountName}]`,
        voucherRef: je.voucherNo,
        by: je.createdBy,
      });
    }
    if (je.creditAccountCode === '1010') {
      journalCashDelta -= amt;
      pushLedger({
        id: `jv_cr_c_${je.id}`,
        at: je.at || je.createdAt,
        accountCode: '1010',
        direction: 'out',
        amount: amt,
        category: `Journal (${je.entryKind})`,
        description: `${je.description} [Dr: ${je.debitAccountName}]`,
        voucherRef: je.voucherNo,
        by: je.createdBy,
      });
    }
    if (je.debitAccountCode === '1020') {
      journalBankDelta += amt;
      pushLedger({
        id: `jv_dr_d_${je.id}`,
        at: je.at || je.createdAt,
        accountCode: '1020',
        direction: 'in',
        amount: amt,
        category: `Journal (${je.entryKind})`,
        description: `${je.description} [Cr: ${je.creditAccountName}]`,
        voucherRef: je.voucherNo,
        by: je.createdBy,
      });
    }
    if (je.creditAccountCode === '1020') {
      journalBankDelta -= amt;
      pushLedger({
        id: `jv_cr_d_${je.id}`,
        at: je.at || je.createdAt,
        accountCode: '1020',
        direction: 'out',
        amount: amt,
        category: `Journal (${je.entryKind})`,
        description: `${je.description} [Dr: ${je.debitAccountName}]`,
        voucherRef: je.voucherNo,
        by: je.createdBy,
      });
    }
    if (je.creditAccountCode === '3010') ownerCapitalDelta += amt;
    if (je.debitAccountCode === '3010') ownerCapitalDelta -= amt;
  }

  // 9. COGS, Breakage, Assets, Inventory, Payables
  let cogs = 0;
  for (const po of purchaseOrders) {
    if (!po || po.status === 'cancelled' || po.supplierType === 'assets') continue;
    if (inWindow(Number(po.orderDate || po.createdAt || 0))) {
      cogs += Number(po.totalAmount || 0);
    }
  }

  let breakageLoss = 0;
  for (const dmg of damageRecords) {
    if (!dmg) continue;
    if (inWindow(Number(dmg.incidentDate || dmg.createdAt || 0))) {
      breakageLoss += Number(dmg.netLoss !== undefined ? dmg.netLoss : (dmg.totalLoss || 0) - (dmg.amountRecovered || 0));
    }
  }

  const inventoryValuation = inventory.reduce(
    (sum, item) => sum + Math.max(0, Number(item?.stock || 0)) * Math.max(0, Number(item?.costPerUnit || 0)),
    0
  );
  const registeredAssetsValue = assets.reduce(
    (sum, a) => sum + Math.max(0, Number(a?.currentValue ?? a?.totalCost ?? 0)),
    0
  );
  const fixedAndCapexAssets = registeredAssetsValue + capexOutflow;
  const supplierPayables = suppliers.reduce((sum, s) => sum + Math.max(0, Number(s?.currentBalance || 0)), 0);

  // Final Cash & Bank Balances
  const cashInHand =
    totalShiftFloatSeed +
    cashSalesInflow +
    refCollectedCash +
    playlandCashIn +
    advanceRepayCashIn -
    returnsCashOut -
    expenseCashOut -
    unlinkedPayrollCashOut -
    unlinkedSupCashOut +
    journalCashDelta;

  const bankAndDigital =
    digitalSalesInflow +
    refCollectedDigital +
    playlandDigitalIn +
    advanceRepayDigitalIn -
    returnsDigitalOut -
    expenseDigitalOut -
    unlinkedPayrollDigitalOut -
    unlinkedSupDigitalOut +
    journalBankDelta;

  const netRevenue = foodRevenue + playlandRevenue - returnsAndVoidAdjustments;
  const grossProfit = netRevenue - cogs;
  const netOperatingProfit = grossProfit - opexTotal - breakageLoss;
  const ownerCapitalNet = totalShiftFloatSeed + ownerCapitalDelta;

  const totalAssets =
    cashInHand +
    bankAndDigital +
    accountsReceivableRef +
    staffAdvancesReceivable +
    inventoryValuation +
    fixedAndCapexAssets;
  const totalLiabilities = supplierPayables;
  const totalEquity = ownerCapitalNet + netOperatingProfit;

  // Build Full COA Table Rows
  const coaRows: ComputedChartAccountRow[] = [];
  for (const def of SYSTEM_COA_DEFINITIONS) {
    const jDr = journalDebitByCode.get(def.code) || 0;
    const jCr = journalCreditByCode.get(def.code) || 0;
    let bal = 0;
    let drAct = jDr;
    let crAct = jCr;

    switch (def.code) {
      case '1010':
        bal = cashInHand;
        drAct += totalShiftFloatSeed + cashSalesInflow + refCollectedCash + playlandCashIn + advanceRepayCashIn;
        crAct += returnsCashOut + expenseCashOut + unlinkedPayrollCashOut + unlinkedSupCashOut;
        break;
      case '1020':
        bal = bankAndDigital;
        drAct += digitalSalesInflow + refCollectedDigital + playlandDigitalIn + advanceRepayDigitalIn;
        crAct += returnsDigitalOut + expenseDigitalOut + unlinkedPayrollDigitalOut + unlinkedSupDigitalOut;
        break;
      case '1110':
        bal = accountsReceivableRef + (jDr - jCr);
        drAct += accountsReceivableRef;
        break;
      case '1120':
        bal = staffAdvancesReceivable + (jDr - jCr);
        drAct += staffAdvancesReceivable;
        break;
      case '1210':
        bal = inventoryValuation + (jDr - jCr);
        drAct += inventoryValuation;
        break;
      case '1310':
        bal = fixedAndCapexAssets + (jDr - jCr);
        drAct += fixedAndCapexAssets;
        break;
      case '2010':
        bal = supplierPayables + (jCr - jDr);
        crAct += supplierPayables;
        break;
      case '3010':
        bal = ownerCapitalNet;
        crAct += totalShiftFloatSeed;
        break;
      case '3020':
        bal = netOperatingProfit + (jCr - jDr);
        if (netOperatingProfit >= 0) crAct += netOperatingProfit;
        else drAct += Math.abs(netOperatingProfit);
        break;
      case '4010':
        bal = foodRevenue + (jCr - jDr);
        crAct += foodRevenue;
        break;
      case '4020':
        bal = playlandRevenue + (jCr - jDr);
        crAct += playlandRevenue;
        break;
      case '4910':
        bal = returnsAndVoidAdjustments + (jDr - jCr);
        drAct += returnsAndVoidAdjustments;
        break;
      case '5010':
        bal = cogs + (jDr - jCr);
        drAct += cogs;
        break;
      case '5100':
        bal = opexTotal + (jDr - jCr);
        drAct += opexTotal;
        break;
      case '5200':
        bal = breakageLoss + (jDr - jCr);
        drAct += breakageLoss;
        break;
    }

    coaRows.push({
      ...def,
      debitActivity: Math.round(drAct),
      creditActivity: Math.round(crAct),
      balance: Math.round(bal),
    });
  }

  // Dynamic Expense Sub-Head COA Accounts (5101, 5102, ...)
  const sortedCats = Array.from(opexCatMap.entries()).sort((a, b) => b[1] - a[1]);
  sortedCats.forEach(([catName, catAmt], idx) => {
    const code = `51${String(idx + 1).padStart(2, '0')}`;
    const jDr = journalDebitByCode.get(code) || 0;
    const jCr = journalCreditByCode.get(code) || 0;
    coaRows.push({
      code,
      name: catName,
      urduName: 'اخراجات ہیڈ',
      accountClass: 'expense',
      subGroup: 'Expense Head (OpEx)',
      normalSide: 'debit',
      debitActivity: Math.round(catAmt + jDr),
      creditActivity: Math.round(jCr),
      balance: Math.round(catAmt + jDr - jCr),
      isSystem: true,
      description: `Expense Account Head for ${catName}`,
    });
  });

  // Custom Admin-Defined COA Accounts
  for (const ca of customChartAccounts) {
    if (!ca || ca.isActive === false) continue;
    const jDr = journalDebitByCode.get(ca.code) || 0;
    const jCr = journalCreditByCode.get(ca.code) || 0;
    const open = Number(ca.openingBalance || 0);
    const bal = ca.normalSide === 'debit' ? open + jDr - jCr : open + jCr - jDr;
    coaRows.push({
      code: ca.code,
      name: ca.name,
      urduName: ca.urduName || 'کسٹم اکاؤنٹ',
      accountClass: ca.accountClass,
      subGroup: ca.subGroup || 'Custom Account',
      normalSide: ca.normalSide,
      debitActivity: Math.round((ca.normalSide === 'debit' ? open : 0) + jDr),
      creditActivity: Math.round((ca.normalSide === 'credit' ? open : 0) + jCr),
      balance: Math.round(bal),
      isSystem: false,
      customId: ca.id,
      description: ca.description,
    });
  }

  coaRows.sort((a, b) => a.code.localeCompare(b.code));

  const byClass: AccountingSnapshot['byClass'] = {
    asset: coaRows.filter((r) => r.accountClass === 'asset'),
    liability: coaRows.filter((r) => r.accountClass === 'liability'),
    equity: coaRows.filter((r) => r.accountClass === 'equity'),
    revenue: coaRows.filter((r) => r.accountClass === 'revenue'),
    expense: coaRows.filter((r) => r.accountClass === 'expense'),
  };

  // Compute Trial Balance across non-duplicate primary accounts (exclude 5101..51XX sub-heads & 3020 summary from double-sum!)
  const primaryRowsForTb = coaRows.filter(
    (r) => !/^51\d{2}$/.test(r.code) && r.code !== '3020'
  );
  let tbDebits = 0;
  let tbCredits = 0;
  for (const r of primaryRowsForTb) {
    if (r.normalSide === 'debit') {
      if (r.balance >= 0) tbDebits += r.balance;
      else tbCredits += Math.abs(r.balance);
    } else {
      if (r.balance >= 0) tbCredits += r.balance;
      else tbDebits += Math.abs(r.balance);
    }
  }

  cashBankLedger.sort((a, b) => b.at - a.at);

  return {
    coaRows,
    byClass,
    trialBalance: {
      totalDebits: Math.round(tbDebits),
      totalCredits: Math.round(tbCredits),
      difference: Math.round(Math.abs(tbDebits - tbCredits)),
      isBalanced: Math.abs(tbDebits - tbCredits) <= 50,
    },
    balances: {
      cashInHand: Math.round(cashInHand),
      bankAndDigital: Math.round(bankAndDigital),
      liquidFunds: Math.round(cashInHand + bankAndDigital),
      accountsReceivableRef: Math.round(accountsReceivableRef),
      staffAdvancesReceivable: Math.round(staffAdvancesReceivable),
      inventoryValuation: Math.round(inventoryValuation),
      fixedAndCapexAssets: Math.round(fixedAndCapexAssets),
      totalAssets: Math.round(totalAssets),
      supplierPayables: Math.round(supplierPayables),
      totalLiabilities: Math.round(totalLiabilities),
      ownerCapitalNet: Math.round(ownerCapitalNet),
      netProfit: Math.round(netOperatingProfit),
      totalEquity: Math.round(totalEquity),
    },
    pnl: {
      foodRevenue: Math.round(foodRevenue),
      playlandRevenue: Math.round(playlandRevenue),
      returnsAndVoidAdjustments: Math.round(returnsAndVoidAdjustments),
      netRevenue: Math.round(netRevenue),
      cogs: Math.round(cogs),
      grossProfit: Math.round(grossProfit),
      opexTotal: Math.round(opexTotal),
      payrollAndAdvancesExpense: Math.round(payrollAndAdvancesExpense),
      breakageLoss: Math.round(breakageLoss),
      netOperatingProfit: Math.round(netOperatingProfit),
      capexOutflow: Math.round(capexOutflow),
      opexByCategory: sortedCats.map(([category, amount]) => ({ category, amount: Math.round(amount) })),
    },
    cashBankLedger,
  };
}
