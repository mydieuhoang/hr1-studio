// HR1 Studio – Claude proxy (Cloudflare Worker)
// Keeps the Anthropic API key server-side. The public GitHub Pages site calls
// POST / with an access code; only the allowed origin(s) are accepted.
import Anthropic from "@anthropic-ai/sdk";

export interface Env {
  ANTHROPIC_API_KEY: string; // secret: wrangler secret put ANTHROPIC_API_KEY
  ACCESS_CODE: string; // secret: wrangler secret put ACCESS_CODE
  ALLOWED_ORIGINS: string; // var in wrangler.toml, comma-separated
}

type Effort = "low" | "medium" | "high";
interface ReqBody {
  prompt?: unknown;
  images?: unknown;
  webSearch?: unknown;
  effort?: unknown;
}

const MODEL = "claude-opus-5-5";
const MAX_PROMPT = 60_000;
const MAX_IMAGES = 3;
const MAX_IMAGE_B64 = 5_000_000;
const IMG_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

function json(data: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
  });
}

function sameCode(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const origin = req.headers.get("Origin") || "";
    const okOrigin = allowed.includes(origin);
    const cors: Record<string, string> = {
      "Access-Control-Allow-Origin": okOrigin ? origin : allowed[0] || "",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Access-Code",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json({ error: "method" }, 405, cors);
    if (!okOrigin) return json({ error: "origin" }, 403, cors);
    if (!sameCode(req.headers.get("X-Access-Code") || "", env.ACCESS_CODE || "")) {
      return json({ error: "access_code" }, 401, cors);
    }

    let body: ReqBody;
    try {
      body = (await req.json()) as ReqBody;
    } catch {
      return json({ error: "bad_json" }, 400, cors);
    }
    const prompt = typeof body.prompt === "string" ? body.prompt : "";
    if (!prompt || prompt.length > MAX_PROMPT) return json({ error: "prompt" }, 400, cors);
    const rawImages = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];
    const images: Anthropic.Beta.BetaImageBlockParam[] = [];
    for (const im of rawImages) {
      const mt = (im as { media_type?: unknown })?.media_type;
      const data = (im as { data?: unknown })?.data;
      if (typeof mt !== "string" || !IMG_TYPES.has(mt) || typeof data !== "string" || data.length > MAX_IMAGE_B64) {
        return json({ error: "image" }, 400, cors);
      }
      images.push({
        type: "image",
        source: { type: "base64", media_type: mt as "image/jpeg" | "image/png" | "image/webp" | "image/gif", data },
      });
    }
    const effort: Effort = body.effort === "low" || body.effort === "medium" || body.effort === "high" ? body.effort : "high";

    // Explicit timeout: lets a larger max_tokens run without streaming (thinking counts toward it).
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 14 * 60 * 1000 });
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      { role: "user", content: [...images, { type: "text", text: prompt }] },
    ];
    const tools: Anthropic.Beta.BetaToolUnion[] | undefined =
      body.webSearch === true ? [{ type: "web_search_20260318", name: "web_search", max_uses: 5 }] : undefined;

    try {
      let res: Anthropic.Beta.BetaMessage | undefined;
      // Web search can pause a long turn: resend with the partial turn appended.
      for (let i = 0; i < 4; i++) {
        res = await client.beta.messages.create({
          model: MODEL,
          max_tokens: 32000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort },
          messages,
          ...(tools ? { tools } : {}),
        });
        if (res.stop_reason !== "pause_turn") break;
        messages.push({ role: "assistant", content: res.content });
      }
      if (!res) return json({ error: "empty" }, 502, cors);
      if (res.stop_reason === "refusal") return json({ error: "refusal" }, 422, cors);
      if (res.stop_reason === "max_tokens") console.warn("max_tokens reached");
      const text = res.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      return json({ text, stop_reason: res.stop_reason }, 200, cors);
    } catch (err) {
      console.error("claude call failed:", err instanceof Error ? err.message : String(err));
      if (err instanceof Anthropic.RateLimitError) return json({ error: "rate_limit" }, 429, cors);
      if (err instanceof Anthropic.AuthenticationError) return json({ error: "server_key" }, 500, cors);
      if (err instanceof Anthropic.BadRequestError) return json({ error: "bad_request", detail: err.message }, 400, cors);
      if (err instanceof Anthropic.APIError) return json({ error: "api", status: err.status, detail: err.message }, 502, cors);
      return json({ error: "server", detail: err instanceof Error ? err.message : String(err) }, 500, cors);
    }
  },
};
