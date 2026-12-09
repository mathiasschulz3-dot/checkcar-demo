// api/_lib/llm.js
// Shared AI call with automatic fallback: Gemini first, Claude if Gemini fails.
// Files in folders starting with "_" are not exposed as Vercel routes.
//
// Env vars (Vercel → Settings → Environment Variables):
//   GEMINI_API_KEY      required (primary provider)
//   ANTHROPIC_API_KEY   optional – enables the Claude fallback
//   GEMINI_MODEL        optional, default "gemini-2.5-flash"
//   ANTHROPIC_MODEL     optional, default "claude-haiku-5-5"

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';

// Error codes the frontend understands
export const ERROR_CODES = {
  QUOTA: 'QUOTA',             // provider out of credits / billing
  RATE_LIMIT: 'RATE_LIMIT',   // too many requests
  UPSTREAM: 'UPSTREAM',       // provider down / invalid answer
  BAD_INPUT: 'BAD_INPUT',     // our request was not acceptable
  CONFIG: 'CONFIG',           // missing API key
};

export class LLMError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function classify(status, bodyText = '') {
  const mentionsBilling = /credit|billing|prepay/i.test(bodyText);
  if (status === 402 || mentionsBilling) return ERROR_CODES.QUOTA;
  if (status === 429) return ERROR_CODES.RATE_LIMIT;
  if (status === 400) return ERROR_CODES.BAD_INPUT;
  return ERROR_CODES.UPSTREAM;
}

// Pull the first JSON object out of a model answer (handles ```json fences)
export function extractJSON(text) {
  if (!text) return null;
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

async function callGemini({ prompt, image, imageMime, temperature, maxTokens }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new LLMError(ERROR_CODES.CONFIG, 'GEMINI_API_KEY missing', 500);

  const parts = [{ text: prompt }];
  if (image) parts.push({ inline_data: { mime_type: imageMime || 'image/jpeg', data: image } });

  let response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${key}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature,
            maxOutputTokens: maxTokens,
            responseMimeType: 'application/json',
          },
        }),
      }
    );
  } catch (err) {
    throw new LLMError(ERROR_CODES.UPSTREAM, `Gemini network error: ${err.message}`, 503);
  }

  if (!response.ok) {
    const body = await response.text();
    console.error('Gemini API error:', response.status, body.slice(0, 500));
    throw new LLMError(classify(response.status, body), `Gemini ${response.status}`, response.status);
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('');
  const json = extractJSON(text);
  if (!json) {
    console.error('Gemini returned no parsable JSON:', (text || JSON.stringify(data)).slice(0, 500));
    throw new LLMError(ERROR_CODES.UPSTREAM, 'Gemini answer not parsable', 502);
  }
  return json;
}

async function callClaude({ prompt, image, imageMime, temperature, maxTokens }) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new LLMError(ERROR_CODES.CONFIG, 'ANTHROPIC_API_KEY missing', 500);

  const content = [];
  if (image) {
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: imageMime || 'image/jpeg', data: image },
    });
  }
  content.push({ type: 'text', text: `${prompt}\n\nRespond with the JSON object only, no other text.` });

  let response;
  try {
    response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: maxTokens,
        temperature,
        messages: [{ role: 'user', content }],
      }),
    });
  } catch (err) {
    throw new LLMError(ERROR_CODES.UPSTREAM, `Claude network error: ${err.message}`, 503);
  }

  if (!response.ok) {
    const body = await response.text();
    console.error('Claude API error:', response.status, body.slice(0, 500));
    throw new LLMError(classify(response.status, body), `Claude ${response.status}`, response.status);
  }

  const data = await response.json();
  const text = (data?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  const json = extractJSON(text);
  if (!json) {
    console.error('Claude returned no parsable JSON:', (text || '').slice(0, 500));
    throw new LLMError(ERROR_CODES.UPSTREAM, 'Claude answer not parsable', 502);
  }
  return json;
}

/**
 * Generate a JSON answer. Tries Gemini, falls back to Claude on any provider failure
 * (credits, rate limit, outage, unparsable answer) if ANTHROPIC_API_KEY is set.
 * Returns { data, provider }.
 */
export async function generateJSON(opts) {
  const options = { temperature: 0.4, maxTokens: 4096, ...opts };

  try {
    return { data: await callGemini(options), provider: 'gemini' };
  } catch (geminiErr) {
    if (!process.env.ANTHROPIC_API_KEY) throw geminiErr;
    console.warn(`Gemini failed (${geminiErr.code}: ${geminiErr.message}) – falling back to Claude`);
    try {
      return { data: await callClaude(options), provider: 'claude' };
    } catch (claudeErr) {
      console.error(`Claude fallback failed too (${claudeErr.code}: ${claudeErr.message})`);
      // Report the primary error to the user: it's the one that matters for ops
      throw geminiErr;
    }
  }
}

// Uniform error response – no provider details leak to the browser
export function sendError(res, err) {
  const code = err instanceof LLMError ? err.code : ERROR_CODES.UPSTREAM;
  const status =
    code === ERROR_CODES.RATE_LIMIT ? 429 :
    code === ERROR_CODES.BAD_INPUT ? 400 :
    code === ERROR_CODES.CONFIG ? 500 :
    503;
  if (!(err instanceof LLMError)) console.error('Server error:', err);
  return res.status(status).json({ error: code });
}
