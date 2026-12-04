(function () {
    const API = (window.FORUM_API || "").replace(/\/+$/, "");
    const TOKEN_KEY = "2020mods_forum_token";
    const BOARDS = [
        { id: "information", code: "/info/", label: "Information", desc: "Rules, announcements, and official updates (admin-only posting)." },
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

    function isAdmin() {
        return Boolean(currentUser && currentUser.role === "admin");
    }

    function parseHash() {
        const raw = (window.location.hash || "#mods").replace(/^#/, "");
        if (raw === "auth") return { mode: "auth" };
        if (raw === "admin") return { mode: "admin" };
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

    function renderBoardBar(activeBoardId) {
        const bar = el("div", { className: "board-bar" });
        const links = el("div", { className: "board-links", role: "navigation", "aria-label": "Forum boards" });
        for (const b of BOARDS) {
            links.appendChild(
                el(
                    "a",
                    {
                        href: "#" + b.id,
                        className: "forum-btn" + (activeBoardId === b.id ? " active" : ""),
                    },
                    b.code + " " + b.label
                )
            );
        }
        bar.appendChild(links);

        const right = el("div", { className: "board-links" });
        if (currentUser) {
            if (isAdmin()) {
                right.appendChild(
                    el("a", { href: "#admin", className: "forum-btn" + (activeBoardId === "admin" ? " active" : "") }, "Admin")
                );
            }
            const logoutBtn = el("button", { type: "button", className: "forum-btn" }, currentUser.username + " [Logout]");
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
                el("a", { href: "#auth", className: "forum-btn" + (activeBoardId === "auth" ? " active" : "") }, "Login / Register")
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

            const captchaField = el("div", { className: "forum-field" });
            const captchaLabel = el("label", { for: "auth-captcha" }, "Captcha: loading...");
            const captchaInput = el("input", {
                id: "auth-captcha",
                className: "forum-input",
                type: "text",
                inputmode: "numeric",
                required: "required",
            });
            captchaField.appendChild(captchaLabel);
            captchaField.appendChild(captchaInput);
            form.appendChild(captchaField);

            let captchaToken = "";
            async function loadCaptcha() {
                captchaLabel.textContent = "Captcha: loading...";
                captchaInput.value = "";
                try {
                    const c = await apiFetch("/api/captcha");
                    captchaToken = c.token;
                    captchaLabel.textContent = "Captcha: " + c.question;
                } catch {
                    captchaLabel.textContent = "Captcha failed to load";
                }
            }
            loadCaptcha();

            const actions = el("div", { className: "forum-actions" });
            const submitBtn = el("button", { type: "submit", className: "forum-btn" }, mode === "login" ? "Log in" : "Register");
            const refreshBtn = el("button", { type: "button", className: "forum-btn" }, "New captcha");
            const msg = el("span", { className: "forum-status-msg" }, "");
            refreshBtn.addEventListener("click", loadCaptcha);
            actions.appendChild(submitBtn);
            actions.appendChild(refreshBtn);
            actions.appendChild(msg);
            form.appendChild(actions);

            form.addEventListener("submit", async (e) => {
                e.preventDefault();
                submitBtn.disabled = true;
                msg.textContent = "Please wait...";
                try {
                    const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/register";
                    const data = await apiFetch(endpoint, {
                        method: "POST",
                        body: JSON.stringify({
                            username: userInput.value,
                            password: passInput.value,
                            captchaToken,
                            captchaAnswer: captchaInput.value,
                        }),
                    });
                    sessionToken = data.token;
                    currentUser = data.user;
                    localStorage.setItem(TOKEN_KEY, sessionToken);
                    window.location.hash = "#mods";
                } catch (err) {
                    msg.textContent = "Error: " + err.message;
                    submitBtn.disabled = false;
                    loadCaptcha();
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

    async function renderAdminPanel() {
        app.textContent = "";
        app.appendChild(renderBoardBar("admin"));

        if (!isAdmin()) {
            app.appendChild(el("p", { className: "forum-notice" }, "Access denied."));
            return;
        }

        const header = el("div", { className: "board-header" });
        header.appendChild(el("h1", { id: "forum-title" }, "Admin panel — Users"));
        app.appendChild(header);

        const status = el("p", { className: "forum-status-msg" }, "Loading users...");
        app.appendChild(status);

        try {
            const data = await apiFetch("/api/admin/users");
            status.remove();

            if (!data.users || data.users.length === 0) {
                app.appendChild(el("p", { className: "forum-notice" }, "No registered users yet."));
                return;
            }

            const list = el("div", { className: "thread-list" });
            for (const u of data.users) {
                const row = el("article", { className: "thread-row" });
                const main = el("div", { className: "thread-row-main" });
                main.appendChild(el("strong", null, u.username));
                if (u.banned) main.appendChild(el("span", { className: "thread-tag" }, "BANNED"));
                main.appendChild(el("span", { className: "thread-meta" }, "joined " + formatDate(u.created_at)));
                row.appendChild(main);

                const actions = el("div", { className: "forum-actions" });
                const banBtn = el("button", { type: "button", className: "forum-btn" }, u.banned ? "Unban" : "Ban");
                banBtn.addEventListener("click", async () => {
                    await apiFetch("/api/admin/users/" + u.id, {
                        method: "PATCH",
                        body: JSON.stringify({ banned: !u.banned }),
                    });
                    renderAdminPanel();
                });
                const delBtn = el("button", { type: "button", className: "forum-btn" }, "Delete");
                delBtn.addEventListener("click", async () => {
                    await apiFetch("/api/admin/users/" + u.id, { method: "DELETE" });
                    renderAdminPanel();
                });
                actions.appendChild(banBtn);
                actions.appendChild(delBtn);
                row.appendChild(actions);
                list.appendChild(row);
            }
            app.appendChild(list);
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

        const canCreate = currentUser && (board.id !== "information" || isAdmin());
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

            if (isAdmin()) {
                const modActions = el("div", { className: "mod-actions" });
                const pinBtn = el("button", { type: "button", className: "forum-btn" }, t.pinned ? "Unpin" : "Pin");
                pinBtn.addEventListener("click", async () => {
                    await apiFetch("/api/threads/" + t.id, {
                        method: "PATCH",
                        body: JSON.stringify({ pinned: !t.pinned, locked: Boolean(t.locked) }),
                    });
                    renderThread(t.id);
                });
                const lockBtn = el("button", { type: "button", className: "forum-btn" }, t.locked ? "Unlock" : "Lock");
                lockBtn.addEventListener("click", async () => {
                    await apiFetch("/api/threads/" + t.id, {
                        method: "PATCH",
                        body: JSON.stringify({ pinned: Boolean(t.pinned), locked: !t.locked }),
                    });
                    renderThread(t.id);
                });
                const delBtn = el("button", { type: "button", className: "forum-btn" }, "Delete thread");
                delBtn.addEventListener("click", async () => {
                    await apiFetch("/api/threads/" + t.id, { method: "DELETE" });
                    window.location.hash = "#" + t.board;
                });
                modActions.appendChild(pinBtn);
                modActions.appendChild(lockBtn);
                modActions.appendChild(delBtn);
                opBox.appendChild(modActions);
            }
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

                if (isAdmin()) {
                    const modActions = el("div", { className: "mod-actions" });
                    const delPost = el("button", { type: "button", className: "forum-btn" }, "Delete post");
                    delPost.addEventListener("click", async () => {
                        await apiFetch("/api/posts/" + p.id, { method: "DELETE" });
                        renderThread(t.id);
                    });
                    modActions.appendChild(delPost);
                    box.appendChild(modActions);
                }
                postsWrap.appendChild(box);
            }
            app.appendChild(postsWrap);

            if (!currentUser) {
                const notice = el("p", { className: "forum-notice" });
                notice.appendChild(document.createTextNode("Guests can only read. "));
                notice.appendChild(el("a", { href: "#auth" }, "Log in or register"));
                notice.appendChild(document.createTextNode(" to reply."));
                app.appendChild(notice);
            } else if (!t.locked || isAdmin()) {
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
        else if (state.mode === "admin") renderAdminPanel();
        else if (state.mode === "thread") renderThread(state.id);
        else renderBoard(state.board);
    }

    window.addEventListener("hashchange", route);
    initSession().then(route);
})();
