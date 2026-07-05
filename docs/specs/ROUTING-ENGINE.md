# Routing Engine Spec

## Goal

Select the cheapest model tier that can produce an acceptable answer for a given request. Routing should be fast (< 5ms for rule-based), accurate, and improvable over time.

## Routing Decision Inputs

### Prompt Features
Extracted from the raw prompt text:
- `estimatedTokens` — character count / 4
- `wordCount`
- `hasQuestion` — starts with or contains question words
- `hasActionVerb` — contains coding action words (add, fix, implement, refactor...)
- `hasComplexSignal` — contains complexity keywords (architect, design, security, migrate...)
- `toolCount` — number of tools in the request
- `fileCount` — number of file references in the prompt
- `hasToolUse` — boolean
- `isMultiTurn` — whether this is a conversation continuation
- `priorEscalations` — how many times this session has escalated

### Context (future)
- `userId` — for per-user policy
- `projectId` — for per-project policy
- `sessionId` — for session-level patterns
- `timeOfDay` — for cost-sensitive scheduling

## Strategy: Rule-Based

Fast, deterministic, human-curated signal → tier mapping.

### Signals → Opus (complex tasks)
- refactor, architect, design, security review
- debug across (multi-file debugging)
- performance (optimization tasks)
- migrate (data/code migration)
- implement system, build from scratch
- analyze codebase, code review
- complex

### Signals → Sonnet (standard tasks)
- add, update, fix, create, implement, build, change, modify, write, test
- Word count > 30 without question signals
- Has tool use

### Signals → Haiku (simple tasks)
- Short prompts (< 30 words) without action signals
- Pure questions (what is, how does, explain)
- No tool use

### Default
Sonnet — the safe middle ground.

### Strengths
- Zero latency
- Predictable
- Easy to inspect and tune

### Weaknesses
- Brittle — misses context, sarcasm, ambiguity
- Requires manual tuning
- Doesn't learn from outcomes

## Strategy: ML Classifier

Logistic regression trained on historical decision data from SQLite.

### Features used
- Normalized token count
- Boolean signals (hasQuestion, hasActionVerb, hasComplexSignal)
- Tool count (normalized)
- File count (normalized)

### Training
- Bootstraps from `models/baseline.json` (55 hand-labeled examples)
- Retrains incrementally as decisions accumulate in SQLite
- Minimum 10 decisions required before self-training kicks in
- Training runs in-process at startup (< 100ms)

### Weaknesses
- Currently trains on `rule_matched` labels (circular — learns to mimic rules)
- Needs outcome feedback to break the circular dependency
- 5-feature vector is shallow — misses semantic content

### Improvement path
1. Add semantic embedding as a feature (call embeddings API or local model)
2. Train on outcomes (escalation = negative signal, success = positive)
3. Switch from logistic regression to a neural classifier

## Strategy: LLM Routing

Uses the cheapest model (Haiku) to classify the complexity of every incoming prompt.

### System prompt
```
You are a routing classifier. Classify the following prompt as one of:
- haiku: simple question, explanation, or short lookup
- sonnet: standard coding task, fix, add, update, test
- opus: complex architecture, security review, large refactor, system design

Respond with JSON: {"tier": "haiku|sonnet|opus", "confidence": 0.0-1.0, "reasoning": "..."}
```

### Strengths
- Semantic understanding — reads actual meaning, not just keywords
- Handles ambiguous cases better than rules
- Self-correcting (LLM understands nuance)

### Weaknesses
- Adds latency (~200-500ms per request)
- Costs money (Haiku is cheap but not free)
- Meta-problem: what routes the routing request?

### Optimization
- Cache routing decisions by prompt hash (reuse for identical prompts)
- Timeout with rule-based fallback if LLM router is slow

## Strategy: Hybrid

Ensemble of rule-based + ML, taking the higher-confidence decision.

### Logic
1. Run rule-based and ML in parallel
2. If both agree → use that tier, max confidence
3. If they disagree → use whichever has higher confidence
4. If confidence difference < threshold → escalate to LLM router to break tie

### Strengths
- More robust than either alone
- Graceful degradation (if ML fails, rules take over)

### Extension
Add LLM router as a tiebreaker for low-confidence cases:
```
if (Math.abs(ruleConf - mlConf) < 0.1) {
  // Both low confidence — call LLM router
  return llmRouter.route(features);
}
```

## Escalation

When a routed model produces a poor result, escalate to the next tier.

### Triggers
- `api_error` — model returned an error
- `empty_response` — model returned empty content
- `timeout` — model took too long
- `low_quality` (future) — outcome feedback signals poor quality

### Chain
```
haiku → sonnet → opus → (no further escalation)
```

### Limits
- `max_depth: 2` — maximum escalations per request
- Escalations logged as training signal (haiku wasn't good enough for this type of request)

## Policy Layer (Future)

Sits on top of strategy decisions, applies overrides:

```typescript
interface Policy {
  maxTier?: string;              // Never route above this tier
  minTier?: string;              // Never route below this tier
  forceModel?: string;           // Always use this specific model
  budgetRemaining?: number;      // If < threshold, downgrade tier
}
```

### Use cases
- User hit their monthly Opus budget → cap at Sonnet
- Project requires Opus for all security-related tasks
- Team policy: no Opus during peak hours
- Admin override: specific user always gets Haiku

## Outcome Feedback Loop (Future)

Close the loop between routing decisions and routing quality.

### Signals
- **Escalation** — negative signal for the initial tier decision
- **User correction** — if user reruns with a different model, that's negative
- **Test pass rate** — if code generated by Haiku passes tests, that's positive
- **Session length** — long back-and-forth may indicate initial tier was wrong

### Usage
Feed outcome signals back into ML classifier training. Over time, the classifier learns which task types each tier handles well.
