import { getDb } from "./db.js";
import { randomUUID, createHash } from "crypto";

export interface ApiKey {
  id: string;
  keyHash: string;     // SHA-256 of the raw key — never store raw key
  userId: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  isActive: boolean;
}

function hashKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export function generateApiKey(): { raw: string; hash: string } {
  const raw = `mr-${randomUUID().replace(/-/g, "")}`;
  return { raw, hash: hashKey(raw) };
}

export function createApiKey(userId: string, label: string): string {
  const db = getDb();
  const { raw, hash } = generateApiKey();

  db.prepare(`
    INSERT INTO api_keys (id, key_hash, user_id, label, created_at, is_active)
    VALUES (?, ?, ?, ?, ?, 1)
  `).run(randomUUID(), hash, userId, label, Date.now());

  return raw; // return raw key only at creation time
}

export function resolveUser(authHeader?: string): string | undefined {
  if (!authHeader) return undefined;

  // Support "Bearer mr-<key>" or raw "mr-<key>"
  const raw = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;

  if (!raw.startsWith("mr-")) return undefined; // not a router key, let it pass through

  const db = getDb();
  const hash = hashKey(raw);

  const row = db.prepare(`
    SELECT user_id FROM api_keys
    WHERE key_hash = ? AND is_active = 1
  `).get(hash) as { user_id: string } | undefined;

  if (!row) return undefined;

  // Touch last_used_at
  db.prepare("UPDATE api_keys SET last_used_at = ? WHERE key_hash = ?").run(Date.now(), hash);

  return row.user_id;
}

export function listApiKeys(userId?: string): ApiKey[] {
  const db = getDb();
  const rows = userId
    ? db.prepare("SELECT * FROM api_keys WHERE user_id = ? ORDER BY created_at DESC").all(userId)
    : db.prepare("SELECT * FROM api_keys ORDER BY user_id, created_at DESC").all();

  return (rows as any[]).map(r => ({
    id: r.id,
    keyHash: r.key_hash,
    userId: r.user_id,
    label: r.label,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    isActive: r.is_active === 1,
  }));
}

export function revokeApiKey(keyId: string): void {
  const db = getDb();
  db.prepare("UPDATE api_keys SET is_active = 0 WHERE id = ?").run(keyId);
}
