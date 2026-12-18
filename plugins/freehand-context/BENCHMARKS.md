# Freehand plugin — benchmark findings

Date: 2026-12-18. Harness: local `freehand-context` plugin + agent definitions in
`~/.config/opencode/opencode.json` (global) and the isolated clean profile in
`~/.config/opencode-freehand/` (launcher: `~/.local/bin/opencode-freehand`).

This document records the experiments run while adapting Microsoft FreeHand
(https://github.com/microsoft/FreeHand) into OpenCode, and the conclusions drawn.
Raw artifacts: `~/.local/share/opencode/freehand/bench-max-1/` (`bench.py`,
`results.jsonl`, `runs/<task>-<arm>/run-stdout.jsonl`, plus per-sweep subdirectories).

## Method (clean-sandbox A/B)

- Two minimal config profiles differing **only in agent**: `freehand`
  (shell-only permissions, adapted FreeHand prompt, plugin-enforced payload/notes/meter)
  vs `yolo` (previous full-tool agent definition). Both profiles contain the same
  plugin code; the plugin scopes itself to `agent === "freehand"` and is a no-op for `yolo`.
- Each run: fresh task directory, empty `OPENCODE_TEST_HOME`, project config and
  `CLAUDE.md` discovery disabled, `opencode run --standalone --auto --agent <agent>
  -m <model> --format json`. No global plugins, MCP servers, skills, or
  `AGENTS.md` are loaded in either arm.
- Tasks (exact-spec, hidden-test graded after the agent finishes):
  `ping` control ("Reply with exactly: OK"), `csv` totals from scratch,
  `lru` recency bugfix, `logs` analyzer from scratch, `retry` helper to spec.
  Hidden pytest files are copied into the work dir only after the agent run ends.
- Metrics per run: pass/fail, wall time, model calls (step finishes), tool calls by name,
  first-step full input (input + cache read + cache write), total full input over all calls,
  output + reasoning tokens, reported cost (always $0 on OpenCode Go subscriptions) and an
  estimated cost at Go list prices (cache-write priced at input price; see per-model rates below).
- **Limitations:** 1 trial per cell, small/easy tasks (ceiling effect — almost everything
  passes), exact specs. Numbers support rejecting wasteful configurations and measuring
  structural token/call differences; they do not prove quality differences on hard,
  ambiguous work. Wall time has provider-latency noise at these task sizes.

## 1. Static prompt payload (drives everything below)

> **Staleness note (2026-12-18 fix round):** §1–2 payload numbers predate the
> selective-strip change (§8 says the freehand prefix rises slightly) and the
> later default change from `shellsub` to shell-only. Treat §1 as historical;
> §9 re-measures the current prefix.

| Setup | First-turn full input (tokens) | Tools sent |
|---|---:|---|
| Global config, old yolo (skills + MCP + Code Mode + GodotPrompter card) | 15,910 | 12 |
| Global config, freehand agent + plugin | 3,640 | 1 (`shell`) |
| Clean profile, yolo | ~6,038–6,231 | built-in toolset |
| Clean profile, freehand | ~1,041–1,371 | 1 (`shell`) |

The global-stack tax (skill catalog ~97 skills, session card, MCP guidance, Code Mode)
is ~3K+ tokens before turn 1 in addition to OpenCode's base additions. The plugin's
`context` hook rebuilds the system payload (FreeHand prompt + project instructions +
notes) and whitelists tools to `shell`; the `execute.after` hook appends the meter
footer to each completed tool result.

## 2. Muse Ember 1.1 — freehand vs yolo at `max` (5 tasks incl. ping)

Model: `opencode-go/muse-ember-1.1#max`. Est. prices: $0.07/M input, $0.002/M cache-read, $0.35/M output.

| Task | Arm | Pass | Wall | Calls | Tools | First full | Total full input | Out+reasoning | Est. |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| ping | freehand | ✅ | 3.6s | 1 | 0 | 1,209 | 1,209 | 13 | $0.0001 |
| ping | yolo | ✅ | 4.5s | 1 | 0 | 6,038 | 6,038 | 14 | $0.0002 |
| csv | freehand | ✅ | 13.6s | 5 | 4 | 1,307 | 15,098 | 2,267 | $0.0011 |
| csv | yolo | ✅ | 15.5s | 6 | 5 | 6,144 | 46,402 | 3,071 | $0.0017 |
| lru | freehand | ✅ | 12.8s | 5 | 4 | 1,371 | 16,376 | 2,515 | $0.0013 |
| lru | yolo | ✅ | 15.2s | 7 | 6 | 6,200 | 52,742 | 2,524 | $0.0014 |
| logs | freehand | ✅ | 10.2s | 5 | 4 | 1,355 | 13,547 | 1,556 | $0.0008 |
| logs | yolo | ✅ | 10.7s | 6 | 5 | 6,186 | 42,767 | 1,622 | $0.0008 |
| retry | freehand | ✅ | 15.4s | 5 | 4 | 1,366 | 14,563 | 3,006 | $0.0014 |
| retry | yolo | ✅ | 18.1s | 8 | 7 | 6,195 | 64,264 | 4,044 | $0.0019 |

Totals (incl. ping): freehand 5/5, 55.6s, 21 calls, 60,793 full-input tokens, ~$0.0048;
yolo 5/5, 64.0s, 28 calls, 212,213 tokens, ~$0.0060. First-turn prefix means:
freehand 1,322 vs yolo 6,153 tokens (−79%).

## 3. Muse Ember 1.1 — effort ladder (freehand agent, 4 coding tasks)

| Effort | Pass | Wall | Calls | Tools | Total full input | Reasoning | Est. |
|---|---:|---:|---:|---:|---:|---:|---:|
| max | 4/4 | 52.0s | 20 | 16 | 59,584 | 4,201 | $0.0047 |
| default | 4/4 | 52.4s | 19 | 15 | 59,254 | 5,228 | $0.0049 |
| high | 4/4 | 45.0s | 19 | 15 | 49,693 | 3,065 | $0.0038 |
| medium | 4/4 | 38.6s | 16 | 12 | 36,777 | 2,075 | $0.0032 |
| low | 4/4 | 38.2s | 16 | 12 | 36,175 | 1,574 | $0.0030 |
| minimal | 4/4 | 27.2s | 12 | 8 | 21,095 | 271 | $0.0018 |
| yolo @ max (ref) | 4/4 | 59.5s | 27 | 23 | 206,175 | 5,082 | $0.0058 |
| yolo @ high (ref) | 4/4 | 52.2s | 25 | 21 | 180,849 | 2,880 | $0.0048 |

Every effort passed everything. Calls and tokens fall monotonically down the ladder
(minimal batches work into fewer, larger shell commands: 12 calls / 8 tool calls total),
but minimal's reasoning budget is effectively zero (271 tokens across 4 tasks) — fine for
exact-spec chores, risky for ambiguous work. `default` matched `max` on total input
(59,254 vs 59,584) but actually had the *highest* reasoning spend (5,228 vs 4,201) —
"≈ max" in tokens, not in reasoning, and not a savings setting either way. Recommended daily setting for this
model: **medium** (low within noise); `high`/`max` per-session for hard tasks.

## 4. DeepSeek V4.1 Flash 1214 — freehand vs yolo per effort (4 coding tasks)

Model: `opencode-go/deepseek-v4.1-flash[#[low|high|max]]` (`default` = no variant suffix).
Est. prices (off-peak base): $0.15/M input, $0.003/M cache-read, $0.60/M output.

| Effort | Agent | Pass | Wall | Calls | Tools | Total full input | Reasoning | Est. |
|---|---|---|---:|---:|---:|---:|---:|---:|
| default | freehand | 4/4 | 71.1s | 15 | 11 | 27,113 | 528 | $0.0040 |
| default | yolo | 3/4 | 84.6s | 18 | 17 | 123,555 | 1,198 | $0.0077 |
| low | freehand | 4/4 | 55.9s | 13 | 9 | 21,964 | 504 | $0.0034 |
| low | yolo | 4/4 | 66.3s | 18 | 16 | 124,437 | 378 | $0.0071 |
| high | freehand | 4/4 | 63.3s | 15 | 11 | 25,546 | 427 | $0.0038 |
| high | yolo | 4/4 | 83.2s | 21 | 17 | 143,626 | 790 | $0.0065 |
| max | freehand | 4/4 | 89.3s | 14 | 10 | 27,724 | 1,558 | $0.0053 |
| max | yolo | 4/4 | 87.1s | 19 | 17 | 135,166 | 1,955 | $0.0086 |

Notes:

- Yolo at `default` failed the csv task in its single trial (2 of 3 hidden tests) — the
  only failure in the whole series. Its work directory was overwritten by later configs,
  so the exact cause was not preserved; treat as a yellow flag, not proof.
- At every effort, freehand processed 4.6–5.7× fewer input tokens than yolo, cost roughly
  half as much, and used fewer model/tool calls. The agent effect (~5× tokens) dwarfs the
  effort effect (~±25%, mostly latency noise) for this model: reasoning spend stays small
  (427–1,558 tokens per 4-task batch) except at `max`, which was slowest and most expensive
  under both agents with no quality gain.
- Recommended daily setting if staying on DeepSeek: **low** (`default` equivalent within noise).

## 5. Context management behavior

In all clean-sandbox freehand runs, the model never wrote to `notes.md` beyond its header
and never dropped a turn (0 dropped in every session directory): the tasks finish in
3–5 calls, far below any context pressure. This matches prior public results (native
FreeHand logs showed 0/18 transcript edits in dolphin278/freehand-ports' benchmark).
The notes/keep/pruning mechanism is therefore best understood as long-session insurance,
not the source of the short-task wins — those come from the small static prefix, single
tool, meter, and fewer steps.

## 6. Verdict

1. **Agent: freehand as default.** Quality tied with yolo everywhere except one yolo
   failure; efficiency wins replicate across the **6 paired comparisons** actually run
   (Muse Ember at max+high, DeepSeek at all four efforts; 10 freehand cells total,
   but not 10 independent A/B pairs): ~71–79% smaller first-turn input,
   ~3.5–5.7× fewer total input tokens, **17–29%** fewer model calls (DeepSeek
   `default` is 15 vs 18 = 17%; all other pairs 25–29%), modest wall-time advantage.
   The effect is structural, not model-specific.
2. **Effort:** Muse Ember → `medium` daily (`minimal` only for mechanical work,
   `high`/`max` per-session for hard tasks; avoid `default`). DeepSeek V4.1 Flash → `low`
   or `default` daily; avoid `max`.
3. **Keep `yolo` available** for work that needs the full toolset/MCP/skills stack;
   in the global config it costs ~15.9K first-turn tokens vs freehand's ~3.6K.

## Reproduce

```sh
cd ~/.local/share/opencode/freehand/bench-max-1
python3 bench.py                 # Muse #max, freehand vs yolo, 5 tasks
python3 effort_sweep.py          # Muse freehand high/default + yolo high
python3 effort_sweep2.py         # Muse freehand medium/low/minimal
python3 deepseek_sweep.py        # DeepSeek freehand default/low/high/max
python3 deepseek_yolo_sweep.py   # DeepSeek yolo default/low/high/max
```

Grading uses `uv run --with pytest` (the bench host Python has no pytest).
Results append to each sweep's `results.jsonl`; per-run JSON event logs are kept in
`runs/<task>-<arm>/run-stdout.jsonl` (overwritten when a sweep re-runs the same cell).

## 7. Tool restriction A/B — same freehand agent/prompt, tools toggled (effort `high`)

The plugin gained a `tools` option (`"shell"`/`"shellsub"`/`"all"` via config
`options.tools` or `FREEHAND_TOOLS=all`): with `"all"` the registered agent allows
every tool and the context hook does not whitelist tools down to `shell`; prompt,
notes/pruning, and meter behavior are unchanged. A/B in two clean test profiles
(configs define no agents; the agent comes from the plugin). Ping control:
Muse first-turn full input: shell 1213 vs all-tools 3926 tokens; DeepSeek first-turn full input: shell 1049 vs all-tools 3818 tokens.

| Model (`#high`) | Tools | Pass | Wall | Calls | Tool calls | Total full input | Reasoning | Est. |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Muse Ember 1.1 | shell only | 4/4 | 51.0s | 19 | 15 | 54,356 | 4,149 | $0.0045 |
| Muse Ember 1.1 | all tools | 4/4 | 49.2s | 26 | 23 | 133,291 | 2,553 | $0.0036 |
| DeepSeek V4.1 Flash | shell only | 4/4 | 64.6s | 15 | 11 | 26,909 | 480 | $0.0040 |
| DeepSeek V4.1 Flash | all tools | 4/4 | 87.2s | 24 | 23 | 121,405 | 980 | $0.0069 |
Event logs confirm the toggle: shell arm sends only `['shell']`; all-tools arm sends
the full 12-tool list (edit, glob, grep, question, read, shell, skill, subagent,
webfetch, websearch, write, execute).

Reading: quality ties everywhere (4/4 coding + ping in all four cells). All-tools costs
~2.5–4.5× the input tokens of shell-only (tool schemas plus read/edit round-trips).
For DeepSeek it is worse on every axis (also +73% est. cost, +60% calls, +35% wall).
For Muse the dollar estimate slightly favors all-tools (~$0.0036 vs ~$0.0045) only
because reasoning spend drops when the model acts through dedicated tools — input is
nearly free for this model — while calls still rise 19 → 26. Only effort `high` was
tested for coding tasks, so effort-dependence of the *coding* effect is **unknown**;
§9 adds ping-level payload measurements at other efforts (structural prefix effect
only, not task quality).

## 8. Generalization (per-agent features) + selective strip

Post-benchmark change, verified live (global install, then removed):
per-agent feature resolution (`meter`/`prune`/`stripPayload`/`tools` via plugin
options, `~/.local/share/opencode/freehand/config.json`, or `FREEHAND_AGENTS` env;
default managed set is still just `["freehand"]`), prune guards (compaction/system/
subagent-result blocks protected), injected `<context_management>` instructions for
agents whose prompts don't mention the notes files, and **selective** payload
stripping replacing the earlier full rebuild (removes skill-guidance, and
codemode/mcp-guidance only when those tools are not offered; date/environment/model
parts now kept — freehand prefix rises slightly vs §1–2 numbers).

Verification: with `{"agents": ["freehand", "researcher", "yolo"]}` in the config file,
a yolo parent delegating to researcher produced enforce entries
`yolo: stripPayload=false, tools=all` and `researcher: stripPayload=true, tools=all`,
meter footers on both agents' tool results, per-session notes/keep/turns files for
both sessions, and the correct delegated answer. Config removed afterwards; defaults
restored (freehand-only management).

## 8.1. Subagent delegation from freehand (`shellsub` mode) — HISTORICAL

At the time of the original generalization work, freehand's default tools mode
became `shellsub`: `shell` + `subagent` (any subagent). Superseded by the fix
round (§9): the default is now pure `"shell"`, and `shellsub` is opt-in with a
target allowlist (default `researcher`, `explore`) enforced in registration
permissions. Verified live at the time: a freehand parent launched
`researcher`, received its `<background-result>` turn (protected from pruning),
and relayed the correct file:line answer. Benchmarks in §2–7 used pure
shell-only; expect a small prefix increase from the subagent tool schema when
delegation is enabled.

## 9. Verification round (2026-12-18 fix round)

Driven by an external review (33 points). Safety snapshot `d67fb3e` was committed
and pushed before any fixes. Machine-readable numbers from this section:
`bench/verification-results-2026-12-18.json`. Scripts: `bench/ping_matrix.py`,
`bench/ablation_ping.py`, `bench/harder.py`; tests: `tests/freehand-context.test.mjs`.

**Unit/integration tests (mock V2 ctx): 14/14 pass** (at that stage; 17 after
§10 goal support, 20 after the researcher re-audit fixes below)
`HOME=$(mktemp -d) node --test tests/freehand-context.test.mjs`. Cover: shell-only
registration with guard deny patterns after the allow and no `external_directory`;
loud registration failure; live-config `agent.reload()` + subagent allowlist replay;
selective strip (skill-guidance kept when `skill` offered; unverified instruction
text kept + warned; `{turns_path}`-only substitution); header-only notes not
injected; stable turn IDs across simulated compaction + whole-turn drop; compaction
protection vs assistant-spoof droppability; sub-turn `drop tN/pM` pruning;
meter (cache-write at input price, partial-cost estimation, prior-footer stripping,
string/object result shapes, incremental scan, turn-elapsed label); guard
(tool + shell layers, safe/quoted commands pass, `FREEHAND_GUARD=off`); invalid
`FREEHAND_TOOLS` ignored; synchronous cleanup.

**Live verification (standalone `opencode run`, empty-config profile unless noted):**
- Plugin-only registration works (agent comes from the plugin in an empty profile);
  results below were produced by these runs.
- Guard: asking the agent to run a privilege-escalation command returned the
  `[freehand guard] blocked catastrophic shell command` error verbatim; the command
  did not execute. After removing the duplicate config permissions (below), the
  permission layer likewise returned `permission.rejected` for a deny-pattern
  command on the clean profile.
- **Transform order measured:** with a config-defined `freehand` (`system` marker),
  probe.log showed the *config* prompt, not the plugin's; and with config allow-all
  permissions, a plugin-deny-pattern command ran. Config-defined fields win over
  plugin transform fields. Local fix applied: `~/.config/opencode/opencode.json` and
  the clean profile now define only `agents.freehand.model` (backups `*.pre-fix33.bak`).
- Meter `turn … | … elapsed` format confirmed live in an interactive session.

**Ping matrix — tools × effort (Muse Ember 1.1, first-turn full input):**

| Profile | Tools | Effort | First full input |
|---|---|---:|---:|
| clean profile | shell | low | 1,372 |
| clean profile | all | low | 1,905 |
| clean profile | shell | max | 1,377 |
| clean profile | all | max | 1,908 |
| empty-conf-type profile | shell | low | 1,563 |
| empty-conf-type profile | all | low | 6,621 |

Reading: prefix is effort-independent (low ≈ max), confirming §7's structural
interpretation at ping level. Coding-task effort-dependence remains untested.
Note the empty-profile all-tools prefix (6,621) is *higher* than §7's 3,926: the
selective strip (post-§7) now keeps date/environment/skill-guidance text that the
old full rebuild dropped — a correctness-over-tokens trade, now measured both ways.

**Ablation pilot (empty profile, ping, low):** plugin enforce 1,408 vs mode-off
1,314 first-turn tokens (+94). Mode-off only disables hooks — registration
permissions (shell-only) still apply — so this isolates hook payload (notes/strip/
whitelist bookkeeping), not the tool restriction, which is permission-level.
Individual prompt/meter/strip ablations were not run; do not attribute the §2–§4
agent effect to any single component beyond tools+prefix jointly.

**Harder multi-file pilot (`bench/harder.py`, DeepSeek default, 2 trials/arm):**
two-file pricing/report bugfix (discount-before-tax, half-up rounding), hidden
pytest (4 tests) copied in after each run. Freehand 2/2 pass (3 calls, ~5.9K total
full input per run); yolo-clean 2/2 pass (6 calls, ~42.7K). Quality tied again;
structural token/call gap replicated on a multi-file task. Still exact-spec —
ambiguous-work quality and full 3-trial sweeps remain unmeasured, and no quality
claim beyond these trials is made.

**Still unverified / accepted risks:** whether provider `input` tokens already
include cache reads (possible meter `context` double-count; compare against
provider consoles); very-long-session live compaction behavior (simulated-compaction
test only); full 3-trial harder sweeps and per-feature ablations (harnesses in
`bench/`, pilots above only); token cost at non-Go pricing.

## 10. Goal completion support (2026-12-18, follow-up)

Problem observed live: a framework goal, verified complete by the agent, still
showed **"goal paused"** in the TUI. Root cause, from the session's stored goal
state (`kv` in `opencode.db`): `status: paused, rounds: 0, reason: "The server
restarted while the goal was active"`. The built-in goal plugin
(`opencode.goal`, found in the v2.6.3 binary) pauses active goals on server
restart (boot-id mismatch), and its judge only runs on idle while
`status === "active"` — so a restart-paused goal can never complete by itself.
Agent prose does not complete it (the judge wants conversation evidence), and
typing "resume goal" in chat does **not** resume it (only the `/goal` command,
via `session.command`, does; `opencode run "/goal resume"` also does not
dispatch, and the HTTP API requires auth (401)).

Fix — give the agent the command, plus safe auto-resume:
- `prompt.md` Goals paragraph: verify with tool evidence, keep working instead
  of ending the turn while unverified, state completion with evidence, re-check
  state after a resume, and use the goal tool for pause/resume (chat does not).
- Context hook injects `<goal_management>` on goal activation/resume turns.
- **Goal tool** (direct, `codemode: false`): `status|resume|pause|clear|set`,
  wrapping `ctx.session.command({name: "goal", ...})` (documented plugin-client
  parity). Registered via `ctx.tool.transform`; allowed in the tool whitelist
  and agent permissions for shell/shellsub modes.
- **Auto-resume:** on a goal turn, the hook asks the goal command for status;
  if paused for a *system* reason (restart/overflow/no-verdict/stalls/max
  rounds — anything except a deliberate "Paused by the user"), it resumes via
  the same command, once per turn fingerprint, logged as `goalAutoResume` in
  enforce.log. Deliberate user pauses are never overridden.

Verification: `tests/freehand-context.test.mjs` 17/17 (incl. goal-tool wrapping
and auto-resume policy). Live on throwaway sessions against the background
server, all through the agent's `goal` tool / chat: status surfaced; set ->
judge `done` -> `complete` (evidence-based reason); set+pause -> DB `paused`;
resume -> `complete`; and a restart-reason paused goal auto-resumed by an
ordinary chat "resume goal" message (enforce.log `goalAutoResume: resumed`)
and completed by the judge. Earlier §10 text (written before the binary/DB
inspection) claimed no goal API existed — superseded by the above: there is no
*plugin* goal API, but `ctx.session.command` dispatches the built-in command.

**Researcher re-audit (2026-12-18, same session, static review — its shell was
auto-rejected non-interactively, so it did not re-run tests itself):** all named
fix areas verified present and test-covered; local config cleanup confirmed;
one real regression found and fixed — auto-resume mutated goal state in
`probe` mode (documented log-only). Fixes applied with tests (now 20/20):
probe suppresses goal mutations (auto-resume runs after the probe return; goal
tool refuses in probe); auto-resume whitelists only transient system pause
reasons (restart/overflow/no-verdict/error/too-large — never user pauses or
max-rounds/stall stops, avoiding resume loops); attempt set bounded (500);
guard hardened (`bash -c` unwrap, split/long `rm` flags, `find <root> -delete`);
sub-turn drop removes now-empty messages instead of leaving `content: []`;
stale `drop` lines pruned on keep.txt rewrite; meter fingerprint also hashes
the last-scanned message; reserved-word objectives rejected by the goal tool.
Accepted residuals (documented, not blockers): the guard is still a partial
guard — sufficiently indirect invocations (e.g. `python3 -c` shelling out)
bypass pattern matching, by design (no sandbox); identical-duplicate prompts
with byte-identical first messages can swap occurrence IDs after compaction;
provider cache-read accounting remains unverified.
