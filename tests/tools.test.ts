import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoRepository } from '../src/data/demoRepo.js';
import { getTodayInSaoPaulo, shiftYearMonth } from '../src/domain/date.js';
import type {
  PaginatedTransactions,
  RecurringExpensesReport,
  SpendingSummary,
  TransactionDiff,
} from '../src/domain/types.js';
import { createKashiMcpServer } from '../src/server.js';

const TEST_SECRET = 'kashi-mcp-integration-test-secret-0123456789';

function parseToolJson<T>(result: Awaited<ReturnType<Client['callTool']>>): T {
  const content = result.content as Array<{ type: string; text?: string }>;
  const first = content[0];
  if (!first || first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error('Expected text content in MCP tool result');
  }
  const idx = first.text.indexOf('\n\n');
  if (idx === -1) {
    throw new Error(`Expected JSON payload after separator in: ${first.text}`);
  }
  return JSON.parse(first.text.slice(idx + 2)) as T;
}

async function createConnectedClient(options?: {
  readOnly?: boolean;
  repo?: DemoRepository;
}) {
  const repo = options?.repo ?? new DemoRepository();
  const server = createKashiMcpServer(repo, {
    readOnly: options?.readOnly ?? false,
    confirmationSecret: TEST_SECRET,
  });
  const client = new Client({ name: 'tools-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    repo,
    client,
    close: async () => {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

describe('Kashi MCP tools integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it('get_spending_summary consolidates totals, refunds, ignored counts, budgets and pace', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const result = await ctx.client.callTool({
      name: 'get_spending_summary',
      arguments: {},
    });
    expect(result.isError).toBeFalsy();

    const summary = parseToolJson<SpendingSummary>(result);
    expect(summary.totals.totalSpent).toBeGreaterThanOrEqual(0);
    expect(summary.totals.totalIncome).toBeGreaterThan(0);
    expect(summary.counts.ignored).toBeGreaterThanOrEqual(1);
    expect(summary.counts.refunds).toBeGreaterThanOrEqual(1);
    expect(summary.categories.some((c) => c.budgetStatus !== 'unbudgeted')).toBe(
      true
    );
    expect(summary.topMerchants.length).toBeGreaterThan(0);
    expect(summary.pace.previousStartDate < summary.period.startDate).toBe(
      true
    );
  });

  it('list_transactions supports pagination, queues, and rawNotification privacy', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const page1Res = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { limit: 5 },
    });
    expect(page1Res.isError).toBeFalsy();
    const page1 = parseToolJson<PaginatedTransactions>(page1Res);
    expect(page1.items).toHaveLength(5);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { limit: 5, cursor: page1.nextCursor! },
    });
    const page2 = parseToolJson<PaginatedTransactions>(page2Res);
    expect(page2.items).toHaveLength(5);
    expect(page2.items[0].id).not.toBe(page1.items[0].id);

    const pendingRes = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { queue: 'pending_review' },
    });
    const pending = parseToolJson<PaginatedTransactions>(pendingRes);
    expect(pending.items.length).toBeGreaterThanOrEqual(1);
    expect(
      pending.items.every((item) => item.pendingCategoryConfirmation)
    ).toBe(true);

    const unreconciledRes = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { queue: 'unreconciled' },
    });
    const unreconciled = parseToolJson<PaginatedTransactions>(unreconciledRes);
    expect(unreconciled.items.length).toBeGreaterThanOrEqual(1);
    expect(unreconciled.items.every((item) => item.reconciled === false)).toBe(
      true
    );

    const hiddenRawRes = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { source: 'notification', limit: 10 },
    });
    const hiddenRaw = parseToolJson<PaginatedTransactions>(hiddenRawRes);
    expect(hiddenRaw.items.length).toBeGreaterThan(0);
    expect(
      hiddenRaw.items.every((item) => item.rawNotification === undefined)
    ).toBe(true);

    const shownRawRes = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: {
        source: 'notification',
        limit: 10,
        includeRawNotification: true,
      },
    });
    const shownRaw = parseToolJson<PaginatedTransactions>(shownRawRes);
    expect(
      shownRaw.items.some((item) => typeof item.rawNotification === 'string')
    ).toBe(true);
  });

  it('get_recurring_expenses detects recurring subscriptions', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const res = await ctx.client.callTool({
      name: 'get_recurring_expenses',
      arguments: { monthsBack: 3 },
    });
    expect(res.isError).toBeFalsy();

    const report = parseToolJson<RecurringExpensesReport>(res);
    const names = report.items.map((item) => item.description.toLowerCase());
    expect(names.some((n) => n.includes('netflix'))).toBe(true);
    expect(names.some((n) => n.includes('spotify'))).toBe(true);
    expect(names.some((n) => n.includes('vivo'))).toBe(true);
    expect(names.some((n) => n.includes('smart fit'))).toBe(true);
    expect(report.estimatedMonthlyTotal).toBeGreaterThan(0);
  });

  it('list_categories returns all categories and filters strictly by type', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const allRes = await ctx.client.callTool({
      name: 'list_categories',
      arguments: {},
    });
    const allData = parseToolJson<{
      total: number;
      categories: Array<{ id: string; name: string; type: string }>;
    }>(allRes);
    expect(allData.total).toBe(10);
    expect(allData.categories).toHaveLength(10);

    const incomeRes = await ctx.client.callTool({
      name: 'list_categories',
      arguments: { type: 'income' },
    });
    const incomeData = parseToolJson<{
      total: number;
      categories: Array<{ id: string; name: string; type: string }>;
    }>(incomeRes);
    expect(incomeData.total).toBeGreaterThanOrEqual(1);
    expect(incomeData.categories.every((c) => c.type === 'income')).toBe(true);
    expect(incomeData.categories.some((c) => c.name === 'Entradas')).toBe(true);
  });

  it('create_transaction enforces 2-step confirmation, rejects tampering, deduplicates and normalizes refunds', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const initialCount = (await ctx.repo.listTransactions({ includeIgnored: true }))
      .length;

    const previewRes = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Padaria Central',
        amount: 32.5,
        type: 'expense',
        date: '2026-04-10',
      },
    });
    expect(previewRes.isError).toBeFalsy();
    const previewData = parseToolJson<{
      status: string;
      confirmationToken: string;
      preview: {
        description: string;
        amount: number;
        type: string;
        categoryName: string;
      };
    }>(previewRes);

    expect(previewData.status).toBe('approval_required');
    expect(previewData.confirmationToken).toBeTruthy();
    expect(
      (await ctx.repo.listTransactions({ includeIgnored: true })).length
    ).toBe(initialCount);

    const missingTokenRes = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Padaria Central',
        amount: 32.5,
        type: 'expense',
        date: '2026-04-10',
        confirm: true,
      },
    });
    expect(missingTokenRes.isError).toBe(true);

    const tamperedRes = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Padaria Central',
        amount: 999.99,
        type: 'expense',
        date: '2026-04-10',
        confirm: true,
        confirmationToken: previewData.confirmationToken,
      },
    });
    expect(tamperedRes.isError).toBe(true);
    expect(
      (await ctx.repo.listTransactions({ includeIgnored: true })).length
    ).toBe(initialCount);

    const commitRes = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Padaria Central',
        amount: 32.5,
        type: 'expense',
        date: '2026-04-10',
        confirm: true,
        confirmationToken: previewData.confirmationToken,
      },
    });
    expect(commitRes.isError).toBeFalsy();
    const commitData = parseToolJson<{
      status: string;
      transaction: { id: string; source: string; reconciled: boolean };
    }>(commitRes);
    expect(commitData.status).toBe('created');
    expect(commitData.transaction.source).toBe('manual');
    expect(commitData.transaction.reconciled).toBe(true);
    expect(
      (await ctx.repo.listTransactions({ includeIgnored: true })).length
    ).toBe(initialCount + 1);

    const replayRes = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Padaria Central',
        amount: 32.5,
        type: 'expense',
        date: '2026-04-10',
        confirm: true,
        confirmationToken: previewData.confirmationToken,
      },
    });
    expect(replayRes.isError).toBeFalsy();
    const replayData = parseToolJson<{
      status: string;
      transaction: { id: string };
    }>(replayRes);
    expect(replayData.status).toBe('deduplicated');
    expect(replayData.transaction.id).toBe(commitData.transaction.id);
    expect(
      (await ctx.repo.listTransactions({ includeIgnored: true })).length
    ).toBe(initialCount + 1);

    const refundPreviewRes = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Uber',
        amount: 24.9,
        type: 'expense',
        isRefund: true,
        date: '2026-04-11',
      },
    });
    const refundPreview = parseToolJson<{
      status: string;
      preview: { description: string; type: string };
    }>(refundPreviewRes);
    expect(refundPreview.status).toBe('approval_required');
    expect(refundPreview.preview.type).toBe('income');
    expect(refundPreview.preview.description).toBe('Estorno - Uber');
  });

  it('update_transactions previews diffs, enforces HMAC confirmation, updates items and learns rules', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const pendingRes = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { queue: 'pending_review', limit: 5 },
    });
    const pending = parseToolJson<PaginatedTransactions>(pendingRes);
    expect(pending.items.length).toBeGreaterThanOrEqual(1);
    const targetTx = pending.items[0];
    const targetCategory =
      targetTx.categoryId === 'cat-market' ? 'Comida' : 'Mercado';

    const previewRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [targetTx.id],
        patch: { category: targetCategory, confirmCategory: true },
        rememberRule: true,
      },
    });
    expect(previewRes.isError).toBeFalsy();
    const preview = parseToolJson<{
      status: string;
      diffs: TransactionDiff[];
      confirmationToken: string;
    }>(previewRes);

    expect(preview.status).toBe('approval_required');
    expect(preview.diffs).toHaveLength(1);
    expect(
      preview.diffs[0].changes.some((c) => c.field === 'categoryId')
    ).toBe(true);
    expect(
      preview.diffs[0].changes.some(
        (c) =>
          c.field === 'pendingCategoryConfirmation' &&
          c.before === true &&
          c.after === false
      )
    ).toBe(true);
    expect(preview.diffs[0].ruleToLearn).toBeTruthy();

    const tamperedRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [targetTx.id],
        patch: { category: 'Lazer', confirmCategory: true },
        rememberRule: true,
        confirm: true,
        confirmationToken: preview.confirmationToken,
      },
    });
    expect(tamperedRes.isError).toBe(true);

    const commitRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [targetTx.id],
        patch: { category: targetCategory, confirmCategory: true },
        rememberRule: true,
        confirm: true,
        confirmationToken: preview.confirmationToken,
      },
    });
    expect(commitRes.isError).toBeFalsy();
    const commitData = parseToolJson<{
      status: string;
      updatedCount: number;
      rulesLearned: Array<{ keyword: string; categoryId: string }>;
    }>(commitRes);
    expect(commitData.status).toBe('updated');
    expect(commitData.updatedCount).toBe(1);
    expect(commitData.rulesLearned.length).toBeGreaterThanOrEqual(1);

    const [updatedTx] = await ctx.repo.getTransactionsByIds([targetTx.id]);
    expect(updatedTx.pendingCategoryConfirmation).toBe(false);

    const rules = await ctx.repo.listRules();
    const learnedKeyword = preview.diffs[0].ruleToLearn!.keyword;
    expect(rules.some((r) => r.keyword === learnedKeyword)).toBe(true);
  });

  it('readOnly mode omits write tools from tools/list and blocks write calls without mutating state', async () => {
    const ctx = await createConnectedClient({ readOnly: true });
    cleanups.push(ctx.close);

    const { tools } = await ctx.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_recurring_expenses',
      'get_spending_summary',
      'list_categories',
      'list_transactions',
    ]);

    const initialCount = (await ctx.repo.listTransactions({ includeIgnored: true }))
      .length;
    const [existing] = await ctx.repo.listTransactions({ includeIgnored: true });

    const createRes = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Bloqueado',
        amount: 10,
        type: 'expense',
      },
    });
    expect(createRes.isError).toBe(true);

    const updateRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [existing.id],
        patch: { note: 'Bloqueado' },
      },
    });
    expect(updateRes.isError).toBe(true);
    expect(
      (await ctx.repo.listTransactions({ includeIgnored: true })).length
    ).toBe(initialCount);
  });

  it('pushes down DB filters in list_transactions and get_recurring_expenses', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const listSpy = vi.spyOn(ctx.repo, 'listTransactions');

    await ctx.client.callTool({
      name: 'list_transactions',
      arguments: {
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        type: 'expense',
        source: 'notification',
        minAmount: 10,
        maxAmount: 500,
      },
    });
    expect(listSpy).toHaveBeenLastCalledWith({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      type: 'expense',
      source: 'notification',
      minAmount: 10,
      maxAmount: 500,
      includeIgnored: false,
    });

    await ctx.client.callTool({
      name: 'list_transactions',
      arguments: {
        queue: 'unreconciled',
      },
    });
    expect(listSpy).toHaveBeenLastCalledWith({
      startDate: undefined,
      endDate: undefined,
      type: undefined,
      source: undefined,
      minAmount: undefined,
      maxAmount: undefined,
      includeIgnored: false,
    });

    await ctx.client.callTool({
      name: 'list_transactions',
      arguments: {
        queue: 'unreconciled',
        includeIgnored: true,
      },
    });
    expect(listSpy).toHaveBeenLastCalledWith({
      startDate: undefined,
      endDate: undefined,
      type: undefined,
      source: undefined,
      minAmount: undefined,
      maxAmount: undefined,
      includeIgnored: true,
    });

    await ctx.client.callTool({
      name: 'get_recurring_expenses',
      arguments: { monthsBack: 4 },
    });
    const expectedStartDate = `${shiftYearMonth(
      getTodayInSaoPaulo().slice(0, 7),
      -4
    )}-01`;
    expect(listSpy).toHaveBeenLastCalledWith({
      type: 'expense',
      includeIgnored: false,
      startDate: expectedStartDate,
    });
  });

  it('update_transactions preserves pendingCategoryConfirmation on unrelated edits, honors confirmCategory, and supports reconciled', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const unreconciledRes = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { queue: 'unreconciled' },
    });
    const unreconciled = parseToolJson<PaginatedTransactions>(unreconciledRes);
    const target = unreconciled.items.find((t) => t.pendingCategoryConfirmation);
    expect(target).toBeDefined();

    // 1. Unrelated note edit must NOT clear pendingCategoryConfirmation
    const notePreviewRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [target!.id],
        patch: { note: 'Verificar comprovante' },
      },
    });
    const notePreview = parseToolJson<{
      diffs: TransactionDiff[];
      confirmationToken: string;
    }>(notePreviewRes);
    expect(
      notePreview.diffs[0].changes.some(
        (c) => c.field === 'pendingCategoryConfirmation'
      )
    ).toBe(false);

    const noteCommitRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [target!.id],
        patch: { note: 'Verificar comprovante' },
        confirm: true,
        confirmationToken: notePreview.confirmationToken,
      },
    });
    expect(noteCommitRes.isError).toBeFalsy();
    const [afterNote] = await ctx.repo.getTransactionsByIds([target!.id]);
    expect(afterNote.note).toBe('Verificar comprovante');
    expect(afterNote.pendingCategoryConfirmation).toBe(true);

    // 2. Reconcile without touching pendingCategoryConfirmation; reject tampering of reconciled
    const recPreviewRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [target!.id],
        patch: { reconciled: true },
      },
    });
    const recPreview = parseToolJson<{
      diffs: TransactionDiff[];
      confirmationToken: string;
    }>(recPreviewRes);
    expect(recPreview.diffs[0].changes).toEqual([
      { field: 'reconciled', before: false, after: true },
    ]);

    const tamperedRecRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [target!.id],
        patch: { reconciled: false },
        confirm: true,
        confirmationToken: recPreview.confirmationToken,
      },
    });
    expect(tamperedRecRes.isError).toBe(true);

    const recCommitRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [target!.id],
        patch: { reconciled: true },
        confirm: true,
        confirmationToken: recPreview.confirmationToken,
      },
    });
    expect(recCommitRes.isError).toBeFalsy();
    const [afterRec] = await ctx.repo.getTransactionsByIds([target!.id]);
    expect(afterRec.reconciled).toBe(true);
    expect(afterRec.pendingCategoryConfirmation).toBe(true);

    const postRecQueueRes = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { queue: 'unreconciled' },
    });
    const postRecQueue = parseToolJson<PaginatedTransactions>(postRecQueueRes);
    expect(postRecQueue.items.some((t) => t.id === target!.id)).toBe(false);

    // 3. Explicit confirmCategory: false keeps/sets pendingCategoryConfirmation = true without learning rules
    const rulesBefore = await ctx.repo.listRules();
    const unconfirmPreviewRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [target!.id],
        patch: { category: 'Lazer', confirmCategory: false },
        rememberRule: true,
      },
    });
    const unconfirmPreview = parseToolJson<{
      diffs: TransactionDiff[];
      confirmationToken: string;
    }>(unconfirmPreviewRes);
    expect(unconfirmPreview.diffs[0].ruleToLearn).toBeUndefined();

    const unconfirmCommitRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [target!.id],
        patch: { category: 'Lazer', confirmCategory: false },
        rememberRule: true,
        confirm: true,
        confirmationToken: unconfirmPreview.confirmationToken,
      },
    });
    expect(unconfirmCommitRes.isError).toBeFalsy();
    const [afterUnconfirm] = await ctx.repo.getTransactionsByIds([target!.id]);
    expect(afterUnconfirm.categoryId).toBe('cat-leisure');
    expect(afterUnconfirm.pendingCategoryConfirmation).toBe(true);
    expect(await ctx.repo.listRules()).toHaveLength(rulesBefore.length);
  });

  it('create_transaction warns in preview when matching externalId already exists', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const baseArgs = {
      description: 'Café Especial',
      amount: 18.5,
      type: 'expense' as const,
      category: 'Comida',
      date: '2026-04-12',
    };

    const preview1Res = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: baseArgs,
    });
    const preview1 = parseToolJson<{
      duplicateDetected: boolean;
      confirmationToken: string;
    }>(preview1Res);
    expect(preview1.duplicateDetected).toBe(false);

    const commitRes = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        ...baseArgs,
        confirm: true,
        confirmationToken: preview1.confirmationToken,
      },
    });
    const committed = parseToolJson<{ transaction: { id: string } }>(commitRes);

    const preview2Res = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: baseArgs,
    });
    const preview2 = parseToolJson<{
      duplicateDetected: boolean;
      existingTransactionId?: string;
      duplicateWarning?: string;
    }>(preview2Res);
    expect(preview2.duplicateDetected).toBe(true);
    expect(preview2.existingTransactionId).toBe(committed.transaction.id);
    expect(preview2.duplicateWarning).toContain('idempotencyKey');

    const preview3Res = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: { ...baseArgs, idempotencyKey: 'coffee-2' },
    });
    const preview3 = parseToolJson<{ duplicateDetected: boolean }>(preview3Res);
    expect(preview3.duplicateDetected).toBe(false);
  });

  it('sanitizes unexpected repository errors in MCP tool responses without leaking internals', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const secretDbMsg =
      'permission denied for table public.transactions (PGSQL 42501)';
    vi.spyOn(ctx.repo, 'listTransactions').mockRejectedValueOnce(
      new Error(secretDbMsg)
    );
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const res = await ctx.client.callTool({
        name: 'list_transactions',
        arguments: {},
      });
      expect(res.isError).toBe(true);
      const text = (res.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(text).toContain('Erro interno');
      expect(text).not.toContain('PGSQL');
      expect(text).not.toContain('permission denied');
      expect(consoleSpy).toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('update_transactions preserves pendingCategoryConfirmation on note, isRecurring, and confirmCategory=false and clears on confirmCategory=true', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const pendingRes = await ctx.client.callTool({
      name: 'list_transactions',
      arguments: { queue: 'pending_review', limit: 5 },
    });
    const pending = parseToolJson<PaginatedTransactions>(pendingRes);
    const targetTx = pending.items[0];
    expect(targetTx.pendingCategoryConfirmation).toBe(true);

    for (const patch of [
      { note: 'Revisar depois' },
      { isRecurring: true },
      { confirmCategory: false },
    ]) {
      const previewRes = await ctx.client.callTool({
        name: 'update_transactions',
        arguments: {
          transactionIds: [targetTx.id],
          patch,
        },
      });
      expect(previewRes.isError).toBeFalsy();
      const preview = parseToolJson<{
        diffs: TransactionDiff[];
        confirmationToken: string;
      }>(previewRes);
      expect(
        preview.diffs[0].changes.some(
          (c) => c.field === 'pendingCategoryConfirmation'
        )
      ).toBe(false);

      const commitRes = await ctx.client.callTool({
        name: 'update_transactions',
        arguments: {
          transactionIds: [targetTx.id],
          patch,
          confirm: true,
          confirmationToken: preview.confirmationToken,
        },
      });
      expect(commitRes.isError).toBeFalsy();
      const [afterTx] = await ctx.repo.getTransactionsByIds([targetTx.id]);
      expect(afterTx.pendingCategoryConfirmation).toBe(true);
    }

    const confirmPreviewRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [targetTx.id],
        patch: { confirmCategory: true },
      },
    });
    const confirmPreview = parseToolJson<{
      diffs: TransactionDiff[];
      confirmationToken: string;
    }>(confirmPreviewRes);
    expect(
      confirmPreview.diffs[0].changes.some(
        (c) =>
          c.field === 'pendingCategoryConfirmation' &&
          c.before === true &&
          c.after === false
      )
    ).toBe(true);

    const confirmCommitRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [targetTx.id],
        patch: { confirmCategory: true },
        confirm: true,
        confirmationToken: confirmPreview.confirmationToken,
      },
    });
    expect(confirmCommitRes.isError).toBeFalsy();
    const [confirmedTx] = await ctx.repo.getTransactionsByIds([targetTx.id]);
    expect(confirmedTx.pendingCategoryConfirmation).toBe(false);
  });

  it('update_transactions rejects rounded amount <= 0, type=expense on refunds, clears notes, and reports partial failures', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const allTxs = await ctx.repo.listTransactions({ includeIgnored: true });
    const refundTx = allTxs.find((tx) => tx.isRefund)!;
    const notedTx = allTxs.find((tx) => Boolean(tx.note))!;
    const normalTx = allTxs.find((tx) => !tx.isRefund && tx.id !== notedTx.id)!;

    const zeroAmountRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [normalTx.id],
        patch: { amount: 0.001 },
      },
    });
    expect(zeroAmountRes.isError).toBe(true);

    const refundTypeRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [refundTx.id],
        patch: { type: 'expense' },
      },
    });
    expect(refundTypeRes.isError).toBe(true);

    const clearPreviewRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [notedTx.id],
        patch: { note: '   ' },
      },
    });
    const clearPreview = parseToolJson<{
      diffs: TransactionDiff[];
      confirmationToken: string;
    }>(clearPreviewRes);
    expect(clearPreview.diffs[0].changes).toContainEqual({
      field: 'note',
      before: notedTx.note,
      after: null,
    });
    const clearCommitRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [notedTx.id],
        patch: { note: '   ' },
        confirm: true,
        confirmationToken: clearPreview.confirmationToken,
      },
    });
    expect(clearCommitRes.isError).toBeFalsy();
    const [clearedTx] = await ctx.repo.getTransactionsByIds([notedTx.id]);
    expect(clearedTx.note).toBeUndefined();

    const batchPreviewRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [normalTx.id, notedTx.id],
        patch: { note: 'Lote parcial' },
      },
    });
    const batchPreview = parseToolJson<{ confirmationToken: string }>(
      batchPreviewRes
    );

    const origUpdate = ctx.repo.updateTransaction.bind(ctx.repo);
    vi.spyOn(ctx.repo, 'updateTransaction').mockImplementation(
      async (id, patch) => {
        if (id === notedTx.id) {
          throw new Error('Simulated failure');
        }
        return origUpdate(id, patch);
      }
    );

    const partialRes = await ctx.client.callTool({
      name: 'update_transactions',
      arguments: {
        transactionIds: [normalTx.id, notedTx.id],
        patch: { note: 'Lote parcial' },
        confirm: true,
        confirmationToken: batchPreview.confirmationToken,
      },
    });
    expect(partialRes.isError).toBeFalsy();
    const partialData = parseToolJson<{
      status: string;
      updatedCount: number;
      updatedIds: string[];
      failed?: Array<{ id: string; error: string }>;
    }>(partialRes);
    expect(partialData.status).toBe('partial');
    expect(partialData.updatedCount).toBe(1);
    expect(partialData.updatedIds).toEqual([normalTx.id]);
    expect(partialData.failed).toEqual([
      { id: notedTx.id, error: 'Simulated failure' },
    ]);
  });

  it('rejects 0000-01 in get_spending_summary, includes note in create_transaction externalId, and skips profile/rules when category is provided', async () => {
    const ctx = await createConnectedClient();
    cleanups.push(ctx.close);

    const invalidMonthRes = await ctx.client.callTool({
      name: 'get_spending_summary',
      arguments: { month: '0000-01' },
    });
    expect(invalidMonthRes.isError).toBe(true);

    const profileSpy = vi.spyOn(ctx.repo, 'getProfile');
    const rulesSpy = vi.spyOn(ctx.repo, 'listRules');

    const p1Res = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Café',
        amount: 15,
        type: 'expense',
        category: 'Comida',
        date: '2026-04-10',
        note: 'Manhã',
      },
    });
    const p2Res = await ctx.client.callTool({
      name: 'create_transaction',
      arguments: {
        description: 'Café',
        amount: 15,
        type: 'expense',
        category: 'Comida',
        date: '2026-04-10',
        note: 'Tarde',
      },
    });
    expect(profileSpy).not.toHaveBeenCalled();
    expect(rulesSpy).not.toHaveBeenCalled();

    const p1 = parseToolJson<{ preview: { externalId: string } }>(p1Res);
    const p2 = parseToolJson<{ preview: { externalId: string } }>(p2Res);
    expect(p1.preview.externalId).not.toBe(p2.preview.externalId);
  });
});
