import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DeepSeekRuleCompiler } from '../src/compiler/deepseek.js';
import type { RawRuleset } from '../src/types/events.js';

async function main() {
  const apiKey = process.env.DEEPSEEK_API_KEY ?? '';
  if (!apiKey || apiKey === 'your_key_here') {
    console.error('Error: set a valid DEEPSEEK_API_KEY in .env before running test:deepseek');
    process.exit(1);
  }

  const night0 = JSON.parse(
    readFileSync(resolve(process.cwd(), 'problem_set/Night_Watch_Night_0.json'), 'utf-8'),
  ) as {
    deliveries: Array<{
      event: { type: string; config?: { rules: RawRuleset }; rules?: RawRuleset };
    }>;
  };

  const r1 = night0.deliveries[0].event.config!.rules;
  const r2 = night0.deliveries.find((d) => d.event.type === 'RULES_UPDATE')!.event.rules!;

  const compiler = new DeepSeekRuleCompiler({
    apiKey,
    baseUrl: process.env.DEEPSEEK_BASE_URL,
    model: process.env.DEEPSEEK_MODEL,
    timeoutMs: Number(process.env.COMPILER_TIMEOUT_MS ?? 6500),
  });

  const t0 = Date.now();
  const compiledR1 = await compiler.compileRuleset(r1);
  console.log(`Compiled R-1 in ${Date.now() - t0}ms:`);
  console.log(JSON.stringify(compiledR1, null, 2));

  const t1 = Date.now();
  const compiledR2 = await compiler.compileRuleset(r2);
  console.log(`Compiled R-2 in ${Date.now() - t1}ms:`);
  console.log(JSON.stringify(compiledR2, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
