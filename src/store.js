import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJsonAtomic(path, value) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  renameSync(temp, path);
}

/** Small file-backed state: an event log, pending approvals, taught answers, and a pause flag. */
export class Store {
  constructor(dir, now = () => new Date()) {
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true });
    this.eventsPath = join(dir, "events.jsonl");
    this.pendingPath = join(dir, "pending.json");
    this.taughtPath = join(dir, "taught.json");
    this.pausePath = join(dir, "PAUSED");
    this.pending = new Map(Object.entries(readJson(this.pendingPath, {})));
    this.taught = readJson(this.taughtPath, []);
  }

  log(type, data = {}) {
    const event = { ts: this.now().toISOString(), type, ...data };
    appendFileSync(this.eventsPath, `${JSON.stringify(event)}\n`, "utf8");
    return event;
  }

  events() {
    if (!existsSync(this.eventsPath)) return [];
    return readFileSync(this.eventsPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  }

  isPaused() {
    return existsSync(this.pausePath);
  }

  setPaused(paused) {
    if (paused) writeFileSync(this.pausePath, this.now().toISOString(), "utf8");
    else if (existsSync(this.pausePath)) renameSync(this.pausePath, `${this.pausePath}.cleared`);
  }

  savePending(item) {
    this.pending.set(item.id, item);
    writeJsonAtomic(this.pendingPath, Object.fromEntries(this.pending));
  }

  removePending(id) {
    this.pending.delete(id);
    writeJsonAtomic(this.pendingPath, Object.fromEntries(this.pending));
  }

  addTaught(entry) {
    this.taught.push(entry);
    writeJsonAtomic(this.taughtPath, this.taught);
  }
}
