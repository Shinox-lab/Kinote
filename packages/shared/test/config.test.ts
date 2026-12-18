import { describe, expect, it } from 'vitest';
import { DEFAULT_AUTH_RATE_LIMIT_MAX, loadConfig, routerProviderProblem } from '../src/config.js';

const base = {
  DATABASE_URL: 'postgres://x',
  COLLAB_TOKEN_SECRET: 'c'.repeat(32),
  INTERNAL_SECRET: 'i'.repeat(32),
};

describe('loadConfig: auth rate limit and embeddings', () => {
  it('defaults to 10 auth attempts a minute and the deterministic provider', () => {
    const config = loadConfig(base);
    expect(config.AUTH_RATE_LIMIT_MAX).toBe(DEFAULT_AUTH_RATE_LIMIT_MAX);
    expect(DEFAULT_AUTH_RATE_LIMIT_MAX).toBe(10);
    expect(config.EMBEDDING_PROVIDER).toBe('deterministic');
    expect('EMBEDDING_DIMENSIONS' in config).toBe(false);
  });

  it('reads AUTH_RATE_LIMIT_MAX and EMBEDDING_PROVIDER from the environment', () => {
    const config = loadConfig({ ...base, AUTH_RATE_LIMIT_MAX: '1000', EMBEDDING_PROVIDER: 'deterministic' });
    expect(config.AUTH_RATE_LIMIT_MAX).toBe(1000);
  });

  it('refuses a provider it does not know and a limit that is not a positive number', () => {
    expect(() => loadConfig({ ...base, EMBEDDING_PROVIDER: 'anthropic' })).toThrow(/EMBEDDING_PROVIDER/);
    expect(() => loadConfig({ ...base, AUTH_RATE_LIMIT_MAX: '0' })).toThrow(/AUTH_RATE_LIMIT_MAX/);
    expect(() => loadConfig({ ...base, AUTH_RATE_LIMIT_MAX: '100001' })).toThrow(/AUTH_RATE_LIMIT_MAX/);
    expect(loadConfig({ ...base, AUTH_RATE_LIMIT_MAX: '100000' }).AUTH_RATE_LIMIT_MAX).toBe(100_000);
  });

  it('accepts the OpenAI-compatible embedding provider with a base URL and model', () => {
    const config = loadConfig({
      ...base,
      EMBEDDING_PROVIDER: 'openai',
      EMBEDDING_BASE_URL: 'https://models.example/v1',
      EMBEDDING_MODEL: 'Qwen/Qwen3-Embedding-8B',
    });
    expect(config.EMBEDDING_PROVIDER).toBe('openai');
    expect(config.EMBEDDING_API_KEY).toBeUndefined();
    expect(config.EMBEDDING_BATCH_SIZE).toBe(64);
    expect(config.EMBEDDING_TIMEOUT_MS).toBe(30_000);
  });

  it('requires the base URL and model for the OpenAI-compatible provider', () => {
    expect(() =>
      loadConfig({ ...base, EMBEDDING_PROVIDER: 'openai' })
    ).toThrow(/EMBEDDING_BASE_URL/);
    expect(() =>
      loadConfig({
        ...base,
        EMBEDDING_PROVIDER: 'openai',
        EMBEDDING_BASE_URL: 'https://models.example/v1',
      })
    ).toThrow(/EMBEDDING_MODEL/);
  });

  it('defaults Ask to the deterministic provider with bounded settings', () => {
    const config = loadConfig(base);
    expect(config.ASK_PROVIDER).toBe('deterministic');
    expect(config.ASK_TIMEOUT_MS).toBe(60_000);
    expect(config.ASK_MAX_TOKENS).toBe(800);
  });

  it('accepts the OpenAI-compatible Ask provider with a base URL and model', () => {
    const config = loadConfig({
      ...base,
      ASK_PROVIDER: 'openai',
      ASK_BASE_URL: 'https://chat.example/v1',
      ASK_MODEL: 'Qwen/Qwen3-8B',
    });
    expect(config.ASK_PROVIDER).toBe('openai');
    expect(config.ASK_API_KEY).toBeUndefined();
    expect(config.ASK_MAX_TOKENS).toBe(800);
  });

  it('requires the base URL and model for the OpenAI-compatible Ask provider', () => {
    expect(() => loadConfig({ ...base, ASK_PROVIDER: 'openai' })).toThrow(/ASK_BASE_URL/);
    expect(() =>
      loadConfig({
        ...base,
        ASK_PROVIDER: 'openai',
        ASK_BASE_URL: 'https://chat.example/v1',
      })
    ).toThrow(/ASK_MODEL/);
  });
});

describe('routerProviderProblem', () => {
  const realEmbeddings = {
    ...base,
    EMBEDDING_PROVIDER: 'openai',
    EMBEDDING_BASE_URL: 'https://models.example/v1',
    EMBEDDING_MODEL: 'Qwen/Qwen3-Embedding-8B',
  };
  const realAsk = { ...base, ASK_PROVIDER: 'openai', ASK_BASE_URL: 'https://chat.example/v1', ASK_MODEL: 'm' };
  const realRouter = { ROUTER_PROVIDER: 'openai', ROUTER_BASE_URL: 'https://chat.example/v1', ROUTER_MODEL: 'm' };

  it('allows the stand-in router when every provider is the stand-in (tests and local e2e)', () => {
    expect(routerProviderProblem(loadConfig(base))).toBeNull();
  });

  it('refuses the stand-in router when embeddings or Ask use a real model', () => {
    expect(routerProviderProblem(loadConfig(realEmbeddings))).toMatch(/ROUTER_PROVIDER/);
    expect(routerProviderProblem(loadConfig(realAsk))).toMatch(/ROUTER_PROVIDER/);
  });

  it('accepts a real router next to real embeddings', () => {
    expect(routerProviderProblem(loadConfig({ ...realEmbeddings, ...realRouter }))).toBeNull();
  });
});

describe('loadConfig: logging', () => {
  it('logs at info by default and takes any pino level', () => {
    expect(loadConfig(base).LOG_LEVEL).toBe('info');
    for (const level of ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']) {
      expect(loadConfig({ ...base, LOG_LEVEL: level }).LOG_LEVEL).toBe(level);
    }
  });

  it('refuses a level pino does not know', () => {
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });
});

describe('loadConfig: TRUST_PROXY', () => {
  it('defaults to false and keeps true/false working', () => {
    expect(loadConfig(base).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
  });

  it('takes a positive hop count as a number', () => {
    expect(loadConfig({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(loadConfig({ ...base, TRUST_PROXY: '12' }).TRUST_PROXY).toBe(12);
  });

  it('refuses 0, negative, fractional and garbage values', () => {
    for (const value of ['0', '-1', '1.5', '01', '1e1', 'yes', 'TRUE', ' 1', '10.0.0.1', 'abc']) {
      expect(() => loadConfig({ ...base, TRUST_PROXY: value }), value).toThrow(/TRUST_PROXY/);
    }
  });
});

describe('loadConfig: HOST', () => {
  it('binds to loopback by default (compose sets 0.0.0.0 explicitly)', () => {
    expect(loadConfig(base).HOST).toBe('127.0.0.1');
    expect(loadConfig({ ...base, HOST: '0.0.0.0' }).HOST).toBe('0.0.0.0');
  });
});

describe('loadConfig: files and the extractor', () => {
  it('defaults the limits and keeps the extractor off', () => {
    const config = loadConfig(base);
    expect(config.MAX_UPLOAD_BYTES).toBe(52_428_800);
    expect(config.MAX_EXTRACTED_CHARS).toBe(2_000_000);
    expect(config.EXTRACTOR_MODE).toBe('off');
    expect(config.EXTRACTOR_TIMEOUT_MS).toBe(240_000);
  });

  it('needs EXTRACTOR_URL when the extractor mode is http', () => {
    expect(() => loadConfig({ ...base, EXTRACTOR_MODE: 'http' })).toThrow(/EXTRACTOR_URL/);
    const config = loadConfig({ ...base, EXTRACTOR_MODE: 'http', EXTRACTOR_URL: 'http://extractor:8000' });
    expect(config.EXTRACTOR_URL).toBe('http://extractor:8000');
  });

  it('keeps the extractor timeout under the worker lease', () => {
    expect(() => loadConfig({ ...base, EXTRACTOR_TIMEOUT_MS: '300000' })).toThrow(/EXTRACTOR_TIMEOUT_MS/);
    expect(loadConfig({ ...base, EXTRACTOR_TIMEOUT_MS: '270000' }).EXTRACTOR_TIMEOUT_MS).toBe(270_000);
  });

  it('refuses a zero upload limit', () => {
    expect(() => loadConfig({ ...base, MAX_UPLOAD_BYTES: '0' })).toThrow(/MAX_UPLOAD_BYTES/);
  });
});

describe('loadConfig: security settings', () => {
  it('defaults sign-up to auto, email off, and the usage limits', () => {
    const config = loadConfig(base);
    expect(config.SIGNUP_MODE).toBe('auto');
    expect(config.SMTP_URL).toBeUndefined();
    expect(config.TENANT_DAILY_AI_ACTIONS).toBe(2000);
    expect(config.ASK_RATE_LIMIT_PER_MIN).toBe(10);
    expect(config.COLLAB_MAX_MESSAGE_BYTES).toBe(8 * 1024 * 1024);
    expect(config.TRUST_PROXY).toBe(false);
  });

  it('needs MAIL_FROM and PUBLIC_URL with SMTP_URL, and treats empty ones as unset', () => {
    const smtp = { ...base, SMTP_URL: 'smtps://u:p@smtp.example.com:465' };
    expect(() => loadConfig(smtp)).toThrow(/MAIL_FROM.*PUBLIC_URL|PUBLIC_URL.*MAIL_FROM/);
    expect(() => loadConfig({ ...smtp, MAIL_FROM: 'wiki@example.com', PUBLIC_URL: '' })).toThrow(/PUBLIC_URL/);
    const ok = loadConfig({ ...smtp, MAIL_FROM: 'wiki@example.com', PUBLIC_URL: 'https://wiki.example.com' });
    expect(ok.PUBLIC_URL).toBe('https://wiki.example.com');
    // Compose passes unset settings as empty strings.
    expect(loadConfig({ ...base, SMTP_URL: '', MAIL_FROM: '', PUBLIC_URL: '' }).SMTP_URL).toBeUndefined();
  });

  it('takes an optional Reply-To and email footer, empty meaning unset', () => {
    const none = loadConfig({ ...base, MAIL_REPLY_TO: '', MAIL_COMPANY_LINE: '', MAIL_SUPPORT_ADDRESS: '' });
    expect(none.MAIL_REPLY_TO).toBeUndefined();
    expect(none.MAIL_COMPANY_LINE).toBeUndefined();
    expect(none.MAIL_SUPPORT_ADDRESS).toBeUndefined();
    const set = loadConfig({
      ...base,
      MAIL_REPLY_TO: 'support@getkinote.app',
      MAIL_COMPANY_LINE: 'Kinote by Shinox Solutions · Kuala Lumpur, Malaysia',
      MAIL_SUPPORT_ADDRESS: 'support@getkinote.app',
    });
    expect(set.MAIL_REPLY_TO).toBe('support@getkinote.app');
    expect(set.MAIL_COMPANY_LINE).toBe('Kinote by Shinox Solutions · Kuala Lumpur, Malaysia');
    expect(set.MAIL_SUPPORT_ADDRESS).toBe('support@getkinote.app');
  });

  it('refuses a sign-up mode it does not know, and a message limit out of range', () => {
    expect(() => loadConfig({ ...base, SIGNUP_MODE: 'anyone' })).toThrow(/SIGNUP_MODE/);
    expect(() => loadConfig({ ...base, COLLAB_MAX_MESSAGE_BYTES: '1000' })).toThrow(/COLLAB_MAX_MESSAGE_BYTES/);
    expect(loadConfig({ ...base, TENANT_DAILY_AI_ACTIONS: '0' }).TENANT_DAILY_AI_ACTIONS).toBe(0);
  });
});

describe('loadConfig: dedicated instance settings', () => {
  it('reads CONTROL_PLANE_ALLOWED_IPS as addresses and CIDRs', () => {
    expect(loadConfig({ ...base, CONTROL_PLANE_ALLOWED_IPS: '10.0.0.1, 192.168.0.0/16,::1' }).CONTROL_PLANE_ALLOWED_IPS).toEqual([
      '10.0.0.1',
      '192.168.0.0/16',
      '::1',
    ]);
    expect(loadConfig(base).CONTROL_PLANE_ALLOWED_IPS).toEqual([]);
    expect(loadConfig({ ...base, CONTROL_PLANE_ALLOWED_IPS: '' }).CONTROL_PLANE_ALLOWED_IPS).toEqual([]);
  });

  it('refuses an entry that is not an address or CIDR', () => {
    expect(() => loadConfig({ ...base, CONTROL_PLANE_ALLOWED_IPS: 'nope' })).toThrow(/CONTROL_PLANE_ALLOWED_IPS/);
    expect(() => loadConfig({ ...base, CONTROL_PLANE_ALLOWED_IPS: '10.0.0.0/33' })).toThrow(/CONTROL_PLANE_ALLOWED_IPS/);
  });

  it('reads CONTROL_PLANE_TRUST_PROXY as a hop count, 0 (the connecting address) by default', () => {
    expect(loadConfig(base).CONTROL_PLANE_TRUST_PROXY).toBe(0);
    expect(loadConfig({ ...base, CONTROL_PLANE_TRUST_PROXY: '' }).CONTROL_PLANE_TRUST_PROXY).toBe(0);
    expect(loadConfig({ ...base, CONTROL_PLANE_TRUST_PROXY: '1' }).CONTROL_PLANE_TRUST_PROXY).toBe(1);
    expect(() => loadConfig({ ...base, CONTROL_PLANE_TRUST_PROXY: 'true' })).toThrow(/CONTROL_PLANE_TRUST_PROXY/);
    expect(() => loadConfig({ ...base, CONTROL_PLANE_TRUST_PROXY: '-1' })).toThrow(/CONTROL_PLANE_TRUST_PROXY/);
  });

  it('reads KINOTE_DEPLOY_ID', () => {
    expect(loadConfig({ ...base, KINOTE_DEPLOY_ID: 'dep-1' }).KINOTE_DEPLOY_ID).toBe('dep-1');
    expect(loadConfig(base).KINOTE_DEPLOY_ID).toBeUndefined();
  });

  it('reads the baked KINOTE_VERSION', () => {
    expect(loadConfig({ ...base, KINOTE_VERSION: '0.2.0' }).KINOTE_VERSION).toBe('0.2.0');
    expect(loadConfig(base).KINOTE_VERSION).toBeUndefined();
    expect(loadConfig({ ...base, KINOTE_VERSION: '' }).KINOTE_VERSION).toBeUndefined();
  });
});
