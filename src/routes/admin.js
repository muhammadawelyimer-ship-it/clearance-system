const express = require('express');
const { pool } = require('../db');
const { hashPassword } = require('../password');
const { HttpError, asyncHandler } = require('../errors');
const { requireRole } = require('../auth');

const router = express.Router();
router.use(requireRole('admin'));

router.get('/offices', asyncHandler(async (req, res) => {
  const [rows] = await pool.query('SELECT id, code, name, stage_no, is_active FROM offices ORDER BY stage_no, id');
  res.json({ offices: rows });
}));

// Change the stage order, rename, or switch an office on/off
router.patch('/offices/:id', asyncHandler(async (req, res) => {
  const fields = [], params = [];
  if (req.body.stage_no !== undefined) {
    const n = Number(req.body.stage_no);
    if (!Number.isInteger(n) || n < 1 || n > 50) throw new HttpError(400, 'Stage number must be a whole number from 1 to 50.');
    fields.push('stage_no = ?'); params.push(n);
  }
  if (req.body.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name) throw new HttpError(400, 'The name cannot be empty.');
    fields.push('name = ?'); params.push(name);
  }
  if (req.body.is_active !== undefined) { fields.push('is_active = ?'); params.push(req.body.is_active ? 1 : 0); }
  if (!fields.length) throw new HttpError(400, 'Nothing to change.');
  params.push(req.params.id);
  const [r] = await pool.query(`UPDATE offices SET ${fields.join(', ')} WHERE id = ?`, params);
  if (!r.affectedRows) throw new HttpError(404, 'Office not found.');
  res.json({ ok: true, note: 'Changes apply to new requests only. Requests already in progress keep their steps.' });
}));

router.get('/users', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT u.id, u.username, u.full_name, u.role, u.is_active, o.name AS office_name, u.last_login_at
       FROM users u LEFT JOIN offices o ON o.id = u.office_id
      WHERE u.role <> 'student' ORDER BY u.id`);
  res.json({ users: rows });
}));

// Create an office staff / registrar / admin account
router.post('/users', asyncHandler(async (req, res) => {
  const username = String(req.body.username || '').trim();
  const fullName = String(req.body.full_name || '').trim();
  const password = String(req.body.password || '');
  const role = String(req.body.role || '');
  const officeId = req.body.office_id ? Number(req.body.office_id) : null;

  if (!username || !fullName) throw new HttpError(400, 'Username and full name are required.');
  if (!['office', 'registrar', 'admin'].includes(role)) throw new HttpError(400, 'Role must be office, registrar or admin.');
  if (password.length < 8) throw new HttpError(400, 'The first password must be at least 8 characters.');
  if (role !== 'admin') {
    const [o] = await pool.query('SELECT id FROM offices WHERE id = ?', [officeId]);
    if (!o.length) throw new HttpError(400, 'Choose the office for this account.');
  }
  const [dup] = await pool.query('SELECT id FROM users WHERE username = ?', [username]);
  if (dup.length) throw new HttpError(409, 'This username is already used.');

  const [r] = await pool.query(
    'INSERT INTO users (username, password_hash, full_name, role, office_id, must_change_password) VALUES (?,?,?,?,?,1)',
    [username, await hashPassword(password), fullName, role, role === 'admin' ? null : officeId]);
  res.status(201).json({ id: r.insertId });
}));

router.post('/users/:id/reset-password', asyncHandler(async (req, res) => {
  const password = String(req.body.password || '');
  if (password.length < 8) throw new HttpError(400, 'The password must be at least 8 characters.');
  const [r] = await pool.query('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?',
    [await hashPassword(password), req.params.id]);
  if (!r.affectedRows) throw new HttpError(404, 'User not found.');
  res.json({ ok: true });
}));

router.patch('/users/:id/active', asyncHandler(async (req, res) => {
  if (Number(req.params.id) === req.user.id) throw new HttpError(400, 'You cannot deactivate your own account.');
  const [r] = await pool.query('UPDATE users SET is_active = ? WHERE id = ?', [req.body.is_active ? 1 : 0, req.params.id]);
  if (!r.affectedRows) throw new HttpError(404, 'User not found.');
  res.json({ ok: true });
}));

module.exports = router;
