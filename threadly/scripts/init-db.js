require('dotenv').config();
const fs = require('fs'), path = require('path'), pool = require('../db');
pool.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'))
  .then(() => { console.log('Database ready'); return pool.end(); })
  .catch(e => { console.error(e); process.exit(1); });
