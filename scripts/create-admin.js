// Creates the first administrator.  Run:  npm run create-admin
require('dotenv').config();
const readline = require('readline');
const { pool } = require('../src/db');
const { hashPassword } = require('../src/password');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((resolve) => rl.question(q, resolve));

(async () => {
  try {
    const username = (await ask('Admin username: ')).trim();
    const fullName = (await ask('Full name: ')).trim();
    const password = await ask('Password (at least 8 characters): ');
    if (!username || !fullName || password.length < 8) {
      console.log('Username and name are required, and the password needs 8+ characters.');
      return;
    }
    const [dup] = await pool.query('SELECT id FROM users WHERE username = ?', [username]);
    if (dup.length) { console.log('That username already exists.'); return; }
    await pool.query(
      'INSERT INTO users (username, password_hash, full_name, role, must_change_password) VALUES (?,?,?,"admin",0)',
      [username, await hashPassword(password), fullName]);
    console.log('Admin created. You can now log in as', username);
  } finally {
    rl.close();
    await pool.end();
  }
})();
