# Claude Code Signals

Claude Code sends structured requests that are far richer than generic chat prompts. Exploiting these signals is the biggest quality advantage we have over generic routers like RouteLLM.

## Request Structure

A typical Claude Code request to the proxy looks like:

```json
{
  "model": "claude-sonnet-4-6",
  "system": "You are Claude Code...\n<env>\n  cwd: /path/to/repo\n  files: [...]\n</env>",
  "messages": [
    {"role": "user", "content": [
      {"type": "tool_result", "tool_use_id": "...", "content": "..."},
      {"type": "text", "text": "the actual user prompt"}
    ]}
  ],
  "tools": [
    {"name": "str_replace_editor", ...},
    {"name": "bash", ...},
    {"name": "read", ...}
  ],
  "stream": true,
  "max_tokens": 8096
}
```

## High-Signal Features

### Tool Set (strongest signal)

The tools array tells us exactly what kind of session this is.

| Tools present | Implication | Suggested tier |
|---|---|---|
| No tools | Pure Q&A, explanation | Haiku |
| `read` only | Reading/explaining code | Haiku–Sonnet |
| `str_replace_editor` | Code editing | Sonnet |
| `bash` + `str_replace_editor` | Build/test/edit cycle | Sonnet–Opus |
| `bash` + editor + many files | Multi-file refactor | Opus |
| `web_search` or `web_fetch` | Research task | Sonnet |

### Tool Count Per Turn

Prior tool calls in the conversation (tool_result messages) indicate how deep into a task we are:
- 0 tool results → fresh start, low complexity likely
- 1–3 tool results → active coding session, moderate complexity
- 4+ tool results → deep multi-step task, high complexity

### Turn Depth (conversation length)

Number of prior assistant turns in the messages array:
- 0 turns → first message, routing on prompt alone
- 1–3 turns → short session
- 4+ turns → long session, likely complex task in progress — bias toward current model or escalate

### System Prompt Signals

Claude Code's system prompt contains structured env info we can parse:
- `cwd` — working directory (monorepo vs single package)
- File list length — number of files in context
- Active file types — `.test.ts` files suggest testing task; `.sql` suggests migration

### Max Tokens

Claude Code sets `max_tokens` based on expected response size:
- 1024 or less → simple response expected → Haiku candidate
- 4096 → moderate → Sonnet
- 8096 (max) → long response expected → Sonnet minimum

### Message Content Types

Claude Code messages can contain mixed content:
- `type: text` only → simple question
- `type: tool_result` → mid-task continuation
- `type: tool_result` with long content (file contents, bash output) → complex context

### Bash Output Signals

When `tool_result` content is bash output, specific patterns indicate task type:
- Compiler errors / stack traces → debugging → Sonnet minimum
- Test failures → test debugging → Sonnet
- `git diff` output → code review → Sonnet–Opus
- Long file contents → code reading → Haiku–Sonnet

## Feature Extraction (what to implement)

```typescript
interface ClaudeCodeFeatures {
  // Tool signals
  toolNames: string[];           // e.g. ["str_replace_editor", "bash"]
  hasEditTool: boolean;          // str_replace_editor or write
  hasBashTool: boolean;
  hasSearchTool: boolean;
  toolCount: number;

  // Conversation state
  turnDepth: number;             // prior assistant turns
  priorToolCallCount: number;    // tool_result messages in history
  isFirstTurn: boolean;

  // Context size
  estimatedContextTokens: number;
  maxTokensRequested: number;

  // Content signals
  hasToolResults: boolean;
  hasErrorOutput: boolean;       // stack traces, compiler errors in tool results
  hasTestOutput: boolean;        // test runner output
  hasDiffOutput: boolean;        // git diff in tool results
  fileCount: number;             // files mentioned/opened

  // Prompt signals (from extractFeatures)
  wordCount: number;
  hasQuestion: boolean;
  hasActionVerb: boolean;
  hasComplexSignal: boolean;
  estimatedTokens: number;
}
```

## Routing Heuristics Using These Signals

```
isFirstTurn AND noTools AND hasQuestion AND short → Haiku
isFirstTurn AND noTools AND hasAction → Sonnet
hasBashTool AND hasEditTool AND priorToolCallCount > 3 → Opus
hasErrorOutput AND hasBashTool → Sonnet (debugging)
turnDepth > 5 → bias toward current tier or escalate (task is complex)
maxTokensRequested == 8096 → Sonnet minimum
hasComplexSignal → Opus
```

## Priority vs Generic Features

Generic NLP features (keyword matching on prompt text) miss the tool/context signals entirely. For Claude Code sessions:

1. Tool set is the strongest single predictor
2. Turn depth / prior tool call count is the second strongest
3. Prompt text keywords are third
4. Token count is weakest (Claude Code prompts are often short even for complex tasks)

This means our current rule-based strategy, which only looks at prompt text, is missing the best signal we have.

## Implementation Notes

- System prompt is separate from `messages` — parse it separately
- Tool results can be very long (entire file contents) — don't include in token estimate for prompt complexity, only the user text portion
- `messages[-1].content` is an array for multi-modal content — need to flatten text parts before feature extraction
- Turn depth: count messages where `role == "assistant"` in the messages array
