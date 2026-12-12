"""Offline checks for the Miami Ready MCP server, using an in-process MCP client."""

import asyncio
import json
import unittest
from unittest import mock

from mcp import Client

from miami_ready import live, mcp_server

GROUND_STOP_XML = b"""<AIRPORT_STATUS_INFORMATION><Update_Time>Sat Dec 12 18:00:00 2026 GMT</Update_Time>
<Delay_type><Name>Ground Stops</Name><Ground_Stop_List><Program>
<ARPT>MIA</ARPT><Reason>thunderstorms</Reason><End_Time>3:15 PM EST</End_Time>
</Program></Ground_Stop_List></Delay_type></AIRPORT_STATUS_INFORMATION>"""


async def _run(fn):
    async with Client(mcp_server.mcp) as c:
        return await fn(c)


class McpServerTests(unittest.TestCase):
    def test_lists_tools_resources_prompts(self):
        async def go(c):
            return ([t.name for t in (await c.list_tools()).tools],
                    [str(r.uri) for r in (await c.list_resources()).resources],
                    [p.name for p in (await c.list_prompts()).prompts])
        tools, resources, prompts = asyncio.run(_run(go))
        for name in ("airport_status", "weather_alerts", "mia_weather", "mia_flights", "situation",
                     "changes_since", "crisis_office", "crisis_events", "mia_scene", "storm_simulation",
                     "approve_proposal", "search_official", "read_page", "ask_miami_ready"):
            self.assertIn(name, tools)
        self.assertEqual(sorted(resources), ["miami://services", "miami://sources"])
        self.assertEqual(sorted(prompts), ["crisis_review", "miami_briefing"])

    def test_airport_status_uses_faa_parser(self):
        with mock.patch.object(live, "_get", return_value=GROUND_STOP_XML):
            r = asyncio.run(_run(lambda c: c.call_tool("airport_status", {})))
        self.assertFalse(r.is_error)
        data = json.loads(r.content[0].text)
        self.assertEqual(data["board"]["MIA"]["status"], "GROUND STOP")
        self.assertIn("Miami International", data["spoken"])

    def test_missing_key_is_a_tool_error(self):
        with mock.patch.dict("os.environ", {"TAVILY_API_KEY": ""}):
            r = asyncio.run(_run(lambda c: c.call_tool("search_official", {"query": "x", "topic": "storms"})))
        self.assertTrue(r.is_error)
        self.assertIn("TAVILY_API_KEY", r.content[0].text)


    def test_storm_goes_through_the_running_server(self):
        calls = []

        def fake(path, body=None, timeout=30):
            calls.append((path, body))
            return {"ok": True, "on": bool(body and body.get("on"))}

        with mock.patch.object(mcp_server, "_api_sync", side_effect=fake):
            r = asyncio.run(_run(lambda c: c.call_tool("storm_simulation", {"action": "start"})))
        self.assertFalse(r.is_error)
        self.assertEqual(calls, [("/api/storm", {"on": True})])

    def test_changes_since_reports_last_id(self):
        state = {"interval": 60, "events": [{"id": 7, "text": "a"}, {"id": 9, "text": "b"}]}
        with mock.patch.object(mcp_server, "_api_sync", return_value=state):
            r = asyncio.run(_run(lambda c: c.call_tool("changes_since", {"since": 5})))
        data = json.loads(r.content[0].text)
        self.assertEqual((data["last_id"], data["count"]), (9, 2))

    def test_approve_is_off_unless_allowed(self):
        with mock.patch.dict("os.environ", {"MIAMI_READY_MCP_ALLOW_APPROVE": ""}), \
                mock.patch.object(mcp_server, "_api_sync") as api:
            r = asyncio.run(_run(lambda c: c.call_tool("approve_proposal", {"module": "web", "id": "x"})))
        self.assertTrue(r.is_error)
        api.assert_not_called()

    def test_situation_falls_back_to_direct_feeds(self):
        down = mcp_server.ToolError("not reachable")
        snap = {"t": 1, "errors": {}, "flights": {"departures": {"summary": {"delayed": 1}, "flights": [1, 2]}}}
        with mock.patch.object(mcp_server, "_api_sync", side_effect=down), \
                mock.patch.object(mcp_server.monitor, "snapshot", return_value=snap):
            r = asyncio.run(_run(lambda c: c.call_tool("situation", {})))
        data = json.loads(r.content[0].text)
        self.assertEqual(data["via"], "direct")
        self.assertNotIn("flights", data["flights"]["departures"])


if __name__ == "__main__":
    unittest.main()
