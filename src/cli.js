#!/usr/bin/env node
import { Command } from "commander";
import Anthropic from "@anthropic-ai/sdk";
import chalk from "chalk";
import readline from "readline";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const PRICING = {
  "claude-sonnet-4-20250514":   { input: 3.00, output: 15.00, cacheWrite: 3.75, cacheRead: 0.30 },
  "claude-opus-4-20250514":     { input: 15.00, output: 75.00, cacheWrite: 18.75, cacheRead: 1.50 },
  "claude-haiku-4-5-20251001":  { input: 0.80, output: 4.00,  cacheWrite: 1.00,  cacheRead: 0.08 },
};

function getPrice(model) {
  return PRICING[model] || PRICING["claude-sonnet-4-20250514"];
}
function calcCost(tokens, ppm) { return (tokens / 1_000_000) * ppm; }

function printBanner() {
  console.log(chalk.bold.cyan("\n╔══════════════════════════════════════╗"));
  console.log(chalk.bold.cyan("║   🧠  Claude Cache Advisor  CLI      ║"));
  console.log(chalk.bold.cyan("╚══════════════════════════════════════╝\n"));
}

function printStats(stats) {
  const { hit, inputT, writeT, readT, outT, reqCost, totalSaved, hitRate } = stats;

  const statusLabel = hit
    ? chalk.green("CACHE HIT ✅")
    : writeT > 0
    ? chalk.yellow("CACHE WRITE (warming...)")
    : chalk.red("CACHE MISS ❌");

  console.log(chalk.bold("\n── Token breakdown ──────────────────────"));
  console.log(`  Fresh input:   ${chalk.white(inputT.toLocaleString())} tokens`);
  console.log(`  Cache write:   ${chalk.yellow(writeT.toLocaleString())} tokens`);
  console.log(`  Cache read:    ${chalk.green(readT.toLocaleString())} tokens`);
  console.log(`  Output:        ${chalk.white(outT.toLocaleString())} tokens`);
  console.log(chalk.bold("── Cache status ─────────────────────────"));
  console.log(`  ${statusLabel}`);
  console.log(`  This request:  ${chalk.cyan("$" + reqCost.toFixed(6))}`);
  console.log(`  Session saved: ${chalk.green("$" + totalSaved.toFixed(6))} (hit rate: ${hitRate}%)`);
  console.log(chalk.bold("─────────────────────────────────────────\n"));
}

async function runChat(systemPrompt, model, ttl) {
  printBanner();
  console.log(chalk.dim(`Model: ${model}  |  Cache TTL: ${ttl}  |  Type 'exit' to quit\n`));

  const price = getPrice(model);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((r) => rl.question(q, r));

  let totalSaved = 0;
  let hits = 0, total = 0;

  while (true) {
    const userMsg = await ask(chalk.bold.blue("You: "));
    if (userMsg.trim().toLowerCase() === "exit") break;

    process.stdout.write(chalk.bold.green("\nClaude: "));

    try {
      const response = await client.messages.create({
        model,
        max_tokens: 1024,
        system: [
          {
            type: "text",
            text: systemPrompt,
            cache_control: { type: "ephemeral", ...(ttl === "1h" ? { ttl: "1h" } : {}) },
          },
        ],
        messages: [{ role: "user", content: userMsg }],
        ...(ttl === "1h" ? { betas: ["extended-cache-ttl-2025-04-11"] } : {}),
      });

      const reply = response.content.map(b => b.text || "").join("");
      console.log(reply);

      const usage  = response.usage || {};
      const inputT = usage.input_tokens || 0;
      const writeT = usage.cache_creation_input_tokens || 0;
      const readT  = usage.cache_read_input_tokens || 0;
      const outT   = usage.output_tokens || 0;

      const reqCost =
        calcCost(inputT, price.input) +
        calcCost(writeT, price.cacheWrite) +
        calcCost(readT, price.cacheRead) +
        calcCost(outT, price.output);

      const savedThisReq = calcCost(readT, price.input - price.cacheRead);
      totalSaved += savedThisReq;
      total++;
      if (readT > 0) hits++;

      printStats({
        hit: readT > 0,
        inputT, writeT, readT, outT,
        reqCost, totalSaved,
        hitRate: total ? ((hits / total) * 100).toFixed(0) : 0,
      });

    } catch (err) {
      console.error(chalk.red("\nError: " + err.message));
    }
  }

  rl.close();
  console.log(chalk.bold.cyan(`\nSession ended. Total saved: $${totalSaved.toFixed(6)}\n`));
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

const program = new Command();

program
  .name("claude-cache")
  .description("Chat with Claude with live prompt caching stats")
  .version("1.0.0");

program
  .command("chat")
  .description("Start an interactive cached chat session")
  .option("-s, --system <prompt>", "System prompt to cache", "You are a helpful assistant.")
  .option("-m, --model <model>",   "Model to use", "claude-sonnet-4-20250514")
  .option("-t, --ttl <ttl>",       "Cache TTL: 5m or 1h", "5m")
  .action(({ system, model, ttl }) => {
    runChat(system, model, ttl).catch(console.error);
  });

program
  .command("models")
  .description("List available models and pricing")
  .action(() => {
    console.log(chalk.bold("\nAvailable models:\n"));
    for (const [id, p] of Object.entries(PRICING)) {
      console.log(chalk.cyan(`  ${id}`));
      console.log(`    Input: $${p.input}/M  |  Cache write: $${p.cacheWrite}/M  |  Cache read: $${p.cacheRead}/M  |  Output: $${p.output}/M`);
    }
    console.log();
  });

program.parse();
