// The Claude agent loop, one conversation per Telegram user.
// Read-only AbaPay tools run straight away with the user's own api_key.
// Money-moving tools are NOT run here: they become a pending payment that the
// user must approve with their PIN in the Mini App.
import Anthropic from "@anthropic-ai/sdk";
import { listTools, callTool } from "./abapay.js";
import { createPending, getUser, type User } from "./db.js";
import { config } from "./config.js";

const anthropic = new Anthropic();
const SECRET_ARGS = ["api_key", "pin"];
const KNOWN_SPENDING = new Set(["pay_bill", "pay_bill_batch", "schedule_bill", "cancel_schedule", "send_cngn", "pay_bank_transfer"]);
const MAX_HISTORY = 40;

const SYSTEM_PROMPT = `You are KoboPilot, a friendly, careful Telegram assistant that pays Nigerian bills (airtime, mobile data, electricity, cable TV, education) and sends stablecoin payments through AbaPay, from the user's own self-custody wallet on Celo.

Rules:
- Before paying for DATA, CABLE or EDUCATION, call list_plans and use the exact plan; ask if several fit.
- Never guess phone, meter or smartcard numbers, banks or amounts. Ask when anything is missing.
- You never see or ask for PINs, private keys or API keys. When you call a payment tool, it is sent to the user to approve with their PIN in KoboPilot's wallet screen. Tell them to tap "Approve" on the message that appears. Do not call the same payment again while one is waiting.
- If the user has no wallet yet, or wants to fund or back it up, tell them to use /wallet.
- Amounts are in naira unless the user says otherwise. Keep replies short and plain; this is a phone chat.`;

type JsonSchema = { properties?: Record<string, unknown>; required?: string[]; [k: string]: unknown };

const histories = new Map<number, Anthropic.MessageParam[]>();
const locks = new Map<number, Promise<unknown>>();

let toolDefs: { tools: Anthropic.Tool[]; spending: Set<string>; needsKey: Set<string> } | null = null;
async function getToolDefs() {
  if (toolDefs) return toolDefs;
  const spending = new Set<string>();
  const needsKey = new Set<string>();
  const tools: Anthropic.Tool[] = (await listTools()).map((t) => {
    const schema = (t.inputSchema ?? {}) as JsonSchema;
    const props = { ...(schema.properties ?? {}) };
    if ("pin" in props || KNOWN_SPENDING.has(t.name)) spending.add(t.name);
    if ("api_key" in props) needsKey.add(t.name);
    for (const k of SECRET_ARGS) delete props[k];
    return {
      name: t.name,
      description: t.description ?? "",
      input_schema: {
        ...schema,
        type: "object",
        properties: props,
        required: (schema.required ?? []).filter((r) => !SECRET_ARGS.includes(r)),
      } as Anthropic.Tool.InputSchema,
    };
  });
  toolDefs = { tools, spending, needsKey };
  return toolDefs;
}

export function sumAmounts(value: unknown): number {
  let total = 0;
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/amount/i.test(k) && (typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))))) total += Number(v);
      else total += sumAmounts(v);
    }
  }
  return total;
}

export function describePayment(tool: string, args: Record<string, unknown>): string {
  const pick = ["service", "provider", "account_number", "variation_code", "amount_ngn", "recipient_wallet", "bank_code", "frequency", "token", "chain"];
  const lines = pick.filter((k) => args[k] !== undefined && args[k] !== "").map((k) => `${k.replace(/_/g, " ")}: ${args[k]}`);
  if (Array.isArray(args.recipients)) lines.push(`recipients: ${args.recipients.length}`);
  const total = sumAmounts(args);
  if (total) lines.push(`TOTAL: ₦${total.toLocaleString("en-NG")}`);
  return `${tool.replace(/_/g, " ")}\n${lines.join("\n")}`;
}

function trim(history: Anthropic.MessageParam[]) {
  while (history.length > MAX_HISTORY) {
    history.shift();
    // Never start on an assistant turn or on a bare tool_result.
    while (history.length && !(history[0].role === "user" && typeof history[0].content === "string")) history.shift();
  }
}

export interface BrainReply {
  texts: string[];
  pendings: { id: string; summary: string }[];
}

/** Adds a note (e.g. a payment result) to the user's conversation without calling Claude. */
export function addNote(telegramId: number, note: string) {
  const h = histories.get(telegramId) ?? [];
  h.push({ role: "user", content: `[KoboPilot system note] ${note}` });
  h.push({ role: "assistant", content: "Noted." });
  histories.set(telegramId, h);
}

export function resetConversation(telegramId: number) {
  histories.delete(telegramId);
}

export function chat(telegramId: number, text: string): Promise<BrainReply> {
  const prev = locks.get(telegramId) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(() => runChat(telegramId, text));
  locks.set(telegramId, run);
  return run;
}

async function runChat(telegramId: number, text: string): Promise<BrainReply> {
  const user = getUser(telegramId);
  const { tools, spending, needsKey } = await getToolDefs();
  const history = histories.get(telegramId) ?? [];
  histories.set(telegramId, history);

  const status = user?.apiKey
    ? `The user's wallet ${user.wallet} is linked (token ${user.token}, chain CELO).`
    : "The user has NOT created/linked a wallet yet: only plan lookups work. Point them to /wallet.";
  history.push({ role: "user", content: `${text}\n\n[context: ${status}]` });

  const reply: BrainReply = { texts: [], pendings: [] };
  for (let step = 0; step < 12; step++) {
    const response = await anthropic.messages.create({
      model: config.model,
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      tools,
      messages: history,
    });
    history.push({ role: "assistant", content: response.content });
    for (const b of response.content) if (b.type === "text" && b.text.trim()) reply.texts.push(b.text.trim());

    if (response.stop_reason === "refusal") {
      reply.texts.push("Sorry, I can't help with that request.");
      break;
    }
    if (response.stop_reason === "pause_turn") continue;
    if (response.stop_reason !== "tool_use") break;

    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== "tool_use") continue;
      results.push(await runTool(block, user, spending, needsKey, reply));
    }
    history.push({ role: "user", content: results });
  }
  trim(history);
  return reply;
}

async function runTool(
  block: Anthropic.ToolUseBlock,
  user: User | null,
  spending: Set<string>,
  needsKey: Set<string>,
  reply: BrainReply,
): Promise<Anthropic.ToolResultBlockParam> {
  const args = { ...(block.input as Record<string, unknown>) };
  const result = (content: string, isError = false): Anthropic.ToolResultBlockParam => ({
    type: "tool_result",
    tool_use_id: block.id,
    content,
    is_error: isError,
  });

  if ((spending.has(block.name) || needsKey.has(block.name)) && !user?.apiKey) {
    return result("The user has no linked wallet yet. Ask them to tap /wallet to create one.", true);
  }

  if (spending.has(block.name)) {
    const total = sumAmounts(args);
    if (total > config.maxNgnPerPayment) {
      return result(`Refused: total ₦${total} is above KoboPilot's per-payment limit of ₦${config.maxNgnPerPayment}.`, true);
    }
    const summary = describePayment(block.name, args);
    const id = createPending(user!.telegram_id, block.name, args, summary);
    reply.pendings.push({ id, summary });
    return result(
      `Payment request created (id ${id}) and sent to the user to approve with their PIN. It has NOT been paid yet. Tell the user to tap Approve; you will get a note with the result.`,
    );
  }

  if (needsKey.has(block.name)) args.api_key = user!.apiKey;
  const r = await callTool(block.name, args);
  return result(r.text, r.isError);
}
