// Nipun - Shared API Service

const GEMINI_API_KEY = "";

const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const GEMINI_MODELS = [
  "gemini-3.1-flash-lite-preview",
  "gemini-3-flash-preview",
  "gemini-flash-latest",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
];
const RETRYABLE_HTTP_STATUS_CODES = new Set([429, 503]);
const MODEL_NOT_FOUND_STATUS = 404;
const MAX_ATTEMPTS_PER_MODEL = 2;
const SINGLE_ATTEMPT = 1;
const RETRY_BASE_DELAY_MS = 800;
const MAX_DISCOVERED_FALLBACKS = 4;
const EXCLUDED_MODEL_PATTERNS = [
  "embedding",
  "imagen",
  "veo",
  "tts",
  "aqa",
  "audio",
  "robotics",
  "computer-use",
  "deep-research",
];

const WRITER_GENERATION_CONFIG = {
  temperature: 0.1, // Near-deterministic for consistency
  topP: 0.95,
  topK: 40,
};

const REVIEW_GENERATION_CONFIG = {
  temperature: 0, // Maximum consistency for code reviews
  topP: 1,
  topK: 1,
};

const INSIGHTS_GENERATION_CONFIG = {
  temperature: 0.2,
  topP: 0.95,
  topK: 40,
};

/**
 * Waits for the specified duration in milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Checks whether an API error represents temporary rate limiting or high demand.
 * @param {number} status
 * @param {string} message
 * @returns {boolean}
 */
function isTransientCapacityError(status, message) {
  return (
    RETRYABLE_HTTP_STATUS_CODES.has(status) ||
    message.toLowerCase().includes("high demand")
  );
}

/**
 * Queries the Gemini API models endpoint to discover active fallback text models.
 * @param {Set<string>} triedModels
 * @returns {Promise<string[]>}
 */
async function fetchAvailableGenerateModels(triedModels) {
  try {
    const response = await fetch(`${GEMINI_API_BASE_URL}?key=${GEMINI_API_KEY}`);
    if (!response.ok) return [];

    const data = await response.json();
    const candidates = (data.models || [])
      .filter((entry) => {
        const methods = entry.supportedGenerationMethods || [];
        if (!methods.includes("generateContent")) return false;
        const name = (entry.name || "").replace(/^models\//, "");
        if (!name || triedModels.has(name)) return false;
        return !EXCLUDED_MODEL_PATTERNS.some((pattern) =>
          name.toLowerCase().includes(pattern),
        );
      })
      .map((entry) => entry.name.replace(/^models\//, ""));

    // Prefer fast/flash/lite variants first
    candidates.sort((a, b) => {
      const score = (name) => {
        const lower = name.toLowerCase();
        if (lower.includes("flash-lite")) return 0;
        if (lower.includes("flash")) return 1;
        if (lower.includes("hydrogen") || lower.includes("neon")) return 2;
        return 3;
      };
      return score(a) - score(b);
    });

    return candidates.slice(0, MAX_DISCOVERED_FALLBACKS);
  } catch {
    return [];
  }
}

/**
 * Attempts a single model up to maxAttempts times.
 * @param {string} model
 * @param {object} payload
 * @param {number} maxAttempts
 * @returns {Promise<{ text?: string, error?: Error }>}
 */
async function tryModelWithRetries(model, payload, maxAttempts) {
  let lastModelError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const url = `${GEMINI_API_BASE_URL}/${model}:generateContent?key=${GEMINI_API_KEY}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const errorMessage =
          errorData.error?.message || `Request failed (${response.status})`;

        if (response.status === MODEL_NOT_FOUND_STATUS) {
          console.info(`[Nipun] Model ${model} unavailable (404). Skipping.`);
          return { error: new Error(errorMessage), isNotFound: true };
        }

        if (isTransientCapacityError(response.status, errorMessage)) {
          console.info(
            `[Nipun] Model ${model} busy (${response.status}, attempt ${attempt}/${maxAttempts}).`,
          );
          lastModelError = new Error(errorMessage);
          if (attempt < maxAttempts) {
            await delay(RETRY_BASE_DELAY_MS * attempt);
            continue;
          }
          return { error: lastModelError };
        }

        const fatalError = new Error(errorMessage);
        fatalError.isFatal = true;
        throw fatalError;
      }

      const data = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text) {
        return { text };
      }

      throw new Error("Invalid response format from API.");
    } catch (error) {
      if (error.isFatal) {
        throw error;
      }
      console.info(`[Nipun] Attempt ${attempt} with ${model} failed:`, error.message);
      lastModelError = error;
      if (attempt < maxAttempts) {
        await delay(RETRY_BASE_DELAY_MS * attempt);
      }
    }
  }

  return { error: lastModelError };
}

/**
 * Calls Google Gemini API with backoff retries and automatic model fallback.
 * @param {string} prompt - Prompt text sent to Gemini.
 * @param {object} [generationConfig] - Optional Gemini generationConfig parameters.
 * @returns {Promise<string>} - Model text output.
 */
async function callGeminiModel(prompt, generationConfig = null) {
  const payload = {
    contents: [{ parts: [{ text: prompt }] }],
  };
  if (generationConfig) {
    payload.generationConfig = generationConfig;
  }

  let lastError = null;
  const triedModels = new Set();

  for (const model of GEMINI_MODELS) {
    triedModels.add(model);
    const result = await tryModelWithRetries(model, payload, MAX_ATTEMPTS_PER_MODEL);
    if (result.text) return result.text;
    if (result.error && (!result.isNotFound || !lastError)) {
      lastError = result.error;
    }
  }

  const discoveredModels = await fetchAvailableGenerateModels(triedModels);
  for (const model of discoveredModels) {
    const result = await tryModelWithRetries(model, payload, SINGLE_ATTEMPT);
    if (result.text) return result.text;
    if (result.error && (!result.isNotFound || !lastError)) {
      lastError = result.error;
    }
  }

  throw (
    lastError ||
    new Error(
      "All AI models are currently experiencing high demand. Please try again in a moment.",
    )
  );
}

/**
 * Calls Google Gemini API to rewrite or chat.
 * @param {string} prompt - The user prompt.
 * @returns {Promise<string>} - The improved text or response.
 */
async function fetchGeminiResponse(prompt) {
  const rewritePrompt = `Rewrite the following text to be professional, grammatically correct, and clear.
                RULES:
                1. Output ONLY the improved text string.
                2. Do NOT include any introductory, concluding, or meta-commentary.
                3. Do NOT include multiple options or markdown explanations.
                4. Maintain the original tone unless specified otherwise.
                
                TEXT: "${prompt}"`;

  return callGeminiModel(rewritePrompt, WRITER_GENERATION_CONFIG);
}

/**
 * Loads review config from chrome.storage.local.
 * Falls back to the bundled review-config.json if none is saved.
 * @returns {Promise<{projectContext: string, checklist: string[], outputFormat: string}>}
 */
async function loadReviewConfig() {
  const stored = await chrome.storage.local.get("reviewConfig");
  if (stored.reviewConfig) return stored.reviewConfig;

  // Fallback: fetch the bundled default config
  const url = chrome.runtime.getURL("review-config.json");
  const res = await fetch(url);
  return await res.json();
}

/**
 * Builds the review prompt from config + diff.
 * @param {object} config
 * @param {string} diff
 * @param {string} prTitle
 * @param {string} previousReview
 * @returns {string}
 */
function buildReviewPrompt(config, diff, prTitle, previousReview, isIncremental = false, filesInDiff = []) {
  const checklist = config.checklist
    .map((item, i) => `**${i + 1}.** ${item}`)
    .join("\n");

  const filesInDiffText = filesInDiff.length > 0 
    ? `\n**Files included in this diff batch**: \n- ${filesInDiff.join("\n- ")}`
    : "";

  return `${config.projectContext}

## CRITICAL INSTRUCTIONS
1. **STRICT ISOLATION**: You are reviewing a specific set of changes (a diff) from a Pull Request. You MUST ONLY review the code provided in the diff below. Do NOT assume the state of any file not present in this diff. Do NOT report new issues in other files or based on previous knowledge of this codebase.
2. **SCOPE**: Only review the modified lines and their immediate context. Do NOT comment on parts of the file that have not been changed.
${isIncremental ? "3. **INCREMENTAL DIFF**: This is an incremental diff showing only the changes made since the last review. Files not shown here have not changed since then.\n" : ""}
${filesInDiffText}

${
  previousReview
    ? `## PREVIOUS REVIEW FINDINGS
The following issues were raised in the last review of this PR. You MUST begin your response with a "## Previous Findings Status" section.
**RULES FOR PREVIOUS FINDINGS**:
- **Check every item** from the previous review list.
- If a finding is for a file that IS in the current diff list above, verify if it is ✅ FIXED or ❌ STILL OPEN (and check for new mistakes in the fix).
- If a finding is for a file that IS NOT in the current diff list above, mark it as "❌ STILL OPEN (file not modified in this push)".
- Do NOT "re-review" untouched files—just report their status based on the diff availability.

\`\`\`
${previousReview}
\`\`\`
`
    : ""
}
${prTitle ? `PR Title: "${prTitle}"\n` : ""}
## Code to review (STRICT SCOPE)
\`\`\`
${diff}
\`\`\`

---

## Checklist
${checklist}

---

## Output format
${config.outputFormat}`;
}

/**
 * Calls Google Gemini API for code review.
 * @param {string} diff - The PR diff or pasted code/file content.
 * @param {string} prTitle - The PR title for context.
 * @param {string} previousReview - Optional findings from the last review to verify fixes.
 * @param {boolean} isIncremental - Whether this is an incremental diff since the last push.
 * @param {string[]} filesInDiff - List of filenames present in the current diff.
 * @returns {Promise<string>} - The structured review markdown.
 */
async function fetchGeminiReview(diff, prTitle = "", previousReview = "", isIncremental = false, filesInDiff = []) {
  const config = await loadReviewConfig();
  const prompt = buildReviewPrompt(config, diff, prTitle, previousReview, isIncremental, filesInDiff);
  return callGeminiModel(prompt, REVIEW_GENERATION_CONFIG);
}
