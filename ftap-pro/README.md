# FTAP Pro — Vercel edition

This edition is adapted for Vercel Functions. It keeps the original FTAP Pro interface and API routes, while moving persistent player approvals and tryout requests into a Neon PostgreSQL database.

## 1. GitHub layout

The Vercel project Root Directory should be `ftap-pro` if your repository contains this folder. Inside that folder Vercel must see `package.json`, `vercel.json`, `api/`, and `public/`. If those files are already at the repository root, set Root Directory to `.` (or leave it blank) instead.

## 2. Create a free Neon database

1. Create a project at https://neon.tech/ and choose its free plan.
2. Open the project dashboard and copy its connection string (it starts with `postgresql://`). Keep it private.
3. In Vercel, open your project → Settings → Environment Variables. Add `DATABASE_URL` with that connection string for Production (and Preview if desired).
4. Redeploy after adding the variable. The API automatically creates its two tables on first use.

## 3. Set your admin password

Run this locally from this folder:

```bash
node set-password.js "choose-a-strong-password"
```

It prints `ADMIN_SALT` and `ADMIN_HASH`. Add both as Vercel Environment Variables. Do not put your password or hashes in the public HTML or commit them to GitHub. Redeploy after adding them.

The existing project has a legacy default password hash for backwards compatibility. Set your own `ADMIN_SALT` and `ADMIN_HASH` before sharing the site.

## 4. Deploy

- Framework Preset: Other (or Node.js if shown)
- Root Directory: `ftap-pro` if the files are in that subfolder; otherwise repository root
- Build Command: `npm install` (or leave automatic)
- Output Directory: leave empty / default
- Install Command: `npm install`

Vercel serves `public/index.html` at `/` and the catch-all API function at `/api/*`. Test `/api/health` after deployment; it should return `{"ok":true,"service":"FTAP Pro"}`.

## Important

Vercel functions are serverless, so local JSON files and in-memory sessions are not reliable persistent storage. This version uses Neon for approvals and tryout requests, and signed expiring admin tokens. Roblox player lookups and avatar thumbnails are still fetched from Roblox's public APIs.
