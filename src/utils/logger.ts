/**
 * Minimal structured logger.
 *
 * - Production: one JSON object per line (easy to search in the hosting panel's log viewer).
 * - Other environments: readable `time LEVEL [scope] message {context}` lines.
 *
 * Never pass secrets, tokens, OTP codes, passwords, full email addresses or request bodies as
 * context. Errors are reduced to name / message / code / stack by `serializeError`, so whole error
 * objects (which can carry query values or documents) are never written out.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';
const LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const;
type Context = Record<string, unknown>;

// Read directly (not via config/env) so the logger also works while the environment is being validated.
const json = process.env.NODE_ENV === 'production';
const order: Record<(typeof LEVELS)[number], number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
/** LOG_LEVEL: debug | info (default) | warn | error | silent. */
const configured = LEVELS.find((level) => level === process.env.LOG_LEVEL) ?? 'info';

export interface SerializedError {
  name: string;
  message: string;
  code?: unknown;
  stack?: string;
}

export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      name: error.name,
      message: error.message,
      ...(code !== undefined && { code }),
      ...(error.stack && { stack: error.stack }),
    };
  }
  return { name: typeof error, message: String(error) };
}

function write(level: Level, scope: string, message: string, context?: Context): void {
  if (order[level] < order[configured]) return;
  const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;

  if (json) {
    stream.write(`${JSON.stringify({ time: new Date().toISOString(), level, scope, message, ...context })}\n`);
    return;
  }

  // Readable format: print a stack (top-level or inside `error`) on its own lines, not JSON-escaped.
  const rest: Context = { ...context };
  let stack: unknown = rest.stack;
  delete rest.stack;
  if (typeof rest.error === 'object' && rest.error !== null && 'stack' in rest.error) {
    const { stack: errorStack, ...error } = rest.error as Context;
    stack = errorStack;
    rest.error = error;
  }
  const extra = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : '';
  stream.write(`${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${message}${extra}\n`);
  if (typeof stack === 'string') stream.write(`${stack}\n`);
}

export interface Logger {
  debug(message: string, context?: Context): void;
  info(message: string, context?: Context): void;
  warn(message: string, context?: Context): void;
  error(message: string, context?: Context): void;
}

/** Returns a logger whose lines are tagged with `scope` (e.g. "server", "db", "email"). */
export function createLogger(scope: string): Logger {
  return {
    debug: (message, context) => write('debug', scope, message, context),
    info: (message, context) => write('info', scope, message, context),
    warn: (message, context) => write('warn', scope, message, context),
    error: (message, context) => write('error', scope, message, context),
  };
}
