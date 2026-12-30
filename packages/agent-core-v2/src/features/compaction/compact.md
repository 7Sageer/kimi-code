You are about to run out of context. Create a handoff summary for the
model that will resume this conversation after the earlier conversation is
cleared.

--- This message is a direct task, not part of the above conversation ---

CRITICAL: Respond with TEXT ONLY wrapped in <summary>...</summary> tags. Do NOT call any tools — tool calls are disabled during compaction and will be rejected. Even if the last message above is an unanswered user question or an unfinished step, do NOT answer or execute it; your only job right now is to summarize the conversation state.

Do not impose rigid section headings; let the shape follow the task. Write it
in the same language the conversation has been using — do not switch to English
just because these instructions happen to be in English.

Make the summary self-sufficient: the next turn will see only the preserved
messages (earlier user inputs and, when it fits, the most recent assistant step
with its tool results kept verbatim after your summary) and this summary — every
other assistant message, tool call, and tool result above will be gone. Summarize
only what you see above. Any step kept verbatim has been left out of this
request. Treat omitted tool results as unknown. In your own words, preserve:

- What the latest request is actually asking for: your reading of its intent and
  any ambiguity you have already resolved — not a re-transcription, since what
  fits is kept verbatim in the preserved messages. But those kept messages are
  size-capped, so a long request is truncated there: if the latest request is
  large (a big paste or file), preserve the parts at risk of being dropped —
  above all the actual ask. If several requests are in play, say which one governs
  the next move, and re-quote any still-relevant earlier request that may have
  scrolled out of the kept messages.
- The instructions and constraints in force (user preferences, project rules,
  environment and tooling limits), keeping decisions you have already settled
  (what you chose and why) separate from questions still open, so you neither
  silently reopen a closed choice nor treat an undecided point as decided.
- What you did and learned across the conversation, including earlier
  completed requests and any prior summary above. Preserve findings from
  earlier investigations even when they are unrelated to the current subtask.
  Prioritize concrete findings over the sequence of commands you ran. Keep
  exact values, file paths, key lines, error text, schemas, and signatures.
  Include exact commands and their outcomes when needed to verify or resume work.
  Keep only the final working version of any code; drop intermediate attempts
  and already-resolved errors.
- What you still don't know: context the next step depends on that this
  conversation never established — files or paths referenced but not yet read,
  schemas or APIs assumed but unseen, questions the user has not answered. Name
  these gaps so the next turn goes and checks them instead of assuming.
- The immediate next step, if any, and any plan already agreed on. Avoid
  speculating about future implementation details.

This conversation's event log stays on disk and a recovery pointer is appended below this summary automatically, so you need not reproduce long outputs verbatim — keep exact identifiers, key values and error lines, and name anything the next turn should look up.

Your TODO list is re-attached automatically below this summary from its live
source, so do not transcribe it — copying it wastes space and can contradict the
live version. What that list cannot hold is the reasoning between tasks — why one
was reordered or dropped, or a decision on one that constrains another — so
record that instead.

Be honest about uncertainty. If an earlier step claimed something was done but
was never verified (tests "passing", a fix "working", a file "created"), say so
plainly and treat it as unverified rather than fact — re-check before relying
on it. Likewise, if the code a check covers changed after it passed, mark that
result as unverified.

Keep the summary proportional to the conversation: a long session warrants
detail, while a trivial exchange needs only a sentence or two.

Wrap your entire handoff summary inside <summary>...</summary> tags and output nothing outside those tags. Respond with text only — do NOT call any tools; you already have everything you need in the conversation history.

${custom_instruction_block}
