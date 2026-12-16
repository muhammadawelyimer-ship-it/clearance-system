const { pool } = require('./db');

// Everything needed to show or print the final approved clearance paper.
async function getClearance(requestId) {
  const [rows] = await pool.query(
    `SELECT r.id, r.status, r.certificate_no, r.submitted_at, r.completed_at,
            sd.id_number, sd.full_name, d.name AS department,
            p.name AS purpose, l.name AS level
       FROM clearance_requests r
       JOIN students sd ON sd.id = r.student_id
       JOIN departments d ON d.id = sd.department_id
       JOIN clearance_purposes p ON p.id = r.purpose_id
       JOIN program_levels l ON l.id = r.level_id
      WHERE r.id = ?`, [requestId]);
  if (!rows.length) return null;
  const [steps] = await pool.query(
    `SELECT o.name AS office_name, s.stage_no, s.status, s.decided_at, u.full_name AS decided_by
       FROM request_steps s
       JOIN offices o ON o.id = s.office_id
       LEFT JOIN users u ON u.id = s.decided_by
      WHERE s.request_id = ? ORDER BY s.stage_no, o.id`, [requestId]);
  return { ...rows[0], steps };
}

module.exports = { getClearance };
