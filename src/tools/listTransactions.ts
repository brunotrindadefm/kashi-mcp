import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KashiRepository } from '../data/repository.js';
import { filterAndPaginateTransactions } from '../domain/accounting.js';
import { isValidIsoDate } from '../domain/date.js';
import { toolErrorResult, withToolErrorBoundary } from './errors.js';

export function registerListTransactionsTool(
  server: McpServer,
  repo: KashiRepository
): void {
  server.registerTool(
    'list_transactions',
    {
      title: 'Listar Transações',
      description:
        'Lista e pagina transações individuais com filtros por período, tipo, categoria, busca textual, origem, fila de revisão e faixa de valor.',
      inputSchema: {
        startDate: z
          .string()
          .optional()
          .describe('Data inicial YYYY-MM-DD (inclusive).'),
        endDate: z
          .string()
          .optional()
          .describe('Data final YYYY-MM-DD (inclusive).'),
        type: z
          .enum(['expense', 'income'])
          .optional()
          .describe('Tipo da transação: expense ou income.'),
        category: z
          .string()
          .optional()
          .describe('ID ou nome da categoria para filtrar.'),
        search: z
          .string()
          .optional()
          .describe('Texto para buscar na descrição, nota ou app de origem.'),
        source: z
          .enum(['notification', 'manual', 'import'])
          .optional()
          .describe('Origem do registro: notification, manual ou import.'),
        sourceApp: z
          .string()
          .optional()
          .describe('Aplicativo de origem (ex: Nubank, Inter, Kashi MCP).'),
        queue: z
          .enum(['all', 'pending_review', 'unreconciled'])
          .optional()
          .describe('Fila de revisão: all, pending_review ou unreconciled.'),
        includeIgnored: z
          .boolean()
          .optional()
          .describe('Se true, inclui transações marcadas como ignoradas.'),
        minAmount: z
          .number()
          .nonnegative()
          .optional()
          .describe('Valor mínimo (R$).'),
        maxAmount: z
          .number()
          .nonnegative()
          .optional()
          .describe('Valor máximo (R$).'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .default(20)
          .describe('Quantidade por página (1 a 50, padrão 20).'),
        cursor: z
          .string()
          .optional()
          .describe('Cursor de paginação retornado pela chamada anterior.'),
        includeRawNotification: z
          .boolean()
          .optional()
          .default(false)
          .describe('Se true, inclui o texto bruto da notificação bancária.'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      withToolErrorBoundary('list_transactions', async () => {
        if (args.startDate !== undefined && !isValidIsoDate(args.startDate)) {
          return toolErrorResult(
            'Parâmetro "startDate" inválido. Use o formato YYYY-MM-DD.'
          );
        }
        if (args.endDate !== undefined && !isValidIsoDate(args.endDate)) {
          return toolErrorResult(
            'Parâmetro "endDate" inválido. Use o formato YYYY-MM-DD.'
          );
        }
        if (
          args.startDate !== undefined &&
          args.endDate !== undefined &&
          args.startDate > args.endDate
        ) {
          return toolErrorResult(
            '"startDate" deve ser anterior ou igual a "endDate".'
          );
        }
        if (
          args.minAmount !== undefined &&
          args.maxAmount !== undefined &&
          args.minAmount > args.maxAmount
        ) {
          return toolErrorResult(
            '"minAmount" deve ser menor ou igual a "maxAmount".'
          );
        }

        const effectiveIncludeIgnored =
          args.includeIgnored ??
          (args.queue === 'pending_review' || args.queue === 'unreconciled');

        const [categories, transactions] = await Promise.all([
          repo.listCategories(),
          repo.listTransactions({
            startDate: args.startDate,
            endDate: args.endDate,
            type: args.type,
            source: args.source,
            minAmount: args.minAmount,
            maxAmount: args.maxAmount,
            includeIgnored: effectiveIncludeIgnored,
          }),
        ]);

        let page;
        try {
          page = filterAndPaginateTransactions(transactions, categories, {
            startDate: args.startDate,
            endDate: args.endDate,
            type: args.type,
            category: args.category,
            search: args.search,
            source: args.source,
            sourceApp: args.sourceApp,
            queue: args.queue,
            includeIgnored: args.includeIgnored,
            minAmount: args.minAmount,
            maxAmount: args.maxAmount,
            limit: args.limit,
            cursor: args.cursor,
            includeRawNotification: args.includeRawNotification,
          });
        } catch (error) {
          return toolErrorResult(
            error instanceof Error
              ? error.message
              : 'Parâmetros de listagem inválidos.'
          );
        }

        const summary = `${page.items.length} de ${page.totalCount} transação(ões) listada(s)${
          page.hasMore ? ' (há mais páginas)' : ''
        }.`;

        return {
          content: [
            {
              type: 'text',
              text: `${summary}\n\n${JSON.stringify(page)}`,
            },
          ],
        };
      })
  );
}
