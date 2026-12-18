import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { normalizeText } from '../domain/classifier.js';
import { getTodayInSaoPaulo } from '../domain/date.js';
import { DEFAULT_CATEGORIES } from '../domain/defaultCategories.js';
import type {
  Category,
  ClassificationRule,
  Transaction,
  TransactionFilters,
  TransactionSource,
  UserProfile,
} from '../domain/types.js';
import type { KashiRepository } from './repository.js';

const TRANSACTION_PAGE_SIZE = 1000;
const MAX_TRANSACTION_PAGES = 15; // Up to 15,000 rows safely
const DEFAULT_FALLBACK_CATEGORY_ID = 'cat-other';

function mapDbSourceToDomain(rawSource: string): TransactionSource {
  if (rawSource === 'manual') return 'manual';
  if (rawSource === 'import') return 'import';
  return 'notification';
}

function mapDomainSourceToDb(source: TransactionSource): string {
  if (source === 'manual') return 'manual';
  if (source === 'import') return 'import';
  return 'bank';
}

function mapRowToTransaction(
  row: Record<string, unknown>,
  fallbackCategoryId: string
): Transaction {
  const rawSource = String(row.source || 'notification');
  const domainSource = mapDbSourceToDomain(rawSource);
  return {
    id: String(row.id),
    externalId: row.external_id ? String(row.external_id) : undefined,
    description: String(row.description || ''),
    amount: Number(row.amount || 0),
    type: row.type === 'income' ? 'income' : 'expense',
    categoryId: row.category_id ? String(row.category_id) : fallbackCategoryId,
    suggestedCategoryId: row.suggested_category_id
      ? String(row.suggested_category_id)
      : undefined,
    pendingCategoryConfirmation: Boolean(row.pending_category_confirmation),
    source: domainSource,
    sourceApp: row.bank_name
      ? String(row.bank_name)
      : domainSource === 'manual'
        ? 'Manual'
        : domainSource === 'import'
          ? 'Extrato'
          : 'Notificação',
    rawNotification: row.raw_notification ? String(row.raw_notification) : undefined,
    note: row.note ? String(row.note) : undefined,
    isRecurring: Boolean(row.is_recurring),
    isIgnored: Boolean(row.is_ignored),
    isRefund: Boolean(row.is_refund),
    reconciled: Boolean(row.reconciled) || domainSource === 'import',
    date: String(row.date || getTodayInSaoPaulo()),
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapRowToRule(row: Record<string, unknown>): ClassificationRule {
  return {
    id: String(row.id),
    keyword: String(row.keyword),
    categoryId: String(row.category_id),
    hitCount: Number(row.hit_count || 1),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

function logSupabaseError(operation: string, error: unknown): void {
  if (error && typeof error === 'object') {
    const errObj = error as {
      code?: unknown;
      message?: unknown;
      details?: unknown;
      hint?: unknown;
    };
    console.error(`[kashi-mcp] Supabase error during ${operation}:`, {
      code: errObj.code,
      message: errObj.message,
      details: errObj.details,
      hint: errObj.hint,
    });
    return;
  }
  console.error(`[kashi-mcp] Supabase error during ${operation}:`, error);
}

/**
 * Creates a KashiRepository backed by Supabase PostgREST under the caller's
 * JWT (pure RLS — never uses a service-role key).
 */
export function createSupabaseUserRepository(
  supabaseUrl: string,
  supabaseAnonKey: string,
  accessToken: string,
  userId: string,
  email?: string
): KashiRepository {
  if (!supabaseUrl.trim() || !supabaseAnonKey.trim()) {
    throw new Error('Supabase URL and anon key are required.');
  }
  if (!accessToken.trim() || !userId.trim()) {
    throw new Error('User access token and userId are required.');
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });

  let lastListTruncated = false;

  const findByExternalId = async (
    externalId: string
  ): Promise<Transaction | null> => {
    const { data, error } = await supabase
      .from('transactions')
      .select('*')
      .eq('user_id', userId)
      .eq('external_id', externalId)
      .maybeSingle();

    if (error) {
      logSupabaseError('lookup transaction by externalId', error);
      throw new Error('Failed to lookup transaction by externalId.');
    }
    if (!data) return null;
    return mapRowToTransaction(
      data as Record<string, unknown>,
      DEFAULT_FALLBACK_CATEGORY_ID
    );
  };

  return {
    getUserId(): string {
      return userId;
    },

    wasLastListTruncated(): boolean {
      return lastListTruncated;
    },

    async getProfile(): Promise<UserProfile> {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, name, email, auto_classify')
        .eq('id', userId)
        .maybeSingle();

      if (error) {
        logSupabaseError('load user profile', error);
        throw new Error('Failed to load user profile.');
      }

      if (!data) {
        return {
          id: userId,
          name: email ? email.split('@')[0] : 'Usuário',
          email: email || '',
          autoClassify: true,
        };
      }

      return {
        id: userId,
        name: data.name || (email ? email.split('@')[0] : 'Usuário'),
        email: data.email || email || '',
        autoClassify: data.auto_classify ?? true,
      };
    },

    async listCategories(): Promise<Category[]> {
      const { data, error } = await supabase
        .from('categories')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: true });

      if (error) {
        logSupabaseError('load categories', error);
        throw new Error('Failed to load categories.');
      }

      if (!data || data.length === 0) {
        return DEFAULT_CATEGORIES.map((c) => ({ ...c }));
      }

      return data.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        type: (row.type as Category['type']) || 'expense',
        color: String(row.color || '#94a3b8'),
        icon: String(row.icon || 'LayoutGrid'),
        isDefault: Boolean(row.is_default),
        monthlyBudget:
          row.monthly_budget != null && Number(row.monthly_budget) > 0
            ? Number(row.monthly_budget)
            : undefined,
      }));
    },

    async listRules(): Promise<ClassificationRule[]> {
      const { data, error } = await supabase
        .from('classification_rules')
        .select('*')
        .eq('user_id', userId)
        .order('hit_count', { ascending: false });

      if (error) {
        logSupabaseError('load classification rules', error);
        throw new Error('Failed to load classification rules.');
      }

      return (data ?? []).map((row) =>
        mapRowToRule(row as Record<string, unknown>)
      );
    },

    async listTransactions(
      filters?: TransactionFilters
    ): Promise<Transaction[]> {
      lastListTruncated = false;
      const allRows: Record<string, unknown>[] = [];

      for (let page = 0; page < MAX_TRANSACTION_PAGES; page++) {
        const from = page * TRANSACTION_PAGE_SIZE;
        const to = from + TRANSACTION_PAGE_SIZE - 1;

        let query = supabase
          .from('transactions')
          .select('*')
          .eq('user_id', userId);

        if (filters?.startDate) {
          query = query.gte('date', filters.startDate);
        }
        if (filters?.endDate) {
          query = query.lte('date', filters.endDate);
        }
        if (filters?.type) {
          query = query.eq('type', filters.type);
        }
        if (filters?.source) {
          query = query.eq('source', mapDomainSourceToDb(filters.source));
        }
        if (filters?.includeIgnored === false) {
          query = query.eq('is_ignored', false);
        }
        if (filters?.minAmount !== undefined) {
          query = query.gte('amount', filters.minAmount);
        }
        if (filters?.maxAmount !== undefined) {
          query = query.lte('amount', filters.maxAmount);
        }

        const { data, error } = await query
          .order('date', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to);

        if (error) {
          logSupabaseError('load transactions', error);
          throw new Error('Failed to load transactions.');
        }
        if (!data || data.length === 0) {
          break;
        }

        allRows.push(...(data as Record<string, unknown>[]));
        if (data.length < TRANSACTION_PAGE_SIZE) {
          break;
        }
        if (page === MAX_TRANSACTION_PAGES - 1) {
          lastListTruncated = true;
          console.error(
            `[kashi-mcp] Transaction query reached the ${MAX_TRANSACTION_PAGES * TRANSACTION_PAGE_SIZE}-row safety cap for user ${userId}; results may be truncated.`
          );
        }
      }

      return allRows.map((row) =>
        mapRowToTransaction(row, DEFAULT_FALLBACK_CATEGORY_ID)
      );
    },

    async getTransactionsByIds(ids: string[]): Promise<Transaction[]> {
      if (ids.length === 0) return [];
      const { data, error } = await supabase
        .from('transactions')
        .select('*')
        .eq('user_id', userId)
        .in('id', ids);

      if (error) {
        logSupabaseError('fetch transactions by IDs', error);
        throw new Error('Failed to fetch transactions by IDs.');
      }

      return (data ?? []).map((row) =>
        mapRowToTransaction(
          row as Record<string, unknown>,
          DEFAULT_FALLBACK_CATEGORY_ID
        )
      );
    },

    findTransactionByExternalId: findByExternalId,

    async createTransaction(
      tx: Transaction
    ): Promise<{ transaction: Transaction; deduplicated: boolean }> {
      if (tx.externalId) {
        const existing = await findByExternalId(tx.externalId);
        if (existing) {
          return { transaction: existing, deduplicated: true };
        }
      }

      const row = {
        id: tx.id,
        user_id: userId,
        external_id: tx.externalId ?? null,
        description: tx.description,
        amount: tx.amount,
        type: tx.type,
        status: 'completed',
        category_id: tx.categoryId,
        suggested_category_id: tx.suggestedCategoryId ?? null,
        pending_category_confirmation: tx.pendingCategoryConfirmation,
        source: mapDomainSourceToDb(tx.source),
        bank_name: tx.sourceApp ?? null,
        raw_notification: tx.rawNotification ?? null,
        note: tx.note ?? null,
        is_recurring: Boolean(tx.isRecurring),
        is_ignored: Boolean(tx.isIgnored),
        is_refund: Boolean(tx.isRefund),
        reconciled: Boolean(tx.reconciled),
        date: tx.date,
        created_at: tx.createdAt,
      };

      const { data, error } = await supabase
        .from('transactions')
        .insert(row)
        .select('*')
        .single();

      if (error) {
        if (error.code === '23505') {
          if (tx.externalId) {
            const existing = await findByExternalId(tx.externalId);
            if (existing) {
              return { transaction: existing, deduplicated: true };
            }
          }
          const byId = await supabase
            .from('transactions')
            .select('*')
            .eq('user_id', userId)
            .eq('id', tx.id)
            .maybeSingle();
          if (byId.data) {
            return {
              transaction: mapRowToTransaction(
                byId.data as Record<string, unknown>,
                tx.categoryId
              ),
              deduplicated: true,
            };
          }
          if (byId.error) {
            logSupabaseError('lookup transaction after conflict', byId.error);
          }
        }
        logSupabaseError('create transaction', error);
        throw new Error('Failed to create transaction.');
      }

      return {
        transaction: mapRowToTransaction(
          data as Record<string, unknown>,
          tx.categoryId
        ),
        deduplicated: false,
      };
    },

    async updateTransaction(
      id: string,
      patch: Partial<Transaction>
    ): Promise<Transaction> {
      const updates: Record<string, unknown> = {};
      if (patch.description !== undefined) updates.description = patch.description;
      if (patch.amount !== undefined) updates.amount = patch.amount;
      if (patch.type !== undefined) updates.type = patch.type;
      if (patch.categoryId !== undefined) updates.category_id = patch.categoryId;
      if (patch.suggestedCategoryId !== undefined) {
        updates.suggested_category_id = patch.suggestedCategoryId ?? null;
      }
      if (patch.pendingCategoryConfirmation !== undefined) {
        updates.pending_category_confirmation = patch.pendingCategoryConfirmation;
      }
      if (patch.source !== undefined) {
        updates.source = mapDomainSourceToDb(patch.source);
      }
      if (patch.sourceApp !== undefined) {
        updates.bank_name = patch.sourceApp ?? null;
      }
      if (patch.note !== undefined) updates.note = patch.note.trim() || null;
      if (patch.isRecurring !== undefined) {
        updates.is_recurring = Boolean(patch.isRecurring);
      }
      if (patch.isIgnored !== undefined) {
        updates.is_ignored = Boolean(patch.isIgnored);
      }
      if (patch.isRefund !== undefined) {
        updates.is_refund = Boolean(patch.isRefund);
      }
      if (patch.reconciled !== undefined) {
        updates.reconciled = Boolean(patch.reconciled);
      }
      if (patch.date !== undefined) updates.date = patch.date;

      if (Object.keys(updates).length === 0) {
        const { data, error } = await supabase
          .from('transactions')
          .select('*')
          .eq('user_id', userId)
          .eq('id', id)
          .maybeSingle();
        if (error) {
          logSupabaseError(`fetch transaction ${id}`, error);
          throw new Error(`Failed to fetch transaction ${id}.`);
        }
        if (!data) {
          throw new Error(`Transaction not found: ${id}`);
        }
        return mapRowToTransaction(
          data as Record<string, unknown>,
          DEFAULT_FALLBACK_CATEGORY_ID
        );
      }

      const { data, error } = await supabase
        .from('transactions')
        .update(updates)
        .eq('id', id)
        .eq('user_id', userId)
        .select('*')
        .maybeSingle();

      if (error) {
        logSupabaseError(`update transaction ${id}`, error);
        throw new Error(`Failed to update transaction ${id}.`);
      }
      if (!data) {
        throw new Error(`Transaction not found: ${id}`);
      }

      return mapRowToTransaction(
        data as Record<string, unknown>,
        patch.categoryId ?? DEFAULT_FALLBACK_CATEGORY_ID
      );
    },

    async upsertClassificationRule(
      keyword: string,
      categoryId: string
    ): Promise<ClassificationRule> {
      const normalizedKeyword = normalizeText(keyword);
      if (!normalizedKeyword) {
        throw new Error('Classification rule keyword must not be empty.');
      }

      const nowIso = new Date().toISOString();

      const selectExistingRule = async () => {
        const { data, error } = await supabase
          .from('classification_rules')
          .select('*')
          .eq('user_id', userId)
          .eq('keyword', normalizedKeyword)
          .maybeSingle();
        if (error) {
          logSupabaseError('lookup classification rule', error);
          throw new Error('Failed to lookup classification rule.');
        }
        return data as Record<string, unknown> | null;
      };

      const updateExistingRule = async (
        existing: Record<string, unknown>
      ): Promise<ClassificationRule> => {
        const nextHitCount = Number(existing.hit_count || 1) + 1;
        const { data: updated, error: updateError } = await supabase
          .from('classification_rules')
          .update({
            category_id: categoryId,
            confidence: 0.98,
            hit_count: nextHitCount,
            updated_at: nowIso,
          })
          .eq('id', existing.id)
          .eq('user_id', userId)
          .select('*')
          .single();

        if (updateError || !updated) {
          logSupabaseError('update classification rule', updateError);
          throw new Error('Failed to update classification rule.');
        }
        return mapRowToRule(updated as Record<string, unknown>);
      };

      const existing = await selectExistingRule();
      if (existing) {
        return updateExistingRule(existing);
      }

      const newRule = {
        id: `rule-${crypto.randomUUID()}`,
        user_id: userId,
        keyword: normalizedKeyword,
        category_id: categoryId,
        confidence: 0.98,
        hit_count: 1,
        updated_at: nowIso,
      };

      const { data: inserted, error: insertError } = await supabase
        .from('classification_rules')
        .insert(newRule)
        .select('*')
        .single();

      if (insertError) {
        if (insertError.code === '23505') {
          const conflicted = await selectExistingRule();
          if (conflicted) {
            return updateExistingRule(conflicted);
          }
        }
        logSupabaseError('insert classification rule', insertError);
        throw new Error('Failed to save classification rule.');
      }

      if (!inserted) {
        throw new Error('Failed to save classification rule.');
      }

      return mapRowToRule(inserted as Record<string, unknown>);
    },
  };
}
