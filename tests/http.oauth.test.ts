import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { KashiMcpConfig } from '../src/config.js';
import { DemoRepository } from '../src/data/demoRepo.js';
import { createHttpServer } from '../src/transports/http.js';

function makeConfig(overrides: Partial<KashiMcpConfig> = {}): KashiMcpConfig {
  return {
    mode: 'supabase',
    supabaseUrl: 'https://example.supabase.co',
    supabaseAnonKey: 'anon-test-key',
    publicBaseUrl: 'https://kashi-mcp.example.com',
    confirmationSecret: 'test-secret-0123456789abcdef',
    readOnly: false,
    port: 0,
    corsOrigins: '*',
    demoUserEmail: 'demo@kashi.app',
    ...overrides,
  };
}

async function startServer(
  config: KashiMcpConfig,
  demoRepo?: DemoRepository
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = createHttpServer(config, demoRepo ? { demoRepo } : undefined);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('HTTP transport and OAuth 2.1 metadata', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await closeServer(s);
      }
    }
  });

  it('serves RFC 9728 metadata, 401 Bearer challenge, CORS preflight and health check in supabase mode', async () => {
    const config = makeConfig();
    const { server, baseUrl } = await startServer(config);
    servers.push(server);

    const metaRes = await fetch(
      `${baseUrl}/.well-known/oauth-protected-resource`
    );
    expect(metaRes.status).toBe(200);
    expect(metaRes.headers.get('cache-control')).toBe('no-store');
    expect(metaRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(metaRes.headers.get('access-control-expose-headers')).toContain(
      'WWW-Authenticate'
    );

    const metaJson = (await metaRes.json()) as {
      resource: string;
      authorization_servers: string[];
      bearer_methods_supported: string[];
    };
    expect(metaJson).toMatchObject({
      resource: 'https://kashi-mcp.example.com/mcp',
      authorization_servers: ['https://example.supabase.co/auth/v1'],
      bearer_methods_supported: ['header'],
    });

    const subMetaRes = await fetch(
      `${baseUrl}/.well-known/oauth-protected-resource/mcp`
    );
    expect(subMetaRes.status).toBe(200);
    const subMetaJson = await subMetaRes.json();
    expect(subMetaJson).toMatchObject({
      resource: 'https://kashi-mcp.example.com/mcp',
      authorization_servers: ['https://example.supabase.co/auth/v1'],
      bearer_methods_supported: ['header'],
    });

    const unauthRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(unauthRes.status).toBe(401);
    const wwwAuth = unauthRes.headers.get('www-authenticate') ?? '';
    expect(wwwAuth).toContain(
      'Bearer resource_metadata="https://kashi-mcp.example.com/.well-known/oauth-protected-resource"'
    );
    expect(unauthRes.headers.get('access-control-expose-headers')).toContain(
      'WWW-Authenticate'
    );
    const unauthBody = (await unauthRes.json()) as { error: string };
    expect(unauthBody.error).toBe('invalid_token');

    const optionsRes = await fetch(`${baseUrl}/mcp`, {
      method: 'OPTIONS',
    });
    expect(optionsRes.status).toBe(204);
    expect(optionsRes.headers.get('access-control-allow-methods')).toContain(
      'POST'
    );

    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      ok: true,
      service: 'kashi-mcp',
      mode: 'supabase',
      readOnly: false,
    });
  });

  it('serves Streamable HTTP MCP initialize, listTools and callTool in demo mode', async () => {
    const config = makeConfig({ mode: 'demo' });
    const demoRepo = new DemoRepository();
    const { server, baseUrl } = await startServer(config, demoRepo);
    servers.push(server);

    const transport = new StreamableHTTPClientTransport(
      new URL(`${baseUrl}/mcp`)
    );
    const client = new Client({ name: 'http-demo-client', version: '1.0.0' });

    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(6);

      const catRes = await client.callTool({
        name: 'list_categories',
        arguments: {},
      });
      expect(catRes.isError).toBeFalsy();
      const content = catRes.content as Array<{ type: string; text?: string }>;
      const first = content[0];
      expect(first?.type).toBe('text');
      if (first?.type === 'text' && typeof first.text === 'string') {
        const json = JSON.parse(
          first.text.slice(first.text.indexOf('\n\n') + 2)
        ) as {
          total: number;
          categories: unknown[];
        };
        expect(json.total).toBe(10);
        expect(json.categories).toHaveLength(10);
      }
    } finally {
      await transport.close();
      await client.close();
    }
  });

  it('prefers configured non-localhost publicBaseUrl over spoofed x-forwarded-host headers', async () => {
    const prevEnv = process.env.KASHI_MCP_PUBLIC_URL;
    delete process.env.KASHI_MCP_PUBLIC_URL;

    try {
      const config = makeConfig({
        publicBaseUrl: 'https://kashi-mcp.vercel.app',
      });
      const { server, baseUrl } = await startServer(config);
      servers.push(server);

      const metaRes = await fetch(
        `${baseUrl}/.well-known/oauth-protected-resource`,
        {
          headers: {
            'x-forwarded-host': 'attacker.evil',
            'x-forwarded-proto': 'http',
          },
        }
      );
      expect(metaRes.status).toBe(200);
      const metaJson = (await metaRes.json()) as { resource: string };
      expect(metaJson.resource).toBe('https://kashi-mcp.vercel.app/mcp');

      const unauthRes = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-host': 'attacker.evil',
          'x-forwarded-proto': 'http',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get('www-authenticate')).toContain(
        'resource_metadata="https://kashi-mcp.vercel.app/.well-known/oauth-protected-resource"'
      );
    } finally {
      if (prevEnv !== undefined) {
        process.env.KASHI_MCP_PUBLIC_URL = prevEnv;
      }
    }
  });

  it('falls back to x-forwarded-host only when publicBaseUrl is localhost and KASHI_MCP_PUBLIC_URL is unset', async () => {
    const prevEnv = process.env.KASHI_MCP_PUBLIC_URL;
    delete process.env.KASHI_MCP_PUBLIC_URL;

    try {
      const config = makeConfig({
        publicBaseUrl: 'http://localhost:3001',
      });
      const { server, baseUrl } = await startServer(config);
      servers.push(server);

      const metaRes = await fetch(
        `${baseUrl}/.well-known/oauth-protected-resource`,
        {
          headers: {
            'x-forwarded-host': 'preview.example.dev',
            'x-forwarded-proto': 'https',
          },
        }
      );
      expect(metaRes.status).toBe(200);
      const metaJson = (await metaRes.json()) as { resource: string };
      expect(metaJson.resource).toBe('https://preview.example.dev/mcp');
    } finally {
      if (prevEnv !== undefined) {
        process.env.KASHI_MCP_PUBLIC_URL = prevEnv;
      }
    }
  });
});
