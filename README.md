# opencode-freehand-context

FreeHand-style agent for [OpenCode](https://opencode.ai) V2: a plugin-registered
`freehand` agent with a ~200-word descriptive prompt (adapted from Microsoft's
[FreeHand](https://github.com/microsoft/FreeHand), MIT), a single `shell` tool,
model-managed context (notes + turn pruning), and a per-tool-result cost/context meter.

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

To enable all tools instead of shell-only, pass the plugin option
`{"package": "./plugins/freehand-context", "options": {"tools": "all"}}`
(or set env `FREEHAND_TOOLS=all`). Default is `"shell"`.

Requires OpenCode with the V2 plugin API (tested on 2.6.3). Per-session working files
are created under `~/.local/share/opencode/freehand/sessions/<sessionID>/`
(`notes.md`, `keep.txt`, `turns.md`) — outside your repos.

## Design & evidence

See `AGENTS.md` (architecture, learnings, how to test) and
`plugins/freehand-context/BENCHMARKS.md` (measured results: payload reduction,
model/effort/tool A/B benchmarks, verdicts). Tested on OpenCode 2.6.3.

> No sandbox: the agent's shell commands run with your permissions, like YOLO/FreeHand.
> Use a container/VM for untrusted code.

## License

MIT. The agent prompt is adapted from Microsoft FreeHand (MIT) — see `LICENSE`.
