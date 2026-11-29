# LAN Drop

Send files directly between devices on the same Wi-Fi. A Chrome extension for computers, plus the same app as a web page for phones and other browsers (Safari, Firefox, Android).

## How it works

- Every device shows a 6-digit code and a QR code. Enter the code on the other device, or scan the QR with a phone camera.
- The two browsers connect with WebRTC. On the same Wi-Fi the file bytes travel directly across your local network, and the app shows "Direct connection over your local network" when that's the case.
- The free PeerJS cloud server (0.peerjs.com) is used only for the handshake, to swap connection details. It never sees the files.
- Once connected, either side can send. Received files save to Downloads (on phones, tap **Save**).

## Folder layout

| Folder | What it is |
| --- | --- |
| `src/` | The shared app: `app.html`, `app.js`, `app.css`, `config.js`, `vendor/` (PeerJS 1.5.4, qrcode-generator 1.4.4). Edit here. |
| `extension/` | Chrome MV3 extension. Load this folder unpacked. |
| `web/` | Static web version for phones. Host it anywhere with HTTPS. |
| `build.sh` | Copies `src/` into `extension/` and `web/`. Run `bash build.sh` after editing `src/`. It keeps each folder's own `config.js`. |

## Install the Chrome extension

1. Download the `extension/` folder.
2. Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked**, and pick the `extension/` folder.
3. Click the LAN Drop icon in the toolbar. It opens in its own tab (a popup would close and kill transfers when it loses focus).

## Put the web version online (for phones)

The `web/` folder is plain static files. It must be served over HTTPS. Any of these work:

- **Netlify Drop**: go to https://app.netlify.com/drop and drag the `web/` folder in.
- **GitHub Pages**: push `web/` to a repo and turn on Pages.
- **Cloudflare Pages** or any static host.

Then put its address in `extension/config.js` (`webAppUrl: "https://…/"`) and reload the extension. From then on the extension's QR code opens the web page on a phone with the code filled in, so it connects in one scan.

## Using it

- Computer to computer: open LAN Drop on both, type one's code into the other.
- Phone: scan the QR shown by the extension (after `webAppUrl` is set), or open the web page and type the code.
- Keep both screens open during a transfer. Phones drop the connection if the screen locks or you switch apps.

## Limits (v0.1)

- Received files are held in memory until the transfer finishes, so very large files (several GB) on a phone may fail.
- If the two devices can't reach each other directly (e.g. guest Wi-Fi with client isolation), connecting fails. There is no relay fallback by design.
- The pairing step needs internet access to reach 0.peerjs.com.
- Self-hosting the handshake server: run [peerjs-server](https://github.com/peers/peerjs-server) and open `app.html?broker=host:port` (add `&insecure=1` for plain http). Tested this way locally.

## Testing done

Automated in headless Chromium against a local PeerJS server: extension to extension (20 MB, small, and empty files, both directions, SHA-256 verified), and extension to the web page in an emulated Android phone (QR link auto-connect, both directions, verified). Not yet tested on a real iPhone/Safari or across two physical devices.
