import { ApiError } from './ApiError.js';

/**
 * Minimal request validators. Each field descriptor is:
 *   { type: 'string'|'int'|'money'|'enum'|'email'|'array', required, min, max, maxLength, values, default }
 * Returns a clean object containing only known fields (never pass raw req.body
 * to the database — that is how mass-assignment bugs happen).
 */
export function validate(input, schema) {
  const out = {};
  const errors = {};
  const source = input && typeof input === 'object' ? input : {};

  for (const [key, rule] of Object.entries(schema)) {
    let value = source[key];
    const missing = value === undefined || value === null || value === '';

    if (missing) {
      if (rule.required) {
        errors[key] = 'This field is required.';
        continue;
      }
      // `nullable` marks a field where an explicit empty string is a meaningful
      // instruction ("clear this column"), not an omission. Without it a client
      // could never remove a stored image URL or similar optional value.
      if (rule.nullable && (value === '' || value === null)) {
        out[key] = null;
        continue;
      }
      if (rule.default !== undefined) out[key] = rule.default;
      continue;
    }

    if (rule.type === 'string') {
      value = String(value).trim();
      if (rule.maxLength && value.length > rule.maxLength) {
        errors[key] = `Must be at most ${rule.maxLength} characters.`;
        continue;
      }
      if (rule.minLength && value.length < rule.minLength) {
        errors[key] = `Must be at least ${rule.minLength} characters.`;
        continue;
      }
      out[key] = value;
    } else if (rule.type === 'email') {
      value = String(value).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        errors[key] = 'Enter a valid email address.';
        continue;
      }
      out[key] = value;
    } else if (rule.type === 'int') {
      const n = Number(value);
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        errors[key] = 'Must be a whole number.';
        continue;
      }
      if (rule.min !== undefined && n < rule.min) {
        errors[key] = `Must be at least ${rule.min}.`;
        continue;
      }
      if (rule.max !== undefined && n > rule.max) {
        errors[key] = `Must be at most ${rule.max}.`;
        continue;
      }
      out[key] = n;
    } else if (rule.type === 'money') {
      // Accepts pesos ("350", "350.50") and stores centavos.
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) {
        errors[key] = 'Enter a valid amount.';
        continue;
      }
      out[key] = Math.round(n * 100);
    } else if (rule.type === 'enum') {
      if (!rule.values.includes(value)) {
        errors[key] = `Must be one of: ${rule.values.join(', ')}.`;
        continue;
      }
      out[key] = value;
    } else if (rule.type === 'array') {
      if (!Array.isArray(value) || value.length === 0) {
        errors[key] = 'Must contain at least one item.';
        continue;
      }
      out[key] = value;
    }
  }

  if (Object.keys(errors).length > 0) {
    throw ApiError.unprocessable('Please correct the highlighted fields.', errors);
  }
  return out;
}

/** Parses ?page=&limit= into safe integers with sane bounds. */
export function pagination(query = {}, defaultLimit = 20) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

/** Escapes LIKE wildcards so a user searching "%" cannot match everything. */
export function likeTerm(value) {
  return `%${String(value).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
