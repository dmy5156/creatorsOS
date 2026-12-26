export function timing(el) {
  const start = Math.max(0, Number.isFinite(+el.dataset.start) ? +el.dataset.start : 0);
  const duration = Math.max(0.1, Number.isFinite(+el.dataset.duration) ? +el.dataset.duration : 5);
  return { start, duration, end: start + duration };
}
export function mediaType(name) {
  return (
    {
      __proto__: null,
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      gif: "image/gif",
      webp: "image/webp",
      mp4: "video/mp4",
      webm: "video/webm",
      mp3: "audio/mpeg",
      wav: "audio/wav",
      ogg: "audio/ogg",
      m4a: "audio/mp4",
    }[name.split(".").pop().toLowerCase()] ?? null
  );
}
export function resolveAsset(path, files) {
  const ref = path.replace(/^\.\//, "").replace(/^assets\//, "");
  const exact = files.find((file) => file.id === ref);
  if (exact) return exact;
  const matches = files.filter((file) => file.name === ref);
  return matches.length === 1 ? matches[0] : null;
}
