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

    function formatDate(iso) {
        if (!iso) return "";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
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
    }

    function role() {
        return currentUser ? currentUser.role : "guest";
    }

    function parseHash() {
        const raw = (window.location.hash || "#mods").replace(/^#/, "");
        if (raw === "auth") return { mode: "auth" };
        if (raw === "control") return { mode: "control" };
        if (raw === "pings") return { mode: "pings" };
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
                el(
                    "a",
                    {
                        href: "#" + b.id,
                        className: "forum-btn" + (activeId === b.id ? " active" : ""),
                    },
                    b.code + " " + b.label
                )
            );
        }
        bar.appendChild(links);

        const right = el("div", { className: "board-links" });
        if (currentUser) {
            if (role() === "superadmin") {
                right.appendChild(
                    el("a", { href: "#control", className: "forum-btn" + (activeId === "control" ? " active" : "") }, "Control Panel")
                );
            } else if (role() === "admin") {
                right.appendChild(
                    el("a", { href: "#pings", className: "forum-btn" + (activeId === "pings" ? " active" : "") }, "Pings")
                );
            }
            const label = currentUser.username + (role() !== "user" ? " [" + role() + "]" : "") + " [Logout]";
            const logoutBtn = el("button", { type: "button", className: "forum-btn" }, label);
            logoutBtn.addEventListener("click", async () => {
                try {
                    await apiFetch("/api/auth/logout", { method: "POST" });
                } catch {}
                sessionToken = "";
                currentUser = null;
                localStorage.removeItem(TOKEN_KEY);
                route();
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

        async function drawForm() {
            formWrap.textContent = "";
            loginTab.className = "forum-btn" + (mode === "login" ? " active" : "");
            regTab.className = "forum-btn" + (mode === "register" ? " active" : "");

            const form = el("form", { className: "forum-form" });
            form.appendChild(el("h2", null, mode === "login" ? "Log in" : "Create account (no email or phone required)"));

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

            const turnstileWrap = el("div", { className: "forum-field" });
            form.appendChild(turnstileWrap);

            let turnstileToken = "";
            let turnstileWidgetId = null;
            const siteKey = (window.TURNSTILE_SITE_KEY || "").trim();

            function mountTurnstile() {
                if (!siteKey) return;
                if (window.turnstile && typeof window.turnstile.render === "function") {
                    turnstileWidgetId = window.turnstile.render(turnstileWrap, {
                        sitekey: siteKey,
                        theme: "dark",
                        callback: (token) => {
                            turnstileToken = token;
                        },
                        "expired-callback": () => {
                            turnstileToken = "";
                        },
                    });
                } else {
                    setTimeout(mountTurnstile, 250);
                }
            }
            mountTurnstile();

            const actions = el("div", { className: "forum-actions" });
            const submitBtn = el("button", { type: "submit", className: "forum-btn" }, mode === "login" ? "Log in" : "Register");
            const msg = el("span", { className: "forum-status-msg" }, "");
            actions.appendChild(submitBtn);
            actions.appendChild(msg);
            form.appendChild(actions);

            form.addEventListener("submit", async (e) => {
                e.preventDefault();
                if (siteKey && !turnstileToken) {
                    msg.textContent = "Please complete the captcha.";
                    return;
                }
                submitBtn.disabled = true;
                msg.textContent = "Please wait...";
                try {
                    const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/register";
                    const data = await apiFetch(endpoint, {
                        method: "POST",
                        body: JSON.stringify({
                            username: userInput.value,
                            password: passInput.value,
                            turnstileToken,
                        }),
                    });
                    sessionToken = data.token;
                    currentUser = data.user;
                    localStorage.setItem(TOKEN_KEY, sessionToken);
                    window.location.hash = "#mods";
                } catch (err) {
                    msg.textContent = "Error: " + err.message;
                    submitBtn.disabled = false;
                    turnstileToken = "";
                    if (window.turnstile && turnstileWidgetId !== null) {
                        window.turnstile.reset(turnstileWidgetId);
                    }
                }
            });

            formWrap.appendChild(form);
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

    async function renderAdminPings() {
        app.textContent = "";
        app.appendChild(renderBoardBar("pings"));

        if (role() !== "admin" && role() !== "superadmin") {
            app.appendChild(el("p", { className: "forum-notice" }, "Access denied."));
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
                main.appendChild(el("strong", null, p.from_username + ": "));
                main.appendChild(el("span", null, p.message));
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
        app.textContent = "";
        app.appendChild(renderBoardBar("control"));

        if (role() !== "superadmin") {
            app.appendChild(el("p", { className: "forum-notice" }, "Access denied."));
            return;
        }

        const header = el("div", { className: "board-header" });
        header.appendChild(el("h1", { id: "forum-title" }, "Forum Control Panel (Superadmin)"));
        app.appendChild(header);

        const status = el("p", { className: "forum-status-msg" }, "Loading...");
        app.appendChild(status);

        try {
            const data = await apiFetch("/api/superadmin/overview");
            status.remove();

            // 1. Users & Roles
            app.appendChild(el("h2", null, "Users & Roles"));
            if (!data.users || data.users.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No registered users yet."));
            } else {
                const list = el("div", { className: "thread-list" });
                for (const u of data.users) {
                    const row = el("article", { className: "thread-row" });
                    const main = el("div", { className: "thread-row-main" });
                    main.appendChild(el("strong", null, u.username));
                    main.appendChild(el("span", { className: "thread-tag" }, u.role));
                    if (u.banned) main.appendChild(el("span", { className: "thread-tag" }, "BANNED"));
                    main.appendChild(el("span", { className: "thread-meta" }, formatDate(u.created_at)));
                    row.appendChild(main);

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
                    banBtn.addEventListener("click", async () => {
                        await apiFetch("/api/superadmin/users/" + u.id, {
                            method: "PATCH",
                            body: JSON.stringify({ banned: !u.banned }),
                        });
                        renderSuperadminPanel();
                    });
                    const delBtn = el("button", { type: "button", className: "forum-btn" }, "Delete");
                    delBtn.addEventListener("click", async () => {
                        await apiFetch("/api/superadmin/users/" + u.id, { method: "DELETE" });
                        renderSuperadminPanel();
                    });
                    actions.appendChild(roleSelect);
                    actions.appendChild(banBtn);
                    actions.appendChild(delBtn);
                    row.appendChild(actions);
                    list.appendChild(row);
                }
                app.appendChild(list);
            }

            // 2. Moderator Pings
            app.appendChild(el("h2", null, "Moderator Pings"));
            if (!data.pings || data.pings.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No pings."));
            } else {
                const pingList = el("div", { className: "thread-list" });
                for (const p of data.pings) {
                    const row = el("article", { className: "thread-row" });
                    const main = el("div", { className: "thread-row-main" });
                    if (p.resolved) main.appendChild(el("span", { className: "thread-tag" }, "RESOLVED"));
                    main.appendChild(el("strong", null, p.from_username + ": "));
                    main.appendChild(el("span", null, p.message));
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

            // 3. Warnings Log
            app.appendChild(el("h2", null, "Warnings Log"));
            if (!data.warnings || data.warnings.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No warnings issued."));
            } else {
                const warnList = el("div", { className: "thread-list" });
                for (const w of data.warnings) {
                    const row = el("article", { className: "thread-row" });
                    const main = el("div", { className: "thread-row-main" });
                    main.appendChild(el("strong", null, w.target_username));
                    main.appendChild(el("span", null, "— " + w.reason));
                    row.appendChild(main);
                    row.appendChild(el("span", { className: "thread-meta" }, "by " + w.issued_by + " · " + formatDate(w.created_at)));
                    warnList.appendChild(row);
                }
                app.appendChild(warnList);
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
                meta.appendChild(el("span", null, t.author));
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

        // Moderator & Superadmin: Warn + Ping Admin
        if (r === "moderator" || r === "superadmin") {
            const warnBtn = el("button", { type: "button", className: "forum-btn" }, "Warn " + targetUsername);
            warnBtn.addEventListener("click", async () => {
                const reason = window.prompt("Warning reason for " + targetUsername + ":");
                if (!reason) return;
                try {
                    await apiFetch("/api/mod/warn", {
                        method: "POST",
                        body: JSON.stringify({ username: targetUsername, reason }),
                    });
                    window.alert("Warning issued to " + targetUsername);
                } catch (err) {
                    window.alert("Error: " + err.message);
                }
            });
            modActions.appendChild(warnBtn);
        }

        if (r === "moderator") {
            const pingBtn = el("button", { type: "button", className: "forum-btn" }, "Ping admin");
            pingBtn.addEventListener("click", async () => {
                const message = window.prompt("Message for admin (Thread #" + threadId + "):");
                if (!message) return;
                try {
                    await apiFetch("/api/mod/ping", {
                        method: "POST",
                        body: JSON.stringify({ message, threadId }),
                    });
                    window.alert("Admin pinged.");
                } catch (err) {
                    window.alert("Error: " + err.message);
                }
            });
            modActions.appendChild(pingBtn);
        }

        // Superadmin only: Pin / Lock on thread OP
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

        // Admin & Superadmin: Ban user + Delete thread/post
        if (r === "admin" || r === "superadmin") {
            const banBtn = el("button", { type: "button", className: "forum-btn" }, "Ban " + targetUsername);
            banBtn.addEventListener("click", async () => {
                if (!window.confirm("Ban user " + targetUsername + "?")) return;
                try {
                    await apiFetch("/api/admin/ban-by-name", {
                        method: "POST",
                        body: JSON.stringify({ username: targetUsername }),
                    });
                    window.alert(targetUsername + " banned.");
                } catch (err) {
                    window.alert("Error: " + err.message);
                }
            });
            modActions.appendChild(banBtn);

            if (threadObj) {
                const delBtn = el("button", { type: "button", className: "forum-btn" }, "Delete thread");
                delBtn.addEventListener("click", async () => {
                    await apiFetch("/api/threads/" + threadObj.id, { method: "DELETE" });
                    window.location.hash = "#" + threadObj.board;
                });
                modActions.appendChild(delBtn);
            } else if (postId) {
                const delPost = el("button", { type: "button", className: "forum-btn" }, "Delete post");
                delPost.addEventListener("click", async () => {
                    await apiFetch("/api/posts/" + postId, { method: "DELETE" });
                    renderThread(threadId);
                });
                modActions.appendChild(delPost);
            }
        }

        container.appendChild(modActions);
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
            opRight.appendChild(el("span", null, t.author));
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
                head.appendChild(el("strong", null, p.author));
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
        else if (state.mode === "control") renderSuperadminPanel();
        else if (state.mode === "pings") renderAdminPings();
        else if (state.mode === "thread") renderThread(state.id);
        else renderBoard(state.board);
    }

    window.addEventListener("hashchange", route);
    initSession().then(route);
})();
