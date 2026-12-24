# no-sql-string-concat

**Category:** Security | **Severity:** `warn` (recommended), `error` (strict, security)

---

## What it does

Flags string concatenation or template literal interpolation when dynamic SQL is passed to SQL execution sinks (for example `query`, `execute`, `raw`, `run`, and related raw-query methods).

The rule stays strict for plain SQL execution outside query builders, and now applies context-aware suppression for known query-builder chains to reduce false positives.

## Why it matters

SQL injection is consistently one of the most critical and most exploited vulnerability types (OWASP Top 10, every year). AI tools generate SQL-by-string-concatenation patterns because this is how SQL has been written in tutorials and examples for decades — the training data is full of it.

A user controlling `req.params.id` can pass `1 OR 1=1 --` and bypass authentication, extract the entire database, or delete records. This is exploitable by a beginner with a browser or `curl`.

## ❌ Bad Example

```typescript
// Template literal — interpolates user input directly into the query
const query = `SELECT * FROM users WHERE id = ${req.params.id}`;
await db.execute(query);

// String concatenation — same vulnerability
const sql = 'SELECT * FROM orders WHERE user_id = ' + userId;
const results = await connection.query(sql);

// Builds conditions with user-controlled data
const whereClause = 'status = ' + req.body.status;
await db.query(`SELECT * FROM products WHERE ${whereClause}`);

// Also flagged: non-builder sink method names used directly
db.$queryRawUnsafe(`SELECT * FROM ${table}`);
```

## ✅ Good Example

```typescript
// Parameterized queries — user input is never interpreted as SQL
const query = 'SELECT * FROM users WHERE id = ?';
const [rows] = await db.execute(query, [req.params.id]);

// Named parameters (varies by driver)
const { rows } = await pool.query(
  'SELECT * FROM orders WHERE user_id = $1',
  [userId]
);

// ORMs handle parameterization automatically
const user = await User.findOne({ where: { id: req.params.id } });
const products = await Product.findAll({ where: { status: req.body.status } });

// Query builder contexts are ignored by this rule to avoid false positives
knex.raw(`SELECT * FROM users WHERE id = ${userId}`);
prisma.$queryRawUnsafe(`SELECT * FROM ${table}`);
```

## Only SQL that is executed is reported

The rule reports the call that runs the query, including when the string was put in a variable of the same file first. SQL that is only built or returned is **not** reported, because the rule cannot see how the caller uses it:

```typescript
// Not reported here
export const byId = (id: string) => 'SELECT * FROM users WHERE id = ' + id;
```

Such a helper is just as unsafe when its result is executed. Return the SQL text and its parameters separately instead: `{ text: 'SELECT * FROM users WHERE id = $1', values: [id] }`.

## Builder-aware behavior

To reduce false positives, the rule suppresses reports when the call is clearly in a known builder context.

Whitelisted builder identities:

- `knex`
- `drizzle`
- `prisma`
- `kysely`
- `sequelize`
- `typeorm`
- `mikro-orm`

Common builder-chain hints include methods like `raw()`, `query()`, `execute()`, `from()`, and `where()`.

If the same dynamic SQL is sent through a non-builder sink, it is still reported.

## Constant fragments are not reported

SQL built only from values the code fixes itself is not injection, so these are not reported:

- named constants, local or imported: `` `SELECT ${TX_MONTH_SQL} AS month FROM t` `` (SCREAMING_CASE names), and `const` bindings whose value is a literal or built from literals;
- loop variables over a `const` array literal, and their constant properties: `` for (const col of COLUMNS) db.query(`ALTER TABLE t ADD COLUMN ${col.def}`) ``;
- placeholder lists: `ids.map(() => '?').join(', ')`, `` ids.map((_, i) => `$${i + 1}`).join() ``, `Array(n).fill('?').join()`;
- a choice between two constants: `` `ORDER BY id ${asc ? 'ASC' : 'DESC'}` ``.

Column names taken from input keys (`` Object.keys(updates).map((k) => `${k} = ?`) ``), `let` bindings and loops over anything other than a `const` literal are still reported.

## How to fix

Always use **parameterized queries** (also called prepared statements). Pass user-controlled values as parameters, never interpolated into the query string. Every major database driver supports this:

- **`mysql2`**: `db.execute(sql, [params])`
- **`pg`**: `pool.query(sql, [params])`
- **`better-sqlite3`**: `stmt.get(params)`
- **ORMs** (Prisma, TypeORM, Sequelize): use their query builders — they parameterize automatically

## Configuration

```js
rules: {
  'ai-guard/no-sql-string-concat': 'warn', // default in recommended
  'ai-guard/no-sql-string-concat': 'error', // strict and security presets
}
```
