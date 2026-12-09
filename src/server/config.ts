import "dotenv/config";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in .env (see .env.example)`);
  return v;
}

export const config = {
  botToken: () => required("TELEGRAM_BOT_TOKEN"),
  // Public HTTPS URL where this server is reachable (needed for the Mini App).
  publicUrl: () => required("PUBLIC_URL").replace(/\/$/, ""),
  port: Number(process.env.PORT ?? "3000"),
  // 32-byte hex secret used to encrypt users' AbaPay API keys at rest.
  masterKey: () => required("MASTER_KEY"),
  dbPath: process.env.DB_PATH ?? "kobopilot.db",
  model: "claude-opus-5-5",
  maxNgnPerPayment: Number(process.env.MAX_NGN_PER_PAYMENT ?? "20000"),
  // Optional ERC-8004 id once registered; sent to AbaPay as X-Agent-Id.
  agentId: process.env.ERC8004_AGENT_ID ?? "",
};
