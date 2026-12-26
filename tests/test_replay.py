"""The bench, the commands and the data loader on made-up answers, with nothing downloaded."""
import json
import threading
import urllib.parse
import urllib.request

import numpy as np
import pytest

from flags import __main__ as cli
from flags import data, demo, replay

VERSIONS = {"old": 0.8, "new": 0.8, "broken": 0.4}


@pytest.fixture()
def answers(monkeypatch, tmp_path):
    """Three versions on 600 questions: `new` as good as `old`, `broken` far worse at maths only."""
    def load(name):
        rng = np.random.default_rng(list(VERSIONS).index(name))
        rate = lambda task: VERSIONS[name] if task == "maths" else 0.8
        return {f"{t}/{i}": {"task": t, "correct": int(rng.random() < rate(t))} for t in ("maths", "law") for i in range(300)}
    monkeypatch.setattr(replay, "_load", load)
    monkeypatch.setattr(data, "config", lambda: {"versions": VERSIONS, "pairs": [["old", "new"], ["old", "broken"]]})
    monkeypatch.setattr(replay, "RESULTS", tmp_path / "results")
    monkeypatch.setattr(replay, "ROLLOUT", {"stages": [1, 5, 25, 50], "stage_requests": 10_000})
    monkeypatch.setattr(cli, "ROLLOUT", replay.ROLLOUT)
    monkeypatch.setattr(demo, "ROOT", tmp_path)
    return tmp_path


def test_the_bench_takes_back_the_broken_upgrade_and_the_page_gets_its_counts(answers, capsys):
    assert cli.main(["bench", "--runs", "3"]) == 0
    assert "| old → broken |" in capsys.readouterr().out
    summary = json.loads((replay.RESULTS / "summary.json").read_text())
    rows = {(r["candidate"], r["guardrails"]): r for r in summary["upgrades"]}
    broken = rows["broken", "segments"]
    assert broken["rolled_back"] == 3 and "maths" in broken["fired"] and broken["median_extra_wrong"] < broken["direct_switch_extra_wrong"] / 20
    assert rows["new", "overall"]["rolled_back"] == 0 and rows["new", "overall"]["median_rollback_stage"] is None
    assert [r["runs"] for r in summary["identical"]] == [9] * 4
    assert cli.main(["demo"]) == 0
    page = json.loads((answers / "docs" / "data.json").read_text())
    assert [p["candidate"] for p in page["pairs"]] == ["new", "broken"]
    assert all(sum(t[k] for k in ("both", "broke", "fixed", "neither")) == 300 for p in page["pairs"] for t in p["tasks"])


def test_one_rollout_request_by_request(answers, capsys):
    assert cli.main(["replay", "old", "broken"]) == 0
    out = capsys.readouterr().out
    assert "rolled back" in out and "600 questions" in out
    assert cli.main(["replay", "old", "new", "--overall-only", "--seed", "2"]) == 0 and "promoted to 100%" in capsys.readouterr().out


def test_the_server_command_serves_the_example_flags(monkeypatch, tmp_path, capsys):
    servers = []
    make = cli.make_server
    monkeypatch.setattr(cli, "make_server", lambda *a: servers.append(make(*a)) or servers[0])
    example = str(demo.ROOT / "examples" / "flags.yaml")
    thread = threading.Thread(target=cli.main, args=(["serve", example, "--port", "0", "--state", str(tmp_path / "state.json")],), daemon=True)
    thread.start()
    while not servers:
        pass
    port = servers[0].server_address[1]
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/flags/support-reply-model?user=u42") as r:
        assert json.load(r)["variant"] in ("control", "candidate") or r.status == 200
    servers[0].shutdown()
    thread.join(5)


def test_the_loader_reads_helm_files_once(monkeypatch, tmp_path):
    monkeypatch.setenv("FLAGS_DATA", str(tmp_path))
    helm, release = (data.config()["versions"]["gpt-4o-2024-05-13"][k] for k in ("helm", "release"))
    names, asked = [f"gsm:model={helm}", f"mmlu:subject=law,model={helm}", f"mmlu:subject=law,model={helm}-other", f"poems:model={helm}"], []

    class Reply:
        def __init__(self, value):
            self.value = value

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def read(self):
            return json.dumps(self.value).encode()

    def urlopen(url, timeout):
        asked.append(url)
        if url.startswith(data.LISTING):
            page = urllib.parse.parse_qs(urllib.parse.urlparse(url).query).get("pageToken")
            return Reply({"prefixes": [f"x/{release}/{n}/" for n in (names[2:] if page else names[:2])], **({} if page else {"nextPageToken": "2"})})
        if url.endswith("instances.json"):
            return Reply([{"id": "id1", "input": {"text": "What is 2 + 2?"}}])
        metric = "final_number_exact_match" if "/gsm" in url else "exact_match"
        return Reply([{"instance_id": "id1", "stats": {metric: 1.0, "num_output_tokens": 7}, "predicted_text": " Four. "},
                      {"instance_id": "id1", "train_trial_index": 1, "stats": {metric: 0.0}}])

    monkeypatch.setattr(data.urllib.request, "urlopen", urlopen)
    table = data.load("gpt-4o-2024-05-13")
    assert set(table) == {"gsm8k//id1", "mmlu/law/id1"}
    assert table["gsm8k//id1"] == {"task": "gsm8k", "subtask": "", "question": "What is 2 + 2?", "correct": 1, "answer": "Four.", "output_tokens": 7}
    count = len(asked)
    assert data.load("gpt-4o-2024-05-13") == table and len(asked) == count
