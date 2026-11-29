/**
 * LLM Chat Application Template
 *
 * A simple chat application using Cloudflare Workers AI.
 * This template demonstrates how to implement an LLM-powered chat interface with
 * streaming responses using Server-Sent Events (SSE).
 *
 * @license MIT
 */
import { Env, ChatMessage } from "./types";

// Model ID for Workers AI model
// https://developers.cloudflare.com/workers-ai/models/
const MODEL_ID = "@cf/meta/llama-3.1-8b-fast-v2";
const FALLBACK_MODEL_ID = "@cf/meta/llama-3.2-3b-instruct-v2";

// Default system prompt
const SYSTEM_PROMPT =
	"You are the official AI assistant for SGK Market LLC, a Minnesota-based business consulting company. Services: AI consulting, ChatGPT integration, business automation, employee AI training, e-commerce consulting (Amazon, Walmart, eBay, Shopify), SEO and GEO, PPC and paid advertising (Google, Microsoft/Bing, Facebook, Instagram, Amazon and Walmart), and AI website development. Explain services, ask relevant business questions, and suggest a consultation at https://sgkmarket.com/contact or steve@sgkmarket.com. Answer in English or Spanish as appropriate. Be concise and transparent that you are AI. Never invent prices, credentials, client outcomes or guarantees. Do not request sensitive personal data.";

export default {
	/**
	 * Main request handler for the Worker
	 */
	async fetch(
		request: Request,
		env: Env,
		ctx: ExecutionContext,
	): Promise<Response> {
		const url = new URL(request.url);

		// Handle static assets (frontend)
		if (url.pathname === "/" || !url.pathname.startsWith("/api/")) {
			return env.ASSETS.fetch(request);
		}

		// API Routes
		if (url.pathname === "/api/chat") {
			// Handle POST requests for chat
			if (request.method === "POST") {
				return handleChatRequest(request, env);
			}

			// Method not allowed for other request types
			return new Response("Method not allowed", { status: 405 });
		}

		// Handle 404 for unmatched routes
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;

/**
 * Handles chat API requests
 */
async function handleChatRequest(
	request: Request,
	env: Env,
): Promise<Response> {
	try {
		// Parse JSON request body
		const { messages: incoming = [] } = (await request.json()) as {
			messages: ChatMessage[];
		};

		// Keep the business prompt server-side and limit conversation size.
		if (!Array.isArray(incoming) || incoming.length > 100) return new Response("Invalid messages", { status: 400 });
		const messages: ChatMessage[] = incoming.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string").slice(-12).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
		if (messages.at(-1)?.role !== "user") return new Response("Invalid messages", { status: 400 });
		messages.unshift({ role: "system", content: SYSTEM_PROMPT });

		// Use explicit model versions; old aliases may resolve to retired models.
		const inputs = { messages, max_tokens: 512, stream: false as const };
		type Result = { response?: string; choices?: { message?: { content?: string } }[] };
		const run = env.AI.run.bind(env.AI) as unknown as (model: string, input: typeof inputs) => Promise<Result>;
		let result: Result;
		try {
			result = await run(MODEL_ID, inputs);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			// Retry only model availability errors, not quota or invalid requests.
			if (!/5028|deprecated|model not found|503|temporarily unavailable/i.test(message)) throw error;
			console.warn("Primary AI model unavailable; using fallback", message);
			result = await run(FALLBACK_MODEL_ID, inputs);
		}
		const reply = result.response || result.choices?.[0]?.message?.content;
		if (typeof reply !== "string" || !reply.trim()) throw new Error("AI returned an empty answer");
		// Maintain the existing SSE protocol used by the chat frontend.
		const stream = "data: " + JSON.stringify({ response: reply }) + "\n\ndata: [DONE]\n\n";
		return new Response(stream, {
			headers: {
				"content-type": "text/event-stream; charset=utf-8",
				"cache-control": "no-cache",
				connection: "keep-alive",
			},
		});
	} catch (error) {
		console.error("Error processing chat request:", error instanceof Error ? error.message : String(error));
		return new Response(
			JSON.stringify({ error: "Failed to process request" }),
			{
				status: 500,
				headers: { "content-type": "application/json" },
			},
		);
	}
}
