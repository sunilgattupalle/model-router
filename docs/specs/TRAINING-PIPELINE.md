# Training Pipeline Spec

## Goal

Turn runtime observations (escalations, re-runs, outcomes) into labeled preference pairs, and use those to retrain the ML classifier so routing improves over time without manual labeling.

## The Core Loop

```
Proxy routes request → logs decision + outcome
       ↓
Outcome events create feedback signals
       ↓
Feedback signals become preference pairs
       ↓
Preference pairs retrain classifier
       ↓
Better classifier → fewer escalations → more feedback
```

## Phase 1: Bootstrap (now)

**Input**: 55 hand-labeled examples in `models/baseline.json`

**Labels**: manually assigned haiku/sonnet/opus for representative prompts from Claude Code sessions

**Classifier**: logistic regression on 5 features (word count, hasQuestion, hasActionVerb, hasComplexSignal, token count)

**Weakness**: labels are based on human intuition, not on actual model performance. The classifier learns to imitate our guesses, not actual quality.

**How to expand the baseline**: add more examples to `models/baseline.json` in the same format. Prioritize edge cases — prompts where the routing decision is non-obvious.

## Phase 2: Escalation Signals (next)

**Premise**: if a request escalated from Haiku to Sonnet, that's evidence that Haiku wasn't good enough for that prompt type. That's a "Sonnet preferred over Haiku" preference pair.

**What to log** (add to `feedback` table):
```sql
INSERT INTO feedback (decision_id, signal, value, metadata)
VALUES (?, 'escalation', -1, '{"escalated_from": "haiku", "escalated_to": "sonnet"}');
```

**Training label derivation**:
- `escalation` signal on a Haiku decision → label that prompt as Sonnet
- `escalation` signal on a Sonnet decision → label that prompt as Opus
- `success` after escalation → the escalated-to tier is the correct label

**Retraining trigger**:
- Accumulate N new preference pairs (e.g. N=20)
- Retrain classifier on all available data (baseline + preference pairs)
- Log new model accuracy, only deploy if better than current

## Phase 3: LLM-as-Judge (future)

**Premise**: periodically run the same prompt through both Haiku and Sonnet offline. Use Opus to judge which response was better. This generates high-quality preference pairs without user involvement.

**Process**:
1. Sample N recent prompts from the decisions table (e.g. where tier = haiku, status = success)
2. Run each through Sonnet with same context
3. Call Opus: "Given this prompt, which response is better: A or B?" → returns preference
4. If Opus prefers Haiku → reinforce Haiku label for that prompt type
5. If Opus prefers Sonnet → add as "Sonnet preferred" preference pair

**Cost**: ~$0.02 per prompt evaluated (Haiku + Sonnet + Opus judge). Run on 50 prompts/week = $1/week.

**Constraint**: only sample prompts that don't contain sensitive data — use the prompt hash to deduplicate, never store raw prompts.

## Phase 4: User Feedback (future)

**Explicit signals**:
- User reruns a response with a stronger model (detectable via session correlation)
- User accepts/rejects a code change without modification

**Implicit signals**:
- Session continues smoothly after response → positive signal
- Immediate follow-up asking for clarification → negative signal
- Tests pass after generated code → positive signal

These require Claude Code integration or a feedback UI — out of scope for now.

## Data Schema

### Feedback Table
```sql
CREATE TABLE feedback (
  id TEXT PRIMARY KEY,
  decision_id TEXT REFERENCES decisions(id),
  timestamp INTEGER,
  signal TEXT,          -- 'escalation' | 'rerun' | 'judge' | 'explicit'
  value INTEGER,        -- -1 (wrong tier) | 0 (neutral) | 1 (correct tier)
  correct_tier TEXT,    -- what tier should have been used (null if unknown)
  metadata TEXT         -- JSON: additional context
);
```

### Preference Pairs Table (derived)
```sql
CREATE TABLE preference_pairs (
  id TEXT PRIMARY KEY,
  prompt_hash TEXT,
  weak_tier TEXT,       -- the tier that was insufficient
  strong_tier TEXT,     -- the tier that was needed
  source TEXT,          -- 'escalation' | 'judge' | 'explicit'
  confidence REAL,      -- 0.0-1.0, how confident we are in this label
  timestamp INTEGER
);
```

## Classifier Retraining

**When**: triggered automatically when N new preference pairs accumulate (configurable, default 20)

**Features**: extend current 5 features with Claude Code signals (see CLAUDE-CODE-SIGNALS.md):
- Tool set indicators (hasEditTool, hasBashTool)
- Turn depth
- Prior tool call count
- Max tokens requested
- Has error output

**Algorithm progression**:
1. **Now**: logistic regression (fast, interpretable, works with small data)
2. **Phase 2** (100+ pairs): gradient boosted trees (handles non-linear interactions between signals)
3. **Phase 3** (1000+ pairs): neural classifier with embedding layer for prompt text

**Calibration**: after retraining, apply RouteLLM-style calibration — find the threshold `t` that achieves target cost reduction (e.g. 40%) on held-out data. Store `t` in the model artifact, use it at inference time.

**Validation**:
- Hold out 20% of preference pairs as test set
- Only deploy new model if test accuracy > current model accuracy
- Log both models' predictions for a week before fully switching (shadow mode)

## Artifacts

```
models/
  baseline.json         -- hand-labeled seed examples (55 today)
  classifier.json       -- current deployed model weights + calibration threshold
  classifier.v2.json    -- candidate model pending validation
  training_log.json     -- history of retraining runs with accuracy metrics
```

## Open Questions

- How do we handle prompts that are truncated for privacy (we don't store raw prompts)? We store features at decision time — that's sufficient for retraining.
- What's the right retraining frequency? Too frequent → noisy updates. Too infrequent → slow to improve.
- Should retraining run in-process or as a separate job? In-process is simpler; separate job is safer.
- How do we detect model drift — routing that was good last month is now worse because prompts changed?
