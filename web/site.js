(() => {
  const tabs = [...document.querySelectorAll('[role=tab]')];
  function showTab() {
    const requested = location.hash.slice(1), selected = tabs.find(t => t.hash.slice(1) === requested) || tabs[0];
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    document.title = selected.textContent === 'Home' ? 'my site' : selected.textContent + ' · my site';
  }
  window.addEventListener('hashchange', () => { showTab(); window.scrollTo(0, 0); }); showTab();
  document.querySelector('[role=tablist]').addEventListener('keydown', event => {
    const index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    let target;
    if (event.key === 'ArrowRight') target = tabs[(index + 1) % tabs.length];
    if (event.key === 'ArrowLeft') target = tabs[(index + tabs.length - 1) % tabs.length];
    if (event.key === 'Home') target = tabs[0];
    if (event.key === 'End') target = tabs[tabs.length - 1];
    if (target) { event.preventDefault(); target.focus(); location.hash = target.hash; }
  });

  const button = document.getElementById('download-offline');
  const status = document.getElementById('download-status');
  const progress = document.getElementById('download-progress');
  let registration, downloading = false;
  const panel = button.closest('.panel');
  function show(message) { status.textContent = message; if (panel) panel.hidden = false; }
  function rpc(worker, type) {
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => reject(new Error('The offline service did not respond. Reload and try again.')), 30000);
      channel.port1.onmessage = ({data}) => { clearTimeout(timer); channel.port1.close(); data.error ? reject(new Error(data.error)) : resolve(data); };
      worker.postMessage({type}, [channel.port2]);
    });
  }
  const mb = bytes => bytes < 10485760 ? (bytes / 1048576).toFixed(1) : String(Math.round(bytes / 1048576));
  // `need` is what this device would download now: everything, or just the files that changed.
  function offer({need, update: changed}) {
    button.firstChild.textContent = changed ? 'Update offline copy ' : 'Download for offline ';
    show(changed ? `A new version is out (${mb(need)} MB).` : `Saves by itself on Wi-Fi: about ${mb(need)} MB. Press the button to use mobile data.`);
  }
  function update(data) {
    if (data.type === 'download-progress') {
      progress.hidden = false;
      progress.value = Math.round(data.loaded / data.total * 100);
      show(`${data.update ? 'Updating your offline copy' : 'Downloading'}: ${mb(data.loaded)} of ${mb(data.total)} MB${data.update ? ', only what changed' : ''}. Keep this page open.`);
    }
    if (data.type === 'download-complete') finish();
    if (data.type === 'download-error') {
      downloading = false; button.disabled = false; button.firstChild.textContent = 'Retry offline download ';
      show(data.error + ' Finished files are kept; you can retry on Wi-Fi.');
    }
  }
  function finish() {
    downloading = false; button.disabled = false; progress.hidden = true;
    button.firstChild.textContent = 'Saved. Check for updates ';
    show('Ready for offline. New versions download by themselves.');
  }
  function begin() {
    downloading = true; button.disabled = true; progress.hidden = false; progress.value = 0;
    show('Preparing the offline copy…');
    registration.active.postMessage({type: 'download'});
    navigator.storage?.persist?.().catch(() => {});
  }
  // A new version took over: show it, unless you are typing something.
  const had = !!navigator.serviceWorker?.controller;
  navigator.serviceWorker?.addEventListener('controllerchange', () => { if (had && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) location.reload(); });
  async function init() {
    if (!('serviceWorker' in navigator)) { button.disabled = true; show('Offline saving is unavailable in this browser. You can still play while online.'); return; }
    try {
      registration = await navigator.serviceWorker.register('./sw.js');
      await navigator.serviceWorker.ready;
      navigator.serviceWorker.addEventListener('message', event => update(event.data));
      const result = await rpc(registration.active, 'status');
      if (result.ready) finish();
      else { offer(result); if (!result.waits && navigator.onLine !== false) begin(); }
    } catch { show('Offline saving couldn’t start. Reload this page on Wi-Fi and try again; you can still play while online.'); }
  }
  button.addEventListener('click', async () => {
    if (downloading) return;
    try {
      if (!registration?.active) throw new Error('Reload this page to start the offline service.');
      const result = await rpc(registration.active, 'status');
      if (result.ready) { finish(); return; }
      begin();
    } catch (error) { show(error.message); downloading = false; button.disabled = false; }
  });
  document.addEventListener('visibilitychange', async () => {
    if (!document.hidden && registration?.active) {
      registration.update().catch(() => {}); // is there a newer version?
      try { const result = await rpc(registration.active, 'status'); if (result.ready) finish(); else if (!result.downloading && navigator.onLine !== false && (downloading || !result.waits)) begin(); } catch {}
    }
  });
  init();
})();
