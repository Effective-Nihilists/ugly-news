import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The reader never calls AI. Nothing under server/ or shared/ may import an
// AI helper or reach into the retired server/news/ai module.
const root = resolve(__dirname, '../../..');
const FORBIDDEN =
  /\b(textGen|imageGen|embed|vectorize|franc)\b|\/news\/ai|(^|\/)ai$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'migrations') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

function importSpecifiers(src: string): string[] {
  const specs: string[] = [];
  const re =
    /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"]/g;
  for (const m of src.matchAll(re)) specs.push(m[1] ?? m[2] ?? m[3] ?? '');
  return specs;
}

describe('no AI in the reader', () => {
  it('no file under server/ or shared/ imports an AI helper', () => {
    const offenders: string[] = [];
    for (const dir of ['server', 'shared']) {
      for (const file of walk(join(root, dir))) {
        const src = readFileSync(file, 'utf8');
        const bad = importSpecifiers(src).filter((s) => FORBIDDEN.test(s));
        // Named imports such as `import { textGen } from 'ugly-app/server'`.
        const named = [...src.matchAll(/import\s*\{([^}]*)\}\s*from/g)].filter(
          (m) => FORBIDDEN.test(m[1] ?? ''),
        );
        if (bad.length > 0 || named.length > 0)
          offenders.push(file.slice(root.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });
});
