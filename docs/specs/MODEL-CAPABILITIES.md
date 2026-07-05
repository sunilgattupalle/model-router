# Model Capability Matrix

Used by the routing engine to make capability-aware decisions. Don't route to a model that can't handle the request.

## Current Models (Bedrock, us-west-2)

| Tier | Model ID (Bedrock) | Context | Tools | Vision | Cost In | Cost Out |
|------|-------------------|---------|-------|--------|---------|---------|
| haiku | global.anthropic.claude-haiku-4-5-20251001-v1:0 | 200k | ✓ | ✓ | $0.80/M | $4.00/M |
| sonnet | global.anthropic.claude-sonnet-4-6 | 200k | ✓ | ✓ | $3.00/M | $15.00/M |
| opus | global.anthropic.claude-opus-4-6-v1 | 200k | ✓ | ✓ | $15.00/M | $75.00/M |
| sonnet5 | global.anthropic.claude-sonnet-5 | 200k | ✓ | ✓ | $3.00/M | $15.00/M |

*Prices approximate. Check AWS Bedrock pricing page for current rates.*

## Capability Signals → Routing Constraints

### Long Context
If estimated input tokens > 100k → skip Haiku if latency matters (Haiku is slower on very long contexts).

### Vision
If messages contain `type: image` content → all current tiers support vision, no constraint.

### Tool Use
All tiers support tool use. However:
- Complex tool schemas (many tools, nested parameters) → Haiku may make more tool-call errors → bias toward Sonnet
- Tool count > 10 in request → Sonnet minimum

### Extended Thinking
- Claude 3.7 Sonnet and newer support extended thinking (`thinking` budget parameter)
- Not relevant for routing decisions currently but worth tracking

## Availability on Bedrock (us-west-2)

Models available via `global.anthropic.*` inference profiles (confirmed working):
- ✓ `global.anthropic.claude-haiku-4-5-20251001-v1:0`
- ✓ `global.anthropic.claude-sonnet-4-6`
- ✓ `global.anthropic.claude-opus-4-6-v1`
- ✗ `global.anthropic.claude-sonnet-5` — requires AWS Marketplace subscription (not available on current IAM role)

IAM policy: `AwsSSOInlinePolicy` on `AWSReservedSSO_ClaudeCodeBedrock_23941dfbae59ed37`
- ALLOWS: `global.anthropic.*`
- DENIES: `us.anthropic.*`

See `docs/BEDROCK_SETUP.md` for full details.

## Adding New Models

When new models become available, add to `config.yaml` under `models:` with all three backend IDs (anthropic, bedrock, vertex). The routing engine will pick up new tiers automatically — no code changes needed.

Checklist when adding a new tier:
1. Confirm model ID on Bedrock (`aws bedrock list-inference-profiles --region us-west-2`)
2. Confirm IAM role has access (`aws bedrock invoke-model` dry run or check policy)
3. Add to `config.yaml` with correct costs
4. Add to `ESCALATION_ORDER` in `proxy.ts` if it should participate in escalation chain
5. Add benchmark prompts for the new tier in `docs/specs/EVALUATION.md`
