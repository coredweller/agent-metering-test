# Implementing an MCP Server

This file holds **conventions only**. It deliberately contains no SDK setup code, imports, or
version pins: those change faster than this skill is maintained, and a stale snippet here would be
copied with more confidence than it deserves.

## Rule: Look Up the SDK Before Writing Code

Before writing any server code, fetch the current SDK docs. Do not write SDK calls from memory.
Most public MCP code (and most training data) uses the v1 APIs that the v2 SDKs removed.

| Language | Context7 library ID | Also read |
|----------|---------------------|-----------|
| TypeScript | `/modelcontextprotocol/typescript-sdk` | `https://raw.githubusercontent.com/modelcontextprotocol/typescript-sdk/main/README.md` |
| Python | `/modelcontextprotocol/python-sdk` | `https://raw.githubusercontent.com/modelcontextprotocol/python-sdk/main/README.md` |
| Protocol spec | — | `https://modelcontextprotocol.io/sitemap.xml` (append `.md` to any page for markdown) |

Check the latest published version first (`npm view @modelcontextprotocol/server version`,
`pip index versions mcp`) and pass it to Context7 as `version`.

### v1 tripwires

If you are about to write any of the following, you are writing **v1** code. Stop and look up the
v2 equivalent. (Verified against TypeScript SDK 2.4 / Python SDK 2.3, December 2026.)

**This table applies to the v2 SDKs only.** Run the version checks above first. If either SDK's
latest major version is 3 or higher, this table is out of date for that SDK: skip it and read that
SDK's upgrade/migration guide (Context7 query: "upgrade to v<N> migration guide").

| v1 (removed) | Where to look in the v2 docs |
|--------------|------------------------------|
| `@modelcontextprotocol/sdk/...` imports | Split packages: `@modelcontextprotocol/server`, `/client`, `/core`, plus `/node` and `/express` for HTTP |
| `server.tool(name, desc, shape, cb)` | `server.registerTool(name, config, cb)` |
| Raw Zod shape as schema: `inputSchema: { q: z.string() }` | Standard Schema object: `inputSchema: z.object({ q: z.string() })` (same for `argsSchema` on prompts) |
| Zod 3 (`z.record(v)`, `z.string().email()`) | Zod 4 (`z.record(k, v)`, `z.email()`) |
| `from mcp.server.fastmcp import FastMCP` | `from mcp.server import MCPServer`; `ctx.fastmcp` is now `ctx.mcp_server` |
| `FastMCP("x", port=...)` | Transport options (`host`, `port`, `stateless_http`) moved to `run()` |
| `streamablehttp_client(url, headers=...)` | `streamable_http_client(url, http_client=httpx2.AsyncClient(...))` |
| `tool.inputSchema`, `result.isError` (Python) | Python attributes are snake_case: `tool.input_schema`, `result.is_error` |
| SSE transport | Streamable HTTP (SSE was superseded in protocol revision 2025-03-26) |

## Team Conventions

These apply regardless of SDK version.

### Naming
See [mcp-design-principles.md](mcp-design-principles.md): `{service}-mcp-server` (TypeScript), `{service}_mcp`
(Python), tools named `{service}_{action}_{resource}` in snake_case.

### Project layout (TypeScript)

```
{service}-mcp-server/
├── src/
│   ├── index.ts        # Entry point: validate config, create server, connect transport
│   ├── tools/          # One file per domain; each exports a register function
│   ├── services/       # API client, shared formatting/pagination helpers
│   ├── schemas/        # Zod schemas shared by tools
│   ├── errors.ts       # MCPErrorCode taxonomy (see error-taxonomy.md)
│   └── constants.ts    # API base URL, CHARACTER_LIMIT
└── tests/
```

Python follows the same split as a package (`tools/`, `services/`, `schemas.py`, `errors.py`).

### Every tool
- Input schema with constraints and `.describe()` / `Field(description=...)` on every parameter
- `title`, `description`, and all four annotations (`readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`) — see [mcp-quality-standards.md](mcp-quality-standards.md)
- `outputSchema` + `structuredContent` when the result has a stable shape
- Agent-directive response (`next_actions`, `suggestion`, `context`) — see
  [agent-design-patterns.md](agent-design-patterns.md)

### Response size
- `CHARACTER_LIMIT = 25000` per tool response. Over the limit: return fewer items, set
  `truncated: true`, and add a `truncation_message` that tells the agent which parameter (`offset`,
  a filter) gets the rest. Never cut a JSON string mid-structure.
- List tools take `limit` (default 20, max 100) and `offset`, and return `total`, `count`,
  `has_more`, `next_offset`.
- Data-returning tools accept `response_format: "markdown" | "json"` (default `markdown`).

### Errors
- A tool failure is a **tool result** with `isError: true`, not a protocol error. In both SDKs a
  handler that throws becomes an `isError` result automatically. Use that for unexpected failures, and
  return a structured `MCPError` body (see [error-taxonomy.md](error-taxonomy.md)) for failures the agent can
  recover from.
- Python v2 hides a raised exception's message from the client. Raise `ToolError`
  (`mcp.server.mcpserver.exceptions`) when the message is meant for the model.
- Log every caught error server-side before returning it. Never put stack traces or upstream
  error bodies in the result.
- Never return an empty list for a failed call (see "No-FAKE-EMPTY-Data" in error-taxonomy.md).

### Startup and logging
- Validate required env vars (API keys, base URLs) with a schema at startup and exit non-zero with
  a message naming the missing variable. No silent defaults for credentials.
- **stdio servers must never write to stdout.** stdout carries the protocol. Send all logs to
  stderr (pino with a stderr destination; Python `logging` to `sys.stderr`).
- Local Streamable HTTP servers bind to `127.0.0.1` and enable the SDK's DNS-rebinding protection.

### General production concerns
Retries, circuit breakers, rate limiting, tracing, graceful shutdown, health checks, containers:
follow the stack's own skill (`typescript-api` for Node, `agentic-ai-dev` for Python services) and
`.claude/rules/code-standards.md` (Resource Lifecycle). Nothing about them is MCP-specific.
