// AbaPay constants shared by the server and the Mini App.
// Source: github.com/investorphem/AbaPay examples/agent-quickstart.mjs (Celo mainnet).
export const ABAPAY_APP_URL = "https://agents.abapays.com";
export const ABAPAY_MCP_URL = `${ABAPAY_APP_URL}/api/mcp`;

export const CELO_RPC = "https://forno.celo.org";
export const ABAPAY_V4_CELO = "0x5df8aE2B963165b735B18Ca86B1ea448d2AA032C" as const;

export const CELO_TOKENS = {
  USDT: { symbol: "USD₮", address: "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e", decimals: 6 },
  USDC: { symbol: "USDC", address: "0xceba9300f2b948710d2653dd7b07f33a8b32118c", decimals: 6 },
} as const;
export type TokenKey = keyof typeof CELO_TOKENS;

export const LINK_STATEMENT =
  "Link an AI agent or chat account to this wallet, protected by the PIN you chose. It does not move any money by itself.";
export const LINK_RESOURCE = "abapay:action:POST:/api/agent/link";

export const ERC20_ABI = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

export const ABAPAY_V4_ABI = [
  {
    type: "function",
    name: "setSpendingAllowance",
    stateMutability: "nonpayable",
    inputs: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;
