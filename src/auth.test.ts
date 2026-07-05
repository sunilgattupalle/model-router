import { describe, it, expect } from "vitest";
import { createApiKey, resolveUser, listApiKeys, revokeApiKey } from "./auth.js";

describe("auth", () => {
  it("creates a key with mr- prefix", () => {
    const raw = createApiKey("test-user@example.com", "test");
    expect(raw).toMatch(/^mr-[a-f0-9]{32}$/);
  });

  it("resolves a valid key to user id", () => {
    const raw = createApiKey("alice@example.com", "cli");
    const resolved = resolveUser(`Bearer ${raw}`);
    expect(resolved).toBe("alice@example.com");
  });

  it("resolves key without Bearer prefix", () => {
    const raw = createApiKey("bob@example.com", "direct");
    const resolved = resolveUser(raw);
    expect(resolved).toBe("bob@example.com");
  });

  it("returns undefined for unknown key", () => {
    const resolved = resolveUser("Bearer mr-000000000000000000000000000000000000");
    expect(resolved).toBeUndefined();
  });

  it("returns undefined for non-router keys (pass-through)", () => {
    const resolved = resolveUser("Bearer sk-ant-api03-fakekey");
    expect(resolved).toBeUndefined();
  });

  it("returns undefined for missing auth header", () => {
    const resolved = resolveUser(undefined);
    expect(resolved).toBeUndefined();
  });

  it("lists keys for a user", () => {
    const raw = createApiKey("carol@example.com", "listed");
    const keys = listApiKeys("carol@example.com");
    expect(keys.length).toBeGreaterThanOrEqual(1);
    expect(keys.every(k => k.userId === "carol@example.com")).toBe(true);
    expect(keys.every(k => k.isActive)).toBe(true);
  });

  it("revokes a key so it no longer resolves", () => {
    const raw = createApiKey("dave@example.com", "to-revoke");
    const keys = listApiKeys("dave@example.com");
    const key = keys.find(k => k.label === "to-revoke");
    expect(key).toBeDefined();

    revokeApiKey(key!.id);

    const resolved = resolveUser(`Bearer ${raw}`);
    expect(resolved).toBeUndefined();
  });
});
