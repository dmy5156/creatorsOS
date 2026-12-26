import { snapshot, download } from "./exports.mjs";
import { Queue, Worker, DelayedError, UnrecoverableError } from "bullmq";
import Redis from "ioredis";
import { access } from "./access.mjs";

const retention = 7 * 86400;
const ttl = { age: retention };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const fail = (status) => new Response(null, { status });
const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const cancelKey = (id) => "creators:cancel:" + id;

export function connect(url, worker = false) {
  if (!url) throw Error("REDIS_URL required");
  const connection = new Redis(url, {
    maxRetriesPerRequest: worker ? null : 1,
    connectTimeout: 3000,
    ...(worker ? {} : { commandTimeout: 4000 }),
  });
  connection.on("error", () => console.error("Redis connection unavailable"));
  return connection;
}
export function createQueue(connection, name = "creators-projects") {
  const queue = new Queue(name, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: ttl,
      removeOnFail: ttl,
    },
  });
  queue.on("error", () => console.error("Project queue unavailable"));
  return { queue, redis: connection };
}
let shared;
function getQueue() {
  return (shared ??= createQueue(connect(process.env.REDIS_URL)));
}

export async function jobs(request, { org, project }, session, owns, open = getQueue, store) {
  const write = request.method !== "GET";
  const status = access(session, org, write);
  if (status !== 200) return fail(status);
  if (!/^org_[a-zA-Z0-9_-]+$/.test(org) || !uuid.test(project)) return fail(404);
  const id = new URL(request.url).searchParams.get("id");
  if (id !== null && !uuid.test(id)) return fail(400);
  if (write && request.headers.get("x-creators-action") !== "jobs") return fail(403);
  try {
    if (!(await owns(org, project))) return fail(404);
    const { queue, redis } = open();
    const index = queue.name + ":" + org + ":" + project;
    async function find(key) {
      const job = await queue.getJob(key);
      return job?.data.org === org && job.data.project === project ? job : null;
    }
    async function describe(job) {
      const state = await job.getState();
      const canceled = job.returnvalue?.canceled || (await redis.exists(cancelKey(job.id)));
      return {
        id: job.id,
        kind: job.name,
        state: canceled ? "canceled" : state,
        progress: job.progress,
        attempts: job.attemptsMade,
        created: job.timestamp,
        result: state === "completed" && !canceled ? job.returnvalue : null,
      };
    }
    if (request.method === "POST") {
      const key = request.headers.get("idempotency-key");
      if (!uuid.test(key)) return fail(400);
      // Namespace client retries so another project cannot claim the same job.
      const jobId = project + "-" + key;
      if (await redis.exists(cancelKey(jobId))) return json({ id: key, state: "canceled" });
      const kind = request.headers.get("x-job-kind") ?? "inventory";
      if (!["render", "inventory"].includes(kind)) return fail(400);
      const prior = await find(jobId);
      if (prior) return prior.name === kind ? json({ id: key }, 202) : fail(409);
      if (kind === "render") await snapshot({ org, project }, key, store);
      // Index first so a failed second write never creates an invisible job.
      await redis.zadd(index, "NX", Date.now(), key);
      await redis.expire(index, retention);
      await queue.add(kind, { org, project, kind, id: key }, { jobId });
      return json({ id: key }, 202);
    }
    if (id !== null) {
      const job = await find(project + "-" + id);
      if (!job)
        return (await redis.exists(cancelKey(project + "-" + id)))
          ? json({ id, state: "canceled", progress: 0 })
          : fail(404);
      if (!write && new URL(request.url).searchParams.has("download")) {
        const info = await describe(job);
        if (job.name !== "render" || info.state !== "completed" || !uuid.test(info.result?.output))
          return fail(404);
        return await download({ org, project }, id, info.result, store);
      }
      if (request.method === "DELETE") {
        // Check BullMQ's terminal field and publish cancellation in one Redis operation.
        const accepted = await redis.eval(
          "if redis.call('hexists',KEYS[1],'finishedOn')==1 then return 0 end " +
            "redis.call('set',KEYS[2],'1','EX',ARGV[1]); return 1",
          2,
          queue.toKey(job.id),
          cancelKey(job.id),
          retention,
        );
        if (!accepted) return fail(409);
        // A locked job stays in BullMQ until its handler acknowledges the signal.
        if ((await job.getState()) !== "active") {
          try {
            await job.remove();
          } catch {
            if (!(await redis.exists(cancelKey(job.id)))) return fail(503);
          }
        }
        return json({ id, state: "canceled" }, 202);
      }
      return json({ ...(await describe(job)), id });
    }
    if (write) return fail(400);
    await redis.zremrangebyscore(index, 0, Date.now() - retention * 1000);
    const keys = await redis.zrevrange(index, 0, 49);
    const list = await Promise.all(
      keys.map(async (key) => {
        const job = await find(project + "-" + key);
        if (job) return { ...(await describe(job)), id: key };
        if (await redis.exists(cancelKey(project + "-" + key)))
          return { id: key, state: "canceled", progress: 0 };
      }),
    );
    return json(list.filter(Boolean));
  } catch (error) {
    return fail(error.name === "NoSuchKey" ? 404 : 503);
  }
}

function limit(value, fallback) {
  const n = Number(value ?? fallback);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw Error("Concurrency must be 1–100");
  return n;
}
export function startWorker(
  connection,
  processJob,
  {
    name = "creators-projects",
    concurrency = process.env.WORKER_CONCURRENCY,
    perOrg = process.env.ORG_CONCURRENCY,
  } = {},
) {
  const count = limit(perOrg, 1);
  const worker = new Worker(
    name,
    async (job, token) => {
      const canceled = () => connection.exists(cancelKey(job.id));
      if (await canceled()) return { canceled: true };
      const owner = crypto.randomUUID();
      let slot;
      for (let i = 0; i < count; i++) {
        const key = name + ":slot:" + job.data.org + ":" + i;
        if (await connection.set(key, owner, "PX", 30000, "NX")) {
          slot = key;
          break;
        }
      }
      if (!slot) {
        await job.moveToDelayed(Date.now() + 500, token);
        throw new DelayedError();
      }
      const controller = new AbortController();
      const guard = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call(";
      const timer = setInterval(async () => {
        try {
          if (
            (await canceled()) ||
            !(await connection.eval(guard + "'pexpire',KEYS[1],30000) end", 1, slot, owner))
          )
            controller.abort();
        } catch {
          controller.abort();
        }
      }, 1000);
      try {
        const progress = async (value) => {
          controller.signal.throwIfAborted();
          if (await canceled()) throw new UnrecoverableError("Canceled");
          await job.updateProgress(value);
        };
        await progress(1);
        const result = await processJob(job.data, progress, controller.signal);
        await progress(100);
        return result;
      } catch (error) {
        if (await canceled()) return { canceled: true };
        throw error;
      } finally {
        clearInterval(timer);
        await connection.eval(guard + "'del',KEYS[1]) end", 1, slot, owner);
      }
    },
    { connection, concurrency: limit(concurrency, 4) },
  );
  worker.on("error", () => console.error("Worker connection error"));
  return worker;
}
