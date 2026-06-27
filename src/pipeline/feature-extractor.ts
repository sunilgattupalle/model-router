import type { RoutingContext, FeatureVector } from "./types.js";

const FEATURE_NAMES = [
  "word_count_norm",
  "has_question",
  "has_action_verb",
  "has_complex_signal",
  "estimated_tokens_norm",
  "tool_count_norm",
  "file_count_norm",
  "has_tool_use",
  "prior_failed_attempts_norm",
] as const;

const QUESTION_WORDS = ["what", "how", "why", "where", "when", "which", "is", "are", "can", "does", "do"];
const ACTION_VERBS = ["add", "update", "fix", "create", "implement", "build", "change", "modify", "write"];
const COMPLEX_SIGNALS = ["refactor", "architect", "design", "security", "performance", "migrate", "complex"];

export function extractFeatures(context: RoutingContext): FeatureVector {
  const prompt = context.prompt;
  const lower = prompt.toLowerCase();
  const wordCount = prompt.split(/\s+/).filter(Boolean).length;

  const hasQuestion = QUESTION_WORDS.some((q) => new RegExp(`\\b${q}\\b`).test(lower));
  const hasActionVerb = ACTION_VERBS.some((v) => lower.includes(v));
  const hasComplexSignal = COMPLEX_SIGNALS.some((s) => lower.includes(s));
  const estimatedTokens = Math.ceil(prompt.length / 4);

  const toolCount = context.toolCount ?? 0;
  const fileCount = context.fileCount ?? countFileReferences(prompt);
  const hasToolUse = context.hasToolUse ?? toolCount > 0;
  const priorFailedAttempts = context.priorFailedAttempts ?? 0;

  const values = [
    wordCount / 100,
    hasQuestion ? 1 : 0,
    hasActionVerb ? 1 : 0,
    hasComplexSignal ? 1 : 0,
    estimatedTokens / 1000,
    toolCount / 10,
    fileCount / 10,
    hasToolUse ? 1 : 0,
    priorFailedAttempts / 5,
  ];

  return {
    prompt,
    wordCount,
    hasQuestion,
    hasActionVerb,
    hasComplexSignal,
    estimatedTokens,
    toolCount,
    fileCount,
    hasToolUse,
    priorFailedAttempts,
    values,
    names: [...FEATURE_NAMES],
  };
}

function countFileReferences(prompt: string): number {
  const matches = prompt.match(/\b[\w\-./]+\.(ts|js|py|go|java|tsx|jsx|rs|rb)\b/g);
  return matches ? new Set(matches).size : 0;
}

/** @deprecated Use extractFeatures with RoutingContext */
export function extractFeaturesFromPrompt(prompt: string): FeatureVector {
  return extractFeatures({ prompt });
}
