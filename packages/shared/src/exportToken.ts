import { createHmac, timingSafeEqual } from 'node:crypto';

/** Lifetime of an export download link: enough to start the download, which then runs as long as it needs. */
export const EXPORT_TOKEN_TTL_SECONDS = 5 * 60;

export interface ExportClaims {
  tenantId: string;
  exportId: string;
  /** The admin the link was issued to: the download re-checks they may still have it. */
  userId: string;
  /** Expiry as seconds since the Unix epoch. */
  exp: number;
}

// A browser navigation cannot send the bearer header, and a multi-GB zip must not be buffered in a tab,
// so the console mints a signed, short-lived link and navigates to it. The `export` prefix keeps a token
// for another purpose (media, collab) from verifying as this one under the same secret.
function hmac(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(`export:${payload}`).digest('base64url');
}

/** `<base64url(JSON claims)>.<base64url(HMAC-SHA256)>` for one export, expiring EXPORT_TOKEN_TTL_SECONDS after `now`. */
export function signExportToken(c: Omit<ExportClaims, 'exp'>, secret: string, now: Date = new Date()): { token: string; expiresAt: Date } {
  const exp = Math.floor(now.getTime() / 1000) + EXPORT_TOKEN_TTL_SECONDS;
  const payload = Buffer.from(JSON.stringify({ tenantId: c.tenantId, exportId: c.exportId, userId: c.userId, exp }), 'utf8').toString('base64url');
  return { token: `${payload}.${hmac(payload, secret)}`, expiresAt: new Date(exp * 1000) };
}

/** The token's claims, or null when it is malformed, forged or expired. */
export function verifyExportToken(token: string, secret: string, now: Date = new Date()): ExportClaims | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payload, signature] = parts as [string, string];
  const expected = Buffer.from(hmac(payload, secret), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.tenantId !== 'string' || typeof c.exportId !== 'string' || typeof c.userId !== 'string' || typeof c.exp !== 'number') return null;
  if (c.exp <= Math.floor(now.getTime() / 1000)) return null;
  return { tenantId: c.tenantId, exportId: c.exportId, userId: c.userId, exp: c.exp };
}
