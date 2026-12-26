import { hashSessionToken } from '../../lib/auth/session';

/** A response object that keeps what a route answered. */
export function fakeRes() {
  const out: any = { statusCode: 200, body: undefined, headers: {}, headersSent: false };
  out.setHeader = (k: string, v: unknown) => { out.headers[k.toLowerCase()] = v; return out; };
  out.getHeader = (k: string) => out.headers[k.toLowerCase()];
  out.status = (c: number) => { out.statusCode = c; return out; };
  out.json = (b: any) => { out.body = b; return out; };
  out.send = (b: any) => { out.body = b; return out; };
  out.redirect = (c: number, to: string) => { out.statusCode = c; out.headers.location = to; return out; };
  out.end = (b?: any) => { if (b !== undefined) out.body = b; return out; };
  return out;
}

export function fakeReq(over: any = {}): any {
  return { method: 'GET', headers: {}, query: {}, body: {}, socket: { remoteAddress: '10.0.0.1' }, cookies: {}, ...over };
}

export interface FakeUser { id: string; roles: string[] }

/**
 * A stand-in for pool.query: answers the session lookup for `users` (token `lms_<id>`) and the
 * attempt counters, and passes every other statement to `rest`.
 */
export function fakeDb(users: FakeUser[], rest: (sql: string, values: any[]) => any[] | undefined = () => undefined) {
  const counts = new Map<string, number>();
  const log: { sql: string; values: any[] }[] = [];
  const query = async (sqlOrConfig: any, values: any[] = []) => {
    const sql = String(sqlOrConfig?.text ?? sqlOrConfig);
    log.push({ sql, values });
    const rows = (r: any[]) => ({ rows: r, rowCount: r.length });
    if (/FROM user_session s/.test(sql)) {
      return rows(users.filter((u) => hashSessionToken(`lms_${u.id}`) === values[0]).map((u) => ({ id: u.id })));
    }
    if (/FROM public\.user_role_map WHERE user_id = \$1/.test(sql)) {
      const u = users.find((x) => x.id === values[0]);
      if (u) return rows(u.roles.map((role) => ({ role })));
    }
    if (/INSERT INTO android_otp_limit/.test(sql)) {
      counts.set(values[0], (counts.get(values[0]) || 0) + 1);
      return rows([{ attempts: counts.get(values[0]) }]);
    }
    if (/SELECT attempts FROM android_otp_limit/.test(sql)) {
      return rows(counts.has(values[0]) ? [{ attempts: counts.get(values[0]) }] : []);
    }
    return rows(rest(sql, values) || []);
  };
  return { query, log, counts };
}

export const bearer = (id: string) => ({ authorization: `Bearer lms_${id}` });
