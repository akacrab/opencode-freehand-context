# AGENTS.md — opencode-freehand-context: learnings & test guide

Read this first when continuing work on the FreeHand adaptation.
Benchmark numbers live in `plugins/freehand-context/BENCHMARKS.md` (sections 1–7);
raw artifacts from the original runs are in
`~/.local/share/opencode/freehand/bench-max-1/` on the dev machine
(`bench.py`, sweep scripts, `results.jsonl` per sweep, `runs/<task>-<arm>/`).
Snapshots of the bench scripts are in `bench/` in this repo (they contain
dev-machine absolute paths — adjust `ROOT`/`PROFILES` when reusing elsewhere).

## What this is

A port of Microsoft FreeHand's harness design into OpenCode V2, as a **local plugin**
that also **registers its own agent**. FreeHand's rule: give the model a shell, its own
memory, and a meter; decide nothing else. Prior art checked before building:
`dolphin278/freehand-ports` (OpenCode port: agent config + `execute.after` meter +
isolation launcher; no editable context) and `hdavid407/opencode-freehand`
(runs real FreeHand over ACP inside OpenCode). Ours goes further on payload stripping
and adds turn-level context pruning, and registers the agent from the plugin so the
repo is self-contained.

## Architecture (plugins/freehand-context/server.js)

Plain-JS V2 server plugin (no build step), `Plugin` object id `freehand-context`.

1. **Agent registration** (`ctx.agent.transform` in `setup`): creates/updates agent
   `freehand` — description, `mode: "primary"`, `system` = contents of `prompt.md`
   (adapted Microsoft FreeHand prompt, MIT), permissions deny-all-then-allow-`shell` + `external_directory` + `subagent` (any subagent)
   by default (`"shellsub"` mode), or allow-all
   when tools option is `"all"`; pure `"shell"` mode keeps the old shell-only behavior.
   **Model is deliberately not set** — the agent inherits the session/picker model;
   pin a model in user config (`agents.freehand.model`) to override.
2. **Context hook** (`ctx.session.hook("context")`, scoped to managed agents — see
   "Generalization" below): selectively strips catalog guidance from the system parts
   when `stripPayload` is on (removes `core/skill-guidance` entries, plus
   `core/codemode`/`core/mcp-guidance` when those tools are not offered; everything else
   verbatim), substitutes per-session paths in the prompt, whitelists `tools` to
   `shell` only when the agent's resolved tools mode is `"shell"`, and filters
   `messages` by turn blocks kept in `keep.txt` when `prune` is on. Compaction-summary,
   system, and subagent-result blocks are protected from pruning. Changes affect only
   the outgoing call — stored history is intact.
3. **Meter hook** (`ctx.tool.hook("execute.after")`): appends one
   `[freehand] turn N | context … | total in … (cached …) out … | $… | … elapsed`
   text part to every completed tool result, computed from `ctx.session.context()`.
   Cost: reported session cost if >0, else estimated from catalog list prices
   (Go subscriptions report $0). Cache-write priced at input price (no list price).
4. **Generalization (per-agent features)**: hooks apply to agents listed in
   `agents` (plugin `options.agents`, or `agents` in
   `~/.local/share/opencode/freehand/config.json`, or env `FREEHAND_AGENTS=a,b`;
   default `["freehand"]`, `"*"` = all). Each managed agent resolves
   `{meter, prune, stripPayload, tools}` from built-in per-agent defaults →
   global `features`/`tools` → `perAgent[agent]` → env `FREEHAND_TOOLS`.
   Built-ins: freehand (all on, shell+subagent), researcher/explore (all on, all tools),
   everything else (meter+prune on, stripPayload off, all tools). When `prune` is on
   for an agent whose prompt doesn't mention the files, a short
   `<context_management>` instructions part is injected. Config file is re-read on
   every hook call (live), options are captured at setup. Agent registration (the
   `freehand` agent itself) is unchanged and always runs.
5. **Tools option**: `options.tools` in the plugins config entry, or env
   `FREEHAND_TOOLS` (`"shell"` = shell only, `"shellsub"` = shell+subagent (any subagent), `"all"` = everything). Freehand defaults to
   `"shellsub"` so it can delegate (e.g. to `researcher`) while staying minimal.
   Mode toggle file
   `~/.local/share/opencode/freehand/mode.json`: `enforce` (default) / `probe`
   (log-only, no mutation) / `off`. Applies to hooks; agent registration always runs.

Per-session files under `~/.local/share/opencode/freehand/sessions/<sessionID>/`
(outside repos, never committed): `notes.md` (model-written working memory, injected
every call), `keep.txt` (turn IDs to keep; delete a line to prune that turn from the
next request; current turn always kept; malformed manifest → keep-all + warning),
`turns.md` (plugin-generated index: status, user/assistant previews, tools, ~tokens),
`state.json` (internal: known turn IDs). Turn blocks are user-turn-atomic
(user msg + following assistant/tool msgs), so tool-call/result pairs never split.
Logs: `~/.local/share/opencode/freehand/enforce.log` (per call: keep/drop, toolMode,
approx tokens before/after), `meter.log`, `probe.log` (baseline capture).

## Current local installation (dev machine)

- Global plugin: `~/.config/opencode/plugins/freehand-context` is a **symlink** to
  `~/work/opencode-freehand-context/plugins/freehand-context` (this repo is the single
  source of truth; OpenCode auto-loads the symlinked dir). The clean profile's plugin
  dir is the same symlink. Edit files in the repo, never in a copy.
- Clean profile: `~/.config/opencode-freehand/` (only `freehand` agent + plugin symlink),
  launcher `~/.local/bin/opencode-freehand` (sets `OPENCODE_CONFIG_DIR`,
  empty `OPENCODE_TEST_HOME`, disables project/CLAUDE config, `--standalone --auto
  --agent freehand`).
- Global config `~/.config/opencode/opencode.json`: `agents.freehand` (prompt duplicated
  there, model pinned, kept so the DeepSeek pin and any user overrides apply on top of the
  plugin registration), `agents.yolo` = previous full-tool YOLO (comparison/default-off),
  `default_agent: "freehand"`, `compaction: {buffer: 16384, background: false}`,
  backup at `opencode.json.pre-freehand.bak`.
- **Pinned model: `opencode-go/deepseek-v4.1-flash#high`** (user decision 2026-12-18;
  `low` measured best but user was unsure — chose explicit `#high` over `default`
  because a pin can't silently drift). Both configs pinned.
- Throwaway test profiles (safe to delete): `~/.config/opencode-freehand-test/`
  (empty config + plugin; proved plugin-only agent registration),
  `~/.config/opencode-freehand-shelltest/`, `~/.config/opencode-freehand-alltest/`
  (tools A/B, `FREEHAND_TOOLS` env).

## Key findings (details in BENCHMARKS.md)

- **Payload**: global old-yolo first turn 15,910 tokens / 12 tools → freehand 3,640 / 1.
  Clean sandbox: yolo ~6.1K prefix vs freehand ~1.0–1.4K. The global stack (97-skill
  catalog, GodotPrompter session card, MCP guidance, Code Mode) is the tax the plugin removes.
- **Quality ties almost everywhere** on 5 exact-spec tasks (ping, csv totals, LRU bugfix,
  log analyzer, retry helper; hidden pytest grading). Only failure in the series:
  yolo+DeepSeek`default` on csv (cause not preserved).
- **Agent effect >> effort effect.** Freehand vs yolo (same model/effort/profile):
  3.5–5.7× fewer total input tokens, ~25–30% fewer model calls, ~half the estimated cost,
  slightly faster wall. Replicates across Muse and DeepSeek at every effort tested.
- **Muse Ember 1.1 ladder (freehand):** all efforts pass; minimal cheapest/fastest
  (271 reasoning tokens total — risky on ambiguous work), medium recommended daily,
  `default` ≈ `max` (not a savings setting).
- **DeepSeek V4.1 Flash 1214 ladder:** `low`≈`default` best measured; `max` slowest/most
  expensive under both agents, no quality gain. Reasoning spend tiny except at `max`.
- **Tools A/B (same freehand agent, `high`):** all-tools = 2.5× (Muse) to 4.5× (DeepSeek)
  input tokens, more calls; DeepSeek all-tools worse on every axis; Muse all-tools est.
  dollars slightly lower only because reasoning drops and its input is nearly free.
  Default stays shell-only.
- **Notes/pruning never triggered** in short benchmark runs (0 dropped turns; model left
  `notes.md` at its header) — consistent with dolphin278's 0/18 native-FreeHand transcript
  edits. Treat pruning as long-session insurance, not the source of short-task wins.
- External anchors: Microsoft FreeHand paper (arXiv:2612.02442) claims frontier-model wins
  reverse for weaker models; note its DeepSeek numbers predate the 1214 checkpoint
  (Terminal-Bench 4.1: 39.2 → 61.1 between 1017 and 1214 builds).

## How to test further

```sh
# Standalone proof: empty-config profile + plugin only (agent must come from plugin)
mkdir -p ~/.config/opencode-freehand-test/plugins/freehand-context
cp plugins/freehand-context/{server.js,package.json,prompt.md} ~/.config/opencode-freehand-test/plugins/freehand-context/
printf '{\n  "$schema": "https://opencode.ai/config.json"\n}\n' > ~/.config/opencode-freehand-test/opencode.json
env -u OPENCODE_CONFIG -u OPENCODE_CONFIG_CONTENT \
  OPENCODE_CONFIG_DIR="$HOME/.config/opencode-freehand-test" \
  OPENCODE_TEST_HOME="$(mktemp -d)" OPENCODE_DISABLE_PROJECT_CONFIG=1 \
  OPENCODE_CONFIG_PROJECT_DISABLE=1 OPENCODE_DISABLE_CLAUDE_CODE=1 \
  OPENCODE_DISABLE_AUTOUPDATE=1 \
  opencode run --standalone --auto --agent freehand -m opencode-go/deepseek-v4.1-flash \
  --format json "Use shell to run: echo OK. Then reply DONE"
# Evidence: ~/.local/share/opencode/freehand/enforce.log (agent/tools/error),
# meter.log footer, sessions/<id>/turns.md

# Benchmarks (adjust paths in bench/*.py first if not on the dev machine)
python3 bench/bench.py                  # Muse #max freehand vs yolo (5 tasks)
python3 bench/tools_ab.py               # shell vs all-tools at #high, both models
```

Notes for whoever re-runs: exclude `ping` when comparing effort ladders (prefix is
effort-independent); grade with `uv run --with pytest` (dev-machine pyenv Python has
no pytest — this bit us twice, plus a literal-`\n` bug in two hidden tests, both fixed);
work dirs are overwritten per cell, so copy `runs/` aside before re-running a sweep if
you need per-trial artifacts; 1 trial per cell — differences <~25% are noise.

## Caveats / open questions

- Shell-only + allow-all = FreeHand's no-sandbox posture (commands run as the user).
  The old YOLO `.bak` file had `ask` rules for `rm`/`sudo`/`git push --force` etc.;
  not re-added. If wanted, add them as harness permissions (zero prompt tokens).
- Context-size meter is calibrated from the previous call's actual usage; first call
  per session is uncalibrated (raw chars/4 estimate).
- `core/instructions` preservation relies on `metadata.experimental.instructions`
  (documented experimental). If that shape changes, project instructions may drop.
- Compaction interaction: global `buffer: 16384` makes framework compaction an
  overflow-only fallback; pruning is model-driven. Untested at very long sessions.
- Not yet measured: harder/ambiguous/multi-file tasks, multi-trial runs, long-session
  pruning value, Godot/trading-repo tasks, token cost at non-Go pricing.

## Next steps

1. Decide GitHub repo name/hosting; push this folder (nothing pushed yet as of writing).
2. Harder benchmark set + 3 trials/cell to separate efforts on quality.
3. Long-session test: force context growth, verify notes/prune loop and meter calibration.
4. Consider re-adding destructive-command `ask` guards for shell-only mode.
