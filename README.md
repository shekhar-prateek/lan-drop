# LAN Drop

A Chrome extension that sends files directly between two devices on the same Wi-Fi. **Fully offline:** no servers, no internet, nothing stored between sessions. The whole flow lives in Chrome's side panel.

## How it works

- Open the side panel on both devices. Each shows a random codename for the session (e.g. "Noble Raven"), never your real hostname.
- **Pairing is one copy-paste each way.** On device A, click *Create invite* and copy the block of text to device B. On device B, paste it, click *Make reply*, and copy that block back to A. A pastes it and clicks *Connect*. Done.
- The two browsers then connect peer-to-peer with WebRTC. There is no signaling server and no STUN/TURN; candidates are gathered locally, so on the same Wi-Fi the connection is direct over your LAN. The panel shows "Direct connection over your local network" when that's the case.
- Nothing is saved: no history, no known devices, no localStorage. Close the panel and it's all gone.

## Two ways to move files (both inside the panel, once connected)

- **Send files** — drag files onto the panel or click to choose. They save to the other device's Downloads.
- **Share a folder** — pick a folder on your device. The other side gets a browsable file tree and pulls just the files (or whole subfolders) it wants. Only the folder you pick is exposed, nothing else.

## Folder layout

| Folder | What it is |
| --- | --- |
| `src/` | The app source: `app.html`, `app.js`, `app.css`. Edit here. |
| `extension/` | The loadable Chrome extension (MV3). |
| `build.sh` | Copies `src/` into `extension/`. Run `bash build.sh` after editing `src/`. |

No third-party libraries and no build step beyond that copy — it's plain HTML/CSS/JS.

## Install

1. Download the `extension/` folder (or the zip from the thread).
2. Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked**, and pick the `extension/` folder.
3. Click the extension's icon. It opens in Chrome's **side panel**, docked beside the page. The panel stays open while you work, so transfers aren't interrupted.

## Using it

1. Both people open the side panel and make sure they're on the same Wi-Fi.
2. One person clicks *Create invite*, sends the text block to the other (any way: chat, email, AirDrop, a shared note).
3. The other pastes it, clicks *Make reply*, sends that block back.
4. The first person pastes the reply and clicks *Connect*.
5. Send files or share a folder. Keep both panels open during a transfer.

## Limits

- **It relies on your network allowing local device-to-device traffic (mDNS / multicast).** Most home and office Wi-Fi do. Some guest networks and corporate networks block devices from talking to each other ("client isolation"); on those, the connection won't form even though pairing text was exchanged. If *Connect* never reaches "Connected", that's the likely cause.
- **The invite/reply blocks are a few hundred characters each.** Fine to copy-paste; just copy the whole block.
- **No phones.** This is now a Chrome (desktop) extension only. Phones and non-Chrome browsers aren't supported in the offline design, since there's no page to open.
- Received files are held in memory until the transfer finishes, so a single very large file (several GB) can strain a low-memory device.
- If the connection drops mid-transfer, that file fails; just pair again and resend.

## Testing done

Automated in headless Chromium, two extension pages pairing with the real offline offer/answer exchange (no servers):
- Handshake completes and reports a direct LAN path.
- Send files both directions, and browse-and-pull of a shared folder with nested subfolders — all verified byte-for-byte with SHA-256.
- Disconnect returns to the ready screen; confirmed nothing is written to localStorage/sessionStorage.

Not yet tested between two physical machines on a real Wi-Fi network — that's the real-world check, and whether your network allows mDNS is the thing to watch.
