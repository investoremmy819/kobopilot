// HTTP server: serves the Mini App and its API. Every API call must carry
// Telegram's signed initData, so we always know which Telegram user it is.
import express, { type Request, type Response, type NextFunction } from "express";
import path from "node:path";
import { verifyInitData } from "./telegram-auth.js";
import { fetchNonce, linkWallet, callTool, listTools } from "./abapay.js";
import { getUser, upsertUser, saveLink, forgetWallet, getPending, claimPending, finishPending } from "./db.js";
import { addNote } from "./brain.js";
import { CELO_TOKENS, type TokenKey } from "../shared/abapay-constants.js";

type Notify = (chatId: number, text: string) => Promise<void>;
type AuthedRequest = Request & { tgUser?: { id: number } };

// Simple per-user attempt limiter for PIN entry (AbaPay also checks the PIN).
const attempts = new Map<number, number[]>();
function tooManyAttempts(userId: number): boolean {
  const now = Date.now();
  const recent = (attempts.get(userId) ?? []).filter((t) => now - t < 10 * 60_000);
  recent.push(now);
  attempts.set(userId, recent);
  return recent.length > 5;
}

export function createHttpServer(notify: Notify) {
  const app = express();
  app.use(express.json({ limit: "32kb" }));
  app.use(express.static(path.resolve("public")));

  const auth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = verifyInitData(String(req.header("x-telegram-init-data") ?? ""));
    if (!user) return res.status(401).json({ error: "Open this page from the KoboPilot bot in Telegram." });
    req.tgUser = user;
    next();
  };

  app.get("/api/me", auth, (req: AuthedRequest, res) => {
    const u = getUser(req.tgUser!.id);
    res.json({ linked: Boolean(u?.apiKey), wallet: u?.wallet ?? null, token: u?.token ?? "USDT" });
  });

  app.get("/api/nonce", auth, async (_req, res) => {
    try {
      res.json({ nonce: await fetchNonce() });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  // Body: { address, siweMessage, signature, pin, token }. The private key never leaves the phone;
  // the PIN is forwarded once to AbaPay and not stored.
  app.post("/api/link", auth, async (req: AuthedRequest, res) => {
    const { address, siweMessage, signature, pin, token } = req.body ?? {};
    if (typeof address !== "string" || typeof siweMessage !== "string" || typeof signature !== "string" || typeof pin !== "string") {
      return res.status(400).json({ error: "Missing fields." });
    }
    const tokenKey: TokenKey = token === "USDC" ? "USDC" : "USDT";
    try {
      const apiKey = await linkWallet({ address, siweMessage, signature, pin, token: tokenKey });
      const existing = getUser(req.tgUser!.id);
      if (!existing) return res.status(400).json({ error: "Send /start to the bot first." });
      saveLink(req.tgUser!.id, address, apiKey, tokenKey);
      await notify(existing.chat_id, `✅ Wallet linked!\n${address}\n\nNext: fund it with ${CELO_TOKENS[tokenKey].symbol} on Celo, then set a spending limit in /wallet.`);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.post("/api/forget", auth, (req: AuthedRequest, res) => {
    forgetWallet(req.tgUser!.id);
    res.json({ ok: true });
  });

  app.get("/api/pending/:id", auth, (req: AuthedRequest, res) => {
    const p = getPending(String(req.params.id));
    if (!p || p.telegram_id !== req.tgUser!.id) return res.status(404).json({ error: "Payment not found." });
    res.json({ id: p.id, summary: p.summary, status: p.status });
  });

  app.post("/api/pending/:id/cancel", auth, async (req: AuthedRequest, res) => {
    const p = getPending(String(req.params.id));
    if (!p || p.telegram_id !== req.tgUser!.id) return res.status(404).json({ error: "Payment not found." });
    if (!claimPending(p.id, "cancelled")) return res.status(409).json({ error: `Already ${p.status}.` });
    addNote(p.telegram_id, `The user CANCELLED payment ${p.id}.`);
    res.json({ ok: true });
  });

  app.post("/api/pending/:id/approve", auth, async (req: AuthedRequest, res) => {
    const userId = req.tgUser!.id;
    const pin = String(req.body?.pin ?? "");
    const p = getPending(String(req.params.id));
    if (!p || p.telegram_id !== userId) return res.status(404).json({ error: "Payment not found." });
    if (!/^\d{4,6}$/.test(pin)) return res.status(400).json({ error: "Enter your PIN." });
    if (Date.now() - p.created_at > 30 * 60_000) return res.status(410).json({ error: "This request expired. Ask KoboPilot again." });
    if (tooManyAttempts(userId)) return res.status(429).json({ error: "Too many attempts. Wait 10 minutes." });
    const u = getUser(userId);
    if (!u?.apiKey) return res.status(400).json({ error: "No linked wallet." });
    if (!claimPending(p.id, "running")) return res.status(409).json({ error: `Already ${p.status}.` });

    // idempotency_key = pending id (where the tool supports it), so a retry can never pay twice.
    const schema = (await listTools()).find((t) => t.name === p.tool)?.inputSchema as { properties?: Record<string, unknown> } | undefined;
    const args: Record<string, unknown> = { ...p.args, api_key: u.apiKey, pin };
    if (schema?.properties && "idempotency_key" in schema.properties) args.idempotency_key = p.args.idempotency_key ?? p.id;
    const r = await callTool(p.tool, args);
    finishPending(p.id, r.isError ? "failed" : "done");
    addNote(userId, `Payment ${p.id} ${r.isError ? "FAILED" : "completed"}. AbaPay said: ${r.text}`);
    await notify(u.chat_id, `${r.isError ? "❌ Payment failed" : "✅ Payment sent"}\n\n${r.text.slice(0, 3500)}`);
    res.json({ ok: !r.isError, message: r.text });
  });

  return {
    listen: (port: number) => new Promise<void>((resolve) => app.listen(port, () => resolve())),
    ensureUser: upsertUser,
  };
}
