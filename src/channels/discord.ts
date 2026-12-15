// Discord: a /tell slash command (works in any server the bot is added to, and in DMs) plus @mentions.
//   DISCORD_BOT_TOKEN   the bot user's token (discord.com/developers -> your app -> Bot)
// Messages that mention the bot carry their text without the privileged Message Content intent.
import { AttachmentBuilder, Client, Events, GatewayIntentBits, Partials, REST, Routes, SlashCommandBuilder, type Message, type ChatInputCommandInteraction } from "discord.js";
import { answer, allowed, hashUser, SLOW_DOWN, SORRY } from "../handler.js";
import { discord as embedOf } from "../format.js";
import { help } from "../lookup.js";

export async function runDiscord(token: string) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages], partials: [Partials.Channel] });

  client.once(Events.ClientReady, async (c) => {
    console.log(`discord: ${c.user.tag} in ${c.guilds.cache.size} servers`);
    const cmd = new SlashCommandBuilder().setName("tell").setDescription("Look up a token, wallet, pool, Polymarket market or perp")
      .addStringOption((o) => o.setName("query").setDescription("$BONK, an address, a Polymarket link, SOL perp, or a question").setRequired(true))
      .setContexts(0, 1, 2).setIntegrationTypes(0, 1);   // servers, the bot's DMs, private channels; server and user installs
    await new REST().setToken(token).put(Routes.applicationCommands(c.user.id), { body: [cmd.toJSON()] })
      .catch((e) => console.error(`discord commands: ${(e as Error).message}`));
  });

  client.on(Events.InteractionCreate, async (i) => {
    if (!i.isChatInputCommand() || i.commandName !== "tell") return;
    await slash(i).catch((e) => console.error(`discord slash: ${(e as Error).message}`));
  });

  client.on(Events.MessageCreate, async (m) => {
    if (m.author.bot || !client.user) return;
    const isDm = !m.guild;
    if (!isDm && !m.mentions.users.has(client.user.id)) return;
    await mention(m).catch((e) => console.error(`discord mention: ${(e as Error).message}`));
  });

  async function respond(q: string, userId: string) {
    const user = hashUser("discord", userId);
    if (!allowed(user)) return { content: SLOW_DOWN };
    try {
      const r = await answer(q, { channel: "discord", user });
      if (r.answer.kind === "help") {
        const h = help();
        return { content: `**${h.title}**\n${h.subtitle}\n${(h.lines ?? []).map((l) => `• ${l}`).join("\n")}\n\nTry \`/tell $BONK\` or \`/tell SOL perp\`.` };
      }
      const files = r.png ? [new AttachmentBuilder(r.png, { name: "tell.png" })] : [];
      return { embeds: [embedOf(r.answer, r.png ? "tell.png" : undefined)], files };
    } catch (e) {
      console.error(`discord lookup: ${(e as Error).message}`);
      return { content: SORRY };
    }
  }

  async function slash(i: ChatInputCommandInteraction) {
    await i.deferReply();
    await i.editReply(await respond(i.options.getString("query", true), i.user.id));
  }

  async function mention(m: Message) {
    const q = m.content.replace(/<@!?\d+>/g, " ").trim();
    if ("sendTyping" in m.channel) void m.channel.sendTyping().catch(() => {});
    await m.reply({ ...(await respond(q || "help", m.author.id)), allowedMentions: { repliedUser: false } });
  }

  // Stay here for as long as the connection lives: discord.js reconnects by itself, so returning after login would make
  // the supervisor (channels/index.ts) open a second client, and every command would be answered twice.
  client.on(Events.Error, (e) => console.error(`discord: ${e.message}`));
  const ended = new Promise<never>((_, reject) => client.once(Events.Invalidated, () => reject(new Error("session invalidated"))));
  try { await client.login(token); await ended; }
  finally { await client.destroy(); }
}
