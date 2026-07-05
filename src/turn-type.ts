export type TurnType =
  | "main_loop"        // normal user prompt — run full routing
  | "tool_result"      // turn whose last user content is tool_result — stick to session pin
  | "compaction"       // context compaction — force haiku
  | "probe";           // short health-check style — bypass routing

export interface RichRequest {
  model: string;
  messages: Array<{
    role: string;
    content: string | Array<{ type: string; [key: string]: unknown }>;
  }>;
  max_tokens?: number;
  tools?: Array<{ name: string; [key: string]: unknown }>;
  system?: string | Array<{ type: string; text?: string }>;
}

export function classifyTurnType(req: RichRequest): TurnType {
  const lastUserMsg = [...req.messages].reverse().find(m => m.role === "user");
  if (!lastUserMsg) return "main_loop";

  const content = lastUserMsg.content;

  // Compaction: system prompt or user message contains compaction marker
  const systemText = typeof req.system === "string"
    ? req.system
    : Array.isArray(req.system)
      ? req.system.map(b => (b as any).text ?? "").join("\n")
      : "";
  if (systemText.includes("<compaction>") || systemText.includes("compact the conversation")) {
    return "compaction";
  }

  // Array content — check types
  if (Array.isArray(content)) {
    const types = content.map((b: any) => b.type);

    // If ALL non-text blocks are tool_result, this is a tool result turn
    const nonTextBlocks = types.filter(t => t !== "text");
    if (nonTextBlocks.length > 0 && nonTextBlocks.every(t => t === "tool_result")) {
      return "tool_result";
    }

    // Probe: single very short text block, no tools (only true one-liners like "yes", "ok", "continue")
    const textBlocks = content.filter((b: any) => b.type === "text");
    const totalText = textBlocks.map((b: any) => b.text ?? "").join(" ").trim();
    if (!req.tools?.length && totalText.length < 5) return "probe";

    return "main_loop";
  }

  // String content
  if (typeof content === "string") {
    if (!req.tools?.length && content.trim().length < 5) return "probe";
  }

  return "main_loop";
}

export function extractPromptText(req: RichRequest): string {
  const parts: string[] = [];

  for (const msg of req.messages) {
    if (msg.role !== "user") continue;
    const content = msg.content;
    if (typeof content === "string") {
      parts.push(content);
    } else if (Array.isArray(content)) {
      for (const block of content) {
        const b = block as any;
        if (b.type === "text") parts.push(b.text ?? "");
        // Skip tool_result content — it's noise for feature extraction
      }
    }
  }

  return parts.join("\n").trim();
}
