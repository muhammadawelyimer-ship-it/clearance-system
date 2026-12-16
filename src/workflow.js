// The clearance rules live here: stages, locking, approving, refusing.
const { HttpError } = require('./errors');

async function addHistory(conn, stepId, from, to, reasonId, note, actedBy) {
  await conn.query(
    'INSERT INTO step_history (step_id, from_status, to_status, reason_id, note, acted_by) VALUES (?,?,?,?,?,?)',
    [stepId, from, to, reasonId || null, note || null, actedBy || null]);
}

// Create one step for every active office. Only the first stage starts as "pending".
async function createRequest(conn, studentId, purposeId, levelId) {
  const [active] = await conn.query(
    'SELECT id FROM clearance_requests WHERE student_id = ? AND status = "in_progress" FOR UPDATE', [studentId]);
  if (active.length) throw new HttpError(409, 'You already have a clearance request in progress.');

  const [[purpose]] = await conn.query('SELECT id FROM clearance_purposes WHERE id = ? AND is_active = 1', [purposeId]);
  const [[level]] = await conn.query('SELECT id FROM program_levels WHERE id = ? AND is_active = 1', [levelId]);
  if (!purpose) throw new HttpError(400, 'Choose a valid reason for clearance.');
  if (!level) throw new HttpError(400, 'Choose a valid program level.');

  const [offices] = await conn.query('SELECT id, stage_no FROM offices WHERE is_active = 1 ORDER BY stage_no, id');
  if (!offices.length) throw new HttpError(500, 'No offices are set up.');

  const [ins] = await conn.query(
    'INSERT INTO clearance_requests (student_id, purpose_id, level_id) VALUES (?,?,?)', [studentId, purposeId, levelId]);
  const requestId = ins.insertId;
  const firstStage = offices[0].stage_no;

  for (const o of offices) {
    const status = o.stage_no === firstStage ? 'pending' : 'locked';
    const [s] = await conn.query(
      'INSERT INTO request_steps (request_id, office_id, stage_no, status) VALUES (?,?,?,?)',
      [requestId, o.id, o.stage_no, status]);
    if (status === 'pending') await addHistory(conn, s.insertId, 'locked', 'pending', null, 'Request submitted', null);
  }
  return requestId;
}

// After an approval: if the whole stage is approved, open the next stage or finish the request.
async function advance(conn, requestId, stageNo) {
  const [[left]] = await conn.query(
    'SELECT COUNT(*) AS n FROM request_steps WHERE request_id = ? AND stage_no = ? AND status <> "approved"',
    [requestId, stageNo]);
  if (left.n > 0) return 'stage_in_progress';

  const [[next]] = await conn.query(
    'SELECT MIN(stage_no) AS stage_no FROM request_steps WHERE request_id = ? AND stage_no > ?', [requestId, stageNo]);

  if (next.stage_no === null) {
    const certificate = `CLR-${new Date().getFullYear()}-${String(requestId).padStart(6, '0')}`;
    await conn.query(
      'UPDATE clearance_requests SET status = "completed", completed_at = NOW(), certificate_no = ? WHERE id = ?',
      [certificate, requestId]);
    return 'completed';
  }

  const [locked] = await conn.query(
    'SELECT id FROM request_steps WHERE request_id = ? AND stage_no = ? AND status = "locked"', [requestId, next.stage_no]);
  for (const s of locked) {
    await conn.query('UPDATE request_steps SET status = "pending" WHERE id = ?', [s.id]);
    await addHistory(conn, s.id, 'locked', 'pending', null, 'Previous stage approved', null);
  }
  return 'next_stage_opened';
}

// An office approves or refuses its own step.
async function decide(conn, stepId, user, action, reasonId, note) {
  if (!Number.isInteger(stepId) || stepId < 1) throw new HttpError(404, 'Step not found.');
  const [[probe]] = await conn.query('SELECT request_id FROM request_steps WHERE id = ?', [stepId]);
  if (!probe) throw new HttpError(404, 'Step not found.');

  // Lock the request first, so two offices finishing a stage at the same moment cannot confuse each other.
  const [[req]] = await conn.query('SELECT status FROM clearance_requests WHERE id = ? FOR UPDATE', [probe.request_id]);
  const [[step]] = await conn.query('SELECT * FROM request_steps WHERE id = ? FOR UPDATE', [stepId]);

  if (step.office_id !== user.office_id) throw new HttpError(403, 'This step belongs to another office.');
  if (req.status !== 'in_progress') throw new HttpError(409, 'This clearance request is not active.');
  if (step.status === 'locked') throw new HttpError(409, 'An earlier stage is not finished yet.');
  if (step.status === 'approved') throw new HttpError(409, 'This step is already approved.');

  if (action === 'refuse') {
    if (!Number.isInteger(reasonId) || reasonId < 1) throw new HttpError(400, 'Choose a reason for refusing.');
    const [[reason]] = await conn.query('SELECT id, name FROM refusal_reasons WHERE id = ? AND is_active = 1', [reasonId]);
    if (!reason) throw new HttpError(400, 'Choose a reason for refusing.');
    const cleanNote = (note || '').trim();
    if (reason.name === 'Others' && !cleanNote) throw new HttpError(400, 'Please explain the reason for "Others".');
    await conn.query(
      'UPDATE request_steps SET status = "refused", refusal_reason_id = ?, note = ?, decided_by = ?, decided_at = NOW() WHERE id = ?',
      [reason.id, cleanNote || null, user.id, stepId]);
    await addHistory(conn, stepId, step.status, 'refused', reason.id, cleanNote, user.id);
    return { result: 'refused' };
  }

  await conn.query(
    'UPDATE request_steps SET status = "approved", refusal_reason_id = NULL, note = NULL, decided_by = ?, decided_at = NOW() WHERE id = ?',
    [user.id, stepId]);
  await addHistory(conn, stepId, step.status, 'approved', null, (note || '').trim(), user.id);
  const outcome = await advance(conn, step.request_id, step.stage_no);
  return { result: 'approved', outcome };
}

module.exports = { createRequest, decide };
