# LocalChat

Folder layout:
    server.js  db.js  admin.js  package.json
    public/index.html        (chat site)
    private/admin.html       (admin page, served only behind login at /admin)

Environment variables (set in Render > Environment):
    DATABASE_URL    PostgreSQL connection string (Neon / Supabase / Render Postgres). Without it data is lost on restart.
    ADMIN_USER      admin username   (admin is disabled until both are set)
    ADMIN_PASS      admin password   (use 16+ random characters)
    ICE_SERVERS     optional TURN/STUN list (JSON) for calls
    RETENTION_DAYS  optional, days to keep logs and sessions (default 180)

Run locally:
    npm install
    ADMIN_USER=admin ADMIN_PASS=change-me npm start     (Windows PowerShell: $env:ADMIN_USER="admin"; $env:ADMIN_PASS="change-me"; npm start)
    Site: http://localhost:3000   Admin: http://localhost:3000/admin
