import { renderPrompt } from '#/_base/utils/render-prompt';

import compactionInstructionTemplate from './compaction-instruction.md?raw';

export interface CompactionInstructionInput {
  readonly customInstruction?: string;
  readonly hasSlimmedToolContent?: boolean;
}

const OMITTED_TOOL_CONTENT_NOTE =
  '\nSome oversized earlier tool inputs or outputs above were trimmed with `[... omitted ...]` notices for this compaction request. Do not guess or fabricate details from omitted middle segments; preserve the exact identifiers, paths, and results still visible, and if the next step depends on omitted details, note which file or event-log entry the resuming turn should inspect.\n';

export function renderCompactionInstruction(input: CompactionInstructionInput): string {
  const customInstruction = input.customInstruction?.trim() ?? '';
  return renderPrompt(compactionInstructionTemplate, {
    omitted_tool_content_block:
      input.hasSlimmedToolContent === true ? OMITTED_TOOL_CONTENT_NOTE : '',
    custom_instruction_block:
      customInstruction.length > 0 ? `\nOptional user instruction:\n${customInstruction}\n` : '',
  }).trimEnd();
}
