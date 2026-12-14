# Threadly - Broadcast Your Thoughts

2006-style thread platform. Node 20+, Express 5, EJS (auto-escaped), PostgreSQL, Cloudinary.

## Structure
```
server.js        app, helmet/CSP, CORS, sessions, CSRF token
routes.js        all routes, Zod validation, rate limits, ownership checks
db.js cloud.js   pg pool / Cloudinary helpers (only secure_url + public_id stored)
schema.sql       tables, indexes, session table, seed data (3 threads) - idempotent
scripts/init-db.js   applies schema.sql (runs automatically on `npm start`)
views/ public/   EJS templates, retro CSS, snow.js (December only), app.js
render.yaml      Render Blueprint
```

## Run locally
1. Create a Postgres DB, copy `.env.example` to `.env`, fill it in (Cloudinary keys are only needed for uploads).
2. `npm install && npm run dev` then open http://localhost:3000

## Deploy to Render
1. Push this folder to a GitHub repo.
2. Render dashboard > New > Blueprint > pick the repo (uses `render.yaml`: web service + free Postgres, `DATABASE_URL` and `SESSION_SECRET` are wired automatically).
   Manual alternative: create a PostgreSQL instance, then a Web Service with build `npm install`, start `npm start`, and the env vars below.
3. Set the env vars on the web service: `FRONTEND_URL` (your https://xxx.onrender.com URL), `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `NODE_ENV=production`. If you connect via the *external* DB URL, also set `DATABASE_SSL=true`.
4. Deploy. `npm start` creates the tables and seeds 3 threads on first boot.
5. Register an account, then try /settings, posting, rating, and an avatar upload.

## Security notes
Parameterized queries only; bcrypt (cost 12); HttpOnly + SameSite=Strict (+Secure in production) cookies; session regenerated on login; per-session CSRF tokens; helmet + strict CSP (no inline scripts); tags stripped on input and escaped on output; hex-only colors (regex in Zod and a CHAR(7) column); delete/edit actions filter by `user_id` in SQL.
Limits: register 3/h, threads 3/10 min, replies+comments 10/10 min, image uploads 5/15 min (per IP), login 20/15 min.
