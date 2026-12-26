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

Use /api/orgs/{org}/projects/{project}/files for GET listing (optional cursor), GET or DELETE with an id query, and POST with a URL-encoded name query and a raw application/octet-stream body with Content-Length. Pages contain up to 100 entries. Uploads must be nonempty and at most 25 MiB. Configure the hosting proxy accordingly. Uploads buffer in server memory, so cap concurrency at ingress. Content is untrusted and served only as an attachment. Add scanning before using assets in previews or renders. This version has no multipart uploads or per-team quotas.

Run bun run test. For a live smoke test upload two files of the same name, download both, switch teams and verify the previous project's URL is denied. Switch back and remove one file. Verify the other survives refresh.
