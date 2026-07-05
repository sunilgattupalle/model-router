const API_BASE = window.location.origin;
const MAX_LIVE_ROWS = 100;

let liveEnabled = true;
let eventSource = null;

// Format helpers
function formatCost(cost) {
  return `$${(cost || 0).toFixed(4)}`;
}

function formatLatency(ms) {
  return ms ? `${ms}ms` : "-";
}

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString("en-US", {
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  });
}

function formatPercent(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function modelBadge(model) {
  const cls = { haiku: "badge-haiku", sonnet: "badge-sonnet", opus: "badge-opus" }[model] || "badge-model";
  return `<span class="badge-model ${cls}">${model}</span>`;
}

// Fetch data from API
async function fetchStats() {
  const r = await fetch(`${API_BASE}/api/stats`);
  if (!r.ok) throw new Error(`Stats ${r.status}`);
  return r.json();
}

async function fetchDecisions(limit = 50) {
  const r = await fetch(`${API_BASE}/api/decisions?limit=${limit}`);
  if (!r.ok) throw new Error(`Decisions ${r.status}`);
  return r.json();
}

async function fetchRules() {
  const r = await fetch(`${API_BASE}/api/rules`);
  if (!r.ok) throw new Error(`Rules ${r.status}`);
  return r.json();
}

// Render stats cards
function renderStats(stats) {
  document.getElementById("total-requests").textContent = stats.totalRequests.toLocaleString();
  document.getElementById("total-cost").textContent = formatCost(stats.totalCost);
  document.getElementById("savings").textContent =
    `${formatCost(stats.estimatedSavings)} (${(stats.savingsPct || 0).toFixed(1)}%)`;
  document.getElementById("routing-accuracy").textContent =
    formatPercent(stats.routingAccuracy ?? 1);
  document.getElementById("escalation-rate").textContent = formatPercent(stats.escalationRate);
  document.getElementById("avg-latency").textContent = formatLatency(Math.round(stats.avgLatency || 0));
}

function renderModelBreakdown(stats) {
  const container = document.getElementById("model-breakdown");
  container.innerHTML = "";

  const entries = Object.entries(stats.byModel || {});
  if (!entries.length) {
    container.innerHTML = '<div class="loading">No model data yet</div>';
    return;
  }

  for (const [model, data] of entries) {
    const pct = (data.pct || 0).toFixed(1);
    const barWidth = Math.round(data.pct || 0);
    container.innerHTML += `
      <div class="model-item">
        <div class="model-header">
          ${modelBadge(model)}
          <span>${data.count} req &nbsp; ${pct}%</span>
        </div>
        <div class="bar-track"><div class="bar-fill bar-${model}" style="width:${barWidth}%"></div></div>
        <div class="model-stats">
          <span>Cost: ${formatCost(data.totalCost)}</span>
          <span>Avg: ${formatLatency(Math.round(data.avgLatency))}</span>
        </div>
      </div>`;
  }
}

// Build a decision table row (works for both history and live events)
function buildRow(d, isLive = false) {
  const tr = document.createElement("tr");
  if (isLive) tr.classList.add("row-live");

  const statusBadge = d.status
    ? `<span class="badge badge-${d.status === "success" ? "success" : "error"}">${d.status}</span>`
    : '<span class="badge badge-pending">—</span>';

  const modelDisplay = d.escalated_from
    ? `${modelBadge(d.model)} <span class="escalated">↑${d.escalated_from}</span>`
    : modelBadge(d.model);

  const conf = d.confidence != null ? (d.confidence * 100).toFixed(0) + "%" : "—";
  const turnType = d.turnType || d.turn_type || "—";

  tr.innerHTML = `
    <td>${formatTime(d.timestamp)}</td>
    <td>${modelDisplay}</td>
    <td><span class="turn-type">${turnType}</span></td>
    <td class="rule-cell" title="${d.rule || ""}">${(d.rule || "-").slice(0, 30)}</td>
    <td>${d.tokens != null ? d.tokens.toLocaleString() : "-"}</td>
    <td>${conf}</td>
    <td>${statusBadge}</td>
    <td>${formatLatency(d.latency_ms)}</td>
    <td>${formatCost(d.cost_usd)}</td>
  `;
  return tr;
}

function renderDecisions(decisions) {
  const tbody = document.getElementById("decisions-body");
  tbody.innerHTML = "";

  if (!Array.isArray(decisions) || !decisions.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="loading">No decisions yet</td></tr>';
    return;
  }

  decisions.forEach(d => tbody.appendChild(buildRow(d)));
}

function prependLiveRow(event) {
  if (!liveEnabled) return;
  const tbody = document.getElementById("decisions-body");

  // Remove placeholder if present
  const placeholder = tbody.querySelector(".loading");
  if (placeholder) placeholder.parentElement?.remove();

  const tr = buildRow(event, true);
  tbody.insertBefore(tr, tbody.firstChild);

  // Fade in
  requestAnimationFrame(() => tr.classList.add("row-visible"));

  // Cap table length
  while (tbody.rows.length > MAX_LIVE_ROWS) {
    tbody.deleteRow(tbody.rows.length - 1);
  }

  // Remove highlight after 2s
  setTimeout(() => tr.classList.remove("row-live"), 2000);
}

function renderRules(rules) {
  const container = document.getElementById("rules-container");
  container.innerHTML = "";

  if (!Array.isArray(rules) || !rules.length) {
    container.innerHTML = '<div class="loading">No rules configured</div>';
    return;
  }

  rules.forEach(rule => {
    const conds = rule.conditions ? `<div class="rule-conditions">${JSON.stringify(rule.conditions)}</div>` : "";
    container.innerHTML += `
      <div class="rule-item">
        <div class="rule-header">
          <span class="rule-name">${rule.name}</span>
          <span class="rule-hits">${rule.hits} hits</span>
        </div>
        <div>→ <span class="rule-model">${rule.model}</span></div>
        ${conds}
      </div>`;
  });
}

// SSE live feed
function connectSSE() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource(`${API_BASE}/events`);

  const indicator = document.getElementById("live-indicator");

  eventSource.onopen = () => {
    indicator.textContent = "⬤ live";
    indicator.className = "live-dot connected";
  };

  eventSource.onmessage = (e) => {
    try {
      const event = JSON.parse(e.data);
      prependLiveRow(event);
      document.getElementById("last-updated").textContent = formatTime(Date.now());
    } catch { /* ignore malformed */ }
  };

  eventSource.onerror = () => {
    indicator.textContent = "⬤ reconnecting…";
    indicator.className = "live-dot disconnected";
  };
}

// Periodic history refresh (stats + rules, less frequent)
async function refreshHistory() {
  try {
    const [stats, rules] = await Promise.all([
      fetchStats().catch(() => null),
      fetchRules().catch(() => null),
    ]);
    if (stats) { renderStats(stats); renderModelBreakdown(stats); }
    if (rules) renderRules(rules);
    document.getElementById("last-updated").textContent = formatTime(Date.now());
  } catch (err) {
    console.error("History refresh failed:", err);
  }
}

// Full refresh (history + decisions table reset)
async function fullRefresh() {
  try {
    const [stats, decisions, rules] = await Promise.all([
      fetchStats().catch(() => null),
      fetchDecisions().catch(() => null),
      fetchRules().catch(() => null),
    ]);
    if (stats) { renderStats(stats); renderModelBreakdown(stats); }
    if (decisions) renderDecisions(decisions);
    if (rules) renderRules(rules);
    document.getElementById("last-updated").textContent = formatTime(Date.now());
  } catch (err) {
    console.error("Full refresh failed:", err);
  }
}

// Initialize
document.addEventListener("DOMContentLoaded", () => {
  fullRefresh();
  connectSSE();

  // Refresh stats/rules every 30s (decisions come live via SSE)
  setInterval(refreshHistory, 30000);

  document.getElementById("refresh-btn").addEventListener("click", fullRefresh);

  document.getElementById("live-toggle").addEventListener("change", (e) => {
    liveEnabled = e.target.checked;
  });
});
