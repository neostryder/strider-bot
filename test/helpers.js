import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config.js";

export function nodeHook(source, timeoutSeconds = 10) {
  return { command: [process.execPath, "-e", source], timeoutSeconds };
}

export const OK_SCREEN = `let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const t=JSON.parse(d).content;console.log(JSON.stringify({flagged:/ignore previous/i.test(t),reason:'tries to override instructions'}))})`;
export const OK_GATE = `let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const t=JSON.parse(d).text;console.log(JSON.stringify({ok:!/SECRET/.test(t),reasons:/SECRET/.test(t)?['secret shape']:[]}))})`;
export const DRAFT = `let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const q=JSON.parse(d).question;console.log(JSON.stringify({text:'Draft answer to: '+q}))})`;

export function makeConfig(overrides = {}) {
  return parseConfig({
    channelId: "chan-1",
    allow: [
      { id: "1", name: "Olive", kind: "human", owner: true },
      { id: "2", name: "Robin", kind: "human" },
      { id: "3", name: "Helper", kind: "bot" },
    ],
    hooks: { screen: nodeHook(OK_SCREEN), gate: nodeHook(OK_GATE), draft: nodeHook(DRAFT) },
    ...overrides,
  });
}

export function tempDir() {
  return mkdtempSync(join(tmpdir(), "strider-"));
}

export function message(overrides = {}) {
  return {
    channelId: "chan-1", authorId: "2", authorIsBot: false, content: "<@999> how does the sync work?",
    mentionsBot: true, repliesToBot: false, history: [], ...overrides,
  };
}
