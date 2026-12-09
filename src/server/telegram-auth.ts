// Verifies Telegram Mini App initData (proves which Telegram user is calling).
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "./config.js";

const MAX_AGE_SECONDS = 60 * 60; // 1 hour

export function verifyInitData(initData: string): { id: number; first_name?: string } | null {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(config.botToken()).digest();
  const expected = createHmac("sha256", secret).update(dataCheckString).digest();
  const given = Buffer.from(hash, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const authDate = Number(params.get("auth_date") ?? "0");
  if (!authDate || Date.now() / 1000 - authDate > MAX_AGE_SECONDS) return null;

  const user = params.get("user");
  if (!user) return null;
  try {
    const parsed = JSON.parse(user);
    return typeof parsed.id === "number" ? parsed : null;
  } catch {
    return null;
  }
}
