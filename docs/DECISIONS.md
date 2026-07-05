# Architecture Decisions

Key choices made and why. Useful context for anyone joining the project or revisiting past decisions.

---

## ADR-001: Proxy mode over hook mode

**Decision**: build a local HTTP proxy, not a Claude Code `UserPromptSubmit` hook.

**Why**: the hook runs before each prompt and can write `~/.claude/settings.json` to set the model. It works but has two problems: (1) it only works locally, can't serve a team; (2) it writes to a global settings file which is fragile and affects all Claude sessions simultaneously.

The proxy intercepts API calls at the HTTP layer — same model for local and team deployments, no global state mutation.

**Tradeoff**: proxy requires `ANTHROPIC_BASE_URL=http://localhost:8080` to be set. Hook requires no env var. For personal use, hook was slightly simpler. We chose proxy for scalability.

---

## ADR-002: `@anthropic-ai/bedrock-sdk` over raw AWS SDK

**Decision**: use `@anthropic-ai/bedrock-sdk` for Bedrock calls, not `@aws-sdk/client-bedrock-runtime`.

**Why**: the raw AWS SDK uses the `InvokeModel` API which requires inference profiles AND returns raw bytes — we'd have to implement response parsing. The Anthropic Bedrock SDK uses the Bedrock Messages API, which returns identical format to the Anthropic API. Zero translation needed.

Claude Code itself uses the Bedrock Messages API — so this is the path of least resistance.

**Discovered painfully**: spent hours debugging `InvokeModelCommand` failures before finding the right API path. See `docs/BEDROCK_SETUP.md` for full details.

---

## ADR-003: `global.anthropic.*` inference profiles, not `us.anthropic.*`

**Decision**: use `global.anthropic.*` inference profile IDs in config.

**Why**: the IAM role (`AWSReservedSSO_ClaudeCodeBedrock_23941dfbae59ed37`) has an explicit DENY on `us.anthropic.*` profiles but ALLOWs `global.anthropic.*`. Using regional profiles returns 403 immediately.

**Note**: this is org-specific. Other AWS accounts may have different policies.

---

## ADR-004: SQLite over external DB

**Decision**: use SQLite (via `better-sqlite3`) for local storage, not Postgres or a cloud DB.

**Why**: zero infrastructure — runs anywhere, no connection management, fast for single-writer workloads, easy to inspect with standard tools. For local proxy mode this is the obvious choice.

**Migration path**: the schema is simple enough to migrate to Postgres when team mode requires it. The query patterns (inserts + simple aggregates) translate directly.

---

## ADR-005: Rule-based strategy as default, strategies as plugins

**Decision**: ship with rule-based routing as the default, with ML/hybrid/LLM strategies as opt-in via `config.yaml`.

**Why**: rule-based is deterministic, zero-latency, easy to debug, requires no training data. It's the right default for a new deployment with no history.

The strategy interface is pluggable — swap to hybrid or ml-classifier once enough data accumulates.

**RouteLLM considered**: we looked at using RouteLLM directly (see `docs/specs/ROUTELLM-INSIGHTS.md`). Decided against it because: (1) Python library, we're TypeScript; (2) trained on chat data, we're in a coding context; (3) we want to exploit Claude Code-specific signals (tool use, turn depth) that RouteLLM doesn't know about.

---

## ADR-006: Binary routing boundaries over multi-class classification

**Decision**: at each tier boundary, ask "does this need the next tier?" rather than classifying into 3 buckets simultaneously.

**Why**: from RouteLLM research — binary classification is more accurate and the calibration threshold is a cleaner knob for operators to tune cost vs quality tradeoff. Multi-class classification distributes confidence across three options, making the decision boundary harder to tune.

**Implementation**: not fully implemented yet. Current ML classifier still does multi-class. Migrating to binary boundaries is Phase 2.

---

## ADR-007: No raw prompt storage

**Decision**: never store raw prompt text in SQLite. Store only SHA-256 hash and token count.

**Why**: prompts from Claude Code sessions often contain proprietary code, credentials, or sensitive data. Storing them creates a privacy and security risk, especially in team mode where the DB might be shared.

**Tradeoff**: can't retrain on raw prompt text. Features must be extracted at request time and stored as structured data. This is acceptable — the feature vector is sufficient for classifier training.
