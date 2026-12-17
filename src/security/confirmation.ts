import crypto from 'node:crypto';

export type ConfirmationAction = 'create_transaction' | 'update_transactions';

const TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Deterministically serializes JSON values with recursively sorted object keys
 * so object property insertion order never causes false signature mismatches.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined ? 'null' : canonicalizeJson(item)
    );
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    const entries = keys.map(
      (k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`
    );
    return `{${entries.join(',')}}`;
  }
  return 'null';
}

function signConfirmationPayload(
  action: ConfirmationAction,
  userId: string,
  expMs: number,
  canonicalPayload: unknown,
  secret: string
): string {
  if (!secret) {
    throw new Error('Confirmation secret must not be empty.');
  }
  const message = `${action}\n${userId}\n${expMs}\n${canonicalizeJson(canonicalPayload)}`;
  return crypto.createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

/**
 * Creates a stateless HMAC-SHA256 confirmation token bound to action, userId,
 * canonicalized payload, and a 10-minute expiration timestamp.
 */
export function createConfirmationToken(
  action: ConfirmationAction,
  userId: string,
  canonicalPayload: unknown,
  secret: string,
  nowMs: number = Date.now()
): { token: string; expiresAt: string } {
  const expMs = nowMs + TOKEN_TTL_MS;
  const sigHex = signConfirmationPayload(
    action,
    userId,
    expMs,
    canonicalPayload,
    secret
  );
  return {
    token: `${expMs}.${sigHex}`,
    expiresAt: new Date(expMs).toISOString(),
  };
}

/**
 * Verifies a confirmation token against action, userId, canonicalized payload,
 * secret, and expiration using constant-time HMAC comparison.
 */
export function verifyConfirmationToken(
  token: string,
  action: ConfirmationAction,
  userId: string,
  canonicalPayload: unknown,
  secret: string,
  nowMs: number = Date.now()
): { ok: true } | { ok: false; reason: string } {
  const match = /^(\d+)\.([0-9a-f]{64})$/i.exec(token.trim());
  if (!match) {
    return { ok: false, reason: 'Invalid confirmation token format.' };
  }

  const expMs = Number(match[1]);
  if (!Number.isSafeInteger(expMs)) {
    return { ok: false, reason: 'Invalid confirmation token expiration.' };
  }

  if (nowMs > expMs) {
    return { ok: false, reason: 'Confirmation token has expired.' };
  }

  const providedSig = Buffer.from(match[2].toLowerCase(), 'hex');
  const expectedHex = signConfirmationPayload(
    action,
    userId,
    expMs,
    canonicalPayload,
    secret
  );
  const expectedSig = Buffer.from(expectedHex, 'hex');

  if (
    providedSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(providedSig, expectedSig)
  ) {
    return {
      ok: false,
      reason: 'Confirmation token does not match this action or payload.',
    };
  }

  return { ok: true };
}
