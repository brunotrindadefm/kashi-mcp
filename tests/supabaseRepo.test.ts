import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CATEGORIES } from '../src/domain/defaultCategories.js';
import type { Transaction } from '../src/domain/types.js';

interface QueryOp {
  table: string;
  action: 'select' | 'insert' | 'update';
  payload?: unknown;
  filters: Array<{ op: string; col: string; val: unknown }>;
  orders: Array<{ col: string; ascending: boolean }>;
  range?: [number, number];
  mode: 'many' | 'single' | 'maybeSingle';
}

type QueryHandler = (op: QueryOp) => {
  data: unknown;
  error: { code?: string; message: string; details?: string; hint?: string } | null;
};

const { mockCreateClient, setQueryHandler, recordedOps, resetRecorder } =
  vi.hoisted(() => {
    let handler: QueryHandler = () => ({ data: [], error: null });
    const ops: QueryOp[] = [];

    const makeBuilder = (table: string) => {
      const op: QueryOp = {
        table,
        action: 'select',
        filters: [],
        orders: [],
        mode: 'many',
      };

      const execute = () => {
        ops.push(op);
        return Promise.resolve(handler(op));
      };

      const builder: Record<string, unknown> = {
        select: () => builder,
        insert: (payload: unknown) => {
          op.action = 'insert';
          op.payload = payload;
          return builder;
        },
        update: (payload: unknown) => {
          op.action = 'update';
          op.payload = payload;
          return builder;
        },
        eq: (col: string, val: unknown) => {
          op.filters.push({ op: 'eq', col, val });
          return builder;
        },
        gte: (col: string, val: unknown) => {
          op.filters.push({ op: 'gte', col, val });
          return builder;
        },
        lte: (col: string, val: unknown) => {
          op.filters.push({ op: 'lte', col, val });
          return builder;
        },
        in: (col: string, val: unknown) => {
          op.filters.push({ op: 'in', col, val });
          return builder;
        },
        order: (col: string, opts?: { ascending?: boolean }) => {
          op.orders.push({ col, ascending: opts?.ascending ?? true });
          return builder;
        },
        range: (from: number, to: number) => {
          op.range = [from, to];
          return builder;
        },
        single: () => {
          op.mode = 'single';
          return execute();
        },
        maybeSingle: () => {
          op.mode = 'maybeSingle';
          return execute();
        },
        then: (
          onFulfilled?: (v: unknown) => unknown,
          onRejected?: (r: unknown) => unknown
        ) => execute().then(onFulfilled, onRejected),
      };

      return builder;
    };

    const createClient = vi.fn(() => ({
      from: (table: string) => makeBuilder(table),
    }));

    return {
      mockCreateClient: createClient,
      setQueryHandler: (next: QueryHandler) => {
        handler = next;
      },
      recordedOps: ops,
      resetRecorder: () => {
        ops.length = 0;
        createClient.mockClear();
      },
    };
  });

vi.mock('@supabase/supabase-js', () => ({
  createClient: mockCreateClient,
}));

import { createSupabaseUserRepository } from '../src/data/supabaseRepo.js';

function makeDbRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'tx-1',
    user_id: 'user-1',
    external_id: null,
    description: 'Supernosso',
    amount: 120.5,
    type: 'expense',
    category_id: 'cat-market',
    suggested_category_id: null,
    pending_category_confirmation: false,
    source: 'bank',
    bank_name: 'Nubank',
    raw_notification: null,
    note: null,
    is_recurring: false,
    is_ignored: false,
    is_refund: false,
    reconciled: true,
    date: '2026-04-10',
    created_at: '2026-04-10T12:00:00.000Z',
    ...overrides,
  };
}

describe('data/supabaseRepo', () => {
  afterEach(() => {
    resetRecorder();
    vi.restoreAllMocks();
  });

  it('paginates 1,000-row chunks and flags 15,000-row truncation with warning', async () => {
    const repo = createSupabaseUserRepository(
      'https://example.supabase.co',
      'anon-key',
      'jwt-token',
      'user-1'
    );

    // 2 pages: 1000 rows then 250 rows (not truncated)
    setQueryHandler((op) => {
      const [from, to] = op.range ?? [0, 0];
      const count = from === 0 ? 1000 : 250;
      const rows = Array.from({ length: count }, (_, idx) =>
        makeDbRow({ id: `tx-${from + idx}`, source: 'bank' })
      );
      expect(to - from + 1).toBe(1000);
      return { data: rows, error: null };
    });

    const txs = await repo.listTransactions({
      source: 'notification',
      includeIgnored: false,
    });
    expect(txs).toHaveLength(1250);
    expect(txs[0].source).toBe('notification');
    expect(repo.wasLastListTruncated?.()).toBe(false);
    expect(recordedOps[0].filters).toContainEqual({
      op: 'eq',
      col: 'source',
      val: 'bank',
    });
    expect(recordedOps[0].filters).toContainEqual({
      op: 'eq',
      col: 'is_ignored',
      val: false,
    });

    // 15 full pages -> hits 15,000-row cap and exposes truncation warning
    const warnSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    setQueryHandler((op) => {
      const [from] = op.range ?? [0, 0];
      const rows = Array.from({ length: 1000 }, (_, idx) =>
        makeDbRow({ id: `cap-${from + idx}` })
      );
      return { data: rows, error: null };
    });

    const capped = await repo.listTransactions();
    expect(capped).toHaveLength(15000);
    expect(repo.wasLastListTruncated?.()).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('15000-row safety cap')
    );

    // Subsequent non-truncated query resets flag
    setQueryHandler(() => ({ data: [makeDbRow()], error: null }));
    await repo.listTransactions();
    expect(repo.wasLastListTruncated?.()).toBe(false);
  });

  it('recovers from 23505 unique conflict in createTransaction via external_id or id', async () => {
    const repo = createSupabaseUserRepository(
      'https://example.supabase.co',
      'anon-key',
      'jwt-token',
      'user-1'
    );

    const tx: Transaction = {
      id: 'tx-new-1',
      externalId: 'mcp-abc123',
      description: 'Padaria',
      amount: 25,
      type: 'expense',
      categoryId: 'cat-food',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: false,
      date: '2026-04-10',
      createdAt: '2026-04-10T12:00:00.000Z',
    };

    let lookupCount = 0;
    setQueryHandler((op) => {
      if (op.action === 'insert') {
        expect((op.payload as Record<string, unknown>).source).toBe('bank');
        return {
          data: null,
          error: { code: '23505', message: 'duplicate key value violates unique constraint' },
        };
      }
      lookupCount += 1;
      // First pre-check returns null, conflict recovery returns existing row
      if (lookupCount === 1) {
        return { data: null, error: null };
      }
      return {
        data: makeDbRow({ id: 'tx-existing', external_id: 'mcp-abc123' }),
        error: null,
      };
    });

    const result = await repo.createTransaction(tx);
    expect(result.deduplicated).toBe(true);
    expect(result.transaction.id).toBe('tx-existing');

    // Also test 23505 recovery by id when externalId is absent
    resetRecorder();
    setQueryHandler((op) => {
      if (op.action === 'insert') {
        return {
          data: null,
          error: { code: '23505', message: 'duplicate primary key' },
        };
      }
      return {
        data: makeDbRow({ id: 'tx-no-ext' }),
        error: null,
      };
    });

    const byIdResult = await repo.createTransaction({
      ...tx,
      id: 'tx-no-ext',
      externalId: undefined,
    });
    expect(byIdResult.deduplicated).toBe(true);
    expect(byIdResult.transaction.id).toBe('tx-no-ext');
  });

  it('normalizes cleared note to null and handles empty patch in updateTransaction', async () => {
    const repo = createSupabaseUserRepository(
      'https://example.supabase.co',
      'anon-key',
      'jwt-token',
      'user-1'
    );

    setQueryHandler((op) => {
      if (op.action === 'update') {
        expect((op.payload as Record<string, unknown>).note).toBeNull();
        return { data: makeDbRow({ id: 'tx-1', note: null }), error: null };
      }
      return { data: null, error: null };
    });

    const cleared = await repo.updateTransaction('tx-1', { note: '   ' });
    expect(cleared.note).toBeUndefined();

    // Empty patch executes select without update and throws clear not-found error
    setQueryHandler((op) => {
      expect(op.action).toBe('select');
      return { data: null, error: null };
    });

    await expect(repo.updateTransaction('missing-id', {})).rejects.toThrow(
      'Transaction not found: missing-id'
    );
  });

  it('handles insert, update, and 23505 race fallback in upsertClassificationRule', async () => {
    const repo = createSupabaseUserRepository(
      'https://example.supabase.co',
      'anon-key',
      'jwt-token',
      'user-1'
    );

    // 1. Fresh insert
    setQueryHandler((op) => {
      if (op.action === 'select') {
        return { data: null, error: null };
      }
      expect(op.action).toBe('insert');
      return {
        data: {
          id: 'rule-1',
          keyword: 'padaria central',
          category_id: 'cat-food',
          hit_count: 1,
          updated_at: '2026-04-10T12:00:00.000Z',
        },
        error: null,
      };
    });

    const inserted = await repo.upsertClassificationRule(
      'Padaria Central',
      'cat-food'
    );
    expect(inserted.hitCount).toBe(1);

    // 2. Concurrent insert hits 23505 -> re-selects and updates hit_count without changing primary key id
    resetRecorder();
    let selectCalls = 0;
    setQueryHandler((op) => {
      if (op.action === 'select') {
        selectCalls += 1;
        if (selectCalls === 1) {
          return { data: null, error: null };
        }
        return {
          data: {
            id: 'rule-existing-id',
            keyword: 'padaria central',
            category_id: 'cat-other',
            hit_count: 4,
            updated_at: '2026-04-09T12:00:00.000Z',
          },
          error: null,
        };
      }
      if (op.action === 'insert') {
        return {
          data: null,
          error: { code: '23505', message: 'unique constraint violation' },
        };
      }
      expect(op.action).toBe('update');
      const payload = op.payload as Record<string, unknown>;
      expect(payload.id).toBeUndefined();
      expect(payload.hit_count).toBe(5);
      expect(payload.category_id).toBe('cat-food');
      expect(op.filters).toContainEqual({
        op: 'eq',
        col: 'id',
        val: 'rule-existing-id',
      });
      return {
        data: {
          id: 'rule-existing-id',
          keyword: 'padaria central',
          category_id: 'cat-food',
          hit_count: 5,
          updated_at: '2026-04-10T12:00:00.000Z',
        },
        error: null,
      };
    });

    const raced = await repo.upsertClassificationRule(
      'Padaria Central',
      'cat-food'
    );
    expect(raced.id).toBe('rule-existing-id');
    expect(raced.hitCount).toBe(5);

    await expect(repo.upsertClassificationRule('   ', 'cat-food')).rejects.toThrow(
      'Classification rule keyword must not be empty.'
    );
  });

  it('falls back to DEFAULT_CATEGORIES when categories table is empty and sanitizes PostgREST errors', async () => {
    const repo = createSupabaseUserRepository(
      'https://example.supabase.co',
      'anon-key',
      'jwt-token',
      'user-1'
    );

    setQueryHandler(() => ({ data: [], error: null }));
    const categories = await repo.listCategories();
    expect(categories).toEqual(DEFAULT_CATEGORIES);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    setQueryHandler(() => ({
      data: null,
      error: {
        code: '42501',
        message: 'permission denied for relation transactions_internal_secret',
        details: 'RLS policy details',
      },
    }));

    let thrownMessage = '';
    try {
      await repo.listTransactions();
    } catch (error) {
      thrownMessage = error instanceof Error ? error.message : String(error);
    }

    expect(thrownMessage).toBe('Failed to load transactions.');
    expect(thrownMessage).not.toContain('transactions_internal_secret');
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('load transactions'),
      expect.objectContaining({ code: '42501' })
    );
  });
});
