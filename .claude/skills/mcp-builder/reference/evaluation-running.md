# MCP Server Evaluation -- Running Evaluations

## Setup

1. **Install dependencies** (Python 3.10+; MCP Python SDK v2, Anthropic SDK 2.x)

   ```bash
   pip install -r scripts/requirements.txt
   ```

2. **Authenticate to the Claude API**

   ```bash
   ant auth login        # browser sign-in; or: export ANTHROPIC_API_KEY=...
   ```

   Every evaluation run makes real, billed API calls (default model `claude-opus-5-5`).

## Evaluation File Format

Evaluation files use XML format with `<qa_pair>` elements:

```xml
<evaluation>
   <qa_pair>
      <question>Find the project created in Q2 2024 with the highest number of completed tasks. What is the project name?</question>
      <answer>Website Redesign</answer>
   </qa_pair>
   <qa_pair>
      <question>Search for issues labeled as "bug" closed in March 2024. Which user closed the most? Provide their username.</question>
      <answer>sarah_dev</answer>
   </qa_pair>
</evaluation>
```

## Running Evaluations

The evaluation script (`scripts/evaluation.py`) supports two transports: `stdio` and `http`
(Streamable HTTP). SSE is not supported because it was superseded by Streamable HTTP.

**Important:**
- **stdio**: put the server command after `--`. Everything after it goes to the server unchanged,
  so server flags like `python -m pkg` or `npx -y pkg` are never mistaken for harness options. The
  script launches and manages the server process; do not start it yourself. For Python, use the
  interpreter that has the server's dependencies installed.
- **stdio servers do not inherit your shell environment.** The child process gets only a minimal
  allow-list (`PATH`, `HOME`, ...). Every variable the server needs, API keys included, must be
  passed with `-e`. Use the bare form `-e GITHUB_TOKEN` for secrets: it copies the value from your
  environment, so the secret stays out of shell history and the process list.
- **http**: start the server yourself before running the evaluation. No `--` command.
- `-e` and `-H` take one value each; repeat the flag for more. A malformed value (`-H` without
  `:`), or a bare `-e KEY` that isn't set in your environment, stops the script with a usage
  error before any API call.

### 1. Local stdio server

TypeScript (build first, then run the compiled entry point):
```bash
npm run build
python scripts/evaluation.py evaluation.xml -- node dist/index.js
```

Python (a script, or a package run as a module):
```bash
python scripts/evaluation.py evaluation.xml -- python my_mcp_server.py
python scripts/evaluation.py evaluation.xml -- python -m my_mcp
```

With environment variables (`API_KEY` is copied from your environment, `DEBUG` is set inline):
```bash
export API_KEY=...        # PowerShell: $env:API_KEY = "..."
python scripts/evaluation.py evaluation.xml \
  -e API_KEY \
  -e DEBUG=true \
  -- node dist/index.js
```

### 2. Streamable HTTP server

```bash
python scripts/evaluation.py evaluation.xml \
  -t http \
  -u https://example.com/mcp \
  -H "Authorization: Bearer token123"
```

## Command-Line Options

```
usage: evaluation.py eval_file [options] [-- server_command ...]

positional arguments:
  eval_file             Path to evaluation XML file

options:
  -h, --help            Show help message
  -t, --transport       Transport type: stdio or http (default: stdio)
  -m, --model           Claude model to use (default: claude-opus-5-5)
  -o, --output          Output file for report, written as UTF-8 (default: print to stdout)
  --max-turns           Max model calls per task; a task still calling tools after
                        this scores 0 (default: 25)

stdio options:
  -e, --env             KEY=VALUE, or KEY to copy it from your environment (repeat for more)
  -- server_command     Command that starts the server; required for stdio

http options:
  -u, --url             MCP server URL
  -H, --header          HTTP header in 'Key: Value' format (repeat for more)
```

## Output

The evaluation script generates a detailed report including:

- **Summary Statistics**: Accuracy (correct/total), average task duration, average tool calls per task, total tool calls
- **Per-Task Results**: Prompt, expected response, actual response, correct/incorrect, final stop reason, duration, tool call details, agent feedback

A stop reason other than `end_turn` (for example `max_tokens` or `refusal`) means the agent never
produced a final answer, so that task scores 0. `max_turns_exceeded` is the harness's own value:
the agent was still calling tools when it hit `--max-turns`. That cap bounds the cost of a task
that loops; seeing it usually means a tool's output doesn't tell the agent it is done.

### Save Report to File

```bash
python scripts/evaluation.py evaluation.xml \
  -o evaluation_report.md \
  -- python my_server.py
```

## Complete Example Workflow

1. **Create evaluation file** (`my_evaluation.xml`):

```xml
<evaluation>
   <qa_pair>
      <question>Find the user who created the most issues in January 2024. What is their username?</question>
      <answer>alice_developer</answer>
   </qa_pair>
   <qa_pair>
      <question>Among PRs merged in Q1 2024, which repository had the highest number? Provide the repository name.</question>
      <answer>backend-api</answer>
   </qa_pair>
</evaluation>
```

2. **Install dependencies and authenticate**:
```bash
pip install -r scripts/requirements.txt
ant auth login        # or: export ANTHROPIC_API_KEY=...
```

3. **Run evaluation**:
```bash
export GITHUB_TOKEN=...   # PowerShell: $env:GITHUB_TOKEN = "..."
python scripts/evaluation.py my_evaluation.xml \
  -e GITHUB_TOKEN \
  -o github_eval_report.md \
  -- node dist/index.js
```

4. **Review the report** to see which questions passed/failed, read agent feedback, and identify areas for improvement.

## Troubleshooting

### Connection Errors
- **stdio**: `MCPError: Connection closed` at startup usually means the server process crashed.
  Run the command after `--` by hand to see its error (often a dependency missing from the
  interpreter you used).
- **http**: Check the URL is reachable and the headers are correct.
- **Auth failures from the server**: for stdio, the key must be passed with `-e` (`-e KEY` to copy
  it from your shell); exporting it is not enough on its own, because the server doesn't inherit
  your environment. For http, pass it with `-H`.

### Low Accuracy
- Review agent feedback for each task
- Check if tool descriptions are clear and comprehensive
- Verify input parameters are well-documented
- Consider whether tools return too much or too little data
- Ensure error messages are actionable

### Timeout Issues
- Check if tools return too much data
- Verify pagination is working correctly
- Consider simplifying complex questions

## Testing the Harness

The harness has its own tests. They don't call the network or the paid API:

```bash
cd scripts
pip install -r requirements.txt pytest
pytest test_evaluation.py
```
