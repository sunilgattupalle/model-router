#!/bin/bash
# Source this to route Claude Code through the local model router proxy.
# Usage: source ~/harness/model-router/scripts/proxy-on.sh

PROXY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Ensure proxy is running
if ! curl -sf http://localhost:8080/health > /dev/null 2>&1; then
  echo "⚠  Proxy not running — starting it..."
  node "$PROXY_DIR/dist/proxy.js" &> /tmp/model-router-proxy.log &
  sleep 1
  if ! curl -sf http://localhost:8080/health > /dev/null 2>&1; then
    echo "✗ Failed to start proxy. Check /tmp/model-router-proxy.log"
    return 1
  fi
fi

export ANTHROPIC_BASE_URL=http://localhost:8080
export CLAUDE_CODE_USE_BEDROCK=0

echo "✓ Model router proxy active"
echo "  All Claude Code API calls → http://localhost:8080 → Bedrock"
echo "  View dashboard: http://localhost:3000"
echo "  To turn off: source ~/harness/model-router/scripts/proxy-off.sh"
