const jwt = require('jsonwebtoken');
const { pool } = require('./db');

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 16) {
  console.error('ERROR: set JWT_SECRET (at least 16 characters) in the .env file.');
  process.exit(1);
}

function signToken(user) {
  return jwt.sign({ uid: user.id }, SECRET, { expiresIn: '8h' });
}

// Reads the login cookie on every request and loads the user from the database.
async function loadUser(req, res, next) {
  try {
    const token = req.cookies && req.cookies.token;
    if (token) {
      const payload = jwt.verify(token, SECRET);
      const [rows] = await pool.query(
        `SELECT u.id, u.username, u.full_name, u.role, u.office_id, u.must_change_password,
                o.code AS office_code, o.name AS office_name
           FROM users u LEFT JOIN offices o ON o.id = u.office_id
          WHERE u.id = ? AND u.is_active = 1`, [payload.uid]);
      if (rows.length) req.user = rows[0];
    }
  } catch (e) { /* bad or expired token = not logged in */ }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in.' });
  next();
}

// Logged in, password already changed, and one of the allowed roles.
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Please log in.' });
    if (req.user.must_change_password) {
      return res.status(403).json({ error: 'You must change your password first.', must_change_password: true });
    }
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'You are not allowed to do this.' });
    next();
  };
}

function publicUser(u) {
  return {
    id: u.id, username: u.username, full_name: u.full_name, role: u.role,
    office_id: u.office_id, office_code: u.office_code || null, office_name: u.office_name || null,
    must_change_password: !!u.must_change_password
  };
}

module.exports = { signToken, loadUser, requireAuth, requireRole, publicUser };
