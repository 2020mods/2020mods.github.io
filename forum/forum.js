(function () {
    const API = (window.FORUM_API || "").replace(/\/+$/, "");
    const TOKEN_KEY = "2020mods_forum_token";
    const BOARDS = [
        { id: "information", code: "/info/", label: "Information", desc: "Rules, announcements, and official updates (superadmin only)." },
        { id: "mods", code: "/mods/", label: "Mods & Projects", desc: "Discussion of 2020mods projects, releases, and bug reports." },
        { id: "offtopic", code: "/off/", label: "Off-topic", desc: "General discussion." },
        { id: "suggestions", code: "/sug/", label: "Suggestions", desc: "Ideas, fixes, and feedback." },
    ];

    const app = document.getElementById("forum-app");
    if (!app) return;

    let sessionToken = localStorage.getItem(TOKEN_KEY) || "";
    let currentUser = null; // { username, role }
    let showNewThreadForm = false;
    let cpTab = "users";
    let cpPostsSubTab = "threads";
    let cpAuditUser = null;
    let pendingAuthError = "";

    function el(tag, attrs, text) {
        const node = document.createElement(tag);
        if (attrs) {
            for (const [k, v] of Object.entries(attrs)) {
                if (k === "className") node.className = v;
                else node.setAttribute(k, v);
            }
        }
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function userLink(username) {
        if (!username || username === "Anonymous") {
            return el("span", null, username || "Anonymous");
        }
        return el("a", { href: "#user/" + encodeURIComponent(username), className: "user-link" }, username);
    }

    function formatDate(iso) {
        if (!iso) return "—";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
    }

    function syncHiddenFooterLink() {
        const existing = document.getElementById("sa-footer-link");
        if (existing) existing.remove();
        if (role() !== "superadmin") return;
        const credit = document.querySelector(".author-credit");
        if (!credit) return;
        const link = el("a", { id: "sa-footer-link", href: "#control", className: "footer-cp-link", title: "Control Panel" }, "·");
        credit.appendChild(link);
    }

    function openModal(opts) {
        const backdrop = el("div", { className: "forum-modal-backdrop", role: "dialog", "aria-modal": "true" });
        const box = el("div", { className: "forum-modal" });
        box.appendChild(el("h2", null, opts.title || "Confirm"));
        if (opts.message) box.appendChild(el("p", null, opts.message));

        let input = null;
        if (opts.inputLabel) {
            const field = el("div", { className: "forum-field" });
            field.appendChild(el("label", { for: "modal-input" }, opts.inputLabel));
            input = el("input", {
                id: "modal-input",
                type: "text",
                className: "forum-input",
                placeholder: opts.inputPlaceholder || "",
                maxlength: "300",
            });
            field.appendChild(input);
            box.appendChild(field);
        }

        const errMsg = el("p", { className: "forum-status-msg" }, "");
        box.appendChild(errMsg);

        const actions = el("div", { className: "forum-actions" });
        const confirmBtn = el("button", { type: "button", className: "forum-btn active" }, opts.confirmText || "Confirm");
        const cancelBtn = el("button", { type: "button", className: "forum-btn" }, "Cancel");

        function close() {
            document.removeEventListener("keydown", onKey);
            backdrop.remove();
        }
        function onKey(e) {
            if (e.key === "Escape") close();
        }
        document.addEventListener("keydown", onKey);

        cancelBtn.addEventListener("click", close);
        confirmBtn.addEventListener("click", async () => {
            const val = input ? input.value.trim() : "";
            if (opts.inputLabel && !opts.inputOptional && !val) {
                errMsg.textContent = "Please fill in this field.";
                return;
            }
            confirmBtn.disabled = true;
            errMsg.textContent = "Working...";
            try {
                await opts.onConfirm(val);
                close();
            } catch (err) {
                errMsg.textContent = "Error: " + err.message;
                confirmBtn.disabled = false;
            }
        });

        actions.appendChild(confirmBtn);
        actions.appendChild(cancelBtn);
        box.appendChild(actions);
        backdrop.appendChild(box);
        document.body.appendChild(backdrop);
        if (input) input.focus();
        else confirmBtn.focus();
    }

    async function apiFetch(path, options) {
        const opts = options || {};
        const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
        if (sessionToken) headers["Authorization"] = "Bearer " + sessionToken;
        const res = await fetch(API + path, Object.assign({}, opts, { headers }));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
        return data;
    }

    async function initSession() {
        if (!sessionToken || !API) {
            currentUser = null;
            syncHiddenFooterLink();
            return;
        }
        try {
            const data = await apiFetch("/api/auth/me");
            currentUser = data.user || null;
            if (!currentUser) {
                sessionToken = "";
                localStorage.removeItem(TOKEN_KEY);
            }
        } catch {
            currentUser = null;
        }
        syncHiddenFooterLink();
    }

    function role() {
        return currentUser ? currentUser.role : "guest";
    }

    function isSelf(username) {
        return Boolean(currentUser && username && currentUser.username.toLowerCase() === username.toLowerCase());
    }

    function parseHash() {
        const raw = (window.location.hash || "#mods").replace(/^#/, "");
        if (raw === "auth") return { mode: "auth" };
        if (raw === "settings") return { mode: "settings" };
        if (raw === "control") return { mode: "control" };
        if (raw === "pings") return { mode: "pings" };
        if (raw === "verify" || raw.startsWith("verify/")) {
            const parts = raw.split("/");
            return {
                mode: "verify",
                username: parts[1] ? decodeURIComponent(parts[1]) : "",
                email: parts[2] ? decodeURIComponent(parts[2]) : "",
            };
        }
        const userMatch = raw.match(/^user\/([^/]+)$/);
        if (userMatch) return { mode: "user", username: decodeURIComponent(userMatch[1]) };
        const threadMatch = raw.match(/^thread\/(\d+)$/);
        if (threadMatch) return { mode: "thread", id: Number(threadMatch[1]) };
        const board = BOARDS.find((b) => b.id === raw);
        return { mode: "board", board: board ? board.id : "mods" };
    }

    function renderFormattedBody(text) {
        const container = el("div", { className: "post-body" });
        const lines = String(text || "").split(/\r?\n/);
        for (const line of lines) {
            if (line.startsWith(">") && !line.startsWith(">>")) {
                container.appendChild(el("p", { className: "post-quote" }, line));
            } else {
                container.appendChild(el("p", { className: "post-line" }, line));
            }
        }
        return container;
    }

    function renderBoardBar(activeId) {
        const bar = el("div", { className: "board-bar" });
        const links = el("div", { className: "board-links", role: "navigation", "aria-label": "Forum boards" });
        for (const b of BOARDS) {
            links.appendChild(
                el("a", { href: "#" + b.id, className: "forum-btn" + (activeId === b.id ? " active" : "") }, b.code + " " + b.label)
            );
        }
        bar.appendChild(links);

        const right = el("div", { className: "board-links" });
        if (currentUser) {
            if (role() === "admin") {
                right.appendChild(
                    el("a", { href: "#pings", className: "forum-btn" + (activeId === "pings" ? " active" : "") }, "Pings")
                );
            }
            right.appendChild(
                el("a", { href: "#user/" + encodeURIComponent(currentUser.username), className: "forum-btn" }, currentUser.username)
            );
            right.appendChild(
                el("a", { href: "#settings", className: "forum-btn" + (activeId === "settings" ? " active" : "") }, "Settings")
            );
            const logoutBtn = el("button", { type: "button", className: "forum-btn" }, "Logout");
            logoutBtn.addEventListener("click", () => {
                openModal({
                    title: "Log out",
                    message: "Are you sure you want to log out of " + currentUser.username + "?",
                    confirmText: "Log out",
                    onConfirm: async () => {
                        try {
                            await apiFetch("/api/auth/logout", { method: "POST" });
                        } catch {}
                        sessionToken = "";
                        currentUser = null;
                        localStorage.removeItem(TOKEN_KEY);
                        syncHiddenFooterLink();
                        route();
                    },
                });
            });
            right.appendChild(logoutBtn);
        } else {
            right.appendChild(
                el("a", { href: "#auth", className: "forum-btn" + (activeId === "auth" ? " active" : "") }, "Login / Register")
            );
        }
        bar.appendChild(right);
        return bar;
    }

    async function renderUserProfile(username) {
        app.textContent = "";
        app.appendChild(renderBoardBar(null));

        const status = el("p", { className: "forum-status-msg" }, "Loading profile for " + username + "...");
        app.appendChild(status);

        try {
            const data = await apiFetch("/api/users/" + encodeURIComponent(username));
            status.remove();
            const p = data.profile;

            if (p.cover_url) {
                app.appendChild(el("img", { src: p.cover_url, alt: p.username + " cover", className: "profile-cover" }));
            }

            const identity = el("div", { className: "profile-identity" });
            if (p.avatar_url) {
                identity.appendChild(el("img", { src: p.avatar_url, alt: p.username + " avatar", className: "profile-avatar" }));
            }
            const idText = el("div");
            const titleRow = el("div", { className: "thread-row-main" });
            titleRow.appendChild(el("h1", { id: "forum-title" }, p.username));
            titleRow.appendChild(el("span", { className: "thread-tag" }, p.role));
            if (p.banned) titleRow.appendChild(el("span", { className: "thread-tag" }, "BANNED"));
            idText.appendChild(titleRow);
            if (p.bio) idText.appendChild(el("p", { className: "profile-bio" }, p.bio));
            identity.appendChild(idText);
            app.appendChild(identity);

            const stats = el("div", { className: "profile-stats" });
            for (const [label, value] of [
                ["Joined", formatDate(p.created_at)],
                ["Last login", formatDate(p.last_login)],
                ["Threads", String(p.thread_count)],
                ["Replies", String(p.post_count)],
            ]) {
                const box = el("div", { className: "profile-stat-box" });
                box.appendChild(el("span", { className: "profile-stat-label" }, label));
                box.appendChild(el("span", { className: "profile-stat-value" }, value));
                stats.appendChild(box);
            }
            app.appendChild(stats);

            // Profile Wall
            app.appendChild(el("h2", null, "Profile wall"));
            if (isSelf(p.username)) {
                const wallForm = el("form", { className: "forum-form" });
                const bodyInput = el("textarea", {
                    className: "forum-textarea",
                    placeholder: "Write a post on your profile...",
                    maxlength: "4000",
                    required: "required",
                });
                const actions = el("div", { className: "forum-actions" });
                const postBtn = el("button", { type: "submit", className: "forum-btn" }, "Post to wall");
                const msg = el("span", { className: "forum-status-msg" }, "");
                actions.appendChild(postBtn);
                actions.appendChild(msg);
                wallForm.appendChild(bodyInput);
                wallForm.appendChild(actions);
                wallForm.addEventListener("submit", async (e) => {
                    e.preventDefault();
                    postBtn.disabled = true;
                    msg.textContent = "Posting...";
                    try {
                        await apiFetch("/api/users/" + encodeURIComponent(p.username) + "/wall", {
                            method: "POST",
                            body: JSON.stringify({ body: bodyInput.value }),
                        });
                        renderUserProfile(p.username);
                    } catch (err) {
                        msg.textContent = "Error: " + err.message;
                        postBtn.disabled = false;
                    }
                });
                app.appendChild(wallForm);
            }

            if (!data.wall_posts || data.wall_posts.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No wall posts yet."));
            } else {
                const wList = el("div", { className: "post-list" });
                for (const wp of data.wall_posts) {
                    const box = el("article", { className: "post-box" });
                    const head = el("div", { className: "post-head" });
                    head.appendChild(userLink(wp.author));
                    head.appendChild(el("span", { className: "thread-meta" }, formatDate(wp.created_at)));
                    box.appendChild(head);
                    box.appendChild(renderFormattedBody(wp.body));
                    if (isSelf(wp.author) || role() === "admin" || role() === "superadmin") {
                        const mod = el("div", { className: "mod-actions" });
                        const delBtn = el("button", { type: "button", className: "forum-btn" }, "Delete wall post");
                        delBtn.addEventListener("click", () => {
                            openModal({
                                title: "Delete wall post",
                                message: "Delete this wall post?",
                                confirmText: "Delete",
                                onConfirm: async () => {
                                    await apiFetch("/api/wall/" + wp.id, { method: "DELETE" });
                                    renderUserProfile(p.username);
                                },
                            });
                        });
                        mod.appendChild(delBtn);
                        box.appendChild(mod);
                    }
                    wList.appendChild(box);
                }
                app.appendChild(wList);
            }

            if (p.activity_hidden) {
                app.appendChild(el("p", { className: "forum-notice" }, "This user has hidden their forum activity."));
                return;
            }

            app.appendChild(el("h2", null, "Threads created"));
            if (!data.threads || data.threads.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No threads yet."));
            } else {
                const tList = el("div", { className: "thread-list" });
                for (const t of data.threads) {
                    const row = el("article", { className: "thread-row" });
                    const main = el("div", { className: "thread-row-main" });
                    main.appendChild(el("span", { className: "thread-tag" }, "/" + t.board + "/"));
                    main.appendChild(el("a", { href: "#thread/" + t.id, className: "thread-open-link" }, t.title));
                    row.appendChild(main);
                    row.appendChild(el("span", { className: "thread-meta" }, formatDate(t.created_at)));
                    tList.appendChild(row);
                }
                app.appendChild(tList);
            }

            app.appendChild(el("h2", null, "Recent replies"));
            if (!data.posts || data.posts.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No replies yet."));
            } else {
                const pList = el("div", { className: "post-list" });
                for (const r of data.posts) {
                    const box = el("article", { className: "post-box" });
                    const head = el("div", { className: "post-head" });
                    const left = el("div", { className: "thread-row-main" });
                    left.appendChild(document.createTextNode("Replied to "));
                    left.appendChild(userLink(r.thread_author));
                    left.appendChild(document.createTextNode(" in "));
                    left.appendChild(el("a", { href: "#thread/" + r.thread_id, className: "thread-open-link" }, r.thread_title));
                    head.appendChild(left);
                    head.appendChild(el("span", { className: "thread-meta" }, "#" + r.id + " · " + formatDate(r.created_at)));
                    box.appendChild(head);
                    box.appendChild(renderFormattedBody(r.body));
                    pList.appendChild(box);
                }
                app.appendChild(pList);
            }
        } catch (err) {
            status.textContent = "Error: " + err.message;
        }
    }

    async function renderSettingsPage() {
        app.textContent = "";
        app.appendChild(renderBoardBar("settings"));

        if (!currentUser) {
            app.appendChild(el("p", { className: "forum-notice" }, "Please log in to view settings."));
            return;
        }

        const header = el("div", { className: "board-header" });
        header.appendChild(el("h1", { id: "forum-title" }, "Settings — " + currentUser.username));
        app.appendChild(header);

        const status = el("p", { className: "forum-status-msg" }, "Loading settings...");
        app.appendChild(status);

        try {
            const data = await apiFetch("/api/settings");
            status.remove();

            // 1. Profile & Privacy form
            const form = el("form", { className: "forum-form" });
            form.appendChild(el("h2", null, "Profile & Privacy"));

            const avField = el("div", { className: "forum-field" });
            avField.appendChild(el("label", { for: "set-avatar" }, "Avatar image URL (https://...)"));
            const avInput = el("input", {
                id: "set-avatar",
                type: "url",
                className: "forum-input",
                value: data.profile.avatar_url || "",
                placeholder: "https://example.com/avatar.png",
            });
            avField.appendChild(avInput);
            form.appendChild(avField);

            const covField = el("div", { className: "forum-field" });
            covField.appendChild(el("label", { for: "set-cover" }, "Cover image URL (https://...)"));
            const covInput = el("input", {
                id: "set-cover",
                type: "url",
                className: "forum-input",
                value: data.profile.cover_url || "",
                placeholder: "https://example.com/cover.png",
            });
            covField.appendChild(covInput);
            form.appendChild(covField);

            const bioField = el("div", { className: "forum-field" });
            bioField.appendChild(el("label", { for: "set-bio" }, "Bio (max 300 chars)"));
            const bioInput = el("textarea", { id: "set-bio", className: "forum-textarea", maxlength: "300" });
            bioInput.value = data.profile.bio || "";
            bioField.appendChild(bioInput);
            form.appendChild(bioField);

            const privWrap = el("label", { className: "forum-actions" });
            const privCheck = el("input", { type: "checkbox" });
            privCheck.checked = Boolean(data.profile.hide_activity);
            privWrap.appendChild(privCheck);
            privWrap.appendChild(document.createTextNode("Hide my threads & replies from other users on my profile"));
            form.appendChild(privWrap);

            const actions = el("div", { className: "forum-actions" });
            const saveBtn = el("button", { type: "submit", className: "forum-btn" }, "Save changes");
            const saveMsg = el("span", { className: "forum-status-msg" }, "");
            actions.appendChild(saveBtn);
            actions.appendChild(saveMsg);
            form.appendChild(actions);

            form.addEventListener("submit", async (e) => {
                e.preventDefault();
                saveBtn.disabled = true;
                saveMsg.textContent = "Saving...";
                try {
                    await apiFetch("/api/settings/profile", {
                        method: "PATCH",
                        body: JSON.stringify({
                            avatar_url: avInput.value,
                            cover_url: covInput.value,
                            bio: bioInput.value,
                            hide_activity: privCheck.checked,
                        }),
                    });
                    saveMsg.textContent = "Saved.";
                } catch (err) {
                    saveMsg.textContent = "Error: " + err.message;
                } finally {
                    saveBtn.disabled = false;
                }
            });
            app.appendChild(form);

            // 2. Active Sessions
            app.appendChild(el("h2", null, "Active sessions"));
            const sessList = el("div", { className: "thread-list" });
            for (const s of data.sessions || []) {
                const row = el("article", { className: "thread-row" });
                const main = el("div", { className: "thread-row-main" });
                main.appendChild(el("span", null, "Session " + s.id + "..."));
                if (s.current) main.appendChild(el("span", { className: "thread-tag" }, "CURRENT"));
                row.appendChild(main);
                row.appendChild(el("span", { className: "thread-meta" }, "Started " + formatDate(s.created_at)));
                sessList.appendChild(row);
            }
            app.appendChild(sessList);

            const revokeBtn = el("button", { type: "button", className: "forum-btn" }, "Revoke all other sessions");
            revokeBtn.style.marginBottom = "20px";
            revokeBtn.addEventListener("click", () => {
                openModal({
                    title: "Revoke other sessions",
                    message: "Log out all other devices/browsers using this account?",
                    confirmText: "Revoke",
                    onConfirm: async () => {
                        await apiFetch("/api/settings/sessions/revoke-others", { method: "POST" });
                        renderSettingsPage();
                    },
                });
            });
            app.appendChild(revokeBtn);

            // 3. Account Deletion Request (users cannot self-delete)
            if (role() !== "superadmin") {
                app.appendChild(el("h2", null, "Account deletion"));
                if (data.deletion_request) {
                    app.appendChild(
                        el(
                            "p",
                            { className: "forum-notice" },
                            "Deletion request pending since " + formatDate(data.deletion_request.created_at) + ". Only the site owner can approve account deletion."
                        )
                    );
                } else {
                    const reqBtn = el("button", { type: "button", className: "forum-btn" }, "Request account deletion");
                    reqBtn.addEventListener("click", () => {
                        openModal({
                            title: "Request account deletion",
                            message: "Accounts cannot be self-deleted. Submit a deletion request for review by the site owner.",
                            inputLabel: "Reason (optional)",
                            inputPlaceholder: "Why do you want to delete your account?",
                            inputOptional: true,
                            confirmText: "Submit request",
                            onConfirm: async (reason) => {
                                await apiFetch("/api/settings/delete-request", {
                                    method: "POST",
                                    body: JSON.stringify({ reason }),
                                });
                                renderSettingsPage();
                            },
                        });
                    });
                    app.appendChild(reqBtn);
                }
            }
        } catch (err) {
            status.textContent = "Error: " + err.message;
        }
    }

    function completeLogin(data) {
        sessionToken = data.token;
        currentUser = data.user;
        localStorage.setItem(TOKEN_KEY, sessionToken);
        syncHiddenFooterLink();
        window.location.hash = "#mods";
    }

    // Handles ?code=...&state=... that Discord appends to /forum/ after OAuth.
    async function handleOAuthReturn() {
        const params = new URLSearchParams(window.location.search || "");
        const code = params.get("code");
        const state = params.get("state");
        const rawHash = (window.location.hash || "").replace(/^#/, "");
        const isLogin = Boolean(state && state.startsWith("login:"));
        let clearHash = "";
        if (rawHash === "verify" || rawHash.startsWith("verify/")) clearHash = "#verify";
        else if (isLogin) clearHash = "#auth";
        else clearHash = "#auth";
        if (!code || !state) {
            params.delete("error");
            return;
        }
        if (!API) {
            window.location.replace("/forum/" + clearHash);
            return;
        }
        try {
            const data = await apiFetch(isLogin ? "/api/auth/discord/login/finish" : "/api/auth/discord/callback", {
                method: "POST",
                body: JSON.stringify({ code, state }),
            });
            if (isLogin) {
                const session = await apiFetch("/api/auth/ticket", {
                    method: "POST",
                    body: JSON.stringify({ ticket: data.ticket }),
                });
                localStorage.setItem(TOKEN_KEY, session.token);
                window.location.replace("/forum/#mods");
                return;
            }
            localStorage.setItem(TOKEN_KEY, data.token);
            window.location.replace("/forum/#mods");
        } catch (err) {
            pendingAuthError = "Discord verification failed: " + err.message;
            window.location.replace("/forum/" + clearHash);
        }
    }

    function mountTurnstile(wrap, onChange) {
        const holder = { token: "", widgetId: null };
        const siteKey = (window.TURNSTILE_SITE_KEY || "").trim();
        if (!siteKey) return holder;
        function draw() {
            if (window.turnstile && typeof window.turnstile.render === "function") {
                holder.widgetId = window.turnstile.render(wrap, {
                    sitekey: siteKey,
                    theme: "dark",
                    callback: (token) => {
                        holder.token = token;
                        if (onChange) onChange(token);
                    },
                    "expired-callback": () => {
                        holder.token = "";
                        if (onChange) onChange("");
                    },
                });
            } else {
                setTimeout(draw, 250);
            }
        }
        draw();
        holder.reset = () => {
            holder.token = "";
            if (window.turnstile && holder.widgetId !== null) window.turnstile.reset(holder.widgetId);
        };
        return holder;
    }

    async function renderAuthPage() {
        app.textContent = "";
        app.appendChild(renderBoardBar("auth"));

        const header = el("div", { className: "board-header" });
        header.appendChild(el("h1", { id: "forum-title" }, "Account"));
        app.appendChild(header);

        let mode = "login";
        const modeBar = el("div", { className: "forum-actions" });
        modeBar.style.marginBottom = "12px";
        const loginTab = el("button", { type: "button", className: "forum-btn active" }, "Login");
        const regTab = el("button", { type: "button", className: "forum-btn" }, "Register");
        modeBar.appendChild(loginTab);
        modeBar.appendChild(regTab);
        app.appendChild(modeBar);

        const formWrap = el("div");
        app.appendChild(formWrap);

        let methods = { discord: false, email: false };
        try {
            methods = await fetch(API + "/api/auth/methods").then((r) => r.json());
        } catch {
            methods = { discord: false, email: false };
        }

        function drawError(target) {
            if (!pendingAuthError) return;
            target.appendChild(el("p", { className: "forum-notice" }, pendingAuthError));
            pendingAuthError = "";
        }

        function drawForm() {
            formWrap.textContent = "";
            loginTab.className = "forum-btn" + (mode === "login" ? " active" : "");
            regTab.className = "forum-btn" + (mode === "register" ? " active" : "");

            const form = el("form", { className: "forum-form" });
            form.appendChild(
                el("h2", null, mode === "login" ? "Log in" : "Create account — verify you are not a bot")
            );
            drawError(form);

            const userField = el("div", { className: "forum-field" });
            userField.appendChild(el("label", { for: "auth-user" }, "Username"));
            const userInput = el("input", {
                id: "auth-user",
                className: "forum-input",
                type: "text",
                maxlength: "24",
                autocomplete: "username",
                required: "required",
            });
            userField.appendChild(userInput);
            form.appendChild(userField);

            const passField = el("div", { className: "forum-field" });
            passField.appendChild(el("label", { for: "auth-pass" }, "Password"));
            const passInput = el("input", {
                id: "auth-pass",
                className: "forum-input",
                type: "password",
                autocomplete: mode === "login" ? "current-password" : "new-password",
                required: "required",
            });
            passField.appendChild(passInput);
            form.appendChild(passField);

            // Register only: e-mail field for the code path
            let emailInput = null;
            let chipBar = null;
            if (mode === "register") {
                chipBar = el("div", { className: "forum-actions" });
                if (methods.discord) {
                    chipBar.appendChild(el("span", { className: "forum-chip" }, "Discord ✓"));
                }
                if (methods.email) {
                    chipBar.appendChild(el("span", { className: "forum-chip" }, "E-mail code ✓"));
                }
                if (!methods.discord && !methods.email) {
                    chipBar.appendChild(el("span", { className: "forum-chip" }, "Verification is not configured yet"));
                }
                form.appendChild(chipBar);

                if (methods.email) {
                    const emailField = el("div", { className: "forum-field" });
                    emailField.appendChild(el("label", { for: "auth-email" }, "E-mail (for the verification code)"));
                    emailInput = el("input", {
                        id: "auth-email",
                        className: "forum-input",
                        type: "email",
                        maxlength: "254",
                        autocomplete: "email",
                        placeholder: "you@example.com",
                        required: "required",
                    });
                    emailField.appendChild(emailInput);
                    form.appendChild(emailField);
                }
            }

            const turnstileWrap = el("div", { className: "forum-field" });
            form.appendChild(turnstileWrap);
            const turnstile = mountTurnstile(turnstileWrap);

            const actions = el("div", { className: "forum-actions" });
            const submitBtn = el(
                "button",
                { type: "submit", className: "forum-btn" },
                mode === "login" ? "Log in" : methods.email ? "Send code" : "Register"
            );
            const msg = el("span", { className: "forum-status-msg" }, "");
            actions.appendChild(submitBtn);

            let discordBtn = null;
            if (mode === "register" && methods.discord) {
                discordBtn = el("button", { type: "button", className: "forum-btn active" }, "Verify with Discord");
                actions.appendChild(discordBtn);
            }
            actions.appendChild(msg);
            form.appendChild(actions);

            if (mode === "register" && methods.discord && !methods.email) {
                form.insertBefore(
                    el("p", { className: "forum-hint" }, "Discord is the only verification method right now."),
                    chipBar
                );
            }

            form.addEventListener("submit", async (e) => {
                e.preventDefault();
                if (turnstile.token === "" && (window.TURNSTILE_SITE_KEY || "").trim()) {
                    msg.textContent = "Please complete the captcha.";
                    return;
                }
                submitBtn.disabled = true;
                msg.textContent = "Please wait...";
                try {
                    if (mode === "login") {
                        const data = await apiFetch("/api/auth/login", {
                            method: "POST",
                            body: JSON.stringify({
                                username: userInput.value,
                                password: passInput.value,
                                turnstileToken: turnstile.token,
                            }),
                        });
                        completeLogin(data);
                        return;
                    }
                    if (!methods.email) {
                        msg.textContent = "E-mail verification is unavailable. Use Discord.";
                        submitBtn.disabled = false;
                        return;
                    }
                    const data = await apiFetch("/api/auth/register", {
                        method: "POST",
                        body: JSON.stringify({
                            username: userInput.value,
                            password: passInput.value,
                            email: emailInput.value,
                            turnstileToken: turnstile.token,
                        }),
                    });
                    window.location.hash = "#verify/" + encodeURIComponent(userInput.value) + "/" + encodeURIComponent(data.email || "");
                } catch (err) {
                    msg.textContent = "Error: " + err.message;
                    submitBtn.disabled = false;
                    turnstile.reset();
                }
            });

            if (discordBtn) {
                discordBtn.addEventListener("click", async () => {
                    if (turnstile.token === "" && (window.TURNSTILE_SITE_KEY || "").trim()) {
                        msg.textContent = "Please complete the captcha first.";
                        return;
                    }
                    discordBtn.disabled = true;
                    submitBtn.disabled = true;
                    msg.textContent = "Redirecting to Discord...";
                    try {
                        const data = await apiFetch("/api/auth/discord/start", {
                            method: "POST",
                            body: JSON.stringify({
                                username: userInput.value,
                                password: passInput.value,
                                turnstileToken: turnstile.token,
                            }),
                        });
                        window.location.href = data.url;
                    } catch (err) {
                        msg.textContent = "Error: " + err.message;
                        discordBtn.disabled = false;
                        submitBtn.disabled = false;
                        turnstile.reset();
                    }
                });
            }

            formWrap.appendChild(form);

            if (mode === "login" && methods.discord) {
                const alt = el("div", { className: "forum-form" });
                alt.appendChild(el("p", { className: "forum-hint" }, "Registered through Discord? Skip the password."));
                const dlogin = el("button", { type: "button", className: "forum-btn" }, "Log in with Discord");
                alt.appendChild(dlogin);
                dlogin.addEventListener("click", async () => {
                    dlogin.disabled = true;
                    try {
                        const data = await apiFetch("/api/auth/discord/login", { method: "POST", body: "{}" });
                        window.location.href = data.url;
                    } catch (err) {
                        dlogin.disabled = false;
                        alt.appendChild(el("p", { className: "forum-status-msg" }, "Error: " + err.message));
                    }
                });
                formWrap.appendChild(alt);
            }
        }

        loginTab.addEventListener("click", () => {
            mode = "login";
            drawForm();
        });
        regTab.addEventListener("click", () => {
            mode = "register";
            drawForm();
        });
        drawForm();
    }

    async function renderVerifyPage(username, email) {
        app.textContent = "";
        app.appendChild(renderBoardBar("auth"));

        const header = el("div", { className: "board-header" });
        header.appendChild(el("h1", { id: "forum-title" }, "Check your e-mail"));
        app.appendChild(header);

        const form = el("form", { className: "forum-form" });
        form.appendChild(
            el(
                "p",
                { className: "forum-hint" },
                "We sent a 6-digit code to " + (email || "your e-mail") + ". It is valid for 15 minutes."
            )
        );
        drawVerifyError(form);

        const field = el("div", { className: "forum-field" });
        field.appendChild(el("label", { for: "verify-code" }, "Verification code"));
        const codeInput = el("input", {
            id: "verify-code",
            className: "forum-input",
            type: "text",
            inputmode: "numeric",
            maxlength: "6",
            pattern: "[0-9]{6}",
            autocomplete: "one-time-code",
            required: "required",
        });
        field.appendChild(codeInput);
        form.appendChild(field);

        const actions = el("div", { className: "forum-actions" });
        const submitBtn = el("button", { type: "submit", className: "forum-btn active" }, "Confirm");
        const msg = el("span", { className: "forum-status-msg" }, "");
        actions.appendChild(submitBtn);
        actions.appendChild(msg);
        form.appendChild(actions);

        form.appendChild(
            el("p", { className: "forum-hint" }, "Wrong e-mail or code expired? Go back to the register tab and start again.")
        );
        const backLink = el("a", { href: "#auth", className: "forum-btn" }, "Back to account page");
        form.appendChild(backLink);

        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            submitBtn.disabled = true;
            msg.textContent = "Checking...";
            try {
                const data = await apiFetch("/api/auth/register/confirm", {
                    method: "POST",
                    body: JSON.stringify({ username, code: codeInput.value.trim() }),
                });
                completeLogin(data);
            } catch (err) {
                msg.textContent = "Error: " + err.message;
                submitBtn.disabled = false;
            }
        });

        app.appendChild(form);
    }

    function drawVerifyError(target) {
        if (!pendingAuthError) return;
        target.appendChild(el("p", { className: "forum-notice" }, pendingAuthError));
        pendingAuthError = "";
    }

    async function renderAdminPings() {
        app.textContent = "";
        app.appendChild(renderBoardBar("pings"));

        if (role() !== "admin" && role() !== "superadmin") {
            app.appendChild(el("p", { className: "forum-notice" }, "Not found."));
            return;
        }

        const header = el("div", { className: "board-header" });
        header.appendChild(el("h1", { id: "forum-title" }, "Moderator pings"));
        app.appendChild(header);

        const status = el("p", { className: "forum-status-msg" }, "Loading pings...");
        app.appendChild(status);

        try {
            const data = await apiFetch("/api/admin/pings");
            status.remove();
            if (!data.pings || data.pings.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No pings from moderators."));
                return;
            }
            const list = el("div", { className: "thread-list" });
            for (const p of data.pings) {
                const row = el("article", { className: "thread-row" });
                const main = el("div", { className: "thread-row-main" });
                if (p.resolved) main.appendChild(el("span", { className: "thread-tag" }, "RESOLVED"));
                main.appendChild(userLink(p.from_username));
                main.appendChild(el("span", null, ": " + p.message));
                if (p.thread_id) {
                    main.appendChild(el("a", { href: "#thread/" + p.thread_id, className: "thread-open-link" }, " [Thread #" + p.thread_id + "]"));
                }
                row.appendChild(main);
                const actions = el("div", { className: "forum-actions" });
                actions.appendChild(el("span", { className: "thread-meta" }, formatDate(p.created_at)));
                if (!p.resolved) {
                    const resBtn = el("button", { type: "button", className: "forum-btn" }, "Resolve");
                    resBtn.addEventListener("click", async () => {
                        await apiFetch("/api/admin/pings/" + p.id, { method: "PATCH" });
                        renderAdminPings();
                    });
                    actions.appendChild(resBtn);
                }
                row.appendChild(actions);
                list.appendChild(row);
            }
            app.appendChild(list);
        } catch (err) {
            status.textContent = "Error: " + err.message;
        }
    }

    async function renderSuperadminPanel() {
        // Invisible to anyone who is not superadmin
        if (role() !== "superadmin") {
            window.location.hash = "#mods";
            return;
        }

        app.textContent = "";
        app.appendChild(renderBoardBar(null));

        const header = el("div", { className: "board-header" });
        header.appendChild(el("h1", { id: "forum-title" }, "Control Panel"));
        app.appendChild(header);

        const tabs = [
            ["users", "Users"],
            ["audit", "Audit Log"],
            ["deletions", "Deletion Requests"],
            ["posts", "Posts"],
            ["pings", "Pings & Warnings"],
        ];
        const tabBar = el("div", { className: "cp-tabs" });
        for (const [id, label] of tabs) {
            const b = el("button", { type: "button", className: "forum-btn" + (cpTab === id ? " active" : "") }, label);
            b.addEventListener("click", () => {
                cpTab = id;
                cpAuditUser = null;
                renderSuperadminPanel();
            });
            tabBar.appendChild(b);
        }
        app.appendChild(tabBar);

        const status = el("p", { className: "forum-status-msg" }, "Loading...");
        app.appendChild(status);

        try {
            const data = await apiFetch("/api/superadmin/overview");
            status.remove();

            if (cpTab === "users") {
                if (!data.users || data.users.length === 0) {
                    app.appendChild(el("p", { className: "forum-notice" }, "No registered users yet."));
                    return;
                }
                const list = el("div", { className: "thread-list" });
                for (const u of data.users) {
                    const row = el("article", { className: "thread-row" });
                    const main = el("div", { className: "thread-row-main" });
                    main.appendChild(userLink(u.username));
                    main.appendChild(el("span", { className: "thread-tag" }, u.role));
                    if (u.banned) main.appendChild(el("span", { className: "thread-tag" }, "BANNED"));
                    main.appendChild(el("span", { className: "thread-meta" }, formatDate(u.created_at)));
                    row.appendChild(main);

                    if (!isSelf(u.username)) {
                        const actions = el("div", { className: "forum-actions" });
                        const roleSelect = el("select", { className: "forum-btn", "aria-label": "Role for " + u.username });
                        for (const r of ["user", "moderator", "admin"]) {
                            const opt = el("option", { value: r }, r);
                            if (u.role === r) opt.selected = true;
                            roleSelect.appendChild(opt);
                        }
                        roleSelect.addEventListener("change", async () => {
                            await apiFetch("/api/superadmin/users/" + u.id, {
                                method: "PATCH",
                                body: JSON.stringify({ role: roleSelect.value }),
                            });
                            renderSuperadminPanel();
                        });
                        const banBtn = el("button", { type: "button", className: "forum-btn" }, u.banned ? "Unban" : "Ban");
                        banBtn.addEventListener("click", () => {
                            openModal({
                                title: (u.banned ? "Unban " : "Ban ") + u.username,
                                message: u.banned ? "Restore access for " + u.username + "?" : "Ban " + u.username + "?",
                                confirmText: u.banned ? "Unban" : "Ban",
                                onConfirm: async () => {
                                    await apiFetch("/api/superadmin/users/" + u.id, {
                                        method: "PATCH",
                                        body: JSON.stringify({ banned: !u.banned }),
                                    });
                                    renderSuperadminPanel();
                                },
                            });
                        });
                        const delBtn = el("button", { type: "button", className: "forum-btn" }, "Delete");
                        delBtn.addEventListener("click", () => {
                            openModal({
                                title: "Delete user " + u.username,
                                message: "Permanently delete account " + u.username + "?",
                                confirmText: "Delete user",
                                onConfirm: async () => {
                                    await apiFetch("/api/superadmin/users/" + u.id, { method: "DELETE" });
                                    renderSuperadminPanel();
                                },
                            });
                        });
                        actions.appendChild(roleSelect);
                        actions.appendChild(banBtn);
                        actions.appendChild(delBtn);
                        row.appendChild(actions);
                    }
                    list.appendChild(row);
                }
                app.appendChild(list);
                return;
            }

            if (cpTab === "audit") {
                if (cpAuditUser) {
                    const backBtn = el("button", { type: "button", className: "forum-btn" }, "<- Back to users list");
                    backBtn.style.marginBottom = "12px";
                    backBtn.addEventListener("click", () => {
                        cpAuditUser = null;
                        renderSuperadminPanel();
                    });
                    app.appendChild(backBtn);
                    app.appendChild(el("h2", null, "Audit log for " + cpAuditUser));
                    const logData = await apiFetch("/api/superadmin/audit/" + encodeURIComponent(cpAuditUser));
                    if (!logData.logs || logData.logs.length === 0) {
                        app.appendChild(el("p", { className: "forum-notice" }, "No events."));
                        return;
                    }
                    const list = el("div", { className: "post-list" });
                    for (const l of logData.logs) {
                        const box = el("article", { className: "post-box" });
                        const head = el("div", { className: "post-head" });
                        head.appendChild(el("span", { className: "thread-tag" }, l.action));
                        head.appendChild(el("span", { className: "thread-meta" }, formatDate(l.created_at)));
                        box.appendChild(head);
                        box.appendChild(renderFormattedBody(l.details));
                        list.appendChild(box);
                    }
                    app.appendChild(list);
                    return;
                }

                if (!data.audit_users || data.audit_users.length === 0) {
                    app.appendChild(el("p", { className: "forum-notice" }, "No audit events recorded yet."));
                    return;
                }
                const list = el("div", { className: "thread-list" });
                for (const au of data.audit_users) {
                    const row = el("article", { className: "thread-row" });
                    const main = el("div", { className: "thread-row-main" });
                    const openBtn = el("button", { type: "button", className: "forum-btn" }, au.username);
                    openBtn.addEventListener("click", () => {
                        cpAuditUser = au.username;
                        renderSuperadminPanel();
                    });
                    main.appendChild(openBtn);
                    main.appendChild(el("span", { className: "thread-meta" }, "events: " + au.event_count));
                    row.appendChild(main);
                    row.appendChild(el("span", { className: "thread-meta" }, "last: " + formatDate(au.last_event)));
                    list.appendChild(row);
                }
                app.appendChild(list);
                return;
            }

            if (cpTab === "deletions") {
                if (!data.deletion_requests || data.deletion_requests.length === 0) {
                    app.appendChild(el("p", { className: "forum-notice" }, "No deletion requests."));
                    return;
                }
                const list = el("div", { className: "thread-list" });
                for (const r of data.deletion_requests) {
                    const row = el("article", { className: "thread-row" });
                    const main = el("div", { className: "thread-row-main" });
                    main.appendChild(userLink(r.username));
                    main.appendChild(el("span", { className: "thread-tag" }, r.status));
                    if (r.reason) main.appendChild(el("span", null, "— " + r.reason));
                    row.appendChild(main);

                    const actions = el("div", { className: "forum-actions" });
                    actions.appendChild(el("span", { className: "thread-meta" }, formatDate(r.created_at)));
                    if (r.status === "pending") {
                        const appBtn = el("button", { type: "button", className: "forum-btn" }, "Approve & Delete");
                        appBtn.addEventListener("click", () => {
                            openModal({
                                title: "Approve deletion for " + r.username,
                                message: "Permanently delete account " + r.username + "?",
                                confirmText: "Approve & Delete",
                                onConfirm: async () => {
                                    await apiFetch("/api/superadmin/deletion-requests/" + r.id, {
                                        method: "PATCH",
                                        body: JSON.stringify({ approve: true }),
                                    });
                                    renderSuperadminPanel();
                                },
                            });
                        });
                        const rejBtn = el("button", { type: "button", className: "forum-btn" }, "Reject");
                        rejBtn.addEventListener("click", async () => {
                            await apiFetch("/api/superadmin/deletion-requests/" + r.id, {
                                method: "PATCH",
                                body: JSON.stringify({ approve: false }),
                            });
                            renderSuperadminPanel();
                        });
                        actions.appendChild(appBtn);
                        actions.appendChild(rejBtn);
                    }
                    row.appendChild(actions);
                    list.appendChild(row);
                }
                app.appendChild(list);
                return;
            }

            if (cpTab === "posts") {
                const subBar = el("div", { className: "forum-actions" });
                subBar.style.marginBottom = "12px";
                for (const [sid, slabel] of [
                    ["threads", "Threads (" + (data.threads || []).length + ")"],
                    ["replies", "Replies (" + (data.posts || []).length + ")"],
                    ["wall", "Wall Posts (" + (data.wall_posts || []).length + ")"],
                ]) {
                    const sb = el("button", { type: "button", className: "forum-btn" + (cpPostsSubTab === sid ? " active" : "") }, slabel);
                    sb.addEventListener("click", () => {
                        cpPostsSubTab = sid;
                        renderSuperadminPanel();
                    });
                    subBar.appendChild(sb);
                }
                app.appendChild(subBar);

                if (cpPostsSubTab === "threads") {
                    const list = el("div", { className: "thread-list" });
                    for (const t of data.threads || []) {
                        const row = el("article", { className: "thread-row" });
                        const main = el("div", { className: "thread-row-main" });
                        main.appendChild(el("span", { className: "thread-tag" }, "/" + t.board + "/"));
                        main.appendChild(el("a", { href: "#thread/" + t.id, className: "thread-open-link" }, t.title));
                        main.appendChild(userLink(t.author));
                        row.appendChild(main);
                        const actions = el("div", { className: "forum-actions" });
                        actions.appendChild(el("span", { className: "thread-meta" }, formatDate(t.created_at)));
                        const del = el("button", { type: "button", className: "forum-btn" }, "Delete");
                        del.addEventListener("click", () => {
                            openModal({
                                title: "Delete thread #" + t.id,
                                message: "Delete thread \"" + t.title + "\"?",
                                confirmText: "Delete",
                                onConfirm: async () => {
                                    await apiFetch("/api/threads/" + t.id, { method: "DELETE" });
                                    renderSuperadminPanel();
                                },
                            });
                        });
                        actions.appendChild(del);
                        row.appendChild(actions);
                        list.appendChild(row);
                    }
                    app.appendChild(list);
                } else if (cpPostsSubTab === "replies") {
                    const list = el("div", { className: "post-list" });
                    for (const p of data.posts || []) {
                        const box = el("article", { className: "post-box" });
                        const head = el("div", { className: "post-head" });
                        const left = el("div", { className: "thread-row-main" });
                        left.appendChild(userLink(p.author));
                        left.appendChild(el("a", { href: "#thread/" + p.thread_id, className: "thread-open-link" }, "in " + p.thread_title));
                        head.appendChild(left);
                        head.appendChild(el("span", { className: "thread-meta" }, "#" + p.id + " · " + formatDate(p.created_at)));
                        box.appendChild(head);
                        box.appendChild(renderFormattedBody(p.body));
                        const mod = el("div", { className: "mod-actions" });
                        const del = el("button", { type: "button", className: "forum-btn" }, "Delete post");
                        del.addEventListener("click", () => {
                            openModal({
                                title: "Delete post #" + p.id,
                                message: "Delete this reply?",
                                confirmText: "Delete",
                                onConfirm: async () => {
                                    await apiFetch("/api/posts/" + p.id, { method: "DELETE" });
                                    renderSuperadminPanel();
                                },
                            });
                        });
                        mod.appendChild(del);
                        box.appendChild(mod);
                        list.appendChild(box);
                    }
                    app.appendChild(list);
                } else {
                    const list = el("div", { className: "post-list" });
                    for (const w of data.wall_posts || []) {
                        const box = el("article", { className: "post-box" });
                        const head = el("div", { className: "post-head" });
                        head.appendChild(userLink(w.author));
                        head.appendChild(el("span", { className: "thread-meta" }, formatDate(w.created_at)));
                        box.appendChild(head);
                        box.appendChild(renderFormattedBody(w.body));
                        const mod = el("div", { className: "mod-actions" });
                        const del = el("button", { type: "button", className: "forum-btn" }, "Delete wall post");
                        del.addEventListener("click", () => {
                            openModal({
                                title: "Delete wall post #" + w.id,
                                message: "Delete this wall post?",
                                confirmText: "Delete",
                                onConfirm: async () => {
                                    await apiFetch("/api/wall/" + w.id, { method: "DELETE" });
                                    renderSuperadminPanel();
                                },
                            });
                        });
                        mod.appendChild(del);
                        box.appendChild(mod);
                        list.appendChild(box);
                    }
                    app.appendChild(list);
                }
                return;
            }

            if (cpTab === "pings") {
                app.appendChild(el("h2", null, "Moderator Pings"));
                if (!data.pings || data.pings.length === 0) {
                    app.appendChild(el("p", { className: "forum-notice" }, "No pings."));
                } else {
                    const pingList = el("div", { className: "thread-list" });
                    for (const p of data.pings) {
                        const row = el("article", { className: "thread-row" });
                        const main = el("div", { className: "thread-row-main" });
                        if (p.resolved) main.appendChild(el("span", { className: "thread-tag" }, "RESOLVED"));
                        main.appendChild(userLink(p.from_username));
                        main.appendChild(el("span", null, ": " + p.message));
                        if (p.thread_id) {
                            main.appendChild(el("a", { href: "#thread/" + p.thread_id, className: "thread-open-link" }, " [Thread #" + p.thread_id + "]"));
                        }
                        row.appendChild(main);
                        const actions = el("div", { className: "forum-actions" });
                        actions.appendChild(el("span", { className: "thread-meta" }, formatDate(p.created_at)));
                        if (!p.resolved) {
                            const resBtn = el("button", { type: "button", className: "forum-btn" }, "Resolve");
                            resBtn.addEventListener("click", async () => {
                                await apiFetch("/api/admin/pings/" + p.id, { method: "PATCH" });
                                renderSuperadminPanel();
                            });
                            actions.appendChild(resBtn);
                        }
                        row.appendChild(actions);
                        pingList.appendChild(row);
                    }
                    app.appendChild(pingList);
                }

                app.appendChild(el("h2", null, "Warnings Log"));
                if (!data.warnings || data.warnings.length === 0) {
                    app.appendChild(el("p", { className: "forum-notice" }, "No warnings issued."));
                } else {
                    const warnList = el("div", { className: "thread-list" });
                    for (const w of data.warnings) {
                        const row = el("article", { className: "thread-row" });
                        const main = el("div", { className: "thread-row-main" });
                        main.appendChild(userLink(w.target_username));
                        main.appendChild(el("span", null, "— " + w.reason));
                        row.appendChild(main);
                        row.appendChild(el("span", { className: "thread-meta" }, "by " + w.issued_by + " · " + formatDate(w.created_at)));
                        warnList.appendChild(row);
                    }
                    app.appendChild(warnList);
                }
            }
        } catch (err) {
            status.textContent = "Error: " + err.message;
        }
    }

    async function renderBoard(boardId) {
        const board = BOARDS.find((b) => b.id === boardId) || BOARDS[1];
        app.textContent = "";
        app.appendChild(renderBoardBar(board.id));

        const header = el("div", { className: "board-header" });
        const titleWrap = el("div");
        titleWrap.appendChild(el("h1", { id: "forum-title" }, board.code + " — " + board.label));
        titleWrap.appendChild(el("p", { className: "board-desc" }, board.desc));
        header.appendChild(titleWrap);

        const canCreate = currentUser && (board.id !== "information" || role() === "superadmin");
        if (canCreate) {
            const toggleBtn = el(
                "button",
                { type: "button", className: "forum-btn" + (showNewThreadForm ? " active" : "") },
                showNewThreadForm ? "Close form" : "+ New thread"
            );
            toggleBtn.addEventListener("click", () => {
                showNewThreadForm = !showNewThreadForm;
                renderBoard(board.id);
            });
            header.appendChild(toggleBtn);
        } else if (!currentUser && board.id !== "information") {
            header.appendChild(el("a", { href: "#auth", className: "forum-btn" }, "Log in to post"));
        }
        app.appendChild(header);

        if (canCreate && showNewThreadForm) {
            app.appendChild(buildNewThreadForm(board.id));
        }

        const status = el("p", { className: "forum-status-msg" }, "Loading threads...");
        app.appendChild(status);

        try {
            const data = await apiFetch("/api/threads?board=" + encodeURIComponent(board.id));
            status.remove();

            if (!data.threads || data.threads.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No threads in this board yet."));
                return;
            }

            const list = el("div", { className: "thread-list" });
            for (const t of data.threads) {
                const row = el("article", { className: "thread-row" });
                const main = el("div", { className: "thread-row-main" });
                if (t.pinned) main.appendChild(el("span", { className: "thread-tag" }, "PINNED"));
                if (t.locked) main.appendChild(el("span", { className: "thread-tag" }, "LOCKED"));
                main.appendChild(el("a", { href: "#thread/" + t.id, className: "thread-open-link" }, t.title));
                row.appendChild(main);

                const meta = el("div", { className: "thread-meta" });
                meta.appendChild(el("span", null, "#" + t.id));
                meta.appendChild(userLink(t.author));
                meta.appendChild(el("span", null, "replies: " + t.reply_count));
                meta.appendChild(el("span", null, formatDate(t.updated_at)));
                row.appendChild(meta);
                list.appendChild(row);
            }
            app.appendChild(list);
        } catch (err) {
            status.textContent = "Error: " + err.message;
        }
    }

    function buildNewThreadForm(boardId) {
        const form = el("form", { className: "forum-form" });
        form.appendChild(el("h2", null, "Create thread as " + currentUser.username));

        const titleWrap = el("div", { className: "forum-field" });
        titleWrap.appendChild(el("label", { for: "new-thread-title" }, "Title"));
        const titleInput = el("input", {
            id: "new-thread-title",
            className: "forum-input",
            type: "text",
            maxlength: "120",
            required: "required",
        });
        titleWrap.appendChild(titleInput);
        form.appendChild(titleWrap);

        const bodyWrap = el("div", { className: "forum-field" });
        bodyWrap.appendChild(el("label", { for: "new-thread-body" }, "Message (use > at start of line to quote)"));
        const bodyInput = el("textarea", {
            id: "new-thread-body",
            className: "forum-textarea",
            maxlength: "4000",
            required: "required",
        });
        bodyWrap.appendChild(bodyInput);
        form.appendChild(bodyWrap);

        const actions = el("div", { className: "forum-actions" });
        const submitBtn = el("button", { type: "submit", className: "forum-btn" }, "Post thread");
        const msg = el("span", { className: "forum-status-msg" }, "");
        actions.appendChild(submitBtn);
        actions.appendChild(msg);
        form.appendChild(actions);

        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            submitBtn.disabled = true;
            msg.textContent = "Posting...";
            try {
                const res = await apiFetch("/api/threads", {
                    method: "POST",
                    body: JSON.stringify({
                        board: boardId,
                        title: titleInput.value,
                        body: bodyInput.value,
                    }),
                });
                showNewThreadForm = false;
                window.location.hash = "#thread/" + res.id;
            } catch (err) {
                msg.textContent = "Error: " + err.message;
                submitBtn.disabled = false;
            }
        });

        return form;
    }

    function appendStaffButtons(container, targetUsername, threadId, postId, threadObj) {
        const r = role();
        if (r !== "moderator" && r !== "admin" && r !== "superadmin") return;

        const modActions = el("div", { className: "mod-actions" });
        const selfTarget = isSelf(targetUsername);

        if ((r === "moderator" || r === "superadmin") && !selfTarget) {
            const warnBtn = el("button", { type: "button", className: "forum-btn" }, "Warn " + targetUsername);
            warnBtn.addEventListener("click", () => {
                openModal({
                    title: "Warn " + targetUsername,
                    message: "Issue a warning to " + targetUsername + ".",
                    inputLabel: "Reason",
                    inputPlaceholder: "Rule violation / spam...",
                    confirmText: "Send warning",
                    onConfirm: async (reason) => {
                        await apiFetch("/api/mod/warn", {
                            method: "POST",
                            body: JSON.stringify({ username: targetUsername, reason }),
                        });
                    },
                });
            });
            modActions.appendChild(warnBtn);
        }

        if (r === "moderator") {
            const pingBtn = el("button", { type: "button", className: "forum-btn" }, "Ping admin");
            pingBtn.addEventListener("click", () => {
                openModal({
                    title: "Ping admin",
                    message: "Send a report about Thread #" + threadId + " to admins.",
                    inputLabel: "Message",
                    inputPlaceholder: "Describe the issue...",
                    confirmText: "Send ping",
                    onConfirm: async (message) => {
                        await apiFetch("/api/mod/ping", {
                            method: "POST",
                            body: JSON.stringify({ message, threadId }),
                        });
                    },
                });
            });
            modActions.appendChild(pingBtn);
        }

        if (r === "superadmin" && threadObj) {
            const pinBtn = el("button", { type: "button", className: "forum-btn" }, threadObj.pinned ? "Unpin" : "Pin");
            pinBtn.addEventListener("click", async () => {
                await apiFetch("/api/threads/" + threadObj.id, {
                    method: "PATCH",
                    body: JSON.stringify({ pinned: !threadObj.pinned, locked: Boolean(threadObj.locked) }),
                });
                renderThread(threadObj.id);
            });
            const lockBtn = el("button", { type: "button", className: "forum-btn" }, threadObj.locked ? "Unlock" : "Lock");
            lockBtn.addEventListener("click", async () => {
                await apiFetch("/api/threads/" + threadObj.id, {
                    method: "PATCH",
                    body: JSON.stringify({ pinned: Boolean(threadObj.pinned), locked: !threadObj.locked }),
                });
                renderThread(threadObj.id);
            });
            modActions.appendChild(pinBtn);
            modActions.appendChild(lockBtn);
        }

        if (r === "admin" || r === "superadmin") {
            if (!selfTarget) {
                const banBtn = el("button", { type: "button", className: "forum-btn" }, "Ban " + targetUsername);
                banBtn.addEventListener("click", () => {
                    openModal({
                        title: "Ban " + targetUsername,
                        message: "Ban user " + targetUsername + " and revoke their sessions?",
                        confirmText: "Ban user",
                        onConfirm: async () => {
                            await apiFetch("/api/admin/ban-by-name", {
                                method: "POST",
                                body: JSON.stringify({ username: targetUsername }),
                            });
                        },
                    });
                });
                modActions.appendChild(banBtn);
            }

            if (threadObj) {
                const delBtn = el("button", { type: "button", className: "forum-btn" }, "Delete thread");
                delBtn.addEventListener("click", () => {
                    openModal({
                        title: "Delete thread #" + threadObj.id,
                        message: "Delete this thread and all its replies? (Archived in audit log.)",
                        confirmText: "Delete thread",
                        onConfirm: async () => {
                            await apiFetch("/api/threads/" + threadObj.id, { method: "DELETE" });
                            window.location.hash = "#" + threadObj.board;
                        },
                    });
                });
                modActions.appendChild(delBtn);
            } else if (postId) {
                const delPost = el("button", { type: "button", className: "forum-btn" }, "Delete post");
                delPost.addEventListener("click", () => {
                    openModal({
                        title: "Delete post #" + postId,
                        message: "Delete this reply? (Archived in audit log.)",
                        confirmText: "Delete post",
                        onConfirm: async () => {
                            await apiFetch("/api/posts/" + postId, { method: "DELETE" });
                            renderThread(threadId);
                        },
                    });
                });
                modActions.appendChild(delPost);
            }
        }

        if (modActions.childNodes.length > 0) {
            container.appendChild(modActions);
        }
    }

    async function renderThread(id) {
        app.textContent = "";
        app.appendChild(renderBoardBar(null));

        const status = el("p", { className: "forum-status-msg" }, "Loading thread #" + id + "...");
        app.appendChild(status);

        try {
            const data = await apiFetch("/api/threads/" + id);
            status.remove();
            const t = data.thread;

            app.textContent = "";
            app.appendChild(renderBoardBar(t.board));

            const topActions = el("div", { className: "forum-actions" });
            topActions.appendChild(el("a", { href: "#" + t.board, className: "forum-btn" }, "<- Back to /" + t.board + "/"));
            app.appendChild(topActions);

            const postsWrap = el("div", { className: "post-list" });
            let replyTextarea = null;

            function insertQuote(num) {
                if (!replyTextarea) return;
                replyTextarea.value += (replyTextarea.value && !replyTextarea.value.endsWith("\n") ? "\n" : "") + ">>" + num + "\n";
                replyTextarea.focus();
            }

            const opBox = el("article", { className: "post-box post-box--op" });
            const opHead = el("div", { className: "post-head" });
            const opLeft = el("div", { className: "thread-row-main" });
            if (t.pinned) opLeft.appendChild(el("span", { className: "thread-tag" }, "PINNED"));
            if (t.locked) opLeft.appendChild(el("span", { className: "thread-tag" }, "LOCKED"));
            opLeft.appendChild(el("strong", null, t.title));
            opHead.appendChild(opLeft);

            const opRight = el("div", { className: "thread-meta" });
            opRight.appendChild(userLink(t.author));
            opRight.appendChild(el("span", null, formatDate(t.created_at)));
            const opIdBtn = el("button", { type: "button", className: "post-id-btn", title: "Quote OP" }, "OP #" + t.id);
            opIdBtn.addEventListener("click", () => insertQuote(t.id));
            opRight.appendChild(opIdBtn);
            opHead.appendChild(opRight);

            opBox.appendChild(opHead);
            opBox.appendChild(renderFormattedBody(t.body));
            appendStaffButtons(opBox, t.author, t.id, null, t);
            postsWrap.appendChild(opBox);

            for (const p of data.posts || []) {
                const box = el("article", { className: "post-box" });
                const head = el("div", { className: "post-head" });
                head.appendChild(userLink(p.author));
                const right = el("div", { className: "thread-meta" });
                right.appendChild(el("span", null, formatDate(p.created_at)));
                const idBtn = el("button", { type: "button", className: "post-id-btn", title: "Quote post" }, "#" + p.id);
                idBtn.addEventListener("click", () => insertQuote(p.id));
                right.appendChild(idBtn);
                head.appendChild(right);
                box.appendChild(head);
                box.appendChild(renderFormattedBody(p.body));
                appendStaffButtons(box, p.author, t.id, p.id, null);
                postsWrap.appendChild(box);
            }
            app.appendChild(postsWrap);

            if (!currentUser) {
                const notice = el("p", { className: "forum-notice" });
                notice.appendChild(document.createTextNode("Guests can only read. "));
                notice.appendChild(el("a", { href: "#auth" }, "Log in or register"));
                notice.appendChild(document.createTextNode(" to reply."));
                app.appendChild(notice);
            } else if (!t.locked || role() === "superadmin") {
                const replyForm = buildReplyForm(t.id);
                replyTextarea = replyForm.querySelector("textarea");
                app.appendChild(replyForm);
            } else {
                app.appendChild(el("p", { className: "forum-notice" }, "This thread is locked."));
            }
        } catch (err) {
            status.textContent = "Error: " + err.message;
        }
    }

    function buildReplyForm(threadId) {
        const form = el("form", { className: "forum-form" });
        form.appendChild(el("h2", null, "Reply as " + currentUser.username));

        const bodyWrap = el("div", { className: "forum-field" });
        bodyWrap.appendChild(el("label", { for: "reply-body" }, "Message (click any #ID above to quote)"));
        const bodyInput = el("textarea", {
            id: "reply-body",
            className: "forum-textarea",
            maxlength: "4000",
            required: "required",
        });
        bodyWrap.appendChild(bodyInput);
        form.appendChild(bodyWrap);

        const actions = el("div", { className: "forum-actions" });
        const submitBtn = el("button", { type: "submit", className: "forum-btn" }, "Post reply");
        const msg = el("span", { className: "forum-status-msg" }, "");
        actions.appendChild(submitBtn);
        actions.appendChild(msg);
        form.appendChild(actions);

        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            submitBtn.disabled = true;
            msg.textContent = "Posting...";
            try {
                await apiFetch("/api/threads/" + threadId + "/posts", {
                    method: "POST",
                    body: JSON.stringify({ body: bodyInput.value }),
                });
                renderThread(threadId);
            } catch (err) {
                msg.textContent = "Error: " + err.message;
                submitBtn.disabled = false;
            }
        });

        return form;
    }

    function route() {
        const state = parseHash();
        showNewThreadForm = false;
        if (state.mode === "auth") renderAuthPage();
        else if (state.mode === "verify") {
            if (!state.username) {
                window.location.hash = "#auth";
                return;
            }
            renderVerifyPage(state.username, state.email);
        }
        else if (state.mode === "settings") renderSettingsPage();
        else if (state.mode === "control") renderSuperadminPanel();
        else if (state.mode === "pings") renderAdminPings();
        else if (state.mode === "user") renderUserProfile(state.username);
        else if (state.mode === "thread") renderThread(state.id);
        else renderBoard(state.board);
    }

    window.addEventListener("hashchange", route);
    (async () => {
        const params = new URLSearchParams(window.location.search || "");
        if (params.get("error") && params.get("state")) {
            pendingAuthError =
                params.get("error") === "access_denied"
                    ? "Discord authorisation was cancelled. Nothing was created."
                    : "Discord authorisation failed (" + params.get("error") + ").";
            const isLogin = (params.get("state") || "").startsWith("login:");
            window.location.replace("/forum/" + (isLogin ? "#auth" : "#auth"));
            return;
        }
        if (params.get("code") && params.get("state")) {
            await handleOAuthReturn();
            return;
        }
        await initSession();
        route();
    })();
})();
