// LAN Drop: peer-to-peer file transfer between browsers over WebRTC.
//
// Pairing: each device registers with the PeerJS broker under an id derived
// from a 6-digit code. The broker is only used to exchange connection details;
// file bytes go directly between the two browsers (over the local network when
// both are on the same Wi-Fi).
//
// Wire protocol over one ordered, reliable data channel:
//   string  {"t":"hello","name":...}
//   string  {"t":"file","id","name","size","mime"}   then N binary chunks
//   string  {"t":"end","id"}
//   string  {"t":"ack","id"}                           receiver confirms
//   string  {"t":"cancel","id"}

(() => {
  "use strict";

  const ID_PREFIX = "landrop-v1-";
  const CHUNK = 64 * 1024;
  const HIGH_WATER = 4 * 1024 * 1024; // pause sending when this much is buffered
  const LOW_WATER = 1 * 1024 * 1024;

  const $ = (id) => document.getElementById(id);
  const ui = {
    status: $("status"), myCode: $("my-code"), qr: $("qr"), qrHint: $("qr-hint"),
    form: $("connect-form"), codeInput: $("code-input"), pairError: $("pair-error"),
    pair: $("pair"), session: $("session"), peerName: $("peer-name"), path: $("path"),
    disconnect: $("disconnect"), drop: $("drop"), fileInput: $("file-input"), transfers: $("transfers"),
  };

  const isExtension = location.protocol === "chrome-extension:";
  const webAppUrl = isExtension
    ? (window.LANDROP_CONFIG?.webAppUrl || "")
    : location.origin + location.pathname;

  const deviceName = (() => {
    const ua = navigator.userAgent;
    const os = /iPhone/.test(ua) ? "iPhone"
      : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad"
      : /Android/.test(ua) ? "Android"
      : /Windows/.test(ua) ? "Windows"
      : /Mac OS X/.test(ua) ? "Mac"
      : /CrOS/.test(ua) ? "Chromebook"
      : /Linux/.test(ua) ? "Linux" : "Device";
    const browser = /Edg\//.test(ua) ? "Edge"
      : /Firefox\/|FxiOS/.test(ua) ? "Firefox"
      : /CriOS|Chrome\//.test(ua) ? "Chrome"
      : /Safari\//.test(ua) ? "Safari" : "browser";
    return `${os} · ${browser}`;
  })();

  let peer = null;
  let conn = null;
  let myCode = "";
  let sendQueue = Promise.resolve();
  let incoming = null; // { id, name, size, mime, parts, received, row }

  // ---------- status / UI helpers ----------

  function setStatus(text, kind = "") {
    ui.status.textContent = text;
    ui.status.className = "pill" + (kind ? " " + kind : "");
  }

  function fmtBytes(n) {
    if (n < 1024) return n + " B";
    const u = ["KB", "MB", "GB", "TB"];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return n.toFixed(n < 10 ? 1 : 0) + " " + u[i];
  }

  function fmtCode(c) { return c.slice(0, 3) + " " + c.slice(3); }

  function addRow(direction, name, size) {
    const empty = ui.transfers.querySelector(".empty");
    if (empty) empty.remove();
    const li = document.createElement("li");
    li.innerHTML = `<div class="row"><span class="name"></span><span class="meta"></span></div><progress max="1" value="0"></progress>`;
    li.querySelector(".name").textContent = (direction === "out" ? "↑ " : "↓ ") + name;
    ui.transfers.prepend(li);
    const meta = li.querySelector(".meta");
    const bar = li.querySelector("progress");
    const started = performance.now();
    return {
      progress(done) {
        bar.value = size ? done / size : 1;
        const secs = (performance.now() - started) / 1000;
        const rate = secs > 0.2 ? ` · ${fmtBytes(done / secs)}/s` : "";
        meta.textContent = `${fmtBytes(done)} / ${fmtBytes(size)}${rate}`;
      },
      finish(text, linkUrl, fileName) {
        bar.remove();
        meta.className = "meta done";
        meta.textContent = text;
        if (linkUrl) {
          const a = document.createElement("a");
          a.href = linkUrl; a.download = fileName; a.textContent = "Save";
          a.className = "save";
          meta.append(a);
        }
      },
      fail(text) { bar.remove(); meta.className = "meta failed"; meta.textContent = text; },
    };
  }

  function renderQR(text) {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    ui.qr.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }

  // ---------- pairing ----------

  // Optional self-hosted broker: open app.html?broker=host:port[&insecure=1]
  // (runs github.com/peers/peerjs-server). Defaults to the free PeerJS cloud.
  function brokerOptions() {
    const q = new URLSearchParams(location.search);
    const b = q.get("broker");
    if (!b) return {};
    const [host, port] = b.split(":");
    const secure = q.get("insecure") !== "1";
    return { host, port: Number(port) || (secure ? 443 : 80), path: q.get("path") || "/", secure };
  }

  function randomCode() {
    const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
    return String(n).padStart(6, "0");
  }

  function startPeer() {
    myCode = randomCode();
    ui.myCode.textContent = "······";
    setStatus("Connecting to pairing service…");
    peer = new Peer(ID_PREFIX + myCode, { debug: 1, ...brokerOptions() });

    peer.on("open", () => {
      ui.myCode.textContent = fmtCode(myCode);
      if (webAppUrl) {
        renderQR(`${webAppUrl}#${myCode}`);
        ui.qrHint.textContent = "Or scan with a phone's camera to open LAN Drop there and connect.";
      } else {
        ui.qr.hidden = true;
        ui.qrHint.textContent = "";
      }
      if (!conn) setStatus("Ready to pair");
      // Opened from a QR code (…#123456): connect straight away.
      const hashCode = location.hash.replace(/\D/g, "");
      if (hashCode.length === 6 && !conn) {
        history.replaceState(null, "", location.pathname + location.search);
        connectTo(hashCode);
      }
    });

    peer.on("connection", (c) => {
      if (conn && conn.open) { c.on("open", () => c.close()); return; } // one peer at a time
      attach(c);
    });

    peer.on("disconnected", () => {
      // Lost the broker. An existing peer-to-peer connection keeps working;
      // reconnect so we stay discoverable.
      if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), 1500);
    });

    peer.on("error", (err) => {
      console.warn("peer error", err.type, err);
      if (err.type === "unavailable-id") { peer.destroy(); startPeer(); return; }
      if (err.type === "peer-unavailable") { showPairError("No device found with that code. Check it and try again."); return; }
      if (err.type === "network" || err.type === "server-error" || err.type === "socket-error") {
        setStatus("Pairing service unreachable", "err");
        return;
      }
      showPairError(err.message || String(err));
    });
  }

  function showPairError(msg) {
    ui.pairError.textContent = msg;
    ui.pairError.hidden = !msg;
    ui.form.querySelector("button").disabled = false;
    if (!conn) setStatus("Ready to pair");
  }

  ui.codeInput.addEventListener("input", () => {
    const digits = ui.codeInput.value.replace(/\D/g, "").slice(0, 6);
    ui.codeInput.value = digits.length > 3 ? fmtCode(digits) : digits;
  });

  ui.form.addEventListener("submit", (e) => {
    e.preventDefault();
    connectTo(ui.codeInput.value.replace(/\D/g, ""));
  });

  function connectTo(code) {
    if (code.length !== 6) return showPairError("Codes are 6 digits.");
    if (code === myCode) return showPairError("That's this device's own code.");
    if (!peer || !peer.open) return showPairError("Still connecting to the pairing service, try again in a moment.");
    showPairError("");
    ui.form.querySelector("button").disabled = true;
    setStatus("Connecting…");
    attach(peer.connect(ID_PREFIX + code, { reliable: true, serialization: "raw" }));
  }

  // ---------- connection ----------

  function attach(c) {
    conn = c;
    c.on("open", () => {
      const dc = c.dataChannel;
      dc.binaryType = "arraybuffer";
      dc.bufferedAmountLowThreshold = LOW_WATER;
      send({ t: "hello", name: deviceName });
      ui.pair.hidden = true;
      ui.session.hidden = false;
      ui.form.querySelector("button").disabled = false;
      ui.codeInput.value = "";
      setStatus("Connected", "ok");
      describePath(c);
    });
    c.on("data", onData);
    c.on("close", () => onClosed("Disconnected"));
    c.on("error", (err) => { console.warn("conn error", err); onClosed("Connection error"); });
  }

  function onClosed(reason) {
    if (!conn) return;
    conn = null;
    if (incoming) { incoming.row.fail("Interrupted"); incoming = null; }
    ui.session.hidden = true;
    ui.pair.hidden = false;
    setStatus(reason === "Disconnected" ? "Ready to pair" : reason, reason === "Disconnected" ? "" : "err");
  }

  ui.disconnect.addEventListener("click", () => { conn?.close(); onClosed("Disconnected"); });

  // Tell the user whether bytes are going over the LAN directly.
  async function describePath(c) {
    try {
      const stats = await c.peerConnection.getStats();
      let pair = null;
      stats.forEach((s) => {
        if (s.type === "transport" && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId);
      });
      if (!pair) stats.forEach((s) => { if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded") pair = s; });
      const local = pair && stats.get(pair.localCandidateId);
      const remote = pair && stats.get(pair.remoteCandidateId);
      const types = [local?.candidateType, remote?.candidateType];
      if (types.includes("relay")) ui.path.textContent = "Connected through a relay server.";
      else if (types.every((t) => t === "host")) ui.path.textContent = "Direct connection over your local network.";
      else if (pair) ui.path.textContent = "Direct peer-to-peer connection.";
    } catch (e) {
      console.debug("stats unavailable", e);
    }
  }

  // Write straight to the data channel (bypassing PeerJS's own send buffer) so
  // control messages and binary chunks can never be reordered.
  function send(obj) { conn.dataChannel.send(JSON.stringify(obj)); }

  // ---------- sending ----------

  function waitForDrain(dc) {
    if (dc.bufferedAmount < HIGH_WATER) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { dc.removeEventListener("bufferedamountlow", done); resolve(); };
      dc.addEventListener("bufferedamountlow", done);
    });
  }

  const pendingAcks = new Map();

  function queueFiles(files) {
    for (const f of files) sendQueue = sendQueue.then(() => sendFile(f)).catch((e) => console.warn(e));
  }

  async function sendFile(file) {
    if (!conn || !conn.open) return;
    const c = conn;
    const dc = c.dataChannel;
    const id = crypto.randomUUID();
    const row = addRow("out", file.name, file.size);
    row.progress(0);
    send({ t: "file", id, name: file.name, size: file.size, mime: file.type || "application/octet-stream" });
    let offset = 0;
    try {
      while (offset < file.size) {
        if (conn !== c || !c.open) throw new Error("Interrupted");
        await waitForDrain(dc);
        const buf = await file.slice(offset, offset + CHUNK).arrayBuffer();
        dc.send(buf);
        offset += buf.byteLength;
        row.progress(offset);
      }
      const acked = new Promise((res) => pendingAcks.set(id, res));
      send({ t: "end", id });
      row.progress(file.size);
      await acked;
      row.finish(`Sent ${fmtBytes(file.size)}`);
    } catch (e) {
      pendingAcks.delete(id);
      row.fail(e.message || "Failed");
    }
  }

  ui.fileInput.addEventListener("change", () => { queueFiles([...ui.fileInput.files]); ui.fileInput.value = ""; });
  for (const ev of ["dragenter", "dragover"]) {
    document.addEventListener(ev, (e) => { e.preventDefault(); if (!ui.session.hidden) ui.drop.classList.add("over"); });
  }
  for (const ev of ["dragleave", "drop"]) {
    document.addEventListener(ev, (e) => { e.preventDefault(); ui.drop.classList.remove("over"); });
  }
  document.addEventListener("drop", (e) => {
    if (ui.session.hidden) return;
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) queueFiles(files);
  });

  // ---------- receiving ----------

  function onData(data) {
    if (typeof data === "string") {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      handleControl(msg);
      return;
    }
    if (!incoming) return;
    const buf = data instanceof ArrayBuffer ? data : data.buffer || data;
    incoming.parts.push(buf);
    incoming.received += buf.byteLength;
    incoming.row.progress(incoming.received);
  }

  function handleControl(msg) {
    switch (msg.t) {
      case "hello":
        ui.peerName.textContent = String(msg.name || "device").slice(0, 60);
        break;
      case "file":
        incoming = {
          id: msg.id, name: safeName(msg.name), size: Number(msg.size) || 0,
          mime: String(msg.mime || "application/octet-stream"), parts: [], received: 0,
        };
        incoming.row = addRow("in", incoming.name, incoming.size);
        incoming.row.progress(0);
        break;
      case "end": {
        if (!incoming || incoming.id !== msg.id) return;
        const f = incoming;
        incoming = null;
        if (f.received !== f.size) { f.row.fail(`Incomplete (${fmtBytes(f.received)} of ${fmtBytes(f.size)})`); return; }
        const url = URL.createObjectURL(new Blob(f.parts, { type: f.mime }));
        saveBlobUrl(url, f.name);
        f.row.finish(`Received ${fmtBytes(f.size)}`, url, f.name);
        send({ t: "ack", id: f.id });
        break;
      }
      case "ack":
        pendingAcks.get(msg.id)?.();
        pendingAcks.delete(msg.id);
        break;
    }
  }

  function safeName(name) {
    const n = String(name || "file").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").slice(0, 200);
    return n || "file";
  }

  function saveBlobUrl(url, name) {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
  }

  window.addEventListener("beforeunload", (e) => {
    if (incoming || (conn && conn.open && ui.transfers.querySelector("progress"))) { e.preventDefault(); e.returnValue = ""; }
  });

  if (matchMedia("(hover: none)").matches) {
    document.getElementById("drop-label").innerHTML = "<strong>Tap to choose files</strong>";
  }

  startPeer();
})();
