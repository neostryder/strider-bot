import assert from "node:assert/strict";
import { test } from "node:test";
import { Corpus } from "../src/corpus.js";
import { answerFromQuotes, verifyQuotes } from "../src/quote.js";

const SYNC = `# Sync kit

The service wraps the gh command line tool and files an issue for every forum post that passes screening, then queues updates for the bot.

The bot waits a quiet period before filing, so members can finish editing their posts.`;

const OTHER = `# Prose kit

The gate checks every passage against a list of patterns and asks a judge model whether the text reads as written by a person.`;

function build() {
  const corpus = new Corpus();
  corpus.addDocument({ id: "a", label: "Aaron/sync.md", set: "exchange", sourceLabel: "published Exchange posts", body: SYNC });
  corpus.addDocument({ id: "b", label: "Aaron/prose.md", set: "exchange", sourceLabel: "published Exchange posts", body: OTHER });
  return corpus;
}

test("a matching question gets exact quotes with a source", () => {
  const corpus = build();
  const answer = answerFromQuotes(corpus, "How does the service file an issue from a forum post?");
  assert.ok(answer);
  assert.match(answer.reply, /^From published Exchange posts:/);
  assert.match(answer.reply, /> The service wraps the gh command line tool/);
  assert.match(answer.reply, /Source: Aaron\/sync\.md/);
  assert.ok(verifyQuotes(corpus, answer.passages));
});

test("every quoted passage is an exact span of its source", () => {
  const corpus = build();
  const answer = answerFromQuotes(corpus, "What does the bot do before filing a post?");
  for (const passage of answer.passages) assert.ok(SYNC.includes(passage.text));
});

test("an unrelated question gets no quote answer", () => {
  assert.equal(answerFromQuotes(build(), "What is the best pizza topping?"), null);
});

test("a question matching only one weak term gets no quote answer", () => {
  assert.equal(answerFromQuotes(build(), "Does the service run on kubernetes clusters?"), null);
});

test("a reply that would exceed the length cap is not truncated", () => {
  assert.equal(answerFromQuotes(build(), "How does the service file an issue from a forum post?", { maxChars: 50 }), null);
});

test("a changed source fails verification", () => {
  const corpus = build();
  const answer = answerFromQuotes(corpus, "How does the service file an issue from a forum post?");
  corpus.docs.get("a").body = "Something else entirely.";
  assert.equal(verifyQuotes(corpus, answer.passages), false);
});

test("a taught answer is found by the question it was taught for", () => {
  const corpus = build();
  corpus.addDocument({
    id: "taught:1", label: "an earlier approved answer", set: "taught", sourceLabel: "answers Aaron approved before",
    body: "Run the announcer once first, so it records existing releases without posting them.", indexExtra: "How do I start the release announcer?",
  });
  const answer = answerFromQuotes(corpus, "How do I start the release announcer?");
  assert.ok(answer);
  assert.match(answer.reply, /^From answers Aaron approved before:/);
});
