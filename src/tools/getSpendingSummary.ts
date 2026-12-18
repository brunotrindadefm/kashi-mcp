import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KashiRepository } from '../data/repository.js';
import { computeSpendingSummary } from '../domain/accounting.js';
import { normalizeText } from '../domain/classifier.js';
import {
  getCurrentMonthRange,
  getMonthRange,
  getPreviousPeriodRange,
  isValidIsoDate,
} from '../domain/date.js';
import {
  errorResult,
  formatBrl,
  jsonToolResult,
  TRUNCATION_WARNING,
  withToolErrorBoundary,
} from './helpers.js';

const MONTH_PATTERN = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;

export function registerGetSpendingSummaryTool(
  server: McpServer,
  repo: KashiRepository
): void {
  server.registerTool(
    'get_spending_summary',
    {
      title: 'Resumo de Gastos',
      description:
        'Consolida totais de gastos, receitas, saldo, média diária, comparação com período anterior, uso de orçamento por categoria e top estabelecimentos.',
      inputSchema: {
        month: z
          .string()
          .optional()
          .describe(
            'Mês no formato YYYY-MM (ex: 2026-04). Padrão: mês atual em America/Sao_Paulo.'
          ),
        startDate: z
          .string()
          .optional()
          .describe('Data inicial YYYY-MM-DD (usar junto com endDate).'),
        endDate: z
          .string()
          .optional()
          .describe('Data final YYYY-MM-DD (usar junto com startDate).'),
        sourceApp: z
          .string()
          .optional()
          .describe('Filtrar por aplicativo de origem (ex: Nubank, Itaú).'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      withToolErrorBoundary('get_spending_summary', async () => {
        if (args.month && (args.startDate || args.endDate)) {
          return errorResult(
            'Informe apenas "month" (YYYY-MM) OU o par "startDate" e "endDate" (YYYY-MM-DD), não ambos.'
          );
        }

        let period: { startDate: string; endDate: string };
        if (args.month !== undefined) {
          if (!MONTH_PATTERN.test(args.month)) {
            return errorResult(
              'Parâmetro "month" inválido. Use o formato YYYY-MM (ex: 2026-04).'
            );
          }
          period = getMonthRange(args.month);
        } else if (args.startDate !== undefined || args.endDate !== undefined) {
          if (!args.startDate || !args.endDate) {
            return errorResult(
              'Informe tanto "startDate" quanto "endDate" no formato YYYY-MM-DD.'
            );
          }
          if (!isValidIsoDate(args.startDate) || !isValidIsoDate(args.endDate)) {
            return errorResult(
              'Data inválida em "startDate" ou "endDate". Use o formato YYYY-MM-DD válido.'
            );
          }
          if (args.startDate > args.endDate) {
            return errorResult(
              '"startDate" deve ser anterior ou igual a "endDate".'
            );
          }
          period = { startDate: args.startDate, endDate: args.endDate };
        } else {
          period = getCurrentMonthRange();
        }

        const prevPeriod = getPreviousPeriodRange(
          period.startDate,
          period.endDate
        );

        const [categories, currentTxs, previousTxs] = await Promise.all([
          repo.listCategories(),
          repo.listTransactions({
            startDate: period.startDate,
            endDate: period.endDate,
            includeIgnored: true,
          }),
          repo.listTransactions({
            startDate: prevPeriod.startDate,
            endDate: prevPeriod.endDate,
            includeIgnored: true,
          }),
        ]);
        const truncated = repo.wasLastListTruncated?.() === true;

        const sourceFilter = args.sourceApp
          ? normalizeText(args.sourceApp)
          : undefined;
        const filterBySourceApp = <T extends { sourceApp?: string }>(
          items: T[]
        ) =>
          sourceFilter
            ? items.filter((tx) =>
                normalizeText(tx.sourceApp ?? '').includes(sourceFilter)
              )
            : items;

        const summary = computeSpendingSummary(
          filterBySourceApp(currentTxs),
          categories,
          period,
          filterBySourceApp(previousTxs)
        );

        const summaryLine = `Resumo (${summary.period.startDate} a ${summary.period.endDate})${
          args.sourceApp ? ` [${args.sourceApp}]` : ''
        }: Gastos ${formatBrl(summary.totals.totalSpent)} | Receitas ${formatBrl(
          summary.totals.totalIncome
        )} | Saldo ${formatBrl(summary.totals.balance)}.${
          truncated ? ` Aviso: ${TRUNCATION_WARNING}` : ''
        }`;

        return jsonToolResult(
          summaryLine,
          truncated ? { ...summary, warning: TRUNCATION_WARNING } : summary
        );
      })
  );
}
