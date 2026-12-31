import assert from "node:assert/strict";
import { test } from "node:test";
import { Corpus } from "../src/corpus.js";
import { ATTACH_NAME, fitReply, readFile } from "../src/longreply.js";
import { createPipeline } from "../src/pipeline.js";
import { Store } from "../src/store.js";
import { nodeHook, makeConfig, tempDir, OK_SCREEN, OK_GATE } from "./helpers.js";

function setup(result) {
  const draft = nodeHook(`process.stdin.resume().on('end',()=>console.log(${JSON.stringify(JSON.stringify(result))}))`);
  const config = makeConfig({
    approval: "flagged", quotes: false, hooks: { screen: nodeHook(OK_SCREEN), gate: nodeHook(OK_GATE), draft },
  });
  const posts = [];
  const io = { post: async (ref, text, file) => { posts.push({ text, file }); }, notifyOwner: async () => {} };
  const pipeline = createPipeline({ config, corpus: new Corpus(), store: new Store(tempDir()), io, approver: {} });
  const ask = () => pipeline.handleQuestion({ asker: { name: "Robin" }, question: "How?", urgent: false, ref: {} });
  return { ask, posts };
}

test("a document from the draft hook is attached to the reply", async () => {
  const t = setup({ text: "Short version.", file: { name: "sync-design.md", text: "# Sync\n\nThe long version." } });
  await t.ask();
  assert.deepEqual(t.posts, [{ text: "Short version.", file: { name: "sync-design.md", text: "# Sync\n\nThe long version." } }]);
});

test("the gate reads the attached document too", async () => {
  const t = setup({ text: "Short version.", file: { name: "a.md", text: "the SECRET is 42" } });
  const result = await t.ask();
  assert.equal(result.status, "gate_failed");
  assert.ok(t.posts.every((post) => !post.file));
});

test("a reply too long for one message is attached whole", async () => {
  const long = `The short answer.\n\n${"More detail. ".repeat(400)}`;
  const t = setup({ text: long });
  await t.ask();
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].text, "The short answer.\n\nThe full answer is in the attached file.");
  assert.equal(t.posts[0].file.name, ATTACH_NAME);
  assert.equal(t.posts[0].file.text, long.trim());
});

test("a short reply is left alone, and an unsafe file name is replaced", () => {
  assert.deepEqual(fitReply("Yes."), { text: "Yes.", file: null });
  assert.equal(readFile({ name: "../../x.md", text: "body" }).name, ATTACH_NAME);
  assert.equal(readFile({ name: "a.md", text: "  " }), null);
  assert.equal(readFile(undefined), null);
});
