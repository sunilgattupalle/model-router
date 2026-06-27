#!/usr/bin/env node
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { randomUUID } from "crypto";
import { logDecision, hashPrompt } from "./logger.js";
import { routeRequest, loadPipelineConfig } from "./pipeline/routing-pipeline.js";

const SETTINGS_PATH = join(process.env.HOME || "~", ".claude", "settings.json");

interface HookInput {
  session_id: string;
  prompt: string;
  hook_event_name: string;
}

function setModel(modelId: string): void {
  const settings = JSON.parse(readFileSync(SETTINGS_PATH, "utf-8"));
  if (settings.model === modelId) return;
  settings.model = modelId;
  writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2) + "\n");
}

async function main() {
  let input = "";
  process.stdin.setEncoding("utf-8");
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", async () => {
    try {
      const hookData: HookInput = JSON.parse(input);
      const turnId = randomUUID();
      const config = loadPipelineConfig();

      const decision = await routeRequest(
        {
          sessionId: hookData.session_id,
          turnId,
          prompt: hookData.prompt,
        },
        {
          config,
          applyAdaptivePreRoute: true,
          runShadowRouting: (config.routing?.shadow_strategies?.length ?? 0) > 0,
        },
      );

      setModel(decision.modelId);

      try {
        logDecision({
          promptHash: hashPrompt(hookData.prompt),
          promptTokens: decision.features.estimatedTokens,
          modelSelected: decision.model,
          ruleMatched: decision.rule ?? decision.reasoning,
          escalatedFrom: decision.adaptivePreRoute?.preRoutedFrom ?? null,
          confidence: decision.confidence,
          sessionId: hookData.session_id,
          turnId,
          features: decision.features,
          strategy: decision.strategy,
          shadowDecisions: decision.shadowDecisions,
        });
      } catch {
        // Don't block on logging errors
      }

      const output = JSON.stringify({
        continue: true,
        suppressOutput: false,
        additionalContext: `[Model Router] ${decision.strategy}: ${decision.model} — ${decision.reasoning}`,
      });
      process.stdout.write(output);
    } catch {
      process.stdout.write(JSON.stringify({ continue: true }));
    }
  });
}

main();
