"use client";
import { useState, useEffect, useMemo, useRef } from "react";
import DOMPurify from "dompurify";
import { timing, mediaType, resolveAsset } from "./timing.mjs";

const selector = ".clip,[data-start][data-duration]";
const type = { image: "img", video: "video", audio: "audio" };
const round = (n) => Math.round(n * 100) / 100;

function parse(source) {
  const doc = document.implementation.createHTMLDocument("");
  doc.documentElement.innerHTML = source;
  return doc;
}
function preview(source) {
  const html = DOMPurify.sanitize(source, {
    WHOLE_DOCUMENT: true,
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "meta",
      "base",
      "link",
      "form",
      "iframe",
      "object",
      "embed",
      "a",
      "template",
      "input",
      "button",
    ],
    FORBID_ATTR: [
      "srcset",
      "ping",
      "action",
      "autoplay",
      "controls",
      "poster",
      "href",
      "target",
      "is",
    ],
  });
  const doc = parse(html);
  for (const el of doc.querySelectorAll("[src]")) {
    const src = el.getAttribute("src");
    if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(src)) continue;
    el.dataset.cloudSrc = src;
    el.removeAttribute("src");
  }
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob:; base-uri 'none'; form-action 'none'"><style>body{margin:0;overflow:hidden}.clip{touch-action:none}</style>` +
    doc.documentElement.innerHTML
  );
}

function Stage({ source, url, files, time, playing, selected, choose, move }) {
  const frame = useRef(null);
  const [ready, loaded] = useState(0);
  const [warning, warn] = useState("");
  const events = useRef({});
  const cache = useRef(new Map());
  useEffect(() => {
    const blobs = cache.current;
    return () => {
      for (const blob of blobs.values())
        blob.then((src) => URL.revokeObjectURL(src)).catch(() => {});
      blobs.clear();
    };
  }, [url, files]);
  events.current = { choose, move };
  const html = useMemo(() => preview(source), [source]);
  useEffect(() => {
    const doc = frame.current.contentDocument;
    if (!doc || !ready) return;
    const clips = [...doc.querySelectorAll(selector)];
    function drag(e) {
      const el = e.target.closest(selector);
      if (!el) return;
      const index = clips.indexOf(el);
      events.current.choose(index);
      if (!events.current.move) return;
      e.preventDefault();
      const origin = [e.clientX, e.clientY];
      const rect = el.getBoundingClientRect();
      const resize = e.clientX > rect.right - 14;
      const width = (x) => Math.max(10, rect.width + x - origin[0]);
      const parent = el.offsetParent || doc.documentElement;
      const offset = [el.offsetLeft, el.offsetTop];
      el.setPointerCapture(e.pointerId);
      el.onpointermove = (p) => {
        if (resize) {
          el.style.width = width(p.clientX) + "px";
          return;
        }
        el.style.translate = p.clientX - origin[0] + "px " + (p.clientY - origin[1]) + "px";
      };
      el.onpointerup = (p) => {
        el.onpointermove = null;
        el.onpointerup = null;
        el.style.translate = "";
        if (Math.hypot(p.clientX - origin[0], p.clientY - origin[1]) < 3) return;
        if (resize)
          return events.current.move?.(
            index,
            0,
            0,
            round((width(p.clientX) * 100) / parent.clientWidth),
          );
        events.current.move?.(
          index,
          round(((offset[0] + p.clientX - origin[0]) * 100) / parent.clientWidth),
          round(((offset[1] + p.clientY - origin[1]) * 100) / parent.clientHeight),
        );
      };
    }
    doc.addEventListener("pointerdown", drag);
    return () => doc.removeEventListener("pointerdown", drag);
  }, [ready]);
  useEffect(() => {
    const doc = frame.current.contentDocument;
    if (!doc || !ready || !files) return;
    const controller = new AbortController();
    const blobs = cache.current;
    warn("");
    for (const el of doc.querySelectorAll(
      "img[data-cloud-src],video[data-cloud-src],audio[data-cloud-src],source[data-cloud-src]",
    )) {
      const file = resolveAsset(el.dataset.cloudSrc, files);
      if (!file || !mediaType(file.name)) {
        warn("Missing or ambiguous media. Add the project file again.");
        continue;
      }
      if (!blobs.has(file.id))
        blobs.set(
          file.id,
          fetch(url + "/files?id=" + encodeURIComponent(file.id)).then(async (r) => {
            if (!r.ok) throw Error();
            const bytes = await r.blob();

            return URL.createObjectURL(bytes.slice(0, bytes.size, mediaType(file.name)));
          }),
        );
      blobs
        .get(file.id)
        .then((src) => {
          if (controller.signal.aborted) return;
          el.src = src;
          if (el.tagName === "SOURCE") el.parentElement.load();
        })
        .catch(() => {
          if (!controller.signal.aborted) warn("Media unavailable. Refresh project files.");
        });
    }
    return () => {
      controller.abort();
    };
  }, [ready, url, files]);
  useEffect(() => {
    const doc = frame.current.contentDocument;
    if (!doc) return;
    const clips = [...doc.querySelectorAll(selector)];
    clips.forEach((el, i) => {
      const { start, end } = timing(el);
      if (time < start || time >= end) el.style.setProperty("visibility", "hidden", "important");
      else el.style.removeProperty("visibility");
      el.style.outline = i === selected && !playing ? "2px solid #19cbb0" : "";
    });
    for (const animation of doc.getAnimations()) {
      animation.pause();
      const clip = animation.effect?.target?.closest(selector);
      animation.currentTime = (time - (clip ? timing(clip).start : 0)) * 1000;
    }
    for (const media of doc.querySelectorAll("audio,video")) {
      const clip = media.closest(selector);
      const { start, end } = clip ? timing(clip) : { start: 0, end: Infinity };
      const local = time - start + (Number(media.dataset.mediaStart) || 0);
      if (!playing || time < start || time >= end || local >= media.duration) media.pause();
      if (media.readyState && Math.abs(media.currentTime - local) > (playing ? 0.2 : 0.02))
        media.currentTime = Math.max(0, Math.min(local, media.duration));
      if (playing && time >= start && time < end && local < media.duration && media.paused)
        media.play().catch(() => warn("Playback blocked or unsupported media."));
    }
  }, [time, playing, ready, selected]);
  return (
    <div>
      <iframe
        title="Composition preview"
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        srcDoc={html}
        onLoad={() => loaded((n) => n + 1)}
        ref={frame}
      />
      {warning && <p role="alert">{warning}</p>}
    </div>
  );
}

export default function Visual({ source, change, url, editable, children }) {
  const [code, showCode] = useState(false);
  const [files, setFiles] = useState(null);
  const [error, setError] = useState("");
  const [selected, choose] = useState(0);
  const [time, seek] = useState(0);
  const clock = useRef(time);
  clock.current = time;
  const [playing, play] = useState(false);
  const [refresh, reload] = useState(0);
  const [history, setHistory] = useState({ past: [], future: [] });
  const doc = useMemo(() => parse(source), [source]);
  const clips = useMemo(() => Array.from(doc.querySelectorAll(selector)), [doc]);
  const current = clips[selected];
  const length = clips.reduce((max, el) => Math.max(max, timing(el).end), 1);
  useEffect(() => {
    const controller = new AbortController();
    async function list() {
      let cursor;
      const items = [];
      do {
        const response = await fetch(
          url + "/files" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
          { signal: controller.signal },
        );
        if (!response.ok) throw Error();
        const page = await response.json();
        items.push(...page.files);
        cursor = page.cursor;
      } while (cursor);
      setFiles(items.filter((f) => mediaType(f.name)));
      setError("");
    }
    list().catch(() => {
      if (!controller.signal.aborted) setError("Unable to load project files.");
    });
    return () => controller.abort();
  }, [url, refresh]);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now(),
      id;
    let now = clock.current;
    function tick(stamp) {
      now += Math.max(0, stamp - last) / 1000;
      last = stamp;
      seek(Math.min(length, now));
      if (now >= length) play(false);
      else id = requestAnimationFrame(tick);
    }
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, length]);
  function commit() {
    play(false);
    setHistory({ past: [...history.past.slice(-19), source], future: [] });
    change("<!doctype html>\n" + doc.documentElement.outerHTML);
  }
  const [uploading, setUploading] = useState(false);
  async function upload(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (!mediaType(file.name) || !file.size || file.size > 25 * 1024 * 1024)
      return setError("Choose a supported media file up to 25 MiB.");
    setUploading(true);
    try {
      const result = await fetch(url + "/files?name=" + encodeURIComponent(file.name), {
        method: "POST",
        body: file,
        headers: { "Content-Type": "application/octet-stream" },
      });
      if (!result.ok) throw Error();
      reload((n) => n + 1);
    } catch {
      setError("Upload failed. Please retry.");
    } finally {
      setUploading(false);
    }
  }
  function add(file) {
    const el = doc.createElement(file ? type[mediaType(file.name).split("/")[0]] : "div");
    el.className = "clip";
    el.id = "clip-" + crypto.randomUUID();
    el.dataset.start = String(time >= length ? 0 : round(time));
    el.dataset.duration = "5";
    el.dataset.trackIndex = String(clips.length);
    el.style.cssText =
      "position:absolute;left:10%;top:20%;width:60%;font: bold 40px sans-serif;color:#153b37";
    if (file) {
      el.setAttribute("src", "assets/" + file.id);
      el.dataset.label = file.name;
    } else el.textContent = "Your title";
    doc.body.append(el);
    choose(clips.length);
    seek(+el.dataset.start);
    commit();
  }
  function update(el, props) {
    Object.assign(el.style, props);
    commit();
  }
  function select(i) {
    choose(i);
    play(false);
    seek(timing(clips[i]).start);
  }
  return (
    <>
      <div className="tools">
        <button onClick={() => showCode(!code)}>{code ? "Visual editor" : "Edit source"}</button>
        {editable && !code && (
          <>
            <button onClick={() => add(null)}>+ Text</button>
            <button
              disabled={!history.past.length}
              onClick={() => {
                change(history.past.at(-1));
                setHistory({
                  past: history.past.slice(0, -1),
                  future: [source, ...history.future],
                });
              }}
            >
              Undo
            </button>
            <button
              disabled={!history.future.length}
              onClick={() => {
                change(history.future[0]);
                setHistory({ past: [...history.past, source], future: history.future.slice(1) });
              }}
            >
              Redo
            </button>
          </>
        )}
      </div>
      <div className={code ? "panes" : "visual"}>
        {code ? (
          children
        ) : (
          <aside>
            <strong>Project media</strong>{" "}
            <button onClick={() => reload(refresh + 1)}>Refresh</button>
            {editable && (
              <label>
                {uploading ? "Uploading…" : "Upload media"}
                <input
                  type="file"
                  disabled={uploading}
                  accept=".jpg,.jpeg,.png,.gif,.webp,.mp4,.webm,.mp3,.wav,.ogg,.m4a"
                  onChange={upload}
                />
              </label>
            )}
            {error && <p role="alert">{error}</p>}
            {!files?.length && <p>No project media yet.</p>}
            {files?.map((f) => (
              <button key={f.id} disabled={!editable} onClick={() => add(f)}>
                + {f.name}
              </button>
            ))}
            {current && (
              <fieldset disabled={!editable}>
                <legend>Clip {selected + 1}</legend>
                {!current.children.length &&
                  !["IMG", "AUDIO", "VIDEO"].includes(current.tagName) && (
                    <label>
                      Text
                      <textarea
                        value={current.textContent}
                        onChange={(e) => {
                          current.textContent = e.target.value;
                          commit();
                        }}
                      />
                    </label>
                  )}
                {["start", "duration"].map((key) => (
                  <label key={key}>
                    {key} (s)
                    <input
                      type="number"
                      min={key === "start" ? 0 : 0.1}
                      step=".1"
                      value={timing(current)[key]}
                      onChange={(e) => {
                        current.dataset[key] = String(
                          Math.max(key === "start" ? 0 : 0.1, +e.target.value),
                        );
                        seek(timing(current).start);
                        commit();
                      }}
                    />
                  </label>
                ))}
                {current.tagName !== "AUDIO" && (
                  <>
                    <label>
                      Entrance
                      <select
                        value={current.dataset.entrance || ""}
                        onChange={(e) => {
                          const name = e.target.value;
                          if (name && !doc.getElementById("creator-motion")) {
                            const style = doc.createElement("style");
                            style.id = "creator-motion";
                            style.textContent =
                              "@keyframes creatorFade{from{opacity:0}} @keyframes creatorRise{from{opacity:0;translate:0 48px}} @keyframes creatorZoom{from{opacity:0;scale:.75}}";
                            doc.head.append(style);
                          }
                          current.dataset.entrance = name;
                          update(current, { animation: name ? name + " 0.65s ease-out both" : "" });
                        }}
                      >
                        <option value="">None</option>
                        <option value="creatorFade">Fade</option>
                        <option value="creatorRise">Rise</option>
                        <option value="creatorZoom">Zoom</option>
                      </select>
                    </label>
                    {["left", "top", "width", "fontSize", "color", "backgroundColor"].map((key) => (
                      <label key={key}>
                        {key}
                        <input
                          key={selected + ":" + key + current.style[key]}
                          defaultValue={current.style[key]}
                          onBlur={(e) => {
                            if (e.target.value !== current.style[key])
                              update(current, { [key]: e.target.value });
                          }}
                        />
                      </label>
                    ))}
                    <button
                      onClick={() =>
                        update(current, {
                          zIndex: String(
                            Math.max(0, ...clips.map((c) => Number(c.style.zIndex) || 0)) + 1,
                          ),
                        })
                      }
                    >
                      Bring forward
                    </button>
                  </>
                )}
                <button
                  onClick={() => {
                    current.remove();
                    choose(0);
                    seek(0);
                    commit();
                  }}
                >
                  Delete clip
                </button>
              </fieldset>
            )}
          </aside>
        )}
        <Stage
          {...{ source, url, files, time, playing, selected, choose }}
          move={
            editable && !code
              ? (i, x, y, width) =>
                  update(
                    clips[i],
                    width
                      ? { width: width + "%" }
                      : { position: "absolute", left: x + "%", top: y + "%" },
                  )
              : null
          }
        />
      </div>
      <section className="timeline">
        <div className="tools">
          <button
            onClick={() => {
              if (time >= length) seek(0);
              play(!playing);
            }}
          >
            {playing ? "Pause" : "Play"}
          </button>
          <output>
            {time.toFixed(2)} / {length.toFixed(2)} s
          </output>
          <input
            type="range"
            aria-label="Playhead"
            min="0"
            max={length}
            step=".01"
            value={time}
            onChange={(e) => {
              play(false);
              seek(+e.target.value);
            }}
          />
        </div>
        <div className="tracks">
          <i style={{ left: (time / length) * 100 + "%" }} />
          {clips.map((el, i) => {
            const { start, duration } = timing(el);
            return (
              <div key={i}>
                <button
                  aria-pressed={selected === i}
                  style={{
                    marginLeft: (start / length) * 100 + "%",
                    width: (duration / length) * 100 + "%",
                  }}
                  onClick={() => select(i)}
                  onPointerDown={(e) => {
                    if (!editable || code) return;
                    const node = e.currentTarget,
                      x = e.clientX,
                      width = node.parentElement.clientWidth;
                    const trim = e.clientX > node.getBoundingClientRect().right - 12;
                    node.setPointerCapture(e.pointerId);
                    node.onpointermove = (p) => {
                      node.style.transform = trim ? "" : "translateX(" + (p.clientX - x) + "px)";
                    };
                    node.onpointerup = (p) => {
                      node.onpointermove = null;
                      node.onpointerup = null;
                      node.style.transform = "";
                      if (Math.abs(p.clientX - x) < 3) return;
                      const delta = ((p.clientX - x) * length) / width;
                      if (trim)
                        el.dataset.duration = String(Math.max(0.1, round(duration + delta)));
                      else el.dataset.start = String(Math.max(0, round(start + delta)));
                      select(i);
                      commit();
                    };
                  }}
                >
                  {el.dataset.label || el.textContent.trim().slice(0, 32) || el.tagName} ·{" "}
                  {duration}s
                </button>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
