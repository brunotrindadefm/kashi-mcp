import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KashiRepository } from '../data/repository.js';
import { detectRecurringExpenses } from '../domain/accounting.js';
import { getTodayInSaoPaulo, shiftYearMonth } from '../domain/date.js';
import {
  formatBrl,
  jsonToolResult,
  TRUNCATION_WARNING,
  withToolErrorBoundary,
} from './helpers.js';

export function registerGetRecurringExpensesTool(
  server: McpServer,
  repo: KashiRepository
): void {
  server.registerTool(
    'get_recurring_expenses',
    {
      title: 'Despesas Recorrentes',
      description:
        'Detecta assinaturas e gastos recorrentes nos últimos meses e estima o custo mensal recorrente.',
      inputSchema: {
        monthsBack: z
          .number()
          .int()
          .min(1)
          .max(12)
          .optional()
          .default(3)
          .describe('Quantidade de meses analisados (1 a 12, padrão 3).'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      withToolErrorBoundary('get_recurring_expenses', async () => {
        // Cover monthsBack plus a 1-month buffer so an early-month day with no
        // current-month expenses yet still anchors the full requested window.
        const currentYm = getTodayInSaoPaulo().slice(0, 7);
        const startDate = `${shiftYearMonth(currentYm, -args.monthsBack)}-01`;

        const [categories, transactions] = await Promise.all([
          repo.listCategories(),
          repo.listTransactions({
            type: 'expense',
            includeIgnored: false,
            startDate,
          }),
        ]);
        const truncated = repo.wasLastListTruncated?.() === true;

        const report = detectRecurringExpenses(
          transactions,
          categories,
          args.monthsBack
        );

        const summary = `${report.items.length} despesa(s) recorrente(s) nos últimos ${report.monthsAnalyzed} mês(es); total mensal estimado de ${formatBrl(
          report.estimatedMonthlyTotal
        )}.${truncated ? ` Aviso: ${TRUNCATION_WARNING}` : ''}`;

        return jsonToolResult(
          summary,
          truncated ? { ...report, warning: TRUNCATION_WARNING } : report
        );
      })
  );
}
