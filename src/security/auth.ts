import { createClient } from '@supabase/supabase-js';

function normalizeOrigin(urlStr: string): string {
  const trimmed = urlStr.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}" in origin.`);
  }
  return parsed.origin;
}

function sanitizeHeaderParam(value: string): string {
  return value.replace(/[\r\n"\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  bearer_methods_supported: string[];
  scopes_supported: string[];
}

/**
 * Builds RFC 9728 OAuth 2.0 Protected Resource Metadata pointing to Supabase Auth.
 */
export function buildProtectedResourceMetadata(
  publicBaseUrl: string,
  supabaseUrl: string
): ProtectedResourceMetadata {
  const origin = normalizeOrigin(publicBaseUrl);
  const supabaseOrigin = normalizeOrigin(supabaseUrl);

  return {
    resource: `${origin}/mcp`,
    authorization_servers: [`${supabaseOrigin}/auth/v1`],
    bearer_methods_supported: ['header'],
    scopes_supported: ['openid', 'email', 'profile'],
  };
}

/**
 * Builds a WWW-Authenticate Bearer challenge header referencing RFC 9728 metadata.
 */
export function buildWwwAuthenticateHeader(
  publicBaseUrl: string,
  error?: string,
  errorDescription?: string
): string {
  const origin = sanitizeHeaderParam(normalizeOrigin(publicBaseUrl));
  const parts = [
    `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
  ];

  if (error) {
    const cleanError = sanitizeHeaderParam(error);
    if (cleanError) {
      parts.push(`error="${cleanError}"`);
    }
  }

  if (errorDescription) {
    const cleanDesc = sanitizeHeaderParam(errorDescription);
    if (cleanDesc) {
      parts.push(`error_description="${cleanDesc}"`);
    }
  }

  return parts.join(', ');
}

/**
 * Validates an incoming Authorization Bearer token against Supabase Auth using
 * the public anon key (never a service-role key).
 */
export async function verifySupabaseBearerToken(
  authHeader: string | undefined,
  supabaseUrl: string,
  supabaseAnonKey: string
): Promise<
  | { ok: true; accessToken: string; userId: string; email?: string }
  | { ok: false; error: string; description: string }
> {
  if (!authHeader) {
    return {
      ok: false,
      error: 'invalid_token',
      description: 'Missing Authorization header.',
    };
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) {
    return {
      ok: false,
      error: 'invalid_token',
      description: 'Authorization header must use Bearer token scheme.',
    };
  }

  if (!supabaseUrl.trim() || !supabaseAnonKey.trim()) {
    return {
      ok: false,
      error: 'server_error',
      description: 'Supabase authentication is not configured on this server.',
    };
  }

  const accessToken = match[1];
  const client = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  try {
    const { data, error } = await client.auth.getUser(accessToken);
    if (error) {
      console.error('[kashi-mcp] Supabase token verification failed:', {
        name: error.name,
        message: error.message,
        status: error.status,
        code: error.code,
      });
      const isUpstreamUnavailable =
        error.name === 'AuthRetryableFetchError' ||
        error.status === 0 ||
        (typeof error.status === 'number' && error.status >= 500);
      if (isUpstreamUnavailable) {
        return {
          ok: false,
          error: 'server_error',
          description: 'Authentication service temporarily unavailable.',
        };
      }
      return {
        ok: false,
        error: 'invalid_token',
        description: 'Invalid or expired Supabase access token.',
      };
    }

    if (!data?.user?.id) {
      return {
        ok: false,
        error: 'invalid_token',
        description: 'Invalid or expired Supabase access token.',
      };
    }

    return {
      ok: true,
      accessToken,
      userId: data.user.id,
      email: data.user.email ?? undefined,
    };
  } catch (error) {
    console.error('[kashi-mcp] Unexpected error calling Supabase auth.getUser:', error);
    return {
      ok: false,
      error: 'server_error',
      description: 'Authentication service temporarily unavailable.',
    };
  }
}
