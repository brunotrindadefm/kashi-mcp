import { describe, expect, it } from 'vitest';
import { DEMO_CATEGORIES, DemoRepository } from '../src/data/demoRepo.js';
import {
  computeSpendingSummary,
  detectRecurringExpenses,
  filterAndPaginateTransactions,
  roundCurrency,
} from '../src/domain/accounting.js';
import {
  getCurrentMonthRange,
  getElapsedDaysInRange,
  getMonthRange,
  getPreviousComparisonRange,
  getPreviousPeriodRange,
  getTodayInSaoPaulo,
  isValidIsoDate,
  TIMEZONE,
} from '../src/domain/date.js';
import type { Transaction } from '../src/domain/types.js';

function makeTx(overrides: Partial<Transaction> & { id: string }): Transaction {
  return {
    description: 'Compra Teste',
    amount: 100,
    type: 'expense',
    categoryId: 'cat-food',
    pendingCategoryConfirmation: false,
    source: 'notification',
    sourceApp: 'Nubank',
    reconciled: true,
    date: '2026-03-10',
    createdAt: '2026-03-10T12:00:00.000Z',
    ...overrides,
  };
}

describe('domain/date', () => {
  it('uses America/Sao_Paulo timezone and handles UTC midnight rollover', () => {
    expect(TIMEZONE).toBe('America/Sao_Paulo');
    // 2026-03-15 02:00 UTC is 2026-03-14 23:00 BRT (UTC-3)
    const lateNightUtc = new Date('2026-03-15T02:00:00.000Z');
    expect(getTodayInSaoPaulo(lateNightUtc)).toBe('2026-03-14');
    expect(getCurrentMonthRange(new Date('2026-03-01T02:00:00.000Z'))).toEqual({
      startDate: '2026-02-01',
      endDate: '2026-02-28',
    });
  });

  it('validates strict calendar ISO dates', () => {
    expect(isValidIsoDate('2026-03-15')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2025-02-29')).toBe(false);
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-00-10')).toBe(false);
    expect(isValidIsoDate('2026-3-1')).toBe(false);
  });

  it('computes month ranges and previous period ranges accurately', () => {
    expect(getMonthRange('2024-02')).toEqual({
      startDate: '2024-02-01',
      endDate: '2024-02-29',
    });
    expect(() => getMonthRange('2026-13')).toThrow();

    // Full calendar month -> previous calendar month (including year boundary)
    expect(getPreviousPeriodRange('2026-03-01', '2026-03-31')).toEqual({
      startDate: '2026-02-01',
      endDate: '2026-02-28',
    });
    expect(getPreviousPeriodRange('2026-01-01', '2026-01-31')).toEqual({
      startDate: '2025-12-01',
      endDate: '2025-12-31',
    });

    // Partial custom range (10 days: Mar 10..19 -> Feb 28..Mar 09)
    expect(getPreviousPeriodRange('2026-03-10', '2026-03-19')).toEqual({
      startDate: '2026-02-28',
      endDate: '2026-03-09',
    });
  });

  it('computes elapsed days for in-progress, past, and future ranges', () => {
    const todayNoonUtc = new Date('2026-03-10T15:00:00.000Z');
    expect(getElapsedDaysInRange('2026-03-01', '2026-03-31', todayNoonUtc)).toBe(10);
    expect(getElapsedDaysInRange('2026-02-01', '2026-02-28', todayNoonUtc)).toBe(28);
    expect(getElapsedDaysInRange('2026-04-01', '2026-04-30', todayNoonUtc)).toBe(1);

    // MTD comparison aligns elapsed days and clamps to previous month's end date
    expect(
      getPreviousComparisonRange('2026-03-01', '2026-03-31', todayNoonUtc)
    ).toEqual({
      comparisonWindow: 'mtd',
      startDate: '2026-02-01',
      endDate: '2026-02-10',
      fullStartDate: '2026-02-01',
      fullEndDate: '2026-02-28',
    });
    expect(
      getPreviousComparisonRange(
        '2026-03-01',
        '2026-03-31',
        new Date('2026-03-30T15:00:00.000Z')
      )
    ).toEqual({
      comparisonWindow: 'mtd',
      startDate: '2026-02-01',
      endDate: '2026-02-28',
      fullStartDate: '2026-02-01',
      fullEndDate: '2026-02-28',
    });
    expect(
      getPreviousComparisonRange('2026-02-01', '2026-02-28', todayNoonUtc)
    ).toEqual({
      comparisonWindow: 'full_period',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      fullStartDate: '2026-01-01',
      fullEndDate: '2026-01-31',
    });
  });
});

describe('domain/accounting', () => {
  it('rounds currency cleanly without float drift including negative and zero values', () => {
    expect(roundCurrency(19.99 + 0.01)).toBe(20);
    expect(roundCurrency(1.005)).toBe(1.01);
    expect(roundCurrency(-1.005)).toBe(-1.01);
    expect(Object.is(roundCurrency(-0.001), 0)).toBe(true);
    expect(Object.is(roundCurrency(-0), 0)).toBe(true);
  });

  it('computes spending summary preserving ignored, refund, budget, merchant, and pace invariants', () => {
    const txs: Transaction[] = [
      // Outside period
      makeTx({ id: 'out-1', date: '2026-02-28', amount: 999 }),
      // Income
      makeTx({
        id: 'inc-1',
        type: 'income',
        categoryId: 'cat-income',
        description: 'Salário',
        amount: 5000,
        date: '2026-03-05',
      }),
      // Ignored bill payment (should NOT affect totals, breakdowns, merchants, or pace)
      makeTx({
        id: 'ign-1',
        type: 'expense',
        categoryId: 'cat-other',
        description: 'Pagamento da fatura',
        amount: 2000,
        isIgnored: true,
        date: '2026-03-08',
      }),
      // Comida expenses + refund (budget: 1200 -> 960 = 80% warning)
      makeTx({
        id: 'exp-food-1',
        categoryId: 'cat-food',
        description: 'iFood *Burger King',
        amount: 1000,
        date: '2026-03-06',
        pendingCategoryConfirmation: true,
        reconciled: false,
      }),
      makeTx({
        id: 'ref-food-1',
        type: 'income',
        isRefund: true,
        categoryId: 'cat-food',
        description: 'Estorno - iFood *Burger King',
        amount: 40,
        date: '2026-03-07',
      }),
      // Assinaturas exceeded (budget: 350 -> 400 = 114.29% exceeded)
      makeTx({
        id: 'exp-sub-1',
        categoryId: 'cat-subscriptions',
        description: 'Adobe Creative Cloud',
        amount: 400,
        date: '2026-03-09',
      }),
      // Transporte ok (budget: 600 -> 100 = 16.67% ok)
      makeTx({
        id: 'exp-tr-1',
        categoryId: 'cat-transport',
        description: 'Uber *Trip',
        amount: 100,
        date: '2026-03-10',
      }),
      // Moradia unbudgeted
      makeTx({
        id: 'exp-mor-1',
        categoryId: 'cat-housing',
        description: 'Vivo Fibra',
        amount: 120,
        date: '2026-03-10',
      }),
    ];

    const prevTxs: Transaction[] = [
      makeTx({ id: 'prev-1', amount: 1000, date: '2026-02-10' }),
      makeTx({ id: 'prev-out-of-range', amount: 7777, date: '2026-01-31' }),
      makeTx({ id: 'prev-ign', amount: 5000, date: '2026-02-12', isIgnored: true }),
    ];

    const now = new Date('2026-03-10T15:00:00.000Z');
    const summary = computeSpendingSummary(
      txs,
      DEMO_CATEGORIES,
      { startDate: '2026-03-01', endDate: '2026-03-31' },
      prevTxs,
      now
    );

    // totalSpent = (1000 + 400 + 100 + 120) - 40 = 1580
    expect(summary.totals.totalSpent).toBe(1580);
    expect(summary.totals.totalIncome).toBe(5000);
    expect(summary.totals.balance).toBe(3420);
    expect(summary.period.elapsedDays).toBe(10);
    expect(summary.totals.dailyAverage).toBe(158);

    expect(summary.pace).toEqual({
      comparisonWindow: 'mtd',
      previousStartDate: '2026-02-01',
      previousEndDate: '2026-02-10',
      previousTotalSpent: 1000,
      previousFullPeriodTotalSpent: 1000,
      deltaAmount: 580,
      deltaPct: 58,
    });

    const food = summary.categories.find((c) => c.categoryId === 'cat-food');
    expect(food?.totalSpent).toBe(960);
    expect(food?.usagePct).toBe(80);
    expect(food?.budgetStatus).toBe('warning');

    const subs = summary.categories.find((c) => c.categoryId === 'cat-subscriptions');
    expect(subs?.budgetStatus).toBe('exceeded');

    const transport = summary.categories.find((c) => c.categoryId === 'cat-transport');
    expect(transport?.budgetStatus).toBe('ok');

    const housing = summary.categories.find((c) => c.categoryId === 'cat-housing');
    expect(housing?.budgetStatus).toBe('unbudgeted');
    expect(housing?.usagePct).toBeUndefined();

    // Top merchant: ifood *burger king should have net 960 (1000 - 40)
    expect(summary.topMerchants[0].merchantKey).toBe('ifood *burger king');
    expect(summary.topMerchants[0].totalSpent).toBe(960);

    expect(summary.counts).toEqual({
      total: 7,
      expenses: 4,
      incomes: 1,
      refunds: 1,
      ignored: 1,
      pendingReview: 1,
      unreconciled: 1,
    });
  });

  it('floors spending at 0 and returns null deltaPct when previousTotalSpent is 0', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'ref-only',
        type: 'income',
        isRefund: true,
        amount: 200,
        date: '2026-03-05',
      }),
    ];
    const summary = computeSpendingSummary(
      txs,
      DEMO_CATEGORIES,
      { startDate: '2026-03-01', endDate: '2026-03-31' },
      [],
      new Date('2026-03-10T15:00:00.000Z')
    );

    expect(summary.totals.totalSpent).toBe(0);
    expect(summary.totals.totalIncome).toBe(0);
    expect(summary.pace.deltaPct).toBeNull();
    expect(summary.pace.comparisonWindow).toBe('mtd');
    expect(summary.pace.previousFullPeriodTotalSpent).toBe(0);
  });

  it('aligns mid-month pace to previous MTD while preserving full_period for completed months', () => {
    const currentTxs: Transaction[] = [
      makeTx({ id: 'cur-1', amount: 400, date: '2026-03-05' }),
      makeTx({ id: 'cur-2', amount: 200, date: '2026-03-10' }),
    ];
    const prevTxs: Transaction[] = [
      makeTx({ id: 'prev-early', amount: 500, date: '2026-02-06' }),
      makeTx({ id: 'prev-late', amount: 1500, date: '2026-02-22' }),
    ];

    const midMonthNow = new Date('2026-03-10T15:00:00.000Z');
    const mtdSummary = computeSpendingSummary(
      currentTxs,
      DEMO_CATEGORIES,
      { startDate: '2026-03-01', endDate: '2026-03-31' },
      prevTxs,
      midMonthNow
    );

    expect(mtdSummary.pace).toEqual({
      comparisonWindow: 'mtd',
      previousStartDate: '2026-02-01',
      previousEndDate: '2026-02-10',
      previousTotalSpent: 500,
      previousFullPeriodTotalSpent: 2000,
      deltaAmount: 100,
      deltaPct: 20,
    });

    const pastMonthNow = new Date('2026-04-05T15:00:00.000Z');
    const fullSummary = computeSpendingSummary(
      currentTxs,
      DEMO_CATEGORIES,
      { startDate: '2026-03-01', endDate: '2026-03-31' },
      prevTxs,
      pastMonthNow
    );

    expect(fullSummary.pace).toEqual({
      comparisonWindow: 'full_period',
      previousStartDate: '2026-02-01',
      previousEndDate: '2026-02-28',
      previousTotalSpent: 2000,
      previousFullPeriodTotalSpent: 2000,
      deltaAmount: -1400,
      deltaPct: -70,
    });
  });

  it('detects recurring expenses from explicit flags and multi-month consistent amounts', () => {
    const txs: Transaction[] = [
      // Explicitly marked single-month
      makeTx({
        id: 'rec-1',
        description: 'iCloud+',
        categoryId: 'cat-subscriptions',
        amount: 14.9,
        isRecurring: true,
        date: '2026-03-05',
      }),
      // Implicitly detected (2 distinct months, within 15% of median)
      makeTx({
        id: 'imp-1',
        description: 'ACADEMIA BLUEFIT',
        categoryId: 'cat-health',
        amount: 110,
        date: '2026-02-10',
      }),
      makeTx({
        id: 'imp-2',
        description: 'ACADEMIA BLUEFIT',
        categoryId: 'cat-health',
        amount: 115,
        date: '2026-03-10',
      }),
      // High variance (> 15%) -> should NOT be flagged
      makeTx({
        id: 'var-1',
        description: 'SUPERNOSSO SAVASSI',
        categoryId: 'cat-market',
        amount: 100,
        date: '2026-02-12',
      }),
      makeTx({
        id: 'var-2',
        description: 'SUPERNOSSO SAVASSI',
        categoryId: 'cat-market',
        amount: 300,
        date: '2026-03-12',
      }),
      // Ignored & refund must be excluded
      makeTx({
        id: 'ign-rec',
        description: 'Fatura Cartao',
        amount: 500,
        isRecurring: true,
        isIgnored: true,
        date: '2026-03-15',
      }),
      makeTx({
        id: 'ref-rec',
        description: 'Estorno - iCloud+',
        type: 'income',
        isRefund: true,
        amount: 14.9,
        date: '2026-03-16',
      }),
    ];

    const report = detectRecurringExpenses(
      txs,
      DEMO_CATEGORIES,
      3,
      new Date('2026-03-20T15:00:00.000Z')
    );
    expect(report.monthsAnalyzed).toBe(3);
    expect(report.items.map((i) => i.merchantKey)).toEqual([
      'academia bluefit',
      'icloud',
    ]);
    expect(report.estimatedMonthlyTotal).toBe(roundCurrency(112.5 + 14.9));

    // Future-dated transaction must not shift anchorYm past todayYm
    const withFuture = [
      ...txs,
      makeTx({
        id: 'future-1',
        description: 'Plano Anual Futuro',
        amount: 99,
        isRecurring: true,
        date: '2027-06-01',
      }),
    ];
    const anchoredReport = detectRecurringExpenses(
      withFuture,
      DEMO_CATEGORIES,
      3,
      new Date('2026-03-20T15:00:00.000Z')
    );
    expect(anchoredReport.items.map((i) => i.merchantKey)).toEqual([
      'academia bluefit',
      'icloud',
    ]);
  });

  it('filters, sorts, and cursor-paginates transactions properly', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 't1',
        description: 'Padaria Pão Dourado',
        categoryId: 'cat-food',
        amount: 25,
        date: '2026-03-10',
        rawNotification: 'Raw 1',
      }),
      makeTx({
        id: 't2',
        description: 'Pagamento da fatura',
        categoryId: 'cat-other',
        amount: 1200,
        isIgnored: true,
        date: '2026-03-11',
      }),
      makeTx({
        id: 't3',
        description: 'Uber *Trip',
        categoryId: 'cat-transport',
        amount: 45,
        pendingCategoryConfirmation: true,
        reconciled: false,
        date: '2026-03-12',
        rawNotification: 'Raw 3',
      }),
    ];

    // Default excludes ignored and rawNotification
    const page1 = filterAndPaginateTransactions(txs, DEMO_CATEGORIES, {
      limit: 1,
    });
    expect(page1.totalCount).toBe(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.items[0].id).toBe('t3');
    expect(page1.items[0].rawNotification).toBeUndefined();

    const page2 = filterAndPaginateTransactions(txs, DEMO_CATEGORIES, {
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
      includeRawNotification: true,
    });
    expect(page2.items[0].id).toBe('t1');
    expect(page2.items[0].rawNotification).toBe('Raw 1');
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    // Accent-insensitive search & category name filter
    const searchRes = filterAndPaginateTransactions(txs, DEMO_CATEGORIES, {
      search: 'pao',
      category: 'comida',
    });
    expect(searchRes.totalCount).toBe(1);
    expect(searchRes.items[0].id).toBe('t1');

    // Queue filter excludes ignored transactions by default
    const ignoredPendingTx = makeTx({
      id: 't4-ignored-pending',
      description: 'Fatura Pendente Ignorada',
      isIgnored: true,
      pendingCategoryConfirmation: true,
      reconciled: false,
      date: '2026-03-13',
    });
    const pendingRes = filterAndPaginateTransactions(
      [...txs, ignoredPendingTx],
      DEMO_CATEGORIES,
      { queue: 'pending_review' }
    );
    expect(pendingRes.items.map((i) => i.id)).toEqual(['t3']);

    const unreconciledRes = filterAndPaginateTransactions(
      [...txs, ignoredPendingTx],
      DEMO_CATEGORIES,
      { queue: 'unreconciled' }
    );
    expect(unreconciledRes.items.map((i) => i.id)).toEqual(['t3']);

    const pendingWithIgnored = filterAndPaginateTransactions(
      [...txs, ignoredPendingTx],
      DEMO_CATEGORIES,
      { queue: 'pending_review', includeIgnored: true }
    );
    expect(pendingWithIgnored.items.map((i) => i.id)).toEqual([
      't4-ignored-pending',
      't3',
    ]);

    // Explicit includeIgnored
    const allRes = filterAndPaginateTransactions(txs, DEMO_CATEGORIES, {
      includeIgnored: true,
    });
    expect(allRes.totalCount).toBe(3);
  });

  it('seeds DemoRepository with ~42 realistic transactions and isolates mutations via cloning', async () => {
    const repo = new DemoRepository();
    expect(repo.getUserId()).toBe('demo-user');
    const cats = await repo.listCategories();
    const rules = await repo.listRules();
    const allTxs = await repo.listTransactions();

    expect(cats).toHaveLength(10);
    expect(rules).toHaveLength(3);
    expect(allTxs.length).toBe(42);
    expect(allTxs.filter((t) => t.pendingCategoryConfirmation)).toHaveLength(3);
    expect(allTxs.filter((t) => !t.reconciled)).toHaveLength(2);
    expect(allTxs.filter((t) => t.isIgnored)).toHaveLength(1);
    expect(allTxs.filter((t) => t.isRefund)).toHaveLength(1);

    // Mutating returned array/item must not mutate internal state
    allTxs[0].description = 'MUTATED';
    const refetched = await repo.listTransactions();
    expect(refetched[0].description).not.toBe('MUTATED');

    // External ID deduplication
    const created1 = await repo.createTransaction(
      makeTx({ id: 'new-1', externalId: 'ext-123' })
    );
    const created2 = await repo.createTransaction(
      makeTx({ id: 'new-2', externalId: 'ext-123' })
    );
    expect(created1.deduplicated).toBe(false);
    expect(created2.deduplicated).toBe(true);
    expect(created2.transaction.id).toBe('new-1');
  });
});
