const express = require('express');
const { pool } = require('../db');
const { verifyPassword, hashPassword } = require('../password');
const { HttpError, asyncHandler } = require('../errors');
const { signToken, requireAuth, publicUser } = require('../auth');

const router = express.Router();

// Simple protection against password guessing: 5 wrong tries = locked for 15 minutes.
const attempts = new Map();
const MAX_TRIES = 5, LOCK_MS = 15 * 60 * 1000;

router.post('/login', asyncHandler(async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!username || !password) throw new HttpError(400, 'Enter your ID/username and password.');

  const key = username.toLowerCase();
  const entry = attempts.get(key);
  if (entry && entry.until > Date.now()) throw new HttpError(429, 'Too many wrong attempts. Try again after 15 minutes.');

  const [rows] = await pool.query('SELECT id, password_hash, is_active FROM users WHERE username = ?', [username]);
  const ok = rows.length > 0 && rows[0].is_active && (await verifyPassword(password, rows[0].password_hash));

  if (!ok) {
    const next = (entry ? entry.count : 0) + 1;
    if (attempts.size > 20000) attempts.clear();
    attempts.set(key, next >= MAX_TRIES ? { count: 0, until: Date.now() + LOCK_MS } : { count: next, until: 0 });
    throw new HttpError(401, 'Wrong ID/username or password.');
  }
  attempts.delete(key);

  const [full] = await pool.query(
    `SELECT u.id, u.username, u.full_name, u.role, u.office_id, u.must_change_password,
            o.code AS office_code, o.name AS office_name
       FROM users u LEFT JOIN offices o ON o.id = u.office_id WHERE u.id = ?`, [rows[0].id]);
  await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [rows[0].id]);

  res.cookie('token', signToken(full[0]), {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.COOKIE_SECURE === 'true',
    maxAge: 8 * 60 * 60 * 1000
  });
  res.json({ user: publicUser(full[0]) });
}));

router.post('/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

router.post('/change-password', requireAuth, asyncHandler(async (req, res) => {
  const oldPassword = String(req.body.old_password || '');
  const newPassword = String(req.body.new_password || '');
  if (newPassword.length < 8) throw new HttpError(400, 'The new password must be at least 8 characters.');
  if (newPassword === oldPassword) throw new HttpError(400, 'The new password must be different from the old one.');

  const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!(await verifyPassword(oldPassword, rows[0].password_hash))) throw new HttpError(400, 'The old password is wrong.');

  await pool.query('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?',
    [await hashPassword(newPassword), req.user.id]);
  res.json({ ok: true });
}));

module.exports = router;
