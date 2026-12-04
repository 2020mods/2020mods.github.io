(function () {
    const API = (window.FORUM_API || "").replace(/\/+$/, "");
    const BOARDS = [
        { id: "information", code: "/info/", label: "Information", desc: "Rules, announcements, and official updates (admin-only posting)." },
        { id: "mods", code: "/mods/", label: "Mods & Projects", desc: "Discussion of 2020mods projects, releases, and bug reports." },
        { id: "offtopic", code: "/off/", label: "Off-topic", desc: "General anonymous discussion." },
        { id: "suggestions", code: "/sug/", label: "Suggestions", desc: "Ideas, fixes, and anonymous feedback." },
    ];

    const app = document.getElementById("forum-app");
    if (!app) return;

    let adminToken = "";
    let adminVerified = false;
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
        if (adminVerified && adminToken) headers["X-Admin-Token"] = adminToken;
        const res = await fetch(API + path, Object.assign({}, opts, { headers }));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
        return data;
    }

    function parseHash() {
        const raw = (window.location.hash || "#mods").replace(/^#/, "");
        if (raw === "mod") return { mode: "mod" };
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
            const a = el(
                "a",
                {
                    href: "#" + b.id,
                    className: "forum-btn" + (activeBoardId === b.id ? " active" : ""),
                },
                b.code + " " + b.label
            );
            links.appendChild(a);
        }
        bar.appendChild(links);

        if (adminVerified) {
            const badge = el("a", { href: "#mod", className: "forum-btn active" }, "MOD ACTIVE");
            bar.appendChild(badge);
        }
        return bar;
    }

    async function renderModPanel() {
        app.textContent = "";
        app.appendChild(renderBoardBar(null));

        const header = el("div", { className: "board-header" });
        header.appendChild(el("h1", { id: "forum-title" }, "Moderation login"));
        app.appendChild(header);

        const form = el("form", { className: "forum-form" });
        const field = el("div", { className: "forum-field" });
        field.appendChild(el("label", { for: "mod-token" }, "Admin token (verified by server)"));
        const input = el("input", {
            id: "mod-token",
            type: "password",
            className: "forum-input",
            placeholder: "Enter ADMIN_TOKEN",
            required: "required",
        });
        field.appendChild(input);
        form.appendChild(field);

        const actions = el("div", { className: "forum-actions" });
        const submitBtn = el("button", { type: "submit", className: "forum-btn" }, "Verify & enable");
        const logoutBtn = el("button", { type: "button", className: "forum-btn" }, "Disable mod mode");
        const status = el("span", { className: "forum-status-msg" }, adminVerified ? "Mod mode is active." : "");
        actions.appendChild(submitBtn);
        if (adminVerified) actions.appendChild(logoutBtn);
        actions.appendChild(status);
        form.appendChild(actions);

        logoutBtn.addEventListener("click", () => {
            adminToken = "";
            adminVerified = false;
            window.location.hash = "#mods";
        });

        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            submitBtn.disabled = true;
            status.textContent = "Verifying...";
            try {
                const candidate = input.value.trim();
                const res = await fetch(API + "/api/admin/verify", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "X-Admin-Token": candidate },
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.ok) {
                    throw new Error(data.error || "Invalid token");
                }
                adminToken = candidate;
                adminVerified = true;
                window.location.hash = "#information";
            } catch (err) {
                adminToken = "";
                adminVerified = false;
                status.textContent = "Error: " + err.message;
                submitBtn.disabled = false;
            }
        });

        app.appendChild(form);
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

        const canCreate = board.id !== "information" || adminVerified;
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
        }
        app.appendChild(header);

        if (canCreate && showNewThreadForm) {
            app.appendChild(buildNewThreadForm(board.id));
        }

        if (!API) {
            app.appendChild(el("p", { className: "forum-notice" }, "Forum API is not configured."));
            return;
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
        form.appendChild(el("h2", null, "Create anonymous thread"));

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

        const authorWrap = el("div", { className: "forum-field" });
        authorWrap.appendChild(el("label", { for: "new-thread-author" }, "Name (optional, default: Anonymous)"));
        const authorInput = el("input", {
            id: "new-thread-author",
            className: "forum-input",
            type: "text",
            maxlength: "32",
            placeholder: "Anonymous",
        });
        authorWrap.appendChild(authorInput);
        form.appendChild(authorWrap);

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
                        author: authorInput.value,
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

            if (adminVerified) {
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

                if (adminVerified) {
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

            if (!t.locked || adminVerified) {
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
        form.appendChild(el("h2", null, "Reply anonymously"));

        const authorWrap = el("div", { className: "forum-field" });
        authorWrap.appendChild(el("label", { for: "reply-author" }, "Name (optional, default: Anonymous)"));
        const authorInput = el("input", {
            id: "reply-author",
            className: "forum-input",
            type: "text",
            maxlength: "32",
            placeholder: "Anonymous",
        });
        authorWrap.appendChild(authorInput);
        form.appendChild(authorWrap);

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
                    body: JSON.stringify({
                        author: authorInput.value,
                        body: bodyInput.value,
                    }),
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
        if (state.mode === "mod") renderModPanel();
        else if (state.mode === "thread") renderThread(state.id);
        else renderBoard(state.board);
    }

    window.addEventListener("hashchange", route);
    route();
})();
