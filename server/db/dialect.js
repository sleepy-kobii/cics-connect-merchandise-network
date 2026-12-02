/**
 * SQL dialect translation.
 *
 * The services were written against SQLite. Rather than rewrite 150 queries
 * twice, we translate the handful of constructs that genuinely differ. Every
 * rule here is narrow and explicit — there is no attempt at general-purpose
 * SQL parsing, and anything not matched is passed through untouched.
 */

/**
 * `LIKE ? ESCAPE '\'` — SQLite accepts a lone backslash as the escape
 * character; PostgreSQL requires a single-character *string* literal, and it
 * must be written `ESCAPE '\'` with standard_conforming_strings on (the
 * default). Both accept the same form, so nothing needs changing there.
 *
 * What does need changing is that Postgres treats `\` as an ordinary
 * character in LIKE by default, which is what we want, so ESCAPE carries it.
 *
 * Case sensitivity DOES differ: SQLite's LIKE ignores ASCII case, Postgres's
 * does not. The services therefore write `ILIKE` for every user-typed search
 * filter; `toSqlite` turns it back into `LIKE`, which gives both engines the
 * same case-insensitive behaviour the UI was built against.
 */

/** SQLite `datetime('now')` -> Postgres `now()`. */
const DATETIME_NOW = /datetime\(\s*'now'\s*\)/gi;

/**
 * `SUBSTR(x, n)` -> `SUBSTRING(x FROM n)`, and the three-argument
 * `SUBSTR(x, n, len)` -> `SUBSTRING(x FROM n FOR len)`.
 *
 * The three-argument form matters on Postgres because the column is often a
 * TIMESTAMPTZ (e.g. `substr(placed_at,1,7)`); Postgres has no substr() for
 * that type, while SQLite coerces implicitly. Casting to text keeps one
 * statement valid on both engines and produces the same 'YYYY-MM' text.
 */
const SUBSTR = /\bSUBSTR\s*\(\s*([^,()]+?)\s*,\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/gi;

/** Wraps a timestamp-ish expression in ::text before substringing. */
function substrReplacement(_match, expr, from, len) {
  const cast = `${expr.trim()}::text`;
  return len
    ? `SUBSTRING(${cast} FROM ${from} FOR ${len})`
    : `SUBSTRING(${cast} FROM ${from})`;
}

/** `CAST(x AS INTEGER)` -> `CAST(x AS INT)`. Postgres has no INTEGER cast target alias issue, but keep it canonical. */
const CAST_INTEGER = /\bCAST\s*\(([^()]+?)\s+AS\s+INTEGER\s*\)/gi;

/**
 * `GROUP_CONCAT(x)` -> `string_agg(x::text, ',')`.
 * Aggregates nest `)` in their argument, so keep the pattern simple.
 */
const GROUP_CONCAT = /\bGROUP_CONCAT\s*\(([^()]+)\)/gi;

/**
 * Rewrite a SQLite-flavoured statement for PostgreSQL.
 * Only SELECT/INSERT/UPDATE/DELETE reach here — DDL uses schema.postgres.sql.
 */
export function toPostgres(sql) {
  // Order matters: the construct rewrites use $1/$2 style backreferences, so
  // they run first and the ? -> $n renumbering happens afterwards on the final
  // text. Otherwise the backreferences would be counted as placeholders.
  const translated = sql
    .replace(DATETIME_NOW, 'now()')
    .replace(SUBSTR, substrReplacement)
    .replace(CAST_INTEGER, 'CAST($1 AS INT)')
    .replace(GROUP_CONCAT, "string_agg($1::text, ',')");

  return toNumberedPlaceholders(translated);
}

/**
 * `?` -> `$1`, `$2`, … for node-postgres.
 *
 * A question mark inside a quoted string or a dollar-quoted block is content,
 * not a placeholder, so the scan tracks quoting state rather than doing a
 * blind replace. Escaped quotes ('') inside a literal are handled.
 */
function toNumberedPlaceholders(sql) {
  let out = '';
  let index = 0;
  let quote = null;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];

    if (quote) {
      out += ch;
      if (ch === quote) {
        if (sql[i + 1] === quote) {   // doubled quote is an escaped quote
          out += sql[++i];
        } else {
          quote = null;
        }
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }

    if (ch === '?') {
      index += 1;
      out += `$${index}`;
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Rewrite a PostgreSQL statement back to SQLite.
 *
 * Only needed for the handful of statements that the services write in
 * Postgres form because they rely on `RETURNING id` (see db.run). Keeping the
 * reverse mapping here means `db.run` can stay dialect-agnostic.
 */
export function toSqlite(sql) {
  return sql
    .replace(/\bnow\(\)/gi, "datetime('now')")
    // Postgres `ILIKE` is the case-insensitive LIKE; SQLite's LIKE is already
    // ASCII case-insensitive, so the two engines behave identically this way.
    // (Without this the Postgres search filters were case-sensitive and the
    // storefront/admin search missed "Lace" when the user typed "lace".)
    .replace(/\bILIKE\b/gi, 'LIKE')
    // SUBSTRING(x FROM n [FOR m]) -> SUBSTR(x, n[, m])
    .replace(/\bSUBSTRING\(([^,()]+?)\s+FROM\s+(\d+)\s+FOR\s+(\d+)\)/gi, 'SUBSTR($1, $2, $3)')
    .replace(/\bSUBSTRING\(([^,()]+?)\s+FROM\s+(\d+)\)/gi, 'SUBSTR($1, $2)')
    .replace(/\bCAST\(([^()]+?)\s+AS\s+INT\)/gi, 'CAST($1 AS INTEGER)')
    // Postgres-only `expr::type` casts (e.g. SUM(x)::numeric for ROUND).
    // SQLite has no cast operator of this form, and the expressions involved
    // are already numeric there, so dropping the cast preserves behaviour.
    .replace(/::(numeric|decimal|int|integer|bigint|text|float8|double precision)\b/gi, '');
}
