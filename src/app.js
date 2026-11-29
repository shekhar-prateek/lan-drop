// LAN Drop: fully offline, peer-to-peer file transfer between browsers.
//
// No servers of any kind: no signaling/rendezvous server and no STUN/TURN.
// Two devices pair by copying one block of text between them, once each way
// (a WebRTC offer and answer). Candidates are gathered locally, so on the same
// Wi-Fi the connection is direct over the LAN. Nothing is stored between
// sessions, and each device shows a random codename, never a real hostname.
//
// Wire protocol over one ordered, reliable data channel:
//   string  {"t":"hello","name":...}
//   string  {"t":"file","id","name","size","mime"}   then N binary chunks
//   string  {"t":"end","id"}
//   string  {"t":"ack","id"}                           receiver confirms
//
// Browse-and-pull: one side shares a folder it picks, the other browses and pulls.
//   string  {"t":"catalog","root","entries":[{cid,path,size}]}  sharer -> browser
//   string  {"t":"catalog-end"}                                  sharer stops sharing
//   string  {"t":"request","cids":[...]}                         browser -> sharer
// A requested file then comes back over the normal file/chunks/end protocol.

(() => {
  "use strict";

  const CHUNK = 64 * 1024;
  const HIGH_WATER = 4 * 1024 * 1024; // pause sending when this much is buffered
  const LOW_WATER = 1 * 1024 * 1024;

  const $ = (id) => document.getElementById(id);
  const ui = {
    status: $("status"),
    pair: $("pair"), pairError: $("pair-error"),
    createInvite: $("create-invite"), inviteOut: $("invite-out"), inviteText: $("invite-text"),
    copyInvite: $("copy-invite"), replyIn: $("reply-in"), finish: $("finish"),
    inviteIn: $("invite-in"), makeReply: $("make-reply"), replyOut: $("reply-out"),
    replyText: $("reply-text"), copyReply: $("copy-reply"),
    session: $("session"), peerName: $("peer-name"), path: $("path"), disconnect: $("disconnect"),
    drop: $("drop"), fileInput: $("file-input"), transfers: $("transfers"),
    tabSend: $("tab-send"), tabShare: $("tab-share"), panelSend: $("panel-send"), panelShare: $("panel-share"),
    folderInput: $("folder-input"), stopShare: $("stop-share"), shareStatus: $("share-status"),
    browse: $("browse"), browseCount: $("browse-count"), getAll: $("get-all"), tree: $("tree"),
    myName: $("my-name"),
  };

  // A random codename for this device, generated fresh each session. Never a
  // real hostname or OS name.
  const deviceName = (() => {
    const adj = ["Amber", "Brisk", "Calm", "Dusty", "Early", "Fuzzy", "Glad", "Hazel", "Ivory",
      "Jolly", "Keen", "Lucky", "Misty", "Noble", "Olive", "Plucky", "Quiet", "Rusty", "Swift", "Teal"];
    const noun = ["Otter", "Finch", "Maple", "Comet", "Willow", "Badger", "Heron", "Cedar", "Falcon",
      "Marble", "Pebble", "Raven", "Sparrow", "Thistle", "Walrus", "Yarrow", "Beacon", "Lantern", "Harbor", "Meadow"];
    const r = (a) => a[crypto.getRandomValues(new Uint32Array(1))[0] % a.length];
    return `${r(adj)} ${r(noun)}`;
  })();

  let pc = null;
  let dc = null;
  let sendQueue = Promise.resolve();
  let incoming = null; // { id, name, size, mime, parts, received, row }

  const isOpen = () => dc && dc.readyState === "open";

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

  // ---------- offline pairing (manual offer/answer) ----------

  // Encode a session description to a compact copy-paste string. Gzip + base64
  // keeps the block small; falls back to plain base64 if compression is absent.
  async function encode(desc) {
    const json = JSON.stringify({ t: desc.type, s: desc.sdp });
    try {
      const cs = new CompressionStream("gzip");
      const buf = await new Response(new Blob([json]).stream().pipeThrough(cs)).arrayBuffer();
      return "LD1:" + bytesToB64(new Uint8Array(buf));
    } catch {
      return "LD0:" + btoa(unescape(encodeURIComponent(json)));
    }
  }

  async function decode(text) {
    text = (text || "").trim();
    let json;
    if (text.startsWith("LD1:")) {
      const ds = new DecompressionStream("gzip");
      json = await new Response(new Blob([b64ToBytes(text.slice(4))]).stream().pipeThrough(ds)).text();
    } else if (text.startsWith("LD0:")) {
      json = decodeURIComponent(escape(atob(text.slice(4))));
    } else {
      json = text; // tolerate a raw pasted JSON description
    }
    const d = JSON.parse(json);
    return { type: d.t || d.type, sdp: d.s || d.sdp };
  }

  function bytesToB64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function b64ToBytes(str) {
    const bin = atob(str);
    const b = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    return b;
  }

  // Wait until ICE gathering finishes, so the description we export already
  // contains the local candidates (no trickle, since there's no signaling link).
  function gatherComplete(peer) {
    return new Promise((resolve) => {
      if (peer.iceGatheringState === "complete") return resolve();
      const check = () => {
        if (peer.iceGatheringState === "complete") {
          peer.removeEventListener("icegatheringstatechange", check);
          resolve();
        }
      };
      peer.addEventListener("icegatheringstatechange", check);
      setTimeout(resolve, 3000); // safety: host-only gathering is near-instant
    });
  }

  function newPeer() {
    const peer = new RTCPeerConnection({ iceServers: [] }); // LAN only, no STUN/TURN
    peer.onconnectionstatechange = () => {
      const s = peer.connectionState;
      if (s === "failed") onClosed("Connection failed");
      else if (s === "disconnected" || s === "closed") onClosed("Disconnected");
    };
    return peer;
  }

  function resetPeer() {
    try { if (dc) dc.close(); } catch {}
    try { if (pc) pc.close(); } catch {}
    dc = null;
    pc = null;
  }

  // Device A: create the invite (offer).
  ui.createInvite.addEventListener("click", async () => {
    showPairError("");
    resetPeer();
    try {
      pc = newPeer();
      setupDataChannel(pc.createDataChannel("data", { ordered: true }));
      await pc.setLocalDescription(await pc.createOffer());
      await gatherComplete(pc);
      ui.inviteText.value = await encode(pc.localDescription);
      ui.inviteOut.hidden = false;
      ui.createInvite.disabled = true;
      setStatus("Waiting for reply…");
    } catch (e) {
      console.warn(e);
      showPairError("Couldn't create an invite. Reload the panel and try again.");
    }
  });

  // Device A: apply the reply (answer) from device B.
  ui.finish.addEventListener("click", async () => {
    const t = ui.replyIn.value.trim();
    if (!t) return showPairError("Paste the reply from the other device first.");
    if (!pc) return showPairError("Create an invite first.");
    try {
      await pc.setRemoteDescription(await decode(t));
      setStatus("Connecting…");
    } catch (e) {
      console.warn(e);
      showPairError("That reply didn't look right. Copy the whole block and try again.");
    }
  });

  // Device B: paste the invite, produce a reply (answer).
  ui.makeReply.addEventListener("click", async () => {
    const t = ui.inviteIn.value.trim();
    if (!t) return showPairError("Paste the invite from the other device first.");
    showPairError("");
    resetPeer();
    try {
      pc = newPeer();
      pc.ondatachannel = (e) => setupDataChannel(e.channel);
      await pc.setRemoteDescription(await decode(t));
      await pc.setLocalDescription(await pc.createAnswer());
      await gatherComplete(pc);
      ui.replyText.value = await encode(pc.localDescription);
      ui.replyOut.hidden = false;
      ui.makeReply.disabled = true;
      setStatus("Connecting…");
    } catch (e) {
      console.warn(e);
      showPairError("That invite didn't look right. Copy the whole block and try again.");
    }
  });

  ui.copyInvite.addEventListener("click", () => copy(ui.inviteText, ui.copyInvite));
  ui.copyReply.addEventListener("click", () => copy(ui.replyText, ui.copyReply));

  async function copy(area, btn) {
    const label = btn.textContent;
    try {
      await navigator.clipboard.writeText(area.value);
    } catch {
      area.select();
      try { document.execCommand("copy"); } catch {}
    }
    btn.textContent = "Copied";
    setTimeout(() => { btn.textContent = label; }, 1500);
  }

  function showPairError(msg) {
    ui.pairError.textContent = msg || "";
    ui.pairError.hidden = !msg;
  }

  function resetPairUI() {
    ui.inviteOut.hidden = true;
    ui.replyOut.hidden = true;
    ui.createInvite.disabled = false;
    ui.makeReply.disabled = false;
    ui.inviteText.value = "";
    ui.replyText.value = "";
    ui.inviteIn.value = "";
    ui.replyIn.value = "";
    showPairError("");
  }

  // ---------- connection ----------

  function setupDataChannel(channel) {
    dc = channel;
    dc.binaryType = "arraybuffer";
    try { dc.bufferedAmountLowThreshold = LOW_WATER; } catch {}
    dc.onopen = onConnected;
    dc.onmessage = (e) => onData(e.data);
    dc.onclose = () => onClosed("Disconnected");
    dc.onerror = (e) => console.warn("data channel error", e);
  }

  function onConnected() {
    send({ t: "hello", name: deviceName });
    ui.pair.hidden = true;
    ui.session.hidden = false;
    setStatus("Connected", "ok");
    describePath();
  }

  let closing = false;
  function onClosed(reason) {
    if (closing) return;
    if (ui.session.hidden && !pc) return; // nothing to tear down
    closing = true;
    if (incoming) { incoming.row.fail("Interrupted"); incoming = null; }
    stopSharing();
    hideCatalog();
    selectTab("send");
    for (const el of document.querySelectorAll(".peer-ref")) el.textContent = "the other device";
    ui.peerName.textContent = "device";
    resetPeer();
    resetPairUI();
    ui.session.hidden = true;
    ui.pair.hidden = false;
    setStatus(reason && reason !== "Disconnected" ? reason : "Offline — ready", reason && reason !== "Disconnected" ? "err" : "");
    closing = false;
  }

  ui.disconnect.addEventListener("click", () => onClosed("Disconnected"));

  // Tell the user whether bytes are going over the LAN directly.
  async function describePath() {
    try {
      const stats = await pc.getStats();
      let pair = null;
      stats.forEach((s) => {
        if (s.type === "transport" && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId);
      });
      if (!pair) stats.forEach((s) => { if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded") pair = s; });
      const local = pair && stats.get(pair.localCandidateId);
      const remote = pair && stats.get(pair.remoteCandidateId);
      const types = [local?.candidateType, remote?.candidateType];
      if (types.every((t) => t === "host")) ui.path.textContent = "Direct connection over your local network.";
      else if (pair) ui.path.textContent = "Direct peer-to-peer connection.";
    } catch (e) {
      console.debug("stats unavailable", e);
    }
  }

  function send(obj) {
    if (isOpen()) dc.send(JSON.stringify(obj));
  }

  // ---------- sending ----------

  function waitForDrain(channel) {
    if (channel.bufferedAmount < HIGH_WATER) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { channel.removeEventListener("bufferedamountlow", done); resolve(); };
      channel.addEventListener("bufferedamountlow", done);
    });
  }

  const pendingAcks = new Map();

  function queueFiles(files) {
    for (const f of files) sendQueue = sendQueue.then(() => sendFile(f)).catch((e) => console.warn(e));
  }

  async function sendFile(file) {
    if (!isOpen()) return;
    const ch = dc;
    const id = crypto.randomUUID();
    const row = addRow("out", file.name, file.size);
    row.progress(0);
    send({ t: "file", id, name: file.name, size: file.size, mime: file.type || "application/octet-stream" });
    let offset = 0;
    try {
      while (offset < file.size) {
        if (dc !== ch || ch.readyState !== "open") throw new Error("Interrupted");
        await waitForDrain(ch);
        const buf = await file.slice(offset, offset + CHUNK).arrayBuffer();
        ch.send(buf);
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
      case "hello": {
        const name = String(msg.name || "device").slice(0, 60);
        ui.peerName.textContent = name;
        for (const el of document.querySelectorAll(".peer-ref")) el.textContent = name;
        break;
      }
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
      case "catalog":
        showCatalog(msg);
        break;
      case "catalog-end":
        hideCatalog();
        break;
      case "request":
        serveRequest(msg.cids);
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
    if (incoming || (isOpen() && ui.transfers.querySelector("progress"))) { e.preventDefault(); e.returnValue = ""; }
  });

  // ---------- tabs ----------

  function selectTab(which) {
    const share = which === "share";
    ui.tabShare.classList.toggle("active", share);
    ui.tabSend.classList.toggle("active", !share);
    ui.panelShare.hidden = !share;
    ui.panelSend.hidden = share;
  }
  ui.tabSend.addEventListener("click", () => selectTab("send"));
  ui.tabShare.addEventListener("click", () => selectTab("share"));

  // ---------- host side: share a folder ----------

  let sharedFiles = new Map(); // cid -> File

  ui.folderInput.addEventListener("change", () => {
    const list = [...ui.folderInput.files];
    ui.folderInput.value = "";
    shareFileList(list);
  });

  function shareFileList(list) {
    const files = list.filter((f) => f.size >= 0 && !/(^|\/)\.[^/]/.test(f.webkitRelativePath || ""));
    if (!files.length) return;
    sharedFiles = new Map();
    const entries = files.map((f, i) => {
      const cid = String(i);
      sharedFiles.set(cid, f);
      return { cid, path: f.webkitRelativePath || f.name, size: f.size };
    });
    const root = (files[0].webkitRelativePath || "").split("/")[0] || "folder";
    const total = entries.reduce((s, e) => s + e.size, 0);
    send({ t: "catalog", root, entries });
    ui.shareStatus.textContent = `Sharing “${root}” — ${entries.length} file${entries.length === 1 ? "" : "s"}, ${fmtBytes(total)}. The other device can browse and pull from it.`;
    ui.stopShare.hidden = false;
  }

  // Test seam: ?e2e=1 lets the automated test drive sharing with in-page
  // file-like objects, since headless browsers can't populate a real
  // <input webkitdirectory>. Inert without the flag.
  if (new URLSearchParams(location.search).get("e2e") === "1") {
    window.__landrop = { shareFileList };
  }

  ui.stopShare.addEventListener("click", stopSharing);

  function stopSharing() {
    if (!sharedFiles.size && ui.stopShare.hidden) return;
    sharedFiles = new Map();
    ui.stopShare.hidden = true;
    ui.shareStatus.textContent = "";
    if (isOpen()) send({ t: "catalog-end" });
  }

  function serveRequest(cids) {
    if (!Array.isArray(cids)) return;
    for (const cid of cids) {
      const f = sharedFiles.get(String(cid));
      if (f) sendQueue = sendQueue.then(() => sendFile(f)).catch((e) => console.warn(e));
    }
  }

  // ---------- browser side: browse a shared folder ----------

  let catalogCids = [];

  function hideCatalog() {
    ui.browse.hidden = true;
    ui.tree.innerHTML = "";
  }

  function showCatalog(msg) {
    const entries = Array.isArray(msg.entries) ? msg.entries : [];
    if (!entries.length) return hideCatalog();
    const total = entries.reduce((s, e) => s + (Number(e.size) || 0), 0);
    catalogCids = entries.map((e) => String(e.cid));
    ui.browseCount.textContent = `“${String(msg.root || "folder").slice(0, 80)}” — ${entries.length} file${entries.length === 1 ? "" : "s"}, ${fmtBytes(total)}`;
    ui.tree.innerHTML = "";
    ui.tree.append(renderNode(buildTree(entries)));
    ui.browse.hidden = false;
  }

  function buildTree(entries) {
    const root = { dirs: new Map(), files: [] };
    for (const e of entries) {
      const parts = String(e.path || "").split("/").filter(Boolean);
      const name = parts.pop() || "file";
      let node = root;
      // Skip the top-level folder name so the shared folder itself isn't an extra level.
      for (const part of parts.slice(1)) {
        if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
        node = node.dirs.get(part);
      }
      node.files.push({ cid: String(e.cid), name, size: Number(e.size) || 0 });
    }
    return root;
  }

  function collectCids(node) {
    let ids = node.files.map((f) => f.cid);
    for (const d of node.dirs.values()) ids = ids.concat(collectCids(d));
    return ids;
  }

  function renderNode(node) {
    const frag = document.createDocumentFragment();
    for (const [name, child] of [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const d = document.createElement("details");
      const sum = document.createElement("summary");
      sum.append(document.createTextNode("📁 " + name));
      const gb = document.createElement("button");
      gb.className = "folder-get"; gb.textContent = "Get all";
      gb.addEventListener("click", (e) => { e.preventDefault(); request(collectCids(child), gb); });
      sum.append(gb);
      d.append(sum, renderNode(child));
      frag.append(d);
    }
    for (const f of node.files.sort((a, b) => a.name.localeCompare(b.name))) {
      const row = document.createElement("div");
      row.className = "file";
      const n = document.createElement("span"); n.className = "fname"; n.textContent = "📄 " + f.name;
      const s = document.createElement("span"); s.className = "fsize"; s.textContent = fmtBytes(f.size);
      const b = document.createElement("button"); b.className = "get"; b.textContent = "Get";
      b.addEventListener("click", () => request([f.cid], b));
      row.append(n, s, b);
      frag.append(row);
    }
    return frag;
  }

  function request(cids, btn) {
    if (!isOpen() || !cids.length) return;
    send({ t: "request", cids });
    if (btn) {
      const label = btn.textContent;
      btn.disabled = true; btn.textContent = "Requested…";
      setTimeout(() => { btn.disabled = false; btn.textContent = label; }, 2500);
    }
  }

  ui.getAll.addEventListener("click", () => request(catalogCids, ui.getAll));

  // ---------- init ----------

  if (ui.myName) ui.myName.textContent = deviceName;
  if (matchMedia("(hover: none)").matches) {
    document.getElementById("drop-label").innerHTML = "<strong>Tap to choose files</strong>";
  }
  setStatus("Offline — ready");
})();
