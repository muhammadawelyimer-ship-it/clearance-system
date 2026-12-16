const express = require('express');
const { pool, withTx } = require('../db');
const { HttpError, asyncHandler } = require('../errors');
const { requireRole } = require('../auth');
const { createRequest } = require('../workflow');
const { getClearance } = require('../certificate');

const router = express.Router();
router.use(requireRole('student'));

async function myStudentId(userId) {
  const [rows] = await pool.query('SELECT id FROM students WHERE user_id = ?', [userId]);
  if (!rows.length) throw new HttpError(404, 'Student record not found. Contact the Registrar.');
  return rows[0].id;
}

// Lists for the request form (reason + program level)
router.get('/options', asyncHandler(async (req, res) => {
  const [purposes] = await pool.query('SELECT id, name FROM clearance_purposes WHERE is_active = 1 ORDER BY id');
  const [levels] = await pool.query('SELECT id, name FROM program_levels WHERE is_active = 1 ORDER BY id');
  res.json({ purposes, levels });
}));

router.get('/profile', asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT s.id_number, s.full_name, d.name AS department
       FROM students s JOIN departments d ON d.id = s.department_id WHERE s.user_id = ?`, [req.user.id]);
  res.json({ student: rows[0] || null });
}));

router.post('/requests', asyncHandler(async (req, res) => {
  const studentId = await myStudentId(req.user.id);
  const purposeId = Number(req.body.purpose_id);
  const levelId = Number(req.body.level_id);
  if (!purposeId || !levelId) throw new HttpError(400, 'Choose the reason and the program level.');
  const requestId = await withTx((conn) => createRequest(conn, studentId, purposeId, levelId));
  res.status(201).json({ request_id: requestId });
}));

// My requests with the progress of every office
router.get('/requests', asyncHandler(async (req, res) => {
  const studentId = await myStudentId(req.user.id);
  const [requests] = await pool.query(
    `SELECT r.id, r.status, r.certificate_no, r.submitted_at, r.completed_at,
            p.name AS purpose, l.name AS level
       FROM clearance_requests r
       JOIN clearance_purposes p ON p.id = r.purpose_id
       JOIN program_levels l ON l.id = r.level_id
      WHERE r.student_id = ? ORDER BY r.id DESC`, [studentId]);
  if (requests.length) {
    const [steps] = await pool.query(
      `SELECT s.request_id, s.stage_no, s.status, s.note, s.decided_at,
              o.name AS office_name, rr.name AS refusal_reason
         FROM request_steps s
         JOIN offices o ON o.id = s.office_id
         LEFT JOIN refusal_reasons rr ON rr.id = s.refusal_reason_id
        WHERE s.request_id IN (?) ORDER BY s.stage_no, o.id`, [requests.map((r) => r.id)]);
    for (const r of requests) r.steps = steps.filter((s) => s.request_id === r.id);
  }
  res.json({ requests });
}));

// The final approved paper (only after every office has approved)
router.get('/requests/:id/certificate', asyncHandler(async (req, res) => {
  const studentId = await myStudentId(req.user.id);
  if (!/^\d+$/.test(req.params.id)) throw new HttpError(404, 'Request not found.');
  const [own] = await pool.query('SELECT id FROM clearance_requests WHERE id = ? AND student_id = ?', [req.params.id, studentId]);
  if (!own.length) throw new HttpError(404, 'Request not found.');
  const clearance = await getClearance(req.params.id);
  if (clearance.status !== 'completed') throw new HttpError(409, 'The final paper is available only after every office approves.');
  res.json({ clearance });
}));

module.exports = router;
