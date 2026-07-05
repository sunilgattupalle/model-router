# Deployment Spec

## Modes

### Local Proxy (personal use)

Single user, runs on your machine, no auth needed.

**Setup:**
```bash
# 1. Configure
cp config.yaml.example config.yaml
# edit: backend, region, aws_profile

# 2. Build
npm install && npm run build

# 3. Run
ANTHROPIC_BASE_URL=http://localhost:8080 node dist/proxy.js

# 4. Point Claude Code at it
export ANTHROPIC_BASE_URL=http://localhost:8080
```

**AWS Bedrock specific:**
```bash
# Ensure your AWS profile is set in config.yaml
# aws_profile: your-profile-name
# region: us-west-2

# Verify credentials
aws sts get-caller-identity --profile your-profile-name
```

**Auto-start (macOS launchd):**
```xml
<!-- ~/Library/LaunchAgents/com.model-router.plist -->
<plist version="1.0">
<dict>
  <key>Label</key><string>com.model-router</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/path/to/model-router/dist/proxy.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>AWS_PROFILE</key><string>your-profile</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/model-router.log</string>
  <key>StandardErrorPath</key><string>/tmp/model-router-error.log</string>
</dict>
</plist>
```

```bash
launchctl load ~/Library/LaunchAgents/com.model-router.plist
```

### Central Proxy (team use)

Shared server, multiple users, requires identity.

**Requirements:**
- A persistent host (VM, container, bare metal)
- TLS via nginx/caddy (don't expose HTTP to the network)
- User identity mechanism (API key per user, or SSO)
- Shared database (SQLite fine for small teams; Postgres for large teams)

**Nginx config:**
```nginx
server {
  listen 443 ssl;
  server_name model-router.internal.example.com;

  ssl_certificate     /etc/ssl/certs/router.crt;
  ssl_certificate_key /etc/ssl/private/router.key;

  location / {
    proxy_pass http://localhost:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    # Pass user identity (from SSO layer upstream)
    proxy_set_header X-User-Id $http_x_user_id;
  }
}
```

**User setup (each engineer):**
```bash
# Point Claude Code at central proxy
export ANTHROPIC_BASE_URL=https://model-router.internal.example.com
export ANTHROPIC_API_KEY=your-personal-proxy-key  # maps to user identity
```

**Identity options (team mode):**

1. **API key per user** (simplest): each user gets a key, proxy maps it to identity in config
2. **JWT/OIDC**: proxy validates token from SSO, extracts user identity from claims
3. **mTLS**: each client has a certificate, identity from cert CN

Open question: For AWS Bedrock in team mode — does the central proxy use one shared AWS role, or does it assume per-user roles? Shared role is simpler; per-user roles give proper AWS audit trails.

**Docker:**
```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY dist/ ./dist/
COPY config.yaml ./
EXPOSE 8080
CMD ["node", "dist/proxy.js"]
```

### Hosted / SaaS (product mode)

Multi-tenant, each org has isolated config and data.

Ideas (not spec yet):
- Each org gets an API key that encodes tenant ID
- Per-tenant config: backends, tiers, policies, budgets
- Central Postgres with row-level security per tenant
- Audit log export (compliance requirement for enterprises)
- Billing integration: measure and bill per token or per request

## Configuration Management

### Local
`config.yaml` in the repo root, gitignored if it contains credentials.

### Team
Config in a private git repo or a config service. Router fetches on startup and polls for changes.

### Hot reload
Config changes should apply without restart:
- Poll `config.yaml` every 30s for changes
- Reload routing rules and model registry in-memory
- Log when config reloads

## Health & Ops

```
GET /health        → {"status": "ok", "uptime": 3600, "backend": "bedrock"}
GET /metrics       → Prometheus format (future)
GET /ready         → 200 if backend credentials valid, 503 if not
```

Ops checklist for team deployment:
- [ ] TLS cert installed and auto-renewing
- [ ] Health check wired to load balancer
- [ ] Log rotation configured
- [ ] Alerting on error rate > 5%
- [ ] Alerting on latency p99 > 5s
- [ ] Backup for SQLite (or Postgres replication)
