require('dotenv').config();
const fs = require('fs'), path = require('path'), pool = require('../db');
(async () => {
  await pool.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
  // starter seed threads are gone for good (the 'threadly_team' username is reserved at registration)
  await pool.query("DELETE FROM threads WHERE user_id = (SELECT id FROM users WHERE username = 'threadly_team')");
  console.log('Database ready');
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
