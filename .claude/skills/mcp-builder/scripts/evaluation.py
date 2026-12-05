"""MCP Server Evaluation Harness

This script evaluates MCP servers by running test questions against them using Claude.
"""

import argparse
import asyncio
import io
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from anthropic import AsyncAnthropic
from mcp import Client, MCPError

from connections import call_tool_as_text, connect, list_tools_for_claude

DEFAULT_MODEL = "claude-opus-5-5"
DEFAULT_MAX_TURNS = 25
# Reported as the stop reason when a task hits --max-turns; not an API stop_reason value.
MAX_TURNS_STOP_REASON = "max_turns_exceeded"

EVALUATION_PROMPT = """You are an AI assistant with access to tools.

When given a task, you MUST:
1. Use the available tools to complete the task
2. Provide summary of each step in your approach, wrapped in <summary> tags
3. Provide feedback on the tools provided, wrapped in <feedback> tags
4. Provide your final response, wrapped in <response> tags

Summary Requirements:
- In your <summary> tags, you must explain:
  - The steps you took to complete the task
  - Which tools you used, in what order, and why
  - The inputs you provided to each tool
  - The outputs you received from each tool
  - A summary for how you arrived at the response

Feedback Requirements:
- In your <feedback> tags, provide constructive feedback on the tools:
  - Comment on tool names: Are they clear and descriptive?
  - Comment on input parameters: Are they well-documented? Are required vs optional parameters clear?
  - Comment on descriptions: Do they accurately describe what the tool does?
  - Comment on any errors encountered during tool usage: Did the tool fail to execute? Did the tool return too many tokens?
  - Identify specific areas for improvement and explain WHY they would help
  - Be specific and actionable in your suggestions

Response Requirements:
- Your response should be concise and directly address what was asked
- Always wrap your final response in <response> tags
- If you cannot solve the task return <response>NOT_FOUND</response>
- For numeric responses, provide just the number
- For IDs, provide just the ID
- For names or text, provide the exact text requested
- Your response should go last"""


def parse_evaluation_file(file_path: Path) -> list[dict[str, Any]]:
    """Parse XML evaluation file with qa_pair elements. Raises on malformed XML."""
    root = ET.parse(file_path).getroot()
    evaluations = []

    for qa_pair in root.findall(".//qa_pair"):
        question_elem = qa_pair.find("question")
        answer_elem = qa_pair.find("answer")

        if question_elem is not None and answer_elem is not None:
            evaluations.append(
                {
                    "question": (question_elem.text or "").strip(),
                    "answer": (answer_elem.text or "").strip(),
                }
            )

    if not evaluations:
        raise ValueError(f"No <qa_pair> elements with <question> and <answer> in {file_path}")
    return evaluations


def normalize_answer(text: str) -> str:
    """Normalize answer for comparison: lowercase, strip whitespace."""
    return text.strip().lower()


def extract_xml_content(text: str, tag: str) -> str | None:
    """Extract content from XML tags."""
    pattern = rf"<{tag}>(.*?)</{tag}>"
    matches = re.findall(pattern, text, re.DOTALL)
    return matches[-1].strip() if matches else None


async def agent_loop(
    anthropic_client: AsyncAnthropic,
    model: str,
    question: str,
    tools: list[dict[str, Any]],
    mcp_client: Client,
    max_turns: int,
) -> tuple[str | None, str | None, dict[str, Any]]:
    """Run the agent loop with MCP tools, for at most max_turns model calls.

    Returns (final response text, final stop_reason, per-tool metrics). If the model
    is still calling tools after max_turns, returns (None, MAX_TURNS_STOP_REASON, ...)
    so the task scores 0 instead of running (and billing) indefinitely.
    """
    messages: list[dict[str, Any]] = [{"role": "user", "content": question}]
    tool_metrics: dict[str, Any] = {}

    for _ in range(max_turns):
        response = await anthropic_client.messages.create(
            model=model,
            max_tokens=16000,
            system=EVALUATION_PROMPT,
            messages=messages,
            tools=tools,
        )
        # Append the full content (thinking + tool_use blocks), not just the text.
        messages.append({"role": "assistant", "content": response.content})

        if response.stop_reason != "tool_use":
            break

        # Claude may issue several tool calls in one turn; every tool_use block needs
        # a matching tool_result, all returned together in a single user message.
        tool_results = []
        for tool_use in (block for block in response.content if block.type == "tool_use"):
            tool_start = time.perf_counter()
            try:
                result_text, is_error = await call_tool_as_text(
                    mcp_client, tool_use.name, tool_use.input
                )
            except MCPError as e:
                print(f"Tool {tool_use.name} raised a protocol error: {e}", file=sys.stderr)
                result_text, is_error = f"Error executing tool {tool_use.name}: {e}", True
            tool_duration = time.perf_counter() - tool_start

            metrics = tool_metrics.setdefault(tool_use.name, {"count": 0, "durations": []})
            metrics["count"] += 1
            metrics["durations"].append(tool_duration)

            tool_results.append(
                {
                    "type": "tool_result",
                    "tool_use_id": tool_use.id,
                    "content": result_text or "(tool returned no content)",
                    "is_error": is_error,
                }
            )

        messages.append({"role": "user", "content": tool_results})
    else:
        print(
            f"Task stopped after {max_turns} turns without a final answer",
            file=sys.stderr,
        )
        return None, MAX_TURNS_STOP_REASON, tool_metrics

    text_blocks = [block.text for block in response.content if block.type == "text"]
    response_text = "\n".join(text_blocks) if text_blocks else None
    return response_text, response.stop_reason, tool_metrics


async def evaluate_single_task(
    anthropic_client: AsyncAnthropic,
    model: str,
    qa_pair: dict[str, Any],
    tools: list[dict[str, Any]],
    mcp_client: Client,
    task_index: int,
    max_turns: int,
) -> dict[str, Any]:
    """Evaluate a single QA pair with the given tools."""
    start_time = time.time()

    print(f"Task {task_index + 1}: Running task with question: {qa_pair['question']}")
    response, stop_reason, tool_metrics = await agent_loop(
        anthropic_client, model, qa_pair["question"], tools, mcp_client, max_turns
    )

    response_value = extract_xml_content(response, "response") if response else None
    summary = extract_xml_content(response, "summary") if response else None
    feedback = extract_xml_content(response, "feedback") if response else None

    duration_seconds = time.time() - start_time

    return {
        "question": qa_pair["question"],
        "expected": qa_pair["answer"],
        "actual": response_value,
        "score": (
            int(normalize_answer(response_value) == normalize_answer(qa_pair["answer"]))
            if response_value
            else 0
        ),
        "total_duration": duration_seconds,
        "stop_reason": stop_reason,
        "tool_calls": tool_metrics,
        "num_tool_calls": sum(
            len(metrics["durations"]) for metrics in tool_metrics.values()
        ),
        "summary": summary,
        "feedback": feedback,
    }


REPORT_HEADER = """
# Evaluation Report

## Summary

- **Accuracy**: {correct}/{total} ({accuracy:.1f}%)
- **Average Task Duration**: {average_duration_s:.2f}s
- **Average Tool Calls per Task**: {average_tool_calls:.2f}
- **Total Tool Calls**: {total_tool_calls}

---
"""

TASK_TEMPLATE = """
### Task {task_num}

**Question**: {question}
**Ground Truth Answer**: `{expected_answer}`
**Actual Answer**: `{actual_answer}`
**Correct**: {correct_indicator}
**Stop Reason**: `{stop_reason}`
**Duration**: {total_duration:.2f}s
**Tool Calls**: {tool_calls}

**Summary**
{summary}

**Feedback**
{feedback}

---
"""


async def run_evaluation(
    eval_path: Path,
    mcp_client: Client,
    model: str = DEFAULT_MODEL,
    max_turns: int = DEFAULT_MAX_TURNS,
) -> str:
    """Run evaluation with MCP server tools."""
    print("🚀 Starting Evaluation")

    anthropic_client = AsyncAnthropic()

    tools = await list_tools_for_claude(mcp_client)
    if not tools:
        raise ValueError("MCP server exposes no tools; nothing to evaluate")
    print(f"📋 Loaded {len(tools)} tools from MCP server")

    qa_pairs = parse_evaluation_file(eval_path)
    print(f"📋 Loaded {len(qa_pairs)} evaluation tasks")

    results = []
    for i, qa_pair in enumerate(qa_pairs):
        print(f"Processing task {i + 1}/{len(qa_pairs)}")
        result = await evaluate_single_task(
            anthropic_client, model, qa_pair, tools, mcp_client, i, max_turns
        )
        results.append(result)

    correct = sum(r["score"] for r in results)
    accuracy = (correct / len(results)) * 100 if results else 0
    average_duration_s = (
        sum(r["total_duration"] for r in results) / len(results) if results else 0
    )
    average_tool_calls = (
        sum(r["num_tool_calls"] for r in results) / len(results) if results else 0
    )
    total_tool_calls = sum(r["num_tool_calls"] for r in results)

    report = REPORT_HEADER.format(
        correct=correct,
        total=len(results),
        accuracy=accuracy,
        average_duration_s=average_duration_s,
        average_tool_calls=average_tool_calls,
        total_tool_calls=total_tool_calls,
    )

    report += "".join(
        [
            TASK_TEMPLATE.format(
                task_num=i + 1,
                question=qa_pair["question"],
                expected_answer=qa_pair["answer"],
                actual_answer=result["actual"] or "N/A",
                correct_indicator="✅" if result["score"] else "❌",
                stop_reason=result["stop_reason"],
                total_duration=result["total_duration"],
                tool_calls=json.dumps(result["tool_calls"], indent=2),
                summary=result["summary"] or "N/A",
                feedback=result["feedback"] or "N/A",
            )
            for i, (qa_pair, result) in enumerate(zip(qa_pairs, results))
        ]
    )

    return report


def _split_pair(raw: str, separator: str, expected_format: str) -> tuple[str, str]:
    """Split 'key<sep>value'. Raises ArgumentTypeError (argparse exits with usage) if malformed.

    Malformed values fail loudly: silently dropping e.g. an Authorization header would
    surface later as a confusing 401 from the server.
    """
    key, found, value = raw.partition(separator)
    key = key.strip()
    if not found or not key:
        raise argparse.ArgumentTypeError(f"expected {expected_format}, got {raw!r}")
    return key, value.strip()


def parse_header(raw: str) -> tuple[str, str]:
    """argparse type for -H: 'Key: Value'."""
    return _split_pair(raw, ":", "'Key: Value'")


def parse_env_var(raw: str) -> tuple[str, str]:
    """argparse type for -e: 'KEY=VALUE', or a bare 'KEY' copied from this process's environment.

    The bare form keeps secrets out of shell history and the process list. The stdio
    server does not inherit this environment, so only variables named here reach it.
    """
    if "=" in raw:
        return _split_pair(raw, "=", "KEY=VALUE or KEY")
    key = raw.strip()
    if not key:
        raise argparse.ArgumentTypeError(f"expected KEY=VALUE or KEY, got {raw!r}")
    value = os.environ.get(key)
    if value is None:
        raise argparse.ArgumentTypeError(
            f"{key} is not set in the current environment (pass it as {key}=VALUE or export it)"
        )
    return key, value


def positive_int(raw: str) -> int:
    """argparse type for --max-turns."""
    try:
        value = int(raw)
    except ValueError:
        raise argparse.ArgumentTypeError(f"expected a positive integer, got {raw!r}") from None
    if value < 1:
        raise argparse.ArgumentTypeError(f"expected a positive integer, got {value}")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        usage="%(prog)s eval_file [options] [-- server_command ...]",
        description=(
            "Evaluate MCP servers using test questions. For stdio, put the server command "
            "after '--'; everything after it is passed to the server unchanged."
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  # Evaluate a built TypeScript stdio server, passing API_KEY from your environment
  python evaluation.py eval.xml -e API_KEY -- node dist/index.js

  # Evaluate a Python stdio server packaged as a module
  python evaluation.py eval.xml -- python -m weather_mcp

  # Evaluate a Streamable HTTP MCP server with an auth header
  python evaluation.py eval.xml -t http -u https://example.com/mcp -H "Authorization: Bearer token"

  # Evaluate with a different model
  python evaluation.py eval.xml -m claude-sonnet-5-5 -- node dist/index.js
        """,
    )

    parser.add_argument("eval_file", type=Path, help="Path to evaluation XML file")
    parser.add_argument(
        "-t",
        "--transport",
        choices=["stdio", "http"],
        default="stdio",
        help="Transport type (default: stdio)",
    )
    parser.add_argument(
        "-m",
        "--model",
        default=DEFAULT_MODEL,
        help=f"Claude model to use (default: {DEFAULT_MODEL})",
    )

    stdio_group = parser.add_argument_group("stdio options")
    stdio_group.add_argument(
        "-e",
        "--env",
        action="append",
        type=parse_env_var,
        help=(
            "Environment variable for the server: KEY=VALUE, or KEY to copy it from your "
            "environment. Repeat for more (stdio only)"
        ),
    )

    remote_group = parser.add_argument_group("http options")
    remote_group.add_argument("-u", "--url", help="MCP server URL (http only)")
    remote_group.add_argument(
        "-H",
        "--header",
        action="append",
        dest="headers",
        type=parse_header,
        help="HTTP header in 'Key: Value' format. Repeat for more (http only)",
    )

    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        help="Output file for evaluation report (default: stdout)",
    )
    parser.add_argument(
        "--max-turns",
        type=positive_int,
        default=DEFAULT_MAX_TURNS,
        help=(
            "Max model calls per task; a task still calling tools after this scores 0 "
            f"(default: {DEFAULT_MAX_TURNS})"
        ),
    )
    return parser


def parse_cli(argv: list[str]) -> tuple[argparse.Namespace, list[str]]:
    """Parse harness options and the stdio server command.

    argv is split at the first '--' before argparse sees it, so server arguments such as
    `-m` or `-y` are never mistaken for harness options (e.g. `python -m pkg` setting --model).
    Returns (harness args, server command); the server command is empty for http.
    """
    parser = build_parser()
    if "--" in argv:
        split = argv.index("--")
        harness_argv, server_command = argv[:split], argv[split + 1 :]
    else:
        harness_argv, server_command = argv, []

    args = parser.parse_args(harness_argv)
    if args.transport == "stdio" and not server_command:
        parser.error("stdio transport needs the server command after '--', e.g. -- node dist/index.js")
    if args.transport == "http":
        if server_command:
            parser.error("a server command after '--' is for stdio only; http connects to --url")
        if not args.url:
            parser.error("--url is required for http transport")
    return args, server_command


async def main():
    # The report and progress lines contain emoji; Windows defaults to cp1252 when
    # stdout is redirected, which cannot encode them.
    if isinstance(sys.stdout, io.TextIOWrapper):
        sys.stdout.reconfigure(encoding="utf-8")

    args, server_command = parse_cli(sys.argv[1:])

    if not args.eval_file.exists():
        print(f"Error: Evaluation file not found: {args.eval_file}")
        sys.exit(1)

    headers = dict(args.headers) if args.headers else None
    env_vars = dict(args.env) if args.env else None

    print(f"🔗 Connecting to MCP server via {args.transport}...")

    async with connect(
        transport=args.transport,
        command=server_command[0] if server_command else None,
        args=server_command[1:],
        env=env_vars,
        url=args.url,
        headers=headers,
    ) as mcp_client:
        print("✅ Connected successfully")
        report = await run_evaluation(args.eval_file, mcp_client, args.model, args.max_turns)

        if args.output:
            args.output.write_text(report, encoding="utf-8")
            print(f"\n✅ Report saved to {args.output}")
        else:
            print("\n" + report)


if __name__ == "__main__":
    asyncio.run(main())
