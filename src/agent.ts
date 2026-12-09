// KoboPilot - pays Nigerian bills in stablecoins through the AbaPay MCP server.
//
// Safety design:
//  * The AI model never sees your AbaPay API key or PIN. They are stripped from
//    the tool schemas Claude sees and added here, in code, at call time.
//  * Any tool that spends money (anything that takes a PIN) stops and asks YOU
//    to type "yes" in the terminal before it runs.
//  * Payments above MAX_NGN_PER_PAYMENT are refused even if you approve.
import "dotenv/config";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { makeSelfAgent, selfSignedFetch } from "./self.js";

const MODEL = "claude-opus-5-5";
const MCP_URL = process.env.ABAPAY_MCP_URL ?? "https://agents.abapays.com/api/mcp";
const API_KEY = process.env.ABAPAY_API_KEY ?? "";
const PIN = process.env.ABAPAY_PIN ?? "";
const CHAIN = process.env.ABAPAY_CHAIN ?? "celo";
const MAX_NGN = Number(process.env.MAX_NGN_PER_PAYMENT ?? "20000");

// Arguments KoboPilot fills in itself; Claude never sees or sets them.
const SECRET_ARGS = ["api_key", "pin"];
// Tools that move money even if AbaPay's schema were to change.
const KNOWN_SPENDING_TOOLS = new Set([
  "pay_bill",
  "pay_bill_batch",
  "schedule_bill",
  "cancel_schedule",
  "send_cngn",
  "pay_bank_transfer",
]);

const SYSTEM_PROMPT = `You are KoboPilot, a careful assistant that pays Nigerian bills (airtime, mobile data, electricity, cable TV, education) with stablecoins through AbaPay tools.

How to work:
- Before paying for DATA, CABLE or EDUCATION, call list_plans and pick the exact plan the user asked for. If several plans fit, ask the user which one.
- Check the balance before paying when the amount is significant.
- Never guess a phone number, meter number, smartcard number or amount. If one is missing or ambiguous, ask.
- You do not have, and must never ask the user for, their API key, PIN or wallet keys. The app adds credentials itself, and the user approves every payment in the terminal.
- Default chain: ${CHAIN}, unless the user says otherwise.
- After a payment, report the status and the transaction hash or reference returned by the tool. If a payment is declined by the user or fails, say so plainly and do not retry unless asked.
- Keep replies short.`;

type JsonSchema = { type?: string; properties?: Record<string, unknown>; required?: string[]; [k: string]: unknown };

function stripSecrets(schema: JsonSchema): JsonSchema {
  const properties = { ...(schema.properties ?? {}) };
  for (const k of SECRET_ARGS) delete properties[k];
  const required = (schema.required ?? []).filter((r) => !SECRET_ARGS.includes(r));
  return { ...schema, type: "object", properties, required };
}

function findAmounts(value: unknown, out: number[] = []): number[] {
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/amount/i.test(k) && typeof v === "number") out.push(v);
      else if (/amount/i.test(k) && typeof v === "string" && !isNaN(Number(v))) out.push(Number(v));
      else findAmounts(v, out);
    }
  }
  return out;
}

async function main() {
  if (!API_KEY) console.warn("! ABAPAY_API_KEY is empty: only public tools (plans, capabilities) will work.");

  // --- Connect to AbaPay MCP (signed with Self Agent ID if configured) ---
  const selfAgent = makeSelfAgent();
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    ...(selfAgent ? { fetch: selfSignedFetch(selfAgent) } : {}),
  });
  const mcp = new Client({ name: "kobopilot", version: "0.1.0" });
  await mcp.connect(transport);
  console.log(`Connected to AbaPay MCP${selfAgent ? " (Self-signed requests)" : ""}.`);

  const { tools: mcpTools } = await mcp.listTools();
  const spending = new Set<string>();
  const needsApiKey = new Set<string>();
  const tools: Anthropic.Tool[] = mcpTools.map((t) => {
    const schema = (t.inputSchema ?? { type: "object" }) as JsonSchema;
    const props = schema.properties ?? {};
    if ("pin" in props || KNOWN_SPENDING_TOOLS.has(t.name)) spending.add(t.name);
    if ("api_key" in props) needsApiKey.add(t.name);
    return {
      name: t.name,
      description: t.description ?? "",
      input_schema: stripSecrets(schema) as Anthropic.Tool.InputSchema,
    };
  });
  console.log(`Loaded ${tools.length} tools. Payment tools needing your approval: ${[...spending].join(", ") || "none"}\n`);

  const rl = readline.createInterface({ input: stdin, output: stdout });
  const client = new Anthropic();
  const messages: Anthropic.MessageParam[] = [];

  async function runTool(block: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> {
    const args: Record<string, unknown> = { ...(block.input as Record<string, unknown>) };
    const fail = (msg: string): Anthropic.ToolResultBlockParam => ({
      type: "tool_result",
      tool_use_id: block.id,
      is_error: true,
      content: msg,
    });

    if (spending.has(block.name)) {
      // Total of every amount in the call, so a batch can't get around the limit.
      const total = findAmounts(args).reduce((s, a) => s + a, 0);
      if (total > MAX_NGN) {
        console.log(`\n✗ Blocked: total ₦${total} is above your limit of ₦${MAX_NGN}.`);
        return fail(`Refused by KoboPilot: amount exceeds the user's per-payment limit of NGN ${MAX_NGN}.`);
      }
      console.log("\n──────── PAYMENT APPROVAL ────────");
      console.log(`Action: ${block.name}`);
      console.log(JSON.stringify(args, null, 2));
      console.log("This spends real stablecoins from your AbaPay wallet.");
      const answer = (await rl.question('Type "yes" to approve, anything else to cancel: ')).trim().toLowerCase();
      if (answer !== "yes") return fail("The user declined this payment. Do not retry unless they ask.");
      if (!PIN) return fail("ABAPAY_PIN is not set in .env, so the payment could not be sent.");
      args.pin = PIN;
    }
    if (needsApiKey.has(block.name) || spending.has(block.name)) {
      if (API_KEY) args.api_key = API_KEY;
    }

    try {
      const result = await mcp.callTool({ name: block.name, arguments: args });
      const text = (result.content as Array<{ type: string; text?: string }>)
        .map((c) => (c.type === "text" ? c.text : c.type === "image" ? "" : `[${c.type} content]`))
        .filter(Boolean)
        .join("\n");
      return { type: "tool_result", tool_use_id: block.id, is_error: Boolean(result.isError), content: text || "(empty result)" };
    } catch (err) {
      return fail(`Tool call failed: ${(err as Error).message}`);
    }
  }

  console.log('KoboPilot ready. Try: "Buy ₦500 MTN airtime for 08031234567". Type "exit" to quit.\n');
  while (true) {
    const input = (await rl.question("you › ")).trim();
    if (!input) continue;
    if (input === "exit" || input === "quit") break;
    messages.push({ role: "user", content: input });

    // Agent loop: keep going while Claude wants to use tools.
    while (true) {
      const response = await client.messages.create({
        model: MODEL,
        max_tokens: 16000,
        system: SYSTEM_PROMPT,
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
        tools,
        messages,
      });
      messages.push({ role: "assistant", content: response.content });

      for (const b of response.content) if (b.type === "text" && b.text.trim()) console.log(`\nkobopilot › ${b.text}\n`);

      if (response.stop_reason === "refusal") {
        console.log("(The model declined this request.)");
        break;
      }
      if (response.stop_reason === "pause_turn") continue;
      if (response.stop_reason !== "tool_use") break;

      const toolUses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const t of toolUses) {
        console.log(`  · ${t.name}`);
        results.push(await runTool(t)); // sequential, so approvals never overlap
      }
      messages.push({ role: "user", content: results });
    }
  }

  rl.close();
  await mcp.close();
}

main().catch((err) => {
  if (err instanceof Anthropic.AuthenticationError) {
    console.error("Claude credentials missing or invalid: run `ant auth login` or set ANTHROPIC_API_KEY.");
  } else {
    console.error(err);
  }
  process.exit(1);
});
