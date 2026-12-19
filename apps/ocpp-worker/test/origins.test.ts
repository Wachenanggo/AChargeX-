import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { allowedOrigins } from '../src/customer-api';
import type { Env } from '../src/env';

const LIST = 'https://achargex.pages.dev, http://localhost:5173,https://127.0.0.1:8443,http://example.org,https://ok.example/';
const e = (ENVIRONMENT: string) => ({ ...env, ENVIRONMENT, ALLOWED_ORIGINS: LIST }) as Env;

describe('allowedOrigins', () => {
  for (const name of ['production', 'test', 'anything']) {
    it(`drops loopback and plain-http origins when ENVIRONMENT=${name}`, () => {
      expect(allowedOrigins(e(name))).toEqual(['https://achargex.pages.dev', 'https://ok.example']);
    });
  }
  for (const name of ['preview', 'development']) {
    it(`keeps loopback origins when ENVIRONMENT=${name}`, () => {
      expect(allowedOrigins(e(name))).toContain('http://localhost:5173');
    });
  }
});
