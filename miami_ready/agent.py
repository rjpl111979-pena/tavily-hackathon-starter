"""Miami Ready: a Claude + Tavily agent for storms, outages, roads, shelters and MIA airport.

Same tool-calling loop as quickstart/claude.py, with tools scoped to official Miami sources
plus two live feeds (FAA airport status, NWS alerts).
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field

from anthropic import Anthropic
from tavily import TavilyClient

from miami_ready import live
from miami_ready.sources import TOPICS

DEFAULT_MODEL = "claude-sonnet-5-5"
MAX_TOOL_CHARS = 12_000  # keep each tool result small enough for the context window

SYSTEM_PROMPT = """Today is {today}. You are Miami Ready, an emergency information assistant for Miami-Dade County.

Rules:
- Answer in the same language the person writes in (English, Spanish, or Haitian Creole).
- Use only official sources: call the tools, never answer current conditions from memory.
- For anything about flights or Miami International Airport, call mia_airport_status first,
  then search the "airport" topic for advisories from the airport, FAA or TSA.
- For storms, heat or flooding, call weather_alerts first, then search official pages.
- Lead with what the person should do now. Then the facts, each with its source URL.
- If a tool result has "simulated": true, start your answer with "⚠️ SIMULATED DEMO DATA" and
  say that airport status is a simulation, not live FAA data.
- Say when information may be stale or when you could not confirm something.
- If there is danger to life, tell them to call 911.
"""

TOOLS = [
    {
        "name": "search_official",
        "description": "Search official Miami sources for one topic. Topics: "
        + "; ".join(f"{k} = {v['label']}" for k, v in TOPICS.items()),
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Concise search query."},
                "topic": {"type": "string", "enum": list(TOPICS)},
                "time_range": {
                    "type": "string",
                    "enum": ["day", "week", "month", "year"],
                    "description": "Recency filter. Use 'day' for anything happening now.",
                },
            },
            "required": ["query", "topic"],
        },
    },
    {
        "name": "read_page",
        "description": "Read the full content of official pages found by search_official (max 5 URLs).",
        "input_schema": {
            "type": "object",
            "properties": {"urls": {"type": "array", "items": {"type": "string"}}},
            "required": ["urls"],
        },
    },
    {
        "name": "mia_airport_status",
        "description": "Live FAA status for Miami International (MIA) and nearby FLL and PBI: "
        "delays, ground stops, ground delay programs and closures.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "weather_alerts",
        "description": "Active National Weather Service alerts for Miami-Dade County "
        "(hurricane, tropical storm, flood, heat advisories).",
        "input_schema": {"type": "object", "properties": {}},
    },
]


@dataclass
class Answer:
    text: str
    tool_calls: list[dict] = field(default_factory=list)
    seconds: float = 0.0


def _clip(result: dict) -> str:
    text = json.dumps(result, ensure_ascii=False, default=str)
    return text if len(text) <= MAX_TOOL_CHARS else text[:MAX_TOOL_CHARS] + "…[truncated]"


def run_tool(tavily: TavilyClient, name: str, args: dict) -> dict:
    if name == "search_official":
        topic = TOPICS[args["topic"]]
        kwargs = {
            "query": args["query"],
            "include_domains": topic["domains"],
            "search_depth": "advanced",
            "max_results": 5,
        }
        if args.get("time_range"):
            kwargs["time_range"] = args["time_range"]
        return tavily.search(**kwargs)
    if name == "read_page":
        return tavily.extract(urls=args["urls"][:5])
    if name == "mia_airport_status":
        return live.airport_status()
    if name == "weather_alerts":
        return live.weather_alerts()
    return {"error": f"Unknown tool: {name}"}


def ask(
    question: str,
    *,
    model: str = DEFAULT_MODEL,
    max_turns: int = 8,
    client: Anthropic | None = None,
    tavily: TavilyClient | None = None,
    on_tool=None,
    history: list[dict] | None = None,
    style: str = "",
) -> Answer:
    """Answer one question. `on_tool(name, args, result)` is called after each tool, for logging or UIs.

    `history`: earlier turns of the same conversation, as [{"role": "user"|"assistant", "content": "text"}].
    `style`: extra instructions appended to the system prompt (e.g. how to format for WhatsApp).
    """
    client = client or Anthropic()
    tavily = tavily or TavilyClient()
    system = SYSTEM_PROMPT.format(today=time.strftime("%Y-%m-%d %H:%M %Z")) + (f"\n{style.strip()}\n" if style else "")
    messages: list = [*(history or []), {"role": "user", "content": question}]
    calls: list[dict] = []
    started = time.time()
    text = ""

    for turn in range(max_turns):
        # Same tools on every turn (changing them mid-conversation breaks the model's earlier thinking);
        # on the last turn tool calls are forbidden so Claude writes the answer.
        last = {"tool_choice": {"type": "none"}} if turn == max_turns - 1 else {}
        response = client.messages.create(
            model=model,
            max_tokens=16000,  # thinking counts against this too
            system=system,
            messages=messages,
            tools=TOOLS,
            **last,
        )
        messages.append({"role": "assistant", "content": response.content})
        tool_uses = [b for b in response.content if b.type == "tool_use"]
        if not tool_uses:
            text = "\n".join(b.text for b in response.content if b.type == "text").strip()
            break

        results = []
        for block in tool_uses:
            failed = False
            try:
                result = run_tool(tavily, block.name, block.input)
            except Exception as exc:  # a failed source should not kill the answer
                result, failed = {"error": f"{type(exc).__name__}: {exc}"}, True
            calls.append({"name": block.name, "args": block.input})
            if on_tool:
                on_tool(block.name, block.input, result)
            results.append({"type": "tool_result", "tool_use_id": block.id, "content": _clip(result),
                            **({"is_error": True} if failed else {})})
        messages.append({"role": "user", "content": results})

    return Answer(text=text, tool_calls=calls, seconds=time.time() - started)
