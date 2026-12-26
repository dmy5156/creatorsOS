import test from "node:test";
import assert from "node:assert/strict";
import { timing, mediaType, resolveAsset } from "../app/timing.mjs";

test("calculate clip bounds from HTML seconds and handle invalid timing", () => {
  assert.deepEqual(timing({ dataset: { start: "1.5", duration: "2" } }), {
    start: 1.5,
    duration: 2,
    end: 3.5,
  });
  assert.deepEqual(timing({ dataset: { start: "-1", duration: "Infinity" } }), {
    start: 0,
    duration: 5,
    end: 5,
  });
  assert.equal(timing({ dataset: { duration: "-3" } }).duration, 0.1);
});
test("resolve only current project files, rejecting ambiguous names", () => {
  const files = [
    { name: "logo.png", id: "a" },
    { name: "logo.png", id: "b" },
    { name: "clip.mp4", id: "c" },
  ];
  assert.equal(resolveAsset("assets/b", files), files[1]);
  assert.equal(resolveAsset("./assets/clip.mp4", files), files[2]);
  for (const ref of [
    "assets/logo.png",
    "assets/other",
    "../logo.png",
    "https://example.com/clip.mp4",
  ])
    assert.equal(resolveAsset(ref, files), null);
});
test("support raster images, audio and video, exclude active formats", () => {
  assert.equal(mediaType("x.JPG"), "image/jpeg");
  assert.equal(mediaType("x.webm"), "video/webm");
  assert.equal(mediaType("x.wav"), "audio/wav");
  for (const name of ["x.svg", "index.html", "constructor", "__proto__"])
    assert.equal(mediaType(name), null);
});
