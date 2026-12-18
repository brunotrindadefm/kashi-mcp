export type CategoryType = 'expense' | 'income' | 'both';

export interface Category {
  id: string;
  name: string;
  type: CategoryType;
  color: string;
  icon: string;
  isDefault?: boolean;
  monthlyBudget?: number;
}

export type TransactionType = 'expense' | 'income';

export type TransactionSource = 'notification' | 'manual' | 'import';

export interface Transaction {
  id: string;
  externalId?: string;
  description: string;
  amount: number;
  type: TransactionType;
  categoryId: string;
  suggestedCategoryId?: string;
  pendingCategoryConfirmation: boolean;
  source: TransactionSource;
  sourceApp?: string;
  rawNotification?: string;
  note?: string;
  isRecurring?: boolean;
  isIgnored?: boolean;
  isRefund?: boolean;
  reconciled?: boolean;
  date: string; // YYYY-MM-DD
  createdAt: string; // ISO timestamp
}

export interface ClassificationRule {
  id: string;
  keyword: string;
  categoryId: string;
  hitCount: number;
  updatedAt: string;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  autoClassify: boolean;
  privacyMode?: boolean;
}

export interface ClassificationMatch {
  categoryId: string;
  categoryName: string;
  confidence: number;
  reason: 'memory' | 'keyword' | 'fallback';
  matchedKeyword?: string;
}

export type TransactionQueueFilter = 'all' | 'pending_review' | 'unreconciled';

export interface TransactionFilters {
  startDate?: string;
  endDate?: string;
  type?: TransactionType;
  category?: string;
  search?: string;
  source?: TransactionSource;
  sourceApp?: string;
  queue?: TransactionQueueFilter;
  includeIgnored?: boolean;
  minAmount?: number;
  maxAmount?: number;
  limit?: number;
  cursor?: string;
  includeRawNotification?: boolean;
}

export interface TransactionListItem {
  id: string;
  externalId?: string;
  description: string;
  amount: number;
  type: TransactionType;
  categoryId: string;
  categoryName: string;
  pendingCategoryConfirmation: boolean;
  source: TransactionSource;
  sourceApp?: string;
  note?: string;
  isRecurring: boolean;
  isIgnored: boolean;
  isRefund: boolean;
  reconciled: boolean;
  date: string;
  createdAt: string;
  rawNotification?: string;
}

export interface PaginatedTransactions {
  items: TransactionListItem[];
  totalCount: number;
  limit: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export type BudgetStatus = 'ok' | 'warning' | 'exceeded' | 'unbudgeted';

export interface CategoryBreakdown {
  categoryId: string;
  categoryName: string;
  type: CategoryType;
  totalSpent: number;
  transactionCount: number;
  monthlyBudget?: number;
  usagePct?: number;
  budgetStatus: BudgetStatus;
}

export interface MerchantSummary {
  merchantKey: string;
  displayName: string;
  totalSpent: number;
  transactionCount: number;
}

export interface SpendingSummary {
  period: {
    startDate: string;
    endDate: string;
    elapsedDays: number;
  };
  totals: {
    totalSpent: number;
    totalIncome: number;
    balance: number;
    dailyAverage: number;
  };
  pace: {
    comparisonWindow: 'mtd' | 'full_period';
    previousStartDate: string;
    previousEndDate: string;
    previousTotalSpent: number;
    previousFullPeriodTotalSpent: number;
    deltaAmount: number;
    deltaPct: number | null;
  };
  categories: CategoryBreakdown[];
  topMerchants: MerchantSummary[];
  counts: {
    total: number;
    expenses: number;
    incomes: number;
    refunds: number;
    ignored: number;
    pendingReview: number;
    unreconciled: number;
  };
}

export interface RecurringExpenseItem {
  merchantKey: string;
  description: string;
  categoryId: string;
  categoryName: string;
  estimatedAmount: number;
  occurrences: number;
  distinctMonths: number;
  lastDate: string;
  explicitlyMarked: boolean;
  sourceApp?: string;
}

export interface RecurringExpensesReport {
  monthsAnalyzed: number;
  estimatedMonthlyTotal: number;
  items: RecurringExpenseItem[];
}

export interface CreateTransactionInput {
  description: string;
  amount: number;
  type: TransactionType;
  category?: string;
  date?: string;
  sourceApp?: string;
  note?: string;
  isRecurring?: boolean;
  isRefund?: boolean;
  idempotencyKey?: string;
}

export interface UpdateTransactionPatch {
  category?: string;
  description?: string;
  amount?: number;
  type?: TransactionType;
  note?: string;
  isRecurring?: boolean;
  isIgnored?: boolean;
  reconciled?: boolean;
  confirmCategory?: boolean;
}

export interface TransactionFieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface TransactionDiff {
  transactionId: string;
  description: string;
  date: string;
  amount: number;
  changes: TransactionFieldChange[];
  ruleToLearn?: {
    keyword: string;
    categoryId: string;
    categoryName: string;
  };
}

export interface PendingConfirmationPayload {
  token: string;
  expiresAt: string;
}
