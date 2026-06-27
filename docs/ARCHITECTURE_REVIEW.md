# Review: `sunilgattupalle/model-router`

Repository: https://github.com/sunilgattupalle/model-router

## Overall assessment

This is a strong experimental harness, but it is not yet a truly adaptive model router.

The architecture is moving in the right direction: it supports pluggable strategies, local outcome logging, explicit model escalation, and integration with Claude Code hooks. The main limitation is the learning signal. The current machine-learning path mostly learns which model the router previously selected, rather than which model was actually sufficient for a task.

A fair description today would be:

> A configurable Claude Code model-selection harness with outcome telemetry and adaptive heuristics.

The next major milestone should be creating a reliable **task × model × outcome dataset**, not adding a more sophisticated router model.

## What is good

- The strategy abstraction is clean. Rule-based, ML, LLM-based, and hybrid routing share a common interface, which makes experimentation straightforward.
- The Claude Code hook integration is practical: route before the turn, record the outcome afterward, and retain the data locally in SQLite.
- Capturing routing decisions, outcomes, latency, token usage, and estimated cost is the correct foundation for a learning router.
- Keeping a deterministic fallback is important. Routing failures should not block the coding agent.
- The repository is already useful as a personal experimentation platform and as a foundation for comparing routing approaches.

## Primary conceptual issue

The current classifier appears to learn:

> For prompts that were considered successful, which model did the existing router select?

It does not learn:

> What is the least expensive model that would have completed this task successfully?

If only successful executions are included and the selected model becomes the label, the classifier mainly imitates and reinforces the existing router. It lacks counterfactual evidence:

- Could Haiku have completed a task routed to Sonnet?
- Could Sonnet have completed a task routed to Opus?
- Did an Opus task actually require Opus?
- Did a cheaper model fail because of insufficient capability, poor context, or an unrelated tool error?

The learning objective should move from direct model classification to **per-model outcome prediction**.

For each candidate model, estimate:

```text
P(success | task, context, model)
expected_cost(task, context, model)
expected_latency(task, context, model)
```

Then choose the cheapest eligible model that satisfies the required quality threshold.

## Specific implementation concerns

### 1. Logistic-regression training likely uses the wrong weights

Inside the training loop, predictions appear to be calculated through the normal prediction path while the model's stored weights are still unset. The locally updated training weights therefore may not be used to calculate the gradient.

The training loop should explicitly score examples using the local weights being optimized:

```ts
const scores = predictWithWeights(weights, example.features);
```

For multiclass classification, calculate logits and apply softmax directly. Applying a separate sigmoid per class followed by softmax is unnecessary and distorts the probabilities.

### 2. Success does not currently mean task success

The current success signal is primarily based on the absence of explicit errors, token exhaustion, or widespread tool failure.

That measures execution health, not correctness.

A response can still be recorded as successful when it:

- misunderstands the task,
- writes incorrect code,
- introduces a regression,
- requires an immediate user correction,
- is discarded or rewritten,
- causes the same task to be retried with a stronger model.

For coding-agent workloads, useful outcome signals include:

```text
tests passed
build passed
lint passed
diff accepted or reverted
user correction within N turns
same task retried
manual model escalation
files subsequently rewritten
judge or eval score
time to accepted completion
```

Tool failure should remain one input, but it should not define task quality by itself.

### 3. There appear to be two routing paths

One routing path evaluates configurable YAML rules using properties such as token count, tool count, and file count.

The Claude Code hook path appears to use separate strategy implementations, including a rule strategy with hardcoded keywords.

This creates two sources of truth. A user may update routing configuration without affecting the actual hook behavior.

All entry points should use one pipeline:

```text
FeatureExtractor
  → EligibilityPolicy
  → RoutingStrategy
  → ModelScorer
  → Decision
```

The hook, CLI, proxy, tests, and offline evaluator should all invoke the same routing implementation.

### 4. Features are too prompt-centric

The current features seem weighted toward prompt length and keyword indicators.

Those are useful baseline features, but they are weak proxies for coding-task difficulty. A short production-debugging request can be much harder than a long documentation request.

Higher-value features include:

```text
current task plus recent conversation
repository language and framework
repository and relevant-file size
expected edit surface
task type: debug, implement, review, test, architecture
number of prior failed attempts
tool trajectory so far
remaining context budget
planning versus execution
risk of the affected component
availability and quality of tests
required modalities and tools
```

The feature extractor should be shared across all routing strategies and its output should be stored with each routing decision.

### 5. Hybrid confidence values are not comparable

The hybrid strategy appears to compare confidence values emitted by different routing strategies.

A manually assigned rule confidence such as `0.85` and an uncalibrated classifier probability do not represent the same thing. Choosing whichever strategy returns the larger value is therefore unreliable.

Possible improvements:

- Calibrate every strategy against held-out outcome data.
- Treat deterministic rules as constraints or overrides rather than peer confidence scores.
- Let the learned scorer operate only after eligibility and policy filtering.
- Track calibration error, not just classification accuracy.

### 6. Escalation and adaptive pre-routing should be distinguished

The hook path appears to select a stronger model based on recent failure rates for a model tier.

That is adaptive pre-routing, but it is not necessarily escalation of the current failed task.

True escalation means retrying or continuing the same task with a stronger model while preserving relevant context and failure evidence.

Use separate terms:

- **Adaptive pre-routing:** Select a stronger model before execution because similar tasks or a model tier have recently performed poorly.
- **Escalation:** Retry or continue the current task using a stronger model after a measurable failure or low-confidence result.

### 7. Decision and outcome correlation should be explicit

Outcomes should be joined to decisions using stable identifiers such as:

```text
session_id
turn_id
decision_id
attempt_id
parent_attempt_id
```

Associating an outcome with the most recent decision can produce incorrect labels when turns overlap, hooks are retried, or multiple agent sessions run concurrently.

## Recommended implementation plan

### Phase 1: Make the current system trustworthy

1. Fix the classifier training path.
2. Unify the YAML, hook, CLI, and strategy routing implementations.
3. Store the complete extracted feature vector with every decision.
4. Correlate decisions and outcomes using explicit session, turn, and attempt identifiers.
5. Separate execution health from task quality.
6. Add shadow routing so alternative strategies can record decisions without affecting execution.
7. Add tests for feature extraction, rule evaluation, model eligibility, fallback behavior, and outcome association.

### Phase 2: Learn model capability rather than router behavior

Represent each observation as:

```text
task_features
conversation_features
model
quality_score
cost
latency
completion_status
failure_reason
```

Train a scorer that estimates outcomes for each candidate model.

A simple first implementation can use one model with the candidate model encoded as an input feature, or separate binary predictors per model.

The selection objective becomes:

```text
choose the cheapest eligible model
where predicted success probability >= quality SLA
```

This is preferable to directly assigning a task to Haiku, Sonnet, or Opus because model names and relative capabilities will change over time.

### Phase 3: Add controlled exploration

A router cannot learn that a cheaper model is sufficient unless it occasionally observes that cheaper model handling the task.

For low-risk tasks:

- Route a small percentage to a cheaper candidate.
- Evaluate the result.
- Escalate when failure is detected.
- Record both attempts.

For medium- and high-risk tasks:

- Use shadow routing.
- Replay historical tasks offline.
- Compare outputs using deterministic checks and task-specific evals.
- Avoid uncontrolled live exploration.

Use contextual-bandit techniques only after the outcome signal is reliable.

### Phase 4: Add context-aware routing

The router should not evaluate only the latest prompt. It should consume compact conversation and execution state:

```text
active goal
current task
decisions and constraints
recent failures
relevant files
tool trajectory
context-token usage
compression ratio
information-loss risk
```

Conversation compression should remain a separate context-management component. The router may consume its output and metadata, but compression should not be embedded inside the routing strategy.

## Suggested architecture

```text
Claude Code hook / CLI / proxy
            ↓
      Context Manager
            ↓
     Feature Extractor
            ↓
    Eligibility and Policy
            ↓
 Per-Model Outcome Predictors
            ↓
 Cost / Quality / Latency Optimizer
            ↓
       Selected Model
            ↓
     Execution and Evals
            ↓
 Outcome Store and Training Data
```

## Recommended embedded models

Do not add an LLM as the main router yet.

A practical progression is:

1. **Rules plus a boosted-tree model**
   - Easy to inspect and debug.
   - Works well with structured features.
   - Requires relatively little data.

2. **Small embedding model**
   - Embed the request and compact conversation state.
   - Use nearest historical tasks and embedding features as inputs to the scorer.
   - Keep model selection deterministic after scoring.

3. **Small classifier or cross-encoder**
   - Add only when sufficient labeled task outcomes exist.
   - Predict task characteristics or task-model compatibility.
   - Avoid directly predicting provider-specific model names.

4. **LLM router as low-confidence fallback**
   - Use only for ambiguous requests.
   - Require structured output.
   - Log the rationale as telemetry, not as ground truth.

## Metrics to track

Router accuracy by itself is not a useful north-star metric.

Track:

```text
quality SLA pass rate
cost per accepted task
latency per accepted task
escalation rate
avoidable escalation rate
retry rate
user-correction rate
regression or test-failure rate
model-selection calibration
quality-adjusted savings
```

A particularly useful metric is:

```text
quality-adjusted savings =
baseline model cost
- actual routing cost
- escalation and retry cost
```

This prevents apparent savings from hiding downstream correction costs.

## Final verdict

The repository has a good structural foundation and is already useful for experimentation. The abstractions, hook integration, telemetry, and local-first approach are valuable.

The most important next step is not embedding a smarter model. It is making the data and learning objective correct.

Prioritize:

1. reliable decision-to-outcome correlation,
2. task-quality signals,
3. one unified routing path,
4. per-model success prediction,
5. controlled exploration and shadow evaluation.

Once those are in place, a relatively simple boosted-tree model will likely outperform the current keyword classifier and provide a much more defensible basis for adaptive routing.
