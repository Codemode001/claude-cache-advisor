# 🧠 Claude Cache Advisor

> Make Anthropic prompt caching **visible, measurable, and actionable** — for API developers and Claude Code users on usage-based billing.

---

## Is this for me?

**Yes** — if you use the Anthropic API directly, or use Claude Code on the **API/usage-based billing plan** (where you pay per token).

**No** — if you're on a flat Claude.ai subscription (Pro, Team, etc.). You pay a fixed monthly fee, so token costs don't apply to you.

---

## The problem

Every time you send a message via the API or Claude Code, Claude re-reads *everything* from scratch — your system prompt, your conversation history, any files you've loaded. You're paying for all those tokens on every single turn.

**Prompt caching** is Anthropic's solution. If your system prompt or context hasn't changed, Claude reads it from cache instead of reprocessing it. Cache reads cost **10% of the normal price** — so instead of $3.00 per million tokens, you pay $0.30.

But here's the catch: **caching is completely invisible by default.** You have no idea:
- Whether your cache is actually hitting or missing
- How much you're saving (or losing)
- When you accidentally broke the cache and why

## What this tool does

It makes caching *visible*. After every message you see exactly what happened:

```
── Token breakdown ──────────────────────
  Fresh input:   0 tokens
  Cache write:   0 tokens
  Cache read:    1,847 tokens    ← paying 10% price for these
  Output:        312 tokens
── Cache status ─────────────────────────
  CACHE HIT ✅
  This request:  $0.000648
  Session saved: $0.004982 (hit rate: 83%)
─────────────────────────────────────────
```

Without this tool, caching is a black box. With it, you can see it working, catch when it breaks, and understand exactly how much you're saving per session.

---

## What it does

| Tool | What it shows you |
|------|-------------------|
| `cached_chat` | Send a message with auto cache_control — see hit/miss + exact cost live |
| `cache_stats` | Session summary: hit rate, tokens saved, $ with vs without cache |
| `cache_bust_warning` | What happens (and how to avoid it) for each cache-busting action |
| `compact_advice` | Should you run `/compact` right now? Based on your actual token count |
| `reset_session` | Start fresh tracking |

---

## Install

```bash
git clone https://github.com/YOUR_USERNAME/claude-cache-advisor.git
cd claude-cache-advisor
npm install
```

Set your API key:
```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

---

## Usage

### As a Claude Code MCP server

Add to your Claude Code config (`~/.claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "cache-advisor": {
      "command": "node",
      "args": ["/absolute/path/to/claude-cache-advisor/src/server.js"],
      "env": {
        "ANTHROPIC_API_KEY": "sk-ant-..."
      }
    }
  }
}
```

Then in Claude Code, you can say things like:
- *"Use cached_chat to ask Claude what the capital of France is, with system prompt 'You are a geography expert'"*
- *"Show me my cache_stats"*
- *"I'm about to switch models — run cache_bust_warning for model_switch"*
- *"Should I run /compact? Check compact_advice"*

### As a CLI (for API developers)

Start an interactive cached chat session:

```bash
node src/cli.js chat --system "You are a senior TypeScript engineer." --model claude-sonnet-4-20250514
```

With 1-hour cache TTL:
```bash
node src/cli.js chat --system "You are a helpful assistant." --ttl 1h
```

See available models and pricing:
```bash
node src/cli.js models
```

---

## How prompt caching works (quick primer)

The Anthropic API returns three token counts per response:

| Field | Meaning | Price vs base |
|-------|---------|---------------|
| `input_tokens` | Fresh tokens, not cached | 1× |
| `cache_creation_input_tokens` | Written to cache (first call) | 1.25× |
| `cache_read_input_tokens` | Read from cache (subsequent calls) | **0.1×** |

Cache reads cost **10% of normal input price** — a 10× reduction on the dominant cost driver (context ingestion).

The cache expires after **5 minutes of inactivity** by default (or 1 hour with extended TTL).

### What busts the cache?
- Switching models mid-session
- Adding/changing MCP tools
- Any change to the system prompt (even a timestamp)
- Adding or removing images
- 5+ minutes of idle time (default TTL)

---

## Supported models

| Model | Input | Cache write | Cache read | Output |
|-------|-------|-------------|------------|--------|
| claude-sonnet-4-20250514 | $3.00/M | $3.75/M | $0.30/M | $15.00/M |
| claude-opus-4-20250514 | $15.00/M | $18.75/M | $1.50/M | $75.00/M |
| claude-haiku-4-5-20251001 | $0.80/M | $1.00/M | $0.08/M | $4.00/M |

---

## Project structure

```
claude-cache-advisor/
├── src/
│   ├── server.js   # MCP server (5 tools)
│   └── cli.js      # Interactive CLI for API developers
├── package.json
└── README.md
```

---

## Contributing

PRs welcome! Ideas for next steps:
- [ ] Persist stats across sessions to a local SQLite file
- [ ] Add a `--watch` mode that polls `/cost` from Claude Code logs
- [ ] Support multi-turn conversation history with rolling cache breakpoints
- [ ] Web dashboard (serve cache stats as a local HTTP endpoint)

---

## License

MIT
