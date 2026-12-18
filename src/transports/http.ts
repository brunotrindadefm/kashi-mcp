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

function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '[::1]' ||
    lower === '::1'
  );
}

function parseHttpOrigin(urlStr: string): { origin: string; hostname: string } | null {
  try {
    const parsed = new URL(urlStr.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return { origin: parsed.origin, hostname: parsed.hostname };
  } catch {
    return null;
  }
}

export function resolveRequestPublicBaseUrl(
  req: IncomingMessage,
  config: KashiMcpConfig
): string {
  const configured = parseHttpOrigin(config.publicBaseUrl);
  if (configured && !isLocalhostHostname(configured.hostname)) {
    return configured.origin;
  }

  const host =
    firstHeaderValue(req.headers['x-forwarded-host']) ??
    firstHeaderValue(req.headers.host);

  if (host && !/[\s"'\\/@?#]/.test(host)) {
    const rawProto = (
      firstHeaderValue(req.headers['x-forwarded-proto']) ?? 'https'
    ).toLowerCase();
    const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : null;
    if (proto) {
      const candidate = parseHttpOrigin(`${proto}://${host}`);
      if (candidate && !isLocalhostHostname(candidate.hostname)) {
        return candidate.origin;
      }
    }
  }

  return configured?.origin ?? `http://localhost:${config.port}`;
}

function applyCorsHeadersForOrigins(
  req: IncomingMessage,
  res: ServerResponse,
  corsOrigins: string
): void {
  const allowed = corsOrigins.trim() || '*';
  const origin = firstHeaderValue(req.headers.origin);

  if (allowed === '*') {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else {
    res.setHeader('Vary', 'Origin');
    if (origin) {
      const allowedList = allowed
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      if (allowedList.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
      }
    }
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version'
  );
  res.setHeader(
    'Access-Control-Expose-Headers',
    'WWW-Authenticate, Mcp-Session-Id'
  );
}

export function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  config: KashiMcpConfig
): void {
  applyCorsHeadersForOrigins(req, res, config.corsOrigins);
}

export function handleConfigError(
  req: IncomingMessage,
  res: ServerResponse,
  error: unknown
): void {
  console.error('[kashi-mcp] Configuration error:', error);
  applyCorsHeadersForOrigins(
    req,
    res,
    process.env.KASHI_MCP_CORS_ORIGINS?.trim() || '*'
  );
  res.setHeader('Cache-Control', 'no-store');
  if (!res.headersSent) {
    sendJson(res, 500, {
      error: 'server_misconfigured',
      error_description: 'Server configuration is invalid.',
    });
  }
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

function extractPreParsedBody(req: IncomingMessage): unknown {
  const preParsed = req as IncomingMessage & { body?: unknown };
  if (!('body' in preParsed) || preParsed.body === undefined) {
    return undefined;
  }
  if (typeof preParsed.body === 'string') {
    return preParsed.body.trim() ? JSON.parse(preParsed.body) : undefined;
  }
  return preParsed.body;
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
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 405, { error: 'method_not_allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  if (config.mode === 'supabase' && !config.supabaseUrl) {
    sendJson(res, 500, {
      error: 'server_misconfigured',
      error_description: 'SUPABASE_URL is required in supabase mode.',
    });
    return;
  }

  const publicBaseUrl = resolveRequestPublicBaseUrl(req, config);
  const metadata = buildProtectedResourceMetadata(
    publicBaseUrl,
    config.supabaseUrl
  );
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

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 405, { error: 'method_not_allowed' });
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

  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJson(res, 405, {
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });
    return;
  }

  try {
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
        if (verified.error === 'server_error') {
          sendJson(res, 503, {
            error: verified.error,
            error_description: verified.description,
          });
          return;
        }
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
      parsedBody = extractPreParsedBody(req);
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
    });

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
  return http.createServer((req, res) => {
    void (async () => {
      try {
        const pathname = new URL(req.url || '/', 'http://localhost').pathname;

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
      } catch (error) {
        console.error('[kashi-mcp] Unhandled HTTP server error:', error);
        applyCorsHeaders(req, res, config);
        res.setHeader('Cache-Control', 'no-store');
        if (!res.headersSent) {
          sendJson(res, 500, { error: 'internal_server_error' });
        } else if (!res.writableEnded) {
          res.end();
        }
      }
    })();
  });
}

export function startHttpServer(
  config: KashiMcpConfig,
  options?: { demoRepo?: KashiRepository }
): http.Server {
  const server = createHttpServer(config, options);
  server.listen(config.port, () => {
    console.error(
      `[kashi-mcp] Streamable HTTP server listening on http://localhost:${config.port}/mcp (mode=${config.mode}, readOnly=${config.readOnly})`
    );
  });
  return server;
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
  startHttpServer(config);
}
