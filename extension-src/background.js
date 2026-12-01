// Vault Notes extension: the only background job is to forget an unlocked vault when its auto-lock time passes.
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name !== 'vn-lock') return;
  const { vn } = await chrome.storage.session.get('vn');
  if (vn && vn.until <= Date.now() + 1500) await chrome.storage.session.remove('vn');
});
