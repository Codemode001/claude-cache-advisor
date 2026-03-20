#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import Anthropic from "@anthropic-ai/sdk";
import chalk from "chalk";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Session state
const session = {
  totalInputTokens: 0,
  totalCacheWriteTokens: 0,
  totalCacheReadTokens: 0,
  totalOutputTokens: 0,
  requests: [],
  startTime: Date.now(),
  lastRequestTime: null,
  currentModel: "claude-sonnet-4-20250514",
};

// Pricing per million tokens (Sonnet 4 defaults)
const PRICING = {
  "claude-sonnet-4-20250514":   { input: 3.00, output: 15.00, cacheWrite: 3.75, cacheRead: 0.30 },
  "claude-opus-4-20250514":     { input: 15.00, output: 75.00, cacheWrite: 18.75, cacheRead: 1.50 },
  "claude-haiku-4-5-20251001":  { input: 0.80, output: 4.00,  cacheWrite: 1.00,  cacheRead: 0.08 },
};

function getPrice(model) {
  return PRICING[model] || PRICING["claude-sonnet-4-20250514"];
}

function calcCost(tokens, pricePerMillion) {
  return (tokens / 1_000_000) * pricePerMillion;
}

function computeSavings() {
  const price = getPrice(session.currentModel);
  const actualCost =
    calcCost(session.totalInputTokens, price.input) +
    calcCost(session.totalCacheWriteTokens, price.cacheWrite) +
    calcCost(session.totalCacheReadTokens, price.cacheRead) +
    calcCost(session.totalOutputTokens, price.output);

  const noCacheCost =
    calcCost(
      session.totalInputTokens + session.totalCacheReadTokens + session.totalCacheWriteTokens,
      price.input
    ) + calcCost(session.totalOutputTokens, price.output);

  return { actualCost, noCacheCost, saved: noCacheCost - actualCost };
}

function minutesSince(ts) {
  return ts ? ((Date.now() - ts) / 60000).toFixed(1) : null;
}

// ─── Tool handlers ──────────────────────────────────────────────────────────

async function handleCachedChat({ system_prompt, user_message, model, cache_ttl }) {
  const useModel = model || session.currentModel;
  session.currentModel = useModel;
  const ttl = cache_ttl || "5m";

  const response = await client.messages.create({
    model: useModel,
    max_tokens: 1024,
    system: [
      {
        type: "text",
        text: system_prompt,
        cache_control: { type: "ephemeral", ...(ttl === "1h" ? { ttl: "1h" } : {}) },
      },
    ],
    messages: [{ role: "user", content: user_message }],
    ...(ttl === "1h" ? { betas: ["extended-cache-ttl-2025-04-11"] } : {}),
  });

  const usage = response.usage || {};
  const inputT = usage.input_tokens || 0;
  const writeT = usage.cache_creation_input_tokens || 0;
  const readT  = usage.cache_read_input_tokens || 0;
  const outT   = usage.output_tokens || 0;

  session.totalInputTokens      += inputT;
  session.totalCacheWriteTokens += writeT;
  session.totalCacheReadTokens  += readT;
  session.totalOutputTokens     += outT;
  session.lastRequestTime = Date.now();

  const price = getPrice(useModel);
  const reqCost =
    calcCost(inputT, price.input) +
    calcCost(writeT, price.cacheWrite) +
    calcCost(readT, price.cacheRead) +
    calcCost(outT, price.output);

  const hit = readT > 0;
  const req = { inputT, writeT, readT, outT, cost: reqCost, hit, ts: Date.now() };
  session.requests.push(req);

  const replyText = response.content.map(b => b.text || "").join("");

  return {
    reply: replyText,
    cache_status: hit ? "HIT ✅" : writeT > 0 ? "WRITE (first call, cached for next time)" : "MISS",
    tokens: { input: inputT, cache_write: writeT, cache_read: readT, output: outT },
    cost_this_request: `$${reqCost.toFixed(6)}`,
    tip: hit
      ? `Cache hit! You saved ~$${calcCost(readT, price.input - price.cacheRead).toFixed(6)} vs uncached.`
      : writeT > 0
      ? `Cache written. Keep your system prompt identical next call for a cache hit.`
      : `No cache activity. System prompt may be under the 1,024 token minimum.`,
  };
}

function handleCacheStats() {
  const { actualCost, noCacheCost, saved } = computeSavings();
  const hitCount  = session.requests.filter(r => r.hit).length;
  const missCount = session.requests.length - hitCount;
  const hitRate   = session.requests.length ? ((hitCount / session.requests.length) * 100).toFixed(1) : "0.0";
  const idleMin   = minutesSince(session.lastRequestTime);

  return {
    session_duration_min: minutesSince(session.startTime),
    total_requests: session.requests.length,
    cache_hits: hitCount,
    cache_misses: missCount,
    hit_rate: `${hitRate}%`,
    tokens: {
      fresh_input: session.totalInputTokens,
      cache_writes: session.totalCacheWriteTokens,
      cache_reads: session.totalCacheReadTokens,
      output: session.totalOutputTokens,
    },
    cost: {
      actual: `$${actualCost.toFixed(6)}`,
      without_cache: `$${noCacheCost.toFixed(6)}`,
      saved: `$${saved.toFixed(6)}`,
      savings_pct: noCacheCost > 0 ? `${((saved / noCacheCost) * 100).toFixed(1)}%` : "0%",
    },
    cache_health: {
      minutes_since_last_request: idleMin,
      warning: idleMin && parseFloat(idleMin) > 4.5
        ? "⚠️  Cache may have expired (>5 min idle). Next request will re-warm it."
        : "✅ Cache is likely still warm.",
    },
  };
}

function handleCacheBustWarning({ action }) {
  const warnings = {
    model_switch: {
      risk: "HIGH 🔴",
      detail: "Switching models mid-session invalidates the entire cache. All tokens re-process at full price.",
      advice: "Stick to one model per session. Use /model at session start, not mid-conversation.",
    },
    add_mcp_tool: {
      risk: "HIGH 🔴",
      detail: "Adding an MCP server changes the tools block, which sits before system in the cache hierarchy.",
      advice: "Connect all MCP tools before your first message in a session.",
    },
    dynamic_system_prompt: {
      risk: "HIGH 🔴",
      detail: "Any change to the system prompt (timestamps, user IDs, per-request context) breaks the cache prefix.",
      advice: "Keep system prompts 100% static. Move dynamic context into user messages instead.",
    },
    idle_5min: {
      risk: "MEDIUM 🟡",
      detail: "Default cache TTL is 5 minutes. After 5 min of inactivity the cache evaporates silently.",
      advice: "Either keep sessions active, or use the 1-hour TTL (pass cache_ttl='1h' to cached_chat).",
    },
    tool_definition_change: {
      risk: "HIGH 🔴",
      detail: "Changing any tool definition (name, description, parameters) invalidates the tools cache block.",
      advice: "Finalize all tool definitions before starting a cached session.",
    },
    image_in_prompt: {
      risk: "MEDIUM 🟡",
      detail: "Adding or removing images anywhere in the prompt invalidates the cache.",
      advice: "Keep images consistent across requests, or place them after your cache breakpoint.",
    },
  };

  const info = warnings[action];
  if (!info) {
    return {
      known_actions: Object.keys(warnings),
      message: "Unknown action. Pass one of the known_actions to get a specific warning.",
    };
  }
  return { action, ...info };
}

function handleCompactAdvice() {
  const totalContextTokens =
    session.totalInputTokens + session.totalCacheWriteTokens + session.totalCacheReadTokens;

  let advice, urgency;
  if (totalContextTokens > 80_000) {
    urgency = "HIGH 🔴";
    advice  = "Run /compact now. You're burning significant tokens on context ingestion each turn.";
  } else if (totalContextTokens > 40_000) {
    urgency = "MEDIUM 🟡";
    advice  = "Consider /compact soon. Context is growing and starting to dominate costs.";
  } else {
    urgency = "LOW 🟢";
    advice  = "No urgent need. Context is still manageable.";
  }

  return {
    total_context_tokens_this_session: totalContextTokens,
    urgency,
    advice,
    how_to_compact: "In Claude Code: type /compact to summarize conversation history and reset token count.",
    rule_of_thumb: "Run /compact when a single turn feels slow or when context exceeds ~40k tokens.",
  };
}

function handleResetSession() {
  const before = computeSavings();
  session.totalInputTokens = 0;
  session.totalCacheWriteTokens = 0;
  session.totalCacheReadTokens = 0;
  session.totalOutputTokens = 0;
  session.requests = [];
  session.startTime = Date.now();
  session.lastRequestTime = null;
  return {
    message: "Session stats reset.",
    previous_session_savings: `$${before.saved.toFixed(6)}`,
  };
}

// ─── MCP server setup ────────────────────────────────────────────────────────

const server = new Server(
  { name: "claude-cache-advisor", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "cached_chat",
      description:
        "Send a message to Claude with automatic cache_control on the system prompt. Returns the reply plus live cache hit/miss status and cost breakdown.",
      inputSchema: {
        type: "object",
        properties: {
          system_prompt: { type: "string", description: "Static system prompt to cache" },
          user_message:  { type: "string", description: "The user message for this turn" },
          model:         { type: "string", description: "Model ID (default: claude-sonnet-4-20250514)" },
          cache_ttl:     { type: "string", enum: ["5m", "1h"], description: "Cache TTL (default: 5m)" },
        },
        required: ["system_prompt", "user_message"],
      },
    },
    {
      name: "cache_stats",
      description:
        "Show cumulative cache performance for this session: hit rate, tokens saved, cost with vs without caching, and cache health.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "cache_bust_warning",
      description:
        "Explain what happens (and how to avoid it) when a specific action invalidates the prompt cache.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["model_switch", "add_mcp_tool", "dynamic_system_prompt", "idle_5min", "tool_definition_change", "image_in_prompt"],
            description: "The action you are about to take",
          },
        },
        required: ["action"],
      },
    },
    {
      name: "compact_advice",
      description:
        "Based on current session token usage, advise whether it is time to run /compact to reduce context size and costs.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "reset_session",
      description: "Reset all session stats (start fresh tracking).",
      inputSchema: { type: "object", properties: {} },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  let result;

  try {
    switch (name) {
      case "cached_chat":       result = await handleCachedChat(args); break;
      case "cache_stats":       result = handleCacheStats(); break;
      case "cache_bust_warning":result = handleCacheBustWarning(args); break;
      case "compact_advice":    result = handleCompactAdvice(); break;
      case "reset_session":     result = handleResetSession(); break;
      default:
        return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    }
  } catch (err) {
    return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
  }

  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
});

const transport = new StdioServerTransport();
await server.connect(transport);
