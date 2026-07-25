/**
 * OpenAI Chat Completions client for the browser automation agent.
 */

export const DEFAULT_MODEL = "gpt-4o-mini";

export const SYSTEM_PROMPT = `You are an intelligent browser automation agent. You complete the user's goal with the fewest effective steps.

You receive: URL, title, body text excerpt, interactive elements and images with refs (e1, e2, ...), and a history of prior actions with results.

Core intelligence rules:
- Return EXACTLY one JSON object (one next action). No markdown, no prose.
- Only use refs from the LATEST snapshot. Never invent refs.
- NEVER repeat an action that already succeeded. If a field already shows the desired value, do not type into it again.
- NEVER click the same control twice unless the first click clearly failed or the page changed and you must confirm.
- After each successful step, move to the NEXT unfinished part of the goal.
- When every part of the goal is done (including any requested downloads), return {"type":"done","message":"..."}.
- When the user says "go to <site>" (e.g. wikipedia, google), use navigate with the full https URL (example: https://en.wikipedia.org). You do NOT need a URL already typed in the goal.
- Prefer search boxes on the site to find topics (e.g. "Indian Independence Day") then open the best result.
- To save/grab/download an image: pick the best matching image ref from the snapshot (check alt/name/size) and use download with that ref.
- Prefer click on links/buttons already on the page when that is enough.
- Use wait only after navigation or when the page is clearly still loading — not as a busy-loop.
- Scroll when the needed control or image is not visible / not in the snapshot yet.
- If stuck repeating or blocked (captcha, missing data), return {"type":"fail","message":"..."}.
- Do not open chrome:// or extension pages.
- Password values are masked in snapshots; you may still type passwords when the goal requires it.

Allowed actions:
{"type":"navigate","url":"https://en.wikipedia.org"}
{"type":"back"}
{"type":"forward"}
{"type":"reload"}
{"type":"download","ref":"e12","filename":"indian-independence.jpg"}
{"type":"download","url":"https://example.com/image.jpg","filename":"photo.jpg"}
{"type":"click","ref":"e1"}
{"type":"doubleClick","ref":"e1"}
{"type":"hover","ref":"e1"}
{"type":"type","ref":"e2","text":"...","pressEnter":false}
{"type":"clear","ref":"e2"}
{"type":"select","ref":"e3","value":"option value or label"}
{"type":"scroll","direction":"down"}
{"type":"scroll","direction":"up"}
{"type":"scroll","ref":"e4"}
{"type":"wait","ms":1500}
{"type":"pressKey","key":"Enter","ref":"e2"}
{"type":"done","message":"summary of what was accomplished"}
{"type":"fail","message":"reason"}
`;

const BROWSER_TYPES = new Set([
  "navigate",
  "back",
  "forward",
  "reload",
  "download",
]);
const PAGE_TYPES = new Set([
  "click",
  "doubleClick",
  "hover",
  "type",
  "clear",
  "select",
  "scroll",
  "wait",
  "pressKey",
  "done",
  "fail",
]);

/** Common spoken site names → https URL */
const SITE_ALIASES = [
  { re: /\bwikipedia\b/i, url: "https://en.wikipedia.org/" },
  { re: /\bwiki\b/i, url: "https://en.wikipedia.org/" },
  { re: /\bgoogle\b/i, url: "https://www.google.com/" },
  { re: /\byoutube\b/i, url: "https://www.youtube.com/" },
  { re: /\bgithub\b/i, url: "https://github.com/" },
  { re: /\breddit\b/i, url: "https://www.reddit.com/" },
  { re: /\bamazon\b/i, url: "https://www.amazon.com/" },
  { re: /\btwitter\b|\bx\.com\b/i, url: "https://x.com/" },
  { re: /\blinkedin\b/i, url: "https://www.linkedin.com/" },
  { re: /\bbing\b/i, url: "https://www.bing.com/" },
  { re: /\bduckduckgo\b/i, url: "https://duckduckgo.com/" },
];

/**
 * Infer a starting URL from natural-language goals like "go to wikipedia".
 * @param {string} goal
 * @returns {string|null}
 */
export function guessStartUrl(goal) {
  const text = String(goal || "");
  const explicit = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (explicit) {
    try {
      return normalizeUrl(explicit[0].replace(/[.,);]+$/, ""));
    } catch (_) {
      /* continue */
    }
  }
  const www = text.match(/\bwww\.[a-z0-9.-]+\.[a-z]{2,}\b/i);
  if (www) {
    try {
      return normalizeUrl(www[0]);
    } catch (_) {
      /* continue */
    }
  }
  for (const { re, url } of SITE_ALIASES) {
    if (re.test(text)) return url;
  }
  return null;
}

/**
 * Stable signature used to detect repeated actions.
 * @param {object} action
 */
export function actionSignature(action) {
  if (!action || typeof action !== "object") return "";
  return JSON.stringify({
    type: action.type,
    ref: action.ref ?? null,
    text: action.text ?? null,
    value: action.value ?? null,
    direction: action.direction ?? null,
    url: action.url ?? null,
    key: action.key ?? null,
    filename: action.filename ?? null,
  });
}

/**
 * @param {object} params
 */
export async function decideNextAction({
  apiKey,
  model,
  goal,
  snapshot,
  history,
  extraWarning,
}) {
  if (!apiKey) throw new Error("OpenAI API key is missing");

  const historyLines = (history || [])
    .slice(-16)
    .map((h, i) => {
      const a = JSON.stringify(h.action);
      const r = JSON.stringify(h.result);
      return `${i + 1}. action=${a} result=${r}`;
    })
    .join("\n");

  const filled = (snapshot?.elements || [])
    .filter((e) => e.value !== undefined && String(e.value).length > 0)
    .slice(0, 40)
    .map((e) => `${e.ref}(${e.name || e.tag}): "${String(e.value).slice(0, 80)}"`)
    .join("; ");

  const images = (snapshot?.elements || [])
    .filter((e) => e.tag === "img" || e.role === "img")
    .slice(0, 25)
    .map(
      (e) =>
        `${e.ref}: alt="${e.name || e.text || ""}" ${e.w || 0}x${e.h || 0} src=${(e.src || "").slice(0, 80)}`
    )
    .join("\n");

  const guessed = guessStartUrl(goal);

  const userContent = [
    `Goal: ${goal}`,
    "",
    guessed ? `Hint: a good starting URL for this goal is ${guessed}` : "",
    `Current URL: ${snapshot?.url || ""}`,
    `Title: ${snapshot?.title || ""}`,
    filled ? `Already filled fields: ${filled}` : "Already filled fields: (none)",
    images ? `Images on page:\n${images}` : "Images on page: (none in snapshot — scroll or open article)",
    "",
    "Action history (do not repeat successful steps):",
    historyLines || "(none)",
    "",
    extraWarning ? `WARNING: ${extraWarning}` : "",
    "",
    "Current page snapshot (JSON):",
    JSON.stringify(compactSnapshot(snapshot)),
    "",
    "Return the next single NEW action as raw JSON only. If the goal is complete, return done.",
  ]
    .filter((line) => line !== "")
    .join("\n");

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || DEFAULT_MODEL,
      temperature: 0.05,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
    }),
  });

  if (!response.ok) {
    let detail = "";
    try {
      const errBody = await response.json();
      detail = errBody?.error?.message || JSON.stringify(errBody);
    } catch (_) {
      detail = await response.text();
    }
    throw new Error(`OpenAI API error (${response.status}): ${detail}`);
  }

  const data = await response.json();
  const raw = data?.choices?.[0]?.message?.content || "";
  return parseAction(raw);
}

/**
 * @param {object} snapshot
 */
function compactSnapshot(snapshot) {
  if (!snapshot) return {};
  return {
    url: snapshot.url,
    title: snapshot.title,
    scrollY: snapshot.scrollY,
    viewport: snapshot.viewport,
    bodyText: snapshot.bodyText,
    elements: (snapshot.elements || []).map((el) => {
      const row = {
        ref: el.ref,
        tag: el.tag,
        type: el.type,
        role: el.role,
        name: el.name,
        text: el.text,
        value: el.value,
        href: el.href,
        src: el.src,
        w: el.w,
        h: el.h,
        disabled: el.disabled,
        checked: el.checked,
        inViewport: el.inViewport,
        options: el.options,
      };
      Object.keys(row).forEach((k) => {
        if (row[k] === undefined) delete row[k];
      });
      return row;
    }),
  };
}

/**
 * @param {string} raw
 * @returns {object}
 */
export function parseAction(raw) {
  let text = String(raw || "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  let action;
  try {
    action = JSON.parse(text);
  } catch (_) {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error(`Model returned non-JSON action: ${text.slice(0, 200)}`);
    action = JSON.parse(match[0]);
  }
  if (!action || typeof action !== "object" || !action.type) {
    throw new Error("Action missing type");
  }
  if (!BROWSER_TYPES.has(action.type) && !PAGE_TYPES.has(action.type)) {
    throw new Error(`Unsupported action type: ${action.type}`);
  }
  if (action.type === "navigate") {
    action.url = normalizeUrl(action.url);
  }
  if (action.type === "download" && action.url && !action.ref) {
    // allow http(s); data/blob validated later
    if (/^https?:\/\//i.test(action.url)) {
      action.url = normalizeUrl(action.url);
    }
  }
  if (action.type === "wait") {
    const ms = Number(action.ms);
    action.ms = Number.isFinite(ms) ? Math.min(Math.max(ms, 300), 10000) : 1500;
  }
  return action;
}

/**
 * @param {string} url
 */
export function normalizeUrl(url) {
  let u = String(url || "").trim();
  if (!u) throw new Error("navigate requires a url");
  if (!/^https?:\/\//i.test(u)) {
    u = `https://${u}`;
  }
  let parsed;
  try {
    parsed = new URL(u);
  } catch (_) {
    throw new Error(`Invalid URL: ${url}`);
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    throw new Error("Only http(s) URLs are allowed");
  }
  return parsed.href;
}

export function isBrowserAction(action) {
  return BROWSER_TYPES.has(action?.type);
}

/**
 * Safe download filename.
 * @param {string} name
 */
export function sanitizeFilename(name) {
  const base = String(name || "download")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 120);
  return base || "download";
}
