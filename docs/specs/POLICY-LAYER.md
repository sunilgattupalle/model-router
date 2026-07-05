# Policy Layer Spec

## Purpose

Apply overrides on top of routing strategy decisions. Policy answers: "given that the router wants to use Opus, is that allowed for this user/project/team right now?"

Policy is the control plane. Strategy is the intelligence plane.

## When Policy Runs

```
Strategy decision → Policy check → Final decision
```

Policy can:
- **Downgrade**: route wanted Opus, policy caps at Sonnet
- **Upgrade**: route wanted Haiku, policy requires minimum Sonnet for this project
- **Force**: always use a specific model regardless of routing
- **Block**: deny the request entirely (budget exhausted, model not approved)

## Policy Sources

### 1. Config-based (local)

Defined in `config.yaml`, loaded at startup:

```yaml
policy:
  default_max_tier: opus         # global ceiling
  default_min_tier: haiku        # global floor

  per_user:
    alice@example.com:
      max_tier: sonnet           # cap this user at sonnet
    bob@example.com:
      force_model: haiku         # always haiku regardless

  per_project:
    my-repo:
      min_tier: sonnet           # this repo always gets at least sonnet
    security-audit:
      force_model: opus          # security work always gets opus

  budget:
    monthly_opus_usd: 100        # shut off Opus after $100/month
    monthly_total_usd: 500       # soft cap: downgrade all requests after $500
```

### 2. Database-based (team mode)

Policies stored in SQLite or Postgres, updatable via API or admin dashboard without restart.

### 3. API-based (product mode)

Policies fetched from central policy service per request. Cached with TTL.

## Policy Resolution Order

1. Force overrides (most specific wins): project → user → global
2. Budget enforcement
3. Tier bounds: apply min_tier and max_tier

## Budget Enforcement

Track spend per period per dimension (user, project, team):

```typescript
interface BudgetState {
  userId?: string;
  projectId?: string;
  period: "daily" | "weekly" | "monthly";
  spentUsd: number;
  limitUsd: number;
  action: "downgrade" | "block";  // when limit reached
}
```

Spend is accumulated from `outcomes` table in SQLite. Budget check runs on each request:
- If within 80% of limit → downgrade to next cheaper tier
- If at or over limit:
  - `downgrade`: force Haiku regardless of routing decision
  - `block`: return 429 with "budget exhausted" message

Open questions:
- How do we identify the user in proxy mode? `x-user-id` header? Client cert? API key prefix?
- Team mode: who can set policies? Admin role? How is it authenticated?
- Should budget reset be automatic (cron) or manual?

## Request Identity

For policy to work, we need to know who is making the request. Options:

1. **Header-based**: client sends `x-user-id: alice@example.com` — simple but unauthenticated
2. **API key mapping**: map API keys to user identities in config — more secure
3. **SSO/OIDC**: in team/product mode, require authenticated token

Local proxy mode: identity is optional — single-user, policy works at global level.

## Future Ideas

- **Time-based policy**: no Opus between 9am–5pm to save costs during peak hours
- **Task-type policy**: always Opus for `security_review` task type, regardless of prompt content
- **Approval workflow**: Opus requests above N tokens require human approval (async, returns token)
- **Shadow mode**: route to both old and new tier, compare responses, build A/B dataset
- **Spend forecasting**: alert when on pace to exceed budget before end of period
