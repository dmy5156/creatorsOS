import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, stat } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { prepare, render, sandbox } from "../render.mjs";
import { jobs, connect, createQueue, startWorker } from "../app/queue.mjs";
import { projectRoot } from "../app/exports.mjs";

const params = { org: "org_test", project: crypto.randomUUID() };
const root = projectRoot(params);
const source =
  '<div class="clip" data-start="0" data-duration="0.5" style="font-size:80px">Sample</div>';
function fixture() {
  const objects = new Map([[root + "studio/index.html", Buffer.from(source)]]);
  const client = {
    async send({ input, constructor }) {
      const { Key, Body, Prefix } = input;
      switch (constructor.name) {
        case "ListObjectsV2Command":
          return {
            Contents: [...objects.keys()]
              .filter((k) => k.startsWith(Prefix))
              .map((Key) => ({ Key })),
          };
        case "PutObjectCommand":
          objects.set(Key, Body instanceof Uint8Array ? Buffer.from(Body) : await buffer(Body));
          return {};
        case "GetObjectCommand": {
          const bytes = objects.get(Key);
          if (!bytes) throw Object.assign(Error(), { name: "NoSuchKey" });
          return {
            Body: Object.assign(Readable.from([bytes]), {
              transformToByteArray: () => bytes,
              transformToString: () => bytes.toString(),
              transformToWebStream: () => new Response(bytes).body,
            }),
          };
        }
        default:
          throw Error("Unexpected S3 command");
      }
    },
  };
  return { client, Bucket: "private", objects };
}

test("prepare only supported project assets and numeric clip timing", () => {
  const { html, assets } = prepare(
    '<script>alert(1)</script><img src="assets/id" onload="bad()">' + source,
    [{ id: "id", name: "logo.PNG" }],
  );
  assert.match(html, /asset-0.png/);
  assert.equal(assets.size, 1);
  assert.doesNotMatch(html, /script|onload/);
  assert.match(html, /data-width="1280"/);
  assert.throws(() => prepare('<img src="../other">', []));
  assert.throws(() => prepare('<div data-duration="122">x</div>', []));
});
test("failed and aborted renders clean up scratch and never publish", async () => {
  const store = fixture();
  const id = crypto.randomUUID();
  store.objects.set(root + "exports/" + id + "/source.html", Buffer.from(source));
  const controller = new AbortController();
  let scratch;
  await assert.rejects(
    render(
      { ...params, id },
      async () => {},
      controller.signal,
      store,
      async (dir) => {
        scratch = dir;
        controller.abort();
        controller.signal.throwIfAborted();
      },
    ),
    { name: "AbortError" },
  );
  await assert.rejects(stat(scratch), { code: "ENOENT" });
  assert.equal(store.objects.size, 2);
});
const redisUrl = process.env.TEST_REDIS_URL;
test(
  "queued export pins source and gates MP4 downloads",
  { skip: !redisUrl, timeout: 300000 },
  async (t) => {
    const name = "export-" + crypto.randomUUID();
    const connection = connect(redisUrl);
    const consumer = connect(redisUrl, true);
    const service = createQueue(connection, name);
    const store = fixture();
    const id = crypto.randomUUID();
    const session = { userId: "u", orgId: params.org, orgRole: "org:member" };
    function request(method = "GET", active = session) {
      return jobs(
        new Request("http://local/jobs" + (method === "GET" ? "?id=" + id + "&download=1" : ""), {
          method,
          headers: { "x-creators-action": "jobs", "x-job-kind": "render", "idempotency-key": id },
        }),
        params,
        active,
        () => true,
        () => service,
        store,
      );
    }
    let worker;
    t.after(async () => {
      await worker?.close();
      await service.queue.obliterate({ force: true });
      await service.queue.close();
      connection.disconnect();
      consumer.disconnect();
    });
    assert.equal((await request("POST")).status, 202);
    assert.equal((await request()).status, 404);
    store.objects.delete(root + "studio/index.html");
    assert.equal((await request("POST")).status, 202);
    const execute = async (dir, signal) => {
      assert.match(await readFile(dir + "/input/index.html", "utf8"), /Sample/);
      if (process.env.TEST_RENDER_IMAGE) return sandbox(dir, signal);
      const path = dir + "/video.mp4";
      await writeFile(path, "test-bytes");
      return path;
    };
    worker = startWorker(
      consumer,
      (data, progress, signal) => render(data, progress, signal, store, execute),
      { name },
    );
    const job = await service.queue.getJob(params.project + "-" + id);
    for (let n = 0; n < 1200; n++) {
      const state = await job.getState();
      if (["failed", "completed"].includes(state)) break;
      await wait(200);
    }
    assert.equal(await job.getState(), "completed");
    assert.equal((await request("GET", { ...session, orgId: "org_other" })).status, 403);
    const response = await request("GET", { ...session, orgRole: "org:viewer" });
    assert.equal(response.headers.get("content-type"), "video/mp4");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (process.env.TEST_RENDER_IMAGE) assert.equal(bytes.toString("ascii", 4, 8), "ftyp");
    else assert.equal(bytes.toString(), "test-bytes");
  },
);

test("only referenced project media is staged under generated filenames", async () => {
  const store = fixture();
  const id = crypto.randomUUID();
  const key = crypto.randomUUID() + "." + Buffer.from("cover.PNG").toString("base64url");
  store.objects.set(
    root + "exports/" + id + "/source.html",
    Buffer.from('<img class="clip" src="assets/' + key + '">'),
  );
  store.objects.set(root + "files/" + key, Buffer.from("image-bytes"));
  store.objects.set(root + "files/" + crypto.randomUUID() + ".Yg", Buffer.from("extra"));
  const result = await render(
    { ...params, id },
    async () => {},
    new AbortController().signal,
    store,
    async (dir) => {
      assert.equal(await readFile(dir + "/input/asset-0.png", "utf8"), "image-bytes");
      assert.match(await readFile(dir + "/input/index.html", "utf8"), /src="asset-0.png"/);
      await writeFile(dir + "/video.mp4", "test-bytes");
      return dir + "/video.mp4";
    },
  );
  assert.equal(
    store.objects.get(root + "exports/" + id + "/" + result.output + ".mp4").toString(),
    "test-bytes",
  );
});
