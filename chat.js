
/* =========================================================
   SNOWBALLZ CHAT
   Spatium-compatible chat system
   Uses the existing Snowballz Supabase client
   ========================================================= */

(() => {
    "use strict";

    /* =====================================================
       SUPABASE CLIENT
       ===================================================== */

    const supabase = window.spatiumSupabase;

    if (!supabase) {
        console.error(
            "[Snowballz Chat] Supabase client not found. " +
            "Load the Snowballz Supabase client first."
        );
        return;
    }

    /* =====================================================
       CONFIGURATION
       ===================================================== */

    const MAX_MESSAGE_LENGTH = 300;
    const MESSAGE_LIMIT = 200;
    const POLL_INTERVAL = 5000;

    let currentUser = null;
    let currentUsername = "User";
    let currentVerified = false;

    let pollTimer = null;
    let loadingMessages = false;
    let sendingMessage = false;

    const profileCache = new Map();

    /* =====================================================
       DOM ELEMENTS
       ===================================================== */

    const messagesEl =
        document.getElementById("messages");

    const messageInput =
        document.getElementById("messageInput");

    const sendButton =
        document.getElementById("sendButton");

    const characterCount =
        document.getElementById("characterCount");

    const chatStatus =
        document.getElementById("chatStatus");

    const connectionStatus =
        document.getElementById("connectionStatus");

    const chatForm =
        document.getElementById("chatForm");

    /* =====================================================
       STATUS
       ===================================================== */

    function showError(message) {
        console.error("[Snowballz Chat]", message);

        if (!chatStatus) return;

        chatStatus.textContent = message;
        chatStatus.classList.add("error");

        setTimeout(() => {
            chatStatus.textContent = "";
            chatStatus.classList.remove("error");
        }, 5000);
    }

    function showStatus(message) {
        if (!chatStatus) return;

        chatStatus.textContent = message;
        chatStatus.classList.remove("error");

        setTimeout(() => {
            if (chatStatus.textContent === message) {
                chatStatus.textContent = "";
            }
        }, 3000);
    }

    function setConnection(status) {
        if (!connectionStatus) return;

        connectionStatus.textContent = status;

        connectionStatus.classList.remove(
            "connected",
            "error",
            "connecting"
        );

        if (status === "Connected") {
            connectionStatus.classList.add("connected");
        } else if (status === "Connection error") {
            connectionStatus.classList.add("error");
        } else {
            connectionStatus.classList.add("connecting");
        }
    }

    /* =====================================================
       HTML ESCAPING
       ===================================================== */

    function escapeHTML(value) {
        const div = document.createElement("div");
        div.textContent = value ?? "";
        return div.innerHTML;
    }

    /* =====================================================
       USERNAMES
       ===================================================== */

    function getUsername(user) {
        if (!user) return "User";

        return (
            user.user_metadata?.username ||
            user.user_metadata?.display_name ||
            user.user_metadata?.name ||
            user.email?.split("@")[0] ||
            "User"
        );
    }

    function getMessageUsername(message) {
        if (
            currentUser &&
            message.user_id === currentUser.id
        ) {
            return currentUsername;
        }

        const cached = profileCache.get(message.user_id);

        return (
            cached?.username ||
            cached?.display_name ||
            message.username ||
            message.display_name ||
            message.name ||
            message.user_name ||
            message.author_username ||
            message.profile_username ||
            "User"
        );
    }

    /* =====================================================
       VERIFIED BADGES
       ===================================================== */

    function getMessageVerified(message) {
        if (
            currentUser &&
            message.user_id === currentUser.id
        ) {
            return currentVerified;
        }

        const cached = profileCache.get(message.user_id);

        if (cached) {
            return cached.verified === true;
        }

        return (
            message.verified === true ||
            message.is_verified === true ||
            message.author_verified === true
        );
    }

    /* =====================================================
       LOAD PROFILES
       ===================================================== */

    async function loadProfilesForMessages(messages) {
        if (!messages?.length) return;

        const userIds = [
            ...new Set(
                messages
                    .map(message => message?.user_id)
                    .filter(Boolean)
            )
        ];

        if (!userIds.length) return;

        try {
            const { data, error } = await supabase
                .from("profiles")
                .select("id, username, display_name, verified")
                .in("id", userIds);

            if (error) {
                console.error(
                    "[Snowballz Chat] Profile loading failed:",
                    error
                );
                return;
            }

            for (const profile of data || []) {
                profileCache.set(profile.id, profile);
            }
        } catch (error) {
            console.error(
                "[Snowballz Chat] Profile error:",
                error
            );
        }
    }

    /* =====================================================
       MESSAGE TIME
       ===================================================== */

    function formatMessageTime(timestamp) {
        if (!timestamp) return "";

        const date = new Date(timestamp);

        if (Number.isNaN(date.getTime())) {
            return "";
        }

        const now = new Date();

        const sameDay =
            date.getFullYear() === now.getFullYear() &&
            date.getMonth() === now.getMonth() &&
            date.getDate() === now.getDate();

        if (sameDay) {
            return date.toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit"
            });
        }

        return (
            date.toLocaleDateString([], {
                month: "short",
                day: "numeric"
            }) +
            " " +
            date.toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit"
            })
        );
    }

    /* =====================================================
       CHARACTER COUNT
       ===================================================== */

    function updateCharacterCount() {
        if (!messageInput || !characterCount) return;

        const length = messageInput.value.length;

        characterCount.textContent =
            `${length} / ${MAX_MESSAGE_LENGTH}`;

        characterCount.classList.remove(
            "warning",
            "limit"
        );

        if (length >= MAX_MESSAGE_LENGTH) {
            characterCount.classList.add("limit");
        } else if (length >= MAX_MESSAGE_LENGTH - 50) {
            characterCount.classList.add("warning");
        }
    }

    /* =====================================================
       MENTIONS
       ===================================================== */

    function extractMentions(text) {
        const matches = text.match(
            /@([a-zA-Z0-9_]{1,32})/g
        );

        if (!matches) return [];

        return [
            ...new Set(
                matches.map(mention => mention.substring(1))
            )
        ];
    }

    /* =====================================================
       CREATE MESSAGE
       ===================================================== */

    function createMessage(message) {
        const element = document.createElement("div");

        element.className = "gv-msg";

        if (
            currentUser &&
            message.user_id === currentUser.id
        ) {
            element.classList.add("own");
        }

        if (message.id) {
            element.dataset.id = message.id;
        }

        const username = getMessageUsername(message);
        const verified = getMessageVerified(message);

        const body =
            message.body ??
            message.content ??
            message.message ??
            "";

        const time = formatMessageTime(message.created_at);

        const verifiedBadge = verified
            ? `
                <span
                    class="gv-verified-badge"
                    aria-label="Verified"
                    title="Verified"
                >
                    <span class="gv-verified-check">✓</span>
                </span>
            `
            : "";

        element.innerHTML = `
            <div class="gv-msg-head">
                <button
                    class="gv-msg-name"
                    type="button"
                    data-user-id="${escapeHTML(message.user_id || "")}"
                >
                    ${escapeHTML(username)}
                    ${verifiedBadge}
                </button>

                <time
                    class="gv-msg-time"
                    datetime="${escapeHTML(message.created_at || "")}"
                >
                    ${escapeHTML(time)}
                </time>
            </div>

            <div class="gv-msg-body">${escapeHTML(body)}</div>
        `;

        return element;
    }

    /* =====================================================
       RENDER MESSAGES
       ===================================================== */

    function renderMessages(messages) {
        if (!messagesEl) return;

        const wasNearBottom =
            messagesEl.scrollHeight -
            messagesEl.scrollTop -
            messagesEl.clientHeight < 150;

        messagesEl.innerHTML = "";

        if (!messages?.length) {
            messagesEl.innerHTML = `
                <div class="gv-chat-empty">
                    No messages yet. Start the conversation!
                </div>
            `;
            return;
        }

        const sortedMessages = [...messages].sort((a, b) => {
            return (
                new Date(a.created_at).getTime() -
                new Date(b.created_at).getTime()
            );
        });

        for (const message of sortedMessages) {
            messagesEl.appendChild(createMessage(message));
        }

        if (wasNearBottom) {
            requestAnimationFrame(() => {
                messagesEl.scrollTop = messagesEl.scrollHeight;
            });
        }
    }

    /* =====================================================
       LOAD MESSAGES
       ===================================================== */

    async function loadMessages() {
        if (loadingMessages || !currentUser) return;

        loadingMessages = true;

        try {
            const { data, error } = await supabase.rpc(
                "gv_chat_recent",
                {
                    p_limit: MESSAGE_LIMIT
                }
            );

            if (error) throw error;

            const messages = Array.isArray(data) ? data : [];

            await loadProfilesForMessages(messages);

            setConnection("Connected");
            renderMessages(messages);

        } catch (error) {
            console.error(
                "[Snowballz Chat] Loading messages:",
                error
            );

            setConnection("Connection error");

            showError(
                error.message || "Could not load chat messages."
            );
        } finally {
            loadingMessages = false;
        }
    }

    /* =====================================================
       SEND MESSAGE
       ===================================================== */

    async function sendMessage() {
        if (sendingMessage) return;

        if (!currentUser) {
            showError("Sign in to Snowballz before sending a message.");
            return;
        }

        if (!messageInput) return;

        const body = messageInput.value.trim();

        if (!body) return;

        if (body.length > MAX_MESSAGE_LENGTH) {
            showError(
                `Messages are limited to ${MAX_MESSAGE_LENGTH} characters.`
            );
            return;
        }

        sendingMessage = true;

        if (sendButton) {
            sendButton.disabled = true;
            sendButton.textContent = "Sending...";
        }

        try {
            const mentions = extractMentions(body);

            const { error } = await supabase.rpc(
                "gv_chat_send",
                {
                    p_body: body,
                    p_mentions: mentions
                }
            );

            if (error) throw error;

            messageInput.value = "";
            updateCharacterCount();

            await loadMessages();

            showStatus("Message sent.");

        } catch (error) {
            console.error(
                "[Snowballz Chat] Sending message:",
                error
            );

            showError(
                error.message || "Could not send message."
            );

        } finally {
            sendingMessage = false;

            if (sendButton) {
                sendButton.disabled = !currentUser;
                sendButton.textContent = "Send";
            }

            messageInput.focus();
        }
    }

    /* =====================================================
       ACCOUNT STATE
       ===================================================== */

    async function updateUser() {
        try {
            const { data, error } =
                await supabase.auth.getUser();

            if (error) throw error;

            currentUser = data?.user || null;

            if (!currentUser) {
                currentUsername = "User";
                currentVerified = false;

                if (messageInput) {
                    messageInput.disabled = true;
                    messageInput.placeholder =
                        "Sign in to Snowballz to chat...";
                }

                if (sendButton) {
                    sendButton.disabled = true;
                }

                if (messagesEl) {
                    messagesEl.innerHTML = `
                        <div class="gv-chat-empty">
                            Sign in to Snowballz to view and send messages.
                            <br>
                            <a href="./" style="color:var(--red)">
                                Go to Snowballz login
                            </a>
                        </div>
                    `;
                }

                setConnection("Connected");
                stopPolling();
                return;
            }

            currentUsername = getUsername(currentUser);
            currentVerified = false;

            const { data: profile, error: profileError } =
                await supabase
                    .from("profiles")
                    .select("id, username, display_name, verified")
                    .eq("id", currentUser.id)
                    .maybeSingle();

            if (profileError) {
                console.error(
                    "[Snowballz Chat] Profile lookup:",
                    profileError
                );
            } else if (profile) {
                currentUsername =
                    profile.username ||
                    profile.display_name ||
                    currentUsername;

                currentVerified = profile.verified === true;

                profileCache.set(profile.id, profile);
            }

            if (messageInput) {
                messageInput.disabled = false;
                messageInput.placeholder =
                    "Message the Snowballz community...";
            }

            if (sendButton) {
                sendButton.disabled = false;
            }

            await loadMessages();
            startPolling();

        } catch (error) {
            console.error(
                "[Snowballz Chat] Account check:",
                error
            );

            showError("Could not verify your Snowballz account.");
            setConnection("Connection error");
        }
    }

    /* =====================================================
       AUTH STATE LISTENER
       ===================================================== */

    supabase.auth.onAuthStateChange((event, session) => {
        console.log("[Snowballz Chat] Auth event:", event);

        currentUser = session?.user || null;

        // Defer database calls until after the auth callback.
        setTimeout(() => {
            updateUser();
        }, 0);
    });

    /* =====================================================
       POLLING
       ===================================================== */

    function startPolling() {
        stopPolling();

        pollTimer = setInterval(() => {
            if (currentUser && !document.hidden) {
                loadMessages();
            }
        }, POLL_INTERVAL);
    }

    function stopPolling() {
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    }

    /* =====================================================
       INPUT EVENTS
       ===================================================== */

    function setupInput() {
        if (!messageInput) return;

        messageInput.addEventListener(
            "input",
            updateCharacterCount
        );

        messageInput.addEventListener(
            "keydown",
            event => {
                if (
                    event.key === "Enter" &&
                    !event.shiftKey
                ) {
                    event.preventDefault();
                    sendMessage();
                }
            }
        );
    }

    /* =====================================================
       SEND BUTTON
       ===================================================== */

    function setupSendButton() {
        if (chatForm) {
            chatForm.addEventListener("submit", event => {
                event.preventDefault();
                sendMessage();
            });
        } else if (sendButton) {
            sendButton.addEventListener("click", event => {
                event.preventDefault();
                sendMessage();
            });
        }
    }

    /* =====================================================
       USERNAME CLICK
       ===================================================== */

    function setupMessageUserButtons() {
        if (!messagesEl) return;

        messagesEl.addEventListener("click", event => {
            const button = event.target.closest(".gv-msg-name");

            if (!button) return;

            const userId = button.dataset.userId;

            if (userId) {
                console.log(
                    "[Snowballz Chat] Username clicked:",
                    userId
                );
            }
        });
    }

    /* =====================================================
       INITIALIZATION
       ===================================================== */

    async function initSnowballzChat() {
        console.log("[Snowballz Chat] Initializing...");

        if (!messagesEl || !messageInput || !sendButton) {
            console.error(
                "[Snowballz Chat] Required chat HTML elements are missing."
            );
            return;
        }

        setupInput();
        setupSendButton();
        setupMessageUserButtons();

        updateCharacterCount();

        await updateUser();

        console.log("[Snowballz Chat] Ready.");
    }

    /* =====================================================
       PUBLIC API
       ===================================================== */

    window.spatiumChat = {
        loadMessages,
        sendMessage,
        updateUser,
        showError
    };

    window.snowballzChat = window.spatiumChat;

    /* =====================================================
       START
       ===================================================== */

    if (document.readyState === "loading") {
        document.addEventListener(
            "DOMContentLoaded",
            initSnowballzChat,
            { once: true }
        );
    } else {
        initSnowballzChat();
    }

})();
