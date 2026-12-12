"""Command line for Miami Ready.

    uv run python -m miami_ready "Is MIA delayed right now?"
    uv run python -m miami_ready "¿Hay refugios abiertos en Hialeah?"
    uv run python -m miami_ready --airport      # live FAA status only, no keys needed
    uv run python -m miami_ready --alerts       # live NWS alerts only, no keys needed
    uv run python -m miami_ready --demo --airport   # simulated MIA ground stop (for demos)
"""

from __future__ import annotations

import argparse
import json
import os
import sys

from dotenv import find_dotenv, load_dotenv
from rich.console import Console
from rich.markdown import Markdown
from rich.markup import escape
from rich.panel import Panel

from miami_ready import live
from miami_ready.agent import DEFAULT_MODEL, ask

console = Console()
DEFAULT_QUESTION = "Are there delays at Miami International Airport right now, and why?"


def main() -> None:
    parser = argparse.ArgumentParser(description="Miami Ready: storms, outages, roads, shelters and MIA.")
    parser.add_argument("question", nargs="?", default=DEFAULT_QUESTION)
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--airport", action="store_true", help="Print live FAA status for MIA/FLL/PBI and exit.")
    parser.add_argument("--alerts", action="store_true", help="Print live NWS alerts for Miami-Dade and exit.")
    parser.add_argument("--demo", action="store_true",
                        help="Use a SIMULATED thunderstorm ground stop at MIA instead of the live FAA feed.")
    args = parser.parse_args()
    if args.demo:
        live.DEMO = True
    if live.DEMO:
        console.print(Panel("Airport status is SIMULATED (MIA ground stop). Weather alerts and searches are live.",
                            title="Demo mode", border_style="yellow"))

    if args.airport or args.alerts:
        data = live.airport_status() if args.airport else live.weather_alerts()
        console.print_json(json.dumps(data, ensure_ascii=False))
        return

    load_dotenv(find_dotenv())
    missing = [k for k in ("ANTHROPIC_API_KEY", "TAVILY_API_KEY") if not os.getenv(k)]
    if missing:
        console.print(Panel(f"Missing: {', '.join(missing)}. Copy .env.example to .env and add them.",
                            title="Setup required", border_style="red"))
        sys.exit(1)

    def log(name, tool_args, result):
        summary = result.get("summary") if isinstance(result, dict) else None
        if summary is None and isinstance(result, dict):
            summary = f"{len(result.get('results', []))} result(s)"
        console.print(f"[cyan]→ {name}[/cyan] [dim]{escape(json.dumps(tool_args, ensure_ascii=False))} ← {escape(str(summary))}[/dim]")

    console.print(f"[bold]Question:[/] {args.question}\n")
    answer = ask(args.question, model=args.model, on_tool=log)
    console.print(Panel(Markdown(answer.text or "_No answer._"), title=f"Miami Ready · {args.model}",
                        subtitle=f"{len(answer.tool_calls)} tool calls · {answer.seconds:.1f}s",
                        border_style="green"))


if __name__ == "__main__":
    main()
