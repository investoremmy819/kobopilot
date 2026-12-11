// KoboPilot's OWN wallet (the agent's identity wallet, also used for Self Agent ID
// and as agentWallet in the ERC-8004 registration).
//
//   npm run agent-wallet create        -> makes a new key, saves it to .env
//   npm run agent-wallet info          -> address + balances
//   npm run agent-wallet link          -> links it to AbaPay (asks for a PIN), saves API key
//   npm run agent-wallet limit 10      -> sets an on-chain spending limit of 10 tokens
import "dotenv/config";
import fs from "node:fs";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createPublicClient, createWalletClient, formatUnits, http, parseUnits, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { createSiweMessage } from "viem/siwe";
import {
  ABAPAY_APP_URL, ABAPAY_V4_ABI, ABAPAY_V4_CELO, CELO_RPC, CELO_TOKENS, ERC20_ABI, LINK_RESOURCE, LINK_STATEMENT, type TokenKey,
} from "./shared/abapay-constants.js";
import { executeSwap, GAS_RESERVE, quoteCeloToStable } from "./shared/swap.js";

const ENV_FILE = ".env";
const KEY_VAR = "SELF_AGENT_PRIVATE_KEY";
const tokenKey: TokenKey = process.env.AGENT_TOKEN === "USDC" ? "USDC" : "USDT";
const token = CELO_TOKENS[tokenKey];
const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC) });

function setEnv(name: string, value: string) {
  const text = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8") : "";
  const re = new RegExp(`^${name}=.*$`, "m");
  fs.writeFileSync(ENV_FILE, re.test(text) ? text.replace(re, `${name}=${value}`) : `${text.trimEnd()}\n${name}=${value}\n`);
}

function account() {
  const key = process.env[KEY_VAR];
  if (!key) {
    console.error(`No agent wallet yet. Run: npm run agent-wallet create`);
    process.exit(1);
  }
  return privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex);
}

async function ask(q: string) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  const a = (await rl.question(q)).trim();
  rl.close();
  return a;
}

/** Like ask(), but shows * instead of what you type (for PINs). */
function askHidden(q: string): Promise<string> {
  return new Promise((resolve) => {
    stdout.write(q);
    let value = "";
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    const onData = (buf: Buffer) => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode?.(wasRaw ?? false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          return resolve(value.trim());
        }
        if (ch === "\u0003") process.exit(130); // Ctrl+C
        if (ch === "\u007f" || ch === "\b") {
          if (value.length) {
            value = value.slice(0, -1);
            stdout.write("\b \b");
          }
        } else {
          value += ch;
          stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

async function create() {
  if (process.env[KEY_VAR]) {
    console.log(`KoboPilot already has a wallet: ${account().address}`);
    console.log("(Delete SELF_AGENT_PRIVATE_KEY from .env first if you really want a new one. Back up the old key!)");
    return;
  }
  const pk = generatePrivateKey();
  setEnv(KEY_VAR, pk);
  console.log(`✓ KoboPilot's wallet created: ${privateKeyToAccount(pk).address}`);
  console.log(`  The private key is saved in .env as ${KEY_VAR}. Back up .env somewhere safe and offline.`);
  console.log(`  Fund it with ${token.symbol} + ~0.1 CELO on the Celo network, then run: npm run agent-wallet link`);
}

async function info() {
  const a = account();
  const [bal, gas] = await Promise.all([
    publicClient.readContract({ address: token.address as Hex, abi: ERC20_ABI, functionName: "balanceOf", args: [a.address] }),
    publicClient.getBalance({ address: a.address }),
  ]);
  console.log(`Address: ${a.address}`);
  console.log(`${token.symbol}:   ${formatUnits(bal, token.decimals)}`);
  console.log(`CELO:    ${formatUnits(gas, 18)}`);
  console.log(`Linked to AbaPay: ${process.env.ABAPAY_API_KEY ? "yes" : "no"}`);
}

async function link() {
  const a = account();
  if (process.env.ABAPAY_API_KEY) {
    const again = await ask("ABAPAY_API_KEY is already set. Mint a new key anyway? (yes/no) ");
    if (again !== "yes") return;
  }
  const pin = await askHidden("Choose a 6-digit AbaPay PIN for KoboPilot's wallet: ");
  if (!/^\d{6}$/.test(pin)) throw new Error("PIN must be exactly 6 digits.");

  const nonceRes = (await (await fetch(`${ABAPAY_APP_URL}/api/auth/nonce?purpose=action`)).json()) as { nonce?: string };
  if (!nonceRes.nonce) throw new Error("AbaPay did not return a nonce");
  const now = new Date();
  const message = createSiweMessage({
    domain: new URL(ABAPAY_APP_URL).host,
    uri: ABAPAY_APP_URL,
    address: a.address,
    chainId: celo.id,
    nonce: nonceRes.nonce,
    version: "1",
    issuedAt: now,
    expirationTime: new Date(now.getTime() + 5 * 60_000),
    statement: LINK_STATEMENT,
    resources: [LINK_RESOURCE],
  });
  const signature = await a.signMessage({ message });
  const res = await fetch(`${ABAPAY_APP_URL}/api/agent/link`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-wallet-address": a.address,
      "x-wallet-signature": signature,
      "x-wallet-siwe": Buffer.from(message, "utf8").toString("base64"),
      "X-Agent-Name": "KoboPilot",
    },
    body: JSON.stringify({
      wallet_address: a.address,
      channel: "MCP",
      pin,
      approved_chain: "CELO",
      approved_token: token.symbol,
      mcp_key_label: "KoboPilot-agent",
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { success?: boolean; api_key?: string; message?: string };
  if (!data.success || !data.api_key) throw new Error(`Link failed: ${data.message ?? res.status}`);
  setEnv("ABAPAY_API_KEY", data.api_key);
  setEnv("ABAPAY_PIN", pin);
  console.log("✓ Linked to AbaPay. API key and PIN saved to .env (shown once by AbaPay, so keep .env backed up).");
  console.log("  Next: npm run agent-wallet limit 5   (sets how much AbaPay may spend from this wallet)");
}

async function limit(amountHuman: string | undefined) {
  if (!amountHuman || isNaN(Number(amountHuman))) throw new Error("Usage: npm run agent-wallet limit <amount>, e.g. limit 5");
  const a = account();
  const amount = parseUnits(amountHuman, token.decimals);
  const ok = await ask(`Allow AbaPay to spend up to ${amountHuman} ${token.symbol} from ${a.address}? This sends 2 transactions (needs CELO for fees). Type "yes": `);
  if (ok !== "yes") return;
  const wallet = createWalletClient({ account: a, chain: celo, transport: http(CELO_RPC) });
  const h1 = await wallet.writeContract({ address: token.address as Hex, abi: ERC20_ABI, functionName: "approve", args: [ABAPAY_V4_CELO, amount] });
  console.log(`approve:              https://celoscan.io/tx/${h1}`);
  await publicClient.waitForTransactionReceipt({ hash: h1 });
  const h2 = await wallet.writeContract({ address: ABAPAY_V4_CELO, abi: ABAPAY_V4_ABI, functionName: "setSpendingAllowance", args: [token.address as Hex, amount] });
  console.log(`setSpendingAllowance: https://celoscan.io/tx/${h2}`);
  await publicClient.waitForTransactionReceipt({ hash: h2 });
  console.log(`✓ Spending limit set to ${amountHuman} ${token.symbol}.`);
}

async function swap(amountArg: string | undefined, tokenArg: string | undefined) {
  if (!amountArg) throw new Error('Usage: npm run agent-wallet swap <CELO amount | max> [USDT|USDC], e.g. swap 25 USDT');
  const a = account();
  const target: TokenKey = (tokenArg ?? tokenKey).toUpperCase() === "USDC" ? "USDC" : "USDT";
  const out = CELO_TOKENS[target];
  const celoBal = await publicClient.getBalance({ address: a.address });
  const amountIn = amountArg === "max" ? celoBal - GAS_RESERVE : parseUnits(amountArg, 18);
  if (amountIn <= 0n) throw new Error("Not enough CELO (1 CELO is kept back for fees).");
  if (amountIn + GAS_RESERVE / 10n > celoBal) throw new Error(`You have ${formatUnits(celoBal, 18)} CELO; keep some for fees.`);

  const q = await quoteCeloToStable(publicClient, target, amountIn);
  console.log(`\nSwap on Uniswap v3 (Celo), pool fee ${q.fee / 10_000}%:`);
  console.log(`  You pay:        ${formatUnits(amountIn, 18)} CELO`);
  console.log(`  You get about:  ${formatUnits(q.amountOut, out.decimals)} ${out.symbol}   (1 CELO ≈ ${q.rate} ${out.symbol})`);
  console.log(`  Minimum (1% slippage): ${formatUnits(q.minOut, out.decimals)} ${out.symbol}`);
  const ok = await ask('\nThis is a real, irreversible trade. Type "yes" to swap: ');
  if (ok !== "yes") return console.log("Cancelled.");
  const wallet = createWalletClient({ account: a, chain: celo, transport: http(CELO_RPC) });
  const hash = await executeSwap(publicClient, wallet, q, (m) => console.log(m));
  console.log(`✓ Swapped. https://celoscan.io/tx/${hash}`);
  await info();
}

// Withdraw to a Nigerian bank account via AbaPay's pay_bank_transfer (Self-verified agents only).
// Everything sensitive (account number, PIN) is typed by the human at the prompt.
async function withdraw() {
  if (!process.env.ABAPAY_API_KEY) throw new Error("Link the wallet first: npm run agent-wallet link");
  const { callTool } = await import("./server/abapay.js");
  const { randomUUID } = await import("node:crypto");

  const search = await ask("Bank name (e.g. opay, access, gtbank, kuda): ");
  const banks = await callTool("list_banks", { search });
  if (banks.isError) throw new Error(banks.text);
  console.log(`\n${banks.text}\n`);
  const bank_code = await ask("Bank code from the list above: ");
  const account_number = await ask("10-digit account number: ");
  if (!/^\d{10}$/.test(account_number)) throw new Error("Account number must be 10 digits.");
  const amountStr = await ask("Amount in naira (whole naira, at least 100): ");
  const amount_ngn = Number(amountStr);
  if (!Number.isInteger(amount_ngn) || amount_ngn < 100) throw new Error("Amount must be a whole number of naira, at least 100.");

  console.log("\n──────── BANK WITHDRAWAL ────────");
  console.log(`Bank code:      ${bank_code}`);
  console.log(`Account number: ${account_number}`);
  console.log(`Amount:         ₦${amount_ngn.toLocaleString("en-NG")}  (paid in ${token.symbol} from ${account().address})`);
  console.log("AbaPay checks the account name before any money moves and shows it in the result.");
  const ok = await ask('Real money will be sent. Type "yes" to continue: ');
  if (ok !== "yes") return console.log("Cancelled.");
  const pin = await askHidden("AbaPay PIN: ");

  const r = await callTool("pay_bank_transfer", {
    api_key: process.env.ABAPAY_API_KEY,
    pin,
    idempotency_key: randomUUID(),
    bank_code,
    account_number,
    amount_ngn,
    chain: "CELO",
    token: token.symbol,
  });
  console.log(`\n${r.isError ? "✗ Withdrawal failed" : "✓ Withdrawal submitted"}\n${r.text}`);
  const ref = r.text.match(/reference[^A-Za-z0-9]*([A-Za-z0-9_-]{8,})/i)?.[1];
  if (!r.isError && ref) {
    const s = await callTool("get_payment_status", { api_key: process.env.ABAPAY_API_KEY, reference: ref });
    console.log(`\nStatus:\n${s.text}`);
  }
}

const [cmd, arg, arg2] = process.argv.slice(2);
const commands: Record<string, () => Promise<void>> = {
  create, info, link, limit: () => limit(arg), swap: () => swap(arg, arg2), withdraw,
};
const run = commands[cmd ?? ""];
if (!run) {
  console.log("Usage: npm run agent-wallet <create|info|link|limit <amount>|swap <CELO|max> [USDT|USDC]|withdraw>");
  process.exit(1);
}
run().catch((e) => {
  console.error("✗", (e as Error).message);
  process.exit(1);
});
