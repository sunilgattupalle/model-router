import { describe, it, expect } from "vitest";
import { applyPolicy } from "./policy.js";
import type { PolicyConfig } from "./policy.js";

describe("policy", () => {
  it("passes through when no policy is set", () => {
    const result = applyPolicy("sonnet", {});
    expect(result.tier).toBe("sonnet");
    expect(result.clamped).toBe(false);
  });

  it("enforces max_tier", () => {
    const policy: PolicyConfig = { max_tier: "sonnet" };
    const result = applyPolicy("opus", policy);
    expect(result.tier).toBe("sonnet");
    expect(result.clamped).toBe(true);
    expect(result.reason).toContain("max_tier");
  });

  it("enforces min_tier", () => {
    const policy: PolicyConfig = { min_tier: "sonnet" };
    const result = applyPolicy("haiku", policy);
    expect(result.tier).toBe("sonnet");
    expect(result.clamped).toBe(true);
    expect(result.reason).toContain("min_tier");
  });

  it("allows tier within range", () => {
    const policy: PolicyConfig = { min_tier: "haiku", max_tier: "opus" };
    const result = applyPolicy("sonnet", policy);
    expect(result.tier).toBe("sonnet");
    expect(result.clamped).toBe(false);
  });

  it("force_model overrides everything", () => {
    const policy: PolicyConfig = { force_model: "haiku", max_tier: "opus" };
    const result = applyPolicy("opus", policy);
    expect(result.tier).toBe("haiku");
    expect(result.clamped).toBe(true);
    expect(result.reason).toContain("force_model");
  });

  it("applies user-level policy over global", () => {
    const policy: PolicyConfig = {
      max_tier: "sonnet",
      users: { "alice@example.com": { max_tier: "opus" } },
    };
    // Alice can use opus despite global cap
    const alice = applyPolicy("opus", policy, { userId: "alice@example.com" });
    expect(alice.tier).toBe("opus");
    expect(alice.clamped).toBe(false);

    // Bob (no user policy) is still capped at sonnet
    const bob = applyPolicy("opus", policy, { userId: "bob@example.com" });
    expect(bob.tier).toBe("sonnet");
    expect(bob.clamped).toBe(true);
  });

  it("applies project-level policy", () => {
    const policy: PolicyConfig = {
      projects: { "my-project": { min_tier: "sonnet" } },
    };
    const result = applyPolicy("haiku", policy, { projectId: "my-project" });
    expect(result.tier).toBe("sonnet");
    expect(result.clamped).toBe(true);
  });

  it("user policy takes precedence over project policy", () => {
    const policy: PolicyConfig = {
      users: { "alice@example.com": { max_tier: "haiku" } },
      projects: { "my-project": { min_tier: "sonnet" } },
    };
    // User's max_tier=haiku wins over project's min_tier=sonnet
    const result = applyPolicy("sonnet", policy, { userId: "alice@example.com", projectId: "my-project" });
    expect(result.tier).toBe("haiku");
    expect(result.clamped).toBe(true);
  });
});
