# Architecture: Phase 1 — Trustworthy Routing Foundation

This document describes the unified routing architecture introduced to address the structural issues identified in the architecture review. It establishes the foundation for per-model outcome prediction (Phase 2) without prematurely adding a more sophisticated router model.

## Design Goals

1. **One routing pipeline** — hook, proxy, CLI, and tests share the same decision path
2. **Reliable telemetry** — feature vectors and correlation IDs stored with every decision
3. **Honest learning signals** — separate execution health from task quality; train on outcomes, not router imitation
4. **Clear terminology** — adaptive pre-routing vs escalation are distinct concepts

## Pipeline Flow

```text
Claude Code hook / proxy / CLI
            ↓
      RoutingContext (session_id, turn_id, prompt, context)
            ↓
     Feature Extractor (shared, stored with decision)
            ↓
     Routing Strategy (rule-based / ml / hybrid / llm)
            ↓
     Adaptive Pre-Route (optional, tier failure-rate based)
            ↓
     Shadow Routing (optional, logs only)
            ↓
       PipelineDecision
            ↓
     Execution → Stop Hook → Outcome Store
```

## Module Layout

| Module | Responsibility |
|--------|----------------|
| `src/pipeline/types.ts` | Shared types: `RoutingContext`, `FeatureVector`, `PipelineDecision`, outcome signals |
| `src/pipeline/feature-extractor.ts` | Single feature extractor for all strategies; output stored with decisions |
| `src/pipeline/config-rules.ts` | YAML rule evaluation (single source of truth for rule-based routing) |
| `src/pipeline/routing-pipeline.ts` | Unified entry point: `routeRequest()` |
| `src/pipeline/outcome-scoring.ts` | Separates `execution_health` from `task_quality` |
| `src/strategies/*` | Pluggable strategies; all accept `PipelineConfig` and shared features |
| `src/router.ts` | Legacy sync wrapper for proxy/tests (delegates to config rules) |

## Decision ↔ Outcome Correlation

Decisions are keyed by:

- `session_id` — Claude Code session
- `turn_id` — generated per UserPromptSubmit invocation
- `attempt_id` — unique per routing attempt (supports escalation chains via `parent_attempt_id`)

The stop hook looks up decisions by `session_id` + `turn_id`, not "most recent decision globally."

## Execution Health vs Task Quality

| Field | Meaning | Initial signals |
|-------|---------|-----------------|
| `execution_health` | Did the turn complete without infra/tool errors? | `healthy`, `degraded`, `failed` |
| `task_quality` | Was the work correct/useful? | `unknown` (requires user correction, tests, evals) |

Tool failure contributes to execution health only. Task quality remains `unknown` until richer signals are integrated (Phase 2).

## Adaptive Pre-Routing vs Escalation

| Term | When | What happens |
|------|------|--------------|
| **Adaptive pre-routing** | Before execution | Select stronger model because a tier has high recent failure rate |
| **Escalation** | After failure | Retry same task with stronger model (`escalator.ts`) |

## ML Classifier Changes

1. Training uses `predictWithWeights(localWeights, features)` — gradients apply to weights being optimized
2. Softmax applied directly to logits (no sigmoid-per-class distortion)
3. Training labels move toward per-model outcome prediction using `execution_health` and `task_quality`

## Shadow Routing

Enable in `config.yaml`:

```yaml
routing:
  strategy: rule-based
  shadow_strategies:
    - ml-classifier
```

Shadow decisions are logged to `shadow_decisions` table without affecting the selected model.

## Next Steps (Phase 2+)

- Per-model outcome predictors: `P(success | task, context, model)`
- Cost/quality/latency optimizer: cheapest model above quality SLA
- Richer task quality signals: test results, user corrections, retry detection
- Context-aware features: conversation state, tool trajectory, repo metadata
- Controlled exploration for low-risk tasks

See the full review recommendations in `docs/ARCHITECTURE_REVIEW.md`.
