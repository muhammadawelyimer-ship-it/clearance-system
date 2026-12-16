const express = require('express');
const { parse } = require('csv-parse/sync');
const { pool, withTx } = require('../db');
const { hashPassword } = require('../password');
const { HttpError, asyncHandler } = require('../errors');
const { requireRole } = require('../auth');

const router = express.Router();
router.use(requireRole('registrar', 'admin'));

// Upload the list of regular students as a CSV file.
// Columns: id_number, full_name, department   (optional: password)
// The first password of each student is the ID number, unless a password column is given.
router.post('/students/upload', asyncHandler(async (req, res) => {
  const text = typeof req.body === 'string' ? req.body : '';
  if (!text.trim()) throw new HttpError(400, 'No file received. Upload a CSV file.');

  let records;
  try {
    records = parse(text, {
      columns: (header) => header.map((h) => String(h).trim().toLowerCase().replace(/\s+/g, '_')),
      skip_empty_lines: true, bom: true, trim: true, relax_column_count: true
    });
  } catch (e) {
    throw new HttpError(400, 'Cannot read the CSV file: ' + e.message);
  }
  if (!records.length) throw new HttpError(400, 'The file has no student rows.');
  if (records.length > 10000) throw new HttpError(400, 'Too many rows. Upload at most 10,000 students at a time.');

  const errors = [];
  const valid = [];
  const seen = new Set();
  records.forEach((rec, i) => {
    const row = i + 2; // row 1 is the header
    const id = String(rec.id_number || '').trim();
    const name = String(rec.full_name || rec.name || '').trim();
    const dept = String(rec.department || '').trim();
    if (!id || !name || !dept) return errors.push({ row, message: 'id_number, full_name and department are all required.' });
    if (id.length > 50 || /\s/.test(id)) return errors.push({ row, message: 'The ID number must have no spaces and at most 50 characters.' });
    if (seen.has(id.toLowerCase())) return errors.push({ row, message: 'This ID number appears twice in the file.' });
    seen.add(id.toLowerCase());
    valid.push({ id, name, dept, password: String(rec.password || '').trim() || id });
  });

  let existingSet = new Set();
  if (valid.length) {
    const [existing] = await pool.query('SELECT username FROM users WHERE username IN (?)', [valid.map((v) => v.id)]);
    existingSet = new Set(existing.map((e) => e.username.toLowerCase()));
  }
  const toAdd = valid.filter((v) => !existingSet.has(v.id.toLowerCase()));
  const skipped = valid.length - toAdd.length;

  // Hash passwords a few at a time (keeps the server responsive)
  for (let i = 0; i < toAdd.length; i += 8) {
    await Promise.all(toAdd.slice(i, i + 8).map(async (v) => { v.hash = await hashPassword(v.password); }));
  }

  await withTx(async (conn) => {
    const [depts] = await conn.query('SELECT id, name FROM departments');
    const deptMap = new Map(depts.map((d) => [d.name.toLowerCase(), d.id]));
    for (const v of toAdd) {
      let deptId = deptMap.get(v.dept.toLowerCase());
      if (!deptId) {
        const [d] = await conn.query('INSERT INTO departments (name) VALUES (?)', [v.dept]);
        deptId = d.insertId;
        deptMap.set(v.dept.toLowerCase(), deptId);
      }
      const [u] = await conn.query(
        'INSERT INTO users (username, password_hash, full_name, role, must_change_password) VALUES (?,?,?,"student",1)',
        [v.id, v.hash, v.name]);
      await conn.query(
        'INSERT INTO students (user_id, id_number, full_name, department_id) VALUES (?,?,?,?)',
        [u.insertId, v.id, v.name, deptId]);
    }
    await conn.query(
      'INSERT INTO import_batches (uploaded_by, file_name, rows_total, rows_added, rows_skipped) VALUES (?,?,?,?,?)',
      [req.user.id, String(req.query.file_name || '').slice(0, 255), records.length, toAdd.length, skipped + errors.length]);
  });

  res.json({ total: records.length, added: toAdd.length, already_exist: skipped, errors });
}));

router.get('/students', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const params = [];
  let where = '';
  if (q) { where = 'WHERE s.id_number LIKE ? OR s.full_name LIKE ?'; params.push(`%${q}%`, `%${q}%`); }
  const [rows] = await pool.query(
    `SELECT s.id, s.id_number, s.full_name, d.name AS department, u.is_active
       FROM students s JOIN departments d ON d.id = s.department_id JOIN users u ON u.id = s.user_id
       ${where} ORDER BY s.id DESC LIMIT 200`, params);
  res.json({ students: rows });
}));

// Forgot password: set it back to the student's ID number; the student must change it at next login.
router.post('/students/:id/reset-password', asyncHandler(async (req, res) => {
  const [rows] = await pool.query('SELECT user_id, id_number FROM students WHERE id = ?', [req.params.id]);
  if (!rows.length) throw new HttpError(404, 'Student not found.');
  await pool.query('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?',
    [await hashPassword(rows[0].id_number), rows[0].user_id]);
  res.json({ ok: true, message: 'Password reset to the ID number. The student must change it at the next login.' });
}));

module.exports = router;
