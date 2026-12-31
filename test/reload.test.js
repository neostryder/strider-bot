import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Corpus } from "../src/corpus.js";
import { watchCorpus } from "../src/reload.js";

function corpusOf(body) {
  const corpus = new Corpus();
  corpus.addDocument({ id: "a", label: "a.md", set: "notes", sourceLabel: "notes", body });
  return corpus;
}

function setup() {
  const stampPath = join(mkdtempSync(join(tmpdir(), "strider-reload-")), "library.stamp");
  writeFileSync(stampPath, "one");
  return { stampPath, touch: (seconds) => utimesSync(stampPath, seconds, seconds) };
}

test("the documents are loaded again only after the stamp changes", () => {
  const { stampPath, touch } = setup();
  const corpus = corpusOf("The old note is about lanterns and where they are stored.");
  let loads = 0;
  const check = watchCorpus({
    stampPath, corpus, log: () => {}, load: () => { loads += 1; return corpusOf("The new note is about anchors and how heavy they are."); },
  });
  assert.equal(corpus.search("lanterns").length, 1);
  assert.equal(check(), false);
  touch(2_000_000_000);
  assert.equal(check(), true);
  assert.equal(check(), false);
  assert.equal(loads, 1);
  assert.equal(corpus.search("lanterns").length, 0);
  assert.equal(corpus.search("anchors").length, 1);
});

test("a failed load keeps the documents and is tried again", () => {
  const { stampPath, touch } = setup();
  const corpus = corpusOf("The old note is about lanterns and where they are stored.");
  const logged = [];
  let fail = true;
  const check = watchCorpus({
    stampPath, corpus, log: (type) => logged.push(type),
    load: () => { if (fail) throw new Error("half written"); return corpusOf("The new note is about anchors and how heavy they are."); },
  });
  touch(2_000_000_000);
  assert.equal(check(), false);
  assert.equal(corpus.search("lanterns").length, 1);
  fail = false;
  assert.equal(check(), true);
  assert.deepEqual(logged, ["corpus_reload_failed", "corpus_reloaded"]);
});

test("nothing is watched without a stamp file", () => {
  const corpus = corpusOf("The old note is about lanterns and where they are stored.");
  const check = watchCorpus({ stampPath: undefined, corpus, log: () => {}, load: () => { throw new Error("unused"); } });
  assert.equal(check(), false);
});
