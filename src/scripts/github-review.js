// DevAssist AI - GitHub PR Review Content Script

(function () {
  // Avoid double-injection
  if (document.getElementById("ai-review-btn")) return;

  /**
   * Extracts the diff text from the GitHub PR Files Changed tab.
   * Targets the rendered diff lines in the DOM.
   */
  function extractDiff() {
    const diffContainers = document.querySelectorAll(
      ".diff-table, table.diff-table",
    );

    if (diffContainers.length === 0) return null;

    let diffText = "";
    let fileCount = 0;

    document.querySelectorAll(".file").forEach((fileBlock) => {
      const fileHeader = fileBlock.querySelector(
        ".file-header [data-path], .file-info .link-gray-dark",
      );
      const filename = fileHeader?.textContent?.trim() || "unknown file";

      diffText += `\n--- ${filename} ---\n`;
      fileCount++;

      fileBlock.querySelectorAll(".diff-table tr").forEach((row) => {
        const addition = row.querySelector(".blob-code-addition");
        const deletion = row.querySelector(".blob-code-deletion");
        const context = row.querySelector(".blob-code-context");

        if (addition) diffText += `+ ${addition.textContent.trim()}\n`;
        else if (deletion) diffText += `- ${deletion.textContent.trim()}\n`;
        else if (context) diffText += `  ${context.textContent.trim()}\n`;
      });
    });

    return fileCount > 0 ? diffText : null;
  }

  /**
   * Gets the HEAD commit SHA from the PR page DOM.
   * GitHub renders it in the latest commit link.
   */
  function getHeadSha() {
    // GitHub renders the latest commit SHA in a link like /commit/abc1234
    const commitLink = document.querySelector(
      '.TimelineItem--condensed a[href*="/commit/"], .js-commits-list-item a[href*="/commit/"]',
    );
    if (commitLink) {
      const match = commitLink.href.match(/\/commit\/([0-9a-f]{7,40})/i);
      if (match) return match[1];
    }
    // Fallback: look for sha in any commit permalink on the page
    const allLinks = document.querySelectorAll('a[href*="/commit/"]');
    for (const link of allLinks) {
      const match = link.href.match(/\/commit\/([0-9a-f]{40})/i);
      if (match) return match[1];
    }
    return null;
  }

  /**
   * Gets the PR title from the page.
   */
  function getPRTitle() {
    return (
      document
        .querySelector(
          ".js-issue-title, h1.gh-header-title span.markdown-title",
        )
        ?.textContent?.trim() || ""
    );
  }

  /**
   * Extracts a summary of top findings from the markdown review.
   * Looks for [CRITICAL], [HIGH], [MEDIUM] items.
   */
  function extractReviewSummary(review) {
    const lines = review.split("\n");
    const topIssues = [];
    let summaryText = "";
    let inSummary = false;
    let currentIssue = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();

      // Summary Extraction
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

      // Top Findings Extraction
      const findingMatch = line.match(
        /^(#+\s*|[-*]\s*)?\[(CRITICAL|HIGH|MAJOR|MEDIUM)\]/i,
      );
      if (findingMatch) {
        currentIssue = {
          title: line.replace(/^(#+\s*|[-*]\s*)/, "").trim(),
          details: [],
        };
        topIssues.push(currentIssue);
        continue;
      }

      // Capture details for the current top issue (up to next header)
      if (currentIssue && line.match(/^#+/)) {
        currentIssue = null;
      } else if (currentIssue && line) {
        if (line.startsWith("**Location**:") || line.startsWith("**Issue**:")) {
          currentIssue.details.push(line);
        }
      }
    }

    let finalComment = `🤖 **AI Code Review Summary**\n\n`;
    if (summaryText)
      finalComment += `### 📝 Overview\n${summaryText.trim()}\n\n`;

    if (topIssues.length > 0) {
      finalComment += `### Top Findings\n\n`;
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

    return finalComment;
  }

  /**
   * Creates and injects the review panel into the page.
   */
  function createPanel() {
    const panel = document.createElement("div");
    panel.id = "ai-review-panel";
    panel.innerHTML = `
      <div id="ai-review-header">
        <span class="ai-review-header-title">
          <span>Nipun Code Review</span>
          <span class="ai-review-header-badge">Gemini AI</span>
        </span>
        <button id="ai-review-close" title="Close" aria-label="Close">✕</button>
      </div>
      <div id="ai-review-body">
        <div id="ai-review-content">Click "Review PR with AI" to start.</div>
      </div>
    `;
    document.body.appendChild(panel);

    document.getElementById("ai-review-close").addEventListener("click", () => {
      panel.classList.remove("open");
    });

    return panel;
  }

  function renderPanelReview(content, review, prParts, isCached = false) {
    content.innerHTML = "";

    if (isCached) {
      const cachedBanner = document.createElement("p");
      cachedBanner.className = "ai-review-success";
      cachedBanner.style.marginTop = "0";
      cachedBanner.style.marginBottom = "12px";
      cachedBanner.textContent = "Showing cached review for this commit.";
      content.appendChild(cachedBanner);
    }

    if (prParts) {
      const draftCard = document.createElement("div");
      draftCard.className = "ai-comment-draft-card";
      draftCard.innerHTML = `
        <div class="ai-comment-draft-header">
          <div class="ai-comment-draft-title">
            <strong>PR Comment Preview</strong>
            <span>Review or edit before sending to PR #${escapeHtml(prParts.number)}</span>
          </div>
          <button type="button" class="ai-comment-draft-toggle">Hide</button>
        </div>
        <textarea class="ai-comment-draft-textarea" aria-label="PR comment draft"></textarea>
        <div class="ai-comment-draft-actions">
          <button type="button" class="ai-send-comment-btn">Send Comment to PR</button>
        </div>
        <div class="ai-comment-draft-status"></div>
      `;

      const textarea = draftCard.querySelector(".ai-comment-draft-textarea");
      const toggleBtn = draftCard.querySelector(".ai-comment-draft-toggle");
      const sendBtn = draftCard.querySelector(".ai-send-comment-btn");
      const statusBox = draftCard.querySelector(".ai-comment-draft-status");

      textarea.value = extractReviewSummary(review);

      toggleBtn.addEventListener("click", () => {
        const isHidden = textarea.classList.toggle("hidden");
        toggleBtn.textContent = isHidden ? "Show Draft" : "Hide";
      });

      sendBtn.addEventListener("click", async () => {
        const commentBody = textarea.value.trim();
        if (!commentBody) {
          statusBox.innerHTML = `<p class="ai-review-error">Comment cannot be empty.</p>`;
          return;
        }

        sendBtn.disabled = true;
        textarea.disabled = true;
        sendBtn.textContent = "Sending...";
        statusBox.innerHTML = `<p class="ai-review-status">Posting summary to PR comments...</p>`;

        try {
          const response = await new Promise((resolve) => {
            chrome.runtime.sendMessage(
              {
                action: "POST_GITHUB_COMMENT",
                owner: prParts.owner,
                repo: prParts.repo,
                prNumber: prParts.number,
                body: commentBody,
              },
              resolve,
            );
          });

          if (response && response.success) {
            statusBox.innerHTML = `<p class="ai-review-success">Summary posted to PR comments.</p>`;
            sendBtn.textContent = "Posted";
          } else {
            const errMsg = response ? response.error : "Unknown error";
            statusBox.innerHTML = `<p class="ai-review-error">Couldn't post summary comment: ${escapeHtml(errMsg)}</p>`;
            sendBtn.disabled = false;
            textarea.disabled = false;
            sendBtn.textContent = "Send Comment to PR";
          }
        } catch (sendErr) {
          statusBox.innerHTML = `<p class="ai-review-error">Extension communication error. Please reload the extension.</p>`;
          sendBtn.disabled = false;
          textarea.disabled = false;
          sendBtn.textContent = "Send Comment to PR";
        }
      });

      content.appendChild(draftCard);
    }

    const resultEl = document.createElement("div");
    resultEl.className = "ai-review-result";
    resultEl.innerHTML = renderMarkdown(review, { allowIgnore: false });
    content.appendChild(resultEl);
  }

  /**
   * Injects the "Review PR with AI" button into the PR page toolbar.
   */
  function injectButton() {
    // Try to place it near the PR action buttons area
    const target =
      document.querySelector(".gh-header-actions") ||
      document.querySelector(".TableObject-item--primary") ||
      document.querySelector("#partial-discussion-header .gh-header-show");

    if (!target) return;

    const btn = document.createElement("button");
    btn.id = "ai-review-btn";
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
      </svg>
      <span>Review PR with AI</span>
    `;
    btn.title = "Get an AI-powered code review using Gemini";

    btn.addEventListener("click", async () => {
      const panel = document.getElementById("ai-review-panel") || createPanel();
      const content = document.getElementById("ai-review-content");

      panel.classList.add("open");

      // If not on Files Changed tab, prompt user
      const diff = extractDiff();
      if (!diff) {
        content.innerHTML = `
          <p class="ai-review-error">No diff found. Please switch to the <strong>Files changed</strong> tab first, then click the button again.</p>
        `;
        return;
      }

      content.innerHTML = `
        <div class="ai-review-loading">
          <div class="ai-review-spinner"></div>
          <span>Running code review on ${countFiles(diff)} file(s)...</span>
        </div>
      `;
      btn.disabled = true;

      try {
        const prTitle = getPRTitle();
        const prParts = parsePRUrl(window.location.href);
        const headSha = getHeadSha();
        const prKey = prParts
          ? `review_${prParts.owner}_${prParts.repo}_${prParts.number}`
          : null;
        const reviewKey = prParts
          ? `review_${prParts.owner}_${prParts.repo}_${prParts.number}${headSha ? `_${headSha}` : ""}`
          : null;

        // Same commit — return cached review immediately
        if (reviewKey) {
          const cached = await chrome.storage.local.get(reviewKey);
          if (cached[reviewKey]) {
            renderPanelReview(content, cached[reviewKey], prParts, true);
            btn.disabled = false;
            return;
          }
        }

        // New commit — load previous PR-level review as context
        let previousReview = "";
        if (prKey) {
          const stored = await chrome.storage.local.get(prKey);
          if (stored[prKey]) previousReview = stored[prKey];
        }

        const review = await fetchGeminiReview(diff, prTitle, previousReview);

        // Cache under commit key and update PR-level key for next commit
        if (reviewKey) await chrome.storage.local.set({ [reviewKey]: review });
        if (prKey) await chrome.storage.local.set({ [prKey]: review });

        renderPanelReview(content, review, prParts, false);
      } catch (err) {
        content.innerHTML = `<p class="ai-review-error">Error: ${escapeHtml(err.message)}</p>`;
      } finally {
        btn.disabled = false;
      }
    });

    target.prepend(btn);
  }

  function countFiles(diff) {
    return (diff.match(/^--- /gm) || []).length;
  }

  // GitHub uses SPA navigation — observe DOM changes to re-inject on navigation
  function init() {
    injectButton();
    if (!document.getElementById("ai-review-panel")) createPanel();
  }

  // Run on load
  init();

  // Re-run on GitHub's SPA navigation (pjax/turbo)
  document.addEventListener("pjax:end", init);
  document.addEventListener("turbo:render", init);
})();
