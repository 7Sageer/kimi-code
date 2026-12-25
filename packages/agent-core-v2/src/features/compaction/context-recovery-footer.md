## Context Recovery
Earlier conversation records remain on disk in this agent's read-only event log:
  ${wire_path}
${window_lines}
Active workspace files and recent steps are already attached in this context — only inspect the event log if you need an exact historical command output or user wording not shown here.
- Format: JSONL (`context.append_message` for prompts; `context.append_loop_event` for `content.part`, `tool.call`, `tool.result`; skip bookkeeping records; `context.undo` retracts prior messages). Large spilled outputs cite an `output_path`; each subagent logs to `agents/<agentId>/wire.jsonl`.
- Lookup: `Grep` for a keyword to find the line number, then `Read` (`line_offset=N, n_lines=1`) or `sed -n 'Np' <file> | jq -r '.event.result.output'`.
