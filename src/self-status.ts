// npm run self:status  ->  shows KoboPilot's agent address and whether it is
// registered (human-verified) in the Self Agent registry.
import "dotenv/config";
import { privateKeyToAccount } from "viem/accounts";
import { makeSelfAgent } from "./self.js";

const agent = makeSelfAgent();
if (!agent) {
  console.error("Set SELF_AGENT_PRIVATE_KEY in .env first.");
  process.exit(1);
}
const key = process.env.SELF_AGENT_PRIVATE_KEY!;
const address = privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as `0x${string}`).address;
console.log("Agent address:", address);
const registered = await agent.isRegistered();
console.log("Registered with Self:", registered);
if (registered) {
  console.log("✓ KoboPilot is a human-verified Self agent. Requests to AbaPay are signed with this identity.");
} else {
  console.log("Not verified yet - see README, section 'Verify the agent wallet with Self'.");
}
