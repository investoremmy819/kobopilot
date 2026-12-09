// npm run self:init  ->  prepares a Self Agent ID registration for KoboPilot's
// EXISTING wallet (SELF_AGENT_PRIVATE_KEY). The official `self-agent register init`
// always generates a brand-new key, so this builds the same session file with ours.
// Then use the official CLI:  self-agent register open / wait  --session .self/session.json
//
// Mode "wallet-free": KoboPilot's own key owns its Self Agent ID NFT; a human
// (you) proves they are real and unique by scanning a passport/ID in the Self app.
import "dotenv/config";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { buildWalletFreeRegisterUserDataAscii, NETWORKS, signRegistrationChallenge } from "@selfxyz/agent-sdk";

const key = process.env.SELF_AGENT_PRIVATE_KEY;
if (!key) {
  console.error("No KoboPilot wallet. Run `npm run agent-wallet create` first.");
  process.exit(1);
}
const pk = key.startsWith("0x") ? key : `0x${key}`;
const agentAddress = privateKeyToAccount(pk as `0x${string}`).address;
const network = process.argv.includes("--testnet") ? "testnet" : "mainnet";
const net = NETWORKS[network];
const chainId = network === "mainnet" ? 42220 : 11142220;
const disclosures = { minimumAge: 0 as const, ofac: false, nationality: false, name: false, date_of_birth: false, gender: false, issuing_state: false };

const signed = await signRegistrationChallenge(pk, {
  humanIdentifier: agentAddress,
  chainId,
  registryAddress: net.registryAddress,
  nonce: 0, // first registration of this agent key
});
const signature = { r: signed.r, s: signed.s, v: signed.v };
const userDefinedData = buildWalletFreeRegisterUserDataAscii({ agentAddress, signature, disclosures });

const now = new Date();
const session = {
  version: 1,
  operation: "register",
  sessionId: randomBytes(16).toString("hex"),
  createdAt: now.toISOString(),
  expiresAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
  mode: "wallet-free",
  disclosures,
  network: {
    chainId,
    registryAddress: net.registryAddress,
    rpcUrl: net.rpcUrl,
    endpointType: network === "mainnet" ? "celo" : "staging_celo",
    appUrl: "https://agent-api.self.xyz",
    appName: "Self Agent ID",
    scope: "self-agent-id",
  },
  registration: { humanIdentifier: agentAddress, agentAddress, userDefinedData, challengeHash: signed.messageHash, signature },
  state: { stage: "initialized", updatedAt: now.toISOString() },
  // No secrets stored: the key stays only in .env.
};
fs.mkdirSync(".self", { recursive: true });
fs.writeFileSync(".self/session.json", JSON.stringify(session, null, 2));
console.log(`✓ Self registration session ready for KoboPilot (${agentAddress}) on ${network}.`);
console.log("  It expires in 30 minutes. Next:");
console.log("  npx self-agent register open --session .self/session.json");
console.log("  npx self-agent register wait --session .self/session.json --timeout-seconds 1800");
