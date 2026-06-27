import http from "http";
import httpProxy from "http-proxy";
import { route, type RequestFeatures } from "./router.js";
import { logDecision, logOutcome, hashPrompt } from "./logger.js";
import { getConfig } from "./router.js";
import { extractFeatures } from "./pipeline/feature-extractor.js";

const ANTHROPIC_API = "https://api.anthropic.com";
const PORT = 8080;

interface AnthropicRequest {
  model: string;
  messages: Array<{ role: string; content: string }>;
  max_tokens?: number;
  tools?: unknown[];
}

export function startProxy(port = PORT) {
  const proxy = httpProxy.createProxyServer({});

  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/messages")) {
      proxy.web(req, res, { target: ANTHROPIC_API });
      return;
    }

    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      try {
        const payload: AnthropicRequest = JSON.parse(body);
        const prompt = payload.messages.map((m) => m.content).join("\n");
        const features = extractProxyFeatures(payload, prompt);
        const decision = route(features);
        const featureVector = extractFeatures({
          prompt,
          toolCount: features.toolCount,
          fileCount: features.fileCount,
          hasToolUse: features.hasToolUse,
        });

        const logged = logDecision({
          promptHash: hashPrompt(prompt),
          promptTokens: features.promptTokens,
          modelSelected: decision.model,
          ruleMatched: decision.rule,
          escalatedFrom: null,
          confidence: decision.confidence,
          features: featureVector,
          strategy: "config-rules",
        });

        console.log(`[Router] ${decision.model} (${decision.rule}) for ${features.promptTokens} tokens`);

        payload.model = decision.modelId;
        const startTime = Date.now();

        const proxyReq = http.request(
          {
            hostname: "api.anthropic.com",
            path: req.url,
            method: req.method,
            headers: {
              ...req.headers,
              "content-length": Buffer.byteLength(JSON.stringify(payload)),
            },
          },
          (proxyRes) => {
            let responseBody = "";
            proxyRes.on("data", (chunk) => (responseBody += chunk));
            proxyRes.on("end", () => {
              const latency = Date.now() - startTime;

              try {
                const response = JSON.parse(responseBody);
                const tokensUsed = response.usage?.output_tokens || 0;
                const cfg = getConfig();
                const modelCfg = cfg.models[decision.model];
                const costUsd = (tokensUsed / 1000) * modelCfg.cost_per_1k_output;

                const executionHealth = proxyRes.statusCode === 200 ? "healthy" : "failed";

                logOutcome({
                  decisionId: logged.id,
                  tokensUsed,
                  latencyMs: latency,
                  status: proxyRes.statusCode === 200 ? "success" : "error",
                  retries: 0,
                  costUsd,
                  executionHealth,
                  taskQuality: "unknown",
                });

                console.log(`[Router] ✓ ${tokensUsed} tokens, ${latency}ms, $${costUsd.toFixed(4)}`);
              } catch (e) {
                console.error("[Router] Failed to log outcome:", e);
              }

              res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
              res.end(responseBody);
            });
          },
        );

        proxyReq.on("error", (err) => {
          console.error("[Router] Proxy error:", err);
          res.writeHead(500);
          res.end(JSON.stringify({ error: "Proxy error" }));
        });

        proxyReq.write(JSON.stringify(payload));
        proxyReq.end();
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

function extractProxyFeatures(payload: AnthropicRequest, promptText: string): RequestFeatures {
  const promptTokens = Math.ceil(promptText.length / 4);
  const tools = payload.tools || [];
  const toolCount = tools.length;
  const fileMatches = promptText.match(/\b[\w\-./]+\.(ts|js|py|go|java|tsx|jsx)\b/g);
  const fileCount = fileMatches ? new Set(fileMatches).size : 0;

  return {
    prompt: promptText,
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
