import { createHmac, timingSafeEqual } from 'node:crypto';

/** Lifetime of a zip download link: the browser follows it at once. */
export const ZIP_TOKEN_TTL_SECONDS = 60;

export interface ZipClaims {
  tenantId: string;
  /** The person the link was made for: the download checks again what they may see. */
  userId: string;
  /** The chosen pages and files. */
  ids: string[];
}

// Up to 200 ids must fit in an address, so the claims are packed as bytes: the expiry (4), the workspace, the person and
// each id (16 each), then the signature (32). The `zip` prefix keeps a token of another kind from passing as this one.
const SIGNATURE = 32;
const HEAD = 4 + 16 + 16;
const sign = (body: Buffer, secret: string) => createHmac('sha256', secret).update('zip:').update(body).digest();
const pack = (uuid: string) => Buffer.from(uuid.replaceAll('-', ''), 'hex');
const unpack = (b: Buffer) => b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

export function signZipToken(c: ZipClaims, secret: string, now: Date = new Date()): string {
  const exp = Buffer.alloc(4);
  exp.writeUInt32BE(Math.floor(now.getTime() / 1000) + ZIP_TOKEN_TTL_SECONDS);
  const body = Buffer.concat([exp, pack(c.tenantId), pack(c.userId), ...c.ids.map(pack)]);
  return Buffer.concat([body, sign(body, secret)]).toString('base64url');
}

/** The token's claims, or null when it is malformed, forged or expired. */
export function verifyZipToken(token: string, secret: string, now: Date = new Date()): ZipClaims | null {
  const all = Buffer.from(token, 'base64url');
  const body = all.subarray(0, -SIGNATURE);
  if (all.length < HEAD + 16 + SIGNATURE || (body.length - HEAD) % 16 !== 0) return null;
  if (!timingSafeEqual(sign(body, secret), all.subarray(-SIGNATURE))) return null;
  if (body.readUInt32BE(0) <= Math.floor(now.getTime() / 1000)) return null;
  const ids: string[] = [];
  for (let at = HEAD; at < body.length; at += 16) ids.push(unpack(body.subarray(at, at + 16)));
  return { tenantId: unpack(body.subarray(4, 20)), userId: unpack(body.subarray(20, 36)), ids };
}
