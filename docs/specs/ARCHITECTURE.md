# Architecture Spec

## Overview

The model router is a proxy that intercepts LLM API calls, applies a routing decision to select the optimal model tier, and forwards the request to the configured backend.

```
Client (Claude Code, SDK, etc.)
        ↓
   [Proxy Layer]  ← listens on localhost:8080 (local) or shared host (team)
        ↓
   [Routing Engine]
     ├── Feature Extraction  (prompt analysis)
     ├── Strategy            (rule-based / ML / LLM / hybrid)
     ├── Policy              (per-user/team/project overrides)
     └── Decision            (model tier → model ID)
        ↓
   [Backend Adapter]
     ├── Anthropic API
     ├── AWS Bedrock
     └── Google Vertex
        ↓
   LLM Provider
        ↓
   [Response Handler]
     ├── Stream passthrough (SSE)
     ├── Outcome logging
     └── Cost tracking
        ↓
   Client
```

## Components

### 1. Proxy Layer (`src/proxy.ts`)
- HTTP server that accepts Anthropic-format requests
- Buffers request body, extracts payload
- Calls routing engine, gets model decision
- Delegates to backend adapter
- Streams response back to client
- Logs decision and outcome to SQLite

### 2. Routing Engine (`src/routing/`)

#### Feature Extraction (`src/routing/features.ts`)
Extracts signals from the prompt for use by routing strategies:
- Token estimate
- Word count
- Task type signals (question, action, complex)
- Tool usage patterns
- File references
- Conversation context (multi-turn)

#### Strategy Interface (`src/routing/strategy.ts`)
```typescript
interface RoutingStrategy {
  name: string;
  route(features: PromptFeatures, context: RoutingContext): Promise<RoutingDecision>;
}

interface RoutingDecision {
  tier: string;          // logical tier name (e.g. "haiku", "sonnet", "opus")
  modelId: string;       // resolved backend model ID
  confidence: number;
  reasoning: string;
}
```

#### Strategy Implementations
| Strategy | File | Description |
|----------|------|-------------|
| Rule-based | `strategies/rule-based.ts` | Keyword signals → tier mapping |
| ML Classifier | `strategies/ml-classifier.ts` | Logistic regression on prompt features |
| LLM Router | `strategies/llm-routing.ts` | Calls cheapest model to classify task |
| Hybrid | `strategies/hybrid.ts` | Ensemble of rule-based + ML |
| Policy Override | `strategies/policy.ts` | Admin-defined overrides (future) |

#### Policy Layer (`src/routing/policy.ts`)
Applies overrides on top of strategy decisions:
- Per-user caps (e.g. no Opus for user X)
- Per-project rules (e.g. always Sonnet for repo Y)
- Budget-based degradation (when spend exceeds threshold, route down)
- Allowlist/denylist of model tiers

### 3. Model Registry (`src/registry/`)
Config-driven, not hardcoded. Defines:
- Available tiers and their names
- Model IDs per backend for each tier
- Cost per token per tier
- Capability metadata (context window, tool use, vision)

```yaml
models:
  haiku:
    anthropic: claude-haiku-4-5-20251001
    bedrock: global.anthropic.claude-haiku-4-5-20251001-v1:0
    vertex: claude-3-5-haiku@20241022
    cost_per_1k_input: 0.001
    cost_per_1k_output: 0.005
    capabilities: [tools, vision]
  sonnet:
    ...
  opus:
    ...
  # Add new tiers without code changes
  sonnet5:
    ...
```

### 4. Backend Adapters (`src/backends/`)
Each adapter handles:
- Authentication (API key, SigV4, OAuth)
- Request format translation
- Streaming (SSE passthrough)
- Error handling and retries
- Response normalization

| Adapter | File | Auth |
|---------|------|------|
| Anthropic | `backends/anthropic.ts` | API key |
| Bedrock | `backends/bedrock.ts` | AWS SigV4 (via @anthropic-ai/bedrock-sdk) |
| Vertex | `backends/vertex.ts` | GCP OAuth |

### 5. Observability (`src/observability/`)
- **Decision log**: every routing decision with features, strategy, confidence
- **Outcome log**: tokens used, latency, cost, success/error
- **Escalation log**: when requests escalate up the tier chain
- **Feedback signals**: future — user corrections, test pass/fail, etc.

All stored in SQLite locally. Exportable to external analytics (Langfuse, etc.).

## Data Flow

### Request Path
1. Client sends POST `/v1/messages` with Anthropic-format body
2. Proxy reads body, parses payload
3. Feature extractor analyzes prompt
4. Strategy produces routing decision (tier)
5. Policy layer optionally overrides decision
6. Model registry resolves tier → model ID for configured backend
7. Backend adapter forwards modified request to LLM provider
8. Decision logged to SQLite

### Response Path
1. Backend adapter receives response (streaming or batch)
2. SSE events piped directly to client (streaming)
3. Output tokens extracted from stream events
4. Outcome (tokens, latency, cost, status) logged to SQLite
5. Response delivered to client

## Configuration (`config.yaml`)

```yaml
# Backend to use
backend: bedrock  # anthropic | bedrock | vertex
region: us-west-2

# Model tiers (add/remove freely)
models:
  haiku: ...
  sonnet: ...
  opus: ...

# Routing strategy
routing:
  strategy: hybrid  # rule-based | ml-classifier | llm-routing | hybrid
  fallback: sonnet  # tier to use if strategy fails

# Routing rules (for rule-based strategy)
rules:
  - name: simple-queries
    conditions:
      prompt_tokens_lt: 500
      no_tool_use: true
    model: haiku

# Policy overrides (future)
policy:
  default_max_tier: opus
  per_user: {}
  per_project: {}

# Escalation
escalation:
  enabled: true
  max_depth: 2
  triggers: [api_error, empty_response, timeout]
```

## Deployment Modes

### Local Proxy (personal use)
- Runs on `localhost:8080`
- Client sets `ANTHROPIC_BASE_URL=http://localhost:8080`
- Single-user, SQLite on local disk
- Started manually or via launchd/systemd

### Central Proxy (team use)
- Runs on shared host
- TLS termination via reverse proxy (nginx/caddy)
- Multi-user: requests tagged with engineer identity
- Shared SQLite or Postgres for analytics
- Admin dashboard for cost visibility

### Hosted (product)
- Multi-tenant SaaS
- Per-org routing config
- Centralized analytics and billing
- API for programmatic policy management

## Extension Points

### Adding a new model tier
Edit `config.yaml` only — no code changes needed.

### Adding a new routing strategy
Implement `RoutingStrategy` interface, register in strategy factory.

### Adding a new backend
Implement backend adapter interface, register in adapter factory.

### Adding a new routing signal
Extend `extractFeatures()` in `src/routing/features.ts`.
