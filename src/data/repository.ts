import type {
  Category,
  ClassificationRule,
  Transaction,
  TransactionFilters,
  UserProfile,
} from '../domain/types.js';

export interface KashiRepository {
  getUserId(): string;
  getProfile(): Promise<UserProfile>;
  listCategories(): Promise<Category[]>;
  listRules(): Promise<ClassificationRule[]>;
  listTransactions(filters?: TransactionFilters): Promise<Transaction[]>;
  wasLastListTruncated?(): boolean;
  getTransactionsByIds(ids: string[]): Promise<Transaction[]>;
  findTransactionByExternalId(externalId: string): Promise<Transaction | null>;
  createTransaction(
    tx: Transaction
  ): Promise<{ transaction: Transaction; deduplicated: boolean }>;
  updateTransaction(
    id: string,
    patch: Partial<Transaction>
  ): Promise<Transaction>;
  upsertClassificationRule(
    keyword: string,
    categoryId: string
  ): Promise<ClassificationRule>;
}
