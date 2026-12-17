import { describe, expect, it } from 'vitest';
import {
  buildProtectedResourceMetadata,
  buildWwwAuthenticateHeader,
  verifySupabaseBearerToken,
} from '../src/security/auth.js';
import {
  canonicalizeJson,
  createConfirmationToken,
  verifyConfirmationToken,
} from '../src/security/confirmation.js';

const SECRET = 'super-secret-signing-key-for-tests-1234';

describe('security/confirmation', () => {
  it('canonicalizes objects recursively regardless of key insertion order', () => {
    const a = {
      z: 1,
      a: { d: true, c: [ { y: 2, x: 1 }, undefined ] },
      ignored: undefined,
    };
    const b = {
      a: { c: [ { x: 1, y: 2 }, undefined ], d: true },
      z: 1,
    };
    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
    expect(canonicalizeJson(a)).toBe('{"a":{"c":[{"x":1,"y":2},null],"d":true},"z":1}');
  });

  it('creates and verifies valid confirmation tokens within 10-minute TTL', () => {
    const nowMs = 1_700_000_000_000;
    const payload = { amount: 42.5, description: 'Padaria Central', type: 'expense' };
    const { token, expiresAt } = createConfirmationToken(
      'create_transaction',
      'user-123',
      payload,
      SECRET,
      nowMs
    );

    expect(token).toMatch(/^\d+\.[0-9a-f]{64}$/);
    expect(expiresAt).toBe(new Date(nowMs + 10 * 60 * 1000).toISOString());

    // Different key insertion order must still verify
    const reorderedPayload = { type: 'expense', description: 'Padaria Central', amount: 42.5 };
    expect(
      verifyConfirmationToken(
        token,
        'create_transaction',
        'user-123',
        reorderedPayload,
        SECRET,
        nowMs + 60_000
      )
    ).toEqual({ ok: true });

    // Exact expiration boundary is still valid
    expect(
      verifyConfirmationToken(
        token,
        'create_transaction',
        'user-123',
        payload,
        SECRET,
        nowMs + 10 * 60 * 1000
      )
    ).toEqual({ ok: true });
  });

  it('rejects expired, tampered, wrong-user, wrong-action, and malformed tokens', () => {
    const nowMs = 1_700_000_000_000;
    const payload = { ids: ['tx-1'], patch: { categoryId: 'cat-food' } };
    const { token } = createConfirmationToken(
      'update_transactions',
      'user-123',
      payload,
      SECRET,
      nowMs
    );

    const expired = verifyConfirmationToken(
      token,
      'update_transactions',
      'user-123',
      payload,
      SECRET,
      nowMs + 10 * 60 * 1000 + 1
    );
    expect(expired.ok).toBe(false);

    const wrongAction = verifyConfirmationToken(
      token,
      'create_transaction',
      'user-123',
      payload,
      SECRET,
      nowMs
    );
    expect(wrongAction.ok).toBe(false);

    const wrongUser = verifyConfirmationToken(
      token,
      'update_transactions',
      'user-456',
      payload,
      SECRET,
      nowMs
    );
    expect(wrongUser.ok).toBe(false);

    const tamperedPayload = verifyConfirmationToken(
      token,
      'update_transactions',
      'user-123',
      { ids: ['tx-1'], patch: { categoryId: 'cat-leisure' } },
      SECRET,
      nowMs
    );
    expect(tamperedPayload.ok).toBe(false);

    const wrongSecret = verifyConfirmationToken(
      token,
      'update_transactions',
      'user-123',
      payload,
      'different-secret-key',
      nowMs
    );
    expect(wrongSecret.ok).toBe(false);

    expect(
      verifyConfirmationToken(
        'not-a-valid-token',
        'update_transactions',
        'user-123',
        payload,
        SECRET,
        nowMs
      ).ok
    ).toBe(false);
  });
});

describe('security/auth', () => {
  it('builds RFC 9728 protected resource metadata and sanitized WWW-Authenticate headers', () => {
    expect(
      buildProtectedResourceMetadata(
        'https://kashi-mcp.vercel.app/some/path/',
        'https://abcxyz.supabase.co/'
      )
    ).toEqual({
      resource: 'https://kashi-mcp.vercel.app/mcp',
      authorization_servers: ['https://abcxyz.supabase.co/auth/v1'],
      bearer_methods_supported: ['header'],
      scopes_supported: ['openid', 'email', 'profile'],
    });

    expect(buildWwwAuthenticateHeader('https://kashi-mcp.vercel.app')).toBe(
      'Bearer resource_metadata="https://kashi-mcp.vercel.app/.well-known/oauth-protected-resource"'
    );

    const headerWithErrors = buildWwwAuthenticateHeader(
      'https://kashi-mcp.vercel.app',
      'invalid_token',
      'Token\r\n"expired"'
    );
    expect(headerWithErrors).toBe(
      'Bearer resource_metadata="https://kashi-mcp.vercel.app/.well-known/oauth-protected-resource", error="invalid_token", error_description="Token expired"'
    );
  });

  it('rejects missing/malformed Bearer headers and unconfigured Supabase', async () => {
    const missing = await verifySupabaseBearerToken(
      undefined,
      'https://abc.supabase.co',
      'anon-key'
    );
    expect(missing).toEqual({
      ok: false,
      error: 'invalid_token',
      description: 'Missing Authorization header.',
    });

    const malformed = await verifySupabaseBearerToken(
      'Basic dXNlcjpwYXNz',
      'https://abc.supabase.co',
      'anon-key'
    );
    expect(malformed).toEqual({
      ok: false,
      error: 'invalid_token',
      description: 'Authorization header must use Bearer token scheme.',
    });

    const unconfigured = await verifySupabaseBearerToken(
      'Bearer some.jwt.token',
      '',
      ''
    );
    expect(unconfigured).toEqual({
      ok: false,
      error: 'server_error',
      description: 'Supabase authentication is not configured on this server.',
    });
  });
});
