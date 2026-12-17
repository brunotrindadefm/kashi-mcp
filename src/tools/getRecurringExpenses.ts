import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KashiRepository } from '../data/repository.js';
import { detectRecurringExpenses } from '../domain/accounting.js';

function formatBrl(value: number): string {
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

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
    async (args) => {
      const [categories, transactions] = await Promise.all([
        repo.listCategories(),
        repo.listTransactions({ includeIgnored: false }),
      ]);

      const report = detectRecurringExpenses(
        transactions,
        categories,
        args.monthsBack
      );

      const summary = `${report.items.length} despesa(s) recorrente(s) nos últimos ${report.monthsAnalyzed} mês(es); total mensal estimado de ${formatBrl(
        report.estimatedMonthlyTotal
      )}.`;

      return {
        content: [
          {
            type: 'text',
            text: `${summary}\n\n${JSON.stringify(report)}`,
          },
        ],
      };
    }
  );
}
