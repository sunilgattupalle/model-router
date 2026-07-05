import http from "http";
import https from "https";
import httpProxy from "http-proxy";
import { type RequestFeatures, getConfig } from "./router.js";
import { logDecision, logOutcome, logFeedback, hashPrompt } from "./logger.js";
import { getStats, formatPrometheus } from "./stats.js";
import { invokeBedrockModel } from "./backends/bedrock.js";
import {
  extractFeatures,
  RuleBasedStrategy,
  MLClassifierStrategy,
  LLMRoutingStrategy,
  HybridStrategy,
  type RoutingStrategy,
  type RoutingDecision as StrategyDecision,
} from "./strategies/index.js";
import { classifyTurnType, extractPromptText, type RichRequest } from "./turn-type.js";
import { getPin, setPin } from "./session-store.js";
import { applyPolicy } from "./policy.js";
import { resolveUser } from "./auth.js";
import { logShadowDecision } from "./shadow.js";
import { pushDecisionEvent } from "./dashboard.js";

const ANTHROPIC_API = "https://api.anthropic.com";
const PORT = 8080;

let strategyInstance: RoutingStrategy | null = null;

function getStrategy(cfg: ReturnType<typeof getConfig>): RoutingStrategy {
  const strategyName = cfg.routing?.strategy || "rule-based";

  const threshold = cfg.routing?.threshold ?? 0.5;
  if (!strategyInstance || (strategyInstance as any).name !== strategyName ||
      (strategyName === "hybrid" && (strategyInstance as any).threshold !== threshold)) {
    switch (strategyName) {
      case "ml-classifier":
        strategyInstance = new MLClassifierStrategy();
        break;
      case "llm-routing":
        strategyInstance = new LLMRoutingStrategy(cfg.routing?.llm_api_key, cfg.routing?.llm_endpoint);
        break;
      case "hybrid":
        strategyInstance = new HybridStrategy(cfg.routing?.threshold ?? 0.5);
        break;
      default:
        strategyInstance = new RuleBasedStrategy();
    }
  }

  return strategyInstance;
}

async function routeWithStrategy(
  req: RichRequest,
  cfg: ReturnType<typeof getConfig>
): Promise<{ tier: string; reasoning: string; confidence: number; strategyWinner?: string | null; strategyConfidenceMl?: number | null; strategyConfidenceRule?: number | null }> {
  const features = extractFeatures(req);
  const strategy = getStrategy(cfg);
  const decision: StrategyDecision = await strategy.route(features);
  return {
    tier: decision.model,
    reasoning: decision.reasoning,
    confidence: decision.confidence,
    strategyWinner: decision.strategyWinner ?? null,
    strategyConfidenceMl: decision.strategyConfidenceMl ?? null,
    strategyConfidenceRule: decision.strategyConfidenceRule ?? null,
  };
}

const TIER_RANK: Record<string, number> = { haiku: 0, sonnet: 1, opus: 2 };

// Stay on the pinned tier unless the new decision is a clear upgrade (higher tier + high confidence)
function shouldStay(pinnedTier: string, newTier: string, confidence: number): boolean {
  const pinnedRank = TIER_RANK[pinnedTier] ?? 1;
  const newRank = TIER_RANK[newTier] ?? 1;
  if (newRank > pinnedRank && confidence >= 0.8) return false; // clear upgrade — switch
  if (newRank < pinnedRank) return true;  // downgrade — stay (already on better model)
  return true; // same tier — stay
}

function resolveModelId(tier: string, cfg: ReturnType<typeof getConfig>): string {
  const backend = cfg.backend || "anthropic";
  const model = cfg.models[tier];
  if (!model) {
    const fallback = cfg.routing?.fallback || "sonnet";
    const fallbackModel = cfg.models[fallback];
    if (!fallbackModel) throw new Error(`Unknown model tier: ${tier} and fallback ${fallback}`);
    return (fallbackModel[backend as keyof typeof fallbackModel] as string) || fallbackModel.id || "";
  }
  return (model[backend as keyof typeof model] as string) || model.id || "";
}

interface AnthropicRequest {
  model: string;
  messages: Array<{ role: string; content: string | Array<{ type: string; [key: string]: unknown }> }>;
  max_tokens?: number;
  tools?: Array<{ name: string; [key: string]: unknown }>;
  system?: string | Array<{ type: string; text?: string }>;
  stream?: boolean;
}

export function startProxy(port = PORT) {
  const proxy = httpProxy.createProxyServer({});

  const startedAt = Date.now();

  const server = http.createServer(async (req, res) => {
    if (req.url === "/health") {
      const cfg = getConfig();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        status: "ok",
        uptime: Math.floor((Date.now() - startedAt) / 1000),
        backend: cfg.backend || "anthropic",
        strategy: cfg.routing?.strategy || "rule-based",
        region: cfg.region,
      }));
      return;
    }

    if (req.url === "/metrics") {
      try {
        const stats = getStats();
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
        res.end(formatPrometheus(stats));
      } catch (err) {
        res.writeHead(500);
        res.end(`# error: ${(err as Error).message}\n`);
      }
      return;
    }

    if (req.method !== "POST" || !req.url?.includes("/messages")) {
      proxy.web(req, res, { target: ANTHROPIC_API });
      return;
    }

    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const cfg = getConfig();
        const backend = cfg.backend || "anthropic";
        const payload = JSON.parse(body) as RichRequest & { stream?: boolean };
        const isStreaming = payload.stream === true;

        // Session identity from header or fallback to a hash of the first user message
        const sessionId = (req.headers["x-session-id"] as string) ||
          hashPrompt((payload.messages[0]?.content as string) || "");
        // Resolve user: API key auth takes precedence over x-user-id trust header
        const authHeader = req.headers["authorization"] as string | undefined;
        const userId = resolveUser(authHeader) ?? (req.headers["x-user-id"] as string | undefined);
        const projectId = req.headers["x-project-id"] as string | undefined;

        // Classify turn type — determines routing path
        const turnType = classifyTurnType(payload);
        const promptText = extractPromptText(payload);

        let decision: { model: string; modelId: string; rule: string; confidence: number; strategyWinner?: string | null; strategyConfidenceMl?: number | null; strategyConfidenceRule?: number | null };

        if (turnType === "compaction") {
          // Always Haiku for context compaction
          decision = { model: "haiku", modelId: resolveModelId("haiku", cfg), rule: "compaction", confidence: 1.0 };

        } else if (turnType === "probe") {
          // Bypass routing for probes — use Haiku
          console.log(`[Probe] "${promptText.slice(0, 60)}${promptText.length > 60 ? '...' : ''}"`);
          decision = { model: "haiku", modelId: resolveModelId("haiku", cfg), rule: "probe", confidence: 1.0 };

        } else if (turnType === "tool_result") {
          // Stick to session pin for tool result turns
          const pin = getPin(sessionId);
          if (pin) {
            decision = { model: pin.tier, modelId: pin.modelId, rule: "session-pin (tool_result)", confidence: 0.9 };
          } else {
            // No pin yet — route normally
            const strategyDecision = await routeWithStrategy(payload, cfg);
            decision = { model: strategyDecision.tier, modelId: resolveModelId(strategyDecision.tier, cfg), rule: strategyDecision.reasoning, confidence: strategyDecision.confidence };
          }

        } else {
          // main_loop — full routing
          const pin = getPin(sessionId);
          const strategyDecision = await routeWithStrategy(payload, cfg);

          // Session pin: if we have a pin and the new decision isn't a clear upgrade, stay
          if (pin && shouldStay(pin.tier, strategyDecision.tier, strategyDecision.confidence)) {
            decision = { model: pin.tier, modelId: pin.modelId, rule: `session-pin (stay over ${strategyDecision.tier})`, confidence: 0.85 };
          } else {
            decision = {
              model: strategyDecision.tier,
              modelId: resolveModelId(strategyDecision.tier, cfg),
              rule: strategyDecision.reasoning,
              confidence: strategyDecision.confidence,
              strategyWinner: strategyDecision.strategyWinner,
              strategyConfidenceMl: strategyDecision.strategyConfidenceMl,
              strategyConfidenceRule: strategyDecision.strategyConfidenceRule,
            };
          }
        }

        // Apply policy: enforce max_tier, min_tier, force_model, budget caps
        if (cfg.policy) {
          const policyResult = applyPolicy(decision.model, cfg.policy, { userId, projectId });
          if (policyResult.clamped) {
            console.log(`[Policy] ${decision.model} → ${policyResult.tier}: ${policyResult.reason}`);
            decision = {
              ...decision,
              model: policyResult.tier,
              modelId: resolveModelId(policyResult.tier, cfg),
              rule: policyResult.reason,
            };
          }
        }

        const legacyFeatures = extractLegacyFeatures(payload as any);
        const logged = logDecision({
          promptHash: hashPrompt(promptText),
          promptTokens: legacyFeatures.promptTokens,
          modelSelected: decision.model,
          ruleMatched: decision.rule,
          escalatedFrom: null,
          confidence: decision.confidence,
          strategyWinner: decision.strategyWinner,
          strategyConfidenceMl: decision.strategyConfidenceMl,
          strategyConfidenceRule: decision.strategyConfidenceRule,
          userId,
          projectId,
        });

        const msgPreview = promptText.slice(0, 80).replace(/\n/g, " ");
        console.log(`[Router] ${turnType} → ${decision.model} (${decision.rule}) | "${msgPreview}${promptText.length > 80 ? '...' : ''}" | ${legacyFeatures.promptTokens} tokens${isStreaming ? " [streaming]" : ""}`);

        // Push live event to dashboard SSE subscribers
        pushDecisionEvent({
          model: decision.model,
          rule: decision.rule,
          tokens: legacyFeatures.promptTokens,
          confidence: decision.confidence,
          turnType,
        });

        // A/B shadow routing: run shadow strategy in parallel, log disagreements
        if (turnType === "main_loop" && cfg.routing?.shadow_strategy) {
          const shadowRate = cfg.routing.shadow_rate ?? 0.1;
          if (Math.random() < shadowRate) {
            const shadowStrategyName = cfg.routing.shadow_strategy;
            const shadowCfg = { ...cfg, routing: { ...cfg.routing, strategy: shadowStrategyName } };
            routeWithStrategy(payload, shadowCfg).then(shadowDecision => {
              logShadowDecision({
                decisionId: logged.id,
                primaryStrategy: cfg.routing?.strategy || "rule-based",
                primaryModel: decision.model,
                shadowStrategy: shadowStrategyName,
                shadowModel: shadowDecision.tier,
              });
              if (shadowDecision.tier !== decision.model) {
                console.log(`[Shadow] ${shadowStrategyName} would have chosen ${shadowDecision.tier} vs ${decision.model}`);
              }
            }).catch(() => { /* shadow failures are silent */ });
          }
        }

        const startTime = Date.now();

        if (backend === "bedrock") {
          await handleBedrockWithEscalation(
            payload as any,
            decision.model,
            logged.id,
            isStreaming,
            res,
            startTime,
            cfg,
            sessionId
          );
        } else {
          await handleAnthropicRequest(
            payload,
            decision.modelId,
            logged.id,
            decision.model,
            isStreaming,
            res,
            startTime
          );
        }
      } catch (err) {
        console.error("[Router] Request processing error:", err);
        res.writeHead(500);
        res.end(JSON.stringify({ error: "Invalid request" }));
      }
    });
  });

  server.listen(port, () => {
    console.log(`\n🚀 Model Router Proxy running on http://localhost:${port}`);
    console.log(`   Point your Claude Code API calls to http://localhost:${port}\n`);
  });

  return server;
}

const ESCALATION_ORDER = ["haiku", "sonnet", "opus"];

async function handleBedrockWithEscalation(
  payload: AnthropicRequest,
  initialTier: string,
  initialDecisionId: string,
  isStreaming: boolean,
  res: http.ServerResponse,
  startTime: number,
  cfg: ReturnType<typeof getConfig>,
  sessionId?: string
) {
  const maxDepth = cfg.escalation?.max_depth ?? 2;
  const region = cfg.region || "us-east-1";
  const awsProfile = (cfg as any).aws_profile;
  let tier = initialTier;
  let decisionId = initialDecisionId;

  for (let attempt = 0; attempt <= maxDepth; attempt++) {
    const modelId = resolveModelId(tier, cfg);
    try {
      await invokeBedrock(payload, modelId, tier, decisionId, isStreaming, res, startTime, region, awsProfile, cfg);
      // Pin the session to the successful tier
      if (sessionId) setPin(sessionId, tier, modelId);
      return;
    } catch (err) {
      const nextTier = ESCALATION_ORDER[ESCALATION_ORDER.indexOf(tier) + 1];
      if (!nextTier || attempt === maxDepth) {
        console.error(`[Router] Bedrock error (no escalation left):`, err);
        res.writeHead(500);
        res.end(JSON.stringify({ error: "Bedrock error" }));
        return;
      }

      console.warn(`[Router] ✗ ${tier} failed, escalating to ${nextTier}`);
      logOutcome({
        decisionId,
        tokensUsed: 0,
        latencyMs: Date.now() - startTime,
        status: "escalated",
        retries: attempt,
        costUsd: 0,
      });
      // Escalation = negative signal: this tier was insufficient for this prompt type
      logFeedback({
        decisionId,
        signal: "escalation",
        value: -1,
        correctTier: nextTier,
        metadata: { escalatedFrom: tier, escalatedTo: nextTier, attempt },
      });

      const prompt = payload.messages.map(m => m.content).join("\n");
      const escalated = logDecision({
        promptHash: hashPrompt(prompt),
        promptTokens: Math.ceil(prompt.length / 4),
        modelSelected: nextTier,
        ruleMatched: `escalated from ${tier}`,
        escalatedFrom: tier,
        confidence: 0.6,
      });

      tier = nextTier;
      decisionId = escalated.id;
    }
  }
}

async function invokeBedrock(
  payload: AnthropicRequest,
  modelId: string,
  modelName: string,
  decisionId: string,
  isStreaming: boolean,
  res: http.ServerResponse,
  startTime: number,
  region: string,
  awsProfile: string | undefined,
  cfg: ReturnType<typeof getConfig>
) {
  const result = await invokeBedrockModel(
    {
      model: modelId,
      messages: payload.messages as Array<{ role: "user" | "assistant"; content: string }>,
      max_tokens: payload.max_tokens,
      stream: isStreaming,
      tools: payload.tools,
      system: typeof payload.system === "string" ? payload.system : undefined,
    },
    region,
    isStreaming,
    awsProfile
  );

  const latency = Date.now() - startTime;
  const modelCfg = cfg.models[modelName];

  if (isStreaming) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    let outputTokens = 0;
    for await (const event of result as any) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === "message_delta" && event.usage?.output_tokens) {
        outputTokens = event.usage.output_tokens;
      }
    }

    res.end();
    logOutcome({
      decisionId,
      tokensUsed: outputTokens,
      latencyMs: latency,
      status: "success",
      retries: 0,
      costUsd: modelCfg ? (outputTokens / 1000) * modelCfg.cost_per_1k_output : 0,
    });
    console.log(`[Router] ✓ ${modelName} ${outputTokens} tokens, ${latency}ms`);
  } else {
    const bedrockResponse = result as any;
    const tokensUsed = bedrockResponse.usage?.output_tokens || 0;

    if (!tokensUsed && !bedrockResponse.content?.length) {
      throw new Error("empty response");
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(bedrockResponse));

    logOutcome({
      decisionId,
      tokensUsed,
      latencyMs: latency,
      status: "success",
      retries: 0,
      costUsd: modelCfg ? (tokensUsed / 1000) * modelCfg.cost_per_1k_output : 0,
    });
    console.log(`[Router] ✓ ${modelName} ${tokensUsed} tokens, ${latency}ms`);
  }
}

async function handleAnthropicRequest(
  payload: AnthropicRequest,
  modelId: string,
  decisionId: string,
  modelName: string,
  isStreaming: boolean,
  res: http.ServerResponse,
  startTime: number
) {
  payload.model = modelId;
  const modifiedBody = JSON.stringify(payload);

  const proxyReq = https.request(
    {
      hostname: "api.anthropic.com",
      path: "/v1/messages",
      method: "POST",
      headers: {
        ...res.req?.headers,
        host: "api.anthropic.com",
        "content-length": Buffer.byteLength(modifiedBody),
      },
    },
    (proxyRes) => {
      const cfg = getConfig();
      const modelCfg = cfg.models[modelName];

      if (isStreaming) {
        res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);

        let outputTokens = 0;
        let buffer = "";

        proxyRes.on("data", (chunk: Buffer) => {
          res.write(chunk);
          buffer += chunk.toString();
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (data === "[DONE]") continue;
            try {
              const event = JSON.parse(data);
              if (event.type === "message_delta" && event.usage?.output_tokens) {
                outputTokens = event.usage.output_tokens;
              }
            } catch { /* partial chunk */ }
          }
        });

        proxyRes.on("end", () => {
          res.end();
          const latency = Date.now() - startTime;
          logOutcome({
            decisionId,
            tokensUsed: outputTokens,
            latencyMs: latency,
            status: proxyRes.statusCode === 200 ? "success" : "error",
            retries: 0,
            costUsd: modelCfg ? (outputTokens / 1000) * modelCfg.cost_per_1k_output : 0,
          });
          console.log(`[Router] ✓ ${outputTokens} tokens, ${latency}ms`);
        });
      } else {
        let responseBody = "";
        proxyRes.on("data", chunk => responseBody += chunk);
        proxyRes.on("end", () => {
          const latency = Date.now() - startTime;
          try {
            const response = JSON.parse(responseBody);
            const tokensUsed = response.usage?.output_tokens || 0;
            logOutcome({
              decisionId,
              tokensUsed,
              latencyMs: latency,
              status: proxyRes.statusCode === 200 ? "success" : "error",
              retries: 0,
              costUsd: modelCfg ? (tokensUsed / 1000) * modelCfg.cost_per_1k_output : 0,
            });
            console.log(`[Router] ✓ ${tokensUsed} tokens, ${latency}ms`);
          } catch (e) {
            console.error("[Router] Failed to parse response:", e);
          }
          res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
          res.end(responseBody);
        });
      }
    }
  );

  proxyReq.on("error", (err) => {
    console.error("[Router] Proxy error:", err);
    res.writeHead(500);
    res.end(JSON.stringify({ error: "Proxy error" }));
  });

  proxyReq.write(modifiedBody);
  proxyReq.end();
}

function extractLegacyFeatures(payload: AnthropicRequest): RequestFeatures {
  const messages = payload.messages || [];
  const promptText = messages.map(m => m.content).join("\n");
  const promptTokens = Math.ceil(promptText.length / 4);

  const tools = payload.tools || [];
  const toolCount = tools.length;

  const fileMatches = promptText.match(/\b[\w\-./]+\.(ts|js|py|go|java|tsx|jsx)\b/g);
  const fileCount = fileMatches ? new Set(fileMatches).size : 0;

  return {
    promptTokens,
    toolCount,
    fileCount,
    hasToolUse: toolCount > 0,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = parseInt(process.argv[2] || String(PORT));
  startProxy(port);
}
