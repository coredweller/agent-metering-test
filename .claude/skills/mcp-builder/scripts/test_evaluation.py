"""Tests for the evaluation harness CLI and agent loop (no network, no billed API calls).

Run from this directory: pip install -r requirements.txt pytest && pytest test_evaluation.py
"""

import asyncio
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

import evaluation


# --- CLI parsing -----------------------------------------------------------------------


SERVER = ["--", "node", "dist/index.js"]
HTTP = ["-t", "http", "-u", "http://localhost:8000/mcp"]


def parse(argv: list[str]):
    return evaluation.parse_cli(argv)


def test_headers_and_env_parse_into_pairs():
    args, _ = parse(["eval.xml", "-e", "API_KEY=x=y", "-e", "DEBUG=true", *SERVER])
    # Only the first separator splits, so values may contain ':' or '='.
    assert dict(args.env) == {"API_KEY": "x=y", "DEBUG": "true"}

    args, _ = parse(["eval.xml", *HTTP, "-H", "Authorization: Bearer a:b"])
    assert dict(args.headers) == {"Authorization": "Bearer a:b"}


def test_bare_env_key_is_copied_from_current_environment(monkeypatch):
    monkeypatch.setenv("EVAL_TEST_TOKEN", "secret-value")
    args, _ = parse(["eval.xml", "-e", "EVAL_TEST_TOKEN", *SERVER])
    assert dict(args.env) == {"EVAL_TEST_TOKEN": "secret-value"}


def test_bare_env_key_not_set_is_an_error(monkeypatch, capsys):
    monkeypatch.delenv("EVAL_TEST_TOKEN", raising=False)
    with pytest.raises(SystemExit) as exc_info:
        parse(["eval.xml", "-e", "EVAL_TEST_TOKEN", *SERVER])
    assert exc_info.value.code == 2
    assert "EVAL_TEST_TOKEN is not set" in capsys.readouterr().err


@pytest.mark.parametrize(
    "argv",
    [
        ["eval.xml", *HTTP, "-H", "Authorization Bearer token"],  # missing ':'
        ["eval.xml", *HTTP, "-H", ": no-key"],
        ["eval.xml", "-e", "=value", *SERVER],
        ["eval.xml", "--max-turns", "0", *SERVER],
        ["eval.xml", "--max-turns", "many", *SERVER],
    ],
)
def test_malformed_values_exit_with_usage_error(argv, capsys):
    with pytest.raises(SystemExit) as exc_info:
        parse(argv)
    assert exc_info.value.code == 2
    assert "expected" in capsys.readouterr().err


def test_max_turns_defaults():
    args, _ = parse(["eval.xml", *SERVER])
    assert args.max_turns == evaluation.DEFAULT_MAX_TURNS


# --- server command after '--' ---------------------------------------------------------


@pytest.mark.parametrize(
    "server_command",
    [
        ["python", "-m", "weather_mcp"],
        ["npx", "-y", "@modelcontextprotocol/server-filesystem", "."],
        ["uv", "--directory", "srv", "run", "server.py"],
        ["uv", "run", "-m", "weather_mcp"],
        ["node", "dist/index.js", "--", "--stdio"],  # a later '--' belongs to the server
    ],
)
def test_server_command_after_double_dash_is_passed_unchanged(server_command):
    args, parsed = parse(["eval.xml", "-m", "claude-sonnet-5-5", "--", *server_command])
    assert parsed == server_command
    # The server's own -m must not leak into the harness's --model.
    assert args.model == "claude-sonnet-5-5"


def test_options_may_follow_the_eval_file_in_any_order():
    args, parsed = parse(["eval.xml", "-e", "A=1", "-o", "out.md", "-e", "B=2", *SERVER])
    assert dict(args.env) == {"A": "1", "B": "2"}
    assert args.output == Path("out.md")
    assert parsed == ["node", "dist/index.js"]


@pytest.mark.parametrize(
    ("argv", "message"),
    [
        (["eval.xml"], "needs the server command after '--'"),
        (["eval.xml", "--"], "needs the server command after '--'"),
        (["eval.xml", *HTTP, *SERVER], "for stdio only"),
        (["eval.xml", "-t", "http"], "--url is required"),
    ],
)
def test_transport_and_server_command_mismatch_is_an_error(argv, message, capsys):
    with pytest.raises(SystemExit) as exc_info:
        parse(argv)
    assert exc_info.value.code == 2
    assert message in capsys.readouterr().err


# --- agent loop ------------------------------------------------------------------------


class FakeMessages:
    """Stands in for AsyncAnthropic().messages, replaying canned responses in order."""

    def __init__(self, responses: list[Any]):
        self._responses = responses
        self.calls = 0

    async def create(self, **_kwargs):
        response = self._responses[min(self.calls, len(self._responses) - 1)]
        self.calls += 1
        return response


def tool_use_response():
    block = SimpleNamespace(type="tool_use", id="toolu_1", name="search", input={"q": "x"})
    return SimpleNamespace(content=[block], stop_reason="tool_use")


def final_response(text: str):
    return SimpleNamespace(content=[SimpleNamespace(type="text", text=text)], stop_reason="end_turn")


@pytest.fixture
def fake_tool(monkeypatch):
    async def call_tool_as_text(_client, _name, _arguments):
        return "tool output", False

    monkeypatch.setattr(evaluation, "call_tool_as_text", call_tool_as_text)


def run_loop(responses: list[Any], max_turns: int):
    messages = FakeMessages(responses)
    client = SimpleNamespace(messages=messages)
    result = asyncio.run(
        evaluation.agent_loop(client, "model", "question?", [], object(), max_turns)
    )
    return result, messages.calls


def test_agent_loop_stops_at_max_turns(fake_tool):
    (text, stop_reason, metrics), calls = run_loop([tool_use_response()], max_turns=3)

    assert calls == 3
    assert text is None
    assert stop_reason == evaluation.MAX_TURNS_STOP_REASON
    assert metrics["search"]["count"] == 3


def test_agent_loop_returns_final_answer_within_limit(fake_tool):
    responses = [tool_use_response(), final_response("<response>42</response>")]
    (text, stop_reason, metrics), calls = run_loop(responses, max_turns=3)

    assert calls == 2
    assert text == "<response>42</response>"
    assert stop_reason == "end_turn"
    assert metrics["search"]["count"] == 1


# --- report output ---------------------------------------------------------------------


def test_report_file_is_utf8(monkeypatch, tmp_path: Path):
    eval_file = tmp_path / "eval.xml"
    eval_file.write_text("<evaluation/>", encoding="utf-8")
    output = tmp_path / "report.md"
    report = "Correct: ✅ / ❌"

    connect_kwargs: dict[str, Any] = {}

    @asynccontextmanager
    async def fake_connect(**kwargs):
        connect_kwargs.update(kwargs)
        yield object()

    async def fake_run_evaluation(*_args):
        return report

    monkeypatch.setattr(evaluation, "connect", fake_connect)
    monkeypatch.setattr(evaluation, "run_evaluation", fake_run_evaluation)
    monkeypatch.setattr(
        sys, "argv", ["evaluation.py", str(eval_file), "-o", str(output), "--", "python", "srv.py"]
    )

    asyncio.run(evaluation.main())

    assert output.read_bytes().decode("utf-8") == report
    assert connect_kwargs["command"] == "python"
    assert connect_kwargs["args"] == ["srv.py"]
