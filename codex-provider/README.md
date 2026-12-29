# codex-provider

Phase 0 of codex-status-line: a hello-world status line provider for the Codex CLI, with four selectable lines.

Codex does not run a status line command the way Claude Code does. It reads an
MCP resource about once a second and draws the UI tree it gets back. This
folder holds a dependency-free MCP server that proves that path before any
ccstatusline code is wired to it.

## Files

| File | What it is |
| --- | --- |
| `hello-provider.mjs` | The MCP server. Plain Node, no packages. |
| `test-hello.mjs` | Protocol self-test against the Codex 0.172 limits. |

## Test without Codex

```sh
node codex-provider/test-hello.mjs
```

## Try it in Codex (0.171 or later)

1. Register the server at user level:

   ```sh
   codex mcp add codex-status-line -- node /absolute/path/to/codex-provider/hello-provider.mjs
   ```

2. In Codex, run `/experimental`, tick **Custom status line**, and restart Codex.
3. Start a new conversation, run `/statusline`, pick **Choose a status line provider**.
4. Select each line in turn and note what the footer shows. F2 shows the error if the footer falls back.

## What each line answers

The names are the ones Codex shows in the provider picker, each prefixed with `codex-status-line:`.

| Line | Question | Pass looks like |
| --- | --- | --- |
| compact | Does the plumbing work at all? | Model, effort, folder, context used, usage allowances and run state in theme colours, on one wrapping row |
| hello (powerline) | Can row backgrounds draw ccstatusline's look? | Solid colour blocks joined by triangle separators, with padding inside each block |
| hello (two lines) | Can the footer hold more than one line? | "line 2" appears under "line 1", not beside it |
| hello (stacked powerline) | Can powerline rows stack? | Three rows of colour blocks, one under another |

## Results so far

Codex CLI 0.172.0 on macOS, 28 December 2026:

| Line | Result |
| --- | --- |
| compact | Pass |
| hello (powerline) | Pass: colour blocks, separators and padding all render |
| hello (two lines) | Pass: the second line sits under the first |
| hello (stacked powerline) | Not run yet |

Not yet run on Windows.

To remove it again: `codex mcp remove codex-status-line`.
