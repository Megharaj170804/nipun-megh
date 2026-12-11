// Nipun - Side Panel Logic

// Injected at build time from .env
const MIN_SEVERITY_TO_BLOCK = "medium"; // controls PR comment filter only — sidepanel always shows all
const POST_REVIEW_COMMENT = true;
const AI_DISPLAY_NAME = "Nipun";

// Severity order for filtering — lower index = higher severity
const SEVERITY_ORDER = ["critical", "major", "medium", "minor", "suggestion"];
const CONFIG_STATUS_TIMEOUT_MS = 3000;
const POSTHOG_EVENT_LIMIT = 100;
const MAX_INSIGHT_FINDINGS_PER_REVIEW = 20;
const FALLBACK_REVIEW_PREVIEW_CHARS = 500;

const themeToggleBtn = document.getElementById("sp-theme-toggle");
initTheme(themeToggleBtn);
themeToggleBtn?.addEventListener("click", () => toggleTheme(themeToggleBtn));

const prUrlInput = document.getElementById("sp-pr-url");
const reviewBtn = document.getElementById("sp-review-btn");
const reviewOutput = document.getElementById("sp-review-output");
const detectPrBtn = document.getElementById("sp-detect-pr-btn");

// --- Writer Tab Logic ---
const chatMessages = document.getElementById("sp-chat-messages");
const userInput = document.getElementById("sp-user-input");
const sendBtn = document.getElementById("sp-send-btn");
const clearChatBtn = document.getElementById("sp-clear-chat-btn");
const writerPlaceholderSnapshot = chatMessages.innerHTML;

function appendMessage(text, type, options = {}) {
  const placeholder = chatMessages.querySelector(".sp-placeholder-card");
  if (placeholder) placeholder.remove();

  const wrapper = document.createElement("div");
  wrapper.className = `sp-message ${type}`;

  const bubble = document.createElement("div");
  bubble.className = "sp-message-bubble";

  if (options.isLoading) {
    bubble.innerHTML = `<div class="sp-typing-indicator" aria-label="AI is thinking"><span></span><span></span><span></span></div>`;
  } else {
    const p = document.createElement("p");
    p.innerHTML = escapeHtml(text).replace(/\n/g, "<br>");
    bubble.appendChild(p);
  }

  wrapper.appendChild(bubble);

  if (type === "incoming" && !options.isLoading && !options.isError) {
    const actions = document.createElement("div");
    actions.className = "sp-message-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "sp-copy-msg-btn";
    copyBtn.innerHTML = `<span class="copy-label">Copy</span>`;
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
  chatMessages.innerHTML = writerPlaceholderSnapshot;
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

/**
 * Extracts a summary of top findings from the markdown review.
 * Matches Summary and Findings sections flexibly.
 */
function extractReviewSummary(review) {
  const lines = review.split("\n");
  const topIssues = [];
  let summaryText = "";
  let verdictLine = "";
  let verdictSummary = "";
  let inSummary = false;
  let inVerdict = false;
  let inPreviousFindings = false;
  const previousFindingsLines = [];
  let currentIssue = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (line.match(/^(#+\s*)?Previous Findings Status/i)) {
      inPreviousFindings = true;
      inSummary = false;
      inVerdict = false;
      continue;
    }
    if (inPreviousFindings) {
      if (
        line.match(/^#+/) &&
        !line.match(/^(#+\s*)?Previous Findings Status/i)
      ) {
        inPreviousFindings = false;
      } else if (line) {
        previousFindingsLines.push(line);
        continue;
      } else {
        continue;
      }
    }

    if (line.match(/^(#+\s*)?Merge verdict/i)) {
      inVerdict = true;
      inSummary = false;
      continue;
    }
    if (inVerdict) {
      if (line.match(/^#+/)) {
        inVerdict = false;
      } else if (line) {
        if (!verdictLine) {
          verdictLine = line;
        } else {
          verdictSummary += line + " ";
        }
      }
      if (line.match(/^#+/)) inVerdict = false;
      else continue;
    }

    if (line.match(/^(#+\s*)?Summary/i)) {
      inSummary = true;
      continue;
    }
    if (
      inSummary &&
      line.match(
        /^(#+\s*)?(Findings|React|Chart|API|Filter|Naming|Modularity|Performance|Responsiveness|Localisation|Security|TypeScript|Code quality)/i,
      )
    ) {
      inSummary = false;
    }
    if (inSummary && line && !line.match(/^#+/)) {
      summaryText += line + " ";
    }

    const minIndex = SEVERITY_ORDER.indexOf(
      MIN_SEVERITY_TO_BLOCK.toLowerCase(),
    );
    const findingMatch = line.match(
      /^(#+\s*|[-*]\s*)?\[(CRITICAL|HIGH|MAJOR|MEDIUM|MINOR|SUGGESTION)\]/i,
    );
    if (findingMatch) {
      const foundSeverity = findingMatch[2]
        .toLowerCase()
        .replace("high", "critical");
      const foundIndex = SEVERITY_ORDER.indexOf(foundSeverity);
      if (foundIndex !== -1 && foundIndex <= minIndex) {
        currentIssue = {
          title: line.replace(/^(#+\s*|[-*]\s*)/, "").trim(),
          details: [],
        };
        topIssues.push(currentIssue);
      } else {
        currentIssue = null;
      }
      continue;
    }

    if (currentIssue && line.match(/^#+/)) {
      currentIssue = null;
    } else if (currentIssue && line) {
      if (line.startsWith("**Location**:") || line.startsWith("**Issue**:")) {
        currentIssue.details.push(line);
      }
    }
  }

  let finalComment = `# 🤖 AI Review by ${AI_DISPLAY_NAME}\n\n`;

  if (verdictLine) {
    const emoji = verdictLine.includes("NOT READY")
      ? "🚫"
      : verdictLine.includes("CHANGES REQUESTED")
        ? "⚠️"
        : "✅";
    finalComment += `### ${emoji} Merge Verdict\n**${verdictLine}**\n`;
    if (verdictSummary.trim()) finalComment += `${verdictSummary.trim()}\n`;
    finalComment += `\n`;
  }

  if (previousFindingsLines.length > 0) {
    finalComment += `### 🔁 Previous Findings Status\n\n`;
    previousFindingsLines.forEach((l) => {
      finalComment += `${l}\n`;
    });
    finalComment += `\n`;
  }

  if (summaryText) finalComment += `### 📝 Overview\n${summaryText.trim()}\n\n`;

  if (topIssues.length > 0) {
    finalComment += `### 🚩 Top Findings\n\n`;
    topIssues.forEach((issue) => {
      finalComment += `#### ${issue.title}\n`;
      issue.details.forEach((detail) => {
        finalComment += `- ${detail}\n`;
      });
      finalComment += `\n`;
    });
  } else {
    finalComment += `✅ No critical or high-priority issues identified.\n\n`;
  }

  finalComment += `---\n*This review was generated by **${AI_DISPLAY_NAME}**, an AI assistant powered by Google Gemini. Please verify all findings before merging.*`;

  return finalComment;
}

function setStatus(msg) {
  reviewOutput.innerHTML = `
    <div class="sp-loading">
      <div class="sp-spinner"></div>
      <span>${escapeHtml(msg)}</span>
    </div>
  `;
}

function renderCommentDraftCard(prContext, markdown) {
  if (!POST_REVIEW_COMMENT || !prContext) return null;

  const summary = extractReviewSummary(markdown);
  const card = document.createElement("div");
  card.className = "sp-comment-draft-card";
  card.innerHTML = `
    <div class="sp-comment-draft-header">
      <div class="sp-comment-draft-title">
        <strong>PR Comment Preview</strong>
        <span>Review or edit before sending to PR #${escapeHtml(prContext.number)}</span>
      </div>
      <button type="button" class="sp-subtle-btn sp-toggle-draft-btn">Hide</button>
    </div>
    <textarea class="sp-comment-draft-textarea" aria-label="PR comment draft"></textarea>
    <div class="sp-comment-draft-actions">
      <button type="button" class="sp-primary-btn sp-send-pr-comment-btn">Send Comment to PR</button>
    </div>
    <div class="sp-comment-draft-status"></div>
  `;

  const textarea = card.querySelector(".sp-comment-draft-textarea");
  const toggleBtn = card.querySelector(".sp-toggle-draft-btn");
  const sendCommentBtn = card.querySelector(".sp-send-pr-comment-btn");
  const statusContainer = card.querySelector(".sp-comment-draft-status");

  textarea.value = summary;

  toggleBtn.addEventListener("click", () => {
    const isHidden = textarea.classList.toggle("hidden");
    toggleBtn.textContent = isHidden ? "Show Draft" : "Hide";
  });

  sendCommentBtn.addEventListener("click", async () => {
    const commentBody = textarea.value.trim();
    if (!commentBody) {
      statusContainer.innerHTML = `<p class="sp-error">Comment cannot be empty.</p>`;
      return;
    }

    sendCommentBtn.disabled = true;
    textarea.disabled = true;
    sendCommentBtn.textContent = "Sending...";
    statusContainer.innerHTML = `
      <div class="sp-loading inline">
        <div class="sp-spinner sm"></div>
        <span>Posting comment to PR #${escapeHtml(prContext.number)}...</span>
      </div>
    `;

    try {
      const posted = await postPRComment(
        prContext.owner,
        prContext.repo,
        prContext.number,
        commentBody,
      );
      statusContainer.innerHTML = `<p class="sp-success">Comment posted to PR #${escapeHtml(prContext.number)}.</p>`;
      sendCommentBtn.textContent = "Posted";
      if (posted?.html_url) {
        const link = document.createElement("a");
        link.href = posted.html_url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = " View on GitHub";
        link.style.color = "inherit";
        link.style.fontWeight = "600";
        statusContainer.querySelector(".sp-success")?.appendChild(link);
      }
    } catch (postErr) {
      statusContainer.innerHTML = `<p class="sp-error">Failed to post comment: ${escapeHtml(postErr.message)}</p>`;
      sendCommentBtn.disabled = false;
      textarea.disabled = false;
      sendCommentBtn.textContent = "Send Comment to PR";
    }
  });

  return card;
}

function renderReviewResult(
  title,
  fileCount,
  badgeText,
  markdown,
  ignoredFindings,
  prContext = null,
) {
  reviewOutput.innerHTML = `
    <div class="sp-review-meta">
      <div class="sp-review-meta-info">
        <strong>${escapeHtml(title)}</strong>
        <div class="sp-meta-pills">
          <span class="sp-meta-pill">${fileCount} file(s)</span>
          <span class="sp-meta-pill cached">${escapeHtml(badgeText)}</span>
        </div>
      </div>
      <button id="sp-copy-review-btn" class="sp-copy-review-btn" type="button">Copy MD</button>
    </div>
  `;

  const draftCard = renderCommentDraftCard(prContext, markdown);
  if (draftCard) {
    reviewOutput.appendChild(draftCard);
  }

  const resultEl = document.createElement("div");
  resultEl.className = "sp-review-result";
  resultEl.innerHTML = renderMarkdown(markdown, {
    ignoredFindings: ignoredFindings || [],
    allowIgnore: true,
  });
  reviewOutput.appendChild(resultEl);

  document
    .getElementById("sp-copy-review-btn")
    ?.addEventListener("click", (e) => copyTextWithFeedback(markdown, e.currentTarget));
}

async function detectCurrentTabPR() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && parsePRUrl(tab.url)) {
      prUrlInput.value = tab.url.split("?")[0].split("#")[0];
      prUrlInput.focus();
      return true;
    }
  } catch (err) {
    console.warn("Could not detect active tab PR:", err);
  }
  return false;
}

detectPrBtn?.addEventListener("click", async () => {
  const found = await detectCurrentTabPR();
  if (!found) {
    detectPrBtn.textContent = "No GitHub PR found in active tab";
    setTimeout(() => {
      detectPrBtn.textContent = "Detect PR from Current Tab";
    }, CONFIG_STATUS_TIMEOUT_MS);
  }
});

async function handleReview() {
  const url = prUrlInput.value.trim();
  if (!url) return;

  const pr = parsePRUrl(url);
  if (!pr) {
    reviewOutput.innerHTML = `<p class="sp-error">Invalid GitHub PR URL. Expected: https://github.com/owner/repo/pull/123</p>`;
    return;
  }

  reviewBtn.disabled = true;

  try {
    setStatus("Fetching PR metadata...");
    const meta = await fetchPRMeta(pr.owner, pr.repo, pr.number);

    setStatus("Fetching changed files...");
    const files = await fetchPRFiles(pr.owner, pr.repo, pr.number);

    let reviewableFiles = files.filter((f) => f.patch);
    if (reviewableFiles.length === 0) {
      reviewOutput.innerHTML = `<p class="sp-error">No reviewable diffs found (PR may only contain binary or renamed files).</p>`;
      return;
    }

    let fullReview = "";

    const prKey = `${pr.owner}_${pr.repo}_${pr.number}`;
    const reviewKey = meta.headSha
      ? `${pr.owner}_${pr.repo}_${pr.number}_${meta.headSha}`
      : prKey;

    setStatus("Checking previous review...");
    const cachedReview = await getCachedReview(reviewKey);
    const { ignoredFindings = [] } = await chrome.storage.local.get("ignoredFindings");

    if (cachedReview) {
      renderReviewResult(
        meta.title,
        reviewableFiles.length,
        "Cached for commit",
        cachedReview,
        ignoredFindings,
        pr,
      );
      return;
    }

    const previousEntry = await fetchPreviousReview(prKey);
    const previousReview = previousEntry?.review || "";
    const previousSha = previousEntry?.sha || null;

    let isIncremental = false;
    if (previousSha && meta.headSha && previousSha !== meta.headSha) {
      setStatus("Fetching incremental diff since last review...");
      try {
        const incrementalFiles = await fetchCommitRangeDiff(
          pr.owner,
          pr.repo,
          previousSha,
          meta.headSha,
        );
        if (incrementalFiles.length > 0) {
          reviewableFiles = incrementalFiles;
          isIncremental = true;
        }
      } catch (err) {
        console.warn("[Review] Incremental diff failed, using full PR diff:", err.message);
      }
    }

    const chunks = chunkFiles(reviewableFiles);
    const totalChunks = chunks.length;

    for (let i = 0; i < totalChunks; i++) {
      setStatus(
        totalChunks > 1
          ? `Reviewing batch ${i + 1} of ${totalChunks} (${chunks[i].length} files)...`
          : `Running code review on ${reviewableFiles.length} file(s)...`,
      );

      const diff = buildDiffText(chunks[i]);
      const chunkFilesList = chunks[i].map((f) => f.filename);
      const chunkTitle =
        totalChunks > 1
          ? `${meta.title} [Part ${i + 1}/${totalChunks}]`
          : meta.title;

      const result = await fetchGeminiReview(
        diff,
        chunkTitle,
        previousReview,
        isIncremental,
        chunkFilesList,
      );
      fullReview +=
        (totalChunks > 1 ? `\n\n## Batch ${i + 1}/${totalChunks}\n` : "") +
        result;
    }

    await captureReviewEvent(
      reviewKey,
      url,
      fullReview,
      meta.author,
      prKey,
      meta.headSha,
    );

    const badgeLabel = isIncremental
      ? "Incremental diff"
      : totalChunks > 1
        ? `${totalChunks} batches`
        : "Full PR review";

    renderReviewResult(
      meta.title,
      reviewableFiles.length,
      badgeLabel,
      fullReview,
      ignoredFindings,
      pr,
    );
  } catch (err) {
    reviewOutput.innerHTML = `<p class="sp-error">${escapeHtml(err.message)}</p>`;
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

// Auto-fill PR URL if sidepanel opens on a GitHub PR page
detectCurrentTabPR();
prUrlInput.focus();

// Handle "Ignore" clicks
reviewOutput.addEventListener("click", async (e) => {
  if (e.target.classList.contains("sp-ignore-btn")) {
    const hash = e.target.dataset.hash;
    const { ignoredFindings = [] } = await chrome.storage.local.get("ignoredFindings");

    if (!ignoredFindings.includes(hash)) {
      ignoredFindings.push(hash);
      await chrome.storage.local.set({ ignoredFindings });
    }

    const container = e.target.closest(".sp-finding-header");
    if (container) {
      container.classList.add("ignored");
      e.target.textContent = "Ignored";
    }
  }
});

// --- Review Config ---
const configInput = document.getElementById("sp-config-input");
const configSaveBtn = document.getElementById("sp-config-save");
const configResetBtn = document.getElementById("sp-config-reset");
const configStatus = document.getElementById("sp-config-status");

chrome.storage.local.get("reviewConfig", ({ reviewConfig }) => {
  if (reviewConfig) {
    configInput.value = JSON.stringify(reviewConfig, null, 2);
  }
});

function showConfigStatus(message, color) {
  configStatus.textContent = message;
  configStatus.style.color = color;
  setTimeout(() => {
    configStatus.textContent = "";
  }, CONFIG_STATUS_TIMEOUT_MS);
}

configSaveBtn.addEventListener("click", () => {
  try {
    const parsed = JSON.parse(configInput.value);
    const required = ["projectContext", "checklist", "outputFormat"];
    const missing = required.filter((k) => !(k in parsed));
    if (missing.length) {
      throw new Error(`Missing fields: ${missing.join(", ")}`);
    }

    chrome.storage.local.set({ reviewConfig: parsed }, () => {
      showConfigStatus("Config saved.", "var(--success)");
    });
  } catch (e) {
    configStatus.textContent = `Invalid JSON: ${e.message}`;
    configStatus.style.color = "var(--danger)";
  }
});

configResetBtn.addEventListener("click", () => {
  chrome.storage.local.remove("reviewConfig", () => {
    configInput.value = "";
    showConfigStatus("Reset to default config.", "var(--text-dim)");
  });
});

const clearIgnoredBtn = document.getElementById("sp-clear-ignored");
clearIgnoredBtn.addEventListener("click", () => {
  chrome.storage.local.remove("ignoredFindings", () => {
    showConfigStatus("Ignored findings cleared.", "var(--success)");
  });
});

// --- Tab switching ---
const spHeaderTitle = document.getElementById("sp-header-title");
const tabTitles = {
  writer: "Nipun",
  review: "MR Reviewer",
  insights: "Team Insights",
  config: "Settings",
};

spHeaderTitle.textContent = tabTitles.review;

document.querySelectorAll(".sp-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    const mode = tab.dataset.tab;
    document
      .querySelectorAll(".sp-tab")
      .forEach((t) => t.classList.remove("active"));
    document
      .querySelectorAll(".sp-tab-content")
      .forEach((c) => c.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById(`tab-${mode}`).classList.add("active");

    if (tabTitles[mode]) {
      spHeaderTitle.textContent = tabTitles[mode];
    }
  });
});

// --- Insights ---
const insightsBtn = document.getElementById("sp-insights-btn");
const insightsAuthorInput = document.getElementById("sp-insights-author");
const insightsOutput = document.getElementById("sp-insights-output");

insightsBtn.addEventListener("click", handleInsights);
insightsAuthorInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleInsights();
});

async function handleInsights() {
  const author = insightsAuthorInput.value.trim();
  insightsBtn.disabled = true;
  insightsOutput.innerHTML = `
    <div class="sp-loading">
      <div class="sp-spinner"></div>
      <span>Fetching review history from PostHog...</span>
    </div>
  `;

  try {
    const events = await fetchAllReviewEvents(author);

    if (!events.length) {
      insightsOutput.innerHTML = `<p class="sp-error">No review data found${author ? ` for @${escapeHtml(author)}` : ""}.</p>`;
      return;
    }

    insightsOutput.innerHTML = `
      <div class="sp-loading">
        <div class="sp-spinner"></div>
        <span>Analysing ${events.length} review(s) with AI...</span>
      </div>
    `;
    const insight = await fetchGeminiInsights(events, author);
    insightsOutput.innerHTML = `<div class="sp-review-result">${renderMarkdown(insight, { allowIgnore: false })}</div>`;
  } catch (err) {
    insightsOutput.innerHTML = `<p class="sp-error">${escapeHtml(err.message)}</p>`;
  } finally {
    insightsBtn.disabled = false;
  }
}

/**
 * Fetches all pr_reviewed events from PostHog, optionally filtered by PR author.
 */
async function fetchAllReviewEvents(author) {
  const whereAuthor = author
    ? `AND properties.pr_author_username = '${author.replace(/'/g, "\\'")}'`
    : "";

  const sql = `
    SELECT
      properties.pr_author_username,
      properties.reviewer_username,
      properties.review_text,
      properties.pr_url,
      timestamp
    FROM events
    WHERE event = 'pr_reviewed'
      ${whereAuthor}
    ORDER BY timestamp DESC
    LIMIT ${POSTHOG_EVENT_LIMIT}
  `;

  const res = await fetch(
    `${POSTHOG_HOST}/api/projects/${POSTHOG_PROJECT_ID}/query/`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${POSTHOG_PERSONAL_API_KEY}`,
      },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query: sql } }),
    },
  );

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.detail || `PostHog query failed: ${res.status}`);
  }

  const data = await res.json();
  return (data.results || []).map(
    ([prAuthor, reviewer, reviewText, prUrl, timestamp]) => ({
      prAuthor,
      reviewer,
      reviewText: reviewText || "",
      prUrl,
      timestamp,
    }),
  );
}

/**
 * Sends all review history to Gemini and gets AI-powered behavioural insights.
 */
async function fetchGeminiInsights(events, filterAuthor) {
  const reviewSummaries = events
    .map((e, i) => {
      const findings = e.reviewText
        .split("\n")
        .filter((l) =>
          l.match(
            /\[(CRITICAL|MAJOR|MEDIUM|MINOR|SUGGESTION)\]|❌ STILL OPEN|✅ FIXED/i,
          ),
        )
        .slice(0, MAX_INSIGHT_FINDINGS_PER_REVIEW)
        .join("\n");

      return `--- Review ${i + 1} | PR: ${e.prUrl || "unknown"} | Author: ${e.prAuthor || "unknown"} | Reviewer: ${e.reviewer || "unknown"} | Date: ${e.timestamp?.slice(0, 10) || "unknown"} ---\n${findings || e.reviewText.slice(0, FALLBACK_REVIEW_PREVIEW_CHARS)}`;
    })
    .join("\n\n");

  const focusLine = filterAuthor
    ? `Focus specifically on the behaviour and patterns of developer @${filterAuthor}.`
    : "Analyse patterns across all developers.";

  const prompt = `You are a senior engineering lead analysing code review history for a team.

Below are ${events.length} PR review(s) from an AI code reviewer. ${focusLine}

${reviewSummaries}

---

Based on this review history, provide a structured analysis with these sections:

## 📊 Overview
A 2-3 sentence summary of the overall code quality trend and team health.

## 🔁 Repeated Mistakes
List the top recurring issues across reviews. For each, explain WHY it keeps happening (knowledge gap, rushed work, missing tooling, etc.) and how serious it is.

## 👤 Developer Behaviour Patterns
For each developer mentioned, describe their specific patterns — what they consistently get wrong, what they've improved, and their overall trajectory.

## 🎯 Actionable Next Steps
Concrete, specific recommendations to prevent these issues from recurring. Think: lint rules, pair programming, documentation, training, process changes. Be specific — not "improve code quality" but "add ESLint rule no-explicit-any to tsconfig strict mode".

## ✅ What's Working
Highlight positive trends — issues that got fixed, improvements over time, good practices being followed.

Keep the tone constructive and coaching-oriented, not punitive.`;

  return callGeminiModel(prompt, INSIGHTS_GENERATION_CONFIG);
}
