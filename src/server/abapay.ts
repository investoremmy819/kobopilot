// Talks to AbaPay: one shared MCP connection for everyone (each call carries the
// caller's own api_key), plus the wallet-link endpoints used during onboarding.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { ABAPAY_APP_URL, ABAPAY_MCP_URL, CELO_TOKENS, type TokenKey } from "../shared/abapay-constants.js";
import { makeSelfAgent, selfSignedFetch } from "../self.js";
import { config } from "./config.js";

const agentHeaders = (): Record<string, string> => ({
  "X-Agent-Name": "KoboPilot",
  ...(config.agentId ? { "X-Agent-Id": config.agentId } : {}),
});

let client: Client | null = null;
let toolCache: Tool[] | null = null;

export async function mcp(): Promise<Client> {
  if (client) return client;
  const selfAgent = makeSelfAgent(); // KoboPilot's own key -> requests signed as a verified agent
  const transport = new StreamableHTTPClientTransport(new URL(ABAPAY_MCP_URL), {
    requestInit: { headers: agentHeaders() },
    ...(selfAgent ? { fetch: selfSignedFetch(selfAgent) } : {}),
  });
  const c = new Client({ name: "kobopilot", version: "0.2.0" });
  await c.connect(transport);
  client = c;
  return c;
}

export async function listTools(): Promise<Tool[]> {
  if (!toolCache) toolCache = (await (await mcp()).listTools()).tools;
  return toolCache;
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const first = await callToolOnce(name, args);
  // One retry on a network error (slow/flaky connections). Payments carry an
  // idempotency_key, so a retry can never pay twice.
  if (first.isError && first.text.startsWith("AbaPay call failed")) return callToolOnce(name, args);
  return first;
}

async function callToolOnce(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  try {
    const res = await (await mcp()).callTool({ name, arguments: args });
    // Keep text only; AbaPay also returns a receipt image, which would flood the chat as base64.
    const text = (res.content as Array<{ type: string; text?: string }>)
      .map((c) => (c.type === "text" ? c.text : c.type === "image" ? "" : `[${c.type} content]`))
      .filter(Boolean)
      .join("\n");
    return { text: text || "(empty result)", isError: Boolean(res.isError) };
  } catch (err) {
    client = null; // reconnect next time
    return { text: `AbaPay call failed: ${(err as Error).message}`, isError: true };
  }
}

export async function fetchNonce(): Promise<string> {
  const res = await fetch(`${ABAPAY_APP_URL}/api/auth/nonce?purpose=action`);
  const data = (await res.json()) as { nonce?: string };
  if (!data.nonce) throw new Error("AbaPay did not return a nonce");
  return data.nonce;
}

/** Forwards a wallet-signed SIWE link request to AbaPay; returns the new api_key. */
export async function linkWallet(input: {
  address: string;
  siweMessage: string;
  signature: string;
  pin: string;
  token: TokenKey;
}): Promise<string> {
  if (!/^\d{6}$/.test(input.pin)) throw new Error("PIN must be exactly 6 digits.");
  const res = await fetch(`${ABAPAY_APP_URL}/api/agent/link`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-wallet-address": input.address,
      "x-wallet-signature": input.signature,
      "x-wallet-siwe": Buffer.from(input.siweMessage, "utf8").toString("base64"),
      ...agentHeaders(),
    },
    body: JSON.stringify({
      wallet_address: input.address,
      channel: "MCP",
      pin: input.pin,
      approved_chain: "CELO",
      approved_token: CELO_TOKENS[input.token].symbol,
      mcp_key_label: "KoboPilot",
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { success?: boolean; api_key?: string; message?: string };
  if (!data.success || !data.api_key) throw new Error(data.message ?? `Link failed (HTTP ${res.status})`);
  return data.api_key;
}
