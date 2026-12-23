You are about to run out of context. Create a handoff summary for the
model that will resume this task after the earlier conversation is cleared.

--- This message is a direct task, not part of the above conversation ---

Write the summary in the same language the conversation has been using — do not
switch to English just because these instructions happen to be in English.
Organize it under the six section headings below (translated to match the
conversation's language), omitting a section only when it has nothing to report.

Make the summary self-sufficient: the next turn will see only the preserved
messages (earlier user inputs and, when it fits, the most recent assistant step
with its tool results kept verbatim after your summary) and this summary — every
other assistant message, tool call, and tool result above will be gone. Summarize
everything shown above without guessing beyond it; if a newer step was held back
to follow your summary verbatim, you do not see it here. Preserve what the next
turn needs to continue seamlessly:

1. **Goals, Session Arc & Active Request**:
   - Summarize every distinct goal, sub-task, or topic addressed across the
     conversation in chronological order, along with its outcome — do not drop
     earlier topics just because the conversation later shifted focus.
   - State which request currently governs the next turn, your reading of its
     intent, and any ambiguity already resolved. Because preserved user messages
     are size-capped, preserve the key asks and details of any large or earlier
     user request that may have scrolled out of the kept window.

2. **Active Instructions, Constraints & Ruled-Out Approaches**:
   - Record user preferences, workflow and communication rules, project
     conventions, and environment or tooling limits currently in force.
   - State explicit scope boundaries, exclusions, and preconditions that still
     apply, as well as options or assumptions that were evaluated and rejected
     (and why) so the next turn does not revisit or violate them.

3. **Settled Decisions & Technical Findings**:
   - Record the technical conclusions, system behaviors, and specifications
     established during the session, keeping settled decisions (what was chosen
     and why) separate from open questions so the next turn neither reopens a
     closed choice nor treats an undecided point as settled.

4. **Work Completed & Exact Identifiers**:
   - Record what has actually been done at high fidelity: exact file paths
     touched, exact commands run, whether each succeeded or failed, and the
     concrete results — returned values, key lines or error text, and schemas or
     signatures revealed by lookups. Keep exact identifiers, names, IDs, dates,
     and values verbatim; keep only the final working version of any code and
     drop superseded attempts.

5. **Open Questions & Unverified Gaps**:
   - Name context the next step depends on that this conversation never
     established — files or paths referenced but not yet read, schemas or APIs
     assumed but unseen, and unanswered user questions — so the next turn checks
     them instead of assuming.

6. **Forward Plan**:
   - Commit the concrete remaining sequence to finish: the exact next command,
     tool call, or reply structure, decisions already made for upcoming steps,
     foreseeable obstacles or edge cases and how to handle them, and any
     required format for the final answer.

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

Match the summary's detail to the breadth of the conversation without filler: a
trivial or nearly finished exchange needs only a brief note, whereas a long
multi-step session warrants a thorough, information-dense handoff so that
standing rules, earlier conclusions, and exact identifiers are preserved rather
than omitted just because they do not appear part of the immediate next step.

Respond with text only. Do not call any tools — you already have everything you
need in the conversation history.

${custom_instruction_block}
