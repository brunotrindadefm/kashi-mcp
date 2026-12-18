import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KashiRepository } from '../data/repository.js';
import { jsonToolResult, withToolErrorBoundary } from './helpers.js';

export function registerListCategoriesTool(
  server: McpServer,
  repo: KashiRepository
): void {
  server.registerTool(
    'list_categories',
    {
      title: 'Listar Categorias',
      description:
        'Lista as categorias de despesas e receitas do usuário com ID, tipo e orçamento mensal configurado.',
      inputSchema: {
        type: z
          .enum(['expense', 'income', 'both'])
          .optional()
          .describe('Filtrar por tipo de categoria: expense, income ou both.'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      withToolErrorBoundary('list_categories', async () => {
        const allCategories = await repo.listCategories();
        const categories = args.type
          ? allCategories.filter((cat) => cat.type === args.type)
          : allCategories;

        const summary = `${categories.length} categoria(s) encontrada(s)${
          args.type ? ` (tipo: ${args.type})` : ''
        }.`;

        return jsonToolResult(summary, {
          total: categories.length,
          categories,
        });
      })
  );
}
