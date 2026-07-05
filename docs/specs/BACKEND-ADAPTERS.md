# Backend Adapters Spec

## Purpose

Decouple routing logic from provider-specific API details. Each adapter accepts an Anthropic-format request, authenticates, translates if needed, and returns an Anthropic-format response (streaming or batch).

## Interface

```typescript
interface BackendAdapter {
  name: string;
  send(request: AnthropicRequest, modelId: string, options: AdapterOptions): Promise<AdapterResponse>;
  stream(request: AnthropicRequest, modelId: string, options: AdapterOptions): AsyncIterable<SSEEvent>;
}

interface AdapterOptions {
  region?: string;
  profile?: string;
  apiKey?: string;
  timeout?: number;
  retries?: number;
}

interface AdapterResponse {
  body: object;           // Anthropic-format response
  statusCode: number;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
}
```

## Adapters

### Anthropic API (`backends/anthropic.ts`)

- **Auth**: `x-api-key` header from env `ANTHROPIC_API_KEY`
- **Transport**: HTTPS POST to `api.anthropic.com/v1/messages`
- **Streaming**: Pipes SSE chunks directly — no buffering
- **No translation needed** — proxy already speaks Anthropic format

Open questions:
- Should we support per-request API keys (for team mode where each user has their own key)?
- Rate limit handling — 429 → retry with backoff or return to client?

### AWS Bedrock (`backends/bedrock.ts`)

- **Auth**: AWS SigV4 via `@anthropic-ai/bedrock-sdk`, supports profiles and env vars
- **Transport**: Bedrock Messages API (NOT `InvokeModel`) — same request/response format as Anthropic
- **Model IDs**: Must be inference profile IDs — e.g. `global.anthropic.claude-sonnet-4-6`
- **Region**: Must match where profiles are available — currently `us-west-2`
- **Streaming**: SDK returns async iterable, proxy iterates and pipes SSE

Open questions:
- Cross-account role assumption — for team mode where a central account routes for many users
- Multiple profiles per tenant — how do we map user → AWS profile?
- Retry on throttling (`ThrottlingException`) — Bedrock has per-model rate limits separate from Anthropic
- Cost attribution — Bedrock costs land in AWS billing, not Anthropic — need separate cost tracking

### Google Vertex (`backends/vertex.ts`)

- **Auth**: GCP OAuth via Application Default Credentials or service account JSON
- **Transport**: Vertex AI API — different endpoint format than Anthropic
- **Model IDs**: Format `claude-3-5-sonnet@20241022` — different from Anthropic/Bedrock
- **Translation needed**: Vertex has minor differences in tool_use and system prompt handling

Open questions:
- Does Vertex support streaming the same SSE format? Or does it need adaptation?
- How does auth work in team mode — shared service account or per-user credentials?
- Which models are available on Vertex vs Bedrock? Need registry to track availability per backend.

## Error Handling

All adapters should normalize errors to a common shape:

```typescript
interface AdapterError {
  type: "auth" | "rate_limit" | "not_found" | "timeout" | "provider_error";
  message: string;
  retryable: boolean;
  statusCode: number;
}
```

Error → escalation trigger mapping:
- `auth` → do NOT escalate, return 401
- `rate_limit` → escalate to next tier (different model might have different limits)
- `not_found` — bad model ID — log and return 400
- `timeout` → escalate
- `provider_error` (5xx) → escalate up to max_depth

## Retry Logic

Per-adapter retry with exponential backoff:
- Max 2 retries on retryable errors before escalating
- Jitter to avoid thundering herd on rate limits
- Timeout: configurable per adapter, default 30s

## Future Ideas

- **Cost normalization**: Each adapter reports cost in USD — adapters know their pricing
- **Latency SLOs**: Each adapter reports p50/p99 latency from recent calls — routing can factor this in ("this user needs a fast answer, skip Vertex which is slow today")
- **Health checks**: Background ping each adapter every N seconds — avoid routing to a degraded backend
- **Fallback chain**: Primary backend → secondary backend on failure (e.g. Bedrock down → Anthropic direct)
