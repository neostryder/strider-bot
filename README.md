**README.md**

# Strider

Strider is a Discord bot that answers questions in one channel from a cleared set of markdown documents. It never posts a reply that has not passed its checks. It runs on the owner's own machine, so it is offline whenever that machine is off.

Requirements: Node 22 or later and discord.js 14, with no other runtime dependencies. MIT license.

## How a question is handled

- Strider acts only on an @mention or a reply to one of its messages, in the configured channel, from a user id on the allow-list. It ignores everyone else. An allow-listed bot gets at most four turns in a thread until a person speaks.
- Each asker gets six questions per hour, up to 1500 characters each. The last five messages go along as context and count as untrusted data.
- The screen hook checks the question first. If the hook fails, the message is held unanswered.
- When the question matches cleared passages closely enough, code builds the reply from verbatim passages with their sources and checks each quote against the source text. No model writes this reply.
- Otherwise Strider posts a short holding message, asks the draft hook for an answer from the matching passages, and runs the gate hook on the draft. The owner gets the draft in a DM with buttons to approve or reject it, plus one to edit it. Nothing posts until the owner approves, and an approved reply says so. An edited answer passes the gate first and is remembered, so the same question gets it instantly next time.
- Every reply from either path passes the gate hook before posting. If the gate fails or errors, nothing posts.
- From 22:00 to 07:00 at the configured UTC offset, a question gets a note that the owner is offline overnight. A question starting with the urgent marker (default `URGENT:`) skips that wait.
- If a draft has no decision after 120 minutes, Strider posts that the answer will come another way. After 15 minutes, or at once for an urgent question, the optional approve hook can send the owner a second notice.
- The owner can DM the bot `pause` and `resume`, or ask for `status`. A `PAUSED` file in the state folder stops all answers.
- At 21:00 local time Strider passes a daily digest of counts to the optional digest hook. The digest does not quote blocked messages.

## Hooks

A hook is a command that reads one JSON object on stdin and prints one JSON object on stdout. A nonzero exit, a timeout, or output that is not an object fails closed.

- `screen` (required): input `{"content"}`, output `{"flagged": bool, "reason"}`.
- `gate` (required): input `{"text", "kind"}`, output `{"ok": bool, "reasons": []}`.
- `draft` (optional): input `{"question", "passages", "history"}`, output `{"text"}`. Without it, the owner only hears that a question has no pre-cleared answer.
- `approve` and `digest` (optional).

`examples/stub-hook.mjs` passes everything and is only for trying Strider out. Replace it with working screen and gate hooks before letting other people ask.

## Running it

1. Copy `config.example.json` to `config.json` (git-ignored). Fill in the channel id, the allow-list (exactly one entry has `owner: true`), the hooks, and the corpus folders. A corpus set loads only when it has `"cleared": true`.
2. Put the bot token in the `DISCORD_TOKEN` environment variable, never in the config file.
3. In the Discord developer portal, turn on the Message Content intent. The bot needs permission to read and send messages in the configured channel.
4. Run `pnpm install`, then `pnpm start`.

The git-ignored `state` folder holds the events log and pending drafts, along with answers the owner has taught.

`pnpm test` runs 42 tests with Node's built-in test runner.
