import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transaction } from '../src/domain/types.js';

interface RecordedCall {
  table: string;
  op: 'select' | 'insert' | 'update' | 'upsert';
  payload?: unknown;
  filters: Array<{ method: string; args: unknown[] }>;
  orders: Array<{ column: string; options: unknown }>;
  range?: [number, number];
}

interface MockResponse {
  data: unknown;
  error: { message: string; code?: string } | null;
}

const { createClientMock, recordedCalls, queuedResponses } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
  recordedCalls: [] as RecordedCall[],
  queuedResponses: [] as MockResponse[],
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: createClientMock,
}));

import { createSupabaseUserRepository } from '../src/data/supabaseRepo.js';

function makeQueryBuilder(table: string) {
  const call: RecordedCall = {
    table,
    op: 'select',
    filters: [],
    orders: [],
  };
  recordedCalls.push(call);

  const nextResponse = (): MockResponse =>
    queuedResponses.shift() ?? { data: [], error: null };

  const builder: Record<string, unknown> = {
    select: vi.fn(() => builder),
    insert: vi.fn((payload: unknown) => {
      call.op = 'insert';
      call.payload = payload;
      return builder;
    }),
    update: vi.fn((payload: unknown) => {
      call.op = 'update';
      call.payload = payload;
      return builder;
    }),
    upsert: vi.fn((payload: unknown, _opts?: unknown) => {
      call.op = 'upsert';
      call.payload = payload;
      return builder;
    }),
    eq: vi.fn((...args: unknown[]) => {
      call.filters.push({ method: 'eq', args });
      return builder;
    }),
    gte: vi.fn((...args: unknown[]) => {
      call.filters.push({ method: 'gte', args });
      return builder;
    }),
    lte: vi.fn((...args: unknown[]) => {
      call.filters.push({ method: 'lte', args });
      return builder;
    }),
    in: vi.fn((...args: unknown[]) => {
      call.filters.push({ method: 'in', args });
      return builder;
    }),
    order: vi.fn((column: string, options: unknown) => {
      call.orders.push({ column, options });
      return builder;
    }),
    range: vi.fn((from: number, to: number) => {
      call.range = [from, to];
      return Promise.resolve(nextResponse());
    }),
    maybeSingle: vi.fn(() => Promise.resolve(nextResponse())),
    single: vi.fn(() => Promise.resolve(nextResponse())),
    then: (
      onFulfilled?: (value: MockResponse) => unknown,
      onRejected?: (reason: unknown) => unknown
    ) => Promise.resolve(nextResponse()).then(onFulfilled, onRejected),
  };

  return builder;
}

describe('SupabaseRepository mocked contract tests', () => {
  beforeEach(() => {
    recordedCalls.length = 0;
    queuedResponses.length = 0;
    createClientMock.mockReset();
    createClientMock.mockImplementation(() => ({
      from: (table: string) => makeQueryBuilder(table),
    }));
  });

  it('validates inputs and configures JWT-scoped stateless Supabase client', () => {
    expect(() =>
      createSupabaseUserRepository('', 'anon', 'jwt', 'user-1')
    ).toThrow();
    expect(() =>
      createSupabaseUserRepository('https://x.supabase.co', 'anon', '', 'user-1')
    ).toThrow();

    const repo = createSupabaseUserRepository(
      'https://x.supabase.co',
      'anon-key',
      'user-jwt-token',
      'user-123',
      'user@example.com'
    );

    expect(repo.getUserId()).toBe('user-123');
    expect(createClientMock).toHaveBeenCalledWith(
      'https://x.supabase.co',
      'anon-key',
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        global: {
          headers: {
            Authorization: 'Bearer user-jwt-token',
          },
        },
      }
    );
  });

  it('pushes down PostgREST filters, scopes by user_id, and maps transaction rows including reconciled', async () => {
    queuedResponses.push({
      data: [
        {
          id: 'tx-1',
          external_id: 'ext-1',
          description: 'iFood *Burger',
          amount: '49.90',
          type: 'expense',
          category_id: 'cat-food',
          pending_category_confirmation: true,
          source: 'bank',
          bank_name: 'Nubank',
          is_recurring: false,
          is_ignored: false,
          is_refund: false,
          reconciled: false,
          date: '2026-04-10',
          created_at: '2026-04-10T12:00:00.000Z',
        },
        {
          id: 'tx-2',
          description: 'Extrato Importado',
          amount: 120,
          type: 'expense',
          category_id: 'cat-market',
          pending_category_confirmation: false,
          source: 'import',
          reconciled: false,
          date: '2026-04-09',
          created_at: '2026-04-09T10:00:00.000Z',
        },
      ],
      error: null,
    });

    const repo = createSupabaseUserRepository(
      'https://x.supabase.co',
      'anon-key',
      'user-jwt',
      'user-123'
    );

    const txs = await repo.listTransactions({
      startDate: '2026-04-01',
      endDate: '2026-04-30',
      type: 'expense',
      source: 'notification',
      includeIgnored: false,
      minAmount: 10,
      maxAmount: 200,
    });

    expect(txs).toHaveLength(2);
    expect(txs[0]).toMatchObject({
      id: 'tx-1',
      externalId: 'ext-1',
      amount: 49.9,
      source: 'notification',
      sourceApp: 'Nubank',
      pendingCategoryConfirmation: true,
      reconciled: false,
    });
    expect(txs[1]).toMatchObject({
      id: 'tx-2',
      source: 'import',
      sourceApp: 'Extrato',
      reconciled: true,
    });

    const call = recordedCalls[0];
    expect(call.table).toBe('transactions');
    expect(call.filters).toEqual([
      { method: 'eq', args: ['user_id', 'user-123'] },
      { method: 'gte', args: ['date', '2026-04-01'] },
      { method: 'lte', args: ['date', '2026-04-30'] },
      { method: 'eq', args: ['type', 'expense'] },
      { method: 'eq', args: ['source', 'bank'] },
      { method: 'eq', args: ['is_ignored', false] },
      { method: 'gte', args: ['amount', 10] },
      { method: 'lte', args: ['amount', 200] },
    ]);
    expect(call.range).toEqual([0, 999]);
  });

  it('updateTransaction maps reconciled to snake_case, scopes by user_id, and preserves omitted pendingCategoryConfirmation', async () => {
    queuedResponses.push({
      data: {
        id: 'tx-1',
        description: 'Uber *Trip',
        amount: 32,
        type: 'expense',
        category_id: 'cat-transport',
        pending_category_confirmation: true,
        source: 'bank',
        reconciled: true,
        date: '2026-04-10',
        created_at: '2026-04-10T12:00:00.000Z',
      },
      error: null,
    });

    const repo = createSupabaseUserRepository(
      'https://x.supabase.co',
      'anon-key',
      'user-jwt',
      'user-123'
    );

    const updated = await repo.updateTransaction('tx-1', {
      reconciled: true,
      note: 'Confirmado',
    });

    expect(updated.reconciled).toBe(true);
    expect(updated.pendingCategoryConfirmation).toBe(true);

    const call = recordedCalls[0];
    expect(call.table).toBe('transactions');
    expect(call.op).toBe('update');
    expect(call.payload).toEqual({
      reconciled: true,
      note: 'Confirmado',
    });
    expect(call.filters).toEqual([
      { method: 'eq', args: ['id', 'tx-1'] },
      { method: 'eq', args: ['user_id', 'user-123'] },
    ]);
  });

  it('createTransaction handles Postgres 23505 unique conflict races cleanly and propagates non-23505 errors', async () => {
    const existingRow = {
      id: 'tx-existing',
      external_id: 'mcp-abc123',
      description: 'Padaria Central',
      amount: 25,
      type: 'expense',
      category_id: 'cat-food',
      pending_category_confirmation: false,
      source: 'manual',
      reconciled: true,
      date: '2026-04-10',
      created_at: '2026-04-10T12:00:00.000Z',
    };

    // 1. Pre-check findByExternalId -> null
    // 2. Insert -> 23505 conflict
    // 3. Conflict recovery findByExternalId -> existingRow
    queuedResponses.push(
      { data: null, error: null },
      {
        data: null,
        error: { message: 'duplicate key value violates unique constraint', code: '23505' },
      },
      { data: existingRow, error: null }
    );

    const repo = createSupabaseUserRepository(
      'https://x.supabase.co',
      'anon-key',
      'user-jwt',
      'user-123'
    );

    const txInput: Transaction = {
      id: 'tx-new',
      externalId: 'mcp-abc123',
      description: 'Padaria Central',
      amount: 25,
      type: 'expense',
      categoryId: 'cat-food',
      pendingCategoryConfirmation: false,
      source: 'manual',
      reconciled: true,
      date: '2026-04-10',
      createdAt: '2026-04-10T12:00:00.000Z',
    };

    const raceResult = await repo.createTransaction(txInput);
    expect(raceResult.deduplicated).toBe(true);
    expect(raceResult.transaction.id).toBe('tx-existing');

    // Non-23505 error must throw
    queuedResponses.push(
      { data: null, error: null },
      { data: null, error: { message: 'row-level security policy violation', code: '42501' } }
    );
    await expect(repo.createTransaction(txInput)).rejects.toThrow(
      'Failed to create transaction'
    );
  });

  it('scopes getTransactionsByIds, listCategories, listRules, and getProfile to userId', async () => {
    queuedResponses.push(
      { data: [], error: null },
      { data: [], error: null },
      { data: [], error: null },
      { data: null, error: null }
    );

    const repo = createSupabaseUserRepository(
      'https://x.supabase.co',
      'anon-key',
      'user-jwt',
      'user-123',
      'bruno@kashi.app'
    );

    await repo.getTransactionsByIds(['tx-1', 'tx-2']);
    await repo.listCategories();
    await repo.listRules();
    const profile = await repo.getProfile();

    expect(profile).toEqual({
      id: 'user-123',
      name: 'bruno',
      email: 'bruno@kashi.app',
      autoClassify: true,
    });

    expect(recordedCalls[0].filters).toEqual([
      { method: 'eq', args: ['user_id', 'user-123'] },
      { method: 'in', args: ['id', ['tx-1', 'tx-2']] },
    ]);
    expect(recordedCalls[1].filters).toEqual([
      { method: 'eq', args: ['user_id', 'user-123'] },
    ]);
    expect(recordedCalls[2].filters).toEqual([
      { method: 'eq', args: ['user_id', 'user-123'] },
    ]);
    expect(recordedCalls[3].filters).toEqual([
      { method: 'eq', args: ['id', 'user-123'] },
    ]);
  });
});
