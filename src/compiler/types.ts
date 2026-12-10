import type { RawRuleset } from '../types/events.js';
import type { CompiledRuleset } from '../types/rules.js';

export class CompilationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompilationError';
  }
}

export interface RuleCompiler {
  compileRuleset(raw: RawRuleset): Promise<CompiledRuleset>;
}
