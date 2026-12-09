// npm run register  ->  registers KoboPilot on the ERC-8004 Identity Registry (Celo mainnet).
// Explorers such as 8004scan / AgentScan index this registry automatically.
//
// If AGENT_URI is empty, the registration file (and logo) are stored fully
// ON-CHAIN as a data: URI, so no website hosting is needed:
//   tx 1: register(dataURI)            -> mints the agent NFT, returns agentId
//   tx 2: setAgentURI(agentId, ...)    -> same file, now including its own agentId
// The owner wallet is OWNER_PRIVATE_KEY, or KoboPilot's own wallet if that is empty.
import "dotenv/config";
import fs from "node:fs";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createPublicClient, createWalletClient, formatEther, http, parseAbi, parseEventLogs, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";

const IDENTITY_REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"; // same on Celo & Base
const REGISTRY_CAIP = `eip155:42220:${IDENTITY_REGISTRY}`;
const abi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

const toHex = (k: string) => (k.startsWith("0x") ? k : `0x${k}`) as Hex;
const ownerKey = process.env.OWNER_PRIVATE_KEY || process.env.SELF_AGENT_PRIVATE_KEY;
const agentKey = process.env.SELF_AGENT_PRIVATE_KEY;
if (!ownerKey || !agentKey) {
  console.error("Run `npm run agent-wallet create` first (or set OWNER_PRIVATE_KEY).");
  process.exit(1);
}
const owner = privateKeyToAccount(toHex(ownerKey));
const agentAddress = privateKeyToAccount(toHex(agentKey)).address;

function buildFile(agentId: number | null): string {
  const file = JSON.parse(fs.readFileSync("registration/kobopilot.json", "utf8"));
  if (String(file.image ?? "").includes("REPLACE")) {
    const svg = fs.readFileSync("registration/kobopilot-logo.svg");
    file.image = `data:image/svg+xml;base64,${svg.toString("base64")}`;
  }
  for (const s of file.services ?? []) if (s.name === "agentWallet") s.endpoint = `eip155:42220:${agentAddress}`;
  file.registrations = agentId === null ? [] : [{ agentId, agentRegistry: REGISTRY_CAIP }];
  file.active = true;
  return JSON.stringify(file);
}
const dataUri = (agentId: number | null) =>
  `data:application/json;base64,${Buffer.from(buildFile(agentId), "utf8").toString("base64")}`;

const publicClient = createPublicClient({ chain: celo, transport: http("https://forno.celo.org") });
const wallet = createWalletClient({ account: owner, chain: celo, transport: http("https://forno.celo.org") });
const hosted = process.env.AGENT_URI;

const balance = await publicClient.getBalance({ address: owner.address });
console.log(`Owner wallet:  ${owner.address}  (${formatEther(balance)} CELO)`);
console.log(`Agent wallet:  ${agentAddress}`);
console.log(`Registry:      ${IDENTITY_REGISTRY} (Celo mainnet)`);
console.log(`Agent URI:     ${hosted || "fully on-chain data: URI (2 transactions)"}`);
if (balance === 0n) {
  console.error("\nThe owner wallet has no CELO for fees. Fund it first.");
  process.exit(1);
}

const autoYes = process.argv.includes("--yes");
if (!autoYes) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  const ok = (await rl.question('Send the registration transaction(s)? Type "yes": ')).trim().toLowerCase();
  rl.close();
  if (ok !== "yes") process.exit(0);
}

const h1 = await wallet.writeContract({ address: IDENTITY_REGISTRY, abi, functionName: "register", args: [hosted || dataUri(null)] });
console.log(`register:     https://celoscan.io/tx/${h1}`);
const receipt = await publicClient.waitForTransactionReceipt({ hash: h1 });
const [event] = parseEventLogs({ abi, logs: receipt.logs, eventName: "Registered" });
if (!event) throw new Error("No Registered event found in the receipt.");
const agentId = Number(event.args.agentId);
console.log(`\n✓ Registered. agentId = ${agentId}`);

if (!hosted) {
  const h2 = await wallet.writeContract({ address: IDENTITY_REGISTRY, abi, functionName: "setAgentURI", args: [BigInt(agentId), dataUri(agentId)] });
  console.log(`setAgentURI:  https://celoscan.io/tx/${h2}`);
  await publicClient.waitForTransactionReceipt({ hash: h2 });
  console.log("✓ Registration file updated with its agentId.");
}

// Remember the id locally.
const env = fs.readFileSync(".env", "utf8");
fs.writeFileSync(".env", /^ERC8004_AGENT_ID=.*$/m.test(env) ? env.replace(/^ERC8004_AGENT_ID=.*$/m, `ERC8004_AGENT_ID=${agentId}`) : `${env.trimEnd()}\nERC8004_AGENT_ID=${agentId}\n`);
console.log(`\nView: https://8004scan.io/agents/celo/${agentId}`);
console.log("agentId saved to .env as ERC8004_AGENT_ID.");
