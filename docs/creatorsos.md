# CreatorsOS team projects

The standalone Bun app in apps/web runs alongside the local HyperFrames CLI. It stores project names and organization IDs only. The local Studio API stays private.

1. Use Node 22.19+ and Bun. Enable Organizations in Clerk and allow members to create organizations or invite them to an existing one.
2. From apps/web copy .env.example to .env.local and fill in the Clerk keys and PostgreSQL connection URL. Use a dedicated database. Apply schema.sql once as its migration owner. Grant a separate non-owner application login USAGE on schema public and SELECT, INSERT on creator_projects. Use this login in DATABASE_URL. Never grant it superuser or BYPASSRLS.
3. Run bun install --frozen-lockfile, bun run test and bun run dev. Visit http://localhost:3000.
4. Sign in, create a team and a project, switch to a second team and verify that the list is empty. Switch back to verify persistence.

GET and POST /api/orgs/{org}/projects require a matching active organization in the Clerk session. Admins and members can submit JSON with a title of 1–100 characters. The optional org:viewer role can read only. The list shows the newest 50 projects. Roles reflect the current signed session until refreshed. Add live revocation checks before production use.

## Private project files

Create a private Cloudflare R2 bucket with public access disabled. Create Object Read & Write S3 credentials scoped to this bucket. Set R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY on the web server in .env.local and restart. Use the default global R2 endpoint. Browser CORS configuration is unnecessary. Existing Step 1 installations need no SQL migration.

Open Files on a project. Members and admins can upload or permanently delete files. Viewers can list and download. The API checks the Clerk session and queries the project through PostgreSQL row-level security before contacting R2. A generated UUID and base64url filename under orgs/{org}/projects/{project}/files/ distinguish duplicate names. Filenames are encoded, not encrypted. Keep sensitive data out of filenames.

Use /api/orgs/{org}/projects/{project}/files for GET listing (optional cursor), GET or DELETE with an id query, and POST with a URL-encoded name query and a raw application/octet-stream body with Content-Length. Pages contain up to 100 entries. Uploads must be nonempty and at most 25 MiB. Configure the hosting proxy accordingly. Uploads buffer in server memory, so cap concurrency at ingress. Downloads are attachments. The visual editor decodes supported media locally. Add server-side media scanning before public rollout. This version has no multipart uploads or per-team quotas.

Run bun run test. For a live smoke test upload two files of the same name, download both, switch teams and verify the previous project's URL is denied. Switch back and remove one file. Verify the other survives refresh.

## Studio source editing

From Projects select Open Studio. The web app loads the fork's SourceEditor component on demand. Build from a checkout that includes packages/studio/src. Both Next commands use webpack to resolve the editor dependencies in apps/web. No new database migration or local preview daemon is needed.

New projects open with a blank index.html. Enter HTML or select Browse HTML to import a copy of a project upload from the first 100 files (up to 1 MiB). Save writes the source to the private orgs/{org}/projects/{project}/studio/index.html object. Uploaded originals remain separate. Viewers can read and download only. Keep downloads private and treat downloaded HTML as executable content.

GET and PUT at /api/orgs/{org}/projects/{project}/composition use the same ownership check as Files. The editor sends the returned version on save. R2 conditional writes prevent a second tab from overwriting newer content. On conflict download your draft, reopen the editor and reconcile changes manually. Save explicitly before leaving or switching organizations. There is no autosave.

## Visual editing and playback

Open Studio starts in visual mode. Add text, upload media, or select a file to insert at the playhead. Click a clip to select it. Drag on the stage to move it or drag its right edge to resize. Inspector styles accept CSS values such as 40px or 20%. Select a fade, rise or zoom entrance. Use Undo and Redo for up to 20 visual edits. Edit source opens the existing HyperFrames SourceEditor. Both modes share one HTML draft. Save explicitly to persist the draft to R2.

The timeline reads .clip elements and elements with numeric data-start and data-duration attributes in seconds. Select a bar to seek, drag it to move, drag its right edge to trim, or enter times in the inspector. Play and scrub control visibility, CSS animations and browser-supported audio/video. New clips start with a five-second duration. Visual edits serialize the parsed HTML and may normalize formatting.

Files use assets/{fileId} references in the saved source. The paginated project library also resolves unique plain filenames or assets/filename paths. Duplicate names require an ID. Use Refresh after changing the library. File bytes are fetched via the authorized project API and converted to temporary browser URLs. HTML download does not include media. Deleted files must be replaced. Supported extensions are JPG, JPEG, PNG, GIF, WebP, MP4, WebM, MP3, WAV, OGG and M4A. Codec support depends on the browser.

The project canvas is a sanitized sandbox with scripting disabled. External URLs, arbitrary JavaScript/GSAP timelines, nested composition playback and video export are outside this visual editor. Test with two organizations and a viewer before deployment.

## Redis and BullMQ jobs

Run a private standalone Redis 7+ instance with persistence and noeviction. For local development:

```sh
docker run -d --name creators-redis -p 127.0.0.1:6379:6379 -v creators-queue:/data redis:7-alpine redis-server --appendonly yes --maxmemory-policy noeviction
cd apps/web
bun install --frozen-lockfile
# Set REDIS_URL=redis://127.0.0.1:6379 in .env.local alongside DATABASE_URL and R2 settings.
bun run worker
# In another terminal in apps/web
bun run dev
```

Use rediss:// with credentials for hosted Redis. Deploy worker.mjs as a separate long-running Node 22.19+ service with database and bucket read access. Run the web app and workers against the same dedicated Redis database. Keep settings consistent across replicas. The worker handles SIGTERM and SIGINT by draining work.

Open Background jobs on a project and select Check file usage. The inventory worker verifies project ownership, then counts uploaded objects and bytes under that project's private files prefix. The composition itself is excluded. The job reads current storage when it runs. It does not render video. Progress marks start, ownership check, listing, and completion. Updates poll every 2.5 seconds while expanded. Viewers can inspect jobs. Members and admins can submit, cancel and retry. A manual retry creates a fresh job.

The endpoint is /api/orgs/{org}/projects/{project}/jobs. GET lists up to 50 recent jobs, GET ?id={uuid} reads one. POST requires a UUID Idempotency-Key. Reuse the same UUID after a network failure. DELETE ?id={uuid} requests cancellation. Both mutations require X-Creators-Action set to jobs. Completed or failed jobs reject cancellation with HTTP 409. Workers check cancellation at checkpoints and signal running operations every second. Canceled work may take time to stop. Results are suppressed once cancellation wins.

WORKER_CONCURRENCY defaults to four per process. ORG_CONCURRENCY defaults to one across all workers using expiring Redis slots. Busy tenants are delayed without consuming an attempt. The worker renews slots every second with a 30-second expiry. Transient failures get three total attempts with exponential backoff starting at one second. A missing project fails permanently. Handlers must be idempotent and respect AbortSignal because execution can repeat after worker or network failures.

Redis stores job metadata and the seven-day recent history. BullMQ cleans terminal records lazily. No SQL migration is required. Redis loss can lose jobs. Add a durable SQL outbox and usage ledger before using the queue for billable operations. Queue limits control active work, not submission volume. Apply ingress quotas before public rollout.

Run TEST_REDIS_URL=redis://127.0.0.1:6379 bun run test against a disposable test Redis. The integration test uses a unique queue and two workers. Without TEST_REDIS_URL it is skipped.
