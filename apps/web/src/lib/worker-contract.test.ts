/**
 * Web side of the Worker contract (packages/shared/src/web-worker-calls.ts):
 * 1. the web source makes exactly the listed calls (a new or changed call fails here until the list,
 *    and with it the Worker-side and live checks, is updated);
 * 2. with every Cloudflare flag on, apiBase() sends each listed call to the Worker, and nothing else.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { NODE_ONLY_CALLS, WEB_WORKER_CALLS } from '@achargex/shared';

vi.mock('./config', () => ({
  API_URL: 'https://node.test',
  CHARGING_API_URL: 'https://worker.test',
  OWNER_API_ON_WORKER: true,
  CONTROL_API_ON_WORKER: true,
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',
  SUPABASE_CONFIGURED: false,
}));

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && relative(SRC, p) !== join('lib', 'api.ts') ? [p] : [];
  });
}

/** Reads a string literal starting at s[i] (quote char), honouring ${...} nesting in template literals. */
function readLiteral(s: string, i: number): { text: string; end: number } {
  const q = s[i];
  let text = '';
  let j = i + 1;
  while (j < s.length && s[j] !== q) {
    if (q === '`' && s[j] === '$' && s[j + 1] === '{') {
      let depth = 1;
      j += 2;
      while (j < s.length && depth > 0) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
        else if (s[j] === "'" || s[j] === '"' || s[j] === '`') j = readLiteral(s, j).end;
        j++;
      }
      text += ':x';
      continue;
    }
    text += s[j];
    j++;
  }
  return { text, end: j };
}

/** Index just past the call's closing parenthesis, starting inside its argument list. */
function callEnd(s: string, from: number): number {
  let depth = 1;
  let j = from;
  while (j < s.length && depth > 0) {
    const ch = s[j];
    if (ch === "'" || ch === '"' || ch === '`') j = readLiteral(s, j).end;
    else if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') depth--;
    j++;
  }
  return j;
}

/** "METHOD /api/path" for every /api/ literal in the web source; ids become ":x". */
function scanCalls(): Map<string, string[]> {
  const calls = new Map<string, string[]>();
  for (const file of sourceFiles(SRC)) {
    const s = readFileSync(file, 'utf8');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if ((ch !== "'" && ch !== '"' && ch !== '`') || !s.startsWith('/api/', i + 1)) continue;
      const lit = readLiteral(s, i);
      const args = s.slice(lit.end + 1, callEnd(s, lit.end + 1));
      const method = /method:\s*'([A-Z]+)'/.exec(args)?.[1] ?? 'GET';
      const key = `${method} ${lit.text}`;
      calls.set(key, [...(calls.get(key) ?? []), relative(SRC, file)]);
      i = lit.end;
    }
  }
  return calls;
}

const norm = (path: string) => path.replace(/:[a-z]+/g, ':x');

describe('web → Worker contract', () => {
  it('the web source makes exactly the listed Worker calls plus the Node-only ones', () => {
    const found = [...scanCalls().keys()].sort();
    const listed = [...WEB_WORKER_CALLS.map((c) => `${c.method} ${norm(c.path)}`), ...NODE_ONLY_CALLS].sort();
    expect(found).toEqual([...new Set(listed)]);
  });

  it('lists every call once', () => {
    const keys = WEB_WORKER_CALLS.map((c) => `${c.method} ${c.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('apiBase sends every listed call to the Worker when all Cloudflare flags are on', async () => {
    const { apiBase } = await import('./api');
    const wrong = WEB_WORKER_CALLS.filter((c) => apiBase(c.sample, c.method) !== 'https://worker.test').map((c) => `${c.method} ${c.sample}`);
    expect(wrong).toEqual([]);
  });

  it('apiBase keeps the Node-only calls on the Node service', async () => {
    const { apiBase } = await import('./api');
    for (const call of NODE_ONLY_CALLS) {
      const [method, path] = call.split(' ');
      expect(apiBase(path, method)).toBe('https://node.test');
    }
  });
});
