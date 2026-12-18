import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('config/loadConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves Supabase URL and anon key fallbacks in precedence order', () => {
    const primary = loadConfig({
      KASHI_MCP_MODE: 'supabase',
      SUPABASE_URL: 'https://primary.supabase.co/',
      NEXT_PUBLIC_SUPABASE_URL: 'https://fallback.supabase.co/',
      SUPABASE_ANON_KEY: 'primary-anon',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'next-anon',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'publishable-anon',
      KASHI_MCP_CONFIRMATION_SECRET: '0123456789abcdef',
    });
    expect(primary.supabaseUrl).toBe('https://primary.supabase.co');
    expect(primary.supabaseAnonKey).toBe('primary-anon');

    const nextFallback = loadConfig({
      NEXT_PUBLIC_SUPABASE_URL: 'https://fallback.supabase.co///',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'publishable-anon',
      KASHI_MCP_CONFIRMATION_SECRET: '0123456789abcdef',
    });
    expect(nextFallback.supabaseUrl).toBe('https://fallback.supabase.co');
    expect(nextFallback.supabaseAnonKey).toBe('publishable-anon');
  });

  it('resolves publicBaseUrl precedence across explicit, Vercel prod, Vercel preview, and localhost', () => {
    const explicit = loadConfig({
      KASHI_MCP_PUBLIC_URL: 'https://mcp.kashi.app/',
      VERCEL_PROJECT_PRODUCTION_URL: 'prod.vercel.app',
      VERCEL_URL: 'preview.vercel.app',
      KASHI_MCP_READ_ONLY: 'true',
    });
    expect(explicit.publicBaseUrl).toBe('https://mcp.kashi.app');

    const vercelProd = loadConfig({
      VERCEL_PROJECT_PRODUCTION_URL: 'prod.vercel.app/',
      VERCEL_URL: 'preview.vercel.app',
      KASHI_MCP_READ_ONLY: 'true',
    });
    expect(vercelProd.publicBaseUrl).toBe('https://prod.vercel.app');

    const vercelPreview = loadConfig({
      VERCEL_URL: 'https://preview.vercel.app/',
      KASHI_MCP_READ_ONLY: 'true',
    });
    expect(vercelPreview.publicBaseUrl).toBe('https://preview.vercel.app');

    const local = loadConfig({
      PORT: '4010',
      KASHI_MCP_READ_ONLY: 'true',
    });
    expect(local.publicBaseUrl).toBe('http://localhost:4010');
    expect(local.port).toBe(4010);
  });

  it('requires confirmation secret in Vercel supabase mode, rejects short secrets everywhere, and skips secret when readOnly', () => {
    expect(() =>
      loadConfig({
        VERCEL: '1',
        KASHI_MCP_MODE: 'supabase',
      })
    ).toThrow(/KASHI_MCP_CONFIRMATION_SECRET/);

    // Short explicitly configured secrets fail in all modes, including demo and readOnly
    expect(() =>
      loadConfig({
        KASHI_MCP_MODE: 'demo',
        KASHI_MCP_CONFIRMATION_SECRET: 'too-short',
      })
    ).toThrow(/at least 16 characters/);

    expect(() =>
      loadConfig({
        KASHI_MCP_MODE: 'supabase',
        KASHI_MCP_READ_ONLY: 'true',
        KASHI_MCP_CONFIRMATION_SECRET: 'short',
      })
    ).toThrow(/at least 16 characters/);

    // readOnly=true on Vercel supabase mode without secret succeeds cleanly
    const readOnlyConfig = loadConfig({
      VERCEL: '1',
      KASHI_MCP_MODE: 'supabase',
      KASHI_MCP_READ_ONLY: 'true',
    });
    expect(readOnlyConfig.readOnly).toBe(true);
    expect(readOnlyConfig.confirmationSecret).toBe('');

    // demo mode on Vercel without secret succeeds with ephemeral secret
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const demoOnVercel = loadConfig({
      VERCEL: '1',
      KASHI_MCP_MODE: 'demo',
    });
    expect(demoOnVercel.mode).toBe('demo');
    expect(demoOnVercel.confirmationSecret.length).toBeGreaterThanOrEqual(16);
  });
});
