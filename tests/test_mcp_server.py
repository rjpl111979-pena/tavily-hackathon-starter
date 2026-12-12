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
                     "search_official", "read_page", "ask_miami_ready"):
            self.assertIn(name, tools)
        self.assertEqual(resources, ["miami://sources"])
        self.assertEqual(prompts, ["miami_briefing"])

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


if __name__ == "__main__":
    unittest.main()
