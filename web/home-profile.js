const gate = window.SiteGate;
await gate.ready;
if (!gate.status()) {
  await new Promise(resolve => {
    function onUnlock() {
      if (!gate.status()) return;
      window.removeEventListener('sitegate', onUnlock);
      resolve();
    }
    window.addEventListener('sitegate', onUnlock);
    onUnlock();
  });
}

await window.SiteSync?.boot();
await import('./profile.js');
await Promise.all([import('./dashboard.js'), import('./grades.js')]);
