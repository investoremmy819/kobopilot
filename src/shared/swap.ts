// Swap CELO -> stablecoin (USD₮ / USDC) on Uniswap v3 (Celo mainnet).
// Shared by KoboPilot's CLI and the users' Mini App wallet (runs in Node or the browser).
// On Celo, CELO is also an ERC-20 at CELO_TOKEN, so it is approved and swapped directly.
import { formatUnits, parseAbi, type Hex, type WalletClient, type Account, type Chain } from "viem";
// Celo-typed public clients don't assign to viem's generic PublicClient type, so accept any client.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PublicClient = any;
import { CELO_TOKENS, type TokenKey } from "./abapay-constants.js";

export const CELO_TOKEN = "0x471EcE3750Da237f93B8E339c536989b8978a438" as const;
export const UNISWAP_QUOTER_V2 = "0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8" as const;
export const UNISWAP_SWAP_ROUTER02 = "0x5615CDAb10dc425a742d643d949a7F474C01abc4" as const;
const FEE_TIERS = [100, 500, 3000, 10000] as const;
/** CELO kept back for network fees when swapping "max". */
export const GAS_RESERVE = 10n ** 18n; // 1 CELO

const quoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)",
]);
const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)",
]);
const erc20Abi = parseAbi([
  "function approve(address spender,uint256 amount) returns (bool)",
  "function allowance(address owner,address spender) view returns (uint256)",
]);

export interface SwapQuote {
  token: TokenKey;
  amountIn: bigint; // CELO, 18 decimals
  amountOut: bigint; // stablecoin, 6 decimals
  minOut: bigint;
  fee: number;
  rate: string; // stablecoin per 1 CELO
}

/** Best quote across Uniswap fee tiers. slippageBps 100 = 1%. */
export async function quoteCeloToStable(
  client: PublicClient,
  token: TokenKey,
  amountIn: bigint,
  slippageBps = 100,
): Promise<SwapQuote> {
  const out = CELO_TOKENS[token];
  let best: { fee: number; amountOut: bigint } | null = null;
  for (const fee of FEE_TIERS) {
    try {
      const { result } = await client.simulateContract({
        address: UNISWAP_QUOTER_V2,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [{ tokenIn: CELO_TOKEN, tokenOut: out.address as Hex, amountIn, fee, sqrtPriceLimitX96: 0n }],
      });
      if (!best || result[0] > best.amountOut) best = { fee, amountOut: result[0] };
    } catch {
      // no pool / no liquidity at this tier
    }
  }
  if (!best || best.amountOut === 0n) throw new Error(`No Uniswap liquidity for CELO -> ${out.symbol} right now.`);
  const minOut = (best.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  const rate = (Number(formatUnits(best.amountOut, out.decimals)) / Number(formatUnits(amountIn, 18))).toFixed(4);
  return { token, amountIn, amountOut: best.amountOut, minOut, fee: best.fee, rate };
}

/** Executes a quote: approve CELO (if needed) then swap. Returns the swap tx hash. */
export async function executeSwap(
  client: PublicClient,
  wallet: WalletClient<any, Chain, Account>,
  q: SwapQuote,
  onStep?: (msg: string) => void,
): Promise<Hex> {
  const me = wallet.account.address;
  const allowance = await client.readContract({ address: CELO_TOKEN, abi: erc20Abi, functionName: "allowance", args: [me, UNISWAP_SWAP_ROUTER02] });
  if (allowance < q.amountIn) {
    onStep?.("1/2 Approving CELO for Uniswap…");
    const h = await wallet.writeContract({ address: CELO_TOKEN, abi: erc20Abi, functionName: "approve", args: [UNISWAP_SWAP_ROUTER02, q.amountIn] });
    await client.waitForTransactionReceipt({ hash: h });
  }
  onStep?.("2/2 Swapping…");
  const hash = await wallet.writeContract({
    address: UNISWAP_SWAP_ROUTER02,
    abi: routerAbi,
    functionName: "exactInputSingle",
    args: [{
      tokenIn: CELO_TOKEN,
      tokenOut: CELO_TOKENS[q.token].address as Hex,
      fee: q.fee,
      recipient: me,
      amountIn: q.amountIn,
      amountOutMinimum: q.minOut,
      sqrtPriceLimitX96: 0n,
    }],
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Swap reverted: ${hash}`);
  return hash;
}
