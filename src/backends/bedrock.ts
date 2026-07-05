import { BedrockRuntimeClient, InvokeModelCommand, InvokeModelWithResponseStreamCommand } from "@aws-sdk/client-bedrock-runtime";
import { type Config } from "../router.js";

export interface BedrockMessage {
  role: "user" | "assistant";
  content: string;
}

export interface BedrockRequest {
  model: string;
  messages: BedrockMessage[];
  max_tokens?: number;
  stream?: boolean;
  tools?: unknown[];
  system?: string;
}

export interface BedrockResponse {
  content: Array<{ type: string; text?: string }>;
  usage: { input_tokens: number; output_tokens: number };
}

let client: BedrockRuntimeClient | null = null;

export function getBedrockClient(region: string): BedrockRuntimeClient {
  if (!client) {
    client = new BedrockRuntimeClient({ region });
  }
  return client;
}

export async function invokeBedrockModel(
  request: BedrockRequest,
  region: string,
  isStreaming: boolean
): Promise<BedrockResponse | ReadableStream<Uint8Array>> {
  const client = getBedrockClient(region);

  const body = JSON.stringify({
    messages: request.messages,
    max_tokens: request.max_tokens || 1024,
    system: request.system,
    tools: request.tools,
  });

  if (isStreaming) {
    const command = new InvokeModelWithResponseStreamCommand({
      modelId: request.model,
      contentType: "application/json",
      accept: "application/json",
      body,
    });

    const response = await client.send(command);
    return response.body as ReadableStream<Uint8Array>;
  } else {
    const command = new InvokeModelCommand({
      modelId: request.model,
      contentType: "application/json",
      accept: "application/json",
      body,
    });

    const response = await client.send(command);
    const responseBody = Buffer.from(response.body).toString("utf-8");
    return JSON.parse(responseBody) as BedrockResponse;
  }
}
