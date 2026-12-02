# RESCON SE website

```
frontend/   static site (index.html, config.js, assets/)
backend/    Node.js + Express API (login, saving content, image uploads)
render.yaml Render blueprint for the backend
```

The admin area works through the backend: email + password login (checked on the
server, password hashed, 8-hour session, login rate-limited). Visitors see no admin
button; there is a small "Admin" link in the footer.

## Option A: everything on Render (simplest, one service)
1. Push this folder to a GitHub repo.
2. Render → New → Web Service → pick the repo. Root Directory: `backend`.
   Build: `npm install`   Start: `npm start`   (or use "Blueprint" with render.yaml)
3. Environment variables:
   - `ADMIN_EMAIL`    your admin email
   - `ADMIN_PASSWORD` a NEW long unique password (not the one shared in chat)
   - `JWT_SECRET`     a long random string
4. Deploy. Open the Render URL: the site is served by the same service,
   so `frontend/config.js` stays `window.RESCON_API = "";`.

## Option B: frontend on Vercel, backend on Render
1. Deploy the backend on Render as above, and add `FRONTEND_ORIGIN` = your Vercel URL
   (for example `https://rescon.vercel.app`; no trailing slash).
2. Edit `frontend/config.js`:  `window.RESCON_API = "https://YOUR-SERVICE.onrender.com";`
3. Vercel → Add New Project → import the repo → **Root Directory: `frontend`**,
   Framework: Other (no build command). Deploy.
4. Add your own domain in Vercel → Settings → Domains.

## Run locally
```
cd backend
cp .env.example .env     # fill in values
npm install
npm start                # open http://localhost:3000
```

## Important — Free long-term database (PostgreSQL)
- **Database storage (`DATABASE_URL`):** Set `DATABASE_URL` to a PostgreSQL connection string so all survey responses, form configuration, QR rotation, employee logins, one-use device limits, site content (`site.json`), and uploaded images persist permanently across redeploys and restarts — even on Render's free plan.
- **Recommended free database:** [Neon](https://neon.tech) offers a permanent free PostgreSQL tier (no 30-day expiry, unlike Render's free Postgres). Create a project in Neon, copy the connection string (with `?sslmode=require`), and add it as `DATABASE_URL` in Render's Environment Variables (or in `backend/.env` locally). Tables are created automatically on first start.
- **Local fallback:** If `DATABASE_URL` is omitted, the backend stores data in `site.json`, `survey.json`, and `uploads/` inside `DATA_DIR`. If you later add `DATABASE_URL`, any existing local files in `DATA_DIR` are automatically imported on first boot if the database tables are empty.
- Defaults (text, logo, leader photo) are built into `frontend/index.html`; the admin's saved edits are layered on top.
- Change the admin password: update `ADMIN_PASSWORD` in Render and redeploy.
- Keep `.env` out of Git (already in `.gitignore`).

## Healthcare Equity Survey on resconirc.eu

### The visitor's flow
1. Home page: **Take the survey** (button in the menu and on the home page).
2. The Survey page shows **ONE QR code** at a time. As soon as a device scans it, the page switches to another QR code
   (QR 1, QR 2 ... QR 12, then back to QR 1) for the next person. Set `QR_ROTATE_SECONDS` if you also want it to change
   by itself when nobody scans (default 0 = only after a scan).
3. The QR opens `https://qrNN.resconirc.eu/survey/`: language chooser, landing page, **Start the Survey**,
   the questions (consent + 16), submit.

### Who sees the data (enforced on the server)
- **Admin** (`ADMIN_EMAIL` / `ADMIN_PASSWORD`): sees the responses of all 12 QR codes (and responses without a QR),
  manages QR codes, employees, the form and languages.
- **Employee** (login created by the admin): sees only the responses that came through the QR codes assigned to them,
  and only those QR codes. An employee cannot call any admin function; their access stops immediately if the admin
  disables or deletes the login.
- Dashboard for both: `https://resconirc.eu/survey/admin.html` (also reachable from the footer "Admin" link).
- Results work like Google Forms: **Summary** (counts, percentages and bars per question), **Individual** (one response
  at a time) and **Table**, plus **Download CSV**. Filter by QR code.

### Creating employee logins
Admin, tab **Employees**: enter the name and email, press **Generate** for a temporary password, tick the QR codes the
employee owns, **Create login**. Give the employee the login page, email and password. Employees can change their own
password under **Account**. Passwords are stored only as bcrypt hashes. You can reassign QR codes later; the data
follows the QR code.

### One use per device
A device (hashed IP address) can use each QR code once in its whole life (`LIMIT_SCOPE=qr`, default). Set
`LIMIT_SCOPE=global` so a device can respond only once across all 12 codes. Raw IP addresses are never stored.
Many people share one public IP (mobile carriers, offices, Wi-Fi), so some real respondents will be blocked; loosen with
`MAX_RESPONSES_PER_IP` or `IP_WINDOW_HOURS`. Admin, tab Tools: "Reset all one-use limits".

### Domain setup
1. **Vercel (frontend):** Domains: `resconirc.eu`, `www.resconirc.eu`, `qr01` to `qr12`.`resconirc.eu`
   (or the wildcard `*.resconirc.eu`, which needs Vercel's nameservers). Create the DNS records Vercel shows.
2. **Render (backend):** deploy `backend`; optional custom domain `api.resconirc.eu`.
3. `frontend/config.js`: set `RESCON_API` to the backend URL.
4. Render environment variables: `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `JWT_SECRET`, `DATABASE_URL`, `BASE_DOMAIN`, `FRONTEND_ORIGIN`
   (see `.env.example`).
5. After deploying: Admin, Tools, **Check IP seen by server** on a phone using mobile data; compare with whatismyip.com.
   If different, set `TRUST_PROXY_HOPS=2`.

### Languages (whole system)
English, Tamil (தமிழ்), Hindi (हिन्दी), Swedish, French, Spanish, German, Arabic (العربية, right-to-left) and Sinhala (සිංහල):
- **Main website:** language dropdown in the top bar (all pages, menu, company text). Texts you edit in the admin panel
  are shown as written in every language; the built-in default texts are translated. Files: `frontend/lang-main.js`.
- **Survey form:** language dropdown on the survey page (landing page, privacy text, all 16 questions and answers).
  Answers are always stored in English so results are comparable. Files: `backend/translations.js` (+ Swedish in `survey.js`).
- **Staff dashboard:** language dropdown in the header (admin and employees). File: `frontend/survey/dash-i18n.js`.
  Survey answers and question texts in the results are shown in English.
- To change a translation edit those files; to add a language add it to `form.langs` (admin, Form & languages).
- **Have a native speaker review every translation**, especially Tamil, Sinhala and Arabic, and the survey wording.

With `DATABASE_URL` configured, all survey responses, employee logins, QR codes, site content, and uploaded images are stored in PostgreSQL and survive redeploys. Without `DATABASE_URL`, data is stored locally in `DATA_DIR` (`site.json`, `survey.json`, `uploads/`). Back up your database regularly as it contains survey responses.
