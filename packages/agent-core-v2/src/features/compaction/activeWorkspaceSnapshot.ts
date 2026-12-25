import type { ContextMessage } from '#/agent/contextMemory/types';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { EnvironmentLease } from '#/environment/environment';
import { EnvironmentError } from '#/environment/environmentRegistry';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotFound } from '#/os/interface/hostFsErrors';
import {
  hostWorkspacePathSemantics,
  isWithinWorkspace,
  resolveWorkspacePath,
  type WorkspacePathSemantics,
} from '#/session/workspaceContext/workspacePaths';

export const ACTIVE_WORKSPACE_SNAPSHOT_HEADING = '## Workspace Activity & Live File Snapshots';
export const MAX_ACTIVE_WORKSPACE_SNAPSHOT_TOKENS = 20_000;
export const MAX_SINGLE_FILE_SNAPSHOT_TOKENS = 4_500;
export const MAX_ACTIVE_SNAPSHOT_FILES = 5;

const MAX_SNAPSHOT_FULL_READ_BYTES = 512 * 1024;
const MIN_FILE_EXCERPT_BUDGET_TOKENS = 450;
const MAX_FOCUS_HEADER_TOKENS = 900;
const MAX_INDEX_MODIFIED_FILES = 12;
const MAX_INDEX_READ_FILES = 8;
const MAX_RECENT_BASH_COMMANDS = 5;
const MAX_COMMAND_DISPLAY_CHARS = 110;
const MAX_EDIT_SNIPPET_TRACK_CHARS = 4_000;

const EXCLUDED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  '.pytest_cache',
  '.mypy_cache',
  '.next',
  '.turbo',
]);

const EXCLUDED_BASENAMES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'poetry.lock',
  'uv.lock',
  'gemfile.lock',
  'composer.lock',
  'wire.jsonl',
]);

interface ToolOutcome {
  readonly isError: boolean;
  readonly text: string;
}

interface TouchedFileStats {
  readonly rawPath: string;
  writeCount: number;
  editCount: number;
  readCount: number;
  lastModifiedSeq: number;
  lastTouchedSeq: number;
  lastEditSnippet?: string;
  lastEditSnippetSeq: number;
  lastReadOffset?: number;
  lastReadCount?: number;
  lastReadRangeSeq: number;
}

interface FocusLineRange {
  readonly startZero: number;
  readonly endExclusive: number;
}

interface BashCommandRecord {
  readonly command: string;
  readonly failed: boolean;
}

interface DiskReadResult {
  readonly status: 'ok' | 'missing' | 'skipped';
  readonly displayPath: string;
  readonly content?: string;
}

export interface RenderActiveWorkspaceSnapshotInput {
  readonly compactedMessages: readonly ContextMessage[];
  readonly preservedMessages: readonly ContextMessage[];
  readonly environment: IAgentEnvironmentService | undefined;
  readonly estimateText: (text: string) => number;
  readonly maxTokens: number;
}

export async function renderActiveWorkspaceSnapshot(
  input: RenderActiveWorkspaceSnapshotInput,
): Promise<string | undefined> {
  if (input.maxTokens < 300) return undefined;
  const outcomes = collectToolOutcomes(input.compactedMessages);
  const { touchedByRawPath, bashCommands } = extractCompactedActivity(
    input.compactedMessages,
    outcomes,
  );
  if (touchedByRawPath.size === 0 && bashCommands.length === 0) return undefined;

  const preservedFullReads = collectPreservedFullReadRawPaths(input.preservedMessages);
  let lease: EnvironmentLease | undefined;
  if (input.environment !== undefined) {
    try {
      lease = input.environment.acquire(['fs']);
    } catch (error) {
      if (!(error instanceof EnvironmentError)) {
        lease = undefined;
      }
    }
  }

  try {
    const fs = lease?.environment.fs;
    const pathSemantics: WorkspacePathSemantics =
      lease?.environment.path ?? hostWorkspacePathSemantics;
    const roots = input.environment?.workspaceRoots();
    const workDir = roots?.workDir;
    const additionalDirs = roots?.additionalDirs ?? [];

    const mergedFiles = mergeByResolvedPath(
      touchedByRawPath,
      pathSemantics,
      workDir,
    );
    const preservedResolved = resolveRawPathSet(
      preservedFullReads,
      pathSemantics,
      workDir,
    );

    const inWorkspaceFiles = [...mergedFiles.values()].filter(
      (entry) =>
        workDir === undefined ||
        isWithinWorkspace(pathSemantics, workDir, additionalDirs, entry.absPath),
    );
    if (inWorkspaceFiles.length === 0 && bashCommands.length === 0) return undefined;

    const modifiedFiles = inWorkspaceFiles
      .filter((entry) => entry.stats.writeCount + entry.stats.editCount > 0)
      .toSorted((a, b) => b.stats.lastModifiedSeq - a.stats.lastModifiedSeq);
    const readOnlyFiles = inWorkspaceFiles
      .filter((entry) => entry.stats.writeCount + entry.stats.editCount === 0 && entry.stats.readCount > 0)
      .toSorted((a, b) => {
        const aMulti = a.stats.readCount >= 2 ? 1 : 0;
        const bMulti = b.stats.readCount >= 2 ? 1 : 0;
        if (bMulti !== aMulti) return bMulti - aMulti;
        return b.stats.lastTouchedSeq - a.stats.lastTouchedSeq;
      });

    const rankedCandidates = [...modifiedFiles, ...readOnlyFiles];
    const missingPaths = new Set<string>();
    const diskCache = new Map<string, DiskReadResult>();

    if (fs !== undefined && workDir !== undefined) {
      for (const candidate of rankedCandidates) {
        if (!isWithinWorkspace(pathSemantics, workDir, additionalDirs, candidate.absPath)) {
          diskCache.set(candidate.absPath, { status: 'skipped', displayPath: candidate.displayPath });
          continue;
        }
        if (isExcludedSnapshotPath(candidate.displayPath)) {
          diskCache.set(candidate.absPath, { status: 'skipped', displayPath: candidate.displayPath });
          continue;
        }
        const readResult = await readWorkspaceUtf8File(fs, candidate.absPath, candidate.displayPath);
        if (readResult.status === 'missing') {
          missingPaths.add(candidate.absPath);
        }
        diskCache.set(candidate.absPath, readResult);
      }
    }

    const indexLines: string[] = [ACTIVE_WORKSPACE_SNAPSHOT_HEADING];
    if (modifiedFiles.length > 0) {
      const items = modifiedFiles.slice(0, MAX_INDEX_MODIFIED_FILES).map((entry) => {
        const edits = entry.stats.writeCount + entry.stats.editCount;
        const missingTag = missingPaths.has(entry.absPath) ? ', missing on disk' : '';
        return `\`${entry.displayPath}\` (${String(edits)}x edit/write${missingTag})`;
      });
      const extra = modifiedFiles.length > MAX_INDEX_MODIFIED_FILES
        ? `, +${String(modifiedFiles.length - MAX_INDEX_MODIFIED_FILES)} more`
        : '';
      indexLines.push(`- Modified before compaction: ${items.join(', ')}${extra}`);
    }
    if (readOnlyFiles.length > 0) {
      const items = readOnlyFiles.slice(0, MAX_INDEX_READ_FILES).map((entry) => {
        const missingTag = missingPaths.has(entry.absPath) ? ', missing on disk' : '';
        return `\`${entry.displayPath}\` (${String(entry.stats.readCount)}x read${missingTag})`;
      });
      const extra = readOnlyFiles.length > MAX_INDEX_READ_FILES
        ? `, +${String(readOnlyFiles.length - MAX_INDEX_READ_FILES)} more`
        : '';
      indexLines.push(`- Read before compaction: ${items.join(', ')}${extra}`);
    }
    if (bashCommands.length > 0) {
      const renderedCmds = bashCommands
        .map((entry) => `\`${entry.command}\` (${entry.failed ? 'failed' : 'ok'})`)
        .join('; ');
      indexLines.push(`- Recent Bash commands: ${renderedCmds}`);
    }

    const baseSection = indexLines.join('\n');
    let usedTokens = input.estimateText(baseSection);
    if (usedTokens > input.maxTokens) return undefined;

    const blocks: string[] = [];
    let attachedCount = 0;
    for (const candidate of rankedCandidates) {
      if (attachedCount >= MAX_ACTIVE_SNAPSHOT_FILES) break;
      if (preservedResolved.has(candidate.absPath)) continue;
      const disk = diskCache.get(candidate.absPath);
      if (disk?.status !== 'ok' || disk.content === undefined) continue;

      const remaining = input.maxTokens - usedTokens;
      if (remaining < MIN_FILE_EXCERPT_BUDGET_TOKENS) break;
      const perFileBudget = Math.min(MAX_SINGLE_FILE_SNAPSHOT_TOKENS, remaining);
      const renderedBlock = formatFileSnapshotBlock(
        candidate.displayPath,
        candidate.stats,
        disk.content,
        perFileBudget,
        input.estimateText,
      );
      if (renderedBlock === undefined) continue;
      const blockTokens = input.estimateText(renderedBlock);
      if (usedTokens + blockTokens > input.maxTokens) continue;
      blocks.push(renderedBlock);
      usedTokens += blockTokens;
      attachedCount += 1;
    }

    if (blocks.length === 0) {
      return baseSection;
    }
    const note =
      'The file snapshots below are read directly from live disk at compaction time — use them directly for reasoning and `Edit` instead of re-reading unchanged lines. When you do need omitted lines from a large file, locate the symbol with `Grep` and `Read` a narrow slice (`line_offset`, `n_lines`) rather than reading whole files.';
    const withNote = `${baseSection}\n\n${note}\n\n${blocks.join('\n\n')}`;
    if (input.estimateText(withNote) <= input.maxTokens) {
      return withNote;
    }
    return `${baseSection}\n\n${blocks.join('\n\n')}`;
  } finally {
    lease?.dispose();
  }
}

function collectToolOutcomes(messages: readonly ContextMessage[]): Map<string, ToolOutcome> {
  const outcomes = new Map<string, ToolOutcome>();
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    const text = extractMessageText(message);
    const failed =
      message.isError === true ||
      text.startsWith('<system>ERROR:') ||
      text.startsWith('Error:');
    outcomes.set(message.toolCallId, { isError: failed, text });
  }
  return outcomes;
}

function extractCompactedActivity(
  messages: readonly ContextMessage[],
  outcomes: ReadonlyMap<string, ToolOutcome>,
): {
  readonly touchedByRawPath: Map<string, TouchedFileStats>;
  readonly bashCommands: BashCommandRecord[];
} {
  const touchedByRawPath = new Map<string, TouchedFileStats>();
  const bashCommands: BashCommandRecord[] = [];
  let seq = 0;

  const ensureEntry = (rawPath: string): TouchedFileStats => {
    const existing = touchedByRawPath.get(rawPath);
    if (existing !== undefined) return existing;
    const created: TouchedFileStats = {
      rawPath,
      writeCount: 0,
      editCount: 0,
      readCount: 0,
      lastModifiedSeq: -1,
      lastTouchedSeq: -1,
      lastEditSnippetSeq: -1,
      lastReadRangeSeq: -1,
    };
    touchedByRawPath.set(rawPath, created);
    return created;
  };

  for (const message of messages) {
    if (message.role !== 'assistant' || message.toolCalls.length === 0) continue;
    for (const call of message.toolCalls) {
      const outcome = outcomes.get(call.id);
      const args = parseJsonObject(call.arguments);
      if (args === undefined) continue;

      if (call.name === 'Write' || call.name === 'Edit') {
        if (outcome?.isError === true) continue;
        const rawPath = nonEmptyString(args['path']);
        if (rawPath === undefined || rawPath.startsWith('kimi-file://')) continue;
        seq += 1;
        const entry = ensureEntry(rawPath);
        if (call.name === 'Write') {
          entry.writeCount += 1;
          if (args['mode'] === 'append') {
            entry.lastReadOffset = -80;
            entry.lastReadCount = 80;
            entry.lastReadRangeSeq = seq;
          } else {
            entry.lastEditSnippet = undefined;
            entry.lastEditSnippetSeq = -1;
          }
        } else {
          entry.editCount += 1;
          const newStr = typeof args['new_string'] === 'string' ? args['new_string'] : undefined;
          if (newStr !== undefined && newStr.trim().length > 0) {
            entry.lastEditSnippet = newStr.slice(0, MAX_EDIT_SNIPPET_TRACK_CHARS);
            entry.lastEditSnippetSeq = seq;
          }
        }
        entry.lastModifiedSeq = seq;
        entry.lastTouchedSeq = seq;
        continue;
      }

      if (call.name === 'Read') {
        if (outcome?.isError === true) continue;
        const rawPath = nonEmptyString(args['path']);
        if (rawPath === undefined || rawPath.startsWith('kimi-file://')) continue;
        seq += 1;
        const entry = ensureEntry(rawPath);
        entry.readCount += 1;
        entry.lastTouchedSeq = seq;
        const lineOffset = finiteInteger(args['line_offset']);
        const nLines = finitePositiveInteger(args['n_lines']);
        if (lineOffset !== undefined || nLines !== undefined) {
          entry.lastReadOffset = lineOffset ?? 1;
          entry.lastReadCount = nLines;
          entry.lastReadRangeSeq = seq;
        }
        continue;
      }

      if (call.name === 'Bash') {
        const command = nonEmptyString(args['command']);
        if (command === undefined) continue;
        const failed =
          outcome?.isError === true ||
          /\bexit (?:code|status)[: ]+[1-9]\d*/i.test(outcome?.text ?? '');
        bashCommands.push({
          command: compactSingleLine(command, MAX_COMMAND_DISPLAY_CHARS),
          failed,
        });
      }
    }
  }

  const recentBash =
    bashCommands.length > MAX_RECENT_BASH_COMMANDS
      ? bashCommands.slice(bashCommands.length - MAX_RECENT_BASH_COMMANDS)
      : bashCommands;
  return { touchedByRawPath, bashCommands: recentBash };
}

function collectPreservedFullReadRawPaths(preservedMessages: readonly ContextMessage[]): Set<string> {
  const outcomes = collectToolOutcomes(preservedMessages);
  const fullReads = new Set<string>();
  for (const message of preservedMessages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls) {
      if (call.name !== 'Read') continue;
      const outcome = outcomes.get(call.id);
      if (outcome === undefined || outcome.isError) continue;
      if (outcome.text.includes('omitted from middle of tool output during compaction')) continue;
      const args = parseJsonObject(call.arguments);
      if (args === undefined) continue;
      if (args['line_offset'] !== undefined || args['n_lines'] !== undefined) continue;
      const rawPath = nonEmptyString(args['path']);
      if (rawPath !== undefined) fullReads.add(rawPath);
    }
  }
  return fullReads;
}

interface ResolvedTouchedFile {
  readonly absPath: string;
  readonly displayPath: string;
  readonly stats: TouchedFileStats;
}

function mergeByResolvedPath(
  touchedByRawPath: ReadonlyMap<string, TouchedFileStats>,
  pathSemantics: WorkspacePathSemantics,
  workDir: string | undefined,
): Map<string, ResolvedTouchedFile> {
  const merged = new Map<string, ResolvedTouchedFile>();
  for (const stats of touchedByRawPath.values()) {
    const absPath =
      workDir === undefined
        ? stats.rawPath
        : resolveWorkspacePath(pathSemantics, workDir, stats.rawPath);
    const displayPath = formatDisplayPath(pathSemantics, workDir, absPath, stats.rawPath);
    const existing = merged.get(absPath);
    if (existing === undefined) {
      merged.set(absPath, {
        absPath,
        displayPath,
        stats: { ...stats, rawPath: displayPath },
      });
    } else {
      existing.stats.writeCount += stats.writeCount;
      existing.stats.editCount += stats.editCount;
      existing.stats.readCount += stats.readCount;
      existing.stats.lastModifiedSeq = Math.max(
        existing.stats.lastModifiedSeq,
        stats.lastModifiedSeq,
      );
      existing.stats.lastTouchedSeq = Math.max(
        existing.stats.lastTouchedSeq,
        stats.lastTouchedSeq,
      );
      if (stats.lastEditSnippetSeq > existing.stats.lastEditSnippetSeq) {
        existing.stats.lastEditSnippet = stats.lastEditSnippet;
        existing.stats.lastEditSnippetSeq = stats.lastEditSnippetSeq;
      }
      if (stats.lastReadRangeSeq > existing.stats.lastReadRangeSeq) {
        existing.stats.lastReadOffset = stats.lastReadOffset;
        existing.stats.lastReadCount = stats.lastReadCount;
        existing.stats.lastReadRangeSeq = stats.lastReadRangeSeq;
      }
    }
  }
  return merged;
}

function resolveRawPathSet(
  rawPaths: ReadonlySet<string>,
  pathSemantics: WorkspacePathSemantics,
  workDir: string | undefined,
): Set<string> {
  const resolved = new Set<string>();
  for (const rawPath of rawPaths) {
    resolved.add(
      workDir === undefined ? rawPath : resolveWorkspacePath(pathSemantics, workDir, rawPath),
    );
  }
  return resolved;
}

function formatDisplayPath(
  pathSemantics: WorkspacePathSemantics,
  workDir: string | undefined,
  absPath: string,
  fallback: string,
): string {
  if (workDir === undefined) return fallback;
  const rel = pathSemantics.relative(workDir, absPath);
  if (rel !== '' && !rel.startsWith('..') && !pathSemantics.isAbsolute(rel)) {
    return rel.replaceAll('\\', '/');
  }
  return absPath;
}

function isExcludedSnapshotPath(displayPath: string): boolean {
  const normalized = displayPath.replaceAll('\\', '/');
  const segments = normalized.split('/').filter((part) => part.length > 0);
  if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))) return true;
  const basename = (segments.at(-1) ?? normalized).toLowerCase();
  if (EXCLUDED_BASENAMES.has(basename)) return true;
  if (
    basename.endsWith('.min.js') ||
    basename.endsWith('.min.css') ||
    basename.endsWith('.map') ||
    basename.endsWith('.wasm') ||
    basename.endsWith('.png') ||
    basename.endsWith('.jpg') ||
    basename.endsWith('.jpeg') ||
    basename.endsWith('.gif') ||
    basename.endsWith('.pdf') ||
    basename.endsWith('.zip') ||
    basename.endsWith('.tar') ||
    basename.endsWith('.gz') ||
    basename.endsWith('.sqlite') ||
    basename.endsWith('.db')
  ) {
    return true;
  }
  return false;
}

async function readWorkspaceUtf8File(
  fs: IHostFileSystem,
  absPath: string,
  displayPath: string,
): Promise<DiskReadResult> {
  let info;
  try {
    info = await fs.stat(absPath);
  } catch (error) {
    return { status: isHostFsNotFound(error) ? 'missing' : 'skipped', displayPath };
  }
  if (!info.isFile || info.size <= 0 || info.size > MAX_SNAPSHOT_FULL_READ_BYTES) {
    return { status: 'skipped', displayPath };
  }
  let bytes: Uint8Array;
  try {
    bytes = await fs.readBytes(absPath, info.size + 1);
  } catch {
    return { status: 'skipped', displayPath };
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SNAPSHOT_FULL_READ_BYTES) {
    return { status: 'skipped', displayPath };
  }
  if (bytes.includes(0)) {
    return { status: 'skipped', displayPath };
  }
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { status: 'skipped', displayPath };
  }
  if (decoded.trim().length === 0) {
    return { status: 'skipped', displayPath };
  }
  return { status: 'ok', displayPath, content: decoded };
}

function formatFileSnapshotBlock(
  displayPath: string,
  stats: TouchedFileStats,
  rawContent: string,
  maxTokens: number,
  estimateText: (text: string) => number,
): string | undefined {
  const normalized = rawContent.replaceAll('\r\n', '\n');
  const rawLines = normalized.endsWith('\n')
    ? normalized.slice(0, -1).split('\n')
    : normalized.split('\n');
  const totalLines = rawLines.length;
  if (totalLines === 0) return undefined;

  const width = String(totalLines).length;
  const numberLine = (indexZero: number): string =>
    `${String(indexZero + 1).padStart(width, ' ')}\t${rawLines[indexZero]!}`;

  const edits = stats.writeCount + stats.editCount;
  const roleLabel =
    edits > 0
      ? `modified ${String(edits)}x`
      : `read ${String(stats.readCount)}x`;

  const allNumbered = rawLines.map((_, idx) => numberLine(idx)).join('\n');
  const fullBlock = [
    `### \`${displayPath}\` (${roleLabel}, ${String(totalLines)} lines — full live disk content)`,
    '```text',
    allNumbered,
    '```',
  ].join('\n');
  if (estimateText(fullBlock) <= maxTokens) {
    return fullBlock;
  }

  const focus = resolveFocusLineRange(stats, normalized, rawLines);
  if (focus !== undefined) {
    const focusedBlock = formatFocusedFileExcerpt(
      displayPath,
      roleLabel,
      totalLines,
      numberLine,
      focus,
      maxTokens,
      estimateText,
    );
    if (focusedBlock !== undefined) {
      return focusedBlock;
    }
  }

  return formatHeadTailFileExcerpt(
    displayPath,
    roleLabel,
    totalLines,
    numberLine,
    fullBlock,
    maxTokens,
    estimateText,
  );
}

function resolveFocusLineRange(
  stats: TouchedFileStats,
  normalizedFile: string,
  rawLines: readonly string[],
): FocusLineRange | undefined {
  const totalLines = rawLines.length;
  if (totalLines === 0) return undefined;

  const tryEditFirst = stats.lastEditSnippetSeq >= stats.lastReadRangeSeq;
  if (tryEditFirst) {
    const editMatch = findEditSnippetLineRange(stats.lastEditSnippet, normalizedFile, rawLines);
    if (editMatch !== undefined) return editMatch;
  }
  const readMatch = resolveReadOffsetLineRange(stats, totalLines);
  if (readMatch !== undefined) return readMatch;
  if (!tryEditFirst) {
    return findEditSnippetLineRange(stats.lastEditSnippet, normalizedFile, rawLines);
  }
  return undefined;
}

function findEditSnippetLineRange(
  rawSnippet: string | undefined,
  normalizedFile: string,
  rawLines: readonly string[],
): FocusLineRange | undefined {
  if (rawSnippet === undefined) return undefined;
  const snippet = rawSnippet.replaceAll('\r\n', '\n').replace(/\n$/, '');
  if (snippet.trim().length === 0) return undefined;

  const exactPos = normalizedFile.indexOf(snippet);
  if (exactPos >= 0) {
    let startZero = 0;
    for (let i = 0; i < exactPos; i++) {
      if (normalizedFile.charCodeAt(i) === 10) startZero += 1;
    }
    const lineSpan = snippet.split('\n').length;
    return {
      startZero: Math.min(rawLines.length - 1, startZero),
      endExclusive: Math.min(rawLines.length, startZero + Math.max(1, lineSpan)),
    };
  }

  const candidateLines = snippet
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 12)
    .toSorted((a, b) => b.length - a.length);
  for (const anchor of candidateLines.slice(0, 4)) {
    const idx = rawLines.findIndex((line) => line.includes(anchor));
    if (idx >= 0) {
      return { startZero: idx, endExclusive: Math.min(rawLines.length, idx + 1) };
    }
  }
  return undefined;
}

function resolveReadOffsetLineRange(
  stats: TouchedFileStats,
  totalLines: number,
): FocusLineRange | undefined {
  if (stats.lastReadRangeSeq < 0 || stats.lastReadOffset === undefined) return undefined;
  if (stats.lastReadOffset > 0) {
    const startZero = Math.min(totalLines - 1, Math.max(0, stats.lastReadOffset - 1));
    const count = Math.min(120, Math.max(1, stats.lastReadCount ?? 80));
    return { startZero, endExclusive: Math.min(totalLines, startZero + count) };
  }
  if (stats.lastReadOffset < 0) {
    const startZero = Math.max(0, totalLines + stats.lastReadOffset);
    const count = Math.min(120, Math.max(1, stats.lastReadCount ?? -stats.lastReadOffset));
    return { startZero, endExclusive: Math.min(totalLines, startZero + count) };
  }
  return undefined;
}

function formatFocusedFileExcerpt(
  displayPath: string,
  roleLabel: string,
  totalLines: number,
  numberLine: (indexZero: number) => string,
  focus: FocusLineRange,
  maxTokens: number,
  estimateText: (text: string) => number,
): string | undefined {
  const wrapperOverhead = estimateText(
    `### \`${displayPath}\` (${roleLabel}, ${String(totalLines)} lines total — live disk excerpt: lines 1–80 + active region lines 400–560)\n\`\`\`text\n... [lines 81–399 (319 lines) omitted; call Read with line_offset=81 only if needed] ...\n... [lines 561–${String(totalLines)} (400 lines) omitted; call Read with line_offset=561 only if needed] ...\n\`\`\``,
  );
  const bodyBudget = maxTokens - wrapperOverhead;
  if (bodyBudget < 200) return undefined;

  const headBudget = Math.min(MAX_FOCUS_HEADER_TOKENS, Math.floor(bodyBudget * 0.24));
  let headTokens = 0;
  let headEnd = 0;
  for (let i = 0; i < totalLines; i++) {
    const cost = estimateText(`${numberLine(i)}\n`);
    if (headTokens + cost > headBudget) break;
    headTokens += cost;
    headEnd = i + 1;
  }

  const focusBudget = Math.max(120, bodyBudget - headTokens);
  let winStart = Math.max(0, Math.min(focus.startZero, totalLines - 1));
  let winEnd = Math.max(winStart + 1, Math.min(focus.endExclusive, totalLines));
  let focusTokens = 0;
  for (let i = winStart; i < winEnd; i++) {
    const cost = estimateText(`${numberLine(i)}\n`);
    if (focusTokens + cost > focusBudget && i > winStart) {
      winEnd = i;
      break;
    }
    focusTokens += cost;
  }

  let canGrowUp = winStart > 0;
  let canGrowDown = winEnd < totalLines;
  let stepToggle = 0;
  while ((canGrowUp || canGrowDown) && focusTokens < focusBudget) {
    const preferDown = stepToggle % 3 !== 0;
    stepToggle += 1;
    if (preferDown && canGrowDown) {
      const cost = estimateText(`${numberLine(winEnd)}\n`);
      if (focusTokens + cost <= focusBudget) {
        focusTokens += cost;
        winEnd += 1;
      } else {
        canGrowDown = false;
      }
    } else if (canGrowUp) {
      const cost = estimateText(`${numberLine(winStart - 1)}\n`);
      if (focusTokens + cost <= focusBudget) {
        focusTokens += cost;
        winStart -= 1;
      } else {
        canGrowUp = false;
      }
    } else if (canGrowDown) {
      const cost = estimateText(`${numberLine(winEnd)}\n`);
      if (focusTokens + cost <= focusBudget) {
        focusTokens += cost;
        winEnd += 1;
      } else {
        canGrowDown = false;
      }
    }
  }

  const mergedWithHead = winStart <= headEnd + 3;
  const bodyParts: string[] = [];
  let rangeDesc: string;

  if (mergedWithHead) {
    const mergedEnd = Math.max(headEnd, winEnd);
    for (let i = 0; i < mergedEnd; i++) {
      bodyParts.push(numberLine(i));
    }
    if (mergedEnd < totalLines) {
      const omitted = totalLines - mergedEnd;
      bodyParts.push(
        `... [lines ${String(mergedEnd + 1)}–${String(totalLines)} (${String(omitted)} lines) omitted; call Read with line_offset=${String(mergedEnd + 1)} only if needed] ...`,
      );
    }
    rangeDesc = `lines 1–${String(mergedEnd)}`;
  } else {
    for (let i = 0; i < headEnd; i++) {
      bodyParts.push(numberLine(i));
    }
    if (headEnd > 0) {
      const omittedBefore = winStart - headEnd;
      bodyParts.push(
        `... [lines ${String(headEnd + 1)}–${String(winStart)} (${String(omittedBefore)} lines) omitted; call Read with line_offset=${String(headEnd + 1)} only if needed] ...`,
      );
    } else if (winStart > 0) {
      bodyParts.push(
        `... [lines 1–${String(winStart)} (${String(winStart)} lines) omitted; call Read with line_offset=1 only if needed] ...`,
      );
    }
    for (let i = winStart; i < winEnd; i++) {
      bodyParts.push(numberLine(i));
    }
    if (winEnd < totalLines) {
      const omittedAfter = totalLines - winEnd;
      bodyParts.push(
        `... [lines ${String(winEnd + 1)}–${String(totalLines)} (${String(omittedAfter)} lines) omitted; call Read with line_offset=${String(winEnd + 1)} only if needed] ...`,
      );
    }
    rangeDesc =
      headEnd > 0
        ? `lines 1–${String(headEnd)} + active region lines ${String(winStart + 1)}–${String(winEnd)}`
        : `active region lines ${String(winStart + 1)}–${String(winEnd)}`;
  }

  const block = [
    `### \`${displayPath}\` (${roleLabel}, ${String(totalLines)} lines total — live disk excerpt: ${rangeDesc})`,
    '```text',
    bodyParts.join('\n'),
    '```',
  ].join('\n');
  return estimateText(block) <= maxTokens ? block : undefined;
}

function formatHeadTailFileExcerpt(
  displayPath: string,
  roleLabel: string,
  totalLines: number,
  numberLine: (indexZero: number) => string,
  fullBlock: string,
  maxTokens: number,
  estimateText: (text: string) => number,
): string | undefined {
  const wrapperOverhead = estimateText(
    `### \`${displayPath}\` (${roleLabel}, ${String(totalLines)} lines total — live disk excerpt: lines 1–999 and 1000–${String(totalLines)})\n\`\`\`text\n... [999 lines omitted; Read with line_offset if needed] ...\n\`\`\``,
  );
  const bodyBudget = maxTokens - wrapperOverhead;
  if (bodyBudget < 160) return undefined;

  const headBudget = Math.floor(bodyBudget * 0.62);
  const tailBudget = Math.max(80, bodyBudget - headBudget);

  const headLines: string[] = [];
  let headTokens = 0;
  let headEnd = 0;
  for (let i = 0; i < totalLines; i++) {
    const rendered = numberLine(i);
    const cost = estimateText(`${rendered}\n`);
    if (headTokens + cost > headBudget) break;
    headLines.push(rendered);
    headTokens += cost;
    headEnd = i + 1;
  }

  const tailLinesReversed: string[] = [];
  let tailTokens = 0;
  let tailStart = totalLines;
  for (let i = totalLines - 1; i >= headEnd; i--) {
    const rendered = numberLine(i);
    const cost = estimateText(`${rendered}\n`);
    if (tailTokens + cost > tailBudget) break;
    tailLinesReversed.push(rendered);
    tailTokens += cost;
    tailStart = i;
  }
  const tailLines = tailLinesReversed.toReversed();

  if (headLines.length === 0 && tailLines.length === 0) return undefined;
  if (tailStart <= headEnd) {
    return estimateText(fullBlock) <= maxTokens ? fullBlock : undefined;
  }

  const omittedLineCount = tailStart - headEnd;
  const headerRange =
    tailLines.length > 0
      ? `lines 1–${String(headEnd)} and ${String(tailStart + 1)}–${String(totalLines)}`
      : `lines 1–${String(headEnd)}`;
  const bodyParts = [
    ...headLines,
    `... [lines ${String(headEnd + 1)}–${String(tailStart)} (${String(omittedLineCount)} lines) omitted; call Read with line_offset=${String(headEnd + 1)} only if needed] ...`,
    ...tailLines,
  ];
  const excerptBlock = [
    `### \`${displayPath}\` (${roleLabel}, ${String(totalLines)} lines total — live disk excerpt: ${headerRange})`,
    '```text',
    bodyParts.join('\n'),
    '```',
  ].join('\n');
  return estimateText(excerptBlock) <= maxTokens ? excerptBlock : undefined;
}

function extractMessageText(message: ContextMessage): string {
  let out = '';
  for (const part of message.content) {
    if (part.type === 'text') out += part.text;
  }
  return out;
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> | undefined {
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function finiteInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value === 0) return undefined;
  return value;
}

function finitePositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return undefined;
  return value;
}

function compactSingleLine(value: string, maxChars: number): string {
  const single = value.replaceAll(/\s+/g, ' ').trim();
  if (single.length <= maxChars) return single;
  return `${single.slice(0, maxChars - 3)}...`;
}
