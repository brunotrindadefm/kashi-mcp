import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KashiRepository } from '../data/repository.js';
import { normalizeText } from '../domain/classifier.js';
import type { Category } from '../domain/types.js';
import { withToolErrorBoundary } from './errors.js';

export function findCategoryByIdOrName(
  input: string,
  categories: Category[]
): Category | undefined {
  const trimmed = input.trim();
  if (!trimmed) {
    return undefined;
  }

  const exactId = categories.find((cat) => cat.id === trimmed);
  if (exactId) {
    return exactId;
  }

  const normalized = normalizeText(trimmed);
  return (
    categories.find((cat) => normalizeText(cat.id) === normalized) ??
    categories.find((cat) => normalizeText(cat.name) === normalized)
  );
}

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

        return {
          content: [
            {
              type: 'text',
              text: `${summary}\n\n${JSON.stringify({
                total: categories.length,
                categories,
              })}`,
            },
          ],
        };
      })
  );
}
