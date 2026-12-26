/**
 * A failed web request's error carries the whole request: gaxios (Google) prints the refresh token,
 * axios the Authorization header. The log keeps the message, stack, status and the answer, never the
 * request.
 */
export function withoutRequest(arg: any): unknown {
  if (!arg || typeof arg !== 'object' || typeof arg.stack !== 'string' || !arg.config || typeof arg.config !== 'object') return arg;
  const status = arg.status ?? arg.response?.status;
  let answer = '';
  try {
    const data = arg.response?.data;
    answer = data === undefined ? '' : (typeof data === 'string' ? data : JSON.stringify(data) ?? '').slice(0, 1000);
  } catch { /* a stream or a circular answer: the message is enough */ }
  return [arg.stack, arg.code && `code: ${arg.code}`, status && `status: ${status}`, answer && `answer: ${answer}`].filter(Boolean).join('\n  ');
}

/** Installed once at server start, before anything can log. */
export function installSafeErrorLog(target: Pick<Console, 'error' | 'warn' | 'log'> = console): void {
  for (const level of ['error', 'warn', 'log'] as const) {
    const write = target[level].bind(target);
    target[level] = (...args: unknown[]) => write(...args.map(withoutRequest));
  }
}
