# Room Selections

Clickable selections documents for Roberts & Associates jobs. Admins pick a Job Book job, import a floor plan (a Lagarsoft LiDAR .zip or a PNG/JPG SketchUp top view), and share a private client link.

- `index.html` + `app.js`: admin app (sign in with the same account as Job Book).
- `client.html`: client page, opened from the private link (no login).
- `plan.js`: reads Lagarsoft DXF plans and draws plans with pan and zoom.
- `import.js`: reads the picked file (.zip or image).
- `store.js`: the only file that talks to Supabase. Add `?demo` to the address to try the screens with pretend data kept in the browser.
- `supabase-setup.sql`: database tables, access rules, client function and storage bucket.

Plain HTML and JavaScript, no build step. Hosted on GitHub Pages.
