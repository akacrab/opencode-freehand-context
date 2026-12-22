# opencode-freehand-context

FreeHand-style agent for [OpenCode](https://opencode.ai) V2: a plugin-registered
`freehand` agent with a ~200-word descriptive prompt (adapted from Microsoft's
[FreeHand](https://github.com/microsoft/FreeHand), MIT), a single `shell` tool by default (opt-in
`shellsub` adds delegation to allowlisted subagents only), model-managed context
(notes + turn/sub-turn pruning), a destructive-command guard, and a per-tool-result
cost/context meter.

## Install

Copy or clone this into your OpenCode plugins directory:

```sh
git clone <this-repo> ~/opencode-freehand-context
ln -s ~/opencode-freehand-context/plugins/freehand-context ~/.config/opencode/plugins/freehand-context
# or simply copy plugins/freehand-context/ into ~/.config/opencode/plugins/
# or per-project: symlink/copy it into <project>/.opencode/plugins/
```

Then pick the **freehand** agent in OpenCode (or set `"default_agent": "freehand"`),
and choose any model in the picker — the agent does not pin a model. Optionally pin
one in your config, e.g. `"agents": {"freehand": {"model": "opencode-go/deepseek-v4.1-flash#high"}}`.
Important: config-defined `freehand` fields win over the plugin's registered fields
(measured), so define **only** `model` there — duplicating prompt/permissions in
config overrides the plugin's shell-only default and guard patterns.

By default the agent gets `shell` only (FreeHand-faithful single tool). To also
delegate, set `"shellsub"` — the registered permissions then allow only the
`researcher` and `explore` subagents by target ID (configurable via
`perAgent.freehand.subagents`), never any subagent; note a delegated child runs
with its own permissions, so `shellsub` is a convenience allowlist, not a sandbox
boundary. To enable all tools, pass the plugin option
`{"package": "./plugins/freehand-context", "options": {"tools": "all"}}`
(or set env `FREEHAND_TOOLS=all`). For a custom allowlist, pass an array of tool
names, e.g. `perAgent.freehand.tools = ["shell", "edit", "read", "subagent"]`
(`goal` is always included; `subagent` uses the same allowlisted targets; MCP and
unlisted tools such as `grep`/`glob` are stripped). Invalid `tools` values from any
source are ignored with a logged warning, never silently forced to a mode.

The meter, notes/pruning, and payload-stripping features can be enabled per agent:
set `agents` (default `["freehand"]`) plus `features`/`perAgent` in the plugin
options or in `~/.local/share/opencode/freehand/config.json`, e.g.
`{"agents": ["freehand", "researcher", "yolo"]}` — yolo/build then get meter+prune
without payload stripping, researcher gets all features with all tools. See
`AGENTS.md` ("Generalization") for resolution order and defaults.

Requires OpenCode with the V2 plugin API (tested on 2.6.3). Per-session working files
are created under `~/.local/share/opencode/freehand/sessions/<sessionID>/`
(`notes.md`, `keep.txt`, `turns.md`) — outside your repos. Turn IDs in `keep.txt`
are stable across compaction (fingerprinted, stored in `state.json`); `drop tN/pM`
lines prune a single part. Header-only `notes.md` is not injected.

Compaction: the plugin does not (and cannot) disable OpenCode's framework
compaction. To get FreeHand's overflow-only fallback, set in your config:
`"compaction": {"buffer": 16384, "background": false}` (see `examples/`).

## Tests

```sh
HOME=$(mktemp -d) node --test tests/freehand-context.test.mjs
```

## Design & evidence

See `AGENTS.md` (architecture, learnings, how to test) and
`plugins/freehand-context/BENCHMARKS.md` (measured results: payload reduction,
model/effort/tool A/B benchmarks, verdicts). Tested on OpenCode 2.6.3.

> Partial guard, no sandbox: permission deny rules plus `execute.before` /
> `shell create.before` hooks block catastrophic commands (privilege escalation,
> filesystem destruction, force-push, pipe-to-shell) unless `FREEHAND_GUARD=off`
> (or `mode.json` is `off`). Everything else still runs with your permissions.
> There is no folder-trust gate: OpenCode auto-loads project instructions, so use
> a clean/disabled-project-config profile for untrusted repos, and a
> container/VM for untrusted code.

## License

MIT. The agent prompt is adapted from Microsoft FreeHand (MIT) — see `LICENSE`.
