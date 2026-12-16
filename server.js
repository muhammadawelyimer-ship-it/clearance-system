require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { loadUser } = require('./src/auth');

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin'
  });
  next();
});

app.use(express.json({ limit: '100kb' }));
app.use(express.text({ type: 'text/csv', limit: '5mb' }));
app.use(cookieParser());
app.use(loadUser);

app.use('/api/auth', require('./src/routes/auth'));
app.use('/api/student', require('./src/routes/student'));
app.use('/api/office', require('./src/routes/office'));
app.use('/api/registrar', require('./src/routes/registrar'));
app.use('/api/admin', require('./src/routes/admin'));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use(express.static(path.join(__dirname, 'public')));

// One place that turns errors into clean JSON answers
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Bad request data.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The data is too large.' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Server error. Please try again.' : err.message });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Clearance system running on http://localhost:${port}`));
