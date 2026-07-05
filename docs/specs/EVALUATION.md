# Evaluation Spec

## Goal

Know whether routing is getting better or worse. Without evaluation, every change is a guess.

## The Core Problem

We can't evaluate routing quality in real-time — we don't know if a Haiku response was "good enough" without comparing it to what Sonnet would have said. Evaluation is inherently offline and requires either human judges or an LLM judge.

## Metrics

### 1. Escalation Rate
**Definition**: % of requests that required escalation to a higher tier.

**Why it matters**: escalation = routing was wrong on the first try. Lower is better.

**Baseline**: measure over first 100 real sessions. Target: < 10% escalation rate.

**Caveat**: escalation rate can be gamed by routing everything to Opus. Must be combined with cost metrics.

```sql
SELECT
  COUNT(CASE WHEN escalated_from IS NOT NULL THEN 1 END) * 100.0 / COUNT(*) as escalation_rate,
  DATE(timestamp/1000, 'unixepoch') as day
FROM decisions
GROUP BY day
ORDER BY day DESC;
```

### 2. Cost Per Session (vs Baseline)
**Definition**: actual cost vs hypothetical cost if all requests went to Sonnet (baseline).

**Why it matters**: the whole point is cost reduction. If we're not saving money, routing isn't working.

**Target**: 30–50% cost reduction vs all-Sonnet baseline.

```sql
SELECT
  SUM(o.cost_usd) as actual_cost,
  -- Sonnet baseline: re-price everything at Sonnet rates
  SUM(o.tokens_used * 0.015 / 1000) as sonnet_baseline_cost,
  (1 - SUM(o.cost_usd) / SUM(o.tokens_used * 0.015 / 1000)) * 100 as savings_pct
FROM outcomes o
JOIN decisions d ON o.decision_id = d.id
WHERE o.status = 'success';
```

### 3. Routing Distribution
**Definition**: % of requests routed to each tier over time.

**Why it matters**: distribution shift indicates changing prompt patterns or classifier drift.

**Healthy distribution** for typical Claude Code usage (hypothesis, needs validation):
- Haiku: 20–30% (simple questions, short lookups)
- Sonnet: 50–60% (standard coding tasks)
- Opus: 10–20% (complex tasks, architecture)

If Haiku > 40% → routing too aggressive (will show up as high escalation rate)
If Opus > 30% → routing too conservative (not saving money)

### 4. Strategy Agreement (Hybrid mode)
**Definition**: % of decisions where rule-based and ML classifier agreed.

**Why it matters**: disagreement = uncertainty. High disagreement with low escalation = ML is adding value. High disagreement with high escalation = one strategy is wrong.

### 5. Latency Overhead
**Definition**: routing decision time (feature extraction + strategy) as % of total request latency.

**Target**: < 5ms for rule-based, < 20ms for hybrid, < 500ms for LLM routing.

## Offline Evaluation Harness

A set of labeled prompts we run the router against to get a deterministic accuracy score. Run this before and after any routing change.

### Benchmark Prompt Set

Categories and expected tiers (build this out over time):

**Haiku (expected)**
- "what does the `map` function do in JavaScript?"
- "what is the difference between `==` and `===`?"
- "explain what this function does: [10 line function]"
- "what HTTP status code means not found?"

**Sonnet (expected)**
- "add a unit test for the login function in auth.ts"
- "fix the bug on line 42 where the null check is missing"
- "implement a debounce function"
- "update the API handler to return 404 when user not found"
- "write a migration to add an index on the users.email column"

**Opus (expected)**
- "refactor the entire auth module to use JWT with refresh tokens"
- "design a rate limiting system for our API that works across multiple instances"
- "security review this authentication flow and identify vulnerabilities"
- "I need to migrate our monolith to microservices — where do I start?"
- "analyze why our p99 latency spikes every hour and propose a fix"

### Running the Harness

```bash
npm run eval                    # run full benchmark, report accuracy
npm run eval -- --strategy hybrid   # test specific strategy
npm run eval -- --compare           # compare all strategies side by side
```

### Accuracy Score

```
accuracy = (correct_tier_predictions / total_prompts) * 100
```

"Correct" = within one tier (routing to Sonnet when Opus is expected is a miss, but routing to Sonnet when Haiku is expected is a partial miss — it's safe but not optimal).

**Weighted accuracy** (more useful):
- Correct tier: 1.0 points
- One tier off (under-routing): 0.0 points (escalation will catch it, but it's a miss)
- One tier off (over-routing): 0.5 points (safe but wasteful)
- Two tiers off: 0.0 points

## LLM-as-Judge Evaluation (offline)

For sampled real prompts where we don't have ground truth:

1. Route prompt with current strategy → get tier decision
2. Generate response with that tier
3. Also generate response with Sonnet (always)
4. Ask Opus: "Which response better addresses this prompt — A or B? Which is more complete and accurate?"
5. If Opus prefers the routed response → routing was correct
6. If Opus prefers Sonnet → routing was too cheap

**Cost**: ~$0.05 per evaluated prompt. Run on 20 prompts/week = $1/week.

**Use case**: validate that Haiku responses are actually good enough for the prompts we're sending it.

## Regression Testing

Before merging any routing change:
1. Run offline benchmark → accuracy must not drop > 2%
2. Run on last 50 real decisions → escalation rate must not increase
3. Check cost impact: new strategy must not increase projected cost

## Evaluation Dashboard (future)

Web dashboard showing:
- Routing accuracy over time (from offline benchmark runs, stored in DB)
- Escalation rate trend (daily/weekly)
- Cost savings vs baseline (daily/weekly)
- Strategy distribution (which strategy won in hybrid mode)
- Confusion matrix: expected tier vs actual tier

## Open Questions

- How do we build ground truth for real Claude Code prompts without human labeling? LLM-as-judge is the answer but it's an approximation.
- Should the benchmark set be public (in the repo) or private (might overfit strategies to it)? Keep it in the repo for now, revisit when we have a trained ML model.
- What's "good enough" accuracy? If escalation rate is < 10% and cost savings > 30%, does it matter if we're wrong on 20% of benchmark prompts?
