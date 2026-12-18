import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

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

const BUILTIN_AGENT_DEFAULTS = {
  freehand: { meter: true, prune: true, stripPayload: true, tools: "shellsub" },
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
  const tools = opts.tools || fileCfg.tools || process.env.FREEHAND_TOOLS;
  return { agents, features, perAgent, tools: ["all", "shell", "shellsub"].includes(tools) ? tools : undefined };
}

function resolveSettings(agent, cfg) {
  const s = {
    ...(BUILTIN_AGENT_DEFAULTS[agent] || DEFAULT_SETTINGS),
    ...cfg.features,
    ...(cfg.perAgent[agent] || {}),
  };
  if (cfg.tools) s.tools = cfg.tools;
  if (cfg.perAgent[agent] && cfg.perAgent[agent].tools) s.tools = cfg.perAgent[agent].tools;
  if (process.env.FREEHAND_TOOLS)
    s.tools = ["all", "shellsub"].includes(process.env.FREEHAND_TOOLS) ? process.env.FREEHAND_TOOLS : "shell";
  s.meter = s.meter !== false;
  s.prune = s.prune !== false;
  s.stripPayload = s.stripPayload === true;
  if (s.tools !== "all" && s.tools !== "shellsub") s.tools = "shell";
  return s;
}

function isManagedAgent(agent, cfg) {
  return cfg.agents.includes(agent) || cfg.agents.includes("*");
}

function blockProtected(block) {
  for (const m of block.messages || []) {
    if (m.role === "system") return true;
    if (/^<(subagent|background-result)\b/.test(contentText(m.content).trimStart())) return true;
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
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, text);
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
  return blocks.map((b, i) => ({ ...b, id: `t${i + 1}`, index: i + 1 }));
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
  for (const line of lines) {
    if (line.startsWith("#")) continue;
    const token = line.split(/\s+/)[0];
    if (/^t\d+$/.test(token)) keep.push(token);
    else bad.push(line);
  }
  return { keep, bad };
}

function renderKeep(keepSet, allIds) {
  const lines = [
    "# Keep these turn IDs. Delete a line to drop that whole turn from the next request.",
    "# Turns are re-added automatically when they are new; the current turn is always kept.",
  ];
  for (const id of allIds) if (keepSet.has(id)) lines.push(id);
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
      result = {
        input: Number(tier.input) || 0,
        output: Number(tier.output) || 0,
        cacheRead: Number(tier.cache?.read) || 0,
        cacheWrite: Number(tier.cache?.write) || 0,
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
  if (!t) return null;
  const cache = t.cache || {};
  return {
    input: Number(t.input) || 0,
    output: Number(t.output) || 0,
    reasoning: Number(t.reasoning) || 0,
    cacheRead: Number(cache.read) || 0,
    cacheWrite: Number(cache.write) || 0,
  };
}

async function getSessionMessages(ctx, sessionID) {
  try {
    const out = await ctx.session.context({ sessionID });
    return Array.isArray(out) ? out : out?.data || [];
  } catch {
    return [];
  }
}

async function buildMeterFooter(ctx, sessionID, modelCache) {
  const messages = await getSessionMessages(ctx, sessionID);
  let first = Number.NaN;
  let turn = 0;
  let totalIn = 0;
  let cached = 0;
  let totalOut = 0;
  let inputOnly = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let outputOnly = 0;
  let reasoning = 0;
  let recordedCost = 0;
  let last = null;
  let modelRef = null;

  for (const m of messages) {
    const created = Number(m?.time?.created);
    if (Number.isFinite(created) && created > 0 && (Number.isNaN(first) || created < first)) first = created;
    if (!m || m.type !== "assistant") continue;
    turn += 1;
    const t = parseStepTokens(m.tokens);
    if (!t) continue;
    totalIn += t.input + t.cacheRead + t.cacheWrite;
    cached += t.cacheRead;
    totalOut += t.output + t.reasoning;
    inputOnly += t.input;
    cacheRead += t.cacheRead;
    cacheWrite += t.cacheWrite;
    outputOnly += t.output;
    reasoning += t.reasoning;
    recordedCost += Number(m.cost) || 0;
    last = t;
    if (m.model && m.model.id) modelRef = m.model;
  }

  const context = last ? last.input + last.cacheRead + last.cacheWrite : 0;
  let cost = recordedCost;
  let costNote = "";
  if (turn > 0 && cost === 0 && last) {
    if (!modelRef) {
      try {
        const s = await ctx.session.get({ sessionID });
        if (s?.model) modelRef = s.model;
      } catch {}
    }
    const modelCost = await getModelCost(ctx, modelRef, modelCache);
    const est = estimateCost(modelCost, {
      input: inputOnly,
      output: outputOnly,
      reasoning,
      cacheRead,
      cacheWrite,
    });
    if (est !== null) {
      cost = est;
      costNote = " (est.)";
    } else {
      costNote = " (n/a)";
    }
  }
  const elapsedMs = Number.isNaN(first) ? 0 : Math.max(0, Date.now() - first);
  return (
    `[freehand] turn ${turn} | context ${context} tokens | ` +
    `total in ${totalIn} (cached ${cached}) out ${totalOut} | ` +
    `$${cost.toFixed(4)}${costNote} | ${fmtDuration(elapsedMs)} elapsed`
  );
}

async function appendMeterToToolResult(ctx, event, modelCache, cfg) {
  if (!event || !isManagedAgent(event.agent, cfg)) return;
  if (!resolveSettings(event.agent, cfg).meter) return;
  if (event.status !== "completed" || event.result === undefined) return;
  if (!Array.isArray(event.result.content)) return;
  let line;
  try {
    line = await buildMeterFooter(ctx, event.sessionID, modelCache);
  } catch (err) {
    line = `[freehand] meter failed: ${String(err)}`;
  }
  const content = [...event.result.content];
  content.push({ type: "text", text: `\n${line}` });
  event.result = { ...event.result, content };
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

function selectiveStripSystem(originalSystem, paths, settings, originalTools) {
  const offerExecute = settings.tools === "all" && originalTools && "execute" in originalTools;
  const droppedKeys = new Set(["core/skill-guidance"]);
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
          changed = true;
          if (typeof entry.text === "string" && entry.text && text.includes(entry.text)) {
            text = text.replace(entry.text, "");
          }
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
    if (text.includes("{notes_path}") || text.includes("{session_dir}")) text = renderPrompt(text, paths);
    const out = { ...part, text };
    if (metadata) out.metadata = metadata;
    return out;
  });
}

function cloneSystemWithPlaceholders(originalSystem, paths) {
  return originalSystem.map((part) => {
    if (!part || typeof part.text !== "string") return part;
    let text = part.text;
    if (text.includes("{notes_path}") || text.includes("{session_dir}")) text = renderPrompt(text, paths);
    return { ...part, text };
  });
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
  const allIds = blocks.map((b) => b.id);
  const currentId = allIds[allIds.length - 1];
  const protectedIds = new Set(blocks.filter(blockProtected).map((b) => b.id));

  const warnings = [];
  let notes = "";
  let keepSet = new Set(allIds);
  let droppedIds = [];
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
    const known = new Set(Array.isArray(state.known) ? state.known.filter((x) => typeof x === "string") : []);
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

    // The current turn and protected blocks (compaction summaries, system and
    // subagent-notice messages) are always kept.
    for (const id of [currentId, ...protectedIds]) {
      if (id && !keepSet.has(id)) {
        keepSet.add(id);
        writeKeep = true;
      }
    }
    if (writeKeep) writeText(paths.keep, renderKeep(keepSet, allIds));
    writeText(paths.turns, renderTurns(blocks, keepSet, protectedIds));
    writeText(
      paths.state,
      JSON.stringify({ known: [...known], updated: new Date().toISOString() }, null, 2) + "\n",
    );

    droppedIds = allIds.filter((id) => !keepSet.has(id));
    outgoingMessages = blocks.filter((b) => keepSet.has(b.id)).flatMap((b) => b.messages);
  }

  // --- system parts ---
  const newSystem = settings.stripPayload
    ? selectiveStripSystem(originalSystem, paths, settings, originalTools)
    : cloneSystemWithPlaceholders(originalSystem, paths);
  if (settings.prune && notes.trim()) {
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
        `- Keep manifest: ${paths.keep} — one turn ID per line; delete a line to drop that whole turn from future requests. The current turn is always kept.\n` +
        `</context_management>`,
    });
  }
  for (const warning of warnings) {
    newSystem.push({ type: "text", text: `<context_warning>${warning}</context_warning>` });
  }

  // --- mutations ---
  const tools = event.tools;
  if (settings.tools !== "all" && tools && typeof tools === "object") {
    const allowed = settings.tools === "shellsub" ? ["shell", "subagent"] : ["shell"];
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


export default {
  id: "freehand-context",
  async setup(ctx) {
    const modelCache = new Map();
    const getCfg = () => resolvePluginConfig(ctx.options);
    const fhSettings = resolveSettings("freehand", getCfg());
    let agentRegistration = null;
    try {
      if (ctx.agent && typeof ctx.agent.transform === "function") {
        const promptTemplate = loadPromptTemplate();
        agentRegistration = await ctx.agent.transform((editor) => {
          editor.update("freehand", (agent) => {
            agent.description =
              "Freehand-style autonomous coding agent — shell only, model-managed context, in-context meter.";
            agent.mode = "primary";
            agent.system = promptTemplate;
            agent.permissions =
              fhSettings.tools === "all"
                ? [{ action: "*", resource: "*", effect: "allow" }]
                : [
                    { action: "*", resource: "*", effect: "deny" },
                    { action: "shell", resource: "*", effect: "allow" },
                    { action: "external_directory", resource: "*", effect: "allow" },
                    ...(fhSettings.tools === "shellsub"
                      ? [{ action: "subagent", resource: "*", effect: "allow" }]
                      : []),
                  ];
          });
        });
      }
    } catch (err) {
      appendLog(ENFORCE_LOG, {
        ts: new Date().toISOString(),
        error: String(err && err.stack ? err.stack : err),
        agentRegistration: true,
      });
    }
    const registration = await ctx.session.hook("context", async (event) => {
      try {
        const mode = getMode();
        if (mode === "off") return;
        const cfg = getCfg();
        if (!isManagedAgent(event.agent, cfg)) return;
        let session = null;
        try {
          session = await ctx.session.get({ sessionID: event.sessionID });
        } catch {}
        if (mode === "probe") {
          logProbe(event, session);
          return;
        }
        await enforce(ctx, event, resolveSettings(event.agent, cfg));
      } catch (err) {
        appendLog(ENFORCE_LOG, {
          ts: new Date().toISOString(),
          error: String(err && err.stack ? err.stack : err),
          sessionID: event?.sessionID,
          agent: event?.agent,
        });
      }
    });
    const meterRegistration = await ctx.tool.hook("execute.after", async (event) => {
      try {
        const mode = getMode();
        if (mode === "off" || mode === "probe") return;
        await appendMeterToToolResult(ctx, event, modelCache, getCfg());
      } catch (err) {
        appendLog(ENFORCE_LOG, {
          ts: new Date().toISOString(),
          error: String(err && err.stack ? err.stack : err),
          sessionID: event?.sessionID,
          agent: event?.agent,
        });
      }
    });
    return async () => {
      try {
        await agentRegistration?.dispose();
      } catch {}
      try {
        await registration.dispose();
      } catch {}
      try {
        await meterRegistration.dispose();
      } catch {}
    };
  },
};
