import test from "node:test";
import assert from "node:assert/strict";
import { composition } from "../app/storage.mjs";

const params = { org: "org_demo", project: crypto.randomUUID() };
const member = { userId: "u", orgId: params.org, orgRole: "org:member" };
function fixture() {
  let source = null;
  let version = 0;
  const client = {
    async send({ input }) {
      assert.equal(input.Key, "orgs/org_demo/projects/" + params.project + "/studio/index.html");
      const ETag = '"' + version + '"';
      if (!input.Body) {
        if (!version) throw Object.assign(Error(), { name: "NoSuchKey" });
        return { Body: { transformToString: () => source }, ETag };
      }
      if (version ? input.IfMatch !== ETag : input.IfNoneMatch !== "*")
        throw Object.assign(Error(), { $metadata: { httpStatusCode: 412 } });
      source = input.Body.toString();
      return { ETag: '"' + ++version + '"' };
    },
  };
  return (body, tag, user = member, owns = () => true) =>
    composition(
      new Request(
        "https://example.com/",
        body
          ? {
              method: "PUT",
              body,
              headers: {
                "content-type": "text/plain;charset=UTF-8",
                "content-length": String(Buffer.byteLength(body)),
                "if-match": tag,
              },
            }
          : {},
      ),
      params,
      user,
      owns,
      () => ({ client, Bucket: "private" }),
    );
}
test("conditional create, reopen and save preserve winning edits", async () => {
  const call = fixture();
  assert.deepEqual(await (await call()).json(), { source: null, version: "new" });
  const v1 = await (await call("first", "new")).json();
  assert.equal((await call("overwrite", "new")).status, 409);
  assert.equal((await call("second", v1.version)).status, 200);
  assert.equal((await call("stale", v1.version)).status, 409);
  assert.equal((await (await call()).json()).source, "second");
});
test("workspace and project boundaries, viewers and size limit", async () => {
  const call = fixture();
  const viewer = { ...member, orgRole: "org:viewer" };
  assert.equal((await call(null, null, viewer)).status, 200);
  assert.equal((await call("save", "new", viewer)).status, 403);
  assert.equal((await call(null, null, { ...member, orgId: "org_other" })).status, 403);
  assert.equal((await call("save", "new", member, () => false)).status, 404);
  assert.equal((await call("save", "*")).status, 428);
  assert.equal((await call("x".repeat(1048577), "new")).status, 413);
});
