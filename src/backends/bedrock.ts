import AnthropicBedrock from "@anthropic-ai/bedrock-sdk";

let client: AnthropicBedrock | null = null;

export function getBedrockClient(region: string, awsProfile?: string): AnthropicBedrock {
  if (!client) {
    const config: any = { awsRegion: region };
    if (awsProfile) {
      config.awsProfile = awsProfile;
    }
    client = new AnthropicBedrock(config);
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
  isStreaming: boolean,
  awsProfile?: string
) {
  const client = getBedrockClient(region, awsProfile);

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
