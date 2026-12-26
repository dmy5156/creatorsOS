"use client";
import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { SourceEditor } from "../../../packages/studio/src/components/editor/SourceEditor";

function preview(source) {
  const safe = DOMPurify.sanitize(source, {
    WHOLE_DOCUMENT: true,
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["meta", "base", "link", "form", "iframe", "object", "embed", "a"],
    FORBID_ATTR: ["srcset", "ping", "action", "formaction"],
  });
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">` +
    safe
  );
}

export default function Studio({ project, url, editable, close }) {
  const [doc, setDoc] = useState(null);
  const [source, setSource] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [frame, setFrame] = useState("");
  const dirty = doc && doc.source !== source;
  const endpoint = url + "/composition";
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const data = await response.json();
        const initial = data.source ?? "";
        setSource(initial);
        setDoc({ ...data, source: initial });
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage("Unable to open this workspace project.");
      });
    return () => controller.abort();
  }, [endpoint]);
  useEffect(() => {
    const timer = setTimeout(() => setFrame(preview(source)), 300);
    return () => clearTimeout(timer);
  }, [source]);
  useEffect(() => {
    if (!dirty) return;
    function warn(event) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  async function save() {
    setBusy(true);
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        headers: { "If-Match": doc.version, "Content-Type": "text/plain;charset=UTF-8" },
        body: source,
      });
      if (response.status === 409)
        return setMessage("Another editor saved first. Download your draft before reopening.");
      if (!response.ok) throw Error();
      setDoc({ source, version: (await response.json()).version });
      setMessage("Saved to R2");
    } catch {
      setMessage("Save failed. Your draft is still open.");
    } finally {
      setBusy(false);
    }
  }
  async function importHtml() {
    setBusy(true);
    try {
      const response = await fetch(url + "/files?id=" + asset);
      if (!response.ok) throw Error();
      setSource(await response.text());
      setMessage("");
    } catch {
      setMessage("Could not import this file.");
    } finally {
      setBusy(false);
    }
  }
  const [assets, setAssets] = useState([]);
  const [asset, setAsset] = useState("");
  async function list() {
    try {
      const response = await fetch(url + "/files");
      if (!response.ok) throw Error();
      const files = (await response.json()).files.filter(
        (f) => /\.html?$/i.test(f.name) && f.size <= 1048576,
      );
      setAssets(files);
      setAsset(files[0]?.id ?? "");
      if (!files.length) setMessage("Upload an HTML file under Files or type HTML directly.");
    } catch {
      setMessage("Could not list project files.");
    }
  }
  return (
    <section className="studio">
      <button
        disabled={busy}
        onClick={() => {
          if (!dirty || confirm("Discard unsaved changes?")) close();
        }}
      >
        ← Projects
      </button>
      <h1>{project.title}</h1>
      {doc && (
        <>
          <div className="tools">
            <strong>Studio · index.html</strong>
            {editable ? (
              <>
                <button disabled={busy} onClick={list}>
                  Browse HTML
                </button>
                {asset && (
                  <>
                    <select
                      aria-label="Project HTML"
                      value={asset}
                      onChange={(e) => setAsset(e.target.value)}
                    >
                      {assets.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                    <button
                      disabled={busy}
                      onClick={() => {
                        if (!dirty || confirm("Replace draft?")) importHtml();
                      }}
                    >
                      Import
                    </button>
                  </>
                )}
                <button
                  disabled={busy || !dirty || !source || new Blob([source]).size > 1048576}
                  onClick={save}
                >
                  Save
                </button>
              </>
            ) : (
              <span>Read only</span>
            )}
            <button
              onClick={() => {
                const a = document.createElement("a");
                a.href = URL.createObjectURL(new Blob([source], { type: "text/plain" }));
                a.download = "index.html";
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
              }}
            >
              Download
            </button>
          </div>
          <p>
            {dirty ? "Unsaved · " : ""}1 MiB max · Static preview with scripts and external
            resources blocked
          </p>
          <div className="panes">
            <div className="code">
              <SourceEditor
                filePath="index.html"
                content={source}
                readOnly={!editable || busy}
                onChange={(value) => {
                  setSource(value);
                  setMessage("");
                }}
              />
            </div>
            <iframe
              title="Composition preview"
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={frame}
            />
          </div>
        </>
      )}
      <p role="status">{message || (!doc ? "Loading…" : busy ? "Working…" : "")}</p>
    </section>
  );
}
