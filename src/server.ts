import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { KashiRepository } from './data/repository.js';
import {
  registerKashiTools,
  type RegisterKashiToolsOptions,
} from './tools/index.js';

export type CreateKashiMcpServerOptions = RegisterKashiToolsOptions;

export function createKashiMcpServer(
  repo: KashiRepository,
  options: CreateKashiMcpServerOptions
): McpServer {
  const server = new McpServer({
    name: 'kashi-mcp',
    version: '0.1.0',
  });

  registerKashiTools(server, repo, options);
  return server;
}
