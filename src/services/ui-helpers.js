// Nipun - Shared UI & Markdown Helpers

const THEME_STORAGE_KEY = "nipunTheme";
const SEVERITY_BADGE_REGEX = /\[(CRITICAL|HIGH|MAJOR|MEDIUM|MINOR|SUGGESTION)\]/i;
const FINDING_HEADING_REGEX =
  /<h[34][^>]*>(.*?\[(CRITICAL|HIGH|MAJOR|MEDIUM|MINOR|SUGGESTION)\].*?)<\/h[34]>/gi;
const COPY_FEEDBACK_DURATION_MS = 1600;
const TEXTAREA_DEFAULT_MAX_HEIGHT_PX = 120;

/**
 * Escapes HTML special characters to prevent markup injection.
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Generates a deterministic short hash for a finding title.
 * @param {string} text
 * @returns {string}
 */
function hashFinding(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  return hash.toString();
}

/**
 * Formats a severity tag like [CRITICAL] into a styled badge span.
 * @param {string} severityRaw
 * @returns {string}
 */
function buildSeverityBadge(severityRaw) {
  const normalized = severityRaw.toLowerCase();
  const cssLevel = normalized === "high" ? "critical" : normalized;
  return `<span class="nipun-badge severity-${cssLevel}">${severityRaw.toUpperCase()}</span>`;
}

/**
 * Renders review/insights Markdown safely into structured HTML.
 * @param {string} md - Raw markdown string.
 * @param {object} [options]
 * @param {string[]} [options.ignoredFindings] - Hashes of muted findings.
 * @param {boolean} [options.allowIgnore] - Whether to render Ignore buttons on findings.
 * @returns {string}
 */
function renderMarkdown(md, options = {}) {
  if (!md) return "";

  const ignoredFindings = Array.isArray(options)
    ? options
    : options.ignoredFindings || [];
  const allowIgnore = Array.isArray(options)
    ? true
    : Boolean(options.allowIgnore);

  const codeBlocks = [];
  const inlineCodes = [];

  // Extract fenced code blocks before escaping so code stays verbatim
  let processed = String(md).replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const token = `__CODE_BLOCK_${codeBlocks.length}__`;
    const languageLabel = lang ? `<div class="nipun-code-lang">${escapeHtml(lang)}</div>` : "";
    codeBlocks.push(
      `<pre class="nipun-code-block">${languageLabel}<code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`,
    );
    return token;
  });

  // Extract inline code spans
  processed = processed.replace(/`([^`\n]+)`/g, (_, code) => {
    const token = `__INLINE_CODE_${inlineCodes.length}__`;
    inlineCodes.push(`<code>${escapeHtml(code)}</code>`);
    return token;
  });

  // Escape remaining text
  processed = escapeHtml(processed);

  // Headings (match longest prefix first)
  processed = processed
    .replace(/^#### (.+)$/gm, '<h4 class="nipun-md-h4">$1</h4>')
    .replace(/^### (.+)$/gm, '<h3 class="nipun-md-h3">$1</h3>')
    .replace(/^## (.+)$/gm, '<h2 class="nipun-md-h2">$1</h2>')
    .replace(/^---$/gm, '<hr class="nipun-hr" />');

  // Bold & verdict highlights
  processed = processed.replace(/\*\*(.+?)\*\*/g, (_, inner) => {
    const upper = inner.trim().toUpperCase();
    if (upper === "APPROVED") {
      return '<span class="nipun-verdict verdict-approved">APPROVED</span>';
    }
    if (upper === "APPROVED WITH COMMENTS") {
      return '<span class="nipun-verdict verdict-comments">APPROVED WITH COMMENTS</span>';
    }
    if (upper === "CHANGES REQUESTED") {
      return '<span class="nipun-verdict verdict-changes">CHANGES REQUESTED</span>';
    }
    if (upper === "NOT READY FOR MERGE") {
      return '<span class="nipun-verdict verdict-blocked">NOT READY FOR MERGE</span>';
    }
    return `<strong>${inner}</strong>`;
  });

  // Unordered lists (group consecutive list items only)
  processed = processed.replace(/^[-*] (.+)$/gm, "<li>$1</li>");
  processed = processed.replace(/((?:<li>.*<\/li>\n?)+)/g, "<ul>$1</ul>");

  // Status badges
  processed = processed
    .replace(/✅ FIXED/g, '<span class="nipun-status-pill fixed">✅ FIXED</span>')
    .replace(/❌ STILL OPEN/g, '<span class="nipun-status-pill open">❌ STILL OPEN</span>');

  // Convert finding headings into interactive cards
  processed = processed.replace(FINDING_HEADING_REGEX, (_, title, severity) => {
    const hash = hashFinding(title);
    const isIgnored = ignoredFindings.includes(hash);
    const badgeHtml = buildSeverityBadge(severity);
    const titleWithoutTag = title.replace(SEVERITY_BADGE_REGEX, "").trim();
    const ignoreBtnHtml = allowIgnore
      ? `<button class="sp-ignore-btn" title="Stop showing this finding" data-hash="${hash}">${
          isIgnored ? "Ignored" : "Ignore"
        }</button>`
      : "";

    return `
      <div class="sp-finding-header nipun-finding-header ${isIgnored ? "ignored" : ""}" data-hash="${hash}">
        <div class="nipun-finding-title-wrap">
          ${badgeHtml}
          <h4>${titleWithoutTag}</h4>
        </div>
        ${ignoreBtnHtml}
      </div>
    `;
  });

  // Restore inline code and fenced code blocks
  inlineCodes.forEach((html, idx) => {
    processed = processed.replace(`__INLINE_CODE_${idx}__`, html);
  });
  codeBlocks.forEach((html, idx) => {
    processed = processed.replace(`__CODE_BLOCK_${idx}__`, html);
  });

  // Convert remaining newlines outside block tags to line breaks cleanly
  processed = processed
    .replace(/\n{2,}/g, '<div class="nipun-spacer"></div>')
    .replace(/\n/g, "<br>");

  // Clean extra breaks immediately around block elements
  processed = processed
    .replace(/(<\/(?:h2|h3|h4|ul|pre|div|hr)>)(?:<br>)+/g, "$1")
    .replace(/(?:<br>)+(<(?:h2|h3|h4|ul|pre|div|hr)\b)/g, "$1");

  return processed;
}

/**
 * Copies text to clipboard and temporarily toggles a copied state on the trigger button.
 * @param {string} text
 * @param {HTMLElement | null} [buttonEl]
 */
async function copyTextWithFeedback(text, buttonEl = null) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (buttonEl) {
      const originalLabel = buttonEl.dataset.label || buttonEl.textContent;
      buttonEl.dataset.label = originalLabel;
      buttonEl.classList.add("copied");
      if (buttonEl.querySelector(".copy-label")) {
        buttonEl.querySelector(".copy-label").textContent = "Copied";
      } else if (buttonEl.textContent.trim()) {
        buttonEl.textContent = "Copied";
      }
      setTimeout(() => {
        buttonEl.classList.remove("copied");
        if (buttonEl.querySelector(".copy-label")) {
          buttonEl.querySelector(".copy-label").textContent = originalLabel;
        } else if (buttonEl.textContent.trim()) {
          buttonEl.textContent = originalLabel;
        }
      }, COPY_FEEDBACK_DURATION_MS);
    }
  } catch (err) {
    console.warn("Clipboard write failed:", err);
  }
}

/**
 * Auto-resizes a textarea to fit its content up to maxHeightPx.
 * @param {HTMLTextAreaElement} textarea
 * @param {number} [maxHeightPx]
 */
function autoResizeTextarea(
  textarea,
  maxHeightPx = TEXTAREA_DEFAULT_MAX_HEIGHT_PX,
) {
  if (!textarea) return;
  textarea.style.height = "auto";
  const nextHeight = Math.min(textarea.scrollHeight, maxHeightPx);
  textarea.style.height = `${nextHeight}px`;
}

/**
 * Applies saved or system-preferred light/dark theme to document.documentElement.
 * @param {HTMLElement | null} [toggleBtn]
 */
function initTheme(toggleBtn = null) {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  const prefersDark =
    window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = saved || (prefersDark ? "dark" : "light");
  applyTheme(theme, toggleBtn);
}

/**
 * Applies a theme string ("light" | "dark") and updates toggle button state.
 * @param {"light" | "dark"} theme
 * @param {HTMLElement | null} [toggleBtn]
 */
function applyTheme(theme, toggleBtn = null) {
  document.documentElement.setAttribute("data-theme", theme);
  if (toggleBtn) {
    toggleBtn.setAttribute(
      "aria-label",
      theme === "dark" ? "Switch to light mode" : "Switch to dark mode",
    );
    toggleBtn.setAttribute(
      "title",
      theme === "dark" ? "Switch to light mode" : "Switch to dark mode",
    );
  }
}

/**
 * Toggles between light and dark theme and persists choice.
 * @param {HTMLElement | null} [toggleBtn]
 */
function toggleTheme(toggleBtn = null) {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  const next = current === "dark" ? "light" : "dark";
  localStorage.setItem(THEME_STORAGE_KEY, next);
  applyTheme(next, toggleBtn);
}
