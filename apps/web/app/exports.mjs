import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { storage } from "./storage.mjs";

export function projectRoot({ org, project }) {
  return "orgs/" + org + "/projects/" + project + "/";
}
export async function snapshot(params, id, store = storage()) {
  const { client, Bucket } = store;
  const root = projectRoot(params);
  const input = await client.send(
    new GetObjectCommand({ Bucket, Key: root + "studio/index.html" }),
  );
  const Body = await input.Body.transformToByteArray();
  try {
    await client.send(
      new PutObjectCommand({
        Bucket,
        Key: root + "exports/" + id + "/source.html",
        Body,
        IfNoneMatch: "*",
        ContentType: "text/plain",
      }),
    );
  } catch (e) {
    if (e.$metadata?.httpStatusCode !== 412) throw e;
  }
}
export async function download(params, id, result, store = storage()) {
  const { client, Bucket } = store;
  const output = await client.send(
    new GetObjectCommand({
      Bucket,
      Key: projectRoot(params) + "exports/" + id + "/" + result.output + ".mp4",
    }),
  );
  return new Response(output.Body.transformToWebStream(), {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Disposition": 'attachment; filename="creators-' + id + '.mp4"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
