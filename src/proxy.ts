import http from "http";
import https from "https";
import httpProxy from "http-proxy";
import { route, type RequestFeatures, getConfig } from "./router.js";
import { logDecision, logOutcome, hashPrompt } from "./logger.js";
import { invokeBedrockModel } from "./backends/bedrock.js";

const ANTHROPIC_API = "https://api.anthropic.com";
const PORT = 8080;

interface AnthropicRequest {
  model: string;
  messages: Array<{ role: string; content: string }>;
  max_tokens?: number;
  tools?: unknown[];
  system?: string;
}

export function startProxy(port = PORT) {
  const proxy = httpProxy.createProxyServer({});

  const server = http.createServer(async (req, res) => {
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
        const payload: AnthropicRequest = JSON.parse(body);
        const isStreaming = (payload as { stream?: boolean }).stream === true;

        const features = extractFeatures(payload);
        const decision = route(features);

        const prompt = payload.messages.map(m => m.content).join("\n");
        const logged = logDecision({
          promptHash: hashPrompt(prompt),
          promptTokens: features.promptTokens,
          modelSelected: decision.model,
          ruleMatched: decision.rule,
          escalatedFrom: null,
          confidence: decision.confidence,
        });

        console.log(`[Router] ${decision.model} (${decision.rule}) on ${backend} for ${features.promptTokens} tokens${isStreaming ? " [streaming]" : ""}`);

        const startTime = Date.now();

        if (backend === "bedrock") {
          await handleBedrockRequest(
            payload,
            decision.modelId,
            logged.id,
            decision.model,
            isStreaming,
            res,
            startTime,
            cfg.region || "us-east-1"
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

async function handleBedrockRequest(
  payload: AnthropicRequest,
  modelId: string,
  decisionId: string,
  modelName: string,
  isStreaming: boolean,
  res: http.ServerResponse,
  startTime: number,
  region: string
) {
  try {
    const result = await invokeBedrockModel(
      {
        model: modelId,
        messages: payload.messages as Array<{ role: "user" | "assistant"; content: string }>,
        max_tokens: payload.max_tokens,
        stream: isStreaming,
        tools: payload.tools,
        system: payload.system,
      },
      region,
      isStreaming
    );

    const latency = Date.now() - startTime;
    const cfg = getConfig();
    const modelCfg = cfg.models[modelName];

    if (isStreaming && result instanceof ReadableStream) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });

      let outputTokens = 0;
      let buffer = "";
      const reader = result.getReader();
      const decoder = new TextDecoder();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value);
          res.write(chunk);

          buffer += chunk;
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (data === "[DONE]") continue;
            try {
              const event = JSON.parse(data);
              if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
                outputTokens++;
              } else if (event.type === "message_delta" && event.usage?.output_tokens) {
                outputTokens = event.usage.output_tokens;
              }
            } catch { /* partial chunk */ }
          }
        }
      } finally {
        reader.releaseLock();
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
      console.log(`[Router] ✓ ${outputTokens} tokens, ${latency}ms`);
    } else if (result && typeof result === "object" && "content" in result) {
      const bedrockResponse = result as { content: Array<{ text?: string }>; usage: { output_tokens: number } };
      const tokensUsed = bedrockResponse.usage?.output_tokens || 0;
      const responseText = bedrockResponse.content.map(c => c.text || "").join("");

      const anthropicResponse = {
        content: [{ type: "text", text: responseText }],
        usage: { input_tokens: 0, output_tokens: tokensUsed },
      };

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(anthropicResponse));

      logOutcome({
        decisionId,
        tokensUsed,
        latencyMs: latency,
        status: "success",
        retries: 0,
        costUsd: modelCfg ? (tokensUsed / 1000) * modelCfg.cost_per_1k_output : 0,
      });
      console.log(`[Router] ✓ ${tokensUsed} tokens, ${latency}ms`);
    }
  } catch (err) {
    console.error("[Router] Bedrock error:", err);
    res.writeHead(500);
    res.end(JSON.stringify({ error: "Bedrock error" }));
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

function extractFeatures(payload: AnthropicRequest): RequestFeatures {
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
