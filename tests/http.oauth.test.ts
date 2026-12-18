import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import healthHandler from '../api/health.js';
import mcpHandler from '../api/mcp.js';
import oauthHandler from '../api/oauth-protected-resource.js';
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
    vi.restoreAllMocks();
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

  it('rejects GET and DELETE on /mcp with 405 while StreamableHTTPClientTransport still connects', async () => {
    const config = makeConfig({ mode: 'demo' });
    const demoRepo = new DemoRepository();
    const { server, baseUrl } = await startServer(config, demoRepo);
    servers.push(server);

    const getRes = await fetch(`${baseUrl}/mcp`, { method: 'GET' });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('allow')).toBe('POST, OPTIONS');
    expect(getRes.headers.get('cache-control')).toBe('no-store');
    expect(await getRes.json()).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });

    const delRes = await fetch(`${baseUrl}/mcp`, { method: 'DELETE' });
    expect(delRes.status).toBe(405);
    expect(delRes.headers.get('allow')).toBe('POST, OPTIONS');
    expect(delRes.headers.get('cache-control')).toBe('no-store');
    expect(await delRes.json()).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });

    const transport = new StreamableHTTPClientTransport(
      new URL(`${baseUrl}/mcp`)
    );
    const client = new Client({ name: 'http-405-client', version: '1.0.0' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(6);
    } finally {
      await transport.close();
      await client.close();
    }
  });

  it('ignores spoofed X-Forwarded-Host when publicBaseUrl is configured and sets Vary: Origin for non-wildcard CORS', async () => {
    const config = makeConfig({
      publicBaseUrl: 'https://trusted.kashi.app',
      corsOrigins: 'https://app.kashi.app',
    });
    const { server, baseUrl } = await startServer(config);
    servers.push(server);

    const metaRes = await fetch(
      `${baseUrl}/.well-known/oauth-protected-resource`,
      {
        headers: {
          'X-Forwarded-Host': 'evil.attacker.example',
          'X-Forwarded-Proto': 'http',
          Origin: 'https://app.kashi.app',
        },
      }
    );
    expect(metaRes.status).toBe(200);
    expect(metaRes.headers.get('access-control-allow-origin')).toBe(
      'https://app.kashi.app'
    );
    expect(metaRes.headers.get('vary')).toBe('Origin');
    expect(await metaRes.json()).toMatchObject({
      resource: 'https://trusted.kashi.app/mcp',
    });

    // Disallowed origin still gets Vary: Origin and omits Allow-Origin
    const unauthRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Host': 'evil.attacker.example',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('cache-control')).toBe('no-store');
    expect(unauthRes.headers.get('vary')).toBe('Origin');
    expect(unauthRes.headers.get('access-control-allow-origin')).toBeNull();
    expect(unauthRes.headers.get('www-authenticate')).toContain(
      'https://trusted.kashi.app/.well-known/oauth-protected-resource'
    );
  });

  it('returns 503 without WWW-Authenticate when Supabase auth throws and 500 when supabaseUrl is missing on OAuth metadata', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://example.supabase.co')) {
        return Promise.reject(new Error('network timeout'));
      }
      return originalFetch(input, init);
    });

    const config = makeConfig();
    const { server, baseUrl } = await startServer(config);
    servers.push(server);

    const mcpRes = await originalFetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer some.jwt.token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcpRes.status).toBe(503);
    expect(mcpRes.headers.get('cache-control')).toBe('no-store');
    expect(mcpRes.headers.get('www-authenticate')).toBeNull();
    expect(await mcpRes.json()).toMatchObject({
      error: 'server_error',
    });
    expect(errorSpy).toHaveBeenCalled();

    const misconfigured = makeConfig({ supabaseUrl: '' });
    const { server: s2, baseUrl: baseUrl2 } = await startServer(misconfigured);
    servers.push(s2);

    const metaRes = await originalFetch(
      `${baseUrl2}/.well-known/oauth-protected-resource`
    );
    expect(metaRes.status).toBe(500);
    expect(metaRes.headers.get('cache-control')).toBe('no-store');
    expect(await metaRes.json()).toMatchObject({
      error: 'server_misconfigured',
    });
  });

  it('handles malformed Host header cleanly and rejects POST on /health with 405', async () => {
    const config = makeConfig({ mode: 'demo' });
    const { server, baseUrl } = await startServer(config);
    servers.push(server);

    const port = Number(new URL(baseUrl).port);
    const badHostResult = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: '/health',
            method: 'GET',
            headers: { Host: 'malformed host:99999' },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              })
            );
          }
        );
        req.on('error', reject);
        req.end();
      }
    );
    expect(badHostResult.status).toBe(200);
    expect(JSON.parse(badHostResult.body)).toMatchObject({ ok: true });

    const healthPostRes = await fetch(`${baseUrl}/health`, { method: 'POST' });
    expect(healthPostRes.status).toBe(405);
    expect(healthPostRes.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
  });

  it('returns clean JSON 500 from Vercel handlers when loadConfig throws', async () => {
    const prevVercel = process.env.VERCEL;
    const prevMode = process.env.KASHI_MCP_MODE;
    const prevSecret = process.env.KASHI_MCP_CONFIRMATION_SECRET;
    const prevReadOnly = process.env.KASHI_MCP_READ_ONLY;

    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.VERCEL = '1';
    process.env.KASHI_MCP_MODE = 'supabase';
    delete process.env.KASHI_MCP_CONFIRMATION_SECRET;
    delete process.env.KASHI_MCP_READ_ONLY;

    const makeMockRes = () => {
      const headers = new Map<string, string>();
      let endedBody = '';
      const res = {
        statusCode: 200,
        headersSent: false,
        writableEnded: false,
        setHeader(name: string, value: string) {
          headers.set(name.toLowerCase(), value);
        },
        end(chunk?: string) {
          if (chunk) endedBody += chunk;
          res.headersSent = true;
          res.writableEnded = true;
        },
        headers,
        getBody: () => endedBody,
      };
      return res;
    };

    try {
      const req = { method: 'GET', headers: {} } as never;

      const res1 = makeMockRes();
      healthHandler(req, res1 as never);
      expect(res1.statusCode).toBe(500);
      expect(res1.headers.get('cache-control')).toBe('no-store');
      expect(JSON.parse(res1.getBody())).toMatchObject({
        error: 'server_misconfigured',
      });

      const res2 = makeMockRes();
      oauthHandler(req, res2 as never);
      expect(res2.statusCode).toBe(500);
      expect(JSON.parse(res2.getBody())).toMatchObject({
        error: 'server_misconfigured',
      });

      const res3 = makeMockRes();
      await mcpHandler({ method: 'POST', headers: {} } as never, res3 as never);
      expect(res3.statusCode).toBe(500);
      expect(JSON.parse(res3.getBody())).toMatchObject({
        error: 'server_misconfigured',
      });
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevMode === undefined) delete process.env.KASHI_MCP_MODE;
      else process.env.KASHI_MCP_MODE = prevMode;
      if (prevSecret === undefined) delete process.env.KASHI_MCP_CONFIRMATION_SECRET;
      else process.env.KASHI_MCP_CONFIRMATION_SECRET = prevSecret;
      if (prevReadOnly === undefined) delete process.env.KASHI_MCP_READ_ONLY;
      else process.env.KASHI_MCP_READ_ONLY = prevReadOnly;
    }
  });

  it('falls back to x-forwarded-host only when publicBaseUrl is localhost', async () => {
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
  });
});
