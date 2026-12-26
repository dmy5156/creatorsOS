import {
  S3Client,
  ListObjectsV2Command,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { access } from "./access.mjs";

const maxBytes = 25 * 1024 * 1024;
const headers = { "Cache-Control": "private, no-store" };
const fail = (status) => new Response(null, { status, headers });
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
let client;
export function storage() {
  const { R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
  if (!R2_ACCOUNT_ID || !R2_BUCKET || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) return null;
  client ??= new S3Client({
    endpoint: "https://" + R2_ACCOUNT_ID + ".r2.cloudflarestorage.com",
    region: "auto",
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  });
  return { client, Bucket: R2_BUCKET };
}

// Only generated IDs can be appended to a verified project prefix.
export function filename(id) {
  const [token, encoded, ...extra] = id.split(".");
  if (!uuid.test(token) || !encoded || extra.length || encoded.length > 320) return null;
  const name = Buffer.from(encoded, "base64url").toString();
  return Buffer.from(name).toString("base64url") === encoded && valid(name) ? name : null;
}
function valid(name) {
  return (
    name &&
    name.trim() &&
    name !== "." &&
    name !== ".." &&
    Buffer.byteLength(name) <= 240 &&
    !/[/\\\p{Cc}\p{Cf}]/u.test(name)
  );
}

export async function handleFiles(request, { org, project }, session, owns, connect = storage) {
  const method = request.method;
  const status = access(session, org, method !== "GET");
  if (status !== 200) return fail(status);
  if (!/^org_[a-zA-Z0-9_-]+$/.test(org) || !uuid.test(project)) return fail(404);
  const query = new URL(request.url).searchParams;
  const id = query.get("id");
  const prefix = "orgs/" + org + "/projects/" + project + "/files/";
  try {
    if (!(await owns(org, project))) return fail(404);
    const store = connect();
    if (!store) return fail(503);
    const { client, Bucket } = store;
    if (method === "GET" && id === null) {
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket,
          Prefix: prefix,
          MaxKeys: 100,
          ContinuationToken: query.get("cursor") || undefined,
        }),
      );
      const files = [];
      for (const { Key, Size } of page.Contents ?? []) {
        if (!Key?.startsWith(prefix)) continue;
        const key = Key.slice(prefix.length);
        const name = filename(key);
        if (name) files.push({ id: key, name, size: Size });
      }
      return Response.json({ files, cursor: page.NextContinuationToken }, { headers });
    }
    if (method === "POST") {
      const name = query.get("name");
      if (!valid(name)) return fail(400);
      if (request.headers.get("content-type") !== "application/octet-stream") return fail(415);
      const size = Number(request.headers.get("content-length"));
      if (!Number.isSafeInteger(size) || size < 1 || !request.body) return fail(400);
      if (size > maxBytes) return fail(413);
      const chunks = [];
      let total = 0;
      for await (const chunk of request.body) {
        total += chunk.length;
        if (total > size) return fail(413);
        chunks.push(chunk);
      }
      if (size !== total) return fail(400);
      const key = crypto.randomUUID() + "." + Buffer.from(name).toString("base64url");
      await client.send(
        new PutObjectCommand({
          Bucket,
          Key: prefix + key,
          Body: Buffer.concat(chunks),
          ContentType: "application/octet-stream",
        }),
      );
      return Response.json({ id: key, name, size }, { status: 201, headers });
    }
    const name = id && filename(id);
    if (!name) return fail(400);
    const object = { Bucket, Key: prefix + id };
    if (method === "DELETE") {
      await client.send(new DeleteObjectCommand(object));
      return fail(204);
    }
    const result = await client.send(new GetObjectCommand(object));
    return new Response(result.Body.transformToWebStream(), {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition":
          "attachment; filename*=UTF-8''" + encodeURIComponent(name).replaceAll("'", "%27"),
      },
    });
  } catch (error) {
    return fail(error.name === "NoSuchKey" ? 404 : 502);
  }
}

// Keep the canonical composition outside the user-managed upload prefix.
export async function composition(request, { org, project }, session, owns, connect = storage) {
  const write = request.method === "PUT";
  const status = access(session, org, write);
  if (status !== 200) return fail(status);
  if (!/^org_[a-zA-Z0-9_-]+$/.test(org) || !uuid.test(project)) return fail(404);
  try {
    if (!(await owns(org, project))) return fail(404);
    const store = connect();
    if (!store) return fail(503);
    const { client, Bucket } = store;
    const object = { Bucket, Key: "orgs/" + org + "/projects/" + project + "/studio/index.html" };
    if (!write) {
      const result = await client.send(new GetObjectCommand(object));
      return Response.json(
        { source: await result.Body.transformToString(), version: result.ETag },
        { headers },
      );
    }
    if (request.headers.get("content-type") !== "text/plain;charset=UTF-8") return fail(415);
    const version = request.headers.get("if-match");
    if (!version || !/^(new|"[A-Za-z0-9-]+")$/.test(version)) return fail(428);
    const size = Number(request.headers.get("content-length"));
    if (!Number.isSafeInteger(size) || size < 1 || !request.body) return fail(400);
    if (size > 1024 * 1024) return fail(413);
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request.body) {
      bytes += chunk.length;
      if (bytes > size) return fail(413);
      chunks.push(chunk);
    }
    if (bytes !== size) return fail(400);
    const saved = await client.send(
      new PutObjectCommand({
        ...object,
        Body: Buffer.concat(chunks),
        ContentType: "text/plain; charset=utf-8",
        ...(version === "new" ? { IfNoneMatch: "*" } : { IfMatch: version }),
      }),
    );
    return Response.json({ version: saved.ETag }, { headers });
  } catch (error) {
    if (!write && error.name === "NoSuchKey")
      return Response.json({ source: null, version: "new" }, { headers });
    return fail([409, 412].includes(error.$metadata?.httpStatusCode) ? 409 : 502);
  }
}
