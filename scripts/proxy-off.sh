#!/bin/bash
# Source this to restore direct Claude Code → Anthropic API mode.
# Usage: source ~/harness/model-router/scripts/proxy-off.sh

unset ANTHROPIC_BASE_URL
export CLAUDE_CODE_USE_BEDROCK=0

echo "✓ Proxy disabled — Claude Code back to direct Anthropic API"
