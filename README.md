# MYNDRYA Cloudflare Backend

Cloudflare-native backend for MYNDRYA structured data, media storage, APIs, and dashboard hosting.

## Architecture

```text
MYNDRYA Android app / local hardware
  -> Cloudflare Worker API
  -> D1 database for structured data
  -> R2 bucket for snapshots, audio, optional manual videos, and CSV exports
  -> Cloudflare Pages dashboard
```

## Cloudflare Resources

Create these in the company Cloudflare account:

```text
D1 database: myndraya-db
R2 bucket: myndraya-media
Worker: myndraya-api
Pages project: myndraya-dashboard
```

## Required Permissions

```text
Cloudflare R2 Admin
Workers Platform Admin
D1 Admin / D1 Edit
DNS
```

## Deploy Worker

1. Open `worker/wrangler.toml`.
2. Replace:

```text
REPLACE_WITH_D1_DATABASE_ID
REPLACE_WITH_PUBLIC_R2_OR_CUSTOM_DOMAIN
```

3. Install dependencies:

```powershell
cd worker
npm install
```

4. Apply D1 schema:

```powershell
npx wrangler d1 execute myndraya-db --file=./schema/schema.sql
```

5. Deploy Worker:

```powershell
npx wrangler deploy
```

## Deploy Pages Dashboard

Upload the `pages` folder to Cloudflare Pages, or connect it to GitHub.

After opening the dashboard, paste the Worker URL:

```text
https://myndraya-api.<account>.workers.dev
```

or custom domain:

```text
https://api.company.com
```

## Android App Setting

In the MYNDRYA app, set Cloud Server to the Worker API URL:

```text
https://myndraya-api.<account>.workers.dev/
```

The Worker supports the existing app route:

```text
POST /sync/batch
```

## Routes

Health:

```text
GET /health
GET /api/health
```

Android app sync:

```text
POST /sync/batch
POST /api/v1/sync/batch
```

Local hardware snapshot/audio/manual-video upload:

```text
POST /media/upload
```

Use `multipart/form-data` fields:

```text
file
user_name
media_type   snapshot | audio | video
captured_at  optional timestamp in milliseconds
media_id     optional stable media id
```

AI/ML result write:

```text
POST /ai/results
```

Example body:

```json
{
  "user_name": "Rahul Sharma",
  "media_id": "video-123",
  "r2_key": "Rahul-Sharma/video/123-video-123.mp4",
  "model_name": "local-video-model-v1",
  "result_label": "still",
  "confidence": 0.91,
  "result": {
    "notes": "Example result"
  }
}
```

Dataset API for Pages:

```text
GET /api/dataset
GET /api/dataset?user_name=Rahul%20Sharma
GET /api/dataset?limit=100
```

CSV export remains available as an option:

```text
GET /export/all.csv
GET /export/csv/Rahul%20Sharma
```

## Notes

- D1 is the source of truth for structured records.
- R2 is the source of truth for large media files.
- CSV is only an export view, not the database.
- The D1 `users` table uses `user_name` as the primary key. The Worker still accepts old `user_id` inputs as a fallback, but new MYNDRYA data should use the person name.
