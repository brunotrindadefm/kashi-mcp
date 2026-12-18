import crypto from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KashiRepository } from '../data/repository.js';
import { roundCurrency } from '../domain/accounting.js';
import { classifyTransaction, normalizeText } from '../domain/classifier.js';
import { getTodayInSaoPaulo, isValidIsoDate } from '../domain/date.js';
import type {
  Category,
  Transaction,
  TransactionType,
} from '../domain/types.js';
import {
  createConfirmationToken,
  verifyConfirmationToken,
} from '../security/confirmation.js';
import {
  errorResult,
  findCategoryByIdOrName,
  formatMissingCategoryError,
  jsonToolResult,
  withToolErrorBoundary,
  type WriteToolOptions,
} from './helpers.js';

function pickFallbackCategory(
  type: TransactionType,
  categories: Category[]
): Category | undefined {
  const compatible = categories.filter(
    (c) => c.type === type || c.type === 'both'
  );
  return (
    compatible.find((c) => normalizeText(c.name) === 'outros') ??
    compatible.find((c) => c.isDefault) ??
    compatible[0] ??
    categories[0]
  );
}

function normalizeRefundDescription(desc: string, isRefund: boolean): string {
  const trimmed = desc.trim();
  if (!isRefund) {
    return trimmed;
  }
  if (/^estorno\b/i.test(trimmed)) {
    return trimmed;
  }
  return `Estorno - ${trimmed}`;
}

export function registerCreateTransactionTool(
  server: McpServer,
  repo: KashiRepository,
  options: WriteToolOptions
): void {
  server.registerTool(
    'create_transaction',
    {
      title: 'Criar Transação',
      description:
        'Cria uma nova transação (despesa, receita ou estorno) com confirmação obrigatória em 2 etapas: confirm=false gera prévia e confirmationToken; confirm=true com o token persiste com deduplicação idempotente.',
      inputSchema: {
        description: z
          .string()
          .trim()
          .min(1, 'Descrição não pode ser vazia.')
          .describe('Descrição da transação ou estabelecimento.'),
        amount: z
          .number()
          .positive('Valor deve ser maior que zero.')
          .max(999999999.99, 'Valor excede o limite permitido.')
          .describe('Valor positivo em reais (R$).'),
        type: z
          .enum(['expense', 'income'])
          .describe('Tipo: expense (despesa) ou income (receita).'),
        category: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            'ID ou nome da categoria. Se omitido, usa classificação automática.'
          ),
        date: z
          .string()
          .optional()
          .describe(
            'Data YYYY-MM-DD. Padrão: data atual em America/Sao_Paulo.'
          ),
        sourceApp: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Aplicativo de origem (padrão: Kashi MCP).'),
        note: z.string().optional().describe('Observação opcional.'),
        isRecurring: z
          .boolean()
          .optional()
          .default(false)
          .describe('Se true, marca como recorrente.'),
        isRefund: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            'Se true, força tipo income e prefixa "Estorno - " na descrição.'
          ),
        idempotencyKey: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Chave opcional de idempotência para evitar duplicidade.'),
        confirm: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            'False (padrão) gera prévia + confirmationToken; true executa após aprovação do usuário.'
          ),
        confirmationToken: z
          .string()
          .optional()
          .describe(
            'Token HMAC retornado na prévia (obrigatório quando confirm=true).'
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      withToolErrorBoundary('create_transaction', async () => {
        if (options.readOnly) {
          return errorResult(
            'Servidor em modo somente leitura (read-only). Criação de transações está desabilitada.'
          );
        }
        if (
          !options.confirmationSecret ||
          options.confirmationSecret.trim().length < 16
        ) {
          return errorResult(
            'Servidor sem segredo de confirmação válido configurado.'
          );
        }

        const txDate = args.date ?? getTodayInSaoPaulo();
        if (!isValidIsoDate(txDate)) {
          return errorResult(
            'Data inválida. Informe "date" no formato YYYY-MM-DD válido.'
          );
        }

        const isRefund = Boolean(args.isRefund);
        const effectiveType: TransactionType = isRefund ? 'income' : args.type;
        const description = normalizeRefundDescription(
          args.description,
          isRefund
        );
        const amount = roundCurrency(args.amount);
        if (amount <= 0) {
          return errorResult(
            'Valor deve ser maior que zero após arredondamento.'
          );
        }

        const sourceApp = args.sourceApp?.trim() || 'Kashi MCP';
        const note = args.note?.trim() || undefined;
        const isRecurring = Boolean(args.isRecurring);

        let categories: Category[];
        let resolvedCategory: Category | undefined;
        if (args.category !== undefined) {
          categories = await repo.listCategories();
          resolvedCategory = findCategoryByIdOrName(args.category, categories);
          if (!resolvedCategory) {
            return errorResult(
              formatMissingCategoryError(args.category, categories)
            );
          }
        } else {
          const [profile, loadedCategories, rules] = await Promise.all([
            repo.getProfile(),
            repo.listCategories(),
            repo.listRules(),
          ]);
          categories = loadedCategories;
          if (profile.autoClassify) {
            const match = classifyTransaction(
              description,
              effectiveType,
              categories,
              rules
            );
            resolvedCategory =
              categories.find((c) => c.id === match.categoryId) ??
              pickFallbackCategory(effectiveType, categories);
          } else {
            resolvedCategory = pickFallbackCategory(effectiveType, categories);
          }
        }

        if (!resolvedCategory) {
          return errorResult(
            'Nenhuma categoria disponível para associar à transação.'
          );
        }

        const idempotencySeed = args.idempotencyKey
          ? `key:${args.idempotencyKey}`
          : JSON.stringify({
              description,
              amount,
              type: effectiveType,
              categoryId: resolvedCategory.id,
              date: txDate,
              sourceApp,
              note: note ?? '',
              isRefund,
            });
        const externalId = `mcp-${crypto
          .createHash('sha256')
          .update(idempotencySeed)
          .digest('hex')
          .slice(0, 16)}`;

        const canonicalPayload = {
          description,
          amount,
          type: effectiveType,
          categoryId: resolvedCategory.id,
          date: txDate,
          sourceApp,
          note: note ?? null,
          isRecurring,
          isRefund,
          externalId,
        };

        const userId = repo.getUserId();

        if (args.confirm !== true) {
          const [existingDuplicate, pending] = await Promise.all([
            repo.findTransactionByExternalId(externalId),
            Promise.resolve(
              createConfirmationToken(
                'create_transaction',
                userId,
                canonicalPayload,
                options.confirmationSecret
              )
            ),
          ]);

          const preview = {
            ...canonicalPayload,
            categoryName: resolvedCategory.name,
          };

          const duplicateMeta = existingDuplicate
            ? {
                duplicateDetected: true as const,
                existingTransactionId: existingDuplicate.id,
                duplicateWarning:
                  'Já existe uma transação com o mesmo externalId. Confirmar sem alterações retornará o registro existente (deduplicated). Se esta for uma segunda compra legítima com os mesmos dados no mesmo dia, informe um "idempotencyKey" único.',
              }
            : {
                duplicateDetected: false as const,
              };

          const response = {
            status: 'approval_required',
            preview,
            ...duplicateMeta,
            confirmationToken: pending.token,
            expiresAt: pending.expiresAt,
            instruction:
              'Peça aprovação explícita ao usuário mostrando o resumo e só depois chame create_transaction novamente com confirm=true, os mesmos dados e confirmationToken.',
          };

          const duplicateNotice = existingDuplicate
            ? ` Aviso: transação duplicada detectada (${existingDuplicate.id}); use um idempotencyKey único se desejar criar um novo lançamento.`
            : '';

          return jsonToolResult(
            `Aprovação necessária para criar transação: ${description} (${amount.toFixed(
              2
            )} BRL, ${resolvedCategory.name}, ${txDate}).${duplicateNotice}`,
            response
          );
        }

        if (!args.confirmationToken) {
          return errorResult(
            'confirmationToken é obrigatório quando confirm=true. Chame primeiro com confirm=false para obter o token.'
          );
        }

        const verification = verifyConfirmationToken(
          args.confirmationToken,
          'create_transaction',
          userId,
          canonicalPayload,
          options.confirmationSecret
        );

        if (!verification.ok) {
          return errorResult(
            `Token de confirmação inválido ou expirado (${verification.reason}). Gere uma nova prévia com confirm=false.`
          );
        }

        const tx: Transaction = {
          id: crypto.randomUUID(),
          externalId,
          description,
          amount,
          type: effectiveType,
          categoryId: resolvedCategory.id,
          pendingCategoryConfirmation: false,
          source: 'manual',
          sourceApp,
          note,
          isRecurring,
          isIgnored: false,
          isRefund,
          reconciled: true,
          date: txDate,
          createdAt: new Date().toISOString(),
        };

        const { transaction, deduplicated } = await repo.createTransaction(tx);

        const response = {
          status: deduplicated ? 'deduplicated' : 'created',
          transaction,
        };

        return jsonToolResult(
          `${
            deduplicated
              ? 'Transação já existente retornada (idempotente)'
              : 'Transação criada com sucesso'
          }: ${transaction.description} (${transaction.id}).`,
          response
        );
      })
  );
}
