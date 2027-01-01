import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callAiJson, extractJsonObject } from '../netlify/lib/services/ai';
import { applyBaseEnv } from './helpers';

function aiFetch(content: string, init: { status?: number; ok?: boolean } = {}) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(
      JSON.stringify({ choices: [{ message: { content } }] }),
      { status: init.status ?? 200, headers: { 'Content-Type': 'application/json' } },
    ),
  );
}

describe('extractJsonObject', () => {
  it('parses plain JSON objects with surrounding whitespace', () => {
    expect(extractJsonObject('{"subject":"Hello","body":"World"}')).toEqual({ subject: 'Hello', body: 'World' });
    expect(extractJsonObject('  \n {"score": 82, "nested": {"a": [1, 2, 3]}} \n ')).toEqual({ score: 82, nested: { a: [1, 2, 3] } });
  });

  it('extracts JSON from markdown code fences with or without a language tag', () => {
    expect(extractJsonObject('```json\n{"subject":"Hi","body":"There"}\n```')).toEqual({ subject: 'Hi', body: 'There' });
    expect(extractJsonObject('```\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonObject('Here is the draft:\n```JSON\n{"subject":"S","body":"B"}\n```\nHope that helps!')).toEqual({ subject: 'S', body: 'B' });
  });

  it('extracts the first JSON object embedded in prose or multiple candidates', () => {
    expect(extractJsonObject('Sure! Here is your email: {"subject":"Quick note","body":"Hello there"} — let me know if you need changes.')).toEqual({
      subject: 'Quick note',
      body: 'Hello there',
    });
    expect(extractJsonObject('Thought: maybe {"not":"valid} then final {"subject":"Final","body":"Answer"}')).toEqual({ subject: 'Final', body: 'Answer' });
  });

  it('handles braces and escaped quotes inside JSON string values', () => {
    const result = extractJsonObject('Draft: {"subject":"A {weird} title","body":"Use {braces} and say \\"hello\\" to the team."}');
    expect(result).toEqual({ subject: 'A {weird} title', body: 'Use {braces} and say "hello" to the team.' });
  });

  it('returns null for non-object JSON, blank input and text without a valid object', () => {
    expect(extractJsonObject('')).toBeNull();
    expect(extractJsonObject('   ')).toBeNull();
    expect(extractJsonObject('not json at all')).toBeNull();
    expect(extractJsonObject('[1, 2, 3]')).toBeNull();
    expect(extractJsonObject('"just a string"')).toBeNull();
    expect(extractJsonObject('42')).toBeNull();
    expect(extractJsonObject('null')).toBeNull();
    expect(extractJsonObject('{broken: json}')).toBeNull();
    expect(extractJsonObject('{"unclosed": "object"')).toBeNull();
    expect(extractJsonObject(undefined as unknown as string)).toBeNull();
  });
});

describe('callAiJson with an OpenAI-compatible provider', () => {
  beforeEach(() => {
    applyBaseEnv();
    process.env.AI_PROVIDER = 'openai';
    process.env.AI_API_KEY = 'test-ai-key';
    process.env.AI_MODEL = 'test-model';
    process.env.AI_BASE_URL = 'https://ai.example.test/v1';
    delete process.env.AI_TIMEOUT_MS;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns parsed JSON with provider metadata from a successful chat completion', async () => {
    const fetchImpl = aiFetch('```json\n{"subject":"Hi","body":"Hello"}\n```');
    const result = await callAiJson({ system: 'sys', user: 'usr', maxTokens: 200, temperature: 0.2 }, fetchImpl as unknown as typeof fetch);
    expect(result).toEqual({
      ok: true,
      data: { subject: 'Hi', body: 'Hello' },
      raw: '```json\n{"subject":"Hi","body":"Hello"}\n```',
      model: 'test-model',
      provider: 'openai',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ai.example.test/v1/chat/completions');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-ai-key');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('test-model');
    expect(body.temperature).toBe(0.2);
    expect(body.max_tokens).toBe(200);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'usr' },
    ]);
  });

  it('appends /chat/completions to a base URL that already ends in /v1', async () => {
    process.env.AI_BASE_URL = 'https://ai.example.test/v1/';
    const fetchImpl = aiFetch('{"ok":true}');
    await callAiJson({ system: 's', user: 'u' }, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://ai.example.test/v1/chat/completions');
  });

  it('omits response_format for generic OpenAI-compatible providers but keeps the JSON contract', async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    const fetchImpl = aiFetch('{"subject":"S","body":"B"}');
    const result = await callAiJson({ system: 's', user: 'u' }, fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.provider).toBe('openai-compatible');
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.response_format).toBeUndefined();
    expect(body.messages).toHaveLength(2);
  });

  it('calls the Ollama /api/chat endpoint when AI_PROVIDER=ollama', async () => {
    process.env.AI_PROVIDER = 'ollama';
    delete process.env.AI_API_KEY;
    process.env.AI_MODEL = 'llama3.1';
    process.env.AI_BASE_URL = 'http://localhost:11434';
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ message: { content: '{"score": 73}' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const result = await callAiJson({ system: 's', user: 'u' }, fetchImpl as unknown as typeof fetch);
    expect(result).toMatchObject({ ok: true, data: { score: 73 }, model: 'llama3.1', provider: 'ollama' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/api/chat');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: 'llama3.1', stream: false, format: 'json' });
    expect(body.options).toMatchObject({ num_predict: 1200 });
  });

  it('refuses plain-HTTP or localhost Ollama endpoints when running on a hosted platform', async () => {
    process.env.AI_PROVIDER = 'ollama';
    delete process.env.AI_API_KEY;
    process.env.AI_MODEL = 'llama3.1';
    process.env.NETLIFY = 'true';
    process.env.AI_BASE_URL = 'http://localhost:11434';
    const fetchImpl = aiFetch('{"should":"not run"}');
    const localResult = await callAiJson({ system: 's', user: 'u' }, fetchImpl as unknown as typeof fetch);
    expect(localResult.ok).toBe(false);
    if (!localResult.ok) expect(localResult.reason).toMatch(/HTTPS|localhost/i);

    process.env.AI_BASE_URL = 'http://ollama.example.com';
    const httpResult = await callAiJson({ system: 's', user: 'u' }, fetchImpl as unknown as typeof fetch);
    expect(httpResult.ok).toBe(false);
    if (!httpResult.ok) expect(httpResult.reason).toMatch(/HTTPS/);
    expect(fetchImpl).not.toHaveBeenCalled();
    delete process.env.NETLIFY;
  });

  it('fails gracefully when the provider returns a non-2xx status', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"error":"rate limited"}', { status: 429 }));
    const result = await callAiJson({ system: 's', user: 'u' }, fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/429|rate|AI request failed/i);
  });

  it('fails gracefully when the provider returns non-JSON content or unreachable network', async () => {
    const badContent = aiFetch('I cannot help with that request.');
    const noJson = await callAiJson({ system: 's', user: 'u' }, badContent as unknown as typeof fetch);
    expect(noJson.ok).toBe(false);

    const network = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    const failed = await callAiJson({ system: 's', user: 'u' }, network as unknown as typeof fetch);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.reason.length).toBeGreaterThan(0);
  });

  it('skips the request entirely when AI is not configured', async () => {
    delete process.env.AI_API_KEY;
    const fetchImpl = aiFetch('{"unused":true}');
    const result = await callAiJson({ system: 's', user: 'u' }, fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.skipped).toBe(true);
      expect(result.reason).toMatch(/AI_API_KEY/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
