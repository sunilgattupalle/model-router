# Workweave Router — Key Insights

Source: https://github.com/workweave/router (Go, 738 stars, ELv2 license)

Built by Weave (engineering intelligence platform). Claims 40-70% cost reduction in <50ms routing.

## Architecture Overview

```
Inbound request
      ↓
TurnType classifier  ← classify before routing: MainLoop | ToolResult | SubAgentDispatch | Compaction | Probe
      ↓
SessionPin lookup   ← is there a sticky model for this session?
      ↓
Planner (STAY vs SWITCH)  ← cache-aware EV math: is it worth switching models?
      ↓
Cluster Scorer (AvengersPro) ← embedding-based routing decision
      ↓
Backend adapter (Anthropic / OpenAI / Gemini / OpenRouter)
```

## Key Concepts to Borrow

### 1. TurnType Classification — BIGGEST insight

Before routing, classify what *kind* of turn this is:

| TurnType | What it is | Action |
|---|---|---|
| `MainLoop` | Normal user prompt | Run full routing |
| `ToolResult` | Turn with tool_result content | Short-circuit to session pin — these turns' embeddings are noise |
| `SubAgentDispatch` | Agent spawning another agent | Route based on sub-task |
| `Compaction` | Context compaction turn | Force Haiku (cheap, just summarizing) |
| `Probe` | Short health-check style prompts | Bypass routing entirely |

**Why this matters for us:** We currently run full routing on every turn including tool result turns, which are mostly just passing back bash output or file reads. For these turns, the prompt features are noise — the routing decision should just stick with whatever model was already being used (session pin). This alone would reduce incorrect routing and wasted classification effort.

### 2. Session Pinning

Once a model is selected for a session, STAY on it unless there's a strong reason to switch. The `Planner` decides:

- **STAY**: preserve the pinned model's upstream prompt cache (cache hit savings > cost of sub-optimal model)
- **SWITCH**: take the fresh routing decision and eat the one-time cache miss

**Cache economics**: Anthropic has a 1h cache TTL. If you stay on the same model, subsequent turns get cache read discounts (much cheaper). Switching models resets the cache.

**For us**: Session pinning + cache awareness is a real money saver. If we route to Sonnet on turn 1, turns 2-N should probably stay on Sonnet unless the task complexity clearly escalates — not just re-evaluate every turn independently.

### 3. AvengersPro Cluster Scorer — Their Core Algorithm

Based on arXiv paper 2508.12631. Key design:
- Embed the prompt using a local ONNX model (Jina v2 code embedder or Qwen3-0.6B, 768/1024 dims)
- Compare against pre-trained cluster centroids (each centroid = a cluster of similar prompts with known optimal model)
- **Cost is baked into training via α-blend** — centroids are trained with cost weighting, not just quality. At inference it's a single argmax, no runtime cost math.
- **Prompt capped at 1024 chars** for embedding — BERT is O(n²), longer = slow. Tail truncation.
- Multi-version bundles: can run multiple trained versions simultaneously, A/B per-request via header

**For us**: The key insight is embedding-based routing is more semantically accurate than keyword matching. We don't need ONNX/BERT to start — even a simple TF-IDF similarity against a labeled reference set (SW router from RouteLLM) would be better than keyword signals.

### 4. Multiple Strategy Types

They have: `cluster` (default), `rl` (RL/DPO policy), `hmm` (hidden Markov model), `bandit` (Thompson sampling over reward posterior). Per-request override via `x-weave-router-strategy` header.

**Bandit strategy**: Thompson sampling over a frozen `ts_posterior.json` — model × cluster reward posterior. Interesting for us: after accumulating outcome data per (prompt_cluster, model) pair, Thompson sampling naturally explores vs exploits.

### 5. Fail-Hard on Routing Errors

Their principle: **no silent fallbacks**. If the cluster scorer fails → 503, not silently route to Haiku. Rationale: silent degradation masks real regressions in eval and prod.

They explicitly removed a heuristic fallback that was silently routing everything to Haiku when the embedder failed — it masked bugs for weeks.

**For us**: our current escalation-on-error approach is fine for backend failures, but routing failures (can't extract features, strategy throws) should probably return 503 or at least log loudly, not silently default to Sonnet.

### 6. Compaction Detection

Claude Code sends context compaction turns (summarizing long conversations to fit in context window). These should ALWAYS go to Haiku — they're pure summarization, quality doesn't matter. Workweave hard-routes compaction to Haiku.

**How to detect compaction**: Claude Code's compaction system prompt contains a specific marker. The user message is a long prior conversation dump, not a real task.

**For us**: add `isCompaction` to TurnType detection, force Haiku.

### 7. Cost Baked at Training, Not Runtime

Their cluster scorer bakes cost weighting (α-blend) into the centroid training. At inference, routing is a single argmax — no runtime cost arithmetic per request.

This is cleaner than what RouteLLM does (calibration threshold at inference) for production use. For our stage, calibration threshold is simpler to implement first.

## What NOT to Borrow

- **ONNX embedding model**: requires CGO, libtokenizers, libonnxruntime — heavy dependency. Use SW router (labeled reference set + cosine similarity) first.
- **Postgres session store**: SQLite is fine for our stage.
- **Multi-version bundle system**: over-engineered for us now.
- **Go rewrite**: we're TypeScript, learning from their design is enough.

## Build Order for Us

Based on Workweave's architecture, here's what to add to our Phase 1:

1. **TurnType detection** — classify ToolResult, Compaction, Probe turns and short-circuit routing for them. This is pure signal extraction, no model needed.
2. **Session pinning** — track which model was used last in a session (session_id header or derived from request), STAY unless escalation trigger.
3. **Cache awareness** — factor in that switching models costs a cache miss. Simple heuristic: if < 4 turns in session, switch freely; if > 4 turns, require higher confidence to switch.
4. **Embedding-based routing** — later, replace/augment keyword matching with a labeled reference set + cosine similarity (SW router approach, no ONNX needed).
