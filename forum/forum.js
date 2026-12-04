(function () {
    const API = (window.FORUM_API || "").replace(/\/+$/, "");
    const BOARDS = [
        { id: "information", label: "Information" },
        { id: "mods", label: "Mods & Projects" },
        { id: "offtopic", label: "Off-topic" },
        { id: "suggestions", label: "Suggestions" },
    ];

    const app = document.getElementById("forum-app");
    if (!app) return;

    let currentBoard = "mods";
    let currentThreadId = null;
    let adminToken = "";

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
        if (adminToken) headers["X-Admin-Token"] = adminToken;
        const res = await fetch(API + path, Object.assign({}, opts, { headers }));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
        return data;
    }

    function renderShell() {
        app.textContent = "";

        const topBar = el("div", { className: "forum-top-bar" });
        topBar.appendChild(el("h1", { id: "forum-title" }, "2020mods forum"));
        app.appendChild(topBar);

        const nav = el("div", { className: "forum-boards-nav", role: "navigation", "aria-label": "Forum boards" });
        for (const b of BOARDS) {
            const btn = el(
                "button",
                {
                    type: "button",
                    className: "forum-btn" + (currentBoard === b.id && currentThreadId === null ? " active" : ""),
                },
                b.label
            );
            btn.addEventListener("click", () => {
                currentBoard = b.id;
                currentThreadId = null;
                loadBoard();
            });
            nav.appendChild(btn);
        }
        app.appendChild(nav);

        const body = el("div", { id: "forum-view" });
        app.appendChild(body);

        const adminDetails = el("details", { className: "admin-bar" });
        adminDetails.appendChild(el("summary", null, adminToken ? "Admin mode: active" : "Admin"));
        const controls = el("div", { className: "admin-controls" });
        const tokenInput = el("input", {
            type: "password",
            className: "forum-input",
            placeholder: "Admin token",
            value: adminToken,
            "aria-label": "Admin token",
        });
        const saveBtn = el("button", { type: "button", className: "forum-btn" }, "Set token");
        saveBtn.addEventListener("click", () => {
            adminToken = tokenInput.value.trim();
            if (currentThreadId !== null) loadThread(currentThreadId);
            else loadBoard();
        });
        controls.appendChild(tokenInput);
        controls.appendChild(saveBtn);
        adminDetails.appendChild(controls);
        app.appendChild(adminDetails);

        return body;
    }

    async function loadBoard() {
        const view = renderShell();
        if (!API) {
            view.appendChild(el("p", { className: "forum-status-msg" }, "Forum API is not configured yet."));
            return;
        }
        const status = el("p", { className: "forum-status-msg" }, "Loading threads...");
        view.appendChild(status);

        try {
            const data = await apiFetch("/api/threads?board=" + encodeURIComponent(currentBoard));
            status.remove();

            const list = el("div", { className: "thread-list" });
            if (!data.threads || data.threads.length === 0) {
                view.appendChild(el("p", { className: "forum-status-msg" }, "No threads in this board yet."));
            } else {
                for (const t of data.threads) {
                    const row = el("article", { className: "thread-row" });
                    const titleEl = el("h2", { className: "thread-row-title" });
                    const prefix = (t.pinned ? "[PINNED] " : "") + (t.locked ? "[LOCKED] " : "");
                    const openBtn = el("button", { type: "button", className: "thread-open-btn" }, prefix + t.title);
                    openBtn.addEventListener("click", () => {
                        currentThreadId = t.id;
                        loadThread(t.id);
                    });
                    titleEl.appendChild(openBtn);
                    row.appendChild(titleEl);

                    const meta = el("div", { className: "thread-meta" });
                    meta.appendChild(el("span", null, "by " + t.author));
                    meta.appendChild(el("span", null, "replies: " + t.reply_count));
                    meta.appendChild(el("span", null, formatDate(t.updated_at)));
                    row.appendChild(meta);
                    list.appendChild(row);
                }
                view.appendChild(list);
            }

            if (currentBoard !== "information" || adminToken) {
                view.appendChild(buildNewThreadForm());
            } else {
                view.appendChild(el("p", { className: "forum-status-msg" }, "Only admins can create threads in Information."));
            }
        } catch (err) {
            status.textContent = "Error: " + err.message;
        }
    }

    function buildNewThreadForm() {
        const form = el("form", { className: "forum-form" });
        form.appendChild(el("h2", null, "New anonymous thread"));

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
        bodyWrap.appendChild(el("label", { for: "new-thread-body" }, "Message"));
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
                        board: currentBoard,
                        title: titleInput.value,
                        author: authorInput.value,
                        body: bodyInput.value,
                    }),
                });
                currentThreadId = res.id;
                loadThread(res.id);
            } catch (err) {
                msg.textContent = "Error: " + err.message;
                submitBtn.disabled = false;
            }
        });

        return form;
    }

    async function loadThread(id) {
        const view = renderShell();
        const backWrap = el("div", { className: "forum-actions" });
        const backBtn = el("button", { type: "button", className: "forum-btn" }, "Back to board");
        backBtn.addEventListener("click", () => {
            currentThreadId = null;
            loadBoard();
        });
        backWrap.appendChild(backBtn);
        view.appendChild(backWrap);

        const status = el("p", { className: "forum-status-msg" }, "Loading thread...");
        view.appendChild(status);

        try {
            const data = await apiFetch("/api/threads/" + id);
            status.remove();
            const t = data.thread;
            currentBoard = t.board;

            const postsWrap = el("div", { className: "post-list" });

            const opBox = el("article", { className: "post-box" });
            const opHead = el("div", { className: "post-head" });
            opHead.appendChild(el("strong", null, (t.pinned ? "[PINNED] " : "") + (t.locked ? "[LOCKED] " : "") + t.title));
            opHead.appendChild(el("span", null, t.author + " · " + formatDate(t.created_at)));
            opBox.appendChild(opHead);
            opBox.appendChild(el("p", { className: "post-body" }, t.body));

            if (adminToken) {
                const modActions = el("div", { className: "forum-actions" });
                modActions.style.marginTop = "10px";
                const pinBtn = el("button", { type: "button", className: "forum-btn" }, t.pinned ? "Unpin" : "Pin");
                pinBtn.addEventListener("click", async () => {
                    await apiFetch("/api/threads/" + t.id, {
                        method: "PATCH",
                        body: JSON.stringify({ pinned: !t.pinned, locked: Boolean(t.locked) }),
                    });
                    loadThread(t.id);
                });
                const lockBtn = el("button", { type: "button", className: "forum-btn" }, t.locked ? "Unlock" : "Lock");
                lockBtn.addEventListener("click", async () => {
                    await apiFetch("/api/threads/" + t.id, {
                        method: "PATCH",
                        body: JSON.stringify({ pinned: Boolean(t.pinned), locked: !t.locked }),
                    });
                    loadThread(t.id);
                });
                const delBtn = el("button", { type: "button", className: "forum-btn" }, "Delete thread");
                delBtn.addEventListener("click", async () => {
                    await apiFetch("/api/threads/" + t.id, { method: "DELETE" });
                    currentThreadId = null;
                    loadBoard();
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
                head.appendChild(el("span", null, "#" + p.id + " · " + formatDate(p.created_at)));
                box.appendChild(head);
                box.appendChild(el("p", { className: "post-body" }, p.body));
                if (adminToken) {
                    const delPost = el("button", { type: "button", className: "forum-btn" }, "Delete");
                    delPost.style.marginTop = "8px";
                    delPost.addEventListener("click", async () => {
                        await apiFetch("/api/posts/" + p.id, { method: "DELETE" });
                        loadThread(t.id);
                    });
                    box.appendChild(delPost);
                }
                postsWrap.appendChild(box);
            }
            view.appendChild(postsWrap);

            if (!t.locked || adminToken) {
                view.appendChild(buildReplyForm(t.id));
            } else {
                view.appendChild(el("p", { className: "forum-status-msg" }, "This thread is locked."));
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
        bodyWrap.appendChild(el("label", { for: "reply-body" }, "Message"));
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
                loadThread(threadId);
            } catch (err) {
                msg.textContent = "Error: " + err.message;
                submitBtn.disabled = false;
            }
        });

        return form;
    }

    loadBoard();
})();
