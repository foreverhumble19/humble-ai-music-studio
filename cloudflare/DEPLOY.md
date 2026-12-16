# Deploying the Humble AI Music Queue Worker

The Worker source is `worker.js`. It uses the existing D1 schema in `schema.sql` and the existing `audio_key` column to store a Google Drive file ID. No database migration is needed if the current database was created from this schema.

## Cloudflare Dashboard setup

1. Open **Workers & Pages** and create a Worker named `humble-music-queue`.
2. Open the Worker editor and replace its starter code with the complete contents of this folder's `worker.js`. Save and deploy.
3. Open **D1 SQL Database** and create `humble-music-queue` if it does not already exist. Open its Console and run the contents of `schema.sql`.
4. In the Worker **Settings → Bindings**, add a D1 database binding:
   - Variable name: `DB`
   - Database: `humble-music-queue`
5. In **Settings → Variables and Secrets**, add:
   - Plaintext variable `HUMBLE_SITE_ORIGIN` = `https://foreverhumble19.github.io`
   - Secret `WORKER_TOKEN` = a long random value. Keep it private; use the exact same value in Colab Secret `HUMBLE_WORKER_TOKEN`.
6. Deploy again if Cloudflare asks, then open `https://YOUR-WORKER-URL/api/health`. It should return JSON with `"ok":true`.

The Worker no longer uses a Google service-account credential. The Colab notebook uses your signed-in Google account to publish the generated MP3 into the existing Drive folder and share only that MP3 as “Anyone with the link — Viewer”.

## Colab Secrets

Set:
- `HUMBLE_QUEUE_URL` = the Worker URL, for example `https://humble-music-queue.YOUR-SUBDOMAIN.workers.dev` (no trailing slash)
- `HUMBLE_WORKER_TOKEN` = the exact same secret as the Worker

Do not put the worker token in the public website or GitHub Pages code.

## Important

A visitor's MP3 link is unlisted, not private: anyone who obtains the link can open that one file. The main Drive folder is not shared. The Colab runtime must remain running to process new approved jobs.
