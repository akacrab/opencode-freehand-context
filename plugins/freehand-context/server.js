import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const DATA_ROOT = path.join(os.homedir(), ".local/share/opencode/freehand");
const SESSIONS_DIR = path.join(DATA_ROOT, "sessions");
const MODE_FILE = path.join(DATA_ROOT, "mode.json");
const PROBE_LOG = path.join(DATA_ROOT, "probe.log");
const ENFORCE_LOG = path.join(DATA_ROOT, "enforce.log");
const METER_LOG = path.join(DATA_ROOT, "meter.log");

const FALLBACK_PROMPT =
  "You are a coding agent. You run inside a minimal framework: one loop that sends this conversation to you, executes the tool you call, and appends its result. Tool: shell. When the task is done, reply without calling a tool: that reply ends the task, so say what was produced and where.";

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));

function loadPromptTemplate() {
  try {
    const text = fs.readFileSync(path.join(PLUGIN_DIR, "prompt.md"), "utf8").trim();
    if (text) return text;
  } catch {}
  return FALLBACK_PROMPT;
}

const DATA_CONFIG = path.join(DATA_ROOT, "config.json");

const VALID_TOOLS = ["all", "shell", "shellsub"];
const SUBAGENT_ALLOWLIST_DEFAULT = ["researcher", "explore"];
// Catastrophic shell commands blocked by permission deny rules AND before-hooks (#23).
const CATASTROPHIC_PATTERNS = [
  "sudo *", "sudo", "su *", "mkfs*", "mke2fs*", "fdisk *", "parted *",
  "shutdown *", "reboot *", "init 0*", "init 6*",
  "rm -rf /*", "rm -rf ~/*", "rm -rf $HOME/*", "rm -rf /", "rm -fr /*",
  "dd *of=/dev/*", "dd *of=*",
  "git push *--force*", "git push --force*", "git push -f *", "git push --force-if-includes*",
  "chmod -R 777 /*", "chown -R * /*",
  "curl *| sh*", "curl *| bash*", "wget *| sh*", "wget *| bash*",
  "eval *", ":(){*", ": () {*",
];
// Segment-aware matching (#23 false positives): split the command on shell
// separators; each segment must START with the dangerous verb (after leading
// VAR=val assignments). Mentions inside quotes/heredocs/code being written
// (documentation examples, a heredoc body) pass; only real invocations at
// segment starts are blocked.
function catastrophicReason(cmd, depth = 0) {
  if (typeof cmd !== "string") return null;
  if (depth < 2) {
    const wrapped = cmd.trim().match(/^(?:bash|sh|zsh)\s+-(?:l\s*)?c\s+([\s\S]+)$/);
    if (wrapped) {
      let inner = wrapped[1].trim();
      if ((inner.startsWith("'") && inner.endsWith("'")) || (inner.startsWith('"') && inner.endsWith('"'))) inner = inner.slice(1, -1);
      const hit = catastrophicReason(inner, depth + 1);
      if (hit) return hit;
    }
    const segHead = cmd.trim();
    if (/^find\s+(\/|~|\$HOME\/|\/Users\/\S+)\s/.test(segHead) && /\s-delete(\s|$)/.test(segHead)) return segHead.slice(0, 160);
    if (/^rm\s/.test(segHead)) {
      const toks = segHead.split(/\s+/);
      const flags = [];
      let ti = 1;
      while (ti < toks.length && toks[ti].startsWith("-")) flags.push(toks[ti++]);
      const flagStr = flags.join(" ");
      const targets = toks.slice(ti).join(" ");
      if (/r|--recursive/.test(flagStr) && /(^|\s)-{1,2}[a-zA-Z]*f|--force/.test(flagStr) && /(^|\s)(\/|~|\$HOME\/|~$|\/Users\/)/.test(" " + targets)) return segHead.slice(0, 160);
    }
  }
  const pipeRe = /(?:^|[;\n&|])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(curl|wget)\b[^;\n]*\|\s*(sh|bash|zsh)\b/;
  if (pipeRe.test(cmd)) return cmd.trim().slice(0, 160);
  const segments = cmd.split(/;|\n|&&|\|\||\|/);
  for (const rawSeg of segments) {
    let seg = rawSeg.trim();
    seg = seg.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, "").trim();
    seg = seg.replace(/^\(\s*/, "");
    if (!seg) continue;
    if (/^(sudo|su)\b/.test(seg)) return seg.slice(0, 160);
    if (/^(mkfs|mke2fs|fdisk|parted|shutdown|reboot|halt|poweroff)\b/.test(seg)) return seg.slice(0, 160);
    if (/^init\s+[06]\b/.test(seg)) return seg.slice(0, 160);
    if (/^rm\s+-[a-zA-Z]*r[a-zA-Z]*f\s+(\/|~\/|\$HOME\/|~$|\/Users\/)/.test(seg)) return seg.slice(0, 160);
    if (/^rm\s+-[a-zA-Z]*f[a-zA-Z]*r\s+(\/|~\/|\$HOME\/|~$)/.test(seg)) return seg.slice(0, 160);
    if (/^dd\b[^|;&]*\bof=/.test(seg)) return seg.slice(0, 160);
    if (/^git push\b/.test(seg) && /(--force\b|--force-if-includes\b|\s-f(\s|$))/.test(seg)) return seg.slice(0, 160);
    if (/^chmod\s+(-R\s+)?777\s+(\/|~\/|\$HOME\/)/.test(seg)) return seg.slice(0, 160);
    if (/^chown\s+-R\b[^|;&]*(\s\/|\s~\/)/.test(seg)) return seg.slice(0, 160);
    if (seg.startsWith(":(){")) return seg.slice(0, 160);
  }
  return null;
}
const warnedInvalid = new Set();
const CUSTOM_TOOL_NAME_RE = /^[A-Za-z0-9_-]+$/;
function validTools(value, source) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "string" && VALID_TOOLS.includes(value)) return value;
  if (Array.isArray(value) && value.length > 0) {
    if (value.every((x) => typeof x === "string" && CUSTOM_TOOL_NAME_RE.test(x))) {
      return [...new Set(value)];
    }
  }
  const k = source + ":" + String(value);
  if (!warnedInvalid.has(k)) {
    warnedInvalid.add(k);
    appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), warning: `invalid tools value ${JSON.stringify(value)} from ${source}; ignoring it`, invalidTools: String(value), source });
  }
  return undefined;
}
function allowedToolsFor(settings) {
  const t = settings.tools;
  if (t === "all") return null;
  if (t === "shellsub") return ["shell", "subagent", "goal"];
  if (Array.isArray(t)) return [...new Set(["goal", ...t])];
  return ["shell", "goal"];
}

const BUILTIN_AGENT_DEFAULTS = {
  freehand: { meter: true, prune: true, stripPayload: true, tools: "shell", guard: true, subagents: [...SUBAGENT_ALLOWLIST_DEFAULT] },
  researcher: { meter: true, prune: true, stripPayload: true, tools: "all" },
  explore: { meter: true, prune: true, stripPayload: true, tools: "all" },
};
const DEFAULT_SETTINGS = { meter: true, prune: true, stripPayload: false, tools: "all" };

function loadFileConfig() {
  try {
    return JSON.parse(readText(DATA_CONFIG, "{}"));
  } catch {
    return {};
  }
}

function resolvePluginConfig(options) {
  const fileCfg = loadFileConfig();
  const opts = options && typeof options === "object" ? options : {};
  let agents = opts.agents || fileCfg.agents;
  if (!agents && process.env.FREEHAND_AGENTS) {
    agents = process.env.FREEHAND_AGENTS.split(",").map((x) => x.trim()).filter(Boolean);
  }
  if (!Array.isArray(agents) || agents.length === 0) agents = ["freehand"];
  const features = { ...(fileCfg.features || {}), ...(opts.features || {}) };
  const perAgent = {};
  for (const src of [fileCfg.perAgent || {}, opts.perAgent || {}]) {
    for (const [k, v] of Object.entries(src)) perAgent[k] = { ...(perAgent[k] || {}), ...(v || {}) };
  }
  const tools =
    validTools(opts.tools, "options.tools") ||
    validTools(fileCfg.tools, "config.tools") ||
    validTools(process.env.FREEHAND_TOOLS, "env.FREEHAND_TOOLS");
  const guardScrubEnv = Array.isArray(fileCfg.guardScrubEnv)
    ? fileCfg.guardScrubEnv.filter((x) => typeof x === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(x))
    : [];
  return { agents, features, perAgent, tools, guardScrubEnv };
}

function resolveSettings(agent, cfg) {
  const s = {
    ...(BUILTIN_AGENT_DEFAULTS[agent] || DEFAULT_SETTINGS),
    ...cfg.features,
    ...(cfg.perAgent[agent] || {}),
  };
  if (cfg.tools) s.tools = cfg.tools;
  if (cfg.perAgent[agent] && cfg.perAgent[agent].tools) s.tools = cfg.perAgent[agent].tools;
  // Unified invalid-value policy (#15): invalid env/config values are ignored
  // with a logged warning (validTools); they never silently force a mode.
  const envTools = validTools(process.env.FREEHAND_TOOLS, "env.FREEHAND_TOOLS");
  if (envTools) s.tools = envTools;
  s.tools = validTools(s.tools, "resolved.tools") || "shell";
  s.meter = s.meter !== false;
  s.prune = s.prune !== false;
  s.stripPayload = s.stripPayload === true;
  s.guard = s.guard !== false && (BUILTIN_AGENT_DEFAULTS[agent]?.guard === true || cfg.perAgent?.[agent]?.guard === true || cfg.features?.guard === true);
  if (!Array.isArray(s.subagents) || s.subagents.length === 0) s.subagents = [...SUBAGENT_ALLOWLIST_DEFAULT];
  else s.subagents = s.subagents.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
  if (s.subagents.length === 0) s.subagents = [...SUBAGENT_ALLOWLIST_DEFAULT];
  s.guardScrubEnv = Array.isArray(cfg.guardScrubEnv) ? cfg.guardScrubEnv : [];
  return s;
}

function isManagedAgent(agent, cfg) {
  return cfg.agents.includes(agent) || cfg.agents.includes("*");
}

function isCompactionMessage(m) {
  if (!m) return false;
  if (m.type === "compaction" || m.metadata?.compaction || m.metadata?.experimental?.compaction) return true;
  for (const part of m.content || []) {
    if (!part) continue;
    if (part.type === "summary" && m.role !== "assistant") return true;
    if (part.type === "compaction" || part.metadata?.compaction) return true;
  }
  const t = contentText(m.content).trimStart();
  return /^<(compaction-summary|compaction_result|summary)\b/.test(t);
}
function blockProtected(block) {
  for (const m of block.messages || []) {
    if (m.role === "system") return true;
    if (isCompactionMessage(m)) return true;
    // Subagent/background results are injected as non-assistant messages; an
    // assistant-authored lookalike must not protect a whole turn (#10).
    if (m.role !== "assistant" && /^<(subagent|background-result)\b/.test(contentText(m.content).trimStart())) return true;
    for (const part of m.content || []) {
      if (part && part.type === "compaction") return true;
    }
  }
  return false;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readText(file, fallback = null) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return fallback;
  }
}

function writeText(file, text) {
  // Atomic via temp+rename: a concurrent shell edit (or crash) can never leave
  // a torn keep.txt/state.json behind (#13).
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function getMode() {
  try {
    return JSON.parse(readText(MODE_FILE, "{}")).mode || "enforce";
  } catch {
    return "enforce";
  }
}

function appendLog(file, record) {
  try {
    ensureDir(path.dirname(file));
    fs.appendFileSync(file, JSON.stringify(record) + "\n");
  } catch {}
}

function fmtCount(n) {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(Math.round(n));
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m${String(s).padStart(2, "0")}s`;
  if (m > 0) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

function collapse(text, max = 160) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

function contentText(content) {
  return (content || [])
    .filter((p) => p && p.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
}

function blocksFrom(messages) {
  const blocks = [];
  let current = null;
  const leading = [];
  for (const m of messages || []) {
    if (m && m.role === "user") {
      if (current) blocks.push(current);
      current = { messages: [m] };
    } else if (current) {
      current.messages.push(m);
    } else {
      leading.push(m);
    }
  }
  if (current) blocks.push(current);
  if (leading.length) {
    if (blocks.length) blocks[0].messages.unshift(...leading);
    else blocks.push({ messages: leading });
  }
  return blocks.map((b, i) => ({ ...b, index: i + 1 }));
}

// Stable turn IDs (#9): positional tN ids silently changed meaning after
// OpenCode compaction reassembled the message list. Instead, fingerprint each
// block by its FIRST message (the user prompt, which does not change as the
// turn grows) and remember fingerprint->id in state.json, so surviving turns
// keep their id across compaction. Identical prompts in one session get an
// occurrence suffix. Legacy positional state migrates by position.
function blockFingerprint(block) {
  const first = block.messages?.[0] || {};
  return crypto.createHash("sha256").update(JSON.stringify(first)).digest("hex").slice(0, 16);
}
function assignStableIds(blocks, state) {
  const ids = state && typeof state.ids === "object" && state.ids ? state.ids : {};
  let next = Number(state?.next) || 1;
  if (!state?.ids && Array.isArray(state?.known) && state.known.length && blocks.length) {
    blocks.forEach((b, i) => { if (state.known[i]) ids[blockFingerprint(b)] = state.known[i]; });
    next = Math.max(next, blocks.length + 1);
  }
  const usedThisCall = new Set();
  const occ = new Map();
  for (const b of blocks) {
    const fp0 = blockFingerprint(b);
    const n = (occ.get(fp0) || 0) + 1; occ.set(fp0, n);
    const fp = n > 1 ? `${fp0}#${n}` : fp0;
    let id = ids[fp];
    if (!id || usedThisCall.has(id)) {
      do { id = `t${next++}`; } while (usedThisCall.has(id) || Object.values(ids).includes(id));
      ids[fp] = id;
    }
    b.id = id; usedThisCall.add(id);
  }
  for (const [fp, id] of Object.entries(ids)) if (!usedThisCall.has(id)) delete ids[fp];
  return { ids, next };
}
function partKey(block, partIndex) { return `${block.id}/p${partIndex}`; }
function blockParts(block) {
  const out = []; let idx = 0;
  for (const m of block.messages || []) for (const part of m.content || []) out.push({ key: partKey(block, idx++), part });
  return out;
}
function isSubstantiveNotes(notes) {
  const body = String(notes || "").split(/\r?\n/)
    .filter((l) => { const t = l.trim(); return t && !/^#\s*Working notes\s*$/.test(t) && !t.startsWith("#"); })
    .join("\n").trim();
  return body.length > 0;
}

function summarizeBlock(block) {
  const firstUser = block.messages.find((m) => m && m.role === "user");
  const userText = contentText(firstUser?.content);
  let assistantText = "";
  const tools = new Set();
  let chars = 0;
  for (const m of block.messages) {
    chars += JSON.stringify(m.content || "").length;
    for (const p of m.content || []) {
      if ((p?.type === "tool-call" || p?.type === "tool-result") && p.name) tools.add(p.name);
      if (m.role === "assistant" && p?.type === "text" && typeof p.text === "string" && p.text.trim()) {
        assistantText = p.text;
      }
    }
  }
  return {
    userText: collapse(userText, 160),
    assistantText: collapse(assistantText, 120),
    tools: [...tools],
    approxTokens: Math.max(1, Math.round(chars / 4)),
  };
}

function parseKeep(raw) {
  const lines = String(raw || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const keep = [];
  const bad = [];
  const droppedParts = [];
  for (const line of lines) {
    if (line.startsWith("#")) continue;
    const drop = line.match(/^drop\s+(t\d+\/p\d+)$/);
    if (drop) { droppedParts.push(drop[1]); continue; }
    const token = line.split(/\s+/)[0];
    if (/^t\d+$/.test(token)) keep.push(token);
    else bad.push(line);
  }
  return { keep, bad, droppedParts };
}

function renderKeep(keepSet, allIds, droppedParts = []) {
  const lines = [
    "# Keep these turn IDs. Delete a line to drop that whole turn from the next request.",
    "# Turns are re-added automatically when they are new; the current turn is always kept.",
    "# Sub-turn: add 'drop tN/pM' (part keys listed in turns.md) to drop one part, e.g. a large tool result, keeping the rest of the turn.",
  ];
  for (const id of allIds) if (keepSet.has(id)) lines.push(id);
  for (const k of droppedParts) lines.push(`drop ${k}`);
  return lines.join("\n") + "\n";
}

function renderTurns(blocks, keepSet, protectedSet = new Set()) {
  const lines = [
    "# Context turns. Read this to see what is in context; edit keep.txt to drop a turn ID.",
    "# kept* = current turn (always kept).",
  ];
  for (const b of blocks) {
    const info = summarizeBlock(b);
    const isCurrent = b.index === blocks.length;
    let status = keepSet.has(b.id) ? (isCurrent ? "kept*" : "kept") : "dropped";
    if (protectedSet.has(b.id) && keepSet.has(b.id)) status += " (protected)";
    const parts = [
      `- [${status}] ${b.id}`,
      `~${info.approxTokens} tok`,
      `user: "${info.userText || ""}"`,
    ];
    if (info.tools.length) parts.push(`tools: ${info.tools.join(",")}`);
    if (info.assistantText) parts.push(`assistant: "${info.assistantText}"`);
    const bigParts = blockParts(b).filter(({ part }) => JSON.stringify(part || "").length > 400)
      .map(({ key, part }) => `${key}(${part.type || "part"},~${Math.round(JSON.stringify(part).length / 4)}tok)`);
    if (bigParts.length) parts.push(`droppable parts: ${bigParts.join(" ")}`);
    lines.push(parts.join(" · "));
  }
  return lines.join("\n") + "\n";
}

function normalizeTokens(tokens) {
  const t = tokens || {};
  const cache = t.cache || {};
  return {
    input: Number(t.input) || 0,
    output: Number(t.output) || 0,
    reasoning: Number(t.reasoning) || 0,
    cacheRead: Number(cache.read) || 0,
    cacheWrite: Number(cache.write) || 0,
  };
}

function totalTokens(t) {
  return t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;
}

async function getModelCost(ctx, ref, cache) {
  if (!ref) return null;
  const key = `${ref.providerID}/${ref.id}`;
  if (cache.has(key)) return cache.get(key);
  let result = null;
  try {
    const out = await ctx.model.list();
    const list = out?.data || out || [];
    const info = Array.isArray(list)
      ? list.find((m) => m && m.providerID === ref.providerID && (m.id === ref.id || m.modelID === ref.id))
      : null;
    const tier = Array.isArray(info?.cost) ? info.cost[0] : null;
    if (tier) {
      const inp = Number(tier.input) || 0;
      result = {
        input: inp,
        output: Number(tier.output) || 0,
        cacheRead: Number(tier.cache?.read ?? tier.cacheRead) || 0,
        // No catalog cache-write price -> price at input price (as documented
        // and as bench/bench.py does), never 0 (#3).
        cacheWrite: Number(tier.cache?.write ?? tier.cacheWrite) || inp,
      };
    }
  } catch {}
  cache.set(key, result);
  return result;
}

function estimateCost(cost, t) {
  if (!cost) return null;
  const dollars =
    (t.input * cost.input +
      (t.output + t.reasoning) * cost.output +
      t.cacheRead * cost.cacheRead +
      t.cacheWrite * cost.cacheWrite) /
    1_000_000;
  return Number.isFinite(dollars) ? dollars : null;
}

function parseStepTokens(t) {
  if (!t || typeof t !== "object") return null;
  const cache = t.cache || {};
  return {
    input: Number(t.input ?? t.inputTokens) || 0,
    output: Number(t.output ?? t.outputTokens) || 0,
    reasoning: Number(t.reasoning ?? t.reasoningTokens) || 0,
    cacheRead: Number(cache.read ?? t.cacheRead ?? t.cached) || 0,
    cacheWrite: Number(cache.write ?? t.cacheWrite) || 0,
  };
}
function normalizeModelRef(m) {
  if (!m) return null;
  if (typeof m === "string") return { id: m, providerID: undefined };
  const id = m.id || m.modelID || m.modelId;
  return id ? { providerID: m.providerID || m.provider, id } : null;
}

async function getSessionMessages(ctx, sessionID) {
  try {
    const out = await ctx.session.context({ sessionID });
    return Array.isArray(out) ? out : out?.data || [];
  } catch {
    return [];
  }
}

function emptyAgg() {
  return { first: Number.NaN, turn: 0, totalIn: 0, cached: 0, totalOut: 0,
    inputOnly: 0, cacheRead: 0, cacheWrite: 0, outputOnly: 0, reasoning: 0,
    recordedCost: 0, last: null, modelRef: null,
    unpriced: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    prevCreated: null, lastCreated: null };
}
function scanMeterMessages(agg, messages) {
  for (const m of messages) {
    const created = Number(m?.time?.created ?? m?.time?.finished);
    if (Number.isFinite(created) && created > 0 && (Number.isNaN(agg.first) || created < agg.first)) agg.first = created;
    const isAssistant = m && (m.type === "assistant" || (m.type === undefined && m.role === "assistant" && m.tokens));
    if (!isAssistant) continue;
    agg.turn += 1;
    const t = parseStepTokens(m.tokens);
    if (!t) continue;
    agg.totalIn += t.input + t.cacheRead + t.cacheWrite;
    agg.cached += t.cacheRead;
    agg.totalOut += t.output + t.reasoning;
    agg.inputOnly += t.input; agg.cacheRead += t.cacheRead; agg.cacheWrite += t.cacheWrite;
    agg.outputOnly += t.output; agg.reasoning += t.reasoning;
    const c = Number(m.cost) || 0;
    agg.recordedCost += c;
    if (c === 0) { // unpriced portion: estimate only this slice (#3 partial pricing)
      agg.unpriced.input += t.input; agg.unpriced.output += t.output; agg.unpriced.reasoning += t.reasoning;
      agg.unpriced.cacheRead += t.cacheRead; agg.unpriced.cacheWrite += t.cacheWrite;
    }
    agg.last = t;
    if (Number.isFinite(created) && created > 0) { agg.prevCreated = agg.lastCreated; agg.lastCreated = created; }
    const mr = normalizeModelRef(m.model);
    if (mr) agg.modelRef = mr;
  }
}
function meterFingerprint(messages) {
  if (!messages?.length) return "empty";
  try {
    const h = (x) => crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 12);
    return h(messages[0]) + ":" + h(messages[messages.length - 1]) + ":" + messages.length;
  } catch { return "len:" + messages.length; }
}

async function buildMeterFooter(ctx, sessionID, modelCache, meterCache) {
  const messages = await getSessionMessages(ctx, sessionID);
  // Incremental scan (#2): the meter used to rescan every message on every
  // tool call. History is append-only in practice; reuse the aggregate when
  // the prefix fingerprint matches and only scan the new tail. Any mismatch
  // (compaction, fork) falls back to a full rebuild.
  let agg = null;
  if (meterCache) {
    const hit = meterCache.get(sessionID);
    if (hit && hit.count <= messages.length && hit.fpPrefix === meterFingerprint(messages.slice(0, hit.count))) {
      agg = hit.agg;
      scanMeterMessages(agg, messages.slice(hit.count));
      hit.count = messages.length;
    }
  }
  if (!agg) {
    agg = emptyAgg();
    scanMeterMessages(agg, messages);
    if (meterCache) meterCache.set(sessionID, { count: messages.length, fpPrefix: meterFingerprint(messages), agg });
  }
  const context = agg.last ? agg.last.input + agg.last.cacheRead + agg.last.cacheWrite : 0;
  let cost = agg.recordedCost;
  let costNote = "";
  const hasUnpriced = agg.unpriced.input + agg.unpriced.output + agg.unpriced.cacheRead + agg.unpriced.cacheWrite > 0;
  if (agg.turn > 0 && hasUnpriced) {
    let modelRef = agg.modelRef;
    if (!modelRef) {
      try { const sj = await ctx.session.get({ sessionID }); modelRef = normalizeModelRef(sj?.model); } catch {}
    }
    const modelCost = await getModelCost(ctx, modelRef, modelCache);
    const est = estimateCost(modelCost, agg.unpriced);
    if (est !== null) { cost += est; costNote = " (est.)"; }
    else if (cost === 0) costNote = " (n/a)";
  }
  const elapsedMs = Number.isNaN(agg.first) ? 0 : Math.max(0, Date.now() - agg.first);
  const turnMs = agg.prevCreated != null && agg.lastCreated != null ? Math.max(0, agg.lastCreated - agg.prevCreated) : null;
  return (
    `[freehand] turn ${agg.turn} | context ${context} tokens | ` +
    `total in ${agg.totalIn} (cached ${agg.cached}) out ${agg.totalOut} | ` +
    `$${cost.toFixed(4)}${costNote} | turn ${turnMs == null ? "?" : fmtDuration(turnMs)} | ${fmtDuration(elapsedMs)} elapsed`
  );
}

const METER_LINE_RE = /\n?\[freehand\][^\n]*/g;
function stripMeterText(text) { return String(text).replace(METER_LINE_RE, ""); }

async function appendMeterToToolResult(ctx, event, modelCache, cfg, meterCache) {
  if (!event || !event.agent || !isManagedAgent(event.agent, cfg)) return;
  if (!resolveSettings(event.agent, cfg).meter) return;
  if (event.status !== "completed" || event.result === undefined) return;
  let line;
  try {
    line = await buildMeterFooter(ctx, event.sessionID, modelCache, meterCache);
  } catch (err) {
    line = `[freehand] meter failed: ${String(err)}`;
  }
  const res = event.result;
  // Shape-tolerant (#1/#6): documented replaceable result, but the exact
  // content shape is not fully specified in the docs excerpt. Handle the
  // known shapes, strip any prior meter footer first so footers can never
  // accumulate in persisted history, and log unknown shapes instead of
  // silently doing nothing.
  if (typeof res === "string") {
    event.result = stripMeterText(res).trimEnd() + "\n" + line;
  } else if (Array.isArray(res?.content)) {
    const content = res.content.map((part) => {
      if (part && part.type === "text" && typeof part.text === "string") {
        const cleaned = stripMeterText(part.text);
        return cleaned === part.text ? part : { ...part, text: cleaned };
      }
      return part;
    }).filter((part) => !(part && part.type === "text" && typeof part.text === "string" && part.text.trim() === ""));
    content.push({ type: "text", text: `\n${line}` });
    event.result = { ...res, content };
  } else if (typeof res?.content === "string") {
    event.result = { ...res, content: stripMeterText(res.content).trimEnd() + "\n" + line };
  } else {
    appendLog(METER_LOG, { ts: new Date().toISOString(), warning: "unknown tool-result shape; meter not appended", sessionID: String(event.sessionID || ""), agent: event.agent, tool: event.tool, resultKeys: res && typeof res === "object" ? Object.keys(res) : typeof res });
    return;
  }
  appendLog(METER_LOG, {
    ts: new Date().toISOString(),
    sessionID: String(event.sessionID || ""),
    agent: event.agent,
    tool: event.tool,
    id: event.id,
    line,
  });
}

function renderPrompt(rawPrompt, paths) {
  const source = typeof rawPrompt === "string" && rawPrompt.trim() ? rawPrompt : FALLBACK_PROMPT;
  return source
    .replaceAll("{notes_path}", paths.notes)
    .replaceAll("{turns_path}", paths.turns)
    .replaceAll("{keep_path}", paths.keep)
    .replaceAll("{session_dir}", paths.dir);
}

function logProbe(event, session) {
  const tools = event.tools || {};
  const textChars = (event.system || []).reduce((a, p) => a + (p?.text || "").length, 0);
  const toolChars = JSON.stringify(tools).length;
  const msgChars = (event.messages || []).reduce((a, m) => a + JSON.stringify(m.content || "").length, 0);
  appendLog(PROBE_LOG, {
    ts: new Date().toISOString(),
    sessionID: event.sessionID,
    agent: event.agent,
    model: event.model,
    systemCount: (event.system || []).length,
    system: (event.system || []).map((part) => {
      const meta = part?.metadata || {};
      const instr = meta?.experimental?.instructions;
      return {
        len: (part?.text || "").length,
        preview: (part?.text || "").slice(0, 100),
        metadataKeys: Object.keys(meta),
        instructions: Array.isArray(instr)
          ? instr.map((i) => ({ key: i?.key, len: (i?.text || "").length }))
          : undefined,
      };
    }),
    toolNames: Object.keys(tools),
    tools: Object.fromEntries(
      Object.entries(tools).map(([k, v]) => [
        k,
        { descLen: (v?.description || "").length, schemaLen: JSON.stringify(v?.input || {}).length },
      ]),
    ),
    messageCount: (event.messages || []).length,
    approxTokens: Math.round((textChars + toolChars + msgChars) / 4),
    sessionInfo: session
      ? { agent: session.agent, model: session.model, cost: session.cost, tokens: session.tokens, time: session.time }
      : null,
  });
}

function selectiveStripSystem(originalSystem, paths, settings, originalTools, warnings = []) {
  const offerExecute = settings.tools === "all" && originalTools && "execute" in originalTools;
  const offerSkill = settings.tools === "all" && originalTools && "skill" in originalTools;
  const droppedKeys = new Set();
  if (!offerSkill) droppedKeys.add("core/skill-guidance");
  if (!offerExecute) droppedKeys.add("core/codemode");
  if (settings.tools !== "all") droppedKeys.add("core/mcp-guidance");
  return originalSystem.map((part) => {
    if (!part || typeof part.text !== "string") return part;
    let text = part.text;
    let metadata = part.metadata;
    const entries = part.metadata?.experimental?.instructions;
    if (Array.isArray(entries)) {
      const kept = [];
      let changed = false;
      for (const entry of entries) {
        if (entry && droppedKeys.has(entry.key)) {
          // metadata.experimental.instructions is a documented copy that may
          // change (#4). Only drop the metadata entry when the exact text was
          // actually removed; otherwise keep it and warn, so metadata never
          // claims "removed" while the text is still sent.
          const et = typeof entry.text === "string" ? entry.text : "";
          if (!et.trim()) { changed = true; continue; }
          if (text.includes(et)) { text = text.replace(et, ""); changed = true; }
          else { kept.push(entry); warnings.push(`payload strip: entry ${entry.key} text not found verbatim in system part; left in place (experimental instructions shape may have changed).`); }
        } else {
          kept.push(entry);
        }
      }
      if (changed) {
        text = text.replace(/\n{3,}/g, "\n\n");
        metadata = {
          ...part.metadata,
          experimental: { ...(part.metadata.experimental || {}), instructions: kept },
        };
      }
    }
    if (/\{(notes_path|turns_path|keep_path|session_dir)\}/.test(text)) text = renderPrompt(text, paths);
    const out = { ...part, text };
    if (metadata) out.metadata = metadata;
    return out;
  });
}

function cloneSystemWithPlaceholders(originalSystem, paths) {
  return originalSystem.map((part) => {
    if (!part || typeof part.text !== "string") return part;
    let text = part.text;
    if (/\{(notes_path|turns_path|keep_path|session_dir)\}/.test(text)) text = renderPrompt(text, paths);
    return { ...part, text };
  });
}

const GOAL_MARKER_RE = /a goal is now active|\bresume goal\b|goal paused|paused goal|active goal|goal is now|objective below|<active_goal>|\bgoal objective\b/i;
function currentTurnText(blocks) {
  const last = blocks[blocks.length - 1];
  if (!last) return "";
  return last.messages.filter((m) => m && m.role === "user").map((m) => contentText(m.content)).join("\n");
}
function goalManagementText() {
  return (
    `<goal_management>\n` +
    `An objective/goal is active or has been resumed in this session. Ending your turn does not complete it.\n` +
    `- Verify the objective with tool evidence (tests, git status/log/remote, command output) before stopping; a claim without evidence does not count.\n` +
    `- If verification fails or is incomplete, keep working with tool calls instead of ending the turn.\n` +
    `- When verification passes, end with a reply that explicitly says the goal is complete and cites the evidence.\n` +
    `- After a pause/resume, re-check actual state (files, git, remote) — do not trust notes or memory alone.\n` +
    `- Chat text like "resume goal" does NOT resume a paused goal, and goals pause on server restart: use the goal tool (action=status/resume/pause/clear/set) to drive it, then end the turn so the reviewer can judge.\n` +
    `</goal_management>`
  );
}
function needsContextInstructions(originalSystem, paths) {
  const allText = originalSystem.map((part) => (part && typeof part.text === "string" ? part.text : "")).join("\n");
  return !(allText.includes("{notes_path}") || allText.includes(paths.notes));
}

async function enforce(ctx, event, settings) {
  const sessionID = String(event.sessionID || "unknown");
  const dir = path.join(SESSIONS_DIR, sessionID);
  ensureDir(dir);
  const paths = {
    dir,
    notes: path.join(dir, "notes.md"),
    turns: path.join(dir, "turns.md"),
    keep: path.join(dir, "keep.txt"),
    state: path.join(dir, "state.json"),
  };

  const originalSystem = Array.isArray(event.system) ? [...event.system] : [];
  const originalMessages = Array.isArray(event.messages) ? [...event.messages] : [];
  const originalTools = event.tools || {};
  const originalToolNames = Object.keys(originalTools);
  const blocks = blocksFrom(originalMessages);
  let allIds = blocks.map((b) => b.id);
  let currentId = allIds[allIds.length - 1];
  let protectedIds = new Set(blocks.filter(blockProtected).map((b) => b.id));

  const warnings = [];
  let notes = "";
  let keepSet = new Set(allIds);
  let droppedIds = [];
  let droppedPartSet = new Set();
  let outgoingMessages = originalMessages;

  if (settings.prune) {
    notes = readText(paths.notes);
    if (notes === null) {
      notes = "# Working notes\n\n";
      writeText(paths.notes, notes);
    }

    let state = {};
    try {
      state = JSON.parse(readText(paths.state, "{}"));
    } catch {}
    // Stable ids (#9) must be assigned before any keep.txt interpretation.
    const assigned = assignStableIds(blocks, state);
    state.ids = assigned.ids; state.next = assigned.next;
    allIds = blocks.map((b) => b.id);
    currentId = allIds[allIds.length - 1];
    protectedIds = new Set(blocks.filter(blockProtected).map((b) => b.id));
    keepSet = new Set(allIds);
    const known = new Set(Array.isArray(state.known) ? state.known.filter((x) => typeof x === "string") : []);
    let initialKeepSet = null;
    const rawKeep = readText(paths.keep);
    let writeKeep = false;

    if (rawKeep === null) {
      keepSet = new Set(allIds);
      writeKeep = true;
      for (const id of allIds) known.add(id);
    } else {
      const parsed = parseKeep(rawKeep);
      if (parsed.bad.length > 0) {
        keepSet = new Set(allIds);
        warnings.push(
          `keep.txt has unrecognized lines (${parsed.bad.slice(0, 3).join(" | ")}); all turns kept for this call. Use one turn ID per line or delete the bad lines.`,
        );
        for (const id of allIds) known.add(id);
      } else {
        initialKeepSet = new Set(parsed.keep.filter((id) => allIds.includes(id)));
        if (parsed.droppedParts?.length) droppedPartSet = new Set(parsed.droppedParts);
        const validKeep = new Set(parsed.keep.filter((id) => allIds.includes(id)));
        if (known.size === 0) {
          for (const id of allIds) known.add(id);
        }
        let addedNew = false;
        for (const id of allIds) {
          if (!known.has(id)) {
            known.add(id);
            validKeep.add(id);
            addedNew = true;
          }
        }
        keepSet = validKeep;
        if (addedNew) writeKeep = true;
      }
    }

    // Race merge (#13): the model edits keep.txt via shell while we hold a
    // read-modify-write cycle. Re-read just before writing; lines the model
    // deleted after our first read win (except current/protected, re-added
    // below). Writes themselves are atomic (writeText temp+rename).
    if (writeKeep && rawKeep !== null && initialKeepSet) {
      const reread = readText(paths.keep);
      if (reread !== null && reread !== rawKeep) {
        const reparsed = parseKeep(reread);
        if (!reparsed.bad.length) {
          const modelKeep = new Set(reparsed.keep.filter((id) => allIds.includes(id)));
          for (const id of initialKeepSet) if (!modelKeep.has(id)) keepSet.delete(id);
          if (reparsed.droppedParts?.length) droppedPartSet = new Set(reparsed.droppedParts);
        }
      }
    }
    // The current turn and protected blocks (compaction summaries, system and
    // subagent-notice messages) are always kept.
    for (const id of [currentId, ...protectedIds]) {
      if (id && !keepSet.has(id)) {
        keepSet.add(id);
        writeKeep = true;
      }
    }
    if (writeKeep) writeText(paths.keep, renderKeep(keepSet, allIds, [...droppedPartSet].filter((k) => allIds.includes(String(k).split("/")[0]))));
    writeText(paths.turns, renderTurns(blocks, keepSet, protectedIds));
    writeText(
      paths.state,
      JSON.stringify({ known: [...known], ids: state.ids || {}, next: state.next || 1, updated: new Date().toISOString() }, null, 2) + "\n",
    );

    droppedIds = allIds.filter((id) => !keepSet.has(id));
    outgoingMessages = blocks.filter((b) => keepSet.has(b.id)).flatMap((b) => {
      if (!droppedPartSet.size) return b.messages;
      // Sub-turn pruning (#11): drop individual parts by key, clone messages
      // so stored history objects are never mutated.
      let idx = 0;
      return b.messages.map((m) => {
        const content = (m.content || []).filter(() => !droppedPartSet.has(partKey(b, idx++)));
        if (content.length === 0) return null;
        return content.length === (m.content || []).length ? m : { ...m, content };
      }).filter(Boolean);
    });
  }

  // --- system parts ---
  const newSystem = settings.stripPayload
    ? selectiveStripSystem(originalSystem, paths, settings, originalTools, warnings)
    : cloneSystemWithPlaceholders(originalSystem, paths);
  // Empty/header-only notes cost tokens every call for no benefit (#12).
  if (settings.prune && isSubstantiveNotes(notes)) {
    newSystem.push({ type: "text", text: `<context_notes path="${paths.notes}">\n${notes}\n</context_notes>` });
  }
  if (settings.prune && needsContextInstructions(originalSystem, paths)) {
    newSystem.push({
      type: "text",
      text:
        `<context_management>\n` +
        `Your context is model-managed for this session.\n` +
        `- Working notes: ${paths.notes} — record findings, decisions, and compact summaries here via shell; they are injected every turn.\n` +
        `- Turn index: ${paths.turns}\n` +
        `- Keep manifest: ${paths.keep} — one turn ID per line; delete a line to drop that whole turn from future requests. The current turn is always kept. Sub-turn: 'drop tN/pM' (keys in turns.md) drops one part only.\n` +
        `</context_management>`,
    });
  }
  const goalText = currentTurnText(blocks);
  const goalDetected = GOAL_MARKER_RE.test(goalText);
  if (goalDetected) newSystem.push({ type: "text", text: goalManagementText() });
  for (const warning of [...new Set(warnings)]) {
    newSystem.push({ type: "text", text: `<context_warning>${warning}</context_warning>` });
  }

  // --- mutations ---
  const tools = event.tools;
  if (settings.tools !== "all" && tools && typeof tools === "object") {
    const allowed = allowedToolsFor(settings);
    for (const key of Object.keys(tools)) {
      if (!allowed.includes(key)) delete tools[key];
    }
  }
  if (Array.isArray(event.messages)) {
    event.messages.splice(0, event.messages.length, ...outgoingMessages);
  } else {
    event.messages = outgoingMessages;
  }
  if (Array.isArray(event.system)) {
    event.system.splice(0, event.system.length, ...newSystem);
  } else {
    event.system = newSystem;
  }

  const turn = blocks.length || 1;
  appendLog(ENFORCE_LOG, {
    ts: new Date().toISOString(),
    sessionID,
    agent: event.agent,
    turn,
    keep: [...keepSet],
    dropped: droppedIds,
    droppedParts: [...droppedPartSet],
    goalDetected,
    protected: [...protectedIds],
    messageCountBefore: originalMessages.length,
    messageCountAfter: outgoingMessages.length,
    toolNamesBefore: originalToolNames,
    toolNamesAfter: Object.keys(event.tools || {}),
    systemPartsBefore: originalSystem.length,
    systemPartsAfter: newSystem.length,
    warnings,
    toolMode: settings.tools,
    stripPayload: settings.stripPayload,
    prune: settings.prune,
    meter: settings.meter,
    approxAfterTokens: Math.round(
      ((event.system || []).reduce((a, p) => a + (p?.text || "").length, 0) +
        JSON.stringify(event.tools || {}).length +
        (event.messages || []).reduce((a, m) => a + JSON.stringify(m.content || "").length, 0)) /
        4,
    ),
    approxBeforeTokens: Math.round(
      (originalSystem.reduce((a, p) => a + (p?.text || "").length, 0) +
        JSON.stringify(originalTools).length +
        originalMessages.reduce((a, m) => a + JSON.stringify(m.content || "").length, 0)) /
        4,
    ),
  });
}


const goalResumeAttempts = new Set();
// Auto-resume (#goal-support): goals pause automatically on server restart
// (boot mismatch) and the judge only runs while status==="active", so a
// system-paused goal can never complete by itself — chat text does not
// dispatch /goal. When a goal turn arrives, ask the goal command for status
// (empty text throws "<status>: <objective>\n<reason>"); if paused for a
// SYSTEM reason (restart/overflow/no-verdict/stalls/max rounds — anything
// except a deliberate user pause), resume via the same command. Once per
// current-turn fingerprint, so per-step context calls do not loop.
async function maybeAutoResumeGoal(ctx, event) {
  if (!ctx.session || typeof ctx.session.command !== "function" || !event.sessionID) return;
  const blocks = blocksFrom(Array.isArray(event.messages) ? event.messages : []);
  const text = currentTurnText(blocks);
  if (!GOAL_MARKER_RE.test(text)) return;
  const fp = blockFingerprint(blocks[blocks.length - 1] || { messages: [] });
  const key = `${event.sessionID}:${fp}`;
  if (goalResumeAttempts.has(key)) return;
  if (goalResumeAttempts.size >= 500) goalResumeAttempts.delete(goalResumeAttempts.values().next().value);
  goalResumeAttempts.add(key);
  let statusText = "";
  try { await ctx.session.command({ sessionID: event.sessionID, name: "goal", text: "" }); return; }
  catch (err) { statusText = String(err && err.message ? err.message : err); }
  const m = statusText.match(/^Goal (active|paused|achieved):[\s\S]*?(?:\n([\s\S]*))?$/);
  if (!m || m[1] !== "paused") return;
  const reason = (m[2] || "").trim();
  // Whitelist transient SYSTEM reasons only. Max-rounds/stall pauses mean the
  // goal is genuinely stuck — auto-resuming them every turn would loop. A
  // deliberate user pause is likewise never overridden.
  if (!/restart|overflow|no usable verdict|stopped after an error|too large/i.test(reason)) {
    appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), sessionID: event.sessionID, goalAutoResume: "skipped-nontransient-pause", reason });
    return;
  }
  try {
    await ctx.session.command({ sessionID: event.sessionID, name: "goal", text: "resume" });
    appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), sessionID: event.sessionID, goalAutoResume: "resumed", reason });
  } catch (err) {
    appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), sessionID: event.sessionID, goalAutoResume: "failed", reason, error: String(err && err.message ? err.message : err) });
  }
}
async function runGoalCommand(ctx, input, context) {
  if (getMode() === "off") return "freehand plugin disabled (mode.json off); goal tool unavailable. Use /goal in the TUI.";
  if (getMode() === "probe") return "goal tool disabled in probe mode (log-only, no mutation). Use /goal in the TUI.";
  const sessionID = context?.sessionID || context?.sessionId || input?.sessionID;
  if (!sessionID) return "goal tool: no sessionID available from tool context; ask the user to run /goal resume (or pause/clear) in the TUI.";
  const action = String(input?.action || "").toLowerCase();
  if (action === "set" && !String(input?.objective || "").trim())
    return "goal set: objective is required. Usage: goal action=set objective=<objective>.";
  if (action === "set" && ["pause", "resume", "clear"].includes(String(input.objective).trim().toLowerCase()))
    return "goal set: objective must not be exactly a reserved action word (pause|resume|clear) — the /goal command would parse it as that action.";
  const text = action === "set" ? String(input.objective).trim() : action === "status" ? "" : action;
  if (!["status", "resume", "pause", "clear", "set"].includes(action)) return `goal tool: unknown action ${JSON.stringify(action)}; use status|resume|pause|clear|set.`;
  try {
    await ctx.session.command({ sessionID, name: "goal", text });
    return action === "status" ? "goal status: command accepted." : `goal ${action}: done.`;
  } catch (err) {
    // The /goal command reports status/usage by throwing (e.g. empty text ->
    // "Goal paused: <objective>\n<reason>"); surface that text as the result.
    return `goal ${action}: ${String(err && err.message ? err.message : err)}`;
  }
}
function registrationKey(settings) {
  return JSON.stringify({ tools: settings.tools, subagents: settings.subagents, guard: settings.guard });
}
function buildFreehandPermissions(settings) {
  if (settings.tools === "all") return [{ action: "*", resource: "*", effect: "allow" }];
  const custom = Array.isArray(settings.tools) ? new Set(settings.tools) : null;
  const perms = [{ action: "*", resource: "*", effect: "deny" }];
  if (custom) {
    for (const tool of custom) {
      if (tool === "shell" || tool === "goal" || tool === "subagent") continue;
      perms.push({ action: tool, resource: "*", effect: "allow" });
    }
  }
  if (!custom || custom.has("shell")) {
    perms.push({ action: "shell", resource: "*", effect: "allow" });
    // Destructive-command denies (#23): last matching rule wins, and the shell
    // resource is the scanner command string, so these patterns (placed AFTER
    // the broad allow) block catastrophic commands at the permission layer.
    // The before-hooks below are defense in depth; FREEHAND_GUARD=off disables.
    if (settings.guard) {
      for (const resource of CATASTROPHIC_PATTERNS) perms.push({ action: "shell", resource, effect: "deny" });
    }
  }
  perms.push({ action: "goal", resource: "*", effect: "allow" });
  // No external_directory rule (#26): OpenCode's default already allows it.
  // Subagent resource is the target agent ID (#25): allowlist, not "*".
  if (settings.tools === "shellsub" || (custom && custom.has("subagent"))) {
    for (const target of settings.subagents) perms.push({ action: "subagent", resource: target, effect: "allow" });
  }
  return perms;
}
function guardDisabled() { return process.env.FREEHAND_GUARD === "off"; }
function assertCommandAllowed(command) {
  if (guardDisabled()) return;
  const hit = catastrophicReason(command);
  if (hit) throw new Error(`[freehand guard] blocked catastrophic shell command ${JSON.stringify(hit)}. This is a safety guard (permission deny + before-hook); run it manually if you really mean it, or set FREEHAND_GUARD=off.`);
}

export default {
  id: "freehand-context",
  async setup(ctx) {
    const modelCache = new Map();
    const meterCache = new Map();
    const getCfg = () => resolvePluginConfig(ctx.options);
    const registrations = [];
    let registeredKey = null;
    // Agent registration (#5/#7/#16): compute settings INSIDE the transform
    // callback. Transforms are replayed in registration order onto a fresh
    // value on reload(), so the callback must be cheap and repeatable, and
    // it re-reads live config on every replay. Failure is loud: a swallowed
    // error left the plugin running with no freehand agent at all.
    if (!ctx.agent || typeof ctx.agent.transform !== "function") {
      const err = new Error("freehand-context: ctx.agent.transform unavailable; cannot register the freehand agent. OpenCode V2 plugin API required.");
      appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), error: String(err.stack || err), agentRegistration: true });
      throw err;
    }
    try {
      const promptTemplate = loadPromptTemplate();
      const reg = await ctx.agent.transform((editor) => {
        const fh = resolveSettings("freehand", getCfg());
        registeredKey = registrationKey(fh);
        editor.update("freehand", (agent) => {
          agent.description =
            "Freehand-style autonomous coding agent — shell only, model-managed context, in-context meter.";
          agent.mode = "primary";
          agent.system = promptTemplate;
          agent.permissions = buildFreehandPermissions(fh);
        });
      });
      registrations.push(reg);
      // The transform callback normally runs during registration; if this
      // runtime defers it, seed the key so the first context call can still
      // detect a registration-relevant config change.
      if (registeredKey === null) registeredKey = registrationKey(resolveSettings("freehand", getCfg()));
    } catch (err) {
      appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), error: String(err && err.stack ? err.stack : err), agentRegistration: true });
      throw new Error(`freehand-context: agent registration failed: ${String(err && err.message ? err.message : err)}`, { cause: err });
    }

    // Goal tool (#goal-support): direct (non-codemode) tool wrapping the
    // built-in /goal command via ctx.session.command. There is no other
    // programmatic path: chat text does not dispatch commands, the goal RPC
    // is get-only, goal storage is namespaced to the goal plugin, and the
    // HTTP API requires auth the shell does not have.
    try {
      if (ctx.tool && typeof ctx.tool.transform === "function") {
        registrations.push(await ctx.tool.transform((editor) => {
          editor.add({
            name: "goal",
            description: "Inspect or drive this session's framework goal (the /goal command): status, resume a paused goal, pause, clear, or set a new objective. Chat text does not resume goals; this tool does.",
            options: { codemode: false },
            input: {
              type: "object",
              properties: {
                action: { type: "string", enum: ["status", "resume", "pause", "clear", "set"] },
                objective: { type: "string" },
              },
              required: ["action"],
              additionalProperties: false,
            },
            execute: async (input, context) => ({ content: await runGoalCommand(ctx, input, context) }),
          });
        }));
      }
    } catch (err) {
      appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), warning: `goal tool registration failed: ${String(err && err.message ? err.message : err)}` });
    }

    const maybeReloadAgent = async (agent) => {
      // Live config (#16/#18): the context hook re-reads config every call,
      // but the registered agent's permissions only change when transforms
      // replay. Detect a registration-relevant change and reload() once.
      if (agent !== "freehand" || typeof ctx.agent.reload !== "function") return;
      try {
        const key = registrationKey(resolveSettings("freehand", getCfg()));
        if (registeredKey !== null && key !== registeredKey) {
          registeredKey = key;
          appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), warning: "freehand registration settings changed; reloading agent transforms", registrationKey: key });
          await ctx.agent.reload();
        }
      } catch (err) {
        appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), warning: `agent reload failed: ${String(err && err.message ? err.message : err)}` });
      }
    };

    registrations.push(await ctx.session.hook("context", async (event) => {
      try {
        const mode = getMode();
        if (mode === "off") return;
        const cfg = getCfg();
        if (!isManagedAgent(event.agent, cfg)) return;
        await maybeReloadAgent(event.agent);
        let session = null;
        try {
          session = await ctx.session.get({ sessionID: event.sessionID });
        } catch {}
        if (mode === "probe") {
          logProbe(event, session);
          return;
        }
        // After probe: probe is log-only and must never mutate goal state.
        await maybeAutoResumeGoal(ctx, event);
        await enforce(ctx, event, resolveSettings(event.agent, cfg));
      } catch (err) {
        appendLog(ENFORCE_LOG, {
          ts: new Date().toISOString(),
          error: String(err && err.stack ? err.stack : err),
          sessionID: event?.sessionID,
          agent: event?.agent,
        });
      }
    }));

    // Guard, tool layer (#23): agent-scoped, respects per-agent guard setting.
    try {
      registrations.push(await ctx.tool.hook("execute.before", async (event) => {
        if (guardDisabled() || getMode() === "off") return;
        if (!event || event.tool !== "shell") return;
        const cfg = getCfg();
        if (event.agent && !isManagedAgent(event.agent, cfg)) return;
        if (event.agent && !resolveSettings(event.agent, cfg).guard) return;
        const command = event.input?.command ?? event.input?.cmd ?? event.args?.command ?? event.command;
        assertCommandAllowed(command);
      }));
    } catch (err) {
      appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), warning: `execute.before guard registration failed: ${String(err && err.message ? err.message : err)}` });
    }

    // Guard, shell layer (#23): ctx.shell create.before carries no agent, so
    // this applies the catastrophic-only baseline to every shell execution,
    // and scrubs env vars explicitly listed in guardScrubEnv config.
    try {
      if (ctx.shell && typeof ctx.shell.hook === "function") {
        registrations.push(await ctx.shell.hook("create.before", async (event) => {
          if (guardDisabled() || getMode() === "off") return;
          assertCommandAllowed(event?.command);
          const cfg = getCfg();
          for (const key of cfg.guardScrubEnv || []) if (event?.env) delete event.env[key];
        }));
      }
    } catch (err) {
      appendLog(ENFORCE_LOG, { ts: new Date().toISOString(), warning: `shell create.before guard registration failed: ${String(err && err.message ? err.message : err)}` });
    }

    registrations.push(await ctx.tool.hook("execute.after", async (event) => {
      try {
        const mode = getMode();
        if (mode === "off" || mode === "probe") return;
        await appendMeterToToolResult(ctx, event, modelCache, getCfg(), meterCache);
      } catch (err) {
        appendLog(ENFORCE_LOG, {
          ts: new Date().toISOString(),
          error: String(err && err.stack ? err.stack : err),
          sessionID: event?.sessionID,
          agent: event?.agent,
        });
      }
    }));

    // Synchronous cleanup (#8): the docs do not state that an async cleanup
    // return is awaited, so start every dispose synchronously and attach a
    // catch handler instead of returning a promise.
    return () => {
      for (const reg of registrations) {
        try { const r = reg?.dispose?.(); if (r && typeof r.catch === "function") r.catch(() => {}); } catch {}
      }
    };
  },
};
