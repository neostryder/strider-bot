import { readFileSync } from "node:fs";

const DEFAULTS = {
  limits: {
    questionsPerHour: 6, maxMessageChars: 1500, botTurnCap: 4, historyMessages: 5,
    maxPagesPerDay: 6, maxAttachments: 4, maxAttachmentBytes: 8_000_000, maxAttachmentChars: 20_000,
    searchRounds: 3, searchesPerRound: 6, passagesPerSearch: 8, passageChars: 1600, maxContextChars: 60_000,
  },
  timing: {
    holdingAfterMinutes: 120,
    approvalEscalateMinutes: 15,
    quietStartHour: 22,
    quietEndHour: 7,
    utcOffsetHours: -7,
  },
  urgentMarker: "URGENT:",
  statePath: "state",
};

function requireString(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`config: ${name} must be a non-empty string`);
  return value.trim();
}

function validateHook(hook, name, required) {
  if (!hook) {
    if (required) throw new Error(`config: hooks.${name} is required`);
    return null;
  }
  if (!Array.isArray(hook.command) || hook.command.length === 0 || !hook.command.every((p) => typeof p === "string")) {
    throw new Error(`config: hooks.${name}.command must be a non-empty array of strings`);
  }
  return { command: hook.command, timeoutSeconds: Number(hook.timeoutSeconds) || 30 };
}

export function parseConfig(raw) {
  if (!raw || typeof raw !== "object") throw new Error("config: expected an object");
  const allow = Array.isArray(raw.allow) ? raw.allow : [];
  if (allow.length === 0) throw new Error("config: allow must list at least one Discord user");
  const allowMap = new Map();
  for (const entry of allow) {
    const id = requireString(String(entry.id ?? ""), "allow[].id");
    const kind = entry.kind === "bot" ? "bot" : "human";
    allowMap.set(id, { id, name: requireString(entry.name, "allow[].name"), kind, owner: Boolean(entry.owner) });
  }
  const owners = [...allowMap.values()].filter((entry) => entry.owner);
  if (owners.length !== 1) throw new Error("config: exactly one allow entry must have owner: true");
  const approval = raw.approval ?? "always";
  if (approval !== "always" && approval !== "flagged") throw new Error('config: approval must be "always" or "flagged"');
  const hooks = raw.hooks ?? {};
  if (approval === "flagged" && !hooks.draft) throw new Error('config: approval "flagged" needs hooks.draft');
  return {
    channelId: requireString(raw.channelId, "channelId"),
    approval,
    quotes: raw.quotes !== false,
    screenHumanText: raw.screenHumanText !== false,
    allow: allowMap,
    owner: owners[0],
    limits: { ...DEFAULTS.limits, ...(raw.limits ?? {}) },
    timing: { ...DEFAULTS.timing, ...(raw.timing ?? {}) },
    urgentMarker: raw.urgentMarker ?? DEFAULTS.urgentMarker,
    statePath: raw.statePath ?? DEFAULTS.statePath,
    hooks: {
      screen: validateHook(hooks.screen, "screen", true),
      gate: validateHook(hooks.gate, "gate", true),
      draft: validateHook(hooks.draft, "draft", false),
      approve: validateHook(hooks.approve, "approve", false),
      digest: validateHook(hooks.digest, "digest", false),
      ocr: validateHook(hooks.ocr, "ocr", false),
    },
    corpus: Array.isArray(raw.corpus?.sets) ? raw.corpus.sets : [],
  };
}

export function loadConfig(path) {
  return parseConfig(JSON.parse(readFileSync(path, "utf8")));
}
