import { normalize } from 'pathe';

import {
  codePointBoundaryStart,
  sliceOnCodePointBoundary,
} from '@moonshot-ai/core/utils/code-points';
import type { ContextMessage } from '#/agent/contextMemory/types';
import {
  isMediaPart,
  mediaKindOfPart,
  type ContentPart,
  type MediaPart,
  type ToolCall,
} from '@moonshot-ai/core/llm/message';

export const DEFAULT_KEEP_RECENT_TOOL_CALLS = 8;
export const DEFAULT_MAX_TOOL_RESULT_CHARS = 12_000;
export const DEFAULT_TOOL_RESULT_HEAD_CHARS = 4_000;
export const DEFAULT_TOOL_RESULT_TAIL_CHARS = 4_000;
export const DEFAULT_MIN_TOOL_RESULT_SAVINGS_CHARS = 2_000;
export const DEFAULT_MAX_TOOL_INPUT_FIELD_CHARS = 4_000;
export const DEFAULT_TOOL_INPUT_HEAD_CHARS = 1_200;
export const DEFAULT_TOOL_INPUT_TAIL_CHARS = 1_200;
export const DEFAULT_MIN_TOOL_INPUT_SAVINGS_CHARS = 800;
export const DEFAULT_MIN_SUPERSEDED_READ_CHARS = 1_000;

const NEWLINE_SNAP_WINDOW_CHARS = 300;
const MODEL_RENDERED_ERROR_PREFIX = '<system>ERROR: Tool execution failed.</system>';

const SLIMMABLE_RESULT_TOOL_NAMES: ReadonlySet<string> = new Set([
  'Read',
  'Bash',
  'Grep',
  'Glob',
  'Write',
  'Edit',
  'FetchURL',
  'WebSearch',
  'TaskOutput',
]);

const SLIMMABLE_INPUT_FIELDS_BY_TOOL: Readonly<Record<string, readonly string[]>> = {
  Write: ['content'],
  Edit: ['old_string', 'new_string'],
  Bash: ['command'],
};

export interface SlimCompactionHistoryOptions {
  readonly keepRecentToolCalls?: number;
  readonly maxToolResultChars?: number;
  readonly toolResultHeadChars?: number;
  readonly toolResultTailChars?: number;
  readonly minToolResultSavingsChars?: number;
  readonly maxToolInputFieldChars?: number;
  readonly toolInputHeadChars?: number;
  readonly toolInputTailChars?: number;
  readonly minToolInputSavingsChars?: number;
  readonly minSupersededReadChars?: number;
}

export interface SlimmedCompactionHistory {
  readonly messages: readonly ContextMessage[];
  readonly slimmedToolResults: number;
  readonly slimmedToolInputs: number;
  readonly deduplicatedReads: number;
  readonly strippedMediaParts: number;
  readonly modified: boolean;
}

interface ParsedReadSlice {
  readonly key: string;
  readonly rawPath: string;
}

export function slimCompactionHistory(
  messages: readonly ContextMessage[],
  options: SlimCompactionHistoryOptions = {},
): SlimmedCompactionHistory {
  const keepRecentToolCalls = Math.max(0, options.keepRecentToolCalls ?? DEFAULT_KEEP_RECENT_TOOL_CALLS);
  const maxToolResultChars = options.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;
  const toolResultHeadChars = options.toolResultHeadChars ?? DEFAULT_TOOL_RESULT_HEAD_CHARS;
  const toolResultTailChars = options.toolResultTailChars ?? DEFAULT_TOOL_RESULT_TAIL_CHARS;
  const minToolResultSavingsChars = options.minToolResultSavingsChars ?? DEFAULT_MIN_TOOL_RESULT_SAVINGS_CHARS;
  const maxToolInputFieldChars = options.maxToolInputFieldChars ?? DEFAULT_MAX_TOOL_INPUT_FIELD_CHARS;
  const toolInputHeadChars = options.toolInputHeadChars ?? DEFAULT_TOOL_INPUT_HEAD_CHARS;
  const toolInputTailChars = options.toolInputTailChars ?? DEFAULT_TOOL_INPUT_TAIL_CHARS;
  const minToolInputSavingsChars = options.minToolInputSavingsChars ?? DEFAULT_MIN_TOOL_INPUT_SAVINGS_CHARS;
  const minSupersededReadChars = options.minSupersededReadChars ?? DEFAULT_MIN_SUPERSEDED_READ_CHARS;

  const orderedCalls: ToolCall[] = [];
  const callById = new Map<string, ToolCall>();
  const toolResultsById = new Map<string, ContextMessage>();

  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls) {
        orderedCalls.push(call);
        callById.set(call.id, call);
      }
    } else if (message.role === 'tool') {
      toolResultsById.set(message.toolCallId, message);
    }
  }

  const recentToolCallIds = new Set(
    keepRecentToolCalls === 0
      ? []
      : orderedCalls.slice(-keepRecentToolCalls).map((call) => call.id),
  );

  const latestReadCallIdBySlice = new Map<string, string>();
  const readSlicesByCallId = new Map<string, ParsedReadSlice>();
  for (const call of orderedCalls) {
    const result = toolResultsById.get(call.id);
    if (isFailedToolResult(result)) continue;
    const slice = parseReadSlice(call);
    if (slice === undefined) continue;
    readSlicesByCallId.set(call.id, slice);
    latestReadCallIdBySlice.set(slice.key, call.id);
  }

  let slimmedToolResults = 0;
  let slimmedToolInputs = 0;
  let deduplicatedReads = 0;
  let strippedMediaParts = 0;
  const out: ContextMessage[] = [];
  let anyMessageChanged = false;

  for (const message of messages) {
    const mediaStripped = stripMediaFromContent(message.content);
    let nextContent = mediaStripped.content;
    let messageChanged = mediaStripped.strippedCount > 0;
    strippedMediaParts += mediaStripped.strippedCount;

    if (message.role === 'assistant' && message.toolCalls.length > 0) {
      let callsChanged = false;
      const nextCalls = message.toolCalls.map((call) => {
        if (recentToolCallIds.has(call.id)) return call;
        if (isFailedToolResult(toolResultsById.get(call.id))) return call;
        const slimmedCall = slimToolCallArguments(call, {
          maxFieldChars: maxToolInputFieldChars,
          headChars: toolInputHeadChars,
          tailChars: toolInputTailChars,
          minSavingsChars: minToolInputSavingsChars,
        });
        if (slimmedCall === call) return call;
        callsChanged = true;
        slimmedToolInputs += 1;
        return slimmedCall;
      });
      if (callsChanged || messageChanged) {
        anyMessageChanged = true;
        out.push({
          ...message,
          content: nextContent,
          toolCalls: callsChanged ? nextCalls : message.toolCalls,
        });
        continue;
      }
      out.push(message);
      continue;
    }

    if (message.role === 'tool' && !recentToolCallIds.has(message.toolCallId)) {
      const call = callById.get(message.toolCallId);
      const readSlice = readSlicesByCallId.get(message.toolCallId);
      if (
        readSlice !== undefined &&
        latestReadCallIdBySlice.get(readSlice.key) !== message.toolCallId
      ) {
        const textChars = textLengthOfParts(nextContent);
        if (textChars >= minSupersededReadChars) {
          const notice = `[Earlier Read output (${String(textChars)} chars) for "${readSlice.rawPath}" omitted for compaction because the same file range was read again later in this conversation.]`;
          nextContent = replaceTextParts(nextContent, notice);
          messageChanged = true;
          deduplicatedReads += 1;
        }
      } else if (call !== undefined && isSlimmableResultTool(call.name)) {
        const combinedText = joinTextParts(nextContent);
        if (combinedText.length > maxToolResultChars) {
          const excerpt = sliceHeadTailWithMarker(combinedText, {
            headChars: toolResultHeadChars,
            tailChars: toolResultTailChars,
            minSavingsChars: minToolResultSavingsChars,
            renderMarker: (omittedChars, omittedLines) =>
              `\n\n[... ${String(omittedChars)} chars (${String(omittedLines)} lines) omitted from earlier ${call.name} output for compaction; full output remains in the session event log ...]\n\n`,
          });
          if (excerpt !== undefined) {
            nextContent = replaceTextParts(nextContent, excerpt);
            messageChanged = true;
            slimmedToolResults += 1;
          }
        }
      }
    }

    if (messageChanged) {
      anyMessageChanged = true;
      out.push({ ...message, content: nextContent });
    } else {
      out.push(message);
    }
  }

  return {
    messages: anyMessageChanged ? out : messages,
    slimmedToolResults,
    slimmedToolInputs,
    deduplicatedReads,
    strippedMediaParts,
    modified: anyMessageChanged,
  };
}

function isSlimmableResultTool(toolName: string): boolean {
  return SLIMMABLE_RESULT_TOOL_NAMES.has(toolName) || toolName.startsWith('mcp__');
}

function isFailedToolResult(message: ContextMessage | undefined): boolean {
  if (message === undefined || message.role !== 'tool') return true;
  if (message.isError === true || message.attributes?.isError === true) return true;
  const firstText = message.content.find((part) => part.type === 'text');
  return firstText?.type === 'text' && firstText.text.startsWith(MODEL_RENDERED_ERROR_PREFIX);
}

function parseReadSlice(call: ToolCall): ParsedReadSlice | undefined {
  if (call.name !== 'Read' || call.arguments === null) return undefined;
  const parsed = tryParseObject(call.arguments);
  if (parsed === undefined) return undefined;
  const rawPath = parsed['path'];
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) return undefined;
  const normalizedPath = normalizeReadPath(rawPath);
  const lineOffset = typeof parsed['line_offset'] === 'number' ? parsed['line_offset'] : 1;
  const columnOffset = typeof parsed['column_offset'] === 'number' ? parsed['column_offset'] : 0;
  const nLines = typeof parsed['n_lines'] === 'number' ? parsed['n_lines'] : null;
  return {
    key: JSON.stringify([normalizedPath, lineOffset, columnOffset, nLines]),
    rawPath,
  };
}

function normalizeReadPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.includes('://')) return trimmed;
  return normalize(trimmed);
}

function slimToolCallArguments(
  call: ToolCall,
  limits: {
    readonly maxFieldChars: number;
    readonly headChars: number;
    readonly tailChars: number;
    readonly minSavingsChars: number;
  },
): ToolCall {
  const fields = SLIMMABLE_INPUT_FIELDS_BY_TOOL[call.name];
  if (fields === undefined || call.arguments === null) return call;
  const parsed = tryParseObject(call.arguments);
  if (parsed === undefined) return call;
  let changed = false;
  const nextArgs: Record<string, unknown> = { ...parsed };
  for (const field of fields) {
    const value = nextArgs[field];
    if (typeof value !== 'string' || value.length <= limits.maxFieldChars) continue;
    const excerpt = sliceHeadTailWithMarker(value, {
      headChars: limits.headChars,
      tailChars: limits.tailChars,
      minSavingsChars: limits.minSavingsChars,
      renderMarker: (omittedChars) =>
        `\n...[omitted ${String(omittedChars)} chars from ${call.name}.${field} for compaction]...\n`,
    });
    if (excerpt === undefined) continue;
    nextArgs[field] = excerpt;
    changed = true;
  }
  return changed ? { ...call, arguments: JSON.stringify(nextArgs) } : call;
}

function tryParseObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function stripMediaFromContent(content: readonly ContentPart[]): {
  readonly content: ContentPart[];
  readonly strippedCount: number;
} {
  if (!content.some(isMediaPart)) {
    return { content: content as ContentPart[], strippedCount: 0 };
  }
  let strippedCount = 0;
  const next: ContentPart[] = [];
  for (const part of content) {
    if (!isMediaPart(part)) {
      next.push(part);
      continue;
    }
    strippedCount += 1;
    next.push({ type: 'text', text: renderMediaPlaceholder(part) });
  }
  return { content: next, strippedCount };
}

function renderMediaPlaceholder(part: MediaPart): string {
  const kind = mediaKindOfPart(part);
  const name =
    part.type === 'image_url'
      ? part.imageUrl.name
      : part.type === 'video_url'
        ? part.videoUrl.name
        : undefined;
  return name !== undefined && name.length > 0
    ? `[${kind} "${name}" omitted for compaction]`
    : `[${kind} omitted for compaction]`;
}

function textLengthOfParts(content: readonly ContentPart[]): number {
  let total = 0;
  for (const part of content) {
    if (part.type === 'text') total += part.text.length;
  }
  return total;
}

function joinTextParts(content: readonly ContentPart[]): string {
  const texts: string[] = [];
  for (const part of content) {
    if (part.type === 'text') texts.push(part.text);
  }
  return texts.join('\n');
}

function replaceTextParts(content: readonly ContentPart[], replacementText: string): ContentPart[] {
  const nonText = content.filter((part) => part.type !== 'text');
  return [...nonText, { type: 'text', text: replacementText }];
}

function sliceHeadTailWithMarker(
  text: string,
  options: {
    readonly headChars: number;
    readonly tailChars: number;
    readonly minSavingsChars: number;
    readonly renderMarker: (omittedChars: number, omittedLines: number) => string;
  },
): string | undefined {
  if (text.length <= options.headChars + options.tailChars) return undefined;
  const headEnd = snapHeadBoundary(text, options.headChars);
  const tailStart = snapTailBoundary(text, Math.max(headEnd, text.length - options.tailChars));
  const omittedChars = tailStart - headEnd;
  if (omittedChars < options.minSavingsChars) return undefined;
  const omittedLines = countNewlines(text, headEnd, tailStart);
  const marker = options.renderMarker(omittedChars, omittedLines);
  if (omittedChars <= marker.length) return undefined;
  return `${text.slice(0, headEnd)}${marker}${text.slice(tailStart)}`;
}

function snapHeadBoundary(text: string, targetEnd: number): number {
  const safeEnd = sliceOnCodePointBoundary(text, targetEnd).length;
  const minEnd = Math.max(0, safeEnd - NEWLINE_SNAP_WINDOW_CHARS);
  const newline = text.lastIndexOf('\n', safeEnd);
  return newline >= minEnd && newline > 0 ? newline : safeEnd;
}

function snapTailBoundary(text: string, targetStart: number): number {
  const safeStart = codePointBoundaryStart(text, targetStart);
  const maxStart = Math.min(text.length, safeStart + NEWLINE_SNAP_WINDOW_CHARS);
  const newline = text.indexOf('\n', safeStart);
  return newline !== -1 && newline + 1 <= maxStart ? newline + 1 : safeStart;
}

function countNewlines(text: string, start: number, end: number): number {
  let lines = 0;
  for (let i = start; i < end; i++) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}
