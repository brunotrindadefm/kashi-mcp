import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { loadConfig, type KashiMcpConfig } from '../config.js';
import { DemoRepository } from '../data/demoRepo.js';
import type { KashiRepository } from '../data/repository.js';
import { createSupabaseUserRepository } from '../data/supabaseRepo.js';
import {
  buildProtectedResourceMetadata,
  buildWwwAuthenticateHeader,
  verifySupabaseBearerToken,
} from '../security/auth.js';
import { createKashiMcpServer } from '../server.js';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

let sharedDemoRepo: DemoRepository | null = null;

function getSharedDemoRepo(email: string): DemoRepository {
  if (!sharedDemoRepo) {
    sharedDemoRepo = new DemoRepository(email);
  }
  return sharedDemoRepo;
}

function firstHeaderValue(
  header: string | string[] | undefined
): string | undefined {
  if (!header) {
    return undefined;
  }
  const raw = Array.isArray(header) ? header[0] : header;
  return raw?.split(',')[0]?.trim() || undefined;
}

function isLocalhostHost(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower.startsWith('localhost') ||
    lower.startsWith('127.0.0.1') ||
    lower.startsWith('[::1]')
  );
}

function isLocalhostUrl(urlStr: string): boolean {
  try {
    return isLocalhostHost(new URL(urlStr).host);
  } catch {
    return false;
  }
}

export function resolveRequestPublicBaseUrl(
  req: IncomingMessage,
  config: KashiMcpConfig
): string {
  const configured = config.publicBaseUrl.trim().replace(/\/+$/, '');
  if (
    configured &&
    (!isLocalhostUrl(configured) || process.env.KASHI_MCP_PUBLIC_URL?.trim())
  ) {
    return configured;
  }

  const host =
    firstHeaderValue(req.headers['x-forwarded-host']) ??
    firstHeaderValue(req.headers.host);

  if (host && !isLocalhostHost(host)) {
    const rawProto = firstHeaderValue(req.headers['x-forwarded-proto'])?.toLowerCase();
    const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
    return `${proto}://${host}`.replace(/\/+$/, '');
  }

  return configured;
}

export function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  config: KashiMcpConfig
): void {
  const allowed = config.corsOrigins.trim();
  const origin = firstHeaderValue(req.headers.origin);

  if (allowed === '*') {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (origin) {
    const allowedList = allowed
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    if (allowedList.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version'
  );
  res.setHeader(
    'Access-Control-Expose-Headers',
    'WWW-Authenticate, Mcp-Session-Id'
  );
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown
): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const preParsed = req as IncomingMessage & { body?: unknown };
  if ('body' in preParsed && preParsed.body !== undefined) {
    if (typeof preParsed.body === 'string') {
      return preParsed.body.trim() ? JSON.parse(preParsed.body) : undefined;
    }
    return preParsed.body;
  }

  if (req.method !== 'POST') {
    return undefined;
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) {
    return undefined;
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return undefined;
  }

  return JSON.parse(raw);
}

export function handleOAuthMetadataRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: KashiMcpConfig
): void {
  applyCorsHeaders(req, res, config);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method_not_allowed' });
    return;
  }

  const publicBaseUrl = resolveRequestPublicBaseUrl(req, config);
  const metadata = buildProtectedResourceMetadata(
    publicBaseUrl,
    config.supabaseUrl
  );
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, metadata);
}

export function handleHealthRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: KashiMcpConfig
): void {
  applyCorsHeaders(req, res, config);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  sendJson(res, 200, {
    ok: true,
    service: 'kashi-mcp',
    mode: config.mode,
    readOnly: config.readOnly,
  });
}

export async function handleMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: KashiMcpConfig,
  options?: { demoRepo?: KashiRepository }
): Promise<void> {
  applyCorsHeaders(req, res, config);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  let repo: KashiRepository;
  if (config.mode === 'demo') {
    repo = options?.demoRepo ?? getSharedDemoRepo(config.demoUserEmail);
  } else {
    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      sendJson(res, 500, {
        error: 'server_misconfigured',
        error_description:
          'SUPABASE_URL and SUPABASE_ANON_KEY are required in supabase mode.',
      });
      return;
    }

    const publicBaseUrl = resolveRequestPublicBaseUrl(req, config);
    const authHeader = firstHeaderValue(req.headers.authorization);
    const verified = await verifySupabaseBearerToken(
      authHeader,
      config.supabaseUrl,
      config.supabaseAnonKey
    );

    if (!verified.ok) {
      res.setHeader(
        'WWW-Authenticate',
        buildWwwAuthenticateHeader(
          publicBaseUrl,
          verified.error,
          verified.description
        )
      );
      sendJson(res, 401, {
        error: verified.error,
        error_description: verified.description,
      });
      return;
    }

    repo = createSupabaseUserRepository(
      config.supabaseUrl,
      config.supabaseAnonKey,
      verified.accessToken,
      verified.userId,
      verified.email
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await readJsonBody(req);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Invalid JSON request body';
    sendJson(res, 400, {
      jsonrpc: '2.0',
      error: { code: -32700, message },
      id: null,
    });
    return;
  }

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  const server = createKashiMcpServer(repo, {
    readOnly: config.readOnly,
    confirmationSecret: config.confirmationSecret,
  });

  res.on('close', () => {
    void server.close().catch(() => {});
    void transport.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  } catch (error) {
    console.error('[kashi-mcp] Error handling MCP HTTP request:', error);
    if (!res.headersSent) {
      sendJson(res, 500, {
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      });
    }
  }
}

export function createHttpServer(
  config: KashiMcpConfig,
  options?: { demoRepo?: KashiRepository }
): http.Server {
  return http.createServer(async (req, res) => {
    const pathname = new URL(
      req.url || '/',
      `http://${req.headers.host || 'localhost'}`
    ).pathname;

    if (pathname === '/health') {
      handleHealthRequest(req, res, config);
      return;
    }

    if (
      pathname === '/.well-known/oauth-protected-resource' ||
      pathname.startsWith('/.well-known/oauth-protected-resource/')
    ) {
      handleOAuthMetadataRequest(req, res, config);
      return;
    }

    if (pathname === '/mcp') {
      await handleMcpHttpRequest(req, res, config, options);
      return;
    }

    applyCorsHeaders(req, res, config);
    sendJson(res, 404, { error: 'not_found' });
  });
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const entryPath = path.resolve(fs.realpathSync(entry));
    const selfPath = path.resolve(fileURLToPath(import.meta.url));
    if (process.platform === 'win32') {
      return entryPath.toLowerCase() === selfPath.toLowerCase();
    }
    return entryPath === selfPath;
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const config = loadConfig();
  const server = createHttpServer(config);
  server.listen(config.port, () => {
    console.error(
      `[kashi-mcp] Streamable HTTP server listening on http://localhost:${config.port}/mcp (mode=${config.mode}, readOnly=${config.readOnly})`
    );
  });
}
