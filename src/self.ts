// Self Agent ID helpers. KoboPilot signs every request to AbaPay with its own
// key so AbaPay can look it up in the SelfAgentRegistry on Celo and treat it as
// a human-backed (verified) agent.
import { SelfAgent } from "@selfxyz/agent-sdk";

// From docs.celo.org/build-on-celo/build-with-ai/self-agent-id
export const SELF_NETWORKS = {
  mainnet: {
    chainId: 42220,
    registryAddress: "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944",
    rpcUrl: "https://forno.celo.org",
  },
  testnet: {
    chainId: 11142220,
    registryAddress: "0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379",
    rpcUrl: "https://forno.celo-sepolia.celo-testnet.org",
  },
} as const;

export function makeSelfAgent(): SelfAgent | null {
  const privateKey = process.env.SELF_AGENT_PRIVATE_KEY;
  if (!privateKey) return null;
  const network = process.env.SELF_NETWORK === "testnet" ? "testnet" : "mainnet";
  if (network === "testnet") {
    return new SelfAgent({ privateKey, network: "testnet" });
  }
  const { registryAddress, rpcUrl } = SELF_NETWORKS.mainnet;
  return new SelfAgent({ privateKey, registryAddress, rpcUrl });
}

/** A fetch() that adds the three x-self-agent-* signed headers. */
export function selfSignedFetch(agent: SelfAgent) {
  return (url: string | URL, init?: RequestInit) => agent.fetch(url.toString(), init);
}
