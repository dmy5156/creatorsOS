"use client";
import { useState } from "react";

export default function Files({ url, editable }) {
  const [page, setPage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function update(file, id, more = false) {
    setBusy(true);
    setError("");
    try {
      if (file || id) {
        const response = file
          ? await fetch(url + "?name=" + encodeURIComponent(file.name), {
              method: "POST",
              headers: { "Content-Type": "application/octet-stream" },
              body: file,
            })
          : await fetch(url + "?id=" + id, { method: "DELETE" });
        if (!response.ok)
          throw new Error(
            response.status === 413 ? "Maximum upload size is 25 MiB." : "File change failed.",
          );
      }
      const response = await fetch(
        url + (more ? "?cursor=" + encodeURIComponent(page.cursor) : ""),
      );
      if (!response.ok) throw new Error("Could not load files.");
      const next = await response.json();
      if (more) next.files = [...page.files, ...next.files];
      setPage(next);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !page && !busy) update();
      }}
    >
      <summary>Files</summary>
      {editable && (
        <label>
          Upload (25 MiB max){" "}
          <input
            type="file"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files[0];
              e.target.value = "";
              if (file) update(file);
            }}
          />
        </label>
      )}
      {page?.files.map((file) => (
        <div key={file.id}>
          <a href={url + "?id=" + file.id} download>
            {file.name}
          </a>{" "}
          · {file.size.toLocaleString()} bytes
          {editable && (
            <button
              disabled={busy}
              onClick={() => {
                if (confirm("Delete " + file.name + " permanently?")) update(null, file.id);
              }}
            >
              Delete
            </button>
          )}
        </div>
      ))}
      {page?.cursor && (
        <button disabled={busy} onClick={() => update(null, null, true)}>
          Load more
        </button>
      )}
      {busy && <p role="status">Updating files…</p>}
      {error && <p role="alert">{error}</p>}
      {!busy && !error && page?.files.length === 0 && <p>No files yet.</p>}
      <button disabled={busy} onClick={() => update()}>
        Refresh
      </button>
    </details>
  );
}
