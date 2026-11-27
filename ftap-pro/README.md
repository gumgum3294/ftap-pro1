# FTAP Pro Check — hosting-ready

## Important: this is a Node.js app, not a static-only website

The page uses `/api/...` endpoints for Roblox username/avatar lookups, admin login, pro approvals, and tryout requests. Uploading only `public/index.html` to Netlify or Static.app will show the page shell but those features cannot work because static hosting does not run `server.js`.

## Recommended deployment (Render)

1. Upload this entire `ftap-pro` folder to a GitHub repository (the files `package.json`, `server.js`, `render.yaml`, and `public/` should be at the repository root).
2. In Render, choose **New → Web Service** and connect that repository.
3. Render should detect the included `render.yaml`. If asked, use:
   - Runtime: Node
   - Build command: `npm install`
   - Start command: `npm start`
4. Deploy, then open the `onrender.com` URL Render gives you. Do not open the `/api/...` paths directly.
5. For persistent pro/request data, attach a persistent disk and set `DATA_FILE` to a file path on that disk (for example `/var/data/data.json`). The included Render config creates `/var/data`.

## Why Netlify / Static.app showed “Page Not Found”

The ZIP has a project folder, and the actual homepage is `public/index.html`, not at the ZIP's top level. A static host needs its publish/root directory set to `public`. But even with that corrected, static-only hosting cannot run the Node API. Use a Node web-service host such as Render for the complete app.

## Local run

Requires Node.js 18+. From this folder run `npm start`, then open `http://localhost:3000`.

## Admin password

The password is checked on the server. To change it, run `node set-password.js "your new password"`, then set the printed `ADMIN_SALT` and `ADMIN_HASH` environment variables in your host's environment settings. Do not put them in the HTML.
