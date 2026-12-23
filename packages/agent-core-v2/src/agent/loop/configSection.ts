import { parseBooleanEnv, parseNumberEnv } from '#/_base/utils/env';
import { type EnvBindings, envBindings, stripEnvBoundFields } from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';

import { type LoopControl, LoopControlSchema, loopControlToToml } from './loopControlConfig';

export const LOOP_CONTROL_SECTION = 'loopControl';

export const LOOP_MAX_STEPS_PER_TURN_ENV = 'KIMI_LOOP_MAX_STEPS_PER_TURN';
export const LOOP_MAX_ATTEMPTS_PER_STEP_ENV = 'KIMI_LOOP_MAX_ATTEMPTS_PER_STEP';
export const LOOP_MAX_RETRIES_PER_STEP_ENV = 'KIMI_LOOP_MAX_RETRIES_PER_STEP';
export const LOOP_COMPACTION_TRIGGER_RATIO_ENV = 'KIMI_LOOP_COMPACTION_TRIGGER_RATIO';
export const LOOP_COMPACTION_MODEL_ENV = 'KIMI_LOOP_COMPACTION_MODEL';
export const LOOP_COMPACTION_EFFORT_ENV = 'KIMI_LOOP_COMPACTION_EFFORT';
export const LOOP_COMPACTION_MICRO_COMPACT_ENV = 'KIMI_LOOP_COMPACTION_MICRO_COMPACT';

function parseNonNegativeInt(raw: string): number | undefined {
  const value = raw.trim();
  if (value.length === 0 || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseCompactionTriggerRatio(raw: string): number | undefined {
  const parsed = parseNumberEnv(raw);
  return parsed !== undefined && parsed >= 0.5 && parsed <= 0.99 ? parsed : undefined;
}

function parseNonEmptyString(raw: string): string | undefined {
  const value = raw.trim();
  return value.length > 0 ? value : undefined;
}

export const loopControlEnvBindings: EnvBindings<LoopControl> = envBindings(LoopControlSchema, {
  maxStepsPerTurn: { env: LOOP_MAX_STEPS_PER_TURN_ENV, parse: parseNonNegativeInt },
  maxAttemptsPerStep: {
    env: LOOP_MAX_ATTEMPTS_PER_STEP_ENV,
    deprecatedEnv: LOOP_MAX_RETRIES_PER_STEP_ENV,
    parse: parseNonNegativeInt,
  },
  compactionTriggerRatio: {
    env: LOOP_COMPACTION_TRIGGER_RATIO_ENV,
    parse: parseCompactionTriggerRatio,
  },
  compactionModel: {
    env: LOOP_COMPACTION_MODEL_ENV,
    parse: parseNonEmptyString,
  },
  compactionEffort: {
    env: LOOP_COMPACTION_EFFORT_ENV,
    parse: parseNonEmptyString,
  },
  compactionMicroCompact: {
    env: LOOP_COMPACTION_MICRO_COMPACT_ENV,
    parse: parseBooleanEnv,
  },
});

export const stripLoopControlEnv = stripEnvBoundFields(loopControlEnvBindings);

registerConfigSection(LOOP_CONTROL_SECTION, LoopControlSchema, {
  toToml: loopControlToToml,
  env: loopControlEnvBindings,
  stripEnv: stripLoopControlEnv,
  deprecations: [
    { key: 'max_retries_per_step', replacement: 'max_attempts_per_step' },
    { key: 'max_steps_per_run', replacement: 'max_steps_per_turn' },
  ],
});
