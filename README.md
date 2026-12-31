# Strider

Strider is a Discord bot that answers questions in one channel, drawing on a cleared set of markdown documents. Every answer passes a gate check before it posts, and drafted answers also wait for the owner's approval. The bot runs on the owner's own machine and goes offline whenever that machine is off.

Requirements: Node 22 or later and discord.js 14, with no other runtime dependencies. MIT license.

## How a question is handled

- Strider acts only on an @mention or a reply to one of its messages, in the configured channel, from a user id on the allow-list. It ignores everyone else. An allow-listed bot gets at most four turns in a thread until a person speaks.
- Each asker gets six questions per hour, up to 1500 characters each. The last five messages go along as context and count as untrusted data.
- The screen hook checks the question first, together with the file names, file text, and image text of any attachments. If the hook fails, the message is held unanswered.
- When a question without attachments matches cleared passages closely enough, code builds the reply from verbatim passages with their sources and checks each quote against the source text. No model writes this reply. If it fails the gate, Strider drops it and sends the question to a draft.
- Otherwise Strider posts a short holding message, asks the draft hook for an answer from the matching passages, and runs the gate hook on the draft. The owner gets the draft in a DM with buttons to approve, edit, or reject it. The DM also shows the attached file names and a link to the message. The draft posts only after the owner approves it, and an approved reply says so. An edited answer passes the gate first and is remembered, so the same question gets it instantly next time, unless it has an attachment.
- If drafting fails, comes back empty, or the draft fails the gate, Strider says the owner will answer in the Exchange and sends the owner the question and the reason.
- Quiet hours run from 22:00 to 07:00 at the configured UTC offset. A question in that window gets a note that the owner is offline overnight. A question starting with the urgent marker (default `URGENT:`) skips that wait.
- The optional approve hook pages the owner when a draft has waited 15 minutes, or at once for an urgent question. A normal question is not paged during quiet hours. The owner gets at most 6 pages in any 24 hours.
- If a draft has no decision after 120 minutes, Strider posts that the answer will come another way.
- The owner can DM the bot `pause` and `resume`, or ask for `status`. A `PAUSED` file in the state folder stops all answers.
- At 21:00 local time Strider passes a digest of counts to the optional digest hook. The digest covers everything since the previous one and is skipped when no questions came in. It does not quote blocked messages.

## Attachments

A question can carry up to 4 attachments of up to 8,000,000 bytes each. A mention with only an attachment counts as a question. A question with an attachment always goes to a draft and never gets the instant quote reply.

Strider fetches only https links on `cdn.discordapp.com` or `media.discordapp.net`. It refuses redirects and enforces the size limit during the download.

Text files are read as UTF-8, up to 20,000 characters each. A file containing a NUL byte is refused.

Images are identified by their first bytes, regardless of the file name. They need the optional `ocr` hook, which reads any text in the image so the screen hook can check it. Without an `ocr` hook, images are refused. Downloaded images are deleted after the question is handled.

When a file is refused, the channel gets a short fixed message and only the owner gets the detail.

## Hooks

A hook is a command that reads one JSON object on stdin and prints one JSON object on stdout. A nonzero exit, a timeout, or output that is not an object fails closed. Hooks never receive the bot token, which Strider removes from the environment after reading it.

- `screen` (required): input `{"content"}`, output `{"flagged": bool, "reason"}`.
- `gate` (required): input `{"text", "kind"}`, output `{"ok": bool, "reasons": []}`.
- `draft` (optional): input `{"question", "passages", "history", "attachments"}`, output `{"text"}`. `attachments` is a list of `{"kind":"text","name","text"}` or `{"kind":"image","name","path"}`. Without this hook, the owner only hears that a question has no pre-cleared answer.
- `ocr` (optional): input `{"path"}`, output `{"text"}`.
- `approve` (optional): input `{"id","asker","urgent","reason"}`, where `reason` is `"urgent"`, `"unanswered"`, or `"resolved"`. Strider calls it again with `"resolved"` once a paged draft is approved, edited, or rejected, so the hook can clear the page.
- `digest` (optional): receives the digest counts.

`examples/stub-hook.mjs` passes everything and is only for trying Strider out. Replace it with working screen and gate hooks before letting other people ask.

## Discord setup

1. In the Discord developer portal, turn on the Message Content intent, which is required, and keep Public Bot off.
2. Give the bot these permissions on the one configured channel only: View Channel, Send Messages, Send Messages in Threads, Create Public Threads, Embed Links, Attach Files, Add Reactions, and Read Message History. It needs no server-wide permissions.
3. Check the bot's roles after adding it to the server. Some servers give new bots a shared role automatically, and such a role can let the bot see private channels.

## Configuration

Copy `config.example.json` to `config.json` (git-ignored). Fill in the channel id, the allow-list (exactly one entry has `owner: true`), the hooks, and the corpus folders. A corpus set loads only when it has `"cleared": true`.

These keys under `limits` are optional:

| Key | Default | Limit |
| --- | --- | --- |
| `maxPagesPerDay` | 6 | Pages to the owner in any 24 hours |
| `maxAttachments` | 4 | Attachments per message |
| `maxAttachmentBytes` | 8000000 | Bytes per attachment |
| `maxAttachmentChars` | 20000 | Characters read from each text file |

## Running it

1. Finish the Discord setup and write `config.json`.
2. Put the bot token in the `DISCORD_TOKEN` environment variable, never in the config file.
3. Run `pnpm install`, then `pnpm start`.

The git-ignored `state` folder holds the events log and pending drafts, along with answers the owner has taught.

## Installing on Windows

Run the installer from the repository in PowerShell 7:

```powershell
pwsh install/install.ps1
```

It copies the app to `%LOCALAPPDATA%\Strider\app`, installs production dependencies with pnpm, and writes a `VERSION` file with the commit. Use `-DataDir` to override the location. Add `-RegisterTask` to create a scheduled task named Strider that starts at sign-in with no window. Run the installer again to update in place; it stops and restarts a running task.

The installed launcher, `install/run-strider.ps1`, reads `launch.json` in the data folder:

- `config`: the path of `config.json`.
- `tokenCommand`: a command, written as a list of strings, that prints the bot token.
- `refreshCommand` (optional): a command to run before each start, for example to rebuild the corpus folders.
- `restartHours` (default 24): the hours between restarts. Each restart reloads the documents.

The launcher restarts the bot after a crash with a growing delay and keeps logs in the data folder's `logs` folder.

## Tests

`pnpm test` runs 57 tests with Node's built-in test runner.
