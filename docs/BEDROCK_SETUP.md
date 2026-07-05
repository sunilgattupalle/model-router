# Bedrock Integration for Model Router Proxy

## Problem Solved

When integrating AWS Bedrock with the model router proxy, the naive approach using AWS SDK's `InvokeModelCommand` fails with:

```
ValidationException: Invocation of model ID anthropic.claude-sonnet-4-6 with 
on-demand throughput isn't supported. Retry your request with the ID or ARN 
of an inference profile that contains this model.
```

## Root Cause

AWS Bedrock has two different API paths:
1. **`InvokeModel` API** — the generic foundation model invocation endpoint that requires inference profiles
2. **Bedrock Messages API** — a Bedrock-native implementation of the Anthropic Messages API format

Claude Code uses the **Bedrock Messages API** via the `@anthropic-ai/bedrock-sdk` package, not `InvokeModel`. This is why Claude Code works but naive proxy implementations fail.

## Solution

Use `@anthropic-ai/bedrock-sdk` instead of AWS SDK's `InvokeModelCommand`:

```typescript
import AnthropicBedrock from "@anthropic-ai/bedrock-sdk";

const client = new AnthropicBedrock({ awsRegion: region });

// Identical to Anthropic API format
const response = await client.messages.create({
  model: modelId,  // e.g. "global.anthropic.claude-sonnet-4-6"
  messages: request.messages,
  max_tokens: request.max_tokens || 1024,
  stream: isStreaming,
});
```

The response format is identical to Anthropic's Messages API, so proxy logic stays the same.

## Inference Profile IDs

Model IDs in Bedrock must be inference profile IDs. List available profiles:

```bash
aws bedrock list-inference-profiles --region us-west-2
```

Example inference profiles:
- `global.anthropic.claude-sonnet-4-6` — global routing profile
- `us.anthropic.claude-sonnet-4-6` — US region-specific profile
- `global.anthropic.claude-opus-4-6-v1` — global Opus profile

**Important:** Check your IAM policy. Some accounts have explicit denies on regional profiles but allow global ones:

```json
{
  "Effect": "Deny",
  "Resource": "arn:aws:bedrock:*:*:inference-profile/us.anthropic.*"
},
{
  "Effect": "Allow",
  "Resource": "arn:aws:bedrock:*:*:inference-profile/global.anthropic.*"
}
```

Use whichever profiles your IAM role allows.

## Configuration

In `config.yaml`:

```yaml
backend: bedrock
region: us-west-2

models:
  sonnet:
    anthropic: claude-sonnet-4-5-20250929
    bedrock: global.anthropic.claude-sonnet-4-6  # inference profile ID
  opus:
    anthropic: claude-opus-4-6
    bedrock: global.anthropic.claude-opus-4-6-v1
```

## Testing

```bash
# Test direct Bedrock invocation
aws bedrock-runtime invoke-model \
  --region us-west-2 \
  --model-id global.anthropic.claude-sonnet-4-6 \
  --content-type application/json \
  --body "$(echo -n '{...}' | base64)" \
  output.json

# Test via proxy
curl -X POST http://localhost:8080/v1/messages \
  -H "Content-Type: application/json" \
  -H "x-api-key: test" \
  -d '{
    "model": "claude-sonnet-4-6",
    "messages": [{"role": "user", "content": "hello"}],
    "max_tokens": 50
  }'
```

## Key Learnings

1. **Don't use `InvokeModel`** — it's the generic Bedrock API and has inference profile restrictions
2. **Use `@anthropic-ai/bedrock-sdk`** — it's what Claude Code uses, speaks Anthropic format
3. **Inference profiles are required** — model IDs alone don't work with on-demand throughput
4. **Check IAM policies** — your account may deny regional profiles but allow global ones
5. **Streaming works via async iteration** — the Bedrock SDK returns an async iterable for streaming
