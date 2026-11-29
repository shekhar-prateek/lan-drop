// Clicking the toolbar icon opens the app in Chrome's side panel, which docks
// beside the page and stays open while you work. A side panel (not a popup) is
// used because popups close when they lose focus, which would kill a transfer.
// A tab fallback covers older Chrome without the side panel API.

if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} else {
  const APP_URL = chrome.runtime.getURL("app.html");
  chrome.action.onClicked.addListener(async () => {
    const [existing] = await chrome.tabs.query({ url: APP_URL });
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true });
      await chrome.windows.update(existing.windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: APP_URL });
    }
  });
}
