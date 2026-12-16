const express = require('express');
const { pool, withTx } = require('../db');
const { HttpError, asyncHandler } = require('../errors');
const { requireRole } = require('../auth');
const { decide } = require('../workflow');
const { getClearance } = require('../certificate');

const router = express.Router();
router.use(requireRole('office', 'registrar'));
router.use((req, res, next) => {
  if (!req.user.office_id) return res.status(403).json({ error: 'Your account is not linked to an office.' });
  next();
});

// Offices that receive an online copy of every completed clearance
const COPY_OFFICES = ['security', 'student_dean', 'registrar'];

router.get('/reasons', asyncHandler(async (req, res) => {
  const [rows] = await pool.query('SELECT id, name FROM refusal_reasons WHERE is_active = 1 ORDER BY id');
  res.json({ reasons: rows });
}));

router.get('/summary', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT status, COUNT(*) AS n FROM request_steps WHERE office_id = ? GROUP BY status', [req.user.office_id]);
  const counts = { locked: 0, pending: 0, approved: 0, refused: 0 };
  rows.forEach((r) => { counts[r.status] = r.n; });
  res.json({ office: req.user.office_name, counts });
}));

// Students waiting for this office (default), or refused / approved ones
router.get('/tasks', asyncHandler(async (req, res) => {
  const status = ['pending', 'refused', 'approved'].includes(req.query.status) ? req.query.status : 'pending';
  const q = String(req.query.q || '').trim();
  const params = [req.user.office_id, status];
  let search = '';
  if (q) { search = 'AND (sd.id_number LIKE ? OR sd.full_name LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
  const [rows] = await pool.query(
    `SELECT st.id AS step_id, st.status, st.note, st.decided_at, rr.name AS refusal_reason,
            r.id AS request_id, r.submitted_at, p.name AS purpose, l.name AS level,
            sd.id_number, sd.full_name, d.name AS department
       FROM request_steps st
       JOIN clearance_requests r ON r.id = st.request_id
       JOIN students sd ON sd.id = r.student_id
       JOIN departments d ON d.id = sd.department_id
       JOIN clearance_purposes p ON p.id = r.purpose_id
       JOIN program_levels l ON l.id = r.level_id
       LEFT JOIN refusal_reasons rr ON rr.id = st.refusal_reason_id
      WHERE st.office_id = ? AND st.status = ? ${search}
      ORDER BY r.submitted_at ASC LIMIT 200`, params);
  res.json({ tasks: rows });
}));

router.post('/steps/:id/approve', asyncHandler(async (req, res) => {
  const out = await withTx((conn) => decide(conn, Number(req.params.id), req.user, 'approve', null, req.body.note));
  res.json(out);
}));

router.post('/steps/:id/refuse', asyncHandler(async (req, res) => {
  const out = await withTx((conn) =>
    decide(conn, Number(req.params.id), req.user, 'refuse', Number(req.body.reason_id), req.body.note));
  res.json(out);
}));

// Online copies of completed clearances (Security, Student Dean, Registrar)
router.use('/completed', (req, res, next) => {
  if (!COPY_OFFICES.includes(req.user.office_code)) {
    return res.status(403).json({ error: 'Your office does not receive the online copy.' });
  }
  next();
});

router.get('/completed', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const params = [];
  let search = '';
  if (q) { search = 'AND (sd.id_number LIKE ? OR sd.full_name LIKE ? OR r.certificate_no LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const [rows] = await pool.query(
    `SELECT r.id, r.certificate_no, r.completed_at, sd.id_number, sd.full_name,
            d.name AS department, p.name AS purpose, l.name AS level
       FROM clearance_requests r
       JOIN students sd ON sd.id = r.student_id
       JOIN departments d ON d.id = sd.department_id
       JOIN clearance_purposes p ON p.id = r.purpose_id
       JOIN program_levels l ON l.id = r.level_id
      WHERE r.status = 'completed' ${search}
      ORDER BY r.completed_at DESC LIMIT 200`, params);
  res.json({ completed: rows });
}));

router.get('/completed/:id', asyncHandler(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) throw new HttpError(404, 'Completed clearance not found.');
  const clearance = await getClearance(req.params.id);
  if (!clearance || clearance.status !== 'completed') throw new HttpError(404, 'Completed clearance not found.');
  res.json({ clearance });
}));

module.exports = router;
