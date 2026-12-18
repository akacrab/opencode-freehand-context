import importlib.util, pathlib, json
spec = importlib.util.spec_from_file_location('bench', str(pathlib.Path.home()/".local/share/opencode/freehand/bench-max-1/bench.py"))
bench = importlib.util.module_from_spec(spec); spec.loader.exec_module(bench)
ROOT = pathlib.Path.home() / ".local/share/opencode/freehand/bench-max-1" / "effort-sweep"
ROOT.mkdir(parents=True, exist_ok=True)
bench.WORK = ROOT/"runs"
bench.RESULTS = ROOT/"results.jsonl"
bench.WORK.mkdir(parents=True, exist_ok=True)
import os
if bench.RESULTS.exists(): bench.RESULTS.unlink()
configs = [
    ("opencode-go/muse-ember-1.1#high", "freehand"),
    ("opencode-go/muse-ember-1.1", "freehand"),       # default variant
    ("opencode-go/muse-ember-1.1#high", "yolo"),
]
for model, arm in configs:
    bench.MODEL = model
    # run_arm stamps model from bench.MODEL; work dirs are task-arm (overwritten per config, fine)
    for task in ("csv","lru","logs","retry"):
        bench.run_arm(task, arm)
print("=== EFFORT SWEEP DONE ===")
for line in open(bench.RESULTS):
    r=json.loads(line)
    t=r['tokens']
    print(r['task'], r['arm'], r['model'].split('/')[-1], 'pass',r['passed'],'wall',r['wall_s'],'calls',r['model_calls'],'tools',sum(r['tool_calls'].values()),'fullIn',t['input']+t['cache_read']+t['cache_write'],'out',t['output'],'rea',t['reasoning'],'est',r['est_cost_usd'])
