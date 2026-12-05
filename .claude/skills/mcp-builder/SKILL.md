---
name: mcp-builder
description: This skill should be used when building MCP (Model Context Protocol) servers to integrate external APIs or services. It provides tool-design conventions, agent-facing response and error patterns, and an evaluation harness for Python and TypeScript MCP servers.
allowed-tools: Bash, Read, Glob, Grep
---

# MCP Server Development Guide

Create MCP servers that enable LLMs to interact with external services through well-designed tools.

**This skill holds conventions and patterns, not SDK code.** Both MCP SDKs ship breaking major
versions faster than this skill is updated, and most MCP code in training data uses removed v1
APIs. Always look up the current SDK before writing server code (see Phase 2).

## High-Level Workflow

### Phase 1: Research and Plan

- Read [mcp-design-principles.md](reference/mcp-design-principles.md) and [agent-design-patterns.md](reference/agent-design-patterns.md) first
- Map agent intents to tools: aim for 10-15 tools, never more than 25
- Study the API being wrapped: auth, pagination, rate limits, error shapes
- Protocol spec: `https://modelcontextprotocol.io/sitemap.xml` (append `.md` to any page for markdown)

### Phase 2: Implement

- **Look up the current SDK first**: Context7 `/modelcontextprotocol/typescript-sdk` or
  `/modelcontextprotocol/python-sdk`, at the latest published version. Check the
  [v1 tripwires](reference/implementation.md#v1-tripwires) before writing any import
- Follow the conventions in [implementation.md](reference/implementation.md): layout, response size, errors, logging
- Create shared utilities first: API client, error mapping, response formatting, pagination
- **Recommended stack**: TypeScript with Streamable HTTP (remote) or stdio (local)

### Phase 3: Review and Test

- Review for: no duplication, consistent error handling, full type coverage, clear tool descriptions
- Unit-test tool handlers with a mocked API client (see [mcp-quality-standards.md](reference/mcp-quality-standards.md))
- Exercise every tool in MCP Inspector (`npx @modelcontextprotocol/inspector <command>`)

### Phase 4: Create and Run Evaluations

- Create 10 complex, realistic evaluation questions requiring multiple tool calls
- Each question must be: independent, read-only, complex, realistic, verifiable, stable
- Output as XML with `<evaluation>` root containing `<qa_pair>` elements
- Run with `scripts/evaluation.py` (see [evaluation-running.md](reference/evaluation-running.md)). Runs make billed Claude API calls

## Tool Implementation Checklist

For each tool, define:
- **Input schema**: Zod (TypeScript) or Pydantic/type hints (Python), with constraints and descriptions
- **Output schema**: `outputSchema` and `structuredContent` where the shape is stable
- **Description**: concise summary, parameter docs, return shape
- **Annotations**: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`
- **Implementation**: async, pagination, `CHARACTER_LIMIT` truncation with guidance
- **Agent directive**: `next_actions` and `suggestion` in every response
- **Error taxonomy**: `MCPErrorCode` with recovery actions; never fake-empty results

## Reference Files

| Resource | When to Load |
|----------|-------------|
| [MCP Design Principles](reference/mcp-design-principles.md) | Phase 1: naming, primitives, tool count, anti-patterns, transports |
| [Agent Design Patterns: Core](reference/agent-design-patterns.md) | Phase 1: patterns 1-5 (directive, confidence, error recovery, disclosure, linking) |
| [Agent Design Patterns: Advanced](reference/agent-design-patterns-advanced.md) | Phase 1/2: patterns 6-10, domain presets, consolidation, `escalate_to_human` |
| [Error Taxonomy](reference/error-taxonomy.md) | Phase 2: error codes, recovery hints, no-fake-empty-data |
| [Implementation Conventions](reference/implementation.md) | Phase 2: SDK lookup rule, v1 tripwires, layout, limits, errors, logging |
| [MCP Quality Standards](reference/mcp-quality-standards.md) | Phase 2/3: security, annotations, testing, audit logging |
| [Evaluation Criteria](reference/evaluation-criteria.md) | Phase 4: question/answer design |
| [Evaluation Running](reference/evaluation-running.md) | Phase 4: harness setup, CLI, troubleshooting |

General production concerns (retries, circuit breakers, tracing, graceful shutdown, containers)
are not MCP-specific: follow the stack's own skill (`typescript-api`, `agentic-ai-dev`) and
`.claude/rules/code-standards.md`.

## Error Handling

> For the full error taxonomy, read [reference/error-taxonomy.md](reference/error-taxonomy.md)

**Server startup failures**: Validate all required environment variables at startup. Fail fast with a clear error message. Never silently fall back to defaults.

**Tool execution errors**: Return `isError: true` results with structured error bodies, and log the underlying error server-side. Never let an unhandled exception crash the server.
