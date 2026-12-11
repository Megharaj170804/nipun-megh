// Nipun - Popup Logic

const themeToggleBtn = document.getElementById("theme-toggle");
const clearChatBtn = document.getElementById("clear-chat-btn");

initTheme(themeToggleBtn);
themeToggleBtn?.addEventListener("click", () => toggleTheme(themeToggleBtn));

// --- Writer Mode ---
const chatMessages = document.getElementById("chat-messages");
const userInput = document.getElementById("user-input");
const sendBtn = document.getElementById("send-btn");
const welcomeSnapshot = chatMessages.innerHTML;

function appendMessage(text, type, options = {}) {
  const welcomeCard = chatMessages.querySelector(".welcome-card");
  if (welcomeCard) welcomeCard.remove();

  const wrapper = document.createElement("div");
  wrapper.className = `message ${type}`;

  const bubble = document.createElement("div");
  bubble.className = "message-bubble";

  if (options.isLoading) {
    bubble.innerHTML = `<div class="typing-indicator" aria-label="AI is thinking"><span></span><span></span><span></span></div>`;
  } else {
    const p = document.createElement("p");
    p.innerHTML = escapeHtml(text).replace(/\n/g, "<br>");
    bubble.appendChild(p);
  }

  wrapper.appendChild(bubble);

  if (type === "incoming" && !options.isLoading && !options.isError) {
    const actions = document.createElement("div");
    actions.className = "message-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "copy-msg-btn";
    copyBtn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
      <span class="copy-label">Copy</span>
    `;
    copyBtn.addEventListener("click", () => copyTextWithFeedback(text, copyBtn));
    actions.appendChild(copyBtn);
    wrapper.appendChild(actions);
  }

  chatMessages.appendChild(wrapper);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return wrapper;
}

async function handleSend() {
  const text = userInput.value.trim();
  if (!text) return;

  userInput.value = "";
  autoResizeTextarea(userInput);
  userInput.disabled = true;
  sendBtn.disabled = true;

  appendMessage(text, "outgoing");
  const loading = appendMessage("", "incoming", { isLoading: true });

  try {
    const response = await fetchGeminiResponse(text);
    loading.remove();
    appendMessage(response, "incoming");
  } catch (error) {
    loading.remove();
    appendMessage(`Error: ${error.message}`, "incoming error", { isError: true });
  } finally {
    userInput.disabled = false;
    sendBtn.disabled = false;
    userInput.focus();
  }
}

clearChatBtn?.addEventListener("click", () => {
  chatMessages.innerHTML = welcomeSnapshot;
  userInput.focus();
});

sendBtn.addEventListener("click", handleSend);
userInput.addEventListener("input", () => autoResizeTextarea(userInput));
userInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    handleSend();
  }
});

// --- Reviewer Mode ---
const prUrlInput = document.getElementById("pr-url-input");
const reviewBtn = document.getElementById("review-btn");
const reviewOutput = document.getElementById("review-output");

function setReviewStatus(msg) {
  reviewOutput.innerHTML = `
    <div class="review-loading">
      <div class="spinner"></div>
      <span>${escapeHtml(msg)}</span>
    </div>
  `;
}

async function handleReview() {
  const url = prUrlInput.value.trim();
  if (!url) return;

  const pr = parsePRUrl(url);
  if (!pr) {
    reviewOutput.innerHTML = `<p class="review-error">Invalid GitHub PR URL. Expected: https://github.com/owner/repo/pull/123</p>`;
    return;
  }

  reviewBtn.disabled = true;

  try {
    setReviewStatus("Fetching PR metadata...");
    const meta = await fetchPRMeta(pr.owner, pr.repo, pr.number);

    setReviewStatus("Fetching changed files...");
    const files = await fetchPRFiles(pr.owner, pr.repo, pr.number);

    const reviewableFiles = files.filter((f) => f.patch);
    if (reviewableFiles.length === 0) {
      reviewOutput.innerHTML = `<p class="review-error">No reviewable diffs found (PR may only contain binary or renamed files).</p>`;
      return;
    }

    const chunks = chunkFiles(reviewableFiles);
    const totalChunks = chunks.length;
    let fullReview = "";

    for (let i = 0; i < chunks.length; i++) {
      setReviewStatus(
        totalChunks > 1
          ? `Reviewing batch ${i + 1} of ${totalChunks} (${chunks[i].length} files)...`
          : `Running code review on ${reviewableFiles.length} file(s)...`,
      );

      const diff = buildDiffText(chunks[i]);
      const chunkTitle =
        totalChunks > 1
          ? `${meta.title} [Part ${i + 1}/${totalChunks}]`
          : meta.title;

      const result = await fetchGeminiReview(diff, chunkTitle);
      fullReview +=
        (totalChunks > 1 ? `\n\n## Batch ${i + 1}/${totalChunks}\n` : "") +
        result;
    }

    reviewOutput.innerHTML = `
      <div class="review-meta">
        <strong>${escapeHtml(meta.title)}</strong>
        <span>${reviewableFiles.length} file(s) reviewed${totalChunks > 1 ? ` in ${totalChunks} batches` : ""}</span>
      </div>
      <div class="review-result">${renderMarkdown(fullReview, { allowIgnore: false })}</div>
    `;
  } catch (err) {
    reviewOutput.innerHTML = `<p class="review-error">${escapeHtml(err.message)}</p>`;
  } finally {
    reviewBtn.disabled = false;
  }
}

reviewBtn.addEventListener("click", handleReview);
prUrlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    handleReview();
  }
});

// --- Mode Switcher ---
const tabs = document.querySelectorAll(".tab-btn");
const panels = document.querySelectorAll(".mode-panel");
const headerTitle = document.getElementById("header-title");

const titles = { writer: "Nipun", reviewer: "MR Reviewer" };

function switchMode(mode, openPanel = false) {
  tabs.forEach((t) => t.classList.remove("active"));
  panels.forEach((p) => p.classList.remove("active"));

  document.querySelector(`[data-mode="${mode}"]`).classList.add("active");
  document.getElementById(`mode-${mode}`).classList.add("active");
  headerTitle.textContent = titles[mode];
  if (clearChatBtn) {
    clearChatBtn.style.display = mode === "writer" ? "flex" : "none";
  }

  localStorage.setItem("activeMode", mode);
  chrome.storage.local.set({ activeMode: mode });

  if (mode === "reviewer" && openPanel) {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      chrome.sidePanel.open({ tabId: tab.id });
      window.close();
    });
    return;
  }

  if (mode === "writer") userInput.focus();
  else prUrlInput.focus();
}

tabs.forEach((tab) => {
  tab.addEventListener("click", () => switchMode(tab.dataset.mode, true));
});

const savedMode = localStorage.getItem("activeMode") || "writer";
switchMode(savedMode, false);
