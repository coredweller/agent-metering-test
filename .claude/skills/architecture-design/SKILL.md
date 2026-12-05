---
name: architecture-design
description: This skill should be used when designing system architecture, API contracts, deployment topologies, or making technology decisions for full-stack applications.
allowed-tools: Bash, Read, Glob, Grep
argument-hint: "[system or feature to design]"
---

# Architecture Design Skill

Design system architecture, API contracts, deployment topologies, and technology decisions for full-stack applications — and review existing architecture against stated requirements.

**Supported Design Artifacts:**
- System context diagrams (Mermaid is primary choice, C4 model)
- Sequence diagrams (service interactions)
- API contracts — delegate to `openapi-spec-generation`
- Deployment topologies (Docker Compose, stack-agnostic starting point)
- Architecture Decision Records — drafted directly (Context / Decision / Consequences); no dedicated skill for this, the format doesn't need one

## When to Use

| Trigger | Example |
|---|---|
| New system/service design | "design the architecture for a notifications service" |
| Multi-service interaction | "how should the mobile app talk to the sync backend" |
| Deployment topology | "what's the docker-compose layout for local dev" |
| Technology choice with trade-offs | "should this be a queue or a webhook" |
| Reviewing an existing design | "review our current architecture for the payments flow" |

**Process:**

1. **Analyze Request**
   - Identify which artifacts the user needs
   - Determine scope: single service, multi-service, full system
   - Capture NFRs and constraints before drawing anything — expected scale, latency/availability targets, consistency requirements, team/infra constraints. Ask if the request doesn't state them; a diagram drawn against unstated requirements is a guess.
   - **Reviewing existing architecture** follows the same shape: read the current design/code, restate it as the same artifacts (context diagram, contracts, topology), then diff it against the NFRs above and name the gaps — don't just narrate what's there.

2. **Load Templates**
   - Read [reference/architecture-templates.md](reference/architecture-templates.md) for diagram and deployment starting points. They're intentionally stack-agnostic — adapt the placeholders to the project's actual tech stack (see CLAUDE.md's stack table) rather than defaulting to any one technology.
   - API contracts are never drafted inline here — always delegate to `openapi-spec-generation`, so the repo has one canonical contract template instead of two that can drift. An ADR is short enough (Context / Decision / Consequences) that drafting it directly is simpler than delegating — write it inline as part of the response.

3. **Generate Artifacts**
   - Use loaded templates as starting points, filled in with the project's real component and service names
   - Follow conventions from CLAUDE.md (package structure, naming, reactive patterns) for how each service is described, without duplicating those per-stack details here
   - Verify any version numbers or protocol choices that end up in a topology before presenting them (Context7, or the source's own docs) — don't carry forward a stale default

4. **Present and Iterate**
   - Show generated artifacts with explanations, including the trade-off behind each non-obvious choice
   - State which NFRs the design does and doesn't satisfy — a list, not a percentage
   - Offer refinement options (add services, change patterns, adjust topology)
   - If invoked via `/design-architecture`, save artifacts under `docs/architecture/`; otherwise present in-session unless the user asks for files

## Documentation Sources

Before making architecture decisions, consult these sources:

| Source | URL / Tool | Purpose |
|--------|-----------|---------|
| Docker | `https://docs.docker.com/llms.txt` | Container config, Compose, multi-stage builds |
| MCP Protocol | `https://modelcontextprotocol.io/llms-full.txt` | MCP integration architecture and patterns |
| All libraries | `Context7` MCP | Latest API references for any technology |

## Error Handling

**Unclear artifact type**: Ask user to specify (diagram, API contract, deployment, ADR).

**Ambiguous tech stack**: Default to project conventions in CLAUDE.md or ask for clarification if multiple options exist.

**Conflicting NFRs** (e.g. strong consistency vs. low latency, cost vs. availability): Surface the conflict explicitly and name the trade-off — don't silently pick one and present the design as if there were no tension.
