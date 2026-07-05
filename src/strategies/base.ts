import type { RichRequest } from "../turn-type.js";
import { extractPromptText } from "../turn-type.js";

export interface RoutingDecision {
  model: "haiku" | "sonnet" | "opus";
  reasoning: string;
  confidence: number;
  // Populated by HybridStrategy for strategy accuracy logging
  strategyWinner?: "ml" | "rule" | "agree" | "cost-biased";
  strategyConfidenceMl?: number;
  strategyConfidenceRule?: number;
}

export interface PromptFeatures {
  // Text signals
  prompt: string;
  wordCount: number;
  hasQuestion: boolean;
  hasActionVerb: boolean;
  hasComplexSignal: boolean;
  estimatedTokens: number;

  // Claude Code tool signals (strongest predictors)
  toolNames: string[];
  hasEditTool: boolean;      // str_replace_editor, write
  hasBashTool: boolean;      // bash
  hasSearchTool: boolean;    // web_search, web_fetch
  toolCount: number;

  // Conversation state
  turnDepth: number;         // prior assistant turns
  priorToolCallCount: number; // tool_result blocks in history
  isFirstTurn: boolean;

  // Context signals
  maxTokensRequested: number;
  hasErrorOutput: boolean;   // stack traces / compiler errors in tool results
  hasTestOutput: boolean;    // test runner output in tool results
  fileCount: number;         // distinct files mentioned
}

export abstract class RoutingStrategy {
  abstract name: string;
  abstract route(features: PromptFeatures): Promise<RoutingDecision>;
}

export function extractFeatures(promptOrRequest: string | RichRequest): PromptFeatures {
  if (typeof promptOrRequest === "string") {
    return extractFromText(promptOrRequest, [], 0, 0, 1024);
  }
  return extractFromRequest(promptOrRequest);
}

function extractFromRequest(req: RichRequest): PromptFeatures {
  const promptText = extractPromptText(req);

  const toolNames = (req.tools ?? []).map(t => (t as any).name as string);
  const hasEditTool = toolNames.some(n => n === "str_replace_editor" || n === "write");
  const hasBashTool = toolNames.some(n => n === "bash");
  const hasSearchTool = toolNames.some(n => n === "web_search" || n === "web_fetch");

  const turnDepth = req.messages.filter(m => m.role === "assistant").length;
  const isFirstTurn = turnDepth === 0;

  // Count tool_result blocks across all user messages
  let priorToolCallCount = 0;
  let hasErrorOutput = false;
  let hasTestOutput = false;

  for (const msg of req.messages) {
    if (msg.role !== "user" || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      const b = block as any;
      if (b.type !== "tool_result") continue;
      priorToolCallCount++;

      const resultText = typeof b.content === "string"
        ? b.content
        : Array.isArray(b.content)
          ? b.content.map((x: any) => x.text ?? "").join("\n")
          : "";

      if (!hasErrorOutput && /error:|exception:|traceback|stack trace|syntaxerror|typeerror|referenceerror|cannot find|failed to compile/i.test(resultText)) {
        hasErrorOutput = true;
      }
      if (!hasTestOutput && /✓|✗|passed|failed|test suite|jest|vitest|pytest|npm test/i.test(resultText)) {
        hasTestOutput = true;
      }
    }
  }

  const fileMatches = promptText.match(/\b[\w\-./]+\.(ts|js|py|go|java|tsx|jsx|rs|rb|cs|cpp|c)\b/g);
  const fileCount = fileMatches ? new Set(fileMatches).size : 0;

  return {
    ...extractFromText(promptText, toolNames, turnDepth, priorToolCallCount, req.max_tokens ?? 1024),
    toolNames,
    hasEditTool,
    hasBashTool,
    hasSearchTool,
    toolCount: toolNames.length,
    turnDepth,
    isFirstTurn,
    priorToolCallCount,
    maxTokensRequested: req.max_tokens ?? 1024,
    hasErrorOutput,
    hasTestOutput,
    fileCount,
  };
}

function extractFromText(
  prompt: string,
  toolNames: string[],
  turnDepth: number,
  priorToolCallCount: number,
  maxTokens: number,
): PromptFeatures {
  const lower = prompt.toLowerCase();
  const wordCount = prompt.split(/\s+/).filter(Boolean).length;

  const questionWords = ["what", "how", "why", "where", "when", "which", "is", "are", "can", "does", "do"];
  const hasQuestion = questionWords.some(q => new RegExp(`\\b${q}\\b`).test(lower));

  const actionVerbs = ["add", "update", "fix", "create", "implement", "build", "change", "modify", "write", "test"];
  const hasActionVerb = actionVerbs.some(v => lower.includes(v));

  const complexSignals = ["refactor", "architect", "design", "security", "performance", "migrate", "complex", "debug", "analyze", "review"];
  const hasComplexSignal = complexSignals.some(s => lower.includes(s));

  const fileMatches = prompt.match(/\b[\w\-./]+\.(ts|js|py|go|java|tsx|jsx|rs|rb|cs|cpp|c)\b/g);

  return {
    prompt,
    wordCount,
    hasQuestion,
    hasActionVerb,
    hasComplexSignal,
    estimatedTokens: Math.ceil(prompt.length / 4),
    toolNames,
    hasEditTool: toolNames.some(n => n === "str_replace_editor" || n === "write"),
    hasBashTool: toolNames.some(n => n === "bash"),
    hasSearchTool: toolNames.some(n => n === "web_search" || n === "web_fetch"),
    toolCount: toolNames.length,
    turnDepth,
    isFirstTurn: turnDepth === 0,
    priorToolCallCount,
    maxTokensRequested: maxTokens,
    hasErrorOutput: false,
    hasTestOutput: false,
    fileCount: fileMatches ? new Set(fileMatches).size : 0,
  };
}
