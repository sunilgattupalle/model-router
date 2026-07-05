import AnthropicBedrock from "@anthropic-ai/bedrock-sdk";

let client: AnthropicBedrock | null = null;

export function getBedrockClient(region: string): AnthropicBedrock {
  if (!client) {
    client = new AnthropicBedrock({ awsRegion: region });
  }
  return client;
}

export async function invokeBedrockModel(
  request: {
    model: string;
    messages: Array<{ role: "user" | "assistant"; content: string }>;
    max_tokens?: number;
    stream?: boolean;
    tools?: unknown[];
    system?: string;
  },
  region: string,
  isStreaming: boolean
) {
  const client = getBedrockClient(region);

  if (isStreaming) {
    return client.messages.stream({
      model: request.model as never,
      messages: request.messages as never,
      max_tokens: request.max_tokens || 1024,
      system: request.system,
      ...(request.tools && { tools: request.tools as never }),
    });
  } else {
    return client.messages.create({
      model: request.model as never,
      messages: request.messages as never,
      max_tokens: request.max_tokens || 1024,
      system: request.system,
      ...(request.tools && { tools: request.tools as never }),
    });
  }
}
