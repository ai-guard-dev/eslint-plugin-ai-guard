// Parity cases for the false-positive fixes found by the 1.4.11 benchmark.
// Each pair has one line that must be reported and one that must not, in both
// ESLint and Oxlint. The scope lookups used here must behave the same in both.
import express from 'express';

const router = express.Router();

// require-auth-middleware: a const middleware array, route chains, req.user
const view = [isVerifiedUser, requirePermission('orders.view')];
router.route('/orders/:id').get(view, getOrder);
router.route('/orders').get(listOrders); // reported: no middleware
let loose = [isVerifiedUser];
router.get('/loose', loose, getLoose); // reported: let can be reassigned
router.get('/inventory', async (req, res) => {
  res.json(await findInventory(req.user.id));
});

// no-sql-string-concat: constant fragments vs input
const columns = ['allocationPolicy', 'riskPolicy'];
export async function migrateColumns(db) {
  for (const col of columns) {
    await db.query(`ALTER TABLE plan ADD COLUMN ${col} TEXT`);
  }
}
export function findByName(db, name) {
  return db.query(`SELECT * FROM users WHERE name = '${name}'`); // reported
}
export function findIn(db, ids) {
  return db.query(`SELECT * FROM t WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
}

// no-empty-catch: best-effort cleanup vs a swallowed load
export async function closeQuietly(client) {
  await client.end().catch(() => {});
}
export function loadQuietly(load, setData) {
  load().then(setData).catch(() => {}); // reported
}

// no-await-in-loop: a transaction client vs an ordinary client
export async function saveAll(tx, rows) {
  for (const row of rows) {
    await tx.item.update({ where: { id: row.id }, data: row });
  }
}
export async function touchAll(db, ids) {
  for (const id of ids) {
    await db.item.update({ where: { id }, data: { seen: true } }); // reported
  }
}
