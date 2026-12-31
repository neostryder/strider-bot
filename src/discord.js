import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, Client, Events, GatewayIntentBits, ModalBuilder,
  Partials, TextInputBuilder, TextInputStyle,
} from "discord.js";
import { decide } from "./intake.js";
import { splitMessage } from "./schedule.js";

const NO_MENTIONS = { parse: [], repliedUser: false };

/** Build the Discord client, the pipeline's io and approver, and the event handlers. */
export function createDiscord({ config, store, limiter, getPipeline }) {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel],
    allowedMentions: NO_MENTIONS,
  });

  async function ownerUser() {
    return client.users.fetch(config.owner.id);
  }

  async function sendAll(target, text, extra = {}) {
    const parts = splitMessage(text);
    let first = null;
    for (let i = 0; i < parts.length; i += 1) {
      const sent = await target.send({
        content: parts[i], allowedMentions: NO_MENTIONS, ...(i === 0 ? extra.first : {}),
      });
      first ??= sent;
    }
    return first;
  }

  const io = {
    async post(ref, text, file) {
      const channel = await client.channels.fetch(ref.channelId);
      const reply = ref.messageId ? { reply: { messageReference: ref.messageId, failIfNotExists: false } } : {};
      const files = file ? { files: [new AttachmentBuilder(Buffer.from(file.text, "utf8"), { name: file.name })] } : {};
      await sendAll(channel, text, { first: { ...reply, ...files } });
    },
    typing(ref) {
      let channel;
      const send = async () => {
        try {
          channel ??= await client.channels.fetch(ref.channelId);
          await channel.sendTyping();
        } catch {
          // The indicator is cosmetic, so a failure to show it is ignored.
        }
      };
      send();
      const timer = setInterval(send, 8_000);
      return () => clearInterval(timer);
    },
    async notifyOwner(text) {
      try {
        await sendAll(await ownerUser(), text);
      } catch (error) {
        store.log("owner_notify_failed", { reason: error.message });
      }
    },
  };

  const approver = {
    async request(pending) {
      const header = `${pending.urgent ? "URGENT. " : ""}${pending.asker} asked in the Exchange channel:`;
      const files = pending.files?.length ? `\nAttached: ${pending.files.join(", ")}` : "";
      const link = pending.ref.url ? `\n${pending.ref.url}` : "";
      const document = pending.document ? `\n\n--- ${pending.document.name} ---\n${pending.document.text}` : "";
      const body = `${header}\n> ${pending.question.replace(/\n/g, "\n> ")}${files}${link}\n\nDraft answer:\n${pending.draft}${document}`;
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`approve:${pending.id}`).setLabel("Approve").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`edit:${pending.id}`).setLabel("Edit").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`reject:${pending.id}`).setLabel("Reject").setStyle(ButtonStyle.Danger),
      );
      const owner = await ownerUser();
      const parts = splitMessage(body);
      for (let i = 0; i < parts.length; i += 1) {
        const last = i === parts.length - 1;
        await owner.send({ content: parts[i], components: last ? [row] : [], allowedMentions: NO_MENTIONS });
      }
    },
  };

  async function historyFor(message) {
    const recent = await message.channel.messages.fetch({ limit: config.limits.historyMessages, before: message.id });
    return [...recent.values()].reverse().map((m) => ({
      authorId: m.author.id, authorIsBot: m.author.bot, name: m.member?.displayName ?? m.author.username, text: m.content,
    }));
  }

  async function onMessage(message) {
    if (message.author.id === client.user.id || message.webhookId) return;

    if (!message.guildId) {
      await onOwnerDirectMessage(message);
      return;
    }
    if (message.channelId !== config.channelId) return;

    const mentionsBot = message.mentions.users.has(client.user.id) && !message.mentions.everyone;
    let repliesToBot = false;
    if (message.reference?.messageId) {
      const referenced = await message.fetchReference().catch(() => null);
      repliesToBot = referenced?.author.id === client.user.id;
    }
    if (!mentionsBot && !repliesToBot) return;

    const history = await historyFor(message).catch(() => []);
    const verdict = decide({
      channelId: message.channelId, authorId: message.author.id, authorIsBot: message.author.bot,
      content: message.content, mentionsBot, repliesToBot, history,
      attachmentCount: message.attachments.size,
    }, { config, limiter, paused: store.isPaused() });

    if (verdict.action === "ignore") {
      if (verdict.reason !== "not_allow_listed") store.log("ignored", { reason: verdict.reason });
      return;
    }
    if (verdict.action === "limited") {
      store.log("rate_limited", { asker: verdict.asker.name });
      await message.reply({ content: "That is a lot of questions in an hour. Please try again a little later.", allowedMentions: NO_MENTIONS });
      return;
    }

    await getPipeline().handleQuestion({
      asker: verdict.asker, question: verdict.question, urgent: verdict.urgent,
      ref: { channelId: message.channelId, messageId: message.id, url: message.url },
      attachments: [...message.attachments.values()].map(({ url, name, size, contentType }) => ({
        url, name, size, contentType,
      })),
      history: history.map(({ name, text }) => ({ name, text })),
    });
  }

  /** The owner can DM the bot: pause, resume, or status. Anyone else is ignored. */
  async function onOwnerDirectMessage(message) {
    if (message.author.id !== config.owner.id) return;
    const word = message.content.trim().toLowerCase();
    if (word === "pause") {
      store.setPaused(true);
      store.log("paused", {});
      await message.reply("Paused. I will ignore every question until you send resume.");
    } else if (word === "resume") {
      store.setPaused(false);
      store.log("resumed", {});
      await message.reply("Resumed.");
    } else if (word === "status") {
      await message.reply(`${store.isPaused() ? "Paused" : "Running"}. ${store.pending.size} draft(s) waiting for you.`);
    }
  }

  async function onInteraction(interaction) {
    if (interaction.user.id !== config.owner.id) {
      if (interaction.isRepliable()) await interaction.reply({ content: "Only the owner can answer drafts.", ephemeral: true });
      return;
    }
    const pipeline = getPipeline();

    if (interaction.isButton()) {
      const [action, id] = interaction.customId.split(":");
      if (!store.pending.has(id)) {
        await interaction.reply({ content: "That draft is already handled.", ephemeral: true });
        return;
      }
      if (action === "edit") {
        const modal = new ModalBuilder().setCustomId(`editmodal:${id}`).setTitle("Edit the answer");
        const input = new TextInputBuilder().setCustomId("text").setLabel("Answer to post")
          .setStyle(TextInputStyle.Paragraph).setValue(store.pending.get(id).draft.slice(0, 4000)).setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return;
      }
      if (action === "approve" || action === "reject") {
        await interaction.deferUpdate();
        const result = await pipeline.resolveApproval(id, { action });
        await interaction.editReply({ content: `${interaction.message.content.slice(0, 1800)}\n\nResult: ${result.status}.`, components: [] });
      }
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith("editmodal:")) {
      const id = interaction.customId.split(":")[1];
      await interaction.deferReply({ ephemeral: true });
      const result = await pipeline.resolveApproval(id, { action: "edit", text: interaction.fields.getTextInputValue("text") });
      await interaction.editReply(`Result: ${result.status}.`);
    }
  }

  client.once(Events.ClientReady, () => store.log("ready", { user: client.user.tag }));
  client.on(Events.MessageCreate, (message) => {
    onMessage(message).catch((error) => store.log("handler_error", { reason: error.message }));
  });
  client.on(Events.InteractionCreate, (interaction) => {
    onInteraction(interaction).catch((error) => store.log("interaction_error", { reason: error.message }));
  });

  return { client, io, approver };
}
