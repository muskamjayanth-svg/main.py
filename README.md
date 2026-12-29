# MediGrid

A runnable emergency coordination web app based on the supplied frontend. The browser UI uses a JSON API; the server stores hospitals, bed availability, patient cases, and transfers in a persistent JSON file.

## Netlify deployment

The Netlify adapter serves the public frontend from `public/` and routes `/api/*` to a Node function. Hospital, case, and session data use Netlify Database (Postgres), not temporary function storage.

1. Connect this repository and the `medigrid-deploy` branch to a Netlify site on the Free plan.
2. Create a Netlify Database for the site. Netlify provides `NETLIFY_DB_URL` to functions when the database is active.
3. Add the variables in `.env.example` to the site environment. Use unique long passwords for the admin and each hospital.
4. Deploy and open the public `netlify.app` domain.

Netlify's current Free plan includes 300 monthly credits with a hard limit and no auto-recharge; sites pause when the limit is reached instead of incurring overage charges. Database compute and bandwidth use those credits. Keep this prototype on Free and do not enable a paid plan or auto-recharge if your requirement is a $0 cap. See [Netlify Free plan details](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/) and [Netlify Database limits](https://docs.netlify.com/build/data-and-storage/netlify-database/billing-and-usage/).

## Run locally

Requires Node.js 20 or newer. No third-party npm packages are needed.

On Windows, double-click `Start MediGrid.bat`. Keep its terminal window open, then open http://localhost:3000 in a normal browser on the same PC. The ChatGPT in-app preview cannot connect to a server running on your computer.

```powershell
npm start
```

For local demo mode, no environment variables are required. `.env.example` lists the production settings; Node does not automatically load `.env` files, so configure environment variables in your shell or hosting service.

Open http://localhost:3000 in a normal browser on the same computer as the server. The public nearby beds page does not require login. Local demo credentials are `admin` / `ChangeMe123!` and hospital usernames `citygeneral`, `sunrise`, `lifecare`, and `greencross` with password `Hospital123!`. Do not use demo passwords in production. Production startup requires a unique password for admin and each seeded hospital. Initial records are demo data written to `data/medigrid.json`; keep that folder on persistent storage. `DATA_DIR` can set a different storage path.

## Deploy with Docker

Build and run locally:

```sh
docker build -t medigrid .
docker run --rm -p 3000:3000 -e NODE_ENV=production -e ADMIN_USER=admin -e ADMIN_PASSWORD='your-long-password' -e HOSPITAL_CITYGENERAL_PASSWORD='unique-password-1' -e HOSPITAL_SUNRISE_PASSWORD='unique-password-2' -e HOSPITAL_LIFECARE_PASSWORD='unique-password-3' -e HOSPITAL_GREENCROSS_PASSWORD='unique-password-4' -v medigrid-data:/app/data medigrid
```

`railway.json` and `render.yaml` remain available for other hosts; the free Netlify path above uses Netlify Database and does not need a persistent disk volume.

## Features

- Public nearby bed search without a user login
- GPS-based distance sorting, plus map directions
- Separate hospital and admin portals
- Hospital accounts can publish their own general, ICU, and emergency bed counts
- Admin overview, hospital onboarding, and emergency queue
- Developer page with service status and API route notes
- Responsive layout and persistent server-side data

## Scope and operational note

This is a project prototype, not a certified emergency dispatch or electronic health record system. Sessions are in memory and records are stored as JSON. Do not use real patient-identifying or clinical data or rely on it for emergency care. A production clinical system needs a security review, stronger identity management, encrypted database and backups, audit logging, operational monitoring, and appropriate privacy and healthcare compliance work.
