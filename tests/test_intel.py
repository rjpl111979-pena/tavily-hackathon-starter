import json
from types import SimpleNamespace

from miami_ready import crisis, intel


class FakeTavily:
    def search(self, query, include_domains, **kw):
        return {"results": [{"title": "t", "url": f"https://{include_domains[0]}/page", "content": "c"}]}


class FakeClaude:
    def __init__(self, briefs):
        self.messages = SimpleNamespace(create=lambda **kw: SimpleNamespace(
            content=[SimpleNamespace(type="text", text="```json\n" + json.dumps({"briefs": briefs}) + "\n```")]))


def test_run_once_keeps_only_real_urls_and_actions_with_a_source():
    briefs = [
        {"module": "vias", "finding": "Bridge closed", "actionable": True, "action": "Warn drivers",
         "source_url": "https://floridasturnpike.com/page"},
        {"module": "energia", "finding": "Outages", "actionable": True, "action": "Tell people",
         "source_url": "https://invented.example/x"},
        {"module": "nope", "finding": "x", "actionable": False, "action": "", "source_url": ""},
    ]
    out = intel.run_once(None, tavily=FakeTavily(), client=FakeClaude(briefs))
    assert set(out) == {"vias", "energia"}
    assert out["vias"]["action"] == "Warn drivers"
    assert out["energia"]["source_url"] == "" and out["energia"]["action"] == ""  # invented URL dropped


def test_actionable_brief_becomes_inbox_item_linking_the_source(monkeypatch):
    monkeypatch.setattr(intel, "BRIEFS", {"vias": {"module": "vias", "finding": "Bridge closed", "action": "Warn drivers",
                                                   "source_url": "https://fdot.gov/x", "key": "k1"}})
    items = crisis.proposals({"airports": {}, "flights": {}, "alerts": []})
    item = next(i for i in items if i["module"] == "vias")
    assert item["href"] == "https://fdot.gov/x" and "fdot.gov" in item["detail"]
