import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { loadCorpus } from "./corpus.js";
import { createDiscord } from "./discord.js";
import { buildDigest, eventsSince } from "./digest.js";
import { runHook } from "./hooks.js";
import { createPipeline } from "./pipeline.js";
import { RateLimiter } from "./ratelimit.js";
import { watchCorpus } from "./reload.js";
import { digestDue, localParts } from "./schedule.js";
import { Store } from "./store.js";

const configPath = process.env.STRIDER_CONFIG ?? "config.json";
const token = process.env.DISCORD_TOKEN;
delete process.env.DISCORD_TOKEN; // hooks and their children never see it
if (!token) {
  console.error("Set DISCORD_TOKEN in the environment. The token never goes in the config file.");
  process.exit(1);
}

const config = loadConfig(configPath);
const store = new Store(config.statePath);

function readCorpus() {
  const corpus = loadCorpus(config.corpus);
  for (const [index, entry] of store.taught.entries()) {
    corpus.addDocument({
      id: `taught:${index + 1}`, label: "an earlier approved answer", set: "taught",
      sourceLabel: `answers ${config.owner.name} approved before`, body: entry.answer, indexExtra: entry.question,
    });
  }
  return corpus;
}

const corpus = readCorpus();
const reloadCorpus = watchCorpus({
  stampPath: process.env.STRIDER_RELOAD_FILE, corpus, load: readCorpus, log: (type, data) => store.log(type, data),
});
const limiter = new RateLimiter(config.limits.questionsPerHour, 3_600_000);

let pipeline;
const { client, io, approver } = createDiscord({ config, store, limiter, getPipeline: () => pipeline });
pipeline = createPipeline({ config, corpus, store, io, approver });

const digestMarker = join(config.statePath, "digest-last.txt");

async function publishDigest() {
  if (!config.hooks.digest) return;
  const now = new Date();
  const [lastDate, lastAt] = existsSync(digestMarker) ? readFileSync(digestMarker, "utf8").trim().split(" ") : [];
  if (!digestDue(now, config.timing, lastDate ?? null)) return;
  const { dateText } = localParts(now, config.timing.utcOffsetHours);
  const events = eventsSince(store.events(), lastAt, now);
  try {
    if (events.some((event) => event.type === "question")) {
      await runHook(config.hooks.digest, { date: dateText, markdown: buildDigest(events, dateText, config.owner.name) });
      store.log("digest_published", { date: dateText });
    }
    writeFileSync(digestMarker, `${dateText} ${now.toISOString()}`, "utf8");
  } catch (error) {
    store.log("digest_failed", { reason: error.message });
  }
}

async function tick() {
  try {
    reloadCorpus();
    await pipeline.sweepHolding();
    await pipeline.escalate();
    await publishDigest();
  } catch (error) {
    store.log("tick_error", { reason: error.message });
  }
}

setInterval(tick, 60_000);
process.on("SIGINT", () => client.destroy().finally(() => process.exit(0)));
await client.login(token);
