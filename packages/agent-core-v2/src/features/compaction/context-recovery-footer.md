## Context Recovery
Earlier conversation records remain on disk in this agent's read-only event log:
  ${wire_path}
${window_lines}
Active workspace files, any live `## TODO List`, and recent steps are already attached in this context:
- Resume work directly: do not call `TodoList` just to inspect tasks already shown above, and when reading omitted lines of large files prefer targeted `Grep` + narrow `Read` (`line_offset`, `n_lines`) over concurrent full-file reads.
- Only inspect the event log if you need an exact historical command output or user wording not on disk: JSONL with `context.append_message` and `context.append_loop_event` (`content.part`, `tool.call`, `tool.result`; skip bookkeeping; `context.undo` retracts prior messages; subagents log to `agents/<agentId>/wire.jsonl`; spilled outputs cite `output_path`). Use `Grep` to find line `N`, then `Read(line_offset=N, n_lines=1)`.
