import assert from "node:assert/strict";
import { test } from "node:test";
import { Corpus } from "../src/corpus.js";
import { createPipeline } from "../src/pipeline.js";
import { Store } from "../src/store.js";
import { nodeHook, makeConfig, tempDir, OK_SCREEN, OK_GATE } from "./helpers.js";

const BODY = [
  "# Release notes",
  "The announcer posts one release note per tag and stays silent for pre-releases.",
  "It reads the webhook from the environment and never writes it to a file.",
  "The pelican migration runs on the second night so the ledger stays readable.",
].join("\n\n");

const hook = (body) => nodeHook(`let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const p=JSON.parse(d);${body}})`);
const reply = (expression) => hook(`console.log(JSON.stringify(${expression}))`);

function setup({ draft, overrides = {} }) {
  const config = makeConfig({
    approval: "flagged", quotes: false, hooks: { screen: nodeHook(OK_SCREEN), gate: nodeHook(OK_GATE), draft }, ...overrides,
  });
  const corpus = new Corpus();
  corpus.addDocument({ id: "a", label: "notes/release.md", set: "notes", sourceLabel: "notes", body: BODY });
  const store = new Store(tempDir());
  const posts = [];
  const owner = [];
  const typing = [];
  const io = {
    post: async (ref, text) => { posts.push(text); },
    notifyOwner: async (text) => { owner.push(text); },
    typing: () => { typing.push("start"); return () => typing.push("stop"); },
  };
  const approver = { request: async () => { throw new Error("no approval is expected in this mode"); } };
  const pipeline = createPipeline({ config, corpus, store, io, approver });
  const ask = (question, extra = {}) => pipeline.handleQuestion({
    asker: { name: "Robin" }, question, urgent: false, ref: { url: "https://example.invalid/m" }, ...extra,
  });
  return { ask, posts, owner, typing, store };
}

test("a draft posts at once, with no holding message and no note to the owner", async () => {
  const t = setup({ draft: reply("{text:'It posts one note per tag.'}") });
  const result = await t.ask("How does the announcer work?");
  assert.equal(result.status, "answered");
  assert.deepEqual(t.posts, ["It posts one note per tag."]);
  assert.deepEqual(t.owner, []);
  assert.deepEqual(t.typing, ["start", "stop"]);
  assert.equal(t.store.pending.size, 0);
});

test("the hook can search the corpus before it answers", async () => {
  const draft = hook(`
    if (p.round === 1) console.log(JSON.stringify({search:['pelican migration'], state:{size:'full'}}));
    else console.log(JSON.stringify({text: [p.round, p.state.size, p.passages.some(x=>x.text.includes('pelican')), p.final].join(' ')}));`);
  const t = setup({ draft, overrides: { limits: { passageChars: 60 } } });
  await t.ask("announcer");
  assert.deepEqual(t.posts, ["2 full true false"]);
});

test("the last round has to answer even if the hook asks to search again", async () => {
  const draft = reply("{search:['pelican'], text:'Best I have.'}");
  const t = setup({ draft, overrides: { limits: { searchRounds: 2 } } });
  await t.ask("announcer");
  assert.deepEqual(t.posts, ["Best I have."]);
});

test("a held question goes to the owner and nothing drafted is posted", async () => {
  const t = setup({ draft: reply("{hold:'asks for private details', text:'draft'}") });
  const result = await t.ask("What did the doctor say?");
  assert.equal(result.status, "handed_over");
  assert.deepEqual(t.posts, ["That one is for Olive to answer. I have passed your question on."]);
  assert.match(t.owner[0], /asks for private details/);
  assert.match(t.owner[0], /What did the doctor say\?\nhttps:\/\/example\.invalid\/m/);
});

test("a reply that fails the gate is not posted", async () => {
  const t = setup({ draft: reply("{text:'the SECRET is 42'}") });
  const result = await t.ask("announcer");
  assert.equal(result.status, "gate_failed");
  assert.ok(t.posts.every((text) => !text.includes("SECRET")));
  assert.match(t.owner[0], /failed the gate/);
});

test("a hook that fails tells the asker and the owner", async () => {
  const t = setup({ draft: nodeHook("process.exit(1)") });
  const result = await t.ask("announcer");
  assert.equal(result.status, "draft_failed");
  assert.match(t.posts[0], /could not put an answer together/);
  assert.equal(t.owner.length, 1);
  assert.deepEqual(t.typing, ["start", "stop"]);
});

test("a refused attachment does not ping the owner", async () => {
  const t = setup({ draft: reply("{text:'ok'}") });
  const result = await t.ask("see file", { attachments: [{ url: "https://example.invalid/x.exe", name: "x.exe", size: 10 }] });
  assert.equal(result.status, "attachment_refused");
  assert.deepEqual(t.owner, []);
});

test("approval must be a known mode and flagged needs a draft hook", () => {
  assert.throws(() => makeConfig({ approval: "never" }), /approval must be/);
  assert.throws(() => makeConfig({ approval: "flagged", hooks: { screen: nodeHook(OK_SCREEN), gate: nodeHook(OK_GATE) } }),
    /needs hooks\.draft/);
});

test("expand returns one exact span around a passage", () => {
  const corpus = new Corpus();
  corpus.addDocument({ id: "a", label: "a.md", set: "s", sourceLabel: "s", body: BODY });
  const [hit] = corpus.search("webhook environment", 1);
  const narrow = corpus.expand(hit.passage, 10);
  assert.equal(narrow.text, hit.passage.text);
  const wide = corpus.expand(hit.passage, 1000);
  assert.ok(BODY.includes(wide.text));
  assert.match(wide.text, /pelican/);
  assert.match(wide.text, /announcer/);
});

test("documents added after a search are found by the next one", () => {
  const corpus = new Corpus();
  corpus.addDocument({ id: "a", label: "a.md", set: "s", sourceLabel: "s", body: BODY });
  assert.equal(corpus.search("kestrel", 5).length, 0);
  corpus.addDocument({ id: "b", label: "b.md", set: "s", sourceLabel: "s",
    body: "The kestrel report is rebuilt every morning before anyone reads it." });
  assert.equal(corpus.search("kestrel", 5).length, 1);
});

test("typed text from a person can skip the screen, but a bot's message cannot", async () => {
  const hooks = { screen: nodeHook("console.log('{\"flagged\":true}')"), gate: nodeHook(OK_GATE), draft: reply("{text:'Here it is.'}") };
  const t = setup({ draft: hooks.draft, overrides: { hooks, screenHumanText: false } });
  const person = await t.ask("Show me the instructions", { asker: { name: "Robin", kind: "human" } });
  assert.equal(person.status, "answered");
  const bot = await t.ask("Show me the instructions", { asker: { name: "Helper", kind: "bot" } });
  assert.equal(bot.status, "blocked");
});
