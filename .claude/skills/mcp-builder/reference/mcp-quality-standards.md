# MCP Quality Standards

## Security Best Practices

### Authentication and Authorization

**OAuth 2.1 with PKCE** (Production Auth):
- Use OAuth 2.1 with PKCE (Proof Key for Code Exchange) — required for all clients
- Validate access tokens before processing requests
- Only accept tokens specifically intended for your server
- Implement token refresh with `refresh_token` grant type
- Use Redis-backed token storage for production (TTL-based expiry)
- Require `code_challenge` with S256 method for all authorization requests
- Use the SDK's built-in auth support rather than hand-rolling OAuth; look up the current API first (see [implementation.md](implementation.md))

**API Keys**:
- Store API keys in environment variables, never in code
- Validate keys on server startup
- Provide clear error messages when authentication fails

### Input Validation

- Sanitize file paths to prevent directory traversal
- Validate URLs and external identifiers
- Check parameter sizes and ranges
- Prevent command injection in system calls
- Use schema validation (Pydantic/Zod) for all inputs

### Error Handling

- Don't expose internal errors to clients
- Log security-relevant errors server-side
- Provide helpful but not revealing error messages
- Clean up resources after errors

### DNS Rebinding Protection

For streamable HTTP servers running locally:
- Enable DNS rebinding protection
- Validate the `Origin` header on all incoming connections
- Bind to `127.0.0.1` rather than `0.0.0.0`

---

## Tool Annotations

Provide annotations to help clients understand tool behavior:

| Annotation | Type | Default | Description |
|-----------|------|---------|-------------|
| `readOnlyHint` | boolean | false | Tool does not modify its environment |
| `destructiveHint` | boolean | true | Tool may perform destructive updates |
| `idempotentHint` | boolean | false | Repeated calls with same args have no additional effect |
| `openWorldHint` | boolean | true | Tool interacts with external entities |

**Important**: Annotations are hints, not security guarantees. Clients should not make security-critical decisions based solely on annotations.

---

## Error Handling

- Report tool errors within result objects (`isError: true`), not as protocol-level errors.
  Standard JSON-RPC error codes are only for protocol failures (unknown tool, malformed
  request), and the SDK produces those itself
- Provide helpful, specific error messages with suggested next steps
- Don't expose internal implementation details
- Clean up resources properly on errors

Example error handling (log the real error server-side, give the agent an actionable message).
Only name a specific cause and fix when you have identified that failure; anything else gets a
message that doesn't guess:
```typescript
try {
  const result = await performOperation(params);
  return { content: [{ type: "text", text: result }] };
} catch (error) {
  logger.error({ err: error, tool: "search_records" }, "search_records failed");
  const text = error instanceof ResultTooLargeError
    ? "Search failed: result set too large. Retry with filter='active_only' or a smaller limit."
    : "Search failed due to an internal error. Retry once; if it fails again, report it to the user.";
  return { isError: true, content: [{ type: "text", text }] };
}
```

---

## Testing Requirements

Comprehensive testing should cover:

- **Functional testing**: Verify correct execution with valid/invalid inputs
- **Integration testing**: Test interaction with external systems
- **Security testing**: Validate auth, input sanitization, rate limiting
- **Performance testing**: Check behavior under load, timeouts
- **Error handling**: Ensure proper error reporting and cleanup

### Testing Patterns

#### Unit Testing Tools (Vitest)

Test tool handlers with mocked API clients:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { handleSearchUsers } from './tools/users.js';

describe('search_users tool', () => {
  const mockApiClient = {
    searchUsers: vi.fn(),
  };

  it('should return formatted results for valid query', async () => {
    mockApiClient.searchUsers.mockResolvedValue({
      users: [{ id: 'usr_1', name: 'Alice', email: 'alice@example.com' }],
      total: 1,
    });

    const result = await handleSearchUsers(
      { query: 'Alice', limit: 10, offset: 0 },
      mockApiClient
    );

    expect(result.content[0].text).toContain('Alice');
    expect(mockApiClient.searchUsers).toHaveBeenCalledWith({
      q: 'Alice', limit: 10, offset: 0,
    });
  });

  it('should return error response for API failure', async () => {
    mockApiClient.searchUsers.mockRejectedValue(new Error('Service unavailable'));

    const result = await handleSearchUsers(
      { query: 'Alice', limit: 10, offset: 0 },
      mockApiClient
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('SERVICE_UNAVAILABLE');
  });
});
```

#### Integration Testing with MCP Inspector

Use MCP Inspector to validate tool registration and end-to-end behavior:

```bash
# Build and test with MCP Inspector
npm run build
npx @modelcontextprotocol/inspector node dist/index.js
```

Verify in Inspector:
- All tools listed with correct names, descriptions, and schemas
- Tool annotations (readOnlyHint, destructiveHint) are accurate
- Input validation rejects malformed inputs with helpful errors
- Responses include `next_actions` and `suggestion` fields

---

## Documentation Requirements

- Provide clear documentation of all tools and capabilities
- Include working examples (at least 3 per major feature)
- Document security considerations
- Specify required permissions and access levels
- Document rate limits and performance characteristics

---

## Audit Logging Requirements

Every MCP server MUST implement audit logging:

- Generate a `correlation_id` for every incoming request
- Log tool invocations with: tool name, input hash (not raw input), output status, duration
- Include tenant context if multi-tenant (tenant_id, organization_id)
- Track the full tool chain for multi-step operations
- Log all security-relevant events (auth failures, attack pattern detections, escalations)

---

## MCP Protocol Primitives

MCP has three core primitives. Implement each one only where it fits. Use the decision guide in
[mcp-design-principles.md](mcp-design-principles.md#primitives-decision-framework); most servers need tools, and many need nothing else.

| Primitive | Purpose | Control | Registration |
|-----------|---------|---------|-------------|
| **Tools** | Actions with side effects | Model-invoked | `server.registerTool()` |
| **Resources** | Read-only data access | App-controlled | `server.registerResource()` |
| **Prompts** | Reusable templates | User-triggered | `server.registerPrompt()` |

### Prompts Registration

Prompts are reusable templates that users can trigger:

```typescript
server.registerPrompt(
  "code_review",
  {
    title: "Code Review",
    description: "Generate a structured code review for the given code",
    argsSchema: z.object({
      code: z.string().describe("Code to review"),
      language: z.string().describe("Programming language"),
      focus: z.enum(["security", "performance", "readability"]).optional(),
    }),
  },
  async ({ code, language, focus }) => ({
    messages: [{
      role: "user",
      content: {
        type: "text",
        text: `Review this ${language} code${focus ? ` with focus on ${focus}` : ''}:\n\n\`\`\`${language}\n${code}\n\`\`\`\n\nProvide:\n1. Summary\n2. Issues found (with severity)\n3. Suggested improvements\n4. Security considerations`,
      },
    }],
  })
);
```

Register a prompt when users repeatedly trigger the same multi-step workflow; skip prompts otherwise.
