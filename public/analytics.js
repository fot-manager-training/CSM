// First-party anonymous analytics. No form values, invitation text or chat content.
(() => {
  const uuid = () => crypto.randomUUID();
  let visitor;
  try { visitor = localStorage.getItem('dtaas-visitor-v1'); if (!/^[\da-f-]{36}$/i.test(visitor || '')) { visitor = uuid(); localStorage.setItem('dtaas-visitor-v1', visitor); } } catch { visitor = uuid(); }
  const page = document.body.dataset.page || 'unknown';
  const clean = value => String(value || '').slice(0, 180);
  const route = () => clean(location.hash).replace(/[?].*$/, '');
  function track(name, target = '') {
    const body = JSON.stringify({id:uuid(), visitor, name, page, target:clean(target)});
    // sendBeacon survives navigation and uses our own domain only.
    try { if (navigator.sendBeacon('/api/analytics/collect', new Blob([body], {type:'application/json'}))) return; } catch {}
    fetch('/api/analytics/collect', {method:'POST', headers:{'Content-Type':'application/json'}, body, keepalive:true}).catch(() => {});
  }
  window.dtaasTrack = track;
  track('page_view');
  function hashView() { if (route()) track('detail_view', route()); }
  hashView(); window.addEventListener('hashchange', hashView);
  // An open tab is active only when visible and the person interacted recently.
  let lastInput = Date.now();
  for (const event of ['pointerdown','keydown','scroll']) document.addEventListener(event, () => { lastInput = Date.now(); }, {passive:true});
  setInterval(() => { if (!document.hidden && Date.now() - lastInput < 300000) track('active_visit'); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { lastInput = Date.now(); track('active_visit'); } });
  document.addEventListener('click', event => {
    const el = event.target.closest('a,button,summary,[data-open]');
    if (!el || el.disabled) return;
    if (el.closest('#site-navigation')) return track('menu_click', el.dataset.page);
    if (el.matches('[data-copy-invitation]')) return track('invitation_copy_intent', el.dataset.copyInvitation);
    if (el.dataset.course) return track('course_intent', el.dataset.course);
    if (el.dataset.checkup) return track('assessment_action', el.dataset.checkup);
    if (el.dataset.open) return track('event_intent', el.dataset.open);
    if (el.dataset.save || el.dataset.caseSave) return track('favorite_click', el.dataset.save || el.dataset.caseSave);
    if (el.dataset.category) return track('category_click', el.dataset.category);
    if (el.tagName === 'A') {
      try { const u = new URL(el.href); if (['http:','https:'].includes(u.protocol)) track(u.origin === location.origin ? 'link_click' : 'outbound_click', u.origin === location.origin ? u.pathname + u.hash : u.origin + u.pathname); } catch {}
    } else track('control_click', el.id || Object.keys(el.dataset).sort().join(',') || el.tagName.toLowerCase());
  }, true);
})();
