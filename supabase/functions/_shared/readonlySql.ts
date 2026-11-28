// Shared read-only SQL gate used by the data edge function and the local journey.
const BLOCKED_KEYWORDS = new Set([
  "insert", "update", "delete", "merge", "into", "drop", "alter", "create", "grant", "revoke", "truncate",
  "copy", "vacuum", "analyze", "call", "do", "set", "reset", "listen", "notify", "comment", "lock",
  "reindex", "refresh", "import", "export",
]);

// Functions/relations that read server settings (request.headers carries the
// caller's API key), execute SQL text, touch large objects or catalogs.
const BLOCKED_NAMES =
  /^(pg_.*|current_setting|set_config|information_schema|query_to_.*|table_to_.*|cursor_to_.*|schema_to_.*|database_to_.*|dblink.*|lo_.*|txid_.*|nextval|setval|currval|lastval|inet_server_.*|inet_client_.*)$/;

// Queries may only read demo.* and uploads.*.
const BLOCKED_SCHEMAS = new Set([
  "public", "auth", "storage", "extensions", "vault", "pgsodium", "pgsodium_masks", "graphql",
  "graphql_public", "realtime", "_realtime", "_analytics", "net", "cron", "pgmq", "supabase_functions",
  "supabase_migrations", "pgbouncer", "information_schema",
]);


export interface Token {
  kind: "word" | "ident" | "string" | "number" | "punct";
  value: string;
}

const IDENT_START = /[A-Za-z_\u0080-￿]/;
const IDENT_CONT = /[A-Za-z0-9_\u0080-￿]/;

// Minimal Postgres lexer: enough to see keywords, identifiers and qualified
// names outside string literals. Constructs whose quoting rules differ from
// plain '...' (dollar quotes, E'' / U&'' escapes, block comments) are
// rejected rather than interpreted. Returns an error message or tokens.
export function tokenize(sql: string): Token[] | string {
  const tokens: Token[] = [];
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const ch = sql[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") return "Block comments are not allowed";
    if (ch === "$") return "Dollar quoting and parameters are not allowed";
    if (ch === "\\") return "Backslashes are not allowed";
    if (ch === "&" && (sql[i + 1] === "'" || sql[i + 1] === '"')) {
      return "Unicode escape strings are not allowed";
    }
    if (ch === "'") {
      if (i > 0 && /[eE]/.test(sql[i - 1]) && (i < 2 || !/[A-Za-z_\u0080-￿]/.test(sql[i - 2]))) {
        return "Escape string literals are not allowed";
      }
      let j = i + 1;
      let value = "";
      for (;;) {
        if (j >= n) return "Unterminated string literal";
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            value += "'";
            j += 2;
            continue;
          }
          break;
        }
        if (sql[j] === "\\") return "Backslashes are not allowed";
        value += sql[j++];
      }
      tokens.push({ kind: "string", value });
      i = j + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let value = "";
      for (;;) {
        if (j >= n) return "Unterminated quoted identifier";
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') {
            value += '"';
            j += 2;
            continue;
          }
          break;
        }
        value += sql[j++];
      }
      tokens.push({ kind: "ident", value });
      i = j + 1;
      continue;
    }
    if (IDENT_START.test(ch)) {
      let j = i + 1;
      while (j < n && IDENT_CONT.test(sql[j])) j++;
      tokens.push({ kind: "word", value: sql.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(sql[i + 1] ?? ""))) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(sql[j])) j++;
      tokens.push({ kind: "number", value: sql.slice(i, j) });
      i = j;
      continue;
    }
    tokens.push({ kind: "punct", value: ch });
    i++;
  }
  return tokens;
}

// Returns an error message, or null when the SQL is a single read-only
// SELECT over demo/uploads. The database enforces the same independently:
// the runner executes as sql_runner in a read-only transaction.
export function checkReadOnlySql(sql: string): string | null {
  const tokens = tokenize(sql);
  if (typeof tokens === "string") return tokens;
  if (tokens.length === 0) return "Empty SQL";

  if (tokens.some((t) => t.kind === "punct" && t.value === ";")) {
    return "Only a single SQL statement is allowed";
  }

  const first = tokens[0];
  const isSelect = first.kind === "word" && first.value === "select";
  const isWithSelect =
    first.kind === "word" &&
    first.value === "with" &&
    tokens.some((t) => t.kind === "word" && t.value === "select");
  if (!isSelect && !isWithSelect) {
    return "Only SELECT or WITH ... SELECT statements are allowed";
  }

  for (const t of tokens) {
    if (t.kind === "word" && BLOCKED_KEYWORDS.has(t.value)) {
      return "Write and DDL statements are not allowed";
    }
    if ((t.kind === "word" || t.kind === "ident") && BLOCKED_NAMES.test(t.value.toLowerCase())) {
      return `"${t.value}" is not allowed in queries`;
    }
  }

  for (let k = 0; k + 2 < tokens.length; k++) {
    const [a, dot, b] = [tokens[k], tokens[k + 1], tokens[k + 2]];
    if (
      (a.kind === "word" || a.kind === "ident") &&
      dot.kind === "punct" && dot.value === "." &&
      (b.kind === "word" || b.kind === "ident" || (b.kind === "punct" && b.value === "*")) &&
      BLOCKED_SCHEMAS.has(a.value.toLowerCase())
    ) {
      return "Queries may only read the demo and uploads schemas";
    }
  }
  return null;
}

