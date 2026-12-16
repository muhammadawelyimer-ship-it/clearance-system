// End-to-end test of the whole workflow.
// WARNING: it adds test accounts. Run it ONLY on a separate test database:
//   1) load database/schema.sql after changing "clearance_db" to "clearance_test"
//   2) set DB_NAME=clearance_test in .env, then run:  npm test
require('dotenv').config();
const { spawn } = require('child_process');
const path = require('path');
const { pool } = require('../src/db');
const { hashPassword } = require('../src/password');

if (!/test/i.test(process.env.DB_NAME || '')) {
  console.error('Refusing to run: DB_NAME must contain "test" so your real data is not touched.');
  process.exit(1);
}

const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
let passed = 0, failed = 0;

function check(name, condition, extra) {
  if (condition) { passed++; console.log('  PASS ', name); }
  else { failed++; console.log('  FAIL ', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}

// A tiny browser: keeps the login cookie between calls
function client() {
  let cookie = '';
  return async function call(method, url, body, isText) {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = isText ? 'text/csv' : 'application/json';
    const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : (isText ? body : JSON.stringify(body)) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    let data = null;
    try { data = await res.json(); } catch (e) { /* no body */ }
    return { status: res.status, data };
  };
}

async function main() {
  const server = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore'
  });
  await new Promise((r) => setTimeout(r, 1500));

  try {
    // staff accounts, one per office, plus admin
    const [offices] = await pool.query('SELECT id, code FROM offices ORDER BY stage_no, id');
    const pw = await hashPassword('Staff-pass-1');
    await pool.query('INSERT INTO users (username, password_hash, full_name, role, must_change_password) VALUES (?,?,?,"admin",0)',
      ['t_admin', pw, 'Test Admin']);
    for (const o of offices) {
      const role = o.code === 'registrar' ? 'registrar' : 'office';
      await pool.query(
        'INSERT INTO users (username, password_hash, full_name, role, office_id, must_change_password) VALUES (?,?,?,?,?,0)',
        ['t_' + o.code, pw, 'Staff ' + o.code, role, o.id]);
    }
    const staff = {};
    for (const o of offices) {
      staff[o.code] = client();
      const r = await staff[o.code]('POST', '/api/auth/login', { username: 't_' + o.code, password: 'Staff-pass-1' });
      if (r.status !== 200) throw new Error('staff login failed for ' + o.code);
    }

    console.log('\n1. Registrar uploads the student list');
    const csv = 'id_number,full_name,department\nT001,Abebe Kebede,Computer Science\nT002,Almaz Tesfaye,Civil Engineering\nT001,Duplicate Row,Computer Science\n,No Id,Computer Science\n';
    const up = await staff.registrar('POST', '/api/registrar/students/upload?file_name=test.csv', csv, true);
    check('upload accepted', up.status === 200, up);
    check('2 students added', up.data && up.data.added === 2, up.data);
    check('2 bad rows reported', up.data && up.data.errors.length === 2, up.data);
    const up2 = await staff.registrar('POST', '/api/registrar/students/upload', csv, true);
    check('uploading again adds nobody', up2.data && up2.data.added === 0 && up2.data.already_exist === 2, up2.data);
    const noAccess = await staff.library('POST', '/api/registrar/students/upload', csv, true);
    check('library staff cannot upload', noAccess.status === 403, noAccess);

    console.log('\n2. Student login and password');
    const s1 = client();
    const bad = await s1('POST', '/api/auth/login', { username: 'T001', password: 'wrong' });
    check('wrong password refused', bad.status === 401, bad);
    const login = await s1('POST', '/api/auth/login', { username: 'T001', password: 'T001' });
    check('first login with ID number works', login.status === 200 && login.data.user.must_change_password === true, login);
    const blocked = await s1('GET', '/api/student/options');
    check('must change password before anything else', blocked.status === 403, blocked);
    const weak = await s1('POST', '/api/auth/change-password', { old_password: 'T001', new_password: 'short' });
    check('short new password refused', weak.status === 400, weak);
    const chg = await s1('POST', '/api/auth/change-password', { old_password: 'T001', new_password: 'MyNewPass#1' });
    check('password changed', chg.status === 200, chg);
    const opts = await s1('GET', '/api/student/options');
    check('student sees reasons and levels', opts.status === 200 && opts.data.purposes.length === 4 && opts.data.levels.length === 3, opts);

    console.log('\n3. Student submits the request');
    const noAuth = await client()('GET', '/api/student/requests');
    check('not logged in = refused', noAuth.status === 401, noAuth);
    const badReq = await s1('POST', '/api/student/requests', { purpose_id: 999, level_id: 1 });
    check('invalid reason refused', badReq.status === 400, badReq);
    const sub = await s1('POST', '/api/student/requests', { purpose_id: 2, level_id: 1 });
    check('request created', sub.status === 201, sub);
    const dup = await s1('POST', '/api/student/requests', { purpose_id: 2, level_id: 1 });
    check('second active request refused', dup.status === 409, dup);
    const mine = await s1('GET', '/api/student/requests');
    const steps = mine.data.requests[0].steps;
    check('10 steps created', steps.length === 10, steps.length);
    check('only stage 1 is pending', steps.filter((x) => x.status === 'pending').map((x) => x.office_name).sort().join() === 'Bookstore,Cafeteria,Library', steps.map((x) => x.office_name + ':' + x.status));
    const early = await s1('GET', `/api/student/requests/${sub.data.request_id}/certificate`);
    check('no final paper before approval', early.status === 409, early);

    console.log('\n4. Order of offices');
    const tasks = async (code, status = 'pending') => (await staff[code]('GET', '/api/office/tasks?status=' + status)).data.tasks;
    const stepOf = async (code, status = 'pending') => (await tasks(code, status)).find((t) => t.id_number === 'T001');
    check('Security cannot see the task yet', !(await stepOf('security')));
    const lockedTry = await staff.security('POST', `/api/office/steps/${steps.find((x) => x.office_name === 'Security') ? 0 : 0}/approve`, {});
    check('approving a nonexistent/locked step fails', lockedTry.status >= 400, lockedTry);

    const approve = async (code) => {
      const t = await stepOf(code);
      if (!t) return { status: 404, data: { error: 'no pending task' } };
      return staff[code]('POST', `/api/office/steps/${t.step_id}/approve`, {});
    };

    // Library refuses, others approve
    const libTask = await stepOf('library');
    const reasons = (await staff.library('GET', '/api/office/reasons')).data.reasons;
    const fin = reasons.find((r) => r.name === 'Financial hold');
    const others = reasons.find((r) => r.name === 'Others');
    const noReason = await staff.library('POST', `/api/office/steps/${libTask.step_id}/refuse`, {});
    check('refusing without a reason fails', noReason.status === 400, noReason);
    const noNote = await staff.library('POST', `/api/office/steps/${libTask.step_id}/refuse`, { reason_id: others.id });
    check('"Others" needs an explanation', noNote.status === 400, noNote);
    const wrongOffice = await staff.bookstore('POST', `/api/office/steps/${libTask.step_id}/approve`, {});
    check('another office cannot decide the Library step', wrongOffice.status === 403, wrongOffice);
    const ref = await staff.library('POST', `/api/office/steps/${libTask.step_id}/refuse`, { reason_id: fin.id, note: 'Unpaid library fine' });
    check('library refuses with reason', ref.status === 200, ref);

    check('bookstore approves', (await approve('bookstore')).status === 200);
    check('cafeteria approves', (await approve('cafeteria')).status === 200);
    check('stage 2 stays locked while Library refuses', !(await stepOf('department')) && !(await stepOf('security')));

    const seeRef = (await s1('GET', '/api/student/requests')).data.requests[0].steps.find((x) => x.office_name === 'Library');
    check('student sees refusal + reason + note', seeRef.status === 'refused' && seeRef.refusal_reason === 'Financial hold' && seeRef.note === 'Unpaid library fine', seeRef);
    check('Library lists it under refused', !!(await stepOf('library', 'refused')));

    // student solved it in person -> library approves
    const libFix = await stepOf('library', 'refused');
    const fixed = await staff.library('POST', `/api/office/steps/${libFix.step_id}/approve`, {});
    check('library approves after the problem is solved', fixed.status === 200 && fixed.data.outcome === 'next_stage_opened', fixed);
    check('stage 2 opened (Department + Security)', !!(await stepOf('department')) && !!(await stepOf('security')));
    check('stage 3 still locked', !(await stepOf('student_union')) && !(await stepOf('cost_sharing')));

    check('security approves', (await approve('security')).status === 200);
    check('stage 3 still locked until Department approves', !(await stepOf('student_union')));
    check('department approves', (await approve('department')).status === 200);
    check('stage 3 opened', !!(await stepOf('student_union')) && !!(await stepOf('cost_sharing')));
    check('student union approves', (await approve('student_union')).status === 200);
    check('dormitory still locked', !(await stepOf('dormitory')));
    check('cost sharing approves', (await approve('cost_sharing')).status === 200);
    check('dormitory approves', (await approve('dormitory')).status === 200);
    check('student dean still locked before registrar', !(await stepOf('student_dean')));
    check('registrar approves', (await approve('registrar')).status === 200);
    const last = await approve('student_dean');
    check('student dean approves last -> completed', last.status === 200 && last.data.outcome === 'completed', last);
    const again = await staff.student_dean('POST', `/api/office/steps/${(await stepOf('student_dean', 'approved')).step_id}/approve`, {});
    check('cannot approve twice', again.status === 409, again);

    console.log('\n5. Final paper and online copies');
    const cert = await s1('GET', `/api/student/requests/${sub.data.request_id}/certificate`);
    check('student gets the final paper', cert.status === 200 && /^CLR-\d{4}-\d{6}$/.test(cert.data.clearance.certificate_no), cert);
    check('paper lists 10 approved offices', cert.data.clearance.steps.length === 10 && cert.data.clearance.steps.every((x) => x.status === 'approved'));
    const s2 = client();
    await s2('POST', '/api/auth/login', { username: 'T002', password: 'T002' });
    await s2('POST', '/api/auth/change-password', { old_password: 'T002', new_password: 'AnotherPass#2' });
    const other = await s2('GET', `/api/student/requests/${sub.data.request_id}/certificate`);
    check('another student cannot open it', other.status === 404, other);
    const secCopy = await staff.security('GET', '/api/office/completed');
    check('Security has the online copy', secCopy.status === 200 && secCopy.data.completed.length === 1, secCopy);
    const deanCopy = await staff.student_dean('GET', `/api/office/completed/${sub.data.request_id}`);
    check('Student Dean has the online copy', deanCopy.status === 200, deanCopy);
    const libCopy = await staff.library('GET', '/api/office/completed');
    check('Library does not get the copy', libCopy.status === 403, libCopy);

    console.log('\n6. Admin');
    const adm = client();
    await adm('POST', '/api/auth/login', { username: 't_admin', password: 'Staff-pass-1' });
    const mk = await adm('POST', '/api/admin/users', { username: 't_new', full_name: 'New Staff', role: 'office', office_id: offices[0].id, password: 'FirstPass#1' });
    check('admin creates staff account', mk.status === 201, mk);
    const stu = await s2('GET', '/api/admin/users');
    check('students cannot use admin screens', stu.status === 403, stu);

    console.log('\n7. Student can apply again after completion');
    const again2 = await s1('POST', '/api/student/requests', { purpose_id: 1, level_id: 1 });
    check('new request allowed after the old one completed', again2.status === 201, again2);
  } catch (err) {
    failed++;
    console.log('  ERROR', err);
  } finally {
    server.kill();
    await pool.end();
  }
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main();
