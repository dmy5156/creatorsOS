import { createRenderJob, executeRenderJob } from "@hyperframes/producer";
import { execFileSync } from "node:child_process";

const job = createRenderJob({ fps: 30, quality: "standard", format: "mp4", workers: 1 });
await executeRenderJob(job, "/tmp/input", "/tmp/video.mp4");
const info = JSON.parse(
  execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=codec_name,width,height:format=duration",
      "-of",
      "json",
      "/tmp/video.mp4",
    ],
    { encoding: "utf8", timeout: 15000 },
  ),
);
const video = info.streams[0];
if (
  video?.codec_name !== "h264" ||
  !(Number(info.format.duration) > 0 && Number(info.format.duration) <= 121)
)
  throw Error("Invalid export");
