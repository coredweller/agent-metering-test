"""Connection handling for MCP servers (MCP Python SDK v2)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx2
from mcp import Client, StdioServerParameters
from mcp.client.streamable_http import streamable_http_client
from mcp.types import TextContent

# Same defaults the SDK applies to its own HTTP client: 30s for connect/write/pool,
# 300s read because a server may hold a response stream open.
HTTP_TIMEOUT = httpx2.Timeout(30.0, read=300.0)


@asynccontextmanager
async def connect(
    transport: str,
    command: str | None = None,
    args: list[str] | None = None,
    env: dict[str, str] | None = None,
    url: str | None = None,
    headers: dict[str, str] | None = None,
) -> AsyncIterator[Client]:
    """Open an initialized MCP client over stdio or Streamable HTTP.

    SSE is intentionally unsupported: it was superseded by Streamable HTTP in the
    2025-03-26 protocol revision.
    """
    if transport == "stdio":
        if not command:
            raise ValueError("a server command is required for stdio transport")
        params = StdioServerParameters(command=command, args=args or [], env=env)
        async with Client(params) as client:
            yield client
    elif transport == "http":
        if not url:
            raise ValueError("--url is required for http transport")
        async with httpx2.AsyncClient(headers=headers or {}, timeout=HTTP_TIMEOUT) as http_client:
            async with Client(streamable_http_client(url, http_client=http_client)) as client:
                yield client
    else:
        raise ValueError(f"Unsupported transport: {transport!r}. Use 'stdio' or 'http'.")


async def list_tools_for_claude(client: Client) -> list[dict[str, Any]]:
    """Fetch every tool (following pagination) in Claude API tool-definition shape."""
    tools: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        page = await client.list_tools(cursor=cursor)
        for tool in page.tools:
            definition: dict[str, Any] = {"name": tool.name, "input_schema": tool.input_schema}
            if tool.description:
                definition["description"] = tool.description
            tools.append(definition)
        cursor = page.next_cursor
        if cursor is None:
            return tools


async def call_tool_as_text(
    client: Client, name: str, arguments: dict[str, Any]
) -> tuple[str, bool]:
    """Call a tool and return (text for the model, is_error).

    A tool that raises comes back as a result with is_error=True, not an exception.
    Non-text blocks (images, embedded resources) are serialized as JSON.
    """
    result = await client.call_tool(name, arguments)
    parts = [
        block.text if isinstance(block, TextContent) else block.model_dump_json()
        for block in result.content
    ]
    return "\n".join(parts), result.is_error
