# KoboPilot

**Pay Nigerian bills by chatting, from a wallet only you control.**

KoboPilot is an AI agent built on Claude that anyone can use on **Telegram**:

1. **Create a wallet.** A self-custody stablecoin wallet on Celo is generated *on the user's phone*, inside KoboPilot's Telegram Mini App. KoboPilot's server never sees the private key.
2. **Fund it.** The user sends USDT or USDC (plus about 0.1 CELO for fees) on Celo to their address, shown with a QR code.
3. **Set a spending limit.** The AbaPay smart contract enforces it on-chain.
4. **Transact by chatting.** Airtime, data, electricity, cable TV, school fees, scheduled and batch payments, all through [AbaPay](https://agents.abapays.com). Every payment is approved with the user's own 6-digit PIN.

KoboPilot also has **its own wallet**, which is its agent identity. It's verified with Self Agent ID and listed on ERC-8004.

## Live identity

| | |
|---|---|
| Agent wallet (Celo) | `0x0158b9CDB6E739263DD87a685Da4FbeFe469A89f` |
| ERC-8004 agentId | [10343 on Celo](https://8004scan.io/agents/celo/10343) |
| Self Agent ID | 316 (Celo mainnet, human-verified) |
| First payment | ₦100 Glo airtime via AbaPay ([tx](https://celoscan.io/tx/0xbc201a6ae797b3be79682b4bd3b1625fa175b569f271318a3147bcc89b0fa2a4)) |

## Registry listing (copy-paste)

| Field | Value |
|---|---|
| Name | KoboPilot |
| Tagline | Pay Nigerian bills by chatting, from a wallet only you control. |
| Short description (≤160 chars) | Telegram AI agent that creates self-custody stablecoin wallets and pays Nigerian bills via AbaPay on Celo, with PIN approval on every payment. |
| Category | Payments / Finance |
| Chains | Celo |
| Tags | payments, bills, nigeria, stablecoin, celo, wallet, self-custody, telegram, mcp, abapay, self-verified |

The long description is in [registration/kobopilot.json](registration/kobopilot.json).

## How it keeps money safe

| What | Where it lives |
|---|---|
| User's private key | Only on the user's phone (Telegram SecureStorage, or browser storage if that isn't available) and in the user's own backup |
| User's PIN | Typed for each payment, passed once to AbaPay, never stored |
| User's AbaPay API key | KoboPilot's database, encrypted with `MASTER_KEY`. It can't spend without the PIN, and never beyond the on-chain limit |
| KoboPilot's own key | Your `.env` file |

The AI model never sees keys or PINs. Money-moving requests become an **Approve with PIN** button, and each request can be approved only once. Payments use an idempotency key so they can't be sent twice, and amounts over `MAX_NGN_PER_PAYMENT` are refused.

---

## 1. Install (done)

Node.js and all packages are already installed. After any change to the code, run `npm install` again only if `package.json` changed.

## 2. Create KoboPilot's own wallet

```powershell
npm run agent-wallet create
```
This creates the key and saves it in `.env`. **Back up `.env` offline.** Then send about 0.1 CELO and a few USDT to the address it prints, and continue:

```powershell
npm run agent-wallet info
```
```powershell
npm run agent-wallet link
```
`link` asks you to pick a PIN and saves KoboPilot's AbaPay API key into `.env`.

```powershell
npm run agent-wallet limit 5
```
This lets AbaPay spend up to 5 USDT from KoboPilot's wallet.

Short on stablecoins? Swap CELO on Uniswap; it shows a quote and asks for `yes`:
```powershell
npm run agent-wallet swap 25 USDT
```
Telegram users get the same swap in their wallet screen.

## 3. Verify KoboPilot's wallet with Self

The wallet you just created is also KoboPilot's Self Agent ID key (`SELF_AGENT_PRIVATE_KEY`).

1. Install the **Self app** on your phone (https://self.xyz) and scan your passport or national ID.
2. Run these and follow the prompts. Pick network **mainnet** and mode **linked** or **wallet-free**, then scan the QR code with the Self app:
   ```powershell
   npx -p @selfxyz/agent-sdk self-agent register init
   ```
   ```powershell
   npx -p @selfxyz/agent-sdk self-agent register open
   ```
   ```powershell
   npx -p @selfxyz/agent-sdk self-agent register wait
   ```
3. Check that it worked:
   ```powershell
   npm run self:status
   ```

Once verified, every request KoboPilot sends to AbaPay is signed as a verified agent. That covers requests made for all users.

## 4. Launch the Telegram bot

1. In Telegram, message **@BotFather**, send `/newbot`, name it **KoboPilot**, and copy the token into `TELEGRAM_BOT_TOKEN` in `.env`.
2. **Give the server a public HTTPS address.** Telegram Mini Apps need one. For testing on this PC, use a free Cloudflare tunnel:
   ```powershell
   winget install --id Cloudflare.cloudflared
   ```
   ```powershell
   cloudflared tunnel --url http://localhost:3000
   ```
   Put the `https://….trycloudflare.com` URL it prints into `PUBLIC_URL` in `.env`. The URL changes each time you restart the tunnel. For real users, host on a server (Render, Railway, a VPS) and use its URL.
3. Make sure Claude credentials are set: `ANTHROPIC_API_KEY` in `.env`, or `ant auth login`.
4. Start the bot:
   ```powershell
   npm run bot
   ```
5. In Telegram, open your bot and send `/start` → **Create my wallet**.

Bot commands: `/wallet` (create, fund, set limit, back up), `/fund` (address and instructions), `/help`, `/reset`.

## 5. Register on ERC-8004 (AgentScan / 8004scan)

1. In [registration/kobopilot.json](registration/kobopilot.json), set `image` to your logo URL. Set `agentWallet` to KoboPilot's address from `npm run agent-wallet info`.
2. Host the file at a public URL you can update later, and put that URL in `AGENT_URI`.
3. Put the wallet that will own the agent NFT in `OWNER_PRIVATE_KEY` and fund it with a little CELO. Then run:
   ```powershell
   npm run register
   ```
4. Copy the printed `agentId` into the JSON (`registrations[0].agentId`) and into `ERC8004_AGENT_ID` in `.env`. Set `"active": true` and re-upload the file.

## Other commands

- `npm start`: the original single-user terminal version of KoboPilot. It uses KoboPilot's own wallet.
- `npm run typecheck`: checks that the code compiles.

## Before you open it to the public

- **Legal:** KoboPilot is non-custodial: users hold their own keys. But you are running a payments service in Nigeria. Get advice on SEC Nigeria and CBN rules, and publish terms and a privacy notice.
- **Back up `MASTER_KEY` and the database (`kobopilot.db`).** If you lose either, every user has to reconnect their wallet. Their money stays safe either way.
- **Users must back up their secret key.** If they lose their phone without a backup, their funds are gone, and nobody can recover them.
- Start with small spending limits and a low `MAX_NGN_PER_PAYMENT`.
