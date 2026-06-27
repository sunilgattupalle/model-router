import type { ExecutionHealth, OutcomeSignals, TaskQuality } from "./types.js";

export interface TranscriptAnalysis {
  toolCalls: number;
  toolFailures: number;
  responseLength: number;
  estimatedOutputTokens: number;
}

export function scoreOutcome(
  stopReason: string,
  error: string | undefined,
  transcript: TranscriptAnalysis,
): OutcomeSignals {
  const signals: Record<string, boolean | number | string> = {
    stop_reason: stopReason,
    tool_calls: transcript.toolCalls,
    tool_failures: transcript.toolFailures,
    has_error: !!error,
    max_tokens_hit: stopReason === "max_tokens",
  };

  let executionHealth: ExecutionHealth = "healthy";
  if (error) {
    executionHealth = "failed";
  } else if (stopReason === "max_tokens") {
    executionHealth = "degraded";
  } else if (transcript.toolFailures > 0 && transcript.toolFailures >= transcript.toolCalls * 0.5) {
    executionHealth = "failed";
  } else if (transcript.toolFailures > 0) {
    executionHealth = "degraded";
  }

  // Task quality starts unknown — requires user correction, test results, or evals
  let taskQuality: TaskQuality = "unknown";
  if (executionHealth === "failed") {
    taskQuality = "rejected";
  }

  return { executionHealth, taskQuality, signals };
}

/** Map outcome signals to legacy status field for backward compatibility */
export function toLegacyStatus(signals: OutcomeSignals): "success" | "error" | "escalated" {
  if (signals.executionHealth === "failed") return "error";
  if (signals.executionHealth === "degraded") return "error";
  return "success";
}
