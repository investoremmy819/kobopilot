// KoboPilot Mini App (runs inside Telegram, on the user's phone).
// The wallet's private key is generated and stored HERE and is never sent to
// the KoboPilot server. Only signatures, the address and (once) the PIN are sent.
import { createPublicClient, createWalletClient, formatUnits, http, parseUnits, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { createSiweMessage } from "viem/siwe";
import QRCode from "qrcode";
import {
  ABAPAY_APP_URL, ABAPAY_V4_ABI, ABAPAY_V4_CELO, CELO_RPC, CELO_TOKENS, ERC20_ABI, LINK_RESOURCE, LINK_STATEMENT, type TokenKey,
} from "../src/shared/abapay-constants.js";
import { executeSwap, GAS_RESERVE, quoteCeloToStable, type SwapQuote } from "../src/shared/swap.js";

// ---------- Telegram + API helpers ----------
declare global {
  interface Window { Telegram: { WebApp: any } }
}
const tg = window.Telegram.WebApp;
tg.ready();
tg.expand();

async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "x-telegram-init-data": tg.initData },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

// ---------- Key storage on this device ----------
// Prefers Telegram SecureStorage (iOS Keychain / Android Keystore); falls back to localStorage.
const KEY_NAME = "kobopilot_wallet_key";
const secure = tg.SecureStorage && tg.isVersionAtLeast?.("9.0") ? tg.SecureStorage : null;

function storeKey(pk: string): Promise<void> {
  if (!secure) {
    localStorage.setItem(KEY_NAME, pk);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) =>
    secure.setItem(KEY_NAME, pk, (err: unknown) => (err ? reject(new Error(String(err))) : resolve())),
  );
}
function loadKey(): Promise<Hex | null> {
  if (!secure) return Promise.resolve((localStorage.getItem(KEY_NAME) as Hex) || null);
  return new Promise((resolve) => secure.getItem(KEY_NAME, (err: unknown, v: string | null) => resolve(err ? null : ((v as Hex) || null))));
}
function removeKey(): Promise<void> {
  localStorage.removeItem(KEY_NAME);
  if (!secure) return Promise.resolve();
  return new Promise((resolve) => secure.removeItem(KEY_NAME, () => resolve()));
}

// ---------- Chain clients ----------
const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC) });

// ---------- Tiny render helpers ----------
const app = document.getElementById("app")!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function render(html: string) {
  app.innerHTML = html;
}
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function setMsg(id: string, text: string, ok = false) {
  const el = $(id);
  if (el) {
    el.className = ok ? "ok" : "error";
    el.textContent = text;
  }
}
async function busy(btn: HTMLButtonElement, label: string, fn: () => Promise<void>) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

// ---------- Screens ----------
async function main() {
  if (!tg.initData) {
    render(`<h1>KoboPilot</h1><p>Please open this page from the KoboPilot bot in Telegram.</p>`);
    return;
  }
  const payId = new URLSearchParams(location.search).get("pay");
  if (payId) return approveScreen(payId);
  return walletHome();
}

async function walletHome() {
  const me = await api<{ linked: boolean; wallet: string | null; token: TokenKey }>("/api/me");
  const pk = await loadKey();
  const local = pk ? privateKeyToAccount(pk) : null;

  if (!me.linked && !local) return welcomeScreen();
  if (!me.linked && local) return linkScreen(pk!);
  if (me.linked && local && local.address.toLowerCase() !== me.wallet!.toLowerCase()) {
    render(`<h1>Wallet mismatch</h1>
      <div class="card"><p>The key on this phone is for <span class="mono">${local.address}</span>, but your KoboPilot account is linked to <span class="mono">${esc(me.wallet!)}</span>.</p></div>
      <button id="relink">Link this phone's wallet instead</button>
      <button class="secondary" id="rm">Remove key from this phone</button>`);
    $("relink").onclick = () => linkScreen(pk!);
    $("rm").onclick = async () => {
      await removeKey();
      walletHome();
    };
    return;
  }
  return dashboard(me.wallet!, me.token, pk);
}

function welcomeScreen() {
  render(`<h1>✨ Your KoboPilot wallet</h1>
    <div class="card">
      <p>KoboPilot creates a stablecoin wallet on the Celo network, right here on your phone.</p>
      <p class="hint">Only you hold the secret key. KoboPilot can never move your money without your PIN, and only up to the limit you set.</p>
    </div>
    <button id="create">Create a new wallet</button>
    <button class="secondary" id="import">I already have a wallet key</button>`);
  $("create").onclick = () => backupScreen(generatePrivateKey());
  $("import").onclick = importScreen;
}

function importScreen() {
  render(`<h1>Import wallet</h1>
    <div class="card"><p class="hint">Paste the private key (starts with 0x, 66 characters). It stays on this phone.</p>
    <input id="pk" type="password" placeholder="0x…" autocomplete="off" /></div>
    <button id="go">Import</button><button class="secondary" id="back">Back</button><div id="msg"></div>`);
  $("back").onclick = welcomeScreen;
  $("go").onclick = async () => {
    const v = $<HTMLInputElement>("pk").value.trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(v)) return setMsg("msg", "That doesn't look like a private key.");
    await storeKey(v);
    linkScreen(v as Hex);
  };
}

function backupScreen(pk: Hex) {
  const addr = privateKeyToAccount(pk).address;
  render(`<h1>🔐 Back up your key</h1>
    <div class="warn">Write this key down or save it in a password manager <b>now</b>. If you lose this phone or clear Telegram, this key is the ONLY way to recover your money. Never share it with anyone, including KoboPilot support.</div>
    <div class="card"><h2>Secret key</h2><p class="mono" id="pk">${pk}</p>
      <button class="secondary" id="copy">Copy key</button></div>
    <div class="card"><h2>Wallet address</h2><p class="mono">${addr}</p></div>
    <label><input type="checkbox" id="saved" /> I have saved my secret key somewhere safe.</label>
    <button id="next" disabled>Continue</button>`);
  $("copy").onclick = () => navigator.clipboard.writeText(pk).then(() => tg.showAlert?.("Copied. Paste it somewhere safe, then clear your clipboard."));
  $<HTMLInputElement>("saved").onchange = (e) => ($<HTMLButtonElement>("next").disabled = !(e.target as HTMLInputElement).checked);
  $("next").onclick = async () => {
    await storeKey(pk);
    linkScreen(pk);
  };
}

function linkScreen(pk: Hex) {
  const account = privateKeyToAccount(pk);
  render(`<h1>Connect to AbaPay</h1>
    <div class="card">
      <p class="hint">Wallet</p><p class="mono">${account.address}</p>
      <p class="hint" style="margin-top:10px">Stablecoin you'll pay with</p>
      <select id="token"><option value="USDT">USD₮ (Tether)</option><option value="USDC">USDC</option></select>
      <p class="hint" style="margin-top:10px">Choose a 6-digit payment PIN. You'll type it to approve every payment.</p>
      <input id="pin1" type="password" inputmode="numeric" maxlength="6" placeholder="New PIN" />
      <input id="pin2" type="password" inputmode="numeric" maxlength="6" placeholder="Repeat PIN" />
    </div>
    <p class="hint">This signs a message with your wallet. It does not move any money.</p>
    <button id="link">Connect wallet</button><div id="msg"></div>`);
  const btn = $<HTMLButtonElement>("link");
  btn.onclick = () =>
    busy(btn, "Connecting…", async () => {
      const pin = $<HTMLInputElement>("pin1").value;
      if (!/^\d{6}$/.test(pin)) return setMsg("msg", "PIN must be exactly 6 digits.");
      if (pin !== $<HTMLInputElement>("pin2").value) return setMsg("msg", "The PINs don't match.");
      try {
        const { nonce } = await api<{ nonce: string }>("/api/nonce");
        const now = new Date();
        const siweMessage = createSiweMessage({
          domain: new URL(ABAPAY_APP_URL).host,
          uri: ABAPAY_APP_URL,
          address: account.address,
          chainId: celo.id,
          nonce,
          version: "1",
          issuedAt: now,
          expirationTime: new Date(now.getTime() + 5 * 60_000),
          statement: LINK_STATEMENT,
          resources: [LINK_RESOURCE],
        });
        const signature = await account.signMessage({ message: siweMessage });
        const token = $<HTMLSelectElement>("token").value;
        await api("/api/link", { address: account.address, siweMessage, signature, pin, token });
        tg.HapticFeedback?.notificationOccurred("success");
        walletHome();
      } catch (e) {
        setMsg("msg", (e as Error).message);
      }
    });
}

async function dashboard(wallet: string, tokenKey: TokenKey, pk: Hex | null) {
  const token = CELO_TOKENS[tokenKey] ?? CELO_TOKENS.USDT;
  const qr = await QRCode.toDataURL(wallet, { margin: 1, width: 400 });
  render(`<h1>👛 My wallet</h1>
    <div class="card">
      <div class="row"><span>${token.symbol}</span><b id="bal">…</b></div>
      <div class="row"><span>CELO (for fees)</span><b id="gas">…</b></div>
    </div>
    <div class="card"><h2>Fund your wallet</h2>
      <p class="hint">Send <b>${token.symbol} on the Celo network</b> to this address, plus about 0.1 CELO for network fees. Other networks will lose your funds.</p>
      <img class="qr" src="${qr}" alt="QR code" />
      <p class="mono">${esc(wallet)}</p>
      <button class="secondary" id="copy">Copy address</button>
    </div>
    <div class="card"><h2>Swap CELO → ${token.symbol}</h2>
      <p class="hint">Turn CELO into ${token.symbol} on Uniswap. 1 CELO is always kept for fees.</p>
      <input id="swapamt" type="number" min="0" step="0.1" placeholder="CELO amount" />
      <button id="quote" ${pk ? "" : "disabled"}>Get price</button>
      <div id="swapquote"></div>
      <button id="doswap" style="display:none">Swap now</button>
      <div id="swapmsg"></div>
    </div>
    <div class="card"><h2>Spending limit</h2>
      <p class="hint">The most KoboPilot may spend from this wallet, enforced by the AbaPay smart contract. You can change it anytime.</p>
      <input id="limit" type="number" min="0" step="0.5" placeholder="e.g. 20 (${token.symbol})" />
      <button id="setlimit" ${pk ? "" : "disabled"}>Set limit</button>
      ${pk ? "" : `<p class="hint">Import your wallet key on this phone to change the limit.</p>`}
      <div id="limitmsg"></div>
    </div>
    ${pk ? `<button class="secondary" id="backup">Show my secret key</button>` : `<button class="secondary" id="import">Import key on this phone</button>`}
    <button class="danger" id="forget">Disconnect wallet from KoboPilot</button>`);

  $("copy").onclick = () => navigator.clipboard.writeText(wallet).then(() => tg.showAlert?.("Address copied"));
  loadBalances(wallet as Hex, token.address as Hex, token.decimals);

  if (pk) {
    let quote: SwapQuote | null = null;
    const qBtn = $<HTMLButtonElement>("quote");
    const sBtn = $<HTMLButtonElement>("doswap");
    qBtn.onclick = () =>
      busy(qBtn, "Checking price…", async () => {
        sBtn.style.display = "none";
        setMsg("swapmsg", "");
        const v = $<HTMLInputElement>("swapamt").value.trim();
        if (!v || Number(v) <= 0) return setMsg("swapmsg", "Enter a CELO amount.");
        const amountIn = parseUnits(v, 18);
        const bal = await publicClient.getBalance({ address: wallet as Hex });
        if (amountIn + GAS_RESERVE > bal) return setMsg("swapmsg", `Too much: keep 1 CELO for fees (you have ${Number(formatUnits(bal, 18)).toFixed(2)}).`);
        try {
          quote = await quoteCeloToStable(publicClient, tokenKey, amountIn);
          $("swapquote").innerHTML = `<div class="row"><span>You get about</span><b>${Number(formatUnits(quote.amountOut, token.decimals)).toFixed(4)} ${token.symbol}</b></div>
            <div class="row hint"><span>Rate</span><span>1 CELO ≈ ${quote.rate}</span></div>
            <div class="row hint"><span>Minimum (1% slippage)</span><span>${Number(formatUnits(quote.minOut, token.decimals)).toFixed(4)}</span></div>`;
          sBtn.style.display = "block";
        } catch (e) {
          setMsg("swapmsg", (e as Error).message);
        }
      });
    sBtn.onclick = () =>
      tg.showConfirm("Swap now? Trades can't be reversed.", (ok: boolean) => {
        if (!ok || !quote) return;
        busy(sBtn, "Swapping…", async () => {
          try {
            const account = privateKeyToAccount(pk);
            const wc = createWalletClient({ account, chain: celo, transport: http(CELO_RPC) });
            await executeSwap(publicClient, wc, quote!, (m) => setMsg("swapmsg", m, true));
            setMsg("swapmsg", "✓ Swapped!", true);
            sBtn.style.display = "none";
            tg.HapticFeedback?.notificationOccurred("success");
            loadBalances(wallet as Hex, token.address as Hex, token.decimals);
          } catch (e) {
            const msg = (e as Error).message;
            setMsg("swapmsg", /insufficient funds|gas/i.test(msg) ? "Not enough CELO for fees." : msg.split("\n")[0]);
          }
        });
      });

    const btn = $<HTMLButtonElement>("setlimit");
    btn.onclick = () => busy(btn, "Setting limit…", () => setLimit(pk, token.address as Hex, token.decimals));
    $("backup").onclick = () =>
      tg.showConfirm("Only do this somewhere private. Show your secret key?", (ok: boolean) => ok && backupScreen(pk));
  } else {
    $("import").onclick = importScreen;
  }
  $("forget").onclick = () =>
    tg.showConfirm(
      "Disconnect this wallet from KoboPilot? Your money stays in the wallet. You can reconnect later with your key.",
      async (ok: boolean) => {
        if (!ok) return;
        await api("/api/forget", {});
        walletHome();
      },
    );
}

async function loadBalances(wallet: Hex, tokenAddr: Hex, decimals: number) {
  try {
    const [bal, gas] = await Promise.all([
      publicClient.readContract({ address: tokenAddr, abi: ERC20_ABI, functionName: "balanceOf", args: [wallet] }),
      publicClient.getBalance({ address: wallet }),
    ]);
    $("bal").textContent = Number(formatUnits(bal, decimals)).toFixed(2);
    $("gas").textContent = Number(formatUnits(gas, 18)).toFixed(4);
  } catch {
    $("bal").textContent = "?";
    $("gas").textContent = "?";
  }
}

async function setLimit(pk: Hex, tokenAddr: Hex, decimals: number) {
  const value = $<HTMLInputElement>("limit").value.trim();
  if (!value || isNaN(Number(value)) || Number(value) < 0) return setMsg("limitmsg", "Enter an amount.");
  const amount = parseUnits(value, decimals);
  const account = privateKeyToAccount(pk);
  const wallet = createWalletClient({ account, chain: celo, transport: http(CELO_RPC) });
  try {
    setMsg("limitmsg", "1/2 Approving token…", true);
    const h1 = await wallet.writeContract({ address: tokenAddr, abi: ERC20_ABI, functionName: "approve", args: [ABAPAY_V4_CELO, amount] });
    await publicClient.waitForTransactionReceipt({ hash: h1 });
    setMsg("limitmsg", "2/2 Setting AbaPay limit…", true);
    const h2 = await wallet.writeContract({ address: ABAPAY_V4_CELO, abi: ABAPAY_V4_ABI, functionName: "setSpendingAllowance", args: [tokenAddr, amount] });
    await publicClient.waitForTransactionReceipt({ hash: h2 });
    setMsg("limitmsg", `✓ Limit set to ${value}.`, true);
    tg.HapticFeedback?.notificationOccurred("success");
  } catch (e) {
    const msg = (e as Error).message;
    setMsg("limitmsg", /insufficient funds|gas/i.test(msg) ? "Not enough CELO for network fees. Add about 0.1 CELO first." : msg.split("\n")[0]);
  }
}

async function approveScreen(id: string) {
  let p: { id: string; summary: string; status: string };
  try {
    p = await api(`/api/pending/${encodeURIComponent(id)}`);
  } catch (e) {
    return render(`<h1>Payment</h1><p class="error">${esc((e as Error).message)}</p>`);
  }
  if (p.status !== "waiting") {
    return render(`<h1>Payment</h1><div class="card"><pre class="mono">${esc(p.summary)}</pre></div><p>This payment is already <b>${esc(p.status)}</b>.</p>`);
  }
  render(`<h1>🧾 Approve payment</h1>
    <div class="card"><pre class="mono" style="white-space:pre-wrap;margin:0">${esc(p.summary)}</pre></div>
    <div class="warn">Check the number and amount carefully. Payments can't be reversed.</div>
    <input id="pin" type="password" inputmode="numeric" maxlength="6" placeholder="Your 6-digit PIN" autofocus />
    <button id="ok">Approve &amp; pay</button>
    <button class="secondary" id="no">Cancel</button>
    <div id="msg"></div>`);
  const ok = $<HTMLButtonElement>("ok");
  ok.onclick = () =>
    busy(ok, "Paying…", async () => {
      try {
        const r = await api<{ ok: boolean; message: string }>(`/api/pending/${encodeURIComponent(id)}/approve`, { pin: $<HTMLInputElement>("pin").value });
        setMsg("msg", r.ok ? "✓ Paid! You can close this window." : `Payment failed: ${r.message}`, r.ok);
        if (r.ok) {
          tg.HapticFeedback?.notificationOccurred("success");
          ok.remove();
          $("no").remove();
          setTimeout(() => tg.close(), 1500);
        }
      } catch (e) {
        setMsg("msg", (e as Error).message);
      }
    });
  $("no").onclick = async () => {
    try {
      await api(`/api/pending/${encodeURIComponent(id)}/cancel`, {});
    } finally {
      tg.close();
    }
  };
}

main().catch((e) => render(`<h1>KoboPilot</h1><p class="error">${esc((e as Error).message)}</p>`));
