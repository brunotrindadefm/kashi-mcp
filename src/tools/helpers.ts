import { normalizeText } from '../domain/classifier.js';
import type { Category } from '../domain/types.js';

export interface WriteToolOptions {
  readOnly?: boolean;
  confirmationSecret: string;
}

export const TRUNCATION_WARNING =
  'Limite máximo de 15.000 transações atingido; os resultados podem estar truncados.';

export function errorResult(message: string) {
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: message }],
  };
}

export async function withToolErrorBoundary<T>(
  toolName: string,
  fn: () => Promise<T>
): Promise<T | ReturnType<typeof errorResult>> {
  try {
    return await fn();
  } catch (error) {
    console.error(`[kashi-mcp] Tool "${toolName}" failed:`, error);
    return errorResult(
      `Erro interno ao executar "${toolName}". Tente novamente em instantes.`
    );
  }
}

export function jsonToolResult(summary: string, payload: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: `${summary}\n\n${JSON.stringify(payload)}`,
      },
    ],
  };
}

export function formatBrl(value: number): string {
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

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

export function formatMissingCategoryError(
  input: string,
  categories: Category[]
): string {
  const validNames = categories.map((c) => `${c.name} (${c.id})`).join(', ');
  return `Categoria "${input}" não encontrada. Categorias disponíveis: ${validNames}`;
}
