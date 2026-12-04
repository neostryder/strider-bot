import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { loadCorpus } from "./corpus.js";
import { createDiscord } from "./discord.js";
import { buildDigest } from "./digest.js";
import { runHook } from "./hooks.js";
import { createPipeline } from "./pipeline.js";
import { RateLimiter } from "./ratelimit.js";
import { digestDue, localParts } from "./schedule.js";
import { Store } from "./store.js";

const configPath = process.env.STRIDER_CONFIG ?? "config.json";
const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("Set DISCORD_TOKEN in the environment. The token never goes in the config file.");
  process.exit(1);
}

const config = loadConfig(configPath);
const store = new Store(config.statePath);
const corpus = loadCorpus(config.corpus);
for (const [index, entry] of store.taught.entries()) {
  corpus.addDocument({
    id: `taught:${index + 1}`, label: "an earlier approved answer", set: "taught",
    sourceLabel: "answers Aaron approved before", body: entry.answer, indexExtra: entry.question,
  });
}
const limiter = new RateLimiter(config.limits.questionsPerHour, 3_600_000);

let pipeline;
const { client, io, approver } = createDiscord({ config, store, limiter, getPipeline: () => pipeline });
pipeline = createPipeline({ config, corpus, store, io, approver });

const digestMarker = join(config.statePath, "digest-last.txt");

async function escalate() {
  if (!config.hooks.approve) return;
  const cutoff = Date.now() - config.timing.approvalEscalateMinutes * 60_000;
  for (const pending of store.pending.values()) {
    if (pending.escalated) continue;
    const due = pending.urgent || new Date(pending.createdAt).getTime() <= cutoff;
    if (!due) continue;
    try {
      await runHook(config.hooks.approve, {
        id: pending.id, asker: pending.asker, urgent: pending.urgent,
        reason: pending.urgent ? "urgent" : "unanswered",
      });
      store.savePending({ ...pending, escalated: true });
      store.log("escalated", { id: pending.id, urgent: pending.urgent });
    } catch (error) {
      store.log("escalate_failed", { id: pending.id, reason: error.message });
    }
  }
}

async function publishDigest() {
  if (!config.hooks.digest) return;
  const now = new Date();
  const last = existsSync(digestMarker) ? readFileSync(digestMarker, "utf8").trim() : null;
  if (!digestDue(now, config.timing, last)) return;
  const { dateText } = localParts(now, config.timing.utcOffsetHours);
  const dayEvents = store.events().filter((event) => localParts(new Date(event.ts), config.timing.utcOffsetHours).dateText === dateText);
  try {
    await runHook(config.hooks.digest, { date: dateText, markdown: buildDigest(dayEvents, dateText, config.owner.name) });
    writeFileSync(digestMarker, dateText, "utf8");
    store.log("digest_published", { date: dateText });
  } catch (error) {
    store.log("digest_failed", { reason: error.message });
  }
}

async function tick() {
  try {
    await pipeline.sweepHolding();
    await escalate();
    await publishDigest();
  } catch (error) {
    store.log("tick_error", { reason: error.message });
  }
}

setInterval(tick, 60_000);
process.on("SIGINT", () => client.destroy().finally(() => process.exit(0)));
await client.login(token);
