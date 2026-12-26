import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { jobs, connect, createQueue, startWorker } from "../app/queue.mjs";

const url = process.env.TEST_REDIS_URL;
const team = { org: "org_a", project: crypto.randomUUID() };
const other = { org: "org_b", project: crypto.randomUUID() };
const member = { userId: "u", orgId: team.org, orgRole: "org:member" };
function request(method, key, id) {
  return new Request("http://localhost/jobs" + (id ? "?id=" + id : ""), {
    method,
    headers: { "x-creators-action": "jobs", "idempotency-key": key },
  });
}
test("deny foreign teams, viewer writes and unowned projects before Redis", async () => {
  const post = request("POST", crypto.randomUUID());
  assert.equal((await jobs(post, other, member)).status, 403);
  assert.equal((await jobs(post, team, { ...member, orgRole: "org:viewer" })).status, 403);
  assert.equal((await jobs(post, team, member, () => false)).status, 404);
});

test("Redis job lifecycle across workers", { skip: !url, timeout: 30000 }, async (t) => {
  const name = "test-" + crypto.randomUUID();
  const redis = connect(url);
  const { queue } = createQueue(redis, name);
  const workers = [];
  const connections = [];
  t.after(async () => {
    await Promise.all(workers.map((w) => w.close()));
    await queue.obliterate({ force: true });
    await queue.close();
    for (const c of [redis, ...connections]) c.disconnect();
  });
  async function call(method, params, id) {
    const r = await jobs(
      request(method, id, method === "POST" ? null : id),
      params,
      { ...member, orgId: params.org },
      () => true,
      () => ({ queue, redis }),
    );
    assert.ok(r.ok, "HTTP " + r.status);
    return r.json();
  }
  async function until(check) {
    for (let i = 0; i < 200; i++) {
      if (await check()) return;
      await wait(50);
    }
    assert.fail("timed out");
  }
  const pending = crypto.randomUUID();
  await call("POST", team, pending);
  await call("DELETE", team, pending);
  assert.equal((await call("GET", team, pending)).state, "canceled");
  assert.equal((await call("GET", team))[0].state, "canceled");
  const key = crypto.randomUUID();
  await call("POST", team, key);
  await call("POST", team, key);
  assert.equal((await call("GET", team)).length, 2);
  assert.deepEqual(await call("GET", other), []);
  assert.equal(
    (
      await jobs(
        request("GET", null, key),
        other,
        { ...member, orgId: other.org },
        () => true,
        () => ({ queue, redis }),
      )
    ).status,
    404,
  );
  let aborted = false,
    active = 0,
    peak = 0,
    attempts = 0,
    parallel = false;
  async function processJob({ org }, progress, signal) {
    if (org === other.org) {
      parallel = active > 0;
      if (++attempts === 1) throw Error("transient");
      return { files: 2, bytes: 7 };
    }
    active++;
    peak = Math.max(peak, active);
    try {
      await progress(42);
      if (!aborted) {
        try {
          await wait(8000, null, { signal });
        } catch {
          aborted = true;
          signal.throwIfAborted();
        }
      }
      return { files: 1, bytes: 5 };
    } finally {
      active--;
    }
  }
  for (let i = 0; i < 2; i++) {
    const connection = connect(url, true);
    connections.push(connection);
    workers.push(startWorker(connection, processJob, { name, concurrency: 2, perOrg: 1 }));
  }
  await until(async () => (await call("GET", team, key)).progress === 42);
  const second = crypto.randomUUID();
  await call("POST", team, second);
  await call("POST", other, key);
  await until(() => attempts === 1);
  assert.equal(parallel, true);
  await call("DELETE", team, key);
  await until(() => aborted);
  await until(async () => (await call("GET", team, second)).state === "completed");
  await until(async () => (await call("GET", other, key)).state === "completed");
  assert.equal(peak, 1);
  assert.equal(attempts, 2);
  assert.equal((await call("GET", team, key)).state, "canceled");
  assert.equal((await call("GET", other, key)).progress, 100);
  assert.equal(
    (
      await jobs(
        request("DELETE", null, second),
        team,
        member,
        () => true,
        () => ({ queue, redis }),
      )
    ).status,
    409,
  );
});
