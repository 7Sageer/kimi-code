import { describe, expect, it } from 'vitest';

import { buildCompactionContinuationText } from '#/agent/contextMemory/compactionHandoff';
import { renderCompactionInstruction } from '#/features/compaction/compactionInstruction';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolRegistryService } from '#/index';
import { batch, call, say, withUsage } from '@moonshot-ai/testkit/model';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import {
  openTestAgent,
  permissionModeServices,
  useTestkitModel,
} from '../../harness';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';

const MAIN_PROVIDER = {
  type: 'kimi',
  apiKey: 'test-key',
  baseUrl: 'https://api.example/v1',
  model: 'kimi-k3.1-pro',
} as const;

const CAPABILITIES = {
  image_in: true,
  video_in: true,
  audio_in: false,
  thinking: true,
  tool_use: true,
  maxContextSize: 256_000,
} as const;

describe('FullCompaction dedicated compaction model and pre-compaction micro-compact', () => {
  const model = useTestkitModel({
    roleOf: (facts) =>
      facts.view.messages.at(-1)?.text.includes('Create a handoff summary for the')
        ? 'compaction'
        : undefined,
  });

  it('routes compaction to a dedicated compactionModel (kimi-k3.2-flash) via same-provider fallback while keeping main turns on kimi-k3.1-pro', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openTestAgent({
      model: model(),
      telemetry: recordingTelemetry(records),
      initialConfig: {
        loopControl: {
          compactionModel: 'kimi-k3.2-flash',
          compactionEffort: 'low',
        },
      },
    });
    ctx.configure({
      provider: MAIN_PROVIDER,
      modelCapabilities: CAPABILITIES,
      tools: ['Read', 'Bash'],
    });
    await ctx.restorePersisted();

    model().script(withUsage({ input: 20_000, output: 100, cacheRead: 15_000 }, say('k3.1 initial reply')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Analyze the service' }] });
    await ctx.untilTurnEnd();

    model()
      .lane('compaction')
      .script(withUsage({ input: 12_000, output: 150, cacheRead: 0 }, say('k3.2-flash handoff summary.')));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    model().script(withUsage({ input: 4_000, output: 80, cacheRead: 0 }, say('k3.1 post-compaction reply')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Continue with the fix' }] });
    await ctx.untilTurnEnd();

    const mainRequests = model().requests('main');
    const compactionRequests = model().requests('compaction');
    expect(mainRequests).toHaveLength(2);
    expect(compactionRequests).toHaveLength(1);

    expect(mainRequests[0]?.view.model).toBe('kimi-k3.1-pro');
    expect(compactionRequests[0]?.view.model).toBe('kimi-k3.2-flash');
    expect(mainRequests[1]?.view.model).toBe('kimi-k3.1-pro');
    expect(ctx.get(IAgentLoopService).getModel()).toBe('kimi-k3.1-pro');

    const compBody = compactionRequests[0]?.body as { readonly prompt_cache_key?: string };
    expect(compBody.prompt_cache_key).toContain(':compaction');

    expect(records.filter((record) => record.event === 'prompt_cache_probe')).toEqual([]);
    expect(records.filter((record) => record.event === 'cache_break_detected')).toEqual([]);

    expect(ctx.compactHistory().some((entry) => entry.text.includes('k3.2-flash handoff summary.'))).toBe(true);
    await ctx.expectResumeMatches();
  });

  it('resolves a configured [models] catalog entry for compactionModel and applies pre-compaction micro-compact only to the compaction request', async () => {
    const bigOldOutput = Array.from(
      { length: 450 },
      (_, index) => `OLD_LOG_${String(index).padStart(4, '0')}_${'x'.repeat(35)}`,
    ).join('\n');
    const bigWritePayload = Array.from(
      { length: 200 },
      (_, index) => `export const ROW_${String(index)} = "${'w'.repeat(28)}";`,
    ).join('\n');

    const ctx = await openTestAgent(
      {
        model: model(),
        initialConfig: {
          loopControl: {
            compactionModel: 'flash-compactor',
          },
        },
      },
      permissionModeServices('yolo'),
    );
    ctx.configure({
      provider: MAIN_PROVIDER,
      modelCapabilities: CAPABILITIES,
    });
    const rawCfg = (ctx as unknown as { kimiConfig: Record<string, unknown> }).kimiConfig;
    rawCfg['models'] = {
      ...(rawCfg['models'] as Record<string, unknown>),
      'flash-compactor': {
        provider: 'test-provider',
        model: 'kimi-k3.2-flash',
        maxContextSize: 262_144,
        capabilities: ['thinking', 'tool_use'],
      },
    };
    ctx.notifyModelConfigChanged();

    const bashStub = stubNativeTool<{ command: string }>({
      name: 'Bash',
      description: 'Run shell command',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
      },
      execute: ({ args }) => ({
        output: args.command.includes('big') ? bigOldOutput : 'ok-small',
      }),
    });
    const writeStub = stubNativeTool<{ path: string; content: string }>({
      name: 'Write',
      description: 'Write file',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
      },
      execute: () => ({ output: 'Wrote src/big.ts' }),
    });
    const registry = ctx.get(IAgentToolRegistryService);
    registry.unregister('Bash');
    registry.unregister('Write');
    registry.register(bashStub);
    registry.register(writeStub);
    await ctx.restorePersisted();

    const recentCalls = Array.from({ length: 9 }, (_, index) =>
      call('Bash', { command: `echo step-${String(index)}` }, { id: `recent_${String(index)}` }),
    );
    model().script(
      batch(
        call('Bash', { command: 'cat big.log' }, { id: 'old_bash' }),
        call('Write', { path: 'src/big.ts', content: bigWritePayload }, { id: 'old_write' }),
      ),
      batch(...recentCalls),
      withUsage({ input: 50_000, output: 100 }, say('Ready before compaction.')),
    );
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Inspect logs and generate file' }] });
    await ctx.untilTurnEnd();

    const secondStepRequest = model().requests('main')[1]!;
    const secondStepText = secondStepRequest.view.messages.map((m) => m.text).join('\n');
    expect(secondStepText).toContain(bigOldOutput);

    const liveHistoryBeforeCompact = ctx.context.history();
    const liveBashResult = liveHistoryBeforeCompact.find(
      (m) => m.role === 'tool' && m.toolCallId === 'old_bash',
    );
    expect(
      liveBashResult?.content.map((p) => (p.type === 'text' ? p.text : '')).join(''),
    ).toBe(bigOldOutput);

    model().lane('compaction').script(say('Slimmed summary from k3.2-flash.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    const [compactionCall] = model().requests('compaction');
    expect(compactionCall?.view.model).toBe('kimi-k3.2-flash');

    const compactionToolMessages = compactionCall!.view.messages.filter((m) => m.role === 'tool');
    const slimmedOldBash = compactionToolMessages.find((m) => m.callId === 'old_bash')!;
    expect(slimmedOldBash.text.length).toBeLessThan(bigOldOutput.length);
    expect(slimmedOldBash.text).toContain('OLD_LOG_0000_');
    expect(slimmedOldBash.text).toContain('OLD_LOG_0449_');
    expect(slimmedOldBash.text).toContain('omitted from earlier Bash output for compaction');

    const compactionAssistant = compactionCall!.view.messages.find(
      (m) => m.role === 'assistant' && m.calls.some((c) => c.id === 'old_write'),
    )!;
    const writeCallInCompaction = compactionAssistant.calls.find((c) => c.id === 'old_write')!;
    const parsedWriteArgs = JSON.parse(writeCallInCompaction.arguments) as {
      readonly path: string;
      readonly content: string;
    };
    expect(parsedWriteArgs.path).toBe('src/big.ts');
    expect(parsedWriteArgs.content.length).toBeLessThan(bigWritePayload.length);
    expect(parsedWriteArgs.content).toContain('omitted');

    expect(compactionCall!.view.messages.at(-1)?.text).toBe(
      renderCompactionInstruction({ hasSlimmedToolContent: true }),
    );
    expect(ctx.compactHistory().at(-1)?.text).toBe(buildCompactionContinuationText());
    await ctx.expectResumeMatches();
  });

  it('supports pre-compaction micro-compact on the primary model without overriding compactionModel and avoids false window squeezing from pre-slim anchor usage', async () => {
    const bigOldOutput = Array.from(
      { length: 450 },
      (_, index) => `PRIMARY_OLD_${String(index).padStart(4, '0')}_${'z'.repeat(35)}`,
    ).join('\n');

    const ctx = await openTestAgent(
      {
        model: model(),
        initialConfig: {
          loopControl: {
            compactionMicroCompact: true,
          },
        },
      },
      permissionModeServices('yolo'),
    );
    ctx.configure({
      provider: MAIN_PROVIDER,
      modelCapabilities: { ...CAPABILITIES, maxContextSize: 100_000 },
    });
    const registry = ctx.get(IAgentToolRegistryService);
    registry.unregister('Bash');
    registry.register(
      stubNativeTool<{ command: string }>({
        name: 'Bash',
        description: 'Run shell command',
        parameters: {
          type: 'object',
          properties: { command: { type: 'string' } },
          required: ['command'],
        },
        execute: ({ args }) => ({
          output: args.command.includes('big') ? bigOldOutput : 'small-ok',
        }),
      }),
    );
    await ctx.restorePersisted();

    const recentCalls = Array.from({ length: 8 }, (_, index) =>
      call('Bash', { command: `echo recent-${String(index)}` }, { id: `rec_${String(index)}` }),
    );
    model().script(
      call('Bash', { command: 'cat big.txt' }, { id: 'old_big' }),
      batch(...recentCalls),
      withUsage({ input: 75_000, output: 200 }, say('Finished reading logs.')),
    );
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Read big.txt and recent steps' }] });
    await ctx.untilTurnEnd();

    model().lane('compaction').script(say('Primary model slimmed summary.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    const [compactionCall] = model().requests('compaction');
    expect(compactionCall?.view.model).toBe('kimi-k3.1-pro');
    const slimmedTool = compactionCall!.view.messages.find(
      (m) => m.role === 'tool' && m.callId === 'old_big',
    )!;
    expect(slimmedTool.text.length).toBeLessThan(bigOldOutput.length);
    expect(slimmedTool.text).toContain('PRIMARY_OLD_0000_');
    expect(slimmedTool.text).toContain('PRIMARY_OLD_0449_');
    expect(ctx.compactHistory().some((m) => m.text.includes('Primary model slimmed summary.'))).toBe(true);
    await ctx.expectResumeMatches();
  });
});
