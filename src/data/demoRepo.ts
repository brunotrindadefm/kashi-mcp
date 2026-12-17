import { sortTransactionsDesc } from '../domain/accounting.js';
import { normalizeText } from '../domain/classifier.js';
import { getTodayInSaoPaulo, shiftYearMonth } from '../domain/date.js';
import type {
  Category,
  ClassificationRule,
  Transaction,
  TransactionFilters,
  UserProfile,
} from '../domain/types.js';
import type { KashiRepository } from './repository.js';

export const DEFAULT_CATEGORIES: Category[] = [
  {
    id: 'cat-food',
    name: 'Comida',
    type: 'expense',
    color: '#ff7a59',
    icon: 'Utensils',
    isDefault: true,
    monthlyBudget: 1200,
  },
  {
    id: 'cat-market',
    name: 'Mercado',
    type: 'expense',
    color: '#34d399',
    icon: 'ShoppingCart',
    isDefault: true,
    monthlyBudget: 1500,
  },
  {
    id: 'cat-transport',
    name: 'Transporte',
    type: 'expense',
    color: '#38bdf8',
    icon: 'Car',
    isDefault: true,
    monthlyBudget: 600,
  },
  {
    id: 'cat-housing',
    name: 'Moradia',
    type: 'expense',
    color: '#7c6cf6',
    icon: 'Home',
    isDefault: true,
  },
  {
    id: 'cat-subscriptions',
    name: 'Assinaturas',
    type: 'expense',
    color: '#f472b6',
    icon: 'CreditCard',
    isDefault: true,
    monthlyBudget: 350,
  },
  {
    id: 'cat-health',
    name: 'Saúde',
    type: 'expense',
    color: '#fb7185',
    icon: 'HeartPulse',
    isDefault: true,
  },
  {
    id: 'cat-leisure',
    name: 'Lazer',
    type: 'expense',
    color: '#f5b742',
    icon: 'Ticket',
    isDefault: true,
    monthlyBudget: 500,
  },
  {
    id: 'cat-shopping',
    name: 'Compras',
    type: 'expense',
    color: '#6366f1',
    icon: 'ShoppingBag',
    isDefault: true,
    monthlyBudget: 800,
  },
  {
    id: 'cat-income',
    name: 'Entradas',
    type: 'income',
    color: '#22c58b',
    icon: 'ArrowDownLeft',
    isDefault: true,
  },
  {
    id: 'cat-other',
    name: 'Outros',
    type: 'both',
    color: '#94a3b8',
    icon: 'LayoutGrid',
    isDefault: true,
  },
];

function clone<T>(value: T): T {
  return structuredClone(value);
}

function daysInMonth(ym: string): number {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m, 0);
  return dt.getUTCDate();
}

function resolveDateInMonth(
  currentYm: string,
  currentDay: number,
  monthOffset: number,
  preferredDay: number
): string {
  const targetYm = shiftYearMonth(currentYm, monthOffset);
  const maxDay =
    monthOffset === 0
      ? Math.min(daysInMonth(targetYm), Math.max(1, currentDay))
      : daysInMonth(targetYm);
  const day = Math.max(1, Math.min(preferredDay, maxDay));
  return `${targetYm}-${String(day).padStart(2, '0')}`;
}

function buildSeedTransactions(todayIso: string): Transaction[] {
  const currentYm = todayIso.slice(0, 7);
  const currentDay = Number(todayIso.slice(8, 10));

  let seq = 1;
  const makeTx = (
    monthOffset: number,
    preferredDay: number,
    fields: Omit<Transaction, 'id' | 'date' | 'createdAt'>
  ): Transaction => {
    const idNum = String(seq++).padStart(3, '0');
    const date = resolveDateInMonth(currentYm, currentDay, monthOffset, preferredDay);
    const createdAt = `${date}T${String(10 + (seq % 11)).padStart(2, '0')}:${String(
      (seq * 7) % 60
    ).padStart(2, '0')}:00.000Z`;
    return {
      id: `demo-tx-${idNum}`,
      date,
      createdAt,
      ...fields,
    };
  };

  return [
    // Two months ago (-2)
    makeTx(-2, 5, {
      description: 'Salário Mensal',
      amount: 7800,
      type: 'income',
      categoryId: 'cat-income',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      reconciled: true,
    }),
    makeTx(-2, 5, {
      description: 'Recarga iFood Benefícios',
      amount: 950,
      type: 'income',
      categoryId: 'cat-income',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'iFood Benefícios',
      reconciled: true,
    }),
    makeTx(-2, 6, {
      description: 'Supernosso Savassi',
      amount: 412.5,
      type: 'expense',
      categoryId: 'cat-market',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-2, 7, {
      description: 'Netflix',
      amount: 55.9,
      type: 'expense',
      categoryId: 'cat-subscriptions',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(-2, 8, {
      description: 'Spotify Premium',
      amount: 21.9,
      type: 'expense',
      categoryId: 'cat-subscriptions',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(-2, 9, {
      description: 'iFood *Madero',
      amount: 89.9,
      type: 'expense',
      categoryId: 'cat-food',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'iFood Benefícios',
      reconciled: true,
    }),
    makeTx(-2, 10, {
      description: 'Aluguel Residencial',
      amount: 2200,
      type: 'expense',
      categoryId: 'cat-housing',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      reconciled: true,
    }),
    makeTx(-2, 10, {
      description: 'Vivo Fibra',
      amount: 119.9,
      type: 'expense',
      categoryId: 'cat-housing',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(-2, 12, {
      description: 'Smart Fit',
      amount: 129.9,
      type: 'expense',
      categoryId: 'cat-health',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(-2, 14, {
      description: 'Uber *Trip Centro',
      amount: 34.8,
      type: 'expense',
      categoryId: 'cat-transport',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-2, 16, {
      description: 'Droga Raia Filial 12',
      amount: 68.4,
      type: 'expense',
      categoryId: 'cat-health',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-2, 18, {
      description: 'Cinemark BH Shopping',
      amount: 76,
      type: 'expense',
      categoryId: 'cat-leisure',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-2, 21, {
      description: 'Mercado Livre Pedido',
      amount: 189,
      type: 'expense',
      categoryId: 'cat-shopping',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-2, 24, {
      description: 'Padaria Pão Dourado',
      amount: 32.5,
      type: 'expense',
      categoryId: 'cat-food',
      pendingCategoryConfirmation: false,
      source: 'manual',
      sourceApp: 'Manual',
      reconciled: true,
    }),

    // Previous month (-1)
    makeTx(-1, 5, {
      description: 'Salário Mensal',
      amount: 7800,
      type: 'income',
      categoryId: 'cat-income',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      reconciled: true,
    }),
    makeTx(-1, 5, {
      description: 'Recarga iFood Benefícios',
      amount: 950,
      type: 'income',
      categoryId: 'cat-income',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'iFood Benefícios',
      reconciled: true,
    }),
    makeTx(-1, 6, {
      description: 'Verdemar Supermercado',
      amount: 486.3,
      type: 'expense',
      categoryId: 'cat-market',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-1, 7, {
      description: 'Netflix',
      amount: 55.9,
      type: 'expense',
      categoryId: 'cat-subscriptions',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(-1, 8, {
      description: 'Spotify Premium',
      amount: 21.9,
      type: 'expense',
      categoryId: 'cat-subscriptions',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(-1, 10, {
      description: 'Aluguel Residencial',
      amount: 2200,
      type: 'expense',
      categoryId: 'cat-housing',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      reconciled: true,
    }),
    makeTx(-1, 10, {
      description: 'Vivo Fibra',
      amount: 119.9,
      type: 'expense',
      categoryId: 'cat-housing',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(-1, 11, {
      description: 'iFood *Sushi House',
      amount: 114,
      type: 'expense',
      categoryId: 'cat-food',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'iFood Benefícios',
      reconciled: true,
    }),
    makeTx(-1, 12, {
      description: 'Smart Fit',
      amount: 129.9,
      type: 'expense',
      categoryId: 'cat-health',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(-1, 15, {
      description: '99*Corrida Pampulha',
      amount: 42.5,
      type: 'expense',
      categoryId: 'cat-transport',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-1, 19, {
      description: 'Posto Shell Savassi',
      amount: 195,
      type: 'expense',
      categoryId: 'cat-transport',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-1, 22, {
      description: 'Sympla Show BH',
      amount: 160,
      type: 'expense',
      categoryId: 'cat-leisure',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-1, 25, {
      description: 'Amazon Brasil',
      amount: 249.9,
      type: 'expense',
      categoryId: 'cat-shopping',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(-1, 27, {
      description: 'Café da Esquina',
      amount: 24,
      type: 'expense',
      categoryId: 'cat-food',
      pendingCategoryConfirmation: false,
      source: 'manual',
      sourceApp: 'Manual',
      reconciled: true,
    }),

    // Current month (0)
    makeTx(0, 5, {
      description: 'Salário Mensal',
      amount: 7800,
      type: 'income',
      categoryId: 'cat-income',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      reconciled: true,
    }),
    makeTx(0, 5, {
      description: 'Recarga iFood Benefícios',
      amount: 950,
      type: 'income',
      categoryId: 'cat-income',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'iFood Benefícios',
      reconciled: true,
    }),
    makeTx(0, 7, {
      description: 'Netflix',
      amount: 55.9,
      type: 'expense',
      categoryId: 'cat-subscriptions',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(0, 8, {
      description: 'Spotify Premium',
      amount: 21.9,
      type: 'expense',
      categoryId: 'cat-subscriptions',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(0, 10, {
      description: 'Aluguel Residencial',
      amount: 2200,
      type: 'expense',
      categoryId: 'cat-housing',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      reconciled: true,
    }),
    makeTx(0, 10, {
      description: 'Vivo Fibra',
      amount: 119.9,
      type: 'expense',
      categoryId: 'cat-housing',
      pendingCategoryConfirmation: false,
      source: 'import',
      sourceApp: 'Extrato',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(0, 10, {
      description: 'Pagamento da fatura Nubank',
      amount: 1840,
      type: 'expense',
      categoryId: 'cat-other',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isIgnored: true,
      reconciled: true,
      note: 'Pagamento interno de fatura',
    }),
    makeTx(0, 11, {
      description: 'iFood *Burger King',
      amount: 64.9,
      type: 'expense',
      categoryId: 'cat-food',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      reconciled: true,
    }),
    makeTx(0, 12, {
      description: 'Smart Fit',
      amount: 129.9,
      type: 'expense',
      categoryId: 'cat-health',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRecurring: true,
      reconciled: true,
    }),
    makeTx(0, 12, {
      description: 'Estorno - iFood *Burger King',
      amount: 24.9,
      type: 'income',
      categoryId: 'cat-food',
      pendingCategoryConfirmation: false,
      source: 'notification',
      sourceApp: 'Nubank',
      isRefund: true,
      reconciled: true,
    }),
    makeTx(0, 13, {
      description: 'Supermercados BH',
      amount: 378.4,
      type: 'expense',
      categoryId: 'cat-market',
      suggestedCategoryId: 'cat-market',
      pendingCategoryConfirmation: true,
      source: 'notification',
      sourceApp: 'iFood Benefícios',
      reconciled: true,
    }),
    makeTx(0, 14, {
      description: 'PIX Enviado - Empório Minas',
      amount: 92,
      type: 'expense',
      categoryId: 'cat-other',
      suggestedCategoryId: 'cat-other',
      pendingCategoryConfirmation: true,
      source: 'notification',
      sourceApp: 'Nubank',
      rawNotification:
        'Transferência de R$ 92,00 enviada via Pix para Empório Minas.',
      reconciled: false,
    }),
    makeTx(0, 15, {
      description: 'Uber *Trip Aeroporto',
      amount: 78.5,
      type: 'expense',
      categoryId: 'cat-transport',
      suggestedCategoryId: 'cat-transport',
      pendingCategoryConfirmation: true,
      source: 'notification',
      sourceApp: 'Nubank',
      rawNotification:
        'Compra de R$ 78,50 APROVADA em Uber *Trip Aeroporto para o cartão final 4321.',
      reconciled: false,
    }),
    makeTx(0, 16, {
      description: 'Feira Orgânica Central',
      amount: 65,
      type: 'expense',
      categoryId: 'cat-market',
      pendingCategoryConfirmation: false,
      source: 'manual',
      sourceApp: 'Manual',
      note: 'Compra da semana',
      reconciled: true,
    }),
  ];
}

export class DemoRepository implements KashiRepository {
  private readonly profile: UserProfile;
  private readonly categories: Category[];
  private transactions: Transaction[];
  private rules: ClassificationRule[];

  constructor(demoUserEmail = 'demo@kashi.app') {
    const todayIso = getTodayInSaoPaulo();
    this.profile = {
      id: 'demo-user',
      name: 'Demo Kashi',
      email: demoUserEmail,
      autoClassify: true,
      privacyMode: false,
    };
    this.categories = clone(DEFAULT_CATEGORIES);
    this.transactions = buildSeedTransactions(todayIso);
    this.rules = [
      {
        id: 'demo-rule-1',
        keyword: 'padaria central',
        categoryId: 'cat-food',
        hitCount: 5,
        updatedAt: `${todayIso}T12:00:00.000Z`,
      },
      {
        id: 'demo-rule-2',
        keyword: 'posto shell',
        categoryId: 'cat-transport',
        hitCount: 4,
        updatedAt: `${todayIso}T12:00:00.000Z`,
      },
      {
        id: 'demo-rule-3',
        keyword: 'drogaria araujo',
        categoryId: 'cat-health',
        hitCount: 3,
        updatedAt: `${todayIso}T12:00:00.000Z`,
      },
    ];
  }

  getUserId(): string {
    return this.profile.id;
  }

  async getProfile(): Promise<UserProfile> {
    return clone(this.profile);
  }

  async listCategories(): Promise<Category[]> {
    return clone(this.categories);
  }

  async listRules(): Promise<ClassificationRule[]> {
    return clone(this.rules);
  }

  async listTransactions(filters?: TransactionFilters): Promise<Transaction[]> {
    const filtered = this.transactions.filter((tx) => {
      if (filters?.includeIgnored === false && tx.isIgnored) return false;
      if (filters?.startDate && tx.date < filters.startDate) return false;
      if (filters?.endDate && tx.date > filters.endDate) return false;
      if (filters?.type && tx.type !== filters.type) return false;
      if (filters?.source && tx.source !== filters.source) return false;
      if (filters?.minAmount !== undefined && tx.amount < filters.minAmount) {
        return false;
      }
      if (filters?.maxAmount !== undefined && tx.amount > filters.maxAmount) {
        return false;
      }
      return true;
    });

    return clone(sortTransactionsDesc(filtered));
  }

  async getTransactionsByIds(ids: string[]): Promise<Transaction[]> {
    const idSet = new Set(ids);
    return clone(
      sortTransactionsDesc(this.transactions.filter((tx) => idSet.has(tx.id)))
    );
  }

  async findTransactionByExternalId(
    externalId: string
  ): Promise<Transaction | null> {
    const found = this.transactions.find((tx) => tx.externalId === externalId);
    return found ? clone(found) : null;
  }

  async createTransaction(
    tx: Transaction
  ): Promise<{ transaction: Transaction; deduplicated: boolean }> {
    if (tx.externalId) {
      const existing = this.transactions.find(
        (item) => item.externalId === tx.externalId
      );
      if (existing) {
        return { transaction: clone(existing), deduplicated: true };
      }
    }

    const stored = clone(tx);
    this.transactions.unshift(stored);
    return { transaction: clone(stored), deduplicated: false };
  }

  async updateTransaction(
    id: string,
    patch: Partial<Transaction>
  ): Promise<Transaction> {
    const idx = this.transactions.findIndex((tx) => tx.id === id);
    if (idx === -1) {
      throw new Error(`Transaction not found: ${id}`);
    }

    const updated = clone({
      ...this.transactions[idx],
      ...patch,
      id: this.transactions[idx].id,
    });
    this.transactions[idx] = updated;
    return clone(updated);
  }

  async upsertClassificationRule(
    keyword: string,
    categoryId: string
  ): Promise<ClassificationRule> {
    const normalizedKeyword = normalizeText(keyword);
    if (!normalizedKeyword) {
      throw new Error('Classification rule keyword must not be empty.');
    }

    const nowIso = new Date().toISOString();
    const existingIdx = this.rules.findIndex(
      (r) => normalizeText(r.keyword) === normalizedKeyword
    );

    if (existingIdx !== -1) {
      const existing = this.rules[existingIdx];
      const updated: ClassificationRule = {
        ...existing,
        keyword: normalizedKeyword,
        categoryId,
        hitCount: existing.hitCount + 1,
        updatedAt: nowIso,
      };
      this.rules[existingIdx] = updated;
      return clone(updated);
    }

    const created: ClassificationRule = {
      id: `demo-rule-${this.rules.length + 1}-${Date.now()}`,
      keyword: normalizedKeyword,
      categoryId,
      hitCount: 1,
      updatedAt: nowIso,
    };
    this.rules.push(created);
    return clone(created);
  }
}
