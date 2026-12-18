import crypto from 'node:crypto';
import { z } from 'zod';

export type McpMode = 'supabase' | 'demo';

export interface KashiMcpConfig {
  mode: McpMode;
  supabaseUrl: string;
  supabaseAnonKey: string;
  publicBaseUrl: string;
  confirmationSecret: string;
  readOnly: boolean;
  port: number;
  corsOrigins: string;
  demoUserEmail: string;
}

const rawEnvSchema = z.object({
  KASHI_MCP_MODE: z.enum(['supabase', 'demo']).optional(),
  SUPABASE_URL: z.string().optional(),
  NEXT_PUBLIC_SUPABASE_URL: z.string().optional(),
  SUPABASE_ANON_KEY: z.string().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().optional(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().optional(),
  KASHI_MCP_PUBLIC_URL: z.string().optional(),
  VERCEL_PROJECT_PRODUCTION_URL: z.string().optional(),
  VERCEL_URL: z.string().optional(),
  KASHI_MCP_CONFIRMATION_SECRET: z.string().optional(),
  KASHI_MCP_READ_ONLY: z.string().optional(),
  KASHI_MCP_CORS_ORIGINS: z.string().optional(),
  PORT: z.string().optional(),
  KASHI_DEMO_USER_EMAIL: z.string().optional(),
  VERCEL: z.string().optional(),
});

let ephemeralConfirmationSecret: string | null = null;
let warnedEphemeralSecret = false;

function resolveConfirmationSecret(
  configured: string | undefined,
  mode: McpMode,
  readOnly: boolean,
  isVercel: boolean
): string {
  const trimmed = configured?.trim();
  if (trimmed && trimmed.length < 16) {
    throw new Error(
      'KASHI_MCP_CONFIRMATION_SECRET must be at least 16 characters long.'
    );
  }
  if (trimmed && trimmed.length >= 16) {
    return trimmed;
  }

  if (readOnly) {
    return '';
  }

  // In production Vercel/serverless environments, an unset secret breaks stateless
  // confirmation tokens across function invocations unless derived deterministically
  // or configured via KASHI_MCP_CONFIRMATION_SECRET.
  if (isVercel && mode === 'supabase') {
    throw new Error(
      'KASHI_MCP_CONFIRMATION_SECRET (min 16 chars) is required in Vercel supabase mode.'
    );
  }

  if (!ephemeralConfirmationSecret) {
    ephemeralConfirmationSecret = crypto.randomBytes(32).toString('hex');
  }
  if (!warnedEphemeralSecret) {
    warnedEphemeralSecret = true;
    console.error(
      '[kashi-mcp] KASHI_MCP_CONFIRMATION_SECRET not set; using ephemeral secret for this process.'
    );
  }
  return ephemeralConfirmationSecret;
}

function resolvePublicBaseUrl(
  raw: z.infer<typeof rawEnvSchema>,
  port: number
): string {
  const explicit = raw.KASHI_MCP_PUBLIC_URL?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }
  const prodUrl = raw.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (prodUrl) {
    return `https://${prodUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  }
  const vercelUrl = raw.VERCEL_URL?.trim();
  if (vercelUrl) {
    return `https://${vercelUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  }
  return `http://localhost:${port}`;
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  overrides: Partial<{ mode: McpMode; readOnly: boolean; port: number }> = {}
): KashiMcpConfig {
  const parsed = rawEnvSchema.parse(env);

  const port =
    overrides.port ??
    (parsed.PORT && /^\d+$/.test(parsed.PORT.trim())
      ? Number(parsed.PORT.trim())
      : 3001);

  const mode: McpMode = overrides.mode ?? parsed.KASHI_MCP_MODE ?? 'supabase';
  const supabaseUrl = (
    parsed.SUPABASE_URL ||
    parsed.NEXT_PUBLIC_SUPABASE_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const supabaseAnonKey = (
    parsed.SUPABASE_ANON_KEY ||
    parsed.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    parsed.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();

  const readOnly =
    overrides.readOnly ??
    (parsed.KASHI_MCP_READ_ONLY?.trim().toLowerCase() === 'true');
  const vercelFlag = parsed.VERCEL?.trim().toLowerCase();
  const isVercel = Boolean(
    vercelFlag && vercelFlag !== '0' && vercelFlag !== 'false'
  );

  return {
    mode,
    supabaseUrl,
    supabaseAnonKey,
    publicBaseUrl: resolvePublicBaseUrl(parsed, port),
    confirmationSecret: resolveConfirmationSecret(
      parsed.KASHI_MCP_CONFIRMATION_SECRET,
      mode,
      readOnly,
      isVercel
    ),
    readOnly,
    port,
    corsOrigins: parsed.KASHI_MCP_CORS_ORIGINS?.trim() || '*',
    demoUserEmail: parsed.KASHI_DEMO_USER_EMAIL?.trim() || 'demo@kashi.app',
  };
}
