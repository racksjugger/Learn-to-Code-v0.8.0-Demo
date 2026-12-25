// All Claude calls go through here. Uses the local Claude Code login via `claude -p`, with
// stream-json in and out: images go in, and live tokens, the full model name and usage limits come out.
import { z } from 'zod';
import { run, UserError } from '../proc';
import { findClaude } from './find';

export type RateLimit = { status: string; window: 'five_hour' | 'seven_day'; utilization: number; resetsAt: number };

export type ClaudeOptions = {
  claudePath: string;
  signal?: AbortSignal;
  log?: (line: string) => void;
  /** Called with changes to this call's token counts: estimates while Claude writes, corrected when each answer ends. */
  onTokens?: (deltaIn: number, deltaOut: number) => void;
  /** Called with the full model name once Claude Code reports it. */
  onModel?: (model: string) => void;
  onRateLimit?: (limit: RateLimit) => void;
};

export type ClaudeImage = { mediaType: 'image/jpeg' | 'image/png'; base64: string; caption?: string };

export type ClaudeRequest<T> = {
  label: string;
  model: string;
  effort: 'low' | 'medium' | 'high';
  system: string;
  prompt: string;
  images?: ClaudeImage[];
  schema: z.ZodType<T>;
};

export type ClaudeReply<T> = { data: T; model: string; tokensIn: number; tokensOut: number; seconds: number; maxOutputTokens?: number };

export type ClaudeErrorKind = 'missing' | 'old' | 'login' | 'model' | 'limit' | 'cut-off' | 'failed';

/** A Claude Code failure, sorted into a kind the UI can explain; `resetsAt` (epoch seconds) is set for usage limits. */
export class ClaudeError extends UserError {
  /** Creates the error. */
  constructor(
    readonly kind: ClaudeErrorKind,
    message: string,
    readonly resetsAt?: number,
  ) {
    super(message);
  }
}

const NOT_FOUND = 'Claude Code (the `claude` command) wasn’t found. Install it and log in, or set learnToCode.claudePath.';

/** Asks Claude for JSON matching `schema`: no tools, no MCP servers, no CLAUDE.md, nothing saved to disk. */
export async function askClaude<T>(req: ClaudeRequest<T>, opts: ClaudeOptions): Promise<ClaudeReply<T>> {
  const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(req.schema) as Record<string, unknown>;
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--model', req.model,
    '--effort', req.effort,
    '--tools', '',
    '--strict-mcp-config',
    '--safe-mode',
    '--no-session-persistence',
    '--system-prompt', req.system,
    '--json-schema', JSON.stringify(jsonSchema),
  ];
  const started = Date.now();
  const parser = new StreamParser({ onTokens: opts.onTokens, onModel: opts.onModel, onRateLimit: opts.onRateLimit });
  const res = await run(findClaude(opts.claudePath), args, {
    input: `${JSON.stringify(userMessage(req))}\n`, // stdin, because transcripts are longer than the Windows command-line limit
    env: { ...process.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS ?? '128000' },
    signal: opts.signal,
    notFound: NOT_FOUND,
    discardStdout: true,
    onLine: (stream, line) => stream === 'stdout' && parser.push(line),
  });
  const seconds = (Date.now() - started) / 1000;
  const out = parser.result;
  opts.log?.(`${req.label}: ${parser.model ?? req.model}, ${seconds.toFixed(1)}s, ${parser.tokensIn} tokens in, ${parser.tokensOut} out${req.images?.length ? `, ${req.images.length} images` : ''}`);
  if (!out) throw classifyFailure(res.stderr, res.code, parser);
  const failure = resultError(out, parser);
  if (failure) throw failure;
  const parsed = req.schema.safeParse(out.structured_output ?? tryJson(out.result));
  if (!parsed.success) throw new Error(`Claude’s ${req.label} answer had the wrong shape:\n${z.prettifyError(parsed.error)}`);
  return { data: parsed.data, model: parser.model ?? req.model, tokensIn: parser.tokensIn, tokensOut: parser.tokensOut, seconds, maxOutputTokens: parser.maxOutputTokens };
}

/** Checks that a model can be used by asking it for a tiny answer, returning its full name. */
export async function checkModel(model: string, opts: ClaudeOptions): Promise<{ fullName: string; maxOutputTokens?: number }> {
  const reply = await askClaude(
    { label: 'model check', model, effort: 'low', system: 'Answer in JSON.', prompt: 'Set ok to true.', schema: z.object({ ok: z.boolean() }) },
    opts,
  );
  return { fullName: reply.model, maxOutputTokens: reply.maxOutputTokens };
}

/** Builds the one stream-json user message: the prompt text, then each image after its caption. */
function userMessage(req: ClaudeRequest<unknown>): unknown {
  const content: unknown[] = [{ type: 'text', text: req.prompt }];
  for (const image of req.images ?? []) {
    if (image.caption) content.push({ type: 'text', text: image.caption });
    content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } });
  }
  return { type: 'user', message: { role: 'user', content } };
}

type ResultEvent = {
  type: 'result';
  subtype?: string;
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  stop_reason?: string;
  api_error_status?: number | null;
  modelUsage?: Record<string, { maxOutputTokens?: number }>;
};

type ParserCallbacks = Pick<ClaudeOptions, 'onTokens' | 'onModel' | 'onRateLimit'>;

/** Reads Claude Code's stream-json events one line at a time, tracking tokens, the model, usage limits and the result. */
export class StreamParser {
  model?: string;
  tokensIn = 0;
  tokensOut = 0;
  maxOutputTokens?: number;
  rateLimit?: RateLimit;
  stopReason?: string;
  result?: ResultEvent;
  private liveOut = 0; // estimated output tokens of the answer being written

  /** Creates a parser that reports changes through the callbacks. */
  constructor(private readonly on: ParserCallbacks = {}) {}

  /** Handles one line of output; lines that aren't JSON events are ignored. */
  push(line: string): void {
    let e: Record<string, any>;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.type === 'stream_event') this.streamEvent(e.event ?? {});
    else if (e.type === 'rate_limit_event') this.rateLimitEvent(e.rate_limit_info ?? {});
    else if (e.type === 'result') {
      this.result = e as ResultEvent;
      for (const usage of Object.values(this.result.modelUsage ?? {})) this.maxOutputTokens ??= usage.maxOutputTokens;
    }
  }

  /** Tracks the model, token counts and stop reason from the API's own streaming events. */
  private streamEvent(ev: Record<string, any>): void {
    if (ev.type === 'message_start') {
      const msg = ev.message ?? {};
      if (msg.model && msg.model !== this.model) {
        this.model = msg.model;
        this.on.onModel?.(msg.model);
      }
      const u = msg.usage ?? {};
      const tokensIn = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      this.tokensIn += tokensIn;
      this.liveOut = 0;
      this.on.onTokens?.(tokensIn, 0);
    } else if (ev.type === 'content_block_delta') {
      const d = ev.delta ?? {};
      const text: string = d.text ?? d.partial_json ?? d.thinking ?? '';
      const estimate = text.length / 4; // about 4 characters per token, corrected at message_delta
      if (estimate) {
        this.liveOut += estimate;
        this.on.onTokens?.(0, estimate);
      }
    } else if (ev.type === 'message_delta') {
      const exact = ev.usage?.output_tokens;
      if (typeof exact === 'number') {
        this.tokensOut += exact;
        this.on.onTokens?.(0, exact - this.liveOut);
        this.liveOut = 0;
      }
      if (ev.delta?.stop_reason) this.stopReason = ev.delta.stop_reason;
    }
  }

  /** Keeps the most constrained usage window from a rate_limit_event. */
  private rateLimitEvent(info: Record<string, any>): void {
    const windows = info.unifiedWindows ?? {};
    let best: RateLimit | undefined;
    for (const window of ['five_hour', 'seven_day'] as const) {
      const w = windows[window];
      if (!w || typeof w.utilization !== 'number') continue;
      const limit: RateLimit = { status: w.status ?? info.status ?? 'allowed', window, utilization: w.utilization, resetsAt: w.resetsAt ?? info.resetsAt ?? 0 };
      if (!best || limit.status !== 'allowed' || (best.status === 'allowed' && limit.utilization > best.utilization)) best = limit;
    }
    if (!best && typeof info.resetsAt === 'number') {
      best = { status: info.status ?? 'allowed', window: info.rateLimitType === 'seven_day' ? 'seven_day' : 'five_hour', utilization: info.status === 'allowed' ? 0 : 1, resetsAt: info.resetsAt };
    }
    if (!best) return;
    this.rateLimit = best;
    this.on.onRateLimit?.(best);
  }
}

/** Turns an error result (or a cut-off answer) into a ClaudeError, or returns undefined for a good result. */
export function resultError(out: ResultEvent, parser: Pick<StreamParser, 'stopReason' | 'rateLimit' | 'model'>): ClaudeError | Error | undefined {
  const text = String(out.result ?? out.subtype ?? 'unknown error');
  if (parser.stopReason === 'max_tokens' || out.stop_reason === 'max_tokens') {
    return new ClaudeError('cut-off', 'This project is too big to write in one go: Claude’s answer was cut off at its output limit.');
  }
  if (!out.is_error && out.subtype === 'success') return undefined;
  if (out.api_error_status === 404 || /issue with the selected model|model.*(not (found|exist)|may not exist)/i.test(text)) {
    return new ClaudeError('model', 'That model doesn’t exist, or your Claude plan doesn’t include it.');
  }
  if (/\/login|log ?in|api key|authenticat|credential/i.test(text)) {
    return new ClaudeError('login', 'Claude Code isn’t logged in. Run `claude` in a terminal, log in, then try again.');
  }
  if (out.api_error_status === 429 || /hit your limit|usage limit|rate.?limit/i.test(text) || parser.rateLimit?.status === 'rejected') {
    return new ClaudeError('limit', 'You’ve reached your Claude usage limit.', parser.rateLimit?.resetsAt);
  }
  return new Error(`Claude couldn’t finish: ${text.slice(0, 300)}`);
}

/** Explains a run that ended without a result event: an old Claude Code, a crash, or a usage limit. */
function classifyFailure(stderr: string, code: number | null, parser: StreamParser): Error {
  if (/unknown option|unrecognized|error: option/i.test(stderr)) {
    return new ClaudeError('old', 'Your Claude Code is too old for Learn to Code. Update it (run `claude update`), then try again.');
  }
  if (parser.rateLimit?.status === 'rejected') return new ClaudeError('limit', 'You’ve reached your Claude usage limit.', parser.rateLimit.resetsAt);
  if (/log ?in|authenticat/i.test(stderr)) return new ClaudeError('login', 'Claude Code isn’t logged in. Run `claude` in a terminal, log in, then try again.');
  return new Error(`Claude Code failed (exit code ${code}): ${stderr.trim().slice(0, 300) || 'no output'}`);
}

/** Parses JSON text, returning undefined instead of throwing. */
function tryJson(text: string | undefined): unknown {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}
