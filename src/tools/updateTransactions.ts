import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KashiRepository } from '../data/repository.js';
import { roundCurrency } from '../domain/accounting.js';
import { extractMerchantKey } from '../domain/classifier.js';
import type {
  Category,
  Transaction,
  TransactionDiff,
  TransactionFieldChange,
} from '../domain/types.js';
import {
  createConfirmationToken,
  verifyConfirmationToken,
} from '../security/confirmation.js';
import type { WriteToolOptions } from './createTransaction.js';
import { toolErrorResult, withToolErrorBoundary } from './errors.js';
import { findCategoryByIdOrName } from './listCategories.js';

export function registerUpdateTransactionsTool(
  server: McpServer,
  repo: KashiRepository,
  options: WriteToolOptions
): void {
  server.registerTool(
    'update_transactions',
    {
      title: 'Atualizar Transações',
      description:
        'Atualiza em lote (1 a 25) categoria, descrição, valor, tipo, nota, recorrência, ignorar, conciliação ou confirmação de categoria em 2 etapas (confirm=false gera diff + confirmationToken; confirm=true aplica e aprende regra).',
      inputSchema: {
        transactionIds: z
          .array(z.string().trim().min(1))
          .min(1, 'Informe pelo menos 1 ID de transação.')
          .max(25, 'Limite máximo de 25 transações por lote.')
          .describe('Lista de IDs das transações a atualizar (1 a 25).'),
        patch: z
          .object({
            category: z
              .string()
              .trim()
              .min(1)
              .optional()
              .describe('ID ou nome da nova categoria.'),
            description: z
              .string()
              .trim()
              .min(1)
              .optional()
              .describe('Nova descrição.'),
            amount: z
              .number()
              .positive()
              .max(999999999.99)
              .optional()
              .describe('Novo valor positivo em reais.'),
            type: z
              .enum(['expense', 'income'])
              .optional()
              .describe('Novo tipo: expense ou income.'),
            note: z.string().optional().describe('Nova observação.'),
            isRecurring: z
              .boolean()
              .optional()
              .describe('Marcar/desmarcar como recorrente.'),
            isIgnored: z
              .boolean()
              .optional()
              .describe('Marcar/desmarcar como ignorada nos cálculos.'),
            reconciled: z
              .boolean()
              .optional()
              .describe('Marcar/desmarcar como conciliada.'),
            confirmCategory: z
              .boolean()
              .optional()
              .describe('Confirmar categoria sugerida e limpar revisão pendente.'),
          })
          .describe('Campos a atualizar nas transações selecionadas.'),
        rememberRule: z
          .boolean()
          .optional()
          .default(true)
          .describe(
            'Se true (padrão) e autoClassify ativo, aprende regra de classificação por comerciante.'
          ),
        confirm: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            'False (padrão) gera prévia com diffs e confirmationToken; true aplica após aprovação.'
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
      withToolErrorBoundary('update_transactions', async () => {
        if (options.readOnly) {
          return toolErrorResult(
            'Servidor em modo somente leitura (read-only). Atualização de transações está desabilitada.'
          );
        }

        const hasPatchField = Object.values(args.patch).some(
          (val) => val !== undefined
        );
        if (!hasPatchField) {
          return toolErrorResult(
            'Informe ao menos um campo em "patch" para atualizar.'
          );
        }

        const uniqueIds = Array.from(new Set(args.transactionIds));
        const [transactions, categories, profile] = await Promise.all([
          repo.getTransactionsByIds(uniqueIds),
          repo.listCategories(),
          repo.getProfile(),
        ]);

        const txById = new Map(transactions.map((tx) => [tx.id, tx]));
        const missingIds = uniqueIds.filter((id) => !txById.has(id));
        if (missingIds.length > 0) {
          return toolErrorResult(
            `Transação(ões) não encontrada(s): ${missingIds.join(', ')}`
          );
        }

        let resolvedCategory: Category | undefined;
        if (args.patch.category !== undefined) {
          resolvedCategory = findCategoryByIdOrName(
            args.patch.category,
            categories
          );
          if (!resolvedCategory) {
            const validNames = categories
              .map((c) => `${c.name} (${c.id})`)
              .join(', ');
            return toolErrorResult(
              `Categoria "${args.patch.category}" não encontrada. Categorias disponíveis: ${validNames}`
            );
          }
        }

        const categoryById = new Map(categories.map((c) => [c.id, c]));
        const normalizedPatch = {
          categoryId: resolvedCategory?.id,
          description: args.patch.description?.trim(),
          amount:
            args.patch.amount !== undefined
              ? roundCurrency(args.patch.amount)
              : undefined,
          type: args.patch.type,
          note:
            args.patch.note !== undefined ? args.patch.note.trim() : undefined,
          isRecurring: args.patch.isRecurring,
          isIgnored: args.patch.isIgnored,
          reconciled: args.patch.reconciled,
          confirmCategory: args.patch.confirmCategory,
        };

        const targetPendingCategoryConfirmation: boolean | undefined =
          normalizedPatch.confirmCategory === true
            ? false
            : normalizedPatch.confirmCategory === false
              ? true
              : normalizedPatch.categoryId !== undefined
                ? false
                : undefined;

        const rememberRule = Boolean(args.rememberRule);
        const shouldLearnRule =
          rememberRule &&
          profile.autoClassify &&
          normalizedPatch.confirmCategory !== false &&
          (resolvedCategory !== undefined ||
            normalizedPatch.confirmCategory === true);

        const diffs: TransactionDiff[] = uniqueIds.map((id) => {
          const tx = txById.get(id)!;
          const changes: TransactionFieldChange[] = [];

          if (
            normalizedPatch.categoryId !== undefined &&
            normalizedPatch.categoryId !== tx.categoryId
          ) {
            const beforeCat = categoryById.get(tx.categoryId);
            changes.push({
              field: 'categoryId',
              before: beforeCat
                ? `${beforeCat.name} (${tx.categoryId})`
                : tx.categoryId,
              after: `${resolvedCategory!.name} (${resolvedCategory!.id})`,
            });
          }
          if (
            normalizedPatch.description !== undefined &&
            normalizedPatch.description !== tx.description
          ) {
            changes.push({
              field: 'description',
              before: tx.description,
              after: normalizedPatch.description,
            });
          }
          if (
            normalizedPatch.amount !== undefined &&
            normalizedPatch.amount !== tx.amount
          ) {
            changes.push({
              field: 'amount',
              before: tx.amount,
              after: normalizedPatch.amount,
            });
          }
          if (
            normalizedPatch.type !== undefined &&
            normalizedPatch.type !== tx.type
          ) {
            changes.push({
              field: 'type',
              before: tx.type,
              after: normalizedPatch.type,
            });
          }
          if (
            normalizedPatch.note !== undefined &&
            normalizedPatch.note !== (tx.note ?? '')
          ) {
            changes.push({
              field: 'note',
              before: tx.note ?? null,
              after: normalizedPatch.note,
            });
          }
          if (
            normalizedPatch.isRecurring !== undefined &&
            normalizedPatch.isRecurring !== Boolean(tx.isRecurring)
          ) {
            changes.push({
              field: 'isRecurring',
              before: Boolean(tx.isRecurring),
              after: normalizedPatch.isRecurring,
            });
          }
          if (
            normalizedPatch.isIgnored !== undefined &&
            normalizedPatch.isIgnored !== Boolean(tx.isIgnored)
          ) {
            changes.push({
              field: 'isIgnored',
              before: Boolean(tx.isIgnored),
              after: normalizedPatch.isIgnored,
            });
          }
          if (
            normalizedPatch.reconciled !== undefined &&
            normalizedPatch.reconciled !== Boolean(tx.reconciled)
          ) {
            changes.push({
              field: 'reconciled',
              before: Boolean(tx.reconciled),
              after: normalizedPatch.reconciled,
            });
          }
          if (
            targetPendingCategoryConfirmation !== undefined &&
            targetPendingCategoryConfirmation !== tx.pendingCategoryConfirmation
          ) {
            changes.push({
              field: 'pendingCategoryConfirmation',
              before: tx.pendingCategoryConfirmation,
              after: targetPendingCategoryConfirmation,
            });
          }

          let ruleToLearn: TransactionDiff['ruleToLearn'];
          if (shouldLearnRule) {
            const targetCategory =
              resolvedCategory ?? categoryById.get(tx.categoryId);
            const keyword = extractMerchantKey(
              normalizedPatch.description ?? tx.description
            );
            if (targetCategory && keyword) {
              ruleToLearn = {
                keyword,
                categoryId: targetCategory.id,
                categoryName: targetCategory.name,
              };
            }
          }

          return {
            transactionId: tx.id,
            description: tx.description,
            date: tx.date,
            amount: tx.amount,
            changes,
            ...(ruleToLearn ? { ruleToLearn } : {}),
          };
        });

        const canonicalPayload = {
          transactionIds: [...uniqueIds].sort(),
          patch: {
            categoryId: normalizedPatch.categoryId ?? null,
            description: normalizedPatch.description ?? null,
            amount: normalizedPatch.amount ?? null,
            type: normalizedPatch.type ?? null,
            note: normalizedPatch.note ?? null,
            isRecurring: normalizedPatch.isRecurring ?? null,
            isIgnored: normalizedPatch.isIgnored ?? null,
            reconciled: normalizedPatch.reconciled ?? null,
            confirmCategory: normalizedPatch.confirmCategory ?? null,
          },
          rememberRule,
        };

        const userId = repo.getUserId();

        if (args.confirm !== true) {
          const pending = createConfirmationToken(
            'update_transactions',
            userId,
            canonicalPayload,
            options.confirmationSecret
          );

          const response = {
            status: 'approval_required',
            diffs,
            confirmationToken: pending.token,
            expiresAt: pending.expiresAt,
            instruction:
              'Peça aprovação explícita ao usuário mostrando as alterações propostas e só depois chame update_transactions novamente com confirm=true, os mesmos dados e confirmationToken.',
          };

          return {
            content: [
              {
                type: 'text',
                text: `Aprovação necessária para atualizar ${diffs.length} transação(ões).\n\n${JSON.stringify(
                  response
                )}`,
              },
            ],
          };
        }

        if (!args.confirmationToken) {
          return toolErrorResult(
            'confirmationToken é obrigatório quando confirm=true. Chame primeiro com confirm=false para obter o token.'
          );
        }

        const verification = verifyConfirmationToken(
          args.confirmationToken,
          'update_transactions',
          userId,
          canonicalPayload,
          options.confirmationSecret
        );

        if (!verification.ok) {
          return toolErrorResult(
            `Token de confirmação inválido ou expirado (${verification.reason}). Gere uma nova prévia com confirm=false.`
          );
        }

        const txPatch: Partial<Transaction> = {};
        if (targetPendingCategoryConfirmation !== undefined) {
          txPatch.pendingCategoryConfirmation =
            targetPendingCategoryConfirmation;
        }
        if (normalizedPatch.categoryId !== undefined) {
          txPatch.categoryId = normalizedPatch.categoryId;
        }
        if (normalizedPatch.description !== undefined) {
          txPatch.description = normalizedPatch.description;
        }
        if (normalizedPatch.amount !== undefined) {
          txPatch.amount = normalizedPatch.amount;
        }
        if (normalizedPatch.type !== undefined) {
          txPatch.type = normalizedPatch.type;
        }
        if (normalizedPatch.note !== undefined) {
          txPatch.note = normalizedPatch.note;
        }
        if (normalizedPatch.isRecurring !== undefined) {
          txPatch.isRecurring = normalizedPatch.isRecurring;
        }
        if (normalizedPatch.isIgnored !== undefined) {
          txPatch.isIgnored = normalizedPatch.isIgnored;
        }
        if (normalizedPatch.reconciled !== undefined) {
          txPatch.reconciled = normalizedPatch.reconciled;
        }

        const updatedTransactions = await Promise.all(
          uniqueIds.map((id) => repo.updateTransaction(id, txPatch))
        );

        const rulesByKeyword = new Map<string, string>();
        for (const diff of diffs) {
          if (diff.ruleToLearn) {
            rulesByKeyword.set(
              diff.ruleToLearn.keyword,
              diff.ruleToLearn.categoryId
            );
          }
        }

        const rulesLearned = await Promise.all(
          Array.from(rulesByKeyword.entries()).map(([keyword, categoryId]) =>
            repo.upsertClassificationRule(keyword, categoryId)
          )
        );

        const response = {
          status: 'updated',
          updatedCount: updatedTransactions.length,
          rulesLearned,
        };

        return {
          content: [
            {
              type: 'text',
              text: `${updatedTransactions.length} transação(ões) atualizada(s)${
                rulesLearned.length > 0
                  ? ` e ${rulesLearned.length} regra(s) aprendida(s)`
                  : ''
              }.\n\n${JSON.stringify(response)}`,
            },
          ],
        };
      })
  );
}
