// KoboPilot Telegram bot + Mini App server.  Start with:  npm run bot
import { Bot, InlineKeyboard } from "grammy";
import { config } from "./config.js";
import { chat, resetConversation } from "./brain.js";
import { getUser, upsertUser } from "./db.js";
import { createHttpServer } from "./http.js";
import { CELO_TOKENS, type TokenKey } from "../shared/abapay-constants.js";

const bot = new Bot(config.botToken());
const appUrl = (page = "") => `${config.publicUrl()}/${page}`;
const walletButton = (label = "👛 Open my wallet") => new InlineKeyboard().webApp(label, appUrl("index.html"));

const http = createHttpServer(async (chatId, text) => {
  await bot.api.sendMessage(chatId, text);
});

bot.command("start", async (ctx) => {
  upsertUser(ctx.from!.id, ctx.chat.id);
  const u = getUser(ctx.from!.id);
  await ctx.reply(
    `👋 Hi, I'm *KoboPilot*. I pay Nigerian bills (airtime, data, electricity, cable TV, school fees) with stablecoins, from a wallet that only *you* control.\n\n` +
      (u?.apiKey
        ? `Your wallet is ready. Just tell me what to pay, e.g. _"Buy ₦500 MTN airtime for 0803…"_`
        : `First, create your wallet. It's made on your phone and your secret key never leaves it.`),
    { parse_mode: "Markdown", reply_markup: walletButton(u?.apiKey ? "👛 Open my wallet" : "✨ Create my wallet") },
  );
});

bot.command("wallet", async (ctx) => {
  upsertUser(ctx.from!.id, ctx.chat.id);
  await ctx.reply("Your wallet: create it, see your address, fund it, set a spending limit or back it up.", {
    reply_markup: walletButton(),
  });
});

bot.command("fund", async (ctx) => {
  const u = getUser(ctx.from!.id);
  if (!u?.wallet) return ctx.reply("You don't have a wallet yet.", { reply_markup: walletButton("✨ Create my wallet") });
  const token = CELO_TOKENS[(u.token as TokenKey) ?? "USDT"];
  await ctx.reply(
    `To fund your wallet, send *${token.symbol} on the Celo network* to:\n\n\`${u.wallet}\`\n\n` +
      `Also send a little *CELO* (about 0.1) for network fees.\n` +
      `⚠️ Only use the Celo network. Tokens sent on another network can be lost.`,
    { parse_mode: "Markdown", reply_markup: walletButton("Show QR code") },
  );
});

bot.command("reset", async (ctx) => {
  resetConversation(ctx.from!.id);
  await ctx.reply("Conversation cleared.");
});

bot.command("help", (ctx) =>
  ctx.reply("/wallet: create or open your wallet\n/fund: how to add money\n/reset: clear our chat\n\nOr just tell me what you want to pay."),
);

bot.on("message:text", async (ctx) => {
  upsertUser(ctx.from.id, ctx.chat.id);
  await ctx.replyWithChatAction("typing");
  try {
    const reply = await chat(ctx.from.id, ctx.message.text);
    for (const t of reply.texts) await ctx.reply(t);
    for (const p of reply.pendings) {
      await ctx.reply(`🧾 Please confirm this payment\n\n${p.summary}\n\nTap Approve and enter your PIN.`, {
        reply_markup: new InlineKeyboard().webApp("✅ Approve with PIN", appUrl(`index.html?pay=${p.id}`)),
      });
    }
    if (!reply.texts.length && !reply.pendings.length) await ctx.reply("Done.");
  } catch (err) {
    console.error(err);
    await ctx.reply("Sorry, something went wrong. Please try again.");
  }
});

bot.catch((err) => console.error("Bot error:", err.error));

await http.listen(config.port);
console.log(`Mini App server on http://localhost:${config.port}  (public: ${config.publicUrl()})`);
await bot.api.setMyCommands([
  { command: "wallet", description: "Create or open your wallet" },
  { command: "fund", description: "How to add money" },
  { command: "help", description: "What I can do" },
  { command: "reset", description: "Clear our chat" },
]);
console.log("KoboPilot bot is running. Press Ctrl+C to stop.");
await bot.start();
