// Stateless intent-extraction endpoint.
//
// The browser sends ONLY the user's natural-language payment request; this
// route forwards it to the LLM and returns a strictly validated parse result.
// No wallet data, seed material, or ZGuard policy is ever received here or
// sent to the model, and this route has no ability to sign, spend, or reach
// the wallet (which exists only in the browser).

import { parseLlmResponse } from "@/lib/ai/intentSchema";
import { extractIntentText } from "@/lib/ai/llm";

export async function POST(request: Request) {
  let message: unknown;
  try {
    ({ message } = (await request.json()) as { message?: unknown });
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (typeof message !== "string" || message.trim() === "" || message.length > 2000) {
    return Response.json({ error: "Expected a non-empty 'message' string." }, { status: 400 });
  }

  try {
    const text = await extractIntentText(message);
    const result = parseLlmResponse(text, message);
    return Response.json(result);
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "LLM request failed." },
      { status: 502 },
    );
  }
}
