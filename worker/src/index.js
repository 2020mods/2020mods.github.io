const VALID_BOARDS = new Set(["information", "mods", "offtopic", "suggestions"]);
const MAX_TITLE = 120;
const MAX_AUTHOR = 32;
const MAX_BODY = 4000;
const POST_COOLDOWN_MS = 15000;

// Ephemeral in-memory rate limiter (resets on worker restart, never persisted to DB)
const rateMap = new Map();
const isolateSalt = crypto.randomUUID();

function corsHeaders(env, request) {
    const origin = request.headers.get("Origin") || "";
    const allowed = env.ALLOWED_ORIGIN || "https://2020mods.github.io";
    const allowOrigin =
        origin === allowed || origin.startsWith("http://localhost:") || origin.startsWith("http://127.0.0.1:")
            ? origin
            : allowed;
    return {
        "Access-Control-Allow-Origin": allowOrigin,
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Admin-Token",
    };
}

function json(data, status, env, request) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            ...corsHeaders(env, request),
        },
    });
}

function cleanText(value, maxLen) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, maxLen);
}

function isAdmin(request, env) {
    const token = request.headers.get("X-Admin-Token") || "";
    const expected = env.ADMIN_TOKEN || "";
    if (!expected || token.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) {
        diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    return diff === 0;
}

async function checkRateLimit(request) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const data = new TextEncoder().encode(ip + ":" + isolateSalt);
    const hashBuf = await crypto.subtle.digest("SHA-256", data);
    const key = Array.from(new Uint8Array(hashBuf).slice(0, 8))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

    const now = Date.now();
    const last = rateMap.get(key) || 0;
    if (now - last < POST_COOLDOWN_MS) {
        return Math.ceil((POST_COOLDOWN_MS - (now - last)) / 1000);
    }
    rateMap.set(key, now);
    if (rateMap.size > 1000) {
        for (const [k, t] of rateMap.entries()) {
            if (now - t > POST_COOLDOWN_MS * 2) rateMap.delete(k);
        }
    }
    return 0;
}

async function verifyTurnstile(token, env) {
    if (!env.TURNSTILE_SECRET) return true;
    if (!token) return false;
    const form = new URLSearchParams();
    form.set("secret", env.TURNSTILE_SECRET);
    form.set("response", token);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        body: form,
    });
    const result = await res.json();
    return Boolean(result.success);
}

export default {
    async fetch(request, env) {
        if (request.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: corsHeaders(env, request) });
        }

        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/, "");

        try {
            // POST /api/admin/verify
            if (request.method === "POST" && path === "/api/admin/verify") {
                if (!env.ADMIN_TOKEN) {
                    return json({ ok: false, error: "ADMIN_TOKEN is not configured on Worker" }, 503, env, request);
                }
                if (!isAdmin(request, env)) {
                    return json({ ok: false, error: "Invalid admin token" }, 401, env, request);
                }
                return json({ ok: true }, 200, env, request);
            }

            // GET /api/threads?board=mods
            if (request.method === "GET" && path === "/api/threads") {
                const board = url.searchParams.get("board") || "mods";
                if (!VALID_BOARDS.has(board)) {
                    return json({ error: "Invalid board" }, 400, env, request);
                }
                const { results } = await env.DB.prepare(
                    `SELECT t.id, t.board, t.title, t.author, t.pinned, t.locked, t.created_at, t.updated_at,
                            (SELECT COUNT(*) FROM posts p WHERE p.thread_id = t.id) AS reply_count
                     FROM threads t
                     WHERE t.board = ?
                     ORDER BY t.pinned DESC, t.updated_at DESC
                     LIMIT 50`
                ).bind(board).all();
                return json({ threads: results }, 200, env, request);
            }

            // GET /api/threads/:id
            const threadMatch = path.match(/^\/api\/threads\/(\d+)$/);
            if (request.method === "GET" && threadMatch) {
                const id = Number(threadMatch[1]);
                const thread = await env.DB.prepare(
                    "SELECT id, board, title, author, body, pinned, locked, created_at, updated_at FROM threads WHERE id = ?"
                ).bind(id).first();
                if (!thread) return json({ error: "Thread not found" }, 404, env, request);
                const { results: posts } = await env.DB.prepare(
                    "SELECT id, author, body, created_at FROM posts WHERE thread_id = ? ORDER BY id ASC LIMIT 200"
                ).bind(id).all();
                return json({ thread, posts }, 200, env, request);
            }

            // POST /api/threads
            if (request.method === "POST" && path === "/api/threads") {
                const admin = isAdmin(request, env);
                if (!admin) {
                    const waitSec = await checkRateLimit(request);
                    if (waitSec > 0) {
                        return json({ error: `Please wait ${waitSec}s before posting again` }, 429, env, request);
                    }
                }
                const payload = await request.json().catch(() => ({}));
                const board = payload.board;
                if (!VALID_BOARDS.has(board)) {
                    return json({ error: "Invalid board" }, 400, env, request);
                }
                if (board === "information" && !admin) {
                    return json({ error: "Only admins can post in Information" }, 403, env, request);
                }
                if (!(await verifyTurnstile(payload.turnstileToken, env))) {
                    return json({ error: "Captcha verification failed" }, 403, env, request);
                }
                const title = cleanText(payload.title, MAX_TITLE);
                const body = cleanText(payload.body, MAX_BODY);
                const author = cleanText(payload.author, MAX_AUTHOR) || "Anonymous";
                if (!title || !body) {
                    return json({ error: "Title and message are required" }, 400, env, request);
                }
                const result = await env.DB.prepare(
                    "INSERT INTO threads (board, title, author, body) VALUES (?, ?, ?, ?)"
                ).bind(board, title, author, body).run();
                return json({ id: result.meta.last_row_id }, 201, env, request);
            }

            // POST /api/threads/:id/posts
            const replyMatch = path.match(/^\/api\/threads\/(\d+)\/posts$/);
            if (request.method === "POST" && replyMatch) {
                const admin = isAdmin(request, env);
                if (!admin) {
                    const waitSec = await checkRateLimit(request);
                    if (waitSec > 0) {
                        return json({ error: `Please wait ${waitSec}s before posting again` }, 429, env, request);
                    }
                }
                const threadId = Number(replyMatch[1]);
                const thread = await env.DB.prepare(
                    "SELECT id, locked FROM threads WHERE id = ?"
                ).bind(threadId).first();
                if (!thread) return json({ error: "Thread not found" }, 404, env, request);
                if (thread.locked && !admin) {
                    return json({ error: "Thread is locked" }, 403, env, request);
                }
                const payload = await request.json().catch(() => ({}));
                if (!(await verifyTurnstile(payload.turnstileToken, env))) {
                    return json({ error: "Captcha verification failed" }, 403, env, request);
                }
                const body = cleanText(payload.body, MAX_BODY);
                const author = cleanText(payload.author, MAX_AUTHOR) || "Anonymous";
                if (!body) {
                    return json({ error: "Message is required" }, 400, env, request);
                }
                const result = await env.DB.prepare(
                    "INSERT INTO posts (thread_id, author, body) VALUES (?, ?, ?)"
                ).bind(threadId, author, body).run();
                await env.DB.prepare(
                    "UPDATE threads SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
                ).bind(threadId).run();
                return json({ id: result.meta.last_row_id }, 201, env, request);
            }

            // Admin moderation: PATCH /api/threads/:id (pin/lock)
            if (request.method === "PATCH" && threadMatch) {
                if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, env, request);
                const id = Number(threadMatch[1]);
                const payload = await request.json().catch(() => ({}));
                const pinned = payload.pinned ? 1 : 0;
                const locked = payload.locked ? 1 : 0;
                await env.DB.prepare(
                    "UPDATE threads SET pinned = ?, locked = ? WHERE id = ?"
                ).bind(pinned, locked, id).run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin moderation: DELETE /api/threads/:id
            if (request.method === "DELETE" && threadMatch) {
                if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, env, request);
                const id = Number(threadMatch[1]);
                await env.DB.prepare("DELETE FROM threads WHERE id = ?").bind(id).run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin moderation: DELETE /api/posts/:id
            const postMatch = path.match(/^\/api\/posts\/(\d+)$/);
            if (request.method === "DELETE" && postMatch) {
                if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401, env, request);
                const id = Number(postMatch[1]);
                await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(id).run();
                return json({ ok: true }, 200, env, request);
            }

            return json({ error: "Not found" }, 404, env, request);
        } catch (err) {
            return json({ error: "Internal server error" }, 500, env, request);
        }
    },
};
