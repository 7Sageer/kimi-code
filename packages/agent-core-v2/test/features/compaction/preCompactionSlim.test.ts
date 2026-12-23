import { describe, expect, it } from 'vitest';

import type { ContextMessage } from '#/agent/contextMemory/types';
import { renderCompactionInstruction } from '#/features/compaction/compactionInstruction';
import { slimCompactionHistory } from '#/features/compaction/preCompactionSlim';
import type { ContentPart, ToolCall } from '@moonshot-ai/core/llm/message';

function toolCall(id: string, name: string, args: unknown): ToolCall {
  return {
    type: 'function',
    id,
    name,
    arguments: typeof args === 'string' ? args : JSON.stringify(args),
  };
}

function assistantCall(calls: ToolCall[], text = ''): ContextMessage {
  return {
    role: 'assistant',
    content: text.length > 0 ? [{ type: 'text', text }] : [],
    toolCalls: calls,
  };
}

function toolResult(
  toolCallId: string,
  output: string | ContentPart[],
  isError = false,
): ContextMessage {
  return {
    role: 'tool',
    toolCallId,
    content: typeof output === 'string' ? [{ type: 'text', text: output }] : output,
    ...(isError ? { isError: true } : {}),
  };
}

function textOf(message: ContextMessage): string {
  return message.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
}

describe('slimCompactionHistory', () => {
  it('exempts the recent tool call window while slimming older oversized tool results with head and tail preserved', () => {
    const oldLines = Array.from({ length: 500 }, (_, index) => `line-${String(index).padStart(4, '0')}:${'x'.repeat(40)}`).join('\n');
    const recentLines = Array.from({ length: 500 }, (_, index) => `recent-${String(index).padStart(4, '0')}:${'y'.repeat(40)}`).join('\n');
    const history: ContextMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'Investigate the logs' }] },
      assistantCall([toolCall('call-old', 'Bash', { command: 'cat app.log' })]),
      toolResult('call-old', oldLines),
      assistantCall([toolCall('call-recent-1', 'Bash', { command: 'cat recent1.log' })]),
      toolResult('call-recent-1', recentLines),
      assistantCall([toolCall('call-recent-2', 'Bash', { command: 'cat recent2.log' })]),
      toolResult('call-recent-2', recentLines),
    ];

    const slimmed = slimCompactionHistory(history, { keepRecentToolCalls: 2 });

    expect(slimmed.modified).toBe(true);
    expect(slimmed.slimmedToolResults).toBe(1);
    const oldResultText = textOf(slimmed.messages[2]!);
    expect(oldResultText.length).toBeLessThan(oldLines.length);
    expect(oldResultText).toContain('line-0000:');
    expect(oldResultText).toContain('line-0499:');
    expect(oldResultText).toContain('omitted from earlier Bash output for compaction');
    expect(textOf(slimmed.messages[4]!)).toBe(recentLines);
    expect(textOf(slimmed.messages[6]!)).toBe(recentLines);
    expect(textOf(history[2]!)).toBe(oldLines);
  });

  it('deduplicates superseded Read outputs on the same normalized file slice while keeping distinct line ranges', () => {
    const initialRead = `1\t${'a'.repeat(1_500)}\n2\t${'b'.repeat(1_500)}`;
    const rangedRead = `100\t${'r'.repeat(1_500)}`;
    const latestRead = `1\t${'a'.repeat(1_500)}\n2\t${'c'.repeat(1_500)}`;
    const history: ContextMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'Check config' }] },
      assistantCall([toolCall('read-1', 'Read', { path: './src//config.ts' })]),
      toolResult('read-1', initialRead),
      assistantCall([toolCall('read-range', 'Read', { path: 'src/config.ts', line_offset: 100, n_lines: 20 })]),
      toolResult('read-range', rangedRead),
      assistantCall([toolCall('read-2', 'Read', { path: 'src/config.ts' })]),
      toolResult('read-2', latestRead),
      assistantCall([toolCall('tail-1', 'Glob', { pattern: '*.ts' })]),
      toolResult('tail-1', 'src/config.ts'),
    ];

    const slimmed = slimCompactionHistory(history, { keepRecentToolCalls: 1 });

    expect(slimmed.modified).toBe(true);
    expect(slimmed.deduplicatedReads).toBe(1);
    expect(textOf(slimmed.messages[2]!)).toContain('Earlier Read output');
    expect(textOf(slimmed.messages[2]!)).toContain('was read again later in this conversation');
    expect(textOf(slimmed.messages[4]!)).toBe(rangedRead);
    expect(textOf(slimmed.messages[6]!)).toBe(latestRead);
  });

  it('slims oversized Write, Edit, and Bash input payloads while preserving metadata keys and valid JSON', () => {
    const bigContent = Array.from({ length: 200 }, (_, i) => `export const v${String(i)} = "${'z'.repeat(30)}";`).join('\n');
    const bigOld = `OLD_HEAD\n${'o'.repeat(5_000)}\nOLD_TAIL`;
    const bigNew = `NEW_HEAD\n${'n'.repeat(5_000)}\nNEW_TAIL`;
    const bigCmd = `cat <<'EOF' > /tmp/out.txt\n${'c'.repeat(5_000)}\nEOF`;

    const history: ContextMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'Apply edits' }] },
      assistantCall([
        toolCall('w1', 'Write', { path: 'src/generated.ts', mode: 'overwrite', content: bigContent }),
        toolCall('e1', 'Edit', { path: 'src/app.ts', old_string: bigOld, new_string: bigNew, replace_all: true }),
        toolCall('b1', 'Bash', { command: bigCmd, cwd: '/workspace', timeout: 30 }),
      ]),
      toolResult('w1', 'Wrote file'),
      toolResult('e1', 'Replaced 1 occurrence in src/app.ts'),
      toolResult('b1', 'done'),
      assistantCall([toolCall('recent', 'Glob', { pattern: '*' })]),
      toolResult('recent', 'src/app.ts'),
    ];

    const slimmed = slimCompactionHistory(history, { keepRecentToolCalls: 1 });

    expect(slimmed.modified).toBe(true);
    expect(slimmed.slimmedToolInputs).toBe(3);
    const assistant = slimmed.messages[1]!;
    expect(assistant.role).toBe('assistant');
    if (assistant.role !== 'assistant') return;

    const writeArgs = JSON.parse(assistant.toolCalls[0]!.arguments!) as {
      readonly path: string;
      readonly mode: string;
      readonly content: string;
    };
    expect(writeArgs.path).toBe('src/generated.ts');
    expect(writeArgs.mode).toBe('overwrite');
    expect(writeArgs.content).toContain('export const v0 =');
    expect(writeArgs.content).toContain('export const v199 =');
    expect(writeArgs.content).toContain('omitted');
    expect(writeArgs.content.length).toBeLessThan(bigContent.length);

    const editArgs = JSON.parse(assistant.toolCalls[1]!.arguments!) as {
      readonly path: string;
      readonly replace_all: boolean;
      readonly old_string: string;
      readonly new_string: string;
    };
    expect(editArgs.path).toBe('src/app.ts');
    expect(editArgs.replace_all).toBe(true);
    expect(editArgs.old_string).toContain('OLD_HEAD');
    expect(editArgs.old_string).toContain('OLD_TAIL');
    expect(editArgs.new_string).toContain('NEW_HEAD');
    expect(editArgs.new_string).toContain('NEW_TAIL');

    const bashArgs = JSON.parse(assistant.toolCalls[2]!.arguments!) as {
      readonly cwd: string;
      readonly timeout: number;
      readonly command: string;
    };
    expect(bashArgs.cwd).toBe('/workspace');
    expect(bashArgs.timeout).toBe(30);
    expect(bashArgs.command).toContain("cat <<'EOF'");
    expect(bashArgs.command.length).toBeLessThan(bigCmd.length);
  });

  it('never slims tool call arguments when the paired tool result ended in error or is missing', () => {
    const bigOld = `ERR_OLD_HEAD\n${'o'.repeat(6_000)}\nERR_OLD_TAIL`;
    const bigNew = `ERR_NEW_HEAD\n${'n'.repeat(6_000)}\nERR_NEW_TAIL`;
    const bigContent = 'w'.repeat(6_000);
    const history: ContextMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'Try patching' }] },
      assistantCall([
        toolCall('err-flag', 'Edit', { path: 'src/a.ts', old_string: bigOld, new_string: bigNew }),
        toolCall('err-rendered', 'Write', { path: 'src/b.ts', content: bigContent }),
        toolCall('unanswered', 'Write', { path: 'src/c.ts', content: bigContent }),
      ]),
      toolResult('err-flag', 'String not found', true),
      toolResult('err-rendered', '<system>ERROR: Tool execution failed.</system>\nPermission denied'),
      assistantCall([toolCall('recent', 'Glob', { pattern: '*' })]),
      toolResult('recent', 'src/a.ts'),
    ];

    const slimmed = slimCompactionHistory(history, { keepRecentToolCalls: 1 });

    expect(slimmed.slimmedToolInputs).toBe(0);
    const assistant = slimmed.messages[1]!;
    if (assistant.role !== 'assistant') return;
    expect(JSON.parse(assistant.toolCalls[0]!.arguments!)).toEqual({
      path: 'src/a.ts',
      old_string: bigOld,
      new_string: bigNew,
    });
    expect(JSON.parse(assistant.toolCalls[1]!.arguments!)).toEqual({
      path: 'src/b.ts',
      content: bigContent,
    });
    expect(JSON.parse(assistant.toolCalls[2]!.arguments!)).toEqual({
      path: 'src/c.ts',
      content: bigContent,
    });
  });

  it('strips media parts to lightweight text placeholders and leaves interactive/state tools untouched', () => {
    const bigInteractiveOutput = 'q'.repeat(16_000);
    const history: ContextMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look at this screenshot' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA', name: 'ui.png' } },
        ],
      },
      assistantCall([toolCall('ask-1', 'AskUserQuestion', { question: 'Which one?' })]),
      toolResult('ask-1', bigInteractiveOutput),
      assistantCall([toolCall('recent', 'Glob', { pattern: '*' })]),
      toolResult('recent', 'ui.png'),
    ];

    const slimmed = slimCompactionHistory(history, { keepRecentToolCalls: 1 });

    expect(slimmed.modified).toBe(true);
    expect(slimmed.strippedMediaParts).toBe(1);
    expect(slimmed.slimmedToolResults).toBe(0);
    expect(slimmed.messages[0]!.content).toEqual([
      { type: 'text', text: 'Look at this screenshot' },
      { type: 'text', text: '[image "ui.png" omitted for compaction]' },
    ]);
    expect(textOf(slimmed.messages[2]!)).toBe(bigInteractiveOutput);
  });

  it('renders the omitted tool content anti-hallucination note only when slimming occurred', () => {
    const plain = renderCompactionInstruction({});
    const slimmed = renderCompactionInstruction({
      hasSlimmedToolContent: true,
      customInstruction: 'Keep SQL queries',
    });

    expect(plain).not.toContain('omitted middle segments');
    expect(slimmed).toContain('Do not guess or fabricate details from omitted middle segments');
    expect(slimmed).toContain('Optional user instruction:\nKeep SQL queries');
  });
});
