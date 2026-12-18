import { extractMerchantKey, normalizeText } from './classifier.js';
import {
  getElapsedDaysInRange,
  getPreviousComparisonRange,
  getTodayInSaoPaulo,
  shiftYearMonth,
} from './date.js';
import type {
  BudgetStatus,
  Category,
  CategoryBreakdown,
  MerchantSummary,
  PaginatedTransactions,
  RecurringExpenseItem,
  RecurringExpensesReport,
  SpendingSummary,
  Transaction,
  TransactionFilters,
  TransactionListItem,
} from './types.js';

const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 50;

/**
 * Rounds a monetary number to 2 decimal places (cents) to avoid IEEE-754 floating-point drift.
 */
export function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function computeNetSpent(transactions: Transaction[]): number {
  let expenseSum = 0;
  let refundSum = 0;

  for (const tx of transactions) {
    if (tx.isIgnored) continue;
    if (tx.isRefund) {
      refundSum += tx.amount;
    } else if (tx.type === 'expense') {
      expenseSum += tx.amount;
    }
  }

  return Math.max(0, roundCurrency(expenseSum - refundSum));
}

function resolveBudgetStatus(
  totalSpent: number,
  monthlyBudget?: number
): { monthlyBudget?: number; usagePct?: number; budgetStatus: BudgetStatus } {
  if (monthlyBudget === undefined || monthlyBudget <= 0) {
    return {
      monthlyBudget: undefined,
      usagePct: undefined,
      budgetStatus: 'unbudgeted',
    };
  }

  const usagePct = roundCurrency((totalSpent / monthlyBudget) * 100);
  let budgetStatus: BudgetStatus = 'ok';
  if (usagePct > 100) {
    budgetStatus = 'exceeded';
  } else if (usagePct >= 80) {
    budgetStatus = 'warning';
  }

  return {
    monthlyBudget,
    usagePct,
    budgetStatus,
  };
}

function cleanMerchantDisplayName(description: string): string {
  const cleaned = description
    .replace(/^(estorno|pix enviado|pix recebido|pix)\s*[-•:]\s*/i, '')
    .trim();
  return cleaned || description.trim();
}

export function sortTransactionsDesc(transactions: Transaction[]): Transaction[] {
  return [...transactions].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    if (a.createdAt !== b.createdAt) return b.createdAt.localeCompare(a.createdAt);
    return b.id.localeCompare(a.id);
  });
}

/**
 * Computes spending summary, category budget status, top merchants, pace vs previous period,
 * and review/reconciliation queue counts while preserving Kashi accounting invariants.
 */
export function computeSpendingSummary(
  transactions: Transaction[],
  categories: Category[],
  period: { startDate: string; endDate: string },
  previousTransactions: Transaction[],
  now?: Date
): SpendingSummary {
  const periodTxs = transactions.filter(
    (tx) => tx.date >= period.startDate && tx.date <= period.endDate
  );
  const activeTxs = periodTxs.filter((tx) => !tx.isIgnored);

  const elapsedDays = getElapsedDaysInRange(period.startDate, period.endDate, now);

  let expenseSum = 0;
  let refundSum = 0;
  let incomeSum = 0;

  for (const tx of activeTxs) {
    if (tx.isRefund) {
      refundSum += tx.amount;
    } else if (tx.type === 'expense') {
      expenseSum += tx.amount;
    } else {
      incomeSum += tx.amount;
    }
  }

  const totalSpent = Math.max(0, roundCurrency(expenseSum - refundSum));
  const totalIncome = roundCurrency(incomeSum);
  const balance = roundCurrency(totalIncome - totalSpent);
  const dailyAverage = roundCurrency(totalSpent / Math.max(1, elapsedDays));

  const previousRange = getPreviousComparisonRange(
    period.startDate,
    period.endDate,
    now
  );
  const prevWindowTxs = previousTransactions.filter(
    (tx) =>
      tx.date >= previousRange.startDate && tx.date <= previousRange.endDate
  );
  const prevFullTxs = previousTransactions.filter(
    (tx) =>
      tx.date >= previousRange.fullStartDate &&
      tx.date <= previousRange.fullEndDate
  );
  const previousTotalSpent = computeNetSpent(prevWindowTxs);
  const previousFullPeriodTotalSpent = computeNetSpent(prevFullTxs);
  const deltaAmount = roundCurrency(totalSpent - previousTotalSpent);
  const deltaPct =
    previousTotalSpent > 0
      ? roundCurrency(((totalSpent - previousTotalSpent) / previousTotalSpent) * 100)
      : null;

  const categoryMap = new Map<string, Category>();
  for (const cat of categories) {
    categoryMap.set(cat.id, cat);
  }

  const breakdownAcc = new Map<
    string,
    {
      category: Category;
      expenseSum: number;
      refundSum: number;
      transactionCount: number;
    }
  >();

  for (const tx of activeTxs) {
    if (tx.type !== 'expense' && !tx.isRefund) continue;
    const cat = categoryMap.get(tx.categoryId) ?? {
      id: tx.categoryId,
      name: 'Outros',
      type: 'expense' as const,
      color: '#94a3b8',
      icon: 'LayoutGrid',
    };

    const existing = breakdownAcc.get(cat.id) ?? {
      category: cat,
      expenseSum: 0,
      refundSum: 0,
      transactionCount: 0,
    };

    if (tx.isRefund) {
      existing.refundSum += tx.amount;
    } else {
      existing.expenseSum += tx.amount;
      existing.transactionCount += 1;
    }

    breakdownAcc.set(cat.id, existing);
  }

  const categoryBreakdowns: CategoryBreakdown[] = Array.from(breakdownAcc.values())
    .map((entry) => {
      const catSpent = Math.max(
        0,
        roundCurrency(entry.expenseSum - entry.refundSum)
      );
      const budget = resolveBudgetStatus(catSpent, entry.category.monthlyBudget);
      return {
        categoryId: entry.category.id,
        categoryName: entry.category.name,
        type: entry.category.type,
        totalSpent: catSpent,
        transactionCount: entry.transactionCount,
        monthlyBudget: budget.monthlyBudget,
        usagePct: budget.usagePct,
        budgetStatus: budget.budgetStatus,
      };
    })
    .sort((a, b) => {
      if (b.totalSpent !== a.totalSpent) return b.totalSpent - a.totalSpent;
      return a.categoryName.localeCompare(b.categoryName);
    });

  const merchantAcc = new Map<
    string,
    {
      merchantKey: string;
      displayName: string;
      hasExpenseDisplay: boolean;
      expenseSum: number;
      refundSum: number;
      transactionCount: number;
    }
  >();

  for (const tx of activeTxs) {
    if (tx.type !== 'expense' && !tx.isRefund) continue;
    const merchantKey = extractMerchantKey(tx.description) || normalizeText(tx.description);
    if (!merchantKey) continue;

    const existing = merchantAcc.get(merchantKey) ?? {
      merchantKey,
      displayName: cleanMerchantDisplayName(tx.description),
      hasExpenseDisplay: !tx.isRefund,
      expenseSum: 0,
      refundSum: 0,
      transactionCount: 0,
    };

    if (tx.isRefund) {
      existing.refundSum += tx.amount;
    } else {
      if (!existing.hasExpenseDisplay) {
        existing.displayName = cleanMerchantDisplayName(tx.description);
        existing.hasExpenseDisplay = true;
      }
      existing.expenseSum += tx.amount;
      existing.transactionCount += 1;
    }

    merchantAcc.set(merchantKey, existing);
  }

  const topMerchants: MerchantSummary[] = Array.from(merchantAcc.values())
    .map((entry) => ({
      merchantKey: entry.merchantKey,
      displayName: entry.displayName,
      totalSpent: Math.max(0, roundCurrency(entry.expenseSum - entry.refundSum)),
      transactionCount: entry.transactionCount,
    }))
    .filter((m) => m.totalSpent > 0)
    .sort((a, b) => {
      if (b.totalSpent !== a.totalSpent) return b.totalSpent - a.totalSpent;
      return a.merchantKey.localeCompare(b.merchantKey);
    })
    .slice(0, 5);

  let expensesCount = 0;
  let incomesCount = 0;
  let refundsCount = 0;
  let ignoredCount = 0;
  let pendingReviewCount = 0;
  let unreconciledCount = 0;

  for (const tx of periodTxs) {
    if (tx.isIgnored) {
      ignoredCount += 1;
      continue;
    }
    if (tx.isRefund) {
      refundsCount += 1;
    } else if (tx.type === 'expense') {
      expensesCount += 1;
    } else {
      incomesCount += 1;
    }
    if (tx.pendingCategoryConfirmation) {
      pendingReviewCount += 1;
    }
    if (!tx.reconciled) {
      unreconciledCount += 1;
    }
  }

  return {
    period: {
      startDate: period.startDate,
      endDate: period.endDate,
      elapsedDays,
    },
    totals: {
      totalSpent,
      totalIncome,
      balance,
      dailyAverage,
    },
    pace: {
      comparisonWindow: previousRange.comparisonWindow,
      previousStartDate: previousRange.startDate,
      previousEndDate: previousRange.endDate,
      previousTotalSpent,
      previousFullPeriodTotalSpent,
      deltaAmount,
      deltaPct,
    },
    categories: categoryBreakdowns,
    topMerchants,
    counts: {
      total: periodTxs.length,
      expenses: expensesCount,
      incomes: incomesCount,
      refunds: refundsCount,
      ignored: ignoredCount,
      pendingReview: pendingReviewCount,
      unreconciled: unreconciledCount,
    },
  };
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Detects recurring expenses across the last `monthsBack` months:
 * - Excludes ignored transactions and refunds.
 * - Includes items explicitly marked `isRecurring === true` OR candidates whose
 *   `extractMerchantKey` appears in >= 2 distinct YYYY-MM months with amounts
 *   within 15% of the median.
 */
export function detectRecurringExpenses(
  transactions: Transaction[],
  categories: Category[],
  monthsBack = 3
): RecurringExpensesReport {
  const monthsAnalyzed = Math.max(1, Math.floor(monthsBack));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  const eligibleBase = transactions.filter(
    (tx) => !tx.isIgnored && !tx.isRefund && tx.type === 'expense'
  );

  if (eligibleBase.length === 0) {
    return {
      monthsAnalyzed,
      estimatedMonthlyTotal: 0,
      items: [],
    };
  }

  let anchorYm = getTodayInSaoPaulo().slice(0, 7);
  let maxTxYm = '';
  for (const tx of eligibleBase) {
    const ym = tx.date.slice(0, 7);
    if (ym > maxTxYm) {
      maxTxYm = ym;
    }
  }
  if (maxTxYm) {
    anchorYm = maxTxYm;
  }

  const minYm = shiftYearMonth(anchorYm, -(monthsAnalyzed - 1));
  const windowed = eligibleBase.filter((tx) => tx.date.slice(0, 7) >= minYm);

  const groups = new Map<string, Transaction[]>();
  for (const tx of windowed) {
    const key = extractMerchantKey(tx.description) || normalizeText(tx.description);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(tx);
    groups.set(key, list);
  }

  const items: RecurringExpenseItem[] = [];

  for (const [merchantKey, group] of groups.entries()) {
    const sorted = sortTransactionsDesc(group);
    const latest = sorted[0];
    const distinctMonths = new Set(sorted.map((tx) => tx.date.slice(0, 7))).size;
    const explicitlyMarked = sorted.some((tx) => Boolean(tx.isRecurring));

    const amounts = sorted.map((tx) => tx.amount);
    const median = computeMedian(amounts);
    const consistentAmounts =
      median > 0 && amounts.every((amt) => Math.abs(amt - median) / median <= 0.15);

    if (!explicitlyMarked && !(distinctMonths >= 2 && consistentAmounts)) {
      continue;
    }

    const category = categoryMap.get(latest.categoryId);
    items.push({
      merchantKey,
      description: latest.description,
      categoryId: latest.categoryId,
      categoryName: category?.name ?? 'Outros',
      estimatedAmount: roundCurrency(median),
      occurrences: sorted.length,
      distinctMonths,
      lastDate: latest.date,
      explicitlyMarked,
      sourceApp: latest.sourceApp,
    });
  }

  items.sort((a, b) => {
    if (b.estimatedAmount !== a.estimatedAmount) {
      return b.estimatedAmount - a.estimatedAmount;
    }
    if (b.occurrences !== a.occurrences) {
      return b.occurrences - a.occurrences;
    }
    return a.description.localeCompare(b.description);
  });

  const estimatedMonthlyTotal = roundCurrency(
    items.reduce((sum, item) => sum + item.estimatedAmount, 0)
  );

  return {
    monthsAnalyzed,
    estimatedMonthlyTotal,
    items,
  };
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

function decodeCursor(cursor?: string): number {
  if (!cursor) return 0;
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded) as { offset?: unknown };
    if (
      typeof parsed.offset === 'number' &&
      Number.isInteger(parsed.offset) &&
      parsed.offset >= 0
    ) {
      return parsed.offset;
    }
  } catch {
    // Fall through to error
  }
  throw new Error('Invalid pagination cursor.');
}

/**
 * Filters, sorts (date desc, createdAt desc, id desc), and cursor-paginates transactions.
 */
export function filterAndPaginateTransactions(
  transactions: Transaction[],
  categories: Category[],
  filters?: TransactionFilters
): PaginatedTransactions {
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const normalizedCategoryFilter = filters?.category
    ? normalizeText(filters.category)
    : '';
  const normalizedSearch = filters?.search ? normalizeText(filters.search) : '';
  const rawSearchLower = filters?.search ? filters.search.trim().toLowerCase() : '';
  const normalizedSourceApp = filters?.sourceApp
    ? normalizeText(filters.sourceApp)
    : '';

  const includeIgnored =
    filters?.includeIgnored ??
    (filters?.queue === 'pending_review' || filters?.queue === 'unreconciled');

  const filtered = transactions.filter((tx) => {
    if (!includeIgnored && tx.isIgnored) return false;
    if (filters?.startDate && tx.date < filters.startDate) return false;
    if (filters?.endDate && tx.date > filters.endDate) return false;
    if (filters?.type && tx.type !== filters.type) return false;

    if (filters?.category) {
      const cat = categoryById.get(tx.categoryId);
      const matchesId = tx.categoryId === filters.category;
      const matchesName =
        cat !== undefined &&
        normalizedCategoryFilter.length > 0 &&
        normalizeText(cat.name) === normalizedCategoryFilter;
      if (!matchesId && !matchesName) return false;
    }

    if (filters?.source && tx.source !== filters.source) return false;

    if (normalizedSourceApp) {
      const normApp = normalizeText(tx.sourceApp ?? '');
      if (!normApp.includes(normalizedSourceApp)) return false;
    }

    if (filters?.queue === 'pending_review' && !tx.pendingCategoryConfirmation) {
      return false;
    }
    if (filters?.queue === 'unreconciled' && Boolean(tx.reconciled)) {
      return false;
    }

    if (filters?.minAmount !== undefined && tx.amount < filters.minAmount) {
      return false;
    }
    if (filters?.maxAmount !== undefined && tx.amount > filters.maxAmount) {
      return false;
    }

    if (filters?.search && filters.search.trim().length > 0) {
      if (normalizedSearch.length > 0) {
        const descMatch = normalizeText(tx.description).includes(normalizedSearch);
        const noteMatch = tx.note
          ? normalizeText(tx.note).includes(normalizedSearch)
          : false;
        const appMatch = tx.sourceApp
          ? normalizeText(tx.sourceApp).includes(normalizedSearch)
          : false;
        if (!descMatch && !noteMatch && !appMatch) return false;
      } else {
        const haystack = [tx.description, tx.note ?? '', tx.sourceApp ?? '']
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(rawSearchLower)) return false;
      }
    }

    return true;
  });

  const sorted = sortTransactionsDesc(filtered);
  const limit = Math.min(
    MAX_PAGE_LIMIT,
    Math.max(1, Math.floor(filters?.limit ?? DEFAULT_PAGE_LIMIT))
  );
  const offset = decodeCursor(filters?.cursor);
  const pageSlice = sorted.slice(offset, offset + limit);
  const nextOffset = offset + pageSlice.length;
  const hasMore = nextOffset < sorted.length;

  const items: TransactionListItem[] = pageSlice.map((tx) => {
    const category = categoryById.get(tx.categoryId);
    const item: TransactionListItem = {
      id: tx.id,
      externalId: tx.externalId,
      description: tx.description,
      amount: tx.amount,
      type: tx.type,
      categoryId: tx.categoryId,
      categoryName: category?.name ?? 'Outros',
      pendingCategoryConfirmation: tx.pendingCategoryConfirmation,
      source: tx.source,
      sourceApp: tx.sourceApp,
      note: tx.note,
      isRecurring: Boolean(tx.isRecurring),
      isIgnored: Boolean(tx.isIgnored),
      isRefund: Boolean(tx.isRefund),
      reconciled: Boolean(tx.reconciled),
      date: tx.date,
      createdAt: tx.createdAt,
    };

    if (filters?.includeRawNotification && tx.rawNotification !== undefined) {
      item.rawNotification = tx.rawNotification;
    }

    return item;
  });

  return {
    items,
    totalCount: sorted.length,
    limit,
    nextCursor: hasMore ? encodeCursor(nextOffset) : null,
    hasMore,
  };
}
