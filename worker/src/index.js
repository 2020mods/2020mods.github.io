const VALID_BOARDS = new Set(["information", "mods", "offtopic", "suggestions"]);
const MAX_TITLE = 120;
const MAX_USERNAME = 24;
const MAX_BODY = 4000;
const POST_COOLDOWN_MS = 10000;
const CAPTCHA_TTL_MS = 10 * 60 * 1000;

const rateMap = new Map();
let isolateSalt = null;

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
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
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

function constantTimeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

function toHex(buf) {
    return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

function randomHex(bytes) {
    const arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    return toHex(arr);
}

async function hashPassword(password, salt) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" },
        key,
        256
    );
    return toHex(bits);
}

async function signCaptcha(payloadStr, secret) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
        "raw",
        enc.encode(secret || "2020mods-captcha-key"),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payloadStr));
    return toHex(sig);
}

async function createCaptcha(env) {
    const a = 2 + Math.floor(Math.random() * 15);
    const b = 2 + Math.floor(Math.random() * 15);
    const answer = String(a + b);
    const exp = Date.now() + CAPTCHA_TTL_MS;
    const nonce = randomHex(8);
    const payload = `${answer}:${exp}:${nonce}`;
    const sig = await signCaptcha(payload, env.ADMIN_TOKEN);
    const token = btoa(`${exp}:${nonce}:${sig}`);
    return { question: `${a} + ${b} = ?`, token };
}

async function verifyCaptcha(token, userAnswer, env) {
    if (!token || typeof userAnswer !== "string") return false;
    try {
        const decoded = atob(token);
        const parts = decoded.split(":");
        if (parts.length !== 3) return false;
        const [expStr, nonce, sig] = parts;
        const exp = Number(expStr);
        if (!exp || Date.now() > exp) return false;
        const expectedSig = await signCaptcha(`${userAnswer.trim()}:${exp}:${nonce}`, env.ADMIN_TOKEN);
        return constantTimeEqual(sig, expectedSig);
    } catch {
        return false;
    }
}

async function getSession(request, env) {
    const auth = request.headers.get("Authorization") || "";
    if (!auth.startsWith("Bearer ")) return null;
    const token = auth.slice(7).trim();
    if (!token) return null;
    const session = await env.DB.prepare(
        "SELECT token, username, role FROM sessions WHERE token = ?"
    ).bind(token).first();
    if (!session) return null;
    if (session.role !== "admin") {
        const user = await env.DB.prepare("SELECT banned FROM users WHERE username = ?").bind(session.username).first();
        if (!user || user.banned) return null;
    }
    return session;
}

async function checkRateLimit(request) {
    if (!isolateSalt) isolateSalt = crypto.randomUUID();
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const data = new TextEncoder().encode(ip + ":" + isolateSalt);
    const hashBuf = await crypto.subtle.digest("SHA-256", data);
    const key = toHex(hashBuf).slice(0, 16);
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

export default {
    async fetch(request, env) {
        if (request.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: corsHeaders(env, request) });
        }

        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/, "");

        try {
            // GET /api/captcha
            if (request.method === "GET" && path === "/api/captcha") {
                const captcha = await createCaptcha(env);
                return json(captcha, 200, env, request);
            }

            // GET /api/auth/me
            if (request.method === "GET" && path === "/api/auth/me") {
                const session = await getSession(request, env);
                if (!session) return json({ user: null }, 200, env, request);
                return json({ user: { username: session.username, role: session.role } }, 200, env, request);
            }

            // POST /api/auth/logout
            if (request.method === "POST" && path === "/api/auth/logout") {
                const auth = request.headers.get("Authorization") || "";
                if (auth.startsWith("Bearer ")) {
                    await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(auth.slice(7).trim()).run();
                }
                return json({ ok: true }, 200, env, request);
            }

            // POST /api/auth/register
            if (request.method === "POST" && path === "/api/auth/register") {
                const payload = await request.json().catch(() => ({}));
                if (!(await verifyCaptcha(payload.captchaToken, payload.captchaAnswer, env))) {
                    return json({ error: "Invalid or expired captcha" }, 400, env, request);
                }
                const username = cleanText(payload.username, MAX_USERNAME);
                const password = typeof payload.password === "string" ? payload.password : "";
                if (!/^[a-zA-Z0-9_-]{3,24}$/.test(username)) {
                    return json({ error: "Username must be 3-24 chars (letters, digits, _ or -)" }, 400, env, request);
                }
                if (password.length < 6 || password.length > 128) {
                    return json({ error: "Password must be 6-128 characters" }, 400, env, request);
                }
                const existing = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)")
                    .bind(username)
                    .first();
                if (existing) {
                    return json({ error: "Username is already taken" }, 409, env, request);
                }
                const salt = randomHex(16);
                const hash = await hashPassword(password, salt);
                await env.DB.prepare(
                    "INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, 'user')"
                ).bind(username, hash, salt).run();

                const token = randomHex(32);
                await env.DB.prepare(
                    "INSERT INTO sessions (token, username, role) VALUES (?, ?, 'user')"
                ).bind(token, username).run();

                return json({ token, user: { username, role: "user" } }, 201, env, request);
            }

            // POST /api/auth/login
            if (request.method === "POST" && path === "/api/auth/login") {
                const payload = await request.json().catch(() => ({}));
                if (!(await verifyCaptcha(payload.captchaToken, payload.captchaAnswer, env))) {
                    return json({ error: "Invalid or expired captcha" }, 400, env, request);
                }
                const username = cleanText(payload.username, MAX_USERNAME);
                const password = typeof payload.password === "string" ? payload.password : "";
                if (!username || !password) {
                    return json({ error: "Username and password are required" }, 400, env, request);
                }

                // Secret admin login: password === <ADMIN_TOKEN><username><ADMIN_TOKEN>
                const adminSecret = env.ADMIN_TOKEN || "";
                const adminUserOk = !env.ADMIN_USERNAME || constantTimeEqual(username, env.ADMIN_USERNAME);
                if (adminSecret && adminUserOk && constantTimeEqual(password, adminSecret + username + adminSecret)) {
                    const token = randomHex(32);
                    await env.DB.prepare(
                        "INSERT INTO sessions (token, username, role) VALUES (?, ?, 'admin')"
                    ).bind(token, username).run();
                    return json({ token, user: { username, role: "admin" } }, 200, env, request);
                }

                const user = await env.DB.prepare(
                    "SELECT id, username, password_hash, password_salt, role, banned FROM users WHERE lower(username) = lower(?)"
                ).bind(username).first();
                if (!user) {
                    return json({ error: "Invalid username or password" }, 401, env, request);
                }
                if (user.banned) {
                    return json({ error: "This account is banned" }, 403, env, request);
                }
                const hash = await hashPassword(password, user.password_salt);
                if (!constantTimeEqual(hash, user.password_hash)) {
                    return json({ error: "Invalid username or password" }, 401, env, request);
                }
                const token = randomHex(32);
                await env.DB.prepare(
                    "INSERT INTO sessions (token, username, role) VALUES (?, ?, ?)"
                ).bind(token, user.username, user.role).run();
                return json({ token, user: { username: user.username, role: user.role } }, 200, env, request);
            }

            // GET /api/threads?board=mods (public read)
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

            // GET /api/threads/:id (public read)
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

            // POST /api/threads (requires login)
            if (request.method === "POST" && path === "/api/threads") {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required to post" }, 401, env, request);
                const admin = session.role === "admin";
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
                const title = cleanText(payload.title, MAX_TITLE);
                const body = cleanText(payload.body, MAX_BODY);
                if (!title || !body) {
                    return json({ error: "Title and message are required" }, 400, env, request);
                }
                const result = await env.DB.prepare(
                    "INSERT INTO threads (board, title, author, body) VALUES (?, ?, ?, ?)"
                ).bind(board, title, session.username, body).run();
                return json({ id: result.meta.last_row_id }, 201, env, request);
            }

            // POST /api/threads/:id/posts (requires login)
            const replyMatch = path.match(/^\/api\/threads\/(\d+)\/posts$/);
            if (request.method === "POST" && replyMatch) {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required to reply" }, 401, env, request);
                const admin = session.role === "admin";
                if (!admin) {
                    const waitSec = await checkRateLimit(request);
                    if (waitSec > 0) {
                        return json({ error: `Please wait ${waitSec}s before posting again` }, 429, env, request);
                    }
                }
                const threadId = Number(replyMatch[1]);
                const thread = await env.DB.prepare("SELECT id, locked FROM threads WHERE id = ?")
                    .bind(threadId)
                    .first();
                if (!thread) return json({ error: "Thread not found" }, 404, env, request);
                if (thread.locked && !admin) {
                    return json({ error: "Thread is locked" }, 403, env, request);
                }
                const payload = await request.json().catch(() => ({}));
                const body = cleanText(payload.body, MAX_BODY);
                if (!body) {
                    return json({ error: "Message is required" }, 400, env, request);
                }
                const result = await env.DB.prepare(
                    "INSERT INTO posts (thread_id, author, body) VALUES (?, ?, ?)"
                ).bind(threadId, session.username, body).run();
                await env.DB.prepare(
                    "UPDATE threads SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
                ).bind(threadId).run();
                return json({ id: result.meta.last_row_id }, 201, env, request);
            }

            // Admin: PATCH /api/threads/:id
            if (request.method === "PATCH" && threadMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "admin") return json({ error: "Forbidden" }, 403, env, request);
                const id = Number(threadMatch[1]);
                const payload = await request.json().catch(() => ({}));
                await env.DB.prepare("UPDATE threads SET pinned = ?, locked = ? WHERE id = ?")
                    .bind(payload.pinned ? 1 : 0, payload.locked ? 1 : 0, id)
                    .run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin: DELETE /api/threads/:id
            if (request.method === "DELETE" && threadMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "admin") return json({ error: "Forbidden" }, 403, env, request);
                await env.DB.prepare("DELETE FROM threads WHERE id = ?").bind(Number(threadMatch[1])).run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin: DELETE /api/posts/:id
            const postMatch = path.match(/^\/api\/posts\/(\d+)$/);
            if (request.method === "DELETE" && postMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "admin") return json({ error: "Forbidden" }, 403, env, request);
                await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(Number(postMatch[1])).run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin: GET /api/admin/users
            if (request.method === "GET" && path === "/api/admin/users") {
                const session = await getSession(request, env);
                if (!session || session.role !== "admin") return json({ error: "Forbidden" }, 403, env, request);
                const { results } = await env.DB.prepare(
                    "SELECT id, username, role, banned, created_at FROM users ORDER BY id DESC LIMIT 200"
                ).all();
                return json({ users: results }, 200, env, request);
            }

            // Admin: PATCH /api/admin/users/:id (ban / unban)
            const userMatch = path.match(/^\/api\/admin\/users\/(\d+)$/);
            if (request.method === "PATCH" && userMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "admin") return json({ error: "Forbidden" }, 403, env, request);
                const id = Number(userMatch[1]);
                const payload = await request.json().catch(() => ({}));
                const banned = payload.banned ? 1 : 0;
                const target = await env.DB.prepare("SELECT username FROM users WHERE id = ?").bind(id).first();
                if (!target) return json({ error: "User not found" }, 404, env, request);
                await env.DB.prepare("UPDATE users SET banned = ? WHERE id = ?").bind(banned, id).run();
                if (banned) {
                    await env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(target.username).run();
                }
                return json({ ok: true }, 200, env, request);
            }

            // Admin: DELETE /api/admin/users/:id
            if (request.method === "DELETE" && userMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "admin") return json({ error: "Forbidden" }, 403, env, request);
                const id = Number(userMatch[1]);
                const target = await env.DB.prepare("SELECT username FROM users WHERE id = ?").bind(id).first();
                if (target) {
                    await env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(target.username).run();
                    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run();
                }
                return json({ ok: true }, 200, env, request);
            }

            return json({ error: "Not found" }, 404, env, request);
        } catch (err) {
            return json({ error: "Internal server error" }, 500, env, request);
        }
    },
};
