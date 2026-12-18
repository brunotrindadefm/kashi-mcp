import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { KashiRepository } from '../data/repository.js';
import { registerCreateTransactionTool } from './createTransaction.js';
import { registerGetRecurringExpensesTool } from './getRecurringExpenses.js';
import { registerGetSpendingSummaryTool } from './getSpendingSummary.js';
import type { WriteToolOptions } from './helpers.js';
import { registerListCategoriesTool } from './listCategories.js';
import { registerListTransactionsTool } from './listTransactions.js';
import { registerUpdateTransactionsTool } from './updateTransactions.js';

export type RegisterKashiToolsOptions = WriteToolOptions;

export function registerKashiTools(
  server: McpServer,
  repo: KashiRepository,
  options: RegisterKashiToolsOptions
): void {
  registerGetSpendingSummaryTool(server, repo);
  registerListTransactionsTool(server, repo);
  registerGetRecurringExpensesTool(server, repo);
  registerListCategoriesTool(server, repo);

  if (!options.readOnly) {
    registerCreateTransactionTool(server, repo, options);
    registerUpdateTransactionsTool(server, repo, options);
  }

  server.registerResource(
    'categories',
    'kashi://categories',
    {
      title: 'Categorias do Kashi',
      description: 'Lista de categorias e orçamentos mensais do usuário',
      mimeType: 'application/json',
    },
    async (uri) => {
      try {
        const categories = await repo.listCategories();
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(categories, null, 2),
            },
          ],
        };
      } catch (error) {
        console.error('[kashi-mcp] Resource "kashi://categories" failed:', error);
        throw new Error('Failed to load categories.');
      }
    }
  );
}
