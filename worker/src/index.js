const VALID_BOARDS = new Set(["information", "mods", "offtopic", "suggestions"]);
const ASSIGNABLE_ROLES = new Set(["user", "moderator", "admin"]);
const MAX_TITLE = 120;
const MAX_USERNAME = 24;
const MAX_BODY = 4000;
const MAX_REASON = 300;
const POST_COOLDOWN_MS = 10000;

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

async function verifyTurnstile(token, env) {
    if (!env.TURNSTILE_SECRET) return true;
    if (!token || typeof token !== "string") return false;
    const form = new URLSearchParams();
    form.set("secret", env.TURNSTILE_SECRET);
    form.set("response", token);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        body: form,
    });
    const result = await res.json().catch(() => ({}));
    return Boolean(result.success);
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
    if (session.role !== "superadmin") {
        const user = await env.DB.prepare("SELECT role, banned FROM users WHERE username = ?")
            .bind(session.username)
            .first();
        if (!user || user.banned) return null;
        session.role = user.role;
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
                if (!(await verifyTurnstile(payload.turnstileToken, env))) {
                    return json({ error: "Captcha verification failed" }, 400, env, request);
                }
                const username = cleanText(payload.username, MAX_USERNAME);
                const password = typeof payload.password === "string" ? payload.password : "";
                if (!/^[a-zA-Z0-9_-]{3,24}$/.test(username)) {
                    return json({ error: "Username must be 3-24 chars (letters, digits, _ or -)" }, 400, env, request);
                }
                if (env.ADMIN_USERNAME && username.toLowerCase() === env.ADMIN_USERNAME.toLowerCase()) {
                    return json({ error: "Username is reserved" }, 409, env, request);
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
                if (!(await verifyTurnstile(payload.turnstileToken, env))) {
                    return json({ error: "Captcha verification failed" }, 400, env, request);
                }
                const username = cleanText(payload.username, MAX_USERNAME);
                const password = typeof payload.password === "string" ? payload.password : "";
                if (!username || !password) {
                    return json({ error: "Username and password are required" }, 400, env, request);
                }

                // Exclusive superadmin login: password === <ADMIN_TOKEN><username><ADMIN_TOKEN>
                const adminSecret = env.ADMIN_TOKEN || "";
                const adminUserOk = !env.ADMIN_USERNAME || constantTimeEqual(username, env.ADMIN_USERNAME);
                if (adminSecret && adminUserOk && constantTimeEqual(password, adminSecret + username + adminSecret)) {
                    const token = randomHex(32);
                    await env.DB.prepare(
                        "INSERT INTO sessions (token, username, role) VALUES (?, ?, 'superadmin')"
                    ).bind(token, username).run();
                    return json({ token, user: { username, role: "superadmin" } }, 200, env, request);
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

            // GET /api/users/:username (public user profile)
            const profileMatch = path.match(/^\/api\/users\/([a-zA-Z0-9_-]{1,32})$/);
            if (request.method === "GET" && profileMatch) {
                const uname = profileMatch[1];
                const user = await env.DB.prepare(
                    "SELECT username, role, banned, created_at FROM users WHERE lower(username) = lower(?)"
                ).bind(uname).first();

                const isSuperadminProfile =
                    !user && env.ADMIN_USERNAME && uname.toLowerCase() === env.ADMIN_USERNAME.toLowerCase();

                if (!user && !isSuperadminProfile) {
                    return json({ error: "User not found" }, 404, env, request);
                }

                const canonicalName = user ? user.username : env.ADMIN_USERNAME;
                const lastSession = await env.DB.prepare(
                    "SELECT created_at FROM sessions WHERE lower(username) = lower(?) ORDER BY created_at DESC LIMIT 1"
                ).bind(canonicalName).first();

                const threadCountRow = await env.DB.prepare(
                    "SELECT COUNT(*) AS cnt FROM threads WHERE lower(author) = lower(?)"
                ).bind(canonicalName).first();

                const postCountRow = await env.DB.prepare(
                    "SELECT COUNT(*) AS cnt FROM posts WHERE lower(author) = lower(?)"
                ).bind(canonicalName).first();

                const { results: threads } = await env.DB.prepare(
                    "SELECT id, board, title, created_at FROM threads WHERE lower(author) = lower(?) ORDER BY id DESC LIMIT 30"
                ).bind(canonicalName).all();

                const { results: posts } = await env.DB.prepare(
                    `SELECT p.id, p.thread_id, p.body, p.created_at, t.title AS thread_title, t.author AS thread_author
                     FROM posts p
                     JOIN threads t ON t.id = p.thread_id
                     WHERE lower(p.author) = lower(?)
                     ORDER BY p.id DESC
                     LIMIT 30`
                ).bind(canonicalName).all();

                return json(
                    {
                        profile: {
                            username: canonicalName,
                            role: user ? user.role : "superadmin",
                            banned: user ? Boolean(user.banned) : false,
                            created_at: user ? user.created_at : null,
                            last_login: lastSession ? lastSession.created_at : null,
                            thread_count: threadCountRow ? threadCountRow.cnt : 0,
                            post_count: postCountRow ? postCountRow.cnt : 0,
                        },
                        threads,
                        posts,
                    },
                    200,
                    env,
                    request
                );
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

            // POST /api/threads (requires login; /info/ only superadmin)
            if (request.method === "POST" && path === "/api/threads") {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required to post" }, 401, env, request);
                if (session.role === "user") {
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
                if (board === "information" && session.role !== "superadmin") {
                    return json({ error: "Only superadmin can post in Information" }, 403, env, request);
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
                if (session.role === "user") {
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
                if (thread.locked && session.role !== "superadmin") {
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

            // Superadmin only: PATCH /api/threads/:id (pin / lock)
            if (request.method === "PATCH" && threadMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "superadmin") return json({ error: "Forbidden" }, 403, env, request);
                const id = Number(threadMatch[1]);
                const payload = await request.json().catch(() => ({}));
                await env.DB.prepare("UPDATE threads SET pinned = ?, locked = ? WHERE id = ?")
                    .bind(payload.pinned ? 1 : 0, payload.locked ? 1 : 0, id)
                    .run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin & Superadmin: DELETE /api/threads/:id
            if (request.method === "DELETE" && threadMatch) {
                const session = await getSession(request, env);
                if (!session || (session.role !== "admin" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                await env.DB.prepare("DELETE FROM threads WHERE id = ?").bind(Number(threadMatch[1])).run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin & Superadmin: DELETE /api/posts/:id
            const postMatch = path.match(/^\/api\/posts\/(\d+)$/);
            if (request.method === "DELETE" && postMatch) {
                const session = await getSession(request, env);
                if (!session || (session.role !== "admin" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(Number(postMatch[1])).run();
                return json({ ok: true }, 200, env, request);
            }

            // Moderator & Superadmin: POST /api/mod/warn
            if (request.method === "POST" && path === "/api/mod/warn") {
                const session = await getSession(request, env);
                if (!session || (session.role !== "moderator" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                const payload = await request.json().catch(() => ({}));
                const target = cleanText(payload.username, MAX_USERNAME);
                const reason = cleanText(payload.reason, MAX_REASON);
                if (!target || !reason) {
                    return json({ error: "Username and reason are required" }, 400, env, request);
                }
                await env.DB.prepare(
                    "INSERT INTO warnings (target_username, issued_by, reason) VALUES (?, ?, ?)"
                ).bind(target, session.username, reason).run();
                return json({ ok: true }, 201, env, request);
            }

            // Moderator & Superadmin: POST /api/mod/ping
            if (request.method === "POST" && path === "/api/mod/ping") {
                const session = await getSession(request, env);
                if (!session || (session.role !== "moderator" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                const payload = await request.json().catch(() => ({}));
                const message = cleanText(payload.message, MAX_REASON);
                const threadId = payload.threadId ? Number(payload.threadId) : null;
                if (!message) {
                    return json({ error: "Ping message is required" }, 400, env, request);
                }
                await env.DB.prepare(
                    "INSERT INTO admin_pings (from_username, message, thread_id) VALUES (?, ?, ?)"
                ).bind(session.username, message, threadId).run();
                return json({ ok: true }, 201, env, request);
            }

            // Admin & Superadmin: POST /api/admin/ban-by-name (ban user directly from thread/post)
            if (request.method === "POST" && path === "/api/admin/ban-by-name") {
                const session = await getSession(request, env);
                if (!session || (session.role !== "admin" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                const payload = await request.json().catch(() => ({}));
                const targetName = cleanText(payload.username, MAX_USERNAME);
                if (!targetName) return json({ error: "Username is required" }, 400, env, request);
                const target = await env.DB.prepare("SELECT id, username, role FROM users WHERE lower(username) = lower(?)")
                    .bind(targetName)
                    .first();
                if (!target) return json({ error: "User not found" }, 404, env, request);
                if (target.username.toLowerCase() === session.username.toLowerCase()) {
                    return json({ error: "You cannot ban yourself" }, 400, env, request);
                }
                if (session.role === "admin" && target.role === "admin") {
                    return json({ error: "Admins cannot ban other admins" }, 403, env, request);
                }
                await env.DB.prepare("UPDATE users SET banned = 1 WHERE id = ?").bind(target.id).run();
                await env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(target.username).run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin & Superadmin: GET /api/admin/pings
            if (request.method === "GET" && path === "/api/admin/pings") {
                const session = await getSession(request, env);
                if (!session || (session.role !== "admin" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                const { results } = await env.DB.prepare(
                    "SELECT id, from_username, message, thread_id, resolved, created_at FROM admin_pings ORDER BY resolved ASC, id DESC LIMIT 100"
                ).all();
                return json({ pings: results }, 200, env, request);
            }

            // Admin & Superadmin: PATCH /api/admin/pings/:id (resolve)
            const pingMatch = path.match(/^\/api\/admin\/pings\/(\d+)$/);
            if (request.method === "PATCH" && pingMatch) {
                const session = await getSession(request, env);
                if (!session || (session.role !== "admin" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                await env.DB.prepare("UPDATE admin_pings SET resolved = 1 WHERE id = ?")
                    .bind(Number(pingMatch[1]))
                    .run();
                return json({ ok: true }, 200, env, request);
            }

            // Superadmin ONLY: GET /api/superadmin/overview (users + warnings + pings)
            if (request.method === "GET" && path === "/api/superadmin/overview") {
                const session = await getSession(request, env);
                if (!session || session.role !== "superadmin") return json({ error: "Forbidden" }, 403, env, request);
                const { results: users } = await env.DB.prepare(
                    "SELECT id, username, role, banned, created_at FROM users ORDER BY id DESC LIMIT 200"
                ).all();
                const { results: warnings } = await env.DB.prepare(
                    "SELECT id, target_username, issued_by, reason, created_at FROM warnings ORDER BY id DESC LIMIT 100"
                ).all();
                const { results: pings } = await env.DB.prepare(
                    "SELECT id, from_username, message, thread_id, resolved, created_at FROM admin_pings ORDER BY resolved ASC, id DESC LIMIT 100"
                ).all();
                return json({ users, warnings, pings }, 200, env, request);
            }

            // Superadmin ONLY: PATCH /api/superadmin/users/:id (change role or ban/unban)
            const userMatch = path.match(/^\/api\/superadmin\/users\/(\d+)$/);
            if (request.method === "PATCH" && userMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "superadmin") return json({ error: "Forbidden" }, 403, env, request);
                const id = Number(userMatch[1]);
                const target = await env.DB.prepare("SELECT id, username, role, banned FROM users WHERE id = ?")
                    .bind(id)
                    .first();
                if (!target) return json({ error: "User not found" }, 404, env, request);
                if (target.username.toLowerCase() === session.username.toLowerCase()) {
                    return json({ error: "You cannot modify or ban yourself" }, 400, env, request);
                }

                const payload = await request.json().catch(() => ({}));
                const newRole = payload.role && ASSIGNABLE_ROLES.has(payload.role) ? payload.role : target.role;
                const newBanned = payload.banned !== undefined ? (payload.banned ? 1 : 0) : target.banned;

                await env.DB.prepare("UPDATE users SET role = ?, banned = ? WHERE id = ?")
                    .bind(newRole, newBanned, id)
                    .run();
                if (newBanned) {
                    await env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(target.username).run();
                } else {
                    await env.DB.prepare("UPDATE sessions SET role = ? WHERE username = ?")
                        .bind(newRole, target.username)
                        .run();
                }
                return json({ ok: true }, 200, env, request);
            }

            // Superadmin ONLY: DELETE /api/superadmin/users/:id
            if (request.method === "DELETE" && userMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "superadmin") return json({ error: "Forbidden" }, 403, env, request);
                const id = Number(userMatch[1]);
                const target = await env.DB.prepare("SELECT username FROM users WHERE id = ?").bind(id).first();
                if (target && target.username.toLowerCase() === session.username.toLowerCase()) {
                    return json({ error: "You cannot delete yourself" }, 400, env, request);
                }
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
