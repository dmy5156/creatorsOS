import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pipeline } from "node:stream/promises";
import { parse, serialize } from "parse5";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { UnrecoverableError } from "bullmq";
import { filename } from "./app/storage.mjs";
import { mediaType, resolveAsset } from "./app/timing.mjs";
import { projectRoot } from "./app/exports.mjs";

const run = promisify(execFile);
const maxOutput = 256 * 1024 * 1024;
const reject = (message) => {
  throw new UnrecoverableError(message);
};

export function prepare(source, files) {
  const doc = parse(source);
  const assets = new Map();
  let duration = 0,
    body;
  const stack = [doc];
  while (stack.length) {
    const node = stack.pop();
    if (node.tagName === "body") body = node;
    if (node.childNodes) {
      node.childNodes = node.childNodes.filter(
        (n) =>
          !["script", "iframe", "embed", "object", "base", "link", "meta", "template"].includes(
            n.tagName,
          ),
      );
      stack.push(...node.childNodes);
    }
    if (!node.attrs) continue;
    node.attrs = node.attrs.filter(
      (a) =>
        !a.name.startsWith("on") &&
        ![
          "srcset",
          "poster",
          "data-composition-src",
          "data-composition-id",
          "data-width",
          "data-height",
        ].includes(a.name),
    );
    const attr = (name) => node.attrs.find((a) => a.name === name);
    if (attr("data-duration") || attr("class")?.value.split(/\s+/).includes("clip")) {
      const start = Number(attr("data-start")?.value ?? 0);
      const seconds = Number(attr("data-duration")?.value ?? 5);
      if (!Number.isFinite(start + seconds) || start < 0 || seconds <= 0 || start + seconds > 120)
        reject("Invalid clip timing");
      duration = Math.max(duration, start + seconds);
    }
    const src = attr("src");
    if (!src) continue;
    const file = resolveAsset(src.value, files);
    if (!file || !mediaType(file.name)) reject("Missing or ambiguous project media");
    if (!assets.has(file.id))
      assets.set(file.id, "asset-" + assets.size + "." + file.name.split(".").pop().toLowerCase());
    src.value = assets.get(file.id);
  }
  if (!body?.childNodes.length || assets.size > 64) reject("Invalid project");
  const content = serialize(body);
  const wrapper = parse(
    '<div data-composition-id="main" data-no-timeline data-start="0" data-duration="' +
      (duration || 5) +
      '" data-width="1280" data-height="720" style="position:relative;width:1280px;height:720px;overflow:hidden">' +
      content +
      "</div>",
  );
  body.childNodes = wrapper.childNodes
    .find((n) => n.tagName === "html")
    .childNodes.find((n) => n.tagName === "body").childNodes;
  return { html: serialize(doc), assets };
}

export async function sandbox(dir, signal) {
  const name = "creators-" + crypto.randomUUID();
  const target = join(dir, "video.mp4");
  const input = join(dir, "input.tar");
  await run("tar", ["-cf", input, "-C", join(dir, "input"), "."], { signal });
  const args = [
    "run",
    "--rm",
    "--pull=never",
    "--name",
    name,
    "--network=none",
    "--read-only",
    "--user=1000:1000",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--memory=3g",
    "--cpus=2",
    "--pids-limit=256",
    "--shm-size=256m",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=1536m,mode=1777",
    "--init",
    "-i",
    "creators-render:1",
  ];
  signal.throwIfAborted();
  const child = spawn("docker", args, { stdio: ["pipe", "pipe", "ignore"] });
  const exit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(Error("Renderer failed"))));
  });
  try {
    let bytes = 0;
    await Promise.all([
      exit,
      pipeline(createReadStream(input), child.stdin, { signal }),
      pipeline(
        child.stdout,
        async function* (chunks) {
          for await (const chunk of chunks) {
            bytes += chunk.length;
            if (bytes > maxOutput) reject("Output too large");
            yield chunk;
          }
        },
        createWriteStream(target, { flags: "wx" }),
        { signal },
      ),
    ]);
    if (!bytes) reject("Empty output");
  } finally {
    child.kill();
    await run("docker", ["rm", "-f", name], { timeout: 15000 }).catch(() => {});
  }
  return target;
}

export async function render(data, progress, cancel, store, execute = sandbox) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(15 * 60 * 1000)]);
  const { client, Bucket } = store;
  const root = projectRoot(data);
  const prefix = root + "exports/" + data.id + "/";
  const send = (command) => client.send(command, { abortSignal: signal });
  const get = async (key) => (await send(new GetObjectCommand({ Bucket, Key: key }))).Body;
  const source = await (await get(prefix + "source.html")).transformToString();
  const files = [];
  let cursor;
  do {
    const page = await send(
      new ListObjectsV2Command({ Bucket, Prefix: root + "files/", ContinuationToken: cursor }),
    );
    for (const item of page.Contents ?? []) {
      const id = item.Key.slice((root + "files/").length);
      const name = filename(id);
      if (name) files.push({ id, name });
    }
    cursor = page.NextContinuationToken;
  } while (cursor);
  const { html, assets } = prepare(source, files);
  const dir = await mkdtemp(join(tmpdir(), "creators-"));
  try {
    const input = join(dir, "input");
    await mkdir(input);
    await writeFile(join(input, "index.html"), html);
    let size = 0;
    for (const [id, path] of assets) {
      const body = await get(root + "files/" + id);
      await pipeline(
        body,
        async function* (chunks) {
          for await (const chunk of chunks) {
            size += chunk.length;
            if (size > 128 * 1024 * 1024) reject("Project media limit exceeded");
            yield chunk;
          }
        },
        createWriteStream(join(input, path)),
        { signal },
      );
    }
    await progress(30);
    const path = await execute(dir, signal);
    await progress(90);
    const output = crypto.randomUUID();
    const bytes = (await stat(path)).size;
    await send(
      new PutObjectCommand({
        Bucket,
        Key: prefix + output + ".mp4",
        Body: createReadStream(path),
        ContentLength: bytes,
        ContentType: "video/mp4",
        ContentDisposition: "attachment",
      }),
    );
    return { output, bytes };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
