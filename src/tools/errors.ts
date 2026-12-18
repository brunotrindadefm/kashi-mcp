export function toolErrorResult(message: string) {
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: message }],
  };
}

export async function withToolErrorBoundary<T>(
  toolName: string,
  fn: () => Promise<T>
): Promise<T | ReturnType<typeof toolErrorResult>> {
  try {
    return await fn();
  } catch (error) {
    console.error(`[kashi-mcp] Tool "${toolName}" failed:`, error);
    return toolErrorResult(
      `Erro interno ao executar "${toolName}". Tente novamente em instantes.`
    );
  }
}
