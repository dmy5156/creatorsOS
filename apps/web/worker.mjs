import { render } from "./render.mjs";
import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { UnrecoverableError } from "bullmq";
import { connect, startWorker } from "./app/queue.mjs";
import { storage } from "./app/storage.mjs";
import { ownsProject } from "./app/ownership.mjs";

const store = storage();
if (!store || !process.env.DATABASE_URL)
  throw Error("Configure database and R2 before starting the worker");
const connection = connect(process.env.REDIS_URL, true);
const worker = startWorker(connection, async (data, progress, signal) => {
  const { org, project } = data;
  if (!(await ownsProject(org, project))) throw new UnrecoverableError("Project unavailable");
  await progress(10);
  if (data.kind === "render") return render(data, progress, signal, store);
  let files = 0,
    bytes = 0,
    cursor;
  do {
    const page = await store.client.send(
      new ListObjectsV2Command({
        Bucket: store.Bucket,
        Prefix: "orgs/" + org + "/projects/" + project + "/files/",
        ContinuationToken: cursor,
      }),
      { abortSignal: signal },
    );
    for (const item of page.Contents ?? []) {
      files++;
      bytes += item.Size;
    }
    cursor = page.NextContinuationToken;
    await progress(cursor ? 50 : 95);
  } while (cursor);
  return { files, bytes };
});
async function stop() {
  await worker.close();
  connection.disconnect();
  store.client.destroy();
  process.exit(0);
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
