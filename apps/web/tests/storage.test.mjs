import assert from "node:assert/strict";
import test from "node:test";
import { handleFiles } from "../app/storage.mjs";

const project = crypto.randomUUID();
const session = { orgId: "org_a", orgRole: "org:member", userId: "u" };
function fixture() {
  const objects = new Map();
  const client = {
    async send({ input, constructor }) {
      const { Key, Prefix, Body } = input;
      switch (constructor.name) {
        case "PutObjectCommand":
          objects.set(Key, Body);
          return {};
        case "ListObjectsV2Command":
          return {
            Contents: [...objects.keys()]
              .filter((k) => k.startsWith(Prefix))
              .map((Key) => ({ Key, Size: objects.get(Key).length })),
          };
        case "GetObjectCommand":
          if (!objects.has(Key)) throw Object.assign(new Error(), { name: "NoSuchKey" });
          return { Body: { transformToWebStream: () => new Response(objects.get(Key)).body } };
        case "DeleteObjectCommand":
          objects.delete(Key);
          return {};
        default:
          throw Error();
      }
    },
  };
  function call(
    method,
    query = "",
    user = session,
    params = { org: "org_a", project },
    length = 4,
  ) {
    const options =
      method === "POST"
        ? {
            body: "demo",
            headers: {
              "content-length": String(length),
              "content-type": "application/octet-stream",
            },
          }
        : {};
    return handleFiles(
      new Request("https://app.test/files?" + query, { method, ...options }),
      params,
      user,
      (org, id) => org === "org_a" && id === project,
      () => ({ client, Bucket: "bucket" }),
    );
  }
  return { objects, call };
}

test("round trip with duplicate Unicode names, download as attachment and delete", async () => {
  const { objects, call } = fixture();
  const upload = await call("POST", "name=vidéo.mp4");
  assert.equal(upload.status, 201);
  const item = await upload.json();
  await call("POST", "name=vidéo.mp4");
  assert.equal(objects.size, 2);
  assert.ok(objects.has("orgs/org_a/projects/" + project + "/files/" + item.id));
  const page = await (await call("GET")).json();
  assert.deepEqual(page.files[0], item);
  const download = await call("GET", "id=" + item.id);
  assert.match(download.headers.get("Content-Disposition"), /^attachment/);
  assert.equal(await download.text(), "demo");
  assert.equal((await call("DELETE", "id=" + item.id)).status, 204);
  assert.equal((await call("GET", "id=" + item.id)).status, 404);
  assert.equal(objects.size, 1);
});
test("deny other tenants, unrelated projects and viewer writes", async () => {
  const { call, objects } = fixture();
  for (const method of ["POST", "GET", "DELETE"]) {
    assert.equal((await call(method, "", {})).status, 401);
    assert.equal((await call(method, "", { ...session, orgId: "org_b" })).status, 403);
    assert.equal(
      (await call(method, "", session, { org: "org_a", project: crypto.randomUUID() })).status,
      404,
    );
    assert.equal(
      (await call(method, "", { ...session, orgRole: "org:viewer" })).status,
      method === "GET" ? 200 : 403,
    );
  }
  assert.equal(objects.size, 0);
});
test("reject unsafe keys, traversal and oversized or mismatched bodies", async () => {
  const { call, objects } = fixture();
  for (const name of ["../foo", "a%5Cb", "a%00b", "%20", "a".repeat(241)])
    assert.equal((await call("POST", "name=" + name)).status, 400);
  assert.equal((await call("DELETE", "id=../x")).status, 400);
  for (const length of [1, 26 * 1024 * 1024])
    assert.equal((await call("POST", "name=x", session, undefined, length)).status, 413);
  assert.equal(objects.size, 0);
});
