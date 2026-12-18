import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { DemoRepository } from '../src/data/demoRepo.js';
import { createKashiMcpServer } from '../src/server.js';

describe('MCP protocol integration', () => {
  it('exposes all 6 tools with expected annotations and kashi://categories resource', async () => {
    const repo = new DemoRepository();
    const server = createKashiMcpServer(repo, {
      readOnly: false,
      confirmationSecret: 'test-secret-0123456789abcdef',
    });
    const client = new Client({
      name: 'mcp-integration-client',
      version: '1.0.0',
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      const { tools } = await client.listTools();
      const toolsByName = new Map(tools.map((t) => [t.name, t]));

      expect(Array.from(toolsByName.keys()).sort()).toEqual([
        'create_transaction',
        'get_recurring_expenses',
        'get_spending_summary',
        'list_categories',
        'list_transactions',
        'update_transactions',
      ]);

      const readTools = [
        'get_spending_summary',
        'list_transactions',
        'get_recurring_expenses',
        'list_categories',
      ];
      for (const name of readTools) {
        expect(toolsByName.get(name)?.annotations?.readOnlyHint).toBe(true);
      }

      const writeTools = ['create_transaction', 'update_transactions'];
      for (const name of writeTools) {
        const annotations = toolsByName.get(name)?.annotations;
        expect(annotations?.readOnlyHint).toBe(false);
        expect(annotations?.idempotentHint).toBe(true);
      }

      const { resources } = await client.listResources();
      expect(resources.some((r) => r.uri === 'kashi://categories')).toBe(true);

      const categoryResource = await client.readResource({
        uri: 'kashi://categories',
      });
      const firstContent = categoryResource.contents[0];
      expect(firstContent).toBeDefined();
      expect('text' in firstContent).toBe(true);
      if ('text' in firstContent) {
        const parsed = JSON.parse(firstContent.text) as Array<{ id: string }>;
        expect(parsed).toHaveLength(10);
      }

      const summaryRes = await client.callTool({
        name: 'get_spending_summary',
        arguments: {},
      });
      expect(summaryRes.isError).toBeFalsy();
      const summaryContent = summaryRes.content as Array<{
        type: string;
        text?: string;
      }>;
      expect(summaryContent[0]?.type).toBe('text');
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it('omits write tools from tools/list when readOnly is true', async () => {
    const repo = new DemoRepository();
    const server = createKashiMcpServer(repo, {
      readOnly: true,
      confirmationSecret: 'test-secret-0123456789abcdef',
    });
    const client = new Client({
      name: 'mcp-readonly-client',
      version: '1.0.0',
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        'get_recurring_expenses',
        'get_spending_summary',
        'list_categories',
        'list_transactions',
      ]);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });
});
