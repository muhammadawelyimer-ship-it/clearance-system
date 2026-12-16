# Online Clearance System

Node.js + Express + MySQL. Step 1: server and API (screens come next).

## Run on Windows
1. Open this folder in VS Code, open the terminal (Ctrl + `).
2. `npm install`
3. Copy `.env.example` to `.env` and write your MySQL root password and a long JWT_SECRET.
4. Make sure the database is loaded (`database/schema.sql`).
5. `npm run create-admin`  (creates the first administrator)
6. `npm start`  then open http://localhost:3000

## Test (optional, separate test database only)
Load schema.sql with `clearance_db` changed to `clearance_test`, set `DB_NAME=clearance_test` in `.env`, run `npm test`.
