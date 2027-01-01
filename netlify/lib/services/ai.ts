import { getAiConfig, type AiConfig } from '../config';
import { logger } from '../logger';

export interface AiJsonRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
}

export type AiJsonResult =
  | { ok: true; data: Record<string, unknown>; raw: string; model: string; provider: AiConfig['provider'] }
  | { ok: false; reason: string; skipped?: boolean };

const AI_TIMEOUT_MS = 20000;

/**
 * Extract a JSON object from model output. Handles plain JSON, fenced code blocks and
 * prose that surrounds a single JSON object. Returns null when no valid JSON object exists.
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  const candidates: string[] = [];
  const trimmed = text.trim();
  candidates.push(trimmed);

  // Fenced code blocks ```json ... ```
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }

  // Balanced braces scan starting from each "{" (cheap, string-aware).
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const char = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          candidates.push(text.slice(start, i + 1));
          break;
        }
      }
    }
    if (candidates.length > 24) break;
  }

  for (const candidate of candidates) {
    if (!candidate.startsWith('{') || !candidate.endsWith('}')) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function contentToText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .filter(Boolean);
    return parts.length ? parts.join('\n') : null;
  }
  return null;
}

export function isAiAvailable(): boolean {
  return getAiConfig().configured;
}

/**
 * Ask the configured AI provider for a JSON object. Never throws: returns { ok: false } so
 * callers can seamlessly fall back to deterministic output. The API key is never logged.
 */
export async function callAiJson(request: AiJsonRequest, fetchImpl: typeof fetch = fetch): Promise<AiJsonResult> {
  const config = getAiConfig();
  if (!config.configured || !config.model) {
    return { ok: false, reason: config.reason || 'AI is not configured.', skipped: true };
  }
  const maxTokens = request.maxTokens ?? 1200;
  const temperature = request.temperature ?? 0.2;

  let url: string;
  let init: RequestInit;
  if (config.provider === 'ollama') {
    url = `${config.baseUrl}/api/chat`;
    init = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        stream: false,
        format: 'json',
        options: { temperature, num_predict: maxTokens },
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      }),
    };
  } else {
    url = `${config.baseUrl}/chat/completions`;
    init = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature,
        max_tokens: maxTokens,
        ...(config.provider === 'openai' ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      }),
    };
  }

  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(AI_TIMEOUT_MS) });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    const reason = name === 'TimeoutError' || name === 'AbortError' ? 'The AI provider timed out.' : 'The AI provider could not be reached.';
    logger.warn('AI request failed', { provider: config.provider, reason });
    return { ok: false, reason };
  }

  if (!response.ok) {
    const reason = `The AI provider returned HTTP ${response.status}.`;
    logger.warn('AI request rejected', { provider: config.provider, status: response.status });
    return { ok: false, reason };
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'The AI provider returned an unreadable response.' };
  }

  let raw: string | null = null;
  if (config.provider === 'ollama') {
    const message = payload.message as { content?: unknown } | undefined;
    raw = contentToText(message?.content);
  } else {
    const choices = payload.choices as { message?: { content?: unknown } }[] | undefined;
    raw = contentToText(choices?.[0]?.message?.content);
  }
  if (!raw) return { ok: false, reason: 'The AI provider returned an empty response.' };

  const data = extractJsonObject(raw);
  if (!data) return { ok: false, reason: 'The AI response was not valid JSON.' };
  return { ok: true, data, raw, model: config.model, provider: config.provider };
}
