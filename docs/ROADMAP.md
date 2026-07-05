# Roadmap

## Phase 0 — Working Proxy (now)

Goal: a proxy that works reliably with Bedrock, routes based on prompt content, logs everything.

- [x] HTTP proxy server on localhost:8080
- [x] AWS Bedrock backend via `@anthropic-ai/bedrock-sdk`
- [x] Streaming (SSE) passthrough
- [x] Rule-based routing (keyword signals → tier)
- [x] ML classifier strategy (logistic regression on features)
- [x] Hybrid strategy (rule-based + ML ensemble)
- [x] LLM routing strategy (use Haiku to classify prompts)
- [x] SQLite decision logging
- [x] Cost tracking per decision
- [x] Wire strategy selection from config.yaml (`routing.strategy` field)
- [x] Test each strategy end-to-end with real Bedrock calls
- [x] `GET /health` endpoint

Done when: can run the proxy locally, make real Claude Code requests through it, see decisions logged.

## Phase 1 — Smarter Routing

Goal: routing quality that meaningfully beats token-count heuristics.

- [x] Richer feature extraction: TurnType + 13 Claude Code signals
- [x] Escalation loop wired in proxy: on error/empty → retry with next tier
- [x] Routing accuracy measurement: feedback table, escalation as negative signal
- [x] Improve rule-based signals: tool-aware rules, session pinning, STAY logic
- [x] Hybrid strategy as default: rule-based + ML confidence ensemble + calibration threshold
- [x] Strategy performance comparison: strategy_winner / confidence logged per decision

Done when: escalation rate < 10% for typical Claude Code sessions.

## Phase 2 — Observability

Goal: see what's happening and prove cost savings.

- [x] `npm run cli stats` shows: decisions, cost, estimated savings vs all-Opus
- [x] Cost breakdown by tier, by day
- [x] Routing distribution chart (% haiku / sonnet / opus)
- [x] Escalation rate trend
- [ ] Web dashboard with live routing log
- [x] `/metrics` endpoint (Prometheus format) on proxy :8080/metrics and dashboard :3000/metrics

Done when: can answer "how much did I save this week?" with a number.

## Phase 3 — Policy Layer

Goal: control who gets what, enforce budgets.

- [x] `config.yaml` policy section: max_tier, min_tier, force_model
- [x] Monthly budget cap: downgrade to haiku when monthly_budget_usd hit
- [x] User identity via `x-user-id` header (unauthenticated, trust-on-LAN)
- [x] Per-user and per-project policy from config (`users:`, `projects:` keys)

Done when: can configure "this project always gets Sonnet minimum" and have it respected.

## Phase 4 — Team Mode

Goal: a central proxy that a team can point their Claude Code at.

- [x] User identity via API key mapping (Bearer mr-* keys → user_id in DB)
- [x] Per-user cost attribution (`npm run cli users`)
- [x] Admin view: all users, spend, routing distribution, escalation rate
- [ ] Shared config management (config in DB, not file)
- [ ] Basic auth for dashboard
- [ ] Deployment docs + Docker image

Done when: 2+ engineers on a team can use the same proxy with separate attribution.

## Phase 5 — Feedback Loop

Goal: routing improves over time from real usage data.

- [x] Escalation as negative feedback signal in DB (feedback table, logFeedback())
- [x] ML classifier retrain on outcomes (baseline-first + DB training when 30+ diverse decisions)
- [x] Routing accuracy metric: % of non-escalated decisions with successful outcome in `cli stats`
- [x] A/B routing: shadow-route a % of traffic via `routing.shadow_strategy` + `shadow_rate`, log to shadow_decisions table
- [ ] Manual labeling UI: view recent decisions, mark as correct/incorrect

Done when: routing accuracy measurably improves month over month.

## Future Ideas (not scheduled)

- **Vertex AI backend** — for teams using GCP
- **LLM routing with Bedrock** — call Haiku via Bedrock to classify, not direct API
- **Semantic routing** — embeddings-based similarity to known task categories
- **Context-aware routing** — use session history to infer complexity trends
- **Multi-provider fallback** — if Bedrock is down, fall back to Anthropic direct
- **Cost forecasting** — "at this rate you'll hit $X by end of month"
- **Langfuse integration** — export traces for external analysis
- **Claude Code extension** — show routing decision in-IDE as a status bar item
- **RouteLLM integration** — swap in RouteLLM as an optional strategy backend
- **Enterprise SSO** — OIDC/SAML for auth in hosted mode
