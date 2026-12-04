const VALID_BOARDS = new Set(["information", "mods", "offtopic", "suggestions"]);
const MAX_TITLE = 120;
const MAX_AUTHOR = 32;
const MAX_BODY = 4000;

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
            ...corsHeaders(env, request),
        },
    });
}

function cleanText(value, maxLen) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, maxLen);
}

function isAdmin(request, env) {
    const token = request.headers.get("X-Admin-Token");
    return Boolean(env.ADMIN_TOKEN && token && token === env.ADMIN_TOKEN);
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
                const payload = await request.json().catch(() => ({}));
                const board = payload.board;
                if (!VALID_BOARDS.has(board)) {
                    return json({ error: "Invalid board" }, 400, env, request);
                }
                if (board === "information" && !isAdmin(request, env)) {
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
                const threadId = Number(replyMatch[1]);
                const thread = await env.DB.prepare(
                    "SELECT id, locked FROM threads WHERE id = ?"
                ).bind(threadId).first();
                if (!thread) return json({ error: "Thread not found" }, 404, env, request);
                if (thread.locked && !isAdmin(request, env)) {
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
