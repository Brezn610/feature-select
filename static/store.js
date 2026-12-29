"use strict";

// Remembers what is on screen in this browser (Label draft, Frames position and unsaved boxes),
// so switching between Label and Frames, or reloading, keeps the work. Results themselves are
// saved on the server; this is only a convenience. IndexedDB because a label image can be MBs.
// Every failure (private window, blocked storage) is ignored: the page then just starts empty.
const Store = (() => {
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open("feature-select", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbp;
  }
  async function run(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction("kv", mode);
      const req = fn(t.objectStore("kv"));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error);
    });
  }
  const safe = (p, fallback) => p.catch(() => fallback);
  return {
    get: (key) => safe(run("readonly", (s) => s.get(key)), undefined),
    set: (key, value) => safe(run("readwrite", (s) => s.put(value, key)), undefined),
    del: (key) => safe(run("readwrite", (s) => s.delete(key)), undefined),
  };
})();

// Debounced save: call often, writes at most every `ms`. `flush()` writes a pending save now
// (used before switching pages, so the last change is not lost).
function debounced(fn, ms) {
  let t = null;
  const call = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  call.flush = async () => {
    if (t === null) return;
    clearTimeout(t);
    t = null;
    await fn();
  };
  return call;
}

// Label | Frames links: save what is on screen first, then switch.
function keepWorkOnModeSwitch(persist) {
  for (const a of document.querySelectorAll("nav.modes a:not(.current)")) {
    a.addEventListener("click", async (e) => {
      e.preventDefault();
      await persist.flush();
      location.href = a.href;
    });
  }
}
