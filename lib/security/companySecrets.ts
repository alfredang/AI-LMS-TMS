import type { Pool, PoolClient } from 'pg';

/**
 * Company Settings never sends a stored key back to the browser: the page gets SECRET_MASK in its
 * place. Saving the mask keeps the stored key, a typed value replaces it, an empty one clears it.
 */
export const SECRET_MASK = '••••••••••••';

/** Page field → training_provider column. */
const COMPANY_FIELDS: Record<string, string> = {
  ssgEncryptionKey: 'ssg_encryption_key',
  ssgApp1EncryptionKey: 'ssg_app1_encryption_key',
  ssgApp3EncryptionKey: 'ssg_app3_encryption_key',
  ssgApp4ClientSecret: 'ssg_app4_client_secret',
};

const INTEGRATION_FIELDS: Record<string, string> = {
  googleClientSecret: 'google_client_secret',
  googleRefreshToken: 'google_refresh_token',
  zoomClientSecret: 'zoom_oauth_client_secret',
  tertiaryCoursesSgApiKey: 'tertiary_courses_sg_api_key',
  mailerliteApiKey: 'mailerlite_api_key',
  reachSubscriberApiKey: 'reach_subscriber_api_key',
  examsApiToken: 'exams_api_token',
  lahlahPostApiKey: 'lahlahpost_api_key',
  r2SecretAccessKey: 'r2_secret_access_key',
  smtpPassword: 'smtp_password',
};

/** training_provider_api also holds plain choices (DEFAULT_AI_PROVIDER, QUICKBOOKS_DEFAULT_APP, client ids). */
export const isSecretApiKeyName = (name: string) => /(key|key_for_[a-z]+|secret|token|password)$/i.test(name);

type Fields = Record<string, any>;

const mask = (value: unknown) => (value ? SECRET_MASK : value);

export function maskCompanySecrets<T extends Fields>(profile: T): T {
  const out: Fields = { ...profile };
  for (const field of Object.keys(COMPANY_FIELDS)) if (field in out) out[field] = mask(out[field]);
  if (out.integrations) {
    out.integrations = { ...out.integrations };
    for (const field of Object.keys(INTEGRATION_FIELDS)) {
      if (field in out.integrations) out.integrations[field] = mask(out.integrations[field]);
    }
  }
  if (out.apiKeys) {
    out.apiKeys = Object.fromEntries(Object.entries(out.apiKeys as Fields)
      .map(([name, value]) => [name, isSecretApiKeyName(name) ? mask(value) : value]));
  }
  return out as T;
}

export interface StoredSecrets { company: Fields; apiKeys: Fields }

export async function storedCompanySecrets(db: Pool | PoolClient, providerId: string): Promise<StoredSecrets> {
  // to_jsonb: a column this tenant's database does not have yet is simply absent.
  const company = (await db.query('SELECT to_jsonb(tp) AS row FROM training_provider tp WHERE id = $1', [providerId])).rows[0]?.row ?? {};
  const keys = (await db.query('SELECT key_name, key_value FROM training_provider_api WHERE training_provider_id = $1', [providerId])).rows;
  return { company, apiKeys: Object.fromEntries(keys.map((k: Fields) => [k.key_name, k.key_value])) };
}

/** Thrown for a value typed onto the end of the dots: neither the stored key nor a whole new one. */
export class HalfTypedSecretError extends Error {
  constructor(field: string) {
    super(`${field}: clear the dots and type the whole new key, or leave it unchanged to keep the stored one.`);
    this.name = 'HalfTypedSecretError';
  }
}

/** The value to use for a field the page sent: the stored one for the mask, else what was typed. */
export function restoreSecret(field: string, value: unknown, stored: unknown): unknown {
  if (value === SECRET_MASK) return stored ?? null;
  if (typeof value === 'string' && value.includes('•')) throw new HalfTypedSecretError(field);
  return value;
}

/** Puts the stored keys back into a submitted Company Settings form, in place. */
export function restoreCompanySecrets(form: Fields, stored: StoredSecrets): void {
  for (const [field, column] of Object.entries(COMPANY_FIELDS)) {
    if (field in form) form[field] = restoreSecret(field, form[field], stored.company[column]);
  }
  for (const [field, column] of Object.entries(INTEGRATION_FIELDS)) {
    if (form.integrations && field in form.integrations) {
      form.integrations[field] = restoreSecret(field, form.integrations[field], stored.company[column]);
    }
  }
  for (const name of Object.keys(form.apiKeys ?? {})) {
    form.apiKeys[name] = restoreSecret(name, form.apiKeys[name], stored.apiKeys[name]);
  }
}
