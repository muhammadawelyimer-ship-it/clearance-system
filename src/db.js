require('dotenv').config();
const mysql = require('mysql2/promise');

const dbHost = process.env.DB_HOST || 'localhost';
const isLocalDatabase = ['localhost', '127.0.0.1', '::1'].includes(dbHost.toLowerCase());

const pool = mysql.createPool({
  host: dbHost,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'clearance_db',
  waitForConnections: true,
  connectionLimit: 10,
  // MySQL 8 uses caching_sha2_password. On a local development database,
  // allow mysql2 to request the server key; never enable this for remote hosts.
  allowPublicKeyRetrieval: isLocalDatabase,
  // TiDB Cloud requires encrypted connections. Set DB_SSL=true only for the
  // hosted database; its certificate is trusted by Node's built-in CA list.
  ssl: process.env.DB_SSL === 'true' ? { minVersion: 'TLSv1.2' } : undefined,
  charset: 'utf8mb4',
  dateStrings: true
});

// Run fn(conn) inside one transaction. Commit if it works, roll back if it throws.
async function withTx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { pool, withTx };
