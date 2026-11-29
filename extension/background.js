// Clicking the toolbar icon opens (or focuses) the LAN Drop tab.
// A tab is used instead of a popup because popups close when they lose focus,
// which would kill any transfer in progress.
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
