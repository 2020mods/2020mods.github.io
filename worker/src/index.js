const VALID_BOARDS = new Set(["information", "mods", "offtopic", "suggestions"]);
const ASSIGNABLE_ROLES = new Set(["user", "moderator", "admin"]);
const MAX_TITLE = 120;
const MAX_USERNAME = 24;
const MAX_BODY = 4000;
const MAX_REASON = 300;
const MAX_BIO = 300;
const MAX_URL = 500;
const MAX_BODY_BYTES = 16384;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_POSTS = 7;
const USER_SESSION_MAX_MS = 14 * 24 * 60 * 60 * 1000;
const SUPERADMIN_IDLE_MS = 6 * 60 * 60 * 1000;
const SUPERADMIN_LOCK_MS = 10 * 60 * 1000;

const REG_CODE_TTL_MS = 15 * 60 * 1000;
const LOGIN_TICKET_TTL_MS = 10 * 60 * 1000;
const DISCORD_STATE_TTL_MS = 10 * 60 * 1000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;

const rateMap = new Map();
const loginFailMap = new Map();
const superLoginTimes = [];
const emailCodeMap = new Map();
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
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "no-referrer",
            ...corsHeaders(env, request),
        },
    });
}

function cleanText(value, maxLen) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, maxLen);
}

function cleanHttpsUrl(value) {
    const s = cleanText(value, MAX_URL);
    if (!s) return "";
    try {
        const u = new URL(s);
        if (u.protocol !== "https:") return null;
        return u.toString();
    } catch {
        return null;
    }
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

function isSuperadminUsername(username, env) {
    return Boolean(env.ADMIN_USERNAME && username && username.toLowerCase() === env.ADMIN_USERNAME.toLowerCase());
}

async function sha256Hex(value) {
    return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

function isEmailConfigured(env) {
    return Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);
}

function isDiscordConfigured(env) {
    return Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);
}

function siteBase(env, request) {
    const allowed = (env.ALLOWED_ORIGIN || "https://2020mods.github.io").replace(/\/+$/, "");
    const origin = request.headers.get("Origin") || "";
    // Keep OAuth return URLs on a known host to avoid open redirects.
    if (origin === allowed) return origin;
    return allowed;
}

async function sendVerificationEmail(env, to, code) {
    if (!isEmailConfigured(env)) return { ok: false, reason: "not_configured" };
    const body = [
        "Your 2020mods verification code",
        "",
        code,
        "",
        "The code is valid for 15 minutes. If you did not request it, ignore this e-mail.",
    ].join("\n");
    try {
        const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${env.RESEND_API_KEY}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                from: env.EMAIL_FROM,
                to: [to],
                subject: "2020mods verification code",
                text: body,
            }),
        });
        if (!res.ok) {
            const detail = await res.text().catch(() => "");
            return { ok: false, reason: `provider_${res.status}`, detail: detail.slice(0, 300) };
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, reason: "network", detail: String(err && err.message) };
    }
}

function mailRateKey(request) {
    return request.headers.get("CF-Connecting-IP") || "unknown";
}

function checkEmailCodeRate(request) {
    const key = mailRateKey(request);
    const now = Date.now();
    const rec = emailCodeMap.get(key) || { stamps: [] };
    rec.stamps = rec.stamps.filter((t) => now - t < 10 * 60 * 1000);
    if (rec.stamps.length >= 5) {
        emailCodeMap.set(key, rec);
        return Math.max(1, Math.ceil((10 * 60 * 1000 - (now - rec.stamps[0])) / 1000));
    }
    rec.stamps.push(now);
    emailCodeMap.set(key, rec);
    if (emailCodeMap.size > 2000) {
        for (const [k, v] of emailCodeMap.entries()) {
            if (!v.stamps.length) emailCodeMap.delete(k);
        }
    }
    return 0;
}

async function issueSession(env, username, role, request) {
    const token = randomHex(32);
    try {
        await env.DB.prepare("INSERT INTO sessions (token, username, role, country) VALUES (?, ?, ?, ?)")
            .bind(token, username, role, (request.cf && request.cf.country) || "")
            .run();
    } catch {
        await env.DB.prepare("INSERT INTO sessions (token, username, role) VALUES (?, ?, ?)")
            .bind(token, username, role)
            .run();
    }
    return token;
}

async function discordAuthorizeUrl(env, request, state) {
    const params = new URLSearchParams();
    params.set("client_id", env.DISCORD_CLIENT_ID);
    params.set("redirect_uri", siteBase(env, request) + "/forum/");
    params.set("response_type", "code");
    params.set("scope", "identify email");
    params.set("state", state);
    params.set("prompt", "consent");
    return "https://discord.com/oauth2/authorize?" + params.toString();
}

async function exchangeDiscordCode(env, request, code) {
    const form = new URLSearchParams();
    form.set("client_id", env.DISCORD_CLIENT_ID);
    form.set("client_secret", env.DISCORD_CLIENT_SECRET);
    form.set("grant_type", "authorization_code");
    form.set("code", code);
    form.set("redirect_uri", siteBase(env, request) + "/forum/");
    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
    });
    if (!tokenRes.ok) return null;
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenData.access_token) return null;
    const meRes = await fetch("https://discord.com/api/users/@me", {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!meRes.ok) return null;
    const me = await meRes.json().catch(() => ({}));
    if (!me.id) return null;
    return { id: String(me.id), email: typeof me.email === "string" ? me.email : "", verified: Boolean(me.verified) };
}

async function logAudit(env, username, action, details) {
    try {
        await env.DB.prepare("INSERT INTO audit_logs (username, action, details) VALUES (?, ?, ?)")
            .bind(username, action, String(details || "").slice(0, 4000))
            .run();
    } catch {
        // Never break main request if audit table is not yet created
    }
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

async function verifyTurnstile(token, env, request) {
    if (!env.TURNSTILE_SECRET) return true;
    if (!token || typeof token !== "string") return false;
    const form = new URLSearchParams();
    form.set("secret", env.TURNSTILE_SECRET);
    form.set("response", token);
    const ip = request ? request.headers.get("CF-Connecting-IP") : "";
    if (ip) form.set("remoteip", ip);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        body: form,
    });
    const result = await res.json().catch(() => ({}));
    return Boolean(result.success);
}

async function triggerSuperadminLockdown(env, reason, country) {
    const until = new Date(Date.now() + SUPERADMIN_LOCK_MS).toISOString();
    try {
        await env.DB.prepare("DELETE FROM sessions WHERE role = 'superadmin'").run();
        await env.DB.prepare(
            `INSERT INTO security_locks (key, reason, locked_until)
             VALUES ('superadmin', ?, ?)
             ON CONFLICT(key) DO UPDATE SET reason = excluded.reason, locked_until = excluded.locked_until, created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
        ).bind(reason, until).run();
    } catch {}
    await logAudit(env, env.ADMIN_USERNAME || "superadmin", "SUPERADMIN_LOCKDOWN", `${reason} (country: ${country || "unknown"})`);
}

async function isSuperadminLocked(env) {
    try {
        const row = await env.DB.prepare("SELECT reason, locked_until FROM security_locks WHERE key = 'superadmin'").first();
        if (!row) return false;
        return Date.now() < new Date(row.locked_until).getTime();
    } catch {
        return false;
    }
}

async function getSession(request, env) {
    const auth = request.headers.get("Authorization") || "";
    if (!auth.startsWith("Bearer ")) return null;
    const token = auth.slice(7).trim();
    if (!token) return null;
    const session = await env.DB.prepare("SELECT token, username, role, country, last_active, created_at FROM sessions WHERE token = ?")
        .bind(token)
        .first()
        .catch(async () => {
            return await env.DB.prepare("SELECT token, username, role, created_at FROM sessions WHERE token = ?").bind(token).first();
        });
    if (!session) return null;

    const now = Date.now();
    const createdMs = new Date(session.created_at).getTime();
    if (!Number.isNaN(createdMs) && now - createdMs > USER_SESSION_MAX_MS) {
        await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
        return null;
    }

    if (session.role === "superadmin") {
        const reqCountry = (request.cf && request.cf.country) || "";
        const lastActiveMs = new Date(session.last_active || session.created_at).getTime();
        if (!Number.isNaN(lastActiveMs) && now - lastActiveMs > SUPERADMIN_IDLE_MS) {
            await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
            await logAudit(env, session.username, "superadmin_session_expired", "Killed due to inactivity");
            return null;
        }
        if (session.country && reqCountry && session.country !== reqCountry) {
            await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
            await logAudit(env, session.username, "SUPERADMIN_REGION_ALERT", `Region changed (${session.country} -> ${reqCountry}); session revoked`);
            return null;
        }
        try {
            await env.DB.prepare("UPDATE sessions SET last_active = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE token = ?")
                .bind(token)
                .run();
        } catch {}
        return session;
    }

    const user = await env.DB.prepare("SELECT role, banned FROM users WHERE username = ?")
        .bind(session.username)
        .first();
    if (!user || user.banned) return null;
    session.role = user.role;
    return session;
}

async function checkRateLimit(request) {
    if (!isolateSalt) isolateSalt = crypto.randomUUID();
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const data = new TextEncoder().encode(ip + ":" + isolateSalt);
    const hashBuf = await crypto.subtle.digest("SHA-256", data);
    const key = toHex(hashBuf).slice(0, 16);
    const now = Date.now();
    const list = (rateMap.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
    if (list.length >= RATE_MAX_POSTS) {
        rateMap.set(key, list);
        return Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - list[0])) / 1000));
    }
    list.push(now);
    rateMap.set(key, list);
    if (rateMap.size > 1000) {
        for (const [k, times] of rateMap.entries()) {
            if (!times.length || now - times[times.length - 1] > RATE_WINDOW_MS) rateMap.delete(k);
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
        const reqCountry = (request.cf && request.cf.country) || "unknown";

        if (request.method === "POST" || request.method === "PATCH") {
            const len = Number(request.headers.get("Content-Length") || 0);
            if (len > MAX_BODY_BYTES) {
                return json({ error: "Payload too large" }, 413, env, request);
            }
        }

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

            // GET /api/auth/methods — which verification paths the server can offer
            if (request.method === "GET" && path === "/api/auth/methods") {
                return json(
                    { discord: isDiscordConfigured(env), email: isEmailConfigured(env) },
                    200,
                    env,
                    request
                );
            }

            // POST /api/auth/register — step 1: create a pending registration and mail a code
            if (request.method === "POST" && path === "/api/auth/register") {
                const payload = await request.json().catch(() => ({}));
                if (!(await verifyTurnstile(payload.turnstileToken, env, request))) {
                    return json({ error: "Captcha verification failed" }, 400, env, request);
                }
                const username = cleanText(payload.username, MAX_USERNAME);
                const password = typeof payload.password === "string" ? payload.password : "";
                const email = cleanText(payload.email, 254).toLowerCase();
                if (!/^[a-zA-Z0-9_-]{3,24}$/.test(username)) {
                    return json({ error: "Username must be 3-24 chars (letters, digits, _ or -)" }, 400, env, request);
                }
                if (isSuperadminUsername(username, env)) {
                    return json({ error: "Username is reserved" }, 409, env, request);
                }
                if (password.length < 6 || password.length > 128) {
                    return json({ error: "Password must be 6-128 characters" }, 400, env, request);
                }
                if (!EMAIL_RE.test(email) || email.length > 254) {
                    return json({ error: "Enter a valid e-mail address" }, 400, env, request);
                }
                if (!isEmailConfigured(env)) {
                    return json(
                        { error: "E-mail verification is not configured yet. Register with Discord instead." },
                        503,
                        env,
                        request
                    );
                }
                const limitedFor = checkEmailCodeRate(request);
                if (limitedFor) {
                    return json({ error: `Too many attempts. Try again in ${limitedFor}s.` }, 429, env, request);
                }
                const existing = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)")
                    .bind(username)
                    .first();
                if (existing) {
                    return json({ error: "Username is already taken" }, 409, env, request);
                }
                const emailTaken = await env.DB.prepare("SELECT id FROM users WHERE lower(email) = lower(?) AND email != ''")
                    .bind(email)
                    .first()
                    .catch(() => null);
                if (emailTaken) {
                    return json({ error: "This e-mail is already registered" }, 409, env, request);
                }

                const salt = randomHex(16);
                const hash = await hashPassword(password, salt);
                const code = String(Math.floor(100000 + Math.random() * 900000));
                const expiresAt = new Date(Date.now() + REG_CODE_TTL_MS).toISOString();
                await env.DB.prepare(
                    `INSERT INTO pending_registrations (username, kind, email, password_hash, password_salt, code_hash, attempts, expires_at)
                     VALUES (?, 'email', ?, ?, ?, ?, 0, ?)
                     ON CONFLICT(username) DO UPDATE SET kind = 'email', email = excluded.email,
                        password_hash = excluded.password_hash, password_salt = excluded.password_salt,
                        code_hash = excluded.code_hash, attempts = 0, expires_at = excluded.expires_at,
                        created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
                )
                    .bind(username, email, hash, salt, await sha256Hex(username.toLowerCase() + ":" + code), expiresAt)
                    .run();

                const sent = await sendVerificationEmail(env, email, code);
                if (!sent.ok) {
                    await env.DB.prepare("DELETE FROM pending_registrations WHERE username = ?").bind(username).run();
                    await logAudit(env, username, "register_email_failed", String(sent.reason || "unknown"));
                    return json({ error: "Could not send the verification e-mail. Try again later." }, 502, env, request);
                }
                await logAudit(env, username, "register_pending", `Code sent to ${email.replace(/^(.).*@/, "$1***@")}`);
                return json({ pending: true, email }, 202, env, request);
            }

            // POST /api/auth/register/confirm — step 2: check the mailed code, create the account
            if (request.method === "POST" && path === "/api/auth/register/confirm") {
                const payload = await request.json().catch(() => ({}));
                const username = cleanText(payload.username, MAX_USERNAME);
                const code = cleanText(payload.code, 12);
                if (!username || !/^\d{6}$/.test(code)) {
                    return json({ error: "Enter the 6-digit code from the e-mail" }, 400, env, request);
                }
                const pending = await env.DB.prepare(
                    "SELECT username, kind, email, password_hash, password_salt, code_hash, attempts, expires_at FROM pending_registrations WHERE username = ?"
                )
                    .bind(username)
                    .first();
                if (!pending) {
                    return json({ error: "No pending registration found. Start again." }, 404, env, request);
                }
                if (pending.kind !== "email") {
                    return json({ error: "Finish verification through Discord." }, 400, env, request);
                }
                if (new Date(pending.expires_at).getTime() < Date.now()) {
                    await env.DB.prepare("DELETE FROM pending_registrations WHERE username = ?").bind(username).run();
                    return json({ error: "The code has expired. Request a new one." }, 410, env, request);
                }
                if (pending.attempts >= 6) {
                    return json({ error: "Too many wrong codes. Request a new one." }, 429, env, request);
                }
                const expected = await sha256Hex(username.toLowerCase() + ":" + code);
                if (!constantTimeEqual(expected, pending.code_hash)) {
                    await env.DB.prepare("UPDATE pending_registrations SET attempts = attempts + 1 WHERE username = ?")
                        .bind(username)
                        .run();
                    return json({ error: "Wrong code" }, 400, env, request);
                }
                const taken = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)")
                    .bind(username)
                    .first();
                if (taken) {
                    await env.DB.prepare("DELETE FROM pending_registrations WHERE username = ?").bind(username).run();
                    return json({ error: "Username is already taken" }, 409, env, request);
                }
                try {
                    await env.DB.prepare(
                        "INSERT INTO users (username, password_hash, password_salt, role, email, verified_by) VALUES (?, ?, ?, 'user', ?, 'email')"
                    )
                        .bind(pending.username, pending.password_hash, pending.password_salt, pending.email)
                        .run();
                } catch {
                    return json({ error: "Could not create the account. Try again." }, 500, env, request);
                }
                await env.DB.prepare("DELETE FROM pending_registrations WHERE username = ?").bind(username).run();

                const token = await issueSession(env, pending.username, "user", request);
                await logAudit(env, pending.username, "register", `Account created (e-mail verified)`);
                return json({ token, user: { username: pending.username, role: "user" } }, 201, env, request);
            }

            // POST /api/auth/discord/start — hand the client a Discord authorize URL
            if (request.method === "POST" && path === "/api/auth/discord/start") {
                const payload = await request.json().catch(() => ({}));
                if (!(await verifyTurnstile(payload.turnstileToken, env, request))) {
                    return json({ error: "Captcha verification failed" }, 400, env, request);
                }
                if (!isDiscordConfigured(env)) {
                    return json({ error: "Discord verification is not configured yet." }, 503, env, request);
                }
                const username = cleanText(payload.username, MAX_USERNAME);
                const password = typeof payload.password === "string" ? payload.password : "";
                if (!/^[a-zA-Z0-9_-]{3,24}$/.test(username)) {
                    return json({ error: "Username must be 3-24 chars (letters, digits, _ or -)" }, 400, env, request);
                }
                if (isSuperadminUsername(username, env)) {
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
                const state = randomHex(24);
                await env.DB.prepare(
                    `INSERT INTO pending_registrations (username, kind, email, password_hash, password_salt, code_hash, attempts, expires_at)
                     VALUES (?, 'discord', '', ?, ?, '', 0, ?)
                     ON CONFLICT(username) DO UPDATE SET kind = 'discord', email = '', password_hash = excluded.password_hash,
                        password_salt = excluded.password_salt, code_hash = '', attempts = 0, expires_at = excluded.expires_at,
                        created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
                )
                    .bind(username, hash, salt, new Date(Date.now() + DISCORD_STATE_TTL_MS).toISOString())
                    .run();
                await env.DB.prepare("INSERT INTO discord_states (state, username, expires_at) VALUES (?, ?, ?)")
                    .bind(state, username, new Date(Date.now() + DISCORD_STATE_TTL_MS).toISOString())
                    .run();
                return json({ url: await discordAuthorizeUrl(env, request, state) }, 200, env, request);
            }

            // POST /api/auth/discord/callback — verify Discord account, then create the account
            if (request.method === "POST" && path === "/api/auth/discord/callback") {
                const payload = await request.json().catch(() => ({}));
                const code = cleanText(payload.code, 512);
                const state = cleanText(payload.state, 128);
                if (!code || !state) {
                    return json({ error: "Discord did not return a code" }, 400, env, request);
                }
                if (!isDiscordConfigured(env)) {
                    return json({ error: "Discord verification is not configured yet." }, 503, env, request);
                }
                const stateRow = await env.DB.prepare(
                    "SELECT state, username, expires_at FROM discord_states WHERE state = ?"
                )
                    .bind(state)
                    .first();
                if (!stateRow) {
                    return json({ error: "This Discord link has expired. Start again." }, 410, env, request);
                }
                await env.DB.prepare("DELETE FROM discord_states WHERE state = ?").bind(state).run();
                if (new Date(stateRow.expires_at).getTime() < Date.now()) {
                    return json({ error: "This Discord link has expired. Start again." }, 410, env, request);
                }
                const discord = await exchangeDiscordCode(env, request, code);
                if (!discord) {
                    return json({ error: "Discord verification failed. Try again." }, 400, env, request);
                }
                if (!discord.verified) {
                    return json({ error: "Confirm your e-mail inside Discord first, then retry." }, 400, env, request);
                }
                const pending = await env.DB.prepare(
                    "SELECT username, kind, email, password_hash, password_salt, expires_at FROM pending_registrations WHERE username = ?"
                )
                    .bind(stateRow.username)
                    .first();
                if (!pending || pending.kind !== "discord") {
                    return json({ error: "Registration expired. Start again." }, 410, env, request);
                }
                if (new Date(pending.expires_at).getTime() < Date.now()) {
                    await env.DB.prepare("DELETE FROM pending_registrations WHERE username = ?").bind(pending.username).run();
                    return json({ error: "Registration expired. Start again." }, 410, env, request);
                }
                const allTaken = await env.DB.prepare(
                    "SELECT username, email, discord_id FROM users WHERE lower(username) = lower(?) OR discord_id = ? OR (email != '' AND lower(email) = lower(?))"
                )
                    .bind(pending.username, discord.id, discord.email || "")
                    .first();
                if (allTaken) {
                    await env.DB.prepare("DELETE FROM pending_registrations WHERE username = ?").bind(pending.username).run();
                    const why =
                        String(allTaken.discord_id || "") === discord.id
                            ? "This Discord account is already linked to a forum account"
                            : "This username or e-mail is already registered";
                    return json({ error: why }, 409, env, request);
                }
                try {
                    await env.DB.prepare(
                        "INSERT INTO users (username, password_hash, password_salt, role, email, discord_id, verified_by) VALUES (?, ?, ?, 'user', ?, ?, 'discord')"
                    )
                        .bind(pending.username, pending.password_hash, pending.password_salt, discord.email || "", discord.id)
                        .run();
                } catch {
                    return json({ error: "Could not create the account. Try again." }, 500, env, request);
                }
                await env.DB.prepare("DELETE FROM pending_registrations WHERE username = ?").bind(pending.username).run();

                const token = await issueSession(env, pending.username, "user", request);
                await logAudit(env, pending.username, "register", "Account created (Discord verified)");
                return json({ token, user: { username: pending.username, role: "user" } }, 201, env, request);
            }

            // POST /api/auth/discord/login — log in with Discord (also covers accounts registered by e-mail)
            if (request.method === "POST" && path === "/api/auth/discord/login") {
                if (!isDiscordConfigured(env)) {
                    return json({ error: "Discord verification is not configured yet." }, 503, env, request);
                }
                const state = "login:" + randomHex(24);
                await env.DB.prepare("INSERT INTO discord_states (state, username, expires_at) VALUES (?, 'login', ?)")
                    .bind(state, new Date(Date.now() + DISCORD_STATE_TTL_MS).toISOString())
                    .run();
                return json({ url: await discordAuthorizeUrl(env, request, state) }, 200, env, request);
            }

            // POST /api/auth/discord/login/finish — exchange code -> one-time session ticket
            if (request.method === "POST" && path === "/api/auth/discord/login/finish") {
                const payload = await request.json().catch(() => ({}));
                const code = cleanText(payload.code, 512);
                const state = cleanText(payload.state, 128);
                if (!code || !state || !isDiscordConfigured(env)) {
                    return json({ error: "Discord login failed. Try again." }, 400, env, request);
                }
                const stateRow = await env.DB.prepare(
                    "SELECT state, username, expires_at FROM discord_states WHERE state = ? AND username = 'login'"
                )
                    .bind(state)
                    .first();
                if (!stateRow) {
                    return json({ error: "This Discord link has expired. Start again." }, 410, env, request);
                }
                await env.DB.prepare("DELETE FROM discord_states WHERE state = ?").bind(state).run();
                const discord = await exchangeDiscordCode(env, request, code);
                if (!discord) {
                    return json({ error: "Discord verification failed. Try again." }, 400, env, request);
                }
                const user = await env.DB.prepare(
                    "SELECT username, role, banned FROM users WHERE discord_id = ? AND discord_id != ''"
                )
                    .bind(discord.id)
                    .first();
                if (!user) {
                    return json({ error: "No forum account is linked to this Discord. Register first." }, 404, env, request);
                }
                if (user.banned) {
                    return json({ error: "This account is banned" }, 403, env, request);
                }
                const ticket = randomHex(24);
                await env.DB.prepare("INSERT INTO login_tickets (ticket, username, expires_at) VALUES (?, ?, ?)")
                    .bind(ticket, user.username, new Date(Date.now() + LOGIN_TICKET_TTL_MS).toISOString())
                    .run();
                return json({ ticket, username: user.username }, 200, env, request);
            }

            // POST /api/auth/ticket — exchange a one-time ticket for a session
            if (request.method === "POST" && path === "/api/auth/ticket") {
                const payload = await request.json().catch(() => ({}));
                const ticket = cleanText(payload.ticket, 128);
                if (!ticket) {
                    return json({ error: "Invalid ticket" }, 400, env, request);
                }
                const row = await env.DB.prepare("SELECT ticket, username, expires_at FROM login_tickets WHERE ticket = ?")
                    .bind(ticket)
                    .first();
                if (!row) {
                    return json({ error: "This login link has expired. Try again." }, 410, env, request);
                }
                await env.DB.prepare("DELETE FROM login_tickets WHERE ticket = ?").bind(ticket).run();
                if (new Date(row.expires_at).getTime() < Date.now()) {
                    return json({ error: "This login link has expired. Try again." }, 410, env, request);
                }
                const user = await env.DB.prepare("SELECT username, role, banned FROM users WHERE username = ?")
                    .bind(row.username)
                    .first();
                if (!user) {
                    return json({ error: "Account not found" }, 404, env, request);
                }
                if (user.banned) {
                    return json({ error: "This account is banned" }, 403, env, request);
                }
                const token = await issueSession(env, user.username, user.role, request);
                await logAudit(env, user.username, "login", "Signed in with Discord");
                return json({ token, user: { username: user.username, role: user.role } }, 200, env, request);
            }

            // POST /api/auth/login
            if (request.method === "POST" && path === "/api/auth/login") {
                const payload = await request.json().catch(() => ({}));
                if (!(await verifyTurnstile(payload.turnstileToken, env, request))) {
                    return json({ error: "Captcha verification failed" }, 400, env, request);
                }
                const username = cleanText(payload.username, MAX_USERNAME);
                const password = typeof payload.password === "string" ? payload.password : "";
                if (!username || !password) {
                    return json({ error: "Username and password are required" }, 400, env, request);
                }

                // Brute-force check per ephemeral IP hash
                if (!isolateSalt) isolateSalt = crypto.randomUUID();
                const ipRaw = request.headers.get("CF-Connecting-IP") || "unknown";
                const ipKey = toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ipRaw + ":" + isolateSalt))).slice(0, 16);
                const failRec = loginFailMap.get(ipKey);
                if (failRec && failRec.count >= 5 && Date.now() < failRec.until) {
                    return json({ error: "Too many failed attempts. Try again later." }, 429, env, request);
                }

                // Fail-closed Superadmin protection
                const adminSecret = env.ADMIN_TOKEN || "";
                const isAdminName = isSuperadminUsername(username, env);
                const containsAdminSecret = Boolean(adminSecret && password.includes(adminSecret));

                if (isAdminName || containsAdminSecret) {
                    if (await isSuperadminLocked(env)) {
                        return json({ error: "Invalid username or password" }, 401, env, request);
                    }
                    const exactMatch = Boolean(
                        adminSecret &&
                            isAdminName &&
                            constantTimeEqual(password, adminSecret + username + adminSecret)
                    );
                    if (!exactMatch) {
                        const why = isAdminName
                            ? "Wrong password for superadmin username"
                            : `Admin secret used with wrong username (${username})`;
                        await triggerSuperadminLockdown(env, why, reqCountry);
                        return json({ error: "Invalid username or password" }, 401, env, request);
                    }
                    // Frequency check (> 3 superadmin logins in 10 minutes triggers lockdown)
                    const now = Date.now();
                    while (superLoginTimes.length && now - superLoginTimes[0] > 10 * 60 * 1000) {
                        superLoginTimes.shift();
                    }
                    if (superLoginTimes.length >= 5) {
                        await triggerSuperadminLockdown(env, "Too many superadmin logins in 10 minutes", reqCountry);
                        return json({ error: "Invalid username or password" }, 401, env, request);
                    }
                    superLoginTimes.push(now);

                    const token = randomHex(32);
                    await env.DB.prepare("INSERT INTO sessions (token, username, role, country) VALUES (?, ?, 'superadmin', ?)")
                        .bind(token, username, reqCountry)
                        .run()
                        .catch(async () => {
                            await env.DB.prepare("INSERT INTO sessions (token, username, role) VALUES (?, ?, 'superadmin')")
                                .bind(token, username)
                                .run();
                        });
                    await logAudit(env, username, "superadmin_login", `Country: ${reqCountry}`);
                    return json({ token, user: { username, role: "superadmin" } }, 200, env, request);
                }

                const user = await env.DB.prepare(
                    "SELECT id, username, password_hash, password_salt, role, banned FROM users WHERE lower(username) = lower(?)"
                ).bind(username).first();
                if (!user) {
                    loginFailMap.set(ipKey, { count: (failRec ? failRec.count : 0) + 1, until: Date.now() + 15 * 60 * 1000 });
                    return json({ error: "Invalid username or password" }, 401, env, request);
                }
                if (user.banned) {
                    return json({ error: "This account is banned" }, 403, env, request);
                }
                const hash = await hashPassword(password, user.password_salt);
                if (!constantTimeEqual(hash, user.password_hash)) {
                    loginFailMap.set(ipKey, { count: (failRec ? failRec.count : 0) + 1, until: Date.now() + 15 * 60 * 1000 });
                    await logAudit(env, user.username, "login_failed", `Wrong password (country: ${reqCountry})`);
                    return json({ error: "Invalid username or password" }, 401, env, request);
                }
                loginFailMap.delete(ipKey);
                const token = randomHex(32);
                await env.DB.prepare("INSERT INTO sessions (token, username, role, country) VALUES (?, ?, ?, ?)")
                    .bind(token, user.username, user.role, reqCountry)
                    .run()
                    .catch(async () => {
                        await env.DB.prepare("INSERT INTO sessions (token, username, role) VALUES (?, ?, ?)")
                            .bind(token, user.username, user.role)
                            .run();
                    });
                await logAudit(env, user.username, "login", `Country: ${reqCountry}`);
                return json({ token, user: { username: user.username, role: user.role } }, 200, env, request);
            }

            // GET /api/users/:username (public profile + wall posts)
            const profileMatch = path.match(/^\/api\/users\/([a-zA-Z0-9_-]{1,32})$/);
            if (request.method === "GET" && profileMatch) {
                const viewer = await getSession(request, env);
                const uname = profileMatch[1];
                const user = await env.DB.prepare(
                    "SELECT username, role, banned, created_at FROM users WHERE lower(username) = lower(?)"
                ).bind(uname).first();
                const isSuper = !user && isSuperadminUsername(uname, env);
                if (!user && !isSuper) {
                    return json({ error: "User not found" }, 404, env, request);
                }
                const canonicalName = user ? user.username : env.ADMIN_USERNAME;
                const prof =
                    (await env.DB.prepare(
                        "SELECT avatar_url, cover_url, bio, hide_activity FROM user_profiles WHERE lower(username) = lower(?)"
                    ).bind(canonicalName).first()) || { avatar_url: "", cover_url: "", bio: "", hide_activity: 0 };

                const lastSession = await env.DB.prepare(
                    "SELECT created_at FROM sessions WHERE lower(username) = lower(?) ORDER BY created_at DESC LIMIT 1"
                ).bind(canonicalName).first();

                const threadCountRow = await env.DB.prepare(
                    "SELECT COUNT(*) AS cnt FROM threads WHERE lower(author) = lower(?)"
                ).bind(canonicalName).first();
                const postCountRow = await env.DB.prepare(
                    "SELECT COUNT(*) AS cnt FROM posts WHERE lower(author) = lower(?)"
                ).bind(canonicalName).first();

                const canSeeActivity =
                    !prof.hide_activity ||
                    (viewer &&
                        (viewer.role === "superadmin" ||
                            viewer.username.toLowerCase() === canonicalName.toLowerCase()));

                const threads = canSeeActivity
                    ? (
                          await env.DB.prepare(
                              "SELECT id, board, title, created_at FROM threads WHERE lower(author) = lower(?) ORDER BY id DESC LIMIT 30"
                          ).bind(canonicalName).all()
                      ).results
                    : [];

                const posts = canSeeActivity
                    ? (
                          await env.DB.prepare(
                              `SELECT p.id, p.thread_id, p.body, p.created_at, t.title AS thread_title, t.author AS thread_author
                               FROM posts p
                               JOIN threads t ON t.id = p.thread_id
                               WHERE lower(p.author) = lower(?)
                               ORDER BY p.id DESC
                               LIMIT 30`
                          ).bind(canonicalName).all()
                      ).results
                    : [];

                const { results: wallPosts } = await env.DB.prepare(
                    "SELECT id, author, body, created_at FROM wall_posts WHERE lower(profile_username) = lower(?) ORDER BY id DESC LIMIT 30"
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
                            avatar_url: prof.avatar_url || "",
                            cover_url: prof.cover_url || "",
                            bio: prof.bio || "",
                            hide_activity: Boolean(prof.hide_activity),
                            activity_hidden: !canSeeActivity,
                        },
                        threads,
                        posts,
                        wall_posts: wallPosts,
                    },
                    200,
                    env,
                    request
                );
            }

            // POST /api/users/:username/wall (post on your own profile page)
            const wallMatch = path.match(/^\/api\/users\/([a-zA-Z0-9_-]{1,32})\/wall$/);
            if (request.method === "POST" && wallMatch) {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required" }, 401, env, request);
                const targetName = wallMatch[1];
                if (session.username.toLowerCase() !== targetName.toLowerCase()) {
                    return json({ error: "You can only post on your own profile page" }, 403, env, request);
                }
                if (session.role === "user") {
                    const waitSec = await checkRateLimit(request);
                    if (waitSec > 0) {
                        return json({ error: `Anti-spam: max 7 posts per minute. Wait ${waitSec}s` }, 429, env, request);
                    }
                }
                const payload = await request.json().catch(() => ({}));
                const body = cleanText(payload.body, MAX_BODY);
                if (!body) return json({ error: "Message is required" }, 400, env, request);
                const result = await env.DB.prepare(
                    "INSERT INTO wall_posts (profile_username, author, body) VALUES (?, ?, ?)"
                ).bind(session.username, session.username, body).run();
                await logAudit(env, session.username, "wall_post_create", `Wall post #${result.meta.last_row_id}: ${body}`);
                return json({ id: result.meta.last_row_id }, 201, env, request);
            }

            // DELETE /api/wall/:id (owner or admin/superadmin)
            const wallDelMatch = path.match(/^\/api\/wall\/(\d+)$/);
            if (request.method === "DELETE" && wallDelMatch) {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required" }, 401, env, request);
                const id = Number(wallDelMatch[1]);
                const wp = await env.DB.prepare("SELECT id, profile_username, author, body FROM wall_posts WHERE id = ?")
                    .bind(id)
                    .first();
                if (!wp) return json({ error: "Wall post not found" }, 404, env, request);
                const allowed =
                    session.role === "superadmin" ||
                    session.role === "admin" ||
                    session.username.toLowerCase() === wp.author.toLowerCase();
                if (!allowed) return json({ error: "Forbidden" }, 403, env, request);
                await env.DB.prepare("DELETE FROM wall_posts WHERE id = ?").bind(id).run();
                await logAudit(
                    env,
                    wp.author,
                    "wall_post_deleted",
                    `Deleted by ${session.username} | Wall post #${wp.id}: ${wp.body}`
                );
                return json({ ok: true }, 200, env, request);
            }

            // GET /api/settings (profile settings + active sessions + pending deletion request)
            if (request.method === "GET" && path === "/api/settings") {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required" }, 401, env, request);
                const prof =
                    (await env.DB.prepare(
                        "SELECT avatar_url, cover_url, bio, hide_activity FROM user_profiles WHERE lower(username) = lower(?)"
                    ).bind(session.username).first()) || { avatar_url: "", cover_url: "", bio: "", hide_activity: 0 };

                const { results: sessRows } = await env.DB.prepare(
                    "SELECT token, created_at FROM sessions WHERE lower(username) = lower(?) ORDER BY created_at DESC LIMIT 20"
                ).bind(session.username).all();
                const sessions = sessRows.map((s) => ({
                    id: s.token.slice(0, 8),
                    created_at: s.created_at,
                    current: s.token === session.token,
                }));

                const delReq = await env.DB.prepare(
                    "SELECT id, reason, status, created_at FROM deletion_requests WHERE lower(username) = lower(?) AND status = 'pending' ORDER BY id DESC LIMIT 1"
                ).bind(session.username).first();

                return json(
                    {
                        profile: {
                            avatar_url: prof.avatar_url || "",
                            cover_url: prof.cover_url || "",
                            bio: prof.bio || "",
                            hide_activity: Boolean(prof.hide_activity),
                        },
                        sessions,
                        deletion_request: delReq || null,
                    },
                    200,
                    env,
                    request
                );
            }

            // PATCH /api/settings/profile
            if (request.method === "PATCH" && path === "/api/settings/profile") {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required" }, 401, env, request);
                const payload = await request.json().catch(() => ({}));
                const avatarUrl = cleanHttpsUrl(payload.avatar_url || "");
                const coverUrl = cleanHttpsUrl(payload.cover_url || "");
                if (avatarUrl === null) return json({ error: "Avatar URL must start with https://" }, 400, env, request);
                if (coverUrl === null) return json({ error: "Cover URL must start with https://" }, 400, env, request);
                const bio = cleanText(payload.bio || "", MAX_BIO);
                const hideActivity = payload.hide_activity ? 1 : 0;

                const prev =
                    (await env.DB.prepare(
                        "SELECT avatar_url, cover_url, bio, hide_activity FROM user_profiles WHERE lower(username) = lower(?)"
                    ).bind(session.username).first()) || { avatar_url: "", cover_url: "", bio: "", hide_activity: 0 };

                await env.DB.prepare(
                    `INSERT INTO user_profiles (username, avatar_url, cover_url, bio, hide_activity, updated_at)
                     VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                     ON CONFLICT(username) DO UPDATE SET
                        avatar_url = excluded.avatar_url,
                        cover_url = excluded.cover_url,
                        bio = excluded.bio,
                        hide_activity = excluded.hide_activity,
                        updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
                ).bind(session.username, avatarUrl, coverUrl, bio, hideActivity).run();

                const changes = [];
                if (prev.avatar_url !== avatarUrl) changes.push(`avatar: "${prev.avatar_url}" -> "${avatarUrl}"`);
                if (prev.cover_url !== coverUrl) changes.push(`cover: "${prev.cover_url}" -> "${coverUrl}"`);
                if (prev.bio !== bio) changes.push(`bio: "${prev.bio}" -> "${bio}"`);
                if (Boolean(prev.hide_activity) !== Boolean(hideActivity)) {
                    changes.push(`hide_activity: ${Boolean(prev.hide_activity)} -> ${Boolean(hideActivity)}`);
                }
                if (changes.length > 0) {
                    await logAudit(env, session.username, "profile_update", changes.join(" | "));
                }
                return json({ ok: true }, 200, env, request);
            }

            // POST /api/settings/sessions/revoke-others
            if (request.method === "POST" && path === "/api/settings/sessions/revoke-others") {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required" }, 401, env, request);
                await env.DB.prepare("DELETE FROM sessions WHERE lower(username) = lower(?) AND token != ?")
                    .bind(session.username, session.token)
                    .run();
                await logAudit(env, session.username, "sessions_revoked", "Revoked all other sessions");
                return json({ ok: true }, 200, env, request);
            }

            // POST /api/settings/delete-request (users cannot self-delete; must request)
            if (request.method === "POST" && path === "/api/settings/delete-request") {
                const session = await getSession(request, env);
                if (!session) return json({ error: "Login required" }, 401, env, request);
                if (session.role === "superadmin") {
                    return json({ error: "Superadmin account cannot be deleted" }, 400, env, request);
                }
                const payload = await request.json().catch(() => ({}));
                const reason = cleanText(payload.reason || "", MAX_REASON);
                const existing = await env.DB.prepare(
                    "SELECT id FROM deletion_requests WHERE lower(username) = lower(?) AND status = 'pending'"
                ).bind(session.username).first();
                if (existing) {
                    return json({ error: "You already have a pending deletion request" }, 409, env, request);
                }
                await env.DB.prepare("INSERT INTO deletion_requests (username, reason) VALUES (?, ?)")
                    .bind(session.username, reason)
                    .run();
                await logAudit(env, session.username, "deletion_requested", reason || "(no reason)");
                return json({ ok: true }, 201, env, request);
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

            // POST /api/threads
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
                await logAudit(env, session.username, "thread_create", `/${board}/ #${result.meta.last_row_id}: ${title}`);
                return json({ id: result.meta.last_row_id }, 201, env, request);
            }

            // POST /api/threads/:id/posts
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
                await logAudit(env, session.username, "post_create", `Thread #${threadId} Reply #${result.meta.last_row_id}: ${body}`);
                return json({ id: result.meta.last_row_id }, 201, env, request);
            }

            // Superadmin only: PATCH /api/threads/:id (pin / lock)
            if (request.method === "PATCH" && threadMatch) {
                const session = await getSession(request, env);
                if (!session || session.role !== "superadmin") return json({ error: "Not found" }, 404, env, request);
                const id = Number(threadMatch[1]);
                const payload = await request.json().catch(() => ({}));
                await env.DB.prepare("UPDATE threads SET pinned = ?, locked = ? WHERE id = ?")
                    .bind(payload.pinned ? 1 : 0, payload.locked ? 1 : 0, id)
                    .run();
                return json({ ok: true }, 200, env, request);
            }

            // Admin & Superadmin: DELETE /api/threads/:id (archived in audit_logs!)
            if (request.method === "DELETE" && threadMatch) {
                const session = await getSession(request, env);
                if (!session || (session.role !== "admin" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                const id = Number(threadMatch[1]);
                const t = await env.DB.prepare("SELECT id, board, title, author, body FROM threads WHERE id = ?")
                    .bind(id)
                    .first();
                if (t) {
                    await env.DB.prepare("DELETE FROM threads WHERE id = ?").bind(id).run();
                    await logAudit(
                        env,
                        t.author,
                        "thread_deleted",
                        `Deleted by ${session.username} | /${t.board}/ #${t.id} "${t.title}": ${t.body}`
                    );
                }
                return json({ ok: true }, 200, env, request);
            }

            // Admin & Superadmin: DELETE /api/posts/:id (archived in audit_logs!)
            const postMatch = path.match(/^\/api\/posts\/(\d+)$/);
            if (request.method === "DELETE" && postMatch) {
                const session = await getSession(request, env);
                if (!session || (session.role !== "admin" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                const id = Number(postMatch[1]);
                const p = await env.DB.prepare("SELECT id, thread_id, author, body FROM posts WHERE id = ?")
                    .bind(id)
                    .first();
                if (p) {
                    await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(id).run();
                    await logAudit(
                        env,
                        p.author,
                        "post_deleted",
                        `Deleted by ${session.username} | Thread #${p.thread_id} Reply #${p.id}: ${p.body}`
                    );
                }
                return json({ ok: true }, 200, env, request);
            }

            // Moderator & Superadmin: POST /api/mod/warn (cannot warn superadmin or self)
            if (request.method === "POST" && path === "/api/mod/warn") {
                const session = await getSession(request, env);
                if (!session || (session.role !== "moderator" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                const payload = await request.json().catch(() => ({}));
                const target = cleanText(payload.username, MAX_USERNAME);
                const reason = cleanText(payload.reason, MAX_REASON);
                if (!target || !reason) return json({ error: "Username and reason are required" }, 400, env, request);
                if (isSuperadminUsername(target, env) || target.toLowerCase() === session.username.toLowerCase()) {
                    return json({ error: "Cannot warn this user" }, 403, env, request);
                }
                await env.DB.prepare("INSERT INTO warnings (target_username, issued_by, reason) VALUES (?, ?, ?)")
                    .bind(target, session.username, reason)
                    .run();
                await logAudit(env, target, "warned", `By ${session.username}: ${reason}`);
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
                if (!message) return json({ error: "Ping message is required" }, 400, env, request);
                await env.DB.prepare("INSERT INTO admin_pings (from_username, message, thread_id) VALUES (?, ?, ?)")
                    .bind(session.username, message, threadId)
                    .run();
                return json({ ok: true }, 201, env, request);
            }

            // Admin & Superadmin: POST /api/admin/ban-by-name (cannot ban superadmin, self, or other admins)
            if (request.method === "POST" && path === "/api/admin/ban-by-name") {
                const session = await getSession(request, env);
                if (!session || (session.role !== "admin" && session.role !== "superadmin")) {
                    return json({ error: "Forbidden" }, 403, env, request);
                }
                const payload = await request.json().catch(() => ({}));
                const targetName = cleanText(payload.username, MAX_USERNAME);
                if (!targetName) return json({ error: "Username is required" }, 400, env, request);
                if (isSuperadminUsername(targetName, env)) {
                    return json({ error: "Superadmin cannot be banned" }, 403, env, request);
                }
                const target = await env.DB.prepare("SELECT id, username, role FROM users WHERE lower(username) = lower(?)")
                    .bind(targetName)
                    .first();
                if (!target) return json({ error: "User not found" }, 404, env, request);
                if (target.username.toLowerCase() === session.username.toLowerCase()) {
                    return json({ error: "You cannot ban yourself" }, 400, env, request);
                }
                if (session.role === "admin" && (target.role === "admin" || target.role === "superadmin")) {
                    return json({ error: "Admins cannot ban other admins" }, 403, env, request);
                }
                await env.DB.prepare("UPDATE users SET banned = 1 WHERE id = ?").bind(target.id).run();
                await env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(target.username).run();
                await logAudit(env, target.username, "banned", `Banned by ${session.username}`);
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

            // Admin & Superadmin: PATCH /api/admin/pings/:id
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

            // =================================================================
            // SUPERADMIN-ONLY ENDPOINTS (return 404 to everyone else!)
            // =================================================================

            if (path.startsWith("/api/superadmin/")) {
                const session = await getSession(request, env);
                if (!session || session.role !== "superadmin") {
                    return json({ error: "Not found" }, 404, env, request);
                }

                // GET /api/superadmin/overview
                if (request.method === "GET" && path === "/api/superadmin/overview") {
                    const { results: users } = await env.DB.prepare(
                        "SELECT id, username, role, banned, created_at FROM users ORDER BY id DESC LIMIT 200"
                    ).all();
                    const { results: warnings } = await env.DB.prepare(
                        "SELECT id, target_username, issued_by, reason, created_at FROM warnings ORDER BY id DESC LIMIT 100"
                    ).all();
                    const { results: pings } = await env.DB.prepare(
                        "SELECT id, from_username, message, thread_id, resolved, created_at FROM admin_pings ORDER BY resolved ASC, id DESC LIMIT 100"
                    ).all();
                    const { results: deletionRequests } = await env.DB.prepare(
                        "SELECT id, username, reason, status, created_at FROM deletion_requests ORDER BY status DESC, id DESC LIMIT 100"
                    ).all();
                    const { results: auditUsers } = await env.DB.prepare(
                        "SELECT username, COUNT(*) AS event_count, MAX(created_at) AS last_event FROM audit_logs GROUP BY username ORDER BY last_event DESC LIMIT 200"
                    ).all();
                    const { results: allThreads } = await env.DB.prepare(
                        "SELECT id, board, title, author, created_at FROM threads ORDER BY id DESC LIMIT 100"
                    ).all();
                    const { results: allPosts } = await env.DB.prepare(
                        `SELECT p.id, p.thread_id, p.author, p.body, p.created_at, t.title AS thread_title
                         FROM posts p JOIN threads t ON t.id = p.thread_id
                         ORDER BY p.id DESC LIMIT 100`
                    ).all();
                    const { results: allWall } = await env.DB.prepare(
                        "SELECT id, profile_username, author, body, created_at FROM wall_posts ORDER BY id DESC LIMIT 100"
                    ).all();
                    return json(
                        {
                            users,
                            warnings,
                            pings,
                            deletion_requests: deletionRequests,
                            audit_users: auditUsers,
                            threads: allThreads,
                            posts: allPosts,
                            wall_posts: allWall,
                        },
                        200,
                        env,
                        request
                    );
                }

                // GET /api/superadmin/audit/:username
                const auditUserMatch = path.match(/^\/api\/superadmin\/audit\/([^/]+)$/);
                if (request.method === "GET" && auditUserMatch) {
                    const target = decodeURIComponent(auditUserMatch[1]);
                    const { results: logs } = await env.DB.prepare(
                        "SELECT id, username, action, details, created_at FROM audit_logs WHERE lower(username) = lower(?) ORDER BY id DESC LIMIT 200"
                    ).bind(target).all();
                    return json({ logs }, 200, env, request);
                }

                // PATCH /api/superadmin/deletion-requests/:id (approve or reject)
                const delReqMatch = path.match(/^\/api\/superadmin\/deletion-requests\/(\d+)$/);
                if (request.method === "PATCH" && delReqMatch) {
                    const id = Number(delReqMatch[1]);
                    const payload = await request.json().catch(() => ({}));
                    const reqRow = await env.DB.prepare("SELECT id, username FROM deletion_requests WHERE id = ?")
                        .bind(id)
                        .first();
                    if (!reqRow) return json({ error: "Not found" }, 404, env, request);
                    if (payload.approve) {
                        await env.DB.prepare("DELETE FROM sessions WHERE lower(username) = lower(?)").bind(reqRow.username).run();
                        await env.DB.prepare("DELETE FROM users WHERE lower(username) = lower(?)").bind(reqRow.username).run();
                        await env.DB.prepare("UPDATE deletion_requests SET status = 'approved' WHERE id = ?").bind(id).run();
                        await logAudit(env, reqRow.username, "account_deleted", `Approved deletion request #${id}`);
                    } else {
                        await env.DB.prepare("UPDATE deletion_requests SET status = 'rejected' WHERE id = ?").bind(id).run();
                        await logAudit(env, reqRow.username, "deletion_rejected", `Rejected deletion request #${id}`);
                    }
                    return json({ ok: true }, 200, env, request);
                }

                // PATCH /api/superadmin/users/:id
                const userMatch = path.match(/^\/api\/superadmin\/users\/(\d+)$/);
                if (request.method === "PATCH" && userMatch) {
                    const id = Number(userMatch[1]);
                    const target = await env.DB.prepare("SELECT id, username, role, banned FROM users WHERE id = ?")
                        .bind(id)
                        .first();
                    if (!target) return json({ error: "User not found" }, 404, env, request);
                    if (isSuperadminUsername(target.username, env) || target.username.toLowerCase() === session.username.toLowerCase()) {
                        return json({ error: "Cannot modify superadmin" }, 400, env, request);
                    }
                    const payload = await request.json().catch(() => ({}));
                    const newRole = payload.role && ASSIGNABLE_ROLES.has(payload.role) ? payload.role : target.role;
                    const newBanned = payload.banned !== undefined ? (payload.banned ? 1 : 0) : target.banned;

                    await env.DB.prepare("UPDATE users SET role = ?, banned = ? WHERE id = ?")
                        .bind(newRole, newBanned, id)
                        .run();
                    if (newBanned) {
                        await env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(target.username).run();
                        await logAudit(env, target.username, "banned", `Banned by ${session.username}`);
                    } else {
                        await env.DB.prepare("UPDATE sessions SET role = ? WHERE username = ?")
                            .bind(newRole, target.username)
                            .run();
                        if (newRole !== target.role) {
                            await logAudit(env, target.username, "role_change", `${target.role} -> ${newRole}`);
                        }
                    }
                    return json({ ok: true }, 200, env, request);
                }

                // DELETE /api/superadmin/users/:id
                if (request.method === "DELETE" && userMatch) {
                    const id = Number(userMatch[1]);
                    const target = await env.DB.prepare("SELECT username FROM users WHERE id = ?").bind(id).first();
                    if (target && (isSuperadminUsername(target.username, env) || target.username.toLowerCase() === session.username.toLowerCase())) {
                        return json({ error: "Cannot delete superadmin" }, 400, env, request);
                    }
                    if (target) {
                        await env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(target.username).run();
                        await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run();
                        await logAudit(env, target.username, "account_deleted", `Deleted by ${session.username}`);
                    }
                    return json({ ok: true }, 200, env, request);
                }
            }

            return json({ error: "Not found" }, 404, env, request);
        } catch (err) {
            return json({ error: "Internal server error" }, 500, env, request);
        }
    },
};
