interface SessionPin {
  tier: string;
  modelId: string;
  turnCount: number;
  lastSeen: number;
}

// In-memory session store — keyed by session ID from x-session-id header
// or derived from a hash of the first few messages.
const store = new Map<string, SessionPin>();

const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

export function getPin(sessionId: string): SessionPin | null {
  const pin = store.get(sessionId);
  if (!pin) return null;
  if (Date.now() - pin.lastSeen > SESSION_TTL_MS) {
    store.delete(sessionId);
    return null;
  }
  return pin;
}

export function setPin(sessionId: string, tier: string, modelId: string): void {
  const existing = store.get(sessionId);
  store.set(sessionId, {
    tier,
    modelId,
    turnCount: (existing?.turnCount ?? 0) + 1,
    lastSeen: Date.now(),
  });
}

export function clearPin(sessionId: string): void {
  store.delete(sessionId);
}

// Sweep expired sessions every 10 minutes
setInterval(() => {
  const now = Date.now();
  for (const [id, pin] of store.entries()) {
    if (now - pin.lastSeen > SESSION_TTL_MS) store.delete(id);
  }
}, 10 * 60 * 1000).unref();
