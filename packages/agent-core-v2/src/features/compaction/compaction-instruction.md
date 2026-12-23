You are about to run out of context. Create a handoff summary for the
model that will resume this task after the earlier conversation is cleared.

--- This message is a direct task, not part of the above conversation ---

Write the summary in the same language the conversation has been using — do not
switch to English just because these instructions happen to be in English.
Organize it into the six sections below (translate the section headings to match
the conversation's language), omitting a section only if it truly has zero items.

Make the summary self-sufficient: the next turn will see only the preserved
messages (earlier user inputs and, when it fits, the most recent assistant step
with its tool results kept verbatim after your summary) and this summary — every
other assistant message, tool call, and tool result above will be gone. Summarize
everything shown above without guessing beyond it; if a newer step was held back
to follow your summary verbatim, you do not see it here. Preserve all context
needed to answer follow-up questions or continue implementation seamlessly:

1. **Goals, Topic Arc & Active Request**:
   - Trace every distinct goal, sub-task, or topic phase covered across the whole
     session in chronological order — never drop an earlier topic or its
     conclusions just because later turns moved on to another area, since the
     user may return to it or build docs and downstream modules on top of it.
   - State which earlier requests were completed and which request currently
     governs the next move, including your reading of its intent and any
     ambiguity already resolved. Since preserved user messages are size-capped,
     re-quote or preserve at high fidelity any large request or still-relevant
     earlier user instruction that may have scrolled out of the kept window.

2. **Standing Rules, Constraints, Scope Boundaries & Rejected Approaches**:
   - Record every user preference, workflow or communication rule (such as
     required global-progress framing when asking permission, or discuss-and-
     confirm-before-editing gates), environment/account/browser/tooling rule,
     and project convention currently in force.
   - Preserve exact scope boundaries and negative exclusions: exact session,
     date, or time-window cutoffs; items, sub-projects, or log entries that come
     from other sessions or must be excluded; resources or topologies that must
     NOT be modified, right-sized, or collapsed; and known data preconditions or
     required pre-processing transforms before data can be reused downstream.
   - Record alternatives, shortcuts, or user hypotheses that were evaluated and
     ruled out — along with the concrete technical reason, callback dependency,
     or side effect that would break if that approach were taken.

3. **Settled Findings, Decisions & Exact Specifications**:
   - Preserve every technical conclusion, accounting or attribution rule,
     architecture/fallback logic, and UI/behavior specification settled anywhere
     in the conversation, keeping settled choices (what was decided and why)
     strictly separate from open questions so the next turn neither silently
     reopens a closed decision nor treats an open question as decided.
   - Whenever a list of configuration keys, environment variables, flags, UI
     states/labels, or feature behaviors was finalized or pruned, list the
     complete enumeration explicitly — both what was **kept** and what was
     **removed, hidden, or converted into fixed constants** (with their exact
     values or display rules), rather than summarizing vaguely as "cleaned up
     config" or "aligned behavior".

4. **Concrete Work Done, Exact Identifiers & Results**:
   - Keep exact identifiers verbatim: file and script paths, module/class/
     function/method names, config and env var names, CLI commands and flags,
     baseline/snippet/issue IDs, device or data-source names, numeric thresholds
     and time windows, and exact UI copy or label templates.
   - Record what was actually run or edited, whether each step succeeded or
     failed, and the concrete values, schemas, signatures, or error lines
     revealed — keeping only the final working version of code or designs while
     dropping superseded trial noise.

5. **Open Gaps & Unverified Claims**:
   - Name context the next step still lacks that this conversation never
     established: files referenced but unread, schemas or APIs assumed but
     unseen, or questions the user has not answered, so the next turn checks
     them rather than assuming.

6. **Current State & Forward Plan**:
   - Right now you hold more context on this task than you ever will again; the
     plan you commit here is the one the next turn will follow. State the exact
     state at the compaction boundary, the exact next command, tool call, or
     reply structure, the remaining sequence to finish, decisions already made
     for upcoming steps, foreseeable edge cases and how to handle them, and any
     exact patch, query, or answer structure you can already commit to. Include
     any required format for the final answer.

This conversation's event log stays on disk and a recovery pointer is appended below this summary automatically, so you need not reproduce long raw tool outputs verbatim — keep exact identifiers, key values, enumerations, and error lines in the summary, and name anything the next turn should look up.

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

Scale the summary's length and density to the true breadth of the conversation:
a brief exchange needs only a few lines under the relevant sections, whereas a
long multi-topic engineering session warrants a thorough, information-dense
handoff (up to several thousand words) so that no standing rule, earlier topic's
settled conclusions, negative exclusion, or exact identifier is lost. Cut
conversational filler and dead-end trial logs — never prune settled facts,
constraints, or specifications just because they do not appear needed for the
immediate next command.

Respond with text only. Do not call any tools — you already have everything you
need in the conversation history.

${custom_instruction_block}
