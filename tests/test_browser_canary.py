"""The live page runs a JavaScript port of the canary and the bucketing (docs/canary-core.js).
These tests feed the same users and the same scored requests to both and expect the same decisions."""
import json
import pathlib
import shutil
import subprocess

import numpy as np
import pytest

from flags.canary import Canary, evidence, naive_p
from flags.core import Flag, bucket

PORT = pathlib.Path(__file__).resolve().parents[1] / "docs" / "canary-core.js"
DATA = PORT.with_name("data.json")
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="needs Node.js")
SMALL = {"stages": [1, 5, 25, 50], "stage_requests": 4000}


def port(script, payload):
    code = f"import * as port from {json.dumps(PORT.as_uri())};\nimport fs from 'node:fs';\nconst input = JSON.parse(fs.readFileSync(0, 'utf8'));\nconsole.log(JSON.stringify((() => {{ {script} }})()));"
    out = subprocess.run([NODE, "--input-type=module", "-e", code], input=json.dumps(payload), capture_output=True, text=True, timeout=60, check=False)
    assert out.returncode == 0, out.stderr[-1500:]
    return json.loads(out.stdout)


def test_users_land_in_the_same_buckets_and_get_the_same_version():
    users = [f"u{i}" for i in range(3000)] + ["", "umer", "Zoë", "عمر", "a" * 200, "user:with:colons", "🙂"]
    assert port("return input.map((u) => port.bucket('answer-model', u));", users) == [bucket("answer-model", u) for u in users]
    rules = [{"if": {"user": ["qa"]}, "serve": "candidate"}, {"if": {"plan": "enterprise"}, "serve": "control"}]
    cases = [(u, a, p, on) for u in ("qa", "umer", "u7") for a in ({}, {"plan": "enterprise"}, {"plan": "free"}) for p in range(4) for on in (True, False)]
    js = port("return input.cases.map(([u, a, p, on]) => port.evaluate({ name: 'f', enabled: on, rules: input.rules }, u, a, [1, 5, 25, 50][p]));", {"cases": cases, "rules": rules})
    for (u, a, p, on), got in zip(cases, js, strict=True):
        flag = Flag("f", {"control": {}, "candidate": {}}, "control", "candidate", rules=rules, enabled=on)
        flag.canary.stage = p
        assert tuple(got) == flag.evaluate(u, a), (u, a, p, on)


def test_the_evidence_matches_to_six_digits():
    rng = np.random.default_rng(3)
    counts = []
    for _ in range(400):
        n0, n1 = rng.integers(5, 60_000), rng.integers(5, 20_000)
        s0, s1 = rng.binomial(n0, rng.uniform(0.02, 0.98)), rng.binomial(n1, rng.uniform(0.02, 0.98))
        counts.append([[int(n0), int(s0), int(s0)], [int(n1), int(s1), int(s1)]])
    js = port("return input.map((c) => { const e = port.evidence(c, 0.02); return [e.llr, e.p, e.d]; });", counts)
    llr, d = evidence(np.array(counts), tolerance=0.02)
    p, _ = naive_p(np.array(counts), tolerance=0.02)
    for i, (a, b, c) in enumerate(js):
        assert (-np.inf if a is None else a) == pytest.approx(llr[i], rel=1e-6, abs=2e-6)
        assert b == pytest.approx(p[i], rel=2e-6, abs=1e-12) and c == pytest.approx(d[i], abs=1e-12)


@pytest.mark.parametrize("method", ["always_valid", "naive"])
def test_the_same_requests_lead_to_the_same_decision_at_the_same_moment(method):
    pairs = json.loads(DATA.read_text())["pairs"]
    runs = port("""return input.pairs.flatMap((p) => [1, 2].map((seed) => {
      const buckets = Array.from({ length: 2000 }, (_, i) => port.bucket('answer-model', `u${i}`)), next = port.traffic(p.tasks, buckets, seed), sent = [];
      const c = new port.Canary({ ...input.cfg, segments: p.tasks.map((t) => t.task) });
      while (c.state === 'running') { const q = next(), arm = q.bucket < c.percent * 100 ? 1 : 0, score = arm ? q.now : q.old; sent.push([arm, score, q.task]); c.record(arm, score, q.task); }
      return { sent, segments: c.segments, state: c.state, seen: c.seen, log: c.log };
    }));""", {"pairs": pairs, "cfg": {**SMALL, "method": method}})
    ended = set()
    for r in runs:
        c = Canary(**SMALL, method=method, segments=r["segments"])
        for arm, score, task in r["sent"]:
            c.record(arm, score, task)
        assert (c.state, c.seen, c.log) == (r["state"], r["seen"], r["log"])
        ended.add(c.state)
    assert "rolled_back" in ended and (method == "naive" or "promoted" in ended)
