# RouteLLM — Key Insights

Source: https://github.com/lm-sys/RouteLLM (Berkeley / LM-SYS, 2024)

## Core Idea

Route each prompt to either a strong model or a weak model. The goal is to send ~40% of queries to the weaker model with negligible quality loss. They showed this holds across benchmarks (MMLU, MT-Bench, GSM8K).

## Key Reframe: Binary, Not Multi-Class

RouteLLM treats routing as a binary decision: "does this prompt need the strong model?"

Applied at each tier boundary:
- haiku boundary: does this need sonnet?
- sonnet boundary: does this need opus?

This is simpler and more accurate than multi-class (haiku vs sonnet vs opus) because:
- The model only needs to learn one decision boundary at a time
- You can tune each boundary independently
- Confidence is meaningful — a single probability score, not three competing scores

## Calibration Threshold

A single `threshold` value `t ∈ [0,1]` controls the cost/quality tradeoff:
- `t = 0.5` → balanced (default)
- `t` lower → route more to strong model (quality-biased)
- `t` higher → route more to weak model (cost-biased)

Operators tune `t` based on their tolerance, not by changing routing logic. This is the right abstraction — separate the routing brain from the deployment tradeoff.

```yaml
routing:
  strategy: hybrid
  threshold: 0.5  # tune per deployment
```

## Routing Strategies They Implemented

### SW Router (Similarity-Weighted)
- Embed the prompt
- Find K most similar prompts from a labeled reference set
- Weight-vote: each neighbor votes for strong/weak based on its label, weighted by similarity
- **No training required** — just needs ~50-200 labeled reference examples
- Works out of the box, degrades gracefully as reference set grows

### MF Router (Matrix Factorization)
- Build a preference matrix: rows = prompts, cols = models, value = which model won
- Learn latent factors via matrix factorization
- At inference: embed prompt → dot product with model factors → preference score
- Needs training data (preference pairs) but generalizes well

### CAUSAL LM Router
- Fine-tune a small LM (e.g. BERT) on preference pairs
- Most accurate but most expensive to set up

### Bert Router
- Fine-tune BERT on labeled prompts
- Good accuracy, offline training, fast inference

## Training Signal: Preference Pairs

The right ground truth is NOT task-type labels ("this is a refactor task").
It's **preference pairs**: for a given prompt, did the strong model produce a better response than the weak model?

Sources of preference pairs:
- **Human annotation**: label a sample of prompts
- **LLM-as-judge**: use GPT-4 or Claude Opus to judge strong vs weak responses
- **Escalation events**: if the weak model was escalated, that's a "strong preferred" pair
- **Re-run events**: user reruns with a stronger model → "strong preferred"

RouteLLM uses LMSYS Chatbot Arena preference data as their seed dataset.

## Key Findings from Their Paper

1. **~40% of queries can go to the weak model** with <5% quality degradation on most benchmarks
2. **SW router is surprisingly competitive** despite requiring no training — good baseline
3. **Task type is a weak signal** — prompt complexity (length, vocabulary, question structure) matters more than surface task category
4. **Calibration matters more than classifier accuracy** — a well-calibrated threshold on a mediocre classifier beats a highly accurate but poorly calibrated one
5. **Data quality > data quantity** for preference pairs — 50 good labeled examples beats 500 noisy ones

## What to Borrow

### Now (Phase 1)
- **Calibration threshold in config** — add `threshold: 0.5` to routing config, use it to shift the decision boundary without changing code
- **Binary framing** — at each tier boundary, ask "does this need the next tier?" instead of classifying into 3 buckets
- **Escalation as preference signal** — already logging escalations; start treating them as "strong preferred" training labels

### Soon (Phase 2)
- **SW router** — build a small labeled reference set (~50 examples), embed with a local model or hash-based similarity, vote for tier
- **Preference pair logging** — add a `feedback` table, populate it from escalations and eventually user corrections

### Later (Phase 3+)
- **LLM-as-judge** — periodically run Haiku and Sonnet on the same prompt offline, use Opus to judge which was better, use that to build preference pairs
- **MF router** — once enough preference pairs accumulated, train a matrix factorization model

## What NOT to Borrow

- Their Python training pipeline (we're TypeScript, inference only)
- LMSYS Arena data (domain mismatch — their data is chat, ours is coding)
- BERT fine-tuning (overkill for Phase 1, revisit in Phase 3)
