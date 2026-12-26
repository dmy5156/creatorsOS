"use client";
import { useState, useEffect, useRef } from "react";

export default function Jobs({ url, editable }) {
  const [open, toggle] = useState(false);
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const retry = useRef({});
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let timer;
    async function poll() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw Error();
        setRows(await response.json());
      } catch {
        if (!controller.signal.aborted) setError("Unable to load jobs.");
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2500);
    }
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [open, url, revision]);
  async function submit(id, kind = "inventory") {
    setBusy(true);
    setError("");
    try {
      if (!id) retry.current[kind] ??= crypto.randomUUID();
      const response = await fetch(id ? url + "?id=" + id : url, {
        method: id ? "DELETE" : "POST",
        headers: {
          "x-creators-action": "jobs",
          ...(!id && { "x-job-kind": kind, "idempotency-key": retry.current[kind] }),
        },
      });
      if (response.status === 404 && !id && kind === "render")
        return setError("Save a composition in Studio first.");
      if (!response.ok) throw Error();
      if (!id) retry.current[kind] = null;
      refresh((n) => n + 1);
    } catch {
      setError("Job request failed. Refresh or retry.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>Background jobs</summary>
      {editable && (
        <button disabled={busy} onClick={() => submit()}>
          Check file usage
        </button>
      )}
      {editable && (
        <button disabled={busy} onClick={() => submit(null, "render")}>
          Render saved MP4
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {rows.map((row) => (
        <div key={row.id}>
          {row.kind === "render" ? "MP4 render" : "File usage"} · {row.state}{" "}
          {row.created && new Date(row.created).toLocaleString()}
          {row.state === "active" && <progress value={row.progress} max="100" />}
          {row.result?.output && (
            <a href={url + "?id=" + row.id + "&download=1"} download>
              {" "}
              Download MP4
            </a>
          )}
          {row.result && !row.result.output && (
            <span>
              {" "}
              · {row.result.files} files · {row.result.bytes.toLocaleString()} bytes
            </span>
          )}
          {editable && !["failed", "completed", "canceled"].includes(row.state) && (
            <button disabled={busy} onClick={() => submit(row.id)}>
              Cancel
            </button>
          )}
          {editable && row.state === "failed" && (
            <button disabled={busy} onClick={() => submit(null, row.kind)}>
              Retry
            </button>
          )}
        </div>
      ))}
    </details>
  );
}
